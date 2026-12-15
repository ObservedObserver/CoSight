import assert from 'node:assert/strict';
import {
    normalizeClock, toFilm, fromFilm, frameAt, clipRef, parseClipRef, findClip, clipsAt, clipsOverlapping,
    classifyLegacyTrack, legacyKind, isReviewTrack, alignmentOf, validateAlignment,
} from '../templates/vk-timeline.mjs';

const normal = { lead: 0, sourceFps: 60, outputFps: 60, totalFrames: 600 };
const fast = { ...normal, lead: 2, sourceFps: 40 };
for (const clock of ['story', 'page', 'film']) {
    assert.equal(toFilm(3.14, clock, normal), 3.14);
    assert.equal(fromFilm(3.14, clock, normal), 3.14);
}
// Story 4 + lead 2 = page 6. At 40 fps that is frame 240, or film 4 at 60 fps.
// Use a second instant where story and film differ to catch accidental double conversion.
for (const [story, page, film] of [[4, 6, 4], [1, 3, 2], [-2, 0, 0]]) {
    for (const [clock, time] of [['story', story], ['page', page], ['film', film]]) {
        assert.equal(normalizeClock(clock), clock);
        assert.equal(toFilm(time, clock, fast), film);
        assert.equal(fromFilm(film, clock, fast), time);
        assert.equal(fromFilm(toFilm(time, clock, fast), clock, fast), time);
    }
}
assert.equal(normalizeClock(), 'story');
for (const clock of ['source', undefined]) {
    assert.equal(normalizeClock(clock), 'story');
    assert.equal(toFilm(1, clock, fast), 2);
    assert.equal(fromFilm(2, clock, fast), 1);
}
console.log('ok  story, page, film and legacy clocks');

// The second shot starts at story 3, page 5. A 1.5× cut puts it at film 3.333… (frame 200).
for (const [base, expected] of [[normal, 180], [{ ...normal, lead: 2 }, 300], [fast, 200]]) {
    const start = toFilm(3, 'source', base);
    const cut = toFilm(3 + base.lead, 'page', base);
    assert.equal(start, cut);
    assert.equal(start, toFilm(expected / base.outputFps, 'film', base));
    for (const t of [start, cut, +start.toFixed(3), +start.toFixed(2)]) assert.equal(frameAt(t, base), expected);
}
for (let f = 0; f < normal.totalFrames; f++) {
    const t = f / normal.outputFps;
    assert.equal(frameAt(toFilm(t, 'source', normal), normal), f);
    assert.equal(frameAt(+t.toFixed(2), normal), f);
}
assert.equal(frameAt((normal.totalFrames - 0.5) / normal.outputFps, normal), normal.totalFrames - 1);
console.log('ok  shot, page cut, structure and rounded note agree at normal and accelerated speeds');

const clip = (track, id, start, end) => ({ id, ref: clipRef(track, id), start, end });
const first = clip('shots', 'intro', 0, 4);
const desk = clip('shots', 'desk', 4, 7);
const shots = { id: 'shots', medium: 'video', role: 'main', order: 0, clips: [first, desk] };
const timeline = { timebase: fast, duration: 10, tracks: [shots], alignment: [first, desk] };
assert.deepEqual(clipsAt(timeline, 0), [first]);
assert.deepEqual(clipsAt(timeline, 3.99), [first]);
assert.deepEqual(clipsAt(timeline, 3.999), [desk]);
assert.deepEqual(clipsAt(timeline, 4), [desk]);
assert.deepEqual(clipsAt(timeline, 7), []);
assert.deepEqual(clipsOverlapping(timeline, 0, 4), [first]);
assert.deepEqual(clipsOverlapping(timeline, 4, 7), [desk]);
assert.deepEqual(clipsOverlapping(timeline, 3.999, 4.001), [first, desk]);
assert.deepEqual(clipsOverlapping(timeline, 5, 5), []);
assert.deepEqual(clipsOverlapping(timeline, 6, 3), []);
console.log('ok  adjacent clips and half-open windows');

