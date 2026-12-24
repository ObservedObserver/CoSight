// Imports a module of the review page. The page's .js files are ES modules for the browser, but the package does not
// declare them so, and Node 20 would read them as CommonJS. A copy inside a package that does declare it loads anywhere.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const templates = path.join(import.meta.dirname, '..', 'templates');

export async function pageModule(file) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-page-module-'));
    try {
        for (const name of fs.readdirSync(templates)) if (/\.m?js$/.test(name)) fs.copyFileSync(path.join(templates, name), path.join(dir, name));
        fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
        return await import(pathToFileURL(path.join(dir, file)).href);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
