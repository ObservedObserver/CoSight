/**
 * /__vk/update: what the review page's update card shows and the four things it can ask for. The update itself is
 * `vk update` in a process of its own, because it replaces this server's files and restarts it.
 *
 * Only a browser on this machine is offered an update or can start one. The request names an action and nothing else:
 * which version is installed, and how, is decided here.
 */
import { spawn } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { activeRender } from './core.mjs';
import { KIT_DIR, kitPackage } from './env.mjs';
import { errorMessage, errorStatus } from './errors.mjs';
import { msg } from './i18n.mjs';
import { checksAllowed, dismiss, dismissed, isActive, latestVersion, newer, projectInstall, readState, releaseNotes, relevantState, runsFrom, toolEnv, writeState } from './updates.mjs';

/** Read once: after an install the file on disk is the new version's, while this process still runs the old code. */
const RUNNING = kitPackage().version ?? null;

function onThisMachine(req: IncomingMessage) {
    const from = req.socket.remoteAddress ?? '';
    if (!/^(?:::1|(?:::ffff:)?127\.\d+\.\d+\.\d+)$/.test(from) || req.headers['x-forwarded-for']) return false;
    try {
        const name = new URL('http://' + req.headers.host).hostname;
        return name === 'localhost' || name.endsWith('.localhost') || name === '[::1]' || /^127\./.test(name);
    } catch { return false; }
}

const refuse = (status: number, message: string) => Object.assign(new Error(message), { status });

export function updateMiddleware(root: string, isSameOrigin: (req: IncomingMessage) => boolean) {
    /** `ask`: may this request wait for npm? */
    const status = async (ask: boolean) => {
        const install = projectInstall(root), mine = !!install && runsFrom(install);
        const state = relevantState(root, install?.version ?? null), active = isActive(state);
        const latest = mine && ask && !active && checksAllowed() ? await latestVersion(root) : null;
        return {
            running: RUNNING, installed: mine ? install.version : RUNNING, latest,
            available: mine && newer(latest, install.version), dismissed: !!latest && dismissed(latest),
            restartNeeded: mine && !active && install.version !== RUNNING,
            notes: releaseNotes((active || state?.phase === 'done' ? state?.to : latest) ?? latest ?? RUNNING ?? ''),
            server: { pid: process.pid, restart: process.platform !== 'win32' && process.env.VK_DEV_SERVER || 'manual' },
            state,
        };
    };
    return async (req: IncomingMessage, res: ServerResponse) => {
        const send = (code: number, data: unknown) => {
            res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            res.end(JSON.stringify(data));
        };
        try {
            const local = onThisMachine(req);
            if (req.method === 'GET') return send(200, local ? await status(!(req.url ?? '').includes('local=1')) : { running: RUNNING });
            if (req.method !== 'POST') throw refuse(405, 'GET or POST');
            if (!local || !isSameOrigin(req)) throw refuse(403, msg('api.origin'));
            if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw refuse(415, msg('api.json'));
            let body = '';
            for await (const chunk of req) { body += chunk; if (body.length > 1024) throw refuse(413, msg('api.large')); }
            const { action } = JSON.parse(body);
            const state = readState(root);
            if (action === 'seen') {
                if (state && !isActive(state)) writeState(root, { ...state, seen: true });
                if (state?.phase === 'failed' && state.to) dismiss(state.to, 'later');   // not the same offer again right away
                return send(200, await status(true));
            }
            const now = await status(true);
            if (action === 'later' || action === 'skip') {
                if (now.latest) dismiss(now.latest, action);
                return send(200, { ...now, dismissed: true });
            }
            if (action !== 'start') throw refuse(400, 'unknown action');
            if (isActive(now.state)) return send(200, now);   // a second click, or another tab
            if (!now.available || !now.installed) throw refuse(409, msg('update.none'));
            if (activeRender(root)) throw refuse(409, msg('update.rendering'));
            await start(root, now.installed, now.latest);
            send(200, await status(false));
        } catch (error) {
            send(errorStatus(error, 400), { error: errorMessage(error) });
        }
    };
}

function start(root: string, from: string, to: string | null) {
    return new Promise<void>((resolve, reject) => {
        const child = spawn(process.execPath, [path.join(KIT_DIR, 'scripts', 'vk.mjs'), 'update', '--project', root],
            { cwd: root, detached: true, stdio: 'ignore', env: { ...toolEnv(), VK_UPDATE_JOB: '1' } });
        child.once('error', reject);
        child.once('spawn', () => {
            writeState(root, { phase: 'preparing', from, to, pid: child.pid!, at: new Date().toISOString() });
            child.unref();
            resolve();
        });
    });
}
