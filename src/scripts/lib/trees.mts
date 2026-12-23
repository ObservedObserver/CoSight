import type { Checkpoint } from '../../types/comparison.js';
/**
 * Version trees: frozen copies of a project that the review page can show beside the live one (docs/design-notes.md).
 *
 * A checkpoint is the project as it was when a review round opened: an APFS clone (instant, no extra disk) of the
 * project folder minus out/, node_modules and the kit's own state, kept in
 *
 *   <project>/.video-kit/checkpoints/<id>/        the tree (src/, public/, index.html, …)
 *   <project>/.video-kit/checkpoints/<id>.json    { id, at, cloned, files, refs: [{ page, round, at, audio? }] }
 *   <project>/.video-kit/checkpoints/media/…      the mix each round's link played, so a later re-mix under the same
 *                                                 name does not change what an old round sounds like
 *
 * The id is a hash of the tree's content: two rounds of an unchanged project share one checkpoint.
 * A checkpoint is never edited and never watched. It is served under /__vk/tree/<id>/ by the project's dev server
 * (lib/tree-server.mjs), or by a private server when the dev server is not running (serveTree below).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { cloneCopy, readJson, writeJsonAtomic } from './core.mjs';

/** Never part of a tree: build output, caches, the kit's own state. */
export const TREE_SKIP = new Set(['out', 'node_modules', '.video-kit', '.git', 'dist', '.vite', '.vite-cache', '.DS_Store']);
/**
 * Files up to this size are hashed by content, larger ones (long footage) by size and modification time: a project's
 * pictures and sound are well under it, and hashing 250 MB of them takes about half a second per `vk review`.
 */
const HASH_WHOLE = 64 * 1024 * 1024;
export const TREE_ID = /^cp-[a-f0-9]{12}$/;

export const checkpointsDir = (root: string) => path.join(root, '.video-kit', 'checkpoints');
export const checkpointDir = (root: string, id: string) => path.join(checkpointsDir(root), id);
const metaFile = (root: string, id: string) => path.join(checkpointsDir(root), id + '.json');

function hashFile(file: string) {
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(file, 'r');
    try {
        const chunk = Buffer.alloc(4 * 1024 * 1024);
        for (let n; (n = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0; ) hash.update(n === chunk.length ? chunk : chunk.subarray(0, n));
    } finally { fs.closeSync(fd); }
    return hash.digest('hex');
}

/** Every file of a tree, relative path → content key, in sorted order. Symlinks are recorded by their target. */
export function treeFiles(dir: string) {
    const out = new Map<string, string>();
    const visit = (abs: string, rel: string) => {
        for (const name of fs.readdirSync(abs).sort()) {
            if (!rel && TREE_SKIP.has(name)) continue;
            if (name === '.DS_Store') continue;
            const p = path.join(abs, name);
            const r = rel ? rel + '/' + name : name;
            const st = fs.lstatSync(p);
            if (st.isSymbolicLink()) out.set(r, 'link:' + fs.readlinkSync(p));
            else if (st.isDirectory()) visit(p, r);
            else if (st.isFile()) {
                out.set(r, st.size <= HASH_WHOLE ? hashFile(p).slice(0, 24) : `big:${st.size}:${Math.round(st.mtimeMs)}`);
            }
        }
    };
    visit(dir, '');
    return out;
}

export function treeId(files: Map<string, string>) {
    const h = crypto.createHash('sha256');
    for (const [rel, key] of files) h.update(rel + '\0' + key + '\n');
    return 'cp-' + h.digest('hex').slice(0, 12);
}

/** Relative paths that differ between two trees: { changed, added (only in b), removed (only in a) }. */
export function compareTrees(a: Map<string, string>, b: Map<string, string>) {
    const changed = [], added = [], removed = [];
    for (const [rel, key] of b) {
        if (!a.has(rel)) added.push(rel);
        else if (a.get(rel) !== key) changed.push(rel);
    }
    for (const rel of a.keys()) if (!b.has(rel)) removed.push(rel);
    return { changed, added, removed };
}

function clone(src: string, dst: string) {
    const r = cloneCopy(src, dst);
    if (!r.ok) throw new Error(`checkpoint: copying ${path.basename(src)} failed: ${r.error}`);
    return r.cloned;
}

/** Keep the mix a round played. Returns { src (as the project names it), file (under checkpoints/) } or null. */
function keepAudio(root: string, audio: string | null) {
    if (!audio || !fs.existsSync(audio)) return null;
    // the whole file: a re-mix under the same name is often the same length and differs only somewhere in the middle
    const key = hashFile(audio).slice(0, 12);
    const name = key + '-' + path.basename(audio).replace(/[^\w.-]/g, '_');
    const file = path.join(checkpointsDir(root), 'media', name);
    if (!fs.existsSync(file)) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const tmp = file + '.tmp-' + process.pid;
        clone(audio, tmp);
        fs.renameSync(tmp, file);
    }
    const rel = path.relative(root, audio);
    return { src: rel.startsWith('..') ? audio : rel.split(path.sep).join('/'), file: 'media/' + name };
}

export function readCheckpoint(root: string, id: string): Checkpoint | null {
    if (!TREE_ID.test(String(id))) return null;
    const meta = readJson<Checkpoint>(metaFile(root, id));
    return meta && fs.existsSync(checkpointDir(root, id)) ? meta : null;
}

