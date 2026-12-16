// Black-box checks against the shipped entry points, independent of the build tool.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import videoKit from 'cosight/vite';
import { exec, loadConfig, pageUrl, parseArgs, parseTimes, pool, resolveProfile, tc } from '../scripts/lib/core.mjs';
import { UI_FILES } from '../scripts/lib/i18n.mjs';
import { createRequire } from 'node:module';

test('public entry points and review assets', () => {
    const require = createRequire(import.meta.url);
    const pkg = require('cosight/package.json');
    assert.equal(pkg.bin.vk, pkg.bin.cosight);
    assert.ok(existsSync(require.resolve('cosight/runtime')));
    assert.equal(videoKit().name, 'cosight');
    assert.equal(videoKit().apply, 'serve');
    assert.ok(UI_FILES.includes('vk-timeline.mjs'));
    for (const file of [...UI_FILES, 'vk-review-probe.js']) assert.ok(existsSync(join('templates', file)), file);
    const run = (...args) => spawnSync(process.execPath, [pkg.bin.cosight, ...args], { encoding: 'utf8' });
    const help = run('--help');
    assert.equal(help.status, 0);
    assert.match(help.stdout, /render .*review .*notes .*diff .*init .*doctor .*setup/);
    assert.equal(run('unknown').status, 1);
    assert.equal(run('constructor').status, 1);
});

test('missing subprocesses reject the caller with the original system error', async () => {
    await assert.rejects(exec(join(import.meta.dirname, 'missing-executable'), []), { code: 'ENOENT' });
});

test('CLI parsing preserves positional arguments, timestamps and profile defaults', () => {
    assert.deepEqual(parseArgs(['probe', '--shot', '0:12', '--query=a=b', '--force', 'film']),
        { _: ['probe', '0:12', 'film'], shot: true, query: 'a=b', force: true });
    assert.equal(parseArgs(['--shot', 'frame.png']).shot, 'frame.png');
    assert.deepEqual(parseTimes('1:02:03, , 1:04.5, 0'), [3723, 64.5, 0]);
    assert.throws(() => parseTimes('2,-3'), /bad time/);
    assert.equal(tc(59.996), '01:00.00');
    assert.equal(resolveProfile({ profile: 'draft', codec: 'x264' }).crf, 18);
    assert.equal(resolveProfile({ profile: 'draft' }).codec, 'vt');
    assert.throws(() => resolveProfile({ profile: 'unknown' }), /unknown profile/);
});

test('workspace, project and CLI configuration compose without losing nested defaults', t => {
    const dir = mkdtempSync(join(tmpdir(), 'cosight-contract-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const project = mkdtempSync(join(dir, 'film-'));
    writeFileSync(join(dir, 'video-kit.defaults.json'), JSON.stringify({ layout: { voice: 'lines.ts' }, review: { a: 1 } }));
    const file = join(project, 'video-kit.json');
    writeFileSync(file, JSON.stringify({ layout: { film: 'movie.tsx' }, review: { b: 2 }, watch: 'src', query: { lang: 'zh' } }));
    const cfg = loadConfig({ project, query: 'comp=film', size: '640x360' });
    assert.equal(cfg.layout.voice, 'lines.ts');
    assert.equal(cfg.layout.film, 'movie.tsx');
    assert.equal(cfg.layout.chapters, 'src/chapters.tsx');
    assert.deepEqual(cfg.review, { a: 1, b: 2 });
    assert.deepEqual(cfg.watch, ['src']);
    assert.deepEqual(cfg.size, [640, 360]);
    assert.equal(pageUrl(cfg, { t: -1, fps: 30 }), 'http://localhost:5173/?lang=zh&comp=film&render=1&t=0&fps=30');
    writeFileSync(file, '{"name":"../escape"}');
    assert.throws(() => loadConfig({ project }), /plain file name/);
});

test('worker pool bounds parallelism and preserves input order', async () => {
    let active = 0, peak = 0;
    const result = await pool([30, 5, 1], 2, async (ms, index) => {
        peak = Math.max(peak, ++active);
        await new Promise(resolve => setTimeout(resolve, ms));
        active--;
        return index;
    });
    assert.equal(peak, 2);
    assert.deepEqual(result, [0, 1, 2]);
});
