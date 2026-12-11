// A project from `vk init`, taken the whole way: dev server, self-check, review timeline, export, final MP4.
// The project is laid out differently from the default (chapters in src/toc.tsx, named in "layout"), and sits under
// a folder with workspace defaults, so both are exercised. Run: node tests/test-init.mjs
import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { deps, launch, loadConfig, WORKSPACE_DEFAULTS } from '../scripts/lib/core.mjs';
import { kitPackage } from '../scripts/lib/env.mjs';

const exec = promisify(execFile);
const kit = path.dirname(import.meta.dirname);
const modules = fs.realpathSync(path.join(kit, 'node_modules'));
const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vk-init-'));
const project = path.join(tmp, 'films', 'demo');
let fails = 0;
const ok = (name, pass, detail = '') => {
    if (!pass) fails++;
    console.log(`${pass ? 'ok  ' : 'FAIL'} ${name}${pass ? '' : '\n     ' + String(detail).slice(0, 1500)}`);
};
const vk = (...args) => exec(process.execPath, [path.join(kit, 'scripts/vk.mjs'), ...args, '--project', project], { cwd: project, timeout: 240_000 })
    .then((r) => ({ code: 0, out: r.stdout + r.stderr }), (e) => ({ code: e.code ?? 1, out: (e.stdout || '') + (e.stderr || '') + (e.stdout === undefined ? e.message : '') }));
const freePort = () => new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

try {
    const port = await freePort();
    const made = await exec(process.execPath, [path.join(kit, 'scripts/vk.mjs'), 'init', project, '--name', 'demo', '--port', String(port)]);
    const has = (f) => fs.existsSync(path.join(project, f));
    ok('init writes the project', ['package.json', '.gitignore', 'video-kit.json', 'vite.config.ts', 'src/film.tsx', 'src/scenes/c1_page.tsx'].every(has) && !/\{\{/.test(fs.readFileSync(path.join(project, 'src/main.tsx'), 'utf8')), made.stdout);
    const again = await exec(process.execPath, [path.join(kit, 'scripts/vk.mjs'), 'init', project]).then(() => null, (e) => e.stderr);
    ok('init refuses a folder that has files', /is not empty/.test(again || ''), again);

    // A layout of its own, and defaults shared by the folder above.
    fs.renameSync(path.join(project, 'src/chapters.tsx'), path.join(project, 'src/toc.tsx'));
    const film = path.join(project, 'src/film.tsx');
    fs.writeFileSync(film, fs.readFileSync(film, 'utf8').replace("from './chapters'", "from './toc'"));
    const configFile = path.join(project, 'video-kit.json');
    fs.writeFileSync(configFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(configFile, 'utf8')), layout: { chapters: 'src/toc.tsx' } }, null, 2));
    fs.writeFileSync(path.join(tmp, 'films', WORKSPACE_DEFAULTS), JSON.stringify({ review: { musicPrefer: 'piano' }, layout: { music: 'audio/beds' }, fps: 24 }));
    const cfg = loadConfig({ project });
    ok('config layers defaults, workspace defaults and the project', cfg.review.musicPrefer === 'piano' && cfg.layout.music === 'audio/beds' && cfg.layout.chapters === 'src/toc.tsx'
        && cfg.layout.film === 'src/film.tsx' && cfg.fps === 60 && cfg.defaultsFile === path.join(tmp, 'films', WORKSPACE_DEFAULTS), JSON.stringify(cfg));

    // What `npm install` would give the project: the kit as a package beside its dependencies.
    const nm = path.join(project, 'node_modules');
    fs.mkdirSync(nm);
    for (const name of fs.readdirSync(modules)) if (!name.startsWith('.')) fs.symlinkSync(path.join(modules, name), path.join(nm, name));
    fs.symlinkSync(kit, path.join(nm, kitPackage().name));

    const started = await vk('dev', '--detach');
    ok('dev --detach starts the server', started.code === 0 && started.out.includes(`http://localhost:${port}`), started.out);
    const status = await vk('dev', '--status');
    ok('dev --status sees its own server', status.code === 0 && /started by vk dev/.test(status.out), status.out);

    const check = await vk('check');
    ok('check: the template film has no errors and no blank stretch', check.code === 0 && /no page errors, no blank stretch/.test(check.out), check.out);

    const review = await vk('review');
    const url = review.out.split('\n').find((l) => l.startsWith('http'));
    ok('review is hosted by the plugin', /\/__vk\/review\?/.test(url || ''), review.out);
    const { chromium, ffmpeg } = deps(project);
    const browser = await launch(chromium);
    try {
        const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(url);
        await page.waitForFunction(() => document.querySelector('iframe')?.contentWindow?.__reviewAuto, null, { timeout: 60_000 });
        const seen = await page.evaluate(() => {
            const w = document.querySelector('iframe').contentWindow;
            return { auto: w.__reviewAuto, tracks: (w.__reviewDetails?.tracks || []).map((t) => [t.id, t.clips.length, t.clips[0]?.source]) };
        });
        ok('review timeline reads the film by its layout', seen.auto.ok && !seen.auto.problems.length
            && JSON.stringify(seen.tracks.map((t) => t.slice(0, 2))) === JSON.stringify([['chapters', 3], ['shots', 3], ['voice', 3], ['subs', 4]])
            && seen.tracks[0][2] === 'src/toc.tsx' && /^src\/scenes\/c1_page\.tsx/.test(seen.tracks[1][2]), JSON.stringify(seen));
        ok('review page loads without page errors', !errors.length, errors.join('\n'));
        const font = await fetch(new URL('/__vk/font/inter-tight-latin-400-normal.woff2', url));
        ok("the review page's fonts come from the kit when the project has none", font.status === 200 && font.headers.get('content-type') === 'font/woff2');
    } finally {
        await browser.close();
    }

    const refused = await vk('render', '--profile', 'final');
    ok('a final render is refused in the draft stage', refused.code !== 0 && !has('out/kit/demo-final.mp4'), refused.out);
    await vk('stage', 'export', '--by', 'test: export the template film');
    const final = await vk('render', '--profile', 'final');
    const mp4 = path.join(project, 'out/kit/demo-final.mp4');
    const info = fs.existsSync(mp4) ? spawnSync(ffmpeg, ['-hide_banner', '-i', mp4], { encoding: 'utf8' }).stderr : '';
    ok('export: a 12 s 1920x1080 60 fps film from a frozen snapshot', final.code === 0 && /Duration: 00:00:12\.0/.test(info) && /1920x1080/.test(info) && /60 fps/.test(info) && /snapshot: rendered from a frozen copy/.test(final.out), final.out + info);

    const stopped = await vk('dev', '--stop');
    const after = await vk('dev', '--status');
    ok('dev --stop ends it', stopped.code === 0 && /stopped/.test(stopped.out) && after.code === 2, stopped.out + after.out);
} catch (e) {
    ok('test-init ran to the end', false, e.stack);
} finally {
    await vk('dev', '--stop').catch(() => {});
    fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exitCode = fails ? 1 : 0;
