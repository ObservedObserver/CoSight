// Footage in, film out, checked against the source: every picture carries its number, the sound is a sweep whose pitch
// says when it was recorded. Covers odd frame rates, rotation, HDR, late sound, speed, covers, corners, graphics,
// titles, reuse after an edit, music under speech and the command line. No speech recognition is needed.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { deps } from '../scripts/lib/core.mjs';
import { Footage, pictureAt } from '../scripts/lib/footage.mjs';
import { resolveCut, sourceFrame } from '../templates/vk-cut.mjs';

const kit = path.dirname(import.meta.dirname), { ffmpeg } = deps(kit), tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vk-cut-')), project = path.join(tmp, 'film'), src = path.join(tmp, 'src');
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const ff = (...args) => { const r = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args.map(String)], { maxBuffer: 1 << 28 }); assert.equal(r.status, 0, r.stderr.toString().slice(-800)); return r.stdout; };
const vk = (...args) => promisify(execFile)(process.execPath, [path.join(kit, 'scripts/vk.mjs'), 'cut', ...args.map(String), ...(args[0] === 'render' ? ['--no-wait'] : []), '--project', project], { cwd: tmp, timeout: 180_000, maxBuffer: 1 << 26 }).then(r => ({ code: 0, out: r.stdout + r.stderr, stdout: r.stdout }), e => ({ code: e.code ?? 1, out: (e.stdout ?? '') + (e.stderr ?? '') + (e.stdout === undefined ? e.message : ''), stdout: e.stdout ?? '' }));
const good = async (...args) => { const r = await vk(...args); assert.equal(r.code, 0, `${args.join(' ')}\n${r.out}`); return r; };
const doc = () => JSON.parse(fs.readFileSync(path.join(project, 'film.json'), 'utf8'));

