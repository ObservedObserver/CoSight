/**
 * vk dev             start the project's dev server (its own Vite, on the address in video-kit.json) and stay in
 *                    the foreground; Ctrl-C stops it
 * vk dev --detach    start it in the background and return once it answers (log: .video-kit/dev-server.log)
 * vk dev --status    is something answering, and is it the server this command started
 * vk dev --stop      stop the server started with --detach
 *
 * The other commands only need *a* server at that address: one started by an editor's preview pane or by
 * `npm run dev` serves just as well, and then this command only reports it.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, readJson, shown, sleep, writeJsonAtomic } from './lib/core.mjs';

const SERVER = fileURLToPath(new URL('./lib/dev-server.mjs', import.meta.url));
const stateFile = (cfg) => path.join(cfg.dir, '.video-kit', 'dev-server.json');
const logFile = (cfg) => path.join(cfg.dir, '.video-kit', 'dev-server.log');

async function answers(url) {
    try {
        return !!(await fetch(url, { signal: AbortSignal.timeout(1500) }));
    } catch {
        return false;
    }
}

/** The background server this command started for the project, if its process is still that server. */
function ours(cfg) {
    const s = readJson(stateFile(cfg));
    if (!s?.pid) return null;
    const r = spawnSync('ps', ['-o', 'command=', '-p', String(s.pid)], { encoding: 'utf8' });
    if (r.status === 0 && /dev-server\.mjs/.test(r.stdout)) return s;
    fs.rmSync(stateFile(cfg), { force: true });
    return null;
}

export default async function dev(args) {
    const cfg = loadConfig(args);
    const mine = ours(cfg);
    const up = await answers(cfg.url);

    if (args.status) {
        if (!up) console.log(`dev server: nothing answers at ${cfg.url}${mine ? ` (pid ${mine.pid} is running but not answering; log: ${shown(logFile(cfg))})` : ''}`);
        else console.log(`dev server: answering at ${cfg.url}${mine ? ` · started by vk dev at ${mine.at}, pid ${mine.pid}, log ${shown(logFile(cfg))}` : ' · not started by vk dev (an editor preview or npm run dev)'}`);
        if (!up) process.exitCode = 2;
        return;
    }
    if (args.stop) {
        if (!mine) return console.log(`dev server: none started by vk dev --detach for this project${up ? ` (whatever answers at ${cfg.url} was started elsewhere: stop it there)` : ''}`);
        process.kill(mine.pid, 'SIGTERM');
        for (let i = 0; i < 50 && ours(cfg); i++) await sleep(100);
        fs.rmSync(stateFile(cfg), { force: true });
        return console.log(`dev server: stopped (pid ${mine.pid})`);
    }
    if (up) return console.log(`dev server: already answering at ${cfg.url}${mine ? ` (pid ${mine.pid})` : ''}`);

    if (!args.detach) {
        const child = spawn(process.execPath, [SERVER, cfg.dir, cfg.url], { stdio: 'inherit' });
        for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
        const code = await new Promise((resolve) => child.on('close', resolve));
        process.exitCode = code ?? 0;
        return;
    }
    fs.mkdirSync(path.dirname(logFile(cfg)), { recursive: true });
    const log = fs.openSync(logFile(cfg), 'w');
    const child = spawn(process.execPath, [SERVER, cfg.dir, cfg.url], { detached: true, stdio: ['ignore', log, log] });
    child.unref();
    fs.closeSync(log);
    let exited = null;
    child.on('close', (code) => (exited = code ?? 1));
    writeJsonAtomic(stateFile(cfg), { pid: child.pid, url: cfg.url, at: new Date().toISOString() });
    for (let i = 0; i < 300 && exited === null; i++) {
        if (await answers(cfg.url)) return console.log(`dev server: ${cfg.url} · pid ${child.pid} · log ${shown(logFile(cfg))} · stop it with vk dev --stop`);
        await sleep(200);
    }
    fs.rmSync(stateFile(cfg), { force: true });
    if (exited === null) child.kill('SIGTERM');
    const tail = fs.readFileSync(logFile(cfg), 'utf8').trim().split('\n').slice(-6).join('\n  ');
    throw new Error(`the dev server did not come up at ${cfg.url}${exited !== null ? ` (exited ${exited})` : ' within 60 s'}:\n  ${tail || '(nothing in the log)'}`);
}
