// The notes rail in a browser: editing in place, other tabs and older servers, drafts, proposals, moments, stepping, scrolling.
// A small server stands in for the plugin, so every kind of dev server can be tried without a real project.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url)), kit = path.resolve(here, '..');
const nm = fs.realpathSync(path.join(here, 'fixture/node_modules'));
(await import('../scripts/lib/env.mjs')).useBrowsers();
const { applyNotes } = await import('../scripts/lib/review-notes.mjs');
const { errorBody } = await import('../scripts/lib/errors.mjs');
const { notesWithStatus, resolveNote } = await import('../scripts/lib/review-status.mjs');
const { rounds, startRound } = await import('../scripts/lib/review-rounds.mjs');
const { chromium } = createRequire(path.join(nm, 'package.json'))('playwright-core');

const cut = 'comp=ui', film = `<!doctype html><title>意见测试片</title><body style="margin:0;background:#123"><div id="f"></div><script>
  window.__director = { ready: true, fps: 30, totalFrames: 6000, width: 1920, height: 1080, cuts: [0, 60, 120], setFrame: async f => { document.getElementById('f').textContent = f; } };
</script></body>`;
// The same film with a timeline of its own, for whatever depends on the clip under a time.
const tracks = [{ id: 'shots', label: '镜头', kind: 'shot', clips: [{ id: 's1', label: '开场', start: 0, end: 20 }, { id: 's2', label: '月亮', start: 20, end: 200 }] },
    { id: 'voice', label: '配音', kind: 'voice', clips: [{ id: 'v1', text: '第一句', start: 1, end: 5 }, { id: 'v2', text: '第二句', start: 20, end: 24 }] },
    { id: 'subs', label: '字幕', kind: 'text', clips: [{ id: 'c1', label: '第一行', start: 2, end: 8 }, { id: 'c2', label: '第二行', start: 21, end: 26 }] }];
const filmWithTracks = film.replace('</script>', `window.__reviewDetails = { title: '意见测试片', clock: 'film', tracks: ${JSON.stringify(tracks)} };</script>`);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
const dirs = [], servers = [];
/**
 * `kind`: current plugin, one from before editing (no `update`), the first one, which stored whole snapshots, or none.
 * `at.refuse(change)` returns [status, body] for a request that should fail; `change` is null for a read.
 * `at.hold()` keeps changes waiting until the function it returns is called. `at.after(change)` runs between storing one
 * and answering it; the answer is lost when that returns false.
 */
async function serve(kind, { axis = true, prev = [], timeline = false } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-notes-ui-')); dirs.push(root);
    const at = { kind, root, snapshot: [], posts: [], gate: null, refuse: () => null, after: () => {} };
    at.hold = () => { let open; at.gate = new Promise(r => { open = r; }); return () => { at.gate = null; open(); }; };
    startRound(root, cut, null, true);
    if (prev.length) applyNotes(root, { page: cut, round: 1, action: 'append', notes: prev });
    startRound(root, cut, null, true);
    at.add = (notes, role) => applyNotes(root, { page: cut, round: 2, action: 'append', role, notes });
    at.notes = (round = 2) => kind === 'snapshot' ? at.snapshot : notesWithStatus(root, cut, round);
    const server = http.createServer(async (q, s) => {
        const url = new URL(q.url, 'http://localhost'), send = (code, body) => { s.writeHead(code, { 'content-type': 'application/json' }); s.end(JSON.stringify(body)); };
        s.setHeader('connection', 'close');   // on a connection used before, the browser would quietly repeat a change whose answer is lost
        if (kind === 'none' && url.pathname.startsWith('/__vk/')) { s.writeHead(404); return s.end(); }
        if (url.pathname === '/__vk/notes' && q.method === 'GET') {
            const down = at.refuse(null); if (down) return send(...down);
            if (kind === 'snapshot') return send(200, { current: 0, selected: 0, history: [], notes: at.snapshot });
            const history = rounds(root, cut), current = history.at(-1).id, selected = Number(url.searchParams.get('round') ?? current);
            return send(200, { schema: 2, current, selected, history, notes: notesWithStatus(root, cut, selected), ...(selected === current && { previous: { round: current - 1, notes: notesWithStatus(root, cut, current - 1) } }) });
        }
        if (url.pathname === '/__vk/notes') {
            let body = ''; for await (const chunk of q) body += chunk;
            const change = JSON.parse(body); at.posts.push(change);
            await at.gate;
            const refused = at.refuse(change); if (refused) return send(...refused);
            if (kind === 'snapshot') { at.snapshot = change.notes; return send(200, {}); }
            if (kind === 'before-editing' && change.action === 'update') return send(409, { error: 'Refresh to save notes individually' });
            if (change.action === 'new') { startRound(root, cut, null, true); return send(200, { current: rounds(root, cut).at(-1).id }); }
            try { const reply = applyNotes(root, change); return await at.after(change) === false ? q.socket.destroy() : send(200, kind === 'before-editing' ? { changed: reply.changed } : reply); } catch (e) { return send(e.status || 400, kind === 'before-editing' ? { error: e.message } : errorBody(e)); }
        }
        if (url.pathname === '/__vk/diff' && at.diff) return send(200, { status: 'ready', pair: { round: 1 }, diff: at.diff });
        if (url.pathname === '/') { s.setHeader('content-type', 'text/html'); return s.end(timeline ? filmWithTracks : film); }
        const file = path.join(kit, 'templates', path.basename(url.pathname));
        if (url.pathname.startsWith('/__vk/') || (!axis && url.pathname.endsWith('axis.js')) || !fs.existsSync(file)) { s.writeHead(404); return s.end(); }
        s.setHeader('content-type', mime[path.extname(file)] || 'application/octet-stream'); fs.createReadStream(file).pipe(s);
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r)); servers.push(server);
    at.url = `http://127.0.0.1:${server.address().port}/vk-review.html?page=comp%3Dui&fps=30`;
    return at;
}

