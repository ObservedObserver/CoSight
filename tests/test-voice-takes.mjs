// Voice takes recorded on the review page: store, user marks, agent decisions, purge. No browser or dev server needed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { saveTake, readTakes, updateTake, decideTake, purgeDiscarded, wavInfo, takeFile } from '../scripts/lib/voice-takes.mjs';
import { parseSrt } from '../scripts/lib/review-data.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-takes-'));
function wav(seconds, sr = 48000) {
    const n = Math.round(seconds * sr), buf = Buffer.alloc(44 + n * 3);
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 3, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24);
    buf.writeUInt32LE(sr * 3, 28); buf.writeUInt16LE(3, 32); buf.writeUInt16LE(24, 34); buf.write('data', 36); buf.writeUInt32LE(n * 3, 40);
    return buf;
}
const page = 'comp=zhh';
const script = { source: 'out/captions-v5.srt', lines: parseSrt('1\n00:00:01,000 --> 00:00:02,500\n第一句\n\n2\n00:00:03,000 --> 00:00:04,000\n第二句\n\n3\n00:00:09,000 --> 00:00:10,000\n第三句\n') };
assert.equal(script.lines.length, 3);
assert.deepEqual(wavInfo(wav(2)), { format: 1, channels: 1, sampleRate: 48000, bitDepth: 24, duration: 2 });
assert.throws(() => wavInfo(Buffer.from('not a wav at all, definitely not')), /WAV/);

// Length comes from the WAV, not from what the page claims; covered lines from the review data's prompter.
const a = saveTake(root, page, wav(3.5), { start: 0.8, from: 0.75, end: 99, sync: { trimmed: 0.05, spread: 0.002, inputLatency: 0.01, device: 'mic' } }, 2, script);
assert.equal(a.end, 4.3); assert.equal(a.duration, 3.5); assert.equal(a.round, 2); assert.equal(a.status, 'new');
assert.deepEqual(a.lines.map(l => l.text), ['第一句', '第二句']);
assert.equal(a.script, 'out/captions-v5.srt');
assert.ok(fs.existsSync(takeFile(root, a)));
assert.throws(() => saveTake(root, page, wav(0.1), { start: 1 }), /too short/);
assert.throws(() => saveTake(root, page, wav(1), { start: -1 }), /start/);

// Deleting moves the WAV to trash/, restoring brings it back.
const b = saveTake(root, page, wav(1), { start: 9 }, 2, script);
updateTake(root, page, b.id, { status: 'discarded' });
let saved = readTakes(root, page).takes.find(t => t.id === b.id);
assert.match(saved.file, /\/trash\//); assert.ok(fs.existsSync(takeFile(root, saved)));
updateTake(root, page, b.id, { status: 'keep' });
saved = readTakes(root, page).takes.find(t => t.id === b.id);
assert.doesNotMatch(saved.file, /\/trash\//); assert.ok(fs.existsSync(takeFile(root, saved))); assert.equal(saved.status, 'keep');
assert.throws(() => updateTake(root, page, b.id, { status: 'merged' }), /status/);   // the page cannot claim the agent's verdict

// The agent's decision, by id suffix; purge removes only discarded takes.
const decided = decideTake(root, page, a.id.slice(-4), { status: 'merged', note: '替换 L1–L2' });
assert.equal(decided.decision.status, 'merged');
assert.throws(() => decideTake(root, page, a.id, { status: 'keep' }), /--as/);
updateTake(root, page, b.id, { status: 'discarded' });
assert.equal(purgeDiscarded(root, page), 1);
assert.deepEqual(readTakes(root, page).takes.map(t => t.id), [a.id]);
assert.equal(readTakes(root, 'comp=other').takes.length, 0);   // cuts are separate

fs.rmSync(root, { recursive: true, force: true });
console.log('voice takes: ok');
