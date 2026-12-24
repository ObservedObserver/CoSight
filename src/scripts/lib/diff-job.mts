import type { VoiceComparison } from './audio-diff.mjs';
import { errorMessage, errorCode } from './errors.mjs';
import type { Browser } from 'playwright-core';
import type { ReviewNote } from '../../types/review.js';
import type { CheckpointAudio, Checkpoint, Structure, Change, AudioChange, FilmDiff } from '../../types/comparison.js';
import type { ProjectConfig } from '../../types/project.js';
import { msg } from './i18n.mjs';
/**
 * Computing and caching the difference between two checkpoints of a cut, and the background job the review page waits
 * for. The algorithms are in lib/diff.mjs; this file loads the two versions, runs them and stores the result in
 *
 *   <project>/.video-kit/diffs/<a>__<b>__<cut>.json      the cached result (no notes in it)
 *   <project>/.video-kit/diffs/<a>__<b>__<cut>.lock      { pid, at, progress } while a job is computing it
 *   <project>/.video-kit/diffs/<a>__<b>__<cut>.failed.json   { at, error } when the last attempt failed
 *
 * What depends on review notes (which changes answer which note) is added when the result is read, so answering a note
 * later never needs a re-scan.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { renderGuard } from './resources.mjs';
import { deps, launch, readJson, sha, writeJsonAtomic } from './core.mjs';
import { alignShots, buildHunks, checkNotes, filmDuration, persistentBand, pictureChanges, structureChanges, toA, PICTURE, type PicturePass } from './diff.mjs';
import { FP_H, FP_RATE, FP_W, fpKey, loadFingerprint, pruneFingerprints, readStructure, recapture, saveFingerprint, scanFilm } from './fingerprint.mjs';
import { checkpointDir, checkpointOf, compareTrees, keepRecentRounds, listCheckpoints, pruneTreeCaches, readCheckpoint, treeFiles } from './trees.mjs';
import { TREE_PREFIX, serveTree, treesServable } from './tree-server.mjs';

export const DIFF_VERSION = 4;
/** What a note can point at in the older version: enough of its tracks to place the note's window (see checkNotes). */
const anchorsOf = (structure: Structure) => Object.fromEntries(Object.entries(structure?.tracks || {}).map(([id, clips]) =>
    [id, clips.map(c => ({ id: c.id, start: c.start, end: c.end, ...(c.trackId && { trackId: c.trackId }) }))]));
const LOCK_MAX_AGE = 15 * 60_000;
/**
 * Two checkpoints do not change, so a comparison that failed fails again: the page does not start another attempt for
 * this long (it used to start one every time it asked, each a browser and two servers for three minutes).
 * `vk diff --force` tries again at once.
 */
const FAILED_RETRY_AFTER = 30 * 60_000;
const firstLine = (e: unknown) => String(e instanceof Error ? e.message : e).split('\n')[0].replace(/\s+/g, ' ').slice(0, 300);
/** Picture changes with at most this many samples are captured again before they are believed. */
interface Failure { at: string; error: string }
type Log = (message: string) => void;
const BRIEF = 2;

export const cutKey = (cfg: ProjectConfig) => sha([Object.entries(cfg.query || {}).filter(([, v]) => v !== '').sort(([a], [b]) => a.localeCompare(b)), Math.round(Number(cfg.speed ?? 1) * 1e4) / 1e4]).slice(0, 10);
const diffsDir = (cfg: ProjectConfig) => path.join(cfg.dir, '.video-kit', 'diffs');
/** One result per pair of checkpoints, cut and pair of mixes (two rounds may share a checkpoint and differ in sound). */
const baseName = (cfg: ProjectConfig, a: Checkpoint, b: Checkpoint) => {
    const mixes = [a.ref?.audio?.file || null, b.ref?.audio?.file || null];
    return path.join(diffsDir(cfg), `${a.id}__${b.id}__${cutKey(cfg)}${mixes.some(Boolean) ? '-' + sha(mixes).slice(0, 6) : ''}`);
};

