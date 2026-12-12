// Review filmstrip cache, HTTP contract and midpoint captures from the 12-second fixture.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { writeThumbSheets } from '../scripts/thumbs.mjs';
import { deps, imageDimensions, loadConfig, sha, sleep } from '../scripts/lib/core.mjs';
import { reviewFingerprint } from '../scripts/lib/review-rounds.mjs';
import { useBrowsers } from '../scripts/lib/env.mjs';
import { readThumbs, startThumbs, thumbsDir, thumbsFileGuard, thumbsKey, thumbsMiddleware, thumbsStatus } from '../scripts/lib/review-thumbs.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const kit = path.dirname(here);
const fx = path.join(here, 'fixture');
const modules = fs.realpathSync(path.join(fx, 'node_modules'));
useBrowsers();
const exec = promisify(execFile);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-thumbs-test-'));
const cache = path.join(fx, '.video-kit/review-thumbs');
const cfg = loadConfig({ project: fx });
const ffmpeg = deps(fx).ffmpeg;
const ok = name => console.log('ok   ' + name);

// Exercise the command with the shared CLI parser, independently of the dispatch table.
function command(args = [], env = {}) {
    const script = "import thumbs from './scripts/thumbs.mjs'; import { parseArgs } from './scripts/lib/core.mjs'; import { withLanguage } from './scripts/lib/i18n.mjs'; await withLanguage('en', () => thumbs(parseArgs(process.argv.slice(1))))";
    return exec(process.execPath, ['--input-type=module', '-e', script, '--', '--project', fx, ...args], {
        cwd: kit, env: { ...process.env, ...env }, timeout: 90_000,
    });
}

function request(root, method, url, headers = {}) {
    const res = {
        writeHead(code, headers) { this.code = code; this.headers = headers; return this; },
        end(body) { this.data = JSON.parse(body); },
    };
    thumbsMiddleware(root)({ method, url, headers }, res);
    return res;
}

async function waitFor(check) {
    const start = Date.now();
    while (!check()) {
        if (Date.now() - start > 5000) throw new Error('timed out waiting for detached build');
        await sleep(20);
    }
}

