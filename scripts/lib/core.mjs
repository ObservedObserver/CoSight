/**
 * Shared plumbing for the video kit: argument parsing, project config, dependency lookup,
 * the headless browser + page contract, frame capture, encoder profiles and small helpers.
 *
 * Page contract (every project's render page already follows it):
 *   GET <url>/?render=1&t=<start s>[&fps=<fps>][&<project query>]
 *   window.__director = { ready, fps, totalFrames, setFrame(f) → Promise, cuts?, width?, height?, cues?, pure? }
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROJECT_HEADER, verifyProject } from './project-id.mjs';
import { KIT_DIR, locate, useBrowsers } from './env.mjs';

export const KIT_VERSION = 3;

/* ------------------------------------------------------------ args / config */

/** Flags that never take a value, so `--yes some/dir` keeps the dir as a positional argument. */
const BOOL = new Set(['yes', 'force', 'no-cache', 'no-wait', 'no-deps', 'full', 'save', 'clear', 'with-deps', 'detach', 'stop', 'status']);

export function parseArgs(argv) {
    const out = { _: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith('--')) {
            out._.push(a);
            continue;
        }
        const k = a.slice(2);
        const eq = k.indexOf('=');
        if (eq >= 0) {
            out[k.slice(0, eq)] = k.slice(eq + 1);
            continue;
        }
        const v = argv[i + 1];
        const takes = !BOOL.has(k) && v !== undefined && !v.startsWith('--') && (k !== 'shot' || /\.(png|jpe?g)$/i.test(v));
        if (takes) {
            out[k] = v;
            i++;
        } else out[k] = true;
    }
    return out;
}

/** "12.5", "1:05.2" or "1:02:03" → seconds; throws on anything else. */
export function parseTime(tok, what = 'time') {
    const s = String(tok).trim();
    const parts = s.split(':');
    if (!s || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) throw new Error(`bad ${what} "${tok}" (use seconds like 4.5 or m:ss.ss)`);
    return parts.reduce((acc, p) => acc * 60 + Number(p), 0);
}
export const parseTimes = (s, what) =>
    String(s)
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
        .map((x) => parseTime(x, what));

function upFind(start, test) {
    let d = path.resolve(start);
    for (;;) {
        if (test(d)) return d;
        const up = path.dirname(d);
        if (up === d) return null;
        d = up;
    }
}

const DEFAULTS = {
    url: 'http://localhost:5173',
    query: {},
    size: null, // [w, h]; read from __director.width/height when absent
    fps: null, // timeline fps; the page's own when absent
    preroll: 3, // seconds stepped before any start point (0 for engines whose frames are pure functions of t)
    workers: 'auto',
    out: 'out/kit',
    name: 'film',
    watch: ['src', 'public', 'index.html'],
    deps: true, // follow which functions each segment runs (lib/deps.mjs); false = one hash for the whole project
    // Where the review timeline finds the film's own tables (templates/vk-review-probe.js), relative to the project.
    layout: {
        film: 'src/film.tsx', // SHOTS, FILM_DURATION
        chapters: 'src/chapters.tsx', // CHAPTERS
        voice: 'src/vo.ts', // LINES, VO_ESTIMATED
        lang: 'src/lang.ts', // LANG, when there are several subtitle files
        scenes: ['src/scenes/c[0-9]*.tsx', 'src/scenes/s[0-9]*.tsx', 'src/scenes/end.tsx'], // the modules shots come from
        subs: 'src/subs*.json', // [{ a, b, t }]
        music: 'out/music', // music beds, next to the mix: <name>-<version>.flac|wav
    },
};
/** Settings shared by every project below a folder: the nearest file of this name above the project. */
export const WORKSPACE_DEFAULTS = 'video-kit.defaults.json';
/** One level deep: `layout` and `review` of a later source add to the earlier one's instead of replacing it. */
const NESTED = ['layout', 'review'];
function layer(base, over) {
    const out = { ...base, ...over };
    for (const k of NESTED) if (base[k] && over[k] && typeof base[k] === 'object' && typeof over[k] === 'object' && !Array.isArray(over[k])) out[k] = { ...base[k], ...over[k] };
    return out;
}
function readConfigFile(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        throw new Error(`${file}: ${e.message}`);
    }
}
/** Always part of the source hash: build config changes can change every frame. */
export const ALWAYS = ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'package.json', 'video-kit.json'];