export function listCheckpoints(root: string) {
    const dir = checkpointsDir(root);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((n) => n.endsWith('.json') && TREE_ID.test(n.slice(0, -5)))
        .map((n) => readCheckpoint(root, n.slice(0, -5))).filter(x => x != null)
        .sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/** The checkpoint a round of a cut was reviewed from, with that round's reference (audio), or null. */
export function checkpointOf(root: string, page: string, round: number) {
    let hit = null;
    for (const cp of listCheckpoints(root)) {
        const ref = cp.refs?.find((r) => r.page === page && r.round === round);
        if (ref) hit = { ...cp, ref };   // the latest one written for that round wins
    }
    return hit;
}

/**
 * Freeze the project as it is now. `ref` says which round of which cut this is for ({ page, round, audio }): a round
 * has one checkpoint, the first one taken for it. With no ref it is just a named point to return to ({ reason }).
 * Returns { id, dir, created, meta }.
 */
export function createCheckpoint(root: string, { page = null, round = null, audio = null, reason = null }: { page?: string | null; round?: number | null; audio?: string | null; reason?: string | null } = {}): { id: string; dir: string; created: boolean; meta: Checkpoint } {
    if (page !== null && round !== null) {
        const have = checkpointOf(root, page, round);
        if (have) return { id: have.id, dir: checkpointDir(root, have.id), created: false, meta: have };
    }
    const files = treeFiles(root);
    const id = treeId(files);
    const dir = checkpointDir(root, id);
    let created = false, cloned = true;
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(checkpointsDir(root), { recursive: true });
        const tmp = path.join(checkpointsDir(root), `.${id}.tmp-${process.pid}`);
        fs.rmSync(tmp, { recursive: true, force: true });
        fs.mkdirSync(tmp);
        try {
            for (const name of fs.readdirSync(root)) {
                if (TREE_SKIP.has(name)) continue;
                const st = fs.lstatSync(path.join(root, name));
                if (st.isSocket() || st.isFIFO()) continue;
                cloned = clone(path.join(root, name), path.join(tmp, name)) && cloned;
            }
            // the copy took a moment: if a file changed meanwhile, the tree is not the one the id names
            const got = treeId(treeFiles(tmp));
            if (got !== id) {
                const again = treeId(treeFiles(root));
                if (again !== got) throw Object.assign(new Error('checkpoint: the project changed while it was being copied; run again'), { code: 'VK_TREE_MOVED' });
                fs.rmSync(tmp, { recursive: true, force: true });
                return createCheckpoint(root, { page, round, audio, reason });   // settled on the newer content
            }
            try { fs.renameSync(tmp, dir); } catch (e) { if (!fs.existsSync(dir)) throw e; }   // another process made the same one
            created = true;
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
    }
    const at = new Date().toISOString();
    const meta: Checkpoint = readJson<Checkpoint>(metaFile(root, id)) || { schema: 1, id, at, cloned, files: files.size, refs: [] };
    if (page !== null && round !== null) {
        const kept = keepAudio(root, audio);
        meta.refs.push({ page, round, at, ...(kept && { audio: kept }) });
    } else meta.refs.push({ at, reason: String(reason || 'manual').slice(0, 200) });
    writeJsonAtomic(metaFile(root, id), meta);
    return { id, dir, created, meta };
}

/**
 * Delete checkpoints for good: `keep(meta)` decides. Media files no remaining checkpoint names go too.
 * Returns the ids removed. Only on an explicit request: a deleted version cannot be made again.
 */
export function pruneCheckpoints(root: string, keep: (cp: Checkpoint) => boolean) {
    const removed: string[] = [];
    const all = listCheckpoints(root);
    for (const cp of all) {
        if (keep(cp)) continue;
        fs.rmSync(checkpointDir(root, cp.id), { recursive: true, force: true });
        fs.rmSync(metaFile(root, cp.id), { force: true });
        for (const suffix of ['', '-cli']) fs.rmSync(path.join(root, '.video-kit', 'vite-cache', cp.id + suffix), { recursive: true, force: true });
        removed.push(cp.id);
    }
    const used = new Set(all.filter((cp) => !removed.includes(cp.id)).flatMap((cp) => (cp.refs || []).map((r) => r.audio?.file).filter(x => x != null)));
    const media = path.join(checkpointsDir(root), 'media');
    if (fs.existsSync(media)) for (const name of fs.readdirSync(media)) if (!used.has('media/' + name)) fs.rmSync(path.join(media, name), { force: true });
    return removed;
}

/**
 * Delete the dependency caches of versions outside `keep`; Vite rebuilds one when its version is opened again.
 * One opened in the last day stays: a review page may still be showing that version. Returns how many went.
 */
export function pruneTreeCaches(root: string, keep: Set<string>) {
    const dir = path.join(root, '.video-kit', 'vite-cache');
    if (!fs.existsSync(dir)) return 0;
    let n = 0;
    for (const name of fs.readdirSync(dir)) {
        const id = name.replace(/-cli$/, '');
        if (!TREE_ID.test(id) || keep.has(id) || Date.now() - fs.statSync(path.join(dir, name)).mtimeMs < 86400e3) continue;
        fs.rmSync(path.join(dir, name), { recursive: true, force: true });
        n++;
    }
    return n;
}

/** The recent versions: per cut, the checkpoints of its last `rounds` rounds; plus manual ones younger than `days`. */
export function keepRecentRounds(root: string, { rounds = 3, days = 14 } = {}) {
    const all = listCheckpoints(root);
    const latest = new Map<string, number>();   // page → highest round seen
    for (const cp of all) for (const r of cp.refs || []) if (r.page != null && r.round != null) latest.set(r.page, Math.max(latest.get(r.page) ?? 0, r.round));
    const cutoff = Date.now() - days * 86400e3;
    return (cp: Checkpoint) => (cp.refs || []).some((r) => (r.page != null && r.round != null)
        ? r.round > latest.get(r.page)! - rounds
        : Date.parse(r.at) > cutoff);
}
