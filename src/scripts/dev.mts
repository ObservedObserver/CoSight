import type { CliArgs, ProjectConfig } from '../types/project.js';
/**
 * vk dev             start the project's dev server (its own Vite, on the address in video-kit.json) and stay in
 *                    the foreground; Ctrl-C stops it
 * vk dev --detach    start it in the background and return once it answers (log: .video-kit/dev-server.log)
 * vk dev --status    is something answering, and is it the server this command started
 * vk dev --stop      stop the server started with --detach
 *
 * A matching editor-managed server can also be used. Only stop a child started for this directory.
 */
import { serverAnswers } from './lib/project-id.mjs';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, readJson, shown, sleep, writeJsonAtomic } from './lib/core.mjs';
import { tellAgent } from './lib/updates.mjs';

/** dev-server.mjs exits with this code when it should be started again (lib/dev-server.mjs). */
const RESTART = 75;
const SERVER = fileURLToPath(new URL('./lib/dev-server.mjs', import.meta.url));
const stateFile = (cfg: ProjectConfig) => path.join(cfg.dir, '.video-kit', 'dev-server.json');
const logFile = (cfg: ProjectConfig) => path.join(cfg.dir, '.video-kit', 'dev-server.log');

/** The background server this command started for the project, if its process is still that server. */
function ours(cfg: ProjectConfig) {
    const s = readJson<{ pid: number; url: string; at: string }>(stateFile(cfg));
    if (!s?.pid) return null;
    const r = spawnSync('ps', ['-o', 'command=', '-p', String(s.pid)], { encoding: 'utf8' });
    // New servers use a canonical directory. Also recognize older exact-path records.
    const roots = [cfg.dir, fs.realpathSync(cfg.dir)];
    if (r.status === 0 && roots.some(dir => r.stdout.trimEnd().endsWith('dev-server.mjs ' + dir + ' ' + s.url))) return s;
    // A different path spelling or an unavailable ps is not proof that the server exited.
    if (r.status === 1 && !r.stdout.trim() && !r.stderr.trim()) fs.rmSync(stateFile(cfg), { force: true });
    return null;
}

export default async function dev(args: CliArgs) {
    const cfg = loadConfig(args);
    const mine = ours(cfg);
    const up = !args.stop && await serverAnswers(cfg);

    if (args.status) {
        if (!up) console.log(`dev server: nothing answers at ${cfg.url}${mine ? ` (pid ${mine.pid} is running but not answering; log: ${shown(logFile(cfg))})` : ''}`);
        else console.log(`dev server: answering at ${cfg.url}${mine ? ` · started by vk dev at ${mine.at}, pid ${mine.pid}, log ${shown(logFile(cfg))}` : ' · not started by vk dev (an editor preview or npm run dev)'}`);
        if (!up) process.exitCode = 2;
        return;
    }
    if (args.stop) {
        if (!mine) return console.log(`dev server: none started by vk dev --detach for this project`);
        process.kill(mine.pid, 'SIGTERM');
        for (let i = 0; i < 50 && ours(cfg); i++) await sleep(100);
        fs.rmSync(stateFile(cfg), { force: true });
        return console.log(`dev server: stopped (pid ${mine.pid})`);
    }
    tellAgent(cfg.dir, { quiet: true });   // look for a new version now, so that vk review can mention it
    if (up) return console.log(`dev server: already answering at ${cfg.url}${mine ? ` (pid ${mine.pid})` : ''}`);

    if (!args.detach) {
        let child: ChildProcess | undefined, code: number | null;
        for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => child?.kill(sig));
        do {   // vk update asks the server to come back as the new version, in the same terminal or editor preview
            child = spawn(process.execPath, [SERVER, fs.realpathSync(cfg.dir), cfg.url], { stdio: 'inherit', env: { ...process.env, VK_DEV_SERVER: 'foreground' } });
            code = await new Promise<number | null>((resolve) => child!.on('close', resolve));
        } while (code === RESTART);
        process.exitCode = code ?? 0;
        return;
    }
    fs.mkdirSync(path.dirname(logFile(cfg)), { recursive: true });
    const log = fs.openSync(logFile(cfg), 'w');
    const child = spawn(process.execPath, [SERVER, fs.realpathSync(cfg.dir), cfg.url], { detached: true, stdio: ['ignore', log, log], env: { ...process.env, VK_DEV_SERVER: 'detached' } });
    child.unref();
    fs.closeSync(log);
    let exited = null;
    child.on('close', (code) => (exited = code ?? 1));
    writeJsonAtomic(stateFile(cfg), { pid: child.pid, url: cfg.url, at: new Date().toISOString() });
    for (let i = 0; i < 300 && exited === null; i++) {
        let ready;
        try { ready = await serverAnswers(cfg); }
        catch (error) {
            child.kill('SIGTERM');
            fs.rmSync(stateFile(cfg), { force: true });
            throw error;
        }
        if (ready) return console.log(`dev server: ${cfg.url} · pid ${child.pid} · log ${shown(logFile(cfg))} · stop it with vk dev --stop`);
        await sleep(200);
    }
    fs.rmSync(stateFile(cfg), { force: true });
    if (exited === null) child.kill('SIGTERM');
    const tail = fs.readFileSync(logFile(cfg), 'utf8').trim().split('\n').slice(-6).join('\n  ');
    throw new Error(`the dev server did not come up at ${cfg.url}${exited !== null ? ` (exited ${exited})` : ' within 60 s'}:\n  ${tail || '(nothing in the log)'}`);
}
