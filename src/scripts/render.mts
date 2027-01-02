import type { Browser } from 'playwright-core';
import type { Director } from '../types/review.js';
import type { CliArgs } from '../types/project.js';
/**
 * vk render — frame-stepped render → MP4, cut into cached segments.
 *
 *   vk render                         preview profile (30 fps, 2/3 size, VideoToolbox)
 *   vk render --profile final         60 fps (or the config's fps), full size, x264 veryfast CRF 18
 *   vk render --profile draft         15 fps, half size, for checking timing only
 *   vk proxy --audio mix.wav          the draft profile as <name>-proxy.mp4: the file an AI reviewer watches
 * A final render is the export step: it only runs once the user has asked for the finished file (vk stage).
 *   vk render --only 12-20,1:35-1:50  re-render just the segments touching these film times, reuse the rest
 *   vk render --from 4 --to 9         a test clip (its own cache + file)
 *   --audio mix.wav  mux a soundtrack while joining (clips get the matching slice)   --out file.mp4   output path
 *   --force          ignore the cache                    --no-cache       drop the segments after joining
 *   --no-deps        one hash for the whole project again: any source change re-renders every segment
 *   --fps / --outfps source clock vs encode rate (config "speed" sets this for sped-up cuts)
 *   --no-wait        don't queue behind another vk render
 *   --snapshot / --no-snapshot   render from a frozen copy of the project (lib/snapshot.mjs); on by default for final,
 *                    so edits made while an export runs (another session's covers, a shared file) cannot reach it
 * Times are film seconds (what the finished video shows), as plain seconds or m:ss.ss.
 *
 * Segments end on scene cuts (about 1/8 of the film, 2–20 s each). Each one is its own MP4, stored with the
 * functions the page ran to draw it (lib/deps.mjs), so joining is a stream copy and a segment is rendered again
 * only when code it ran, or anything outside a function (constants, JSON, assets, config), has changed. `--only`
 * trusts you: segments outside the ranges are kept whatever changed, and a later plain render checks them again.
 * Prints one summary line (progress every 15 s on long renders), plus a note naming what changed.
 *
 * The segments to render form a work queue of runs (consecutive segments, rendered front to back on one page). A
 * worker that runs out takes the back half of the longest unfinished run, so every page stays busy until the end
 * (fixed lanes left the last minute of a 7-minute final to a single page).
 */
import { captureRenderAudio } from './lib/mix-editor.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {
    KIT_VERSION, audioCodec, capture, cores, deps, fmtMB, fmtS, imageDimensions, launch, loadConfig, openPage, otherRenders, pageErrorReport, parseTime, pickWorkers,
    probeClock, readJson, renderLock, resolveAudioInput, resolveProfile, run, sha, shown, sourceHash, startEncoder, step, writeJsonAtomic,
} from './lib/core.mjs';
import { buildWorld, depsValid, explain, follow, runLog, worldSummary } from './lib/deps.mjs';
import { requireExport } from './stage.mjs';
import { renderGuard } from './lib/resources.mjs';
import { startSnapshot } from './lib/snapshot.mjs';

/** Segment bounds: scene cuts, merged to ≥ minS and split to ≤ maxS (≈ 1/8 of the film, 2–20 s; fixed per film so
 *  the bounds stay the same between renders and segments can be reused). */
function planBounds(from: number, to: number, fps: number, cuts: number[], total: number) {
    const maxS = Math.min(20, Math.max(2, total / fps / 8));
    const minS = Math.min(4, maxS / 2);
    const cf = [...new Set(cuts.map((c) => Math.round(c * fps)))].filter((c) => c > from && c < to).sort((a, b) => a - b);
    const b = [from];
    for (const c of cf) if (c - b[b.length - 1] >= minS * fps && to - c >= minS * fps) b.push(c);
    b.push(to);
    const out = [b[0]];
    for (let i = 1; i < b.length; i++) {
        const len = b[i] - b[i - 1];
        const k = Math.max(1, Math.ceil(len / (maxS * fps)));
        for (let j = 1; j <= k; j++) out.push(b[i - 1] + Math.round((len * j) / k));
    }
    return out;
}

