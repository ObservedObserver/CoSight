import type { Browser } from 'playwright-core';
import type { CliArgs, ProjectConfig, Clock } from '../types/project.js';
/**
 * vk stills 1.2,4.5,1:30   — stills at these film times (as in the finished video), laid out in labelled contact
 *                            sheets (12 per sheet; one sheet unless you ask for more than 12).
 * vk probe --t 12.5 --js "expr" [--shot [file.png]]   — evaluate in the page at that instant (JSON), optional PNG.
 *
 *   --full     full-size PNGs (text-sharpness checks); default is JPEG q90
 *   --dir D    output dir (default <out>/stills)      --label L   file prefix (default "still")
 *   --scale S  device scale (e.g. 0.5 for quick layout checks)
 *
 * Frames are taken on the final render's clock (fps ÷ speed for sped-up cuts), so a still is the frame the final
 * render shows. Every still starts from (t − preroll) and steps forward frame by frame; a still more than
 * 2 × preroll after the previous one reloads the page instead of stepping through the gap. Pages whose frames are
 * pure functions of time (preroll 0) jump straight to t.
 */
import fs from 'node:fs';
import path from 'node:path';
import { capture, deps, fmtS, launch, loadConfig, openPage, pageUrl, parseTime, parseTimes, pickWorkers, probeClock, shown, step, tc } from './lib/core.mjs';
import { layoutFor, writeSheets } from './lib/sheetpage.mjs';
import { frameAt } from '../templates/vk-timeline.mjs';

/** A page positioned on the timeline; `at(f)` brings it to frame f the cheapest exact way. */
function cursor(browser: Browser, cfg: ProjectConfig, clock: Clock, scale: number) {
    const { info, srcFps } = clock;
    const pure = info.pure || cfg.preroll === 0;
    const pre = pure ? 0 : Math.round(cfg.preroll * srcFps);
    let p: Awaited<ReturnType<typeof openPage>> | null = null;
    let cur = -1;
    return {
        async at(f: number) {
            if (!p) {
                p = await openPage(browser, cfg, { t: Math.max(0, f - pre) / srcFps, fps: srcFps, scale, size: info.size });
                cur = Math.max(0, f - pre);
            } else if (!pure && (f < cur || f - cur > 2 * pre)) {
                await p.page.goto(pageUrl(cfg, { t: Math.max(0, f - pre) / srcFps, fps: srcFps }), { waitUntil: 'load' });
                await p.page.waitForFunction(() => window.__director && window.__director.ready, null, { timeout: 180000 });
                await p.cdp.send('Animation.enable');
                await p.cdp.send('Animation.setPlaybackRate', { playbackRate: 0 });
                cur = Math.max(0, f - pre);
            }
            if (pure) await step(p.page, f);
            else for (; cur <= f; cur++) await step(p.page, cur);
            cur = f + 1;
            return p;
        },
        async close() {
            if (p) await p.page.close();
        },
    };
}

/** Film seconds → render frame, clamped to the frames a render actually contains. */
function stillFrame(t: number, { info, srcFps, outFps }: Clock) {
    // Warn at the first time that would round past the final frame.
    if (t * outFps >= info.total - 0.5) console.error(`warning: ${t}s is past the end of the film (${(info.total / outFps).toFixed(2)} s); using the last frame`);
    return frameAt(t, { sourceFps: srcFps, outputFps: outFps, lead: 0, totalFrames: info.total });
}

export async function stills(args: CliArgs) {
    const cfg = loadConfig(args);
    const { chromium } = deps(cfg.dir);
    const times = parseTimes(args._[0] ?? args.t ?? '', 'still time').sort((a, b) => a - b);
    if (!times.length) throw new Error('usage: vk stills 1.2,4.5,1:30');
    const t0 = Date.now();
    const browser = await launch(chromium);
    try {
        const clock = await probeClock(browser, cfg, { outFps: cfg.fps ?? null });
        const { info } = clock;
        const scale = Number(args.scale ?? 1);
        const dir = path.resolve(cfg.dir, String(args.dir ?? path.join(cfg.out, 'stills')));
        const label = String(args.label ?? 'still');
        fs.mkdirSync(dir, { recursive: true });
        const full = Boolean(args.full);
        // a few pages in parallel on DOM pages (each still costs ~preroll seconds of stepping); one on GPU-bound pages
        const lanes = Math.min(times.length, pickWorkers({ ...cfg, workers: cfg.workers === 'auto' ? 'auto' : Math.min(4, cfg.workers) }, info).n, 4);
        const groups = Array.from({ length: lanes }, (_, k) => times.slice(Math.floor((k * times.length) / lanes), Math.floor(((k + 1) * times.length) / lanes)));
        const shots: { t: number; buf: Buffer }[] = [];
        await Promise.all(
            groups.map(async (g) => {
                const c = cursor(browser, cfg, clock, scale);
                try {
                    for (const t of g) {
                        const p = await c.at(stillFrame(t, clock));
                        const buf = await capture(p.cdp, full ? { format: 'png', size: info.size, dsf: scale } : { quality: 90, size: info.size, dsf: scale });
                        fs.writeFileSync(path.join(dir, `${label}-${t.toFixed(3)}.${full ? 'png' : 'jpg'}`), buf);
                        shots.push({ t, buf });
                    }
                } finally {
                    await c.close();
                }
            })
        );
        shots.sort((a, b) => a.t - b.t);
        const lay = layoutFor(info.size[0], info.size[1]);
        const sheets = await writeSheets(browser, shots.map((s) => ({ buf: s.buf, label: `${tc(s.t)}  (${s.t}s)` })), {
            file: path.join(dir, `${label}-sheet.jpg`),
            ...lay,
            perSheet: 12,
        });
        console.log(`stills: ${shots.length} at ${info.size.join('x')} in ${fmtS((Date.now() - t0) / 1000)} → ${sheets.length > 1 ? `${sheets.length} sheets ` : 'sheet '}${sheets.map((f) => shown(f)).join(', ')}  (frames in ${shown(dir)}/)`);
    } finally {
        await browser.close();
    }
}

export async function probe(args: CliArgs) {
    const cfg = loadConfig(args);
    const { chromium } = deps(cfg.dir);
    const t = parseTime(args.t ?? 0, '--t');
    const browser = await launch(chromium);
    try {
        const clock = await probeClock(browser, cfg, { outFps: cfg.fps ?? null });
        const c = cursor(browser, cfg, clock, 1);
        const p = await c.at(stillFrame(t, clock));
        if (args.js) {
            // indirect eval: global scope; a returned promise is awaited by playwright
            const v = await p.page.evaluate((src: string) => (0, eval)(src), String(args.js));
            const s = JSON.stringify(v, null, 1) ?? 'undefined';
            console.log(s.length > 4000 ? `${s.slice(0, 4000)}\n… (${s.length} chars)` : s);
        }
        if (args.shot) {
            const file = path.resolve(cfg.dir, typeof args.shot === 'string' ? args.shot : path.join(cfg.out, `probe-${t.toFixed(3)}.png`));
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, await capture(p.cdp, { format: 'png' }));
            console.log(shown(file));
        }
        await c.close();
    } finally {
        await browser.close();
    }
}
