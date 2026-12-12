// Exercise a complete edit through the review page and compare the two test tones in its proxy.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import videoKit from '../vite-plugin.mjs';
import { deps } from '../scripts/lib/core.mjs';

const run = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const kit = path.resolve(here, '..');
const modules = fs.realpathSync(path.join(here, 'fixture/node_modules'));
const { createServer } = await import(path.join(modules, 'vite/dist/node/index.js'));
const { chromium, ffmpeg } = deps(path.join(here, 'fixture'));
const project = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-test-audio-edit-'));
const sampleRate = 48000;
const duration = 4;
let server, browser;

async function vk(...args) {
    const { stdout } = await run(process.execPath, [path.join(kit, 'scripts/vk.mjs'), ...args, '--project', project], { cwd: project, timeout: 120_000 });
    return stdout.trim();
}

async function makeToneFile(name, terms, seconds = duration) {
    const expression = terms.map(hz => '0.08*sin(2*PI*' + hz + '*t)').join('+');
    await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'aevalsrc=' + expression + ':s=48000:d=' + seconds, '-ac', '2', path.join(project, name)]);
}

// A padded or clipped soundtrack must leave every frame intact, including the last one.
async function checkDuration(file, seconds) {
    const decode = async (...args) => (await run(ffmpeg, ['-v', 'error', '-i', file, ...args, 'pipe:1'],
        { encoding: 'buffer', maxBuffer: 1024 * 1024 })).stdout;
    const frames = await decode('-an', '-vf', 'scale=1:1', '-pix_fmt', 'gray', '-f', 'rawvideo');
    assert.equal(frames.length, seconds * 15, 'draft video frame count');
    const samples = await decode('-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 's16le');
    // AAC packets can include padding at the beginning and end.
    assert.ok(Math.abs(samples.length / 2 - seconds * sampleRate) <= 2048, 'audio length follows the picture');
    return samples;
}

// A voice tone at 440 Hz and a music tone at 880 Hz let us measure gains independently after AAC encoding.
async function relativeMusicDb(media) {
    const { stdout } = await run(ffmpeg, ['-v', 'error', '-i', media, '-ss', '0.5', '-t', '0.5', '-vn', '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', 'pipe:1'], { encoding: 'buffer', maxBuffer: 1024 * 1024 });
    assert.equal(stdout.length, sampleRate / 2 * 4);
    function magnitude(hz) {
        let real = 0, imag = 0;
        for (let i = 0; i < stdout.length / 4; i++) {
            const phase = 2 * Math.PI * hz * i / sampleRate;
            const sample = stdout.readFloatLE(i * 4);
            real += sample * Math.cos(phase);
            imag += sample * Math.sin(phase);
        }
        return Math.hypot(real, imag);
    }
    return 20 * Math.log10(magnitude(880) / magnitude(440));
}

try {
    fs.symlinkSync(modules, path.join(project, 'node_modules'));
    fs.writeFileSync(path.join(project, 'package.json'), '{"type":"module"}');
    fs.writeFileSync(path.join(project, 'voice.json'), JSON.stringify({ speed: 1, lines: [{ id: 'one', at: 0, start: 0, end: duration, dur: duration, file: 'voice.wav' }] }));
    fs.writeFileSync(path.join(project, 'index.html'), `<!doctype html><body style="background:#243">Audio edit test<script>
    const fps = Number(new URLSearchParams(location.search).get('fps') || 30);
    window.__director = { ready:true,pure:true,fps,totalFrames:fps*4,width:160,height:96,cuts:[],setFrame:async () => {} };
    </script></body>`);
    await Promise.all([makeToneFile('voice.wav', [440]), makeToneFile('music.wav', [880]), makeToneFile('mix.wav', [440, 880])]);
    const baseline = fs.readFileSync(path.join(project, 'mix.wav'));
    server = await createServer({ root: project, configFile: false, logLevel: 'error', plugins: [videoKit()], server: { host: '127.0.0.1', port: 0, hmr: false } });
    await server.listen();
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    const profile = { query: { comp: 'main' }, audio: 'mix.wav', voice: 'voice.json', music: 'music.wav', mixEditor: { voice: 'voice.wav', music: 'music.wav' } };
    fs.writeFileSync(path.join(project, 'video-kit.json'), JSON.stringify({ url: origin, query: profile.query, name: 'mix-test', fps: 30, speed: 1, preroll: 0, workers: 1, review: { profiles: [profile] } }));
    const review = new URL((await vk('review', '--audio', 'mix.wav', '--t', '1')).split('\n').find(line => line.startsWith('http')));
    const manifest = JSON.parse(fs.readFileSync(path.join(project, review.searchParams.get('details'))));
    const api = origin + '/__vk/mix?id=' + encodeURIComponent(manifest.mixEditor.id);
    const state = async () => { const r = await fetch(api); assert.equal(r.status, 200); return r.json(); };
    const initial = await state();
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ locale: 'en-US' });
    page.setDefaultTimeout(12000);
    await page.goto(review.href);
    await page.waitForFunction(() => document.querySelector('#time').textContent.startsWith('00:01.00'));
    await page.click('#mix-toggle');   // the mix panel opens from the control row
    assert.equal(await page.textContent('#mix-save'), 'Save');
    assert.equal(await page.textContent('#mix-mode-original'), 'Original');
    for (const [mode, file] of [['voice', 'voice.wav'], ['music', 'music.wav'], ['original', 'mix.wav']]) {
        await page.click('#mix-mode-' + mode);
        await page.waitForFunction(file => { const a = document.querySelector('#audio'); return a.readyState >= 2 && a.currentSrc.endsWith('/' + file) && Math.abs(a.currentTime - 1) < .02 && a.paused; }, file);
    }
    console.log('ok  solo and original select the right files at the same paused time');
    const slider = page.locator('#mix-music-db');
    await slider.fill('-3');
    await slider.dispatchEvent('change');
    await page.waitForFunction(() => { const a = document.querySelector('#audio'); return a.readyState >= 2 && !a.currentSrc.endsWith('/mix.wav'); });
    const preview = await page.locator('#audio').evaluate(el => el.currentSrc);
    assert.ok(Math.abs(await relativeMusicDb(preview) + 3) < .1);
    assert.equal((await state()).musicDb, 0);
    console.log('ok  the unsaved preview plays music at -3 dB while the project stays neutral');
    const saving = page.waitForResponse(res => res.request().method() === 'POST' && res.url().includes('/__vk/mix') && !new URL(res.url()).searchParams.has('preview'));
    await page.click('#mix-save'); assert.equal((await saving).status(), 200);
    assert.equal((await state()).musicDb, -3);
    const stale = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ voiceDb: 0, musicDb: -12, revision: initial.revision }) });
    assert.equal(stale.status, 409);
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#mix-music-db')?.value === '-3');
    await page.click('#mix-toggle');
    assert.equal((await state()).musicDb, -3);
    console.log('ok  saved edit survives a reload and stale tabs cannot overwrite it');
    const proxy = path.join(project, 'edited.mp4');
    await vk('proxy', '--audio', 'mix.wav', '--out', proxy);
    const proxyDb = await relativeMusicDb(proxy);
    assert.ok(Math.abs(proxyDb + 3) < .3, 'proxy relative music level ' + proxyDb);
    console.log('ok  proxy contains the saved music gain:', proxyDb.toFixed(2), 'dB');
    const otherReview = (await vk('review', '--audio', 'mix.wav', '--query', 'comp=other')).split('\n').find(line => line.startsWith('http'));
    const otherManifest = JSON.parse(fs.readFileSync(path.join(project, new URL(otherReview).searchParams.get('details'))));
    assert.ok(!otherManifest.mixEditor);
    const otherProxy = path.join(project, 'other.mp4');
    await vk('proxy', '--query', 'comp=other', '--audio', 'mix.wav', '--out', otherProxy);
    assert.ok(Math.abs(await relativeMusicDb(otherProxy)) < .3);
    console.log('ok  another cut with the same audio path keeps the original levels');
    await makeToneFile('short.wav', [440], 1);
    const padded = path.join(project, 'padded.mp4');
    await vk('proxy', '--audio', 'short.wav', '--out', padded);
    const pcm = await checkDuration(padded, duration);
    assert.ok(pcm.subarray(0, sampleRate).some(byte => byte !== 0));
    assert.ok(pcm.subarray(-sampleRate).every(byte => byte === 0), 'the tail is silent');
    const clipped = path.join(project, 'clipped.mp4');
    await vk('proxy', '--audio', 'mix.wav', '--from', '1', '--to', '2', '--out', clipped);
    await checkDuration(clipped, 1);
    console.log('ok  short audio is padded and longer audio is cut to the clip');
    const resetting = page.waitForResponse(res => res.request().method() === 'POST' && res.url().includes('/__vk/mix') && !new URL(res.url()).searchParams.has('preview'));
    await page.click('#mix-reset'); assert.equal((await resetting).status(), 200);
    const reset = await state();
    assert.equal(reset.musicDb, 0); assert.equal(reset.voiceDb, 0);
    assert.equal(reset.url, initial.url);
    assert.deepEqual(fs.readFileSync(path.join(project, 'mix.wav')), baseline);
    console.log('ok  reset restores the original unmodified master');
} finally {
    await browser?.close();
    if (server) { server.httpServer.closeAllConnections?.(); await server.close(); }
    fs.rmSync(project, { recursive: true, force: true });
}
