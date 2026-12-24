// Browser acceptance with a private film. Each live CLI read can see a different revision of the same cut.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createServer } from 'vite';
import videoKit from '../vite-plugin.mjs';
import { deps, launch } from '../scripts/lib/core.mjs';
import { readStructure } from '../scripts/lib/fingerprint.mjs';
import { readNotes } from '../scripts/lib/review-notes.mjs';
import { readLanes } from './accept-autowire.mjs';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vk-broll-review-')));
const write = (name, content) => fs.writeFileSync(path.join(root, name), content);
const run = promisify(execFile);
const vk = async (...args) => (await run(process.execPath, [path.resolve(import.meta.dirname, '../scripts/vk.mjs'), ...args, '--project', root])).stdout;
let server, browser, revision = 'tagged';
try {
    fs.mkdirSync(path.join(root, 'src/scenes'), { recursive: true });
    write('package.json', '{"type":"module"}');
    write('src/scenes/c1_desk.tsx', 'export function DeskBroll() { return null; }');
    write('src/film.tsx', `
        import { DeskBroll } from './scenes/c1_desk';
        const end = window.revision === 'changed' ? 7 : 8;
        export const SHOTS = [
            { id: window.revision === 'duplicate' ? 'desk' : 'intro', from: 0, to: 4 },
            { id: 'desk', from: 4, to: end, C: DeskBroll, track: window.revision === 'main' ? undefined : 'broll' },
            ...Array.from({ length: 28 }, (_, i) => ({ id: 'view-' + i, from: 8+i, to: 9+i, track: 'broll' })),
            { id: 'last', from: 36, to: 40 },
        ].filter(s => window.revision !== 'deleted' || s.id !== 'desk');
        export const FILM_DURATION = 40;`);
    write('src/vo.ts', `export const LINES = [
        { id: 'desk', start: 4, end: 5, text: 'Here' },
        { id: 'l2', start: 6, end: 8, text: 'Also here' },
        { id: 'l3', start: 8, end: 9, text: 'Outside' },
    ];`);
    write('index.html', `<!doctype html><body><output></output><script>window.revision = 'REVISION';</script><script type="module">
        import { SHOTS } from '/src/film.tsx';
        window.__director = { ready: true, fps: 30, totalFrames: 1200, width: 640, height: 360,
            cuts: SHOTS.slice(1).map(s => s.from), setFrame(f) { document.querySelector('output').value = f; } };
    </script></body>`);
    server = await createServer({ root, configFile: false, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false },
        plugins: [{ name: 'broll-variant', transformIndexHtml: html => html.replace('REVISION', revision) }, videoKit()] });
    await server.listen();
    const url = 'http://127.0.0.1:' + server.httpServer.address().port;
    write('video-kit.json', JSON.stringify({ url, fps: 30, thumbs: false, checkpoints: false }));
    browser = await launch(deps(root).chromium);
    const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    // The first sprite cell is sampled at 2.5 s (intro), the second at 7.5 s (B-roll).
    const image = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="1"><rect width="16" height="1" fill="red"/></svg>';
    await page.route('**/__vk/thumbs?*', route => route.fulfill({ json: { schema: 1, status: 'ready', index: {
        cell: [2, 1], count: 8, every: 5, cols: 8, perSheet: 8, generatedAt: 'test',
        urls: ['data:image/svg+xml,' + encodeURIComponent(image)],
    } } }));
    await page.goto(url + '/__vk/review?fps=30&lang=en');
    const lane = page.locator('.lane-label').filter({ hasText: 'B-roll' });
    await lane.waitFor();
    await page.locator('#round-info').filter({ hasText: 'Notes are saved in the project' }).waitFor({ state: 'attached' });
    assert.deepEqual(await page.evaluate(readLanes), [
        { label: 'B-roll', count: 29 }, { label: 'Shots', count: 2 }, { label: 'Voice', count: 3 },
    ]);
    await page.waitForFunction(() => {
        const canvas = document.querySelector('#assembly-canvas'), box = canvas.getBoundingClientRect();
        const [broll, main] = [...document.querySelectorAll('.lane-label')].map(el => el.getBoundingClientRect());
        if (main.height <= broll.height) return false;
        const red = (lane, time) => {
            const y = (lane.top - box.top + lane.height * .65) / box.height * canvas.height;
            const [r, , b] = canvas.getContext('2d').getImageData(canvas.width * time / 40, y, 1, 1).data;
            return r - b > 60;
        };
        return red(main, 2) && !red(main, 6) && !red(broll, 6);
    });
    const input = page.locator('#assembly-search'), hits = page.locator('#search-results button');
    const detail = page.locator('#clip-detail');
    await input.fill('track:shots desk');
    assert.equal(await hits.count(), 0);
    await input.fill('role:broll');
    assert.equal(await hits.count(), 29);
    assert.ok((await hits.allTextContents()).every(t => t.includes('B-roll')));
    await page.keyboard.press('ArrowUp');
    assert.equal(await hits.last().evaluate(b => b === document.activeElement), true);
    assert.ok(await page.locator('#search-results').evaluate(el => el.scrollTop > 0));
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.locator('#time-cur').filter({ hasText: '00:04.00' }).waitFor();
    assert.ok(await page.locator('#notes-pane').isVisible(), 'picking a clip must not take the notes away');
    await page.click('#inspect-tab');
    assert.match(await detail.innerText(), /broll\/desk/);
    const sourceRows = detail.locator('.detail-pair:visible').filter({ hasText: 'src/scenes/c1_desk.tsx · DeskBroll' });
    assert.deepEqual(await sourceRows.locator('span:first-child').allInnerTexts(), ['Implementation']);
    assert.match(await detail.innerText(), /src\/film.tsx/);
    assert.equal(await detail.locator('.detail-pair button').count(), 2);
    await detail.getByRole('button', { name: /l2/ }).click();
    await page.locator('#time-cur').filter({ hasText: '00:06.00' }).waitFor();
    console.log('ok  split lanes, all search hits, keyboard selection, implementation and overlapping lines');

    const canvas = page.locator('#assembly-canvas'), bounds = await canvas.boundingBox(), row = await lane.boundingBox();
    const x = bounds.x + bounds.width * 5 / 40, y = row.y + row.height / 2;
    await page.mouse.move(x, y);
    assert.match(await canvas.getAttribute('title'), /broll\/desk/);
    await page.mouse.dblclick(x, y);
    await page.locator('#time-cur').filter({ hasText: '00:04.00' }).waitFor();
    await page.click('#note-on-clip');
    await page.fill('#text', 'Shorter');
    await page.keyboard.press('Enter');
    await page.click('#notes-tab');
    const target = page.locator('.note .anchor').getByText('Target: B-roll · desk', { exact: true });
    await target.waitFor();
    assert.match(await target.getAttribute('title'), /broll\/desk/);
    assert.match(await page.locator('.note .about').getAttribute('title'), /Voice desk/);
    const [note] = readNotes(root);
    assert.equal(note.ctx.target.ref, 'broll/desk');
    assert.equal(note.ctx.target.role, 'broll');
    assert.equal(note.ctx.shot.ref, 'broll/desk');
    await input.fill('desk track:broll');
    await hits.click();
    await page.keyboard.press('Shift+ArrowRight');
    await page.locator('#time-cur').filter({ hasText: '00:05.00' }).waitFor();
    await page.click('#inspect-tab');
    await detail.getByRole('button', { name: 'End to playhead' }).click();
    await page.locator('#text').press('Enter');
    await page.click('#notes-tab');
    await page.locator('.note').nth(1).waitFor();
    const proposal = readNotes(root).find(n => n.edit);
    assert.equal(proposal.edit.track, 'broll');
    assert.deepEqual(proposal.edit.end, { from: 8, to: 5 });
    const listing = await vk('notes');
    assert.match(listing, /Target: B-roll broll\/desk \(src\/scenes\/c1_desk.tsx · DeskBroll\) · Voice desk “Here”/);
    assert.match(listing, /Timing · B-roll broll\/desk/);
    await input.fill('track:voice l2');
    await hits.click();
    await page.click('#inspect-tab');
    await page.click('#note-on-clip');
    await page.fill('#text', 'Check the second line');
    await page.keyboard.press('Enter');
    await page.click('#notes-tab');
    const voiceTarget = page.locator('.note .anchor').getByTitle(/voice\/l2/);
    await voiceTarget.waitFor();
    assert.equal(await voiceTarget.innerText(), 'Target: Also here');
    console.log('ok  canvas hover, jump, persisted anchors and timing proposal');

    // 3.984 s displays frame 120 (desk), but the displayed time 3.98 would seek to frame 119 (intro).
    await page.goto(url + '/__vk/review?fps=30&lang=en&t=3.984');
    await lane.waitFor();
    await page.locator('#round-info').filter({ hasText: 'Notes are saved in the project' }).waitFor({ state: 'attached' });
    const rendered = f => page.frameLocator('#frame').locator('output').filter({ hasText: String(f) }).waitFor();
    await rendered(120);
    await page.keyboard.press('m');
    await page.keyboard.insertText('First desk frame');
    await page.keyboard.press('Enter');
    const mark = page.locator('.note').filter({ hasText: 'First desk frame' });
    await mark.waitFor();
    const point = readNotes(root).find(n => n.text === 'First desk frame');
    assert.equal(point.ctx.shot.ref, 'broll/desk');
    await page.keyboard.press('ArrowLeft');
    await rendered(119);
    await mark.locator('.t').click();
    await rendered(120);
    const at = JSON.parse(await vk('timeline', '--at', String(point.t), '--json'));
    assert.equal(at.at.frame, 120);
    assert.equal(at.tracks[0].clips[0].ref, point.ctx.shot.ref);

    await page.keyboard.press('i');
    await page.keyboard.press('Shift+ArrowRight');
    await rendered(150);
    await page.keyboard.press('o');
    await page.keyboard.insertText('First second of desk');
    await page.keyboard.press('Enter');
    await page.locator('.note').filter({ hasText: 'First second of desk' }).waitFor();
    const range = readNotes(root).find(n => n.text === 'First second of desk');
    assert.deepEqual([Math.round(range.t * 30), Math.round(range.to * 30)], [120, 150]);
    assert.equal(range.ctx.shot.ref, 'broll/desk');
    console.log('ok  point and range notes, jump and CLI agree on the first B-roll frame');

    revision = 'duplicate';
    await page.goto(url + '/__vk/review?fps=30&lang=en');
    await lane.waitFor();
    await page.locator('#round-info').filter({ hasText: 'Notes are saved in the project' }).waitFor({ state: 'attached' });
    await input.fill('track:broll desk');
    await hits.click();
    await page.click('#inspect-tab');
    await page.click('#note-on-clip');
    await page.fill('#text', 'Only the desk insert');
    await page.keyboard.press('Enter');
    await page.click('#notes-tab');
    await page.locator('.note').filter({ hasText: 'Only the desk insert' }).waitFor();
    const scoped = readNotes(root).find(n => n.text === 'Only the desk insert');
    assert.equal(scoped.ctx.target.idScope, 'track');
    assert.equal(scoped.ctx.shot.idScope, 'track');
    const structure = await readStructure(browser, { dir: root, url, query: {}, fps: 30 });
    assert.deepEqual(structure.tracks.shots.slice(0, 2).map(c => [c.id, c.trackId]), [['desk', 'shots'], ['desk', 'broll']]);
    // A surviving main shot with the same ID now occupies the original insert's time.
    revision = 'main';
    const missing = JSON.parse(await vk('timeline', '--note', scoped.id, '--json'));
    assert.equal(missing.status, 'missing');
    assert.equal(missing.current, null);
    revision = 'tagged';
    console.log('ok  shot IDs shared at note creation stay scoped to their original track');
    assert.deepEqual(errors, []);
    await browser.close(); browser = null;

    const args = ['timeline', '--note', proposal.id.slice(0, 8)];
    const live = JSON.parse(await vk(...args, '--json'));
    assert.equal(live.current.ref, 'broll/desk');
    assert.equal(live.current.decl.lineHint, 6);
    assert.equal(live.stale, undefined);
    revision = 'changed';
    assert.match(await vk(...args), /Stale timing proposal: the clip's timing has changed since the edit was proposed\. Current start 00:04\.00, end 00:07\.00\./);
    revision = 'main';
    assert.match(await vk(...args), /broll\/desk → shots\/desk/);
    revision = 'deleted';
    assert.match(await vk(...args), /broll\/desk not found/);
    console.log('ok  live vk timeline --note lookup, moved edges, removed label and removed clip');
} finally {
    await browser?.close();
    server?.httpServer.closeAllConnections?.();
    await server?.close();
    fs.rmSync(root, { recursive: true, force: true });
}
