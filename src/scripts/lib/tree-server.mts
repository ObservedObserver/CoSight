import { errorMessage } from './errors.mjs';
import type { ViteDevServer, Plugin, Connect } from 'vite';
import type { ServerResponse } from 'node:http';
import type { ProjectConfig } from '../../types/project.js';
import { msg } from './i18n.mjs';
/**
 * Serving a version tree (lib/trees.mjs) as a film page.
 *
 * The review page drives a film through window.__director of an iframe, so the other version has to be on the same
 * origin as the review page. The project's dev server therefore answers /__vk/tree/<id>/… itself: for each tree it
 * starts a child Vite server in middleware mode, in the same process, from the project's own vite.config with three
 * things replaced (root = the tree, base = that prefix, its own dependency cache), and hands the request to it. The
 * film page contract is unchanged, only the address has a prefix.
 *
 *   treeHost(server)            → { middleware, close }      used by the kit's Vite plugin
 *   serveTree(cfg, id)          → { url, close }             used by the CLI: the dev server's route when it is up,
 *                                                            a private server on a free port otherwise
 *
 * Children start lazily, at most MAX at once (the least recently used one is closed), and close after IDLE without a
 * request. They never watch files: a checkpoint does not change.
 *
 * Root-absolute asset addresses ('/img/desk.jpg' in a shot) do not get the prefix, so they reach the main server.
 * When such a request comes from a tree's page (Referer) and that tree's public/ has the file, it is answered from
 * the tree, so a round that replaced a picture shows its own picture.
 */
import fs from 'node:fs';
import { PROJECT_HEADER, projectId } from './project-id.mjs';
import net from 'node:net';
import path from 'node:path';
import { viteOf } from './project-vite.mjs';
import { TREE_ID, checkpointDir, readCheckpoint } from './trees.mjs';

export const TREE_PREFIX = '/__vk/tree/';
const MAX = 3;
const IDLE = 10 * 60_000;
const CONFIGS = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs'];

const configOf = (root: string) => CONFIGS.map((n) => path.join(root, n)).find((f) => fs.existsSync(f)) || null;
/**
 * Can this project's trees be served? Only with a vite.config file: the child server is built from it. A server that
 * got its plugins inline (the kit's own tests do) cannot be rebuilt for another root.
 */
export const treesServable = (root: string) => !!configOf(root);

const within = (p: string, base: string) => p === base || p.startsWith(base + '/');
const posix = (p: string) => p.split(path.sep).join('/');
const real = (p: string) => { try { return fs.realpathSync(p); } catch { return p; } };

/**
 * A relative import that leaves the project (a model shared with another project, a common folder beside it) must
 * mean, from a tree, the file it means from the project. The tree sits a few folders deeper, so the path as written
 * points somewhere else, and the module that imports it would not compile. Files outside the project are not part
 * of a checkpoint: a tree reads them as they are now.
 */
