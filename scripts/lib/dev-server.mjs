#!/usr/bin/env node
/**
 * The process behind `vk dev`: the project's own Vite (its vite.config, its plugins) on the address video-kit.json
 * names, and nothing else. Usage: node dev-server.mjs <project folder> <url>
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [dir, address] = process.argv.slice(2);
const url = new URL(address);
const req = createRequire(path.join(dir, 'package.json'));
let vite;
try {
    vite = await import(pathToFileURL(req.resolve('vite')).href);
} catch {
    console.error(`vk dev: vite is not installed in ${dir} (npm install)`);
    process.exit(1);
}
const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
const server = await vite.createServer({
    root: dir,
    // video-kit.json decides the address, so every vk command finds the server; a taken port is an error, not a move
    server: { port: Number(url.port || 80), strictPort: true, ...(local ? {} : { host: url.hostname }) },
});
await server.listen();
console.log(`dev server: ${url.origin} · ${dir} · pid ${process.pid}`);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close().finally(() => process.exit(0)));
