// Anchored notes from the review page, through the project store, to the agent and back.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyNotes, readNotes, withReviewLock } from '../scripts/lib/review-notes.mjs';
import { resolveNote } from '../scripts/lib/review-status.mjs';
import videoKit from '../vite-plugin.mjs';
import { useBrowsers } from '../scripts/lib/env.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const cut = 'comp=anchors', config = { name: 'anchors', fps: 30, query: { comp: 'anchors' }, thumbs: false };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-anchors-'));
function project(name) {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'video-kit.json'), JSON.stringify(config));
    return dir;
}
function cli(dir, ...args) {
    return execFileSync(process.execPath, [path.resolve(here, '../scripts/vk.mjs'), 'notes', '--project', dir, ...args],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function storageAndReplies(dir) {
    const append = (...notes) => applyNotes(dir, { action: 'append', page: cut, round: 0, notes });
    const read = () => readNotes(dir, cut, 0);
    const region = { x: .1, y: .2, w: .3, h: .4, el: { text: '温度', comp: 'Caption < Scene', tag: 'span' } };
    const ctx = { shot: { id: 'dial', source: 'src/scenes/c2_dial.tsx' }, voice: { id: 'v2', text: '读数' },
        chapter: '乙'.repeat(80), sub: '字'.repeat(200), target: { track: 'voice', id: 'v2', label: '读数' } };
    const anchored = { id: 'abcd-dial', t: 4, to: 7, text: '请放大', region, ctx };
    await withReviewLock(dir, () => {
        append({ ...anchored, ctx: { ...ctx, unknown: true, chapter: ctx.chapter + '多', sub: ctx.sub + '余', shot: { ...ctx.shot, extra: 'drop' } } });
        const { at, ...stored } = read()[0];
        assert.deepEqual(stored, { ...anchored, page: cut, round: 0 }, 'round-trip should retain only supported anchor fields and truncate long strings');
        for (const to of [3, 4]) assert.throws(() => append({ ...anchored, to }), /after t/);
        for (const invalid of [{ x: -.01 }, { h: 1.01 }, { x: .8 }, { w: 0 }]) {
            assert.throws(() => append({ ...anchored, region: { ...region, ...invalid } }), /region/);
        }
        const plain = { id: 'abcd-plain', t: 1, text: '慢一点' };
        assert.equal(append(plain).changed, 1);
        assert.equal(append(plain).changed, 0, 'an identical plain note is idempotent');
        assert.throws(() => append({ ...plain, text: '另一条' }), { status: 409 });
        assert.equal(read().length, 2);
    });
    console.log('ok  anchor storage, validation and plain-note conflicts');

    assert.equal(resolveNote(dir, cut, 'abcd-d', { status: 'done' }).note.id, anchored.id);
    function rejected(args, reason) {
        assert.throws(() => cli(dir, '--resolve', ...args), e => e.status === 1 && reason.test(e.stderr),
            'expected a nonzero exit and ' + reason + ' for --resolve ' + args.join(' '));
    }
    rejected(['abcd', '--as', 'done'], /matches 2 notes/);
    rejected(['none', '--as', 'done'], /Note not found/);
    const answer = () => JSON.parse(cli(dir, '--json')).find(n => n.id === anchored.id).resolution;
    for (const status of ['declined', 'question']) {
        rejected(['abcd-d', '--as', status], /--reply/);
        cli(dir, '--resolve', 'abcd-d', '--as', status, '--reply', '请核对读数');
        assert.equal(answer().status, status);
    }
    cli(dir, '--resolve', 'abcd-d', '--as', 'done', '--reply', '已放大');
    const listing = cli(dir);
    // the chosen clip is named once (not again as the voice line under the playhead), then the shot and the picture box
    assert.match(listing, /Target: Voice v2 “读数”.*Shot dial \(src\/scenes\/c2_dial\.tsx\).*Region x 10–40% y 20–60%/);
    assert.equal(listing.match(/Voice v2 “读数”/g).length, 1);
    assert.match(listing, /请放大[^\n]*→ Done: 已放大/);
    assert.match(listing, /Unanswered: 1/);
    assert.equal(answer().status, 'done'); assert.equal(answer().reply, '已放大');
    cli(dir, '--resolve', 'abcd-d', '--as', 'open');
    assert.equal(answer(), undefined, 'reopening a note should remove its resolution');
    assert.match(cli(dir), /Unanswered: 2/);
    console.log('ok  agent replies, prefix errors, anchor line, counts and JSON');
}

function writeFilm(dir, nm) {
    fs.symlinkSync(nm, path.join(dir, 'node_modules'));
    fs.mkdirSync(path.join(dir, 'src/scenes'), { recursive: true });
    const write = (name, content) => fs.writeFileSync(path.join(dir, name), content);
    write('package.json', '{"type":"module"}');
    write('index.html', `<!doctype html><meta charset="utf-8"><title>仪表读数</title>
      <style>* { box-sizing: border-box } body { margin: 0 } main { position: absolute; inset: 0 }
      section { position: absolute; left: 300px; top: 144px; width: 800px; height: 540px }
      #reading { position: absolute; left: 84px; top: 126px; width: 384px; height: 108px; background: white }</style>
      <div id="root"></div><script type="module" src="/src/main.tsx"></script>`);
    write('src/scenes/c2_dial.tsx', `
      function Caption() { return <span id="reading">{'当前     温度'}</span> }
      export function Dial() { return <section><Caption/><small>摄氏度</small></section> }
      export function Opening() { return <h1>起点</h1> }`);
    write('src/film.tsx', `
      import { Opening, Dial } from './scenes/c2_dial';
      export const SHOTS = [{ id:'opening', from:0, to:4, C:Opening }, { id:'dial', from:4, to:12, C:Dial }];
      export const FILM_DURATION = 12;
      export function Film({ t }) {
        const Scene = SHOTS.find(s => t < s.to)?.C || Dial;
        return <main><Scene/></main>;
      }`);
    write('src/chapters.tsx', "export const CHAPTERS = [{ at:0, name:'引言' }, { at:4, name:'仪表' }];");
    write('src/vo.ts', `export const LINES = [{ id:'v2', text:'观察读数', start:5, end:8, file:'vo/v2.wav' },
      { id:'v3', text:'记下数字', start:9, end:10.005 }, { id:'v4', text:'换一只表', start:10.005, end:11 }];`);
    write('src/subs_zh.json', JSON.stringify([{ a: 5, b: 8, t: '温度上升' }]));
    write('src/main.tsx', `
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { Film } from './film';
      const root = createRoot(document.querySelector('#root'));
      const setFrame = async f => flushSync(() => root.render(<Film t={f / 30}/>));
      window.__director = { ready:true, fps:30, totalFrames:360, width:1920, height:1080, cuts:[4], setFrame };
      window.filmPresses = 0;
      addEventListener('pointerdown', () => window.filmPresses++);
      await setFrame(0);`);
}

function near(actual, expected, epsilon, label) {
    assert.ok(Math.abs(actual - expected) <= epsilon, `${label}: expected ${expected} ± ${epsilon}, got ${actual}`);
}
function nearRegion(actual, expected, label) {
    assert.ok(actual, label + ': missing region');
    for (const k of ['x', 'y', 'w', 'h']) near(actual[k], expected[k], .004, label + '.' + k);
}
async function pageChecks(page, dir, base) {
    const errors = [];
    page.on('pageerror', e => errors.push(e.stack || e.message));
    page.setDefaultTimeout(8000);
    const read = () => readNotes(dir, cut, 1);
    const notes = page.locator('.note');
    const row = text => notes.filter({ has: page.getByText(text, { exact: true }) });
    const keys = key => page.keyboard.press(key);
    const visible = selector => page.locator(selector).waitFor({ state: 'visible' });
    const time = t => page.locator('#time-cur').filter({ hasText: '00:' + t.toFixed(2).padStart(5, '0') }).waitFor();
    const save = async text => {
        assert.equal(await page.locator('#text').evaluate(e => document.activeElement === e), true, 'composer should have focus for ' + text);
        await page.keyboard.insertText(text); await keys('Enter');
        await page.click('#notes-tab');   // the composer is in every tab, the list only here
        try { await row(text).waitFor(); }
        catch { throw new Error(`「${text}」没有出现在意见列表：页面提示「${await page.textContent('#copied')}」，输入框「${await page.inputValue('#text')}」，页面错误 ${JSON.stringify(errors)}`); }
        await page.waitForFunction(() => !document.querySelector('#text').value && document.activeElement !== document.querySelector('#text'));
        const note = read().find(n => n.text === text);
        assert.ok(note, 'expected the Vite plugin to persist ' + text);
        return note;
    };
    const box = page.locator('#box'), mark = page.locator('.vkp-saved'), overlay = page.locator('.vkp-overlay');
    async function point(x, y) {
        const b = await box.boundingBox();
        return { x: b.x + x * b.width, y: b.y + y * b.height };
    }
    async function checkOutline(locator, expected, label) {
        // The previous-round panel can refit the film between two Playwright calls.
        // Measure the box and its outline in the same layout without relaxing the tolerance.
        await locator.waitFor({ state: 'visible' });
        const actual = await locator.evaluate(el => {
            const b = document.querySelector('#box').getBoundingClientRect();
            const r = el.getBoundingClientRect();
            return { x: (r.x - b.x) / b.width, y: (r.y - b.y) / b.height, w: r.width / b.width, h: r.height / b.height };
        });
        nearRegion(actual, expected, label);
    }
    const voiceLane = page.locator('.lane-label').filter({ hasText: '配音' });
    async function selectVoice() {
        // Click in the middle of the painted voice clip, away from its start.
        const lane = await voiceLane.boundingBox(), canvas = await page.locator('#assembly-canvas').boundingBox();
        await page.mouse.click(canvas.x + canvas.width * 6.5 / 12, lane.y + lane.height / 2);
        await page.click('#inspect-tab');
        await page.locator('#clip-detail h3').filter({ hasText: 'v2' }).waitFor();
    }
    const url = base + '/__vk/review?' + new URLSearchParams({ page: cut, round: '1', t: '6', fps: '30', panel: 'notes' });
    const newRound = await page.request.post(base + '/__vk/notes', { data: { page: cut, round: 0, action: 'new' } });
    assert.equal(newRound.status(), 200); assert.equal((await newRound.json()).current, 1);
    await page.goto(url);
    await voiceLane.waitFor(); await visible('#pick-region'); await time(6);
    await page.locator('#round-info').filter({ hasText: '本轮意见存入项目' }).waitFor({ state: 'attached' });
    await keys('m');
    const plain = await save('这里读数变了');
    assert.equal(plain.t, 6); assert.equal(plain.to, undefined); assert.equal(plain.region, undefined);
    assert.deepEqual(plain.ctx, { chapter: '仪表', shot: { id: 'dial', ref: 'shots/dial', role: 'main', source: 'src/scenes/c2_dial.tsx · Dial' },
        voice: { id: 'v2', text: '观察读数', source: 'vo/v2.wav' }, sub: '温度上升' });
    console.log('ok  M saves the playhead context from the conventional timeline modules');

    await keys('o');
    assert.match(await page.textContent('#copied'), /先在起点按 I/);
    await keys('i'); await keys('Shift+ArrowLeft'); await time(5); await keys('o');
    assert.match(await page.textContent('#copied'), /终点要在起点 00:06.00 之后/);
    assert.equal(await page.locator('#note-at .tag').count(), 0);
    assert.equal(await page.locator('#text').evaluate(e => e === document.activeElement), false, 'invalid O must leave the composer closed');
    await keys('Shift+ArrowRight'); await keys('Shift+ArrowRight'); await time(7); await keys('o');
    assert.match(await page.textContent('#note-at'), /00:06\.00–00:07\.00/);
    const range = await save('这一段停久些');
    assert.deepEqual([range.t, range.to], [6, 7]);
    assert.equal(await row(range.text).locator('.t').innerText(), '0:06–0:07');
    assert.match(await row(range.text).locator('.t').getAttribute('title'), /^00:06\.00–00:07\.00/);
    // At 6.5s only the saved stretch is there: a bar beside its mark on the axis, a line in the timeline's ruler.
    await page.waitForFunction(() => {
        const track = document.querySelector('#track').getBoundingClientRect(), x = track.left + track.width * 6.5 / 12;
        const bar = document.querySelector('.axis-mark .span')?.getBoundingClientRect(), canvas = document.querySelector('#assembly-canvas');
        const rgb = canvas.getContext('2d').getImageData(Math.floor(canvas.width * 6.5 / 12), 22, 1, 1).data;
        return bar && bar.left < x && bar.right > x && rgb[0] > 200 && rgb[1] > 200 && rgb[2] > 200;
    }).catch(e => { throw new Error('Expected a saved range mark at 6.5s on both the axis and the timeline', { cause: e }); });
    console.log('ok  I/O hints, saved range and range marks on both timelines');

    await selectVoice(); await page.click('#note-on-clip');
    const target = await save('这句配音');
    assert.deepEqual([target.t, target.to], [5, 8]);
    assert.deepEqual(target.ctx.target, { track: 'voice', kind: 'voice', id: 'v2', ref: 'voice/v2', role: 'voice', label: '观察读数', source: 'vo/v2.wav' });
    await selectVoice(); await page.click('#note-on-clip');
    await page.locator('#note-at').getByRole('button', { name: /去掉.*观察读数/ }).click();
    const unpinned = await save('只记这一刻');
    near(unpinned.t, 6.5, .1, 'without its clip the note is about the frame on screen'); assert.equal(unpinned.to, undefined); assert.equal(unpinned.ctx.target, undefined);
    console.log('ok  voice-clip target and removing the clip tag');

    // v4 starts 5 ms after the frame on screen, exactly where v3 ends.
    await page.fill('#assembly-search', '换一只表'); await page.locator('#search-results button').click(); await time(10.01);
    await keys('m');
    const between = await save('这句换个说法');
    assert.equal(between.ctx.target.id, 'v4'); assert.equal(between.ctx.voice?.id, 'v4');
    console.log('ok  a line picked by its start between two frames is the voice line of the note');

    await row(plain.text).locator('.t').click(); await time(6);
    await keys('b'); await overlay.waitFor();
    assert.equal(await overlay.innerText(), '拖一个框，或点一个元素 · Esc 取消');
    await keys('Shift+ArrowRight'); await keys('m'); await time(6);
    assert.equal(await page.locator('#text').evaluate(e => e === document.activeElement), false, 'picking should swallow player shortcuts');
    await keys('Escape'); await overlay.waitFor({ state: 'detached' });
    assert.equal(await page.locator('#note-at .tag').count(), 0, 'Esc should discard the pick');
    await keys('b'); await overlay.click({ button: 'right' }); await overlay.waitFor({ state: 'detached' });
    assert.equal(await page.locator('#note-at .tag').count(), 0, 'right-click should discard the pick');

    const reading = { x: .2, y: .25, w: .2, h: .1 };
    // A second start cancels only the old callback. Omit director dimensions to exercise the native iframe fallback.
    const calls = await page.evaluateHandle(async () => {
        const { mountPicker } = await import('/__vk/vk-review-pick.js');
        const picker = mountPicker({ box: document.querySelector('#box'), frame: document.querySelector('#frame'), director: () => null });
        const results = [];
        picker.start(r => results.push(['first', r]));
        picker.start(r => results.push(['second', r]));
        return results;
    });
    const stroke = await point(.27, .29), picture = await box.boundingBox();
    await page.mouse.move(stroke.x, stroke.y); await page.mouse.down();
    await page.mouse.move(stroke.x + 24, stroke.y); await page.mouse.up();
    const callbacks = await calls.jsonValue(); await calls.dispose();
    assert.deepEqual(callbacks.map(([name]) => name), ['first', 'second']);
    assert.equal(callbacks[0][1], null);
    const thin = callbacks[1][1];
    near(thin.h * picture.height, 8, .1, 'minimum screen height for a horizontal drag');
    assert.equal(thin.el?.text, '当前 温度', 'hit-testing should fall back to the native iframe size');

    const drag = { x: .15, y: .19, w: .3, h: .22 }; // centre over Caption, corners outside it
    await keys('b'); await overlay.waitFor();
    const a = await point(.45, .41), b = await point(.15, .19);
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 5 });
    await checkOutline(overlay.locator('.vkp-outline'), drag, 'live reverse drag');
    await page.mouse.up();
    const dragged = await save('框内对比');
    nearRegion(dragged.region, drag, 'saved drag');
    assert.equal(dragged.region.el?.text, '当前 温度', 'describe the centre of the drag');

    await keys('Shift+ArrowRight'); await time(7); await keys('b'); await overlay.waitFor();
    const p = await point(.3, .3);
    await page.mouse.move(p.x, p.y);
    await checkOutline(overlay.locator('.vkp-outline'), reading, 'hover over the nested caption');
    await page.mouse.click(p.x, p.y);
    const clicked = await save('温度字号');
    nearRegion(clicked.region, reading, 'saved element');
    assert.deepEqual(clicked.region.el, { tag: 'span', text: '当前 温度', comp: 'Caption < Dial < Film' });
    assert.equal(await page.frameLocator('#frame').locator('body').evaluate(() => window.filmPresses), 0, 'the film should receive no picker presses');
    assert.equal(await mark.count(), 0, 'saving clears the draft outline');

    await keys('b'); await overlay.waitFor();
    const corner = await point(.99, .99);
    await page.mouse.click(corner.x, corner.y);
    const empty = await save('右下角留白');
    nearRegion(empty.region, { x: .88, y: .88, w: .12, h: .12 }, 'default box at frame edge');
    assert.equal(empty.region.el, undefined, 'full-frame wrappers should not supply element metadata');
    await keys('Shift+ArrowLeft'); await time(6);
    await row(clicked.text).getByRole('button', { name: /画面区域/ }).click();
    await time(7); await checkOutline(mark, reading, 'saved chip');
    const before = await box.boundingBox();
    await keys('t'); await page.locator('#assembly-grid').waitFor({ state: 'hidden' });
    await page.waitForFunction(w => Math.abs(document.querySelector('#box').clientWidth - w) > 4, before.width);
    await checkOutline(mark, reading, 'closed drawer'); await keys('t'); await voiceLane.waitFor();
    await checkOutline(mark, reading, 'reopened drawer');
    console.log('ok  drag, element picking, fallback, cancellation and saved outline through refits');

    cli(dir, '--resolve', clicked.id, '--as', 'done', '--reply', '字号已加大');
    const reply = row(clicked.text).locator('.res').filter({ hasText: '字号已加大' });
    await reply.waitFor({ timeout: 6500 }); assert.equal(await reply.locator('b').innerText(), '已改');
    await page.click('#round-chip'); await page.click('#round-new'); await page.click('#round-new-confirm');
    await page.waitForURL('**/*round=2*');
    await page.locator('#prev-title').filter({ hasText: '第 1 轮的处理结果' }).waitFor();
    await page.click('#prev-round summary');
    const previous = page.locator('.prev-row');
    const old = read();
    assert.equal(await previous.count(), old.length);
    for (const n of old) {
        const item = previous.filter({ has: page.getByText(n.text, { exact: true }) });
        assert.equal(await item.locator('b').innerText(), n.id === clicked.id ? '已改' : '未答复');
    }
    const answered = previous.filter({ hasText: clicked.text });
    assert.equal(await answered.locator('.reply').innerText(), '字号已加大');
    await visible('#pick-region'); await time(7); await keys('Shift+ArrowLeft'); await time(6);
    await answered.locator('.t').click(); await time(7);
    await checkOutline(mark, reading, 'jump from previous round');

    await page.goto(url);
    await visible('#round-banner'); await voiceLane.waitFor();
    const hint = await page.textContent('#copied'), at = await page.textContent('#note-at');
    await keys('i'); await keys('Shift+ArrowRight'); await time(7); await keys('o'); await keys('b');
    assert.equal(await page.textContent('#copied'), hint); assert.equal(await page.textContent('#note-at'), at);
    assert.equal(await overlay.count(), 0, 'B in history must not start the picker');
    await selectVoice();
    const clipButton = page.locator('#note-on-clip');
    if (await clipButton.isVisible() && await clipButton.isEnabled()) await clipButton.click();
    assert.ok(await page.locator('#inspect-pane').isVisible(), 'history clip action must leave the inspector open');
    assert.ok(await page.locator('#composer').isHidden());
    assert.equal(await page.locator('#note-at .tag').count(), 0);
    assert.deepEqual(read(), old, 'history interactions must preserve every stored note');
    assert.deepEqual(readNotes(dir, cut, 2), [], 'history interactions must not add to the current round');
    assert.deepEqual(errors, [], 'page and iframe should have no uncaught exceptions');
    console.log('ok  polled reply, previous-round results and read-only history');
}

