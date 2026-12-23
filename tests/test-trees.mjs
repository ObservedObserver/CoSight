// Checkpoint contents, round references and disk retention. Add --browser for the tree host.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { cutKey } from '../scripts/lib/diff-job.mjs';
import { fpKey } from '../scripts/lib/fingerprint.mjs';
import { useBrowsers } from '../scripts/lib/env.mjs';
import {
    checkpointOf, checkpointsDir, compareTrees, createCheckpoint, keepRecentRounds,
    listCheckpoints, pruneCheckpoints, treeFiles,
} from '../scripts/lib/trees.mjs';

const fixture = path.join(import.meta.dirname, 'fixture');
const modules = fs.realpathSync(path.join(fixture, 'node_modules'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-trees-'));
let fails = 0;
function ok(name, cond, detail = '') {
    if (!cond) fails++;
    console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${!cond && detail ? '\n     ' + detail : ''}`);
}
function equal(name, got, want) {
    ok(name, isDeepStrictEqual(got, want), `expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}
function write(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
}
function project(name) {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    for (const entry of ['src', 'public', 'index.html', 'package.json', 'vite.config.mjs', 'video-kit.json']) {
        fs.cpSync(path.join(fixture, entry), path.join(dir, entry), { recursive: true });
    }
    fs.symlinkSync(modules, path.join(dir, 'node_modules'), 'dir');
    return dir;
}

function contents() {
    const root = project('contents');
    write(path.join(root, 'out/render'), 'old render');
    write(path.join(root, '.video-kit/state'), 'old state');
    write(path.join(root, 'src/byte'), 'A');
    const first = createCheckpoint(root);
    write(path.join(root, 'out/render'), 'new render');
    const again = createCheckpoint(root);
    const entries = fs.readdirSync(checkpointsDir(root)).sort();
    ok('unchanged content reuses one physical tree and manifest',
        /^cp-[a-f0-9]{12}$/.test(first.id) && first.created && !again.created && again.id === first.id &&
        isDeepStrictEqual(entries, [first.id, first.id + '.json']), entries.join(', '));
    const frozen = fs.readdirSync(first.dir);
    ok('tree excludes out/, node_modules and .video-kit',
        ['out', 'node_modules', '.video-kit'].every(name => !frozen.includes(name)), frozen.join(', '));
    write(path.join(root, 'src/byte'), 'B');
    const second = createCheckpoint(root);
    ok('a one-byte edit changes the ID and leaves the old bytes intact', second.created && first.id !== second.id &&
        fs.readFileSync(path.join(first.dir, 'src/byte'), 'utf8') === 'A' &&
        fs.readFileSync(path.join(second.dir, 'src/byte'), 'utf8') === 'B');
    write(path.join(root, 'public/new.txt'), 'new');
    fs.unlinkSync(path.join(root, 'src/other_cut.ts'));
    const third = createCheckpoint(root);
    equal('compareTrees classifies paths from older to newer', compareTrees(treeFiles(first.dir), treeFiles(third.dir)),
        { changed: ['src/byte'], added: ['public/new.txt'], removed: ['src/other_cut.ts'] });

    // Even a link in the skipped out slot must be absent (existsSync misses dangling links).
    fs.renameSync(path.join(root, 'out'), path.join(tmp, 'renders'));
    fs.symlinkSync('../renders', path.join(root, 'out'));
    write(path.join(tmp, 'renders', 'only-in-out'), 'outside the project');
    const ignored = createCheckpoint(root);
    ok('out/ as a symlink is neither followed nor copied', ignored.id === third.id &&
        !fs.lstatSync(path.join(ignored.dir, 'out'), { throwIfNoEntry: false }));
    fs.symlinkSync('src/byte', path.join(root, 'current-byte'));
    const linked = createCheckpoint(root);
    const copy = path.join(linked.dir, 'current-byte');
    write(path.join(root, 'src/byte'), 'C');
    ok('top-level relative symlink survives and resolves within the checkpoint', fs.lstatSync(copy).isSymbolicLink() &&
        fs.readlinkSync(copy) === 'src/byte' && fs.readFileSync(copy, 'utf8') === 'B' &&
        !fs.lstatSync(path.join(linked.dir, 'out'), { throwIfNoEntry: false }));
}

function rounds() {
    const root = project('rounds');
    const page = 'cut=full', audio = path.join(root, 'out/mix.wav');
    write(audio, 'first mix');
    const first = createCheckpoint(root, { page, round: 1, audio });
    write(audio, 'remix two');
    write(path.join(root, 'src/revision'), 'new shot');
    const repeat = createCheckpoint(root, { page, round: 1, audio });
    const second = createCheckpoint(root, { page, round: 2, audio });
    const one = checkpointOf(root, page, 1), two = checkpointOf(root, page, 2);
    ok('checkpointOf keeps the first checkpoint for each (page, round)', !repeat.created && repeat.id === first.id &&
        first.id !== second.id && one?.id === first.id && two?.id === second.id && one.refs.length === 1 &&
        checkpointOf(root, 'cut=other', 1) === null && checkpointOf(root, page, 3) === null);
    equal('same mix name retains each round’s bytes', [one, two].map(cp => [
        cp.ref.audio.src, fs.readFileSync(path.join(checkpointsDir(root), cp.ref.audio.file), 'utf8'),
    ]), [['out/mix.wav', 'first mix'], ['out/mix.wav', 'remix two']]);

    // Regression: keepAudio hashes only the first MiB and the length.
    const mix = Buffer.alloc(1024 * 1024 + 1);
    for (const round of [3, 4]) {
        mix[mix.length - 1] = round;
        write(audio, mix);
        createCheckpoint(root, { page, round, audio });
    }
    equal('same-length remix with a changed tail preserves both versions',
        [3, 4].map(r => fs.readFileSync(path.join(checkpointsDir(root), checkpointOf(root, page, r).ref.audio.file)).at(-1)),
        [3, 4]);
}

function largeAsset() {
    const root = project('footage'), file = path.join(root, 'public/footage');
    const data = Buffer.alloc(4 * 1024 * 1024 + 1);
    const stamp = new Date('2026-01-01T00:00:00Z');
    const versions = [];
    for (const byte of [1, 2]) {
        data[0] = byte;
        write(file, data);
        fs.utimesSync(file, stamp, stamp);
        versions.push(createCheckpoint(root));
    }
    // Regression against §4.1's one-byte edit, on the size/mtime fast path.
    const bytes = versions.map(cp => fs.readFileSync(path.join(cp.dir, 'public/footage'))[0]);
    equal('large file replaced with the same size and mtime changes the checkpoint',
        { distinct: versions[0].id !== versions[1].id, bytes }, { distinct: true, bytes: [1, 2] });
}

const vk = (root, ...args) => spawnSync(process.execPath, [path.join(import.meta.dirname, '../scripts/vk.mjs'), ...args, '--project', root], { encoding: 'utf8' });

// Every review round stays openable; only what can be rebuilt goes.
function reviewKeepsRounds() {
    const root = project('keeps-rounds'), state = path.join(root, '.video-kit'), page = 'cut=full';
    const audio = path.join(root, 'out/mix.wav');
    const caches = id => [path.join(state, 'fingerprints', id + '-0.bin'), path.join(state, 'vite-cache', id), path.join(state, 'vite-cache', id + '-cli')];
    const ids = [], details = [], failures = [];
    const old = new Date(Date.now() - 2 * 86400e3);
    write(path.join(root, 'src/revision'), 'manual');
    const manual = createCheckpoint(root).id;
    const manifest = path.join(checkpointsDir(root), manual + '.json');
    write(manifest, fs.readFileSync(manifest, 'utf8').replace(/"at": ?"[^"]+"/g, '"at":"2026-01-01T00:00:00.000Z"'));
    for (let n = 1; n <= 12; n++) {
        write(path.join(root, 'src/revision'), 'round ' + n);
        write(audio, 'mix ' + n);
        const r = vk(root, 'review', '--query', page, '--audio', audio, '--no-thumbs', '--no-diff');
        const url = r.stdout.match(/https?:\S+/)?.[0];
        if (r.status || !url) { failures.push(r.stderr || r.stdout); continue; }
        details.push(new URL(url).searchParams.get('details'));
        const id = checkpointOf(root, page, n)?.id;
        ids.push(id);
        for (const [i, file] of caches(id).entries()) {
            if (i) write(path.join(file, 'deps'), 'cache'); else write(file, 'cache');
            // R1's cache was used a moment ago: its page may still be open
            if (n > 1) fs.utimesSync(file, old, old);
        }
    }
    equal('twelve rounds open without an error', failures, []);
    equal('vk review keeps every round’s source', ids.map(id => fs.readFileSync(path.join(checkpointsDir(root), id, 'src/revision'), 'utf8')),
        ids.map((_, i) => 'round ' + (i + 1)));
    equal('vk review keeps every round’s mix', ids.map((_, i) => fs.readFileSync(path.join(checkpointsDir(root), checkpointOf(root, page, i + 1).ref.audio.file), 'utf8')),
        ids.map((_, i) => 'mix ' + (i + 1)));
    ok('vk review keeps every round’s track details', details.length === 12 && details.every(f => f && fs.existsSync(path.join(root, f))));
    ok('vk review keeps an old manual checkpoint', listCheckpoints(root).some(cp => cp.id === manual && cp.at.startsWith('2026-01-01')));
    // The caches of R12 were written after the last cleanup, so R10 to R12 are the recent rounds.
    const left = i => ids.filter(id => fs.existsSync(caches(id)[i])).map(id => ids.indexOf(id) + 1);
    equal('fingerprints stay for the last three rounds only', left(0), [10, 11, 12]);
    equal('dependency caches stay for the last three rounds and the one just used', [left(1), left(2)], [[1, 10, 11, 12], [1, 10, 11, 12]]);

    const count = () => listCheckpoints(root).length;
    const plain = vk(root, 'checkpoint', '--prune');
    ok('checkpoint --prune alone deletes no version', plain.status === 0 && count() === 13, plain.stdout + plain.stderr);
    const wrong = [['--rounds'], ['--rounds', '0'], ['--rounds', 'all'], ['--rounds', '2.5'], ['--rounds=']].map(a => vk(root, 'checkpoint', '--prune', ...a).status);
    ok('--rounds without a usable number is an error and deletes nothing', wrong.every(s => s === 1) && count() === 13, `${wrong}, ${count()} left`);
    const asked = vk(root, 'checkpoint', '--prune', '--rounds', '2');
    ok('checkpoint --prune --rounds 2 deletes the rest', asked.status === 0 &&
        isDeepStrictEqual(listCheckpoints(root).map(cp => cp.id).sort(), ids.slice(-2).sort()), asked.stdout + asked.stderr);
}

function retention() {
    const root = project('retention'), state = path.join(root, '.video-kit'), cps = checkpointsDir(root);
    const audio = path.join(root, 'out/mix.wav');
    function round(page, n, content, sound = content) {
        write(path.join(root, 'src/revision'), content);
        write(audio, sound);
        return createCheckpoint(root, { page, round: n, audio }).id;
    }
    const a = [1, 2, 3, 4, 5].map(n => round('cut=a', n, 'a' + n));
    const b = [1, 2, 3, 4].map(n => round('cut=b', n, n === 2 ? 'a2' : 'b' + n, n === 2 ? 'a1' : 'b' + n));
    const alive = [...new Set([...a.slice(-3), ...b.slice(-3)])].sort();
    const dead = [a[0], b[0]];
    const all = listCheckpoints(root);
    ok('last three rounds per cut; an older tree shared by a retained round survives', b[1] === a[1] &&
        isDeepStrictEqual(all.filter(keepRecentRounds(root)).map(cp => cp.id).sort(), alive));

    // Mix a1 belongs to both a discarded tree and a retained tree; b1 is unreferenced after pruning.
    const keptMix = checkpointOf(root, 'cut=a', 1).ref.audio.file;
    const deadMix = checkpointOf(root, 'cut=b', 1).ref.audio.file;
    write(path.join(cps, 'media/orphan.wav'), 'orphan');
    const cfg = { dir: root, query: {} };
    function artifacts(id) {
        const key = fpKey(id, cfg);
        return [path.join(cps, id), path.join(cps, id + '.json'),
            ...['', '-cli'].map(s => path.join(state, 'vite-cache', id + s)),
            ...['.bin', '.json'].map(s => path.join(state, 'fingerprints', key + s))];
    }
    for (const cp of all) {
        const [, , vite, cli, bin, json] = artifacts(cp.id);
        for (const dir of [vite, cli]) write(path.join(dir, 'deps'), 'cache');
        write(bin, Buffer.of(0));
        write(json, '{}');
    }
    const pairs = [[a[0], a[1]], [a[1], b[0]], [a[3], a[4]]];
    const diffs = pairs.map(([older, newer]) => path.join(state, 'diffs', `${older}__${newer}__${cutKey(cfg)}.json`));
    for (const file of diffs) write(file, '{}');
    // The CLI composes pruneCheckpoints and pruneVersionCaches.
    execFileSync(process.execPath, [path.join(import.meta.dirname, '../scripts/vk.mjs'), 'checkpoint', '--project', root, '--prune', '--rounds', '3']);
    ok('prune removes dead trees, manifests, fingerprints and both Vite caches only',
        dead.every(id => artifacts(id).every(file => !fs.existsSync(file))) &&
        alive.every(id => artifacts(id).every(file => fs.existsSync(file))));
    equal('prune drops diffs with either endpoint gone', diffs.map(file => fs.existsSync(file)), [false, false, true]);
    equal('prune keeps referenced mixes, drops unused mixes and loose media',
        [keptMix, deadMix, 'media/orphan.wav'].map(rel => fs.existsSync(path.join(cps, rel))), [true, false, false]);
    equal('repeating pruneCheckpoints removes nothing', pruneCheckpoints(root, keepRecentRounds(root)), []);
}

async function browserTrees() {
    const root = project('browser');
    const configFile = path.join(root, 'vite.config.mjs');
    write(configFile, fs.readFileSync(configFile, 'utf8').replace(/port: \d+/, 'port: 4699'));
    const origin = 'http://localhost:4699';
    const asset = path.join(root, 'public/dot.svg');
    const originalSvg = fs.readFileSync(asset, 'utf8');
    // Make the module deletion independent of the label/colour assertions; subsequent trees still render.
    const module = path.join(root, 'src/tree-only.js');
    write(module, "export default 'frozen module'");
    // A module that imports, by a relative path, a file outside the project (the tree is three folders deeper, so the
    // path as written would miss it), and a module that cannot compile in the tree but is fine in the project today.
    fs.mkdirSync(path.join(tmp, 'shared'), { recursive: true });
    write(path.join(tmp, 'shared/label.ts'), "export const OUTSIDE: string = 'from outside the project';\n");
    write(path.join(root, 'src/uses-outside.ts'), "export { OUTSIDE } from '../../shared/label';\n");
    const broken = path.join(root, 'src/broken-then.ts');
    write(broken, "export { nothing } from './no-such-file';\n");
    const first = createCheckpoint(root);
    write(broken, "export const nothing = 'live version';\n");
    fs.unlinkSync(module);
    write(path.join(root, 'src/words.json'), JSON.stringify(['shot a', 'live only', 'shot c', 'shot d']));
    const shots = path.join(root, 'src/shots_ab.tsx');
    write(shots, fs.readFileSync(shots, 'utf8').replace('#00aa00', '#aa0000'));
    const newSvg = originalSvg.replace('#ffcc00', '#0000ff');
    write(asset, newSvg);
    const ids = [first.id];
    for (const n of [2, 3, 4]) {
        write(path.join(root, 'src/revision'), String(n));
        ids.push(createCheckpoint(root).id);
    }

    const { createServer } = await import(path.join(modules, 'vite/dist/node/index.js'));
    useBrowsers();
    const { chromium } = (await import(path.join(modules, 'playwright-core/index.js'))).default;
    const { default: videoKit } = await import('../vite-plugin.mjs');
    const server = await createServer({ configFile, configLoader: 'native', cacheDir: path.join(root, '.vite-cache/node_modules/.vite'),
        plugins: [videoKit()], logLevel: 'error' });
    let browser;
    const errors = [];
    try {
        await server.listen();
        browser = await chromium.launch({ headless: true });
        const page = await browser.newPage();
        page.on('pageerror', e => errors.push(e.message));
        async function open(prefix) {
            const res = await page.goto(origin + prefix + '?render=1&t=4');
            if (!res?.ok()) throw new Error(`GET ${prefix} returned ${res?.status()}`);
            await page.waitForFunction(() => window.__director?.ready, null, { timeout: 20_000 });
        }
        const shot = () => page.locator('#root > div > div').evaluate(el => [el.textContent, getComputedStyle(el).backgroundColor]);
        const tree = id => '/__vk/tree/' + id + '/';
        await open('/');
        equal('live control shows edited label and colour', await shot(), ['live only 4.0', 'rgb(170, 0, 0)']);
        await open(tree(first.id));
        equal('ready tree shows the frozen shot label and colour', await shot(), ['shot b 4.0', 'rgb(0, 170, 0)']);
        const moduleValue = await page.evaluate(async () => {
            try { return (await import(new URL('./src/tree-only.js', location.href).href)).default; }
            catch (e) { return e.message; }
        });
        equal('module deleted from live still loads from tree', moduleValue, 'frozen module');
        const outside = await page.evaluate(async () => {
            try { return (await import(new URL('./src/uses-outside.ts', location.href).href)).OUTSIDE; }
            catch (e) { return 'failed: ' + e.message; }
        });
        equal('a relative import that leaves the project resolves from a tree as it does from the project', outside, 'from outside the project');
        const leaked = await page.evaluate(async () => {
            const res = await fetch(new URL('./src/broken-then.ts', location.href), { cache: 'no-store' });
            let value = null;
            try { value = (await import(new URL('./src/broken-then.ts?again', location.href).href)).nothing; } catch { value = 'import failed'; }
            return [res.status >= 400, value];
        });
        equal("a module the tree cannot compile is an error, not the project's current version", leaked, [true, 'import failed']);
        const liveSvg = await (await fetch(origin + '/dot.svg')).text();
        const treeSvg = await page.evaluate(async () => (await fetch('/dot.svg', { cache: 'no-store' })).text());
        ok('root-absolute public asset uses the referring tree', newSvg !== originalSvg && liveSvg === newSvg && treeSvg === originalSvg);

        // Revisit tree 1 after 2 and 3: FIFO would wrongly evict 1, LRU must evict 2.
        for (const index of [1, 2, 0]) await open(tree(ids[index]));
        const openIds = async () => (await (await fetch(origin + '/__vk/trees')).json()).open.sort();
        equal('three tree servers are open before eviction', await openIds(), ids.slice(0, 3).sort());
        await open(tree(ids[3]));
        equal('fourth tree evicts the least recently used tree', await openIds(), [ids[0], ids[2], ids[3]].sort());
    } finally {
        try {
            if (browser) {
                await browser.close();
                ok('tree pages have no page errors', errors.length === 0, errors.join('\n'));
            }
        } finally {
            server.httpServer?.closeAllConnections();
            await server.close();
        }
    }
}

try {
    const suites = [contents, rounds, largeAsset, reviewKeepsRounds, retention];
    if (process.argv.includes('--browser')) suites.push(browserTrees);
    for (const suite of suites) {
        try { await suite(); } catch (e) { ok(suite.name, false, e.stack); }
    }
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exitCode = fails;
