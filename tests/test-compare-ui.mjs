// Hosted review page, two CLI review rounds and a cold vk diff. Run from a checkout with the fixture's dependencies.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { viteOf } from '../scripts/lib/project-vite.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify, isDeepStrictEqual } from 'node:util';
import { useBrowsers } from '../scripts/lib/env.mjs';

const fixture = path.join(import.meta.dirname, 'fixture');
const kit = path.dirname(import.meta.dirname);
const origin = 'http://127.0.0.1:4699';
const exec = promisify(execFile);
let failures = 0;
function ok(name, cond, detail) {
    if (cond) return console.log('ok  ' + name);
    failures++;
    console.error('FAIL ' + name, detail ?? '');
}
const notes = [
    { id: 'change-b', t: 4.5, to: 4.8, text: '调整绿色镜头的底色' },
    { id: 'silent-a', t: 1, to: 1.3, text: '调整红方块的位置' },
    // A point note in C: even if the fallback note window overlaps another edit, this answer was declined.
    { id: 'declined-c', t: 7.4, text: '缩小第三个镜头的字' },
];
const modes = ['flip', 'side', 'wipe', 'diff'];

function replace(file, before, after) {
    const src = fs.readFileSync(file, 'utf8');
    if (!src.includes(before)) throw new Error('fixture changed: missing ' + before + ' in ' + file);
    fs.writeFileSync(file, src.replace(before, after));
}
function prepare(root, modules) {
    for (const entry of ['index.html', 'package.json', 'public', 'src', 'video-kit.json', 'vite.config.mjs']) {
        fs.cpSync(path.join(fixture, entry), path.join(root, entry), { recursive: true });
    }
    fs.symlinkSync(modules, path.join(root, 'node_modules'), 'dir');
    const config = path.join(root, 'vite.config.mjs');
    const plugin = new URL('../vite-plugin.mjs', import.meta.url).href;
    replace(config, 'export default defineConfig', `const kitPlugin = ${JSON.stringify(plugin)};
const { default: videoKit } = await import(kitPlugin);
export default defineConfig`);
    replace(config, 'plugins: [react()]', 'plugins: [react(), videoKit()]');
    const cfg = path.join(root, 'video-kit.json');
    fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfg)), url: origin, diff: false, thumbs: false }));
    // Both copies expose the frame they actually drew. The stock fixture's director only exposes a setter.
    const main = path.join(root, 'src/main.tsx');
    replace(main, 'ready: false, fps', "frame: Math.round(Number(P.get('t') || 0) * fps), ready: false, fps");
    replace(main, 'draw(f / fps);', 'draw(f / fps); director.frame = f;');

    // A short PCM mix lets the history check inspect the media element's selected checkpoint resource.
    const bytes = 12 * 8000 * 2;
    const wav = Buffer.alloc(44 + bytes);
    wav.write('RIFF'); wav.writeUInt32LE(36 + bytes, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(bytes, 40);
    fs.mkdirSync(path.join(root, 'out'));
    fs.writeFileSync(path.join(root, 'out/mix.wav'), wav);
}
async function json(url, options) {
    const r = await fetch(url, options);
    if (!r.ok) throw new Error(r.status + ' ' + url + ' ' + await r.text());
    return r.json();
}
const state = page => page.evaluate(() => window.__vkCompare.state());
const seconds = str => { const [m, s] = str.split(':').map(Number); return 60 * m + s; };
const time = async page => seconds(await page.locator('#time-cur').innerText());
const playing = async page => (await page.locator('#play').getAttribute('aria-label')).startsWith('暂停');
const boxOf = (page, id) => page.locator('#' + id).boundingBox();
async function focusPicture(page, id = 'frame', fraction = 0.8) {
    const r = await boxOf(page, id);
    await page.mouse.click(r.x + r.width * fraction, r.y + r.height * 0.7);
    ok('click focuses #' + id, await page.evaluate(() => document.activeElement.id) === id);
}
async function scrub(page, t) {
    const r = await boxOf(page, 'track');
    const x = seconds => r.x + seconds / 12 * r.width;
    const y = r.y + r.height / 2;
    await page.mouse.move(x(2), y); await page.mouse.down();
    await page.mouse.move(x(t), y, { steps: 6 }); await page.mouse.up();
}
async function openDetails(page, id) {
    if (!await page.locator('#' + id).evaluate(e => e.open)) await page.click('#' + id + ' > summary');
}
const framePair = page => page.evaluate(() => ['frame', 'frame-old'].map(id =>
    document.getElementById(id).contentWindow.__director.frame));