function outsideImports(root: string, dir: string): Plugin {
    const trees = [...new Set([dir, real(dir)].map(posix))];
    const project = posix(root);
    return {
        name: 'vk-tree-outside-imports',
        enforce: 'pre',
        async resolveId(source: string, importer, options) {
            if (!importer || !/^\.\.?\//.test(source)) return null;
            const from = posix(importer.split('?')[0]);
            const tree = trees.find((t) => within(from, t));
            if (!tree) return null;
            const cut = source.search(/[?#]/);
            const file = cut < 0 ? source : source.slice(0, cut);
            if (within(path.posix.resolve(path.posix.dirname(from), file), tree)) return null;
            const target = path.posix.resolve(path.posix.dirname(project + from.slice(tree.length)), file);
            return this.resolve(target + (cut < 0 ? '' : source.slice(cut)), importer, { ...options, skipSelf: true });
        },
    };
}

/** A Vite server for the tree at `dir`, configured as the project at `root` is. */
export async function createTreeServer({ root, dir, base = '/', port = null, httpServer = null }: { root: string; dir: string; base?: string; port?: number | null; httpServer?: ViteDevServer['httpServer'] }) {
    const configFile = configOf(root);
    if (!configFile) throw new Error(msg('tree.config'));
    const vite = await viteOf(root);
    const cache = path.join(root, '.video-kit', 'vite-cache', path.basename(dir) + (port ? '-cli' : ''));
    fs.mkdirSync(cache, { recursive: true });
    fs.utimesSync(cache, new Date(), new Date());   // in use now: pruneTreeCaches leaves it
    return vite.createServer({
        configFile,
        root: dir,
        base,
        // A dependency cache per tree and per kind of server: two servers optimising into one folder invalidate each
        // other's files ("Outdated Optimize Dep"), and the cache all projects' own servers share is left alone. The
        // node_modules in the path keeps the React plugin from transforming the bundled dependencies as project code.
        cacheDir: path.join(cache, 'node_modules', '.vite'),
        appType: 'spa',
        clearScreen: false,
        logLevel: 'error',
        plugins: [outsideImports(root, dir)],
        server: {
            // In middleware mode Vite's client would look for its socket on a port of its own (24678, shared by every
            // such server on the machine). Hanging the child's socket on the parent's HTTP server, under the child's
            // base, keeps the page quiet; nothing is ever sent over it, since a tree is not watched.
            ...(port ? { port, host: '127.0.0.1', strictPort: true, open: false, hmr: false } : { middlewareMode: true, hmr: httpServer ? { server: httpServer } : false }),
            watch: null,
            fs: { allow: [dir] },
        },
    });
}

export function treeHost(server: ViteDevServer) {
    const root = server.config.root;
    type Child = { ready: Promise<ViteDevServer>; used: number; timer?: NodeJS.Timeout };
    const children = new Map<string, Child>();   // id → { ready: Promise<ViteDevServer>, used, timer }
    const closeChild = (id: string) => {
        const c = children.get(id);
        if (!c) return;
        children.delete(id);
        clearTimeout(c.timer);
        c.ready.then((s) => s.close()).catch(() => {});
    };
    const touch = (id: string, c: Child) => {
        c.used = Date.now();
        clearTimeout(c.timer);
        c.timer = setTimeout(() => closeChild(id), IDLE);
        c.timer.unref?.();
    };
    const childFor = (id: string) => {
        let c = children.get(id);
        if (!c) {
            if (!treesServable(root) || !readCheckpoint(root, id)) return null;
            if (children.size >= MAX) closeChild([...children].sort((a, b) => a[1].used - b[1].used)[0][0]);
            c = { ready: createTreeServer({ root, dir: checkpointDir(root, id), base: TREE_PREFIX + id + '/', httpServer: server.httpServer }), used: 0, timer: undefined };
            c.ready.catch(() => children.delete(id));
            children.set(id, c);
        }
        touch(id, c);
        return c;
    };
    const fail = (res: ServerResponse, status: number, message: string) => {
        res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        res.end(message);
    };
    const hand = async (id: string, req: Connect.IncomingMessage, res: ServerResponse) => {
        const c = childFor(id);
        if (!c) return fail(res, 404, msg('tree.version') + id);
        try {
            // Whatever the tree's server does not answer ends here. Handing it on would let the project's own server
            // answer with today's version of the same path: a page mixed from two versions (and two copies of React),
            // which never becomes ready. A module the tree could not compile comes this way too: in middleware mode
            // Vite reports the error and then passes the request on.
            (await c.ready).middlewares(req, res, (err?: Error) => {
                if (res.headersSent) return;
                fail(res, err ? 500 : 404, err ? msg('tree.file') + (err?.message || err) : msg('tree.noFile', String(req.originalUrl || req.url).split('?')[0]));
            });
        } catch (e) {
            fail(res, 500, msg('tree.start') + (errorMessage(e)));
        }
    };
    const middleware = (req: Connect.IncomingMessage, res: ServerResponse, next: Connect.NextFunction) => {
        const url = req.url || '';
        if (url.startsWith(TREE_PREFIX)) {
            const rest = url.slice(TREE_PREFIX.length);
            const id = rest.split(/[/?#]/, 1)[0];
            if (!TREE_ID.test(id)) return fail(res, 404, msg('tree.missing'));
            if (rest === id) { res.writeHead(302, { location: TREE_PREFIX + id + '/' }); return res.end(); }
            return hand(id, req, res);
        }
        if (url === '/__vk/trees') {
            res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            return res.end(JSON.stringify({ schema: 1, prefix: treesServable(root) ? TREE_PREFIX : null, max: MAX, open: [...children.keys()] }));
        }
        // a root-absolute asset asked for by a tree's page: that tree's own public/ file, when it has one
        const referer = req.headers.referer;
        if (referer && ['GET', 'HEAD'].includes(req.method || '') && !url.startsWith('/@') && !url.startsWith('/__vk/') && !url.startsWith('/src/') && !url.startsWith('/node_modules/')) {
            let from, pathname;
            try { from = new URL(referer).pathname; pathname = decodeURIComponent(new URL(url, 'http://localhost').pathname); } catch { return next(); }
            if (from.startsWith(TREE_PREFIX) && pathname !== '/' && !pathname.includes('\0')) {
                const id = from.slice(TREE_PREFIX.length).split('/', 1)[0];
                if (TREE_ID.test(id)) {
                    const pub = path.join(checkpointDir(root, id), 'public');
                    const file = path.join(pub, pathname);
                    if (file.startsWith(pub + path.sep) && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
                        req.url = TREE_PREFIX + id + url;   // the child serves its own public dir under its base
                        return hand(id, req, res);
                    }
                }
            }
        }
        next();
    };
    const close = () => { for (const id of [...children.keys()]) closeChild(id); };
    server.httpServer?.once('close', close);
    return { middleware, close };
}

const isFree = (port: number) => new Promise((res) => {
    const s = net.createServer();
    s.once('error', () => res(false));
    s.listen({ port, host: '127.0.0.1', exclusive: true }, () => s.close(() => res(true)));
});

/** The page in `dir`, configured as the project at `root` is, on a free port of its own for the length of one command. */
export async function servePrivately(root: string, dir: string) {
    let port = 0;
    for (let k = 0; k < 60 && !port; k++) {
        const p = 9100 + Math.floor(Math.random() * 800);
        if (await isFree(p)) port = p;
    }
    if (!port) throw new Error('serveTree: no free port');
    const server = await createTreeServer({ root, dir, port });
    await server.listen();
    return { url: `http://127.0.0.1:${port}`, close: () => server.close() };
}

/**
 * Where to load a tree from: the dev server's own route when it is running with this kit, else a private server.
 * Returns { url, close, via }: `url` replaces cfg.url for openPage / pageUrl.
 */
export async function serveTree(cfg: ProjectConfig, id: string) {
    if (!readCheckpoint(cfg.dir, id)) throw new Error(msg('tree.version') + id);
    const origin = cfg.url.replace(/\/$/, '');
    try {
        const r = await fetch(origin + '/__vk/trees', { signal: AbortSignal.timeout(2000) });
        if (r.ok && r.headers.get(PROJECT_HEADER) === projectId(cfg.dir) && /json/.test(r.headers.get('content-type') || '') && (await r.json()).prefix === TREE_PREFIX) {
            return { url: origin + TREE_PREFIX + id, via: 'dev server', close: async () => {} };
        }
    } catch {}
    const { url, close } = await servePrivately(cfg.dir, checkpointDir(cfg.dir, id));
    return { url, via: 'private server', close };
}
