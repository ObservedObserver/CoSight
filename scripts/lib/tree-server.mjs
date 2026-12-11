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
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { TREE_ID, checkpointDir, readCheckpoint } from './trees.mjs';

export const TREE_PREFIX = '/__vk/tree/';
const MAX = 3;
const IDLE = 10 * 60_000;
const CONFIGS = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs'];

async function viteOf(root) {
    const req = createRequire(path.join(root, 'package.json'));
    return import(pathToFileURL(req.resolve('vite')).href);
}

const configOf = (root) => CONFIGS.map((n) => path.join(root, n)).find((f) => fs.existsSync(f)) || null;
/**
 * Can this project's trees be served? Only with a vite.config file: the child server is built from it. A server that
 * got its plugins inline (the kit's own tests do) cannot be rebuilt for another root.
 */
export const treesServable = (root) => !!configOf(root);
export const NOT_SERVABLE = '工程目录里没有 vite.config 文件，无法预览旧版本';

const within = (p, base) => p === base || p.startsWith(base + '/');
const posix = (p) => p.split(path.sep).join('/');
const real = (p) => { try { return fs.realpathSync(p); } catch { return p; } };

/**
 * A relative import that leaves the project (a model shared with another project, a common folder beside it) must
 * mean, from a tree, the file it means from the project. The tree sits a few folders deeper, so the path as written
 * points somewhere else, and the module that imports it would not compile. Files outside the project are not part
 * of a checkpoint: a tree reads them as they are now.
 */
