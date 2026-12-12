import { errorMessage, errorCode } from './errors.mjs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ProjectConfig } from '../../types/project.js';
import { msg } from './i18n.mjs';
// One published filmstrip and one build lock per project, cut and speed.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, readJson, sha } from './core.mjs';
import { reviewFingerprint } from './review-rounds.mjs';

const kit = fileURLToPath(new URL('../../', import.meta.url));
const maxLockAge = 10 * 60_000;
const sprite = /^sprite-[\w-]+\.jpg$/;

export function thumbsKey(cfg: ProjectConfig) {
    const entries = Object.entries(cfg.query || {}).filter(([, value]) => value !== '').sort(([a], [b]) => a.localeCompare(b));
    return sha([entries, Math.round(Number(cfg.speed ?? 1) * 1e4) / 1e4]);   // 60 / (60 / 1.03) is not exactly 1.03
}

export function thumbsDir(cfg: ProjectConfig) {
    return path.resolve(cfg.dir, '.video-kit', 'review-thumbs', thumbsKey(cfg));
}

export function readThumbs(cfg: ProjectConfig) {
    const dir = thumbsDir(cfg);
    const index = readJson<ThumbIndex>(path.join(dir, 'index.json'));
    if (index?.version !== 1 || !Array.isArray(index.sheets) || !index.sheets.length || !Array.isArray(index.cell) ||
        !index.sheets.every((name: string) => sprite.test(name) && fs.existsSync(path.join(dir, name)))) return null;
    return { ...index, stale: index.fingerprint !== reviewFingerprint(cfg, null) };
}

// Install a nonempty directory with rename, which cannot replace another nonempty directory.
// The unique filename lets two processes reclaim the same dead owner without unlinking a new one.
function lockOwner(dir: string) {
    try {
        return fs.readdirSync(dir)[0];
    } catch (e) {
        if (errorCode(e) !== 'ENOENT') throw e;
    }
}

function liveOwner(dir: string, owner: string | undefined) {
    if (!owner) return false;
    const stat = fs.statSync(path.join(dir, owner), { throwIfNoEntry: false });
    if (!stat || Date.now() - stat.mtimeMs > maxLockAge) return false;
    const pid = Number(owner.split('-')[0]);
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return errorCode(e) === 'EPERM';
    }
}

function removeOwner(dir: string, owner: string) {
    fs.rmSync(path.join(dir, owner), { force: true });
    try {
        fs.rmdirSync(dir);
    } catch (e) {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(errorCode(e))) throw e;
    }
}

export function claimThumbs(cfg: ProjectConfig, reservation?: string) {
    const cache = thumbsDir(cfg);
    const dir = path.join(cache, 'build.lock');
    const owner = process.pid + '-' + randomUUID() + '.lock';
    const file = path.join(dir, owner);
    if (reservation) {
        // Hand the reservation to the detached child without a gap between the two PIDs.
        try {
            fs.renameSync(path.join(dir, reservation), file);
        } catch (e) {
            if (errorCode(e) === 'ENOENT') return null;
            throw e;
        }
    } else {
        fs.mkdirSync(cache, { recursive: true });
        const tmp = fs.mkdtempSync(path.join(cache, '.claim-'));
        try {
            fs.writeFileSync(path.join(tmp, owner), '');
            for (;;) {
                try {
                    fs.renameSync(tmp, dir);
                    break;
                } catch (e) {
                    if (!['EEXIST', 'ENOTEMPTY'].includes(errorCode(e))) throw e;
                    const previous = lockOwner(dir);
                    if (liveOwner(dir, previous)) return null;
                    if (previous) removeOwner(dir, previous);
                }
            }
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    }
    return { token: owner, owned: () => fs.existsSync(file), release: () => removeOwner(dir, owner) };
}

export function thumbsStatus(cfg: ProjectConfig) {
    const cached = readThumbs(cfg);
    const dir = path.join(thumbsDir(cfg), 'build.lock');
    const building = liveOwner(dir, lockOwner(dir));
    const { stale = false, ...index } = cached || {};
    return {
        schema: 1, status: building ? 'building' : cached ? 'ready' : 'none', stale,
        index: cached ? { ...index, urls: cached.sheets.map(name => `/.video-kit/review-thumbs/${thumbsKey(cfg)}/${name}`) } : null,
    };
}

export function startThumbs(cfg: ProjectConfig, { kit }: { kit: string }) {
    const lock = claimThumbs(cfg);
    if (lock) {
        try {
            // CLI flags are strings. Preserve typed project defaults (including an absent speed)
            // so the detached build uses the requesting cut's exact key and reviewFingerprint.
            const job = JSON.stringify({ token: lock.token, query: cfg.query, speed: cfg.speed });
            const child = spawn(process.execPath, [path.join(kit, 'scripts/vk.mjs'), 'thumbs', '--project', cfg.dir,
                '--query', new URLSearchParams(cfg.query).toString(), '--speed', String(cfg.speed ?? 1)], {
                detached: true, stdio: 'ignore', env: { ...process.env, VK_THUMBS_JOB: job },
            });
            child.once('error', lock.release);
            child.once('exit', lock.release);
            child.unref();
        } catch (e) {
            lock.release();
            throw e;
        }
    }
    return { ...thumbsStatus(cfg), status: 'building' };
}

function isSameOrigin(req: IncomingMessage) {
    if (!req.headers.origin) return true;
    try {
        return new URL(req.headers.origin).host === req.headers.host;
    } catch {
        return false;
    }
}

export function thumbsMiddleware(root: string) {
    return (req: IncomingMessage, res: ServerResponse) => {
        const send = (status: number, data: unknown) => {
            res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            res.end(JSON.stringify(data));
        };
        try {
            if (req.method !== 'GET' && req.method !== 'POST') return send(405, { error: 'GET or POST' });
            if (req.method === 'POST' && !isSameOrigin(req)) return send(403, { error: msg('api.origin') });
            const params = new URL(req.url || '/', 'http://localhost').searchParams;
            const cfg = loadConfig({ project: root, query: params.get('page'), ...(params.has('speed') && { speed: params.get('speed') }) });
            const speed = Number(cfg.speed ?? 1);
            if (!Number.isFinite(speed) || speed <= 0) throw new Error('speed must be a positive number');
            send(200, req.method === 'GET' ? thumbsStatus(cfg) : startThumbs(cfg, { kit }));
        } catch (e) {
            send(400, { error: errorMessage(e) });
        }
    };
}

export function thumbsFileGuard() {
    return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        const pathname = (req.url || '').split('?', 1)[0];
        if (['GET', 'HEAD'].includes(req.method || '') && /^\/[a-fA-F0-9]{16}\/sprite-[\w-]+\.jpg$/.test(pathname)) return next();
        res.writeHead(404).end();
    };
}

interface ThumbIndex {
    version: number;
    fingerprint: string;
    generatedAt: string;
    cell: number[];
    sheets: string[];
    cols: number;
    perSheet: number;
    count: number;
    every: number;
    duration: number;
}
