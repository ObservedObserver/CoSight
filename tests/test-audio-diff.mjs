// Run with node tests/test-audio-diff.mjs. The fixture supplies ffmpeg; all mixes live in a temporary directory.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { audioChanges } from '../scripts/lib/audio-diff.mjs';

const ffmpeg = createRequire(new URL('./fixture/package.json', import.meta.url))('ffmpeg-static');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-audio-diff-'));
const rate = 8000;
function tone(name, duration, gains = [], frequency = 400) {
    const file = path.join(dir, name + '.wav');
    const gain = gains.reduceRight((rest, [start, end, amplitude]) =>
        `if(between(n,${Math.round(start * rate)},${Math.round(end * rate) - 1}),${amplitude},${rest})`, '1');
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=${frequency}:sample_rate=${rate}:duration=${duration}`,
        '-af', `aeval='val(0)*(${gain})':c=mono`, '-c:a', 'pcm_s16le', file]);
    return file;
}
const compare = (a, b, opts) => audioChanges(a, b, { ffmpeg, ...opts });

try {
    const original = tone('original', 3);
    const copy = path.join(dir, 'copy.wav');
    fs.copyFileSync(original, copy);
    assert.deepEqual(await compare(original, copy, { ffmpeg: path.join(dir, 'no-decoder') }), []);
    console.log('ok  identical files skip decoding');

    const louder = tone('louder', 3, [[1, 2, 2]]);
    assert.deepEqual(await compare(original, louder), [
        { b: [1, 2], a: [1, 2], what: 'About 6 dB louder', db: 6 },
    ]);
    assert.deepEqual(await compare(original, louder, { thresholdDb: 7 }), []);
    assert.deepEqual(await compare(original, louder, { floorDb: -10 }), []);
    console.log('ok  6 dB louder from 1 to 2 s');

    const muted = tone('muted', 3, [[1, 2, 0]]);
    const mute = await compare(original, muted);
    assert.equal(mute.length, 1);
    assert.deepEqual(mute[0].b, [1, 2]);
    assert.deepEqual(mute[0].a, [1, 2]);
    assert.ok(Number.isFinite(mute[0].db) && mute[0].db < -3);
    assert.equal(mute[0].what, `About ${Math.abs(mute[0].db)} dB quieter`);
    console.log('ok  silence in B reports a finite decrease');

    const a = tone('before-insert', 3, [[1.5, 2.5, 0.5]]);
    const b = tone('after-insert', 5, [[1, 3, 3], [3.5, 4.5, 0.5]]);
    const segs = [
        { a: [0, 1], b: [0, 1], kind: 'same' },
        { a: null, b: [1, 3], kind: 'added' },
        { a: [1, 3], b: [3, 5], kind: 'same' },
    ];
    assert.ok((await compare(a, b)).length > 0);
    assert.deepEqual(await compare(a, b, { segs }), []);
    console.log('ok  2 s insertion is skipped and the rest aligns');

    const replaced = await compare(original, louder, { segs: [
        { a: [0, 1.3], b: [0, 1.3], kind: 'same' },
        { a: [1.3, 1.6], b: [1.3, 1.6], kind: 'replaced' },
        { a: [1.6, 3], b: [1.6, 3], kind: 'same' },
    ] });
    assert.deepEqual(replaced.map(change => change.b), [[1, 1.3], [1.6, 2]]);
    console.log('ok  a replacement splits nearby audio changes');

    const retimed = tone('retimed', 5, [[3, 5, 2]]);
    assert.deepEqual(await compare(original, retimed, { segs: [
        { a: [0, 1], b: [0, 1], kind: 'same' },
        { a: [1, 3], b: [1, 5], kind: 'retimed' },
    ] }), [{ b: [3, 5], a: [2, 3], what: 'About 6 dB louder', db: 6 }]);
    console.log('ok  retimed change ends on both film clocks');

    const joined = tone('joined', 3, [[0.5, 0.9, 2], [1.2, 1.6, 0.5]]);
    assert.deepEqual(await compare(original, joined), [
        { b: [0.5, 1.6], a: [0.5, 1.6], what: 'Audio changed', db: 0 },
    ]);
    assert.equal((await compare(original, joined, { joinGap: 0.3 })).length, 2);
    console.log('ok  opposite changes 0.3 s apart join');

    const blip = tone('blip', 3, [[1, 1.1, 2]]);
    assert.deepEqual(await compare(original, blip), []);
    console.log('ok  0.1 s blip is dropped');

    const clips = (start = 0) => [{ id: 'line', text: 'repeat', start, end: start + 3 }];
    const voice = { a: clips(), b: clips(), matches: new Map() };
    const rerecorded = tone('new-take', 3, [], 700);
    assert.deepEqual(await compare(original, rerecorded, { voice }), []);
    assert.equal(voice.matches.get('line'), false);
    console.log('ok  different waveform at equal RMS and identical words is a retake');

    const offset = { a: clips(), b: [{ id: 'line', text: 'repeat', start: 0.000625, end: 3 }], matches: new Map() };
    await compare(original, louder, { voice: offset });
    assert.equal(offset.matches.get('line'), true);
    console.log('ok  timestamp rounding and gain do not imply a new take');

    const delay = 0.045;
    const pulse = [[0.1, 0.4, 0.1], [1.1, 1.4, 0.1], [2.1, 2.4, 0.1]];
    const source = tone('pulse', 3, pulse);
    const moved = (name, gains) => tone(name, 3 + delay, gains.map(([x,y,g]) => [x + delay, y + delay, g]));
    const opts = { voice: { a: clips(), b: clips(delay), matches: new Map() },
        segs: [{ kind: 'added', a: null, b: [0, delay] }, { kind: 'same', a: [0, 3], b: [delay, 3 + delay] }] };
    assert.deepEqual(await compare(source, moved('shifted', pulse), opts), []);
    assert.equal(opts.voice.matches.get('line'), true);
    const bed = await compare(source, moved('bed', pulse.map(([x,y]) => [x,y,0.2])), opts);
    assert.deepEqual(bed.map(c => c.background), [true, true, true]);
    const pair = await compare(source, moved('pair', [[0.1, 0.4, 0.2], [1.1, 1.4, 0.2], pulse[2]]), opts);
    assert.deepEqual(pair.map(c => c.background), [true, true]);
    const single = await compare(source, moved('single', [[0.1, 0.4, 0.2], ...pulse.slice(1)]), opts);
    assert.equal(single.length, 1);
    assert.ok(!single[0].background);
    const gain = await compare(source, moved('gain', [...pulse, [2.5, 2.9, 2]]), opts);
    assert.equal(gain.length, 1);
    assert.ok(!gain[0].background && gain[0].db === 6);
    assert.ok(Math.abs(gain[0].b[0] - 2.545) < 1e-6);
    console.log('ok  fractional shift preserves a real gain edit and separates repeated quiet changes');

    const bad = path.join(dir, 'unreadable.wav');
    fs.writeFileSync(bad, 'this is not audio');
    for (const pair of [[bad, original], [original, bad]]) {
        await assert.rejects(compare(...pair), e => e instanceof Error && e.message.includes(bad));
    }
    console.log('ok  undecodable input on either side names the file');
} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}
