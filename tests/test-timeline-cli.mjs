// Browser integration. Use a private copy so the declaration hints refer to real source lines.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createServer } from 'vite';
import videoKit from '../vite-plugin.mjs';
import { deps, launch, loadConfig } from '../scripts/lib/core.mjs';
import { readStructure } from '../scripts/lib/fingerprint.mjs';

const fixture = path.join(import.meta.dirname, 'fixture');
const kit = path.dirname(import.meta.dirname);
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vk-timeline-')));
const file = name => path.join(dir, name);
const run = promisify(execFile);
const command = async (name, ...args) => (await run(process.execPath, [path.join(kit, 'scripts/vk.mjs'), name, '--project', dir, ...args])).stdout;
const vk = (...args) => command('timeline', ...args);
const json = async (...args) => JSON.parse(await vk('--json', ...args));
const tagged = ['--query', 'case=tagged'];

// As in the review clock tests, expose variants of the same composition by query.
const variant = {
    name: 'fixture-timeline',
    transform(code, id) {
        if (id !== file('src/main.tsx')) return;
        return code + `
            const mode = new URLSearchParams(location.search).get('case');
            if (mode === 'other') window.__director.cuts = [1];
            if (mode === 'manual') window.__reviewDetails = { clock: 'film', tracks: [
                { id: 'manual', label: 'Manual', kind: 'shot', clips: [{ id: 'only', start: 1, end: 2 }] },
            ] };
            if (mode === 'rates') {
                const params = new URLSearchParams(location.search);
                const d = window.__director;
                d.fps = Number(params.get('fps') || params.get('native'));
                d.totalFrames = 6 * d.fps;
                d.cuts = [1.01];
                d.pure = true;
                d.setFrame = f => { d.frame = f; d.shot = f / d.fps < 1.01 ? 'intro' : 'desk'; };
                window.__reviewDetails = { clock: 'story', tracks: [{ id: 'shots', label: 'Shots', kind: 'shot', clips: [
                    { id: 'intro', start: 0, end: 1.01 }, { id: 'desk', start: 1.01, end: 6, track: 'broll' },
                ] }] };
            }`;
    },
};
async function serve(plugin, check) {
    const server = await createServer({ configFile: path.join(fixture, 'vite.config.mjs'), root: dir, logLevel: 'error',
        cacheDir: file('vite-cache'), plugins: [variant, ...(plugin ? [videoKit()] : [])] });
    try {
        await server.listen();
        await check();
    } finally {
        server.httpServer.closeAllConnections?.();
        await server.close();
    }
}

async function checkRates(cfg) {
    const browser = await launch(deps(dir).chromium);
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(10000);
        // At 1.011s a 60 fps clock is already in desk, whereas a 30 fps clock is still in intro.
        for (const [native, fps, speed, sourceFps, outputFps, frame, shot] of [
            [60, 30, undefined, 30, 30, 30, 'intro'],
            [60, 30, 1.5, 20, 30, 30, 'desk'],
            [24, undefined, 1.5, 16, 24, 24, 'desk'],
            [24, undefined, undefined, 24, 24, 24, 'intro'],
        ]) {
            const query = { case: 'rates', native: String(native) };
            fs.writeFileSync(file('video-kit.json'), JSON.stringify({ ...cfg, fps, speed, query, checkpoints: false }));
            const timeline = await json('--at', '1.011');
            assert.deepEqual([timeline.timebase.sourceFps, timeline.timebase.outputFps, timeline.at.frame,
                timeline.tracks[0].clips[0].id], [sourceFps, outputFps, frame, shot]);
            const probe = JSON.parse(await command('probe', '--t', '1.011', '--js', '[__director.fps, __director.frame, __director.shot]'));
            assert.deepEqual(probe, [sourceFps, frame, shot]);
            const url = (await command('review', '--t', '1.011')).split('\n')[0];
            await page.goto(url);
            const shown = await page.waitForFunction(() => {
                const d = document.querySelector('#frame').contentWindow.__director;
                return d?.shot && [d.fps, d.frame, d.shot];
            });
            assert.deepEqual(await shown.jsonValue(), probe);
        }
        console.log('ok  review, timeline and probe agree with configured or native fps, with and without speed');
    } finally { await browser.close(); }
}

