#!/usr/bin/env node
import { errorMessage } from './errors.mjs';
/**
 * The process behind `vk dev`: the project's own Vite (its vite.config, its plugins) on the address video-kit.json
 * names, and nothing else. Usage: node dev-server.mjs <project folder> <url>
 */
import { viteOf } from './project-vite.mjs';

const [dir, address] = process.argv.slice(2);
const url = new URL(address);
let vite;
try {
    vite = await viteOf(dir);
} catch (error) {
    console.error(`vk dev: cannot load Vite in ${dir} (check npm install): ${errorMessage(error)}`);
    process.exit(1);
}
const host = url.hostname === '[::1]' ? '::1' : url.hostname;
const server = await vite.createServer({
    root: dir,
    // video-kit.json decides the address, so every vk command finds the server; a taken port is an error, not a move
    server: { port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)), strictPort: true, host },
});
await server.listen();
console.log(`dev server: ${url.origin} · ${dir} · pid ${process.pid}`);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close().finally(() => process.exit(0)));
// vk update restarts a server in the foreground this way: `vk dev` starts it again on exit code 75.
if (process.env.VK_DEV_SERVER === 'foreground' && process.platform !== 'win32') process.on('SIGUSR2', () => {
    setTimeout(() => process.exit(75), 5000).unref();
    server.close().finally(() => process.exit(75));
});
