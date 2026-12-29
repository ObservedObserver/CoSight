// The cut in film.json without media, browser or disk: where clips land, what each edit does, undo and conflicts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { applyOps, cutImpact, format, newCut, resolveCut, revert, validate } from '../templates/vk-cut.mjs';
import { createCut, edit, readCut, receipts, restoreCut } from '../scripts/lib/cut-store.mjs';
import { captionsOf } from '../scripts/lib/cut-render.mjs';
import { differences, fixed, join, locate, parseTranscript, retime, sentences, snap, tidy, whole } from '../scripts/lib/transcript.mjs';
import { parseProbe } from '../scripts/lib/footage.mjs';

const base = () => {
    const doc = newCut(30, 1920, 1080);
    doc.media = { talk: { file: 'talk.mp4', frames: 9000, kind: 'video' }, desk: { file: 'desk.mp4', frames: 600, kind: 'video' }, song: { file: 'song.m4a', frames: 3000, kind: 'audio' } };
    doc.tracks[0].clips = [{ id: 'a', media: 'talk', in: 100, out: 200 }, { id: 'b', media: 'talk', in: 300, out: 450 }, { id: 'c', media: 'talk', in: 500, out: 560 }];
    doc.tracks[1].clips = [{ id: 'desk', media: 'desk', in: 0, out: 60, at: { media: 'talk', src: 330, clip: 'main/b' } }];
    doc.tracks[2].clips = [{ id: 'note', graphic: 'Note', at: { media: 'talk', src: 510 }, to: { media: 'talk', src: 540 } }];
    doc.tracks[3].clips = [{ id: 'bed', media: 'song', in: 0, out: 3000, at: 0 }];
    return validate(doc);
};
const at = (doc, ref) => { const c = resolveCut(doc).clips.find(c => c.ref === ref); return c && [c.start, c.end]; };
const run = (doc, ...ops) => applyOps(doc, ops).doc;

test('clips follow each other and the rest is attached to what is said', () => {
    const doc = base(), film = resolveCut(doc);
    assert.equal(film.frames, 310);
    assert.deepEqual(['main/a', 'main/b', 'main/c', 'cover/desk', 'graphics/note', 'sound/bed'].map(r => at(doc, r)), [[0, 100], [100, 250], [250, 310], [130, 190], [260, 290], [0, 310]]);
});

test('taking something out earlier leaves every picture on the same words', () => {
    const doc = run(base(), { op: 'remove', clip: 'main/a' });
    assert.deepEqual([at(doc, 'main/b'), at(doc, 'cover/desk'), at(doc, 'graphics/note')], [[0, 150], [30, 90], [160, 190]]);
    const cut = run(base(), { op: 'cutout', clip: 'main/b', from: 310, to: 320 });
    assert.deepEqual([at(cut, 'main/b'), at(cut, 'main/b-2'), at(cut, 'cover/desk')], [[100, 110], [110, 240], [120, 180]]);
    const moved = run(base(), { op: 'move', clip: 'main/c', before: 'main/a' });
    assert.deepEqual([at(moved, 'graphics/note'), at(moved, 'cover/desk')], [[10, 40], [190, 250]]);
});

test('review distinguishes new problems from existing ones and flags a change under an untouched clip', () => {
    const d = base();
    d.tracks[2].clips.push({ id: 'arrow', graphic: 'Arrow', at: { clip: 'main/a', edge: 'start' }, frames: 20,
        cues: { old: { media: 'talk', src: 70 }, hit: { media: 'talk', src: 101 } } });
    const impact = cutImpact(applyOps(d, [{ op: 'slip', clip: 'a', by: 5 }, { op: 'remove', clip: 'b' }]));
    assert.deepEqual(impact.loose.map(p => [p.ref, p.code, p.cue]), [['cover/desk', 'detached', undefined], ['graphics/arrow', 'cue-lost', 'hit']]);
    assert.deepEqual(impact.moved, []);
    assert.deepEqual(cutImpact(applyOps(d, { op: 'slip', clip: 'a', by: -1 })).moved, ['graphics/arrow']);
    assert.deepEqual(cutImpact(applyOps(d, { op: 'remove', clip: 'a' })).loose.map(p => p.ref), ['graphics/arrow']);
});

