// Noise acceptance: compare two independent scans of identical source on private servers.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { viteOf } from '../scripts/lib/project-vite.mjs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { deps, launch, loadConfig, otherRenders, writeJsonAtomic } from '../scripts/lib/core.mjs';
import { alignShots, pictureChanges, PICTURE } from '../scripts/lib/diff.mjs';
import { computeDiff } from '../scripts/lib/diff-job.mjs';
import { fpKey, loadFingerprint, saveFingerprint, scanFilm } from '../scripts/lib/fingerprint.mjs';
import { withReviewLock } from '../scripts/lib/review-notes.mjs';
import { createCheckpoint, readCheckpoint } from '../scripts/lib/trees.mjs';
import { TREE_PREFIX, treeHost } from '../scripts/lib/tree-server.mjs';

process.env.VK_KIT_DEV = path.dirname(import.meta.dirname);

async function releaseCheckpoint(root, cp, reason) {
    await withReviewLock(root, () => {
        const meta = readCheckpoint(root, cp.id);
        if (!meta || !meta.refs.some(r => r.reason === reason)) return;
        const file = cp.dir + '.json';
        meta.refs = meta.refs.filter(r => r.reason !== reason);
        if (cp.created && !meta.refs.length) {
            fs.rmSync(cp.dir, { recursive: true });
            fs.unlinkSync(file);
        } else {
            // Reused content, or a review round acquired this tree while the scans were running.
            writeJsonAtomic(file, meta);
        }
    });
}

// Mount the real tree middleware on the private server. Its root determines where it writes the
// child Vite cache, so give it a private store pointing to the actual frozen files.
function privateTreeHost(tmp, configFile, modules, cp) {
    const dir = path.join(tmp, 'host');
    const store = path.join(dir, '.video-kit/checkpoints');
    fs.mkdirSync(store, { recursive: true });
    fs.symlinkSync(cp.dir, path.join(store, cp.id), 'dir');
    fs.copyFileSync(cp.dir + '.json', path.join(store, cp.id + '.json'));
    fs.symlinkSync(modules, path.join(tmp, 'node_modules'), 'dir');
    fs.mkdirSync(path.join(dir, 'node_modules')); // Vite's .vite-temp stays here; dependencies resolve one level up.
    fs.writeFileSync(path.join(dir, 'vite.config.mjs'),
        `const source = ${JSON.stringify(pathToFileURL(configFile).href)};\nexport default (await import(source)).default;\n`);
    return dir;
}

// computeDiff owns both private limits on brief changes. Supply measured fingerprints with empty
// shot lists so its recapture() uses the production policy on an identity alignment. Only this
// temporary cache is patched. The live endpoint gets its own ID to bypass the identical-tree shortcut.
async function confirmChanges(jobCfg, cp, sides, redirects, segs) {
    fs.writeFileSync(path.join(jobCfg.dir, 'endpoint'), sides[0].cfg.url);
    const live = createCheckpoint(jobCfg.dir, { reason: 'accept-diff live scan endpoint' });
    redirects.set(TREE_PREFIX + live.id + '/', sides[0].cfg.url + '/');
    const keys = [live, cp].map((input, i) => {
        const key = fpKey(input.id, jobCfg);
        saveFingerprint(jobCfg.dir, key, sides[i].fp, { structure: { tracks: {} } });
        delete sides[i].fp;
        return key;
    });
    await computeDiff(jobCfg, live, cp);
    const [a, b] = keys.map(key => loadFingerprint(jobCfg.dir, key));
    if (!a || !b) throw new Error('missing re-captured fingerprint in the private comparison cache');
    return pictureChanges(a, b, segs, PICTURE);
}