async function browserChecks(dir) {
    const nm = fs.realpathSync(path.join(here, 'fixture/node_modules'));
    useBrowsers();
    writeFilm(dir, nm);
    const { createServer } = await import(path.join(nm, 'vite/dist/node/index.js'));
    const { default: react } = await import(path.join(nm, '@vitejs/plugin-react/dist/index.js'));
    const { chromium } = await import(path.join(nm, 'playwright-core/index.mjs'));
    const server = await createServer({ root: dir, configFile: false, cacheDir: path.join(dir, '.vite-cache'),
        plugins: [react(), videoKit()], logLevel: 'error', resolve: { preserveSymlinks: true },
        server: { host: '127.0.0.1', port: 0, hmr: false }, optimizeDeps: { include: ['react', 'react-dom/client', 'react-dom'] } });
    let browser;
    try {
        await server.listen();
        const base = 'http://127.0.0.1:' + server.httpServer.address().port;
        browser = await chromium.launch({ headless: true });
        const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 760 }, deviceScaleFactor: 1 });
        await pageChecks(page, dir, base);
    } finally {
        await browser?.close();
        server.httpServer.closeAllConnections?.();
        await server.close();
    }
}
try {
    await storageAndReplies(project('store'));
    if (!process.argv.includes('--node-only')) await browserChecks(project('film'));
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}