/** Project = nearest directory (upwards) holding video-kit.json, else the nearest package.json. */
export function loadConfig(args) {
    const start = args.project ? path.resolve(String(args.project)) : process.cwd();
    const dir = upFind(start, (d) => fs.existsSync(path.join(d, 'video-kit.json'))) || upFind(start, (d) => fs.existsSync(path.join(d, 'package.json'))) || start;
    const file = path.join(dir, 'video-kit.json');
    const own = fs.existsSync(file) ? readConfigFile(file) : {};
    const sharedDir = upFind(path.dirname(dir), (d) => fs.existsSync(path.join(d, WORKSPACE_DEFAULTS)));
    const shared = sharedDir ? readConfigFile(path.join(sharedDir, WORKSPACE_DEFAULTS)) : {};
    const cfg = { ...layer(layer(DEFAULTS, shared), own), dir, configFile: fs.existsSync(file) ? file : null, defaultsFile: sharedDir ? path.join(sharedDir, WORKSPACE_DEFAULTS) : null, ownWatch: own.watch !== undefined };
    if (typeof cfg.watch === 'string') cfg.watch = [cfg.watch];
    if (!Array.isArray(cfg.watch) || cfg.watch.some((w) => typeof w !== 'string')) throw new Error('video-kit.json: "watch" must be an array of paths');
    if (!/^[\w.-]+$/.test(cfg.name) || cfg.name.startsWith('.')) throw new Error(`video-kit.json: "name" must be a plain file name (got ${cfg.name})`);
    if (args.url) cfg.url = String(args.url);
    if (args.query) cfg.query = { ...cfg.query, ...Object.fromEntries(new URLSearchParams(String(args.query))) };
    if (args.size) cfg.size = String(args.size).split('x').map(Number);
    if (args.preroll !== undefined) cfg.preroll = Number(args.preroll);
    // a second cut of the same project at another speed (e.g. a 9:16 short beside the long film)
    if (args.speed !== undefined) cfg.speed = Number(args.speed);
    if (args.workers !== undefined) cfg.workers = args.workers === 'auto' ? 'auto' : Number(args.workers);
    return cfg;
}

/** Keep audio URLs relative to the configured project even if its directory was
 * reached via a different filesystem alias (e.g. /var and /private/var on macOS). */
export function resolveAudioInput(cfg, input) {
    if (!input) return null;
    const candidates = [path.resolve(String(input)), path.resolve(cfg.dir, String(input))];
    const file = candidates.find(candidate => fs.existsSync(candidate));
    if (!file) throw new Error('--audio ' + input + ': no such file');
    if (file.startsWith(cfg.dir + path.sep)) return file;
    const projectFile = candidates[1];
    if (projectFile.startsWith(cfg.dir + path.sep) && fs.existsSync(projectFile) &&
        fs.realpathSync(projectFile) === fs.realpathSync(file)) return projectFile;
    const root = fs.realpathSync(cfg.dir);
    // Resolve directory aliases, retaining the filename of any symlinked asset.
    const actual = path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
    const relative = path.relative(root, actual);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return file;
    return path.join(cfg.dir, relative);
}

// Where Chromium is: PLAYWRIGHT_BROWSERS_PATH, else the folder `vk setup --browsers` saved, else Playwright's default.
useBrowsers();

/** The ffmpeg to run: the ffmpeg-static binary of the kit's (or the project's) install, else `ffmpeg` on PATH. */
export function ffmpegPath(dir) {
    const found = locate('ffmpeg-static', dir);
    if (found) {
        try {
            const file = found.req('ffmpeg-static');
            if (file && fs.existsSync(file)) return file;
        } catch {}
    }
    return 'ffmpeg';
}

/** playwright-core's chromium and the ffmpeg binary, from the kit's own install or else from the project's. */
export function deps(dir) {
    const found = locate('playwright-core', dir);
    if (!found) throw new Error(`playwright-core not found in the kit (${KIT_DIR}) or from ${dir}: run npm install in the kit, then vk doctor`);
    const { chromium } = found.req('playwright-core');
    return { chromium, ffmpeg: ffmpegPath(dir) };
}