assert.equal(frameAt(-1, fast), 0);
assert.equal(frameAt(2, fast), 120);
assert.equal(frameAt(10, fast), 599);
assert.equal(frameAt(20, fast), 599);
const cut = 242 / 60;
const note = +cut.toFixed(2);
assert.equal(note, 4.03);
assert.ok(note < cut);
assert.equal(frameAt(note, fast), 242);
assert.equal(frameAt(note, fast), frameAt(cut, fast));
const last = clip('shots', 'last', cut, 10);
const fractional = { ...timeline, tracks: [{ ...shots, clips: [{ ...first, end: cut }, last] }] };
assert.deepEqual(clipsAt(fractional, note), [last]);
assert.deepEqual(clipsAt(fractional, 599 / 60), [last]);
console.log('ok  rounded notes hit the captured frame, including at a fractional cut');

const insert = clip('broll', 'desk', 4, 7);
const overlay = clip('gfx', 'badge', 4, 5);
const sub = clip('subs', 'line', 3, 6);
const layers = { ...timeline, tracks: Object.freeze([
    shots,
    { id: 'subs', medium: 'text', role: 'subs', order: 100, clips: [sub] },
    { id: 'broll', medium: 'video', role: 'broll', order: 2, clips: [insert] },
    { id: 'gfx', medium: 'video', role: 'overlay', order: 2, clips: [overlay] },
]) };
assert.deepEqual(clipsAt(layers, 4), [insert, overlay, desk, sub]);
assert.deepEqual(clipsOverlapping(layers, 4, 5), [insert, overlay, desk, sub]);
assert.equal(clipRef('broll', 'desk'), 'broll/desk');
assert.deepEqual(parseClipRef('broll/desk'), { trackId: 'broll', clipId: 'desk' });
assert.equal(findClip(layers, 'shots/desk'), desk);
assert.equal(findClip(layers, 'broll/desk'), insert);
assert.equal(findClip(layers, 'gfx/desk'), undefined);
for (const ref of ['desk', '/desk', 'shots/', 'shots/desk/extra']) {
    assert.equal(parseClipRef(ref), undefined);
    assert.equal(findClip(layers, ref), undefined);
}
assert.throws(() => clipRef('shots', 'desk/extra'));
console.log('ok  compositing order and track-scoped clip identities');

for (const [id, kind, medium, role] of [
    ['shots', 'shot', 'video', 'main'],
    ['cuts', 'shot', 'video', 'main'],
    ['voice', 'voice', 'audio', 'voice'],
    ['voice-N', 'voice', 'audio', 'voice'],
    ['music', 'music', 'audio', 'music'],
    ['music-edits', 'marker', 'data', 'marker'],
    ['subs', 'text', 'text', 'subs'],
    ['headlines', 'text', 'text', 'title'],
    ['annotations', 'text', 'text', 'annotation'],
    ['chapters', 'chapter', 'data', 'chapter'],
    ['markers', 'marker', 'data', 'marker'],
]) {
    assert.deepEqual(classifyLegacyTrack({ id, kind }), { medium, role }, id);
    assert.equal(legacyKind({ medium, role }), kind, id);
    assert.equal(isReviewTrack({ kind }), false, id);
}
assert.equal(legacyKind({ medium: 'video', role: 'broll' }), 'shot');
for (const track of [{ id: 'takes-0', kind: 'take' }, { id: 'diff', kind: 'diff' }]) {
    assert.equal(isReviewTrack(track), true);
    assert.equal(classifyLegacyTrack(track), null);
}
console.log('ok  legacy tracks round-trip and review layers stay out of the film');

assert.deepEqual(alignmentOf(layers), [first, desk]);
const gap = [first, { ...desk, start: 5 }];
assert.equal(validateAlignment(gap), null);
assert.deepEqual(alignmentOf({ ...timeline, alignment: gap }), gap);
for (const [alignment, code] of [
    [[first, { ...desk, start: 3 }], 'alignment.overlap'],
    [[desk, first], 'alignment.outOfOrder'],
    [[{ ...desk, end: 4 }], 'alignment.invalidSpan'],
]) {
    const problem = validateAlignment(alignment);
    assert.equal(problem.severity, 'info');
    assert.equal(problem.code, code);
    assert.deepEqual(alignmentOf({ ...timeline, alignment }), []);
}
console.log('ok  gaps preserve alignment and invalid sequences fall back to elapsed time');
