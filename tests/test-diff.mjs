// Film clocks, synthetic YUV frames, timeline edits and review notes. Add --browser for real review rounds.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import {
    alignShots, buildHunks, checkNotes, filmDuration, persistentBand, pictureChanges, regions, structureChanges, toA, toAOrNear, toB,
} from '../scripts/lib/diff.mjs';
import { computeDiff, diffStatus, withNotes } from '../scripts/lib/diff-job.mjs';
import { frameBytes } from '../scripts/lib/fingerprint.mjs';
import { useBrowsers } from '../scripts/lib/env.mjs';
import { checkpointOf, createCheckpoint } from '../scripts/lib/trees.mjs';

let fails = 0;
function ok(name, cond, detail = '') {
    if (!cond) fails++;
    console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${!cond && detail ? '\n     ' + detail : ''}`);
}
function equal(name, got, want) {
    ok(name, isDeepStrictEqual(got, want), `expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}
function near(x, y, tol = 1e-6) { return Math.abs(x - y) <= tol + 1e-9; }
function spanNear(got, want, tol) {
    return got?.length === 2 && got.every((t, i) => near(t, want[i], tol));
}
const shot = (id, start, end) => ({ id, start, end });
const abc = [shot('a', 0, 2), shot('b', 2, 4), shot('c', 4, 6)];
const longer = [abc[0], shot('b', 2, 6), shot('c', 6, 8)];
const inserted = [abc[0], shot('x', 2, 4), shot('b', 4, 6), shot('c', 6, 8)];
const replaced = [shot('a', 0, 3), shot('x', 3, 5), shot('c', 5, 7)];
const straight = duration => alignShots([], [], duration, duration);
function align(a, b) { return alignShots(a, b, a.at(-1).end, b.at(-1).end); }

function alignment() {
    const retime = align(abc, longer), add = align(abc, inserted);
    const del = align(inserted, abc), swap = align(abc, replaced);
    const seg = (kind, a, b) => ({ kind, a, b });
    const front = seg('same', [0, 2], [0, 2]);
    function segments(name, actual, expected) {
        // The timing-detail test below checks the shot ID as well.
        equal(name, actual.map(({ kind, a, b }) => seg(kind, a, b)), expected);
    }
    segments('identical shot lists', align(abc, abc), [seg('same', [0, 6], [0, 6])]);
    segments('longer middle shot shifts the tail', retime, [front, seg('retimed', [2, 4], [2, 6]), seg('same', [4, 6], [6, 8])]);
    segments('inserted shot', add, [front, seg('added', null, [2, 4]), seg('same', [2, 6], [4, 8])]);
    segments('deleted shot', del, [front, seg('removed', [2, 4], null), seg('same', [4, 8], [2, 6])]);
    segments('replaced shot', swap, [seg('retimed', [0, 2], [0, 3]), seg('replaced', [2, 4], [3, 5]), seg('same', [4, 6], [5, 7])]);
    const shifted = [abc[0], shot('b', 2, 6.022), shot('c', 6.022, 8)];
    segments('a slight change in the pause stays at the edit and the remainder is a translation',
        align(abc, shifted), [front, seg('retimed', [2, 4.022], [2, 6.022]), seg('same', [4.022, 6], [6.022, 8])]);
    const pause = [shot('a', 0, 2.94), shot('b', 2.94, 5), shot('c', 5, 8)];
    const line = start => [{ id: 'b', start, end: start + 1, text: 'shared line' }];
    const aligned = (start, text = 'shared line') => alignShots(abc, pause, 6, 8,
        { voice: { a: line(2.5), b: [{ ...line(start)[0], text }] } });
    segments('unchanged narration confirms the leading cut moved within the pause', aligned(3.5), [
        seg('retimed', [0, 2], [0, 3]), seg('same', [2, 4], [3, 5]), seg('retimed', [4, 6], [5, 8]),
    ]);
    ok('unchanged narration can also identify drift at the trailing cut', near(toA(aligned(3.44), 4).t, 3.06));
    equal('a real rewrite does not inherit a neighbouring clock', aligned(3.5, 'edited')[1].kind, 'retimed');
    const opposite = [shot('a', 0, 1.975), shot('b', 1.975, 4), abc[2]];
    equal('opposite cut adjustments cannot produce a zero-second timing edit', align(abc, opposite).map(s => s.kind), ['same']);
    equal('sample rounding creates no removed tail, a real tail is kept',
        [5.99, 6.33].map(duration => filmDuration({ duration: 6.4 }, { duration, tracks: { shots: abc } })), [6, 6.33]);
    const both = seg('same', [0, 6], [0, 6]);
    segments('no shot lists, equal durations', straight(6), [both]);
    segments('no shot lists, longer B', alignShots([], [], 6, 8), [both, seg('added', null, [6, 8])]);
    segments('no shot lists, longer A', alignShots([], [], 8, 6), [both, seg('removed', [6, 8], null)]);

    // Noncentral times distinguish a stretched clock from a mere offset.
    for (const [kind, b, a] of [['same', 7.25, 5.25], ['retimed', 3, 2.5]]) {
        const hit = toA(retime, b);
        ok(kind + ' time maps both ways on matching shots', hit?.seg.kind === kind &&
            hit.exact === (kind === 'same') && near(hit.t, a) && near(toAOrNear(retime, b), a) &&
            near(toB(retime, a), b) && near(toA(retime, toB(retime, a))?.t, a));
    }
    // An unmatched span has no frame-to-frame inverse. Its near time is for the playhead.
    equal('added time collapses to insertion point, round trip skips new span',
        [toA(add, 3), toAOrNear(add, 3), toB(add, toAOrNear(add, 3))], [null, 2, 4]);
    equal('removed time collapses to deletion point, round trip skips old span',
        [toB(del, 3), toAOrNear(del, toB(del, 3)), toA(del, toB(del, 3))?.t], [2, 4, 4]);
    equal('replacement has only a display-time round trip',
        [toA(swap, 4.25), toAOrNear(swap, 4.25), toB(swap, toAOrNear(swap, 4.25))], [null, 3.25, 4.25]);
}

