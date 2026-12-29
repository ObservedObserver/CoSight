import type { CDPSession, Page } from 'playwright-core';
import type { ProjectConfig } from '../../types/project.js';
/**
 * Which source code each segment of a render depends on, so that an edit re-renders only the segments it can reach.
 *
 * The page's scripts are split at their outermost functions (V8 reports every function's range, called or not):
 *   - the skeleton of a module is its text with each outermost function replaced by a numbered placeholder:
 *     imports, top-level constants and statements, the order of the functions;
 *   - each outermost function is hashed on its own.
 * While a worker page renders, V8's precise coverage says which functions ran, from the page load to the end of
 * each segment. A cached segment is still valid when
 *   1. every skeleton, every untracked script (node_modules, vendor builds) and every non-code file is unchanged
 *      (the "world" id), and
 *   2. every function that ran for it is unchanged, in the same place in its module.
 * Then the page executes exactly the code it executed before, from the same start, so the frames are the same.
 * An edit inside a function that never ran for a segment cannot reach it. An edit outside every function (a
 * top-level constant, a JSON file, an import) reaches every segment, as does any change this file cannot follow.
 *
 * Everything a page ran since it loaded counts for each segment it renders (a component may keep what it computed
 * when it mounted), so the later segments of a long run of segments depend on the earlier ones too.
 *
 * Ignored on purpose: the source-map comment, the line/column numbers the JSX dev transform stamps on every
 * element (they only feed React's warnings and shift whenever a line is added above), and Vite's ?t= / ?v= cache
 * stamps on import specifiers.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ALWAYS, resourceFiles, srcKey, srcRoot } from './core.mjs';

const h = (s: string | Buffer) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);
const CODE = /\.(tsx?|jsx?|mjs|cjs)$/i;
/** Scripts hashed whole: dependencies and vendored builds are not edited shot by shot, and are large. */
const ATOMIC_AT = 400_000;

