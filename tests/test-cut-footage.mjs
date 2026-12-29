// Files as recorders really write them, and the ways a cut could go wrong without anyone noticing. Pictures are numbered
// with bars and the tone rises, so every frame of a render can be checked against the source. No browser is started.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { promisify } from 'node:util';
import { deps } from '../scripts/lib/core.mjs';
import { Footage, pictureAt } from '../scripts/lib/footage.mjs';
import { recordingMark, resolveCut, sourceFrame } from '../templates/vk-cut.mjs';

const kit = path.dirname(import.meta.dirname), { ffmpeg } = deps(path.join(kit, 'tests/fixture'));
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vk-footage-')));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const ff = (...args) => { const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args.map(String)], { maxBuffer: 1 << 28 }); assert.equal(r.status, 0, r.stderr.toString().slice(-800)); return r.stdout; };
const W = 640, H = 360, bars = n => `drawbox=0:0:${W}:24:black:fill,` + Array.from({ length: 12 }, (_, k) => `drawbox=${40 + k * 40}:0:40:24:white:fill:enable='mod(floor(${n}/${2 ** k}),2)'`).join(',');
const pic = (d, rate = 30) => ['-f', 'lavfi', '-i', `color=0x405060:s=${W}x${H}:r=${rate}:d=${d}`], tone = (f0, d) => ['-f', 'lavfi', '-i', `aevalsrc='0.25*sin(2*PI*(${f0}*t+40*t*t))':s=48000:d=${d}`];
const x264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', 12, '-pix_fmt', 'yuv420p'];
const read = file => { const raw = ff('-i', file, '-vf', `scale=${W}:${H}:flags=area,crop=480:24:40:0,scale=12:1:flags=area,format=gray`, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'); return Array.from({ length: raw.length / 12 }, (_, i) => { let v = 0; for (let k = 0; k < 12; k++) if (raw[i * 12 + k] > 125) v |= 1 << k; return v; }); };
const samples = file => { const b = ff('-i', file, '-vn', '-ac', 1, '-ar', 48000, '-f', 'f32le', '-'); return new Float32Array(b.buffer, b.byteOffset, b.length >> 2); };
const pitch = (x, t) => { let n = 0; for (let i = Math.round((t - 0.05) * 48000); i < (t + 0.05) * 48000; i++) if (x[i - 1] < 0 && x[i] >= 0) n++; return n * 10; };
const words = n => JSON.stringify(Array.from({ length: n }, (_, i) => ({ start: i * 0.55 + 0.1, end: i * 0.55 + 0.5, word: `w${i}${i % 5 === 4 ? '.' : ''}` })));

/** A project of its own, so the tests can run side by side. */
async function project(name, from, fps = 30) {
    const dir = path.join(tmp, name), out = path.join(dir, 'out/cut', `${name}-draft.mp4`);
    const vk = (...args) => promisify(execFile)(process.execPath, [path.join(kit, 'scripts/vk.mjs'), 'cut', ...args.map(String), ...(args[0] === 'render' ? ['--no-wait', '--scale', '1'] : []), '--project', dir], { cwd: tmp, timeout: 120_000, maxBuffer: 1 << 26 }).then(r => ({ code: 0, out: r.stdout + r.stderr }), e => ({ code: e.code ?? 1, out: (e.stdout ?? '') + (e.stderr ?? '') }));
    const good = async (...args) => { const r = await vk(...args); assert.equal(r.code, 0, `${args.join(' ')}\n${r.out}`); return r.out; };
    const made = await good('new', dir, '--from', from, '--size', `${W}x${H}`, '--fps', fps), doc = () => JSON.parse(fs.readFileSync(path.join(dir, 'film.json'), 'utf8'));
    return { dir, out, vk, good, doc, made, id: Object.keys(doc().media)[0] };
}
const talk = path.join(tmp, 'Talk.mp4');
ff(...pic(6), ...tone(300, 6), '-vf', bars('n'), ...x264, '-g', 30, '-c:a', 'aac', talk);
fs.writeFileSync(path.join(tmp, 'words.json'), words(10));

test('browser snapshots and on-disk footage use the original film.json mark', async () => {
    const file = path.join(tmp, 'sample.bin');
    for (const size of [0, 72, 65536, 65537, 2100097]) {
        const bytes = Buffer.alloc(size);
        for (let i = 0; i < size; i++) bytes[i] = i % 251;
        fs.writeFileSync(file, bytes);
        const h = createHash('sha256');
        for (let i = 0; i < 16; i++) {
            const at = Math.floor(Math.max(0, size - 65536) * i / 15);
            h.update(bytes.subarray(at, at + 65536));
        }
        const mark = size + '-' + h.digest('hex').slice(0, 12);
        assert.equal(new Footage(tmp, file, ffmpeg).mark(), mark);
        assert.equal(await recordingMark(new Blob([bytes])), mark);
    }
});

const FILES = {
    'camera.mts': ['-g', 15, '-bf', 2, '-c:a', 'ac3', '-f', 'mpegts'],
    'h264.avi': ['-bf', 2, '-c:a', 'mp3'],
    'ticks.mp4': ['-video_track_timescale', 30, '-c:a', 'aac'],
    'tape.mpg': ['-c:v', 'mpeg2video', '-q:v', 2, '-bf', 2, '-g', 15, '-c:a', 'mp2'],
    'motion.avi': ['-c:v', 'mjpeg', '-strict', 'unofficial', '-q:v', 2, '-c:a', 'pcm_s16le'],
};
for (const [n, codec] of Object.entries(FILES)) test(`${n}: every picture is the right one`, async () => {
    const file = path.join(tmp, n), have = new Set(spawnSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout.match(/\S+/g));
    ff(...pic(6), ...tone(300, 6), '-vf', bars('n'), ...x264, ...codec.map(c => (c === 'mp3' && !have.has('libmp3lame') ? 'ac3' : c)), file);
    const p = await project(n.replace('.', '-'), file, 24);
    await p.good('place', 'a', p.id, '--in', 1.1, '--out', 2.1);
    await p.good('place', 'b', p.id, '--in', 3.4, '--out', 4.9, '--speed', 1.5);
    await p.good('render');
    const film = resolveCut(p.doc()), f = new Footage(p.dir, file, ffmpeg), table = await f.frames(), source = read(await f.input()), got = read(p.out);
    assert.equal(table.length, 180);
    assert.deepEqual(film.clips.flatMap(c => Array.from({ length: c.end - c.start }, (_, k) => [c.start + k, source[pictureAt(table, sourceFrame(c, c.start + k) / 24)], got[c.start + k]])).filter(([, want, v]) => want !== v), []);
});

test('sound that goes on after the last new picture can be cut', async () => {
    const file = path.join(tmp, 'still.mp4');
    ff(...pic(2), ...tone(300, 6), '-vf', bars('n'), ...x264, '-c:a', 'aac', file);
    const p = await project('still', file);
    await p.good('text', p.id, '--import', path.join(tmp, 'words.json'));
    await p.good('place', 'a', p.id, '--from', 'w1', '--to', 'w9');
    assert.ok(resolveCut(p.doc()).frames > 140);
    await p.good('render');
    assert.equal(read(p.out).at(-1), 59);
    assert.match((await p.vk('place', 'b', p.id, '--in', 5, '--out', 9)).out, /uses frames/);
});

test('a silent first sound track is passed over, and another can be chosen', async () => {
    const file = path.join(tmp, 'obs.mkv');
    ff(...pic(3), '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', ...tone(300, 3), ...tone(900, 3), '-map', 0, '-map', 1, '-map', 2, '-map', 3, '-t', 3, ...x264, '-c:a', 'aac', file);
    const p = await project('obs', file);
    assert.match(p.made, /3 sound tracks: using 2 \(silent: 1\)/);
    await p.good('place', 'a', p.id, '--in', 0, '--out', 2);
    await p.good('render');
    assert.ok(Math.abs(pitch(samples(p.out), 1) - 380) <= 10);
    await p.good('media', p.id, '--track', 3);
    await p.good('render');
    assert.ok(Math.abs(pitch(samples(p.out), 1) - 980) <= 10);
    assert.match((await p.vk('media', p.id, '--track', 7)).out, /has 3 sound tracks, not 7/);
});

test('a render never replaces footage or anything it did not make', async () => {
    const shoot = path.join(tmp, 'shoot'), file = path.join(shoot, 'Talk.mp4');
    fs.mkdirSync(shoot);
    fs.copyFileSync(talk, file);
    fs.symlinkSync(shoot, path.join(tmp, 'link'));
    fs.writeFileSync(path.join(shoot, 'mine.srt'), 'my own subtitles');
    const p = await project('over', file), before = fs.readFileSync(file);
    await p.good('place', 'a', p.id, '--in', 0, '--out', 1);
    for (const out of [file, path.join(tmp, 'link/Talk.mp4'), ...(fs.existsSync(path.join(shoot, 'talk.mp4')) ? [path.join(shoot, 'talk.mp4')] : [])]) assert.match((await p.vk('render', '--out', out)).out, /is footage of this cut/);
    assert.match((await p.vk('render', '--out', path.join(shoot, 'mine.mp4'))).out, /was not made by vk cut/);
    assert.ok(fs.readFileSync(file).equals(before));
    assert.equal(fs.readFileSync(path.join(shoot, 'mine.srt'), 'utf8'), 'my own subtitles');
    // its own file it may replace
    await p.good('render', '--out', path.join(shoot, 'film.mp4'));
    await p.good('trim', 'a', '--out', '-0.2');
    await p.good('render', '--out', path.join(shoot, 'film.mp4'));
});

test('transcripts outlive the cache, and captions never vanish quietly', async () => {
    const p = await project('words', talk);
    await p.good('text', p.id, '--import', path.join(tmp, 'words.json'));
    await p.good('place', 'a', p.id, '--from', 'w0', '--to', 'w4');
    await p.good('render');
    const srt = p.out.replace('.mp4', '.srt'), said = fs.readFileSync(srt, 'utf8');
    fs.rmSync(path.join(p.dir, '.video-kit/media'), { recursive: true });
    fs.utimesSync(talk, new Date(), new Date());
    await p.good('render');
    assert.equal(fs.readFileSync(srt, 'utf8'), said);
    fs.writeFileSync(path.join(tmp, 'other.json'), words(10).replace('"w1"', '"changed"'));
    await p.good('text', p.id, '--import', path.join(tmp, 'other.json'));
    assert.match((await p.vk('check', '--no-listen')).out, /changed since the last render/);
    fs.rmSync(path.join(p.dir, 'transcripts'), { recursive: true });
    await p.good('render');
    assert.ok(!fs.existsSync(srt), 'captions of an older render do not stay beside the film');
    assert.match((await p.vk('render', '--burn')).out, /captions are on and .* has no transcript/);
});

test('footage that moved or changed is noticed, and an edit that was saved never looks failed', async () => {
    const a = path.join(tmp, 'x.mp4'), b = path.join(tmp, 'y.mp4');
    fs.copyFileSync(talk, a);
    const p = await project('moved', a);
    await p.good('place', 'one', p.id, '--in', 0, '--out', 2);
    await p.good('place', 'two', p.id, '--in', 3, '--out', 5);
    fs.renameSync(a, b);
    assert.match(await p.good('roll', 'one', '--by', 0.2), /is missing/);
    assert.equal(p.doc().tracks[0].clips[0].out, 66);
    assert.match(await p.good('show'), /is missing/);
    assert.match(await p.good('media'), /is missing/);
    assert.match((await p.vk('render')).out, /is missing/);
    await p.good('media', p.id, '--file', b);
    await p.good('render');
    ff(...pic(6), ...tone(900, 6), ...x264, '-c:a', 'aac', b);
    assert.match((await p.vk('render')).out, /is not the file that was imported/);
});

test('several agents at once keep each other\'s work', async () => {
    const dirs = ['a', 'b', 'c'].map(d => path.join(tmp, 'card-' + d));
    dirs.forEach((d, i) => { fs.mkdirSync(d); ff(...pic(1), ...tone(300 * (i + 1), 1 + i / 2), ...x264, '-c:a', 'aac', path.join(d, 'IMG_0001.mp4')); });
    const p = await project('many', talk);
    await Promise.all(dirs.map(d => p.good('import', path.join(d, 'IMG_0001.mp4'))));
    assert.deepEqual(Object.keys(p.doc().media).sort(), ['img-0001', 'img-0001-2', 'img-0001-3', 'talk']);
    assert.equal(new Set(Object.values(p.doc().media).map(m => m.file)).size, 4);
    await p.good('text', 'talk', '--import', path.join(tmp, 'words.json'));
    await Promise.all([1, 2, 3].map(n => p.good('media', 'talk', '--fix', `w${n}=right${n}`)));
    assert.deepEqual(Object.keys(p.doc().media.talk.fix).sort(), ['w1', 'w2', 'w3']);
    await p.good('place', 'a', 'talk', '--in', 0, '--out', 1, '--who', 'ann');
    await p.good('place', 'b', 'talk', '--in', 2, '--out', 3, '--who', 'bob');
    assert.match((await p.vk('undo', '--who', 'ann')).out, /was made by bob/);
    assert.match((await p.vk('trim', 'a', '--out', '-0.1', '--expect', '{"main/a#out":99}')).out, /someone else changed main\/a#out/);
    fs.rmSync(path.join(p.dir, '.video-kit/media'), { recursive: true });
    await Promise.all(Array.from({ length: 6 }, () => p.good('show')));
});

test('a loop repeats the part it was given, and damaged footage is named', async () => {
    const p = await project('loop', talk);
    await p.good('place', 'a', p.id, '--in', 0, '--out', 5);
    await p.good('set', 'a', 'mute', 'true');
    await p.good('sound', 'bed', p.id, '--in', 0, '--out', 1, '--loop');
    await p.good('render');
    const x = samples(p.out);
    for (const t of [0.5, 1.5, 2.5, 4.5]) assert.ok(Math.abs(pitch(x, t) - 340) <= 10, `${t}: ${pitch(x, t)}`);
    const bad = path.join(tmp, 'bad.mp4');
    ff(...pic(6), ...tone(300, 6), '-vf', `${bars('n')},noise=alls=20`, ...x264, '-g', 30, '-c:a', 'aac', '-movflags', '+faststart', bad);
    const bytes = fs.readFileSync(bad);
    fs.writeFileSync(bad, bytes.fill(0, Math.floor(bytes.length * 0.35), Math.floor(bytes.length * 0.6)));
    const q = await project('bad', bad);
    await q.good('place', 'a', q.id, '--in', 0, '--out', 6);
    assert.match(await q.good('render'), /footage here is damaged/);
    assert.match(await q.good('render'), /0 of 1 pieces made[\s\S]*footage here is damaged/);
    assert.match(await q.good('check', '--no-listen'), /footage here is damaged/);
});

test('options that would do nothing are refused, and several corrections all count', async () => {
    const p = await project('options', talk);
    await p.good('text', p.id, '--import', path.join(tmp, 'words.json'));
    assert.match((await p.vk('place', 'a', p.id, '--from', 'w0', '--to', 'w4', '--dry-run')).out, /place has no --dry-run\. It takes .*--plan/);
    assert.match((await p.vk('import', talk, '--plan')).out, /import has no --plan/);
    assert.match((await p.vk('place', 'a', p.id, '--from', 'w0', '--to')).out, /--to needs a value/);
    assert.equal(p.doc().tracks[0].clips.length, 0);
    await p.good('place', 'a', p.id, '--in', 0, '--out', 2, '--gain', -3, '--box', '0,0,0.5,1');
    assert.deepEqual([p.doc().tracks[0].clips[0].gain, p.doc().tracks[0].clips[0].box], [-3, [0, 0, 0.5, 1]]);
    await p.good('media', p.id, '--fix', 'w1=one', '--fix=w2=two');
    assert.deepEqual(p.doc().media[p.id].fix, { w1: 'one', w2: 'two' });
    // a cover of so many seconds lasts that long in the film, whatever its speed
    await p.good('cover', 'c', p.id, '--in', 0, '--at', 0, '--for', 1, '--speed', 2);
    const c = resolveCut(p.doc()).clips.find(c => c.ref === 'cover/c');
    assert.equal(c.end - c.start, 30);
});

test('placing again with --replace leaves no pieces of the old one', async () => {
    const p = await project('again', talk), ids = () => p.doc().tracks[0].clips.map(c => c.id);
    await p.good('text', p.id, '--import', path.join(tmp, 'words.json'));
    await p.good('place', 'z', p.id, '--in', 5, '--out', 6);
    await p.good('place', 'a', p.id, '--from', 'w0', '--to', 'w8', '--drop', 'w2', '--drop', 'w5', '--before', 'z');
    await p.good('place', 'a-9', p.id, '--in', 0, '--out', 1);
    assert.deepEqual(ids(), ['a', 'a-2', 'a-3', 'z', 'a-9']);
    await p.good('place', 'a', p.id, '--from', 'w1', '--to', 'w4', '--drop', 'w3', '--replace');
    assert.deepEqual(ids(), ['a', 'a-2', 'z', 'a-9']);
    assert.match(await p.good('show', '--full'), /“w1 w2”[\s\S]*“w4\.”/);
});

test('subtitles edited by hand and films from elsewhere are kept', async () => {
    const p = await project('byhand', talk), srt = p.out.replace('.mp4', '.srt'), kept = ext => fs.readdirSync(path.dirname(p.out)).filter(n => n.includes('.kept-') && n.endsWith(ext)).map(n => fs.readFileSync(path.join(path.dirname(p.out), n), 'utf8'));
    await p.good('text', p.id, '--import', path.join(tmp, 'words.json'));
    await p.good('place', 'a', p.id, '--from', 'w0', '--to', 'w4');
    fs.mkdirSync(path.dirname(p.out), { recursive: true });
    fs.writeFileSync(p.out, 'somebody else\'s film');
    assert.match(await p.good('render'), /kept as/);
    assert.deepEqual(kept('.mp4'), ["somebody else's film"]);
    fs.writeFileSync(srt, 'my corrections');
    await p.good('render');
    await p.good('render');
    assert.deepEqual(kept('.srt'), ['my corrections']);
    // corrected while a render runs
    await p.good('trim', 'a', '--out', '-0.2');
    const work = path.join(p.dir, '.video-kit/cut/work'), running = p.good('render');
    while (!fs.existsSync(work) || !fs.readdirSync(work).length) await new Promise(r => setTimeout(r, 5));
    fs.writeFileSync(srt, 'more corrections');
    assert.match(await running, /kept as/);
    assert.deepEqual(kept('.srt').sort(), ['more corrections', 'my corrections']);
});

test('a lost or altered film.json never costs the work', async () => {
    const p = await project('lost', talk), file = path.join(p.dir, 'film.json');
    await p.good('place', 'a', p.id, '--in', 0, '--out', 2);
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, text.replace('"fps": 30', '"fps": 25'));
    assert.match((await p.vk('show')).out, /changed from 30 to 25/);
    assert.match((await p.vk('trim', 'a', '--out', '-0.5')).out, /changed from 30 to 25/);
    fs.rmSync(file);
    assert.match((await p.vk('show')).out, /vk cut restore/);
    assert.match((await p.vk('new', p.dir, '--force')).out, /vk cut restore/);
    await p.good('restore');
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    // one damaged entry of the log does not stop the rest
    fs.writeFileSync(path.join(p.dir, '.video-kit/edits/e0001.json'), '{');
    await p.good('trim', 'a', '--out', '-0.5');
    await p.good('undo');
    assert.equal(fs.readFileSync(file, 'utf8'), text);
});

test('an import that brings nothing in fails, and says what it passed over', async () => {
    const dir = path.join(tmp, 'card'), p = await project('imports', talk);
    fs.mkdirSync(path.join(dir, 'DCIM'), { recursive: true });
    fs.copyFileSync(talk, path.join(dir, 'DCIM/one.mp4'));
    const none = await p.vk('import', dir);
    assert.deepEqual([none.code, /folders inside are not read.*DCIM/.test(none.out)], [1, true]);
    assert.equal((await p.vk('import', path.join(dir, 'DCIM'))).code, 0);
    assert.equal((await p.vk('import', path.join(dir, 'DCIM'))).code, 0);   // already there is not a failure
});

test('a transcript is never lost, and another recording of the same size is noticed', async () => {
    const file = path.join(tmp, 'same.wav'), wav = f => ff('-f', 'lavfi', '-i', `sine=${f}:d=6`, '-c:a', 'pcm_s16le', file);
    wav(300);
    const p = await project('same', file), size = fs.statSync(file).size;
    await p.good('text', p.id, '--import', path.join(tmp, 'words.json'));
    await p.good('graphic', 'card', '--text', 'x', '--for', 2);
    await p.good('sound', 'a', p.id);
    fs.writeFileSync(path.join(tmp, 'mine.json'), words(10).replace('"w1"', '"corrected"'));
    await p.good('text', p.id, '--import', path.join(tmp, 'mine.json'));
    const older = path.join(p.dir, 'transcripts/older');
    assert.match(fs.readFileSync(path.join(older, fs.readdirSync(older)[0]), 'utf8'), /"w1"/);
    wav(500);
    assert.equal(fs.statSync(file).size, size);
    assert.match((await p.vk('render')).out, /is not the file that was imported/);
    // the new file has no transcript yet. Going back to the first one brings its words back
    await p.good('media', p.id, '--file', file);
    assert.match(await p.good('media'), /no transcript/);
    wav(300);
    await p.good('undo');
    assert.match(await p.good('text', p.id), /corrected/);
});

test('two agents naming moments of one graphic keep each other\'s, and one that lost its place can be dealt with', async () => {
    const p = await project('cues', talk);
    await p.good('text', p.id, '--import', path.join(tmp, 'words.json'));
    await p.good('place', 'a', p.id, '--from', 'w0', '--to', 'w8');
    fs.appendFileSync(path.join(p.dir, 'src/graphics.tsx'), '\nexport function G() { return null; }\n');
    await p.good('graphic', 'g', 'G', '--on', 'w1', '--until', 'w4');
    await Promise.all([p.good('cue', 'g', 'one=w2', '--who', 'a'), p.good('cue', 'g', 'two=w3', '--who', 'b')]);
    const cues = () => p.doc().tracks.find(t => t.id === 'graphics').clips[0].cues;
    assert.deepEqual(Object.keys(cues()).sort(), ['one', 'two']);
    assert.match((await p.vk('cue', 'g', 'three=w7')).out, /not in the words under that clip/);
    const cut = await p.good('drop', 'a', 'w2');
    assert.match(cut, /graphics\/g: the words of its cue "one" are gone/);
    await p.good('keep', 'g');
    assert.deepEqual(Object.keys(cues()), ['two']);
    await p.good('remove', 'a-2');
    await p.good('trim', 'a', '--out', '@0.5');
    assert.match((await p.vk('keep', 'g')).out, /has no place in the film/);
    assert.match((await p.vk('render')).out, /no longer in the cut/);
    await p.good('remove', 'g');
    await p.good('render');
});

test('sentence numbers of a source are not taken for places in the film', async () => {
    const p = await project('numbers', talk);
    await p.good('text', p.id, '--import', path.join(tmp, 'words.json'));
    await p.good('place', 'a', p.id, '--from', 's1', '--to', 's1');
    for (const args of [['graphic', 'g', '--text', 'x', '--for', 1, '--on', 's0'], ['graphic', 'g', '--text', 'x', '--on', 'w5', '--until', 's0']]) assert.match((await p.vk(...args)).out, /s0 is a sentence number of a source[\s\S]*“w0 w1 w2 w3 w4\.”/);
    assert.match((await p.vk('drop', 'a', 's0')).out, /s0 is not in main\/a/);
});

test('a piece that is placed again keeps what hung on it', async () => {
    const p = await project('rehang', talk), g = () => resolveCut(p.doc()).clips.find(c => c.ref === 'graphics/g');
    await p.good('text', p.id, '--import', path.join(tmp, 'words.json'));
    await p.good('place', 'a', p.id, '--from', 'w0', '--to', 'w8', '--drop', 'w3');
    await p.good('graphic', 'g', '--text', 'x', '--on', 'w6', '--for', 0.5);
    assert.equal(p.doc().tracks.find(t => t.id === 'graphics').clips[0].at.clip, 'main/a-2');
    const before = g().start;
    await p.good('place', 'a', p.id, '--from', 'w0', '--to', 'w8', '--replace');
    assert.deepEqual(resolveCut(p.doc()).problems, []);
    assert.ok(g().start > before, 'on the same word, which comes later now');
});

test('a broken transcript is named, and a cut that cannot be made leaves no folder', async () => {
    const p = await project('typo', talk), file = path.join(p.dir, 'transcripts', `${p.id}.json`);
    await p.good('text', p.id, '--import', path.join(tmp, 'words.json'));
    await p.good('place', 'a', p.id, '--from', 'w0', '--to', 'w4');
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, text.replace('},', '},,'));
    for (const args of [['show'], ['text', p.id], ['render']]) assert.match((await p.vk(...args)).out, /transcripts\/talk\.json is not valid JSON/);
    assert.ok(fs.existsSync(file));
    fs.writeFileSync(file, text);
    await p.good('show');
    assert.match((await p.vk('check', 'nope.mp4', '--no-listen')).out, /there is no .*nope\.mp4/);
    fs.writeFileSync(path.join(tmp, 'junk.mp4'), 'junk');
    assert.match((await p.vk('check', path.join(tmp, 'junk.mp4'), '--no-listen')).out, /cannot be read as a film/);
    const odd = path.join(tmp, 'odd');
    assert.equal((await p.vk('new', odd, '--fps', 29.97)).code, 1);
    assert.ok(!fs.existsSync(odd));
});
