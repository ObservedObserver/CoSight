// Verify simultaneous projects, editor-managed Vite, loopback binding and stale review links.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createServer } from 'vite';
import videoKit from '../vite-plugin.mjs';
import { projectId } from '../scripts/lib/project-id.mjs';

const kit = path.dirname(import.meta.dirname);
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vk routing ')));
const a = path.join(temp, 'a'), b = path.join(temp, 'b');
const cli = async (cwd, ...args) => (await promisify(execFile)(process.execPath, [path.join(kit, 'scripts/vk.mjs'), ...args], { cwd, timeout: 25000 })).stdout.trim();
const config = dir => path.join(dir, 'video-kit.json');
const address = dir => JSON.parse(fs.readFileSync(config(dir))).url;
function setAddress(dir, url) {
    fs.writeFileSync(config(dir), JSON.stringify({ ...JSON.parse(fs.readFileSync(config(dir))), url }));
}
async function init(dir) {
    await cli(temp, 'init', dir);
    fs.writeFileSync(path.join(dir, 'index.html'), '<title>' + path.basename(dir) + '</title>');
    fs.symlinkSync(path.join(kit, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
    fs.writeFileSync(path.join(dir, 'vite.config.ts'), `import videoKit from ${JSON.stringify(path.join(kit, 'vite-plugin.mjs'))};
export default {plugins:[videoKit()], server:{hmr:false}, optimizeDeps:{noDiscovery:true}};`);
}
const review = dir => cli(dir, 'review', '--no-thumbs', '--no-diff');
let editor;
try {
    await init(a);
    const cache = root => videoKit().config({root}).cacheDir;
    assert.ok(cache(a).startsWith(a + path.sep), 'a linked node_modules must not share its Vite cache');
    assert.equal(videoKit().config({root:a, cacheDir:'custom'}).cacheDir, undefined);
    await cli(a, 'dev', '--detach');
    await init(b);
    assert.notEqual(address(a), address(b), 'a listening localhost port must be skipped');
    const original = address(b);
    const first = await review(a);
    assert.equal(new URL(first).searchParams.get('vkProject'), projectId(a));
    setAddress(b, address(a));
    for (const args of [['dev','--detach'], ['dev','--status'], ['review'], ['doctor'], ['check']]) {
        await assert.rejects(cli(b, ...args), e => /different project/.test(e.stderr + e.stdout));
    }
    assert(!fs.existsSync(path.join(b, '.video-kit/review-rounds')));
    setAddress(b, original);
    await cli(b, 'dev', '--detach');
    const second = await review(b);
    assert.equal(new URL(second).searchParams.get('vkProject'), projectId(b));
    const post = (dir, id) => fetch(address(dir) + '/__vk/notes', {
        method: 'POST', headers: {'Content-Type':'application/json', 'x-vk-project':id},
        body: JSON.stringify({page:'comp=film', round:1, action:'append', notes:[{t:1,text:path.basename(dir)}]})
    });
    assert.equal((await post(b,projectId(a))).status,409);
    for (const dir of [a,b]) {
        assert.equal((await post(dir,projectId(dir))).status,200);
        assert.deepEqual(JSON.parse(await cli(dir,'notes','--json')).map(n=>n.text),[path.basename(dir)]);
        assert.match(await cli(dir,'dev','--stop'),/stopped/);
    }
    setAddress(b, address(a));
    editor = await createServer({root:b, configFile:false, plugins:[videoKit()], optimizeDeps:{noDiscovery:true},
        server:{port:Number(new URL(address(a)).port),strictPort:true,hmr:false}});
    await editor.listen();
    assert.match(await cli(b,'dev','--detach'),/already answering/);
    assert.equal((await fetch(first)).status,409);
    assert.equal((await post(b,projectId(a))).status,409);
    await editor.close(); editor = null;
    for (const host of ['127.0.0.1','[::1]']) {
        if (host === '[::1]' && !Object.values(os.networkInterfaces()).flat().some(n=>n.address==='::1')) continue;
        setAddress(b,original.replace('localhost',host));
        await cli(b,'dev','--detach');
        assert.equal((await fetch(address(b))).headers.get('x-vk-project'),projectId(b));
        assert.match(await cli(b,'dev','--stop'),/stopped/);
    }
    const alias = path.join(temp, 'alias for b');
    fs.symlinkSync(b, alias, 'dir');
    const state = path.join(b, '.video-kit/dev-server.json');
    setAddress(b,original);
    for (const [start, stop] of [[b, alias], [alias, b]]) {
        await cli(temp, 'dev', '--detach', '--project', start);
        assert.match(await cli(temp, 'dev', '--status', '--project', stop), /started by vk dev/);
        assert(fs.existsSync(state));
        assert.match(await cli(temp, 'dev', '--stop', '--project', stop), /stopped/);
        assert(!fs.existsSync(state));
        await assert.rejects(fetch(original, { signal: AbortSignal.timeout(1500) }));
    }
    console.log('project routing passed');
} finally {
    await editor?.close();
    for (const dir of [a,b]) if (fs.existsSync(config(dir))) await cli(dir,'dev','--stop').catch(()=>{});
    fs.rmSync(temp,{recursive:true,force:true});
}
