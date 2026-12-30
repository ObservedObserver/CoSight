// Checks the per-segment cache on the fixture project: which segments re-render after which edit, and that the
// incremental film equals a forced full render. Usage: node test-deps.mjs [path to the kit's scripts dir]
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.resolve(process.argv[2] || path.join(here, '../scripts'));
const FX = path.join(here, 'fixture');
const { createServer } = await import(path.join(fs.realpathSync(path.join(FX, 'node_modules')), 'vite/dist/node/index.js'));
const ffmpeg = path.join(fs.realpathSync(path.join(FX, 'node_modules')), 'ffmpeg-static/ffmpeg');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// pristine sources, restored at the end
const SRC = ['src/shots_ab.tsx', 'src/shots_cd.tsx', 'src/util.ts', 'src/table.ts', 'src/theme.ts', 'src/words.json', 'src/other_cut.ts', 'public/dot.svg'];
const orig = Object.fromEntries(SRC.map((f) => [f, fs.readFileSync(path.join(FX, f), 'utf8')]));
fs.rmSync(path.join(FX, 'out'), { recursive: true, force: true });
fs.rmSync(path.join(FX, 'src/new.ts'), { force: true });

// Deliver file events explicitly so a loaded CI host cannot delay or coalesce edits.
const server = await createServer({
    configFile: path.join(FX, 'vite.config.mjs'),
    logLevel: 'error',
    server: { watch: { ignored: () => true } },
});
await server.listen();

const cache = path.join(FX, 'out/kit/.vk/fx-draft');
const stamps = () => Object.fromEntries(fs.existsSync(cache) ? fs.readdirSync(cache).filter((f) => /^s\d/.test(f)).sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1))).map((f) => [f, fs.statSync(path.join(cache, f)).mtimeMs]) : []);
// the dev server lives in this process, so the child must not block the event loop
const sh = (cmd, args, opts = {}) =>
    new Promise((res) => {
        const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
        let stdout = '';
        let stderr = '';
        p.stdout.on('data', (d) => (stdout += d));
        p.stderr.on('data', (d) => (stderr += d));
        p.on('close', () => res({ stdout, stderr }));
    });