test('a clip whose words are gone is reported, never shown somewhere else', () => {
    const out = applyOps(base(), { op: 'trim', clip: 'main/b', edge: 'in', to: 340 });
    assert.deepEqual(out.after.problems.map(p => [p.ref, p.code]), [['cover/desk', 'detached']]);
    assert.equal(at(out.doc, 'cover/desk'), undefined);
    // only the first of the words is gone: it starts with what is left of them
    assert.deepEqual(at(run(base(), { op: 'trim', clip: 'main/c', edge: 'in', to: 520 }), 'graphics/note'), [250, 270]);
    // only the last: it ends with the clip under it, and says so
    const late = applyOps(base(), { op: 'trim', clip: 'main/c', edge: 'out', to: 530 });
    assert.deepEqual([at(late.doc, 'graphics/note'), late.after.problems[0].code], [[260, 280], 'cut-short']);
});

test('trim ripples, roll keeps the length, slip keeps the place', () => {
    assert.deepEqual(resolveCut(run(base(), { op: 'trim', clip: 'main/a', edge: 'out', by: -10 })).clips.slice(0, 3).map(c => [c.in, c.out, c.start]), [[100, 190, 0], [300, 450, 90], [500, 560, 240]]);
    assert.deepEqual(resolveCut(run(base(), { op: 'roll', clip: 'main/a', by: 10 })).clips.slice(0, 2).map(c => [c.in, c.out, c.start]), [[100, 210, 0], [310, 450, 110]]);
    assert.deepEqual(resolveCut(run(base(), { op: 'slip', clip: 'main/a', by: 5 })).clips[0].in, 105);
});

test('speed changes the length, and a source that runs out is reported', () => {
    assert.deepEqual(at(run(base(), { op: 'set', clip: 'main/a', key: 'speed', value: 2 }), 'main/a'), [0, 50]);
    const doc = run(base(), { op: 'insert', track: 'cover', clip: { id: 'late', media: 'desk', in: 590, at: 10, to: 90 } });
    assert.deepEqual([at(doc, 'cover/late'), resolveCut(doc).problems[0].code], [[10, 20], 'cut-short']);
});

test('splitting moves anchors to the half they belong to', () => {
    const doc = run(base(), { op: 'insert', track: 'graphics', clip: { id: 'end', text: 'End', frames: 10, at: { clip: 'main/b', edge: 'end', offset: -20 } } }, { op: 'split', clip: 'main/b', src: 320, id: 'late' });
    assert.equal(doc.tracks[1].clips[0].at.clip, 'main/late');
    assert.equal(doc.tracks[2].clips[1].at.clip, 'main/late');
    assert.deepEqual([at(doc, 'cover/desk'), at(doc, 'graphics/end')], [[130, 190], [230, 240]]);
});

test('bad edits are refused whole and leave the cut alone', () => {
    const doc = base(), before = format(doc);
    for (const [op, code] of [
        [{ op: 'trim', clip: 'main/a', edge: 'out', to: 9001 }, 'range'], [{ op: 'trim', clip: 'main/a', edge: 'in', to: 200 }, 'range'], [{ op: 'remove', clip: 'main/zzz' }, 'ref'],
        [{ op: 'set', clip: 'main/a', key: '__proto__', value: 1 }, 'field'], [{ op: 'set', clip: 'main/a', key: 'props.__proto__', value: 1 }, 'field'], [{ op: 'set', clip: 'main/a', key: 'zoom', value: 99 }, 'value'],
        [{ op: 'insert', track: 'main', clip: { id: 'x', media: 'song', in: 0, out: 10 } }, 'clip'], [{ op: 'insert', track: 'main', clip: { id: 'a', media: 'talk', in: 0, out: 10 } }, 'duplicate'],
        [{ op: 'insert', track: 'main', clip: { id: '../x', media: 'talk', in: 0, out: 10 } }, 'id'], [{ op: 'media', id: 'talk', media: null }, 'used'], [{ op: 'constructor' }, 'op'],
        [{ op: 'insert', track: 'main', clip: { id: 'x', media: 'talk', in: 0.5, out: 10 } }, 'value'],
    ]) assert.throws(() => applyOps(doc, [{ op: 'remove', clip: 'main/c' }, op]), { code }, JSON.stringify(op));
    assert.equal(format(doc), before);
    assert.deepEqual(JSON.parse(before), doc);
});