/* ------------------------------------------------------------ small helpers */

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const fmtS = (s) => `${s.toFixed(1)}s`;
export const fmtMB = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(2)} GB` : `${(b / 1e6).toFixed(1)} MB`);
export function tc(t) {
    const c = Math.round(Math.max(0, t) * 100); // round first, so 59.996 s reads 01:00.00, not 00:60.00
    const m = Math.floor(c / 6000);
    return `${String(m).padStart(2, '0')}:${((c - m * 6000) / 100).toFixed(2).padStart(5, '0')}`;
}
/** Path for printing: relative to cwd when inside it, absolute otherwise. */
export function shown(p) {
    const r = path.relative(process.cwd(), p);
    return r.startsWith('..') ? p : r || '.';
}
export const sha = (x) => crypto.createHash('sha256').update(typeof x === 'string' ? x : JSON.stringify(x)).digest('hex').slice(0, 16);

export function writeJsonAtomic(file, obj) {
    const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
        fs.writeFileSync(tmp, JSON.stringify(obj, null, 1));
        fs.renameSync(tmp, file);
    } catch (e) {
        fs.rmSync(tmp, { force: true });
        throw e;
    }
}
export function readJson(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

/**
 * Hash of everything that can change the picture: the configured watch paths, the build config, and every file
 * the page actually loaded from the dev server (`files`, which also covers imports from outside the project).
 * Small files by content, big ones by size + mtime.
 */
export function sourceHash(cfg, files = []) {
    const h = crypto.createHash('sha256');
    const skip = new Set(['node_modules', '.git', 'out', 'dist', '.vite']);
    const base = srcRoot(cfg);
    const add = (p, st) => {
        h.update(srcKey(cfg, p));
        h.update(st.size < 2e6 ? fs.readFileSync(p) : `${st.size}:${st.mtimeMs}`);
    };
    const walk = (p) => {
        let st;
        try {
            st = fs.statSync(p);
        } catch {
            return;
        }
        if (st.isDirectory()) {
            for (const n of fs.readdirSync(p).sort()) if (!skip.has(n) && !n.startsWith('.')) walk(path.join(p, n));
        } else add(p, st);
    };
    for (const w of cfg.watch) {
        const p = path.resolve(base, w);
        if (cfg.ownWatch && !fs.existsSync(p)) console.error(`warning: watch path ${w} does not exist`);
        walk(p);
    }
    for (const w of ALWAYS) walk(path.join(base, w));
    for (const f of files) walk(f);
    return h.digest('hex').slice(0, 16);
}

/** Where the sources a render reads live: the project, or the frozen copy an export renders from (lib/snapshot.mjs). */
export const srcRoot = (cfg) => cfg.srcDir || cfg.dir;
/** A source file's name in hashes, the same whether it was read from the project or from its snapshot. */
export function srcKey(cfg, p) {
    if (cfg.srcDir) {
        const rel = path.relative(cfg.srcDir, p);
        if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
    }
    return path.relative(cfg.dir, p);
}

/** Map the dev server URLs a page loaded to files on disk (Vite serves /src/x.ts, /@fs/<abs>, /node_modules/…). */
export function resourceFiles(cfg, urls) {
    const origin = new URL(cfg.url).origin;
    const files = new Set();
    for (const u of urls) {
        let x;
        try {
            x = new URL(u);
        } catch {
            continue;
        }
        if (x.origin !== origin) continue;
        let p = decodeURIComponent(x.pathname);
        if (p.startsWith('/@fs/')) p = p.slice(4);
        else if (p.startsWith('/@') || p.startsWith('/__')) continue; // vite client, react-refresh, virtual modules
        else p = path.join(srcRoot(cfg), p);
        try {
            if (fs.statSync(p).isFile()) files.add(p);
        } catch {}
    }
    return [...files].sort();
}

/** Run async jobs with at most `n` in flight. */
export async function pool(items, n, fn) {
    const out = new Array(items.length);
    let next = 0;
    await Promise.all(
        Array.from({ length: Math.min(n, items.length) }, async () => {
            while (next < items.length) {
                const i = next++;
                out[i] = await fn(items[i], i);
            }
        })
    );
    return out;
}

/** Run a command; resolves { code, out (Buffer), err } whatever the exit code. */
export function exec(cmd, args, opts = {}) {
    return new Promise((res) => {
        const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
        const out = [];
        let err = '';
        p.stdout.on('data', (d) => out.push(d));
        p.stderr.on('data', (d) => (err += d));
        p.on('close', (code) => res({ code, out: Buffer.concat(out), err }));
    });
}

export async function run(cmd, args, opts = {}) {
    const r = await exec(cmd, args, opts);
    if (r.code !== 0) throw new Error(`${path.basename(cmd)} exited ${r.code}: ${r.err.slice(-600)}`);
    return r;
}

export const cores = () => os.cpus().length;
export const freeDiskBytes = (p) => {
    const r = spawnSync('df', ['-k', p], { encoding: 'utf8' });
    const cols = r.stdout.trim().split('\n').pop().split(/\s+/);
    return Number(cols[3]) * 1024;
};

/**
 * Copy a file or a folder to `dst`, as a copy-on-write clone where the file system has them (APFS; Btrfs and XFS
 * through --reflink). Returns { ok, cloned, error }: `cloned` is true only when the copy is known to share its blocks.
 */
export function cloneCopy(src, dst) {
    if (process.platform === 'darwin') {
        const r = spawnSync('cp', ['-c', '-R', '-p', src, dst], { encoding: 'utf8' });
        if (r.status === 0) return { ok: true, cloned: true, error: '' };
    }
    const flags = process.platform === 'linux' ? ['--reflink=auto', '-R', '-p'] : ['-R', '-p'];
    const r = spawnSync('cp', [...flags, src, dst], { encoding: 'utf8' });
    return { ok: r.status === 0, cloned: false, error: (r.stderr || '').trim() };
}

/* ------------------------------------------------------------ one render at a time */

/** Is `pid` still a vk process? (a bare kill(0) would also match an unrelated process that reused the pid) */
function aliveVk(pid) {
    const r = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
    return r.status === 0 && /vk\.mjs/.test(r.stdout);
}

/**
 * Renders that do not take the kit's lock: processes whose command line matches "otherRenders" (a regular expression,
 * from video-kit.json or the workspace defaults). A workspace with older render scripts names them there, and a kit
 * render then says why it is slow.
 */
export function otherRenders(cfg) {
    if (!cfg?.otherRenders) return [];
    let pattern;
    try {
        pattern = new RegExp(String(cfg.otherRenders));
    } catch (e) {
        throw new Error(`"otherRenders" is not a regular expression: ${e.message}`);
    }
    const r = spawnSync('ps', ['-A', '-o', 'pid=,command='], { encoding: 'utf8' });
    return (r.stdout || '')
        .split('\n')
        .filter((l) => pattern.test(l))
        .map((l) => l.trim().slice(0, 110));
}

/**
 * Machine-wide lock so two kit renders (from different sessions) run one after the other instead of fighting
 * over the GPU, the cores and the RAM. Returns release(); a lock whose process is gone is taken over.
 */
export async function renderLock(label) {
    const dir = path.join(os.homedir(), '.cache', 'video-kit');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'render.lock');
    const tmp = `${file}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ pid: process.pid, label, at: new Date().toISOString() }));
    try {
        for (let n = 0; ; n++) {
            try {
                fs.linkSync(tmp, file); // atomic: never seen half-written
                break;
            } catch (e) {
                if (e.code !== 'EEXIST') throw e;
                const o = readJson(file);
                if (!o || !aliveVk(o.pid)) {
                    // take over a dead lock only if it is still the one we read
                    const again = readJson(file);
                    if (JSON.stringify(again) === JSON.stringify(o)) fs.rmSync(file, { force: true });
                    continue;
                }
                if (n === 0) console.log(`waiting for another vk render to finish: ${o.label} (pid ${o.pid}, since ${o.at})`);
                await sleep(2000);
            }
        }
    } finally {
        fs.rmSync(tmp, { force: true });
    }
    const release = () => {
        if (readJson(file)?.pid === process.pid) fs.rmSync(file, { force: true });
    };
    process.on('exit', release);
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => (release(), process.exit(130)));
    return release;
}

