// vk update on a real npm install: a local registry serves this kit under other version numbers, two of them broken.
// Covers the install, the restart of both kinds of preview server, putting the old version back, and the page's route.
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test as run } from 'node:test';
import { promisify } from 'node:util';
import { useBrowsers } from '../scripts/lib/env.mjs';
import { newer, projectInstall } from '../scripts/lib/updates.mjs';

const test = (name, body) => run(name, { timeout: 90_000 }, body);
const kit = path.resolve(import.meta.dirname, '..');
const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vk-update-')));
const app = path.join(work, 'app');
const own = path.join(app, 'node_modules/cosight');
const browsers = useBrowsers().dir;
const env = { ...process.env, XDG_CONFIG_HOME: path.join(work, 'config'), npm_config_cache: path.join(work, 'npm-cache'), ...(browsers && { PLAYWRIGHT_BROWSERS_PATH: browsers }) };
for (const k of ['CI', 'NO_UPDATE_NOTIFIER', 'VK_NO_UPDATE_CHECK', 'VK_KIT_DEV', 'npm_config_registry']) delete env[k];

const packages = {};
let latest = '9.0.0', registry, port;
const freePort = () => new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

/** This kit as an npm package of another version. Its dependencies are found in a folder above the project, so npm needs no network. */
function publish(version, change = () => {}) {
    const dir = path.join(work, 'build', version);
    fs.mkdirSync(dir, { recursive: true });
    execFileSync('tar', ['-xzf', path.join(work, 'base.tgz'), '-C', dir]);
    const file = path.join(dir, 'package/package.json'), pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const k of ['dependencies', 'devDependencies', 'peerDependencies', 'peerDependenciesMeta', 'scripts']) delete pkg[k];
    fs.writeFileSync(file, JSON.stringify({ ...pkg, version }));
    change(path.join(dir, 'package'));
    execFileSync('tar', ['-czf', path.join(work, version + '.tgz'), '-C', dir, 'package']);
    packages[version] = { ...pkg, version, file: path.join(work, version + '.tgz') };
}

const vk = (args, more = {}) => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(own, 'scripts/vk.mjs'), ...args], { cwd: app, env: { ...env, ...more } });
    let out = '';
    child.stdout.on('data', d => (out += d)); child.stderr.on('data', d => (out += d));
    child.once('close', code => resolve({ code, out }));
});
const version = () => JSON.parse(fs.readFileSync(path.join(own, 'package.json'), 'utf8')).version;
const spec = () => JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8')).devDependencies.cosight;
const url = route => `http://localhost:${port}${route}`;
const page = async () => { try { return await (await fetch(url('/__vk/update'))).json(); } catch { return null; } };
const ask = (action, headers = {}) => fetch(url('/__vk/update'), { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ action }) });
async function until(what, check, seconds = 60) {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise(r => setTimeout(r, 200))) { const value = await check(); if (value) return value; }
    throw new Error(`no ${what} after ${seconds} s: ${JSON.stringify(await page())}\n${fs.readFileSync(path.join(app, '.video-kit/update/log.txt'), 'utf8').slice(-3000)}`);
}
const forget = () => fs.rmSync(path.join(work, 'config/video-kit/updates.json'), { force: true });
/** Not execFileSync: the registry answers from this process. */
async function install(v) {
    latest = v;
    await promisify(execFile)('npm', ['install', '--save-dev', '--save-exact', '--no-audit', '--no-fund', 'cosight@' + v], { cwd: app, env, timeout: 60_000 });
    forget();
}