test('undo takes back one edit and keeps the later ones', () => {
    const doc = base();
    for (const ops of [[{ op: 'remove', clip: 'main/b' }], [{ op: 'move', clip: 'main/c', before: 'main/a' }], [{ op: 'cutout', clip: 'main/b', from: 350, to: 360 }], [{ op: 'split', clip: 'main/b', src: 400 }],
        [{ op: 'set', clip: 'graphics/note', key: 'props.title', value: 'Hi' }], [{ op: 'set', clip: 'main/a', key: 'id', value: 'intro' }], [{ op: 'media', id: 'x', media: { file: 'x', frames: 5, kind: 'audio' } }],
        [{ op: 'remove', clip: 'main/a' }, { op: 'remove', clip: 'main/b' }]]) {
        const first = applyOps(doc, ops), later = applyOps(first.doc, [{ op: 'insert', track: 'main', clip: { id: 'z', media: 'desk', in: 0, out: 9 } }, { op: 'set', clip: 'main/c', key: 'gain', value: 3 }]);
        const back = revert(later.doc, first), want = applyOps(doc, [{ op: 'insert', track: 'main', clip: { id: 'z', media: 'desk', in: 0, out: 9 }, after: ops[0].op === 'move' ? 'main/b' : 'main/c' }, { op: 'set', clip: 'main/c', key: 'gain', value: 3 }]);
        assert.deepEqual(resolveCut(back.doc), resolveCut(want.doc), JSON.stringify(ops));
    }
    const one = applyOps(doc, { op: 'trim', clip: 'main/a', edge: 'out', by: -5 }), two = applyOps(one.doc, { op: 'trim', clip: 'main/a', edge: 'out', by: -5 });
    assert.throws(() => revert(two.doc, one), { code: 'changed-since' });
});

