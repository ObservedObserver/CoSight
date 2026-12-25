import type { CliArgs } from '../types/project.js';
/**
 * vk disk [root] [--prune temp,cache,stills,footage,versions] [--yes]
 *
 * Where the disk went under root (default: cwd): leftover render parts, kit segment caches, stills folders,
 * big media files, real node_modules folders and version storage. --prune lists what it would delete; add --yes to delete.
 *   temp    .parts-* folders, *.partial.mp4, unfinished kit segments (leftovers of renders that stopped)
 *   cache   kit segment caches (out/**\/.vk); the next render of that cut starts from scratch
 *   stills  stills* folders under out/
 *   footage   what vk cut worked out from the footage and drew for renders; made again when needed. Transcripts are kept
 *   versions  checkpoints, fingerprints, diffs and Vite caches; deletes nothing, prints where to run vk checkpoint --prune
 * Finished videos, audio and sources are never deleted by this command.
 */
import fs from 'node:fs';
import path from 'node:path';
import { exec, fmtMB, freeDiskBytes } from './lib/core.mjs';

const versionDirs = new Set(['checkpoints', 'fingerprints', 'diffs', 'vite-cache']);

export default async function disk(args: CliArgs) {
    const root = path.resolve(String(args._[0] ?? process.cwd()));
    if (!fs.existsSync(root)) throw new Error(`no such folder: ${root}`);
    interface Entry { p: string; size?: number; inner?: number; cache?: Entry }
    const found: Record<string, Entry[]> = { temp: [], cache: [], stills: [], footage: [], media: [], node_modules: [], versions: [] };
    const ls = (p: string) => {
        try {
            return fs.readdirSync(p);
        } catch {
            return [];
        }
    };
    const lst = (p: string) => {
        try {
            return fs.lstatSync(p);
        } catch {
            return null;
        }
    };
    const walk = (dir: string, inOut: boolean) => {
        let names;
        try {
            names = fs.readdirSync(dir);
        } catch {
            return;
        }
        for (const n of names) {
            const p = path.join(dir, n);
            let st;
            try {
                st = fs.lstatSync(p);
            } catch {
                continue;
            }
            if (st.isSymbolicLink()) continue;
            if (st.isDirectory()) {
                if (n === '.git') continue;
                if (path.basename(dir) === '.video-kit' && versionDirs.has(n)) found.versions.push({ p });
                else if (path.basename(dir) === '.video-kit' && n === 'media') found.footage.push({ p });
                else if (path.basename(dir) === '.video-kit' && n === 'cut') { for (const c of ['layers', 'pieces', 'speed', 'work']) if (lst(path.join(p, c))?.isDirectory()) found.footage.push({ p: path.join(p, c) }); }
                else if (n === 'node_modules') found.node_modules.push({ p });
                else if (n.startsWith('.parts-')) found.temp.push({ p });
                else if (n === '.vk') {
                    const cache = { p, inner: 0 };
                    found.cache.push(cache);
                    // unfinished segments inside a cache count as temp, and are subtracted from the cache's size
                    for (const c of ls(p)) {
                        const cd = path.join(p, c);
                        if (!lst(cd)?.isDirectory()) continue;
                        for (const f of ls(cd)) {
                            const fst = f.startsWith('.s') ? lst(path.join(cd, f)) : null;
                            if (fst?.isFile()) {
                                found.temp.push({ p: path.join(cd, f), size: fst.size, cache });
                                cache.inner += fst.size;
                            }
                        }
                    }
                } else if (inOut && n.startsWith('stills')) found.stills.push({ p });
                else walk(p, inOut || n === 'out');
            } else if (/\.partial\.mp4$/.test(n)) found.temp.push({ p, size: st.size });
            else if (/\.(mp4|mov|mkv|wav|aiff?)$/i.test(n) && st.size >= 50e6) found.media.push({ p, size: st.size });
        }
    };
    walk(root, path.basename(root) === 'out');
    const dirs = Object.values(found).flat().filter((x) => x.size === undefined);
    for (let i = 0; i < dirs.length; i += 200) {
        const batch = dirs.slice(i, i + 200);
        const { out } = await exec('du', ['-sk', ...batch.map((d) => d.p)]);
        const sizes = new Map(out.toString().trim().split('\n').filter(Boolean).map((l) => [l.slice(l.indexOf('\t') + 1), Number(l.split('\t')[0]) * 1024]));
        for (const d of batch) d.size = sizes.get(d.p) ?? 0;
    }
    for (const c of found.cache) c.size = Math.max(0, (c.size ?? 0) - (c.inner ?? 0));
    const rel = (p: string) => path.relative(root, p) || '.';
    const sum = (xs: Entry[]) => xs.reduce((s, x) => s + (x.size ?? 0), 0);
    console.log(`free on disk: ${fmtMB(freeDiskBytes(root))} · scanned ${root}`);
    for (const [k, xs] of Object.entries(found)) {
        const note = k === 'versions' ? '  Checkpoints and comparisons (APFS clones share blocks, shown at full size)' : '';
        console.log(`  ${k.padEnd(13)} ${fmtMB(sum(xs)).padStart(9)}  (${xs.length})${note}`);
    }
    const big = [...found.media].sort((a, b) => (b.size ?? 0) - (a.size ?? 0)).slice(0, 12);
    if (big.length) console.log(`largest media:\n${big.map((x) => `  ${fmtMB(x.size ?? 0).padStart(9)}  ${rel(x.p)}`).join('\n')}`);
    if (!args.prune) return;
    const kinds = String(args.prune).split(',');
    if (kinds.includes('versions')) {
        const projects = new Set(found.versions.map(x => path.dirname(path.dirname(x.p))));
        console.log('vk checkpoint --prune clears caches and keeps every saved version. --rounds N also deletes older versions for good. Run it in' + [...projects].map(p => '\n  ' + p).join(''));
        if (kinds.length === 1) return;
    }
    let doomed = kinds.flatMap((k) => {
        if (k === 'versions') return [];
        if (!['temp', 'cache', 'stills', 'footage'].includes(k)) throw new Error(`--prune takes temp, cache, stills, footage, versions (not ${k})`);
        return found[k];
    });
    // anything written in the last 30 min may belong to a render that is still running (another session's, too)
    // (symlinks are not followed; an entry that vanishes or can't be read counts as just written)
    const newest = (p: string): number => {
        const st = lst(p);
        if (!st) return Date.now();
        if (!st.isDirectory()) return st.mtimeMs;
        return ls(p).reduce((m, n) => Math.max(m, newest(path.join(p, n))), st.mtimeMs);
    };
    const busy = doomed.filter((x) => Date.now() - newest(x.p) < 30 * 60e3);
    for (const x of busy) console.log(`  skipped (written in the last 30 min, may be in use): ${rel(x.p)}`);
    doomed = doomed.filter((x) => !busy.includes(x) && !(x.cache && doomed.includes(x.cache))); // a doomed cache takes its temp files with it
    console.log(`${args.yes ? 'deleting' : 'would delete (add --yes)'} ${doomed.length} items, ${fmtMB(sum(doomed))}:`);
    for (const x of doomed.slice(0, 40)) console.log(`  ${fmtMB(x.size ?? 0).padStart(9)}  ${rel(x.p)}`);
    if (doomed.length > 40) console.log(`  … ${doomed.length - 40} more`);
    if (args.yes) for (const x of doomed) fs.rmSync(x.p, { recursive: true, force: true });
}
