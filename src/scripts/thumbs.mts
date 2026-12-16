import { errorMessage } from './lib/errors.mjs';
import type { Browser } from 'playwright-core';
import type { CliArgs, ProjectConfig, Clock } from '../types/project.js';
// vk thumbs [--every 4] [--width 240] [--force] — film-time sprites for the review timeline.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { renderGuard } from './lib/resources.mjs';
import { capture, deps, launch, loadConfig, openPage, otherRenders, pickWorkers, pool, probeClock, run, step, writeJsonAtomic } from './lib/core.mjs';
import { reviewFingerprint } from './lib/review-rounds.mjs';
import { claimThumbs, readThumbs, thumbsDir } from './lib/review-thumbs.mjs';
import { frameAt } from '../templates/vk-timeline.mjs';

const cols = 10;
const perSheet = 100;
const defaultEvery = (duration: number) => duration <= 1200 ? 4 : Math.max(4, Math.ceil(duration / 400));
const frameFile = (tmp: string, k: number | string) => path.join(tmp, `frame-${k}.jpg`);

async function captureFrames(browser: Browser, cfg: ProjectConfig, { info, srcFps, outFps }: Clock, every: number, count: number, tmp: string, guard: ReturnType<typeof renderGuard>) {
    guard.check(true);
    const lanes = guard.limited ? 1 : Math.min(count, otherRenders(cfg).length ? 1 : 3, pickWorkers(cfg, info, { capSize: info.size }).n);
    const groups = Array.from({ length: lanes }, (_, n) => ({
        first: Math.floor(n * count / lanes), end: Math.floor((n + 1) * count / lanes),
    }));
    const timebase = { sourceFps: srcFps, outputFps: outFps, lead: 0, totalFrames: info.total };
    const target = (k: number) => frameAt((k + 0.5) * every, timebase);
    const walk = !info.pure && cfg.preroll !== 0;
    const stride = Math.max(1, Math.round(outFps / 4));
    const missing: number[] = [];
    let firstError;
    await pool(groups, lanes, async ({ first, end }) => {
        const start = Math.max(0, target(first) - (walk ? Math.round(cfg.preroll * srcFps) : 0));
        let error;
        let p;
        try {
            p = await openPage(browser, cfg, { t: start / srcFps, fps: srcFps, size: info.size, onError: (message: string) => { error = message; } });
        } catch (e) {
            firstError ??= errorMessage(e);
            for (let k = first; k < end; k++) missing.push(k);
            return;
        }
        try {
            let next = start;
            for (let k = first; k < end; k++) {
                guard.checkScan(lanes);
                const f = target(k);
                let buf;
                try {
                    // Warm up once per chunk. Keep the state advancing between captures, always
                    // landing on the native film frame even when a midpoint falls between coarse steps.
                    if (walk) for (; next < f; next += stride) await step(p.page, next);
                    await step(p.page, f);
                    if (!error) buf = await capture(p.cdp, { quality: 84 });
                } catch (e) {
                    error = errorMessage(e);
                }
                if (buf && !error) fs.writeFileSync(frameFile(tmp, k), buf);
                else {
                    firstError ??= error;
                    missing.push(k);
                }
                error = null;
                next = f + stride;
            }
        } finally {
            await p.page.close().catch(() => {});
        }
    });
    return { missing, firstError };
}

export async function writeThumbSheets(ffmpeg: string, tmp: string, count: number, [w, h]: number[], missing: number[]) {
    if (missing.length) {
        // Match the screenshot's dimensions and chroma format, so the tile filter keeps its
        // accumulated rows when a black frame falls in the middle of an image sequence.
        const failed = new Set(missing);
        let example = 0;
        while (failed.has(example)) example++;
        const black = path.join(tmp, 'black.jpg');
        await run(ffmpeg, ['-loglevel', 'error', '-i', frameFile(tmp, example), '-vf', 'lutyuv=y=0:u=128:v=128', '-frames:v', '1', black]);
        for (const k of missing) fs.linkSync(black, frameFile(tmp, k));
    }
    const sheets: string[] = [];
    for (let first = 0; first < count; first += perSheet) {
        const n = Math.min(perSheet, count - first);
        const rows = Math.ceil(n / cols);
        const file = path.join(tmp, 'sheet.jpg');
        await run(ffmpeg, ['-loglevel', 'error', '-start_number', String(first), '-i', frameFile(tmp, '%d'),
            '-vf', `scale=${w}:${h}:flags=area,setsar=1,format=yuvj444p,tile=${cols}x${rows}`,
            '-frames:v', '1', '-q:v', '4', file]);
        const hash = createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);
        const name = `sprite-${hash}-${sheets.length}.jpg`;
        fs.renameSync(file, path.join(tmp, name));
        sheets.push(name);
    }
    return sheets;
}

