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
    { id: 'line-b', text: '第二句声音', at: 1.205, start: 1.3, end: 1.7, dur: .4, wav_dur: .6, file: 'b.wav', take: 'take-one' },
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
    ok('picking a result leaves the notes open', await page.locator('#notes-pane').isVisible() && !(await page.locator('#inspect-pane').isVisible()));
    await page.selectOption('#timeline-zoom', '2');
    const dims = await page.locator('#timeline-scroll').evaluate(e => ({ scroll: e.scrollWidth, width: e.clientWidth, left: e.scrollLeft }));
    ok('showing 2 of 10 seconds expands the timeline around the playhead', Math.abs(dims.scroll - dims.width * 5) < 5 && dims.left > 0);
    const timeline = page.locator('#timeline-scroll');
    const view = () => timeline.evaluate(e => ({ width: e.clientWidth, full: e.scrollWidth, left: e.scrollLeft, x: e.getBoundingClientRect().left, y: e.getBoundingClientRect().top }));
    await page.selectOption('#timeline-zoom', { label: '显示全片' });
    const fit = await view();
    await page.click('#timeline-zoom-in');
    const enlarged = await view();
    await page.click('#timeline-zoom-out');
    const reduced = await view();
    ok('visible zoom buttons enlarge and shrink the time scale', fit.left === 0 && fit.full === fit.width && enlarged.full > fit.full && reduced.full < enlarged.full);
    await page.selectOption('#timeline-zoom', '2');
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
    ok('a length between the steps is named', /^显示 [\d.]+ 秒$/.test(await page.locator('#timeline-zoom').evaluate(e => e.selectedOptions[0].textContent)));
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
    await page.click('#inspect-tab');
    await page.getByRole('button', { name: '放大到此片段' }).click();
    const fitted = await view();
    const visibleSeconds = 10 * fitted.width / fitted.full;
    ok('fit selected voice clip with room at its edges', visibleSeconds > .5 && visibleSeconds < .65);
    await page.fill('#assembly-search', 'm');
    ok('typing M in search does not switch to notes', await page.locator('#inspect-pane').isVisible());
    await page.locator('#assembly-canvas').focus(); await page.keyboard.press('m');
    ok('M starts a note without closing the details', await page.locator('#inspect-pane').isVisible() && await page.locator('#text').evaluate(e => e === document.activeElement));
    await page.locator('#assembly-canvas').focus(); await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('#time').textContent.startsWith('00:04.22'));
    ok('frame step still uses the output frame rate', true);
    await page.click('#play');
    await page.waitForFunction(() => document.querySelector('#audio').currentTime > 4.5);
    await page.click('#play');
    ok('synchronized audio playback remains functional', await page.locator('#audio').evaluate(e => e.paused && e.currentTime > 4.5));

    // A click on a clip names it for the note being written. The rail stays where it is.
    await page.click('#notes-tab');
    await page.evaluate(() => { window.picks = []; addEventListener('vk-clip-picked', e => picks.push(e.detail && e.detail.ref)); });
    await page.selectOption('#timeline-zoom', { label: '显示全片' });
    const laneAt = async (name, seconds) => {
        const lane = await page.locator('.lane-label').filter({ hasText: name }).first().boundingBox(), track = await page.locator('#assembly-canvas').boundingBox();
        await page.mouse.click(track.x + track.width * seconds / 10, lane.y + lane.height * .6);
    };
    await laneAt('镜头', 6); await laneAt('配乐', 6);
    const picks = await page.evaluate(() => window.picks);
    ok('a shot can be the subject of a note, the music bed cannot', picks.length === 2 && picks[0] === 'shots/shot-b' && picks[1] === null);
    ok('clicking clips keeps the notes open', await page.locator('#notes-pane').isVisible());

    // The scroll bar over the ruler: the film from edge to edge, with the stretch shown below as its thumb.
    const barParts = () => page.evaluate(() => {
        const box = id => { const r = document.getElementById(id).getBoundingClientRect(); return { left: r.left, width: r.width, y: r.top + r.height / 2 }; };
        return { axis: box('track'), track: box('timeline-bar-track'), thumb: box('timeline-thumb'), shown: getComputedStyle(document.getElementById('timeline-bar')).visibility === 'visible', top: document.getElementById('assembly-canvas').getBoundingClientRect().top };
    });
    const clock = () => page.locator('#time').textContent();
    // The thumb is redrawn a frame after the tracks move.
    const settledBar = async () => {
        await page.waitForFunction(() => {
            const e = document.querySelector('#timeline-scroll'), t = document.querySelector('#timeline-bar-track').getBoundingClientRect(), b = document.querySelector('#timeline-thumb').getBoundingClientRect();
            return getComputedStyle(document.getElementById('timeline-bar')).visibility === 'visible' && Math.abs((b.left - t.left) / t.width - e.scrollLeft / e.scrollWidth) < .003 && Math.abs(b.width / t.width - e.clientWidth / e.scrollWidth) < .003;
        });
        return barParts();
    };
    await page.waitForTimeout(250);   // the clicks above moved the playhead, and the timeline goes to it within a tenth of a second
    await page.waitForFunction(() => getComputedStyle(document.getElementById('timeline-bar')).visibility === 'hidden');
    const all = await barParts();
    ok('with the whole film shown there is nothing to scroll', !all.shown);
    await page.selectOption('#timeline-zoom', '2');
    let bar = await settledBar();
    const time = await clock();
    ok('the scroll bar spans the same width as the chapters', bar.shown && Math.abs(bar.track.left - bar.axis.left) < 1 && Math.abs(bar.track.width - bar.axis.width) < 1);
    ok('zooming does not move the tracks up or down', bar.top === all.top);
    ok('nothing is drawn over the chapters any more', await page.locator('#track-view').count() === 0);
    await page.mouse.click(bar.track.left + bar.track.width * .1, bar.track.y);
    bar = await settledBar();
    ok('a press beside the thumb brings it there', Math.abs(bar.thumb.left - bar.track.left) < 2);
    await page.mouse.move(bar.thumb.left + 10, bar.thumb.y); await page.mouse.down();
    await page.mouse.move(bar.thumb.left + 10 + bar.track.width * .5, bar.thumb.y + 60, { steps: 5 }); await page.mouse.up();
    const dragged = await settledBar();
    ok('dragging the thumb moves the tracks by the same stretch of film', Math.abs(dragged.thumb.left - bar.thumb.left - bar.track.width * .5) < 2);
    await page.mouse.move(dragged.thumb.left + 10, dragged.thumb.y); await page.mouse.down();
    await page.mouse.move(dragged.thumb.left + 5000, dragged.thumb.y, { steps: 3 }); await page.mouse.up();
    bar = await settledBar();
    ok('it stops at the end of the film', Math.abs(bar.thumb.left + bar.thumb.width - bar.track.left - bar.track.width) < 2);
    await page.locator('#timeline-bar-track').focus(); await page.keyboard.press('Home');
    ok('the keyboard scrolls it too', Math.abs((await settledBar()).thumb.left - bar.track.left) < 2);
    await page.keyboard.press('ArrowRight');
    ok('an arrow scrolls the timeline a little', (await settledBar()).thumb.left > bar.track.left + 5);
    ok('scrolling never moves the playhead', await clock() === time);
    await page.locator('#timeline-bar-track').blur();

    // The view follows playback until the reviewer scrolls it, then again from the next jump or play.
    await page.selectOption('#timeline-zoom', { label: '显示全片' });
    const left = () => timeline.evaluate(e => e.scrollLeft);
    const head = () => page.evaluate(() => document.querySelector('#locate-playhead').hidden);
    await page.selectOption('#timeline-zoom', '2');
    const start = await left();
    await page.click('#play');
    await page.waitForFunction(from => document.querySelector('#timeline-scroll').scrollLeft > from + 100, start);
    ok('the timeline turns the page during playback', await head());
    await timeline.evaluate(e => { e.scrollLeft = 0; });
    await page.waitForTimeout(500);
    ok('a timeline scrolled by hand stays put and offers the way back', await left() === 0 && !(await head()));
    await page.click('#play');
    await page.waitForTimeout(250);
    ok('pausing does not pull it back', await left() === 0);
    await page.keyboard.press('Home');
    await page.locator('#assembly-canvas').focus(); await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('#locate-playhead').hidden);
    ok('a jump brings the playhead back into view', await left() > 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth + 1);
    ok('narrow layout avoids horizontal page overflow', true);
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
    // Every jump shows this status for a moment. A row that wrapped for it threw the axis up and shrank the picture.
    const jumps = [], viewport = page.viewportSize();
    await page.evaluate(() => {   // a project with notes and a mix has these in the row too
        document.querySelector('#note-pos').textContent = '3 / 12';
        for (const id of ['note-nav', 'mix-wrap']) document.getElementById(id).hidden = false;
    });
    for (let width = 821; width <= 1400; width += 20) {
        await page.setViewportSize({ width, height: 900 });
        const [shown, empty] = await page.evaluate(() => {
            const status = document.querySelector('#audio-status'), text = status.textContent, height = () => document.querySelector('#row').offsetHeight;
            const shown = text && height(); status.textContent = '';
            const empty = height(); status.textContent = text;
            return [shown, empty];
        });
        if (shown !== empty) jumps.push(`${width}: ${empty} → ${shown}`);
    }
    await page.setViewportSize(viewport);
    assert.deepEqual(jumps, [], 'the playback row keeps its height while audio loads');
    ok('the playback row keeps its height while audio loads', true);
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
    // P0-1: paused page must not spin rAF or reallocate the timeline canvas backing store
    const idleCheck = await page.evaluate(() => new Promise(resolve => {
        const tl = document.getElementById('assembly-canvas');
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
    ok('paused review page does not spin rAF or reallocate the timeline canvas', idleCheck.rafCalls === 0 && idleCheck.widthSets === 0);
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

    // A second page: how the timeline looks, and how it stands beside notes and other panels.
    const tab = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1400, height: 900 } });
    tab.on('pageerror', e => errors.push(e.message));
    await tab.addInitScript(() => {
        window.ready = 0; window.refuse = null;
        addEventListener('vk-script', () => { window.ready++; });
        addEventListener('vk-note-edit', e => { if (window.refuse === null) return; window.sent = e.detail.edit; e.stopImmediatePropagation(); if (window.refuse) e.preventDefault(); });
    });
    await tab.goto(url);
    await tab.waitForFunction(() => document.querySelector('#mix-summary')?.textContent.includes('3 段配音'));
    await tab.selectOption('#timeline-zoom', { label: '显示全片' });

    // line-b starts at 1.205 s, between two frames, and the picture shows the one before it.
    await tab.fill('#assembly-search', '第二句声音'); await tab.locator('#search-results button').click();
    await tab.click('#inspect-tab');
    await tab.waitForFunction(() => document.querySelector('#now-time').textContent.startsWith('00:01.2'));
    ok('a line that starts between two frames is under the playhead once picked', (await tab.locator('#active-clips').textContent()).includes('第二句声音'));

    // The page can refuse a proposal while another note is unfinished. The new wording must still be there afterwards.
    await tab.getByRole('button', { name: '改文字', exact: true }).click();
    const wording = tab.locator('.edit-box textarea');
    await wording.fill('第二句的新写法');
    await tab.evaluate(() => { window.refuse = true; });
    await tab.getByRole('button', { name: '提交改动' }).click();
    ok('a refused proposal keeps its text box open', await wording.isVisible() && await wording.inputValue() === '第二句的新写法');
    await tab.evaluate(() => { window.refuse = false; });
    await tab.getByRole('button', { name: '提交改动' }).click();
    ok('an accepted proposal closes its text box', await wording.isHidden());

    // Wording that has not been sent outlives everything that draws the details again.
    const asks = () => tab.evaluate(() => !dispatchEvent(new Event('beforeunload', { cancelable: true })));
    const pick = async text => { await tab.fill('#assembly-search', text); await tab.locator('#search-results button').first().click(); };
    const setTitle = async (label, end) => {
        await tab.evaluate(([label, end]) => {
            const film = document.getElementById('frame').contentWindow, tracks = film.__reviewDetails.tracks.filter(t => t.id !== 'titles');
            if (label) tracks.push({ id: 'titles', label: '标题', kind: 'text', clips: [{ id: 'title-a', label, start: 4, end }] });
            film.__reviewDetails = { ...film.__reviewDetails, tracks };
        }, [label, end]);
        await tab.waitForTimeout(250);
    };
    const reword = tab.getByRole('button', { name: '改文字', exact: true });
    ok('sent wording does not hold up leaving the page', !await asks());
    await setTitle('原来的标题', 8);
    await pick('原来的标题');
    await reword.click();
    ok('an opened text box holds nothing up yet', !await asks());
    const reload = async () => {
        await tab.evaluate(() => { const film = document.getElementById('frame').contentWindow; film.__reviewDetails = { ...film.__reviewDetails }; });
        await tab.waitForTimeout(250);
    };
    await reload();
    ok('and stays open, with the keys, when the timeline reloads', await wording.isVisible() && await wording.evaluate(e => e === document.activeElement));
    await wording.fill('标题的新写法');
    await wording.evaluate(e => { e.setSelectionRange(2, 2); window.typedIn = e; });
    ok('leaving with unsent wording asks first', await asks());
    await reload();
    ok('a timeline that reloads the same clip leaves the text box alone', await wording.evaluate(e => e === window.typedIn && e === document.activeElement && e.selectionStart === 2));
    await setTitle('改过的标题', 9);
    ok('a clip that changed gets new details around the same wording', (await tab.locator('#clip-detail').textContent()).includes('改过的标题') &&
        await wording.isVisible() && await wording.inputValue() === '标题的新写法' && await wording.evaluate(e => e === document.activeElement && e.selectionStart === 2));
    await pick('第二句声音');
    ok('another clip has its own wording', !await wording.isVisible() && await asks());
    await pick('改过的标题');
    ok('and coming back finds the first one', await wording.isVisible() && await wording.inputValue() === '标题的新写法');
    await tab.evaluate(() => { window.refuse = false; });
    await tab.getByRole('button', { name: '提交改动' }).click();
    ok('it is sent against what the clip says now', await tab.evaluate(() => window.sent?.from === '改过的标题' && window.sent?.to === '标题的新写法') && await wording.isHidden() && !await asks());
    await tab.evaluate(() => { window.refuse = null; });
    await reword.click(); await wording.fill('不要了');
    await tab.locator('.edit-box').getByRole('button', { name: '取消', exact: true }).click();
    await pick('第二句声音'); await pick('改过的标题');
    ok('cancelled wording is gone', !await wording.isVisible() && !await asks());
    await reword.click(); await wording.fill('这一条的片段没了');
    await setTitle();
    ok('wording for a clip that is gone cannot hold up leaving', !await asks());
    await pick('第二句声音');
    await tab.evaluate(() => { window.refuse = null; });

    const pixels = (x, y, w, h) => tab.evaluate(([x, y, w, h]) => {
        const c = document.querySelector('#assembly-canvas');
        return { data: [...c.getContext('2d').getImageData(x, y, w, h).data], width: c.width };
    }, [x, y, w, h].map(Math.round));
    const strip = await tab.locator('#assembly-canvas').boundingBox();
    const shotTop = Math.round((await tab.locator('.lane-label').filter({ hasText: '镜头' }).boundingBox()).y - strip.y);
    // Away from tick marks, labels and clip edges. The separator is the first row of a lane.
    const column = (await pixels(strip.width * .67, 0, 1, shotTop + 1)).data.filter((_, i) => i % 4 === 3);
    ok('lane names line up with the lanes', column.at(-1) > 0 && column.at(-2) === 0);
    const [edge] = (await pixels(strip.width * .67, shotTop + 4, 1, 1)).data, [fill] = (await pixels(strip.width * .67, shotTop + 8, 1, 1)).data;
    ok('a shot has an edge, a faint one', edge - fill >= 18 && edge - fill <= 28);

    // A note just right of 0:00 sits below the digits.
    const inkRows = async () => {
        const { data } = await pixels(4, 0, 30, shotTop), rows = [];
        for (let y = 0; y < shotTop; y++) if (Array.from({ length: 30 }, (_, x) => data[(y * 30 + x) * 4 + 3]).some(a => a > 60)) rows.push(y);
        return rows;
    };
    await tab.click('#notes-tab');
    await tab.locator('#assembly-canvas').click({ position: { x: 16, y: 6 } });
    await tab.waitForFunction(() => /^00:00\.[01]/.test(document.querySelector('#time').textContent));
    await tab.fill('#text', '开头的意见'); await tab.keyboard.press('Enter'); await tab.locator('.note').first().waitFor();
    await tab.keyboard.press(']');   // the playhead is a line over the whole ruler: move it to the next cut
    await tab.waitForTimeout(250);
    const rows = await inkRows(), gap = rows.findIndex((y, i) => i && y - rows[i - 1] > 1);
    ok('a note in the ruler leaves the time readable', gap > 0 && rows[gap] - rows[gap - 1] >= 4);

    // A film without narration or chapters still says when its timeline is there and when its length changes.
    const silent = await browser.newPage({ locale: 'zh-CN' });
    await silent.addInitScript(() => { window.ready = 0; addEventListener('vk-script', () => { window.ready++; }); });
    await silent.goto(url.replace(/&audio=.*$/, ''));
    await silent.waitForFunction(() => window.ready > 0, null, { timeout: 5000 }).catch(() => {});
    ok('a film without narration announces its timeline once', await silent.evaluate(() => window.ready) === 1);
    await silent.close();

    // 1600×900 zoomed to 150%.
    await tab.setViewportSize({ width: 1067, height: 600 });
    await tab.waitForTimeout(250);
    const layout = () => tab.evaluate(() => {
        const box = s => document.querySelector(s).getBoundingClientRect();
        return { row: box('#row').height, grid: box('#assembly-grid').height, search: box('#timeline-search').width, input: box('#assembly-search'), main: box('#main') };
    });
    const small = await layout();
    ok('in a small window the controls take one row and the tracks scroll', small.row < 50 && small.grid <= 600 * .24 + 1 && small.search <= 30);
    await tab.click('#timeline-search');
    const typing = await layout();
    ok('the search box opens over the row', typing.input.width >= 160 && typing.input.left >= typing.main.left && typing.input.right <= typing.main.right && typing.row === small.row);
    await tab.fill('#assembly-search', '月亮镜头'); await tab.locator('#search-results button').click();
    await tab.waitForFunction(() => document.querySelector('#time').textContent.startsWith('00:04.00'));
    ok('search works from the small box and closes after a pick', (await layout()).input.width <= 30);
    await tab.close();
    ok('no JavaScript exceptions throughout inspection', errors.length === 0);
    console.log(`${passed} checks passed`);
} finally {
    await browser?.close(); server.closeAllConnections?.(); await new Promise(r => server.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
}