before(async () => {
    const packed = execFileSync('npm', ['pack', '--silent', '--ignore-scripts', '--pack-destination', work], { cwd: kit, encoding: 'utf8' }).trim();
    fs.renameSync(path.join(work, packed), path.join(work, 'base.tgz'));
    publish('9.0.0');
    publish('9.1.0');
    publish('9.2.0', dir => fs.writeFileSync(path.join(dir, 'scripts/vk.mjs'), 'throw new Error("broken command");'));
    publish('9.3.0', dir => fs.writeFileSync(path.join(dir, 'scripts/lib/dev-server.mjs'), 'throw new Error("broken server");'));
    registry = http.createServer((req, res) => {
        const tarball = /\/(9\.\d\.0)\.tgz$/.exec(req.url);
        if (tarball) return fs.createReadStream(packages[tarball[1]].file).pipe(res);
        if (req.url !== '/cosight') return res.writeHead(404).end('{}');
        const base = `http://127.0.0.1:${registry.address().port}`;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ name: 'cosight', 'dist-tags': { latest }, versions: Object.fromEntries(Object.entries(packages).map(([v, { file, ...pkg }]) => [v,
            { ...pkg, dist: { tarball: `${base}/${v}.tgz`, integrity: 'sha512-' + createHash('sha512').update(fs.readFileSync(file)).digest('base64') } }])) }));
    });
    await new Promise(r => registry.listen(0, '127.0.0.1', r));
    port = await freePort();
    fs.mkdirSync(path.join(work, 'node_modules'));
    for (const name of ['vite', 'playwright-core', 'ffmpeg-static']) fs.symlinkSync(fs.realpathSync(path.join(kit, 'node_modules', name)), path.join(work, 'node_modules', name));
    fs.mkdirSync(app);
    fs.writeFileSync(path.join(app, '.npmrc'), `registry=http://127.0.0.1:${registry.address().port}/\n`);
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'film', private: true, type: 'module' }));
    fs.writeFileSync(path.join(app, 'video-kit.json'), JSON.stringify({ url: url(''), checkpoints: false, thumbs: false }));
    fs.writeFileSync(path.join(app, 'vite.config.mjs'), `import videoKit from 'cosight/vite';\nexport default { plugins: [videoKit()], server: { hmr: false } };\n`);
    fs.writeFileSync(path.join(app, 'index.html'), '<!doctype html><title>Film</title><script>window.__director = { ready: true, fps: 30, totalFrames: 60, width: 640, height: 360, cuts: [], setFrame() {} };</script>');
    await install('9.0.0');
}, { timeout: 90_000 });
after(async () => {
    await vk(['dev', '--stop']);
    registry?.close();
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('versions compare as releases', () => {
    assert.ok(newer('0.3.0', '0.2.9') && newer('0.10.0', '0.9.0') && newer('1.0.0', '1.0.0-beta.1'));
    assert.ok(!newer('0.2.0', '0.2.0') && !newer('0.2.0', '0.3.0') && !newer(null, '0.2.0') && !newer('0.2.0', null));
});

test('only an npm release the project owns can be updated', () => {
    assert.equal(projectInstall(app).version, '9.0.0');
    const other = path.join(work, 'other');
    fs.mkdirSync(path.join(other, 'node_modules'), { recursive: true });
    const declare = value => fs.writeFileSync(path.join(other, 'package.json'), JSON.stringify({ devDependencies: { cosight: value } }));
    fs.symlinkSync(kit, path.join(other, 'node_modules/cosight'));
    declare('file:' + kit); assert.equal(projectInstall(other), null, 'a source checkout');
    declare('0.2.0'); assert.equal(projectInstall(other), null, 'a linked checkout');
    declare('github:someone/CoSight'); assert.equal(projectInstall(other), null, 'a fork');
    fs.rmSync(path.join(other, 'node_modules'), { recursive: true });
    fs.symlinkSync(path.join(app, 'node_modules'), path.join(other, 'node_modules'));
    declare('9.0.0'); assert.equal(projectInstall(other), null, 'a node_modules shared with another film');
});

test('the agent hears about a new version, and not once the user has said no', async () => {
    latest = '9.1.0'; forget();
    await vk(['review']);   // starts the look-up, waits for nothing
    const store = path.join(work, 'config/video-kit/updates.json');
    await until('answer from npm', () => fs.existsSync(store) && fs.readFileSync(store, 'utf8').includes('9.1.0'), 20);
    assert.match((await vk(['review'])).out, /CoSight 9\.1\.0 is available \(this project uses 9\.0\.0\).*ask before updating.*npx vk update/);
    assert.doesNotMatch((await vk(['review'], { VK_NO_UPDATE_CHECK: '1' })).out, /is available/);
    fs.writeFileSync(store, JSON.stringify({ ...JSON.parse(fs.readFileSync(store, 'utf8')), skipped: '9.1.0' }));
    assert.doesNotMatch((await vk(['review'])).out, /is available/);
    forget();
});

test('the page starts an update, and the detached preview comes back as the new version', async () => {
    const up = await vk(['dev', '--detach']); assert.equal(up.code, 0, up.out);
    const offer = await page();
    assert.equal(offer.running, '9.0.0'); assert.equal(offer.latest, '9.1.0'); assert.equal(offer.available, true); assert.equal(offer.server.restart, 'detached');
    assert.equal((await ask('start', { origin: 'http://evil.example' })).status, 403);
    assert.equal((await ask('rm -rf')).status, 400);
    assert.equal(version(), '9.0.0');
    const [one, two] = await Promise.all([ask('start'), ask('start')]);
    assert.deepEqual([one.status, two.status], [200, 200]);
    const done = await until('finished update', async () => { const s = await page(); return ['done', 'failed'].includes(s?.state?.phase) && s; });
    assert.equal(done.state.phase, 'done', JSON.stringify(done)); assert.equal(done.state.restart, 'done');
    assert.equal(done.running, '9.1.0'); assert.equal(done.restartNeeded, false); assert.equal(version(), '9.1.0'); assert.equal(spec(), '9.1.0');
    assert.match((await vk(['update'])).out, /newest version/);
});

test('a version that does not run is taken back', async () => {
    latest = '9.2.0';
    const files = ['package.json', 'package-lock.json'].map(f => path.join(app, f)), was = files.map(f => fs.readFileSync(f, 'utf8'));
    const r = await vk(['update']);
    assert.equal(r.code, 1); assert.match(r.out, /9\.2\.0 does not run here.*back on CoSight 9\.1\.0/);
    assert.equal(version(), '9.1.0'); assert.deepEqual(files.map(f => fs.readFileSync(f, 'utf8')), was);
    const s = await page();
    assert.equal(s.running, '9.1.0'); assert.equal(s.state.phase, 'failed'); assert.equal(s.state.restored, true);
});

test('a version whose preview does not start is taken back, and the old preview returns', async () => {
    latest = '9.3.0';
    const r = await vk(['update']);
    assert.equal(r.code, 1); assert.match(r.out, /preview did not start again.*back on CoSight 9\.1\.0/);
    assert.equal(version(), '9.1.0'); assert.equal((await page()).running, '9.1.0');
    await vk(['dev', '--stop']);
});

test('npm failing half way leaves the project as it was', async () => {
    latest = '9.4.0'; packages['9.4.0'] = { ...packages['9.1.0'], version: '9.4.0', file: path.join(work, '9.0.0.tgz') };   // the archive is another version's
    const r = await vk(['update']);
    assert.equal(r.code, 1); assert.match(r.out, /back on CoSight 9\.1\.0/);
    assert.equal(version(), '9.1.0'); assert.equal(spec(), '9.1.0');
    delete packages['9.4.0'];
});

test('on the page: offer, later, one click, reload, and a failure that explains itself', async () => {
    await vk(['dev', '--stop']);
    await install('9.0.0'); latest = '9.1.0';
    assert.equal((await vk(['dev', '--detach'])).code, 0);
    const { chromium } = createRequire(path.join(kit, 'package.json'))('playwright-core');
    const browser = await chromium.launch();
    const shot = async (p, name) => { if (process.env.VK_SHOTS) await p.screenshot({ path: path.join(process.env.VK_SHOTS, name + '.png') }); };
    try {
        const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] });
        context.setDefaultTimeout(10_000);
        const p = await context.newPage(), errors = [], asked = [];
        p.on('pageerror', e => errors.push(e.message)); p.on('request', r => { if (r.url().includes('/__vk/update')) asked.push(r.method()); });
        const link = (await vk(['review'])).out.match(/http\S+/)[0], card = p.locator('#update');
        await p.goto(link + '&view=film'); await p.waitForTimeout(1500);
        assert.deepEqual(asked, [], 'an independent viewer is not asked'); assert.equal(await card.count(), 0);

        await p.goto(link); await card.getByText('CoSight 9.1.0 可以更新了').waitFor(); await p.waitForTimeout(300); await shot(p, '1-offer');
        assert.ok((await card.boundingBox()).height < 130, 'the card is as tall as its text');
        await p.locator('#note-at .at').first().waitFor();
        const composer = () => p.locator('#add').boundingBox(), at = await composer();
        await card.getByText('稍后').click(); await card.waitFor({ state: 'hidden' });
        assert.deepEqual(await composer(), at, 'the composer does not move');
        await p.reload(); await p.locator('#more-toggle.news').waitFor(); await p.waitForTimeout(500); assert.ok(await card.isHidden(), 'later lasts');
        await p.locator('#more-toggle').click(); await shot(p, '2-menu'); await p.getByText('更新到 9.1.0').click(); await card.waitFor();

        await p.locator('#text').fill('写到一半的意见');
        await card.getByText('立即更新').click(); await card.getByText('正在更新到 CoSight 9.1.0').waitFor(); await shot(p, '3-progress');
        await card.getByText('CoSight 已更新到 9.1.0').waitFor({ timeout: 60_000 }); await shot(p, '4-done');
        assert.equal(await p.locator('#text').inputValue(), '写到一半的意见');
        await card.getByText('关闭').click(); await card.waitFor({ state: 'hidden' });
        await p.reload(); await p.locator('#more-toggle').click(); await p.getByText('已是最新').waitFor(); assert.ok(await card.isHidden());

        latest = '9.2.0'; forget(); await p.reload(); await card.getByText('立即更新').click();
        await card.getByText('更新没有成功').waitFor({ timeout: 60_000 }); await card.getByText('已恢复到 CoSight 9.1.0').waitFor(); await shot(p, '5-failed');
        await card.getByText('复制给 Agent').click(); await card.getByText('已复制').waitFor();
        assert.match(await p.evaluate(() => navigator.clipboard.readText()), /从 9\.1\.0 更新到 9\.2\.0 失败.*npx vk update/);
        assert.equal((await page()).running, '9.1.0');
        assert.match((await vk(['review'])).out, /last CoSight update did not finish.*log\.txt/);
        await card.getByText('关闭').click(); await card.waitFor({ state: 'hidden' });
        await p.reload(); await p.locator('#more-toggle.news').waitFor(); await p.waitForTimeout(500); assert.ok(await card.isHidden(), 'the version that failed is not offered again right away');
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});