const w = 192, h = 108, rate = 5;
function fingerprint(frames, cuts = []) {
    return { version: 1, rate, w, h, frames, duration: frames / rate, cuts,
        data: Buffer.alloc(frames * frameBytes(w, h), 128), soft: Buffer.alloc(frames) };
}
// Coordinates are cells in the named plane (U and V are half the width and height).
function paint(fp, frame, [x, y, width, height], value, plane = 'Y') {
    const stride = plane === 'Y' ? w : w / 2;
    const planeOffset = { Y: 0, U: w * h, V: w * h + (w / 2) * (h / 2) }[plane];
    const offset = frame * frameBytes(w, h) + planeOffset;
    for (let row = y; row < y + height; row++) {
        const start = offset + row * stride + x;
        fp.data.fill(value, start, start + width);
    }
}
function boxNear(box, [x, y, width, height], tolerance = 1) {
    return box && near(box.x * w, x, tolerance) && near(box.y * h, y, tolerance) &&
        near((box.x + box.w) * w, x + width, tolerance) && near((box.y + box.h) * h, y + height, tolerance);
}

function picture() {
    const a = fingerprint(25), b = fingerprint(25);
    const rect = [37, 23, 14, 8], frames = [4, 5, 7, 8, 17, 18];
    for (const i of frames) paint(b, i, rect, 150);
    const segs = straight(b.duration);
    const runs = pictureChanges(a, b, segs);
    ok('painted frames join across a short gap and split across a long one', runs.length === 2 &&
        spanNear(runs[0].b, [0.8, 1.8], 1 / rate) && spanNear(runs[1].b, [3.4, 3.8], 1 / rate) &&
        isDeepStrictEqual(runs.flatMap(r => r.samples), frames.map(i => [i, i])), JSON.stringify(runs));
    ok('picture regions recover all four edges within one luma cell', runs.length === 2 &&
        runs.every(r => r.regions.length === 1 && boxNear(r.regions[0], rect)), JSON.stringify(runs.map(r => r.regions)));
    b.cuts = [0.62, 1.99];
    equal('both edges within 0.3 seconds snap to the cut', pictureChanges(a, b, segs).map(r => r.b), [[0.62, 1.99], [3.4, 3.8]]);

    const normal = fingerprint(4), changed = fingerprint(4);
    for (const i of [0, 1, 2, 3]) paint(changed, i, rect, i === 3 ? 138 : 133);
    normal.soft[1] = changed.soft[2] = changed.soft[3] = 1;
    equal('luma +5 counts on normal frames only; +10 survives soft filtering',
        pictureChanges(normal, changed, straight(0.8)).flatMap(r => r.samples), [[0, 0], [3, 3]]);
    const colour = fingerprint(2);
    paint(colour, 0, [4, 8, 1, 1], 132, 'U');
    paint(colour, 1, [4, 8, 1, 1], 124, 'V');
    const chroma = pictureChanges(fingerprint(2), colour, straight(0.4));
    ok('each chroma plane contributes its 2×2 luma footprint', chroma.length === 1 &&
        isDeepStrictEqual(chroma[0].samples, [[0, 0], [1, 1]]) && chroma[0].regions.length === 1 &&
        boxNear(chroma[0].regions[0], [8, 16, 2, 2], 0.02), JSON.stringify(chroma));

    const before = fingerprint(30), after = fingerprint(40);
    for (let i = 0; i < before.frames; i++) paint(before, i, rect, 5 * i);
    for (let i = 0; i < after.frames; i++) {
        const value = i < 10 ? 5 * i : i < 20 ? 255 : 5 * (i - 10);
        paint(after, i, rect, value);
    }
    equal('insertion moves animated shots without reporting picture changes',
        pictureChanges(before, after, align(abc, inserted)), []);

    // An always-visible progress strip must not absorb a genuine edit in a shifted shot.
    const old = fingerprint(50), revised = fingerprint(55);
    revised.structure = { tracks: { chapters: [{ start: 0 }, { start: 6 }] } };
    const shifted = alignShots([shot('a', 0, 2), shot('b', 2, 10)], [shot('a', 0, 3), shot('b', 3, 11)], 10, 11);
    for (let i = 0; i < 55; i++) paint(revised, i, [12, 102, 150, 2], 180);
    for (let i = 27; i < 33; i++) paint(revised, i, rect, 150);
    const band = persistentBand(old, revised, shifted);
    const layer = name => pictureChanges(old, revised, shifted, undefined, { layer: name, band });
    equal('persistent band is separate from a static edit on the shifted tail', layer('local').map(p => p.b), [[5.4, 6.6]]);
    ok('the changed band is still reviewable', layer('band').every(p => p.regions[0].y > 0.9) && layer('band').length > 0);
    for (let i = 0; i < 50; i++) {
        paint(old, i, [85, 50, 8, 8], i % 2 ? 155 : 130);
        paint(revised, i + 5, [85, 50, 8, 8], i % 2 ? 130 : 155);
    }
    equal('shifted motion stays accessible without bridging the local edit', [
        layer('local').filter(p => !p.approx).map(p => p.b), layer('motion').length > 0], [[[5.4, 6.6]], true]);
    const fractional = alignShots([shot('a', 0, 2), shot('b', 2, 6)], [shot('a', 0, 2.095), shot('b', 2.095, 6.095)], 6, 6.095);
    const exact = fingerprint(1), shiftedFrame = fingerprint(30), cached = fingerprint(30);
    paint(shiftedFrame, 15, rect, 180);
    paint(exact, 0, rect, 180);
    const verify = () => pictureChanges(cached, shiftedFrame, fractional, undefined,
        { layer: 'local', aligned: { fp: exact, indices: new Map([[15, 0]]) } });
    equal('sub-sample verification removes a rounding hit', verify(), []);
    paint(shiftedFrame, 15, [15, 80, 6, 4], 180);
    equal('a real edit survives fractional alignment and the regular fingerprint stays intact',
        [verify().map(p => p.b), cached.data.every(v => v === 128)], [[[3, 3.2]], true]);

    const mask = new Uint8Array(w * h);
    // Three cells in the first island, one in the middle, two far away.
    for (const [x, y] of [[3, 5], [5, 5], [7, 6], [13, 6], [60, 80], [61, 80]]) mask[y * w + x] = 1;
    const boxes = regions(mask, w, h, 2);
    ok('regions bridge letter gaps and fold an extra island into its nearest group',
        boxes.length === 2 && boxes.some(b => boxNear(b, [3, 5, 11, 2], 0.02)) &&
        boxes.some(b => boxNear(b, [60, 80, 2, 1], 0.02)), JSON.stringify(boxes));
    const unmerged = regions(mask, w, h);
    ok('distant islands stay separate when there is room', unmerged.length === 3 &&
        unmerged.some(b => boxNear(b, [3, 5, 5, 2], 0.02)), JSON.stringify(unmerged));

    // Regression: the minimum one-frame span is applied after clamping to the film end.
    const last = fingerprint(10, [1.94]);
    paint(last, 9, rect, 255);
    const tail = pictureChanges(fingerprint(10), last, straight(2));
    ok('snapping a final-frame edit stays within the two-second film', tail.length === 1 &&
        tail[0].b[0] < tail[0].b[1] && tail[0].b[1] <= 2, 'got ' + JSON.stringify(tail.map(r => r.b)));
}