// 12 bits across the top, least significant first
const W = 640, H = 360, bars = n => `drawbox=0:0:${W}:24:black:fill,` + Array.from({ length: 12 }, (_, k) => `drawbox=${40 + k * 40}:0:40:24:white:fill:enable='mod(floor(${n}/${2 ** k}),2)'`).join(',');
const tone = (f0, d) => ['-f', 'lavfi', '-i', `aevalsrc='0.25*sin(2*PI*(${f0}*t+40*t*t))':s=48000:d=${d}`];   // f0 + 80 t Hz
const x264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-pix_fmt', 'yuv420p'];
function read(file, vf = '') {
    const raw = ff('-i', file, '-vf', `${vf}scale=${W}:${H}:flags=area,crop=480:24:40:0,scale=12:1:flags=area,format=gray`, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-');
    return Array.from({ length: raw.length / 12 }, (_, i) => { let v = 0; for (let k = 0; k < 12; k++) if (raw[i * 12 + k] > 125) v |= 1 << k; return v; });
}
/** Pitch around t from the time between upward zero crossings. */
function pitch(x, t, len = 0.08) {
    const a = Math.round((t - len / 2) * 48000), b = Math.round((t + len / 2) * 48000), at = [];
    for (let i = Math.max(1, a); i < b; i++) if (x[i - 1] < 0 && x[i] >= 0) at.push(i - x[i] / (x[i] - x[i - 1]));
    return at.length < 3 ? 0 : 48000 * (at.length - 1) / (at.at(-1) - at[0]);
}
const samples = file => { const b = ff('-i', file, '-vn', '-ac', 1, '-ar', 48000, '-f', 'f32le', '-'); return new Float32Array(b.buffer, b.byteOffset, b.length >> 2); };

before(() => {
    fs.mkdirSync(src);
    const pic = (rate, d) => ['-f', 'lavfi', '-i', `color=0x405060:s=${W}x${H}:r=${rate}:d=${d}`];
    ff(...pic(30, 12), ...tone(300, 12), '-vf', bars('n'), ...x264, '-g', 90, '-bf', 2, '-c:a', 'aac', '-b:a', '192k', path.join(src, 'talk.mp4'));
    // a screen recording: pictures only when something changed, sometimes nothing for a long time
    ff(...pic(60, 8), '-vf', `${bars('n')},select='not(mod(n,7)-3)+not(mod(n,11)-5)+eq(n,0)-between(n,100,190)*2'`.replace("-between(n,100,190)*2", '') + `,select='not(between(n,40,60))'`, '-fps_mode', 'vfr', ...x264, path.join(src, 'screen.mp4'));
    ff(...pic(30000 / 1001, 4), '-itsoffset', 0.5, ...tone(500, 3.5), '-vf', bars('n'), ...x264, '-c:a', 'aac', path.join(src, 'late.mov'));
    ff('-f', 'lavfi', '-i', 'anoisesrc=d=2:c=pink:a=0.3:s=1', '-c:a', 'aac', path.join(src, 'music.m4a'));
    fs.writeFileSync(path.join(src, 'notes.txt'), 'x');
});

/** Which source picture every film frame should show, from the resolved cut. */
async function expected(film, fps) {
    const files = new Map(), out = [];
    for (let f = 0; f < film.frames; f++) {
        const top = film.clips.filter(c => (c.kind === 'cover' || c.kind === 'main') && c.start <= f && f < c.end).sort((a, b) => Number(b.kind === 'cover') - Number(a.kind === 'cover'))[0];
        if (!top.media) { out.push(null); continue; }
        if (!files.has(top.media)) { const file = new Footage(project, doc().media[top.media].file, ffmpeg); files.set(top.media, { table: await file.frames(), stamps: read(file.file) }); }
        const { table, stamps } = files.get(top.media);
        assert.equal(table.length, stamps.length, top.media);
        out.push(stamps[pictureAt(table, sourceFrame(top, f) / fps)]);
    }
    return out;
}

test('a folder becomes a project and the originals stay as they were', async () => {
    const before = fs.readdirSync(src).map(n => [n, fs.statSync(path.join(src, n)).mtimeMs, fs.statSync(path.join(src, n)).size]);
    const r = await promisify(execFile)(process.execPath, [path.join(kit, 'scripts/vk.mjs'), 'cut', 'new', project, '--from', src, '--size', `${W}x${H}`, '--fps', '30']);
    assert.match(r.stdout, /4 added/);
    assert.match(r.stdout, /uneven frame rate/);
    assert.match(r.stdout, /not footage: notes.txt/);
    assert.deepEqual(Object.entries(doc().media).map(([id, m]) => [id, m.kind]), [['late', 'video'], ['music', 'audio'], ['screen', 'video'], ['talk', 'video']]);
    assert.equal(doc().media.talk.frames, 360);
    assert.match((await good('import', src)).out, /0 added.*4 already there/);
    assert.deepEqual(fs.readdirSync(src).map(n => [n, fs.statSync(path.join(src, n)).mtimeMs, fs.statSync(path.join(src, n)).size]), before);
});

test('every picture and every sound lands where the cut says', async () => {
    await good('place', 'one', 'talk', '--in', 1.1, '--out', 3);
    await good('place', 'two', 'talk', '--in', '150f', '--out', '211f');
    await good('place', 'slow', 'talk', '--in', 8, '--out', 9, '--speed', 0.5);
    await good('place', 'late', 'late', '--in', 0.2, '--out', 2.2);
    await good('place', 'screen', 'screen', '--in', 0.4, '--out', 2.4);
    await good('cover', 'ins', 'screen', '--in', 3.3, '--out', 4.3, '--at', 0.9);
    const made = await good('render', '--profile', 'draft', '--scale', 1);
    const film = resolveCut(doc()), out = path.join(project, 'out/cut/film-draft.mp4'), got = read(out), want = await expected(film, 30);
    assert.equal(got.length, film.frames, made.out);
    const wrong = got.flatMap((v, f) => (v === want[f] ? [] : [[f, want[f], v]]));
    assert.deepEqual(wrong.slice(0, 8), [], `${wrong.length} of ${got.length} pictures`);

    const x = samples(out);
    assert.ok(Math.abs(x.length - film.frames * 1600) < 2400);
    const say = (f, hz, name) => assert.ok(Math.abs(pitch(x, f / 30) - hz) < 3, `${name} at frame ${f}: ${pitch(x, f / 30).toFixed(1)} Hz, wanted ${hz.toFixed(1)}`);
    const at = ref => film.clips.find(c => c.ref === ref), heard = (c, f) => sourceFrame(c, f) / 30;
    for (const f of [5, 28, 40, 54]) say(f, 300 + 80 * heard(at('main/one'), f), 'one');   // the cover is silent, the voice runs on
    for (const f of [60, 90, 114]) say(f, 300 + 80 * heard(at('main/two'), f), 'two');
    say(at('main/late').start + 40, 500 + 80 * (heard(at('main/late'), at('main/late').start + 40) - 0.5), 'sound that starts late');
    // slowed down without dropping its pitch
    say(at('main/slow').start + 30, 300 + 80 * heard(at('main/slow'), at('main/slow').start + 30), 'slow');
    const quiet = x.subarray(at('main/screen').start * 1600 + 4800, at('main/screen').end * 1600 - 4800);
    assert.ok(quiet.every(v => Math.abs(v) < 1e-3), 'a silent source stays silent');
});

test('an edit makes only the changed pieces again', async () => {
    const r = await good('trim', 'main/one', '--in', '+0.2');
    assert.match(r.out, /film .* → /);
    const again = await good('render', '--profile', 'draft', '--scale', 1);
    assert.match(again.out, /1 of 5 pieces made/);
    const got = read(path.join(project, 'out/cut/film-draft.mp4')), want = await expected(resolveCut(doc()), 30);
    assert.deepEqual(got.flatMap((v, f) => (v === want[f] ? [] : [f])), []);
    await good('undo');
    assert.match((await good('render', '--profile', 'draft', '--scale', 1)).out, /0 of 5 pieces made/);
});

test('sound can lead and trail its picture', async () => {
    await good('do', JSON.stringify([{ op: 'set', clip: 'main/one', key: 'tail', value: 15 }, { op: 'set', clip: 'main/two', key: 'lead', value: -15 }]));
    await good('render', '--profile', 'draft', '--scale', 1);
    const x = samples(path.join(project, 'out/cut/film-draft.mp4')), hz = pitch(x, (57 + 7) / 30);
    assert.ok(Math.abs(hz - (300 + 80 * (33 + 57 + 7) / 30)) < 3, `${hz}`);
    await good('undo');
});

test('titles, graphics, corners and boxes sit on top and nothing else changes', async () => {
    const nm = path.join(project, 'node_modules'), modules = fs.realpathSync(path.join(kit, 'node_modules'));
    fs.mkdirSync(nm);
    for (const n of fs.readdirSync(modules)) if (!n.startsWith('.')) fs.symlinkSync(path.join(modules, n), path.join(nm, n));
    fs.symlinkSync(kit, path.join(nm, 'cosight'));
    fs.appendFileSync(path.join(project, 'src/graphics.tsx'), `\nexport function Block({ color }: { color: string }) { const t = useTime(); return <div style={{ position: 'absolute', left: 0, top: 200, width: 64 + Math.round(t * 30) * 2, height: 100, background: color }} />; }\n`);
    assert.match((await vk('graphic', 'x', 'Missing', '--at', 1, '--for', 1)).out, /has no Missing/);
    await good('graphic', 'block', 'Block', '--at', '10f', '--for', '30f', '--props', '{"color":"#FF0000"}');
    await good('graphic', 'card', '--text', 'Part <one>', '--for', 0.5, '--after', 'main/two');
    await good('do', JSON.stringify([{ op: 'set', clip: 'cover/ins', key: 'inset', value: { corner: 'br', size: 0.25 } }]));
    await good('render', '--profile', 'draft', '--scale', 1);
    const out = path.join(project, 'out/cut/film-draft.mp4'), film = resolveCut(doc());
    const px = (f, x, y) => [...ff('-i', out, '-vf', `trim=start_frame=${f}:end_frame=${f + 1},scale=in_color_matrix=bt709:in_range=tv,format=rgb24,crop=4:4:${x}:${y},scale=1:1:flags=area,setpts=0`, '-frames:v', 1, '-f', 'rawvideo', '-')];
    const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 12), bg = [0x40, 0x50, 0x60];
    assert.ok(near(px(9, 20, 250), bg), `nothing before it starts: ${px(9, 20, 250)}`);
    for (const k of [0, 15, 29]) { const w = 64 + k * 2; assert.ok(near(px(10 + k, w - 10, 250), [255, 0, 0]) && near(px(10 + k, w + 8, 250), bg), `block at its frame ${k}: ${px(10 + k, w - 10, 250)} | ${px(10 + k, w + 8, 250)}`); }
    assert.ok(near(px(40, 20, 250), bg), 'gone after it ends');
    // the speaker's picture, numbers and all, a quarter of the size in the corner
    const small = read(out, 'crop=160:90:468:258,'), want = await expected({ ...film, clips: film.clips.filter(c => c.kind === 'main') }, 30), ins = film.clips.find(c => c.ref === 'cover/ins');
    assert.deepEqual([ins.start + 1, ins.end - 2].map(f => small[f]), [ins.start + 1, ins.end - 2].map(f => want[f]));
    const card = film.clips.find(c => c.ref === 'main/card');
    assert.ok(near(px(card.start + 5, 10, 10), [8, 9, 10]));
    const lit = ff('-i', out, '-vf', `trim=start_frame=${card.start + 5}:end_frame=${card.start + 6},format=gray,crop=400:80:120:140`, '-f', 'rawvideo', '-');
    assert.ok([...lit].some(v => v > 180), 'the card shows its words');
    // a single frame looks the same without a render, whether its graphic was drawn before or not
    const color = (file, x, y) => [...ff('-i', file, '-vf', `crop=4:4:${x}:${y},scale=1:1:flags=area,format=rgb24`, '-frames:v', 1, '-f', 'rawvideo', '-')];
    await good('frame', '25f');
    assert.ok(near(color(path.join(project, 'out/cut/frames/000025.png'), 84, 250), [255, 0, 0]));
    await good('set', 'graphics/block', 'props.color', '#00FF00');
    await good('frame', '25f', '9f');
    assert.ok(near(color(path.join(project, 'out/cut/frames/000025.png'), 84, 250), [0, 255, 0]) && near(color(path.join(project, 'out/cut/frames/000009.png'), 20, 250), bg));
    await good('undo');
    // footage in a box, and a cover over a card
    await good('set', 'one', 'box', '[0.5,0,0.5,0.5]');
    await good('cover', 'top', 'screen', '--in', 0, '--for', '6f', '--at', `${card.start + 4}f`, '--fixed');
    await good('frame', '5f', `${card.start + 6}f`);
    const five = path.join(project, 'out/cut/frames/000005.png');
    assert.ok(near(color(five, 20, 300), [8, 9, 10]) && near(color(five, 480, 100), bg), `${color(five, 20, 300)} | ${color(five, 480, 100)}`);
    assert.ok(near(color(path.join(project, `out/cut/frames/${String(card.start + 6).padStart(6, '0')}.png`), 320, 250), bg), 'the cover hides the card');
    await good('undo');
    await good('undo');
    // a file outside src/ is part of the picture too
    fs.mkdirSync(path.join(project, 'shared/out'), { recursive: true });
    const outside = path.join(project, 'shared/out/color.ts');
    fs.writeFileSync(outside, `export const color = '#0000FF';\n`);
    fs.writeFileSync(path.join(project, 'src/graphics.tsx'), `import { color as shared } from '../shared/out/color';\n` + fs.readFileSync(path.join(project, 'src/graphics.tsx'), 'utf8') + `\nexport function Shared() { return <div style={{ position: 'absolute', inset: 0, background: shared }} />; }\n`);
    await good('graphic', 'shared', 'Shared', '--at', '10f', '--for', '4f', '--fixed');
    await good('render', '--profile', 'draft', '--scale', 1);
    assert.ok(near(px(11, 300, 200), [0, 0, 255]), `${px(11, 300, 200)}`);
    assert.match((await good('render', '--profile', 'draft', '--scale', 1)).out, / 0 of \d+ pieces made/);
    await new Promise(r => setTimeout(r, 20));
    fs.writeFileSync(outside, `export const color = '#00FF00';\n`);
    assert.match((await vk('check', '--no-listen')).out, /changed since the last render/);
    await good('render', '--profile', 'draft', '--scale', 1);
    assert.ok(near(px(11, 300, 200), [0, 255, 0]), `${px(11, 300, 200)}`);
    await good('undo');
    // a component that throws stops the render instead of leaving a hole
    fs.appendFileSync(path.join(project, 'src/graphics.tsx'), `\nexport function Broken(): never { throw new Error('boom'); }\n`);
    await good('graphic', 'bad', 'Broken', '--at', 1, '--for', 0.2);
    const r = await vk('render');
    assert.equal(r.code, 1);
    assert.match(r.out, /graphics\/bad \(Broken\).*/);
    await good('undo');
});