function outsideImports(root, dir) {
    const trees = [...new Set([dir, real(dir)].map(posix))];
    const project = posix(root);
    return {
        name: 'vk-tree-outside-imports',
        enforce: 'pre',
        async resolveId(source, importer, options) {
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
export async function createTreeServer({ root, dir, base = '/', port = null, httpServer = null }) {
    const configFile = configOf(root);
    if (!configFile) throw new Error(NOT_SERVABLE);
    const vite = await viteOf(root);
    return vite.createServer({
        configFile,
        root: dir,
        base,
        // A dependency cache per tree and per kind of server: two servers optimising into one folder invalidate each
        // other's files ("Outdated Optimize Dep"), and the cache all projects' own servers share is left alone. The
        // node_modules in the path keeps the React plugin from transforming the bundled dependencies as project code.
        cacheDir: path.join(root, '.video-kit', 'vite-cache', path.basename(dir) + (port ? '-cli' : ''), 'node_modules', '.vite'),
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

export function treeHost(server) {
    const root = server.config.root;
    const children = new Map();   // id → { ready: Promise<ViteDevServer>, used, timer }
    const closeChild = (id) => {
        const c = children.get(id);
        if (!c) return;
        children.delete(id);
        clearTimeout(c.timer);
        c.ready.then((s) => s.close()).catch(() => {});
    };
    const touch = (id, c) => {
        c.used = Date.now();
        clearTimeout(c.timer);
        c.timer = setTimeout(() => closeChild(id), IDLE);
        c.timer.unref?.();
    };
    const childFor = (id) => {
        let c = children.get(id);
        if (!c) {
            if (!treesServable(root) || !readCheckpoint(root, id)) return null;
            if (children.size >= MAX) closeChild([...children].sort((a, b) => a[1].used - b[1].used)[0][0]);
            c = { ready: createTreeServer({ root, dir: checkpointDir(root, id), base: TREE_PREFIX + id + '/', httpServer: server.httpServer }), used: 0, timer: null };
            c.ready.catch(() => children.delete(id));
            children.set(id, c);
        }
        touch(id, c);
        return c;
    };
    const fail = (res, status, message) => {
        res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        res.end(message);
    };
    const hand = async (id, req, res, next) => {
        const c = childFor(id);
        if (!c) return fail(res, 404, '没有这个版本：' + id);
        try {
            // Whatever the tree's server does not answer ends here. Handing it on would let the project's own server
            // answer with today's version of the same path: a page mixed from two versions (and two copies of React),
            // which never becomes ready. A module the tree could not compile comes this way too: in middleware mode
            // Vite reports the error and then passes the request on.
            (await c.ready).middlewares(req, res, (err) => {
                if (res.headersSent) return;
                fail(res, err ? 500 : 404, err ? '这个版本里的文件没有处理成功：' + (err?.message || err) : '这个版本的预览里没有 ' + String(req.originalUrl || req.url).split('?')[0] + '（文件不存在，或没有编译成功，原因在预览服务的日志里）');
            });
        } catch (e) {
            fail(res, 500, '这个版本的预览没有起来：' + (e?.message || e));
        }
    };
    const middleware = (req, res, next) => {
        const url = req.url || '';
        if (url.startsWith(TREE_PREFIX)) {
            const rest = url.slice(TREE_PREFIX.length);
            const id = rest.split(/[/?#]/, 1)[0];
            if (!TREE_ID.test(id)) return fail(res, 404, '没有这个版本');
            if (rest === id) { res.writeHead(302, { location: TREE_PREFIX + id + '/' }); return res.end(); }
            return hand(id, req, res, next);
        }
        if (url === '/__vk/trees') {
            res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
            return res.end(JSON.stringify({ schema: 1, prefix: treesServable(root) ? TREE_PREFIX : null, max: MAX, open: [...children.keys()] }));
        }
        // a root-absolute asset asked for by a tree's page: that tree's own public/ file, when it has one
        const referer = req.headers.referer;
        if (referer && ['GET', 'HEAD'].includes(req.method) && !url.startsWith('/@') && !url.startsWith('/__vk/') && !url.startsWith('/src/') && !url.startsWith('/node_modules/')) {
            let from, pathname;
            try { from = new URL(referer).pathname; pathname = decodeURIComponent(new URL(url, 'http://localhost').pathname); } catch { return next(); }
            if (from.startsWith(TREE_PREFIX) && pathname !== '/' && !pathname.includes('\0')) {
                const id = from.slice(TREE_PREFIX.length).split('/', 1)[0];
                if (TREE_ID.test(id)) {
                    const pub = path.join(checkpointDir(root, id), 'public');
                    const file = path.join(pub, pathname);
                    if (file.startsWith(pub + path.sep) && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
                        req.url = TREE_PREFIX + id + url;   // the child serves its own public dir under its base
                        return hand(id, req, res, next);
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

const isFree = (port) => new Promise((res) => {
    const s = net.createServer();
    s.once('error', () => res(false));
    s.listen({ port, host: '127.0.0.1', exclusive: true }, () => s.close(() => res(true)));
});

/**
 * Where to load a tree from: the dev server's own route when it is running with this kit, else a private server.
 * Returns { url, close, via }: `url` replaces cfg.url for openPage / pageUrl.
 */
export async function serveTree(cfg, id) {
    if (!readCheckpoint(cfg.dir, id)) throw new Error('没有这个版本：' + id);
    const origin = cfg.url.replace(/\/$/, '');
    try {
        const r = await fetch(origin + '/__vk/trees', { signal: AbortSignal.timeout(2000) });
        if (r.ok && r.headers.get(PROJECT_HEADER) === projectId(cfg.dir) && /json/.test(r.headers.get('content-type') || '') && (await r.json()).prefix === TREE_PREFIX) {
            return { url: origin + TREE_PREFIX + id, via: 'dev server', close: async () => {} };
        }
    } catch {}
    let port = 0;
    for (let k = 0; k < 60 && !port; k++) {
        const p = 9100 + Math.floor(Math.random() * 800);
        if (await isFree(p)) port = p;
    }
    if (!port) throw new Error('serveTree: no free port');
    const server = await createTreeServer({ root: cfg.dir, dir: checkpointDir(cfg.dir, id), port });
    await server.listen();
    return { url: `http://127.0.0.1:${port}`, via: 'private server', close: () => server.close() };
}