async function picture(page, id) {
    return page.locator('#' + id).evaluate(el => {
        const doc = el.contentDocument;
        const shot = doc.querySelector('#root > div > div');
        return { text: shot.textContent, color: el.contentWindow.getComputedStyle(shot).backgroundColor };
    });
}
async function coldDiff(page, url, vk) {
    const api = origin + '/__vk/diff?page=&round=2';
    const before = await json(api);
    ok('R2 starts with no cached result or running worker', before.status === 'none', before);

    // The page POSTs on a cold GET. Deliver a real in-progress GET from our CLI run as its first response.
    // Holding that snapshot also lets a fast fixture exercise the percentage before the next normal poll.
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const endpoint = '**/__vk/diff?**';
    await page.route(endpoint, async route => {
        const response = await gate;
        if (response) await route.fulfill({ response });
        else await route.abort();
    }, { times: 1 });
    let job;
    try {
        await Promise.all([
            page.waitForRequest(r => r.url().startsWith(origin + '/__vk/diff?') && r.method() === 'GET'),
            page.goto(url, { waitUntil: 'domcontentloaded' }),
        ]);
        const documentStart = await page.evaluate(() => performance.timeOrigin);
        job = vk('diff', '--json');
        let finished = false;
        job.then(() => { finished = true; }, () => { finished = true; });
        let first;
        for (;;) {
            const response = await page.request.get(api);
            first = await response.json();
            if (finished) await job; // surface a CLI error even if no lock was ever written
            if (finished || first.status === 'ready' || (first.status === 'building' && first.progress > 0)) {
                release(response);
                break;
            }
            await response.dispose();
            await delay(20);
        }
        const toggle = page.locator('#cmp-toggle');
        if (first.status === 'building') await page.waitForFunction(() => window.__vkCompare?.state().status === 'building');
        const label = await toggle.textContent();
        ok('building shows a disabled button with the reported progress', first.status === 'building' && first.progress > 0 &&
            await toggle.isVisible() && await toggle.isDisabled() && /正在.*第 1 轮.*比对/.test(label) &&
            label.includes(Math.round(first.progress * 100) + '%'), { first: first.status, progress: first.progress, label });
        const diff = JSON.parse((await job).stdout);
        await page.waitForFunction(() => window.__vkCompare?.state().status === 'ready', null, { timeout: 30000 });
        ok('the same R2 document enables comparison with the real hunk count', await toggle.isEnabled() &&
            await toggle.isVisible() && /和第 1 轮对比/.test(await toggle.innerText()) &&
            await toggle.locator('.n').innerText() === String(diff.hunks.length) &&
            await page.evaluate(() => performance.timeOrigin) === documentStart);
        return diff;
    } finally { release(); await job; }
}