test('words: placing, dropping, attaching and captions', async () => {
    // one word every half second, the sound of the test file never pauses, so the word times decide
    const words = Array.from({ length: 24 }, (_, i) => ({ word: ` ${['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven'][i % 12]}${i % 12 === 11 ? '.' : ''}${i >= 12 ? 'b' : ''}`, start: i / 2 + 0.05, end: i / 2 + 0.45 }));
    fs.writeFileSync(path.join(tmp, 'words.json'), JSON.stringify({ segments: [{ words }] }));
    await good('text', 'talk', '--import', path.join(tmp, 'words.json'));
    assert.match((await good('text', 'talk')).out, /s0 .*zero one two/);
    for (const c of ['one', 'two', 'slow', 'late', 'screen', 'card']) await good('remove', c);
    await good('remove', 'ins', 'block');   // the track can be left out where the name is unique
    await good('place', 'talk', 'talk', '--from', 'one two', '--to', 'eleven', '--drop', 'four five');
    await good('graphic', 'tag', '--text', 'Seven', '--on', 'seven', '--until', 'eight');
    const spot = () => { const film = resolveCut(doc()), tag = film.clips.find(c => c.ref === 'graphics/tag'), under = film.clips.find(c => c.kind === 'main' && c.start <= tag.start && tag.start < c.end); return sourceFrame(under, tag.start) / 30; };
    assert.ok(Math.abs(spot() - 3.55) < 0.06, String(spot()));
    const len = resolveCut(doc()).frames;
    const r = await good('drop', 'talk', 'two three');
    assert.match(r.out, /out: “two three”/);
    assert.ok(resolveCut(doc()).frames < len - 20);
    assert.ok(Math.abs(spot() - 3.55) < 0.06, 'still on the same word');
    // moments inside a component are held to words too
    await good('graphic', 'beat', 'Block', '--on', 'six', '--until', 'nine', '--props', '{"color":"#0000FF"}', '--cue', 'hit=eight');
    const beat = () => { const film = resolveCut(doc()), b = film.clips.find(c => c.ref === 'graphics/beat'), at = b.start + b.beats.hit, under = film.clips.find(c => c.kind === 'main' && c.start <= at && at < c.end); return sourceFrame(under, at) / 30; };
    assert.ok(Math.abs(beat() - 4.05) < 0.06, String(beat()));
    assert.match((await good('drop', 'talk-2', 'seven')).out, /beat: lasts .* Its cues follow the words[\s\S]*tag: the words it should start on are gone/);
    assert.ok(Math.abs(beat() - 4.05) < 0.06, 'the cue is still on its word');
    // a film that would not match the cut is not made until someone decides
    assert.match((await vk('render')).out, /would not match the cut[\s\S]*graphics\/tag/);
    await good('keep', 'tag');
    assert.deepEqual(resolveCut(doc()).problems, []);
    await good('undo'); await good('undo'); await good('remove', 'beat');
    assert.match((await vk('trim', 'talk', '--in', '0.1')).out, /could mean two things/);
    assert.match((await vk('drop', 'talk', 'nonsense words')).out, /is not in main\/talk/);
    assert.match((await vk('remove', 'talk-2', '--plan')).out, /plan \(nothing changed\)[\s\S]*graphics\/tag: what it was attached to/);
    await good('sound', 'bed', 'music', '--gain', -10, '--duck', -12, '--loop');
    await good('captions', 'on');
    await good('render');
    assert.match(fs.readFileSync(path.join(project, 'out/cut/film-draft.srt'), 'utf8'), /One[\s\S]*six seven/);
    const shown = JSON.parse((await good('show', '--json')).stdout);
    assert.equal(shown.clips.filter(c => c.kind === 'main').length, 2);
    const log = JSON.parse((await good('log', '--json')).stdout);
    assert.ok(log.some(r => r.undone) && log.every(r => r.id));
    assert.match((await vk('render', '--profile', 'final')).out, /draft stage/);
});

