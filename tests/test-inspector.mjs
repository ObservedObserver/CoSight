// Integration checks for source/film clocks, audio placement, seams, search and read-only UI.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { UI_FILES } from '../scripts/lib/i18n.mjs';
import { buildReviewData } from '../scripts/lib/review-data.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const kit = path.resolve(here, '..');
const nm = fs.realpathSync(path.join(here, 'fixture/node_modules'));
const req = createRequire(path.join(nm, 'package.json'));
const { chromium } = req('playwright-core');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-inspector-'));
fs.symlinkSync(nm, path.join(dir, 'node_modules'));
fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
function wav(file, seconds) {
    const rate = 8000, n = Math.round(rate * seconds), b = Buffer.alloc(44 + n * 2);
    b.write('RIFF'); b.writeUInt32LE(b.length - 8, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i * Math.PI * 2 * 220 / rate) * 12000), 44 + i * 2);
    fs.writeFileSync(path.join(dir, file), b);
}
const json = (name, data) => fs.writeFileSync(path.join(dir, name), JSON.stringify(data));
wav('mix.wav', 10); wav('a.wav', .8); wav('b.wav', .6); wav('c.wav', .5);
const lines = [
    { id: 'line-a', text: '第一句声音', at: .4, start: .6, end: 1, dur: .4, wav_dur: .8, file: 'a.wav', take: 'take-one' },
    { id: 'line-b', text: '第二句声音', at: 1.2, start: 1.3, end: 1.7, dur: .4, wav_dur: .6, file: 'b.wav', take: 'take-one' },
    { id: 'line-c', text: '不同录音的月亮', at: 4.2, start: 4.3, end: 4.6, dur: .3, wav_dur: .5, file: 'c.wav', take: 'take-two' },
];
json('voice.json', { speed: 2, lines }); json('meta.json', { lines: lines.map(l => ({ ...l, who: l.id === 'line-c' ? 'T' : 'N' })) });
const cfg = { dir, query: { comp: 'test' }, speed: 2, review: { profiles: [{ audio: 'mix.wav', voice: 'voice.json', meta: 'meta.json', music: 'mix.wav', query: { comp: 'test' } }] } };
let browser;
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wav': 'audio/wav' };
const server = http.createServer((q, s) => {
    const pathname = new URL(q.url, 'http://localhost').pathname;
    const file = path.join(dir, pathname === '/' ? 'index.html' : pathname);
    if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { s.writeHead(404); s.end(); return; }
    s.setHeader('content-type', mime[path.extname(file)] || 'application/octet-stream'); fs.createReadStream(file).pipe(s);
});
let passed = 0;
function ok(name, condition) { assert.ok(condition, name); passed++; console.log('ok  ' + name); }
try {
    const file = await buildReviewData(cfg, path.join(dir, 'mix.wav'));
    const data = JSON.parse(fs.readFileSync(path.join(dir, file)));
    const clips = data.tracks.filter(t => t.kind === 'voice').flatMap(t => t.clips);
    ok('audio block uses file placement, not the spoken-word start', clips[0].start === .4 && Math.abs(clips[0].end - 1.2) < .001 && clips[0].speechStart === .6);
    ok('same take boundary is not marked as a recording seam', !clips[1].seam && clips[2].seam);
    ok('all audio waveforms are decoded', clips.every(c => c.wave.peaks.length > 0));
    const mismatchFile = await buildReviewData({ ...cfg, speed: 1 }, path.join(dir, 'mix.wav'));
    const mismatch = JSON.parse(fs.readFileSync(path.join(dir, mismatchFile)));
    ok('speed mismatch hides misleading segments', mismatch.tracks.length === 0 && mismatch.warningMessages.some(([key]) => key === 'data.speed'));
    const missing = await buildReviewData(cfg, path.join(dir, 'other.wav'));
    ok('unknown mixes do not borrow another mix’s segments', JSON.parse(fs.readFileSync(path.join(dir, missing))).tracks.length === 0);
    for (const name of UI_FILES) fs.copyFileSync(path.join(kit, 'templates', name), path.join(dir, name));
    fs.writeFileSync(path.join(dir, 'index.html'), `<!doctype html><body><div id="frame-time"></div><script>
    const fps=Number(new URLSearchParams(location.search).get('fps')||30);
    window.__director={ready:true,fps,totalFrames:20*fps,width:640,height:360,cuts:[8,12],lead:0,setFrame:async f=>{document.getElementById('frame-time').textContent=String(f);}};
    window.__reviewDetails={title:'Inspector test',clock:'source',layers:[{label:'文字',source:'fixture'}],tracks:[{id:'shots',label:'镜头',kind:'shot',clips:[{id:'shot-a',label:'开场',start:0,end:8,kind:'shot'},{id:'shot-b',label:'月亮镜头',start:8,end:20,kind:'shot'}]}]};
    </script>`);
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1400, height: 900 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    const url = `${origin}/vk-review.html?page=comp%3Dtest&fps=30&outfps=60&audio=/mix.wav&details=${file}`;
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('#mix-summary')?.textContent.includes('3 段配音'));
    await page.waitForSelector('#assembly-grid', { state: 'visible' });   // the timeline drawer is open until the reviewer closes it
    await page.fill('#assembly-search', '月亮镜头');
    await page.locator('#search-results button').click();
    await page.waitForFunction(() => document.querySelector('#time').textContent.startsWith('00:04.00'));
    ok('source 8 s maps to finished-film 4 s at 2×', (await page.locator('#clip-detail').textContent()).includes('00:04.00 – 00:10.00'));
    await page.fill('#assembly-search', '不同录音'); await page.locator('#search-results button').click();
    await page.waitForFunction(() => document.querySelector('#time').textContent.startsWith('00:04.20'));
    ok('audio times remain on the film clock (no double speed conversion)', (await page.locator('#clip-detail').textContent()).includes('00:04.20 – 00:04.70'));
    await page.selectOption('#timeline-zoom', '32');
    const dims = await page.locator('#timeline-scroll').evaluate(e => ({ scroll: e.scrollWidth, width: e.clientWidth, left: e.scrollLeft }));
    ok('zoom expands timeline and centers the playhead', dims.scroll >= dims.width * 31 && dims.left > 0);
    const timeline = page.locator('#timeline-scroll');
    const view = () => timeline.evaluate(e => ({ width: e.clientWidth, full: e.scrollWidth, left: e.scrollLeft, x: e.getBoundingClientRect().left, y: e.getBoundingClientRect().top }));
    await page.click('#timeline-fit');
    const fit = await view();
    await page.click('#timeline-zoom-in');
    const enlarged = await view();
    await page.click('#timeline-zoom-out');
    const reduced = await view();
    ok('visible zoom buttons enlarge and shrink the time scale', fit.left === 0 && fit.full === fit.width && enlarged.full > fit.full && reduced.full < enlarged.full);
    await page.selectOption('#timeline-zoom', '4');
    const beforeWheel = await view();
    const pointerX = Math.round(beforeWheel.width * .72);
    const pointer = { clientX: Math.round(beforeWheel.x) + pointerX, clientY: Math.round(beforeWheel.y) + 12 };
    const timeAtPointer = geometry => 10 * (geometry.left + pointer.clientX - geometry.x) / geometry.full;
    for (const modifier of ['ctrlKey', 'metaKey']) {
        const before = await view();
        await page.locator('#assembly-canvas').dispatchEvent('wheel', { ...pointer, [modifier]: true, deltaY: -100, bubbles: true, cancelable: true });
        await page.waitForFunction(full => document.querySelector('#timeline-scroll').scrollWidth > full, before.full);
        const after = await view();
        ok(modifier + ' wheel magnifies around the time under the pointer', Math.abs(timeAtPointer(before) - timeAtPointer(after)) < .02);
    }
    const beforePan = await view();
    await page.mouse.move(pointer.clientX, pointer.clientY);
    await page.mouse.wheel(85, 0);
    await page.waitForFunction(left => document.querySelector('#timeline-scroll').scrollLeft > left + 20, beforePan.left);
    const afterPan = await view();
    ok('horizontal wheel pans with the scale and playback position unchanged',
        afterPan.full === beforePan.full && (await page.locator('#time').textContent()).startsWith('00:04.20'));
    await page.mouse.move(pointer.clientX, pointer.clientY);
    await page.mouse.down();
    await page.mouse.move(pointer.clientX - 70, pointer.clientY, { steps: 5 });
    await page.mouse.up();
    const afterDrag = await view();
    ok('drag pans without seeking', afterDrag.left > afterPan.left + 40 && (await page.locator('#time').textContent()).startsWith('00:04.20'));
    await page.mouse.click(pointer.clientX, pointer.clientY);
    await page.waitForFunction(() => !document.querySelector('#time').textContent.startsWith('00:04.20'));
    const display = (await page.locator('#time').textContent()).split(' / ')[0];
    const [minutes, seconds] = display.split(':').map(Number);
    ok('a ruler click after a drag still seeks to the visible time', Math.abs(minutes * 60 + seconds - timeAtPointer(afterDrag)) < .015);
    await page.click('#assembly-search');   // results close after a pick; focusing the box reopens them
    await page.locator('#search-results button').click();
    await page.waitForFunction(() => document.querySelector('#time').textContent.startsWith('00:04.20'));
    await page.getByRole('button', { name: '放大到此片段' }).click();
    const fitted = await view();
    const visibleSeconds = 10 * fitted.width / fitted.full;
    ok('fit selected voice clip with room at its edges', visibleSeconds > .5 && visibleSeconds < .65);
    await page.fill('#assembly-search', 'm');
    ok('typing M in search does not switch to notes', await page.locator('#inspect-pane').isVisible());
    await page.locator('#assembly-canvas').focus(); await page.keyboard.press('m');
    ok('M opens notes from the inspector', await page.locator('#notes-pane').isVisible() && await page.locator('#text').evaluate(e => e === document.activeElement));
    await page.click('#inspect-tab');
    await page.locator('#assembly-canvas').focus(); await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('#time').textContent.startsWith('00:04.22'));
    ok('frame step still uses the output frame rate', true);
    await page.click('#play');
    await page.waitForFunction(() => document.querySelector('#audio').currentTime > 4.5);
    await page.click('#play');
    ok('synchronized audio playback remains functional', await page.locator('#audio').evaluate(e => e.paused && e.currentTime > 4.5));
    await page.setViewportSize({ width: 390, height: 844 });
    ok('narrow layout avoids horizontal page overflow', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.route('**/' + file, route => route.fulfill({ status: 404 })); await page.reload();
    await page.waitForFunction(() => document.querySelector('#inspect-status')?.textContent.includes('不可用'));
    ok('missing detail data leaves the player usable', await page.locator('#play').isVisible());
    // Slow media must start after buffering without losing the user's play gesture.
    let releaseAudio;
    const delayed = new Promise(resolve => { releaseAudio = resolve; });
    await page.route('**/slow.wav', async route => { await delayed; await route.fulfill({ contentType: 'audio/wav', body: fs.readFileSync(path.join(dir, 'mix.wav')) }); });
    await page.goto(url.replace('/mix.wav', '/slow.wav') + '&t=2', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#time').textContent.startsWith('00:02.00'));
    await page.click('#play');
    await page.waitForTimeout(350);
    ok('picture waits for delayed audio instead of silently playing ahead', (await page.locator('#time').textContent()).startsWith('00:02.00'));
    await page.click('#play'); // abort a pending play promise
    releaseAudio();
    await page.waitForFunction(() => document.querySelector('#audio').readyState >= 3);
    ok('pause during loading does not permanently disable audio', !(await page.locator('#audio-retry').isVisible()) && await page.locator('#audio').evaluate(e => e.paused));
    await page.click('#play');
    await page.waitForFunction(() => document.querySelector('#audio').currentTime > 2.2);
    ok('delayed audio resumes at the requested position', true);
    await page.click('#play');
    let releaseAuto;
    const autoDelayed = new Promise(resolve => { releaseAuto = resolve; });
    await page.route('**/auto.wav', async route => { await autoDelayed; await route.fulfill({ contentType: 'audio/wav', body: fs.readFileSync(path.join(dir, 'mix.wav')) }); });
    await page.goto(url.replace('/mix.wav', '/auto.wav') + '&t=3', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#time').textContent.startsWith('00:03.00'));
    await page.click('#play'); releaseAuto();
    await page.waitForFunction(() => document.querySelector('#audio').currentTime > 3.2);
    ok('play before canplay automatically starts audio once it arrives', (await page.locator('#time').textContent()).startsWith('00:03.'));
    await page.click('#play');
    // A missing file may be served as HTML by a dev server, including malformed quote URLs.
    let repaired = false;
    await page.route('**/broken.wav*', route => route.fulfill(repaired
        ? { contentType: 'audio/wav', body: fs.readFileSync(path.join(dir, 'mix.wav')) }
        : { contentType: 'text/html', body: '<!doctype html><body>SPA fallback</body>' }));
    await page.goto(url.replace('/mix.wav', encodeURIComponent('/broken.wav\'')));
    await page.waitForFunction(() => document.querySelector('#warn').textContent.includes('返回了网页'));
    await page.click('#play');
    ok('HTML masquerading as audio is diagnosed and cannot silently play', (await page.locator('#play').textContent()).includes('播放') && await page.locator('#audio-retry').isVisible());
    repaired = true;
    await page.click('#audio-retry');
    await page.waitForFunction(() => document.querySelector('#audio').currentTime > .2);
    ok('retry recovers audio after the underlying request is repaired', !(await page.locator('#audio-retry').isVisible()) && !(await page.locator('#warn').textContent()));
    await page.goto(url.replace('/mix.wav', '/not-found.wav'));
    await page.waitForFunction(() => document.querySelector('#warn').textContent.includes('HTTP 404'));
    ok('missing files show the HTTP failure', true);
    await page.goto(url.replace('&audio=/mix.wav', ''));
    await page.waitForFunction(() => document.querySelector('#time').textContent.endsWith('00:10.00'));
    // P0-1: paused page must not spin rAF or reallocate the track canvas backing store
    const idleCheck = await page.evaluate(() => new Promise(resolve => {
        const tl = document.getElementById('tl');
        let rafCalls = 0, widthSets = 0;
        const origRaf = window.requestAnimationFrame;
        window.requestAnimationFrame = function (...a) { rafCalls++; return origRaf.apply(this, a); };
        const desc = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, 'width');
        Object.defineProperty(tl, 'width', {
            configurable: true,
            get() { return desc.get.call(this); },
            set(v) { widthSets++; return desc.set.call(this, v); },
        });
        setTimeout(() => {
            window.requestAnimationFrame = origRaf;
            delete tl.width;
            resolve({ rafCalls, widthSets });
        }, 250);
    }));
    ok('paused review page does not spin rAF or reallocate track canvas', idleCheck.rafCalls === 0 && idleCheck.widthSets === 0);
    // P0-1: slow setFrame coalesces rapid seeks and never drops the final target frame
    const coalesced = await page.evaluate(async () => {
        const win = document.getElementById('frame').contentWindow;
        const origSet = win.__director.setFrame;
        const seen = [];
        win.__director.setFrame = async (f) => {
            seen.push(f);
            await new Promise(r => setTimeout(r, 45));
            return origSet(f);
        };
        for (let i = 0; i < 6; i++) window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowRight', key: 'ArrowRight', shiftKey: true }));
        await new Promise(r => setTimeout(r, 250));
        win.__director.setFrame = origSet;
        return { seen, rendered: Number(win.document.getElementById('frame-time').textContent) };
    });
    ok('rapid seeks while setFrame is busy coalesce and render the final frame', coalesced.rendered === 360 && coalesced.seen.length < 6);
    await page.click('#play');
    await page.waitForFunction(() => !document.querySelector('#time').textContent.startsWith('00:00.00'));
    ok('intentionally silent reviews still play', (await page.locator('#audio-status').textContent()).includes('未配置音频'));
    ok('no JavaScript exceptions throughout inspection', errors.length === 0);
    console.log(`${passed} checks passed`);
} finally {
    await browser?.close(); server.closeAllConnections?.(); await new Promise(r => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
}
