// What the axis works out before it draws: rows, merged marks, highlighted moments, previews and change boxes.
// Then what only a browser can tell: whether names, chapters and previews fit, and where repeated clicks go.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pageModule } from './page-module.mjs';
import { translate } from '../templates/vk-review-i18n.mjs';

const { authorRows, bands, following, markWidth, marks, preview, stretches, MIN_STRETCH } = await pageModule('vk-review-axis.js');

const note = (t, role, extra) => ({ id: `${role ?? 'me'}-${t}`, t, text: 'note', ...(role && { role }), ...extra });
const at = (total, width = 1120) => t => t / total * width;
const apart = drawn => drawn.every((m, i) => !i || m.x - drawn[i - 1].x >= (m.width + drawn[i - 1].width) / 2);

// Rows
assert.deepEqual(authorRows([]).map(r => [r.key, r.notes.length]), [['', 0]], 'your row is there before the first note');
let rows = authorRows([note(9, 'Kimi'), note(5, 'Gemini 4 Neon'), note(3), note(4, 'codex-review'), note(1, 'Codex (gpt-5)'), note(1)]);
assert.deepEqual(rows.map(r => r.key), ['', 'codex', 'gemini', 'Kimi'], 'you first, then a fixed order');
assert.deepEqual(rows[1].notes.map(n => n.t), [1, 4], 'one row per family, in time order');
assert.deepEqual(authorRows([note(1, 'Codex')]).map(r => r.key), ['', 'codex']);
const four = ['Kimi', 'Claude Opus', 'Codex', 'Gemini'].map((r, i) => note(i, r));
assert.deepEqual(authorRows(four).map(r => r.key), ['', 'codex', 'gemini', 'claude', 'Kimi'], 'a shared row for one reviewer would only hide the name');
rows = authorRows([...four, note(8, 'DeepSeek'), note(9, 'Zed')]);
assert.equal(rows.length, 5);
assert.deepEqual(rows[4].members.map(m => m.key), ['DeepSeek', 'Kimi', 'Zed']);
assert.deepEqual(rows[4].notes.map(n => n.t), [0, 8, 9]);

// Marks
assert.deepEqual(marks([], at(60), true), []);
const alone = marks([note(30)], at(60), true);
assert.deepEqual([alone[0].x, alone[0].width], [560, 12]);
const close = [note(100), note(101), note(102), note(200)];
assert.deepEqual(marks(close, at(600), true).map(m => m.notes.length), [3, 1]);
assert.deepEqual(marks(close, at(60, 11200), true).map(m => m.notes.length), [1, 1, 1, 1], 'they come apart when there is room');
assert.equal(marks([note(102), note(100), note(101)], at(600), false)[0].x, at(600)(100), 'a merged mark sits on its first note');
assert.deepEqual(marks([note(5, 'a', { id: '1' }), note(5, 'a', { id: '2' })], at(600), false).map(m => m.notes.length), [2]);
const crowd = Array.from({ length: 200 }, (_, i) => note(i * 36 + (i * 7919) % 31));
for (const width of [200, 620, 1120, 2400]) {
    const drawn = marks(crowd, at(7200, width), true);
    assert.ok(apart(drawn), `no overlap at ${width}px`);
    assert.equal(drawn.flatMap(m => m.notes).length, 200, 'no note is lost');
}
const pile = marks(Array.from({ length: 120 }, (_, i) => note(i / 100, 'a')), at(7200), false);
assert.equal(pile.length, 1);
assert.ok(markWidth(120, false) > markWidth(12, false) && markWidth(12, false) > markWidth(2, false), 'the badge fits its number');