/** "12-20,1:35-1:50,300" → [[12,20],[95,110],[300,300]] (film seconds); throws on anything malformed. */
function parseRanges(s: unknown) {
    if (typeof s !== 'string' || !s.trim()) throw new Error('--only needs ranges, e.g. --only 12-20,1:35-1:50');
    return s
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean)
        .map((r) => {
            const parts = r.split('-');
            if (parts.length > 2) throw new Error(`--only: bad range "${r}"`);
            const a = parseTime(parts[0], '--only time');
            const b = parts.length === 2 ? parseTime(parts[1], '--only time') : a;
            if (b < a) throw new Error(`--only: range "${r}" ends before it starts`);
            return [a, b];
        });
}

/** Contiguous runs of dirty segments, split until there is one per worker (longest first). */
function planRuns(dirty: number[], segs: RenderSegment[], n: number) {
    const groups = [];
    for (const i of dirty) {
        const g = groups[groups.length - 1];
        if (g && g[g.length - 1] === i - 1) g.push(i);
        else groups.push([i]);
    }
    const frames = (g: number[]) => g.reduce((s, i) => s + segs[i].to - segs[i].from, 0);
    while (groups.length < n) {
        groups.sort((a, b) => frames(b) - frames(a));
        const g = groups[0];
        if (!g || g.length < 2) break;
        groups.splice(0, 1, ...splitRun(g, segs));
    }
    return groups.sort((a, b) => frames(b) - frames(a));
}

/** A run cut in two near the middle of its frames; both halves keep at least one segment. */
function splitRun(g: number[], segs: RenderSegment[]) {
    let acc = 0;
    let k = 1;
    const half = g.reduce((s, i) => s + segs[i].to - segs[i].from, 0) / 2;
    for (; k < g.length - 1; k++) {
        acc += segs[g[k - 1]].to - segs[g[k - 1]].from;
        if (acc >= half) break;
    }
    return [g.slice(0, k), g.slice(k)];
}