/* ------------------------------------------------------------ browser */

export const BROWSER_ARGS = [
    '--force-color-profile=srgb',
    '--hide-scrollbars',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    // macOS: ANGLE on Metal. Elsewhere Chromium picks the backend; on a machine without a GPU (CI, containers) that is
    // SwiftShader, which headless Chromium gives to WebGL only when asked.
    ...(process.platform === 'darwin' ? ['--use-angle=metal'] : ['--enable-unsafe-swiftshader']),
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    // screenshots otherwise wait for the 60 Hz frame tick: 23 → 15 ms per capture on one page, frames byte-identical
    '--disable-frame-rate-limit',
];

export async function launch(chromium) {
    return chromium.launch({ headless: true, args: BROWSER_ARGS });
}

/** Records which canvases got a WebGL context (GPU-bound page or not) and keeps every resource timing entry. */
function initProbe() {
    performance.setResourceTimingBufferSize(100000);
    const orig = HTMLCanvasElement.prototype.getContext;
    window.__vkGL = [];
    HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
        const ctx = orig.call(this, type, ...rest);
        if (ctx && /webgl/i.test(String(type)) && !window.__vkGL.includes(this)) window.__vkGL.push(this);
        return ctx;
    };
}

export function pageUrl(cfg, { t = 0, fps = null, render = true } = {}) {
    const q = new URLSearchParams(cfg.query);
    if (render) q.set('render', '1');
    q.set('t', String(Math.max(0, t)));
    if (fps) q.set('fps', String(fps));
    return `${cfg.url.replace(/\/$/, '')}/?${q}`;
}

