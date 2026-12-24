// What the 改动 tab says about a diff: one hunk taken apart, and nothing claimed that the diff does not show.
import assert from 'node:assert/strict';
import { pageModule } from './page-module.mjs';
import { buildHunks } from '../scripts/lib/diff.mjs';
import { translate } from '../templates/vk-review-i18n.mjs';

const { describeRow, describeSummary, rowTitle, summarizeChanges, wordEdit } = await pageModule('vk-review-compare.js');

const zh = (key, ...args) => translate('zh', key, ...args), en = (key, ...args) => translate('en', key, ...args);
const none = { shots: [], chapters: [], lines: [] };
const hunk = (id, b, kinds, details, more = {}) => ({ id, b, a: b, kinds, details, targets: { shots: [], voice: [], chapter: '' }, ...more });
const shot = (id, start, end) => ({ id, start, end });
const edge = { track: 'shots' };
const titles = s => s.rows.map(r => [r.start, rowTitle(r, zh)]);
let passed = 0;
const ok = (name, run) => { run(); passed++; console.log('ok  ' + name); };
/** Rows are in film order and only a removed part, a point in this round, may share its time with the next row. */
function check(s) {
    for (const [i, r] of s.rows.entries()) {
        const next = s.rows[i + 1];
        assert.ok(r.end > r.start, r.id);
        if (next) assert.ok(next.start >= (r.type === 'removed' ? r.start : r.end) - 1e-6, `${r.id} overlaps ${next.id}`);
        assert.ok(describeRow(r, en).title);
    }
    assert.equal(new Set(s.rows.map(r => r.id)).size, s.rows.length);
    for (const lang of [zh, en]) assert.doesNotMatch(JSON.stringify([describeSummary(s, lang), s.rows.map(r => describeRow(r, lang))]), /changes\.|undefined|NaN|\{\d\}/);
    return s;
}

// A film of 130 s that grew to 400 s. One hunk from 0:40 to the end: a picture change nothing else covers, a shortened
// shot, and two new chapters.
const grown = {
    durations: { a: 132, b: 400 },
    align: [{ kind: 'same', a: [0, 120], b: [0, 120] }, { kind: 'retimed', a: [120, 132], b: [120, 130], by: 's6' }, { kind: 'added', a: null, b: [130, 400] }],
    hunks: [hunk('h1', [40, 400], ['picture', 'shots', 'timing', 'voice', 'chapter', 'audio'], [
        { kind: 'timing', what: 'Shot shortened by 2.00 s', ...edge, id: 's6', b: [120, 130], a: [120, 132], delta: -2 },
        { kind: 'audio', what: 'Audio changed', b: [120.3, 130], a: [120.3, 132], db: 4 },
        { kind: 'shots', what: 'Section added', ...edge, b: [130, 400], ids: ['s7', 's8', 's9'] },
        { kind: 'chapter', what: 'Chapter name added', track: 'chapters', b: [130, 130.2], after: 'Two' },
        { kind: 'voice', what: 'Voice line added', track: 'voice', id: 'v7', b: [131, 140], after: 'a new line' },
        { kind: 'chapter', what: 'Chapter name added', track: 'chapters', b: [300, 300.2], after: 'Three' },
    ], { approx: true, regions: [{ x: 0, y: 0, w: 1, h: 1 }] })],
};
const grownParts = {
    shots: [shot('s1', 0, 20), shot('s2', 20, 40), shot('s3', 40, 70), shot('s4', 70, 100), shot('s5', 100, 120), shot('s6', 120, 130), shot('s7', 130, 200), shot('s8', 200, 300), shot('s9', 300, 400)],
    chapters: [{ start: 0, end: 130, label: 'One' }, { start: 130, end: 300, label: 'Two' }, { start: 300, end: 400, label: 'Three' }], lines: [],
};
ok('one hunk becomes the picture change, the shorter shot and each new chapter', () => {
    const s = check(summarizeChanges(grown, grownParts));
    assert.deepEqual(titles(s), [[40, '画面变了'], [120, '镜头缩短 2 秒'], [130, '新增「Two」'], [300, '新增「Three」']]);
    assert.deepEqual(s.rows.map(r => r.shotCount), [3, 1, 2, 1]);
    assert.deepEqual(s.quiet, [{ start: 0, end: 40, kind: 'same', layers: [], shotCount: 2 }]);
    const { title, about } = describeSummary(s, zh);
    assert.equal(title, '0:40 之前没有改动，后面新增 2 章');
    assert.ok(about.includes('片长从 2:12 变成 6:40。') && about.includes('原有内容改了 2 处。'));
    assert.equal(describeSummary(s, en).title, 'No changes before 0:40, 2 new chapters after that');
});
ok('a changed picture is only claimed where the diff proves it', () => {
    const { rows } = summarizeChanges(grown, grownParts);
    assert.deepEqual(rows.map(r => r.pictureUnplaced), [false, true, false, false]);
    assert.ok(!describeRow(rows[1], zh).rest.includes('画面变了'));
    // The frames marked for the whole hunk say nothing about one part of it.
    assert.ok(rows.every(r => !r.regions && !r.approx));
});
ok('chapters are found from the diff when the page does not list them', () => {
    assert.deepEqual(titles(check(summarizeChanges(grown, none))).slice(2), [[130, '新增「Two」'], [300, '新增「Three」']]);
});
ok('a new shot inside a chapter that was there before is not a new chapter', () => {
    const s = check(summarizeChanges({ align: [{ kind: 'same', a: [0, 50], b: [0, 50] }, { kind: 'added', a: null, b: [50, 58] }, { kind: 'same', a: [50, 90], b: [58, 98] }],
        hunks: [hunk('h1', [50, 58], ['shots'], [{ kind: 'shots', what: 'Section added', ...edge, b: [50, 58], ids: ['x'] }])] },
    { ...none, chapters: [{ start: 0, end: 50, label: 'One' }, { start: 50, end: 98, label: 'Two' }] }));
    assert.deepEqual([s.rows[0].fresh, rowTitle(s.rows[0], zh)], [false, '新增 8 秒']);
    assert.equal(describeSummary(s, zh).title, '只有一处改动：新增 8 秒');
    assert.deepEqual(s.quiet.map(q => [q.start, q.end, q.kind]), [[0, 50, 'same'], [58, 98, 'same']]);
});

