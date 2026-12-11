#!/usr/bin/env node
/**
 * Measure the compare view on a project supplied by the caller. Not a pass/fail test.
 *
 *   node tests/measure-trees.mjs --project <project> [--query comp=film] [--at 30,120,300] [--seconds 4] [--no-scan]
 *
 * It starts its own dev server for the project (this kit checkout's plugin, a free port, a dependency cache in a temp
 * folder: the project's running server and the shared Vite cache are not touched), freezes the project into a
 * checkpoint and measures
 *   1. the child server: time until the checkpoint's page is ready, memory of the server process before and after;
 *   2. playing two versions at once: frames per second reached with one page and with two, and how long one frame takes;
 *   3. the noise floor of picture fingerprints: the live page and its identical checkpoint scanned separately should
 *      not differ in a single cell.
 * The checkpoint is removed again if this run created it. Do not run it while a render is running (it measures speed).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.VK_KIT_DEV = KIT;   // the project's vite.config imports the installed kit's plugin, which hands over to this one
const { BROWSER_ARGS, deps, loadConfig, otherRenders, parseArgs } = await import(path.join(KIT, 'scripts/lib/core.mjs'));
const { createCheckpoint, pruneCheckpoints } = await import(path.join(KIT, 'scripts/lib/trees.mjs'));
const { scanFilm, frameBytes } = await import(path.join(KIT, 'scripts/lib/fingerprint.mjs'));
const { frameDiff } = await import(path.join(KIT, 'scripts/lib/diff.mjs'));

const args = parseArgs(process.argv.slice(2));
const cfg = loadConfig(args);
if (otherRenders(cfg).length) { console.error('a render is running on this machine: speed numbers would be wrong. Try again later.'); process.exit(1); }
const req = createRequire(path.join(cfg.dir, 'package.json'));
const vite = await import(pathToFileURL(req.resolve('vite')).href);
const { chromium, ffmpeg } = deps(cfg.dir);
const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vk-measure-'));
const rss = () => Math.round(process.memoryUsage().rss / 1e6);
const out = { project: path.relative(path.resolve(KIT, '../../..'), cfg.dir), query: cfg.query };

const cp = createCheckpoint(cfg.dir, { reason: 'measure-trees' });
const configFile = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs'].map((n) => path.join(cfg.dir, n)).find((f) => fs.existsSync(f));
const server = await vite.createServer({
    configFile, root: cfg.dir, cacheDir: path.join(tmp, 'node_modules', '.vite'), clearScreen: false, logLevel: 'error',
    server: { port: 9100 + Math.floor(Math.random() * 700), strictPort: false, open: false },
});
await server.listen();
const origin = `http://localhost:${server.config.server.port}`;
const treeBase = `/__vk/tree/${cp.id}`;
const q = new URLSearchParams({ ...cfg.query, render: '1' });
const speed = cfg.speed || 1, pageFps = (cfg.fps ?? 60) / speed;
if (cfg.speed) q.set('fps', String(pageFps));

try {
    /* 1. the child server */
    {
        const browser = await chromium.launch({ headless: true, args: BROWSER_ARGS });
        const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
        const ready = async (url) => { const t0 = performance.now(); await page.goto(url, { waitUntil: 'load' }); await page.waitForFunction(() => window.__director?.ready, null, { timeout: 180000 }); return Math.round(performance.now() - t0); };
        const main1 = await ready(`${origin}/?${q}&t=0`);
        const main2 = await ready(`${origin}/?${q}&t=0`);
        const before = rss();
        const tree1 = await ready(`${origin}${treeBase}/?${q}&t=0`);
        const modules = await page.evaluate(() => performance.getEntriesByType('resource').length);
        const tree2 = await ready(`${origin}${treeBase}/?${q}&t=0`);
        out.child = { mainFirstLoadMs: main1, mainReloadMs: main2, treeFirstLoadMs: tree1, treeReloadMs: tree2, requests: modules, serverRssBeforeMB: before, serverRssAfterMB: rss() };
        await browser.close();
    }

    /* 2. two versions playing at once */
    {
        const browser = await chromium.launch({ headless: true, args: BROWSER_ARGS.filter((a) => a !== '--disable-frame-rate-limit') });
        const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message.slice(0, 160)));
        // the host page has to be on the server's origin to reach into the iframes
        await page.goto(`${origin}/__vk/trees`);
        await page.evaluate(([a, b]) => {
            document.body.innerHTML = '<style>body{margin:0;background:#08090a} .cell{position:absolute;top:0;width:640px;height:360px;overflow:hidden} iframe{width:1920px;height:1080px;border:0;transform:scale(.3333);transform-origin:0 0}</style><div class="cell" style="left:0"><iframe id="a"></iframe></div><div class="cell" style="left:660px"><iframe id="b"></iframe></div>';
            document.getElementById('a').src = a; document.getElementById('b').src = b;
        }, [`${origin}/?${q}&t=0`, `${origin}${treeBase}/?${q}&t=0`]);
        await page.waitForFunction(() => ['a', 'b'].every((id) => document.getElementById(id).contentWindow.__director?.ready), null, { timeout: 180000 });
        const total = await page.evaluate(() => { const d = document.getElementById('a').contentWindow.__director; return d.totalFrames / d.fps; });
        const seconds = Number(args.seconds ?? 4);
        const at = args.at ? String(args.at).split(',').map(Number) : [0.06, 0.2, 0.38, 0.55, 0.72, 0.9].map((k) => Math.round(total * k));
        out.playback = { filmSeconds: Math.round(total * 10) / 10, pageFps, windowSeconds: seconds, at: [] };
        for (const t of at) {
            const row = { t };
            for (const mode of ['one', 'two']) {
                row[mode] = await page.evaluate(async ([t, seconds, mode]) => {
                    const A = document.getElementById('a').contentWindow.__director, B = document.getElementById('b').contentWindow.__director;
                    const fps = A.fps, f0 = Math.round(t * fps);
                    await Promise.all([A.setFrame(f0), B.setFrame(f0)]);
                    // the review page's loop: on each display frame show the film frame the clock is at, unless the last one is still being drawn
                    let busy = false, shown = 0, last = -1, ticks = 0;
                    const cost = [];
                    const start = performance.now();
                    await new Promise((done) => {
                        const tick = () => {
                            const el = (performance.now() - start) / 1000;
                            if (el >= seconds) return done();
                            ticks++;
                            const f = f0 + Math.round(el * fps);
                            if (!busy && f !== last) {
                                busy = true; last = f;
                                const s = performance.now();
                                (mode === 'two' ? Promise.all([A.setFrame(f), B.setFrame(f)]) : Promise.resolve(A.setFrame(f))).then(() => { cost.push(performance.now() - s); shown++; busy = false; });
                            }
                            requestAnimationFrame(tick);
                        };
                        requestAnimationFrame(tick);
                    });
                    cost.sort((x, y) => x - y);
                    const pick = (p) => +(cost[Math.min(cost.length - 1, Math.floor(cost.length * p))] ?? 0).toFixed(1);
                    return { fps: +(shown / seconds).toFixed(1), displayFps: +(ticks / seconds).toFixed(1), frameMsP50: pick(0.5), frameMsP95: pick(0.95) };
                }, [t, seconds, mode]);
            }
            out.playback.at.push(row);
        }
        // seeking the other side on demand (the fallback when two live pages are too slow): one setFrame far away
        out.playback.seekMs = await page.evaluate(async (ts) => {
            const B = document.getElementById('b').contentWindow.__director, costs = [];
            for (const t of ts) { const s = performance.now(); await B.setFrame(Math.round(t * B.fps)); costs.push(+(performance.now() - s).toFixed(1)); }
            return costs;
        }, at.slice().reverse());
        out.playback.pageErrors = errors.slice(0, 5);
        await browser.close();
    }

    /* 3. fingerprint noise floor: live page and its identical checkpoint */
    if (!args['no-scan']) {
        const browser = await chromium.launch({ headless: true, args: BROWSER_ARGS });
        const t0 = Date.now();
        const live = await scanFilm(browser, { ...cfg, url: origin }, { ffmpeg });
        const t1 = Date.now();
        const tree = await scanFilm(browser, { ...cfg, url: origin + treeBase }, { ffmpeg });
        await browser.close();
        const cells = live.w * live.h, size = frameBytes(live.w, live.h), mask = new Uint8Array(cells);
        const floor = { scanLiveS: +((t1 - t0) / 1000).toFixed(1), scanTreeS: +((Date.now() - t1) / 1000).toFixed(1), frames: live.frames, sameLength: live.frames === tree.frames, rawMB: +(live.data.length / 1e6).toFixed(1) };
        for (const [name, o] of [['strict', { luma: 1, chroma: 1 }], ['soft', { luma: 9, chroma: 7 }]]) {
            let framesHit = 0, worst = 0, first = null;
            for (let i = 0; i < Math.min(live.frames, tree.frames); i++) {
                mask.fill(0);
                const n = frameDiff(live, i, tree, i, mask, o);
                if (n) { framesHit++; if (n > worst) worst = n; if (first === null) first = +(i / live.rate).toFixed(1); }
            }
            floor[name] = { framesDiffering: framesHit, worstCells: worst, firstAt: first };
        }
        floor.byteIdentical = live.data.equals(tree.data);
        floor.liveErrors = live.errors.length; floor.treeErrors = tree.errors.length; floor.frameBytes = size;
        out.noiseFloor = floor;
    }
} finally {
    await server.close();
    if (cp.created) pruneCheckpoints(cfg.dir, (c) => c.id !== cp.id);
    else console.error(`note: checkpoint ${cp.id} existed before this run and was left in place`);
    fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(JSON.stringify(out, null, 1));
process.exit(0);
