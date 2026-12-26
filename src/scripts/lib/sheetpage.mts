import type { Browser } from 'playwright-core';
/** Lays images out in a labelled grid with the browser we already have, and saves one JPEG. */
import fs from 'node:fs';
import path from 'node:path';
import { patiently } from './core.mjs';

/**
 * items: [{ buf: Buffer (jpeg|png), label }]; tile: tile width in CSS px; cols: columns.
 * Returns the written file paths (one per `perSheet` items).
 */
export async function writeSheets(browser: Browser, items: { buf: Buffer, label: string }[], { file, tile = 480, cols = 4, perSheet = 12, quality = 82, title = '' }: { file: string; tile?: number; cols?: number; perSheet?: number; quality?: number; title?: string }) {
    perSheet = Math.max(1, Math.floor(perSheet) || 12);
    const files = [];
    for (let s = 0; s * perSheet < items.length; s++) {
        const chunk = items.slice(s * perSheet, (s + 1) * perSheet);
        const cells = chunk
            .map(({ buf, label }) => {
                const type = buf[0] === 0x89 ? 'png' : 'jpeg';
                return `<figure><img src="data:image/${type};base64,${buf.toString('base64')}"><figcaption>${label}</figcaption></figure>`;
            })
            .join('');
        const width = cols * tile + (cols + 1) * 8;
        const html = `<!doctype html><meta charset="utf-8"><style>
            body{margin:0;background:#111;color:#ddd;font:600 15px ui-monospace,Menlo,monospace}
            h1{margin:0;padding:8px 10px 0;font-size:13px;color:#888;font-weight:500}
            main{display:grid;grid-template-columns:repeat(${cols},${tile}px);gap:8px;padding:8px}
            figure{margin:0}img{display:block;width:${tile}px;height:auto;background:#000}
            figcaption{padding:3px 2px 0}</style>
            ${title ? `<h1>${title}</h1>` : ''}<main>${cells}</main>`;
        const page = await browser.newPage({ viewport: { width, height: 400 }, deviceScaleFactor: 1 });
        await page.setContent(html, { waitUntil: 'load' });
        const { dir, name, ext } = path.parse(file);
        const out = items.length > perSheet ? path.join(dir, `${name}-${s + 1}${ext || '.jpg'}`) : file;
        fs.writeFileSync(out, await patiently(() => page.screenshot({ type: 'jpeg', quality, fullPage: true })));
        await page.close();
        files.push(out);
    }
    return files;
}

/** Columns + tile width that keep a sheet roughly 1900 px wide for the frame's aspect. */
export function layoutFor(w: number, h: number) {
    const portrait = h > w;
    return portrait ? { cols: 6, tile: 300 } : { cols: 3, tile: 620 };
}