let pageErrors = 0;
let firstPageError = '';
/** Page and console errors seen by this process so far (a shot that throws still renders, as an empty stage). */
export const pageErrorReport = () => (pageErrors ? `${pageErrors} page error${pageErrors === 1 ? '' : 's'} while this ran, the first: ${firstPageError}` : '');
/**
 * `track(page, cdp)` runs before the page navigates and its result comes back as `tracker` (see lib/deps.mjs).
 * `onError(text)` receives page errors instead of the default (the first 12 printed to stderr).
 */
export async function openPage(browser, cfg, { t = 0, fps = null, scale = 1, size = [1920, 1080], track = null, onError = null } = {}) {
    const page = await browser.newPage({ viewport: { width: size[0], height: size[1] }, deviceScaleFactor: scale });
    await page.addInitScript(initProbe);
    const report =
        onError ||
        ((s) => {
            if (!pageErrors) firstPageError = s.replace(/\s+/g, ' ').slice(0, 200);
            if (pageErrors++ < 12) console.error(s.slice(0, 300));
        });
    // an uncaught exception, or the dev server failing a request (a dependency being re-bundled, say): what this
    // page draws from then on is not what the sources describe, so a render must not keep it in its cache
    let broken = false;
    const origin = new URL(cfg.url).origin;
    page.on('pageerror', (e) => {
        broken = true;
        report(`[pageerror] ${e.message}`);
    });
    page.on('response', (r) => {
        if (r.status() >= 500 && r.url().startsWith(origin)) broken = true;
    });
    page.on('console', (m) => m.type() === 'error' && report(`[page] ${m.text()}`));
    const cdp = await page.context().newCDPSession(page);
    const tracker = track ? await track(page, cdp) : null;
    const response = await page.goto(pageUrl(cfg, { t, fps }), { waitUntil: 'load' });
    if (response) verifyProject(cfg, response.headers()[PROJECT_HEADER], false);
    await page.waitForFunction(() => window.__director && window.__director.ready, null, { timeout: 180000 });
    // CSS animations run on the virtual clock: freeze the document timeline, the page seeks them per frame
    await cdp.send('Animation.enable');
    await cdp.send('Animation.setPlaybackRate', { playbackRate: 0 });
    const info = await page.evaluate(() => {
        const d = window.__director;
        const vw = innerWidth;
        const vh = innerHeight;
        let gl = 0;
        for (const c of window.__vkGL || []) {
            if (!c.isConnected) continue;
            const r = c.getBoundingClientRect();
            const a = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
            gl = Math.max(gl, a / (vw * vh));
        }
        return { fps: d.fps, total: d.totalFrames, cuts: Array.isArray(d.cuts) ? d.cuts : [], width: d.width, height: d.height, pure: !!d.pure, glCoverage: gl };
    });
    return { page, cdp, info, tracker, broken: () => broken };
}

