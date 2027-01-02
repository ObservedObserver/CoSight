import { errorBody, errorMessage, errorStatus, errorCode } from './scripts/lib/errors.mjs';
import type { ReviewRound } from './types/review.js';
import type { Plugin } from 'vite';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { msg, withReviewLanguage, UI_FILES } from './scripts/lib/i18n.mjs';
/**
 * Vite plugin of the video kit: lets the review page (vk review) save its notes into the project, where the agent
 * reads them with `vk notes`. Add it to a project's vite.config:
 *
 *   import videoKit from 'cosight/vite';
 *   plugins: [react(), videoKit()],
 *
 * GET  /__vk/notes   → every note, as JSON
 * GET  /__vk/round?page=…&round=N → playback resources without notes for a blind review
 * GET  /__vk/font/…  → the review page's Latin UI fonts, from the project's own @fontsource packages
 * POST /__vk/notes   { page, notes: [{ t, text, audio? }] } with action append/delete/new, scoped to the selected round
 *                    { page, round, action: 'update', id, note, seen } → the reviewer changes one of their own notes
 *                    Both answer { changed, notes }: the notes as they were stored
 * GET  /__vk/takes?page=…            → the cut's voice takes (recorded on the review page), with display waveforms
 * POST /__vk/takes?page=…            audio/wav body + x-vk-take header (URI-encoded JSON) → saves a take
 * POST /__vk/takes/update            { page, id, status?, note? } → the user's keep / delete / restore
 * GET  /.video-kit/voice-takes/<cut>/<take>.wav → the take itself (range requests via Vite)
 * GET  /__vk/diff?page=…&round=N     → what changed since round N−1 (POST starts the computation in the background)
 * GET  /__vk/cut                      → film.json resolved to film frames, for a project made of footage
 * GET  /__vk/update                  → is there a newer CoSight, and how far an update is (lib/update-server.mjs)
 * POST /__vk/update { action }       → start | later | skip | seen; only from this machine, and it takes no version or command
 * GET  /__vk/tree/<id>/…             → another version of the film (a checkpoint), served by a child server (lib/tree-server.mjs)
 * Notes live in separate files per cut, round and reviewer; takes in .video-kit/voice-takes (scripts/lib/voice-takes.mjs).
 * Dev server only; the built site is untouched.
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PROJECT_HEADER, projectId } from './scripts/lib/project-id.mjs';
import { readNotes, applyNotes, withReviewLock } from './scripts/lib/review-notes.mjs';

import { legacyReviewMedia, rounds, startRound } from './scripts/lib/review-rounds.mjs';
import { notesWithStatus } from './scripts/lib/review-status.mjs';
import { loadConfig, deps } from './scripts/lib/core.mjs';
import { KIT_DIR, kitPackage, locate } from './scripts/lib/env.mjs';
import { mixProfiles, mixResponse, restoreComparison } from './scripts/lib/mix-editor.mjs';
import { readTakes, saveTake, updateTake, takeFile } from './scripts/lib/voice-takes.mjs';
import { waveform } from './scripts/lib/review-data.mjs';
import { stemsResponse } from './scripts/lib/review-stems.mjs';
import { thumbsMiddleware, thumbsFileGuard } from './scripts/lib/review-thumbs.mjs';
import { readCut } from './scripts/lib/cut-store.mjs';
import { resolveCut } from './templates/vk-cut.mjs';
import { TREE_PREFIX, treeHost, treesServable } from './scripts/lib/tree-server.mjs';
import { checkpointOf, createCheckpoint } from './scripts/lib/trees.mjs';
import { diffStatus, startDiff } from './scripts/lib/diff-job.mjs';
import { updateMiddleware } from './scripts/lib/update-server.mjs';

const TEMPLATES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'templates');
const HOSTED_UI = new Map<string, readonly [string, string]>();
for (const file of UI_FILES) {
    const type = file.endsWith('.html') ? 'text/html' : file.endsWith('.css') ? 'text/css' : 'text/javascript';
    const asset = [file, type + '; charset=utf-8'] as const;
    HOSTED_UI.set('/' + file, asset);
    HOSTED_UI.set('/__vk/' + (file === 'vk-review.html' ? 'review' : file), asset);
}

function jsonResponder(res: ServerResponse) {
    return (status: number, data: unknown) => {
        res.statusCode = status;
        res.setHeader('content-type', 'application/json');
        res.setHeader('cache-control', 'no-store');
        res.end(JSON.stringify(data));
    };
}

function roundCheckpoint(root: string, cp: ReturnType<typeof checkpointOf>) {
    return cp && treesServable(root) ? { id: cp.id, url: TREE_PREFIX + cp.id + '/',
        audioUrl: cp.ref.audio?.file ? '/.video-kit/checkpoints/' + cp.ref.audio.file.split('/').map(encodeURIComponent).join('/') : null } : undefined;
}

// Resolve once when opening a round, never while polling comments. The current film is live.
// Without a servable tree, historical notes are shown over the live picture with no soundtrack.
function roundPlayback(root: string, page: string, history: ReviewRound[], selected: number) {
    const current = history.at(-1)?.id ?? 0;
    const row = history.find(r => r.id === selected);
    const cp = checkpointOf(root, page, selected);
    const checkpoint = roundCheckpoint(root, cp);
    let media = row?.media;
    if (row && !media && (cp || selected === current)) {
        const next = history.find(r => r.id > selected);
        media = legacyReviewMedia(root, page, row, next, cp?.ref);
    }
    if (selected !== current) media = checkpoint ? { ...media, audio: checkpoint.audioUrl, details: media?.details ?? null } : undefined;
    // Older versions of the kit deleted all but the ten latest details files.
    if (media?.details && !fs.existsSync(path.join(root, media.details))) media = { ...media, details: null };
    return { current, selected, checkpoint, media };
}

// The film page's own modules, read by convention for the review timeline (templates/vk-review-probe.js). A virtual
// module, so Vite resolves its imports to the same module instances the film is running.
const PROBE_ID = 'virtual:vk-review-probe';
const PROBE_FILE = path.join(TEMPLATES_DIR, 'vk-review-probe.js');

// Local installations made before the npm release may still link the kit as video-kit.
const KIT_NAMES = [kitPackage().name || 'cosight', 'video-kit'];
/** Does the project have the kit as a package (node_modules/<name>, real or linked) rather than only a path to this file? */
function usesKitPackage(root: string) {
    for (let dir = root; ; dir = path.dirname(dir)) {
        if (KIT_NAMES.some(name => fs.existsSync(path.join(dir, 'node_modules', name, 'package.json')))) return true;
        if (path.dirname(dir) === dir) return false;
    }
}