// A film cut down: a rewritten shot, a removed part, another shot, and an ending in place of three minutes.
const cutDown = {
    durations: { a: 300, b: 44 },
    align: [{ kind: 'retimed', a: [0, 10], b: [0, 12], by: 's1' }, { kind: 'removed', a: [10, 70], b: null },
        { kind: 'retimed', a: [70, 90], b: [12, 40], by: 's4' }, { kind: 'replaced', a: [90, 300], b: [40, 44] }],
    hunks: [hunk('h1', [0, 44], ['picture', 'shots', 'timing', 'voice', 'subtitle', 'chapter'], [
        { kind: 'timing', what: '', ...edge, id: 's1', b: [0, 12], a: [0, 10], delta: 2 },
        { kind: 'voice', what: '', track: 'voice', id: 'v1', b: [.1, 8], before: 'every step takes the best', after: 'who knows if it is right' },
        { kind: 'subtitle', what: '', track: 'subs', id: 'c1', b: [.1, 4], before: 'every step', after: 'who knows' },
        { kind: 'shots', what: 'Section removed', ...edge, b: [12, 12.2], a: [10, 70], ids: ['s2', 's3'] },
        { kind: 'voice', what: '', track: 'voice', id: 'v2', b: [12, 12.2], before: 'a line that went' },
        { kind: 'subtitle', what: '', track: 'subs', id: 'c2', b: [12, 12.2], before: 'that went' },
        { kind: 'timing', what: '', ...edge, id: 's4', b: [12, 40], a: [70, 90], delta: 8 },
        { kind: 'chapter', what: '', track: 'chapters', id: 'k2', b: [12, 12.2], before: 'Old', after: 'New' },
        { kind: 'shots', what: 'Shot replaced', ...edge, b: [40, 44], a: [90, 300], ids: [] },
        { kind: 'chapter', what: '', track: 'chapters', id: 'k3', b: [41, 41.2], before: 'Gone' },
    ])],
};
ok('removed and replaced parts stand on their own, with what went with them', () => {
    const s = check(summarizeChanges(cutDown, none));
    assert.deepEqual(titles(s), [[0, '口播重写 1 句'], [12, '删掉 1 分钟'], [12, '镜头变长 8 秒'], [40, '换成了新内容']]);
    assert.deepEqual(describeRow(s.rows[1], zh).rest, ['口播删掉 1 句']);
    assert.deepEqual(describeRow(s.rows[2], zh).rest, ['章节名从「Old」改成「New」']);
    assert.deepEqual(describeRow(s.rows[3], zh).rest, ['原来 3 分 30 秒，现在 4 秒', '删掉 1 章']);
    // The subtitle follows the rewritten line and is not reported again.
    assert.ok(!s.rows[0].facts.some(f => f.kind === 'subs'));
    const { title, about } = describeSummary(s, zh);
    assert.equal(title, '几乎整片都改过');
    assert.ok(about.includes('片长从 5:00 变成 0:44，主要来自 0:40 那一处。') && about.includes('口播改了 1 句，删掉 1 句。') && about.includes('1 章改了名，删掉 1 章。'), about.join());
});
ok('a note answers for the rows in its own window, not for the whole hunk or the neighbours', () => {
    const at = (id, window, status = 'done') => ({ [id]: { status, window } });
    const s = summarizeChanges({ ...cutDown, checks: { ...at('shot', [12, 39.9]), ...at('gone', [12, 12]), ...at('no', [41, 42], 'declined') } }, none);
    assert.deepEqual(s.rows.map(r => r.notes), [[], ['gone'], ['shot'], []]);
    assert.deepEqual(s.rows.map(r => r.outside), [true, false, false, true]);
    // The same window, opened by a note on the removed part itself.
    const early = summarizeChanges({ ...cutDown, checks: at('shot', [12, 39.9]), notes: { shot: { t: 40 } } }, none);
    assert.deepEqual(early.rows.map(r => r.notes.length), [0, 1, 1, 0]);
    assert.equal(describeSummary(s, zh).outside, '2 处不在上一轮的意见里');
    // Without notes to compare with, nothing is "outside" them.
    assert.equal(describeSummary(summarizeChanges(cutDown, none), zh).outside, '');
});