export const step = (page, f) => page.evaluate((f) => window.__director.setFrame(f), f);

/** Parse pixel dimensions [width, height] from a JPEG (SOF marker) or PNG (IHDR) buffer; null if unrecognized. */
export function imageDimensions(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
    // PNG: 8-byte signature + IHDR chunk (width @ 16, height @ 20)
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
        return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
    }
    // JPEG: SOI (FF D8), then walk markers by segment length until SOF0..SOF15 (skipping DHT/JPG/DAC)
    if (buf[0] === 0xff && buf[1] === 0xd8) {
        let i = 2;
        while (i < buf.length) {
            if (buf[i] !== 0xff) break;
            while (i < buf.length && buf[i] === 0xff) i++;
            if (i >= buf.length) break;
            const m = buf[i++];
            if (m === 0xd9 || m === 0xda) break; // EOI or SOS (scan payload begins)
            if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) continue; // standalone marker without length
            if (i + 2 > buf.length) break;
            const len = buf.readUInt16BE(i);
            if (len < 2 || i + len > buf.length) break;
            if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
                if (len < 7) break;
                return [buf.readUInt16BE(i + 5), buf.readUInt16BE(i + 3)];
            }
            i += len;
        }
    }
    return null;
}

export async function capture(cdp, { format = 'jpeg', quality = 92, size = null, dsf = 1 } = {}) {
    const params = {
        format,
        ...(format === 'jpeg' ? { quality } : {}),
        optimizeForSpeed: true,
        fromSurface: true,
        captureBeyondViewport: false,
    };
    // Keep dsf === 1 on the bare fast path; on dsf !== 1 pass an explicit device-scale clip so a detached CDP session
    // captures native device pixels (e.g. 3840x2160 for 1920x1080 @ dsf=2) instead of downsampling to CSS pixels.
    if (dsf !== 1 && Array.isArray(size) && size.length === 2) {
        params.clip = { x: 0, y: 0, width: size[0], height: size[1], scale: dsf };
    }
    const { data } = await cdp.send('Page.captureScreenshot', params);
    return Buffer.from(data, 'base64');
}

/** Size, timeline and loaded source files of the page, read once from a probe page. */
export async function probeInfo(browser, cfg, { fps = null, track = null } = {}) {
    let size = cfg.size || [1920, 1080];
    let p = await openPage(browser, cfg, { t: 0, fps, size, track });
    if (!cfg.size && p.info.width && p.info.height && (p.info.width !== size[0] || p.info.height !== size[1])) {
        await p.page.close();
        size = [p.info.width, p.info.height];
        p = await openPage(browser, cfg, { t: 0, fps, size, track });
    }
    const urls = await p.page.evaluate(() => performance.getEntriesByType('resource').map((e) => e.name));
    const files = resourceFiles(cfg, urls);
    // the tracker is read while the page is still open (the caller turns it into a description of the sources)
    const tracked = p.tracker ? await p.tracker.take() : null;
    await p.page.close();
    return { ...p.info, size, files, tracked };
}

/**
 * The render clock. Film seconds (what the finished video shows) map to frames at outFps; the page runs at
 * srcFps = outFps / speed for sped-up cuts (rendered on the source clock, encoded at outFps).
 */
export async function probeClock(browser, cfg, { outFps: want = null, fps: forced = null, track = null } = {}) {
    const srcFor = (o) => (forced ? Number(forced) : cfg.speed ? o / cfg.speed : o);
    let info = await probeInfo(browser, cfg, { fps: want ? srcFor(want) : null, track });
    const outFps = want ?? info.fps;
    const srcFps = srcFor(outFps);
    if (Math.abs(info.fps - srcFps) > 1e-9) info = await probeInfo(browser, cfg, { fps: srcFps, track });
    return { info, outFps, srcFps };
}

/**
 * Bound concurrency by available cores, graphics load and memory. At high resolutions
 * each page and encoder retain larger surfaces, so memory can be the limiting factor.
 */
