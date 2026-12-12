import { errorMessage } from './errors.mjs';
import type { Plugin } from 'vite';
import type { ProjectConfig } from '../../types/project.js';
/**
 * Export from a frozen copy of the project, so that nothing edited while a render runs can reach it.
 *
 * Without this, a render's pages load the live dev server, and every page it opens later (one per run of segments,
 * plus a fresh page every few dozen segments) loads whatever the sources are by then: another session making covers,
 * fixing a shared kit file or saving a half-written module mixes two versions into one film, or breaks its pages.
 *
 * At the start, the project folder is cloned (APFS clonefile: instant, no extra disk) into .video-kit/snapshot/, minus
 * out/, node_modules, .video-kit and .git. A private Vite dev server is started for the render on another port. It
 * keeps the live folder as its root, so module ids, Vite's dependency cache and every served text stay exactly what
 * the live server sends (the segment cache keeps working across live and frozen renders), but it reads:
 *   - every source module (and ?raw import) from the snapshot (a `load` hook),
 *   - index.html from the snapshot (transformIndexHtml),
 *   - public/ from the snapshot (publicDir),
 * and never watches files. The one text that differs is the Vite client's own host:port line; the snapshot port has
 * as many digits as the live one, so `rewrite` maps it back without moving any offset V8 reports.
 * Files outside the project folder (the shared runtime, node_modules) are read live: nobody edits them per shot.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { viteOf } from './project-vite.mjs';
import { cloneCopy } from './core.mjs';

/** Left out of the copy: build output, caches, the kit's own state. Linked instead, so a page that reads them still can. */
const LINKED = new Set(['out', 'node_modules', '.video-kit', '.git', 'dist', '.vite', '.vite-cache']);
/** Modules whose text the snapshot serves (anything else, an image say, goes through Vite's own asset handling). */
const TEXT = /\.(tsx?|jsx?|mjs|cjs|json|css|glsl|vert|frag|wgsl)$/i;

const isFree = (port: number, host: string) =>
    new Promise((res) => {
        const s = net.createServer();
        s.once('error', () => res(false));
        s.listen({ port, host, exclusive: true }, () => s.close(() => res(true)));
    });

/** A free port with as many digits as `like`, away from the 46xx–48xx block the projects' own servers use. */
async function pickPort(like: number) {
    const digits = String(like).length;
    const lo = digits === 4 ? 9100 : Math.max(1024, 10 ** (digits - 1));
    const hi = digits === 4 ? 9899 : Math.min(65535, 10 ** digits - 1);
    for (let k = 0; k < 60; k++) {
        const p = lo + Math.floor(Math.random() * (hi - lo + 1));
        if (p === like) continue;
        if ((await isFree(p, '127.0.0.1')) && (await isFree(p, '::1').catch(() => true))) return p;
    }
    throw new Error(`snapshot: no free ${digits}-digit port`);
}

/** Clone `from` into `to` (APFS clonefile when possible, a plain copy otherwise), linking the LINKED entries. */
function cloneProject(from: string, to: string) {
    fs.mkdirSync(to, { recursive: true });
    let cloned = true;
    for (const name of fs.readdirSync(from)) {
        const src = path.join(from, name);
        const dst = path.join(to, name);
        const lst = fs.lstatSync(src);
        if (name === '.video-kit' && lst.isDirectory()) {
            // The snapshot lives inside the project's .video-kit: one link to that folder would be a loop
            // (snapshot/<id>/.video-kit/snapshot/<id>/…), and a file watcher that follows links walks it until the
            // path is too long (Vite's does wherever it has no fsevents: Linux, some macOS installs). So the
            // snapshot gets a real .video-kit holding a link to each entry except snapshot/ itself.
            fs.mkdirSync(dst);
            for (const entry of fs.readdirSync(src)) if (entry !== 'snapshot') fs.symlinkSync(path.join(src, entry), path.join(dst, entry));
            continue;
        }
        if (LINKED.has(name) || lst.isSocket() || lst.isFIFO()) {
            // absolute, so the link resolves from inside .video-kit/snapshot/ as well
            if (LINKED.has(name)) fs.symlinkSync(src, dst);
            continue;
        }
        if (lst.isSymbolicLink()) {
            // a relative link would point elsewhere from inside .video-kit/snapshot/: keep it pointing where it did
            const target = fs.readlinkSync(src);
            fs.symlinkSync(path.isAbsolute(target) ? target : path.resolve(from, target), dst);
            continue;
        }
        const r = cloneCopy(src, dst);
        if (!r.ok) throw new Error(`snapshot: copying ${name} failed: ${r.error}`);
        if (!r.cloned) cloned = false;
    }
    return cloned;
}