test('the check reports what stands out, and asks for a fresh render after an edit', async () => {
    const r = await good('check', '--no-listen');
    assert.match(r.out, /a person has to watch it/);
    await good('trim', 'main/talk', '--out', '-2f');
    assert.match((await vk('check', '--no-listen')).out, /changed since the last render/);
    const sheet = await good('undo');
    assert.match(sheet.out, /film/);
    await good('sheet');
    assert.ok(fs.statSync(path.join(project, 'out/cut/sheet.jpg')).size > 5000);
    await good('look', 'talk', '--n', 3);
    await good('shots', 'talk');
});

test('phone footage: turned pictures and HDR come out upright and in normal range', async t => {
    const plain = path.join(tmp, 'plain.mp4'), turned = path.join(tmp, 'turned.mp4');
    ff('-f', 'lavfi', '-i', `color=0x808080:s=${W}x${H}:r=30:d=1`, '-vf', 'drawbox=0:0:100:100:red:fill', ...x264, plain);
    ff('-display_rotation', 90, '-i', plain, '-c', 'copy', turned);
    const f = new Footage(tmp, turned, ffmpeg), v = (await f.probe()).video;
    assert.deepEqual([v.width, v.height, Math.abs(v.rotation)], [H, W, 90]);
    const jpg = await f.still(0.5, 180), dir = path.join(tmp, 'still.jpg');
    fs.writeFileSync(dir, jpg);
    const raw = ff('-i', dir, '-vf', 'format=rgb24', '-f', 'rawvideo', '-');
    assert.equal(raw.length, 180 * 320 * 3);
    // grey 50% signal in HLG is mid grey in SDR, far from black or white, and keeps no HDR tag
    const hlg = path.join(tmp, 'hlg.mp4'), made = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=0x808080:s=${W}x${H}:r=30:d=1`, '-vf', 'format=yuv420p10le', '-c:v', 'libx265', '-x265-params', 'log-level=error', '-colorspace', 'bt2020nc', '-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', hlg]);
    if (made.status !== 0) return t.skip('this ffmpeg cannot write 10-bit HEVC');
    const h = new Footage(tmp, hlg, ffmpeg);
    assert.equal((await h.probe()).video.hdr, 'hlg');
    fs.writeFileSync(dir, await h.still(0.5, 64));
    const g = ff('-i', dir, '-vf', 'format=gray', '-f', 'rawvideo', '-')[1000];
    assert.ok(g > 70 && g < 190, String(g));
});
