// One cut and review round, multiple languages. No real project data or network required.
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import videoKit from '../vite-plugin.mjs';
import { useBrowsers } from '../scripts/lib/env.mjs';
import { catalogs, languages, resolveLanguage, translate } from '../templates/vk-review-i18n.mjs';
import { UI_FILES, withReviewLanguage } from '../scripts/lib/i18n.mjs';
import { withNotes } from '../scripts/lib/diff-job.mjs';

const keys = Object.keys(catalogs.en).sort();
for (const lang of languages) {
    assert.deepEqual(Object.keys(catalogs[lang]).sort(), keys);
    for (const key of keys) {
        const placeholders = text => (text.match(/\{\d+\}/g) || []).sort();
        const value = catalogs[lang][key];
        const reference = catalogs.en[key].other ?? catalogs.en[key];
        if (typeof value !== 'string') assert.ok(value.other, key);
        for (const form of typeof value === 'string' ? [value] : Object.values(value)) {
            assert.ok(form.trim(), lang + ' ' + key);
            assert.deepEqual(placeholders(form), placeholders(reference), key);
        }
    }
}
assert.equal(translate('en', 'timeline.clips', 1), '1 clip');
assert.equal(translate('en', 'timeline.clips', 2), '2 clips');
assert.equal(resolveLanguage('de', 'zh-Hans'), 'zh');
assert.equal(resolveLanguage('zh_CN.UTF-8'), 'zh');
assert.equal(resolveLanguage('fr'), 'en');
assert.equal(translate('fr', 'edit.replace', 'Title', '字幕 {0} $&'), 'Change Title to “字幕 {0} $&”');
const detail = { kind: 'voice', before: '旧', after: '新', what: '配音改了字' };
const cached = { a: {}, b: {}, align: [], structured: { reason: 'src/片子.tsx 没有导出 SHOTS' }, hunks: [{ details: [
    detail, { kind: 'shots', what: '删掉的一段', a: [0, 1], ids: ['开场'] },
    { kind: 'shots', what: 'Shot replaced', a: [1, 2], ids: ['结尾'] },
    { kind: 'audio', what: '这一段声音不同', db: 3 },
] }] };
const readDiff = () => withNotes({}, cached, []);
const diff = readDiff();
assert.deepEqual(diff.hunks[0].details[0], { ...detail, what: 'Voice text changed' });
assert.deepEqual(diff.hunks[0].details.map(d => d.what), ['Voice text changed', 'Section removed', 'Shot replaced', 'Audio changed']);
assert.equal(diff.structured.reason, 'src/片子.tsx does not export SHOTS');
assert.deepEqual(withReviewLanguage('zh', readDiff).hunks[0].details.map(d => d.what),
    ['配音改了字', '删掉的一段', '换了镜头', '这一段声音不同']);
assert.equal(detail.what, '配音改了字');

