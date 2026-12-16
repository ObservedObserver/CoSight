import type { Browser, Page } from 'playwright-core';
import type { Structure, Fingerprint } from '../../types/comparison.js';
import type { ProjectConfig } from '../../types/project.js';
import { msg } from './i18n.mjs';
/**
 * Picture fingerprints: a film walked at a few frames per second, each frame kept as a small YUV picture.
 * Comparing two versions of a film is then comparing two fingerprints cell by cell (lib/diff.mjs), with no MP4 and no
 * render cache involved.
 *
 *   scanFilm(browser, cfg, { rate, lanes })  → fingerprint { rate, w, h, frames, duration, cuts, errors, data, soft, softRects }
 *   readStructure(browser, cfg)              → the film's own shot list, voice lines, subtitles… in film seconds
 *   saveFingerprint / loadFingerprint        → <project>/.video-kit/fingerprints/<key>.json + .bin (deflated)
 *
 * One frame is w×h luma bytes followed by two (w/2)×(h/2) chroma planes (yuv420p), so a cell of the luma plane stands
 * for 1920/w pixels of a 1080p frame. Frames are captured exactly as `vk check` captures them (JPEG, quality 70) and
 * scaled by area averaging: two pages drawing the same pixels give the same bytes.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { renderGuard } from './resources.mjs';
import { capture, openPage, pickWorkers, probeClock, readJson, sha, step, writeJsonAtomic } from './core.mjs';

export const FP_W = 192;
export const FP_H = 108;
export const FP_RATE = 5;
export const frameBytes = (w: number, h: number) => w * h + 2 * (w / 2) * (h / 2);

/**
 * One frame, with its pictures in: a scan jumps a fifth of a second at a time, so a shot's images are often first
 * mounted on the very frame that is captured, before they have loaded or been decoded. Measured on a film with paper
 * pages as images: without this, 1–3 frames of a 2,500-frame scan showed an empty box, different ones on each scan.
 * Resolves to the parts of the frame that show footage or pictures (<video>, <img>): those repeat only approximately
 * from one scan to the next (a seek lands a frame off, a large photograph is resampled slightly differently), see PICTURE
 * in diff.mjs.
 */
const stepSettled = (page: Page, f: number) => page.evaluate(async (f: number) => {
    await window.__director.setFrame(f);
    const seen = (window.__vkDecoded ||= new WeakSet());
    const fresh = [...document.images].filter((img) => (img.currentSrc || img.src) && !seen.has(img));   // currentSrc is still empty right after mounting
    // footage: a <video> the frame just seeked shows its old picture until the seek lands
    const moving = [...document.querySelectorAll('video')].filter((v) => v.seeking || v.readyState < 2);
    if (fresh.length || moving.length) {
        const within = (p: Promise<unknown>, ms: number) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]);
        await Promise.all([
            ...fresh.map((img) => within(img.decode().then(() => seen.add(img), () => seen.add(img)), 5000)),
            ...moving.map((v) => within(new Promise<void>((r) => { const ok = () => { if (!v.seeking && v.readyState >= 2) r(); }; v.addEventListener('seeked', ok); v.addEventListener('canplay', ok); v.addEventListener('error', () => r()); ok(); }), 2000)),
        ]);
        await window.__director.setFrame(f);   // whatever the frame measured from the image (its size, say) is now right
        await new Promise<void>((r) => requestAnimationFrame(() => r()));
    }
    // where this frame shows footage or a photograph, as fractions of the frame: [x0, y0, x1, y1, …]
    const W = innerWidth, H = innerHeight, rects = [];
    for (const el of document.querySelectorAll('video, img, image')) {
        const r = el.getBoundingClientRect();
        const x0 = Math.max(0, r.left), y0 = Math.max(0, r.top), x1 = Math.min(W, r.right), y1 = Math.min(H, r.bottom);
        if (x1 - x0 < 8 || y1 - y0 < 8) continue;
        if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        rects.push(x0 / W, y0 / H, x1 / W, y1 / H);
    }
    return rects;
}, f);

