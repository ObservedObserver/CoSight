// Run with node tests/test-levels.mjs. Checks picture levels from the page to the MP4: capture, JPEG, YUV conversion, tags.
// Colors drawn by code must land on their BT.709 values. A real clip must keep its levels once it carries the sRGB
// transfer tag, using the command in docs/page-contract.md. All files live in a temporary directory.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { capture, deps, launch, startEncoder } from '../scripts/lib/core.mjs';

const kit = path.dirname(import.meta.dirname);
const { chromium, ffmpeg } = deps(path.join(kit, 'tests/fixture'));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-levels-'));
const W = 640;
const H = 360; // the clip on top, the same patches drawn by code below it
const CELL = 80;
const GREYS = [16, 20, 30, 40, 60, 75, 90, 105, 120, 140, 160, 180, 200, 235].map((y) => [y, 128, 128]);
const COLORS = ['#ff9f5a', '#4ed8b4', '#ff5a52', '#3366cc', '#c08060', '#8a8f98', '#08090a', '#f7f8f8', '#00ff00', '#0000ff'];

const toYuv = ([r, g, b]) => {
    const y = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    return [16 + 219 * y, 128 + (224 * (b / 255 - y)) / 1.8556, 128 + (224 * (r / 255 - y)) / 1.5748];
};
const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const PATCHES = [...GREYS, ...COLORS.map((c) => toYuv(rgbOf(c)).map(Math.round))];
const CSS = [...GREYS.map(([y]) => `rgb(${Array(3).fill(Math.round(((y - 16) * 255) / 219))})`), ...COLORS];
const cell = (i) => [(i % (W / CELL)) * CELL, Math.floor(i / (W / CELL)) * CELL];

/** One yuv420p frame with every patch as an 80 × 80 block. */
function source() {
    const b = Buffer.alloc((W * H * 3) / 2, 128);
    b.fill(16, 0, W * H);
    PATCHES.forEach(([y, u, v], i) => {
        const [x0, y0] = cell(i);
        for (let r = y0; r < y0 + CELL; r++) b.fill(y, r * W + x0, r * W + x0 + CELL);
        for (let r = y0 / 2; r < (y0 + CELL) / 2; r++) {
            const o = (r * W) / 2 + x0 / 2;
            b.fill(u, W * H + o, W * H + o + CELL / 2);
            b.fill(v, (W * H * 5) / 4 + o, (W * H * 5) / 4 + o + CELL / 2);
        }
    });
    return b;
}
/** Y, U and V as stored in the file, read at the middle of each patch. `top` skips to the code-drawn half. */
function stored(file, top = 0) {
    const b = execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-frames:v', '1', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', '-'], { maxBuffer: 1 << 26 });
    const luma = b.length / 1.5;
    return PATCHES.map((_, i) => {
        const [x, y] = cell(i).map((v) => v + CELL / 2);
        const c = (((y + top) / 2) * W) / 2 + x / 2;
        return [b[(y + top) * W + x], b[luma + c], b[luma * 1.25 + c]];
    });
}
const worst = (got, want, channels = [0, 1, 2]) => Math.max(...got.flatMap((p, i) => channels.map((c) => Math.abs(p[c] - want[i][c]))));
const tags = (file) => /Video: .*?\(([^()]*(?:progressive)?)\), \d+x\d+/.exec(spawnSync(ffmpeg, ['-hide_banner', '-i', file], { encoding: 'utf8' }).stderr)?.[1];

let browser;
const server = http.createServer((q, r) => {
    const file = path.join(dir, path.basename(new URL(q.url, 'http://x').pathname));
    if (!file.endsWith('.mp4')) return r.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><body style="margin:0;background:#000">');
    r.writeHead(200, { 'content-type': 'video/mp4', 'content-length': fs.statSync(file).size });
    fs.createReadStream(file).pipe(r);
});