export default async function render(args: CliArgs, makeGuard = renderGuard) {
    const cfg = loadConfig(args);
    const profile = resolveProfile(args);
    if (profile.name === 'final') requireExport(cfg);
    const outputDir = args.out ? path.dirname(path.resolve(cfg.dir, String(args.out))) : path.resolve(cfg.dir, cfg.out);
    const guard = makeGuard(cfg.dir, outputDir);
    guard.check(true);
    const { chromium, ffmpeg } = deps(cfg.dir);
    const getAudio = captureRenderAudio(cfg, resolveAudioInput(cfg, args.audio));
    const only = args.only !== undefined ? parseRanges(args.only === true ? '' : args.only) : null;
    const fromS = args.from !== undefined ? parseTime(args.from, '--from') : null;
    const toS = args.to !== undefined ? parseTime(args.to, '--to') : null;
    if (args.name !== undefined && !/^[\w.-]+$/.test(String(args.name))) throw new Error(`--name must be a plain file name (got ${args.name})`);

    // an export renders what the sources were when it was asked for, whatever is edited while it queues or runs
    const useSnap = args['no-snapshot'] ? false : !!args.snapshot || profile.name === 'final';
    const snap = useSnap ? await startSnapshot(cfg) : null;
    if (snap) Object.assign(cfg, { liveUrl: cfg.url, url: snap.url, srcDir: snap.dir, rewrite: snap.rewrite });

    const others = otherRenders(cfg);
    if (others.length) console.log(`note: ${others.length} render(s) outside the kit are running, so this one will be slower:\n  ${others.join('\n  ')}`);
    let release = () => {};
    let browser: Browser | null = null;
    let partial = null;
    try {
        release = args['no-wait'] ? () => {} : await renderLock(`${path.basename(cfg.dir)} ${profile.name}`, cfg.dir);
        guard.check(true); // resources may have changed while waiting for the lock
        browser = await launch(chromium);
        const t0 = Date.now();
        const { info, outFps, srcFps } = await probeClock(browser, cfg, {
            outFps: args.outfps ? Number(args.outfps) : profile.fps ?? cfg.fps ?? null,
            fps: args.fps ? Number(args.fps) : undefined,
            track: args['no-deps'] || cfg.deps === false ? null : follow(cfg, { texts: true }),
        });
        const size = info.size;
        const capSize = [Math.round(size[0] * profile.dsf), Math.round(size[1] * profile.dsf)];
        const W = Math.round((size[0] * profile.scale) / 2) * 2;
        const H = Math.round((size[1] * profile.scale) / 2) * 2;
        // frame f plays at f / outFps film seconds
        const from = Math.round((fromS ?? 0) * outFps);
        const to = Math.min(info.total, toS !== null ? Math.round(toS * outFps) : info.total);
        if (!(from >= 0 && from < to)) throw new Error(`empty range: --from ${fromS ?? 0} --to ${toS ?? 'end'} (film is ${(info.total / outFps).toFixed(2)} s)`);
        const pure = info.pure || cfg.preroll === 0;
        const preroll = pure ? 0 : Math.round(cfg.preroll * srcFps);

        // default name: config name + profile (+ clip range, + a tag for any non-default clock/size/encoder flags)
        const tweaks = ['query', 'fps', 'outfps', 'scale', 'dsf', 'codec', 'crf', 'preset', 'q', 'jpeg', 'size', 'url'].filter((k) => args[k] !== undefined);
        const tag = tweaks.length ? `-${sha(tweaks.map((k) => `${k}=${args[k]}`).join('&')).slice(0, 6)}` : '';
        const clip = fromS !== null || toS !== null ? `-${args.from ?? 0}-${args.to ?? 'end'}`.replace(/:/g, 'm') : '';
        const name = String(args.name || `${cfg.name}-${args.proxy ? 'proxy' : profile.name}${clip}${tag}`);
        const outFile = path.resolve(cfg.dir, String(args.out || path.join(cfg.out, `${name}.mp4`)));
        const o = path.parse(outFile);
        const cueFile = path.join(o.dir, `${o.name}.cues.json`);
        partial = path.join(o.dir, `${o.name}.partial${o.ext || '.mp4'}`);
        const cacheDir = path.join(o.dir, '.vk', name);
        fs.mkdirSync(cacheDir, { recursive: true });

        const bounds = planBounds(from, to, srcFps, info.cuts, info.total);
        const segs: RenderSegment[] = bounds.slice(0, -1).map((a, i) => ({ from: a, to: bounds[i + 1], file: `s${a}-${bounds[i + 1]}.mp4`, srcHash: null, cues: [], deps: null }));
        const settingsKey = sha({ KIT_VERSION, url: cfg.liveUrl ?? cfg.url, query: cfg.query, size, capSize, W, H, srcFps, outFps, preroll, profile });
        const srcHash = sourceHash(cfg, info.files);
        // the sources function by function; null when they cannot be followed (then srcHash alone decides)
        const world = buildWorld(cfg, info.tracked, info.files);
        if (process.env.VK_DEBUG) console.error(`sources: ${info.files.length} files loaded by the page, outside the project: ${info.files.filter((f) => path.relative(cfg.dir, f).startsWith('..')).length}`);
        const manFile = path.join(cacheDir, 'manifest.json');
        const man: { srcHash: string; settingsKey: string; bounds: number[]; segs: RenderSegment[]; world: ReturnType<typeof worldSummary> } | null = readJson(manFile);
        const sameTimeline = !!man && man.settingsKey === settingsKey && JSON.stringify(man.bounds) === JSON.stringify(bounds);
        if (sameTimeline) {
            const prev = new Map((man.segs || []).map((s) => [s.file, s]));
            for (const s of segs) {
                const p = prev.get(s.file);
                if (p && fs.existsSync(path.join(cacheDir, s.file))) Object.assign(s, { srcHash: p.srcHash ?? null, cues: p.cues ?? [], deps: p.deps ?? null });
            }
        }

        const all = segs.map((_, i) => i);
        let dirty;
        let note = '';
        if (args.force || args['no-cache']) {
            dirty = all;
            if (args.force) note = 'forced';
        } else if (only) {
            if (!sameTimeline) {
                dirty = all;
                note = 'timeline or settings changed since the cached render, so all segments re-render';
            } else {
                // a change also reaches the next segment's pre-roll on stateful pages
                const rs = only.map(([a, b]) => [Math.floor(a * outFps), Math.ceil(b * outFps)]);
                const hit = all.filter((i) => rs.some(([a, b]) => segs[i].from - preroll <= b && segs[i].to > a));
                if (!hit.length) throw new Error(`--only ${args.only}: no segment of ${(from / outFps).toFixed(2)}–${(to / outFps).toFixed(2)} s is in that range`);
                dirty = all.filter((i) => segs[i].srcHash === null || hit.includes(i));
            }
        } else {
            // Vite can serve the previous transform just after a file is saved.
            // Once it catches up the disk hash may be unchanged, so check the
            // code the page actually loaded whenever both probes tracked it.
            dirty = all.filter((i) => {
                const segment = segs[i];
                if (segment.srcHash === null) return true;
                if (world && segment.deps) return !depsValid(segment.deps, world, segment.srcHash === srcHash);
                return segment.srcHash !== srcHash;
            });
            for (const i of all) if (!dirty.includes(i)) segs[i].srcHash = srcHash;
            if (sameTimeline && man.srcHash !== srcHash) note = explain(man.world, world) || (world ? '' : 'sources changed and cannot be followed function by function here, so all segments re-render');
        }

        const needFrames = dirty.reduce((s, i) => s + segs[i].to - segs[i].from, 0);
        guard.check(true);

        // the manifest never claims a segment that is being replaced; each finished segment is recorded at once
        for (const i of dirty) Object.assign(segs[i], { srcHash: null, cues: [], deps: null });
        const saveManifest = () => writeJsonAtomic(manFile, { settingsKey, srcHash, fps: srcFps, outFps, size, capSize, outSize: [W, H], bounds, segs, world: worldSummary(world) });
        let stale = 0;
        let suspect = 0;
        saveManifest();

        const { n: wantWorkers, why } = guard.limited ? { n: 1, why: 'resource limit' }
            : pickWorkers(cfg, info, { capSize, outSize: [W, H] });
        // work queue: runs nobody has started, and the runs in progress (each an array of the segments still to start)
        const queue = planRuns(dirty, segs, wantWorkers);
        const active = new Set<number[]>();
        const workers = Math.min(wantWorkers, dirty.length);
        const threads = Math.max(2, Math.floor(cores() / Math.max(1, workers)));
        const framesOf = (g: number[]) => g.reduce((s, i) => s + segs[i].to - segs[i].from, 0);
        // taking over part of a run costs a page load and the pre-roll, so it needs a few seconds of film to be worth it
        const takeMin = Math.round(4 * srcFps);
        let handovers = 0;
        const take = () => {
            if (queue.length) return queue.shift();
            let best = null;
            for (const r of active) if (r.length && framesOf(r) >= takeMin && (!best || framesOf(r) > framesOf(best))) best = r;
            if (!best) return null;
            handovers++;
            // the owner is busy with the segment it already took off the run: one segment left goes over whole
            return best.length === 1 ? best.splice(0) : best.splice(splitRun(best, segs)[0].length);
        };
        let done = 0;
        const stats = {
            probeMs: Date.now() - t0,
            pageOpens: 0,
            reloads: 0,
            prerollFrames: 0,
            openMs: 0,
            prerollMs: 0,
            stepMs: 0,
            capMs: 0,
            writeMs: 0,
            writeWaits: 0,
            covMs: 0,
            encEndMs: 0,
            capBytes: 0,
        };
        const tr = Date.now();
        const tick = setInterval(() => {
            const el = (Date.now() - tr) / 1000;
            const rate = done / el;
            console.log(`render ${Math.round((100 * done) / Math.max(1, needFrames))}% · ${done}/${needFrames} frames · ${rate.toFixed(1)} fps · eta ${fmtS((needFrames - done) / Math.max(rate, 0.01))}`);
        }, 15000);

        // With the sources followed, a page is replaced once it has rendered for RELOAD_AFTER × what loading it
        // cost (≈ 3% of the time): a fresh page's record holds only the code its own segments ran, so an edit to
        // one shot does not also reach the shots that happened to come after it on the same page.
        const RELOAD_AFTER = Number(process.env.VK_RELOAD_AFTER ?? 30);
        let live = workers;
        const renderRun = async (g: number[]) => {
            // this worker's first segment leaves the run at once (before the page loads), so nobody else can take it
            let next = g.shift();
            while (next !== undefined) {
                guard.check();
                const first = segs[next].from;
                const start = Math.max(0, first - preroll);
                const tOpen = Date.now();
                const tOpenPerf = performance.now();
                stats.pageOpens++;
                const { page, cdp, tracker, broken } = await openPage(browser!, cfg, { t: start / srcFps, fps: srcFps, scale: profile.dsf, size, track: world ? follow(cfg) : null });
                stats.openMs += performance.now() - tOpenPerf;
                let verifiedDim = false;
                // everything this page runs, from its load on, counts for each segment it renders
                const log = world ? runLog(world) : null;
                // V8 holds a function back from its optimiser until it has been reported once, so the log is read
                // every few hundred ms: heavy code (a simulation) is then slow only for its first moments on a page
                let lastTake = Date.now();
                const sip = async () => {
                    if (!log || Date.now() - lastTake < 300) return;
                    const tc0 = performance.now();
                    await log.add(tracker!);
                    stats.covMs += performance.now() - tc0;
                    lastTake = Date.now();
                };
                try {
                    await sip();
                    const tPrePerf = performance.now();
                    for (let f = start; f < first; f++) {
                        guard.check();
                        await step(page, f);
                        stats.prerollFrames++;
                        await sip();
                    }
                    stats.prerollMs += performance.now() - tPrePerf;
                    const loadCost = Date.now() - tOpen;
                    const tPage = Date.now();
                    // the run is shared: another worker may take its tail while this one is rendering
                    while (next !== undefined) {
                        const s = segs[next];
                        const tmp = path.join(cacheDir, `.${s.file}`);
                        const enc = startEncoder(ffmpeg, tmp, { fps: outFps, W, H, profile, threads, capSize });
                        try {
                            for (let f = s.from; f < s.to; f++) {
                                guard.check();
                                const ts = performance.now();
                                await step(page, f);
                                const tc = performance.now();
                                stats.stepMs += tc - ts;
                                const buf = await capture(cdp, { quality: profile.jpeg, size, dsf: profile.dsf });
                                const tw = performance.now();
                                stats.capMs += tw - tc;
                                stats.capBytes += buf.length;
                                if (!verifiedDim) {
                                    const got = imageDimensions(buf);
                                    if (!got || got[0] !== capSize[0] || got[1] !== capSize[1]) {
                                        throw new Error(`capture size mismatch: got ${got ? got.join('x') : 'unrecognized'}, expected ${capSize.join('x')} (css ${size.join('x')} @ dsf ${profile.dsf})`);
                                    }
                                    verifiedDim = true;
                                }
                                await enc.write(buf);
                                stats.writeMs += performance.now() - tw;
                                done++;
                                await sip();
                            }
                            const te = performance.now();
                            await enc.end();
                            stats.encEndMs += performance.now() - te;
                            stats.writeWaits += enc.waits;
                        } catch (e) {
                            enc.kill();
                            fs.rmSync(tmp, { force: true });
                            throw e;
                        }
                        fs.renameSync(tmp, path.join(cacheDir, s.file));
                        // a cue belongs to the segment of the frame it fires on (the first frame at or after its time)
                        const cues = await page.evaluate(() => window.__director.cues || []);
                        s.cues = cues.filter((c) => {
                            const f = Math.ceil(c.t * srcFps - 1e-6);
                            return f >= s.from && f < s.to;
                        });
                        if (log) {
                            const tc0 = performance.now();
                            await log.add(tracker!);
                            stats.covMs += performance.now() - tc0;
                        }
                        s.deps = log ? log.record() : null;
                        // a source that changed under the render, or a page that threw or lost a request: the segment
                        // is joined, but never trusted again
                        s.srcHash = log?.stale || broken() ? null : srcHash;
                        if (log?.stale) stale++;
                        else if (broken()) suspect++;
                        saveManifest();
                        // Return the unclaimed tail without losing any work. A worker
                        // already inside an encoder finishes its current segment first.
                        if (guard.limited && live > 1) return;
                        next = g.shift();
                        if (next !== undefined && log && Date.now() - tPage >= RELOAD_AFTER * loadCost) {
                            stats.reloads++;
                            break;
                        }
                    }
                } finally {
                    await page.close();
                }
            }
        };
        try {
            const lanes = Array.from({ length: workers }, async () => {
                try {
                    for (;;) {
                        if (guard.limited && live > 1) return;
                        const g = take();
                        if (!g) return;
                        active.add(g);
                        try {
                            await renderRun(g);
                            if (g.length) queue.push(g);
                        } finally {
                            active.delete(g);
                        }
                    }
                } finally {
                    live--;
                }
            });
            try {
                await Promise.all(lanes);
            } catch (error) {
                // Let every encoder and page clean up before releasing the render lock.
                await browser.close().catch(() => {});
                await Promise.allSettled(lanes);
                throw error;
            }
        } finally {
            clearInterval(tick);
        }
        const tRender = (Date.now() - tr) / 1000;

        await browser.close();
        browser = null;
        guard.check(true);

        // stale segment cleanup
        const keep = new Set([...segs.map((s) => s.file), 'manifest.json', 'list.txt']);
        for (const f of fs.readdirSync(cacheDir)) if (!keep.has(f)) fs.rmSync(path.join(cacheDir, f), { force: true });

        // join (stream copy; optional soundtrack, cut to the clip and padded so the picture is never shortened)
        const tMux0 = performance.now();
        const list = path.join(cacheDir, 'list.txt');
        fs.writeFileSync(list, segs.map((s) => `file '${path.join(cacheDir, s.file).replace(/'/g, "'\\''")}'`).join('\n'));
        const audio = await getAudio();
        const aIn = audio ? [...(from > 0 ? ['-ss', String(from / outFps)] : []), '-i', audio] : [];
        // Give both streams a finite end. An unbounded apad depends on -shortest stopping the
        // encoder when the stream-copied video ends, and can keep the render lock held indefinitely.
        const samples = Math.round((to - from) * 48000 / outFps);
        const aOut = audio ? [
            '-map', '0:v', '-map', '1:a',
            '-af', `aresample=48000,apad=whole_len=${samples},atrim=end_sample=${samples}`,
            '-c:a', audioCodec(ffmpeg), '-b:a', '256k', '-ar', '48000',
        ] : [];
        // The new file coexists with the segments and any previous output.
        const videoBytes = segs.reduce((n, s) => n + fs.statSync(path.join(cacheDir, s.file)).size, 0);
        guard.check(true, videoBytes + (audio ? Math.ceil((to - from) / outFps * 32000) : 0));
        const controller = new AbortController();
        const monitor = setInterval(() => {
            try { guard.check(true); } catch (e) { controller.abort(e); }
        }, 2000);
        try {
            await run(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, ...aIn, ...aOut, '-c:v', 'copy', '-movflags', '+faststart', '-f', 'mp4', partial], { signal: controller.signal });
        } catch (e) {
            throw controller.signal.reason ?? e;
        } finally {
            clearInterval(monitor);
        }
        const muxMs = performance.now() - tMux0;
        fs.renameSync(partial, outFile);
        partial = null;
        const cues = segs.flatMap((s) => s.cues || []);
        if (cues.length) fs.writeFileSync(cueFile, JSON.stringify(cues, null, 1));
        else fs.rmSync(cueFile, { force: true });
        if (args['no-cache']) fs.rmSync(cacheDir, { recursive: true, force: true });

        // edits made to the project while this ran are not in the file: say so, so nobody thinks they are
        let snapNote = '';
        if (snap) {
            const liveFiles = info.files.map((f) => {
                const rel = path.relative(snap.dir, f);
                return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? path.join(cfg.dir, rel) : f;
            });
            const at = snap.at.toTimeString().slice(0, 8);
            snapNote =
                sourceHash({ ...cfg, srcDir: undefined }, liveFiles) !== srcHash
                    ? `\nsnapshot: the project changed after ${at}; this file has the sources as they were at ${at} (render again to include the edits)`
                    : `\nsnapshot: rendered from a frozen copy taken at ${at}`;
        }
        const reused = segs.length - dirty.length;
        const rate = needFrames ? `${(needFrames / tRender).toFixed(1)} fps · ` : '';
        const capTag = capSize[0] !== W || capSize[1] !== H ? ` (cap ${capSize[0]}x${capSize[1]})` : '';
        const timing = needFrames
            ? `\ntiming: probe ${fmtS(stats.probeMs / 1000)} · open ${fmtS(stats.openMs / 1000)} (${stats.pageOpens}p, ${stats.reloads} reload${stats.reloads === 1 ? '' : 's'}) · ` +
              `preroll ${fmtS(stats.prerollMs / 1000)} (${stats.prerollFrames}f) · ` +
              `lane avg: step ${(stats.stepMs / needFrames).toFixed(1)}ms + cap ${(stats.capMs / needFrames).toFixed(1)}ms (${capSize[0]}x${capSize[1]}, ${Math.round(stats.capBytes / needFrames / 1024)}KB) + ` +
              `write ${(stats.writeMs / needFrames).toFixed(1)}ms (${stats.writeWaits} waits) + cov ${(stats.covMs / needFrames).toFixed(1)}ms · ` +
              `enc-end ${fmtS(stats.encEndMs / 1000)} · mux ${fmtS(muxMs / 1000)}`
            : '';
        console.log(
            `render ${profile.name}: ${to - from} frames ${W}x${H}${capTag}@${+outFps.toFixed(3)} · ${segs.length} segments (${dirty.length} rendered, ${reused} reused) · ` +
                `${dirty.length ? `${workers} worker${workers === 1 ? '' : 's'} (${why}${handovers ? `, ${handovers} handover${handovers === 1 ? '' : 's'}` : ''})` : 'nothing to render'} · ${rate}${fmtS((Date.now() - t0) / 1000)} → ${shown(outFile)} (${fmtMB(fs.statSync(outFile).size)})` +
                timing +
                (note ? `\nnote: ${note}` : '') +
                (pageErrorReport() ? `\nPROBLEM: ${pageErrorReport()} (find where with vk check)${suspect ? `; ${suspect} segment${suspect === 1 ? '' : 's'} drawn by a broken page will render again next time` : ''}` : '') +
                (args.proxy && !audio ? '\nnote: no --audio, so the proxy is silent' : '') +
                snapNote +
                (stale ? `\nnote: a source file changed while this was rendering; ${stale} segment${stale === 1 ? '' : 's'} will render again next time` : '')
        );
    } finally {
        if (partial) fs.rmSync(partial, { force: true });
        if (browser) await browser.close();
        release();
        if (snap) await snap.close();
    }
}

interface RenderSegment {
    from: number;
    to: number;
    file: string;
    srcHash: string | null;
    cues: NonNullable<Director['cues']>;
    deps: ReturnType<ReturnType<typeof runLog>['record']>;
}
