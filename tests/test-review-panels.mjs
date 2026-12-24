// The 改动 and 口播 tabs in the page: a static server, a made-up film and a made-up diff, no project behind them.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const kit = path.resolve(import.meta.dirname, '..');
(await import('../scripts/lib/env.mjs')).useBrowsers();
const { chromium } = createRequire(fs.realpathSync(path.join(kit, 'tests/fixture/node_modules/playwright-core/package.json')))('playwright-core');

const shots = [0, 10, 20, 32, 50].map((start, i, all) => ({ id: 's' + (i + 1), label: 's' + (i + 1), start, end: all[i + 1] ?? 70 }));
const chapters = [['开头', 0, 32], ['新的一章', 32, 70]].map(([label, start, end], i) => ({ id: 'c' + i, label, start, end }));
const voice = Array.from({ length: 14 }, (_, i) => ({ id: 'v' + (i + 1), start: i * 5, end: i * 5 + 4.5, label: '第 ' + (i + 1) + ' 句', text: '第 ' + (i + 1) + ' 句，' + '一段口播，'.repeat(20) }));
const film = (old, { spoken = true, seconds = 70, names = chapters, wait = 0 } = {}) => `<!doctype html><body style="margin:0"><div id="f"></div><script>
  window.__reviewDetails = ${JSON.stringify({ clock: 'film', tracks: [{ id: 'shots', kind: 'shot', label: '镜头', clips: shots }, { id: 'chapters', kind: 'chapter', label: '章节', clips: names },
    ...(spoken ? [{ id: 'voice', kind: 'voice', label: '配音', clips: voice }] : [])] })};
  window.__director = { ready: ${!wait}, fps: 30, totalFrames: ${seconds * 30}, width: 1920, height: 1080, cuts: [10, 20, 32, 50], setFrame: async f => { document.getElementById('f').textContent = '${old}' + f; } };
  setTimeout(() => { window.__director.ready = true; }, ${wait});
</script></body>`;
const at = { track: 'shots' };
const diff = {
    align: [{ kind: 'same', a: [0, 20], b: [0, 20] }, { kind: 'removed', a: [20, 26], b: null }, { kind: 'retimed', a: [26, 40], b: [20, 32], by: 's3' }, { kind: 'added', a: null, b: [32, 70] }],
    durations: { a: 40, b: 70 },
    hunks: [{ id: 'h1', b: [20, 70], a: [20, 40], kinds: ['shots', 'timing', 'voice', 'chapter'], targets: { shots: [], voice: [], chapter: '' }, notes: ['n1'], inScope: true, details: [
        { kind: 'shots', what: '删掉的一段', ...at, b: [20, 20.2], a: [20, 26], ids: ['x1'] },
        { kind: 'timing', what: '镜头变短 2.00 秒', ...at, id: 's3', b: [20, 32], a: [26, 40], delta: -2 },
        { kind: 'voice', what: '配音改了字', track: 'voice', id: 'v5', b: [20, 24.5], before: '上限是七成，存到上限就扩容', after: '上限是八成，存到上限就扩容' },
        { kind: 'shots', what: '新增的一段', ...at, b: [32, 70], ids: ['s4', 's5'] },
        { kind: 'chapter', what: '新增的章节名', track: 'chapters', id: 'c1', b: [32, 32.2], after: '新的一章' },
    ] }],
    checks: { n1: { status: 'done', window: [21, 24], hunks: ['h1'], changed: true } }, notes: { n1: { t: 28, text: '上限写错了', status: 'done', role: 'Codex CLI' } }, layers: {},
    files: { changed: ['src/film.tsx'], added: [], removed: [] }, errors: [], a: { url: '/old/', audioUrl: null }, b: { url: '/', audioUrl: null },
};
const media = { audio: null, details: 'details.json', clock: { fps: '30', outfps: null, size: null, path: null } };
let now = {}, answers = diff, previous, takes = [];
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((q, s) => {
    const { pathname } = new URL(q.url, 'http://localhost');
    const json = body => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify(body)); };
    const html = body => { s.setHeader('content-type', 'text/html'); s.end(body); };
    if (pathname === '/') return html(film('', now));
    if (pathname === '/old/') return html(film('old '));
    if (pathname === '/__vk/diff') return json({ status: 'ready', pair: { round: 1 }, diff: answers });
    if (pathname === '/__vk/notes') return json({ schema: 2, current: 2, selected: 2, notes: own, history: [{ id: 2, at: '2026-01-01' }], media, previous });
    if (pathname === '/details.json') return json({ version: 2, clock: 'film', tracks: [], audio: null, warnings: [], warningMessages: [], prompter: { source: 'x.srt', lines: [{ start: 1, end: 3, text: '字幕一' }, { start: 33, end: 36, text: '字幕二' }] } });
    if (pathname === '/__vk/takes') {
        if (q.method === 'POST') {
            const { start, from } = JSON.parse(decodeURIComponent(q.headers['x-vk-take'])); q.resume();
            takes.push({ id: 't' + takes.length, start, from, end: start + 1, duration: 1, createdAt: '2026-01-01', status: 'new', lines: [], decision: null, file: 'x.wav', url: '/x.wav' });
            return json(takes.at(-1));
        }
        return json({ schema: 1, takes });
    }
    const file = path.join(kit, 'templates', pathname);
    if (!file.startsWith(path.join(kit, 'templates') + path.sep) || !fs.existsSync(file)) { s.writeHead(404); return s.end(); }
    s.setHeader('content-type', mime[path.extname(file)] || 'application/octet-stream'); fs.createReadStream(file).pipe(s);
});
let browser, passed = 0, own = [];
const ok = (name, cond, detail) => { assert.ok(cond, name + (detail === undefined ? '' : ' ' + JSON.stringify(detail))); passed++; console.log('ok  ' + name); };
try {
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    browser = await chromium.launch({ headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 }, permissions: ['microphone'] });
    page.setDefaultTimeout(8000);
    const errors = []; page.on('pageerror', e => errors.push(e.stack));
    const url = `http://127.0.0.1:${server.address().port}/vk-review.html?page=comp%3Dui&round=2&fps=30`;
    const time = () => page.locator('#time-cur').innerText();
    const state = () => page.evaluate(() => window.__vkCompare.state());
    const tab = () => page.locator('#side-tabs [aria-selected=true]').getAttribute('id');
    const openPage = async () => { await page.goto(url); await page.waitForFunction(() => window.__vkCompare?.state().status === 'ready' && document.querySelector('#record-tab')); };
    await openPage();

    // ---- 改动
    await page.waitForFunction(() => document.querySelectorAll('.cmp-item').length === 3);
    ok('the tab counts the rows', await page.locator('#changes-tab').innerText().then(t => t.replace(/\s/g, '')) === '改动3' && await tab() === 'notes-tab');
    await page.click('#cmp-toggle');
    await page.waitForFunction(() => window.__vkCompare.state().oldReady);
    ok('the list opens with one line that says what it comes to', await tab() === 'changes-tab' && await page.locator('#cmp-pane h2').innerText() === '0:20 之前没有改动，后面新增 1 章');
    ok('rows read in film order', (await page.locator('.cmp-item .k').allInnerTexts()).join() === '删掉 6 秒,口播改了 1 句,新增「新的一章」');
    ok('the note a change answers is named, the rest is marked as not asked for', (await page.locator('.cmp-item').nth(1).innerText()).includes('上限写错了') &&
        await page.locator('.cmp-item .out').count() === 2 && !await page.locator('.cmp-item').nth(1).locator('.out').count());
    ok('a reworded line shows the words that changed', await page.locator('.cmp-item').nth(1).locator('ins').innerText() === '八');
    ok('and who wrote it', (await page.locator('.cmp-item .for').innerText()).startsWith('Codex 的意见 0:28：'));
    ok('what no note asked for is said about the round, not about the reader', (await page.locator('.cmp-item .out').allInnerTexts()).every(t => t.includes('不在上一轮的意见里')));
    ok('the source files stay folded', await page.locator('.cmp-files').evaluate(e => !e.open));
    ok('the axis marks the same rows', await page.locator('#axis-changes .axis-change').count() === 3);
    const walked = [];
    for (let i = 0; i < 4; i++) { await page.keyboard.press('n'); walked.push([(await state()).selected, await time()]); }
    ok('N walks every row, also two that start together, and stops at the last', walked.map(w => w[0]).join() === 'h1.1,h1.2,h1.3,h1.3' && walked[0][1] === walked[1][1], walked);
    await page.keyboard.press('Shift+n');
    ok('Shift+N goes back', (await state()).selected === 'h1.2');
    await page.click('#cmp-row [data-side=old]');
    ok('the version buttons switch the picture', (await state()).side === 'old');
    await page.click('#cmp-row [data-mode=side]');
    ok('they are out of the way where both are on screen', !await page.locator('#cmp-row [data-side=old]').isVisible());
    await page.click('.cmp-item.cur .cmp-watch');
    const watching = await state();
    ok('看前后 loops the open row between the two rounds', watching.loop && watching.alternate && watching.selected === 'h1.2');
    await page.keyboard.press('Space');
    const seek = async t => { const r = await page.locator('#track').boundingBox(); await page.mouse.click(r.x + t / 70 * r.width, r.y + r.height / 2); await page.waitForTimeout(80); };
    const marked = () => page.evaluate(() => [document.querySelector('.cmp-item.cur')?.dataset.change, document.querySelector('.walk span').textContent]);
    // 看前后 plays on for a moment after the row, where the next one has already begun.
    await seek(32.25);
    ok('the end of a loop still belongs to the looped row', (await state()).loop && (await marked()).join() === 'h1.2,改动 2/3', await marked());
    await seek(50);
    const left = await state();
    ok('going elsewhere ends the loop and shows this round again', !left.loop && !left.alternate && left.side === 'new' && left.on, left);
    await page.click('#play');
    await page.waitForTimeout(700);
    await page.click('#play');
    ok('and the film plays on from there', Number((await time()).slice(3)) > 50.2, await time());
    await page.keyboard.press('l');
    await seek(31.6);
    ok('so does its lead-in, which is the end of the row before', (await state()).loop && (await marked()).join() === 'h1.3,改动 3/3', await marked());
    await seek(25);
    await page.keyboard.press('l');
    ok('L takes the row under the playhead', (await state()).loop && (await state()).selected === 'h1.2');
    own = [{ id: 'in', at: '2026-01-02', t: 26, text: '这一轮的意见' }]; await page.evaluate(() => dispatchEvent(new Event('focus')));
    await page.click('.cmp-item.cur .cmp-watch'); await page.keyboard.press('Space');
    if ((await state()).side === 'new') await page.click('#cmp-row [data-side=old]');
    await page.locator('#axis-people .axis-row.me button:not(.axis-name)').first().click();
    const opened = await state();
    ok('opening a note inside the looped stretch ends the loop and shows this round', !opened.loop && opened.side === 'new' && await time() === '00:26.00', [opened, await time()]);
    await page.click('#changes-tab'); own = []; await page.evaluate(() => dispatchEvent(new Event('focus')));
    await seek(25); await page.keyboard.press('l'); await page.keyboard.press('Shift+n'); await page.keyboard.press('Shift+n');
    ok('a removed part is not looped around its one instant', (await state()).selected === 'h1.1' && !(await state()).loop, await state());
    await seek(25); await page.keyboard.press('l');
    await page.click('#notes-tab');
    await page.locator('#axis-changes .axis-change').last().click();
    ok('a mark on the axis opens the list while comparing, and ends the loop on another row', await tab() === 'changes-tab' && (await state()).selected === 'h1.3' && !(await state()).loop, [await tab(), await state()]);
    await page.click('#cmp-toggle');
    ok('closing keeps the list to read', await page.locator('#cmp-pane').isVisible() && !await page.locator('.cmp-item.cur').count() && !await page.locator('#cmp-row').isVisible());

    // ---- 口播
    await page.click('#record-tab');
    ok('every line is listed under its chapter', (await page.locator('#script-list h3').allInnerTexts()).join() === '开头,新的一章' && await page.locator('#script-list .sl').count() === 14);
    await page.locator('#script-list .sl').nth(9).click();
    ok('a line goes to its moment, becomes the current one and leaves the tab open', await time() === '00:45.00' && (await page.locator('#script-list .now').innerText()).includes('第 10 句') && await tab() === 'record-tab');
    const top = () => page.locator('#script-list').evaluate(e => e.scrollTop);
    await page.locator('#script-list .sl').nth(2).evaluate(e => e.click());
    await page.click('#play');
    await page.locator('#script-list').hover();
    await page.mouse.wheel(0, 200);   // short of the end, which moves when the composer changes height
    await page.locator('#script-follow').waitFor();
    const held = await page.waitForFunction(() => { const e = document.querySelector('#script-list'), same = e.dataset.top === String(e.scrollTop); e.dataset.top = String(e.scrollTop); return same && e.scrollTop > 100; }, null, { polling: 200 }).then(top);
    await page.waitForFunction(() => document.querySelector('#script-list .now')?.textContent.includes('第 4 句'), null, { timeout: 12000 });
    ok('playback does not take the list from a reader who scrolled it', await top() === held);
    await page.click('#script-follow');
    await page.waitForFunction(held => document.querySelector('#script-list').scrollTop < held, held);
    ok('the button goes back to following', !await page.locator('#script-follow').isVisible());
    await page.click('#play');
    ok('the film sound is a button with a state', await page.locator('#film-mute').getAttribute('aria-pressed') === 'false');
    await page.click('#film-mute');
    ok('it mutes the film', await page.locator('#audio').evaluate(e => e.muted) && await page.locator('#film-mute').getAttribute('aria-pressed') === 'true');
    await page.click('#film-mute');
    ok('there is one way in to recording, and no takes box before there is a take', await page.locator('#row #rec-btn').count() === 0 && !await page.locator('#takes-box').isVisible());
    await page.click('#rec-btn');
    await page.locator('#prompter .next em').waitFor();
    ok('orange is left to changes', await page.locator('#prompter .next em').evaluate(e => { const p = document.createElement('p'); p.style.color = 'var(--ink)'; document.body.append(p); const ink = getComputedStyle(p).color; p.remove(); return getComputedStyle(e).color === ink; }));
    ok('it opens the microphone choice and the prompter without recording', await page.locator('#rec-device').isVisible() && await page.locator('#prompter .pl').count() === 2 && !await page.locator('#rec-count').isVisible());
    await page.click('#rec-btn');
    ok('and leads back to the script', await page.locator('#script-list').isVisible() && !await page.locator('#rec-view').isVisible());
    await page.click('#notes-tab');
    await page.keyboard.press('r');
    await page.locator('#rec-badge').waitFor();
    ok('R records from any tab, with the recorder in view', await tab() === 'record-tab' && await page.locator('#prompter').isVisible());
    await page.waitForTimeout(1200);
    await page.keyboard.press('r');
    await page.locator('#takes-box').waitFor();
    ok('a saved take brings up 我的录音, with its own switch', takes.length === 1 && await page.locator('#takes-count').innerText() === '1');
    await page.click('#takes-box summary');
    await page.uncheck('#mine-toggle');
    await page.reload();
    await page.locator('#takes-box').waitFor({ state: 'attached' });
    ok('which is remembered', !await page.locator('#mine-toggle').isChecked());

    now = { spoken: false };
    await openPage();
    await page.waitForFunction(() => document.querySelector('#lane-labels')?.textContent.includes('镜头'));
    await page.click('#record-tab');
    ok('a film without voice lists its captions, and says so', (await page.locator('#script-list .sl span').allInnerTexts()).join() === '字幕一,字幕二' &&
        (await page.locator('#script-list h3').allInnerTexts()).join() === '开头,新的一章' && (await page.locator('#script-list p').innerText()).includes('字幕'));
    await page.locator('#script-list .sl').nth(1).click();
    ok('a caption goes to its moment', await time() === '00:33.00');

    // ---- 改动, on other films
    now = {};
    const answered = (id, t) => ({ id, page: 'comp=ui', round: 1, t, text: id, at: '2026-01-01', resolution: { status: 'done', by: 'agent', at: '2026-01-02' } });
    previous = { round: 1, notes: [answered('n1', 28), answered('cut', 22), answered('new', 30)] };
    answers = { ...diff, checks: { ...diff.checks, cut: { status: 'done', window: [20, 20], hunks: ['h1'], changed: true }, new: { status: 'done', window: [40, 45], hunks: ['h1'], changed: true } } };
    await openPage();
    await page.locator('#prev-round summary').click();
    const offered = id => page.locator(`.prev-row[data-note="${id}"] .cmp-watch`);
    ok('an answered note offers 看前后 only where both rounds have something to show', (await Promise.all(['n1', 'cut', 'new'].map(id => offered(id).innerText()))).join() === '看前后,删掉 6 秒,新增「新的一章」');
    await offered('cut').click();
    const shown = await state();
    ok('a removed part opens in the list instead of looping around a point', shown.on && !shown.loop && shown.selected === 'h1.1' && await tab() === 'changes-tab' && await time() === '00:20.00' &&
        (await page.locator('#play').getAttribute('aria-label')).startsWith('播放'), shown);

    // What the other layers found counts too, under its own name: a strip over the whole film does not mean a note was followed.
    const refresh = () => page.evaluate(() => dispatchEvent(new Event('focus')));
    const silent = id => page.locator(`.prev-row[data-note="${id}"] .cmp-silent`);
    const unasked = () => page.locator('.cmp-head .out').innerText();
    const check = (status, window, changed = false) => ({ status, window, hunks: [], changed });
    const strip = { id: 'band-h1', b: [4, 6], a: [4, 6], kinds: ['picture'], targets: { shots: [], voice: [], chapter: '' }, notes: ['strip'], inScope: true, details: [] };
    previous = { round: 1, notes: [answered('n1', 28), answered('strip', 5), answered('still', 15), answered('new', 40)] };
    answers = { ...diff, checks: { ...diff.checks, strip: check('done', [4, 6]), still: check('done', [14, 16]), new: check('done', [40, 45], true) },
        layers: { band: { hunks: [strip], checks: { n1: check('done', [21, 24]), strip: check('done', [4, 6], true), still: check('done', [14, 16]), new: check('done', [40, 45]) } } } };
    await openPage();
    await page.locator('#prev-round summary').click();
    ok('a change only another layer found is not reported as no change', !await silent('strip').count() && await offered('strip').innerText() === '只有这些不同：常驻画面');
    ok('no change in any layer still is', await silent('still').innerText() === '没看到变化');
    await offered('strip').click();
    ok('its button opens that layer at the change', (await state()).selected === 'band-h1' && await tab() === 'changes-tab' && await time() === '00:04.00' && !(await state()).loop, await state());
    await page.click('#notes-tab');
    ok('the open layer does not decide what the answers say', await offered('n1').innerText() === '看前后' && await silent('still').count() === 1 && await offered('strip').count() === 1);
    await offered('new').click();
    ok('and a main change opens the main layer again', (await state()).selected === 'h1.3', await state());

    // The agent takes an answer back while the page is open.
    await page.click('.cmp-layers [data-layer=band]');
    previous = { round: 1, notes: previous.notes.map(n => n.id === 'still' || n.id === 'new' ? { ...n, resolution: { ...n.resolution, status: 'declined', reply: '不改' } } : n) };
    answers = { ...answers, checks: { ...answers.checks, still: check('declined', [14, 16]), new: check('declined', [40, 45], true) } };
    await page.route('**/__vk/diff?**', route => route.abort(), { times: 1 });
    await refresh();
    await page.waitForFunction(() => document.querySelector('.prev-row[data-note=still] .res-declined'));
    ok('a lost request leaves the comparison open', (await state()).on && await page.locator('#cmp-row').isVisible());
    await silent('still').waitFor({ state: 'detached' });
    await offered('n1').waitFor({ state: 'attached' });
    ok('a declined answer drops what was said about it', !await offered('new').count() && !await silent('still').count());
    ok('the rest stays as it was', (await state()).on && (await state()).changes.join() === 'band-h1', await state());
    await page.click('#changes-tab');
    await page.click('.cmp-layers [data-layer=local]');
    ok('and its change is no longer counted as asked for', (await unasked()).startsWith('2 处'), await unasked());

    now = { seconds: 50, names: [{ id: 'c9', label: '后来的章', start: 0, end: 50 }] };
    previous = undefined; answers = diff;
    await openPage();
    await page.waitForFunction(() => document.querySelector('.cmp-head .err'));
    const pane = await page.locator('#cmp-pane').textContent();
    ok('a film changed since then does not lend its names to the older comparison', pane.includes('新的一章') && !/后来的章|s3|第 5 句/.test(pane) &&
        await page.locator('#cmp-pane h2').textContent() === '0:20 之前没有改动，后面新增 1 章', pane);

    now = { spoken: false, wait: 1500 };
    await page.goto(url);
    await page.waitForFunction(() => window.__vkCompare?.state().status === 'ready' && document.querySelectorAll('.cmp-item').length === 3);
    await page.waitForFunction(() => document.querySelector('#lane-labels')?.textContent.includes('镜头'));
    ok('a film slower than its comparison is not taken for a changed one', !await page.locator('.cmp-head .err').count());
    ok('and its shots are named although nothing is spoken in it', (await page.locator('.cmp-item .s').allTextContents()).includes('s3'), await page.locator('.cmp-item .s').allTextContents());
    ok('no page errors', !errors.length, errors);
    console.log(passed + ' passed');
} finally {
    await browser?.close();
    server.close(); server.closeAllConnections();
}