function structure() {
    const line = (id, text, start, source) => ({ id, text, start, end: start + 0.5, source });
    const a = [line('w', 'red', 0, 'w.wav'), line('r', 'repeat', 1, 'old.wav'), line('d', 'gone', 2, 'd.wav')];
    const b = [line('w', 'blue', 0, 'w.wav'), line('r', 'repeat', 1, 'new.wav'), line('n', 'new', 3, 'n.wav')];
    const deltas = structureChanges({ tracks: { voice: a } }, { tracks: { voice: b } }, straight(6));
    equal('voice wording, new recording, deletion and addition', deltas.map(d =>
        [d.kind, d.id, d.what, d.b, d.before ?? null, d.after ?? null]), [
        ['voice', 'w', 'Voice text changed', [0, 0.5], 'red', 'blue'], ['voice', 'r', 'Voice re-recorded', [1, 1.5], null, null],
        ['voice', 'd', 'Voice line removed', [2, 2.2], 'gone', null], ['voice', 'n', 'Voice line added', [3, 3.5], null, 'new'],
    ]);
    const tracks = (dir, take = 'narrator') => ({ tracks: { voice: ['a','b','c'].map((id, i) =>
        ({ ...line(id, id, i, dir + '/' + id + '.wav'), take: id === 'c' ? take : 'narrator' })) } });
    equal('moving a whole voice directory is not a retake', structureChanges(tracks('v1'), tracks('v2'), straight(4)), []);
    equal('same words with new waveform or explicit new take remain edits',
        structureChanges(tracks('v1'), tracks('v2', 'new'), straight(4), new Map([['a', true], ['b', false]])).map(d => [d.id, d.what]),
        [['b', 'Voice re-recorded'], ['c', 'Voice re-recorded']]);
    const extended = tracks('v1');
    extended.tracks.voice[0].end += 0.115;
    equal('a verified shared recording only marks its changed tail',
        structureChanges(tracks('v1'), extended, straight(4), new Map([['a', true]])).map(d => d.b), [[0.5, 0.7]]);
    const sub = (id, label, start) => ({ id, label, start, end: start + 0.8 });
    const oldSubs = [sub('sub-1', 'first', 0), sub('sub-2', 'last', 4)];
    const newSubs = [oldSubs[0], sub('sub-2', 'middle', 2), sub('sub-3', 'last', 4)];
    const captions = structureChanges({ tracks: { subs: oldSubs } }, { tracks: { subs: newSubs } }, straight(6));
    equal('one inserted subtitle, even when later positional IDs shift', captions.map(d => [d.kind, d.id, d.b, d.after]),
        [['subtitle', 'sub-2', [2, 2.8], 'middle']]);
    const ch = { id: 'ch1', start: 0, end: 6, label: 'opening' };
    const chapters = structureChanges({ tracks: { chapters: [ch] } }, { tracks: { chapters: [{ ...ch, label: 'intro' }] } }, straight(6));
    equal('chapter rename carries both labels', chapters.map(d => [d.kind, d.id, d.before, d.after]), [['chapter', 'ch1', 'opening', 'intro']]);
    equal('a chapter title does not cover or join unrelated edits', buildHunks({
        structure: chapters, picture: [{ b: [2, 3], regions: [], score: 1, peak: 1 }, { b: [5, 6], regions: [], score: 1, peak: 1 }],
        segs: straight(6), sB: { tracks: { shots: abc } },
    }).map(h => h.b), [[0, 0.2], [2, 3], [5, 6]]);
    equal('a new chapter is marked at its start', structureChanges({ tracks: {} }, { tracks: { chapters: [ch] } }, straight(6))[0].b, [0, 0.2]);
    const timing = structureChanges({ tracks: { shots: abc } }, { tracks: { shots: longer } }, align(abc, longer));
    equal('longer shot reports one timing delta on both clocks', timing.map(d => [d.kind, d.track, d.id, d.a, d.b, d.delta]),
        [['timing', 'shots', 'b', [2, 4], [2, 6], 2]]);

    const frameA = fingerprint(30), frameB = fingerprint(30);
    paint(frameB, 11, [10, 20, 4, 6], 150);
    const segs = straight(6);
    const hunks = buildHunks({ picture: pictureChanges(frameA, frameB, segs), structure: captions, segs, sB: { tracks: { shots: abc } } });
    ok('overlapping subtitle and pixels make one hunk with both kinds and the right shot', hunks.length === 1 &&
        isDeepStrictEqual(hunks[0].kinds, ['picture', 'subtitle']) && isDeepStrictEqual(hunks[0].details, captions) &&
        isDeepStrictEqual(hunks[0].targets.shots, ['b']) && spanNear(hunks[0].b, [2, 2.8], 0.001) &&
        boxNear(hunks[0].regions[0], [10, 20, 4, 6]), JSON.stringify(hunks));
}