/** Remove snapshots left by renders that died (their process is gone). */
function sweep(base: string) {
    if (!fs.existsSync(base)) return;
    for (const name of fs.readdirSync(base)) {
        const dir = path.join(base, name);
        const meta = path.join(dir, '.vk-snapshot.json');
        let pid = null;
        try {
            pid = JSON.parse(fs.readFileSync(meta, 'utf8')).pid;
        } catch {
            continue; // not one of ours: leave it
        }
        let alive = false;
        try {
            process.kill(pid, 0);
            alive = true;
        } catch {}
        if (!alive) fs.rmSync(dir, { recursive: true, force: true });
    }
}

/**
 * Freeze the project and serve the copy. Mutates nothing; returns what the render needs:
 *   url      the private server (pages load this)
 *   dir      the snapshot folder (source hashes read the files the pages actually got)
 *   rewrite  text → text of the same length, as the live server would have sent it
 *   at       when the snapshot was taken (Date)
 *   close()  stop the server and delete the copy
 */
export async function startSnapshot(cfg: ProjectConfig) {
    const live = new URL(cfg.url);
    const livePort = Number(live.port || (live.protocol === 'https:' ? 443 : 80));
    const base = path.join(cfg.dir, '.video-kit', 'snapshot');
    sweep(base);
    const at = new Date();
    const dir = path.join(base, `${at.toISOString().replace(/[:.]/g, '-')}-${process.pid}`);
    const t0 = Date.now();
    const cloned = cloneProject(cfg.dir, dir);
    fs.writeFileSync(path.join(dir, '.vk-snapshot.json'), JSON.stringify({ pid: process.pid, at: at.toISOString(), of: cfg.dir }));
    const copyMs = Date.now() - t0;

    let vite;
    try {
        vite = await viteOf(cfg.dir);
    } catch (e) {
        fs.rmSync(dir, { recursive: true, force: true });
        throw new Error(`snapshot: vite not found from ${cfg.dir} (${errorMessage(e)})`);
    }

    const root = fs.realpathSync(cfg.dir);
    const liveRoots = [...new Set([cfg.dir, root])];
    /** A file under the live project → the same file in the snapshot (null when outside, linked, or not copied). */
    const inSnap = (file: string) => {
        for (const r of liveRoots) {
            const rel = path.relative(r, file);
            if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
            if (LINKED.has(rel.split(path.sep)[0])) return null;
            const p = path.join(dir, rel);
            return fs.existsSync(p) && fs.statSync(p).isFile() ? p : null;
        }
        return null;
    };
    const freeze: Plugin = {
        name: 'vk-snapshot',
        enforce: 'pre',
        load(id: string) {
            const q = id.indexOf('?');
            const file = q < 0 ? id : id.slice(0, q);
            const query = q < 0 ? '' : id.slice(q + 1);
            const p = inSnap(file);
            if (!p) return null;
            const params = new URLSearchParams(query);
            if (params.has('raw')) return `export default ${JSON.stringify(fs.readFileSync(p, 'utf8'))}`;
            // ?url, ?inline, ?worker and assets keep Vite's own handling (they name a file rather than embed its code)
            if (params.has('html-proxy') || params.has('url') || params.has('inline') || params.has('worker') || params.has('sharedworker')) return null;
            if (!TEXT.test(p)) return null;
            return fs.readFileSync(p, 'utf8');
        },
        transformIndexHtml: {
            order: 'pre',
            handler(html: string, ctx) {
                const p = ctx.filename && inSnap(ctx.filename);
                return p ? fs.readFileSync(p, 'utf8') : html;
            },
        },
    };

    const port = await pickPort(livePort);
    const hasPublic = fs.existsSync(path.join(dir, 'public'));
    const server = await vite.createServer({
        root: cfg.dir,
        clearScreen: false,
        logLevel: 'error',
        ...(hasPublic ? { publicDir: path.join(dir, 'public') } : {}),
        plugins: [freeze],
        server: { port, host: live.hostname === '[::1]' ? '::1' : live.hostname === '127.0.0.1' ? '127.0.0.1' : 'localhost', strictPort: true, hmr: false, watch: null, open: false },
    });
    try {
        await server.listen();
    } catch (e) {
        await server.close().catch(() => {});
        fs.rmSync(dir, { recursive: true, force: true });
        throw e;
    }
    const host = live.hostname;
    const url = `${live.protocol}//${host}:${port}`;
    // the Vite client names its own server ("localhost:9312/"): put the live port back, same length
    const hostRe = new RegExp(`(localhost|127\\.0\\.0\\.1|\\[::1\\]|0\\.0\\.0\\.0|${host.replace(/[.[\]]/g, '\\$&')}):${port}\\b`, 'g');
    const rewrite = (t: string) => (t.includes(String(port)) ? t.replace(hostRe, `$1:${livePort}`) : t);

    let closed = false;
    const close = async () => {
        if (closed) return;
        closed = true;
        await server.close().catch(() => {});
        fs.rmSync(dir, { recursive: true, force: true });
    };
    return { url, dir, rewrite, at, close, copyMs, cloned };
}
