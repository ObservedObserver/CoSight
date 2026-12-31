// Integration checks for the film's own module graph, the hosted endpoints and the merged timeline.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { discoverStems, stemsResponse } from '../scripts/lib/review-stems.mjs';
import { buildReviewData, waveform } from '../scripts/lib/review-data.mjs';
import { deps } from '../scripts/lib/core.mjs';
import { freePort, inspectClip, readLanes } from './accept-autowire.mjs';

const kit = path.resolve(import.meta.dirname, '..');
const require = createRequire(path.join(import.meta.dirname, 'fixture/package.json'));
const { createServer } = require('vite');
const react = require('@vitejs/plugin-react');
const { chromium } = require('playwright-core');
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vk-autowire-')));
const dir = path.join(temp, 'film');
const file = name => path.join(dir, name);
const write = (name, contents) => fs.writeFileSync(file(name), contents);
const json = (name, data) => write(name, JSON.stringify(data));
let passed = 0, server, browser;
function ok(name, actual, expected = true) {
    assert.deepEqual(actual, expected, name);
    console.log('ok  ' + name);
    passed++;
}

/** A loud 220 Hz burst, plus any quieter tones: { from, to, hz, level }. With `right`, stereo with silence on the left. */
function wav(name, seconds, burstStart, burstEnd, tones = [], right = false) {
    const rate = 8000, channels = right ? 2 : 1, samples = seconds * rate * channels;
    const buf = Buffer.alloc(44 + samples * 2);
    buf.write('RIFF'); buf.writeUInt32LE(buf.length - 8, 4); buf.write('WAVEfmt ', 8);
    buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(channels, 22);
    buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2 * channels, 28);
    buf.writeUInt16LE(2 * channels, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36);
    buf.writeUInt32LE(samples * 2, 40);
    for (const { from, to, hz, level } of [{ from: burstStart, to: burstEnd, hz: 220, level: 24000 / 32768 }, ...tones])
        for (let i = Math.round(from * rate); i < to * rate; i++)
            buf.writeInt16LE(Math.round(level * 32768 * Math.sin(i * hz * 2 * Math.PI / rate)), 44 + 2 * (i * channels + channels - 1));
    write(name, buf);
}