async function layerChecks(page, diff) {
    // Replay a persistent strip in addition to the two real changes.
    const band = { ...diff.hunks[0], id: 'band-h1', b: [0, 12], notes: [], inScope: false };
    await page.route('**/__vk/diff?**', route => route.fulfill({ json: {
        status: 'ready', pair: { round: 1 }, diff: { ...diff, layers: { band: { hunks: [band], checks: {} } } },
    } }), { times: 1 });
    await page.evaluate(() => window.__vkCompare.reload());
    await page.waitForFunction(() => document.querySelector('.cmp-layers [data-layer="band"]'));
    await page.click('#changes-tab');
    const rows = async () => (await state(page)).changes;
    ok('local changes are the initial comparison layer', isDeepStrictEqual(await rows(), ['h1', 'h2']));
    await page.click('.cmp-layers [data-layer="band"]');
    ok('switching layers updates the list and the axis together', isDeepStrictEqual(await rows(), ['band-h1']) &&
        isDeepStrictEqual(await axisMarks(page), [true, true, true]));
    await page.click('.cmp-layers [data-layer="local"]');
    ok('returning to local changes restores the gap', isDeepStrictEqual(await rows(), ['h1', 'h2']) &&
        isDeepStrictEqual(await axisMarks(page), [true, false, true]));
    await page.evaluate(() => window.__vkCompare.reload());
}
async function panel(page, hunks) {
    await page.click('#cmp-toggle');
    await page.waitForFunction(() => window.__vkCompare.state().oldReady);
    ok('comparison opens the controls', await page.locator('#cmp-row').isVisible());
    ok('and the list of changes', await page.locator('#cmp-pane').isVisible() && await page.locator('#changes-tab em').innerText() === String(hunks.length) &&
        (await page.locator('#cmp-pane h2').innerText()).includes(hunks.length + ' 处'), await page.locator('#cmp-pane h2').innerText());
    const items = page.locator('#cmp-pane .cmp-item[data-hunk]');
    ok('one sidebar entry per change', isDeepStrictEqual(await items.evaluateAll(els => els.map(el => el.dataset.hunk)), hunks.map(h => h.id)));
    for (const h of hunks) {
        const item = page.locator('#cmp-pane .cmp-item[data-hunk="' + h.id + '"]');
        await item.locator('.cmp-go').click();
        ok('click seeks to ' + h.id + ' at its listed time and type', await time(page) === h.b[0] &&
            (await item.locator('.k').innerText()).includes('画面') && await item.locator('.t').innerText() === '0:' + String(h.b[0]).padStart(2, '0'));
    }
    const inside = items.nth(0), outside = items.nth(1);
    ok('the in-scope sidebar entry identifies the corresponding note', await inside.evaluate((el, n) =>
        [el.innerText, ...Array.from(el.querySelectorAll('[title], [aria-label], a'), x => [x.title, x.ariaLabel, x.hash].join(' '))]
            .some(s => s.includes(n.text) || s.includes(n.id) || s.includes(n.id.slice(0, 6))), notes[0]), await inside.innerText());
    ok('the unrequested edit says that nobody asked for it, and the summary counts it', await outside.locator('.out').innerText() === '不在上一轮的意见里' &&
        await inside.locator('.out').count() === 0 && await page.locator('.cmp-head .out').innerText() === '1 处不在上一轮的意见里');

    const marks = await axisMarks(page);
    ok('the axis marks both change spans and leaves their gap clear', isDeepStrictEqual(marks, [true, false, true]), marks);
    await page.locator('#axis-changes .axis-change').first().click();
    ok('a mark on the axis opens its change', await time(page) === hunks[0].b[0] && (await state(page)).selected === hunks[0].id);
}
/** Whether a change is marked at each edited time and in the quiet gap between them. */
function axisMarks(page) {
    return page.evaluate(times => {
        const track = document.getElementById('track').getBoundingClientRect();
        const marks = [...document.querySelectorAll('#axis-changes .axis-change')].map(e => e.getBoundingClientRect());
        return times.map(t => { const x = track.left + t / 12 * track.width; return marks.some(m => m.left <= x && m.right >= x); });
    }, [4.5, 7.5, 10.5]);
}