useBrowsers();
const { chromium } = await import('playwright-core');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cosight-i18n-'));
let browser, server;
try {
    fs.writeFileSync(path.join(root, 'index.html'), `<!doctype html><title>原片</title><script>
        window.__director = { ready: true, fps: 30, totalFrames: 360, width: 640, height: 360, cuts: [], setFrame() {} };
    </script>`);
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src/film.tsx'), 'export const SHOTS = [{ id: "开场", from: 0, to: 12 }];');
    server = await createServer({ root, configFile: false, plugins: [videoKit()], server: { host: '127.0.0.1', port: 0 } });
    await server.listen();
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    const query = { comp: 'film', lang: 'zh' };
    fs.writeFileSync(path.join(root, 'video-kit.json'), JSON.stringify({ url: origin, query, checkpoints: false, thumbs: false }));
    const run = lang => async (...args) => (await promisify(execFile)(process.execPath, [path.resolve(import.meta.dirname, '../scripts/vk.mjs'), ...args], {
        cwd: root, encoding: 'utf8', env: { ...process.env, COSIGHT_LANG: lang, LANG: lang, LC_ALL: lang, LC_MESSAGES: lang },
    })).stdout.trim();
    const cli = run('zh'), english = run('en');
    const help = await cli('--help');
    assert.match(help, /^usage: vk /);
    assert.doesNotMatch(help, /--lang/);
    assert.match(await cli('stage'), /stage: draft/);
    assert.equal(await cli('stage', '--lang', 'zh'), await english('stage'));
    await assert.rejects(cli('notes', '--resolve', 'missing', '--as', 'done'), /Note not found/);
    await assert.rejects(cli('diff'), /No previous round to compare/);
    const plain = new URL(await cli('review'));
    assert.equal(plain.searchParams.get('page'), 'comp=film&lang=zh');
    assert.equal(plain.searchParams.get('round'), '1');
    assert.equal(plain.searchParams.has('lang'), false);
    const link = new URL(plain);
    link.searchParams.set('lang', 'en');
    const errors = [];
    browser = await chromium.launch();
    const page = await browser.newPage({ locale: 'zh-CN' });
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(8000);
    await page.goto(plain.href);
    assert.equal(await page.inputValue('#language'), 'zh');
    await page.goto(link.href + '&t=3');
    await page.waitForFunction(() => document.querySelector('#time-cur').textContent === '00:03.00' && document.querySelector('#record-tab'));
    await page.waitForFunction(() => document.querySelector('#lane-labels')?.textContent.includes('Shots'));
    assert.equal(await page.getAttribute('html', 'lang'), 'en');
    assert.equal(await page.getAttribute('#text', 'placeholder'), 'Write a note about this moment');
    assert.equal(await page.textContent('#record-tab'), 'Script');
    await page.waitForFunction(() => document.querySelector('#inspect-status').textContent.includes('No voice timeline'));
    assert.equal(await page.getAttribute('#assembly-search', 'placeholder'), 'Find text or shots');
    assert.equal(new URL(await page.locator('#frame').evaluate(f => f.src)).searchParams.get('lang'), 'zh');
    await page.fill('#text', '保留 English {1}');
    await page.click('#more-toggle');
    await page.selectOption('#language', 'zh');
    await page.waitForFunction(() => document.documentElement.lang === 'zh' && document.querySelector('#time-cur').textContent === '00:03.00');
    await page.waitForFunction(() => document.querySelector('#lane-labels')?.textContent.includes('镜头'));
    assert.equal(await page.inputValue('#text'), '保留 English {1}');
    await page.click('#save');
    await page.waitForSelector('.note');
    await page.click('#more-toggle');
    await page.selectOption('#language', 'en');
    await page.waitForFunction(() => document.documentElement.lang === 'en' && document.querySelector('.note'));
    assert.equal(await page.textContent('.note .m'), '保留 English {1}');
    assert.equal(await page.getAttribute('.note .x', 'aria-label'), 'Delete this note');
    const notes = await cli('notes');
    assert.match(notes, /Shot 开场/);
    assert.match(notes, /保留 English \{1\}/);
    assert.equal(notes, await english('notes'));
    assert.equal(await cli('notes', '--json'), await english('notes', '--json'));
    await page.goto(plain.href);
    assert.equal(await page.inputValue('#language'), 'en');
    assert.equal(await page.getAttribute('#language', 'aria-label'), 'Interface language');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click('#more-toggle');
    assert.ok(await page.locator('#language').isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.goto(plain.href + '&view=film&lang=zh');
    assert.equal(await page.inputValue('#language'), 'zh');
    assert.ok(await page.locator('#side').isHidden());
    const errorFor = async lang => (await (await fetch(origin + '/__vk/diff', { headers: { 'x-vk-language': lang } })).json()).reason;
    assert.deepEqual(await Promise.all(['zh', 'en'].map(errorFor)), ['这是第一轮，没有上一轮可比', 'No previous round to compare']);
    await cli('review', '--refresh-ui');
    for (const file of UI_FILES) assert.ok(fs.existsSync(path.join(root, file)), file);
    assert.deepEqual(errors, []);
} finally {
    await browser?.close();
    await server?.close();
    fs.rmSync(root, { force: true, recursive: true });
}
