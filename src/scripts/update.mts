import type { CliArgs, ProjectConfig } from '../types/project.js';
/**
 * vk update            move this project to the newest CoSight: back up package.json and the lockfile, install, check that
 *                      the new version runs, restart the preview. When a step fails, the old version is put back.
 * vk update --check    only say whether there is a newer version
 *
 * The review page's "Update now" button runs this same command (VK_UPDATE_JOB=1). Progress is in
 * .video-kit/update/state.json, the output of every step in .video-kit/update/log.txt.
 * All imports are static: the files of the running kit are replaced half way through.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { activeRender, loadConfig, sleep } from './lib/core.mjs';
import { errorMessage } from './lib/errors.mjs';
import { PROJECT_HEADER, projectId, serverAnswers } from './lib/project-id.mjs';
import {
    PACKAGE, UPDATE_LOG, askNpm, installArgs, installedVersion, isActive, newer, projectInstall, readState, reinstallArgs, releaseNotes, toolEnv, updateDir, writeState,
    type Install, type UpdateState,
} from './lib/updates.mjs';

const MINUTE = 60_000;

export default async function update(args: CliArgs) {
    const cfg = loadConfig(args);
    if (args.refresh) return void (await askNpm(cfg.dir));
    const install = projectInstall(cfg.dir);
    if (!install) throw new Error(`this project does not use an npm release of ${PACKAGE} of its own (a source checkout, a fork or a shared node_modules). Update that copy instead.`);
    const before = readState(cfg.dir), job = !!process.env.VK_UPDATE_JOB;
    delete process.env.VK_UPDATE_JOB;   // the preview server started below must not inherit it
    if (isActive(before) && before.pid !== process.pid) throw new Error(`an update is already running (pid ${before.pid}, ${before.phase}). Log: ${UPDATE_LOG}`);
    if (args.check) {
        const latest = await askNpm(cfg.dir);
        if (!latest) throw new Error('npm did not answer. Check the connection or the npm registry setting.');
        return console.log(newer(latest, install.version) ? `update: CoSight ${latest} is available, this project uses ${install.version} · ${releaseNotes(latest)}` : `update: CoSight ${install.version} is the newest version`);
    }
    await new Update(cfg, install, job).run(before);
}

class Update {
    private state: UpdateState;
    private readonly log: string;
    private readonly backup: string;
    /** What a failed update goes back to. */
    private old: string;
    constructor(private readonly cfg: ProjectConfig, private readonly install: Install, private readonly job: boolean) {
        this.state = { phase: 'preparing', from: install.version, to: null, pid: process.pid, at: new Date().toISOString() };
        this.log = path.join(cfg.dir, UPDATE_LOG);
        this.backup = path.join(updateDir(cfg.dir), 'backup');
        this.old = install.version;
    }

    async run(before: UpdateState | null) {
        const { cfg, install } = this;
        // From the command line nothing is recorded until there is something to do. The page has to be told either way.
        if (this.job) this.enter('preparing');
        let changed = false, server: Server | null = null;
        try {
            const render = activeRender(cfg.dir);
            if (render) throw new Error(`a render is running (${render.label}). Update when it has finished.`);
            const to = await askNpm(cfg.dir);
            if (!to) throw new Error('npm did not answer. Check the connection or the npm registry setting.');
            if (!newer(to, install.version)) {
                this.enter('done', { to: install.version, restart: 'none', seen: true });
                return console.log(`update: CoSight ${install.version} is the newest version`);
            }
            this.state.to = to;
            this.enter('preparing');
            fs.writeFileSync(this.log, `${new Date().toISOString()} CoSight ${install.version} → ${to} with ${install.manager}\n`);
            this.keepFiles(before);
            server = await findServer(cfg);
            const healthy = await this.vk('doctor');

            this.enter('installing');
            changed = true;
            await this.must(install.manager, installArgs(install, to), 10 * MINUTE);
            const now = installedVersion(install.kit);
            if (now !== to) throw new Error(`${install.manager} finished, but the project has CoSight ${now ?? 'nothing'} instead of ${to}`);

            this.enter('checking');
            // A new version can need another Chromium. What did not work before the update is not held against it.
            if (!await this.vk('--help') || (healthy && !await this.vk('doctor') && !(await this.vk('setup') && await this.vk('doctor')))) throw new Error(`CoSight ${to} does not run here`);

            let restart: UpdateState['restart'] = 'none';
            if (server) {
                this.enter('restarting');
                restart = server.restart === 'manual' ? 'manual' : 'done';
                await this.restart(server, to);
            }
            this.enter('done', { restart });
            fs.rmSync(this.backup, { recursive: true, force: true });
            console.log(`update: CoSight ${install.version} → ${to} · ${releaseNotes(to)}`);
            if (restart === 'done') console.log('The preview restarted with the new version.');
            if (restart === 'manual') console.log('The preview still runs the old version: restart it where it was started (an editor preview or your own Vite command).');
            console.log('next: run vk check, then vk review, and compare the film with the last round.');
        } catch (error) {
            const reason = errorMessage(error);
            let restored = !changed;
            if (changed) {
                this.enter('restoring');
                restored = await this.restore(server).catch((e) => { this.write(`restore: ${errorMessage(e)}`); return false; });
            }
            if (changed || this.job) this.enter('failed', { error: reason, restored });
            throw new Error(changed ? `${reason}. ${restored ? `The project is back on CoSight ${this.old}.` : `CoSight ${this.old} could not be put back completely: run ${install.manager} install in ${install.owner}.`} Log: ${UPDATE_LOG}` : reason);
        }
    }

    private enter(phase: UpdateState['phase'], more: Partial<UpdateState> = {}) {
        this.state = { ...this.state, phase, at: new Date().toISOString(), ...more };
        writeState(this.cfg.dir, this.state);
        if (!['done', 'failed'].includes(phase)) console.log(`update: ${phase}…`);
    }

    private write(text: string) { fs.appendFileSync(this.log, text.trimEnd() + '\n'); }

    /** Copies of package.json and the lockfile. After an interrupted update the copies from before it are still the good ones. */
    private keepFiles(before: UpdateState | null) {
        if (before?.phase === 'failed' && before.restored === false && fs.existsSync(path.join(this.backup, '0'))) { this.old = before.from; return; }
        fs.rmSync(this.backup, { recursive: true, force: true });
        fs.mkdirSync(this.backup, { recursive: true });
        this.install.files.forEach((file, i) => fs.copyFileSync(file, path.join(this.backup, String(i))));
    }

    private async restore(server: Server | null) {
        const { install } = this;
        install.files.forEach((file, i) => fs.copyFileSync(path.join(this.backup, String(i)), file));
        const back = async () => installedVersion(install.kit) === this.old && await this.vk('--help');
        if (!await back()) {
            await this.exec(install.manager, reinstallArgs(install), 10 * MINUTE);
            if (!await back()) return false;
        }
        // The server was stopped, or came back as the version that failed.
        if (server && server.restart !== 'manual' && (await findServer(this.cfg))?.running !== this.old) await this.restart(server, this.old);
        fs.rmSync(this.backup, { recursive: true, force: true });
        return true;
    }

    private async restart(server: Server, version: string) {
        if (server.restart === 'manual') return;
        const current = await findServer(this.cfg);
        if (server.restart === 'foreground' && current) process.kill(current.pid, 'SIGUSR2');
        if (server.restart === 'detached') {
            await this.vk('dev', '--stop');
            if (!await this.vk('dev', '--detach')) throw new Error('the preview did not start again');
        }
        for (const end = Date.now() + MINUTE; Date.now() < end; await sleep(300)) if ((await findServer(this.cfg))?.running === version) return;
        throw new Error(`the preview did not come back with CoSight ${version}`);
    }

    /** The CLI of whatever version is installed at this moment. */
    private async vk(...args: string[]) {
        return await this.exec(process.execPath, [path.join(this.install.kit, 'scripts', 'vk.mjs'), ...args, '--project', this.cfg.dir], 10 * MINUTE) === 0;
    }
    private async must(command: string, args: string[], timeout: number) {
        const code = await this.exec(command, args, timeout);
        if (code !== 0) throw new Error(`${command} ${args[0]} ${code === null ? 'was stopped or could not start' : `failed (exit ${code})`}`);
    }
    private exec(command: string, args: string[], timeout: number) {
        this.write(`\n$ ${command === process.execPath ? 'node' : command} ${args.join(' ')}`);
        const out = fs.openSync(this.log, 'a');
        return new Promise<number | null>((resolve) => {
            const child = spawn(command, args, { cwd: this.install.owner, env: { ...toolEnv(), ...(!args.includes('dev') && { VK_UPDATE_JOB: '1' }) }, stdio: ['ignore', out, out], timeout });
            child.once('error', (e) => { this.write(errorMessage(e)); resolve(null); });
            child.once('close', resolve);
        }).finally(() => fs.closeSync(out));
    }
}

interface Server { pid: number; restart: 'foreground' | 'detached' | 'manual'; running: string | null }
/** The preview server on the project's address, and how it can be restarted. */
async function findServer(cfg: ProjectConfig): Promise<Server | null> {
    try {
        const r = await fetch(new URL('/__vk/update?local=1', cfg.url), { headers: { [PROJECT_HEADER]: projectId(cfg.dir) }, signal: AbortSignal.timeout(3000) });
        if (r.ok && /json/.test(r.headers.get('content-type') ?? '')) {
            const { server, running } = await r.json();
            if (server) return { ...server, running };
        }
        return await serverAnswers(cfg) ? { pid: 0, restart: 'manual', running: null } : null;
    } catch { return null; }
}