// `oldFollows` is false in 切换 while the new picture is showing: the hidden picture is not drawn then (spec 4.2.4),
// it is brought to the same moment when the view flips to it.
async function checkSync(page, label, focusId = 'frame', oldFollows = true) {
    await scrub(page, 4.5);
    const pair = await framePair(page);
    const t = await time(page);
    ok(label + ' scrub draws the sought frame in both pictures', Math.abs(t - 4.5) < 0.02 && (!oldFollows || pair[0] === pair[1]) &&
        Math.abs(pair[0] / 30 - t) < 0.023, { t, pair });
    await focusPicture(page, focusId, focusId === 'frame-old' ? 0.15 : 0.8);
    await page.keyboard.press('ArrowRight');
    const step = await framePair(page);
    ok(label + ' ArrowRight advances both pictures by one frame', step[0] === pair[0] + 1 && (!oldFollows || step[1] === step[0]) &&
        Math.abs(await time(page) - t - 1 / 30) < 0.011, { before: pair, after: step });
    await page.keyboard.press('Space');
    const sample = await page.evaluate(async (follows) => {
        const a = document.getElementById('frame-old').contentWindow.__director;
        const b = document.getElementById('frame').contentWindow.__director;
        const start = performance.now(), first = b.frame;
        let maxLag = 0, observations = 0, worst = [];
        do {
            await new Promise(requestAnimationFrame);
            observations++;
            const lag = !follows ? 0 : Number.isInteger(a.frame) && Number.isInteger(b.frame) ? Math.abs(a.frame - b.frame) : Infinity;
            if (lag > maxLag) { maxLag = lag; worst = [a.frame, b.frame]; }
        } while (performance.now() - start < 1500);
        return { first, last: b.frame, maxLag, observations, worst };
    }, oldFollows);
    ok(label + ' stays within one frame throughout 1.5 s of playback', await playing(page) &&
        sample.last - sample.first >= 30 && sample.observations > 2 && sample.maxLag <= 1, sample);
    if (await playing(page)) await page.click('#play');
}
async function modeChecks(page) {
    const box = page.locator('#box');
    const toggleMode = m => page.click('#cmp-row .seg button[data-mode="' + m + '"]');
    const activeMode = async m => await box.evaluate((e, m) => e.classList.contains('cmp-' + m), m) &&
        await page.locator('#cmp-row .seg [data-mode="' + m + '"]').getAttribute('aria-pressed') === 'true';
    const singleWidth = (await box.boundingBox()).width;
    for (const mode of modes) {
        await toggleMode(mode);
        ok('button selects ' + mode, await activeMode(mode));
        if (mode === 'flip') {
            await checkSync(page, 'flip (new)', 'frame', false);
            await focusPicture(page);
            await page.keyboard.press('x');
            ok('X from the new picture shows R1', await box.evaluate(e => e.matches('.cmp-flip.side-old')));
            await page.waitForFunction(() => window.__vkCompare.state().oldReady);
            const flipped = await framePair(page);
            ok('flipping brings the hidden picture to the same moment', flipped[0] === flipped[1], flipped);
            await checkSync(page, 'flip (old)', 'frame-old');
            await focusPicture(page, 'frame-old');
            await page.keyboard.press('x');
            ok('X from the old picture shows R2', await box.evaluate(e => e.matches('.cmp-flip.side-new')));
        } else {
            if (mode === 'side') {
                const r = await box.boundingBox(), a = await boxOf(page, 'frame-old'), b = await boxOf(page, 'frame');
                ok('side doubles the single-picture box and places R2 to the right of R1',
                    Math.abs(r.width / singleWidth - 2) < 0.08 && Math.abs(a.width - b.width) < 1 &&
                    Math.abs(a.x - r.x) < 1 && b.x >= a.x + a.width - 1 && Math.abs(b.x + b.width - r.x - r.width) < 2, { singleWidth, r, a, b });
            }
            if (mode === 'wipe') {
                const r = await box.boundingBox(), d = await boxOf(page, 'cmp-divider');
                const clip = () => page.locator('#frame').evaluate(el => getComputedStyle(el).clipPath);
                const before = await clip();
                await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2); await page.mouse.down();
                await page.mouse.move(r.x + r.width * 0.65, d.y + d.height / 2, { steps: 8 }); await page.mouse.up();
                const after = await clip();
                ok('dragging the wipe divider moves the clip edge', before !== 'none' && after !== 'none' && before !== after, { before, after });
            }
            if (mode === 'diff') ok('difference mode blends the actual pictures', await page.locator('#frame').evaluate(el => getComputedStyle(el).mixBlendMode) === 'difference');
            await checkSync(page, mode, mode === 'side' ? 'frame-old' : 'frame');
        }
    }
    for (const next of modes) {
        await focusPicture(page, next === 'wipe' ? 'frame-old' : 'frame');
        await page.keyboard.press('v');
        ok('V cycles to ' + next, await activeMode(next));
    }
    await toggleMode('side');
    await scrub(page, 4.5);
    const old = await picture(page, 'frame-old'), current = await picture(page, 'frame');
    ok('same shot, original R1 label and colour beside the edited R2 label and colour',
        old.text.startsWith('shot b ') && old.color === 'rgb(0, 170, 0)' &&
        current.text.startsWith('revised shot b ') && current.color === 'rgb(170, 0, 0)', { old, current });
}