async function measure(record) {
    const root = fs.realpathSync(record.project);
    if (!fs.statSync(path.join(root, 'video-kit.json'), { throwIfNoEntry: false })?.isFile()) throw new Error('missing video-kit.json in ' + root);
    const cfg = loadConfig({ project: root });
    const req = createRequire(path.join(root, 'package.json'));
    const { createServer } = await viteOf(root);
    const modules = fs.realpathSync(req.resolve.paths('vite').find(p => fs.existsSync(path.join(p, 'vite'))));
    const { chromium, ffmpeg } = deps(root);
    const configFile = ['ts', 'mts', 'js', 'mjs'].map(ext => path.join(root, 'vite.config.' + ext)).find(f => fs.existsSync(f));
    if (!configFile) throw new Error('missing Vite config in ' + root);
    const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vk-accept-diff-'));
    const reason = 'accept-diff ' + randomUUID();
    const redirects = new Map();
    const previousDirname = globalThis.__dirname;
    let cp, server, browser;
    try {
        // The films' native Vite configs use the __dirname supplied by Vite's usual bundler.
        // Native loading avoids writing config bundles into their shared node_modules/.vite-temp.
        globalThis.__dirname = root;
        cp = await withReviewLock(root, () => createCheckpoint(root, { reason }));
        const filmPath = new URL(cfg.url).pathname.replace(/\/$/, '');
        const host = privateTreeHost(tmp, configFile, modules, cp);
        const treePath = TREE_PREFIX + cp.id;
        if (filmPath) redirects.set(treePath + '/', treePath + filmPath + '/');
        server = await createServer({ configFile, configLoader: 'native', root, cacheDir: path.join(host, 'node_modules/.vite'),
            clearScreen: false, logLevel: 'error', server: { host: '127.0.0.1', port: 9100, strictPort: false, open: false, watch: null, hmr: true, fs: { allow: [root, tmp] } },
            plugins: [{
                name: 'accept-diff-private-trees', enforce: 'pre',
                configureServer(s) {
                    const trees = treeHost({ config: { root: host }, httpServer: s.httpServer });
                    s.middlewares.use((req, res, next) => {
                        const url = new URL(req.url, 'http://localhost'), target = redirects.get(url.pathname);
                        if (target) return res.writeHead(307, { location: target + url.search }).end();
                        trees.middleware(req, res, next);
                    });
                },
            }],
        });
        await server.listen();
        const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
        const probe = await fetch(origin + '/__vk/probe-url');
        if (!probe.ok || !probe.headers.get('content-type')?.includes('application/json') || !(await probe.json()).url) {
            throw new Error('private server is missing the kit plugin');
        }
        const sides = [{ name: 'live', cfg: { ...cfg, url: origin + filmPath } },
            { name: 'checkpoint', cfg: { ...cfg, url: origin + treePath + filmPath } }];
        browser = await launch(chromium);
        for (const side of sides) {
            const start = performance.now();
            side.fp = await scanFilm(browser, side.cfg, { ffmpeg });
            const { frames, duration, rate, soft, errors } = side.fp;
            record[side.name] = { frames, duration, rate, scanSeconds: +((performance.now() - start) / 1000).toFixed(3),
                softFrames: soft.reduce((sum, v) => sum + Number(Boolean(v)), 0), errors };
        }
        await browser.close(); browser = null;
        const [live, tree] = sides.map(side => side.fp);
        if (live.frames !== tree.frames || live.duration !== tree.duration) throw new Error('the scans have different lengths');
        const segs = alignShots([], [], live.duration, tree.duration);
        const before = pictureChanges(live, tree, segs, PICTURE);
        record.before = before.map(p => p.b);
        record.changesBefore = before.length;
        const after = before.length ? await confirmChanges({ ...cfg, dir: host, url: origin }, cp, sides, redirects, segs) : before;
        record.after = after.map(p => p.b);
        record.changesAfter = after.length;
        record.pass = !after.length && !record.live.errors.length && !record.checkpoint.errors.length;
    } finally {
        if (previousDirname === undefined) delete globalThis.__dirname;
        else globalThis.__dirname = previousDirname;
        try { await browser?.close(); }
        finally {
            try {
                server?.httpServer?.closeAllConnections();
                await server?.close();
            } finally {
                try { if (cp) await releaseCheckpoint(root, cp, reason); }
                finally { fs.rmSync(tmp, { recursive: true, force: true }); }
            }
        }
    }
}

async function main() {
    const { values } = parseArgs({ options: { project: { type: 'string', multiple: true }, json: { type: 'string' } } });
    if (!values.project?.length) throw new Error('usage: node tests/accept-diff.mjs --project <dir> [--project <dir> …] [--json out.json]');
    const results = [];
    for (const project of values.project) {
        const r = { project: path.resolve(project), pass: false };
        results.push(r);
        try {
            const renders = otherRenders(loadConfig({ project }));
            if (renders.length) throw new Error('a render is running: ' + renders.join(', '));
            await measure(r);
        } catch (e) { r.pass = false; r.error = e.message; }
        console.log((r.pass ? 'PASS' : 'FAIL') + '  ' + r.project);
        for (const side of ['live', 'checkpoint']) {
            const s = r[side];
            if (s) console.log(`  ${side}: ${s.frames} frames, ${s.scanSeconds}s, ${s.softFrames} soft`);
            for (const e of s?.errors || []) console.error(`  ${side} at ${e.t}s: ${e.text}`);
        }
        if (r.after) console.log(`  changes: ${r.changesBefore} before, ${r.changesAfter} after` +
            (r.after.length ? ' at ' + r.after.map(([a, b]) => a + '–' + b + 's').join(', ') : ''));
        if (r.error) console.error('  ' + r.error);
    }
    if (values.json) writeJsonAtomic(path.resolve(values.json), results);
    process.exitCode = results.filter(r => !r.pass).length;
}
try { await main(); } catch (e) { console.error(e.message); process.exitCode = 1; }