async function render(extra = [], env = {}) {
    const before = stamps();
    // Compare the rendered pictures without the run-to-run noise of hardware encoders.
    const r = await sh('node', [path.join(KIT, 'vk.mjs'), 'render', '--profile', 'draft', '--codec', 'x264', '--name', 'fx-draft', '--project', FX, ...extra], { env: { ...process.env, VK_RELOAD_AFTER: '0', ...env } });
    const after = stamps();
    const names = Object.keys(after);
    const redone = names.map((f, i) => (after[f] !== before[f] ? i : -1)).filter((i) => i >= 0);
    const m = /(\d+) rendered, (\d+) reused/.exec(r.stdout) || [];
    return { out: (r.stdout + r.stderr).trim(), rendered: Number(m[1]), reused: Number(m[2]), redone, n: names.length };
}
async function edit(file, a, b, beforeNotify) {
    const p = path.join(FX, file);
    const s = fs.readFileSync(p, 'utf8');
    if (a !== null && !s.includes(a)) throw new Error(`${file}: "${a}" not found`);
    fs.writeFileSync(p, a === null ? b : s.replace(a, b));
    if (beforeNotify) await beforeNotify();
    server.watcher.emit('change', p);
}
function pixel(file, t) {
    const r = spawnSync(ffmpeg, ['-loglevel', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', 'crop=20:20:300:60,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    return [...r.stdout];
}
let fails = 0;
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
function expect(name, r, want) {
    const ok = same(r.redone, want);
    if (!ok) fails++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: re-rendered [${r.redone}]${ok ? '' : ` expected [${want}]`}${r.out.includes('note:') ? `  | ${r.out.split('\n').filter((l) => l.startsWith('note:')).join(' | ')}` : ''}`);
    if (!ok) console.log(r.out);
}
const film = path.join(FX, 'out/kit/fx-draft.mp4');
const ALL = [0, 1, 2, 3, 4, 5, 6, 7];
try {
    let r = await render();
    expect('first render', r, ALL);
    if (r.n !== 8) throw new Error(`expected 8 segments, got ${r.n}\n${r.out}`);
    expect('nothing changed', await render(), []);
    const a1 = pixel(film, 1);
    const b1 = pixel(film, 4);

    await edit('src/shots_ab.tsx', "const color = '#00aa00';", "const color = '#0000aa';");
    expect('edit inside shot B (its two segments + the next one, whose pre-roll shows B)', await render(), [2, 3, 4]);
    const a2 = pixel(film, 1);
    const b2 = pixel(film, 4);
    const pixOk = same(a1, a2) && !same(b1, b2) && b2[2] > b2[1];
    if (!pixOk) fails++;
    console.log(`${pixOk ? 'ok  ' : 'FAIL'} picture: shot A unchanged ${a1}→${a2}, shot B now blue ${b1}→${b2}`);

    await edit('src/shots_ab.tsx', 'never mounted 1', 'never mounted 2');
    expect('edit a component that never mounts', await render(), []);

    await edit('src/shots_ab.tsx', "import React from 'react';", "// a comment\n\n\nimport React from 'react';");
    expect('add lines above (JSX line numbers shift)', await render(), []);

    await edit('src/util.ts', '} s`', '} sec`');
    expect('edit a helper shots A and C call', await render(), [0, 1, 2, 4, 5, 6]);

    await edit('src/table.ts', '[1, 2, 3]', '[1, 2, 4]');
    expect('edit a function shot D calls once when it mounts', await render(), [6, 7]);

    await edit('src/other_cut.ts', '= 1', '= 2');
    fs.writeFileSync(path.join(FX, 'src/new.ts'), 'export const x = 1;\n');
    server.watcher.emit('add', path.join(FX, 'src/new.ts'));
    expect('edit / add source files this page never loads', await render(), []);

    await edit('src/shots_ab.tsx', 'const SIZE = 80;', 'const SIZE = 90;');
    expect('edit a top-level constant', await render(), ALL);

    // The disk hash can advance before Vite serves the edit. Once the new module
    // reaches the browser, the old segments must be discarded even at the same disk hash.
    await edit('src/theme.ts', '#102030', '#203040', () => render());
    const deadline = Date.now() + 5000;
    while (!(await server.transformRequest('/src/theme.ts'))?.code.includes('#203040')) {
        if (Date.now() >= deadline) throw new Error('Vite did not pick up the theme change');
        await sleep(20);
    }
    expect('edit a constant in another module', await render(), ALL);

    await edit('src/words.json', 'shot d', 'shot D');
    expect('edit an imported JSON file', await render(), ALL);

    await edit('public/dot.svg', '#ffcc00', '#00ccff');
    expect('edit a public asset', await render(), ALL);

    // pages kept across segments (the default for segments this short): later segments of a run depend on earlier ones
    r = await render(['--force'], { VK_RELOAD_AFTER: '30' });
    await edit('src/shots_ab.tsx', "const color = '#0000aa';", "const color = '#aa00aa';");
    r = await render([], { VK_RELOAD_AFTER: '30' });
    const sup = [2, 3, 4].every((i) => r.redone.includes(i)) && !r.redone.includes(0) && !r.redone.includes(1);
    if (!sup) fails++;
    console.log(`${sup ? 'ok  ' : 'FAIL'} shared pages: edit inside shot B re-rendered [${r.redone}] (must include 2,3,4 and leave 0,1)`);

    // the incremental film against a forced full render of the same sources
    const inc = path.join(FX, 'out/inc.mp4');
    fs.copyFileSync(film, inc);
    await render(['--force']);
    const p = spawnSync(ffmpeg, ['-i', inc, '-i', film, '-lavfi', 'psnr=stats_file=-', '-f', 'null', '-'], { encoding: 'utf8' });
    const vals = [...p.stdout.matchAll(/psnr_avg:(\S+)/g)].map((m) => (m[1] === 'inf' ? 99 : Number(m[1])));
    const min = Math.min(...vals);
    const eq = vals.length === 180 && min > 45;
    if (!eq) fails++;
    console.log(`${eq ? 'ok  ' : 'FAIL'} incremental film vs forced full render: ${vals.length} frames, lowest PSNR ${min.toFixed(1)} dB`);

    await edit('src/shots_ab.tsx', 'never mounted 2', 'never mounted 3');
    expect('--no-deps: any change re-renders everything', await render(['--no-deps']), ALL);
} finally {
    for (const f of SRC) fs.writeFileSync(path.join(FX, f), orig[f]);
    fs.rmSync(path.join(FX, 'src/new.ts'), { force: true });
    server.httpServer.closeAllConnections?.();
    await server.close();
    fs.rmSync(path.join(FX, 'out'), { recursive: true, force: true });
}
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