async function navigation(page, [first, last]) {
    const key = k => page.keyboard.press(k);
    await page.click('#cmp-pane [data-hunk="' + first.id + '"] .cmp-go');
    await focusPicture(page, 'frame-old');
    await key('Shift+n');
    ok('Shift+N at the first change reports the front boundary', await time(page) === first.b[0] && await page.locator('#copied').isVisible() &&
        (await page.locator('#copied').innerText()).includes('前面没有改动'));
    await key('n');
    ok('N from the old picture seeks to the next change', await time(page) === last.b[0]);
    await focusPicture(page);
    await key('n');
    ok('N at the last change reports the back boundary', await time(page) === last.b[0] && await page.locator('#copied').isVisible() &&
        (await page.locator('#copied').innerText()).includes('后面没有改动'));
    await key('Shift+n');
    ok('Shift+N from the main picture returns to the first change', await time(page) === first.b[0]);
    await key('l');
    ok('L arms the selected change', (await state(page)).loop);
    await key('l');
    ok('L again disarms it', !(await state(page)).loop);
    // The wrap itself is watched on a link without a mix, where the clock is the wall clock. With a mix the media element
    // is the clock, and headless Chromium now and then leaves a fully buffered element "buffering" after play follows a
    // seek (readyState 2, currentTime frozen): the page then rightly holds the picture, and the loop never gets to wrap.
    const quietUrl = new URL(page.url()); quietUrl.searchParams.delete('audio'); quietUrl.searchParams.delete('t');
    const quiet = await page.context().browser().newPage({ locale: 'zh-CN', viewport: page.viewportSize() });
    try {
        await quiet.goto(quietUrl.href);
        await quiet.waitForFunction(() => window.__vkCompare?.state().status === 'ready' && !document.getElementById('cmp-toggle').disabled);
        await quiet.click('#cmp-toggle');
        await quiet.waitForFunction(() => window.__vkCompare.state().oldReady);
        await quiet.click('#cmp-pane [data-hunk="' + first.id + '"] .cmp-go');
        await focusPicture(quiet);
        await quiet.keyboard.press('l');
        await quiet.keyboard.press('Space');
        const clock = () => Number(document.querySelector('#time-cur').textContent.split(':')[1]);
        // Observe the right edge BEFORE accepting a return to the lead-in.
        await quiet.waitForFunction('(' + clock + ')() >= ' + first.b[1], null, { polling: 50 });
        await quiet.waitForFunction('(() => { const t = (' + clock + ')(); return t < ' + first.b[0] + ' && t >= ' + (first.b[0] - 1) + '; })()', null, { polling: 50 });
        ok('L wraps playing time back to just before the same change', await playing(quiet) && (await state(quiet)).selected === first.id);
    } finally {
        await quiet.close();
    }
}
async function watchAndNote(page, first) {
    await page.click('#cmp-toggle');
    await page.click('#notes-tab');
    await openDetails(page, 'prev-round');
    const rows = notes.map(n => page.locator('#prev-list .prev-row[data-note="' + n.id + '"]'));
    const watch = rows[0].locator('button.cmp-watch');
    ok('the answered, edited note offers 看前后', await watch.isVisible() && await watch.innerText() === '看前后' &&
        !await rows[0].locator('.cmp-silent').count());
    ok('the answered, unedited note is marked 没看到变化', await rows[1].locator('.cmp-silent').innerText() === '没看到变化' &&
        !await rows[1].locator('.cmp-watch').count());
    ok('the declined note has neither compare action', await rows[2].isVisible() &&
        !await rows[2].locator('.cmp-watch, .cmp-silent').count());
    await watch.click();
    const initial = await state(page), start = await time(page);
    ok('看前后 opens from off, starts at the selected change’s lead-in and plays the old pass',
        initial.on && initial.mode === 'flip' && initial.side === 'old' && initial.loop && initial.alternate &&
        initial.selected === first.id && start >= first.b[0] - 1 && start < first.b[0] && await playing(page), { initial, start });
    for (const side of ['new', 'old']) {
        await page.waitForFunction(side => window.__vkCompare.state().side === side, side, { timeout: 10000 });
        const s = await state(page), t = await time(page);
        ok('看前后 alternates to ' + side + ' for the next pass', s.on && s.alternate && s.loop && await playing(page) &&
            t >= first.b[0] - 1 && t < first.b[0], { s, t });
    }
    await page.click('#play');
    await page.waitForFunction(() => window.__vkCompare.state().oldReady);
    await focusPicture(page, 'frame-old');
    await page.keyboard.press('l');
    ok('L from the old picture ends the alternating loop', !(await state(page)).loop);
    await scrub(page, 7.25);
    await focusPicture(page, 'frame-old');
    const pinned = await time(page), [pinnedFrame] = await framePair(page);
    await page.keyboard.press('m');
    ok('M from the previous picture focuses the composer', await page.locator('#text').evaluate(el => el === document.activeElement));
    const text = '从对比画面记下的本轮意见';
    await page.keyboard.insertText(text);
    const saved = page.waitForResponse(r => r.url().includes('/__vk/notes') && r.request().method() === 'POST');
    await page.keyboard.press('Enter');
    const response = await saved;
    const r2 = await json(origin + '/__vk/notes?page=&round=2');
    const note = r2.notes.find(n => n.text === text);
    ok('Enter stores the note in R2 at the current film time while comparison stays on',
        response.ok() && note?.round === 2 && Math.round(note.t * 100) / 100 === pinned &&
        Math.round(note.t * 30) === pinnedFrame && (await state(page)).on, { pinned, pinnedFrame, note });
}

