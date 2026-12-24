// The reviewer edits a saved note: through the preview middleware, into the project store, and on to `vk notes`.
// Run without a listening socket or a browser.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import videoKit from '../vite-plugin.mjs';
import { applyNotes, legacyFile, readNotes } from '../scripts/lib/review-notes.mjs';
import { notesWithStatus, resolveNote } from '../scripts/lib/review-status.mjs';
import { startRound } from '../scripts/lib/review-rounds.mjs';
import { sha } from '../scripts/lib/core.mjs';
import { checkNotes } from '../scripts/lib/diff.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-note-edits-'));
const page = 'comp=edits', round = 1;
fs.writeFileSync(path.join(root, 'video-kit.json'), JSON.stringify({ query: { comp: 'edits' }, url: 'http://127.0.0.1:9' }));
startRound(root, page, 'initial');

let handler;
videoKit().configureServer({ config: { root }, middlewares: { use(route, fn) { if (route === '/__vk/notes') handler = fn; } } });
function request(method, data) {
    return new Promise(resolve => {
        const req = Object.assign(new PassThrough(), { method, url: '/?' + new URLSearchParams({ page }), headers: { 'content-type': 'application/json', host: 'localhost:4699' } });
        handler(req, { setHeader() {}, end(body) { resolve({ status: this.statusCode, ...JSON.parse(body) }); } });
        req.end(data ? JSON.stringify({ page, round, ...data }) : '');
    });
}
const post = data => request('POST', data);
const update = (id, note, seen = '', more = {}) => post({ action: 'update', id, note, seen, ...more });
const get = async id => (await request('GET')).notes.find(n => n.id === id);
const cli = (...args) => execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/vk.mjs', import.meta.url)), 'notes', '--project', root, ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const listed = id => JSON.parse(cli('--json')).find(n => n.id === id);
const statusFile = path.join(root, '.video-kit', 'review-status', sha(page) + '.json');
const ok = name => console.log('ok  ' + name);

