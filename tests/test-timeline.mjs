import assert from 'node:assert/strict';
import { formatTimeline } from '../scripts/timeline.mjs';
import {
    assembleTimeline, normalizeClock, toFilm, fromFilm, frameAt, clipRef, parseClipRef, findClip, clipsAt, clipsOverlapping,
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

const shot = (id, start, end, track) => ({ id, start, end, track });
const details = (clips, clock = 'source', ...others) => ({ clock, tracks: [
    { id: 'shots', kind: 'shot', label: 'Shots', declFile: 'src/film.tsx', clips }, ...others,
] });
const original = [shot('title', 0, 4), shot('desk', 4, 7), shot('end', 7, 10)];
const old = assembleTimeline(details(original), [4, 7], normal);
assert.equal(old.primaryVideoTrackId, 'shots');
assert.equal(old.duration, 10);
assert.deepEqual(old.tracks.map(t => [t.id, t.medium, t.role, t.origin]), [['shots', 'video', 'main', 'page']]);
assert.deepEqual(old.cuts, [4, 7]);
assert.deepEqual(old.problems, []);
assert.deepEqual(alignmentOf(old), original.map(({ id, start, end }) => ({ id, start, end, clipRef: 'shots/' + id })));
assert.deepEqual(old.tracks[0].clips.map(c => [c.start, c.end]), [[0, 4], [4, 7], [7, 10]]);

const broll = { ...original[1], track: 'broll', file: 'src/scenes/desk.tsx', component: 'Desk', source: 'src/scenes/desk.tsx · Desk' };
const labeled = details([{ ...original[0], track: 'main' }, broll, { ...original[2], track: 'shots' }]);
const before = structuredClone(labeled);
const split = assembleTimeline(labeled, [4, 7], normal);
assert.deepEqual(labeled, before);
assert.deepEqual(split.cuts, old.cuts);
assert.deepEqual(split.tracks.map(t => [t.id, t.role, t.order, t.clips.map(c => c.id)]),
    [['shots', 'main', 0, ['title', 'end']], ['broll', 'broll', 1, ['desk']]]);
assert.deepEqual(alignmentOf(split), old.alignment.map(a => a.id === 'desk' ? { ...a, clipRef: 'broll/desk' } : a));
assert.deepEqual(findClip(split, 'broll/desk').implementation, { file: broll.file, symbol: 'Desk' });
assert.deepEqual(findClip(split, 'broll/desk').decl, { file: 'src/film.tsx' });
assert.deepEqual(clipsAt(split, 4).map(c => c.ref), ['broll/desk']);
assert.deepEqual(clipsAt(split, 7).map(c => c.ref), ['shots/end']);
console.log('ok  tags change only track membership and alignment refs');

const overlap = assembleTimeline(details([shot('desk', 0, 7), broll, shot('badge', 4, 5, 'custom')]), [4], normal);
assert.ok(overlap.tracks.every(t => t.overlap === 'allow'));
assert.deepEqual(overlap.problems.map(p => [p.code, p.severity]), [['alignment.overlap', 'info']]);
assert.deepEqual(alignmentOf(overlap), []);
assert.equal(findClip(overlap, 'shots/desk').start, 0);
assert.equal(findClip(overlap, 'broll/desk').start, 4);
assert.deepEqual(clipsAt(overlap, 4).map(c => c.ref), ['custom/badge', 'broll/desk', 'shots/desk']);
const reversed = assembleTimeline(details([...original].reverse()), [4, 7], normal);
assert.deepEqual(reversed.problems.map(p => p.code), ['alignment.outOfOrder']);
assert.deepEqual(alignmentOf(reversed), []);

const manual = assembleTimeline(details([shot('manual', 200 / 60, 5)], 'film'), [5], fast);
const auto = assembleTimeline(details([shot('auto', 3, 5.5)]), [5], fast);
for (const result of [manual, auto]) {
    assert.equal(result.cuts[0], 200 / 60);
    assert.equal(result.alignment[0].start, 200 / 60);
    assert.equal(result.alignment[0].end, 5);
    assert.equal(frameAt(result.alignment[0].start, fast), 200);
    assert.equal(clipsAt(result, 3.33).length, 1);
}
const basic = assembleTimeline(null, [5], fast);
assert.equal(basic.primaryVideoTrackId, 'cuts');
assert.equal(basic.tracks[0].origin, 'inferred');
assert.equal(basic.tracks[0].overlap, 'allow');
assert.deepEqual(basic.alignment.map(c => [c.start, c.end]), [[0, 200 / 60], [200 / 60, 10]]);
console.log('ok  overlapping and out-of-order shots, custom clocks and inferred cuts');

const voices = ['A', 'B'].map(speaker => ({ id: 'voice-' + speaker, label: speaker, kind: 'voice', clips: [{
    id: 'voice/1', speaker, take: 'take-2', start: 2, end: 3, speechStart: 2.2, speechEnd: 2.8, seam: false, source: 'out/' + speaker + '.wav',
    wave: { duration: 1, peaks: [1] },
}] }));
const withVoice = details([], 'story', { id: 'voice', kind: 'voice', auto: true, clips: [] }, { id: 'custom', kind: 'voice', clips: [] },
    { id: 'diff', kind: 'diff', clips: [] }, { id: 'takes-0', kind: 'take', clips: [] });
const mixed = assembleTimeline(withVoice, [], fast, voices);
assert.deepEqual(mixed.tracks.map(t => t.id), ['shots', 'custom', 'voice-A', 'voice-B']);
assert.deepEqual(clipsAt(mixed, 2).map(c => c.speaker), ['A', 'B']);
for (const tr of mixed.tracks.slice(2)) {
    const c = tr.clips[0];
    assert.equal(tr.origin, 'profile');
    assert.equal(findClip(mixed, c.ref), c);
    assert.deepEqual([c.start, c.end, c.take, c.speechStart, c.speechEnd, c.seam], [2, 3, 'take-2', 2.2, 2.8, false]);
    assert.ok(!('wave' in c));
}

const broken = assembleTimeline(details([
    shot('a', 0, 1), shot('a', 1, 2), shot('a~2', 2, 3), shot('a/b', 3, 4, 'v/x'),
    shot('collision', 4, 5, 'subs'), shot('invalid', NaN, 6), shot('empty', 7, 7), shot('back', 8, 7),
], 'page', { id: 'subs', kind: 'text', clips: [] }), [], normal);
assert.deepEqual(broken.problems.map(p => p.code), ['clip.duplicateId', 'clip.invalidId', 'track.invalidId', 'track.conflict',
    'clip.invalidTime', 'clip.invalidTime', 'clip.invalidTime']);
assert.equal(broken.alignment.length, 5);
assert.equal(clipsAt(broken, 3)[0].ref, 'v%2Fx/a%2Fb');
assert.equal(findClip(broken, 'shots/collision').start, 4);
for (const c of broken.tracks.flatMap(t => t.clips)) assert.equal(findClip(broken, c.ref), c);
console.log('ok  profile replacement, review-only tracks and malformed clip data');

const json = (timeline, args) => JSON.parse(formatTimeline(timeline, { json: true, ...args }));
const selected = (timeline, args) => json(timeline, args).tracks.flatMap(t => t.clips.map(c => c.ref));
assert.deepEqual(json(split, {}), split);
assert.deepEqual(json(auto, { at: '0:03.33' }).at, { film: 200 / 60, frame: 200, page: 5, story: 3 });
assert.equal(formatTimeline(auto, { at: '0:03.33' }).split('\n')[1], 'at 3.333 s · frame 200 · page 5 s · story 3 s');
const accelerated = assembleTimeline(null, [], { ...fast, sourceFps: 45 });
assert.equal(formatTimeline(accelerated, { at: '3.37' }).split('\n')[1], 'at 3.367 s · frame 202 · page 4.489 s · story 2.489 s');
assert.deepEqual(json(accelerated, { at: '3.37' }).at, { film: 202 / 60, frame: 202, page: 202 / 45, story: 202 / 45 - 2 });
assert.deepEqual(selected(overlap, { at: '4' }), ['custom/badge', 'broll/desk', 'shots/desk']);
const composition = assembleTimeline(details([shot('intro', 0, 4), shot('desk', 2, 3, 'broll')], 'film',
    { id: 'chapters', kind: 'chapter', label: 'Chapters', clips: [shot('one', 0, 5)] },
    { id: 'subs', kind: 'text', label: 'Subtitles', clips: [shot('sub', 1, 3)] }), [], normal, voices);
assert.ok(composition.tracks.every(t => t.overlap === 'allow'));
assert.deepEqual(selected(composition, { at: '2' }), ['broll/desk', 'shots/intro', 'subs/sub', 'chapters/one', 'voice-A/voice%2F1', 'voice-B/voice%2F1']);
assert.deepEqual(selected(split, { track: 'broll', from: '0:00:04', to: '7' }), ['broll/desk']);
assert.deepEqual(selected(split, { role: 'broll', to: '4' }), []);
assert.deepEqual(selected(split, { source: broll.file }), ['broll/desk']);
assert.equal(selected(split, { source: 'src/film.tsx' }).length, 3);
assert.deepEqual(selected(mixed, { media: 'out/A.wav' }), ['voice-A/voice%2F1']);
const media = assembleTimeline(details([{ ...broll, media: { src: 'public/desk.mp4', in: 1, out: 4 } }]), [], normal);
assert.deepEqual(selected(media, { media: 'public/desk.mp4' }), ['broll/desk']);
assert.match(formatTimeline(split, { media: 'missing' }), /No clips declare/);
assert.throws(() => formatTimeline(split, { clip: 'broll/dsek' }), /closest refs: broll\/desk/);
assert.match(formatTimeline(broken, { at: '3' }), /v%2Fx\/a%2Fb[\s\S]*Problems:[\s\S]*clip.invalidTime/);
assert.deepEqual(json(broken, { clip: 'shots/a' }).problems, broken.problems);
console.log('ok  timeline formatter, filters, reverse lookup and suggestions');