const shots = [
    ['shot-open', 'Open', 'c0_open', '开篇', 0, 4],
    ['shot-main', 'Main', 'c1_main', '正文', 4, 9],
    ['shot-end', 'End', 'end', '正文', 9, 12],
];
const cfg = { dir, query: { comp: 'film' }, speed: 1, review: { musicPrefer: 'piano', profiles: [
    { query: { comp: 'film' }, audio: 'out/mix-v2.wav', voice: 'explicit.json' },
] } };
function fixture() {
    for (const folder of ['src/scenes', 'out/v2', 'out/v3', 'out/music']) fs.mkdirSync(file(folder), { recursive: true });
    fs.symlinkSync(fs.realpathSync(path.join(import.meta.dirname, 'fixture/node_modules')), file('node_modules'));
    json('package.json', { type: 'module' });
    json('video-kit.json', { query: cfg.query, speed: cfg.speed, review: cfg.review });
    for (const [, component, scene, , start] of shots) {
        write('src/scenes/' + scene + '.tsx', `
            export function ${component}() { return null; }
            export const CUTS = () => [${start}];
            export const BEATS = () => [{ at: ${start}, head: '${component} title' }];
            export const NOTES = () => ${start === 9 ? '[]' : `[{ at: ${start + 1}, text: '${component} note' }]`};
        `);
    }
    write('src/film.tsx', shots.map(([, c, scene]) => `import { ${c} } from './scenes/${scene}';`).join('\n') + `
        export const SHOTS = [${shots.map(([id, c, , , from, to]) => `{ id: '${id}', C: ${c}, from: ${from}, to: ${to} }`).join(',')}];
        export const FILM_CUTS = SHOTS.slice(1).map(s => s.from);
        export const FILM_DURATION = SHOTS.at(-1).to;
    `);
    write('src/chapters.tsx', "export const CHAPTERS = () => [{ at: 0, name: '开篇' }, { at: 4, name: '正文' }];");
    json('src/vo_v2.json', [{ id: 'line-first', text: '第一句', start: 1, end: 3 },
        { id: 'line-burst', text: '第二句', start: 4, end: 8 }]);
    write('src/vo.ts', "import lines from './vo_v2.json'; export const LINES = lines; export const VO_ESTIMATED = false;");
    json('src/subs_zh.json', [{ a: 1, b: 3, t: '第一句' }, { a: 4, b: 8, t: '第二句' }]);
    write('index.html', `<!doctype html><title>Auto-wire film</title><body><script type="module">
        import { FILM_CUTS, FILM_DURATION } from '/src/film.tsx';
        const params = new URLSearchParams(location.search);
        const fps = Number(params.get('fps') || 60), comp = params.get('comp');
        const duration = comp === 'shorter' ? FILM_DURATION - 1 : FILM_DURATION;
        window.__director = { ready: true, fps, duration, totalFrames: Math.round(duration * fps),
            lead: 0, width: 640, height: 360, cuts: comp === 'other' ? [2, 7] : FILM_CUTS, setFrame: async () => {} };
        if (comp === 'manual') window.__reviewDetails = { title: 'Manual edit', clock: 'source',
            tracks: [{ id: 'manual', label: '自订镜头', kind: 'shot', clips: [
                { id: 'manual-shot', label: 'My shot', kind: 'shot', start: 0, end: 12 }
            ] }] };
    </script></body>`);
    wav('out/mix-v2.wav', 12, 1, 2);
    // Hiss at −30 dBFS and 3 kHz: at the tail of the second line, and again after it has ended.
    wav('out/v2/vo.wav', 12, 6.5, 7, [{ from: 7.6, to: 7.9, hz: 3000, level: .0316 }, { from: 8.5, to: 9, hz: 3000, level: .0316 }]);
    wav('out/music/piano-bed-v2.wav', 10, 2, 3);
    wav('out/music/wolf-bed-v2.wav', 8, 1, 2);
    for (const name of ['mix-v2-wolf.wav', 'mix-v3-103.wav', 'mix-v9.wav', 'custom.wav'])
        fs.copyFileSync(file('out/mix-v2.wav'), file('out/' + name));
    wav('out/explicit.wav', 1, 0, 1);
    json('explicit.json', { speed: 1, lines: [
        { id: 'profile-line', text: '人工排入', start: 2, end: 3, dur: 1, file: 'out/explicit.wav' },
    ] });
}

async function checkStems() {
    const find = name => discoverStems(cfg, file('out/' + name));
    const main = find('mix-v2.wav');
    ok('v2 selects its voice and the piano bed', [main.tag, main.variant, main.voice, main.music],
        ['v2', [], file('out/v2/vo.wav'), file('out/music/piano-bed-v2.wav')]);
    ok('another preference picks the other bed', path.basename(discoverStems({ ...cfg, review: { musicPrefer: 'wolf' } }, file('out/mix-v2.wav')).music), 'wolf-bed-v2.wav');
    ok('both beds are offered', main.musicChoices.map(f => path.basename(f)).sort(), ['piano-bed-v2.wav', 'wolf-bed-v2.wav']);
    const wolf = find('mix-v2-wolf.wav');
    ok('wolf variant selects the wolf bed', [wolf.tag, wolf.variant, wolf.music], ['v2', ['wolf'], file('out/music/wolf-bed-v2.wav')]);
    const sped = find('mix-v3-103.wav');
    ok('speed suffix is a variant when out/v3 exists', [sped.tag, sped.variant, sped.voice], ['v3', ['103'], null]);
    const none = find('mix-v9.wav');
    ok('unmatched mix cannot borrow stems', [none.tag, none.voice, none.music, none.musicChoices], ['v9', null, null, []]);
    const custom = find('custom.wav');
    ok('non-mix name has no convention tag', [custom.tag, custom.variant, custom.voice, custom.music], [null, [], null, null]);
    const fallback = await stemsResponse(cfg, file('out/mix-v3-103.wav'));
    ok('no voice stem falls back to the waveform of this mix',
        fallback.mix?.file === 'out/mix-v3-103.wav' && fallback.mix.wave.duration === 12 && fallback.mix.wave.peaks.some(p => p > .5));
    ok('warning names the mismatched voice table and mix', fallback.voTag === 'v2' && fallback.warnings.some(w => w.includes('v2') && w.includes('v3')));
}