let passed = 0, browser;
const ok = (name, cond, detail) => { assert.ok(cond, name + (detail === undefined ? '' : ': ' + JSON.stringify(detail))); passed++; console.log('ok  ' + name); };
const errors = [];
async function open(at, query = '&t=0') {
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(8000); page.on('pageerror', e => errors.push(e.message));
    await page.goto(at.url + query);
    await page.waitForFunction(() => document.querySelector('#loading').hidden);
    return page;
}
const note = (page, text) => page.locator('.note').filter({ hasText: text });
const clock = page => page.textContent('#time-cur');
const until = (page, t) => page.waitForFunction(t => document.querySelector('#time-cur').textContent === t, t);
const text = page => page.locator('.edit-note');
/** What the timeline sends for 改文字 and 改到播放头. False when the page turned it down. */
const propose = (page, detail) => page.evaluate(d => dispatchEvent(new CustomEvent('vk-note-edit', { detail: d, cancelable: true })), detail);
const line = (id, start, label) => ({ track: 'voice', kind: 'voice', kindLabel: '配音', id, ref: 'voice/' + id, role: 'voice', label, start, end: start + 4 });
const rewrite = (clip, to) => ({ edit: { type: 'text', track: 'voice', id: clip.id, from: clip.label, to }, target: clip, text: `配音改为「${to}」` });
/** How much of the note is cut off by the list, in px. */
const cutOff = async locator => locator.evaluate(el => { const a = el.getBoundingClientRect(), b = document.querySelector('#notes').getBoundingClientRect(); return Math.max(0, b.top - a.top) + Math.max(0, a.bottom - b.bottom); });
const settle = page => page.evaluate(async () => { const pane = document.querySelector('#notes'); let last; do { last = pane.scrollTop; await new Promise(r => setTimeout(r, 120)); } while (pane.scrollTop !== last); });
try {
    browser = await chromium.launch();
    const mine = [{ id: 'mine-1', t: 6, text: '第一条' }, { id: 'mine-2', t: 60, to: 64, text: '第二条', ctx: { shot: { id: 's0_05' } } }, { id: 'mine-3', t: 120, text: '第三条' }];

    /* ---------- one reviewer ---------- */
    {
        const at = await serve('current'); at.add(mine);
        const page = await open(at, '&t=60'); await note(page, '第二条').waitFor();
        ok('one reviewer: no filter and no reviewer names', await page.locator('#notes-filter').isHidden() && !(await page.locator('.note .role').first().isVisible()));
        ok('edit and delete are visible without hovering', await note(page, '第三条').locator('.edit').isVisible() && await note(page, '第三条').locator('.x').isVisible());
        ok('the card names time, stretch and shot', /1:00–1:04/.test(await note(page, '第二条').locator('.t').innerText()) && (await note(page, '第二条').locator('.about').innerText()) === 's0_05');

        await note(page, '第二条').locator('.m').dblclick();
        ok('double-clicking the text edits it', await text(page).inputValue() === '第二条');
        await page.keyboard.press('Shift+Enter'); await page.keyboard.type('补一行');
        await text(page).evaluate(e => e.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })));
        ok('Shift+Enter adds a line and the Enter of an input method does not save', await text(page).inputValue() === '第二条\n补一行');

        // What arrives while typing must not take the caret, the selection or the scroll position.
        await text(page).evaluate(e => { e.value += '\n很长'.repeat(20); e.setSelectionRange(3, 5); e.scrollTop = 40; window.held = e; });
        at.add([{ id: 'agent-1', t: 61, text: '到得正好' }, { id: 'agent-2', t: 5, text: '更早的一条' }], 'Codex GPT-6');
        await note(page, '到得正好').waitFor();
        ok('new notes keep the editor, its caret and its scroll position', await page.evaluate(() => { const e = window.held; return document.activeElement === e && e.isConnected && e.selectionStart === 3 && e.selectionEnd === 5 && e.scrollTop === 40; }));
        ok('and the reviewers are now told apart', await page.locator('#notes-filter').isVisible());
        await text(page).fill('第二条\n补一行');
        await page.keyboard.press('Enter');
        await note(page, '补一行').locator('.was').waitFor();
        let saved = at.notes().find(n => n.id === 'mine-2');
        ok('Enter saves; the note keeps its place and says 已编辑', saved.text === '第二条\n补一行' && saved.to === 64 && !!saved.edited && await text(page).count() === 0);

        // Moving a note to the playhead.
        await note(page, '补一行').locator('.edit').click();
        ok('at its own time there is nothing to move', await page.locator('.edit-move').isDisabled());
        await page.locator('#track').click({ position: { x: (await page.locator('#track').evaluate(e => e.clientWidth)) * .4, y: 13 } });
        const now = await clock(page);
        await page.locator('.edit-move').click();
        ok('the caret returns to the text', await page.evaluate(() => document.activeElement.classList.contains('edit-note')));
        await page.keyboard.press('Enter'); await text(page).waitFor({ state: 'detached' });
        saved = at.notes().find(n => n.id === 'mine-2');
        ok('时间改到 moves the note to the playhead and keeps the length of its stretch', Math.abs(saved.t - (Number(now.split(':')[0]) * 60 + Number(now.split(':')[1]))) < .011 && Math.abs(saved.to - saved.t - 4) < .01, saved);

        await note(page, '第三条').locator('.edit').click(); await page.keyboard.type('还没想好'); await page.keyboard.press('Escape');
        ok('Esc goes back to the picture and keeps what was written', await text(page).inputValue() === '第三条还没想好' && await page.evaluate(() => document.activeElement === document.body));
        await page.locator('.edit-cancel').click();
        ok('取消 puts the note back', await note(page, '第三条').locator('.m').innerText() === '第三条' && at.notes().find(n => n.id === 'mine-3').text === '第三条');
        await note(page, '第三条').locator('.edit').click(); await page.keyboard.press('Escape');
        ok('Esc closes an edit with nothing in it', await text(page).count() === 0);

        // Another tab.
        await note(page, '第三条').locator('.edit').click(); await page.keyboard.type('，我的写法');
        await note(page, '第一条').locator('.edit').click();
        ok('a half-written edit is not dropped for another note', await text(page).inputValue() === '第三条，我的写法' && /先保存或取消/.test(await page.textContent('.edit-says')));
        applyNotes(at.root, { page: cut, round: 2, action: 'update', id: 'mine-3', seen: '', note: { id: 'mine-3', t: 120, text: '别处的写法' } });
        await page.waitForFunction(() => document.querySelector('.edit-says').textContent.includes('别处的写法'));
        ok('a change elsewhere is shown and the text being written stays', await text(page).inputValue() === '第三条，我的写法');
        await text(page).press('End'); await page.keyboard.type('二');
        ok('typing on does not take the message away', /别处的写法/.test(await page.textContent('.edit-says')));
        await page.keyboard.press('Backspace'); await page.locator('.edit-save').click(); await text(page).waitFor({ state: 'detached' });
        ok('saving then replaces it', at.notes().find(n => n.id === 'mine-3').text === '第三条，我的写法');

        await note(page, '第一条').locator('.edit').click(); await page.keyboard.type('还在写');
        applyNotes(at.root, { page: cut, round: 2, action: 'delete', id: 'mine-1' });
        await page.waitForFunction(() => document.querySelector('.edit-says').textContent.includes('删除'));
        ok('a note deleted elsewhere keeps its editor', await text(page).inputValue() === '第一条还在写');
        await page.keyboard.press('Enter'); await text(page).waitFor({ state: 'detached' });
        ok('and saving writes it again', at.notes().some(n => n.text === '第一条还在写' && n.t === 6));

        // The write another tab made in the same instant is only known from the server's answer.
        await note(page, '第一条还在写').locator('.edit').click(); await page.keyboard.type('。');
        const target = at.notes().find(n => n.text === '第一条还在写');
        applyNotes(at.root, { page: cut, round: 2, action: 'update', id: target.id, seen: '', note: { ...target, text: '抢先一步', at: undefined, page: undefined, round: undefined } });
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('.edit-says')?.textContent.includes('抢先一步'));
        ok('a refused save keeps the text and shows the other version', await text(page).inputValue() === '第一条还在写。' && at.notes().find(n => n.id === target.id).text === '抢先一步');
        startRound(at.root, cut, null, true);
        await page.waitForFunction(() => document.querySelector('.edit-says').textContent.includes('已经结束'));
        ok('when the round ends the text can still be copied', await text(page).inputValue() === '第一条还在写。');
        await page.close();
    }

    /* ---------- several reviewers ---------- */
    {
        const at = await serve('current'); at.add(mine);
        at.add([{ id: 'codex-1', t: 7.5, text: '开头太平' }, { id: 'codex-2', t: 100, text: '措辞' }], 'Codex GPT-6');
        at.add([{ id: 'gem-1', t: 62, text: '字幕串行' }], 'Gemini 4 Neon');
        resolveNote(at.root, cut, 'codex-1', { status: 'done', reply: '改好了' });
        const page = await open(at); await note(page, '开头太平').waitFor();
        const filters = page.locator('#notes-filter button');
        ok('the filter counts notes and shared moments', (await filters.allInnerTexts()).join() === '全部 6,多方都提到 2');
        ok('notes about one moment share a card', await page.locator('.moment').count() === 4 && /2 方提到，共 2 条/.test(await page.locator('.moment').first().innerText()));
        ok('agents’ notes can be deleted, not edited', await note(page, '开头太平').locator('.edit').count() === 0 && await note(page, '开头太平').locator('.x').isVisible());
        ok('position starts before the first note', await page.textContent('#note-pos') === '意见 –/6');
        await page.keyboard.press('.'); await until(page, '00:06.00');
        await page.keyboard.press('.'); await until(page, '00:07.50');
        ok('. goes to the next note', await page.textContent('#note-pos') === '意见 2/6');
        await page.keyboard.press(','); await until(page, '00:06.00');
        await filters.nth(1).click();
        ok('多方都提到 keeps only shared moments', await page.locator('.moment').count() === 2 && await page.textContent('#note-pos') === '意见 1/2');
        await page.click('#note-next'); await until(page, '01:00.00');
        await page.keyboard.press('.');
        ok('stepping follows the filter and stops at its end', await clock(page) === '01:00.00' && await page.getAttribute('#note-next', 'aria-disabled') === 'true');
        await page.keyboard.press('Shift+ArrowRight'); await until(page, '01:01.00');
        const gemini = page.locator('#axis-people .axis-name').filter({ hasText: 'Gemini' });
        await gemini.click();
        ok('hiding a reviewer updates the list and both counts', (await filters.allInnerTexts()).join() === '全部 5,多方都提到 1' && await note(page, '字幕串行').count() === 0);
        await gemini.click();
        ok('and showing them again brings the notes back', await note(page, '字幕串行').count() === 1);
        // A note from outside the filter is opened from the axis: it has to be visible.
        await page.locator('#axis-people .axis-row.me .axis-mark').last().focus(); await page.keyboard.press('Enter');
        ok('opening a filtered note shows it', await page.locator('.moment.cur').isVisible() && await page.getAttribute('[data-filter=all]', 'aria-pressed') === 'true');
        await page.close();

        const blind = await open(at, '&view=film&round=2&t=6');
        await blind.waitForTimeout(400);
        ok('an independent viewer sees nobody’s notes', await blind.locator('.note, .axis-mark, .axis-row').count() === 0 && await blind.locator('#side').isHidden() && await blind.locator('#note-nav').isHidden() && !(await blind.content()).includes('开头太平'));
        await blind.locator('#track').click({ position: { x: 5, y: 13 } });
        ok('and can use the bar', await clock(blind) !== '00:06.00');
        await blind.close();
    }

    /* ---------- composer ---------- */
    {
        const at = await serve('current', { prev: [{ id: 'prev-1', t: 2, text: '标题太小' }] });
        const page = await open(at, '&t=10'); await page.waitForSelector('#side-tabs'); await page.locator('#prev-round').waitFor();
        const pick = detail => page.evaluate(d => dispatchEvent(new CustomEvent('vk-clip-picked', { detail: d })), detail);
        const clip = { track: 'voice', kind: 'voice', kindLabel: '配音', id: 'v2', ref: 'voice/v2', role: 'voice', label: '观察读数', source: 'vo/v2.wav', start: 9, end: 12 }, tag = page.locator('#note-at .tag');
        await pick(clip);
        ok('a clicked clip is offered as what the note is about', await tag.innerText() === '配音：观察读数');
        await page.keyboard.press('Shift+ArrowRight'); await until(page, '00:11.00');
        ok('it stays while the playhead is inside, and the time chip follows', await tag.count() === 1 && await page.textContent('#note-at .at') === '00:11.00');
        await page.keyboard.press('Shift+ArrowRight'); await until(page, '00:12.00');
        ok('it leaves with the playhead', await tag.count() === 0);
        await page.keyboard.press('Shift+ArrowLeft'); await until(page, '00:11.00'); await pick(clip);
        await tag.locator('button').click();
        ok('it can be removed', await tag.count() === 0);
        await pick(clip); await page.click('#text'); await page.keyboard.type('这句太快');
        await page.locator('#track').click({ position: { x: 300, y: 13 } });
        await pick({ ...clip, id: 'v9', ref: 'voice/v9', label: '别的句子', start: 0, end: 200 });
        ok('once writing has begun neither the playhead nor another clip changes it', await tag.innerText() === '配音：观察读数' && await page.textContent('#note-at .at') === '00:11.00' && await page.inputValue('#text') === '这句太快');
        await page.click('#text'); await page.keyboard.press('Enter'); await note(page, '这句太快').waitFor();
        const saved = at.notes()[0];
        ok('the note carries the clip and no end time', saved.t === 11 && saved.to === undefined && saved.ctx.target.ref === 'voice/v2', saved);

        await page.click('#prev-round summary'); await page.click('.unfixed'); await until(page, '00:02.00');
        ok('没改好 jumps there and starts the note', await page.inputValue('#text') === '第 1 轮 0:02 那条没改好：' && await page.evaluate(() => document.activeElement.id === 'text'));
        await page.keyboard.type('还是小'); await page.keyboard.press('Shift+ArrowLeft');
        await page.fill('#text', '别的草稿'); await page.click('.unfixed');
        ok('it never overwrites a draft', await page.inputValue('#text') === '别的草稿' && /先记下或清空/.test(await page.textContent('#copied')));
        for (const id of ['inspect-tab', 'notes-tab']) { await page.click('#' + id); ok('the composer is there in ' + id, await page.locator('#text').isVisible() && await page.inputValue('#text') === '别的草稿'); }

        // Everything the pointer can reach on the axis, except its buttons, moves the playhead.
        await page.locator('#axis').click({ position: { x: 104 + 200, y: 4 } });
        const first = await clock(page), box = await page.locator('#track').boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + 10); await page.mouse.down(); await page.mouse.move(box.x + box.width, box.y + 60); await page.mouse.up();
        ok('clicking beside the bar and dragging past it both seek', first !== '00:02.00' && await clock(page) === '03:19.97', [first, await clock(page)]);
        await page.locator('#track').focus(); await page.keyboard.press('Home');
        ok('Home goes to the start, and the slider reports it', await page.getAttribute('#track', 'aria-valuenow') === '0.00');
        const frames = await page.evaluate(async () => { let n = 0; const raf = window.requestAnimationFrame; window.requestAnimationFrame = f => { n++; return raf(f); }; await new Promise(r => setTimeout(r, 600)); return n; });
        ok('nothing keeps drawing while paused', frames < 6, frames);
        await page.keyboard.press('?');
        ok('? opens the shortcuts directly', await page.locator('#shortcuts').isVisible() && await page.locator('#more-menu').isHidden());
        await page.close();
    }

    /* ---------- older servers, no server ---------- */
    for (const [kind, name] of [['before-editing', 'a server without the update action'], ['snapshot', 'the snapshot server']]) {
        const at = await serve(kind, { axis: false });
        at.diff = kind === 'before-editing' && { align: [{ kind: 'same', a: [0, 100], b: [0, 100] }, { kind: 'added', a: null, b: [100, 200] }], durations: { a: 100, b: 200 }, checks: {}, notes: {}, layers: {}, files: { changed: [], added: [], removed: [] }, errors: [], a: { url: '/', audioUrl: null }, b: { url: '/', audioUrl: null },
            hunks: [{ id: 'h1', b: [100, 200], a: [100, 100], kinds: ['shots'], targets: { shots: [], voice: [], chapter: '' }, notes: [], details: [{ kind: 'shots', what: '新增的一段', track: 'shots', b: [100, 200], ids: ['s2'] }] }] };
        if (kind === 'snapshot') at.snapshot = [{ t: 6, text: '第一条', at: '2026-01-01T00:00:00.000Z', page: cut }]; else at.add([{ id: 'mine-1', t: 6, text: '第一条' }]);
        const page = await open(at); await note(page, '第一条').locator('.edit').click();
        await page.keyboard.type('改过'); await page.keyboard.press('Enter'); await note(page, '第一条改过').locator('.was').waitFor();
        ok(name + ' stores one edited note', at.notes().length === 1 && at.notes()[0].text === '第一条改过' && at.notes()[0].t === 6, at.notes());
        ok('without the axis module the bar works and says what to do', /重启预览服务/.test(await page.textContent('#axis-off')));
        const [bar, lanes] = await Promise.all(['#track', '#assembly-canvas'].map(s => page.locator(s).boundingBox()));
        ok('the bar still lines up with the timeline', Math.abs(bar.x - lanes.x) < 1 && Math.abs(bar.width - lanes.width) < 1, [bar, lanes]);
        await page.locator('#track-marks .dot').click();
        ok('and keeps a mark for the note that goes to it', await clock(page) === '00:06.00' && await page.locator('.note.cur').count() === 1);
        await page.locator('#track').click({ position: { x: 300, y: 13 } });
        ok('and still seeks', !['00:00.00', '00:06.00'].includes(await clock(page)));
        if (at.diff) {
            await page.locator('#track-marks .change').first().click(); await page.waitForFunction(() => document.querySelector('#time-cur').textContent.startsWith('01:40'));
            ok('a change is marked there too, and opens', await page.locator('#cmp-pane').isVisible());
        }
        await page.close();
    }
    {
        const at = await serve('current'), key = 'vk-review:/vk-review.html?comp=ui:round:2';
        const page = await open(at); await page.waitForSelector('#side-tabs');
        await page.evaluate(k => localStorage.setItem(k, JSON.stringify([{ id: 'local-1', t: 3, text: '只在浏览器' }])), key);
        await note(page, '只在浏览器').locator('.edit').click(); await page.keyboard.type('里'); await page.keyboard.press('Enter');
        await note(page, '只在浏览器里').locator('.was').waitFor();
        ok('a note that never reached the project is edited where it is', at.posts.length === 0 && (await page.evaluate(k => JSON.parse(localStorage.getItem(k))[0].text, key)) === '只在浏览器里');
        await page.click('#recover'); await page.waitForFunction(() => document.querySelector('#recover').hidden);
        ok('and can still be synced', at.notes()[0]?.text === '只在浏览器里');
        await page.close();
    }

    /* ---------- a half-written note ---------- */
    {
        const at = await serve('current', { timeline: true });
        const page = await open(at, '&round=2&t=21'); await page.waitForSelector('#side-tabs'); await page.waitForFunction(() => document.querySelector('#lane-labels')?.textContent.includes('配音'));
        const pick = detail => page.evaluate(d => dispatchEvent(new CustomEvent('vk-clip-picked', { detail: d })), detail), tag = page.locator('#note-at .tag');
        await pick(line('v2', 20, '第二句')); await page.click('#text'); await page.keyboard.type('写到一半');
        startRound(at.root, cut, null, true);
        await page.waitForFunction(() => document.querySelector('#save').textContent === '记到第 3 轮');
        await page.keyboard.type(' a，接着写');
        ok('a round opened meanwhile leaves the composer and its focus alone', await page.inputValue('#text') === '写到一半 a，接着写' && await page.locator('#text').isVisible() && /会记到第 3 轮/.test(await page.textContent('#round-banner')) && await clock(page) === '00:21.00');
        await page.reload(); await page.waitForFunction(() => document.querySelector('#text').value);
        ok('it is still there after a reload', await page.inputValue('#text') === '写到一半 a，接着写' && await page.textContent('#save') === '记到第 3 轮');
        await page.waitForFunction(() => document.querySelector('#lane-labels')?.textContent.includes('配音'));
        await page.click('#text'); await page.keyboard.press('Enter'); await page.waitForFunction(() => document.querySelector('#composer').hidden);
        ok('the note goes to the new round, with its time and its clip', at.notes(2).length === 0 && at.notes(3)[0]?.text === '写到一半 a，接着写' && at.notes(3)[0].t === 21 && at.notes(3)[0].ctx.target.ref === 'voice/v2', at.notes(3));

        // New wording typed on the clip itself, not handed in when the round ends.
        const wording = await open(at, '&round=3&t=21'); await wording.waitForFunction(() => document.querySelector('#lane-labels')?.textContent.includes('配音'));
        await wording.click('#record-tab'); await wording.locator('#script-list .sl', { hasText: '第二句' }).click(); await wording.click('#inspect-tab');
        await wording.getByRole('button', { name: '改文字', exact: true }).click(); await wording.locator('.edit-box textarea').fill('新的第二句');
        await wording.click('#round-chip'); await wording.click('#round-new');
        ok('a new round waits for wording that was not handed in', await wording.locator('#round-confirm').isHidden() && /先保存或取消/.test(await wording.textContent('#copied')));
        const other = await serve('current', { timeline: true }), late = await open(other, '&round=2&t=21'); await late.waitForFunction(() => document.querySelector('#lane-labels')?.textContent.includes('配音'));
        await late.click('#record-tab'); await late.locator('#script-list .sl', { hasText: '第二句' }).click(); await late.click('#inspect-tab');
        await late.getByRole('button', { name: '改文字', exact: true }).click(); await late.locator('.edit-box textarea').fill('新的第二句');
        startRound(other.root, cut, null, true); await late.waitForFunction(() => document.querySelector('#save').textContent === '记到第 3 轮');
        await late.getByRole('button', { name: '提交改动', exact: true }).click(); await late.waitForFunction(() => document.querySelector('#text').value.includes('新的第二句')); await late.click('#save');
        for (let i = 0; i < 40 && !other.notes(3).length; i++) await late.waitForTimeout(50);
        ok('and can still be handed in, to the round that is open now', other.notes(3)[0]?.edit?.to === '新的第二句', other.notes(3));
        await late.close(); await wording.close();

        // Looking something up in the round before, and back.
        await page.click('#round-back'); await page.waitForURL(/round=3/); await page.waitForFunction(() => document.querySelector('#lane-labels')?.textContent.includes('配音'));
        await pick(line('v9', 20, '已经剪掉的句子')); await page.click('#text'); await page.keyboard.type('先去看看上一轮');
        const visit = async id => { await page.click('#round-chip'); await page.click(`#round-list [data-round="${id}"]`); await page.waitForURL(new RegExp('round=' + id)); await page.waitForFunction(id => document.querySelector('#round-label').textContent.includes(`第 ${id} 轮`), id); };
        await visit(2);
        ok('a round chosen from the menu is read-only', await page.locator('#composer').isHidden());
        await visit(3); await page.waitForFunction(() => document.querySelector('#text').value);
        ok('coming back finds the note where it was left', await page.inputValue('#text') === '先去看看上一轮' && await page.textContent('#note-at .at') === '00:21.00' && await tag.innerText() === '配音：已经剪掉的句子');
        startRound(at.root, cut, null, true); await page.waitForFunction(() => document.querySelector('#save').textContent === '记到第 4 轮');
        await page.click('#round-back'); await page.waitForURL(/round=4/); await page.waitForFunction(() => document.querySelector('#text').value && document.querySelector('#lane-labels')?.textContent.includes('配音'));
        await page.click('#save'); await page.waitForFunction(() => !document.querySelector('#text').value);
        ok('a clip the new round no longer has is left out', at.notes(4)[0]?.text === '先去看看上一轮' && !at.notes(4)[0].ctx.target, at.notes(4));
        await page.reload(); await page.waitForSelector('#side-tabs'); await note(page, '先去看看上一轮').waitFor();
        ok('a saved note does not come back as a draft', await page.inputValue('#text') === '');

        // The words of an edit are not carried over, so leaving has to be confirmed.
        const asked = []; page.on('dialog', d => { asked.push(d.type()); d.dismiss(); });
        await note(page, '先去看看上一轮').locator('.edit').click(); await page.keyboard.type('，改一半');
        await page.click('#round-chip'); await page.click('#round-list [data-round="3"]'); await page.waitForTimeout(300);
        ok('leaving with an unsaved edit asks first', asked.join() === 'beforeunload' && await text(page).inputValue() === '先去看看上一轮，改一半', asked);
        await page.click('#round-chip').catch(() => {}); if (await page.locator('#round-menu').isHidden()) await page.click('#round-chip');
        await page.click('#round-new');
        ok('and a new round waits for it', await page.locator('#round-confirm').isHidden() && /先保存或取消/.test(await page.textContent('.edit-says')) && rounds(at.root, cut).length === 4);
        await page.close();
    }

    /* ---------- proposals ---------- */
    {
        const at = await serve('current'), a = line('v1', 1, '第一句'), b = line('v2', 20, '第二句'), c = line('v3', 40, '第三句'), tag = '#note-at .tag >> nth=0';
        const page = await open(at); await page.waitForSelector('#side-tabs');
        await propose(page, rewrite(a, '甲')); await propose(page, rewrite(a, '甲二'));
        ok('proposing the same change again corrects it', at.notes().length === 0 && await page.inputValue('#text') === '配音改为「甲二」' && /「第一句」 → 「甲二」/.test(await page.innerText(tag)));
        const took = await propose(page, rewrite(b, '乙')); await page.waitForFunction(() => document.querySelector('#text').value.includes('乙'));
        const first = at.notes()[0];
        ok('an untouched proposal is saved before the next takes its place', took && at.notes().length === 1 && first.text === '配音改为「甲二」' && first.edit.to === '甲二' && first.ctx.target.id === 'v1' && first.t === 1, at.notes());
        await page.locator('#text').press('End'); await page.keyboard.type('，慢一点');
        ok('one the reviewer has touched is not', !await propose(page, rewrite(c, '丙')) && await page.inputValue('#text') === '配音改为「乙」，慢一点' && /先记下或清空/.test(await page.textContent('#copied')) && at.notes().length === 1);
        await page.fill('#text', '配音改为「乙二」，慢一点');
        ok('new wording typed into the note changes the proposal', /→ 「乙二」/.test(await page.innerText(tag)));
        await page.locator('#text').press('Enter'); await page.waitForFunction(() => !document.querySelector('#text').value);
        const second = at.notes().find(n => n.t === 20);
        ok('and is saved with it', second.edit.to === '乙二' && second.edit.from === '第二句' && second.text === '配音改为「乙二」，慢一点', second);

        await page.fill('#text', '自己写的意见');
        ok('a proposal does not take over a note being written', !await propose(page, rewrite(a, '丁')) && await page.inputValue('#text') === '自己写的意见' && await page.locator('#note-at .tag').count() === 0);
        await page.fill('#text', ''); await page.keyboard.press('Escape');

        // The first cannot be saved: neither is lost.
        await propose(page, rewrite(a, '戊')); at.refuse = change => change && [500, { error: '磁盘已满' }];
        await propose(page, rewrite(c, '丙')); await page.waitForFunction(() => document.querySelector('#copied').textContent.includes('磁盘已满'));
        ok('when saving the first fails it stays', await page.inputValue('#text') === '配音改为「戊」' && /接着放进/.test(await page.textContent('#copied')));
        at.refuse = () => null; await page.reload(); await page.waitForFunction(() => document.querySelector('#text').value.includes('戊'));
        await page.click('#save'); await page.waitForFunction(() => document.querySelector('#text').value.includes('丙'));
        ok('and the next follows once it is saved', at.notes().some(n => n.edit?.to === '戊') && /「丙」/.test(await page.innerText(tag)));
        // 对这个片段记意见 while a proposal is waiting.
        await page.evaluate(d => dispatchEvent(new CustomEvent('vk-note-target', { detail: d })), b); await page.waitForFunction(() => !document.querySelector('#text').value);
        ok('a note about another clip does not inherit the words of a proposal', at.notes().some(n => n.edit?.to === '丙' && n.ctx.target.id === 'v3') && await page.innerText(tag) === '配音：第二句');
        await page.close();
    }
    {
        const at = await serve('current'), target = line('v1', 1, '旧'), timing = { type: 'timing', track: 'shots', id: 's1', start: { from: 30, to: 31.5 } };
        at.add([{ id: 'p-1', t: 1, text: '配音改为「甲」', edit: rewrite(target, '甲').edit, ctx: { target: { track: 'voice', id: 'v1', kind: 'voice' } } },
            { id: 'p-2', t: 31, text: '镜头 s1 的起点改到 00:31.50（+1.50 秒）', edit: timing }, { id: 'p-3', t: 50, text: '这句拗口', edit: rewrite(target, '乙').edit },
            { id: 'p-4', t: 60, text: 'Change Voice to “one”', edit: rewrite(target, 'one').edit }]);
        const page = await open(at); await note(page, '改为「甲」').waitFor();
        const change = async (from, to) => { await note(page, from).locator('.edit').click(); await text(page).fill(to); }, tag = page.locator('.edit-tags .tag'), saved = id => at.notes().find(n => n.id === id);
        const save = async () => { await text(page).press('Enter'); await text(page).waitFor({ state: 'detached' }); };
        await note(page, '改为「甲」').locator('.edit').click();
        ok('the editor shows what is proposed', await tag.innerText() === '提案：改文字：「旧」 → 「甲」' && await page.locator('.edit-move').isHidden());
        await text(page).fill('配音改为「新的「甲」」，语气轻一点'); ok('it follows the wording', /→ 「新的「甲」」/.test(await tag.innerText()));
        await save(); ok('and is saved in step with it', saved('p-1').edit.to === '新的「甲」' && saved('p-1').text === '配音改为「新的「甲」」，语气轻一点', saved('p-1'));
        await change('语气轻一点', '配音改成丙'); ok('one that no longer matches is marked', /对不上/.test(await tag.innerText()) && await page.locator('.edit-move').isVisible());
        await save(); ok('and left out, the clip stays', !saved('p-1').edit && saved('p-1').ctx.target.id === 'v1', saved('p-1'));
        await change('起点改到', '镜头 s1 的起点改到 00:32.00'); ok('so is another time', /对不上/.test(await tag.innerText()));
        await text(page).fill('镜头 s1 的起点改到 00:31.50（+1.50 秒），再切'); await save();
        ok('a remark beside the same time keeps it', saved('p-2').edit?.start.to === 31.5 && /，再切/.test(saved('p-2').text), saved('p-2'));
        await change('这句拗口', '这句很拗口'); ok('words that never named the change leave it alone', /「乙」/.test(await tag.innerText()));
        await tag.locator('button').click(); await save(); ok('it can be taken off', !saved('p-3').edit && saved('p-3').text === '这句很拗口', saved('p-3'));
        await change('Voice to', 'Change Voice to “two”'); await save(); ok('a note written in the other language follows too', saved('p-4').edit.to === 'two', saved('p-4'));
        // Words that name something else, or turn it around, are no longer this proposal. The numbers alone do not say so.
        const gap = '配音 v1 之后的停顿 +0.30 秒', gain = '01:10.00–01:20.00 这一段配乐 −3 dB', end = '镜头 s1 的终点改到 01:30.00（+2.00 秒）';
        at.add([{ id: 'q-1', t: 65, text: gap, edit: { type: 'gap', after: 'v1', delta: .3 } }, { id: 'q-2', t: 70, to: 80, text: gain, edit: { type: 'gain', track: 'music', db: -3 } },
            { id: 'q-3', t: 90, text: end, edit: { type: 'timing', track: 'shots', id: 's1', end: { from: 88, to: 90 } } }]);
        await note(page, gain).waitFor(); const wrong = [];
        for (const [was, now, keeps] of [[gap, gap.replace('v1', 'v2'), false], [gap, '不要改：' + gap, false], [gap, gap.replace('0.30', '0.305'), false], [gap, gap + '，喘口气', true],
            [gain, gain.replace('配乐', '配音'), false], [gain, gain.replace('01:10', '01:11'), false], [gain, gain + '，别太突然', true],
            [end, end.replace('终点', '起点'), false], [end, end.replace('+2.00', '+3.00'), false], [end, end + '。再切', true]]) {
            await note(page, was).locator('.edit').click(); await text(page).fill(now);
            if (/对不上/.test(await tag.innerText()) === keeps) wrong.push(now);
            await page.locator('.edit-cancel').click();
        }
        ok('a proposal stays only behind the words that say what it is about', !wrong.length, wrong);
        await change(gap, gap + '，喘口气'); await save(); ok('with a remark it is saved', saved('q-1').edit?.delta === .3 && /喘口气/.test(saved('q-1').text));

        // Taking it off cannot fall into a save under way.
        await change('Voice to', 'Change Voice to “too”'); const release = at.hold(); await text(page).press('Enter');
        ok('a proposal cannot be taken off during the save', await tag.locator('button').isDisabled());
        await page.keyboard.type('!'); release(); await page.waitForFunction(() => !document.querySelector('#save').disabled);
        await tag.locator('button').click(); await save(); ok('but after it, and then it is gone', !saved('p-4').edit && saved('p-4').text === 'Change Voice to “too”!', saved('p-4'));
        at.add([{ id: 'p-5', t: 62, text: 'Change Voice to “two”', edit: rewrite(target, 'two').edit }]); await note(page, 'to “two”').waitFor();
        await change('to “two”', 'Do not change Voice to “two”'); ok('words put in front may turn it around, so it is dropped', /对不上/.test(await tag.innerText()));
        await text(page).fill('Change Voice to “two” or “three”'); ok('so is a second choice', /对不上/.test(await tag.innerText()));
        await page.close();
    }

    {
        // I / O mark another stretch for a note that already has one.
        const at = await serve('current', { timeline: true }), music = { track: 'music', kind: 'music', kindLabel: '配乐', id: 'm1', ref: 'music/m1', role: 'music', label: '配乐', start: 0, end: 200 }, words = '00:05.00–00:10.00 这一段配乐 −3 dB';
        const page = await open(at, '&t=5'); await page.waitForFunction(() => document.querySelector('#lane-labels')?.textContent.includes('配音'));
        const mark = async () => { await page.keyboard.press('Escape'); await page.keyboard.press('i'); for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight'); await page.keyboard.press('o'); };
        const quieter = () => propose(page, { edit: { type: 'gain', track: 'music', db: -3 }, target: music, text: words, span: [5, 10] }), last = () => at.notes().at(-1);
        const save = async () => { await page.keyboard.press('Enter'); await page.waitForFunction(() => !document.querySelector('#text').value && !document.querySelector('#save').disabled); };
        await quieter(); await page.keyboard.press('Escape'); for (let i = 0; i < 20; i++) await page.keyboard.press('Shift+ArrowRight'); await mark();
        ok('another stretch takes an untouched proposal and its words away', await page.inputValue('#text') === '' && !/提案/.test(await page.innerText('#note-at')) && await page.textContent('#note-at .at') === '00:25.00–00:28.00', await page.innerText('#note-at'));
        await page.keyboard.type('这里太吵'); await save();
        ok('the note is about the new stretch alone', last().t === 25 && last().to === 28 && !last().edit && last().text === '这里太吵', last());
        await quieter(); await page.locator('#text').press('End'); await page.keyboard.type('，再轻点'); await mark();
        ok('words the reviewer has added to stay, without the proposal', await page.inputValue('#text') === words + '，再轻点' && !/提案/.test(await page.innerText('#note-at')));
        await save(); ok('and are saved so', !last().edit && last().t === 28, last());

        await page.keyboard.press('Shift+ArrowLeft'); await page.click('#pick-region'); const box = await page.locator('#box').boundingBox();
        await page.mouse.click(box.x + 20, box.y + 4);
        const region = page.locator('#note-at .tag').filter({ hasText: '画面区域' }); await region.waitFor();
        ok('a box names what is in it', /画面区域：\d+/.test(await region.innerText()), await region.innerText());
        await page.keyboard.type('框里'); await page.keyboard.press('Escape'); await page.keyboard.press('Shift+ArrowRight'); await page.keyboard.press('Shift+ArrowRight'); await mark(); await save();
        ok('for another stretch the box stays and what was in it does not', last().text === '框里' && last().region.w > .3 && !last().region.el && last().to - last().t === 3, last());
        await page.close();
    }

    /* ---------- two tabs, slow and failing saves ---------- */
    {
        const at = await serve('current'); at.add(mine);
        const page = await open(at, '&t=20'), update = (id, change) => { const { page: _p, round: _r, at: _a, ...old } = at.notes().find(n => n.id === id); applyNotes(at.root, { page: cut, round: 2, action: 'update', id, seen: old.edited ?? '', note: { ...old, ...change } }); };
        await note(page, '第一条').locator('.edit').click(); await page.locator('.edit-move').click();
        update('mine-1', { t: 30 });
        await page.waitForFunction(() => document.querySelector('.edit-says').textContent.includes('0:30'));
        ok('a time moved in both tabs is a conflict', await page.locator('.moment.editing .t').innerText() === '0:20' && at.notes().find(n => n.id === 'mine-1').t === 30);
        await page.keyboard.press('Enter'); await text(page).waitFor({ state: 'detached' });
        ok('saving after that keeps this tab’s time', at.notes().find(n => n.id === 'mine-1').t === 20);

        // While a change is being saved nothing else can be changed, but typing goes on.
        const off = async sel => (await page.locator(sel).evaluateAll(els => els.map(e => e.matches(':disabled')))).every(Boolean) && await page.locator(sel).count() > 0;
        const idle = () => page.waitForFunction(() => !document.querySelector('#save').disabled);
        let release = at.hold();
        await note(page, '第二条').locator('.edit').click(); await page.keyboard.type('。'); await page.keyboard.press('Enter');
        ok('while an edit is being saved its buttons are off, and those of the other notes', await off('.edit-acts button') && await off('.note .x') && await off('.note .edit') && await off('#save'));
        await page.keyboard.type('慢'); release(); await idle();
        ok('what is typed meanwhile stays open, and the buttons are back', await text(page).inputValue() === '第二条。慢' && await page.textContent('.edit-says') === '' && await page.locator('.edit-save').isEnabled() && at.notes().find(n => n.id === 'mine-2').text === '第二条。');
        await page.locator('.edit-move').click(); await text(page).press('Enter'); await text(page).waitFor({ state: 'detached' });
        ok('and can be saved next, with a new time', at.notes().find(n => n.id === 'mine-2').t === 20 && at.notes().find(n => n.id === 'mine-2').to === 24 && at.notes().find(n => n.id === 'mine-2').text === '第二条。慢');

        // Another tab writes between this save and the read that follows it.
        const other = (id, words) => { const { page: _p, round: _r, at: _a, ...old } = at.notes().find(n => n.id === id); applyNotes(at.root, { page: cut, round: 2, action: 'update', id, seen: old.edited ?? '', note: { ...old, text: words } }); };
        await note(page, '第二条').locator('.edit').click(); await page.keyboard.type('一');
        release = at.hold(); at.after = () => { at.after = () => {}; other('mine-2', '乙刚保存'); };
        await page.keyboard.press('Enter'); await page.keyboard.type('二'); release(); await idle();
        ok('a change made right after the save is a conflict too', /乙刚保存/.test(await page.textContent('.edit-says')) && await text(page).inputValue() === '第二条。慢一二' && at.notes().find(n => n.id === 'mine-2').text === '乙刚保存', await page.textContent('.edit-says'));
        await text(page).press('Enter'); await text(page).waitFor({ state: 'detached' });
        ok('and is replaced only once the reviewer has seen it', at.notes().find(n => n.id === 'mine-2').text === '第二条。慢一二');

        // Saving an edit while a new note is on its way.
        await note(page, '第二条').locator('.edit').click(); await page.keyboard.type('三');
        release = at.hold(); await page.fill('#text', '同时记的'); await page.locator('#text').press('Enter');
        ok('an edit cannot be saved over a note on its way', await page.locator('.edit-save').isDisabled());
        await text(page).press('Enter');
        ok('and Enter says why', /还在保存/.test(await page.textContent('.edit-says')));
        release(); await idle();
        ok('the reason leaves with it', await page.textContent('.edit-says') === '' && await page.locator('.edit-save').isEnabled() && await page.inputValue('#text') === '');
        await page.locator('.edit-save').click(); await text(page).waitFor({ state: 'detached' });
        ok('then both are stored', at.notes().find(n => n.id === 'mine-2').text === '第二条。慢一二三' && at.notes().some(n => n.text === '同时记的'));

        release = at.hold();
        await page.evaluate(d => dispatchEvent(new CustomEvent('vk-note-target', { detail: d })), line('v1', 40, '第四句')); await page.keyboard.type('慢一点'); await page.keyboard.press('Enter');
        ok('the clip cannot be taken off during the save', await off('#note-at button'));
        await page.evaluate(d => dispatchEvent(new CustomEvent('vk-note-target', { detail: d })), line('v2', 80, '第五句'));
        ok('nor another take its place', /还在保存/.test(await page.textContent('#copied')) && /第四句/.test(await page.innerText('#note-at')));
        release(); await page.waitForFunction(() => !document.querySelector('#text').value);
        ok('the note has its clip', at.notes().filter(n => n.text === '慢一点' && n.ctx.target.id === 'v1').length === 1 && errors.length === 0, errors);
        release = at.hold();
        await page.click('#text'); await page.keyboard.type('先记这句'); await page.keyboard.press('Enter'); await page.keyboard.type('，还有');
        release(); await note(page, '先记这句').waitFor(); await idle();
        ok('what is typed during the save stays, and so does the focus', await page.inputValue('#text') === '，还有' && await page.evaluate(() => document.activeElement.id === 'text'));
        await page.fill('#text', ''); await page.keyboard.press('Escape');
        // 改用当前, and a new note that begins like the one being saved.
        for (const [how, write] of [['cleared and written anew', async () => { await page.fill('#text', ''); await page.keyboard.type('这里要改成红色'); }], ['replaced in one go', () => page.fill('#text', '这里要改成红色')]]) {
            await page.click('#text'); await page.keyboard.type('这里要改'); await page.keyboard.press('Escape');
            const t = Number((await page.textContent('#note-at .at')).slice(3)); await page.keyboard.press('Shift+ArrowRight');
            release = at.hold(); await page.locator('#text').press('Enter');
            ok('改用当前 is off while the note is being saved', await page.locator('#note-at-now').isDisabled());
            await write(); release(); await idle();
            ok('a note ' + how + ' during the save is kept whole', await page.inputValue('#text') === '这里要改成红色' && at.notes().filter(n => n.text === '这里要改' && Math.abs(n.t % 60 - t) < .01).length === 1, [await page.inputValue('#text'), t, at.notes()]);
            await page.fill('#text', ''); await page.keyboard.press('Escape');
        }

        // The lock of a busy project is not an old server.
        at.refuse = change => change?.action === 'update' && [409, { error: '审片文件正被占用', code: 'locked' }];
        await note(page, '第三条').locator('.edit').click(); await page.keyboard.type('改'); at.posts.length = 0; await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('.edit-says').textContent.includes('正被占用'));
        ok('a busy project refuses the save and nothing is copied', at.posts.length === 1 && at.notes().find(n => n.id === 'mine-3').text === '第三条' && await text(page).inputValue() === '第三条改');
        at.refuse = () => null; await page.keyboard.press('Enter'); await text(page).waitFor({ state: 'detached' });
        ok('trying again saves it under its own ID', at.notes().find(n => n.id === 'mine-3').text === '第三条改');

        // A button that is off while saving gets the focus back, so that Enter tries again.
        at.refuse = change => change?.action === 'update' && [500, { error: '磁盘已满' }];
        await note(page, '第三条改').locator('.edit').click(); await page.keyboard.type('好'); await page.locator('.edit-save').focus(); await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('.edit-says').textContent.includes('磁盘已满') && !document.querySelector('.edit-save').matches(':disabled'));
        ok('the focus stays on 保存 when saving fails', await page.evaluate(() => document.activeElement.classList.contains('edit-save')));
        await page.locator('.edit-cancel').click(); at.refuse = () => null;
        // A slow save does not use up the time an undo is offered.
        at.add([{ id: 'gone', t: 70, text: '先删掉' }]); await note(page, '先删掉').locator('.x').click(); await page.locator('#toast').waitFor();
        const slow = at.hold(); await page.click('#text'); await page.keyboard.type('存得很慢'); await page.keyboard.press('Enter'); await page.waitForTimeout(6300);
        const offered = await page.locator('#toast').isVisible(); slow(); await note(page, '存得很慢').waitFor(); await page.locator('#undo:enabled').click(); await note(page, '先删掉').waitFor();
        ok('undo is still there after a slow save', offered);

        // Undo is the only copy of a deleted note.
        at.refuse = change => change?.action === 'append' && [500, { error: '磁盘已满' }];
        await note(page, '第三条改').locator('.x').click(); await page.locator('#toast').waitFor();
        ok('a deletion does not say 已记到', await page.textContent('#copied') === '');
        await page.click('#undo'); await page.waitForFunction(() => document.querySelector('#copied').textContent.includes('磁盘已满'));
        ok('undo stays while it fails', await page.locator('#toast').isVisible());
        await page.waitForTimeout(6300);
        ok('also longer than an undo is usually offered', await page.locator('#toast').isVisible() && /再点一次/.test(await page.textContent('#toast-text')));
        at.refuse = () => null; await page.click('#undo'); await note(page, '第三条改').waitFor();
        ok('and works on the next try', at.notes().some(n => n.id === 'mine-3') && await page.locator('#toast').isHidden());
        await note(page, '第三条改').locator('.x').click(); await page.locator('#toast').waitFor(); startRound(at.root, cut, null, true);
        await page.click('#undo'); await page.waitForFunction(() => document.querySelector('#round-label').textContent.includes('历史')); await page.click('#undo'); await page.waitForFunction(() => document.querySelector('#toast').hidden);
        ok('after its round has ended the note goes to the new one', at.notes(3)[0]?.text === '第三条改' && /恢复到了第 3 轮/.test(await page.textContent('#copied')), at.notes(3));
        await page.close();
    }
    {
        const at = await serve('before-editing', { axis: false }); at.add([{ id: 'mine-1', t: 6, text: '原文' }, { id: 'mine-2', t: 9, text: '另一条' }]);
        const page = await open(at), texts = () => at.notes().sort((a, b) => a.t - b.t).map(n => n.text).join();
        at.refuse = change => change?.action === 'delete' && [500, { error: '连接断开' }];
        await note(page, '原文').locator('.edit').click(); await page.keyboard.type('改'); await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.querySelector('.edit-says').textContent.includes('还没删掉'));
        await page.keyboard.type('过'); await page.keyboard.press('Enter'); await page.waitForFunction(() => !document.querySelector('#save').disabled);
        at.refuse = () => null; await page.keyboard.press('Enter'); await text(page).waitFor({ state: 'detached' });
        ok('on an older server a save that broke off halfway is finished, not repeated', texts() === '原文改过,另一条', at.notes());
        // Another tab writes between the copy and the deletion.
        await note(page, '另一条').locator('.edit').click(); await page.keyboard.type('改');
        at.refuse = change => { if (change?.action === 'append') { at.refuse = () => null; const { page: _p, round: _r, at: _a, ...old } = at.notes().find(n => n.id === 'mine-2'); applyNotes(at.root, { page: cut, round: 2, action: 'update', id: 'mine-2', seen: '', note: { ...old, text: '别处的写法' } }); } return null; };
        await page.keyboard.press('Enter'); await page.waitForFunction(() => document.querySelector('.edit-says').textContent.includes('别处的写法'));
        ok('and never deletes what another tab wrote meanwhile', texts() === '原文改过,别处的写法', at.notes());
        await page.close();
    }

    {
        // The answer to a deletion is lost.
        const at = await serve('current'); at.add(mine);
        const page = await open(at); await note(page, '第三条').waitFor();
        const lose = change => { if (change.action !== 'delete') return; at.after = () => {}; return false; };
        at.after = lose; await note(page, '第三条').locator('.x').click(); await page.locator('#toast').waitFor();
        ok('a deletion that went through without an answer can be undone', await note(page, '第三条').count() === 0 && await page.textContent('#copied') === '');
        await page.click('#undo'); await note(page, '第三条').waitFor();
        ok('and is', at.notes().some(n => n.id === 'mine-3'));
        at.after = change => { at.refuse = c => c ? null : [503, {}]; return lose(change); };
        await note(page, '第三条').locator('.x').click(); await page.waitForFunction(() => document.querySelector('#copied').textContent.includes('未保存') && !document.querySelector('#save').disabled);
        ok('while the project cannot be read nothing is claimed', await page.locator('#toast').isHidden() && await note(page, '第三条').count() === 1);
        at.refuse = () => null; await page.locator('#toast').waitFor();
        ok('undo is offered once the list shows it gone', await note(page, '第三条').count() === 0 && await page.textContent('#copied') === '');
        at.refuse = change => change && [500, { error: '磁盘已满' }];
        await note(page, '第一条').locator('.x').click(); await page.waitForFunction(() => document.querySelector('#copied').textContent.includes('磁盘已满'));
        await page.waitForTimeout(3300); at.refuse = () => null; applyNotes(at.root, { page: cut, round: 2, action: 'delete', id: 'mine-1' }); await note(page, '第一条').waitFor({ state: 'detached' });
        ok('a refused one does not claim what another tab deletes later', !/0:06/.test(await page.textContent('#toast-text')), await page.textContent('#toast-text'));
        await page.close();
    }
    {
        // An older server stored the new wording, then went away before the old one could be looked at.
        const at = await serve('before-editing', { axis: false }); at.add([{ id: 'mine-1', t: 6, text: '原文' }]);
        const page = await open(at); await note(page, '原文').locator('.edit').click(); await page.keyboard.type('改');
        at.after = change => { if (change.action === 'append') at.refuse = c => c ? null : [503, {}]; };
        await page.keyboard.press('Enter'); await page.waitForFunction(() => document.querySelector('.edit-says').textContent);
        ok('a save that got that far does not say 未保存', /已经存好/.test(await page.textContent('.edit-says')) && !/未保存/.test(await page.textContent('.edit-says') + await page.textContent('#copied')), await page.textContent('.edit-says'));
        at.refuse = () => null; at.after = () => {}; await page.waitForFunction(() => !document.querySelector('#save').disabled); await text(page).press('Enter'); await text(page).waitFor({ state: 'detached' });
        ok('and is finished by the next', at.notes().map(n => n.text).join() === '原文改', at.notes());
        await page.close();
    }

    /* ---------- ways to a note, and the stretch being looped ---------- */
    {
        const at = await serve('current', { prev: [{ id: 'prev-1', t: 5, text: '标题太小' }] }); at.add([{ id: 'mine-1', t: 5, text: '看这个框', region: { x: .1, y: .1, w: .2, h: .2 } }]);
        const page = await open(at, '&t=60'); await note(page, '看这个框').waitFor(); await page.waitForFunction(() => window.__vkCompare); await page.click('#prev-round summary');
        await page.evaluate(() => { window.left = 0; window.__vkCompare.leaveLoop = () => { window.left++; }; });
        const missed = [];
        for (const [name, sel] of [['time', '.note .t'], ['region', '.note .anchor button'], ['previous round', '.prev-row .t'], ['没改好', '.unfixed']]) {
            await page.evaluate(() => { window.left = 0; }); await page.locator(sel).evaluate(e => e.click()); await until(page, '00:05.00');
            if (await page.evaluate(() => window.left) !== 1) missed.push(name);
            await page.locator('#track').focus(); await page.keyboard.press('Home');
        }
        ok('every way to a note ends the loop', !missed.length, missed);
        await page.close();
    }

    /* ---------- notes kept in the browser ---------- */
    {
        const at = await serve('current'), key = 'vk-review:/vk-review.html?comp=ui:round:2';
        const page = await open(at); await page.waitForSelector('#side-tabs');
        const put = rows => page.evaluate(([k, rows]) => localStorage.setItem(k, JSON.stringify(rows)), [key, rows]), local = () => page.evaluate(k => JSON.parse(localStorage.getItem(k) || '[]'), key);
        const idle = () => page.waitForFunction(() => !document.querySelector('#save').disabled), stamp = '2026-12-24T00:00:00.000Z';
        await put([{ id: 'local-1', t: 3, text: '最初' }, { id: 'local-2', t: 9, text: '另一条' }]); await note(page, '最初').waitFor();
        // What another tab stores is not known here before the next read.
        await put([{ id: 'local-1', t: 3, text: '乙改过', edited: stamp }, { id: 'local-2', t: 9, text: '另一条' }]);
        await page.locator('.note[data-note="local-1"] .x').click(); await idle();
        ok('deleting does not take what another tab has changed', (await local()).some(n => n.text === '乙改过') && await page.locator('#toast').isHidden() && /另一个标签页改过/.test(await page.textContent('#copied')), await local());

        await note(page, '另一条').locator('.x').click(); await page.locator('#toast').waitFor(); await page.click('#undo'); await note(page, '另一条').waitFor();
        ok('undo puts a note back into the browser, not into the project', at.posts.length === 0 && at.notes().length === 0 && (await local()).map(n => n.id).sort().join() === 'local-1,local-2' && await page.textContent('#recover') === '同步本机意见（2）', [at.posts, await local()]);

        await put([{ id: 'local-1', t: 3, text: '乙又改', edited: '2026-12-24T00:00:01.000Z' }, { id: 'local-2', t: 9, text: '另一条' }]);
        at.after = () => { at.after = () => {}; return put([{ id: 'local-1', t: 3, text: '上传时又改', edited: '2026-12-24T00:00:02.000Z' }, { id: 'local-2', t: 9, text: '另一条' }]); };
        await page.click('#recover'); await note(page, '上传时又改').waitFor(); await idle();
        ok('syncing sends the words as they are stored now', at.notes().map(n => n.text).join() === '乙又改,另一条', at.notes());
        const left = await local();
        ok('and keeps what changed while it was sent, to be synced as a note of its own', left.length === 1 && left[0].text === '上传时又改' && left[0].id !== 'local-1' && await page.textContent('#recover') === '同步本机意见（1）', left);
        await page.click('#recover'); await page.waitForFunction(() => document.querySelector('#recover').hidden);
        ok('nothing is lost', at.notes().map(n => n.text).sort().join() === ['上传时又改', '乙又改', '另一条'].sort().join() && (await local()).length === 0, at.notes());
        await page.close();
    }
    {
        const at = await serve('none'), key = 'vk-review:/vk-review.html?comp=ui', stored = page => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
        const page = await open(at); await page.waitForSelector('#side-tabs');
        for (const id of ['v1', 'v2']) {
            await page.evaluate(d => dispatchEvent(new CustomEvent('vk-note-target', { detail: d })), line(id, 5, id)); await page.keyboard.type('缩小'); await page.keyboard.press('Enter');
            await page.waitForFunction(() => !document.querySelector('#text').value);
        }
        ok('the same words about two places are two notes', (await stored(page)).map(n => n.ctx.target.id).join() === 'v1,v2', await stored(page));
        await page.locator('.note').nth(1).locator('.edit').click(); await page.keyboard.type('一点'); await page.keyboard.press('Enter'); await text(page).waitFor({ state: 'detached' });
        ok('and editing one leaves the other', (await stored(page)).map(n => n.ctx.target.id + n.text).join() === 'v1缩小,v2缩小一点', await stored(page));
        ok('a page without a project is not told to wait for one', await page.locator('#unreached').isHidden());
        await page.close();
    }
    {
        const at = await serve('current', { prev: [{ id: 'old-1', t: 1, text: '上一轮已同步' }] }); at.add([{ id: 'mine-1', t: 6, text: '项目里的' }]); at.refuse = change => change ? null : [500, {}];
        const base = 'vk-review:/vk-review.html?comp=ui';
        const page = await open(at); await page.waitForSelector('#side-tabs');
        ok('a project that does not answer is named beside the composer', /还没连上项目/.test(await page.locator('#unreached').innerText()));
        await page.click('#text'); await page.keyboard.type('先记下'); await page.keyboard.press('Enter'); await note(page, '先记下').waitFor();
        await page.evaluate(k => localStorage.setItem(k, JSON.stringify([{ id: 'left-1', t: 3, text: '没同步的' }, { id: 'old-1', t: 1, text: '上一轮已同步' }])), base + ':round:1');
        at.refuse = () => null;
        await note(page, '项目里的').waitFor();
        ok('once it answers the page connects and offers to sync', await page.locator('#unreached').isHidden() && await page.textContent('#recover') === '同步本机意见（2）' && await note(page, '先记下').count() === 1);
        ok('with what an ended round left in the browser', await note(page, '第 1 轮：没同步的').count() === 1 && await note(page, '上一轮已同步').count() === 0);
        await page.click('#recover'); await page.waitForFunction(() => document.querySelector('#recover').hidden);
        ok('syncing puts all of it into the open round', at.notes().map(n => n.text).sort().join() === ['项目里的', '先记下', '第 1 轮：没同步的'].sort().join() && await page.evaluate(b => [b, b + ':round:1', b + ':round:2'].every(k => (localStorage.getItem(k) ?? '[]') === '[]'), base), at.notes().map(n => n.text));
        await page.close();
    }

    /* ---------- moving a note away from what it was about ---------- */
    {
        const at = await serve('current', { timeline: true }), region = { x: .1, y: .1, w: .2, h: .2, el: { text: '旧标题', comp: 'Title' } }, ctx = { target: { track: 'subs', kind: 'text', id: 'c1', label: '第一行' } };
        at.add([{ id: 'sub-1', t: 2, text: '字太小', ctx, region }]);
        const page = await open(at, '&t=7'); await page.waitForFunction(() => document.querySelector('#lane-labels')?.textContent.includes('字幕'));
        const move = async () => { await note(page, '字太小').locator('.edit').click(); await page.locator('.edit-move').click(); await page.keyboard.press('Enter'); await text(page).waitFor({ state: 'detached' }); return at.notes()[0]; };
        let moved = await move();
        ok('a subtitle stays the target while the note is still on it', moved.t === 7 && moved.ctx.target?.id === 'c1' && moved.ctx.shot.id === 's1', moved);
        ok('the box stays without the element of the other picture', moved.region.w === .2 && !moved.region.el);
        await page.keyboard.press('Shift+ArrowRight'); await page.keyboard.press('Shift+ArrowRight'); await until(page, '00:09.00'); moved = await move();
        ok('and is dropped once the note leaves it', moved.t === 9 && !moved.ctx.target, moved);
        await page.close();
    }

    /* ---------- finding the note that was opened ---------- */
    {
        const at = await serve('current');
        at.add([{ id: 'me-1', t: 5, text: '我说' }, { id: 'me-2', t: 10, text: '后面一条' }, { id: 'end-1', t: 230, text: '尾一' }, { id: 'end-2', t: 240, text: '尾二' }]);
        at.add([{ id: 'c-1', t: 5, text: '冷读说' }], 'Codex GPT-6 冷读'); at.add([{ id: 'c-2', t: 5, text: '核查说' }], 'Codex GPT-6 核查'); at.add([{ id: 'g-1', t: 5.01, text: '它说' }], 'Gemini 4 Neon');
        const page = await open(at); await note(page, '它说').waitFor();
        const seen = [], current = () => page.locator('.note.cur .m').innerText();
        for (let i = 0; i < 8; i++) { await page.keyboard.press('.'); seen.push(await current() + (await page.textContent('#note-pos')).slice(3)); }
        ok('. stops at every note, also at those of one instant and past the end of the film', new Set(seen.slice(0, 7)).size === 7 && seen.map(s => s.slice(-3)).join() === '1/7,2/7,3/7,4/7,5/7,6/7,7/7,7/7' && await page.getAttribute('#note-next', 'aria-disabled') === 'true', seen);
        const back = []; for (let i = 0; i < 6; i++) { await page.keyboard.press(','); back.push(await current() + (await page.textContent('#note-pos')).slice(3)); }
        ok('and , goes back the same way', back.join() === seen.slice(0, 6).reverse().join(), back);
        ok('two roles of one family are told apart', (await page.locator('.moment').first().locator('.role .name').allTextContents()).sort().join() === ['Codex GPT-6 冷读', 'Codex GPT-6 核查', 'Gemini', '你'].sort().join());
        ok('and the part that differs is not cut', await page.locator('.role .tail').evaluateAll(els => els.map(e => e.textContent).join() === '冷读,核查' && els.every(e => e.scrollWidth <= e.clientWidth)));
        await page.locator('#track').click({ position: { x: await page.locator('#track').evaluate(e => e.clientWidth / 2), y: 13 } });
        await page.keyboard.press(',');
        ok('away from the current note it goes by time', await current() === '后面一条');
        await page.close();
    }
    {
        const at = await serve('current'), long = '说明这里的字太小而且停得太短，看不清'.repeat(5);
        const roles = ['Codex 甲', 'Gemini 乙', 'Claude 丙', '甲方', '乙方'];
        roles.forEach((role, i) => at.add([{ id: 'r' + i, t: 60 + i * .5, text: role + long }, { id: 's' + i, t: 60.2 + i * .5, text: role + '再说' + long }], role));
        at.add([{ id: 'own', t: 61, text: '我自己的' }, ...Array.from({ length: 14 }, (_, i) => ({ id: 'far-' + i, t: 100 + i * 5, text: '远处 ' + i }))]);
        const page = await open(at); await note(page, '远处 13').waitFor(); await page.waitForSelector('#side-tabs');
        const card = page.locator('.moment.group').first(), tall = await card.evaluate(e => e.offsetHeight > document.querySelector('#notes').clientHeight);
        const hidden = [];
        for (const id of ['s4', 'r0', 'own', 's2', 'far-13', 's3']) {
            await page.locator(`.note[data-note="${id}"] .t`).evaluate(e => e.click()); await settle(page);
            const el = page.locator(`.note[data-note="${id}"]`);
            if (await cutOff(el) > 0 || !await el.evaluate(e => e.classList.contains('cur'))) hidden.push(id);
        }
        ok('the note that was opened can be seen, in a card taller than the list too', tall && !hidden.length, { tall, hidden });
        await page.locator('.note[data-note="s3"] .t').evaluate(e => e.click()); await settle(page);
        const place = () => page.locator('#notes').evaluate(e => e.scrollTop), before = await place(), beside = await page.locator('.note').evaluateAll(els => { const b = document.querySelector('#notes').getBoundingClientRect(); return els.map((e, i) => [e.getBoundingClientRect(), i, e]).filter(([r, , e]) => !e.classList.contains('cur') && r.top >= b.top && r.bottom <= b.bottom).map(([, i]) => i)[0]; });
        await page.locator('.note').nth(beside).locator('.role').evaluate(e => e.closest('.note').querySelector('.t').click()); await settle(page);
        ok('opening one that is in view does not move the list', beside !== undefined && await page.locator('.note').nth(beside).evaluate(e => e.classList.contains('cur')) && await place() === before);
        const line = await page.locator('.note.cur').evaluate(e => { const s = getComputedStyle(e, '::before'); return [s.content, s.backgroundColor, getComputedStyle(e.querySelector('.role')).color]; });
        ok('it is marked within its card, in its author’s colour', line[0] === '""' && line[1] === line[2], line);
        for (const key of ['.', '.', '.', '.', ',']) await page.keyboard.press(key);   // faster than the list scrolls
        await settle(page); ok('so is the last one of several quick steps', await cutOff(page.locator('.note.cur')) === 0);

        // Editing one low in a tall card, at 1280×720.
        await page.setViewportSize({ width: 1280, height: 720 });
        await page.locator('.note[data-note="own"]').evaluate(e => { const pane = document.querySelector('#notes'); pane.scrollTop += e.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom + 2; });
        await page.locator('.note[data-note="own"] .edit').click(); await settle(page);
        ok('an editor opens where all of it can be seen', await cutOff(page.locator('.moment.editing .edit-note')) === 0 && await cutOff(page.locator('.edit-acts')) === 0);
        const top = () => text(page).evaluate(e => Math.round(e.getBoundingClientRect().top)), was = await top();
        at.add(Array.from({ length: 15 }, (_, i) => ({ id: 'batch-' + i, t: 10 + i * .1, text: '新来的' + long + long })), 'Codex 甲');
        await note(page, '新来的').first().waitFor(); await page.waitForTimeout(100);
        ok('a batch of long notes above does not push it away', Math.abs(await top() - was) <= 1, [was, await top()]);
        await page.locator('.edit-cancel').click();

        // A new note joins the end of a long list.
        await page.evaluate(() => { document.querySelector('#notes').scrollTop = 0; });
        await page.keyboard.press('End'); await page.locator('#track').focus(); await page.keyboard.press('End'); await page.keyboard.press('m'); await page.keyboard.type('最后补一条'); await page.keyboard.press('Enter');
        await note(page, '最后补一条').waitFor(); await settle(page);
        ok('a new note is scrolled to', await cutOff(note(page, '最后补一条')) === 0);
        ok('it says where it was saved', /已记到第 2 轮/.test(await page.textContent('#copied')));
        await page.click('#text'); ok('and stops saying so when writing starts again', await page.textContent('#copied') === '');
        await page.keyboard.press('Escape');
        await page.click('#inspect-tab'); await page.keyboard.press('m'); await page.keyboard.type('从详情记的'); await page.keyboard.press('Home'); await page.keyboard.press('Enter');
        await page.waitForFunction(() => !document.querySelector('#text').value);
        ok('saving does not leave the tab that is open', await page.locator('#inspect-pane').isVisible());
        await page.click('#notes-tab'); await settle(page);
        ok('the note is in view once the list is', await cutOff(note(page, '从详情记的')) === 0);
        await page.keyboard.press('Shift+ArrowLeft'); await page.keyboard.press('i');
        ok('I says once what comes next', /到终点按 O/.test(await page.textContent('#note-at')) && await page.textContent('#copied') === '');
        await page.close();
    }
    ok('no JavaScript exceptions', errors.length === 0, errors);
    console.log(`${passed} checks passed`);
} finally {
    await browser?.close();
    for (const s of servers) { s.closeAllConnections?.(); s.close(); }
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
}