/** The two checkpoints "compare with the round before" means for a round of a cut, or why there is nothing to compare. */
export function roundPair(cfg: ProjectConfig, page: string, round: number) {
    if (!(round > 1)) return { reason: msg('diff.first') };
    if (!treesServable(cfg.dir)) return { reason: msg('tree.config') };
    const b = checkpointOf(cfg.dir, page, round);
    const a = checkpointOf(cfg.dir, page, round - 1);
    if (!b) return { reason: msg('diff.missing', round) };
    if (!a) return { reason: msg('diff.legacy', round - 1) };
    return { a, b };
}

function pidAlive(pid: number) {
    try { process.kill(pid, 0); return true; } catch (e) { return errorCode(e) === 'EPERM'; }
}
function readLock(file: string) {
    const lock = readJson<{ pid: number; at: string; beat?: string; progress?: number }>(file);
    if (!lock) return null;
    if (!pidAlive(lock.pid) || Date.now() - Date.parse(lock.beat || lock.at) > LOCK_MAX_AGE) { fs.rmSync(file, { force: true }); return null; }
    return lock;
}

/** One side of a comparison: its fingerprint and structure, scanned now unless a fingerprint of this tree is cached. */
async function loadSide(browser: Browser, cfg: ProjectConfig, cp: Checkpoint, { ffmpeg, lanes, log, onProgress }: { ffmpeg: string; lanes: number | null; log: Log | null; onProgress: (progress: number) => void }) {
    const key = fpKey(cp.id, cfg);
    const cached = loadFingerprint(cfg.dir, key);
    if (cached?.structure) return { fp: cached, structure: cached.structure, scanned: false, key, cp };
    const served = await serveTree(cfg, cp.id);
    const pageErrors: string[] = [];
    try {
        const tcfg = { ...cfg, url: served.url };
        const t0 = Date.now();
        const structure = await readStructure(browser, tcfg, { onError: (s) => pageErrors.push(s) });
        const fp = await scanFilm(browser, tcfg, { ffmpeg, rate: FP_RATE, w: FP_W, h: FP_H, lanes, onProgress });
        // Keep the in-memory fingerprint identical to what a cache hit returns.
        // Pixel classification needs the chapter track on the first comparison.
        fp.structure = structure;
        saveFingerprint(cfg.dir, key, fp, { tree: cp.id });
        log?.(`scanned ${cp.id} (${fp.frames} frames, ${((Date.now() - t0) / 1000).toFixed(1)} s, via ${served.via})`);
        return { fp, structure, scanned: true, key, cp };
    } catch (e) {
        // say which version would not open, and what its page said: "Timeout 180000ms exceeded" alone explains nothing
        const round = cp.ref?.round ? `R${cp.ref.round}` : cp.id;
        const said = pageErrors.length ? msg('diff.pageError', firstLine(pageErrors[0])) : '';
        throw new Error(msg('diff.load', round, cp.id, firstLine(e), said));
    } finally {
        await served.close();
    }
}

/**
 * Compute (or read) what differs between checkpoints `a` (older) and `b` of this cut.
 * Returns the stored result: { version, a, b, cut, at, files, align, hunks, anchorsA, errors, ms }.
 */