const norm = (s: string) =>
    s
        .replace(/\n\/\/# sourceMappingURL=[^\n]*\s*$/, '\n')
        .replace(/\b(lineNumber|columnNumber): \d+/g, '$1: 0')
        .replace(/(\bfrom\s*|\bimport\s*\(?\s*)"([^"\n]*)"/g, (_: string, a: string, spec: string) => `${a}"${spec.replace(/([?&])[tv]=[\w.-]+&?/g, '$1').replace(/[?&]$/, '')}"`);

/** Dev-server URL → stable key (path + query without Vite's cache stamps); null for other origins. */
function keyOf(u: string, origin: string) {
    let x;
    try {
        x = new URL(u);
    } catch {
        return null;
    }
    if (x.origin !== origin) return null;
    const q = [...x.searchParams].filter(([k]) => k !== 't' && k !== 'v').map(([k, v]) => (v ? `${k}=${v}` : k));
    return decodeURIComponent(x.pathname) + (q.length ? `?${q.join('&')}` : '');
}
/** The page itself (its inline scripts are part of index.html, which is hashed as a file). */
const isDoc = (key: string) => /(\/|\.html?)$/.test(key.split('?')[0]);
const debug = (why: string) => { if (process.env.VK_DEBUG) console.error(`deps: ${why}`); return null; };
const atomicKey = (key: string) => key.startsWith('/@') || key.startsWith('/__') || key.includes('/node_modules/') || key.includes('/vendor/');

/**
 * Start following a page (call before it navigates): V8 call counts per function and the text of every script the
 * dev server sends. `texts: true` keeps the script texts (the probe page, which describes the world); worker pages
 * only keep their hashes, to notice a source file that changed while the render was running.
 */
export function follow(cfg: ProjectConfig, { texts = false } = {}) {
    const origin = new URL(cfg.url).origin;
    return async (page: Page, cdp: CDPSession) => {
        const pending: Promise<unknown>[] = [];
        const scripts = new Map<string, string>(); // key → text | hash
        const plain = new Set<string>(); // paths also served as something other than a script (fetched data, images)
        let lost = false;
        // code running in a worker is outside this page's call counts: such a page is not followed
        page.on('worker', () => (lost = true));
        page.on('response', (r) => {
            const key = keyOf(r.url(), origin);
            if (!key || isDoc(key)) return;
            if (!/javascript/.test(r.headers()['content-type'] || '')) return void plain.add(key.split('?')[0]);
            pending.push(
                r.text().then(
                    // a snapshot server's texts, as the live server would send them (same length: V8's offsets hold)
                    (t) => ((t = cfg.rewrite ? cfg.rewrite(t) : t), scripts.set(key, texts ? t : h(t))),
                    () => (lost = true)
                )
            );
        });
        await cdp.send('Profiler.enable');
        // Binary coverage: V8 reports a function in the first take after it first ran, then lets it be optimised.
        // That is all a run log needs (it keeps everything a page has run since it loaded). Counting every call
        // (callCount: true) keeps the whole page unoptimised: a fluid simulation ran tens of times slower.
        await cdp.send('Profiler.startPreciseCoverage', { callCount: false, detailed: false });
        return {
            origin,
            /** Functions that ran for the first time on this page since the last take. */
            async take(): Promise<Coverage> {
                const { result } = await cdp.send('Profiler.takePreciseCoverage');
                await Promise.all(pending.splice(0));
                return { result, scripts, plain, lost, origin };
            },
        };
    };
}

/** Outermost function ranges of a script (the whole-script range aside), in source order. */
function outermost(functions: FunctionCoverage[], len: number) {
    const rs = functions
        .map((f) => ({ a: f.ranges[0].startOffset, b: f.ranges[0].endOffset, name: f.functionName }))
        .filter((r) => !(r.a === 0 && r.b >= len))
        .sort((x, y) => x.a - y.a || y.b - x.b);
    const out = [];
    let end = -1;
    for (const r of rs) {
        if (r.a >= end) {
            out.push(r);
            end = r.b;
        }
    }
    return out;
}

/** Non-code inputs of the picture: watch paths, build config and loaded files, minus what the modules cover. */
function staticFiles(cfg: ProjectConfig, files: string[], covered: Set<string>) {
    const out: Record<string, string> = {};
    const skip = new Set(['node_modules', '.git', 'out', 'dist', '.vite']);
    const add = (p: string, st: fs.Stats) => {
        if (CODE.test(p) || covered.has(p)) return;
        out[srcKey(cfg, p)] = st.size < 2e6 ? h(fs.readFileSync(p)) : `${st.size}:${st.mtimeMs}`;
    };
    const walk = (p: string) => {
        let st;
        try {
            st = fs.statSync(p);
        } catch {
            return;
        }
        if (st.isDirectory()) {
            for (const n of fs.readdirSync(p).sort()) if (!skip.has(n) && !n.startsWith('.')) walk(path.join(p, n));
        } else add(p, st);
    };
    for (const w of cfg.watch) walk(path.resolve(srcRoot(cfg), w));
    for (const f of files) walk(f);
    // the build config always counts, whatever its extension
    for (const w of ALWAYS) {
        const p = path.join(srcRoot(cfg), w);
        if (fs.existsSync(p)) out[w] = h(fs.readFileSync(p));
    }
    return out;
}

/**
 * Describe the sources as the probe page loaded them. Returns null when they cannot be followed (a script whose
 * text was not seen, or whose length differs from what V8 compiled): the render then falls back to one hash for
 * the whole project.
 */
export function buildWorld(cfg: ProjectConfig, tracked: Coverage | null, files: string[]) {
    if (!tracked) return null;
    if (tracked.lost) return debug('a script body was not read, or the page uses a worker');
    const { result, scripts, plain, origin } = tracked;
    const mods: Record<string, ModuleInfo> = {}; // key → { len, body, skel, fns: [hash], names: [name], ranges (not stored) }
    const atomic: Record<string, string> = {}; // key → hash
    const seen = new Set();
    for (const s of result) {
        const key = keyOf(s.url, origin);
        if (!key || isDoc(key) || seen.has(key)) continue;
        seen.add(key);
        const text = scripts.get(key);
        if (text === undefined) return debug(`no text seen for ${key}`);
        const whole = s.functions.find((f) => f.ranges[0].startOffset === 0);
        if (atomicKey(key) || text.length > ATOMIC_AT) {
            atomic[key] = h(text);
            continue;
        }
        if (!whole || whole.ranges[0].endOffset !== text.length) return debug(`${key}: V8 compiled ${whole?.ranges[0].endOffset} chars, the server sent ${text.length}`);
        const ranges = outermost(s.functions, text.length);
        const parts = [];
        const fns: string[] = [];
        let pos = 0;
        ranges.forEach((r, i) => {
            parts.push(text.slice(pos, r.a), `ƒ${i}`);
            fns.push(h(norm(text.slice(r.a, r.b))));
            pos = r.b;
        });
        parts.push(text.slice(pos));
        mods[key] = { len: text.length, body: h(text), skel: h(norm(parts.join(''))), fns, names: ranges.map((r) => r.name || ''), ranges };
    }
    // scripts the page fetched that V8 did not list (a worker's script, say): hashed whole
    for (const [key, text] of scripts) if (!seen.has(key)) atomic[key] = h(text);
    // a JSON or CSS file imported as a module is all in its module text; anything else a module merely points at
    // (an image, a font, a ?url import) keeps its own hash, and so does a file the page also fetched as data
    const inline = (k: string) => /\.(json|css)(\?import)?$/i.test(k) && !plain.has(k.split('?')[0]);
    const covered = new Set(resourceFiles(cfg, Object.keys(mods).filter(inline).map((k) => origin + k.split('?')[0])));
    const stat = staticFiles(cfg, files, covered);
    const fixed = Object.entries(stat).sort();
    const scriptsByKey = Object.entries(atomic).sort();
    const skeletons = Object.entries(mods).map(([k, m]) => [k, m.skel]).sort();
    const id = h(JSON.stringify([fixed, scriptsByKey, skeletons]));
    // Live and snapshot servers stamp their own paths and ports into Vite's
    // generated scripts. Ignore that noise only when the disk hash also agrees.
    const projectId = h(JSON.stringify([fixed, scriptsByKey.filter(([k]) =>
        k !== '/@vite/client' && !k.startsWith('/node_modules/.vite/deps/')), skeletons]));
    return { id, projectId, mods, atomic, stat };
}

/** Everything a worker page has run since it loaded, as outermost functions of the world's modules. */
export function runLog(world: World) {
    const hits = new Map<string, Set<number>>(); // key → Set(index)
    let ok = true; // false: the page ran something the world does not describe
    let stale = false; // true: a source changed after the probe
    return {
        async add(tracker: Tracker) {
            const { result, scripts, lost } = await tracker.take();
            if (lost) ok = false;
            for (const [key, hash] of scripts) {
                const known = world.mods[key]?.body ?? world.atomic[key];
                if (known === undefined) ok = false;
                else if (known !== hash) stale = true;
            }
            for (const s of result) {
                const key = keyOf(s.url, tracker.origin);
                if (!key || isDoc(key)) continue;
                const called = s.functions.filter((f) => f.ranges[0].count > 0);
                if (!called.length || key in world.atomic) continue;
                const m = world.mods[key];
                if (!m) {
                    ok = false;
                    continue;
                }
                let set = hits.get(key);
                for (const f of called) {
                    const a = f.ranges[0].startOffset;
                    const b = f.ranges[0].endOffset;
                    if (a === 0 && b >= m.len) continue; // the module's own top-level code: part of the skeleton
                    // binary search for the outermost range holding this function
                    let lo = 0;
                    let hi = m.ranges.length - 1;
                    let at = -1;
                    while (lo <= hi) {
                        const mid = (lo + hi) >> 1;
                        if (m.ranges[mid].a > a) hi = mid - 1;
                        else if (m.ranges[mid].b <= a) lo = mid + 1;
                        else {
                            at = mid;
                            break;
                        }
                    }
                    if (at < 0) continue; // not inside any outermost function the probe saw: it is skeleton text
                    if (!set) hits.set(key, (set = new Set()));
                    set.add(at);
                }
            }
        },
        get stale() {
            return stale;
        },
        /** The record stored with a segment, or null when this page cannot vouch for it. */
        record() {
            if (!ok || stale) return null;
            const fns: DependencyRecord['fns'] = {};
            for (const [key, set] of hits) fns[key] = [...set].sort((x, y) => x - y).map((i) => [i, world.mods[key].fns[i]]);
            return { world: world.id, projectId: world.projectId, fns };
        },
    };
}

/** Is a cached segment's picture still what the current sources would draw? */
export function depsValid(deps: DependencyRecord | null, world: World | null, sameSources = false) {
    if (!world || !deps) return false;
    if (deps.world !== world.id && !(sameSources && deps.projectId === world.projectId)) return false;
    for (const [key, list] of Object.entries(deps.fns)) {
        const m = world.mods[key];
        if (!m) return false;
        for (const [i, hash] of list) if (m.fns[i] !== hash) return false;
    }
    return true;
}

/** What the manifest keeps of a world: enough to say next time what changed. */
export const worldSummary = (w: World | null) => w && { id: w.id, stat: w.stat, atomic: w.atomic, mods: Object.fromEntries(Object.entries(w.mods).map(([k, m]) => [k, { skel: m.skel, fns: m.fns, names: m.names }])) };

/** One line on what changed between the last render's sources and now ('' when nothing did, or it is unknown). */
export function explain(prev: ReturnType<typeof worldSummary>, world: World | null) {
    if (!prev || !world || !prev.mods) return '';
    const short = (k: string) => (k.startsWith('/@fs/') ? `…/${k.split('?')[0].split('/').slice(-2).join('/')}` : k.replace(/^\/(src\/)?/, ''));
    const all: string[] = []; // changes that reach every segment
    const some = []; // changes inside functions
    const diff = (a: Record<string, string>, b: Record<string, string>, label: (k: string) => string) => {
        for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) if ((a || {})[k] !== (b || {})[k]) all.push(label(k));
    };
    diff(prev.stat, world.stat, (k: string) => k);
    diff(prev.atomic, world.atomic, (k: string) => short(k));
    for (const k of new Set([...Object.keys(prev.mods), ...Object.keys(world.mods)])) {
        const a = prev.mods[k];
        const b = world.mods[k];
        if (!a || !b) all.push(`${short(k)} (${a ? 'no longer loaded' : 'new'})`);
        else if (a.skel !== b.skel) all.push(`${short(k)} (outside any function)`);
        else {
            const names = b.fns.map((x, i) => (x !== a.fns[i] ? b.names[i] || `#${i}` : null)).filter((x) => x !== null);
            if (names.length) some.push(`${short(k)} (${names.slice(0, 3).join(', ')}${names.length > 3 ? `, +${names.length - 3}` : ''})`);
        }
    }
    const list = (xs: string[]) => `${xs.slice(0, 3).join('; ')}${xs.length > 3 ? `; +${xs.length - 3} more` : ''}`;
    if (all.length) return `changed, reaching every segment: ${list(all)}`;
    if (some.length) return `changed: ${list(some)}`;
    return '';
}

type Tracker = Awaited<ReturnType<ReturnType<typeof follow>>>;
export interface Coverage {
    result: { url: string; functions: FunctionCoverage[] }[];
    scripts: Map<string, string>;
    plain: Set<string>;
    lost: boolean;
    origin: string;
}
interface FunctionCoverage {
    functionName: string;
    ranges: { startOffset: number; endOffset: number; count: number }[];
}
type World = NonNullable<ReturnType<typeof buildWorld>>;
interface ModuleInfo {
    len: number;
    body: string;
    skel: string;
    fns: string[];
    names: string[];
    ranges: ReturnType<typeof outermost>;
}
interface DependencyRecord { world: string; projectId: string; fns: Record<string, [number, string][]> }