export function pickWorkers(cfg, info, { capSize = null, outSize = null } = {}) {
    if (cfg.workers !== 'auto') return { n: Math.max(1, Number(cfg.workers)), why: 'config' };
    const most = Math.max(1, Math.min(5, Math.floor(cores() / 2)));
    const maxPx = Math.max(capSize ? capSize[0] * capSize[1] : 0, outSize ? outSize[0] * outSize[1] : 0);
    if (maxPx > 3_500_000) {
        const ramGiB = os.totalmem() / 1024 ** 3;
        const memCap = ramGiB <= 20 ? 2 : ramGiB <= 36 ? 3 : 4;
        return { n: Math.max(1, Math.min(memCap, most)), why: `4k mem cap (${Math.round(ramGiB)}GB RAM)` };
    }
    if (info.glCoverage >= 0.5) return { n: Math.min(3, most), why: 'webgl page' };
    return { n: most, why: 'dom page' };
}

/* ------------------------------------------------------------ encoding */

/**
 * Encoder profiles. x264 `slow` measured no better than `veryfast` at these CRFs (same size, same SSIM) while
 * being 3× slower; VideoToolbox runs on the media engine and leaves the CPU to Chromium.
 * `scale` sizes the output only: pages are captured at device scale 1 and ffmpeg resizes. A fractional device
 * scale made Chromium slower, not faster (DOM page, 2/3: 42 fps vs 49 fps at 1).
 */
export const PROFILES = {
    final: { fps: null, scale: 1, codec: 'x264', preset: 'veryfast', crf: 18, jpeg: 95 },
    preview: { fps: 30, scale: 2 / 3, codec: 'vt', q: 58, jpeg: 88 },
    draft: { fps: 15, scale: 0.5, codec: 'vt', q: 50, jpeg: 80 },
};

export function resolveProfile(args) {
    const name = String(args.profile || 'preview');
    const base = PROFILES[name];
    if (!base) throw new Error(`unknown profile ${name} (final | preview | draft)`);
    const p = { name, ...base };
    if (args.codec) p.codec = String(args.codec);
    if (args.crf) p.crf = Number(args.crf);
    if (args.preset) p.preset = String(args.preset);
    if (args.q) p.q = Number(args.q);
    if (args.scale) p.scale = Number(args.scale);
    p.dsf = Number(args.dsf ?? 1);
    if (args.jpeg) p.jpeg = Number(args.jpeg);
    if (p.codec === 'x264') p.preset ??= 'veryfast';
    if (p.codec === 'x264') p.crf ??= 18;
    if (p.codec !== 'x264') p.q ??= 58;
    return p;
}

const encoderSets = new Map();
/** Names of the encoders this ffmpeg build has (asked once per binary). */
export function encoders(ffmpeg) {
    if (!encoderSets.has(ffmpeg)) {
        const r = spawnSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
        const names = new Set();
        for (const line of (r.stdout || '').split('\n')) {
            const m = /^\s[VAS][A-Z.]{5}\s+(\S+)/.exec(line);
            if (m) names.add(m[1]);
        }
        encoderSets.set(ffmpeg, names);
    }
    return encoderSets.get(ffmpeg);
}

/** AAC through AudioToolbox where the build has it (macOS), ffmpeg's own AAC encoder elsewhere. */
export const audioCodec = (ffmpeg) => (encoders(ffmpeg).has('aac_at') ? 'aac_at' : 'aac');

/**
 * The profile as this machine can encode it: the VideoToolbox codecs of the preview and draft profiles fall back to
 * x264 veryfast where ffmpeg has no hardware encoder (Linux), at a CRF near the same quality (q 58 → 23, q 50 → 27).
 */
export function usableProfile(ffmpeg, p) {
    const needs = { vt: 'h264_videotoolbox', 'vt-hevc': 'hevc_videotoolbox' }[p.codec];
    if (!needs || encoders(ffmpeg).has(needs)) return p;
    return { ...p, codec: 'x264', preset: 'veryfast', crf: Math.round(52 - (p.q ?? 58) / 2) };
}

