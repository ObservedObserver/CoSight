import type { CliArgs } from '../types/project.js';
/**
 * vk check [--audio mix.wav] [--from 30 --to 1:10]   walk the film without rendering it and report problems
 *
 *   --fps N    samples per film second (default 5)     --min S   shortest blank stretch reported (default 1 s)
 *
 * Steps the live page through the whole film at a few frames per second, on several pages at once, and reports
 *   - page errors and console errors, with the film time they first appeared at (a shot that throws),
 *   - blank stretches: frames with nothing drawn in their upper four fifths, not even a thin line (a shot that
 *     drew nothing while the subtitles and the chapter bar carried on), called black when the whole frame is dark,
 *   - with --audio, a mix that is shorter or longer than the picture.
 * One summary line, then one line per problem; exits 2 when there is any. No MP4 is written: this is the check to
 * run on a draft before showing it, in place of rendering a final and running blackdetect on it.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { renderGuard } from './lib/resources.mjs';
import { capture, deps, exec, fmtS, launch, loadConfig, openPage, parseTime, pickWorkers, probeClock, step, tc } from './lib/core.mjs';

const TW = 320;
const TH = 180;

/** ffmpeg turning JPEG frames on stdin into 320×180 grey thumbnails; `each(pixels)` is called once per frame. */
function thumbs(ffmpeg: string, each: (px: Buffer) => void) {
    const ff = spawn(ffmpeg, ['-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-i', '-', '-vf', `scale=${TW}:${TH}:flags=area,format=gray`, '-f', 'rawvideo', '-'], { stdio: ['pipe', 'pipe', 'inherit'] });
    let pend = Buffer.alloc(0);
    ff.stdout.on('data', (d) => {
        pend = pend.length ? Buffer.concat([pend, d]) : d;
        for (; pend.length >= TW * TH; pend = pend.subarray(TW * TH)) each(pend.subarray(0, TW * TH));
    });
    const done = new Promise<void>((res, rej) => ff.on('close', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg exited ${c}`)))));
    // An interrupted scan kills ffmpeg instead of awaiting end().
    done.catch(() => {});
    return {
        write: async (buf: Buffer) => {
            if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
        },
        end: async () => {
            ff.stdin.end();
            await done;
        },
        kill: () => ff.kill('SIGKILL'),
    };
}

/**
 * 'black' | 'blank' | null for one grey thumbnail. Drawn content has edges, however thin its lines; a background
 * (flat, graded or grainy) has none at this size. The stage is everything above the bottom fifth, where
 * subtitles, notes and the chapter bar live.
 */
function judge(px: Buffer) {
    const rows = Math.round(TH * 0.8);
    let edges = 0;
    for (let y = 0; y < rows - 1 && edges < 12; y++) {
        for (let x = 0, i = y * TW; x < TW - 1; x++, i++) if (Math.abs(px[i] - px[i + 1]) > 12 || Math.abs(px[i] - px[i + TW]) > 12) edges++;
    }
    if (edges >= 12) return null;
    let dark = 0;
    for (const v of px) if (v < 26) dark++;
    return dark / px.length >= 0.98 ? 'black' : 'blank';
}

async function duration(ffmpeg: string, file: string) {
    const { err } = await exec(ffmpeg, ['-hide_banner', '-i', file]);
    const d = err.match(/Duration: (\d+):(\d+):([\d.]+)/);
    return d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : null;
}

export default async function check(args: CliArgs) {
    const cfg = loadConfig(args);
    const { chromium, ffmpeg } = deps(cfg.dir);
    const rate = Number(args.fps ?? 5);
    const minS = Number(args.min ?? 1);
    if (!(rate > 0 && rate <= 60)) throw new Error(`--fps must be between 0 and 60 (got ${args.fps})`);
    const t0 = Date.now();
    const guard = renderGuard(cfg.dir, cfg.dir);
    guard.check();
    const browser = await launch(chromium);
    try {
        const { info, outFps, srcFps } = await probeClock(browser, cfg, { outFps: rate });
        const from = Math.round((args.from !== undefined ? parseTime(args.from, '--from') : 0) * outFps);
        const to = Math.min(info.total, args.to !== undefined ? Math.round(parseTime(args.to, '--to') * outFps) : info.total);
        if (!(from >= 0 && from < to)) throw new Error(`empty range (film is ${(info.total / outFps).toFixed(2)} s)`);
        const pre = info.pure || cfg.preroll === 0 ? 0 : Math.round(cfg.preroll * srcFps);
        guard.check(true);
        const lanes = guard.limited ? 1 : Math.max(1, Math.min(pickWorkers(cfg, info).n, Math.ceil((to - from) / (10 * rate))));
        const errors = new Map<string, { t: number; n: number }>(); // text → { t (film s), n }
        const verdict = new Array<ReturnType<typeof judge>>(to - from).fill(null);
        await Promise.all(
            Array.from({ length: lanes }, async (_, k) => {
                const a = from + Math.floor(((to - from) * k) / lanes);
                const b = from + Math.floor(((to - from) * (k + 1)) / lanes);
                let cur = a;
                const onError = (text: string) => {
                    const key = text.replace(/\s+/g, ' ').slice(0, 200);
                    const e = errors.get(key);
                    if (e) {
                        e.n++;
                        e.t = Math.min(e.t, cur / outFps);
                    } else errors.set(key, { t: cur / outFps, n: 1 });
                };
                const start = Math.max(0, a - pre);
                const { page, cdp } = await openPage(browser, cfg, { t: start / srcFps, fps: srcFps, size: info.size, onError });
                let n = 0;
                const th = thumbs(ffmpeg, (px) => {
                    if (a + n < b) verdict[a - from + n] = judge(px);
                    n++;
                });
                try {
                    for (let f = start; f < a; f++) await step(page, f);
                    for (let f = a; f < b; f++) {
                        guard.checkScan(lanes);
                        cur = f;
                        await step(page, f);
                        await th.write(await capture(cdp, { quality: 70 }));
                    }
                    await th.end();
                } catch (e) {
                    th.kill();
                    throw e;
                } finally {
                    await page.close();
                }
            })
        );

        const problems = [];
        for (const [text, e] of [...errors].sort((x, y) => x[1].t - y[1].t)) problems.push(`error at ${tc(e.t)}${e.n > 1 ? ` (×${e.n})` : ''}: ${text}`);
        for (let i = 0; i < verdict.length; ) {
            if (!verdict[i]) {
                i++;
                continue;
            }
            let j = i;
            let black = true;
            for (; j < verdict.length && verdict[j]; j++) black &&= verdict[j] === 'black';
            const len = (j - i) / outFps;
            if (len >= minS) problems.push(`${black ? 'black' : 'blank stage'} ${tc((from + i) / outFps)}–${tc((from + j) / outFps)} (${len.toFixed(1)} s)`);
            i = j;
        }
        if (args.audio) {
            const p = [path.resolve(String(args.audio)), path.resolve(cfg.dir, String(args.audio))].find((x) => fs.existsSync(x));
            if (!p) throw new Error(`--audio ${args.audio}: no such file`);
            const d = await duration(ffmpeg, p);
            const film = info.total / outFps;
            if (d !== null && Math.abs(d - film) > 0.5) problems.push(`audio is ${tc(d)} long, the picture ${tc(film)} (${d > film ? 'the sound is cut off' : 'the end is silent'})`);
        }
        const shown = problems.slice(0, 30);
        console.log(
            `check: ${tc((to - from) / outFps)} of film at ${rate} fps on ${lanes} page${lanes === 1 ? '' : 's'} in ${fmtS((Date.now() - t0) / 1000)} · ` +
                (problems.length ? `${problems.length} problem${problems.length === 1 ? '' : 's'}` : `no page errors, no blank stretch of ${minS} s or more`) +
                shown.map((p) => `\n  ${p}`).join('') +
                (problems.length > shown.length ? `\n  … and ${problems.length - shown.length} more` : '')
        );
        if (problems.length) process.exitCode = 2;
    } finally {
        await browser.close();
    }
}
