// Checks rendering from a frozen copy (lib/snapshot.mjs) on the fixture project:
//   1. a --snapshot render reuses the segments a live render cached (same served texts, same hashes);
//   2. edits made after the snapshot is taken (a shot's code, a public asset, a broken module) do not reach the
//      render, and the summary says the project changed;
//   3. the next --snapshot render picks the edits up; no snapshot folder is left behind.
// Usage: node test-snapshot.mjs [path to the kit's scripts dir]
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.resolve(process.argv[2] || path.join(here, '../scripts'));
const FX = path.join(here, 'fixture');
const NM = fs.realpathSync(path.join(FX, 'node_modules'));
const { createServer } = await import(path.join(NM, 'vite/dist/node/index.js'));
const ffmpeg = path.join(NM, 'ffmpeg-static/ffmpeg');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const SRC = ['src/shots_ab.tsx', 'src/table.ts', 'public/dot.svg'];
const orig = Object.fromEntries(SRC.map((f) => [f, fs.readFileSync(path.join(FX, f), 'utf8')]));
const clean = () => {
    fs.rmSync(path.join(FX, 'out'), { recursive: true, force: true });
    fs.rmSync(path.join(FX, '.video-kit'), { recursive: true, force: true });
};
clean();

const server = await createServer({ configFile: path.join(FX, 'vite.config.mjs'), logLevel: 'error' });
await server.listen();

const run = (extra) =>
    new Promise((res) => {
        // Compare exact RGB values across independent encodes. VideoToolbox can vary by one level.
        const p = spawn('node', [path.join(KIT, 'vk.mjs'), 'render', '--profile', 'draft', '--codec', 'x264', '--project', FX, ...extra], {
            stdio: ['ignore', 'pipe', 'pipe'],
            env: { ...process.env, VK_RELOAD_AFTER: '0' },
        });
        let out = '';
        p.stdout.on('data', (d) => (out += d));
        p.stderr.on('data', (d) => (out += d));
        p.on('close', () => {
            const m = /(\d+) rendered, (\d+) reused/.exec(out) || [];
            res({ out: out.trim(), rendered: Number(m[1]), reused: Number(m[2]) });
        });
    });
const pixel = (file, t) => [...spawnSync(ffmpeg, ['-loglevel', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', 'crop=20:20:300:60,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']).stdout];
const snapDir = path.join(FX, '.video-kit/snapshot');
const snapshots = () => (fs.existsSync(snapDir) ? fs.readdirSync(snapDir) : []);

let fails = 0;
const check = (name, ok, detail = '') => {
    if (!ok) fails++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  | ${detail}` : ''}`);
};
try {
    const live = await run(['--name', 'fx-draft']);
    check('live render', live.rendered > 0, `${live.rendered} rendered`);
    const reuse = await run(['--snapshot', '--name', 'fx-draft']);
    check('--snapshot reuses the live cache', reuse.rendered === 0 && reuse.reused > 0 && /snapshot: rendered from a frozen copy/.test(reuse.out), reuse.out.split('\n').slice(-1)[0]);
    const green = pixel(path.join(FX, 'out/kit/fx-draft.mp4'), 4);

    // a frozen render, edited under it as soon as the copy exists
    const pending = run(['--snapshot', '--force', '--name', 'fx-frozen']);
    const t0 = Date.now();
    while (!snapshots().some((d) => fs.existsSync(path.join(snapDir, d, '.vk-snapshot.json'))) && Date.now() - t0 < 20000) await sleep(20);
    fs.writeFileSync(path.join(FX, 'src/shots_ab.tsx'), orig['src/shots_ab.tsx'].replace("const color = '#00aa00';", "const color = '#0000aa';"));
    fs.writeFileSync(path.join(FX, 'public/dot.svg'), orig['public/dot.svg'].replace('#ffcc00', '#00ccff'));
    fs.writeFileSync(path.join(FX, 'src/table.ts'), orig['src/table.ts'] + '\nexport const BROKEN = (;\n');
    const frozen = await pending;
    const film = path.join(FX, 'out/kit/fx-frozen.mp4');
    check('edits after the snapshot do not reach the render', fs.existsSync(film) && pixel(film, 4).join() === green.join() && !/PROBLEM/.test(frozen.out), `shot B ${green} → ${fs.existsSync(film) ? pixel(film, 4) : 'no file'}`);
    check('the summary says the project changed', /snapshot: the project changed after/.test(frozen.out), frozen.out.split('\n').filter((l) => l.startsWith('snapshot')).join(''));

    fs.writeFileSync(path.join(FX, 'src/table.ts'), orig['src/table.ts']);
    const next = await run(['--snapshot', '--name', 'fx-frozen']);
    const b = pixel(film, 4);
    check('the next --snapshot render picks the edits up', next.rendered > 0 && b[2] > b[1], `${next.rendered} rendered, shot B now ${b}`);
    check('no snapshot folder is left behind', snapshots().length === 0, snapshots().join(', '));
} finally {
    for (const [f, s] of Object.entries(orig)) fs.writeFileSync(path.join(FX, f), s);
    await server.close();
    clean();
}
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
