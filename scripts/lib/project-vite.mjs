import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Resolve from the film even when the CLI is linked from a separate checkout.
// On older Node releases Vite 6 resolves to a CommonJS wrapper whose async
// exports are assigned dynamically and are only available on the default export.
export async function viteOf(root) {
    const req = createRequire(path.join(root, 'package.json'));
    const mod = await import(pathToFileURL(req.resolve('vite')).href);
    return typeof mod.createServer === 'function' ? mod : mod.default;
}