export async function computeDiff(cfg: ProjectConfig, a: Checkpoint, b: Checkpoint, { force = false, lanes = null, log = null, audio = null }: {
    force?: boolean; lanes?: number | null; log?: Log | null;
    audio?: typeof import('./audio-diff.mjs').audioChanges | null;
} = {}): Promise<FilmDiff> {
    const file = baseName(cfg, a, b) + '.json';
    if (!force) {
        const have = readJson<FilmDiff>(file);
        if (have?.version === DIFF_VERSION) return have;
    }
    const t0 = Date.now();
    const lockFile = baseName(cfg, a, b) + '.lock';
    const failFile = baseName(cfg, a, b) + '.failed.json';
    fs.mkdirSync(diffsDir(cfg), { recursive: true });
    // A pair that failed a moment ago fails the same way: say so instead of scanning for minutes again. (A dev server
    // started before failures were recorded keeps asking for new jobs; each now ends here at once.)
    const failed = force ? null : readJson<Failure>(failFile);
    if (failed?.error && Date.now() - Date.parse(failed.at) < FAILED_RETRY_AFTER) throw new Error(msg('diff.retry', failed.error, new Date(failed.at).toLocaleTimeString('en-GB')));
    // one job per pair: a second one would scan the same two films again, and the two would undo each other's lock
    const other = readLock(lockFile);
    if (other && other.pid !== process.pid) throw new Error(msg('diff.busy', other.pid, Math.round((other.progress ?? 0) * 100)));
    const beat = (progress: number) => { try { writeJsonAtomic(lockFile, { pid: process.pid, at: new Date(t0).toISOString(), beat: new Date().toISOString(), progress }); } catch {} };
    beat(0);
    try {
        const files = a.id === b.id ? { changed: [], added: [], removed: [] } : compareTrees(treeFiles(checkpointDir(cfg.dir, a.id)), treeFiles(checkpointDir(cfg.dir, b.id)));
        const same = !files.changed.length && !files.added.length && !files.removed.length;
        const base = { version: DIFF_VERSION, a: { tree: a.id, audio: a.ref?.audio || null }, b: { tree: b.id, audio: b.ref?.audio || null }, cut: cutKey(cfg), at: new Date().toISOString(), files, thresholds: PICTURE };
        let result: FilmDiff;
        if (same && JSON.stringify(a.ref?.audio?.file || null) === JSON.stringify(b.ref?.audio?.file || null)) {
            result = { ...base, identical: true, align: [], hunks: [], anchorsA: {}, errors: [], ms: Date.now() - t0 };
        } else {
            const { chromium, ffmpeg } = deps(cfg.dir);
            renderGuard(cfg.dir, cfg.dir).check();
            const browser = await launch(chromium);
            let A, B, segs, voice: VoiceComparison;
            type Runs = ReturnType<typeof pictureChanges>;
            let picture: Runs = [], motion: Runs = [], strip: Runs = [];
            try {
                A = await loadSide(browser, cfg, a, { ffmpeg, lanes, log, onProgress: (p) => beat(p * 0.4) });
                B = same ? A : await loadSide(browser, cfg, b, { ffmpeg, lanes, log, onProgress: (p) => beat(0.4 + p * 0.4) });
                voice = { a: A.structure.tracks.voice ?? [], b: B.structure.tracks.voice ?? [], matches: new Map<string, boolean>() };
                segs = alignShots(A.structure.tracks?.shots, B.structure.tracks?.shots,
                    filmDuration(A.fp, A.structure), filmDuration(B.fp, B.structure), { voice });
                if (!same) {
                    beat(0.8);
                    const band = persistentBand(A.fp, B.fp, segs);
                    const pass: PicturePass = { band, layer: 'local' };
                    picture = pictureChanges(A.fp, B.fp, segs, PICTURE, pass);
                    // A shifted cut can land between the 5 Hz samples. Verify
                    // suspected local edits at the actual corresponding time.
                    const indices = new Map<number, number>();
                    const sampleFrames: number[] = [];
                    for (const p of picture) for (const [ia, ib] of p.samples) {
                        const at = toA(segs, ib / B.fp.rate);
                        if (at?.exact && Math.abs(at.t * A.fp.rate - ia) > 1e-6) {
                            indices.set(ib, sampleFrames.length);
                            sampleFrames.push(at.t * A.fp.rate);
                        }
                    }
                    if (sampleFrames.length) {
                        const served = await serveTree(cfg, a.id);
                        try {
                            const fp = await scanFilm(browser, { ...cfg, url: served.url }, { ffmpeg, lanes: 1, sampleFrames, onProgress: p => beat(0.8 + p * 0.15) });
                            pass.aligned = { fp, indices };
                            picture = pictureChanges(A.fp, B.fp, segs, PICTURE, pass);
                            log?.(`checked ${sampleFrames.length} shifted frames on the shot clock`);
                        } finally { await served.close(); }
                    }
                    // A change seen on one or two samples only may be a frame caught before its footage or picture
                    // arrived (measured: about one frame in 4,000 on a film full of video). Look at those again, slowly.
                    const brief = picture.filter((p) => p.samples.length <= BRIEF && !p.samples.some(([, ib]) => indices.has(ib)));
                    if (brief.length && brief.length <= 40) {
                        let healed = 0;
                        for (const [side, pick] of [[A, 0], [B, 1]] as const) {
                            const served = await serveTree(cfg, side.cp.id);
                            try {
                                const n = await recapture(browser, { ...cfg, url: served.url }, side.fp, [...new Set(brief.flatMap((p) => p.samples.map((x) => x[pick])))], { ffmpeg });
                                if (n) { saveFingerprint(cfg.dir, side.key, side.fp, { tree: side.cp.id, structure: side.structure }); healed += n; }
                            } finally { await served.close(); }
                        }
                        if (healed) { picture = pictureChanges(A.fp, B.fp, segs, PICTURE, pass); log?.(`re-captured ${healed} frame(s) that had been caught too early`); }
                    }
                    if (band) strip = pictureChanges(A.fp, B.fp, segs, PICTURE, { band, layer: 'band' });
                    if (segs.some(s => s.kind === 'same' && (Math.abs(s.a[0] - s.b[0]) > 0.001 || Math.abs(s.a[1] - s.b[1]) > 0.001))) {
                        motion = pictureChanges(A.fp, B.fp, segs, PICTURE, { ...pass, layer: 'motion' });
                    }
                }
            } finally {
                await browser.close();
            }
            beat(0.95);
            let sound: AudioChange[] = [];
            const fa = a.ref?.audio?.file, fb = b.ref?.audio?.file;
            if (audio && fa && fb && fa !== fb) {
                try { sound = await audio(path.join(cfg.dir, '.video-kit', 'checkpoints', fa), path.join(cfg.dir, '.video-kit', 'checkpoints', fb), { ffmpeg, segs, voice }); }
                catch (e) { log?.('audio comparison failed: ' + errorMessage(e)); }
            }

            const structure = structureChanges(A.structure, B.structure, segs, voice.matches);
            const clocks = { segs, sB: B.structure };
            const hunks = buildHunks({ picture, structure, audio: sound.filter(c => !c.background), ...clocks });
            // Never union a persistent overlay or a continuing bed with the
            // local edits. Each layer has its own navigation and note matches.
            const layers: FilmDiff['layers'] = {};
            if (strip.length) layers.band = buildHunks({ picture: strip, ...clocks });
            if (motion.length) layers.motion = buildHunks({ picture: motion, ...clocks });
            if (sound.some(c => c.background)) layers.background = buildHunks({ audio: sound.filter(c => c.background), ...clocks });
            for (const [name, rows] of Object.entries(layers)) for (const row of rows) row.id = name + '-' + row.id;
            result = {
                ...base, durations: { a: filmDuration(A.fp, A.structure), b: filmDuration(B.fp, B.structure) }, structured: { a: !!A.structure.ok, b: !!B.structure.ok, reason: B.structure.reason || A.structure.reason || '' },
                align: segs, hunks, ...(Object.keys(layers).length && { layers }), anchorsA: anchorsOf(A.structure),
                errors: B.fp.errors.slice(0, 20), ms: Date.now() - t0,
            };
        }
        writeJsonAtomic(file, result);
        fs.rmSync(failFile, { force: true });
        return result;
    } catch (e) {
        try { writeJsonAtomic(failFile, { at: new Date().toISOString(), error: firstLine(e) }); } catch {}
        throw e;
    } finally {
        // only our own lock: another job for the same pair may have taken over, and removing its lock made the page
        // start a third one
        if (readJson<{ pid: number }>(lockFile)?.pid === process.pid) fs.rmSync(lockFile, { force: true });
    }
}

