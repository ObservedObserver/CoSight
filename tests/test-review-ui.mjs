// Review page interaction checks: note timing, keyboard flow, rounds, loading, search overlay, layout.
// Uses a static server (no Vite plugin), so notes fall back to the browser and nothing touches a real project.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const here = path.dirname(fileURLToPath(import.meta.url));
const kit = path.resolve(here, '..');
const nm = fs.realpathSync(path.join(here, 'fixture/node_modules'));
(await import('../scripts/lib/env.mjs')).useBrowsers();   // before playwright-core loads: it reads the folder once
const { chromium } = createRequire(path.join(nm, 'package.json'))('playwright-core');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-review-ui-'));
for (const name of fs.readdirSync(path.join(kit, 'templates'))) fs.copyFileSync(path.join(kit, 'templates', name), path.join(dir, name));
// The film becomes ready after a short delay so the loading state is observable.
fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><title>UI 测试片</title><body style="margin:0;background:#123"><div id="f"></div><script>
  const fps = Number(new URLSearchParams(location.search).get('fps') || 30);
  setTimeout(() => { window.__director = { ready: true, fps, totalFrames: 20 * fps, width: 1920, height: 1080, cuts: [5, 12],
    setFrame: async f => { document.getElementById('f').textContent = f; } }; }, 700);