async function checkPeaks() {
    const ffmpeg = deps(dir).ffmpeg, cache = path.join(temp, 'peaks');
    wav('out/right.wav', 2.1, 0, 1, [{ from: 1.2, to: 1.4, hz: 3000, level: .0316 }], true);
    const { duration, peaks } = await waveform(file('out/right.wav'), ffmpeg, cache);
    const top = (from, to) => Math.max(...peaks.slice(Math.round(from * 25), Math.round(to * 25)));
    ok('peaks cover the whole file, 25 a second', [duration, peaks.length], [2.1, 53]);
    ok('sound in one channel keeps its level', Math.abs(top(0, 1) - 24000 / 32768) < .001);
    ok('hiss above 1 kHz keeps its level', Math.abs(top(1.2, 1.4) - .0316) < .001);
    ok('silence around it stays silent', [top(1, 1.2), top(1.4, 2.1)], [0, 0]);
    ok('without a cache only the duration is measured', await waveform(file('out/right.wav'), ffmpeg, null), { duration: 2.1, peaks: [] });
    write('out/broken.wav', 'not audio');
    await assert.rejects(waveform(file('out/broken.wav'), ffmpeg, cache));
}

async function serve() {
    // Only the private probe copy is touched by the cache-busting check. All other
    // templates and libraries come straight from the source checkout, via the normal VK_KIT_DEV route.
    const copy = path.join(temp, 'kit');
    const templates = path.join(copy, 'templates');
    fs.mkdirSync(templates, { recursive: true });
    fs.copyFileSync(path.join(kit, 'vite-plugin.mjs'), path.join(copy, 'vite-plugin.mjs'));
    fs.symlinkSync(path.join(kit, 'scripts'), path.join(copy, 'scripts'));
    const probeFile = path.join(templates, 'vk-review-probe.js');
    for (const name of fs.readdirSync(path.join(kit, 'templates'))) {
        const source = path.join(kit, 'templates', name), target = path.join(templates, name);
        if (target === probeFile) fs.copyFileSync(source, target);
        else fs.symlinkSync(source, target);
    }
    process.env.VK_KIT_DEV = copy;
    const { default: videoKit } = await import('../vite-plugin.mjs');
    server = await createServer({ root: dir, configFile: false, cacheDir: path.join(temp, 'vite-cache'),
        plugins: [react(), videoKit()], server: { host: '127.0.0.1', port: await freePort(), strictPort: true,
            hmr: false, fs: { strict: false } } });
    await server.listen();
    const base = 'http://127.0.0.1:' + server.httpServer.address().port;
    async function probeUrl() {
        const response = await fetch(base + '/__vk/probe-url');
        assert.equal(response.status, 200);
        return (await response.json()).url;
    }
    const original = await probeUrl();
    const response = await fetch(new URL(original, base));
    ok('probe URL serves the transformed JavaScript module', response.ok && /javascript/.test(response.headers.get('content-type'))
        && (await response.text()).includes('window.__reviewAuto'));
    const stamp = new Date(fs.statSync(probeFile).mtimeMs + 10000);
    fs.utimesSync(probeFile, stamp, stamp);
    ok('changing just the probe mtime changes its URL', (await probeUrl()) !== original);
    const stems = base + '/__vk/stems?audio=/out/';
    const r = await fetch(stems + 'mix-v2.wav');
    const data = await r.json();
    ok('stems endpoint exposes the schema and relative paths', [r.status, data.schema, data.tag, data.voTag,
        data.voice?.file, data.music?.file, data.mix, data.warnings],
    [200, 1, 'v2', 'v2', 'out/v2/vo.wav', 'out/music/piano-bed-v2.wav', null, []]);
    ok('voice and music have decoded waveforms', [data.voice.wave.duration, data.music.wave.duration],
        [12, 10]);
    ok('stems return numeric peaks for both files', [data.voice, data.music].every(s =>
        Array.isArray(s.wave.peaks) && s.wave.peaks.every(Number.isFinite) && Math.max(...s.wave.peaks) > .5));
    ok('missing audio returns 404', (await fetch(stems + 'absent.wav')).status, 404);
    ok('POST returns 405', (await fetch(stems + 'mix-v2.wav', { method: 'POST' })).status, 405);
    return base;
}

