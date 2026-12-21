// Edit proposals carried by review notes: validation on save and the line `vk notes` prints for the agent. Pure Node.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { sha } from '../scripts/lib/core.mjs';
import { applyNotes, readNotes } from '../scripts/lib/review-notes.mjs';
import { editLine } from '../scripts/tools.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-edits-'));
fs.mkdirSync(path.join(dir, '.video-kit'));   // the review lock creates it in real use
const page = 'comp=edits';
let n = 0;
const save = note => applyNotes(dir, { page, round: 0, action: 'append', notes: [{ id: 'e' + ++n, t: 10, text: '提案', ...note }] });
const stored = () => readNotes(dir, page, 0).at(-1);
const refuses = (note, pattern) => assert.throws(() => save(note), pattern);
let passed = 0;
const ok = name => { passed++; console.log('ok  ' + name); };
try {
    save({ edit: { type: 'text', track: 'subs', id: 'sub-3', from: '旧字幕', to: ' 新字幕 ', source: 'src/subs_zh.json', junk: 1 } });
    assert.deepEqual(stored().edit, { type: 'text', track: 'subs', id: 'sub-3', from: '旧字幕', to: '新字幕', source: 'src/subs_zh.json' });
    assert.equal(editLine(stored()), 'Proposed edit · Text · Subtitles sub-3 (src/subs_zh.json): “旧字幕” → “新字幕”');
    refuses({ edit: { type: 'text', track: 'subs', id: 'sub-3', from: '一样', to: '一样' } }, /matches the original/);
    refuses({ edit: { type: 'text', track: 'subs', from: 'a', to: 'b' } }, /track and id/);
    ok('text proposals keep only known fields, trim, and refuse a no-op');

    save({ to: 20, edit: { type: 'timing', track: 'shots', id: 's1_01', end: { from: 91.88, to: 83.9 } } });
    assert.equal(editLine(stored()), 'Proposed edit · Timing · Shots s1_01: End 01:31.88 → 01:23.90 (−7.98 s)');
    save({ edit: { type: 'timing', track: 'shots', id: 's1_01', start: { from: 53.08, to: 53.5 }, end: { from: 91.88, to: 92 } } });
    assert.match(editLine(stored()), /Start 00:53.08 → 00:53.50 \(\+0.42 s\), End 01:31.88 → 01:32.00 \(\+0.12 s\)/);
    refuses({ edit: { type: 'timing', track: 'shots', id: 's1_01' } }, /start or end/);
    refuses({ edit: { type: 'timing', track: 'shots', id: 's1_01', start: { from: 5, to: 5 } } }, /different from and to/);
    refuses({ edit: { type: 'timing', track: 'shots', id: 's1_01', start: { from: 5, to: 9 }, end: { from: 8, to: 7 } } }, /Start must precede end/);
    ok('timing proposals need a real move and a start before the end');

    save({ edit: { type: 'gap', after: 's1-01', delta: 0.3004 } });
    assert.equal(stored().edit.delta, 0.3);
    assert.equal(editLine(stored()), 'Proposed edit · Pause after voice line s1-01 · +0.3 s');
    refuses({ edit: { type: 'gap', after: 's1-01', delta: 0 } }, /delta/);
    refuses({ edit: { type: 'gap', after: 's1-01', delta: 11 } }, /delta/);
    ok('gap proposals are rounded and bounded');

    save({ t: 70, to: 85, edit: { type: 'gain', track: 'music', db: -3 } });
    assert.equal(editLine(stored()), 'Proposed edit · Volume · Music at 01:10.00–01:25.00 −3 dB');
    refuses({ edit: { type: 'gain', track: 'music', db: -3 } }, /time range/);
    refuses({ t: 1, to: 2, edit: { type: 'gain', track: 'sfx', db: -3 } }, /music or voice/);
    refuses({ t: 1, to: 2, edit: { type: 'gain', track: 'music', db: 30 } }, /dB/);
    refuses({ edit: { type: 'rotate' } }, /Unknown edit type/);
    ok('gain proposals need a stretch, a known track and a sane level');

    const before = readNotes(dir, page, 0).length;
    assert.throws(() => applyNotes(dir, { page, round: 0, action: 'append', notes: [{ id: 'e1', t: 10, text: '提案', edit: { type: 'text', track: 'subs', id: 'sub-3', from: '旧字幕', to: '别的' } }] }), /ID already used for different content/);
    assert.equal(readNotes(dir, page, 0).length, before);
    ok('a saved proposal cannot be silently replaced under the same id');

    const role = 'editor';
    const append = (...notes) => applyNotes(dir, { page, round: 0, role, action: 'append', notes }).changed;
    const plain = { t: 4, text: '请改这里' };
    const timing = track => ({ ...plain, edit: { type: 'timing', track, id: 'desk', end: { from: 7, to: 6 } } });
    const wording = id => ({ ...plain, edit: { type: 'text', track: 'subs', id, from: '旧', to: '新' } });
    const batch = [plain, timing('shots'), timing('broll'), wording('sub-1'), wording('sub-2')];
    assert.equal(append(...batch), batch.length);
    assert.equal(append(...batch.toReversed()), 0);
    const imported = readNotes(dir, page, 0).filter(note => note.role === role);
    assert.equal(new Set(imported.map(note => note.id)).size, batch.length);
    assert.equal(imported.find(note => !note.edit).id, sha([page, 0, role, plain.t, plain.text, undefined]));
    ok('ID-less imports distinguish tracks and clip IDs even when only the edit names a target');

    const old = { ...timing('shots'), text: '请缩短' };
    const oldId = sha([page, 0, role, old.t, old.text, undefined]);
    assert.equal(append({ ...old, id: oldId }), 1);
    const other = { ...timing('broll'), text: old.text };
    assert.equal(append(old, other), 1);
    assert.equal(append(other, old), 0);
    assert.equal(readNotes(dir, page, 0).find(note => note.id === oldId).edit.track, 'shots');
    assert.throws(() => append({ ...old, edit: { ...old.edit, end: { from: 7, to: 5 } } }), /ID already used/);
    ok('re-importing an earlier proposal preserves its ID and still detects changed content');
    console.log(passed + ' checks passed');
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