async function answerChecks(page, vk) {
    const row = page.locator('#prev-list .prev-row[data-note="' + notes[1].id + '"]');
    const answer = async (...args) => { await vk('notes', '--resolve', notes[1].id, '--as', ...args); await page.evaluate(() => dispatchEvent(new Event('focus'))); };
    await answer('declined', '--reply', '位置不动');
    await row.locator('.res-declined').waitFor({ state: 'attached' });
    await row.locator('.cmp-silent').waitFor({ state: 'detached' });
    ok('an answer changed to declined no longer says 没看到变化, and comparison stays on', (await state(page)).on);
    await answer('done');
    await row.locator('.cmp-silent').waitFor({ state: 'attached' });
    ok('changed back to done, it says so again', await row.locator('.cmp-silent').textContent() === '没看到变化');
}

async function offChecks(page) {
    for (const mode of ['side', 'wipe']) {
        await page.click('#cmp-row [data-mode="' + mode + '"]');
        await page.click('#cmp-toggle');
        const clean = await page.locator('#box').evaluate(box => {
            const f = getComputedStyle(document.getElementById('frame'));
            return { classes: [...box.classList], left: f.left, clip: f.clipPath, blend: f.mixBlendMode };
        });
        ok('closing from ' + mode + ' restores the single picture and controls', !await page.locator('#frame-old').count() &&
            !await page.locator('#cmp-row').isVisible() && await page.locator('#cmp-toggle').getAttribute('aria-pressed') === 'false' &&
            clean.classes.every(c => !c.startsWith('cmp-') && !['side-old', 'side-new', 'boost'].includes(c)) &&
            clean.left === '0px' && clean.clip === 'none' && clean.blend === 'normal' &&
            !await page.locator('#box .cmp-region, #cmp-divider, #cmp-wait, #box .cmp-badge').count(), clean);
        if (mode === 'side') await page.click('#cmp-toggle');
    }
    const marks = await axisMarks(page);
    // spec 4.2.9: the marks of the change points stay (dimmed) when the view is off: they are the way back in
    ok('the axis keeps the change marks after closing', isDeepStrictEqual(marks, [true, false, true]), marks);
    ok('closing clears the current change highlight', !await page.locator('#cmp-pane .cmp-item.cur').count());
    await focusPicture(page);
    const before = await time(page), s = await state(page), message = await page.locator('#copied').textContent();
    const received = await page.locator('#frame').evaluateHandle(el => {
        const keys = [];
        el.contentDocument.addEventListener('keydown', e => { if (!e.defaultPrevented && e.key !== 'Shift') keys.push(e.key.toLowerCase()); });
        return keys;
    });
    for (const k of ['n', 'Shift+n', 'x', 'v', 'l']) {
        await page.keyboard.press(k);
        ok(k + ' does nothing with comparison off', await time(page) === before && isDeepStrictEqual(await state(page), s) &&
            await page.locator('#copied').textContent() === message && !await page.locator('#frame-old').count());
    }
    ok('the film receives its unclaimed key events', isDeepStrictEqual(await received.jsonValue(), ['n', 'n', 'x', 'v', 'l']));
    await received.dispose();
    await page.keyboard.press('ArrowRight');
    ok('ordinary ArrowRight steps a frame', Math.abs(await time(page) - before - 1 / 30) < 0.011);
    await page.keyboard.press('ArrowLeft');
    ok('ordinary ArrowLeft steps back', await time(page) === before);
    await page.keyboard.press('Space');
    await page.waitForFunction(t => Number(document.querySelector('#time-cur').textContent.split(':')[1]) > t + 0.2, before);
    await page.keyboard.press('Space');
    ok('ordinary Space plays and pauses', !await playing(page) && await time(page) > before);
    await page.keyboard.press('m');
    ok('ordinary M opens the composer', await page.locator('#text').evaluate(e => e === document.activeElement));
    await page.keyboard.press('Escape');
    // the drawer remembers its state: T toggles it either way
    const wasOpen = await page.locator('#assembly-grid').isVisible();
    await page.keyboard.press('t');
    ok('T toggles the assembly timeline', await page.locator('#assembly-grid').isVisible() === !wasOpen);
    if (wasOpen) await page.keyboard.press('t');
    await page.keyboard.press('t');
    if (wasOpen) await page.keyboard.press('t');

    await page.keyboard.press('b');
    const r = await page.locator('.vkp-overlay').boundingBox();
    await page.mouse.move(r.x + r.width / 4, r.y + r.height / 4); await page.mouse.down();
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2, { steps: 4 }); await page.mouse.up();
    const region = await page.locator('.vkp-saved').boundingBox();
    ok('B can still pin a rectangle on the single picture', region && Math.abs(region.width / r.width - 0.25) < 0.01 &&
        Math.abs(region.height / r.height - 0.25) < 0.01 && await page.locator('#text').evaluate(e => e === document.activeElement), region);
    await page.keyboard.press('Escape');
    await scrub(page, 2);
    await focusPicture(page);
    await page.keyboard.press('r');
    await page.locator('#rec-badge').waitFor();
    await page.waitForFunction(() => Number(document.querySelector('#time-cur').textContent.split(':')[1]) > 3.2);
    await page.keyboard.press('r');
    await page.locator('#takes .take[data-id]').waitFor({ state: 'attached' });
    const takes = await json(origin + '/__vk/takes?page=');
    ok('R records and saves a take after comparison closes', takes.takes.length === 1 && takes.takes[0].end > takes.takes[0].start, takes.takes[0]);
}