test('the store: receipts, hand edits, conflicts and many writers at once', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cosight-cut-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    await assert.rejects(edit(root, { ops: [] }), { code: 'missing' });
    createCut(root, base());
    const plan = await edit(root, { ops: { op: 'remove', clip: 'main/a' }, plan: true });
    assert.equal(plan.receipt, null);
    assert.equal(receipts(root).length, 0);
    assert.equal((await edit(root, { ops: { op: 'set', clip: 'main/a', key: 'zoom', value: 1.2 }, by: 'ann' })).receipt.id, 'e0001');

    const file = path.join(root, 'film.json');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"in":500', '"in":505'));
    await edit(root, { ops: { op: 'set', clip: 'main/b', key: 'gain', value: 2 } });
    const log = receipts(root);
    assert.deepEqual(log.map(r => [r.id, r.by, !!r.outside]), [['e0001', 'ann', false], ['e0002', 'file', true], ['e0003', 'agent', false]]);
    await edit(root, { undo: 'e0002' });
    const doc = readCut(root);
    assert.equal(doc.tracks[0].clips[2].in, 500);
    assert.equal(doc.tracks[0].clips[1].gain, 2);
    await assert.rejects(edit(root, { undo: 'e0002' }), /already undone/);
    await assert.rejects(edit(root, { ops: { op: 'set', clip: 'main/a', key: 'zoom', value: 2 }, expect: { 'main/a#zoom': 1 } }), { code: 'conflict' });

    await Promise.all(Array.from({ length: 40 }, (_, i) => edit(root, { ops: { op: 'insert', track: 'main', clip: { id: 'n' + i, media: 'desk', in: i, out: i + 5 } } })));
    assert.equal(readCut(root).tracks[0].clips.length, 43);
    assert.equal(new Set(receipts(root).map(r => r.id)).size, 44);
    fs.writeFileSync(file, '{ nope');
    await assert.rejects(edit(root, { undo: true }), /not valid JSON/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{ nope');
});

const W = (text, step = 0.4, gap = 0.1) => text.split(' ').map((w, i) => ({ a: i * step, b: (i + 1) * step - gap, text: w }));
test('quotes find their words, and say what to do when they do not', () => {
    const words = W('So, we need a lot of pictures. Then we need a plan. It was the 1st one');
    assert.deepEqual(locate(words, 'We need a LOT', 'x'), [1, 4]);
    assert.deepEqual(locate(words, 'the first one', 'x'), [14, 16]);
    assert.deepEqual(locate(words, 's1', 'x'), [7, 11]);
    assert.deepEqual(locate(words, 's0-s1', 'x'), [0, 11]);
    assert.throws(() => locate(words, 'we need a', 'x'), /2 times/);
    assert.throws(() => locate(words, 'need a lot of picture', 'x'), /Closest: .*need a lot of pictures/);
    assert.throws(() => locate(words, 'something else entirely now', 'x'), e => /not in x/.test(e.message) && !/Closest/.test(e.message));
    const zh = [..."我们先取极限，然后看面积。"].reduce((o, ch) => (/\p{P}/u.test(ch) ? (o.at(-1).text += ch) : o.push({ a: o.length, b: o.length + 0.8, text: ch }), o), []);
    assert.deepEqual(locate(zh, '取极限', 'x'), [3, 5]);
    assert.equal(join(zh), '我们先取极限，然后看面积。');
    assert.equal(join([{ text: 'we' }, { text: "don't" }, { text: 'stop' }, { text: '.' }]), "we don't stop.");
    assert.equal(sentences(zh).length, 1);
});

test('corrections apply across words and keep the times', () => {
    const words = W('the engineer Federico Fagin, was here');
    assert.deepEqual(fixed(words, { 'Federico Fagin': 'Federico Faggin' }).map(w => w.text), ['the', 'engineer', 'Federico', 'Faggin,', 'was', 'here']);
    assert.deepEqual([fixed(words, { 'Federico Fagin': 'F' })[2].a, fixed(words, { 'Federico Fagin': 'F' })[2].b], [words[2].a, words[3].b]);
    assert.equal(fixed([{ a: 0, b: 1, text: '取直线了' }], { 取直线: '取极限' })[0].text, '取极限了');
});

test('cuts land on a quiet frame beside the word', () => {
    const levels = new Int8Array(400).fill(-20), words = [{ a: 0.5, b: 1.0, text: 'one' }, { a: 1.6, b: 2.0, text: 'two' }];
    levels.fill(-70, 110, 150);
    const into = snap({ words, levels }, 1, 'in', 30, 999).frame / 30, out = snap({ words, levels }, 0, 'out', 30, 999).frame / 30;
    assert.ok(into > 1.1 && into < 1.5 && out > 1.09 && out < 1.35, `${into} ${out}`);
    // a pause hidden inside the word after it
    const quiet = new Int8Array(400).fill(-80); quiet.fill(-20, 300, 340);
    assert.ok(Math.abs(tidy([{ a: 1, b: 3.4, text: 'late' }], quiet)[0].a - 3) < 0.03);
});

test('transcripts come from Whisper JSON and subtitles', () => {
    assert.deepEqual(parseTranscript('{"language":"en","segments":[{"words":[{"word":" Hello","start":1,"end":1.4,"probability":0.9}]}]}', 'x').words, [{ a: 1, b: 1.4, text: 'Hello', conf: 0.9 }]);
    const srt = parseTranscript('1\r\n00:00:01,000 --> 00:00:03,000\r\n<i>two words</i>\r\n\r\n2\n00:01:00,500 --> 00:01:01,500\n面积。好\n', 'zh-CN');
    assert.ok(srt.approx);
    assert.deepEqual(srt.words.map(w => w.text), ['two', 'words', '面', '积。', '好']);
    assert.equal(srt.words[2].a, 60.5);
    assert.throws(() => parseTranscript('{"segments":[{"text":"no words"}]}', 'x'), /word_timestamps/);
});

test('differences between what was planned and heard', () => {
    const d = (a, b) => differences(a.split(' '), b.split(' ')).map(({ i, ni, j, nj }) => [i, ni, j, nj]);
    assert.deepEqual(d('a b c d', 'a b c d'), []);
    assert.deepEqual(d('a b c d', 'a c d'), [[1, 1, 1, 0]]);
    assert.deepEqual(d('a b c d', 'a b x y c d'), [[2, 0, 2, 2]]);
    assert.deepEqual(d('a b c d', 'a z c d'), [[1, 1, 1, 1]]);
});

test('what ffmpeg says about phone footage', () => {
    const p = parseProbe(`Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'IMG_1.MOV':
  Duration: 00:01:02.50, start: 0.000000, bitrate: 1 kb/s
  Stream #0:0[0x1](und): Video: hevc (Main 10) (hvc1 / 0x31637668), yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67), 1920x1080, 8000 kb/s, 29.98 fps, 30 tbr, 600 tbn (default)
    Side data:
      DOVI configuration record: version: 1.0
      displaymatrix: rotation of -90.00 degrees
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 180 kb/s (default)
  Stream #0:2[0x3](und): Audio: none (apac / 0x63617061), 48000 Hz, 5 channels
At least one output file must be specified`);
    assert.deepEqual([p.duration, p.video.width, p.video.height, p.video.hdr, p.video.fps, p.audio.length, p.audio[0].stream, p.audio[0].codec, p.format.includes('mov')], [62.5, 1080, 1920, 'hlg', 29.98, 1, 1, 'aac', true]);
    const sd = parseProbe(`  Duration: 00:00:10.00, start: 0\n  Stream #0:0: Video: h264 (High), yuv420p(progressive), 720x576 [SAR 16:15 DAR 4:3], 25 fps, 25 tbr\n  Stream #0:1: Video: png, rgb24, 500x500, 90k tbr (attached pic)`);
    assert.deepEqual([sd.video.width, sd.video.height, sd.video.matrix, sd.audio.length], [768, 576, '', 0]);
});

test('an undo can be undone, and a broken or half-saved film.json is recovered', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-cut-undo-')), file = path.join(dir, 'film.json'), last = path.join(dir, '.video-kit/edits/last.json');
    try {
        const d = newCut(30, 640, 360);
        d.media.talk = { file: 'talk.mp4', frames: 300, kind: 'video' };
        createCut(dir, d);
        const now = () => readCut(dir).tracks[0].clips.map(c => `${c.id}${c.gain ?? ''}`).join(' ');
        await edit(dir, { ops: { op: 'insert', track: 'main', clip: { id: 'a', media: 'talk', in: 0, out: 90 } } });
        await edit(dir, { ops: { op: 'insert', track: 'main', clip: { id: 'b', media: 'talk', in: 100, out: 190 } } });
        await edit(dir, { ops: { op: 'set', clip: 'a', key: 'gain', value: 3 } });
        const undo = await edit(dir, { undo: true });
        assert.equal(now(), 'a b');
        await edit(dir, { undo: undo.receipt.id });
        assert.equal(now(), 'a3 b');
        await edit(dir, { undo: true });
        assert.equal(now(), 'a b', 'the gain again, not clip b');
        // stopped between the log and the film: the next undo takes back what is really there
        const before = fs.readFileSync(file);
        await edit(dir, { ops: { op: 'set', clip: 'a', key: 'gain', value: 5 } });
        fs.writeFileSync(file, before); fs.writeFileSync(last, before);
        await edit(dir, { undo: true });
        assert.equal(now(), 'a');
        // stopped between the film and the copy kept of it: nobody changed anything by hand
        const old = fs.readFileSync(last), n = receipts(dir).length;
        await edit(dir, { ops: { op: 'set', clip: 'a', key: 'gain', value: 6 } });
        fs.writeFileSync(last, old);
        await edit(dir, { ops: { op: 'set', clip: 'a', key: 'zoom', value: 2 } });
        assert.deepEqual(receipts(dir).slice(n).map(r => !!r.outside), [false, false]);
        fs.writeFileSync(file, '{ broken');
        await assert.rejects(edit(dir, { undo: true }), /vk cut restore/);
        const kept = await restoreCut(dir);
        assert.equal(now(), 'a6');
        assert.equal(fs.readFileSync(kept, 'utf8'), '{ broken');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a word before a pause keeps its place', () => {
    // 1 s of voice, 0.8 s of quiet, voice again: the recognizer stretched the word over the quiet after it
    const levels = Int8Array.from({ length: 260 }, (_, i) => (i >= 100 && i < 180 ? -50 : -20));
    assert.deepEqual(tidy([{ a: 0.6, b: 1.78, text: 'quickly.' }], levels).map(w => [w.a, Math.abs(w.b - 1) < 0.06]), [[0.6, true]]);
    const [late] = tidy([{ a: 0.9, b: 2.3, text: 'Then' }], levels);
    assert.ok(Math.abs(late.a - 1.8) < 0.06, String(late.a));
    assert.deepEqual(whole([{ a: 0, b: 1, text: '对吗' }, { a: 1, b: 1, text: '？' }, { a: 2, b: 3, text: '，我们' }]).map(w => w.text), ['对吗？', '我们']);
});

test('captions break into even lines, and short remarks join their neighbour', () => {
    const said = 'And so we were trying to figure out how people could upload their photos relatively quickly. Right? But what happened next was smaller'.split(' '), d = newCut(30, 640, 360);
    const words = said.map((text, i) => ({ a: i * 0.3, b: i * 0.3 + 0.25, text }));
    d.media.talk = { file: 'x', frames: 900, kind: 'video' };
    d.tracks[0].clips.push({ id: 'a', media: 'talk', in: 27, out: 300 });   // starts at "were"
    const cues = captionsOf({ doc: d, film: resolveCut(d), words: new Map([['talk', words]]) });
    assert.ok(cues.every(c => c.text.length <= 44 && c.end - c.start >= 18 && c.text.split(' ').length > 2), JSON.stringify(cues));
    assert.match(cues[0].text, /^Were trying/);
    assert.ok(cues.every((c, i) => !i || c.start >= cues[i - 1].end));
});

test('a cut a few frames into a word keeps what hangs on it, a cut past the word does not', () => {
    const d = newCut(30, 640, 360);
    d.media.talk = { file: 'x', frames: 900, kind: 'video' };
    d.tracks[0].clips.push({ id: 'a', media: 'talk', in: 100, out: 300 });
    d.tracks[2].clips.push({ id: 'g', graphic: 'G', at: { media: 'talk', src: 150, mid: 156, clip: 'main/a' }, to: { media: 'talk', src: 250, mid: 244, clip: 'main/a' }, cues: { hit: { media: 'talk', src: 200, mid: 206, clip: 'main/a' } } });
    const after = (...ops) => { const r = resolveCut(applyOps(d, ops).doc), g = r.clips.find(c => c.ref === 'graphics/g'); return [g?.start, g?.end, g?.beats.hit, ...r.problems.map(p => p.code)]; };
    assert.deepEqual(after({ op: 'trim', clip: 'a', edge: 'in', to: 154 }), [0, 96, 46]);
    assert.deepEqual(after({ op: 'cutout', clip: 'a', from: 160, to: 203 }), [50, 107, 10]);
    assert.deepEqual(after({ op: 'trim', clip: 'a', edge: 'out', to: 246 }), [50, 146, 50]);
    assert.deepEqual(after({ op: 'trim', clip: 'a', edge: 'in', to: 180 }), [0, 70, 20, 'late-start']);
    assert.deepEqual(after({ op: 'cutout', clip: 'a', from: 160, to: 230 }), [50, 80, undefined, 'cue-lost']);
    // more than half of the word is gone: the picture must not slide on to the next one
    assert.deepEqual(after({ op: 'cutout', clip: 'a', from: 140, to: 158 }).slice(3), ['late-start']);
});

test('what hangs on words stays with its own use of them', () => {
    const d = newCut(30, 640, 360), P = (src, clip) => ({ media: 'talk', src, mid: src + 4, clip });
    d.media.talk = { file: 'x', frames: 900, kind: 'video' };
    // the same words open the film as a teaser and come again later
    d.tracks[0].clips.push({ id: 'teaser', media: 'talk', in: 100, out: 200 }, { id: 'card', text: 'Title', frames: 30 }, { id: 'body', media: 'talk', in: 50, out: 300 });
    d.tracks[2].clips.push({ id: 'g', graphic: 'G', at: P(150, 'main/teaser'), to: { media: 'talk', src: 180, mid: 176, clip: 'main/teaser' } });
    assert.deepEqual(at(d, 'graphics/g'), [50, 80]);
    const cut = applyOps(d, { op: 'trim', clip: 'main/teaser', edge: 'out', to: 140 });
    assert.deepEqual([at(cut.doc, 'graphics/g'), cut.after.problems.map(p => p.code)], [undefined, ['detached']]);
    // its end is gone: it stops with its own clip instead of reaching across the film
    const short = applyOps(d, { op: 'trim', clip: 'main/teaser', edge: 'out', to: 165 });
    assert.deepEqual([at(short.doc, 'graphics/g'), short.after.problems.map(p => p.code)], [[50, 65], ['cut-short']]);
    // words taken out of the middle leave two pieces of one take, and it hangs on both
    const two = applyOps(d, { op: 'cutout', clip: 'main/teaser', from: 160, to: 165 });
    assert.deepEqual([at(two.doc, 'graphics/g'), two.after.problems, two.doc.tracks[0].clips[1].part], [[50, 75], [], 'teaser']);
});

test('a cue outside its graphic, and sound that has no room before the film, are reported', () => {
    const d = newCut(30, 640, 360);
    d.media.talk = { file: 'x', frames: 900, kind: 'video' };
    d.tracks[0].clips.push({ id: 'a', media: 'talk', in: 100, out: 300, lead: 12 });
    d.tracks[2].clips.push({ id: 'g', graphic: 'G', at: { media: 'talk', src: 150 }, frames: 30, cues: { late: { media: 'talk', src: 200 } } });
    assert.deepEqual(resolveCut(d).problems.map(p => p.code), ['lead-lost', 'cue-outside']);
    assert.deepEqual(resolveCut(d).clips[0].heard, [0, 200]);
    // words cut off at the edge must not come back through a tail that ran past it
    const tail = run(newWith({ tail: 20 }), { op: 'cutout', clip: 'a', from: 250, to: 300 });
    assert.deepEqual([tail.tracks[0].clips[0].out, tail.tracks[0].clips[0].tail], [250, undefined]);
});
const newWith = extra => { const d = newCut(30, 640, 360); d.media.talk = { file: 'x', frames: 900, kind: 'video' }; d.tracks[0].clips.push({ id: 'a', media: 'talk', in: 100, out: 300, ...extra }); return d; };

test('a value of the wrong kind anywhere in the file is refused', () => {
    for (const spoil of [d => { d.media.talk.gain = '-6'; }, d => { d.media.talk.volume = 3; }, d => { d.captions = { burn: 'yes' }; }, d => { d.subtitles = true; }, d => { d.tracks[0].clips.push({ id: 't', text: 'x', frames: 9, gain: 3 }); }]) {
        const d = newWith({}); spoil(d);
        assert.throws(() => validate(d));
    }
});

test('undoing the first of several changes to a clip says what came after it', () => {
    const d = newWith({}), made = applyOps(d, { op: 'insert', track: 'graphics', clip: { id: 't', text: 'x', at: 0, frames: 30 } }), later = run(made.doc, { op: 'set', clip: 'graphics/t', key: 'props.size', value: 80 });
    assert.throws(() => revert(later, made), /changed|since/);
});

test('the times of the second recognizer are put on the words of the first', () => {
    const words = 'you do not draw it small you draw it huge'.split(' ').map((text, i) => ({ text, a: i * 0.3, b: i * 0.3 + 0.3 })), times = words.filter((_, i) => i !== 4).map(w => ({ ...w, a: w.a + 0.24, b: w.b + 0.24 }));
    times.at(-1).text = 'huge.';
    const got = retime(words, times, new Int8Array());
    for (const [i, w] of got.entries()) assert.ok(Math.abs(w.a - words[i].a - 0.24) < 0.02 && w.b >= w.a, `${w.text} ${w.a}`);
    // the same words, but nowhere near: that is another sentence
    const far = retime(words, times.map(t => ({ ...t, a: t.a + 5, b: t.b + 5 })), new Int8Array());
    assert.ok(far.every((w, i) => Math.abs(w.a - words[i].a) < 0.02));
});

test('when a clip goes, what hung on it is reported and does not move to the same words elsewhere', () => {
    const d = newCut(30, 640, 360), hang = (id, src, clip) => ({ id, graphic: 'G', frames: 20, at: { media: 'talk', src, mid: src + 4, clip } });
    d.media.talk = { file: 'x', frames: 900, kind: 'video' };
    d.tracks[0].clips.push({ id: 'teaser', media: 'talk', in: 100, out: 200 }, { id: 'body', media: 'talk', in: 50, out: 300 });
    d.tracks[2].clips.push(hang('g', 150, 'main/teaser'), hang('late', 250, 'main/body'));
    const gone = applyOps(d, { op: 'remove', clip: 'main/teaser' });
    assert.deepEqual([at(gone.doc, 'graphics/g'), gone.after.problems.map(p => p.ref + p.code)], [undefined, ['graphics/gdetached']]);
    // cutting words out made two pieces of the body: with the first one gone it still hangs on the second
    const half = applyOps(d, [{ op: 'cutout', clip: 'main/body', from: 160, to: 200 }, { op: 'remove', clip: 'main/body' }]);
    assert.deepEqual([at(half.doc, 'graphics/late'), half.after.problems], [[150, 170], []]);
});

test('numbers and initials keep their first syllables', () => {
    // "85 percent", with the gap before "percent" every speaker leaves
    const levels = new Int8Array(400).fill(-20); levels.fill(-60, 150, 158);
    assert.deepEqual(tidy([{ a: 1, b: 2, text: '85%' }], levels)[0], { a: 1, b: 2, text: '85%' });
    assert.deepEqual(tidy([{ a: 1, b: 2.05, text: 'HTTP' }], levels)[0].a, 1);
    // a real pause before it is still taken off
    const pause = new Int8Array(400).fill(-20); pause.fill(-60, 100, 200);
    assert.ok(Math.abs(tidy([{ a: 1, b: 3, text: '85%' }], pause)[0].a - 2) < 0.04);
    // dictation writes them in parts, and those give the word its times
    const words = [{ a: 0, b: 0.4, text: 'schools.' }, { a: 0.4, b: 1.3, text: '85%' }, { a: 1.3, b: 1.6, text: 'of' }, { a: 1.6, b: 2.4, text: 'FBI' }];
    const times = [{ a: 0, b: 0.6, text: 'schools ' }, { a: 0.6, b: 0.8, text: '8' }, { a: 0.8, b: 1.1, text: '5' }, { a: 1.1, b: 1.6, text: '% ' }, { a: 1.6, b: 1.8, text: 'of ' }, { a: 1.8, b: 2, text: 'F' }, { a: 2, b: 2.6, text: 'BI ' }];
    assert.deepEqual(retime(words, times, new Int8Array()).map(w => [w.a, w.b]), [[0, 0.6], [0.6, 1.6], [1.6, 1.8], [1.8, 2.6]]);
    // two numbers stay two
    assert.deepEqual(retime([{ a: 0, b: 0.4, text: '20' }, { a: 0.4, b: 0.8, text: '30' }], [{ a: 0, b: 0.5, text: '20 ' }, { a: 0.5, b: 0.9, text: '30 ' }], new Int8Array()).map(w => w.a), [0, 0.5]);
});