async function testCache() {
    const cut = loadConfig({ project: fx, query: 'z=two+words&a=1&empty=', speed: 1.25 });
    const key = sha([[['a', '1'], ['z', 'two words']], 1.25]);
    assert.equal(thumbsKey(cut), key);
    assert.equal(thumbsKey({ ...cut, query: { a: '1', z: 'two words' } }), key);
    assert.notEqual(thumbsKey(cfg), key);
    const dir = thumbsDir(cut);
    assert.equal(dir, path.join(cache, key));
    const url = '/?page=' + encodeURIComponent('a=1&empty=&z=two+words') + '&speed=1.25';
    const headers = { origin: 'http://localhost:4699', host: 'localhost:4699' };
    const get = () => request(fx, 'GET', url, headers);
    assert.deepEqual(get().data, { schema: 1, status: 'none', stale: false, index: null });
    assert.equal(get().headers['cache-control'], 'no-store');
    assert.equal(request(fx, 'DELETE', url).code, 405);
    assert.equal(request(fx, 'POST', url, { ...headers, origin: 'http://other.test' }).code, 403);
    assert.equal(request(fx, 'GET', '/?speed=bad').code, 400);
    ok('cut keys, GET, invalid speed, method and origin');

    fs.mkdirSync(dir, { recursive: true });
    const lock = path.join(dir, 'build.lock');
    fs.mkdirSync(lock);
    const owner = process.pid + '-fixture.lock';
    const record = path.join(lock, owner);
    fs.writeFileSync(record, '');
    assert.equal(get().data.status, 'building');
    const post = request(fx, 'POST', url, headers);
    assert.equal(post.code, 200);
    assert.equal(post.data.status, 'building');
    assert.deepEqual(fs.readdirSync(lock), [owner]);
    fs.utimesSync(record, new Date(0), new Date(0));
    assert.equal(get().data.status, 'none');
    const dead = path.join(lock, '2147483647-fixture.lock');
    fs.renameSync(record, dead);
    fs.utimesSync(dead, new Date(), new Date());
    assert.equal(get().data.status, 'none');
    ok('POST sees a CLI build, expired and dead-PID locks are ignored');

    // A recording child makes double spawning observable without starting a second renderer.
    const scripts = path.join(tmp, 'scripts');
    fs.mkdirSync(scripts);
    const log = path.join(tmp, 'calls');
    const done = path.join(tmp, 'finish');
    fs.writeFileSync(path.join(scripts, 'vk.mjs'), `import fs from 'node:fs';
        import { claimThumbs } from ${JSON.stringify(new URL('../scripts/lib/review-thumbs.mjs', import.meta.url).href)};
        const lock = claimThumbs(${JSON.stringify(cut)}, JSON.parse(process.env.VK_THUMBS_JOB).token);
        fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');
        for (let i = 0; i < 300 && !fs.existsSync(${JSON.stringify(done)}); i++) await new Promise(r => setTimeout(r, 20));
        lock.release();`);
    assert.equal(startThumbs(cut, { kit: tmp }).status, 'building');
    assert.equal(startThumbs(cut, { kit: tmp }).status, 'building');
    await waitFor(() => fs.existsSync(log));
    assert.equal(get().data.status, 'building');
    assert.notEqual(Number(fs.readdirSync(lock)[0].split('-')[0]), process.pid);
    fs.writeFileSync(done, '');
    await waitFor(() => get().data.status === 'none');
    assert.deepEqual(JSON.parse(fs.readFileSync(log)), ['thumbs', '--project', fx, '--query', 'z=two+words&a=1&empty=', '--speed', '1.25']);
    ok('two starts spawn one detached command, reclaim a dead lock and release on exit');

    const name = 'sprite-test-0.jpg';
    const index = {
        version: 1, generatedAt: new Date().toISOString(), fingerprint: reviewFingerprint(cut, null),
        query: cut.query, speed: cut.speed, duration: 12, every: 4, count: 3, cell: [240, 136], cols: 10, perSheet: 100, sheets: [name],
    };
    fs.writeFileSync(path.join(dir, name), '');
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
    assert.deepEqual(get().data, { schema: 1, status: 'ready', stale: false, index: { ...index, urls: [`/.video-kit/review-thumbs/${key}/${name}`] } });
    const hit = await command(['--query', 'a=1&z=two+words', '--speed', '1.25'], { PLAYWRIGHT_BROWSERS_PATH: tmp });
    assert.equal(hit.stdout.trim(), 'thumbs: up to date · 3 frames');
    assert.equal(readThumbs(cut).generatedAt, index.generatedAt);
    const source = path.join(fx, 'src/words.json');
    const original = fs.readFileSync(source);
    try {
        fs.appendFileSync(source, '\n');
        assert.equal(readThumbs(cut).stale, true);
        assert.equal(get().data.stale, true);
    } finally {
        fs.writeFileSync(source, original);
    }
    assert.equal(readThumbs(cut).stale, false);
    ok('published URLs, content fingerprint and cache hit with no browser installed');

    const guard = thumbsFileGuard();
    const allowed = '/' + key + '/' + name;
    function check(method, url, expected) {
        let status;
        guard({ method, url }, { writeHead(code) { status = code; return this; }, end() {} }, () => { status = 200; });
        assert.equal(status, expected, method + ' ' + url);
    }
    check('GET', allowed, 200);
    check('HEAD', allowed + '?v=1', 200);
    check('POST', allowed, 404);
    for (const url of ['/bad/' + name, '/' + key + '/index.json', '/' + key + '/build.lock',
        allowed + '/..', allowed + '.js', '/' + key + '/%2e%2e/' + name, '/else/../' + key + '/' + name]) check('GET', url, 404);
    ok('only GET/HEAD of a sprite passes the static file guard');
}