// Bands
const drawAll = (notes, x) => authorRows(notes).flatMap(r => marks(r.notes, x, r.round));
assert.deepEqual(bands(drawAll([note(10), note(11), note(50, 'Codex')], at(600))), [], 'one reviewer twice is not agreement');
const both = bands(drawAll([note(64.3, 'Codex'), note(64, 'Gemini'), note(300)], at(506)));
assert.equal(both.length, 1);
assert.ok(both[0].x < at(506)(64) && both[0].x + both[0].width > at(506)(64.3));
assert.equal(bands(drawAll([note(10, 'Codex A'), note(10, 'Codex B')], at(600))).length, 1, 'two agents of one family count as two');
const merged = [note(100), note(107), note(107.5, 'Codex')], drawn = drawAll(merged, at(1200)), wide = bands(drawn)[0];
assert.equal(drawn.length, 2);
assert.ok(drawn.every(m => wide.x <= m.x - m.width / 2 && wide.x + wide.width >= m.x + m.width / 2), 'the band holds the marks that carry its notes');
const long = bands(drawAll(crowd.flatMap(n => [n, note(n.t, 'Codex')]), at(7200)));
assert.ok(long.every((b, i) => !i || b.x > long[i - 1].x + long[i - 1].width), 'bands never stack');

// Previews
const said = [note(1, 'A'), note(1.2, 'A', { id: 'A2' }), note(1.4, 'A', { id: 'A3' }), note(2, 'B'), note(3), note(60, 'C')];
let seen = preview([said[0]], said, 3);
assert.deepEqual(seen.items.map(n => n.role), ['A', 'B', undefined], 'everyone is in before a second note from the same one');
assert.deepEqual([seen.more, seen.single], [2, true]);
seen = preview([said[4], said[5]], said);
assert.deepEqual([seen.items.length, seen.more, seen.single], [6, 0, false], 'a merged mark brings all its moments');
const busy = [...Array.from({ length: 6 }, (_, i) => note(5 + i * .4, 'Codex')), note(7.7, 'Gemini')];
for (const n of busy) for (const limit of [6, 3, 1]) {
    seen = preview([n], busy, limit);
    assert.equal(seen.items[0], n, 'the note under the pointer comes first, however little fits');
    assert.deepEqual([seen.items.length, seen.more], [limit, 7 - limit]);
}
assert.ok(preview([busy[0]], busy, 2).items.includes(busy[6]), 'then the other reviewer, before more from the same one');
assert.deepEqual(preview([busy[4]], busy).items.slice(1).map(n => n.t), [5, 5.4, 5.8, 6.2, 7.7], 'the others stay in time order');

// Changes
const change = (start, end, added = false) => ({ id: `${start}`, start, end, added, title: '' });
let boxes = stretches([change(131.81, 797, true), change(120.79, 131.81)], at(797));
assert.deepEqual(boxes.map(b => b.added), [false, true]);
assert.ok(Math.abs(boxes[0].x + boxes[0].width - boxes[1].x) < .01);
boxes = stretches([change(100, 101), change(101, 4000, true)], at(7200));
assert.deepEqual(boxes.map(b => [b.rows.length, b.added]), [[1, false], [1, true]], 'a tiny change does not swallow the long one after it');
boxes = stretches([change(100, 101), change(102, 103, true), change(104, 105)], at(7200));
assert.deepEqual(boxes.map(b => b.rows.length), [3]);
boxes = stretches(Array.from({ length: 359 }, (_, i) => change(i * i / 20, i * i / 20 + (i % 9 ? 2 : 90), !(i % 3))), at(7200));
assert.equal(boxes.flatMap(b => b.rows).length, 359);
assert.ok(boxes.every((b, i) => b.width > MIN_STRETCH - .02 && (!i || b.x >= boxes[i - 1].x + boxes[i - 1].width - .01)));

// Clicking again
assert.equal(following(['a', 'b'], () => false), 'a');
assert.equal(following(['a', 'b'], n => n === 'a'), 'b');
assert.equal(following(['a', 'b'], n => n === 'b'), 'a');

assert.equal(translate('en', 'axis.count', 1), '1 note');
assert.equal(translate('en', 'axis.count', 2), '2 notes');
assert.equal(translate('en', 'axis.changeCount', 1), '1 change');

