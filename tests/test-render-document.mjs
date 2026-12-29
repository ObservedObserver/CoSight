// Drive the public Node entry point without a project page, browser, or speech recognizer.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { newCut } from 'cosight/cut';
import { renderDocument } from 'cosight/cut-render';
import { ffmpegPath } from '../scripts/lib/core.mjs';

const ffmpeg = ffmpegPath(process.cwd());
const ff = (...args) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
const temp = t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cosight-render-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
};

test('a prepared card, cover, transparent movie and original sound land on the requested frames', async t => {
    const dir = temp(t), out = path.join(dir, 'film.mp4'), srt = path.join(dir, 'film.srt');
    const video = path.join(dir, 'source.mp4'), card = path.join(dir, 'slide.png'), motion = path.join(dir, 'animated.mov');
    fs.writeFileSync(srt, 'my subtitles');
    ff('-f', 'lavfi', '-i', 'color=blue:s=320x180:r=24:d=1', '-f', 'lavfi', '-i', 'sine=frequency=440:r=48000:d=1',
        '-c:v', 'libx264', '-c:a', 'aac', video);
    const slide = color => ff('-f', 'lavfi', '-i', `color=${color}:s=320x180`, '-frames:v', '1', card);
    slide('red');
    // Left half green for six frames, then white. Right half transparent throughout.
    ff('-f', 'lavfi', '-i', "color=lime:s=160x180:r=24:d=0.5,drawbox=c=white:t=fill:enable='gte(n,6)',format=rgba,pad=320:180:0:0:color=black@0",
        '-c:v', 'png', motion);
    const doc = newCut(24, 320, 180);
    doc.media.v = { file: video, kind: 'video', frames: 24 };
    doc.tracks[0].clips.push({ id: 'card', graphic: 'Slide', frames: 12 }, { id: 'talk', media: 'v', in: 0, out: 24 });
    doc.tracks[1].clips.push({ id: 'cover', at: 3, media: 'v', in: 0, out: 6 });
    doc.tracks[2].clips.push({ id: 'overlay', at: 6, graphic: 'Motion', frames: 12 });
    const layers = [
        { file: card, start: 0, end: 12, still: true, card: true },
        { file: motion, start: 6, end: 18, still: false, card: false },
    ];
    const options = { doc, dir, ffmpeg, out, layers }, progress = [];
    const result = await renderDocument({ ...options, onProgress: p => progress.push(p) });
    assert.equal(result.file, out);
    assert.deepEqual(result.size, [320, 180]);
    assert.equal(result.frames, 36);
    assert.deepEqual(result.damaged, []);
    assert.equal(result.srt, null);
    assert.equal(fs.readFileSync(srt, 'utf8'), 'my subtitles');
    assert.equal(progress[0], 0);
    assert.equal(progress.at(-1), 100);
    assert.deepEqual(progress, [...progress].sort((a, b) => a - b));
    const colors = x => {
        const pixels = ff('-i', out, '-vf', `crop=2:2:${x}:64,format=rgb24`, '-f', 'rawvideo', '-');
        assert.equal(pixels.length, result.frames * 12);
        return Array.from({ length: result.frames }, (_, i) => {
            const [r, g, b] = pixels.subarray(12 * i, 12 * i + 3);
            return r > 200 && g > 200 && b > 200 ? 'W' : r > 200 ? 'R' : g > 200 ? 'G' : b > 200 ? 'B' : '?';
        }).join('');
    };
    assert.equal(colors(64), 'RRRBBBGGGGGGWWWWWW' + 'B'.repeat(18));
    assert.equal(colors(240), 'RRRBBBBBBRRR' + 'B'.repeat(24));
    const audio = ff('-i', out, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-');
    const samples = new Float32Array(audio.buffer, audio.byteOffset, audio.byteLength / 4);
    const peak = (start, end) => samples.subarray(start * 2000, end * 2000).reduce((p, x) => Math.max(p, Math.abs(x)), 0);
    assert.ok(peak(1, 11) < 0.001, 'cover should be silent');
    assert.ok(peak(13, 35) > 0.05, 'source audio should start on the second clip');

    await assert.rejects(renderDocument(options), /already exists/);
    slide('yellow');
    const changed = await renderDocument({ ...options, out: path.join(dir, 'changed.mp4') });
    assert.notEqual(changed.cut, result.cut);
    assert.equal(changed.made, 1, 'only the first piece needs the replaced card');
});

test('raw transcripts produce a corrected SRT and leave the host in charge of burn-in', async t => {
    const dir = temp(t), video = path.join(dir, 'source.mp4'), out = path.join(dir, 'film.mp4');
    ff('-f', 'lavfi', '-i', 'color=blue:s=320x180:r=24:d=1', '-f', 'lavfi', '-i', 'sine=frequency=440:r=48000:d=1',
        '-c:v', 'libx264', '-c:a', 'aac', video);
    const doc = newCut(24, 320, 180);
    doc.media.v = { file: video, kind: 'video', frames: 24, fix: { mistake: 'correct' } };
    doc.tracks[0].clips.push({ id: 'take', media: 'v', in: 0, out: 24 });
    const transcripts = { v: { engine: 'user', lang: 'en', words: [{ a: 0.25, b: 0.5, text: 'mistake.' }] } };
    const options = { doc, dir, ffmpeg, out, layers: [], transcripts };
    const result = await renderDocument(options);
    assert.equal(result.srt, path.join(dir, 'film.srt'));
    assert.equal(fs.readFileSync(result.srt, 'utf8'), '1\n00:00:00,250 --> 00:00:01,000\nCorrect.\n');
    const blue = ff('-ss', '0.5', '-i', out, '-frames:v', '1', '-vf', 'format=gray', '-f', 'rawvideo', '-');
    assert.equal(blue.length, 320 * 180);
    assert.ok(blue.every(pixel => pixel < 80), 'no extra caption should be painted over the blue frame');

    const mine = path.join(dir, 'mine.srt');
    fs.writeFileSync(mine, 'keep my edits');
    const again = await renderDocument({ ...options, out: path.join(dir, 'mine.mp4') });
    assert.equal(again.srt, null);
    assert.equal(fs.readFileSync(mine, 'utf8'), 'keep my edits');
    const stale = await renderDocument({ ...options, out: path.join(dir, 'stale.mp4'), transcripts: { v: { ...transcripts.v, track: 2 } } });
    assert.notEqual(stale.cut, result.cut);
    assert.equal(stale.srt, null);
    assert.ok(!fs.existsSync(path.join(dir, 'stale.srt')));
    assert.ok(!fs.readdirSync(dir).some(name => name.startsWith('.cosight-export-')));
});

test('explicit empty layers skip browser drawing and bad layer times fail before publication', async t => {
    const dir = temp(t), out = path.join(dir, 'blank.mp4'), doc = newCut(24, 320, 180);
    doc.tracks[0].clips.push({ id: 'gap', graphic: 'Gap', frames: 12 });
    const options = { doc, dir, ffmpeg, out, layers: [] };
    await assert.rejects(renderDocument({ ...options, layers: [{ file: '', start: 0, end: 12, still: true, card: false, fade: 7 }] }), /invalid render layer/);
    await assert.rejects(renderDocument({ ...options, layers: [{ file: '', start: 0, end: 13, still: true, card: false }] }), /invalid render layer/);
    assert.equal(fs.existsSync(out), false);
    const result = await renderDocument(options);
    assert.equal(result.frames, 12);
    assert.equal(result.lufs, null);
    assert.ok(fs.statSync(out).size > 0);
});