/** The stored result with the notes of round A checked against it (see checkNotes), and where each side is served. */
export function withNotes(_cfg: ProjectConfig, diff: FilmDiff, notes: ReviewNote[]) {
    const media = (audio: CheckpointAudio | null) => (audio?.file ? '/.video-kit/checkpoints/' + audio.file.split('/').map(encodeURIComponent).join('/') : null);
    const annotate = (rows: FilmDiff['hunks']) => {
        const result = checkNotes(rows, notes, diff.align, { tracks: diff.anchorsA || {} });
        for (const hunk of result.hunks) {
            if (hunk.details) hunk.details = hunk.details.map((d: Change) => ({ ...d, what: describeChange(d) }));
        }
        return result;
    };
    const { checks, hunks } = annotate(diff.hunks);
    const layers = Object.fromEntries(Object.entries(diff.layers || {}).map(([name, rows]) => [name, annotate(rows)]));
    const { anchorsA, ...rest } = diff;
    if (diff.structured?.reason) rest.structured = { ...diff.structured, reason: describeProbeFailure(diff.structured.reason) };
    // the notes the change points answer, enough of each to name it beside the change
    const cited = new Set([...hunks, ...Object.values(layers).flatMap(l => l.hunks)].flatMap(h => h.notes));
    const named = Object.fromEntries((notes || []).filter((n) => cited.has(n.id)).map((n) => [n.id, { t: n.t, text: String(n.text || '').replace(/\s+/g, ' ').slice(0, 80), status: n.resolution?.status || 'open', ...(n.role && { role: n.role }) }]));
    return {
        ...rest, hunks, checks, layers, notes: named,
        a: { ...diff.a, url: TREE_PREFIX + diff.a.tree + '/', audioUrl: media(diff.a.audio) },
        b: { ...diff.b, url: TREE_PREFIX + diff.b.tree + '/', audioUrl: media(diff.b.audio) },
    };
}