// ---------- in a browser: the real page's markup and styles, with a stand-in for the page's script ----------
(await import('../scripts/lib/env.mjs')).useBrowsers();
const modules = fs.realpathSync(path.join(import.meta.dirname, 'fixture/node_modules'));
const { chromium } = createRequire(path.join(modules, 'package.json'))('playwright-core');
const templates = path.join(import.meta.dirname, '../templates');
const markup = fs.readFileSync(path.join(templates, 'vk-review.html'), 'utf8');
const stand = markup.replace('<script type="module" src="./vk-review.js"></script>', `<script type="module">
    import { mountAxis } from './vk-review-axis.js';
    import { shortTime } from './vk-review-dom.js';
    document.querySelector('.axis-line .axis-name').textContent = 'Chapters';
    let axis, total = 0;
    const opened = window.opened = [];
    window.load = d => {
        total = d.total;
        axis ??= mountAxis({ tc: shortTime, total: () => total, hidden: () => new Set(), toggle() {}, openNote(n) { opened.push(n.id); axis.setTime(Math.min(n.t, total - 1 / 30)); } });
        axis.setNotes(d.notes); axis.setTimeline(d.chapters ?? [], []); axis.setChanges(d.changes ?? [], () => {}); axis.setTime(0);
    };
</script>`);
assert.notEqual(stand, markup);
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const server = http.createServer((q, s) => {
    const name = path.basename(new URL(q.url, 'http://localhost').pathname), file = path.join(name.endsWith('.woff2') ? path.join(modules, '@fontsource', name.startsWith('inter') ? 'inter-tight' : 'jetbrains-mono', 'files') : templates, name);
    if (name === 'axis.html') { s.setHeader('content-type', 'text/html'); s.end(stand); return; }
    if (!mime[path.extname(name)] || !fs.existsSync(file)) { s.writeHead(404); s.end(); return; }
    s.setHeader('content-type', mime[path.extname(name)]); fs.createReadStream(file).pipe(s);
});
let browser;
try {
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 900, height: 700 } }), errors = [];
    page.setDefaultTimeout(5000);
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/axis.html`);
    await page.waitForFunction(() => window.load);
    const load = d => page.evaluate(d => window.load(d), d), dots = page.locator('.axis-mark'), pop = page.locator('#axis-pop');
    const away = () => page.mouse.move(5, 5);

    // Previews near the top of the window
    const words = '这一段讲得太快，前面的结论还没有说完，画面就已经换到了下一张图，观众来不及看清楚。'.repeat(3);
    const talk = ['Codex', 'Gemini', 'Claude', 'Kimi', 'Zed', undefined].map((role, i) => note(30 + i * .1, role, { text: words }));
    const boxed = [change(10, 11), change(11.01, 11.02), change(11.03, 11.04), change(11.05, 11.06)].map((c, i) => ({ ...c, id: 'c' + i, title: words }));
    await load({ total: 600, notes: talk, changes: boxed });
    await dots.nth(3).hover();
    assert.equal(await pop.locator('.item').count(), 6, 'everything is listed when it fits');
    assert.equal(await pop.locator('.more').count(), 0);
    const above = await pop.evaluate(e => e.offsetHeight);
    let trimmed = 0;
    for (const height of [above, 400, 330]) {
        await away(); await page.setViewportSize({ width: 900, height });
        for (let i = 0; i < await dots.count(); i++) {
            const mark = dots.nth(i), who = (await mark.getAttribute('aria-label')).split('，')[1];
            await mark.hover();
            const box = await pop.boundingBox(), listed = await pop.locator('.item').count();
            assert.ok(box.y >= 8, `the preview starts inside a window ${height}px high: ${box.y}`);
            assert.ok((await pop.locator('.item').first().textContent()).startsWith(who), 'its own note is the one that stays');
            assert.match(await pop.locator('.more').textContent(), new RegExp(`\\b${6 - listed}\\b`), 'the rest are counted');
            trimmed = 6 - listed;
        }
        await page.locator('.axis-change').first().hover();
        assert.ok((await pop.boundingBox()).y >= 8, 'the preview of changes as well');
    }
    assert.ok(trimmed > 0 && trimmed < 6);
    await away();

    // The time above the list is the hovered note's; one said at another second has its own.
    await page.setViewportSize({ width: 1440, height: 900 });
    await load({ total: 20, notes: [note(5, 'Codex', { text: 'early' }), note(7.7, 'Codex', { text: 'late' }), note(7.8, 'Gemini', { text: 'same' })] });
    await page.locator('[data-row="codex"] .axis-mark').nth(1).hover();
    assert.equal(await pop.locator('> time').textContent(), '0:07');
    assert.deepEqual(await pop.locator('.item').evaluateAll(all => all.map(i => [i.querySelector('time')?.textContent ?? '', i.textContent.match(/early|late|same/)[0]])),
        [['', 'late'], ['0:05', 'early'], ['', 'same']]);
    await away();

    // Notes past the end, after the film got shorter
    await load({ total: 610.88, notes: [note(20), note(650, undefined, { id: 'a' }), note(655, undefined, { id: 'b' }), note(660, undefined, { id: 'c' })] });
    for (let i = 0; i < 4; i++) await dots.last().click();
    assert.deepEqual(await page.evaluate(() => window.opened), ['a', 'b', 'c', 'a'], 'each click goes to the next one');
    assert.ok(await dots.last().evaluate(b => b.classList.contains('now')), 'the mark at the end lights up');

    // Names beside a narrow axis
    await load({ total: 600, notes: ['Codex', 'Gemini', 'Claude'].flatMap(role => Array.from({ length: 26 }, (_, i) => note(i * 20, role))) });
    for (const width of [540, 390]) {
        await page.setViewportSize({ width, height: 800 });
        await page.evaluate(() => document.fonts.ready);   // whether a name fits depends on the page's own font
        assert.deepEqual(await page.locator('#axis-people .axis-name b').evaluateAll(all => all.filter(b => b.scrollWidth > b.clientWidth).map(b => b.textContent)), [], `whole names at ${width}px`);
    }

    // Chapter names: at least two characters and the dots, or the whole name, or nothing
    const names = ['怎么数清所有的路', '开头', '完', '贪心算法为什么会出错', 'Why greedy fails'];
    let narrow = 0, wide = 0;
    for (let width = 700; width <= 1500; width += 100) {
        await page.setViewportSize({ width, height: 800 });
        const lane = (await page.locator('#track').boundingBox()).width;
        const sizes = [26, 40, 45, 47, 60, 100, 200].flatMap(w => names.map(label => ({ w, label }))), chapters = [];
        let end = 0;
        for (const { w, label } of sizes) { if (end + w > lane) break; chapters.push({ start: end, end: end += w, label }); }
        for (const c of chapters) { c.start /= lane; c.end /= lane; }
        await load({ total: 1, notes: [], chapters });
        const drawn = await page.locator('#track-parts > div').evaluateAll(all => all.map(d => {
            const span = d.querySelector('span'); if (!span) return { box: d.clientWidth, title: d.title };
            const range = document.createRange(); range.selectNodeContents(span);
            return { box: d.clientWidth, title: d.title, room: span.clientWidth, text: range.getBoundingClientRect().width, cut: span.scrollWidth > span.clientWidth };
        }));
        assert.equal(drawn.length, chapters.length);
        drawn.forEach((d, i) => {
            const { label } = chapters[i];
            assert.ok(d.title.endsWith(label), 'the whole name is in the tooltip');
            if (d.room === undefined) { narrow++; assert.ok(d.box < 45 && label !== '完', `${label} has room at ${d.box}px`); }
            else { wide++; assert.ok(!d.cut || d.room >= 36, `${label} is cut to ${d.room}px`); }
        });
    }
    assert.ok(narrow && wide);
    assert.deepEqual(errors, []);
} finally {
    await browser?.close();
    server.closeAllConnections(); server.close();
}