/** The probe with the project's layout written into its import.meta.glob calls (they only take literals). */
function probeSource(root: string) {
    const source = fs.readFileSync(PROBE_FILE, 'utf8');
    let layout;
    try { layout = loadConfig({ project: root }).layout; } catch { return source; }
    const abs = (p: unknown) => '/' + String(p).replace(/^\.?\//, '');
    const lit = (v: unknown) => JSON.stringify(Array.isArray(v) ? v.map(abs) : abs(v));
    const lines = {
        layout: `const LAYOUT = ${JSON.stringify({ film: abs(layout.film), chapters: abs(layout.chapters), voice: abs(layout.voice), lang: abs(layout.lang) })};`,
        core: `const core = import.meta.glob(${lit([layout.film, layout.chapters, layout.voice, layout.lang])});`,
        scenes: `const scenes = import.meta.glob(${lit(layout.scenes)});`,
        subs: `const subtitles = import.meta.glob(${lit(layout.subs)});`,
    };
    return source.replace(/^.*\/\/ vk:(layout|core|scenes|subs)$/gm, (_line, key) => `${lines[key as keyof typeof lines]}   // vk:${key}`);
}

const FONT_FILE = /^\/(inter-tight|jetbrains-mono)-latin-[1-9]00-normal\.woff2$/;

function jsonError(status: number, message: string) {
    return Object.assign(new Error(message), { status });
}

function isSameOrigin(req: IncomingMessage) {
    if (!req.headers.origin) return true;
    try {
        return new URL(req.headers.origin).host === req.headers.host;
    } catch {
        return false;
    }
}

/**
 * Names this server answers to: this machine, an IP address, and what the project's Vite config allows. Vite has the
 * same rule, but plugin routes run before it. Without it a web page whose domain is pointed at 127.0.0.1 could read and
 * change the notes, because to the browser it would be the same origin.
 */
function knownHost(host: string | undefined, { host: own, allowedHosts }: { host?: string | boolean; allowedHosts?: string[] | true }) {
    if (!host || allowedHosts === true) return true;
    let name;
    try { name = new URL('http://' + host).hostname.replace(/^\[|\]$/g, ''); } catch { return false; }
    return net.isIP(name) > 0 || name === 'localhost' || name.endsWith('.localhost') || name === own
        || (allowedHosts ?? []).some(a => a === name || (a.startsWith('.') && (name === a.slice(1) || name.endsWith(a))));
}

async function mixMiddleware(root: string, req: IncomingMessage, res: ServerResponse) {
    const send = jsonResponder(res);
    try {
        const params = new URL(req.url || '/', 'http://localhost').searchParams;
        const cfg = loadConfig({ project: root });
        const profile = mixProfiles(cfg).find((p) => p.id === params.get('id'));
        if (!profile) throw jsonError(404, msg('api.mix'));
        if (req.method === 'GET') return send(200, await mixResponse(profile));
        if (req.method !== 'POST') throw jsonError(405, 'GET or POST');
        if (!isSameOrigin(req)) throw jsonError(403, msg('api.origin'));
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw jsonError(415, msg('api.settings'));
        let body = '';
        for await (const chunk of req) {
            body += chunk;
            if (body.length > 4096) throw jsonError(413, msg('api.size'));
        }
        let edits;
        try { edits = JSON.parse(body); } catch { throw jsonError(400, msg('api.format')); }
        if (!edits || typeof edits !== 'object' || Array.isArray(edits)) throw jsonError(400, msg('api.format'));
        send(200, await mixResponse(profile, edits, params.get('preview') !== '1'));
    } catch (error) {
        send(errorStatus(error, 400), { error: errorMessage(error) });
    }
}

const MAX_TAKE_BYTES = 400 * 1024 * 1024;   // about 23 minutes of 48 kHz 24-bit mono

async function takesMiddleware(root: string, req: IncomingMessage, res: ServerResponse) {
    const send = jsonResponder(res);
    try {
        const url = new URL(req.url || '/', 'http://localhost');
        const page = url.searchParams.get('page');
        if (req.method === 'GET') {
            if (page == null) throw jsonError(400, msg('api.page'));
            const index = readTakes(root, page);
            let ffmpeg = 'ffmpeg';
            try { ffmpeg = deps(root).ffmpeg; } catch {}
            const cache = path.join(root, '.video-kit', 'review-waveforms');
            const takes = [];
            for (const take of index.takes) {
                const row = { ...take, url: '/' + take.file.split('/').map(encodeURIComponent).join('/') };
                if (take.status !== 'discarded') {
                    try { row.wave = await waveform(takeFile(root, take), ffmpeg, cache); } catch { row.missingWave = true; }
                }
                takes.push(row);
            }
            return send(200, { schema: 1, page, takes });
        }
        if (req.method !== 'POST') throw jsonError(405, 'GET or POST');
        if (!isSameOrigin(req)) throw jsonError(403, msg('api.origin'));
        if (url.pathname === '/update') {
            if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw jsonError(415, msg('api.json'));
            let body = '';
            for await (const chunk of req) { body += chunk; if (body.length > 8192) throw jsonError(413, msg('api.large')); }
            const p = JSON.parse(body);
            if (typeof p.page !== 'string' || typeof p.id !== 'string') throw jsonError(400, msg('api.id'));
            return send(200, await withReviewLock(root, () => updateTake(root, p.page, p.id, p)));
        }
        if (url.pathname !== '/' && url.pathname !== '') throw jsonError(404, 'unknown');
        if (page == null) throw jsonError(400, msg('api.page'));
        if (!/^audio\/(wav|x-wav|wave)(?:;|$)/i.test(req.headers['content-type'] || '')) throw jsonError(415, msg('api.wav'));
        let meta;
        try { meta = JSON.parse(decodeURIComponent(String(req.headers['x-vk-take'] || ''))); } catch { throw jsonError(400, msg('api.meta')); }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
            size += chunk.length;
            if (size > MAX_TAKE_BYTES) throw jsonError(413, msg('api.long'));
            chunks.push(chunk);
        }
        const round = rounds(root, page).at(-1)?.id ?? 0;
        let script = null;
        if (typeof meta.details === 'string' && /^\/?\.video-kit\/review-data\/vk-review-data-[a-f0-9]{16}\.json$/.test(meta.details)) {
            try { script = JSON.parse(fs.readFileSync(path.join(root, meta.details.replace(/^\//, '')), 'utf8')).prompter || null; } catch {}
        }
        const take = await withReviewLock(root, () => saveTake(root, page, Buffer.concat(chunks), meta, round, script));
        send(200, { ...take, url: '/' + take.file.split('/').map(encodeURIComponent).join('/') });
    } catch (error) {
        send(errorStatus(error, 400), { error: errorMessage(error) });
    }
}

// Kit development: VK_KIT_DEV=<another checkout of the kit> makes this server run that checkout's plugin and
// templates, so review-page work can be tried on a real project without touching what other sessions are using.
const real = (dir: string) => { try { return fs.realpathSync(dir); } catch { return path.resolve(dir); } };   // /var and /private/var are one place
const DEV_KIT = process.env.VK_KIT_DEV && real(process.env.VK_KIT_DEV) !== real(path.dirname(fileURLToPath(import.meta.url)))
    ? (await import(pathToFileURL(path.join(path.resolve(process.env.VK_KIT_DEV), 'vite-plugin.mjs')).href)).default : null;

export default function videoKit(): Plugin {
    if (DEV_KIT) return DEV_KIT();
    // A child server showing a checkpoint (lib/tree-server.mjs) loads the same config, so this plugin is in it too.
    // There it only provides the timeline probe: notes, takes and mixes belong to the project, not to a frozen copy.
    let inTree = false;
    let projectRoot = process.cwd();
    return {
        name: 'cosight',
        apply: 'serve',
        configResolved(config) {
            inTree = /[\\/]\.video-kit[\\/]checkpoints[\\/]/.test(config.root);
            projectRoot = config.root;
            // the kit's runtime is served as source from wherever the kit is (an install, a linked checkout)
            const allow = config.server?.fs?.allow;
            if (usesKitPackage(config.root) && Array.isArray(allow) && !allow.includes(KIT_DIR)) allow.push(KIT_DIR);
        },
        config(user) {
            // A project that depends on the kit as a package imports its runtime (cosight/runtime, TypeScript
            // source): keep it out of the dependency pre-bundle so an installed kit and a linked checkout are served the
            // same way, and make it share the project's one copy of React. Projects that only import this plugin by
            // path get neither setting, so their configuration (and with it their render cache) is unchanged.
            const root = path.resolve(user.root || process.cwd());
            const packaged = usesKitPackage(root);
            // Vite's default node_modules/.vite is shared when multiple films link
            // the same dependencies. Starting one can invalidate another's imports (504).
            const shared = !user.cacheDir && fs.lstatSync(path.join(root, 'node_modules'), { throwIfNoEntry: false })?.isSymbolicLink();
            return { ...(packaged && { optimizeDeps: { exclude: KIT_NAMES }, resolve: { dedupe: ['react', 'react-dom'] } }),
                ...(shared && { cacheDir: path.join(root, '.video-kit', 'vite-cache', 'live', 'node_modules', '.vite') }),
                server: { watch: { ignored: ['**/.video-kit/dev-server.*', '**/.video-kit/review-*', '**/.video-kit/review-rounds/**', '**/.video-kit/review-data/**', '**/.video-kit/mix-edits/**', '**/.video-kit/mix-audio/**', '**/.video-kit/voice-takes/**', '**/.video-kit/review-thumbs/**', '**/.video-kit/review-status/**', '**/.video-kit/checkpoints/**', '**/.video-kit/snapshot/**', '**/.video-kit/vite-cache/**', '**/.video-kit/fingerprints/**', '**/.video-kit/diffs/**', '**/.video-kit/media/**', '**/.video-kit/cut/**', '**/.video-kit/edits/**', '**/.video-kit/update/**'] } } };
        },
        resolveId(id: string) {
            if (id === PROBE_ID || id.startsWith(PROBE_ID + '?')) return '\0' + id;
        },
        load(id: string) {
            if (id === '\0' + PROBE_ID || id.startsWith('\0' + PROBE_ID + '?')) return probeSource(projectRoot);
        },
        configureServer(server) {
            if (!inTree) server.middlewares.use((req: IncomingMessage, res: ServerResponse, next) => {
                if (knownHost(req.headers.host, server.config.server ?? {})) return next();
                res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
                res.end('This address is not allowed. Open the preview at localhost, or add the host to server.allowedHosts in the Vite config.');
            });
            // Where the review page finds the probe. The kit's templates are read live, so a changed probe is re-transformed.
            // (plugin middlewares run before Vite strips the base, so under a tree's prefix the route carries it)
            server.middlewares.use((server.config.base || '/').replace(/\/$/, '') + '/__vk/probe-url', (_req: IncomingMessage, res: ServerResponse) => {
                try {
                    // each version of the probe file is its own module (?v=<mtime>), so an edited probe is transformed afresh
                    const mtime = fs.statSync(PROBE_FILE).mtimeMs;
                    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
                    res.end(JSON.stringify({ url: server.config.base + '@id/__x00__' + PROBE_ID + '?v=' + Math.round(mtime) }));
                } catch (e) {
                    res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: errorMessage(e) }));
                }
            });
            // Waveforms of the voice and music stems behind the mix this link plays, found by naming convention.
            if (inTree) return;
            const id = projectId(server.config.root);
            server.middlewares.use((req: IncomingMessage, res: ServerResponse, next) => {
                res.setHeader(PROJECT_HEADER, id);
                // Guard old bookmarks and a tab that outlives a server on the same port.
                const query = new URLSearchParams((req.url || '').split('?')[1]);
                const expected = query.get('vkProject') || req.headers[PROJECT_HEADER];
                if (expected && expected !== id) {
                    res.writeHead(409, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
                    return res.end('Wrong CoSight project. Open the current link from vk review.');
                }
                withReviewLanguage(req.headers['x-vk-language'], next);
            });
            // The footage cut as the page needs it (runtime/graphics.tsx): where each clip lands, in film frames.
            server.middlewares.use('/__vk/cut', (_req: IncomingMessage, res: ServerResponse) => {
                const send = jsonResponder(res);
                try {
                    const { fps, width, height, ...doc } = readCut(server.config.root), { frames, clips, problems } = resolveCut({ fps, width, height, ...doc });
                    send(200, { fps, width, height, frames, clips, problems });
                } catch (error) { send(errorStatus(error, 500), errorBody(error)); }
            });
            // Other versions of the film, on this origin, for the review page's compare view.
            server.middlewares.use(treeHost(server).middleware);
            // What changed since the round before (lib/diff-job.mjs): GET the state, POST starts the background job.
            server.middlewares.use('/__vk/diff', (req: IncomingMessage, res: ServerResponse) => {
                const send = jsonResponder(res);
                try {
                    if (req.method !== 'GET' && req.method !== 'POST') return send(405, { error: 'GET or POST' });
                    if (req.method === 'POST' && !isSameOrigin(req)) return send(403, { error: msg('api.origin') });
                    const params = new URL(req.url || '/', 'http://localhost').searchParams;
                    const page = params.get('page') ?? '', round = Number(params.get('round'));
                    if (!Number.isInteger(round) || round < 0) throw jsonError(400, msg('api.round'));
                    const cfg = loadConfig({ project: server.config.root, query: page, ...(params.has('speed') && { speed: params.get('speed') }) });
                    if (req.method === 'POST') startDiff(cfg, page, round, { kit: path.dirname(fileURLToPath(import.meta.url)) });
                    const state = diffStatus(cfg, page, round, round > 1 ? notesWithStatus(server.config.root, page, round - 1) : []);
                    send(200, state);
                } catch (error) {
                    send(errorStatus(error, 400), { error: errorMessage(error) });
                }
            });
            server.middlewares.use('/__vk/stems', async (req: IncomingMessage, res: ServerResponse) => {
                const send = jsonResponder(res);
                try {
                    if (req.method !== 'GET') return send(405, { error: 'GET' });
                    const params = new URL(req.url || '/', 'http://localhost').searchParams;
                    const root = server.config.root;
                    const cfg = loadConfig({ project: root });
                    let audio = null;
                    const given = params.get('audio');
                    if (given) {
                        const pathname = decodeURIComponent(new URL(given, 'http://localhost').pathname);
                        audio = pathname.startsWith('/@fs/') ? pathname.slice(4) : path.join(root, pathname);
                        if (!fs.existsSync(audio)) throw jsonError(404, msg('api.audio'));
                    }
                    send(200, await stemsResponse(cfg, audio));
                } catch (error) {
                    send(errorStatus(error, 400), { error: errorMessage(error) });
                }
            });
            server.middlewares.use((req: IncomingMessage, res: ServerResponse, next) => {
                let pathname;
                try { pathname = new URL(req.url || '/', 'http://localhost').pathname; } catch { return next(); }
                const asset = HOSTED_UI.get(pathname);
                if (!asset) return next();
                if (!['GET', 'HEAD'].includes(req.method || '')) {
                    res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' }).end('GET or HEAD');
                    return;
                }
                try {
                    const content = fs.readFileSync(path.join(TEMPLATES_DIR, asset[0]));
                    res.writeHead(200, {
                        'content-type': asset[1],
                        'cache-control': 'no-store',
                        'x-vk-review': '1',
                    });
                    res.end(req.method === 'HEAD' ? undefined : content);
                } catch (e) {
                    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end(errorMessage(e));
                }
            });
            // The films load Inter Tight and JetBrains Mono from @fontsource; the review page uses the same files.
            server.middlewares.use('/__vk/font', (req: IncomingMessage, res: ServerResponse) => {
                if (!['GET', 'HEAD'].includes(req.method || '')) { res.writeHead(405).end(); return; }
                let pathname;
                try { pathname = new URL(req.url || '/', 'http://localhost').pathname; } catch { res.writeHead(400).end(); return; }
                const match = FONT_FILE.exec(pathname);
                if (!match) { res.writeHead(404).end(); return; }
                for (let dir = server.config.root; ; dir = path.dirname(dir)) {
                    const file = path.join(dir, 'node_modules', '@fontsource', match[1], 'files', pathname.slice(1));
                    if (fs.existsSync(file)) {
                        res.writeHead(200, { 'content-type': 'font/woff2', 'cache-control': 'max-age=86400' });
                        res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(file));
                        return;
                    }
                    if (path.dirname(dir) === dir) break;
                }
                // a project without these fonts: the kit's own copy
                const own = locate(`@fontsource/${match[1]}/package.json`, null);
                const file = own && path.join(path.dirname(own.file), 'files', pathname.slice(1));
                if (file && fs.existsSync(file)) {
                    res.writeHead(200, { 'content-type': 'font/woff2', 'cache-control': 'max-age=86400' });
                    res.end(req.method === 'HEAD' ? undefined : fs.readFileSync(file));
                    return;
                }
                res.writeHead(404).end();
            });
            server.middlewares.use('/.video-kit/review-data', (req: IncomingMessage, res: ServerResponse) => {
                if (!['GET', 'HEAD'].includes(req.method || '')) { res.writeHead(405).end(); return; }
                let pathname;
                try { pathname = new URL(req.url || '/', 'http://localhost').pathname; } catch { res.writeHead(400).end(); return; }
                if (!/^\/vk-review-data-[a-f0-9]{16}\.json$/.test(pathname)) { res.writeHead(404).end(); return; }
                const file = path.join(server.config.root, '.video-kit', 'review-data', pathname.slice(1));
                try {
                    const content = fs.readFileSync(file);
                    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
                    res.end(req.method === 'HEAD' ? undefined : content);
                } catch (e) {
                    res.writeHead(errorCode(e) === 'ENOENT' ? 404 : 500).end();
                }
            });
            server.middlewares.use('/.video-kit/mix-audio', async (req: IncomingMessage, res: ServerResponse, next) => {
                const urlPath = new URL(req.url || '/', 'http://localhost').pathname;
                try {
                    if (!['GET', 'HEAD'].includes(req.method || '') || !await restoreComparison(loadConfig({ project: server.config.root }), urlPath)) {
                        res.writeHead(404).end();
                        return;
                    }
                    next(); // Vite serves the WAV, including byte-range requests.
                } catch {
                    res.writeHead(503).end();
                }
            });
            server.middlewares.use('/__vk/update', updateMiddleware(server.config.root, isSameOrigin));
            // Filmstrip thumbnails for the shot lane (vk thumbs): status and start behind /__vk/thumbs, sprites as files.
            server.middlewares.use('/__vk/thumbs', thumbsMiddleware(server.config.root));
            server.middlewares.use('/.video-kit/review-thumbs', thumbsFileGuard());
            server.middlewares.use('/__vk/mix', (req: IncomingMessage, res: ServerResponse) => mixMiddleware(server.config.root, req, res));
            server.middlewares.use('/__vk/takes', (req: IncomingMessage, res: ServerResponse) => takesMiddleware(server.config.root, req, res));
            // Only take WAVs are served from voice-takes (Vite handles byte ranges); the index stays behind /__vk/takes.
            server.middlewares.use('/.video-kit/voice-takes', (req: IncomingMessage, res: ServerResponse, next) => {
                let pathname;
                try { pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname); } catch { res.writeHead(400).end(); return; }
                if (!['GET', 'HEAD'].includes(req.method || '') || !/^\/[a-f0-9]{16}\/(trash\/)?take-[\w-]+\.wav$/.test(pathname)) { res.writeHead(404).end(); return; }
                next();
            });
            const root = server.config.root;
            // Film-only links must not retrieve other reviewers' notes.
            server.middlewares.use('/__vk/round', (req: IncomingMessage, res: ServerResponse) => {
                const send = jsonResponder(res);
                if (req.method !== 'GET') return send(405, { error: 'GET' });
                try {
                    const params = new URL(req.url || '/', 'http://localhost').searchParams;
                    const page = params.get('page') ?? '';
                    const history = rounds(root, page);
                    send(200, roundPlayback(root, page, history, Number(params.get('round') ?? history.at(-1)?.id ?? 0)));
                } catch (e) { send(500, { error: errorMessage(e) }); }
            });
            server.middlewares.use('/__vk/notes', (req: IncomingMessage, res: ServerResponse) => {
                const send = jsonResponder(res);
                try {
                    const url = new URL(req.url || '/', 'http://localhost');
                    if (req.method === 'GET') {
                        if (!url.searchParams.has('page')) return send(200, readNotes(root).filter(n => !n.round));
                        const page = url.searchParams.get('page')!;
                        const history = rounds(server.config.root, page);
                        const current = history.at(-1)?.id ?? 0;
                        const selected = Number(url.searchParams.get('round') ?? current);
                        // The round before, with what the agent did about each point, for checking against the new picture.
                        const before = selected === current && current > 0 ? notesWithStatus(root, page, current - 1) : [];
                        const playback = url.searchParams.has('playback') ? roundPlayback(root, page, history, selected)
                            : { current, selected, checkpoint: roundCheckpoint(root, checkpointOf(root, page, selected)) };
                        return send(200, { schema: 2, ...playback, history, notes: notesWithStatus(root, page, selected),
                            ...(before.length && { previous: { round: current - 1, notes: before } }) });
                    }
                    if (req.method !== 'POST') return send(405, { error: 'GET or POST' });
                    if (!isSameOrigin(req)) return send(403, { error: msg('api.origin') });
                    if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(415, { error: msg('api.json') });
                    let body = '';
                    let tooLarge = false;
                    req.on('data', (d) => {
                        if (tooLarge) return;
                        body += d;
                        if (body.length > 2e6) {
                            tooLarge = true;
                            send(413, { error: msg('api.payload') });
                            req.resume();
                        }
                    });
                    req.on('end', async () => {
                        if (tooLarge) return;
                        try {
                            const payload = JSON.parse(body);
                            const reply = await withReviewLock(root, () => {
                                if (payload.action !== 'new') return applyNotes(root, payload);
                                const { page, round } = payload;
                                if (typeof page !== 'string') throw new Error('expected page');
                                const history = rounds(root, page);
                                if (round !== (history.at(-1)?.id ?? 0)) throw Object.assign(jsonError(409, msg('api.ended')), { code: 'round' });
                                const media = roundPlayback(root, page, history, round).media;
                                const next = startRound(root, page, null, true, media);
                                // freeze what the new round reviews, as `vk review` does, so the round after can be compared with it
                                try {
                                    let audio = null;
                                    const source = media ? media.audio : payload.audio;
                                    if (typeof source === 'string') {
                                        const pathname = decodeURIComponent(new URL(source, 'http://localhost').pathname);
                                        audio = pathname.startsWith('/@fs/') ? pathname.slice(4) : path.join(root, pathname);
                                    }
                                    if (loadConfig({ project: root }).checkpoints !== false) createCheckpoint(root, { page, round: next, audio });
                                } catch (e) { console.warn(msg('api.freeze') + errorMessage(e)); }
                                return { current: next };
                            });
                            send(200, reply);
                        } catch (e) {
                            send(errorStatus(e, 400), errorBody(e));
                        }
                    });
                } catch (e) {
                    send(errorStatus(e, 500), { error: errorMessage(e) });
                }
            });
        },
    };
}