try {
    const plain = path.join(dir, 'clip.mp4');
    const kept = path.join(dir, 'clip-levels.mp4');
    const bt709 = ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'];
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'yuv420p', '-s', `${W}x${H}`, '-r', '24', '-i', '-',
        '-c:v', 'libx264', '-crf', '3', '-g', '1', ...bt709, plain], { input: Buffer.concat(Array(4).fill(source())) });

    // the documented command, word for word
    const doc = fs.readFileSync(path.join(kit, 'docs/page-contract.md'), 'utf8');
    const command = /^ffmpeg (-i clip\.mp4 .* clip-levels\.mp4)$/m.exec(doc)?.[1];
    assert.ok(command, 'docs/page-contract.md has the retagging command');
    execFileSync(ffmpeg, ['-v', 'error', ...command.split(' ')], { cwd: dir });
    assert.deepEqual(stored(kept), stored(plain), 'retagging leaves the stored picture alone');
    assert.match(tags(kept) ?? '', /iec61966-2-1/);
    console.log('ok  the documented command changes the tag, not the picture');

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    browser = await launch(chromium);
    const page = await browser.newPage({ viewport: { width: W, height: H * 2 } });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const cdp = await page.context().newCDPSession(page);
    const h264 = await page.evaluate(() => !!document.createElement('video').canPlayType('video/mp4; codecs="avc1.640028"'));

    async function film(name, clip) {
        await page.evaluate(async ({ clip, cells, W, H, CELL }) => {
            document.body.replaceChildren();
            for (const [x, y, color] of cells) {
                const d = document.createElement('div');
                d.style.cssText = `position:absolute;left:${x}px;top:${y + H}px;width:${CELL}px;height:${CELL}px;background:${color}`;
                document.body.append(d);
            }
            if (clip) {
                const v = document.createElement('video');
                v.muted = true;
                v.style.cssText = `position:absolute;left:0;top:0;width:${W}px;height:${H}px`;
                await new Promise((resolve, reject) => {
                    v.onloadeddata = resolve;
                    v.onerror = () => reject(new Error(v.error?.message));
                    v.src = clip;
                    document.body.append(v);
                });
            }
            for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
        }, { clip, cells: PATCHES.map((_, i) => [...cell(i), CSS[i]]), W, H, CELL });
        const file = path.join(dir, name + '.mp4');
        const profile = { name: 'final', fps: null, scale: 1, codec: 'x264', preset: 'veryfast', crf: 18, jpeg: 95, dsf: 1 };
        const enc = startEncoder(ffmpeg, file, { fps: 24, W, H: H * 2, profile, threads: 2, capSize: [W, H * 2] });
        const frame = await capture(cdp, { quality: profile.jpeg });
        for (let i = 0; i < 4; i++) await enc.write(frame);
        await enc.end();
        return file;
    }

    const drawn = await film('drawn', null);
    const off = worst(stored(drawn, H), PATCHES);
    assert.ok(off <= 2, `code-drawn colors are up to ${off} levels from their BT.709 values`);
    assert.match(tags(drawn) ?? '', /tv, bt709/);
    console.log(`ok  code-drawn colors land on their BT.709 values (within ${off})`);

    if (h264) {
        const d = worst(stored(await film('kept', '/clip-levels.mp4')), PATCHES);
        // the tag is for the Mac's decoder. Others follow it to the letter, which changes the picture
        if (process.platform === 'darwin') {
            assert.ok(d <= 2, `the retagged clip is up to ${d} levels from its source`);
            console.log(`ok  a retagged clip keeps its levels (within ${d})`);
        } else console.log(`info  the retagged clip shifts by up to ${d} levels here`);
        // depends on the platform's decoder and on Chromium: reported, not required
        const shift = worst(stored(await film('plain', '/clip.mp4')), PATCHES, [0]);
        console.log(`info  the same clip tagged BT.709 shifts by up to ${shift} luma levels here`);
    } else console.log('skip  this Chromium cannot play H.264');
} finally {
    await browser?.close();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
}