async function pixel(file, x, y) {
    const { stdout } = await exec(ffmpeg, ['-loglevel', 'error', '-i', file, '-vf', `format=rgb24,crop=1:1:${x}:${y}`,
        '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { encoding: 'buffer' });
    return [...stdout];
}

async function testCapture() {
    const [r] = await Promise.all([command(), waitFor(() => thumbsStatus(cfg).status === 'building')]);
    assert.match(r.stdout, /^thumbs: 3 frames every 4 s · 1 sheet · [\d.]+ s\s*$/);
    const index = readThumbs(cfg);
    const { sheets, generatedAt, ...rest } = index;
    assert.deepEqual(rest, {
        version: 1, fingerprint: reviewFingerprint(cfg, null), query: {}, speed: 1, duration: 12, every: 4,
        count: 3, cell: [240, 136], cols: 10, perSheet: 100, stale: false,
    });
    assert.equal(new Date(generatedAt).toISOString(), generatedAt);
    assert.match(sheets[0], /^sprite-[a-f0-9]{16}-0\.jpg$/);
    const dir = thumbsDir(cfg);
    const sheet = path.join(dir, sheets[0]);
    assert.deepEqual(imageDimensions(fs.readFileSync(sheet)), [2400, 136]);
    // The midpoints 2, 6, 10 s show the backgrounds of shots A, C, D.
    const expected = [[16, 32, 48], [51, 51, 102], [102, 51, 51]];
    for (const [k, rgb] of expected.entries()) {
        const px = await pixel(sheet, k * 240 + 200, 100);
        assert.ok(px.every((v, i) => Math.abs(v - rgb[i]) <= 6), `cell ${k}: ${px} vs ${rgb}`);
    }
    ok('index shape, JPEG dimensions and shot colours in midpoint order');

    const hit = await command([], { PLAYWRIGHT_BROWSERS_PATH: tmp });
    assert.equal(hit.stdout.trim(), 'thumbs: up to date · 3 frames');
    assert.equal(readThumbs(cfg).generatedAt, generatedAt);
    await command(['--force']);
    assert.notEqual(readThumbs(cfg).generatedAt, generatedAt);
    ok('second capture reuses generatedAt, --force rebuilds');

    // 101 cells put the last partial interval on a new sheet, clamped to the final film frame.
    await command(['--every', '0.1199', '--width', '64']);
    const multi = readThumbs(cfg);
    assert.equal(multi.count, 101);
    assert.equal(multi.sheets.length, 2);
    assert.deepEqual(multi.sheets.map(n => imageDimensions(fs.readFileSync(path.join(dir, n)))), [[640, 360], [640, 36]]);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['index.json', ...multi.sheets].sort());
    const last = await pixel(path.join(dir, multi.sheets[1]), 59, 30);
    assert.ok(last[0] > last[1] + 35);
    ok('custom settings rebuild, multi-row and multi-sheet layout, previous sprites collected');

    // At 2×, the first midpoint (film 2 s) lies in the green shot at source 4 s.
    await command(['--speed', '2']);
    const fast = loadConfig({ project: fx, speed: 2 });
    const sped = readThumbs(fast);
    assert.equal(sped.duration, 6);
    assert.equal(sped.count, 2);
    const green = await pixel(path.join(thumbsDir(fast), sped.sheets[0]), 200, 100);
    assert.ok(green[1] > 155 && green[0] < 10 && green[2] < 10);
    ok('sped-up cut samples the finished film clock');

    const query = 'failFrame=180';
    const partial = await command(['--query', query]);
    assert.match(partial.stdout, / · 1 failed\s*$/);
    const failed = loadConfig({ project: fx, query });
    const partialSheet = path.join(thumbsDir(failed), readThumbs(failed).sheets[0]);
    assert.ok((await pixel(partialSheet, 440, 100)).every(v => v < 5));
    assert.ok((await pixel(partialSheet, 680, 100))[0] > 90);
    await assert.rejects(command(['--query', 'failFrame=all']), /no frames captured/);
    assert.equal(readThumbs(loadConfig({ project: fx, query: 'failFrame=all' })), null);
    ok('one failed frame stays black, later cells retain position, all failed exits nonzero');
}

async function testSheets() {
    const jpg = path.join(tmp, 'frame-0.jpg');
    await exec(ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:s=160x90', '-frames:v', '1', jpg]);
    for (let k = 1; k < 101; k++) {
        if (k !== 99) fs.linkSync(jpg, path.join(tmp, `frame-${k}.jpg`));
    }
    const files = (await writeThumbSheets(ffmpeg, tmp, 101, [63, 36], [99])).map(name => path.join(tmp, name));
    assert.deepEqual(files.map(f => imageDimensions(fs.readFileSync(f))), [[630, 360], [630, 36]]);
    assert.ok((await pixel(files[0], 600, 340)).every(v => v < 5));
    assert.ok((await pixel(files[1], 30, 18))[0] > 245);
    assert.ok((await pixel(files[1], 95, 18)).every(v => v < 5));
    ok('ffmpeg preserves cell positions, failed cells and unused space are black');
}

let server;
try {
    fs.rmSync(cache, { recursive: true, force: true });
    await testCache();
    await testSheets();
    const { createServer } = await import(path.join(modules, 'vite/dist/node/index.js'));
    server = await createServer({
        configFile: path.join(fx, 'vite.config.mjs'), configLoader: 'native', cacheDir: path.join(tmp, 'vite'), logLevel: 'error',
        plugins: [{
            name: 'fixture-thumbnail-error',
            transform(code, id) {
                if (id !== path.join(fx, 'src/main.tsx')) return;
                return code + `\nconst bad = new URLSearchParams(location.search).get('failFrame');
                    if (bad) {
                        const drawFrame = window.__director.setFrame;
                        window.__director.setFrame = f => {
                            if (bad === 'all' || f === Number(bad)) throw new Error('fixture frame failed');
                            return drawFrame(f);
                        };
                    }`;
            },
        }],
    });
    await server.listen();
    await testCapture();
    console.log('all passed');
} finally {
    try {
        if (server) await server.close();
    } finally {
        fs.rmSync(cache, { recursive: true, force: true });
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}