async function browserChecks(base) {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1400, height: 900 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    async function open(comp, speed = 1, audio = '/out/mix-v2.wav', details) {
        const params = new URLSearchParams({ page: 'comp=' + comp, fps: String(60 / speed), outfps: '60' });
        if (audio) params.set('audio', audio);
        if (details) params.set('details', details);
        await page.goto(base + '/__vk/review?' + params);
        await page.waitForFunction(() => document.querySelector('#frame')?.contentWindow?.__reviewAuto);
        await page.waitForLoadState('networkidle');
        await page.locator('.lane-label').first().waitFor();
        return page.evaluate(() => document.querySelector('#frame').contentWindow.__reviewAuto);
    }
    const expected = [['镜头', 3], ['配音', 2], ['配乐', 1], ['字幕', 2], ['标题', 3], ['注释', 2]];
    const lanes = async () => (await page.evaluate(readLanes)).map(l => [l.label, l.count]);
    ok('film probe matches its director without import problems', await open('film'), { ok: true, reason: '', problems: [] });
    ok('timeline lane order and clip counts', await lanes(), expected);
    const heights = await page.locator('.lane-label').evaluateAll(rows => rows.map(r => r.getBoundingClientRect().height));
    ok('voice and shot lanes have more room than text lanes', heights[1] > heights[2] && heights[0] > heights[3]);
    ok('chapters stay searchable without a lane', (await inspectClip(page, 'chapter-2', '章节')).start, 4);
    // Sample inside the voice lane, below labels and off the waveform's centre line.
    // The tall, loud bars cross this row. Silence in the same clip does not.
    const painted = await page.evaluate(() => {
        const canvas = document.querySelector('#assembly-canvas');
        const lane = [...document.querySelectorAll('.lane-label')].find(el => el.firstChild.textContent === '配音');
        const box = lane.getBoundingClientRect(), bounds = canvas.getBoundingClientRect();
        const y = Math.floor((box.top - bounds.top + box.height * .76) * canvas.height / bounds.height);
        function tealFraction(from, to) {
            const x = Math.floor(canvas.width * from / 12), width = Math.floor(canvas.width * (to - from) / 12);
            const pixels = canvas.getContext('2d').getImageData(x, y, width, 1).data;
            let colored = 0;
            for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 1] - pixels[i] > 40) colored++;
            return colored / width;
        }
        return { loud: tealFraction(6.6, 6.9), quiet: tealFraction(5.2, 5.8) };
    });
    ok('the drawn voice lane shows tall bars only in the burst', painted.loud > .25 && painted.quiet < .1);
    // How far the waveform reaches from its centre line, in CSS pixels, in the middle of a stretch.
    const reach = await page.evaluate(() => {
        const canvas = document.querySelector('#assembly-canvas');
        const lane = [...document.querySelectorAll('.lane-label')].find(el => el.firstChild.textContent === '配音');
        const box = lane.getBoundingClientRect(), bounds = canvas.getBoundingClientRect(), dpr = canvas.height / bounds.height;
        const mid = box.top - bounds.top + 4 + 28;
        return [6.75, 7.75, 8.3, 8.75].map(t => {
            const x = Math.floor(canvas.width * t / 12);
            for (let d = 10; d > 0; d--) {
                const [r, g] = canvas.getContext('2d').getImageData(x, Math.floor((mid + d - .5) * dpr), 1, 1).data;
                if (g - r > 40) return d;
            }
            return 0;
        });
    });
    ok('hiss at −30 dBFS is drawn at half height, inside a line and between lines', reach[0] >= 9 && reach[1] >= 4 && reach[1] <= 6 && reach[3] === reach[1]);
    ok('silence between lines stays flat', reach[2] <= 1);
    const voice = await inspectClip(page, 'line-burst', '配音', true);
    const loud = voice.peaks.flatMap((v, i) => v > .5 ? [4 + 4 * i / voice.peaks.length] : []);
    ok('selected voice slice places the loud burst at source 6.5–7.0 s',
        loud.length > 0 && Math.abs(loud[0] - 6.5) < .06 && Math.abs(loud.at(-1) - 7) < .06);
    for (const [id, , scene, chapter] of shots) {
        const { detail } = await inspectClip(page, id, '镜头');
        ok(id + ' detail identifies its chapter module and chapter',
            [detail['素材 / 代码']?.split(' · ')[0], detail['所在章节']], ['src/scenes/' + scene + '.tsx', chapter]);
    }
    const speed = 1.05;
    await open('film', speed);
    for (const [id, lane, start, end] of [['shot-main', '镜头', 4, 9], ['line-burst', '配音', 4, 8], ['music-bed', '配乐', 0, 10]]) {
        const clip = await inspectClip(page, id, lane);
        ok(lane + ' start and end follow the 1.05× clock',
            Math.abs(clip.start - start / speed) < .0001 && Math.abs(clip.end - end / speed) < .0001);
    }
    for (const comp of ['other', 'shorter']) {
        const auto = await open(comp, 1, comp === 'other' ? '/out/mix-v2.wav' : null);
        const note = page.locator('#assembly-note');
        ok(comp + ' uses only director cuts and displays the probe reason', !auto.ok && /切点或总长不同/.test(auto.reason)
            && await note.isVisible() && (await note.textContent()).includes(auto.reason));
        // The explicitly selected mix may still supply a music bed on an alternate composition.
        const pictureLanes = (await lanes()).filter(([label]) => label !== '配乐');
        ok(comp + ' plain lane has exactly the director intervals', pictureLanes, [['切点区间', 3]]);
        const clip = await inspectClip(page, 'cut-1', '切点区间');
        ok(comp + ' plain cuts use this composition’s own boundaries', [clip.start, clip.end], comp === 'other' ? [2, 7] : [4, 9]);
    }
    const manual = await open('manual', 1, null);
    ok('project-provided details survive a successful probe',
        manual.ok && (await page.title()).includes('Manual edit') && (await lanes())[0][0] === '自订镜头');
    const details = await buildReviewData(cfg, file('out/mix-v2.wav'));
    await open('film', 1, '/out/mix-v2.wav', details);
    ok('explicit profile replaces the automatic voice lane', await lanes(), expected.map(([label, n]) =>
        label === '配音' ? ['配音 · 旁白', 1] : [label, n]));
    ok('explicit voice clip comes from the profile', (await inspectClip(page, 'profile-line', '配音 · 旁白')).source, 'out/explicit.wav');
    ok('all review pages ran without page errors', errors, []);
}

try {
    fixture();
    await checkStems();
    await checkPeaks();
    const base = await serve();
    await browserChecks(base);
    console.log(passed + ' checks passed');
} finally {
    await browser?.close();
    await server?.close();
    fs.rmSync(temp, { recursive: true, force: true });
}
