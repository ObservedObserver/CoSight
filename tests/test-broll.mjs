// Pure Node checks, including display-only fields which must stay off the portable timeline.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UI_FILES } from '../scripts/lib/i18n.mjs';
import { assembleTimeline } from '../templates/vk-timeline.mjs';
import { addLineHints, formatTimelineNote } from '../scripts/timeline.mjs';
import { sha } from '../scripts/lib/core.mjs';
import { alignShots, checkNotes } from '../scripts/lib/diff.mjs';
import { applyNotes, readNotes } from '../scripts/lib/review-notes.mjs';
import { findNote } from '../scripts/lib/review-status.mjs';
import { anchorLine } from '../scripts/tools.mjs';

// Browser .js files are ES modules. Give them that scope explicitly, including on Node 20.
async function inspector() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-inspector-modules-'));
    try {
        fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
        for (const name of UI_FILES) fs.copyFileSync(path.resolve(import.meta.dirname, '../templates', name), path.join(dir, name));
        return await import(path.join(dir, 'vk-review-inspector.js'));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const { reviewLanes, searchClips } = await inspector();
const clock = { lead: 0, sourceFps: 30, outputFps: 30, totalFrames: 1200 };
const source = 'src/scenes/broll.tsx · DeskBroll';
const desk = { id: 'desk', label: 'desk', track: 'broll', start: 4, end: 7, source };
const intro = { id: 'intro', start: 0, end: 4 };
const track = (id, kind, clips) => ({ id, kind, label: id, clips });
const details = clips => ({ clock: 'story', tracks: [
    { ...track('shots', 'shot', clips), declFile: 'src/film.tsx' },
    track('subs', 'text', [intro]), track('chapters', 'chapter', [intro]),
    { ...track('voice', 'voice', [intro]), auto: true },
] });
const wave = { duration: 4, peaks: [.1, .6] };
const audio = [track('music', 'music', [intro]), track('voice-N', 'voice', [{ ...intro, wave }]), track('runs', 'marker', [intro])];
const extra = [track('takes-0', 'take', [{ ...intro, wave, take: 'abc' }]), track('diff', 'diff', [{ ...intro, hunk: 'def' }])];
const many = Array.from({ length: 30 }, (_, i) => ({ id: 'view-' + i, track: 'broll', start: i + 7, end: i + 8 }));
const info = details([intro, desk, ...many, { id: 'logo', track: 'overlay', start: 37, end: 40 }]);
const { lanes, primaryId } = reviewLanes(info, [], clock, audio, extra);
assert.deepEqual(lanes.map(t => t.id), ['diff', 'chapters', 'overlay', 'broll', 'shots', 'voice-N', 'takes-0', 'music', 'subs', 'runs']);
assert.equal(primaryId, 'shots');
const clips = lanes.flatMap(t => t.clips);
const byRef = ref => clips.find(c => c.ref === ref);
assert.deepEqual(lanes[4].clips.map(c => c.id), ['intro']);
assert.equal(lanes[3].label, 'B-roll');
assert.equal(lanes[2].label, 'overlay');
assert.equal(byRef('broll/desk').medium, 'video');
assert.equal(byRef('broll/desk').source, source);
assert.deepEqual(byRef('broll/desk').implementation, { file: 'src/scenes/broll.tsx', symbol: 'DeskBroll' });
assert.equal(byRef('voice-N/intro').wave, wave);
assert.equal(byRef('takes-0/intro').wave, wave);
assert.equal(byRef('takes-0/intro').take, 'abc');
assert.equal(byRef('diff/intro').hunk, 'def');
for (const q of ['role:broll', 'track:broll', 'broll']) assert.deepEqual(searchClips(clips, q), lanes[3].clips);
assert.deepEqual(searchClips(clips, 'role:BROLL desk'), [byRef('broll/desk')]);
assert.deepEqual(searchClips(clips, 'logo track:broll'), []);
assert.deepEqual(searchClips(clips, 'track:shots'), [byRef('shots/intro')]);
assert.equal(searchClips(clips, 'view-').length, 30);
assert.deepEqual(searchClips(clips, 'main'), lanes[4].clips);
assert.deepEqual(searchClips(clips, 'voice-N'), lanes[5].clips);
console.log('ok  track order, audio overlays, display sources and unrestricted search');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-broll-'));
try {
    fs.mkdirSync(path.join(dir, '.video-kit'));
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src/film.tsx'), "export const SHOTS = [\n  { id: 'desk' },\n];");
    fs.writeFileSync(path.join(dir, 'video-kit.json'), '{}');
    const page = '', round = 0;
    const plain = { t: 4, text: 'shorter' };
    const shot = { id: 'desk', ref: 'broll/desk', role: 'broll', source };
    const target = { ...shot, track: 'broll', kind: 'shot', label: 'desk' };
    const ctx = { shot, target, voice: { id: 'desk', text: 'Here' } };
    const edit = { type: 'timing', track: 'broll', id: 'desk', end: { from: 7, to: 6 } };
    const save = (...notes) => applyNotes(dir, { page, round, action: 'append', notes });
    const second = { ...plain, ctx: { target: { ...target, track: 'shots', role: 'main', ref: 'shots/desk' } } };
    const first = { ...plain, ctx, edit };
    assert.equal(save(plain, first, second).changed, 3);
    const [old, note, other] = readNotes(dir, page, round);
    assert.equal(old.id, sha([page, round, undefined, 4, 'shorter', undefined]));
    assert.notEqual(note.id, other.id);
    assert.deepEqual(note.ctx, ctx);
    assert.deepEqual(note.edit, edit);
    assert.equal(save(plain, first, second).changed, 0);
    save({ ...first, id: 'kept-original' }, { ...plain, id: 'kept-another' });
    assert.equal(findNote(dir, page, 'kept-o').id, 'kept-original');
    assert.throws(() => findNote(dir, page, 'kep'), /not found/);
    assert.throws(() => findNote(dir, page, 'kept'), /matches 2 notes/);
    const listing = execFileSync(process.execPath, [path.resolve(import.meta.dirname, '../scripts/vk.mjs'), 'notes', '--project', dir], { encoding: 'utf8' });
    assert.ok(listing.includes('Target: B-roll broll/desk (' + source + ') · Voice desk “Here”'));
    assert.match(listing, /Proposed edit · Timing · B-roll broll\/desk: End 00:07.00 → 00:06.00/);
    assert.doesNotMatch(listing, /Stale/);
    assert.equal(anchorLine({ ctx: { ...ctx, target: second.ctx.target } }),
        `Target: Shot desk (${source}) · B-roll broll/desk (${source}) · Voice desk “Here”`);
    assert.equal(anchorLine({ ctx: { shot: { id: 'desk' }, voice: ctx.voice, target: { kind: 'voice', id: 'desk' } } }), 'Target: Voice desk · Shot desk');
    console.log('ok  legacy hashes, distinct targets, note lookup, same-id anchors and vk notes');

    function live(clips, timebase = clock) {
        const timeline = assembleTimeline(details(clips), [], timebase);
        addLineHints(timeline, dir);
        return timeline;
    }
    const current = JSON.parse(formatTimelineNote(live([desk]), note, true));
    assert.deepEqual(current.note, note);
    assert.equal(current.status, 'found');
    assert.equal(current.current.ref, 'broll/desk');
    assert.equal(current.current.decl.lineHint, 2);
    assert.doesNotMatch(formatTimelineNote(live([desk]), note), /Stale/);
    assert.doesNotMatch(formatTimelineNote(live([{ ...desk, end: 7 + 1 / 30 }]), note), /Stale/);
    const moved = formatTimelineNote(live([{ ...desk, track: undefined, end: 8 }]), note);
    assert.match(moved, /broll\/desk → shots\/desk/);
    assert.match(moved, /Declaration: src\/film.tsx:~2/);
    assert.match(moved, /Stale timing proposal: the clip's timing has changed since the edit was proposed\. Current start 00:04\.00, end 00:08\.00\./);
    const startEdit = { ...note, edit: { ...edit, start: { from: 4, to: 5 } } };
    assert.match(formatTimelineNote(live([{ ...desk, start: 4.1 }]), startEdit), /Stale/);
    const ambiguous = live([{ ...desk, track: 'overlay' }, { ...desk, track: 'custom' }]);
    assert.match(formatTimelineNote(ambiguous, note), /Multiple shots.*overlay\/desk, custom\/desk/);
    const deleted = formatTimelineNote(live([intro]), note);
    assert.match(deleted, /broll\/desk not found/);
    assert.doesNotMatch(deleted, /Stale/);
    assert.match(formatTimelineNote(live([desk]), other), /shots\/desk → broll\/desk/);
    assert.match(formatTimelineNote(live([desk]), { ...note, ctx: undefined }), /Current: broll\/desk/);
    assert.match(formatTimelineNote(live([desk]), old), /No clip target/);
    console.log('ok  current declaration, changed tags, one-frame tolerance and deleted shots');

    // A long shot cannot be recovered by the short-shot heuristic, and the named end is outside the note.
    const structure = { tracks: { shots: [{ id: 'desk', start: 4, end: 37 }] } };
    const { checks } = checkNotes([{ id: 'tail', b: [35, 36] }], [{ ...note, to: 6 }], alignShots([], [], 40, 40), structure);
    assert.deepEqual(checks[note.id].hunks, ['tail']);
    console.log('ok  tagged note maps back to the legacy shot in diff');

    const mainDesk = { id: 'desk', start: 0, end: 30 };
    const insert = { ...desk, start: 60, end: 90 };
    const cut = [mainDesk, { id: 'middle', start: 30, end: 60 }, insert];
    const marked = { ...plain, id: 'insert', t: 60, to: 90, ctx: { target } };
    const straight = alignShots([], [], 90, 90);
    const changes = [{ id: 'unrelated', b: [40, 41] }, { id: 'tail', b: [85, 86] }];
    const legacy = cut.map(({ id, start, end }) => ({ id, start, end }));
    const annotated = legacy.map((c, i) => c.id === 'desk' ? { ...c, trackId: i ? 'broll' : 'shots' } : c);
    for (const shots of [legacy, annotated]) {
        const result = checkNotes(changes, [marked], straight, { tracks: { shots } });
        assert.deepEqual(result.checks.insert.hunks, ['tail']);
        assert.equal(result.hunks[0].inScope, false);
    }
    // A timing proposal can extend right into the other shot. Only the track distinguishes them.
    const overlapping = [{ ...annotated[0], end: 75 }, annotated[2]];
    const partial = { ...marked, t: 65, to: 70 };
    const check = checkNotes(changes, [partial], straight, { tracks: { shots: overlapping } });
    assert.deepEqual(check.checks.insert.hunks, ['tail']);
    const ambiguousOld = overlapping.map(({ trackId, ...c }) => c);
    assert.deepEqual(checkNotes(changes, [partial], straight, { tracks: { shots: ambiguousOld } }).checks.insert.hunks, []);
    const custom = { tracks: { camera: overlapping } };
    assert.deepEqual(checkNotes(changes, [partial], straight, custom).checks.insert.hunks, ['tail']);
    const kindOnly = { ...marked, to: 65, ctx: { target: { kind: 'shot', id: 'desk' } } };
    assert.deepEqual(checkNotes(changes, [kindOnly], straight, { tracks: { shots: annotated } }).checks.insert.hunks, ['tail']);
    const short = [{ id: 'desk', start: 0, end: 10, trackId: 'shots' }, { id: 'desk', start: 4, end: 8, trackId: 'broll' }];
    const nearby = [{ id: 'before', b: [1, 2] }, { id: 'inside', b: [7, 8] }];
    const point = { id: 'pt', t: 3.984, ctx: { shot } };
    const close = checkNotes(nearby, [point, { ...marked, t: 4, to: 5 }], straight, { tracks: { shots: short } });
    assert.deepEqual(close.checks.pt.hunks, ['inside']);
    assert.deepEqual(close.checks.insert.hunks, ['inside']);
    console.log('ok  duplicate shot IDs cannot widen a note to an unrelated edit in new or cached diffs');

    const lookup = (clips, n) => JSON.parse(formatTimelineNote(live(clips, { ...clock, totalFrames: clips.at(-1).end * 30 }), n, true));
    assert.equal(lookup(cut, marked).current.ref, 'broll/desk');
    const survivor = lookup([mainDesk], marked);
    assert.equal(survivor.current, null);
    assert.equal(survivor.status, 'ambiguous');
    assert.deepEqual(survivor.candidates, ['shots/desk']);
    assert.doesNotMatch(formatTimelineNote(live([mainDesk]), marked), /→/);
    const oldPoint = { ...marked, to: undefined, ctx: { shot: { id: 'desk' } } };
    assert.equal(lookup(cut, oldPoint).current.ref, 'broll/desk');
    assert.equal(lookup(cut, kindOnly).current.ref, 'broll/desk');
    assert.equal(lookup([mainDesk], oldPoint).current, null);
    console.log('ok  old notes use the marked time when a shot ID alone cannot establish a move');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