export default async function thumbs(args: CliArgs) {
    const t0 = Date.now();
    const cfg = loadConfig(args);
    const job = process.env.VK_THUMBS_JOB && JSON.parse(process.env.VK_THUMBS_JOB);
    if (job) Object.assign(cfg, { query: job.query, speed: job.speed });
    const width = Number(args.width ?? 240);
    const speed = Number(cfg.speed ?? 1);
    const interval = args.every === undefined ? null : Number(args.every);
    if (!Number.isSafeInteger(width) || width < 1 || args.width === true) throw new Error('--width must be a positive integer');
    if (interval !== null && (!Number.isFinite(interval) || interval <= 0 || args.every === true)) throw new Error('--every must be a positive number');
    if (!Number.isFinite(speed) || speed <= 0) throw new Error('--speed must be a positive number');

    const dir = thumbsDir(cfg);
    const lock = claimThumbs(cfg, job?.token);
    if (!lock) {
        console.log('thumbs: build already in progress');
        return;
    }
    let tmp;
    try {
        const previous = readThumbs(cfg);
        if (!args.force && previous && !previous.stale && previous.cell[0] === width && previous.every === (interval ?? defaultEvery(previous.duration))) {
            console.log(`thumbs: up to date · ${previous.count} frames`);
            return;
        }
        const fingerprint = reviewFingerprint(cfg, null);
        const { chromium, ffmpeg } = deps(cfg.dir);
        const guard = renderGuard(cfg.dir, dir);
        guard.check();
        const browser = await launch(chromium);
        let duration, every, count, cell, missing, firstError;
        try {
            const clock = await probeClock(browser, cfg, { outFps: cfg.fps ?? null });
            duration = clock.info.total / clock.outFps;
            every = interval ?? defaultEvery(duration);
            count = Math.ceil(duration / every);
            if (!Number.isSafeInteger(count) || count < 1) throw new Error('invalid thumbnail count for this film and interval');
            const [w, h] = clock.info.size;
            cell = [width, Math.max(2, 2 * Math.round(width * h / w / 2))];
            tmp = fs.mkdtempSync(path.join(dir, '.capture-'));
            ({ missing, firstError } = await captureFrames(browser, cfg, clock, every, count, tmp, guard));
        } finally {
            await browser.close();
        }
        if (missing.length === count) throw new Error(`no frames captured · ${count} failed${firstError ? ' · ' + firstError : ''}`);
        guard.check(true);
        const sheets = await writeThumbSheets(ffmpeg, tmp, count, cell, missing);
        if (!lock.owned()) throw new Error('thumbnail build lock expired during capture');
        for (const name of sheets) fs.renameSync(path.join(tmp, name), path.join(dir, name));
        writeJsonAtomic(path.join(dir, 'index.json'), {
            version: 1, fingerprint, generatedAt: new Date().toISOString(), query: cfg.query, speed, duration, every, count, cell, cols, perSheet, sheets,
        });
        for (const name of fs.readdirSync(dir)) {
            if (/^sprite-[\w-]+\.jpg$/.test(name) && !sheets.includes(name)) fs.unlinkSync(path.join(dir, name));
        }
        console.log(`thumbs: ${count} frames every ${every} s · ${sheets.length} sheet${sheets.length === 1 ? '' : 's'} · ${((Date.now() - t0) / 1000).toFixed(1)} s` +
            (missing.length ? ` · ${missing.length} failed` : ''));
    } finally {
        try {
            if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
        } finally {
            lock.release();
        }
    }
}