export function encoderArgs(p, W, H, threads, { capSize = null } = {}) {
    const sameSize = Array.isArray(capSize) && capSize[0] === W && capSize[1] === H;
    // Skip Lanczos spatial resampling when capture and output dimensions match; keep explicit pc→tv & bt709 conversion.
    const vf = sameSize
        ? 'scale=in_range=pc:out_range=tv:out_color_matrix=bt709:flags=fast_bilinear,format=yuv420p'
        : `scale=${W}:${H}:flags=lanczos:in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p`;
    const color = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];
    if (p.codec === 'x264') return ['-vf', vf, '-c:v', 'libx264', '-preset', p.preset, '-crf', String(p.crf), '-profile:v', 'high', '-threads', String(threads), ...color];
    if (p.codec === 'vt') return ['-vf', vf, '-c:v', 'h264_videotoolbox', '-q:v', String(p.q), '-profile:v', 'high', ...color];
    if (p.codec === 'vt-hevc') return ['-vf', vf, '-c:v', 'hevc_videotoolbox', '-q:v', String(p.q), '-tag:v', 'hvc1', ...color];
    throw new Error(`unknown codec ${p.codec} (x264 | vt | vt-hevc)`);
}

/** ffmpeg reading JPEG frames on stdin, with bounded non-blocking buffering and early-exit error propagation. */
export function startEncoder(ffmpeg, file, { fps, W, H, profile, threads, capSize = null, maxQueueBytes = 4 * 1024 * 1024 } = {}) {
    // Cap input MJPEG decoder to 1 thread: a single thread decodes hundreds of fps while avoiding 8–10× buffered 4K frames in RAM.
    const args = ['-y', '-loglevel', 'error', '-threads', '1', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-', ...encoderArgs(usableProfile(ffmpeg, profile), W, H, threads, { capSize }), '-f', 'mp4', file];
    const ff = spawn(ffmpeg, args, { stdio: ['pipe', 'ignore', 'inherit'] });
    let closed = false;
    let exitErr = null;
    let bytes = 0;
    let waits = 0;
    let waitMs = 0;
    const waiters = new Set();
    const failAll = (err) => {
        if (!exitErr) exitErr = err;
        for (const w of waiters) w.reject(exitErr);
        waiters.clear();
    };
    // Prevent unhandled EPIPE if ffmpeg exits before stdin is closed; surface it on the next write/end.
    ff.stdin.on('error', (err) => failAll(err));
    const done = new Promise((res, rej) => {
        ff.on('error', (err) => {
            closed = true;
            failAll(err);
            rej(err);
        });
        ff.on('close', (c, sig) => {
            closed = true;
            if (c === 0) {
                for (const w of waiters) w.resolve();
                waiters.clear();
                res();
            } else {
                const err = new Error(`ffmpeg exited ${c ?? sig} on ${path.basename(file)}`);
                failAll(err);
                rej(err);
            }
        });
    });
    // Avoid unhandled rejection if write() throws before the caller reaches end().
    done.catch(() => {});

    const write = async (buf) => {
        if (exitErr) throw exitErr;
        if (closed) throw new Error(`ffmpeg already exited on ${path.basename(file)}`);
        bytes += buf.length;
        const ok = ff.stdin.write(buf);
        // A single 100–350 KB JPEG exceeds Node's default 16 KB pipe highWaterMark; only pause when buffered backlog
        // reaches maxQueueBytes so ffmpeg encoding overlaps with the next frame's step/capture without unbounded RAM.
        if (!ok && ff.stdin.writableLength >= maxQueueBytes) {
            waits++;
            const tw = performance.now();
            await new Promise((resolve, reject) => {
                if (exitErr) return reject(exitErr);
                if (closed) return resolve();
                const entry = {
                    resolve: () => {
                        ff.stdin.off('drain', onDrain);
                        waiters.delete(entry);
                        resolve();
                    },
                    reject: (err) => {
                        ff.stdin.off('drain', onDrain);
                        waiters.delete(entry);
                        reject(err);
                    },
                };
                const onDrain = () => entry.resolve();
                waiters.add(entry);
                ff.stdin.once('drain', onDrain);
            });
            waitMs += performance.now() - tw;
        }
    };
    const end = async () => {
        if (!closed && !ff.stdin.destroyed) ff.stdin.end();
        await done;
    };
    const kill = () => {
        if (!closed) ff.kill('SIGKILL');
    };
    return {
        write,
        end,
        kill,
        get bytes() {
            return bytes;
        },
        get waits() {
            return waits;
        },
        get waitMs() {
            return waitMs;
        },
    };
}