function notes() {
    const hunks = [{ id: 'hit', b: [3.5, 3.8] }, { id: 'extra', b: [9, 9.4] }];
    const notes = [{ id: 'silent', t: 0.2, resolution: { status: 'done' } },
        { id: 'fixed', t: 2.1, resolution: { status: 'done' } },
        { id: 'no', t: 9.1, resolution: { status: 'declined' } }];
    // a note's window: the voice line spoken at that moment ('silent'), else the short shot it sits in ('fixed'),
    // else a few seconds around it ('no')
    const segs = straight(12), anchorsA = { shots: [shot('middle', 2, 4)], voice: [{ id: 'v1', start: 0, end: 1.5 }] };
    const result = checkNotes(hunks, notes, segs, { tracks: anchorsA });
    equal('answered note without edits and declined note outside scope', [
        result.checks.silent.changed, result.checks.fixed.hunks, result.checks.no.status,
        result.hunks.map(h => [h.id, h.inScope, h.notes]),
    ], [false, ['hit'], 'declined', [['hit', true, ['fixed']], ['extra', false, []]]]);
    const stored = { a: { tree: 'cp-000000000001', audio: { file: 'media/mix #1.wav' } },
        b: { tree: 'cp-000000000002', audio: null }, hunks, align: segs, anchorsA };
    const decorated = withNotes({}, stored, notes);
    equal('withNotes adds tree and escaped audio URLs, checks notes and omits anchorsA',
        [decorated.a.url, decorated.a.audioUrl, decorated.b.url, decorated.b.audioUrl, decorated.checks, decorated.hunks,
            'anchorsA' in decorated, 'anchorsA' in stored, 'notes' in stored.hunks[0]],
        ['/__vk/tree/cp-000000000001/', '/.video-kit/checkpoints/media/mix%20%231.wav', '/__vk/tree/cp-000000000002/',
            null, result.checks, result.hunks, false, true, false]);

    const layered = withNotes({}, { ...stored, layers: { band: [{ id: 'band-h1', b: [0, 12] }] } }, notes);
    equal('a persistent overlay cannot make every answered note look fixed',
        [layered.checks.silent.changed, layered.layers.band.checks.silent.hunks], [false, ['band-h1']]);

    // Regression: widening the search interval while iterating pulls in every following contiguous shot.
    const scoped = checkNotes([{ id: 'later', b: [5, 5.4] }],
        [{ id: 'first', t: 1, resolution: { status: 'done' } }], straight(6), { tracks: { shots: abc } });
    ok('note in shot A does not claim an edit two shots later', !scoped.checks.first.changed &&
        spanNear(scoped.checks.first.window, [0, 2], 0.01) && !scoped.hunks[0].inScope,
        JSON.stringify({ check: scoped.checks.first, inScope: scoped.hunks[0].inScope }));
}