test('a preview in the foreground restarts in place', async () => {
    await vk(['dev', '--stop']);
    await install('9.0.0'); latest = '9.1.0';
    const child = spawn(process.execPath, ['node_modules/.bin/vk', 'dev'], { cwd: app, env, stdio: 'ignore' });
    const gone = new Promise(r => child.once('close', r));
    try {
        assert.equal((await until('preview', page)).server.restart, 'foreground');
        // While this film renders, its kit must stay as it is. The lock is a stand-in in a home folder of its own.
        const home = path.join(work, 'home'), lock = path.join(home, '.cache/video-kit/render.lock');
        fs.mkdirSync(path.dirname(lock), { recursive: true });
        const rendering = dir => fs.writeFileSync(lock, JSON.stringify({ pid: child.pid, label: 'film final', dir, at: '' }));
        rendering(app); assert.match((await vk(['update'], { HOME: home })).out, /a render is running \(film final\)/); assert.equal(version(), '9.0.0');
        rendering(work);   // another film's render is no reason to wait
        const r = await vk(['update'], { HOME: home }); assert.equal(r.code, 0, r.out); assert.match(r.out, /preview restarted/);
        assert.equal((await page()).running, '9.1.0'); assert.equal(child.exitCode, null, 'the command in the terminal is still the same one');
    } finally { child.kill('SIGTERM'); await gone; }
    assert.equal(await page(), null, 'Ctrl-C still stops it');
});