async function historyChecks(page, url, root) {
    const { checkpoint } = await json(origin + '/__vk/notes?page=&round=1');
    const atB = new URL(url); atB.searchParams.set('t', '4.5');
    await page.goto(atB.href);
    await page.waitForFunction(() => document.querySelector('#time-cur').textContent === '00:04.50' && window.__vkCompare?.state().status);
    await page.click('#round-chip');
    await page.click('#round-list [data-round="1"]');
    const banner = page.locator('#round-banner');
    await banner.waitFor();
    const loaded = old => page.waitForFunction(old => {
        const f = document.getElementById('frame');
        return f.getAttribute('src').startsWith('/__vk/tree/cp-') === old &&
            f.contentWindow.location.pathname.startsWith('/__vk/tree/cp-') === old &&
            f.contentWindow.__director?.ready && f.contentDocument.querySelector('#root')?.textContent.includes('shot b');
    }, old);
    await loaded(true);
    await page.waitForFunction(() => window.__vkCompare?.state().status === 'unavailable');
    ok('R1 has no previous-round toggle', !await page.locator('#cmp-toggle').isVisible());
    const r1 = new URL(page.url());
    let shot = await picture(page, 'frame');
    ok('the historical link loads R1’s own film and banner', r1.searchParams.get('round') === '1' &&
        (await page.getAttribute('#frame', 'src')).startsWith(checkpoint.url) && shot.color === 'rgb(0, 170, 0)' &&
        shot.text.startsWith('shot b ') && (await banner.innerText()).includes('画面和声音是第 1 轮开始时的'), shot);
    await page.waitForFunction(() => document.getElementById('audio').readyState >= 2);
    ok('R1 selects its frozen mix', await page.locator('#audio').evaluate(e => new URL(e.currentSrc).pathname) === checkpoint.audioUrl);

    // A link without an audio parameter has no sound in any round (spec: the round's own mix replaces the link's mix).

    // Leave the historical document before removing just its tree and manifest from this disposable project.
    await page.goto('about:blank');
    const dir = path.join(root, '.video-kit/checkpoints');
    fs.rmSync(path.join(dir, checkpoint.id), { recursive: true });
    fs.unlinkSync(path.join(dir, checkpoint.id + '.json'));
    await page.goto(url);
    await page.waitForFunction(() => window.__vkCompare?.state().status === 'unavailable');
    await page.click('#round-chip');
    const info = page.locator('#cmp-info');
    ok('R2 hides compare and explains the missing R1 checkpoint in its round menu',
        !await page.locator('#cmp-toggle').isVisible() && await info.isVisible() && /R1.*检查点/.test(await info.innerText()), await info.innerText());
    await page.goto(r1.href);
    await banner.waitFor();
    await loaded(false);
    shot = await picture(page, 'frame');
    ok('without a checkpoint R1 uses the current film and the original warning', shot.color === 'rgb(170, 0, 0)' &&
        shot.text.startsWith('revised shot b ') && (await banner.innerText()).includes('画面是当前工程，不是第 1 轮当时的画面'), shot);
}

