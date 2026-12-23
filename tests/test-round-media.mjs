// Exercise the installed CLI, plugin and hosted player together. No project-side URL correction.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createServer } from 'vite';
import { useBrowsers } from '../scripts/lib/env.mjs';
import { sha } from '../scripts/lib/core.mjs';

useBrowsers();
const { chromium } = await import('playwright-core');
const kit = path.dirname(import.meta.dirname);
const root = fs.mkdtempSync(path.join(import.meta.dirname, '.round-media-'));
const put = (name, data) => fs.writeFileSync(path.join(root, name), data);
const film = (title, duration) => {
    put('src/film.tsx', `export const SHOTS = [{id:'${title}', from:0, to:${duration}}];`);
    put('src/subs.json', JSON.stringify([{a:0, b:duration, t:title}]));
    put('index.html', `<!doctype html><title>${title}</title><body><script>
const fps = Number(new URLSearchParams(location.search).get('fps')) || 30;
window.__director = { ready:true, fps, totalFrames:fps*${duration}, width:640, height:360,
    cuts:[], setFrame(frame) { document.body.textContent = frame; } };
</script></body>`);
};
function tone(name, seconds, frequency) {
    const samples = seconds * 8000, wav = Buffer.alloc(44 + samples * 2);
    wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
    for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(12000 * Math.sin(i * frequency * Math.PI / 4000)), 44 + i * 2);
    put(name, wav);
}
const review = async (...args) => new URL((await promisify(execFile)(process.execPath, [path.join(kit, 'scripts/vk.mjs'), 'review', '--t', '3.25', ...args], { cwd: root, encoding:'utf8' })).stdout.trim());
let server, browser;
try {
    fs.mkdirSync(path.join(root, 'out'));
    fs.mkdirSync(path.join(root, 'src'));
    const first = 'out/first.wav', second = 'out/另一版 2.wav';
    tone(first, 9, 220); tone(second, 7, 440);
    put('vite.config.mjs', `const plugin = ${JSON.stringify(new URL('../vite-plugin.mjs', import.meta.url).href)};
        const {default: videoKit} = await import(plugin);
        export default {plugins:[videoKit()],server:{hmr:false}};`);
    server = await createServer({ root, logLevel:'error', server:{host:'127.0.0.1', port:0} });
    await server.listen();
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    const query = { comp:'test' };
    const config = checkpoints => put('video-kit.json', JSON.stringify({ url:origin, query, checkpoints, thumbs:false, diff:false, fps:30 }));
    config(true);
    film('First', 9);
    const one = await review('--audio', first);
    const api = origin + '/__vk/notes?page=comp%3Dtest';
    const save = await fetch(api, {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({
        action:'append', page:'comp=test', round:1, notes:[{id:'test', text:'First note', t:3.25}]
    })});
    assert.equal(save.status, 200);
    film('Second', 7);
    const two = await review('--audio', second);
    const frozen = (await (await fetch(api + '&round=1')).json()).checkpoint;
    assert.ok(frozen?.audioUrl);
    browser = await chromium.launch({ headless:true, ...(process.env.TEST_CHROME && {channel:'chrome'}) });
    const page = await browser.newPage({locale:'en-US'});
    page.setDefaultTimeout(8000);
    const errors = [], requests = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => requests.push(new URL(r.url()).pathname));
    const param = (url, name) => new URL(url).searchParams.get(name);
    const ready = async (url, title, audio = param(url, 'audio'), t = '00:03.25') => {
        await page.waitForFunction(([title, t]) => document.querySelector('#frame').contentDocument?.title === title &&
            document.querySelector('#time-cur').textContent === t, [title, t]);
        assert.equal(param(page.url(), 'round'), param(url, 'round'));
        assert.equal(param(page.url(), 'audio'), audio, 'canonical audio for ' + title);
        assert.equal(param(page.url(), 'details'), param(url, 'details'), 'canonical details for ' + title);
        if (audio) {
            await page.waitForFunction(() => document.querySelector('#audio').readyState >= 2);
            assert.equal(await page.locator('#audio').evaluate(a => new URL(a.currentSrc).pathname), audio);
        } else assert.equal(await page.getAttribute('#audio', 'src'), null);
    };
    const switchTo = async n => {
        await page.click('#round-chip');
        await page.click('#round-list [data-round="' + n + '"]');
        await page.waitForURL('**/*round=' + n + '*');
    };
    await page.goto(one.href);
    await page.waitForSelector('#round-back');
    await page.waitForFunction(() => document.querySelector('#time-cur').textContent === '00:03.25');
    requests.length = 0;
    const gotDetails = page.waitForRequest('**/' + param(two, 'details'));
    await page.click('#round-back');
    await ready(two, 'Second');
    await gotDetails;
    assert.ok(!requests.includes('/' + first));
    assert.ok(!requests.includes('/' + param(one, 'details')));
    assert.equal(param(page.url(), 'panel'), 'notes');
    assert.equal(await page.locator('#audio').evaluate(a => a.currentTime), 3.25);
    await page.fill('#text', 'Second note'); await page.click('#save');
    await page.getByText('Second note', {exact:true}).waitFor();
    await switchTo(1); await ready(one, 'First', frozen.audioUrl);
    await page.waitForFunction(() => document.querySelector('#frame').contentWindow.__reviewDetails?.tracks
        .find(t => t.id === 'subs')?.clips[0]?.label === 'First');
    assert.equal(await page.textContent('#notes .m'), 'First note');
    assert.equal(await page.isVisible('#text'), false);
    await switchTo(2); await ready(two, 'Second');
    assert.equal(await page.textContent('#notes .m'), 'Second note');
    const current = await (await fetch(api)).json();
    assert.equal(current.notes[0].audio, param(two, 'audio'));
    console.log('ok  history → current → history → current, media, details, time and notes');
    const wrong = new URL(one); wrong.searchParams.set('round','2');
    await page.goto(wrong.href); await ready(two, 'Second');
    await page.click('#play');
    await page.waitForFunction(() => document.querySelector('#audio').currentTime > 3.5);
    await page.click('#play');
    await page.locator('#track').click({position:{x:90,y:8}});
    await page.waitForFunction(() => {
        const a = document.querySelector('#audio'), f = document.querySelector('#frame');
        return !a.seeking && a.currentTime < 3 && Math.abs(+f.contentDocument.body.textContent / 30 - a.currentTime) < .04;
    });
    console.log('ok  stale direct link, real playback and scrub');
    requests.length = 0;
    await page.goto(wrong.href + '&view=film'); await ready(two, 'Second');
    assert.ok(!requests.includes('/__vk/notes'), 'blind review does not request comments');

    // Recreate pre-binding CLI records, including the old query/audio/speed/script key.
    const historyPath = '.video-kit/review-rounds/' + sha('comp=test') + '.json';
    const legacy = (url, audio) => {
        const history = JSON.parse(fs.readFileSync(path.join(root, historyPath)));
        delete history.rounds.at(-1).media;
        put(historyPath, JSON.stringify(history));
        const file = '.video-kit/review-data/vk-review-data-' + sha([query, path.join(root, audio), null, null]) + '.json';
        put(file, fs.readFileSync(path.join(root, param(url, 'details'))));
        const link = new URL(url); link.searchParams.set('details', file);
        return link;
    };
    const oldTwo = legacy(two, second);
    await page.goto(wrong.href); await ready(oldTwo, 'Second');
    await switchTo(1); await ready(one, 'First', frozen.audioUrl);
    await page.click('#round-back'); await ready(oldTwo, 'Second');
    assert.equal(await page.textContent('#notes .m'), 'Second note');
    const reopened = await review('--audio', second);
    assert.equal(param(reopened, 'round'), '2');
    assert.equal((await (await fetch(api)).json()).history[1].media.audio, param(two, 'audio'));
    console.log('ok  blind review, old checkpoint metadata and unchanged-round upgrade');

    // Simulate an already-running pre-upgrade plugin with a live copy of the new templates.
    await page.route('**/__vk/notes?**', async route => {
        const result = await (await route.fetch()).json();
        delete result.media;
        result.history.forEach(row => delete row.media);
        await route.fulfill({json:result});
    });
    await page.goto(wrong.href);
    const safe = new URL(two); safe.searchParams.delete('details');
    await ready(safe, 'Second');
    assert.match(await page.textContent('#warn'), /details unavailable/);
    await page.goto(two.href); await ready(two, 'Second');
    await switchTo(1);
    await page.waitForFunction(() => document.querySelector('#time-cur').textContent === '00:03.25');
    await page.click('#round-back'); await ready(two, 'Second');
    await page.unroute('**/__vk/notes?**');
    console.log('ok  older server corrects audio and drops unverified details');

    film('Silent', 8);
    const silent = await review();
    const contaminated = new URL(two); contaminated.searchParams.set('round','3');
    requests.length = 0;
    await page.goto(contaminated.href); await ready(silent, 'Silent');
    assert.ok(!requests.includes(param(two, 'audio')));
    await page.click('#play');
    await page.waitForFunction(() => document.querySelector('#time-cur').textContent > '00:03.35');
    await page.goto(silent.href); await ready(silent, 'Silent');
    const frozenTwo = (await (await fetch(api + '&round=2')).json()).checkpoint;
    await switchTo(2); await ready(two, 'Second', frozenTwo.audioUrl);
    await page.click('#round-back'); await ready(silent, 'Silent');
    console.log('ok  silent current, audible history and silent return');

    config(false);
    film('Live', 7);
    const live = await review('--audio', second);
    await page.goto(live.href); await ready(live, 'Live');
    await switchTo(3); await ready(silent, 'Silent');
    await page.click('#round-back'); await ready(live, 'Live');
    const oldLive = legacy(live, second);
    const stale = new URL(one); stale.searchParams.set('round','4');
    await page.goto(stale.href); await ready(oldLive, 'Live');
    film('Unverified', 7);
    const unknown = new URL(stale); unknown.searchParams.delete('audio'); unknown.searchParams.delete('details');
    await page.goto(stale.href); await ready(unknown, 'Unverified');
    assert.match(await page.textContent('#warn'), /Cannot verify/);
    const latest = await review('--audio', first);
    await page.goto(latest.href); await ready(latest, 'Unverified');
    await switchTo(4); await ready(unknown, 'Unverified');
    assert.match(await page.textContent('#round-banner'), /current film/);
    await page.click('#round-back'); await ready(latest, 'Unverified');
    console.log('ok  checkpoint-free current, fingerprint recovery, unresolved and missing history');

    await page.click('#round-chip'); await page.click('#round-new'); await page.click('#round-new-confirm');
    const manual = new URL(latest); manual.searchParams.set('round','6');
    await page.waitForURL('**/*round=6*'); await ready(manual, 'Unverified');
    console.log('ok  new round from player inherits the selected media without checkpoints');

    await page.route('**/__vk/notes?**', route => route.fulfill({status:404}));
    const standalone = new URL(two); standalone.pathname = '/vk-review.html';
    standalone.searchParams.set('round','6');
    await page.goto(standalone.href); await ready(manual, 'Unverified');
    await switchTo(5);
    await page.waitForSelector('#round-back');
    assert.equal(await page.getAttribute('#audio', 'src'), null);
    await page.click('#round-back'); await ready(manual, 'Unverified');
    assert.deepEqual(errors, []);
    console.log('ok  standalone review uses persisted bindings without a notes API');

    await page.unroute('**/__vk/notes?**');
    config(true);
    const script = text => put('out/script.json', JSON.stringify([{start:0, end:5, text}]));
    const withScript = () => review('--new-round', '--audio', second, '--script', 'out/script.json');
    script('Original');
    const a = await withScript();
    script('Replacement');
    const b = await withScript();
    assert.notEqual(param(a,'details'), param(b,'details'));
    const getScript = link => JSON.parse(fs.readFileSync(path.join(root, param(link, 'details')))).prompter.lines[0].text;
    assert.equal(getScript(a), 'Original'); assert.equal(getScript(b), 'Replacement');
    const prior = (await (await fetch(api + '&round=' + param(a,'round'))).json()).checkpoint;
    await page.goto(a.href); await ready(a, 'Unverified', prior.audioUrl);
    await page.click('#round-back'); await ready(b, 'Unverified');
    assert.deepEqual(errors, []);
    console.log('ok  reused audio and script paths retain each round’s own details');

    // A cut with a speed but no fps carries only speed= in its link.
    put('video-kit.json', JSON.stringify({ url:origin, query, checkpoints:false, thumbs:false, diff:false, speed:1.5 }));
    film('Fast', 9);
    const fast = await review('--audio', first);
    assert.equal(param(fast, 'speed'), '1.5'); assert.equal(param(fast, 'fps'), null);
    const otherClock = new URL(fast);
    otherClock.searchParams.delete('speed'); otherClock.searchParams.set('fps', '30'); otherClock.searchParams.set('outfps', '30');
    await page.goto(otherClock.href); await ready(fast, 'Fast');
    assert.equal(param(page.url(), 'speed'), '1.5'); assert.equal(param(page.url(), 'fps'), null);
    assert.equal(await page.textContent('#time-total'), ' / 00:06.00');
    assert.deepEqual(errors, []);
    console.log('ok  a stored playback speed replaces a stale frame rate');
} finally {
    await browser?.close(); await server?.close();
    fs.rmSync(root, {recursive:true, force:true});
}
// Vite's file watcher on macOS sometimes keeps running after close(), and this finished process with it.
process.exit();