</script></body>`);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = http.createServer((q, s) => {
    const pathname = new URL(q.url, 'http://localhost').pathname;
    const file = path.join(dir, pathname === '/' ? 'index.html' : pathname);
    if (!file.startsWith(dir + path.sep) || !fs.existsSync(file)) { s.writeHead(404); s.end(); return; }
    s.setHeader('content-type', mime[path.extname(file)] || 'application/octet-stream'); fs.createReadStream(file).pipe(s);
});
let passed = 0, browser;
const ok = (name, cond) => { assert.ok(cond, name); passed++; console.log('ok  ' + name); };
const secs = (s) => { const [m, x] = s.split(':').map(Number); return m * 60 + x; };
try {
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}/vk-review.html?page=comp%3Dui&fps=30`;
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const time = async () => secs((await page.locator('#time').textContent()).split(' / ')[0]);
    const active = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);

    await page.goto(base + '&t=2');
    ok('loading state shows until the film is ready', await page.locator('#loading').isVisible());
    await page.waitForFunction(() => document.querySelector('#time').textContent.startsWith('00:02.00'));
    ok('loading state hides once the film is ready', !(await page.locator('#loading').isVisible()));
    await page.waitForFunction(() => document.querySelector('#notes-tab'));
    ok('notes are the default side panel', await page.locator('#notes-pane').isVisible() && !(await page.locator('#inspect-pane').isVisible()));

    // Exercise the shipped processor with a synthetic signal and no microphone permissions.
    const sample = await page.evaluate(async () => {
        const ctx = new OfflineAudioContext(1, 8192, 48000);
        await ctx.audioWorklet.addModule('./vk-review-worklet.js');
        const recorder = new AudioWorkletNode(ctx, 'vk-recorder');
        const source = new ConstantSourceNode(ctx, { offset: 0.25 });
        source.connect(recorder).connect(ctx.destination);
        source.start();
        const chunk = new Promise((resolve, reject) => {
            recorder.port.onmessage = ({ data }) => {
                if (data.pcm) resolve([data.pcm.length, data.pcm[0]]);
            };
            setTimeout(() => reject(new Error('No PCM from the recorder')), 3000);
        });
        recorder.port.postMessage('start');
        await ctx.startRendering();
        return chunk;
    });
    assert.deepEqual(sample, [4096, 0.25]);

    // Writing pins the note to the frame on screen when writing started.
    await page.click('#play');
    await page.waitForTimeout(500);
    await page.click('#text');
    ok('focusing the note box pauses playback', (await page.locator('#play').textContent()).includes('播放'));
    const pinned = await time();
    const chip = await page.locator('#note-at .at').textContent();
    ok('the note box shows the time the note will carry', chip.includes(String(pinned.toFixed(2)).padStart(5, '0')) && pinned > 2.2);
    await page.keyboard.type('字幕和章节条撞了');
    await page.waitForTimeout(400);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.note').length === 1);
    const saved = secs((await page.locator('.note .t').first().getAttribute('title')).split('\n')[0]);
    ok('the saved note keeps the time from when writing started', Math.abs(saved - pinned) < .011);
    ok('saving returns focus to the picture', await active() === 'BODY');
    await page.keyboard.press('Space');
    await page.waitForTimeout(300);
    ok('space after saving resumes playback', (await page.locator('#play').textContent()).includes('暂停') && (await page.inputValue('#text')) === '');
    await page.keyboard.press('Space');

    // Esc keeps the draft and hands the keyboard back to the player.
    await page.keyboard.press('m');
    ok('M opens the note box', await active() === 'text');
    await page.keyboard.type('草稿');
    await page.keyboard.press('Escape');
    ok('Esc returns to the picture and keeps the draft', await active() === 'BODY' && await page.inputValue('#text') === '草稿' && (await page.locator('#copied').textContent()).includes('草稿已保留'));
    const before = await time();
    const t0 = await page.locator('#time').textContent();
    await page.keyboard.press('Shift+ArrowRight');
    await page.waitForFunction(t => document.querySelector('#time').textContent !== t, t0);
    ok('player shortcuts work after Esc', Math.abs(await time() - before - 1) < .02);
    ok('a moved playhead offers to re-pin the draft', await page.locator('#note-at-now').isVisible());
    await page.click('#text');
    await page.click('#note-at-now');
    ok('re-pinning uses the current frame and keeps the caret in the note', (await page.locator('#note-at .at').textContent()).includes((before + 1).toFixed(2).padStart(5, '0')) && await active() === 'text');
    await page.fill('#text', '');
    await page.keyboard.press('Escape');

    // Speed that is not 1x stays visible.
    await page.click('#rate-pill');
    await page.fill('#rate', '1.25'); await page.locator('#rate').press('Enter');
    ok('a speed other than 1x is flagged', await page.locator('#rate-pill').evaluate(e => e.classList.contains('off') && e.textContent.trim() === '1.25×'));
    await page.click('#rate-presets button[data-rate="1.5"]');
    ok('a preset sets the speed and closes the menu', (await page.locator('#rate-pill').textContent()).trim() === '1.5×' && !(await page.locator('#rate-menu').isVisible()));
    await page.click('#rate-pill'); await page.click('#rate-presets button[data-rate="1"]');
    ok('back at 1x the flag clears', !(await page.locator('#rate-pill').evaluate(e => e.classList.contains('off'))));

    // Search results float over the timeline instead of pushing the picture.
    if (!(await page.locator('#assembly-grid').isVisible())) await page.keyboard.press('t');
    const stageBefore = await page.locator('#stage').evaluate(e => e.getBoundingClientRect().height);
    await page.fill('#assembly-search', '片段');
    await page.waitForSelector('#search-results button');
    const stageAfter = await page.locator('#stage').evaluate(e => e.getBoundingClientRect().height);
    ok('search results do not resize the picture', Math.abs(stageAfter - stageBefore) < 1);
    await page.locator('#search-results button').nth(1).click();
    ok('picking a result closes the list and seeks', !(await page.locator('#search-results').isVisible()) && Math.abs(await time() - 5) < .02);

    // Opening a new round asks first.
    await page.click('#notes-tab');
    const roundMenu = async () => { if (!(await page.locator('#round-menu').isVisible())) await page.click('#round-chip'); };
    await roundMenu();
    await page.click('#round-new');
    ok('new round asks for confirmation', await page.locator('#round-confirm').isVisible() && (await page.locator('#round-confirm').textContent()).includes('开启第 1 轮'));
    await page.click('#round-new-cancel');
    ok('cancel leaves the round alone', !(await page.locator('#round-confirm').isVisible()) && !page.url().includes('round='));
    for (const n of [1, 2]) {
        await roundMenu();
        await page.click('#round-new');
        await page.click('#round-new-confirm');
        await page.waitForURL(new RegExp('round=' + n));
        await page.waitForFunction(n => document.querySelector('#round-label').textContent === '第 ' + n + ' 轮 · 当前', n);
    }

    // A past round says so plainly and offers the way back.
    await page.goto(base + '&round=1');
    await page.waitForFunction(() => document.querySelector('#round-label').textContent === '第 1 轮 · 历史');
    await page.click('#round-chip');
    ok('the round menu lists every round and marks the one shown', (await page.locator('#round-list .menu-item').count()) === 3 && (await page.locator('#round-list .on').textContent()).startsWith('第 1 轮'));
    await page.click('#round-chip');
    ok('a past round shows a banner', await page.locator('#round-banner').isVisible() && (await page.locator('#round-banner').textContent()).includes('第 1 轮的历史意见'));
    ok('a past round hides the note box instead of greying it', !(await page.locator('#text').isVisible()) && await page.locator('#readonly-note').isVisible());
    ok('disabled controls look disabled', Number(await page.locator('#round-new').evaluate(e => getComputedStyle(e).opacity)) < .6);
    await page.click('#round-back');
    await page.waitForURL(/round=2/);
    await page.waitForFunction(() => document.querySelector('#round-label').textContent === '第 2 轮 · 当前');
    ok('the banner button returns to the current round', !(await page.locator('#round-banner').isVisible()) && await page.locator('#text').isVisible());

    // Layout: the timeline drawer is open until the reviewer closes it (people could not find the tracks behind a closed
    // drawer); T toggles it, the page remembers, and with it closed the picture gets the room.
    await page.evaluate(() => localStorage.removeItem('vk-review:timeline-open'));
    await page.goto(base + '&t=1');
    await page.waitForFunction(() => document.querySelector('#time').textContent.startsWith('00:01.00'));
    ok('the top bar names the film', (await page.locator('#project-name').textContent()) === 'UI 测试片');
    const share = () => page.evaluate(() => { const b = document.querySelector('#box').getBoundingClientRect(); return b.width * b.height / (innerWidth * innerHeight); });
    ok('the timeline is open on a first visit', await page.locator('#assembly-grid').isVisible());
    const openShare = await share();
    await page.keyboard.press('t');
    await page.waitForTimeout(100);
    const closedShare = await share();
    ok('T closes the timeline and the picture takes over 40% of the window', closedShare > .4 && closedShare >= openShare && !(await page.locator('#assembly-grid').isVisible()));
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#time').textContent.startsWith('00:01.00'));
    ok('the closed timeline is remembered', !(await page.locator('#assembly-grid').isVisible()));
    await page.keyboard.press('t');
    await page.waitForTimeout(100);
    ok('T opens it again', await page.locator('#assembly-grid').isVisible());
    await page.keyboard.press('t');
    ok('no mix button without a mix profile', !(await page.locator('#mix-toggle').isVisible()));
    await page.keyboard.press('?');
    ok('? shows the shortcut card', await page.locator('#shortcuts').isVisible());
    await page.keyboard.press('Escape');
    ok('Esc closes it', !(await page.locator('#shortcuts').isVisible()));

    // The list follows the playhead, folds long notes, and deletion can be undone.
    for (const [t, text] of [[3, '第一条'], [6, '第二条\n第二行\n第三行\n第四行\n第五行\n第六行'], [9, '第三条']]) {
        await page.click('#notes-tab');
        await page.locator('#track').click({ position: { x: await page.locator('#track').evaluate(e => e.clientWidth) * t / 20, y: 11 } });
        await page.keyboard.press('m');
        for (const [i, line] of text.split('\n').entries()) { if (i) await page.keyboard.press('Shift+Enter'); await page.keyboard.type(line); }
        if (t === 6) ok('the note box grows with its text', await page.locator('#text').evaluate(e => e.clientHeight > 120));
        await page.keyboard.press('Enter');
    }
    await page.waitForFunction(() => document.querySelectorAll('.note').length === 3);
    await page.locator('#track').click({ position: { x: await page.locator('#track').evaluate(e => e.clientWidth) * 6.5 / 20, y: 11 } });
    await page.waitForTimeout(100);
    ok('the note under the playhead is highlighted', (await page.locator('.note.cur .m').textContent()).startsWith('第二条'));
    ok('long notes fold with a 展开 control', await page.locator('.note.cur .more').isVisible());
    await page.locator('.note.cur .more').click();
    ok('展开 shows the whole note', await page.locator('.note.cur').evaluate(e => e.classList.contains('open')));
    await page.locator('.note').last().locator('.x').click();
    await page.waitForFunction(() => document.querySelectorAll('.note').length === 2);
    ok('deleting shows an undo toast', await page.locator('#toast').isVisible());
    await page.click('#undo');
    await page.waitForFunction(() => document.querySelectorAll('.note').length === 3);
    ok('undo restores the note with its time', (await page.locator('.note').last().locator('.t').textContent()) === '0:09');
    ok('the tab shows the note count', (await page.locator('#notes-count').textContent()) === '3');

    // Narrow windows: the browser pane and a phone.
    await page.setViewportSize({ width: 900, height: 700 });
    await page.waitForTimeout(150);
    ok('at 900px the picture keeps a usable size', await page.locator('#box').evaluate(e => e.getBoundingClientRect().width) >= 520);
    ok('at 900px nothing overflows sideways', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    ok('at phone width nothing overflows sideways', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.click('#more-toggle');
    await page.selectOption('#language', 'en');
    await page.waitForFunction(() => document.documentElement.lang === 'en' && document.querySelectorAll('.note').length === 3);
    ok('the standalone page switches languages without losing local notes', await page.textContent('#save') === 'Save');
    ok('the English toolbar fits at phone width', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    ok('no JavaScript exceptions', errors.length === 0);
    console.log(`${passed} checks passed`);
} finally {
    await browser?.close(); server.closeAllConnections?.(); await new Promise(r => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
}