async function run() {
    const modules = fs.realpathSync(path.join(fixture, 'node_modules'));
    useBrowsers();
    process.env.VK_KIT_DEV = kit;
    const req = createRequire(path.join(fixture, 'package.json'));
    const { chromium } = req('playwright-core');
    const { createServer } = await viteOf(fixture);
    const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vk-compare-ui-'));
    const vk = (...args) => exec(process.execPath, [path.join(kit, 'scripts/vk.mjs'), ...args, '--project', root], { cwd: root, timeout: 180000 });
    const review = async round => {
        const { stdout } = await vk('review', '--audio', 'out/mix.wav');
        const url = new URL(stdout.trim().split('\n')[0]);
        if (url.origin !== origin || url.pathname !== '/__vk/review' || url.searchParams.get('round') !== String(round)) throw new Error(stdout);
        return url.href;
    };
    const errors = [];
    let server, browser;
    try {
        prepare(root, modules);
        server = await createServer({ configFile: path.join(root, 'vite.config.mjs'), configLoader: 'native', logLevel: 'error',
            cacheDir: path.join(root, '.vite-cache/node_modules/.vite'), server: { host: '127.0.0.1', port: 4699, strictPort: true } });
        await server.listen();
        await review(1);
        const result = await json(origin + '/__vk/notes', { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'append', page: '', round: 1, notes }) });
        ok('R1 saves all three notes', result.changed === 3, result);
        for (const n of notes) {
            const args = n === notes[2] ? ['declined', '--reply', '保留原字号'] : ['done'];
            await vk('notes', '--resolve', n.id, '--as', ...args);
        }
        // Isolate the changes from neighbouring notes and leave a quiet gap for the out-of-scope group.
        const ab = path.join(root, 'src/shots_ab.tsx');
        replace(ab, "const color = '#00aa00';", "const edited = t >= 4 && t < 5; const color = edited ? '#aa0000' : '#00aa00';");
        replace(ab, '{label} {t.toFixed(1)}', "{edited ? 'revised ' + label : label} {t.toFixed(1)}");
        replace(path.join(root, 'src/shots_cd.tsx'), "background: '#663333'", "background: t >= 10 && t < 11 ? '#449999' : '#663333'");
        const url = await review(2);
        browser = await chromium.launch({ headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
        // Both full-height pictures fit side by side, so the relative width assertion measures the two-column layout.
        const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 3200, height: 800 }, permissions: ['microphone'] });
        page.setDefaultTimeout(12000);
        page.on('pageerror', e => errors.push('page: ' + e.stack));
        page.on('console', m => {
            if (m.type() !== 'error') return;
            if (/\/@vite\/client(?:\?|$)/.test(m.location().url) && /WebSocket connection to .* failed|\[vite\] failed to connect to websocket/i.test(m.text())) return;
            errors.push(m.location().url + ': ' + m.text());
        });
        const diff = await coldDiff(page, url, vk);
        const spans = diff.hunks.map(h => h.b);
        ok('the CLI finds just B and D in the independently specified windows', isDeepStrictEqual(spans, [[4, 5], [10, 11]]), spans);
        ok('the CLI assigns only B to the changed note', isDeepStrictEqual(diff.hunks.map(h => h.notes), [[notes[0].id], []]));
        ok('the diff scan reports no film errors', !diff.errors?.length, diff.errors);
        try {
            await panel(page, diff.hunks);
            await layerChecks(page, diff);
            await modeChecks(page);
            await navigation(page, diff.hunks);
            await watchAndNote(page, diff.hunks[0]);
            await answerChecks(page, vk);
            await offChecks(page);
        } catch (e) { ok('R2 interactions', false, e.stack); }
        await historyChecks(page, url, root);
    } finally {
        try { await browser?.close(); }
        finally {
            if (browser) ok('no review page or console errors, including both film frames and history', !errors.length, errors);
            try { server?.httpServer?.closeAllConnections(); await server?.close(); }
            finally { fs.rmSync(root, { recursive: true, force: true }); }
        }
    }
}
try { await run(); } catch (e) { ok('compare UI scenario', false, e.stack); }
console.log(failures ? failures + ' FAILED' : 'all passed');
process.exitCode = failures;
