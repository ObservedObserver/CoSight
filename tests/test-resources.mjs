import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import render from '../scripts/render.mjs';
import { availableBytes, renderGuard } from '../scripts/lib/resources.mjs';

const GiB = 1024 ** 3;
const project = path.join(import.meta.dirname, 'fixture');

test('check every disk, including the output before it exists and space for joining', () => {
    assert.ok(availableBytes(path.join(project, 'missing', 'out')) > 0);
    const out = '/destination';
    const disk = bytes => renderGuard(project, out, dir => dir === out ? bytes : 20 * GiB, () => 'unknown');
    assert.throws(() => disk(2 * GiB).check(), /low disk space at .*destination/);
    assert.throws(() => disk(4 * GiB).check(true, 2 * GiB), /low disk/);
    const low = disk(5 * GiB);
    low.check();
    assert.ok(low.limited);
    assert.doesNotThrow(() => low.checkScan(1));
    assert.throws(() => low.checkScan(2), /parallel scan/);
    assert.throws(() => renderGuard(project, out, dir => dir === out ? 20 * GiB : GiB).check(), /low disk/);
});

test('memory warnings persist for the job and critical pressure stops all lanes', () => {
    let level = 'normal';
    const guard = renderGuard(project, project, () => 20 * GiB, () => level);
    guard.check();
    assert.ok(!guard.limited);
    level = 'warning';
    guard.check(true);
    assert.ok(guard.limited);
    level = 'normal';
    guard.check(true);
    assert.ok(guard.limited);
    level = 'critical';
    assert.throws(() => guard.check(true), /critical memory/);
    level = 'normal';
    assert.throws(() => guard.check(), /critical memory/);
});

test('stop before a snapshot, browser or output directory is created', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-preflight-'));
    try {
        await assert.rejects(render({project:root, snapshot:true}, (dir,out) => renderGuard(dir,out,()=>0)), /low disk/);
        assert.deepEqual(fs.readdirSync(root), []);
    } finally { fs.rmSync(root, {recursive:true, force:true}); }
});

test('concurrent render can drain to one worker or stop without replacing previous output', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-pressure-'));
    const server = await createServer({ root: project, logLevel:'error', cacheDir:path.join(root,'node_modules','.vite') });
    try {
        await server.listen();
        const name = 'pressure';
        const out = path.join(root, name+'.mp4');
        const dir = path.join(root,'.vk',name);
        const args = {project, out, name, workers:2, force:true, profile:'draft', outfps:8, codec:'x264'};
        // Change the signal only after frames are flowing through real encoders.
        let fired = false;
        const simulate = level => (input,output) => {
            const guard = renderGuard(input,output,()=>20*GiB,()=>fired ? level : 'normal');
            let frames = 0;
            return {
                get limited() { return guard.limited; },
                check(force, size) {
                    if (!force && ++frames >= 12) fired = true;
                    guard.check(true, size);
                },
            };
        };
        await render(args, simulate('warning'));
        assert.ok(fired);
        const segments = JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'))).segs;
        assert.ok(segments.length > 2 && segments.every(s=>s.srcHash && fs.existsSync(path.join(dir,s.file))));
        const prior = fs.readFileSync(out);
        fired = false;
        await assert.rejects(render(args, simulate('critical')), /critical memory/);
        assert.ok(fired);
        assert.deepEqual(fs.readFileSync(out), prior);
        assert.ok(!fs.readdirSync(dir).some(f=>f.startsWith('.s')));
        assert.ok(!fs.existsSync(path.join(root,name+'.partial.mp4')));
    } finally {
        await server.close();
        fs.rmSync(root, {recursive:true, force:true});
    }
});