try {
    const first = { id: 'note-one', t: 4, to: 7, text: '标题太小', audio: 'out/mix.wav', region: { x: .1, y: .2, w: .3, h: .4 },
        ctx: { shot: { id: 'dial', source: 'src/dial.tsx' }, target: { track: 'voice', kind: 'voice', id: 'v2' } } };
    const { audio, ...sent } = first;
    assert.equal((await post({ action: 'append', notes: [first, { id: 'note-two', t: 9, text: '停久一点' }] })).status, 200);
    const born = await get(first.id);
    cli('--resolve', first.id, '--as', 'done', '--reply', '已放大');
    assert.equal((await get(first.id)).resolution.rev, '');
    const before = fs.readFileSync(legacyFile(root));
    const same = await update(first.id, { ...sent, text: '标题太小 \n' });
    assert.deepEqual([same.status, same.changed], [200, 0]);
    assert.deepEqual(fs.readFileSync(legacyFile(root)), before);
    assert.equal((await get(first.id)).resolution.reply, '已放大');
    assert.match(cli(), /Unanswered: 1\./);
    ok('saving a note as it was changes nothing and keeps its answer');

    const answers = fs.readFileSync(statusFile);
    const edited = { t: 5, text: '标题再大一倍', region: { x: .5, y: .5, w: .2, h: .2 }, ctx: { target: { track: 'shots', kind: 'shot', id: 'dial' } } };
    const reply = await update(first.id, edited);
    assert.deepEqual([reply.status, reply.changed], [200, 1]);
    const { edited: stamp, superseded, ...now } = await get(first.id);
    assert.deepEqual(reply.notes, [{ ...now, edited: stamp }], 'the answer carries the note as it was stored');
    assert.equal(same.notes[0].text, '标题太小'); assert.equal(same.notes[0].edited, undefined);
    assert.deepEqual(now, { ...edited, id: first.id, page, round, audio, at: born.at }, 'the range is gone, the rest is replaced, and id, creation time and mix stay');
    assert.ok(Date.parse(stamp) >= Date.parse(born.at));
    assert.equal(superseded.reply, '已放大');
    assert.deepEqual(fs.readFileSync(statusFile), answers, 'the page never writes the answers');
    assert.deepEqual(readNotes(root, page, round).map(n => n.id), [first.id, 'note-two']);
    ok('an edit replaces text, time, range, clip and region, and reopens the note');

    const json = listed(first.id);
    assert.equal(json.edited, stamp); assert.equal(json.resolution, undefined); assert.equal(json.superseded.status, 'done');
    const listing = cli();
    assert.match(listing, /Unanswered: 2\./);
    assert.match(listing, /标题再大一倍  \[Me\]  #note-one\n/);
    assert.ok(listing.includes(`Edited after your answer. Open again · Earlier answer: Done: 已放大 · Answer with --seen ${stamp}`), listing);
    const changes = [{ id: 'c1', b: [4, 6], a: [4, 6] }], span = [{ a: [0, 20], b: [0, 20] }];
    assert.equal(checkNotes(changes, notesWithStatus(root, page, round), span, {}).checks[first.id].status, 'open');
    ok('vk notes, its JSON and count, and the comparison all see an open note');

    assert.throws(() => cli('--resolve', first.id, '--as', 'done'), e => e.status === 1 && e.stderr.includes('标题再大一倍') && e.stderr.includes('--seen ' + stamp));
    assert.equal((await get(first.id)).resolution, undefined);
    cli('--resolve', first.id, '--as', 'declined', '--reply', '会挡住图', '--seen', stamp);
    const again = await get(first.id);
    assert.equal(again.resolution.rev, stamp); assert.equal(again.superseded, undefined);
    assert.match(cli(), new RegExp(`→ Declined: 会挡住图\\n +Edited ${stamp}\\n`));
    ok('an answer has to be for the current wording');

    // An agent still holding the wording from before the edit may not take back the answer to the new one.
    for (const seen of [[], ['--seen', born.at]]) assert.throws(() => cli('--resolve', first.id, '--as', 'open', ...seen), e => e.status === 1 && e.stderr.includes('--seen ' + stamp));
    assert.deepEqual(await get(first.id), again);
    cli('--resolve', first.id, '--as', 'open', '--seen', stamp);
    assert.equal((await get(first.id)).resolution, undefined);
    cli('--resolve', first.id, '--as', 'declined', '--reply', '会挡住图', '--seen', stamp);
    again.resolution.at = (await get(first.id)).resolution.at;
    ok('taking an answer back has to name the current wording as well');

    const stale = await update(first.id, { ...edited, text: '另一个标签页' });
    assert.deepEqual([stale.status, stale.code], [409, 'stale']); assert.match(stale.error, /another tab/);
    assert.equal((await post({ action: 'update', id: first.id, note: edited })).status, 409, 'leaving out seen means unedited');
    assert.equal((await post({ action: 'delete', id: first.id, seen: '' })).code, 'stale');
    assert.deepEqual(await get(first.id), again);
    const race = await Promise.all(['甲', '乙'].map(text => update('note-two', { t: 9, text })));
    assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
    const two = await get('note-two');
    assert.equal(two.text, race[0].status === 200 ? '甲' : '乙');
    assert.match(cli(), new RegExp(` Edited · Answer with --seen ${two.edited}\\n`), 'never answered, so there is no earlier answer to show');
    const realNow = Date.now;
    Date.now = () => Date.parse(two.edited);
    try { applyNotes(root, { page, round, action: 'update', id: 'note-two', seen: two.edited, note: { t: 9, text: '丙' } }); }
    finally { Date.now = realNow; }
    assert.ok((await get('note-two')).edited > two.edited, 'two edits in one millisecond are still two versions');
    ok('the later of two tabs gets a 409 for edits and deletes');

    const { at, resolution, ...whole } = again;
    assert.equal((await post({ action: 'delete', id: first.id, seen: stamp })).changed, 1);
    assert.equal((await update(first.id, edited, stamp)).code, 'gone');
    const put = await post({ action: 'append', notes: [whole] });
    assert.equal(put.changed, 1); assert.equal(put.notes[0].edited, stamp);
    const restored = await get(first.id);
    assert.deepEqual({ ...restored, at }, again);
    assert.equal((await update(first.id, { ...edited, text: '又改' }, stamp)).status, 200);
    const reopened = await get(first.id);
    await post({ action: 'delete', id: first.id });
    await post({ action: 'append', notes: [{ ...edited, id: first.id, edited: reopened.edited }] });
    assert.equal((await get(first.id)).superseded.reply, '会挡住图', 'a note that was open again comes back open');
    assert.equal((await post({ action: 'append', notes: [{ id: 'bad', t: 1, text: 'x', edited: '昨天' }] })).status, 400);
    ok('undoing a delete restores the edited note with its answer state');

    assert.equal((await post({ action: 'append', role: 'Codex', notes: [{ id: 'agent-1', t: 3, text: '字幕太快', edited: stamp }] })).status, 200);
    assert.equal((await get('agent-1')).edited, undefined);
    for (const more of [{}, { role: 'Codex' }]) { const { status, code } = await update('agent-1', { t: 3, text: '改写' }, '', more); assert.deepEqual([status, code], [403, 'owner']); }
    assert.equal((await update('note-two', { t: 9, text: '改写', role: 'Codex' }, (await get('note-two')).edited)).status, 403);
    assert.equal((await get('agent-1')).text, '字幕太快');
    const seen = (await get(first.id)).edited;
    for (const bad of [{ ...edited, text: ' ' }, { ...edited, t: -1 }, { ...edited, to: 2 }, { ...edited, region: { x: 2 } }, { ...edited, id: 'other' }, undefined]) {
        assert.equal((await update(first.id, bad, seen)).status, 400);
    }
    assert.equal((await get(first.id)).edited, seen);
    ok('agent notes and invalid edits are refused');

    // The page takes a 409 without a code for a server that does not know the action, and works around it.
    const lock = path.join(root, '.video-kit', 'review-write.lock');
    fs.symlinkSync(String(process.pid), lock);
    try { const busy = await update(first.id, { ...edited, text: '等锁' }, seen); assert.deepEqual([busy.status, busy.code], [409, 'locked']); }
    finally { fs.unlinkSync(lock); }
    assert.equal((await post({ action: 'append', notes: [{ id: first.id, t: 1, text: '别的' }] })).code, 'used');
    const unknown = await post({ action: 'rename' });
    assert.deepEqual([unknown.status, unknown.code], [409, undefined]);
    assert.equal((await update(first.id, { ...edited, text: ' ' }, seen)).code, undefined, 'an invalid note is no conflict');
    ok('every conflict says which one it is');

    // Answers written before `rev` existed count unless the note was edited after them.
    resolveNote(root, page, 'note-two', { status: 'done', seen: (await get('note-two')).edited });
    const stored = JSON.parse(fs.readFileSync(statusFile, 'utf8')), last = (await get('note-two')).edited;
    const legacy = async at => {
        stored.notes['note-two'] = { status: 'done', by: 'agent', at };
        fs.writeFileSync(statusFile, JSON.stringify(stored));
        const n = await get('note-two');
        return n.resolution ? 'counts' : n.superseded ? 'superseded' : 'missing';
    };
    assert.equal(await legacy(new Date(Date.parse(last) - 1000).toISOString()), 'superseded');
    assert.equal(await legacy(new Date(Date.parse(last) + 1000).toISOString()), 'counts');
    stored.notes['agent-1'] = { status: 'done', by: 'agent', at: '2026-01-01T00:00:00.000Z' };
    fs.writeFileSync(statusFile, JSON.stringify(stored));
    assert.equal((await get('agent-1')).resolution.status, 'done');
    // Notes from an old server: no id, and an anchor it did not clean.
    const raw = { page: 'comp=old', round: 0, t: 2, text: '旧意见', at: '2026-01-01T00:00:00.000Z', region: { x: .123456, y: 0, w: .5, h: .5 } };
    fs.writeFileSync(legacyFile(root), JSON.stringify([...JSON.parse(fs.readFileSync(legacyFile(root), 'utf8')), raw]));
    const [old] = readNotes(root, 'comp=old', 0);
    const change = note => applyNotes(root, { page: 'comp=old', round: 0, action: 'update', id: old.id, seen: '', note }).changed;
    assert.equal(change({ t: raw.t, text: raw.text, region: raw.region }), 0);
    resolveNote(root, 'comp=old', old.id, { status: 'done' });
    assert.equal(change({ t: 2, text: '改过的旧意见' }), 1);
    assert.equal(notesWithStatus(root, 'comp=old', 0)[0].superseded.status, 'done', 'an old note keeps its id, so its answer is still found');
    ok('answers and notes from before editing existed still work');

    const open = await get(first.id);
    assert.equal((await post({ action: 'new' })).current, 2);
    const next = await request('GET');
    assert.equal(next.previous.notes.find(n => n.id === first.id).superseded.reply, '会挡住图');
    assert.equal(next.previous.notes.find(n => n.id === first.id).resolution, undefined);
    assert.equal((await update(first.id, { ...edited, text: '太晚' }, open.edited)).code, 'round', 'its round has ended');
    assert.equal((await post({ action: 'new' })).code, 'round');
    assert.equal((await update(first.id, { ...edited, text: '太晚' }, open.edited, { round: 2 })).status, 409, 'nor through the current round');
    assert.equal(readNotes(root, page, 1).find(n => n.id === first.id).text, open.text);
    ok('only the current round can be edited; the previous-round results show the note as open');

    // The note was edited after its answer, and then a round was opened over it: the agent still has to see it.
    const ids = () => JSON.parse(cli('--json')).filter(n => n.page === page).map(n => [n.id, n.round]);
    const last1 = open.edited;
    assert.deepEqual(ids(), [[first.id, 1]], 'an answered note stays in its round');
    const left = cli();
    assert.match(left, /\[comp=edits · Current R2\]\n\[comp=edits · Unanswered from R1\]\n\[R1\] .*标题再大一倍/); assert.ok(left.includes('--seen ' + last1));
    await post({ action: 'append', round: 2, notes: [{ id: 'second-round', t: 1, text: '新一轮的意见' }] });
    assert.deepEqual(ids().sort(), [[first.id, 1], ['second-round', 2]].sort());
    assert.ok(cli().indexOf('新一轮的意见') < cli().indexOf('Unanswered from R1'), 'the current round comes first');
    cli('--resolve', 'second-round', '--as', 'done');
    const review = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/vk.mjs', import.meta.url)), 'review', '--project', root, ...args], { encoding: 'utf8' });
    await post({ action: 'append', round: 2, notes: [{ id: 'third', t: 2, text: '刚记下就开了新一轮' }] });
    const opened = review();
    assert.equal(opened.status, 0, opened.stderr);
    assert.match(opened.stdout, /round=3/); assert.doesNotMatch(opened.stdout, /unanswered/i);
    assert.match(opened.stderr, /1 note from R2 is unanswered/);
    assert.doesNotMatch(review().stderr, /unanswered/, 'only when a round is opened');
    assert.deepEqual(ids(), [['third', 2]], 'one round back, no further');
    cli('--clear');
    assert.equal((await request('GET')).current, 3, 'nothing was written in this round, so there is nothing to archive');
    cli('--resolve', 'third', '--as', 'done');
    assert.deepEqual(ids(), []);
    await post({ action: 'append', round: 3, notes: [{ id: 'fourth', t: 3, text: '不用管了' }] });
    cli('--clear');
    assert.equal((await request('GET')).current, 4);
    assert.deepEqual(ids(), [], 'what was archived on purpose does not come back');
    ok('vk notes keeps showing what the round before left unanswered');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