/**
 * For the review page: { status: 'ready' | 'building' | 'none' | 'unavailable', reason?, progress?, pair?, diff? }.
 * 'unavailable' with `failed: true` is a comparison that was tried and failed (the reason says how).
 */
export function diffStatus(cfg: ProjectConfig, page: string, round: number, notes: ReviewNote[] = []) {
    const pair = roundPair(cfg, page, round);
    if (!pair.a || !pair.b) return { schema: 1, status: 'unavailable', reason: pair.reason };
    const ids = { a: pair.a.id, b: pair.b.id, round: round - 1 };
    const have = readJson<FilmDiff>(baseName(cfg, pair.a, pair.b) + '.json');
    if (have?.version === DIFF_VERSION) return { schema: 1, status: 'ready', pair: ids, diff: withNotes(cfg, have, notes) };
    const lock = readLock(baseName(cfg, pair.a, pair.b) + '.lock');
    if (lock) return { schema: 1, status: 'building', pair: ids, progress: lock.progress ?? 0 };
    const failed = readJson<Failure>(baseName(cfg, pair.a, pair.b) + '.failed.json');
    if (failed?.error && Date.now() - Date.parse(failed.at) < FAILED_RETRY_AFTER) {
        return { schema: 1, status: 'unavailable', failed: true, pair: ids, reason: msg('diff.failed', failed.error, Math.round(FAILED_RETRY_AFTER / 60_000)) };
    }
    return { schema: 1, status: 'none', pair: ids };
}