async function cacheWithAudio() {
    // Regression: the result cache keys on the two tree IDs, even when only the mix changed.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-diff-cache-'));
    fs.writeFileSync(path.join(root, 'vite.config.mjs'), 'export default {};\n');   // rounds are compared only where their trees can be served
    try {
        const cfg = { dir: root, query: {} };
        const audio = path.join(root, 'out/mix.wav');
        fs.mkdirSync(path.dirname(audio));
        for (const round of [1, 2, 3, 4]) {
            fs.writeFileSync(audio, round <= 2 ? 'old mix' : 'new mix');
            createCheckpoint(root, { page: '', round, audio });
        }
        const side = round => checkpointOf(root, '', round);
        await computeDiff(cfg, side(1), side(2));
        const dir = path.join(root, '.video-kit/diffs');
        const file = path.join(dir, fs.readdirSync(dir)[0]);
        fs.writeFileSync(file, JSON.stringify({ version: 3, hunks: [{ b: [0, 600] }] }));
        equal('review endpoint ignores the previous whole-film cache', diffStatus(cfg, '', 2).status, 'none');
        equal('CLI rebuilds an obsolete cache without --force', (await computeDiff(cfg, side(1), side(2))).hunks, []);
        equal('review endpoint sees the rebuilt cache', diffStatus(cfg, '', 2).status, 'ready');
        // Inspect R2 → R3 without starting a scan. A correct cache cannot declare these mixes identical.
        const status = diffStatus(cfg, '', 3);
        ok('remix-only round does not reuse an identical result', status.status === 'none' ||
            (status.status === 'ready' && !status.diff.identical && status.diff.b.audio?.file === side(3).ref.audio.file),
            `R2 → R3 returned ${status.status}, identical=${status.diff?.identical}`);
        // R3 → R4 is itself identical and never needs a browser, including on a cache miss.
        const next = await computeDiff(cfg, side(3), side(4));
        const mixBytes = audio => fs.readFileSync(path.join(root, '.video-kit/checkpoints', audio.file), 'utf8');
        equal('cached identical tree pair uses the requested rounds’ audio',
            [next.identical, mixBytes(next.a.audio), mixBytes(next.b.audio)], [true, 'new mix', 'new mix']);

        // A comparison that failed is remembered: the page is told why and does not start another attempt at once.
        // R2 → R3 differ in their mixes, so they need a scan, and this bare folder has nothing to scan with.
        const diffs = path.join(root, '.video-kit/diffs');
        const listed = suffix => fs.readdirSync(diffs).filter(f => f.startsWith(`${side(2).id}__${side(3).id}__`) && f.endsWith(suffix));
        equal('R2 → R3 starts uncomputed', diffStatus(cfg, '', 3).status, 'none');
        let thrown = '';
        try { await computeDiff(cfg, side(2), side(3)); } catch (e) { thrown = e.message.split('\n')[0]; }
        const after = diffStatus(cfg, '', 3);
        ok('a failed comparison is reported as unavailable, with its reason', !!thrown && after.status === 'unavailable' && after.failed === true && after.reason.includes(thrown.slice(0, 40)),
            JSON.stringify({ thrown, after }));
        equal('the failure is stored beside the results and leaves no lock', [listed('.failed.json').length, listed('.lock').length], [1, 0]);
        const failFile = path.join(diffs, listed('.failed.json')[0]);
        const record = fs.readFileSync(failFile, 'utf8');
        let repeated = '';
        try { await computeDiff(cfg, side(2), side(3)); } catch (e) { repeated = e.message; }
        equal('asked again without --force, the stored failure is the answer and the record keeps its time', [repeated.includes(thrown.slice(0, 40)) && /--force/.test(repeated), fs.readFileSync(failFile, 'utf8')], [true, record]);
        const lockFile = failFile.replace(/\.failed\.json$/, '.lock');
        // Another live job on the same pair: this one must not run beside it, nor remove its lock, nor touch the record.
        const theirs = JSON.stringify({ pid: process.ppid, at: new Date().toISOString(), beat: new Date().toISOString(), progress: 0.3 });
        fs.writeFileSync(lockFile, theirs);
        const before = fs.readFileSync(failFile, 'utf8');
        let busy = '';
        try { await computeDiff(cfg, side(2), side(3), { force: true }); } catch (e) { busy = e.message; }
        equal("a second job leaves the first job's lock and the record alone", [/PID/.test(busy), fs.readFileSync(lockFile, 'utf8'), fs.readFileSync(failFile, 'utf8')], [true, theirs, before]);
        equal('while that job runs the status is building', diffStatus(cfg, '', 3).status, 'building');
        fs.rmSync(lockFile);
        fs.writeFileSync(failFile, JSON.stringify({ ...JSON.parse(before), at: new Date(Date.now() - 31 * 60_000).toISOString() }));
        equal('an old failure no longer blocks a new attempt', diffStatus(cfg, '', 3).status, 'none');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

const exec = promisify(execFile);
const fixture = path.join(import.meta.dirname, 'fixture');
function replace(file, before, after) {
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes(before)) throw new Error(`missing "${before}" in ${path.basename(file)}`);
    fs.writeFileSync(file, text.replace(before, after));
}
function copyFixture(root, modules) {
    for (const entry of ['src', 'public', 'index.html', 'package.json', 'vite.config.mjs', 'video-kit.json']) {
        fs.cpSync(path.join(fixture, entry), path.join(root, entry), { recursive: true });
    }
    fs.symlinkSync(modules, path.join(root, 'node_modules'), 'dir');
}
function prepareFilm(root, kind) {
    const film = path.join(root, 'src/film.tsx');
    if (kind === 'timing' || kind === 'word' || kind === 'chapter') {
        // Keep Film's component array and selector. Export metadata derived from the same
        // cuts and duration main.tsx puts on __director; the probe accepts both versions.
        fs.appendFileSync(film, `
const reviewShots = SHOTS.map((C, i) => ({
    id: ['a', 'b', 'c', 'd'][i], from: i ? CUTS[i - 1] : 0, to: CUTS[i] ?? TOTAL, C,
}));
export { reviewShots as SHOTS };
`);
    }
    if (kind === 'chapter') {
        // A narrow, always visible label changes in every shot. No retiming.
        fs.writeFileSync(path.join(root, 'src/chapters.tsx'), `export const CHAPTERS = [{at:0,name:'Start'},{at:3,name:'Old'}];`);
        replace(film, "import React from 'react';", "import React from 'react';\nimport { CHAPTERS } from './chapters';");
        replace(film, 'label={words[i]} />', `label={words[i]} />
            <div style={{position:'absolute', bottom:8, left:420, background:'black', font:'14px sans-serif'}}>{CHAPTERS[1].name}</div>`);
    }
    if (kind === 'word') {
        // The fixture draws one label per shot. Source C's existing label from a real
        // subtitle cue so a single edit changes both the visible word and the probed track.
        const [,, label] = JSON.parse(fs.readFileSync(path.join(root, 'src/words.json'), 'utf8'));
        fs.writeFileSync(path.join(root, 'src/subs.json'), JSON.stringify([{ a: 6, b: 9, t: label }]));
        replace(film, "import words from './words.json';", "import words from './words.json';\nimport subs from './subs.json';");
        replace(film, 'label={words[i]}', 'label={i === 2 ? subs[0].t : words[i]}');
    }
}
function editFilm(root, kind) {
    if (kind === 'chapter') {
        replace(path.join(root, 'src/chapters.tsx'), "name:'Old'", "name:'New'");
        replace(path.join(root, 'src/shots_cd.tsx'), "background: '#663333'", "background: '#884444'");
    }
    if (kind === 'colour') replace(path.join(root, 'src/shots_ab.tsx'), '#00aa00', '#aa0000');
    if (kind === 'word') replace(path.join(root, 'src/subs.json'), '"shot c"', '"scene c"');
    // D is the last shot; increasing TOTAL extends what is rendered as well as D's exported end.
    if (kind === 'timing') replace(path.join(root, 'src/film.tsx'), 'TOTAL = 12', 'TOTAL = 13');
}
function checkEdit(kind, diff) {
    const [hunk] = diff.hunks;
    const details = JSON.stringify({ structured: diff.structured, hunks: diff.hunks, files: diff.files });
    ok(kind + ': diff reports no page errors', diff.errors?.length === 0, JSON.stringify(diff.errors));
    if (kind === 'chapter') {
        equal('cold scan separates the chapter marker from the later picture edit',
            diff.hunks.map(h => [h.kinds, h.b]), [[['chapter'], [3, 3.2]], [['picture'], [9, 12]]]);
        equal('a narrow persistent label has its own timeline', diff.layers?.band?.hunks.map(h => h.b), [[0, 12]]);
    } else if (kind === 'colour') {
        ok('changing B’s background affects only 3–6 s and most of the frame', diff.hunks.length === 1 &&
            spanNear(hunk.b, [3, 6], 1 / rate) && isDeepStrictEqual(hunk.kinds, ['picture']) &&
            hunk.peak > 0.9 && hunk.regions.some(r => r.w * r.h > 0.9), details);
    } else if (kind === 'word') {
        ok('changing C’s displayed word yields one subtitle + picture hunk at 6–9 s',
            diff.structured?.a && diff.structured?.b && diff.hunks.length === 1 && spanNear(hunk.b, [6, 9], 1 / rate) &&
            isDeepStrictEqual(hunk.kinds, ['picture', 'subtitle']) && isDeepStrictEqual(hunk.targets.shots, ['c']) &&
            hunk.details.some(d => d.kind === 'subtitle' && d.before === 'shot c' && d.after === 'scene c'), details);
    } else {
        ok('extending D by a second yields a timing hunk on D alone',
            diff.structured?.a && diff.structured?.b && isDeepStrictEqual(diff.durations, { a: 12, b: 13 }) &&
            diff.hunks.length === 1 && spanNear(hunk.b, [9, 13], 1 / rate) &&
            isDeepStrictEqual(hunk.targets.shots, ['d']) && hunk.kinds.includes('timing') &&
            hunk.details.some(d => d.kind === 'timing' && d.id === 'd' && d.delta === 1) &&
            diff.align.some(s => s.kind === 'retimed' && s.by === 'd' &&
                spanNear(s.a, [9, 12], 0.001) && spanNear(s.b, [9, 13], 0.001)), details);
    }
}
async function browserPair(kind) {
    const modules = fs.realpathSync(path.join(fixture, 'node_modules'));
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-rounds-' + kind + '-'));
    const configFile = path.join(root, 'vite.config.mjs');
    const state = path.join(root, '.video-kit');
    const emptyBrowsers = path.join(state, 'empty-browsers');
    useBrowsers();
    const env = { ...process.env };
    const noBrowser = { ...env, PLAYWRIGHT_BROWSERS_PATH: emptyBrowsers };
    const vk = (args, commandEnv = env) => exec(process.execPath, [
        path.join(import.meta.dirname, '../scripts/vk.mjs'), ...args, '--project', root,
    ], { env: commandEnv, cwd: root, timeout: 180_000 });
    let server;
    try {
        copyFixture(root, modules);
        fs.mkdirSync(emptyBrowsers, { recursive: true });
        prepareFilm(root, kind);
        // Tree servers reload this config. Installing the plugin here gives each tree its own probe.
        const pluginUrl = new URL('../vite-plugin.mjs', import.meta.url).href;
        replace(configFile, 'plugins: [react()]', 'plugins: [react(), videoKit()]');
        replace(configFile, 'export default defineConfig', `const kitUrl = ${JSON.stringify(pluginUrl)};
const { default: videoKit } = await import(kitUrl);
export default defineConfig`);
        const { createServer } = await import(path.join(modules, 'vite/dist/node/index.js'));
        server = await createServer({ configFile, configLoader: 'native', logLevel: 'error',
            cacheDir: path.join(root, '.vite-cache/node_modules/.vite'),
            server: { host: '127.0.0.1', port: 4701, strictPort: false } });
        await server.listen();
        const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
        const projectFile = path.join(root, 'video-kit.json');
        const cfg = JSON.parse(fs.readFileSync(projectFile, 'utf8'));
        fs.writeFileSync(projectFile, JSON.stringify({ ...cfg, url: origin, thumbs: false, diff: false }));
        async function review(round, args = []) {
            const { stdout, stderr } = await vk(['review', ...args]);
            const url = new URL(stdout.trim().split('\n')[0]);
            if (url.origin !== origin || url.pathname !== '/__vk/review' || url.searchParams.get('round') !== String(round)) {
                throw new Error(`expected hosted R${round}, got ${stdout} ${stderr}`);
            }
        }
        await review(1);
        editFilm(root, kind);
        // With the same content, review normally reuses R1. Explicitly open R2 in that case.
        await review(2, kind === 'identical' ? ['--new-round'] : []);
        const first = await vk(['diff', '--json'], kind === 'identical' ? noBrowser : env);
        const diff = JSON.parse(first.stdout);
        if (kind === 'identical') {
            const fp = path.join(state, 'fingerprints');
            ok('identical rounds work without Chromium and write no fingerprints', diff.identical === true &&
                diff.a.tree === diff.b.tree && diff.hunks.length === 0 && (!fs.existsSync(fp) || !fs.readdirSync(fp).length), first.stdout);
            return;
        }
        checkEdit(kind, diff);
        if (kind === 'chapter') {
            const warm = JSON.parse((await vk(['diff', '--json', '--force'])).stdout);
            equal('fresh and cached fingerprints produce the same local changes', warm.hunks, diff.hunks);
            equal('fresh and cached fingerprints classify the same overlay', warm.layers, diff.layers);
        }
        // JSON mode suppresses scan logging even on a miss. Use the normal CLI for this assertion
        // and an empty browser directory, so starting another scan cannot silently pass.
        const dir = path.join(state, 'diffs');
        const [file] = fs.readdirSync(dir).filter(name => name.endsWith('.json'));
        const mtime = () => fs.statSync(path.join(dir, file), { bigint: true }).mtimeNs;
        const saved = mtime();
        const again = await vk(['diff'], noBrowser);
        ok(kind + ': warm diff reads the cached result without a scan', /^diff R1 → R2/.test(again.stdout) &&
            !/^\s*scanned\b/m.test(again.stderr) && mtime() === saved, again.stdout + again.stderr);
    } finally {
        try {
            server?.httpServer?.closeAllConnections();
            if (server) await server.close();
        } finally { fs.rmSync(root, { recursive: true, force: true }); }
    }
}

for (const suite of [alignment, picture, structure, notes, cacheWithAudio]) {
    try { await suite(); } catch (e) { ok(suite.name, false, e.stack); }
}
if (process.argv.includes('--browser')) {
    for (const kind of ['chapter', 'colour', 'word', 'timing', 'identical']) {
        try { await browserPair(kind); } catch (e) { ok('review rounds: ' + kind, false, e.stack); }
    }
}
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exitCode = fails;