try {
    for (const name of ['index.html', 'src', 'package.json']) fs.cpSync(path.join(fixture, name), file(name), { recursive: true });
    fs.symlinkSync(fs.realpathSync(path.join(fixture, 'node_modules')), file('node_modules'), 'dir');
    const cfg = JSON.parse(fs.readFileSync(path.join(fixture, 'video-kit.json'), 'utf8'));
    cfg.layout = { scenes: ['src/shots_*.tsx'] };
    cfg.review = { profiles: [{ audio: 'mix.wav', voice: 'voice.json', query: { case: 'tagged' } }] };
    await run(deps(dir).ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '1', file('mix.wav')]);
    fs.writeFileSync(file('voice.json'), JSON.stringify({ lines: [
        { id: 'line/1', file: 'mix.wav', text: 'Hello', at: 5, start: 5.1, end: 5.9, dur: .8 },
    ] }));
    fs.writeFileSync(file('video-kit.json'), JSON.stringify(cfg));
    const film = fs.readFileSync(file('src/film.tsx'), 'utf8') + `
        const tagged = new URLSearchParams(location.search).get('case') === 'tagged';
        const reviewShots = [
            { id: 'title', from: 0, to: 3, C: ShotA },
            { id: 'desk', from: 3, to: 6, C: ShotB, ...(tagged && { track: 'broll' }) },
            { id: 'middle', from: 6, to: 9, C: ShotC },
            { id: 'end', from: 9, to: TOTAL, C: ShotD },
        ];
        export { reviewShots as SHOTS };
        const another = { id: 'title' };
        if (new URLSearchParams(location.search).get('case') === 'invalid') {
            reviewShots.push({ id: 'bad', from: 10, to: 9, C: ShotD });
        }`;
    fs.writeFileSync(file('src/film.tsx'), film);

    await serve(true, async () => {
        const browser = await launch(deps(dir).chromium);
        try {
            const config = loadConfig({ project: dir });
            const old = await readStructure(browser, config);
            assert.ok(old.ok, old.reason);
            assert.deepEqual(old.tracks.shots.map(c => c.id), ['title', 'desk', 'middle', 'end']);
            assert.deepEqual(await readStructure(browser, { ...config, query: { case: 'tagged' } }), old);
        } finally { await browser.close(); }
        const old = await json();
        assert.deepEqual(old.tracks.map(t => t.id), ['shots']);
        assert.deepEqual(old.problems, []);
        assert.equal(old.tracks[0].clips[0].decl.lineHint, undefined);
        const split = await json(...tagged);
        assert.deepEqual(split.tracks.map(t => t.id), ['shots', 'broll']);
        assert.deepEqual(split.cuts, [3, 6, 9]);
        assert.equal(split.alignment[1].clipRef, 'broll/desk');
        const desk = split.tracks[1].clips[0];
        assert.deepEqual(desk.implementation, { file: 'src/shots_ab.tsx', symbol: 'ShotB' });
        assert.deepEqual(desk.decl, { file: 'src/film.tsx', lineHint: film.split('\n').findIndex(s => s.includes("id: 'desk'")) + 1 });
        const role = await vk(...tagged, '--role', 'broll');
        assert.match(role, /broll\/desk +03.00–06.00/);
        assert.doesNotMatch(role, /shots\//);
        const at = await vk(...tagged, '--at', '0:05.5');
        assert.match(at, /frame 165 · page 5.5 s · story 5.5 s/);
        assert.match(at, /broll\/desk.*ShotB.*placed src\/film.tsx:~\d+.*\[page\]/);
        assert.deepEqual((await json(...tagged, '--clip', 'broll/desk')).tracks[0].clips, [desk]);
        assert.match(await vk(...tagged, '--clip', 'broll/desk'), /"symbol": "ShotB"/);
        await assert.rejects(vk(...tagged, '--clip', 'broll/des'), e => e.code === 1 && e.stderr.includes('broll/desk'));
        const audio = await json(...tagged, '--audio', file('mix.wav'), '--media', 'mix.wav');
        assert.deepEqual(audio.tracks.map(t => [t.id, t.origin]), [['voice-N', 'profile']]);
        const line = audio.tracks[0].clips[0];
        assert.deepEqual([line.ref, line.start, line.end, line.speechStart], ['voice-N/line%2F1', 5, 6, 5.1]);
        assert.ok(!('wave' in line));
        const unmatched = await json('--audio', file('mix.wav'));
        assert.deepEqual(unmatched.problems, [{ code: 'data.noProfile', severity: 'info' }]);
        const speedMismatch = await json(...tagged, '--audio', file('mix.wav'), '--speed', '1.5');
        assert.deepEqual(speedMismatch.problems, [{ code: 'data.speed', severity: 'warning' }]);
        const invalid = await json('--query', 'case=invalid');
        assert.ok(invalid.problems.some(p => p.code === 'clip.invalidTime' && p.params.id === 'bad'));
        const other = await json('--query', 'case=other');
        assert.deepEqual(other.tracks.map(t => [t.id, t.origin]), [['cuts', 'inferred']]);
        assert.deepEqual(other.cuts, [1]);
        assert.ok(other.problems.some(p => p.code === 'probe.wrongCut'));
        assert.equal((await json('--query', 'case=manual')).primaryVideoTrackId, 'manual');
        console.log('ok  live tags, unchanged structure, unique declarations, clip lookup and wrong composition');
    });
    await serve(false, async () => {
        const basic = await json();
        assert.deepEqual(basic.tracks.map(t => [t.id, t.origin]), [['cuts', 'inferred']]);
        assert.deepEqual(basic.tracks[0].clips.map(c => c.start), [0, 3, 6, 9]);
        const explicit = await json('--query', 'case=manual', '--speed', '1.5', '--at', '1');
        assert.deepEqual(explicit.at, { film: 1, frame: 30, page: 1.5, story: 1.5 });
        assert.equal(explicit.tracks[0].clips[0].ref, 'manual/only');
        assert.deepEqual(explicit.problems, []);
        console.log('ok  without plugin, explicit details win and cuts are the fallback');
    });
    assert.ok(!fs.existsSync(file('.video-kit')));
    await serve(true, () => checkRates(cfg));
} finally {
    fs.rmSync(dir, { recursive: true, force: true });
}