function scaler(ffmpeg: string, w: number, h: number, each: (px: Buffer) => void) {
    const size = frameBytes(w, h);
    const ff = spawn(ffmpeg, ['-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-i', '-', '-vf', `scale=${w}:${h}:flags=area,format=yuv420p`, '-f', 'rawvideo', '-'], { stdio: ['pipe', 'pipe', 'inherit'] });
    let pend = Buffer.alloc(0);
    ff.stdout.on('data', (d) => {
        pend = pend.length ? Buffer.concat([pend, d]) : d;
        for (; pend.length >= size; pend = pend.subarray(size)) each(pend.subarray(0, size));
    });
    const done = new Promise<void>((res, rej) => ff.on('close', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg exited ${c}`)))));
    // An interrupted scan kills ffmpeg instead of awaiting end().
    done.catch(() => {});
    return {
        write: async (buf: Buffer) => { if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r)); },
        end: async () => { ff.stdin.end(); await done; },
        kill: () => ff.kill('SIGKILL'),
    };
}

/**
 * Walk the whole film at `rate` frames per film second. `cfg.url` may be a tree's address (lib/tree-server.mjs).
 * `lanes` caps the pages used at once (a background job should leave the machine usable).
 */
export async function scanFilm(browser: Browser, cfg: ProjectConfig, { ffmpeg, rate = FP_RATE, w = FP_W, h = FP_H, lanes: cap = null, onProgress = null, sampleFrames }: {
    ffmpeg: string; rate?: number; w?: number; h?: number; lanes?: number | null; sampleFrames?: number[];
    onProgress?: ((progress: number) => void) | null;
}): Promise<Fingerprint> {
    const { info, outFps, srcFps } = await probeClock(browser, cfg, { outFps: rate });
    // A comparison may need the old film at fractional frame positions on the new film's clock.
    // These sparse samples belong to this pair only. Never save them as a regular fingerprint.
    const total = sampleFrames?.length ?? info.total;
    const position = (i: number) => sampleFrames?.[i] ?? i;
    const pre = info.pure || cfg.preroll === 0 ? 0 : Math.round(cfg.preroll * srcFps);
    const guard = renderGuard(cfg.dir, cfg.dir);
    guard.check();
    const lanes = guard.limited ? 1 : Math.max(1, Math.min(cap ?? Infinity, pickWorkers(cfg, info).n, Math.ceil(total / (10 * rate))));
    const size = frameBytes(w, h);
    const data = Buffer.alloc(total * size);
    const soft = Buffer.alloc(total);   // 1 where the frame holds footage or pictures
    const softRects: Record<number, number[]> = {};               // frame → [x0, y0, x1, y1, …] in cells: where they are
    const errors = new Map<string, { t: number }>();
    let doneFrames = 0;
    await Promise.all(Array.from({ length: lanes }, async (_, k) => {
        const a = Math.floor((total * k) / lanes);
        const b = Math.floor((total * (k + 1)) / lanes);
        let cur = a;
        const onError = (text: string) => {
            const key = text.replace(/\s+/g, ' ').slice(0, 200);
            const e = errors.get(key);
            if (e) e.t = Math.min(e.t, cur / outFps); else errors.set(key, { t: cur / outFps });
        };
        const start = Math.max(0, Math.floor(position(a)) - pre);
        const { page, cdp } = await openPage(browser, cfg, { t: start / srcFps, fps: srcFps, size: info.size, onError });
        let n = 0;
        const sc = scaler(ffmpeg, w, h, (px) => {
            if (a + n < b) px.copy(data, (a + n) * size);
            n++;
            doneFrames++;
        });
        try {
            for (let f = start; f < position(a); f++) await step(page, f);
            for (let f = a; f < b; f++) {
                guard.checkScan(lanes);
                cur = position(f);
                const rects = await stepSettled(page, cur);
                if (rects.length) {
                    soft[f] = 1;
                    softRects[f] = rects.map((v, k) => (k % 4 < 2 ? Math.max(0, Math.floor(v * (k % 2 ? h : w)) - 1) : Math.min(k % 2 ? h : w, Math.ceil(v * (k % 2 ? h : w)) + 1)));
                }
                await sc.write(await capture(cdp, { quality: 70 }));
                if (onProgress && f % 25 === 0) onProgress(doneFrames / total);
            }
            await sc.end();
        } catch (e) {
            sc.kill();
            throw e;
        } finally {
            await page.close();
        }
    }));
    return {
        version: 2, rate, w, h, frames: total, duration: info.total / outFps, size: info.size,
        cuts: (info.cuts || []).map((c) => (c * srcFps) / outFps),   // page seconds → film seconds
        errors: [...errors].map(([text, e]) => ({ t: e.t, text })).sort((x, y) => x.t - y.t),
        data, soft, softRects,
    };
}

/**
 * Capture a few frames again, slowly: a fresh page per frame, the usual pre-roll, then a pause before the capture so
 * that anything still arriving (footage seeking, a late image) is in. Used to confirm changes that show on a single
 * sample only. `frames` are indices at `fp.rate`; the fingerprint's data is patched in place. Returns how many changed.
 */
export async function recapture(browser: Browser, cfg: ProjectConfig, fp: Fingerprint, frames: number[], { ffmpeg, pause = 350 }: { ffmpeg: string; pause?: number }) {
    if (!frames.length) return 0;
    const { info, srcFps } = await probeClock(browser, cfg, { outFps: fp.rate });
    const pre = info.pure || cfg.preroll === 0 ? 0 : Math.round(cfg.preroll * srcFps);
    const size = frameBytes(fp.w, fp.h);
    let changed = 0;
    for (const f of frames) {
        if (!(f >= 0 && f < fp.frames)) continue;
        const start = Math.max(0, f - pre);
        const { page, cdp } = await openPage(browser, cfg, { t: start / srcFps, fps: srcFps, size: info.size, onError: () => {} });
        try {
            for (let k = start; k < f; k++) await step(page, k);
            await stepSettled(page, f);
            await new Promise((r) => setTimeout(r, pause));
            await stepSettled(page, f);
            const jpeg = await capture(cdp, { quality: 70 });
            const got = await new Promise<Buffer | null>((res, rej) => {
                let out: Buffer | null = null;
                const sc = scaler(ffmpeg, fp.w, fp.h, (px) => { out = Buffer.from(px); });
                sc.write(jpeg).then(() => sc.end()).then(() => res(out), rej);
            });
            if (got && !got.equals(fp.data.subarray(f * size, (f + 1) * size))) { got.copy(fp.data, f * size); changed++; }
        } finally {
            await page.close();
        }
    }
    return changed;
}

/**
 * The film's own structure, read by the review timeline's probe inside the page: tracks of clips in film seconds.
 * { ok, reason, duration, tracks: { shots: [{ id, start, end, file, chapter }], voice: [{ id, text, start, end, source, take }],
 *   subs, chapters, headlines, annotations: [{ id, label, text?, start, end }] } }
 */
export async function readStructure(browser: Browser, cfg: ProjectConfig, { onError = () => {} }: { onError?: (text: string) => void } = {}): Promise<Structure> {
    const base = cfg.url.replace(/\/$/, '');
    let probe;
    try {
        const r = await fetch(base + '/__vk/probe-url', { signal: AbortSignal.timeout(5000) });
        probe = r.ok && /json/.test(r.headers.get('content-type') || '') ? (await r.json()).url : null;
    } catch { probe = null; }
    if (!probe) return { ok: false, reason: msg('probe.missing'), tracks: {} };
    const srcFps = cfg.speed ? (cfg.fps ?? 60) / cfg.speed : null;
    const p = await openPage(browser, { ...cfg, query: { ...cfg.query, review: '1' } }, { t: 0, fps: srcFps, size: cfg.size || [1920, 1080], onError });
    try {
        const got = await p.page.evaluate(async (url: string) => {
            let auto;
            try { auto = (await import(url)).default; } catch (e) { return { ok: false, reason: String(e instanceof Error ? e.message : String(e)) }; }
            const d = window.__director, details = window.__reviewDetails;
            return { ok: !!details && Array.isArray(details.tracks), reason: auto?.reason || '', details, lead: Number(d.lead || 0), clock: details?.clock || 'source', duration: d.totalFrames / d.fps };
        }, probe);
        if (!got.ok || !got.details) return { ok: false, reason: got.reason?.key ? msg(got.reason.key, ...got.reason.args) : got.reason || msg('probe.unreadable'), tracks: {} };
        const factor = cfg.speed ? 1 / cfg.speed : 1;
        const film = (t: number) => (got.clock === 'film' ? Number(t) : (Number(t) + got.lead) * factor);
        const tracks: Structure['tracks'] = {};
        for (const track of got.details.tracks) {
            if (!track?.id || !Array.isArray(track.clips)) continue;
            tracks[track.id] = track.clips.map((c) => ({
                id: String(c.id), label: c.label ?? '', ...(c.text != null && { text: c.text }), start: +film(c.start).toFixed(3), end: +film(c.end).toFixed(3),
                ...(c.file && { file: c.file }), ...(c.chapter && { chapter: c.chapter }), ...(c.source && { source: c.source }), ...(c.take && { take: c.take }),
            }));
        }
        return { ok: true, reason: '', duration: +(got.duration * factor).toFixed(3), tracks };
    } finally {
        await p.page.close();
    }
}

const fpDir = (root: string) => path.join(root, '.video-kit', 'fingerprints');
/** One fingerprint per tree, cut (query + speed) and sampling. */
export const fpKey = (treeId: string, cfg: ProjectConfig, { rate = FP_RATE, w = FP_W, h = FP_H } = {}) =>
    treeId + '-' + sha([Object.entries(cfg.query || {}).sort(([a], [b]) => a.localeCompare(b)), Math.round(Number(cfg.speed ?? 1) * 1e4) / 1e4, cfg.fps ?? null, cfg.size ?? null, rate, w, h]).slice(0, 10);

export function saveFingerprint(root: string, key: string, fp: Fingerprint, extra = {}) {
    const dir = fpDir(root);
    fs.mkdirSync(dir, { recursive: true });
    const { data, soft, ...fields } = fp;
    const head = { ...fields, soft: soft ? zlib.deflateSync(soft).toString('base64') : null };
    const tmp = path.join(dir, key + '.bin.tmp-' + process.pid);
    fs.writeFileSync(tmp, zlib.deflateSync(data, { level: 3 }));
    fs.renameSync(tmp, path.join(dir, key + '.bin'));
    writeJsonAtomic(path.join(dir, key + '.json'), { ...head, ...extra, at: new Date().toISOString() });
}

export function loadFingerprint(root: string, key: string): Fingerprint | null {
    const head = readJson<Omit<Fingerprint, 'data' | 'soft'> & { soft: string | null }>(path.join(fpDir(root), key + '.json'));
    const bin = path.join(fpDir(root), key + '.bin');
    if (head?.version !== 2 || !fs.existsSync(bin)) return null;
    try {
        const data = zlib.inflateSync(fs.readFileSync(bin));
        if (data.length !== head.frames * frameBytes(head.w, head.h)) return null;
        return { ...head, data, soft: head.soft ? zlib.inflateSync(Buffer.from(head.soft, 'base64')) : Buffer.alloc(head.frames) };
    } catch { return null; }
}

/** Drop fingerprints of trees that are gone. `alive` is a set of tree ids. Returns the number of files removed. */
export function pruneFingerprints(root: string, alive: Set<string>) {
    const dir = fpDir(root);
    if (!fs.existsSync(dir)) return 0;
    let n = 0;
    for (const name of fs.readdirSync(dir)) {
        const id = /^(cp-[a-f0-9]{12})-/.exec(name)?.[1];
        if (id && !alive.has(id)) { fs.rmSync(path.join(dir, name), { force: true }); n++; }
    }
    return n;
}