/** Start `vk diff` for a round in the background (once: a running job is left alone). Returns diffStatus. */
export function startDiff(cfg: ProjectConfig, page: string, round: number, { kit }: { kit: string }) {
    const now = diffStatus(cfg, page, round);
    if (now.status !== 'none') return now;
    const pair = roundPair(cfg, page, round);
    if (!pair.a || !pair.b) return { schema: 1, status: 'unavailable', reason: pair.reason };
    fs.mkdirSync(diffsDir(cfg), { recursive: true });
    const lockFile = baseName(cfg, pair.a, pair.b) + '.lock';
    const child = spawn(process.execPath, [path.join(kit, 'scripts/vk.mjs'), 'diff', '--project', cfg.dir, '--query', new URLSearchParams(cfg.query).toString(),
        ...(cfg.speed != null ? ['--speed', String(cfg.speed)] : []), '--round', String(round), '--background'], { detached: true, stdio: 'ignore' });
    // the child rewrites the lock under its own pid as its first act; until then this one stands in for it
    writeJsonAtomic(lockFile, { pid: child.pid ?? process.pid, at: new Date().toISOString(), beat: new Date().toISOString(), progress: 0 });
    child.once('error', () => fs.rmSync(lockFile, { force: true }));
    child.unref();
    return { ...now, status: 'building', progress: 0 };
}

/** Remove results whose checkpoints are gone. */
export function pruneDiffs(cfg: ProjectConfig) {
    const dir = diffsDir(cfg);
    if (!fs.existsSync(dir)) return 0;
    let n = 0;
    for (const name of fs.readdirSync(dir)) {
        const m = /^(cp-[a-f0-9]{12})__(cp-[a-f0-9]{12})__/.exec(name);
        if (m && !(readCheckpoint(cfg.dir, m[1]) && readCheckpoint(cfg.dir, m[2]))) { fs.rmSync(path.join(dir, name), { force: true }); n++; }
    }
    return n;
}

/** Delete what can be worked out again for versions outside the recent rounds. The versions themselves stay. */
export function pruneVersionCaches(cfg: ProjectConfig) {
    const recent = new Set(listCheckpoints(cfg.dir).filter(keepRecentRounds(cfg.dir)).map(cp => cp.id));
    return { fingerprints: pruneFingerprints(cfg.dir, recent), caches: pruneTreeCaches(cfg.dir, recent), diffs: pruneDiffs(cfg) };
}

// Recognize only diagnostics from older caches. Keep file names and project errors intact.
function describeProbeFailure(reason: string) {
    if (reason === '预览服务没有时间线探针（kit 插件未接入或需要重启）') return msg('probe.missing');
    if (reason === '这条剪辑没有可读的镜头表') return msg('probe.unreadable');
    if (reason === '页面没有 __director') return msg('probe.director');
    const wrongCut = /^这条剪辑不是 (.+) 的镜头表（切点或总长不同）$/.exec(reason);
    if (wrongCut) return msg('probe.wrongCut', wrongCut[1]);
    const missing = /^(.+)(?: 没有导出 SHOTS|\[object Object\])$/.exec(reason);
    return missing ? msg('probe.shots', missing[1]) : reason;
}

// Checkpoints and --json keep the original schema. Only format CoSight's descriptions
// for display, leaving before/after text, paths and reviewer input untouched.
function describeChange(d: Change) {
    const { kind, track, before, after, delta, db, what } = d;
    if (kind === 'timing' && delta != null && Number.isFinite(delta)) {
        const key = track === 'voice' ? (delta > 0 ? 'change.voiceLong' : 'change.voiceShort')
            : (delta > 0 ? 'change.shotLong' : 'change.shotShort');
        return msg(key, Math.abs(delta).toFixed(2));
    }
    if (kind === 'shots') return msg(d.a ? (what === 'Section removed' || what === '删掉的一段' ? 'change.removed' : 'change.replaced') : 'change.added');
    if (kind === 'audio') {
        if (what === 'Audio changed' || what === '这一段声音不同' || !db) return msg('change.audio');
        return msg(db > 0 ? 'change.louder' : 'change.quieter', Math.abs(db));
    }
    if (kind === 'voice') {
        if (before == null && after == null) return msg('change.take');
        return msg(before == null ? 'change.addVoice' : after == null ? 'change.removeVoice' : 'change.editVoice');
    }
    const label = { subs: 'track.subs', headlines: 'track.headlines', annotations: 'track.annotations', chapters: 'change.chapter' }[track ?? ''];
    if (!label) return what;
    return msg(before == null ? 'change.add' : after == null ? 'change.remove' : 'change.edit', msg(label));
}