// Every line recorded again, one reworded inside a two-minute shot, and a last shot that differs by a frame or two.
const lines = Array.from({ length: 12 }, (_, i) => ({ kind: 'voice', what: 'Voice re-recorded', track: 'voice', id: 'v' + i, b: [i * 20, i * 20 + 19.5] }));
const recorded = {
    durations: { a: 240, b: 240.4 },
    align: [{ kind: 'same', a: [0, 239.9], b: [0, 239.9] }, { kind: 'replaced', a: [239.9, 240], b: [239.9, 240.4] }],
    hunks: [hunk('h1', [0, 240.4], ['voice', 'audio', 'shots'], [
        ...lines.map((d, i) => i === 5 ? { ...d, before: 'the limit in Java is seventy percent of the table', after: 'the limit in Java is three quarters of the table' } : d),
        { kind: 'audio', what: 'Audio changed', b: [0, 239.5], a: [0, 239.5], db: .4 },
        { kind: 'shots', what: 'Shot replaced', ...edge, b: [239.9, 240.4], a: [239.9, 240], ids: [] },
    ], { targets: { shots: [], voice: lines.map(l => l.id), chapter: '' } })],
};
ok('what runs through the whole film is said once, and the real edit gets the row', () => {
    const s = check(summarizeChanges(recorded, none));
    assert.deepEqual(s.everywhere, { retakes: 11, sound: true });
    assert.deepEqual(titles(s)[0], [100, '口播改了 1 句']);
    assert.ok(describeSummary(s, zh).about.some(line => line.includes('11 句')));
    assert.deepEqual(s.quiet.map(q => q.kind), ['sound', 'sound']);
    assert.doesNotMatch(describeSummary(s, zh).title, /没有改动/);
});
ok('where the picture may have changed as well, that is a row to check and not a claim', () => {
    const s = check(summarizeChanges({ ...recorded, hunks: [{ ...recorded.hunks[0], kinds: ['picture', 'voice', 'audio', 'shots'] }] }, none));
    assert.deepEqual(titles(s).slice(0, 3), [[0, '画面可能变了'], [100, '口播改了 1 句'], [119.5, '画面可能变了']]);
    assert.ok(!s.quiet.length);
    assert.match(describeSummary(s, zh).title, /另有 2 段画面要核对/);
});
ok('new sound under an unchanged film is still a change', () => {
    const s = check(summarizeChanges({ align: [{ kind: 'same', a: [0, 60], b: [0, 60] }],
        hunks: [hunk('h1', [0, 60], ['audio'], [{ kind: 'audio', what: '声音变响了约 6 dB', b: [0, 60], a: [0, 60], db: 6 }])] }, none));
    assert.equal(describeSummary(s, zh).title, '只有一处改动：声音变响了约 6 dB');
});
ok('a short change of sound is a change too, wherever the cuts are', () => {
    const cuts = [{ kind: 'same', a: [0, 10], b: [0, 10] }, { kind: 'retimed', a: [10, 40], b: [10, 42], by: 's2' }, { kind: 'same', a: [40, 60], b: [42, 62] }];
    for (const align of [[{ kind: 'same', a: [0, 60], b: [0, 60] }], cuts]) for (const b of [[5, 5.2], [5, 5.3], [5, 5.4], [9.9, 10.1], [9.75, 10.25], [20, 20.2]]) {
        const hunks = buildHunks({ segs: align, sB: { tracks: {} }, audio: [{ b, a: b, what: 'Audio changed', db: 6 }] });
        const s = check(summarizeChanges({ align, hunks }, none));
        assert.equal(s.rows.length, 1, JSON.stringify([align.length, b, titles(s)]));
        assert.ok(s.rows[0].facts.some(f => f.kind === 'sound'));
    }
    // Next to a real edit, too, and never told twice for running a moment past a cut.
    const s = check(summarizeChanges({ align: cuts, hunks: [hunk('h1', [9, 42], ['timing', 'audio'], [
        { kind: 'audio', what: 'Audio changed', b: [9, 10.1], a: [9, 10.1], db: 6 }, { kind: 'timing', what: '', ...edge, id: 's2', b: [10, 42], a: [10, 40], delta: 2 }])] }, none));
    assert.deepEqual(s.rows.map(r => r.facts.map(f => f.kind)), [['sound'], ['length']]);
});
ok('a difference kept in another layer stops "no changes" from being said', () => {
    const band = { hunks: [hunk('band-h1', [0, 100], ['picture'], [])] };
    const s = check(summarizeChanges({ ...grown, layers: { band } }, grownParts));
    assert.deepEqual([s.quiet[0].kind, s.quiet[0].layers], ['layers', ['band']]);
    assert.equal(describeSummary(s, zh).title, '新增 2 章');
    assert.deepEqual(titles(check(summarizeChanges({ ...grown, layers: { band } }, grownParts, 'band'))), [[0, '画面变了']]);
});
ok('separate small edits keep their hunks, ids and marked frames', () => {
    const regions = [{ x: .1, y: .1, w: .2, h: .2 }];
    const s = check(summarizeChanges({ align: [{ kind: 'same', a: [0, 12], b: [0, 12] }], hunks: [hunk('h1', [4, 5], ['picture'], [], { regions }), hunk('h2', [10, 10.4], ['picture'], [], { regions })] }, none));
    assert.deepEqual(s.rows.map(r => [r.id, r.start, r.end, r.regions]), [['h1', 4, 5, regions], ['h2', 10, 10.4, regions]]);
    assert.equal(describeSummary(s, zh).title, '0:04 之前没有改动，后面改了 2 处');
});
ok('a reworded line shows the words that differ, a rewritten one is shown whole', () => {
    const text = (edit, type) => edit.filter(p => p.type === type).map(p => p.text);
    const edit = wordEdit('上限是七成，存到上限就扩容，再把数据搬过去', '上限是八成，存到上限就扩容，再把数据搬过去');
    assert.deepEqual([text(edit, 'old'), text(edit, 'new')], [['七'], ['八']]);
    assert.equal(edit.map(p => p.type === 'old' ? '' : p.text).join(''), '上限是八成，存到上限就扩…');
    assert.deepEqual(text(wordEdit('uses Python here', 'uses Rust here'), 'new'), ['Rust']);
    assert.equal(wordEdit('每一步都挑最好的', '谁都会写，可是对不对'), null);
});
console.log(passed + ' passed');
