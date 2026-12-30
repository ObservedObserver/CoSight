import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { deps, launch } from '../scripts/lib/core.mjs';
import { servePrivately } from '../scripts/lib/tree-server.mjs';

test('a footage project draws desktop artwork at clip time and keeps its own components', async t => {
    const kit = path.dirname(import.meta.dirname), dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cut-art-'));
    let server, browser;
    t.after(async () => {
        try { await Promise.all([browser?.close(), server?.close()]); }
        finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
    const vk = (...args) => execFileSync(process.execPath, [path.join(kit, 'scripts/vk.mjs'), 'cut', ...args], { cwd: dir });
    vk('new', dir, '--size', '320x180', '--fps', '24');
    vk('graphic', 'scene', 'Motion', '--for', '1', '--props', '{"source":"pulse"}', '--project', dir);
    fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
    for (const name of ['react', 'react-dom', '@vitejs', 'vite', 'cosight']) {
        fs.symlinkSync(name === 'cosight' ? kit : path.join(kit, 'node_modules', name), path.join(dir, 'node_modules', name), 'junction');
    }
    fs.writeFileSync(path.join(dir, 'src/main.tsx'), `
        import { mountGraphics } from 'cosight/runtime';
        import { paintMotion, paintTitle, paintCaption } from 'cosight/cut-art';
        Object.assign(window, { paintMotion, paintTitle, paintCaption });
        await mountGraphics(location.search.includes('override') ? { Still: () => <div>Project still</div> } : {});
    `);
    server = await servePrivately(dir, dir);
    browser = await launch(deps(kit).chromium);
    const page = await browser.newPage();
    await page.addInitScript(() => {
        const image = document.createElement('canvas'), ctx = image.getContext('2d');
        image.width = image.height = 100;
        ctx.fillStyle = 'red';
        ctx.fillRect(0, 0, 100, 100);
        ctx.fillStyle = 'blue';
        ctx.fillRect(0, 20, 100, 60);
        window.__vkCut = { width: 320, height: 180, fps: 24, frames: 36, clips: [
            { ref: 'main/intro', graphic: 'Still', start: 0, end: 12, props: { image: location.search.includes('override') ? null : image.toDataURL() } },
            { ref: 'main/scene', graphic: 'Motion', start: 12, end: 36, props: { source: 'dawn', offset: 2 } },
            { ref: 'graphics/title', graphic: 'NativeTitle', start: 12, end: 36, props: { title: '新片', subtitle: 'FIRST', motion: true, offset: 0.1 } },
            { ref: 'graphics/cue', graphic: 'NativeCaption', start: 12, end: 36, props: { text: '字幕', size: 42, top: true } },
            { ref: 'graphics/hidden', graphic: 'NativeCaption', start: 12, end: 36, props: { text: 'hidden', hidden: true } },
            { ref: 'graphics/draft', graphic: 'NativeTitle', start: 12, end: 36, props: { title: 'draft', hidden: true } },
        ] };
    });
    const open = async query => {
        await page.goto(server.url + '/?render=1' + query);
        await page.waitForFunction(() => window.__director?.ready, null, { timeout: 10000 });
    };
    await open('');
    const first = await page.evaluate(() => [...document.querySelector('canvas').getContext('2d').getImageData(160, 2, 1, 1).data]);
    assert.deepEqual(first, [0, 0, 255, 255], 'a square still covers the landscape frame');
    for (const frame of [12, 17, 35, 14]) {
        const same = await page.evaluate(async frame => {
            await window.__director.setFrame(frame);
            const t = frame / 24 - 0.5;
            const draw = [
                ctx => window.paintMotion(ctx, 'dawn', 2 + t),
                ctx => window.paintTitle(ctx, '新片', 'FIRST', t, 1, true, 0.1),
                ctx => window.paintCaption(ctx, '字幕', 42, true),
            ];
            return [...document.querySelectorAll('canvas')].map((canvas, n) => {
                const expected = canvas.cloneNode();
                draw[n](expected.getContext('2d'));
                return expected.toDataURL() === canvas.toDataURL();
            });
        }, frame);
        assert.deepEqual(same, [true, true, true], 'frame ' + frame);
    }
    await open('&override');
    assert.equal(await page.locator('#root').textContent(), 'Project still');
});
