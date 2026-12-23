// Two projects opened one after the other in the same tab must each read their own film.
// Chromium can reuse the compiled importer of the previous page, so a relative probe URL lands on the old port.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';
import { useBrowsers } from '../scripts/lib/env.mjs';

useBrowsers();
const { chromium } = await import('playwright-core');
const root = fs.mkdtempSync(path.join(import.meta.dirname, '.probe-origin-'));
const servers = [];
async function project(id, duration) {
    const dir = path.join(root, id);
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    const put = (name, data) => fs.writeFileSync(path.join(dir, name), data);
    put('src/film.tsx', `export const SHOTS = [{ id: '${id}', from: 0, to: ${duration} }];`);
    put('index.html', `<!doctype html><title>${id}</title><body><script>
window.__director = { ready: true, fps: 30, totalFrames: ${duration * 30}, width: 640, height: 360, cuts: [], setFrame() {} };
</script></body>`);
    put('vite.config.mjs', `const { default: videoKit } = await import(${JSON.stringify(new URL('../vite-plugin.mjs', import.meta.url).href)});
export default { plugins: [videoKit()], server: { hmr: false } };`);
    const server = await createServer({ root: dir, logLevel: 'error', server: { host: '127.0.0.1', port: 0 } });
    servers.push(server);
    await server.listen();
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    put('video-kit.json', JSON.stringify({ url: origin, fps: 30 }));
    return { id, origin };
}
let browser;
try {
    const films = [await project('first', 5), await project('second', 8)];
    browser = await chromium.launch({ headless: true, ...(process.env.TEST_CHROME && { channel: 'chrome' }) });
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    for (const { id, origin } of [...films, films[0]]) {
        const probes = [];
        const record = r => { if (r.url().includes('vk-review-probe')) probes.push(new URL(r.url()).origin); };
        page.on('request', record);
        await page.goto(origin + '/__vk/review?page=comp%3Dtest&fps=30&outfps=30');
        await page.waitForFunction(() => document.querySelector('#frame').contentWindow?.__reviewAuto);
        const auto = await page.evaluate(() => {
            const w = document.querySelector('#frame').contentWindow;
            return { ok: w.__reviewAuto.ok, shots: w.__reviewDetails?.tracks.find(t => t.kind === 'shot')?.clips.map(c => c.id) };
        });
        page.off('request', record);
        assert.deepEqual([...new Set(probes)], [origin], `the probe for "${id}" comes from its own server`);
        assert.deepEqual(auto, { ok: true, shots: [id] }, `the timeline shows "${id}"`);
    }
    console.log('probe origin: ok');
} finally {
    await browser?.close();
    await Promise.all(servers.map(s => s.close()));
    fs.rmSync(root, { recursive: true, force: true });
}
