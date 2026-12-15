import { noteClipTarget } from '../../templates/vk-timeline.mjs';
import type { Box, ReviewNote, Clip } from '../../types/review.js';
import type { Structure, Fingerprint, Segment, Change, PictureRun, Picture, AudioChange, Hunk } from '../../types/comparison.js';
/**
 * What differs between two versions of a film: the pure part (no browser, no files). See docs/design-notes.md.
 *
 *   alignShots(a, b, durA, durB)       → segments tying A's time to B's, by shot id
 *   pictureChanges(fpA, fpB, segs)     → stretches of B whose picture differs from A, with the regions that differ
 *   structureChanges(sA, sB, segs)     → shots, voice lines, subtitles, chapters, on-screen text added / removed / changed
 *   buildHunks(...)                    → the change points ("改动点") the review page shows
 *   checkNotes(hunks, notes, …)        → which answered notes show a change, which changes nobody asked for
 *
 * Times are film seconds. "A" is the older version, "B" the newer; a hunk is described on both clocks.
 *
 * Two versions are compared at the same moment of the *shot*, not of the film: when B re-recorded a line and every
 * later shot moved by 0.8 s, later shots are still compared frame against the frame that shows the same thing.
 */

/* ------------------------------------------------------------ alignment */

const EPS = 1e-3;

/** Longest common subsequence of two id lists → pairs of indices [i, j], increasing. */
export function lcs<T>(a: T[], b: T[], same = (x: T, y: T) => x === y) {
    const n = a.length, m = b.length;
    const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = same(a[i], b[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const out = [];
    for (let i = 0, j = 0; i < n && j < m; ) {
        if (same(a[i], b[j])) { out.push([i, j]); i++; j++; }
        else if (L[i + 1][j] >= L[i][j + 1]) i++;
        else j++;
    }
    return out;
}

/**
 * Segments covering both films from start to end, in order:
 *   { a: [s, e] | null, b: [s, e] | null, kind: 'same' | 'retimed' | 'replaced' | 'added' | 'removed', by?: shot id }
 * 'same'     both sides have this stretch and it lasts as long on each (it may sit at another time)
 * 'retimed'  the same shot, longer or shorter in B: compared with time stretched, approximately
 * 'replaced' both sides have something between two shared shots, but not the same shots
 * 'added'    only B has it (a null)        'removed'  only A has it (b null)
 * With no shot list on either side the films are tied second for second.
 */
export function alignShots(shotsA: Clip[], shotsB: Clip[], durA: number, durB: number, { tol = 0.02 } = {}) {
    const segs: Segment[] = [];
    const push = (a: number[] | null, b: number[] | null, kind?: "same" | "retimed" | "replaced", by?: string) => {
        const la = a ? a[1] - a[0] : 0, lb = b ? b[1] - b[0] : 0;
        if (la <= EPS && lb <= EPS) return;
        if (la <= EPS) a = null;
        if (lb <= EPS) b = null;
        if (!a && b) return void segs.push({ a, b, kind: 'added', ...(by && { by }) });
        if (a && !b) return void segs.push({ a, b, kind: 'removed', ...(by && { by }) });
        if (!a || !b) return;
        kind ??= Math.abs(la - lb) <= tol ? 'same' : 'replaced';
        const last = segs.at(-1);
        // neighbouring stretches that are the same and shifted by the same amount are one stretch
        if (kind === 'same' && last?.kind === 'same' && Math.abs(last.a[1] - a[0]) <= EPS && Math.abs(last.b[1] - b[0]) <= EPS &&
            Math.abs((last.b[0] - last.a[0]) - (b[0] - a[0])) <= tol) { last.a[1] = a[1]; last.b[1] = b[1]; delete last.by; return; }
        segs.push({ a, b, kind, ...(by && { by }) });
    };
    if (!shotsA?.length || !shotsB?.length) {
        const both = Math.min(durA, durB);
        push([0, both], [0, both], 'same');
        if (durB > both + EPS) push(null, [both, durB]);
        if (durA > both + EPS) push([both, durA], null);
        return segs;
    }
    const pairs = lcs(shotsA.map(s => s.id), shotsB.map(s => s.id));
    let ca = 0, cb = 0, ia = 0, ib = 0;   // time cursors and shot cursors
    const gap = (toA: number, toB: number, nextA: number, nextB: number) => {
        const a = [ca, toA], b = [cb, toB];
        const unmatched = nextA > ia || nextB > ib;   // shots that exist on one side only lie in this gap
        if (!unmatched) push(a, b);   // the stretch before the first shot, between shots, …: tied if equally long
        else if (toA - ca > EPS && toB - cb > EPS) push(a, b, 'replaced');
        else push(a, b);
        ca = toA; cb = toB;
    };
    for (const [i, j] of pairs) {
        const A = shotsA[i], B = shotsB[j];
        gap(Math.max(ca, A.start), Math.max(cb, B.start), i, j);
        const a = [Math.max(ca, A.start), Math.max(ca, A.end)], b = [Math.max(cb, B.start), Math.max(cb, B.end)];
        push(a, b, Math.abs((a[1] - a[0]) - (b[1] - b[0])) <= tol ? 'same' : 'retimed', A.id);
        ca = a[1]; cb = b[1]; ia = i + 1; ib = j + 1;
    }
    gap(Math.max(ca, durA), Math.max(cb, durB), shotsA.length, shotsB.length);
    return segs;
}

/** B time → { t (A time), seg, exact }, or null where A has nothing to compare with. */
export function toA(segs: Segment[], tB: number) {
    for (const s of segs) {
        if (!s.b || tB < s.b[0] - EPS || tB >= s.b[1] - EPS) continue;
        if (!s.a) return null;
        if (s.kind === 'replaced') return null;
        const k = (s.a[1] - s.a[0]) / (s.b[1] - s.b[0]);
        return { t: s.a[0] + (tB - s.b[0]) * k, seg: s, exact: s.kind === 'same' };
    }
    return null;
}
/** A time → B time (a point inside something B removed lands where it used to be). */
export function toB(segs: Segment[], tA: number) {
    let lastB = 0;
    for (const s of segs) {
        if (s.b) lastB = s.b[1];
        if (!s.a || tA < s.a[0] - EPS || tA >= s.a[1] - EPS) continue;
        if (!s.b) return prevEnd(segs, s);
        const k = (s.b[1] - s.b[0]) / (s.a[1] - s.a[0]);
        return s.b[0] + (tA - s.a[0]) * k;
    }
    return lastB;
}
function prevEnd(segs: Segment[], seg: Segment) {
    let t = 0;
    for (const s of segs) { if (s === seg) return t; if (s.b) t = s.b[1]; }
    return t;
}
/** B time → A time for display (inside something new it stays at the point where the new part was inserted). */
export function toAOrNear(segs: Segment[], tB: number) {
    const hit = toA(segs, tB);
    if (hit) return hit.t;
    let t = 0;
    for (const s of segs) {
        if (s.b && tB >= s.b[0] - EPS && tB < s.b[1] - EPS) return s.a ? s.a[0] + Math.min(s.a[1] - s.a[0], tB - s.b[0]) : t;
        if (s.a) t = s.a[1];
    }
    return t;
}

/* ------------------------------------------------------------ picture */

/**
 * Use strict thresholds for generated graphics to catch small line and colour changes.
 * Video decoding and resampled photos can vary between scans. Only cells covered by
 * those elements use the wider tolerances (softCellsOf). See tests/measure-trees.mjs.
 */
export const PICTURE = {
    luma: 1,        // a cell's brightness differs by more than this (of 255)
    chroma: 1,      // or one of its colour planes does
    softLuma: 9,    // the same two, where the frame shows footage or a photograph
    softChroma: 7,
    minCells: 2,    // a frame counts as changed from this many cells on
    joinGap: 0.6,   // changed stretches closer than this are one change point
    snap: 0.3,      // an edge this close to a cut moves onto the cut
    maxRegions: 4,
};

/**
 * Cells of frame `ia` of A and `ib` of B that differ: fills `mask` (w×h, 0/1) and returns how many.
 * `softCells` (w×h, 0/1), when given, marks the cells judged by the soft thresholds.
 */
export function frameDiff(fpA: Fingerprint, ia: number, fpB: Fingerprint, ib: number, mask: Uint8Array, opts = PICTURE, softCells: Uint8Array | null = null) {
    const { w, h } = fpB, size = w * h + 2 * (w / 2) * (h / 2);
    const sl = opts.softLuma ?? opts.luma, sc = opts.softChroma ?? opts.chroma;
    const A = fpA.data, B = fpB.data, oa = ia * size, ob = ib * size;
    const cw = w / 2, uA = oa + w * h, uB = ob + w * h, vA = uA + cw * (h / 2), vB = uB + cw * (h / 2);
    let n = 0;
    for (let y = 0, i = 0; y < h; y++) {
        const cy = (y >> 1) * cw;
        for (let x = 0; x < w; x++, i++) {
            const soft = softCells !== null && softCells[i] === 1;
            const luma = soft ? sl : opts.luma, chroma = soft ? sc : opts.chroma;
            let d = A[oa + i] - B[ob + i];
            let hit = d > luma || d < -luma;
            if (!hit) {
                const c = cy + (x >> 1);
                d = A[uA + c] - B[uB + c];
                hit = d > chroma || d < -chroma;
                if (!hit) { d = A[vA + c] - B[vB + c]; hit = d > chroma || d < -chroma; }
            }
            if (hit) { mask[i] = 1; n++; }
        }
    }
    return n;
}

/** Boxes (0–1 of the frame) around the connected groups of set cells, the largest first, at most `max`. */
export function regions(mask: Uint8Array, w: number, h: number, max = PICTURE.maxRegions) {
    const seen = new Uint8Array(w * h), boxes = [], stack: number[] = [];
    for (let s = 0; s < w * h; s++) {
        if (!mask[s] || seen[s]) continue;
        let x0 = w, y0 = h, x1 = -1, y1 = -1, cells = 0;
        stack.push(s); seen[s] = 1;
        while (stack.length) {
            const i = stack.pop()!, x = i % w, y = (i / w) | 0;
            cells++;
            if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
            // cells up to two apart belong together: text is letters with gaps between them
            for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
                const j = ny * w + nx;
                if (mask[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
            }
        }
        boxes.push({ x0, y0, x1, y1, cells });
    }
    boxes.sort((p, q) => q.cells - p.cells);
    while (boxes.length > max) {   // fold the smallest into whichever box grows least by taking it
        const small = boxes.pop()!;
        let best = 0, cost = Infinity;
        for (let k = 0; k < boxes.length; k++) {
            const b = boxes[k];
            const grown = (Math.max(b.x1, small.x1) - Math.min(b.x0, small.x0) + 1) * (Math.max(b.y1, small.y1) - Math.min(b.y0, small.y0) + 1) - (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1);
            if (grown < cost) { cost = grown; best = k; }
        }
        const b = boxes[best];
        b.x0 = Math.min(b.x0, small.x0); b.y0 = Math.min(b.y0, small.y0); b.x1 = Math.max(b.x1, small.x1); b.y1 = Math.max(b.y1, small.y1); b.cells += small.cells;
    }
    const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
    return boxes.map((b) => ({ x: r4(b.x0 / w), y: r4(b.y0 / h), w: r4((b.x1 - b.x0 + 1) / w), h: r4((b.y1 - b.y0 + 1) / h) }));
}

/**
 * The cells of a pair of frames that hold footage or pictures on either side (filled into `into`), or null when neither
 * frame has any. A fingerprint that only says "this frame is soft" (no rectangles) makes the whole frame soft.
 */
export function softCellsOf(fpA: Fingerprint, ia: number, fpB: Fingerprint, ib: number, into: Uint8Array) {
    const a = fpA.soft?.[ia], b = fpB.soft?.[ib];
    if (!a && !b) return null;
    const ra = a ? fpA.softRects?.[ia] : [], rb = b ? fpB.softRects?.[ib] : [];
    if (!ra || !rb) { into.fill(1); return into; }
    const { w, h } = fpB;
    into.fill(0);
    for (const r of [ra, rb]) for (let k = 0; k + 3 < r.length; k += 4) {
        const x0 = Math.max(0, r[k]), y0 = Math.max(0, r[k + 1]), x1 = Math.min(w, r[k + 2]), y1 = Math.min(h, r[k + 3]);
        for (let y = y0; y < y1; y++) into.fill(1, y * w + x0, y * w + x1);
    }
    return into;
}

/**
 * Stretches of B whose picture is not A's. Each: { b: [t0, t1], samples: [[frame of A, frame of B], …], score (mean
 * share of the frame that differs), peak (largest share), regions, approx (compared across a retimed shot) }.
 * Frames of B that A has no counterpart for (added or replaced stretches) are left to the structure layer.
 */
export function pictureChanges(fpA: Fingerprint, fpB: Fingerprint, segs: Segment[], opts = PICTURE) {
    if (fpA.w !== fpB.w || fpA.h !== fpB.h || fpA.rate !== fpB.rate) throw new Error('fingerprints were taken at different sizes or rates');
    const { w, h, rate } = fpB, cells = w * h;
    const frame = new Uint8Array(cells), softMask = new Uint8Array(cells);
    const runs: PictureRun[] = [];
    let run: PictureRun | null = null;
    const close = () => { if (run) { runs.push(run); run = null; } };
    for (let ib = 0; ib < fpB.frames; ib++) {
        const t = ib / rate;
        const at = toA(segs, t);
        if (!at) { close(); continue; }
        const ia = Math.min(fpA.frames - 1, Math.max(0, Math.round(at.t * rate)));
        frame.fill(0);
        const n = frameDiff(fpA, ia, fpB, ib, frame, opts, softCellsOf(fpA, ia, fpB, ib, softMask));
        if (n < opts.minCells) continue;
        // a new run after a gap longer than joinGap, or when the alignment segment changes kind
        if (run && (t - run.last > opts.joinGap + 1e-6 || run.approx !== !at.exact)) close();
        if (!run) run = { first: t, last: t, sum: 0, n: 0, peak: 0, approx: !at.exact, mask: new Uint8Array(cells), frames: [] };
        run.frames.push([ia, ib]);
        run.last = t; run.sum += n / cells; run.n++; run.peak = Math.max(run.peak, n / cells);
        for (let i = 0; i < cells; i++) if (frame[i]) run.mask[i] = 1;
    }
    close();
    const cuts = fpB.cuts || [];
    const snap = (t: number) => { let best = t, d = opts.snap; for (const c of cuts) { const x = Math.abs(c - t); if (x < d) { d = x; best = c; } } return best; };
    return runs.map((r) => {
        const t1 = Math.min(fpB.duration, snap(r.last + 1 / rate));
        const t0 = Math.max(0, Math.min(snap(r.first), t1 - 1 / rate));   // at least one sample long, and inside the film
        return { b: [+t0.toFixed(3), +t1.toFixed(3)], samples: r.frames, score: +(r.sum / r.n).toFixed(4), peak: +r.peak.toFixed(4), regions: regions(r.mask, w, h, opts.maxRegions), ...(r.approx && { approx: true }) };
    });
}

/* ------------------------------------------------------------ structure */

const clean = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();
const TIME_TOL = 0.05;

/**
 * Changes read from the two films' own tables. Each: { kind, what, b: [t0, t1], track, id?, before?, after? }.
 * kind: 'shots' (added / removed / replaced), 'timing' (a shot or line got longer or shorter), 'voice' (wording or
 * recording of a line), 'subtitle', 'chapter', 'text' (headlines and annotations on screen).
 */
export function structureChanges(sA: Structure, sB: Structure, segs: Segment[]) {
    const out = [];
    const A = sA?.tracks || {}, B = sB?.tracks || {};
    const span = (t0: number, t1: number) => [+Math.max(0, t0).toFixed(3), +Math.max(t1, t0 + 0.2).toFixed(3)];
    for (const s of segs) {
        if (s.kind === 'added') out.push({ kind: 'shots', what: 'Section added', track: 'shots', b: span(s.b[0], s.b[1]), ids: (B.shots || []).filter((x) => x.start >= s.b[0] - EPS && x.end <= s.b[1] + EPS).map((x) => x.id) });
        else if (s.kind === 'removed') { const at = prevEnd(segs, s); out.push({ kind: 'shots', what: 'Section removed', track: 'shots', b: span(at, at + 0.2), a: [s.a[0], s.a[1]], ids: (A.shots || []).filter((x) => x.start >= s.a[0] - EPS && x.end <= s.a[1] + EPS).map((x) => x.id) }); }
        else if (s.kind === 'replaced') out.push({ kind: 'shots', what: 'Shot replaced', track: 'shots', b: span(s.b[0], s.b[1]), a: [s.a[0], s.a[1]], ids: (B.shots || []).filter((x) => x.start >= s.b[0] - EPS && x.end <= s.b[1] + EPS).map((x) => x.id) });
        else if (s.kind === 'retimed') {
            const d = (s.b[1] - s.b[0]) - (s.a[1] - s.a[0]);
            out.push({ kind: 'timing', what: `Shot ${d > 0 ? 'extended by' : 'shortened by'} ${Math.abs(d).toFixed(2)} s`, track: 'shots', id: s.by, b: span(s.b[0], s.b[1]), a: [s.a[0], s.a[1]], delta: +d.toFixed(3) });
        }
    }
    // voice lines keep their ids between versions
    const voiceA = new Map((A.voice || []).map((l) => [l.id, l]));
    const seenVoice = new Set();
    for (const l of B.voice || []) {
        const o = voiceA.get(l.id);
        seenVoice.add(l.id);
        if (!o) { out.push({ kind: 'voice', what: 'Voice line added', track: 'voice', id: l.id, b: span(l.start, l.end), after: clean(l.text) }); continue; }
        const textChanged = clean(o.text) !== clean(l.text);
        const reRecorded = (o.source || '') !== (l.source || '') || JSON.stringify(o.take || null) !== JSON.stringify(l.take || null);
        const d = (l.end - l.start) - (o.end - o.start);
        if (textChanged) out.push({ kind: 'voice', what: 'Voice text changed', track: 'voice', id: l.id, b: span(l.start, l.end), before: clean(o.text), after: clean(l.text) });
        else if (reRecorded) out.push({ kind: 'voice', what: 'Voice re-recorded', track: 'voice', id: l.id, b: span(l.start, l.end) });
        else if (Math.abs(d) > TIME_TOL) out.push({ kind: 'timing', what: `Line ${d > 0 ? 'extended by' : 'shortened by'} ${Math.abs(d).toFixed(2)} s`, track: 'voice', id: l.id, b: span(l.start, l.end), delta: +d.toFixed(3) });
    }
    for (const o of A.voice || []) if (!seenVoice.has(o.id)) { const at = toB(segs, o.start); out.push({ kind: 'voice', what: 'Voice line removed', track: 'voice', id: o.id, b: span(at, at + 0.2), before: clean(o.text) }); }
    // subtitles and on-screen text are matched by wording: their ids are positions, which shift when one is inserted
    for (const [track, kind, name] of [['subs', 'subtitle', 'Subtitles'], ['headlines', 'text', 'Titles'], ['annotations', 'text', 'Annotations'], ['chapters', 'chapter', 'Chapter name']]) {
        const a = A[track] || [], b = B[track] || [];
        const key = (c: Clip) => clean(c.text ?? c.label);
        const pairs = lcs(a.map(key), b.map(key));
        let i = 0, j = 0;
        const flush = (toI: number, toJ: number) => {
            const gone = a.slice(i, toI), came = b.slice(j, toJ);
            const n = Math.max(gone.length, came.length);
            for (let k = 0; k < n; k++) {
                const o = gone[k], c = came[k];
                if (o && c) out.push({ kind, what: name + ' changed', track, id: c.id, b: span(c.start, c.end), before: key(o), after: key(c) });
                else if (c) out.push({ kind, what: name + ' added', track, id: c.id, b: span(c.start, c.end), after: key(c) });
                else { const at = toB(segs, o.start); out.push({ kind, what: name + ' removed', track, id: o.id, b: span(at, at + 0.2), before: key(o) }); }
            }
            i = toI + 1; j = toJ + 1;
        };
        for (const [pi, pj] of pairs) flush(pi, pj);
        flush(a.length, b.length);
    }
    return out.sort((x, y) => x.b[0] - y.b[0]);
}

/* ------------------------------------------------------------ change points */

const KIND_ORDER = ['picture', 'shots', 'timing', 'voice', 'subtitle', 'text', 'chapter', 'audio'];
const overlap = (p: number[], q: number[], pad = 0) => p[0] < q[1] + pad && q[0] < p[1] + pad;

/**
 * Merge every layer's findings into change points, in film order:
 *   { id: 'h1', b: [t0, t1], a: [t0, t1], kinds: [...], score, peak, regions, approx?, details: [{ kind, what, … }],
 *     targets: { shots: [ids], voice: [ids], chapter } }
 * A picture change and a structural change that overlap are one point: the subtitle that changed and the pixels that
 * changed with it are the same edit.
 */
export function buildHunks({ picture = [], structure = [], audio = [], segs, sB, joinGap = PICTURE.joinGap }: {
    picture?: Picture[]; structure?: Change[]; audio?: AudioChange[];
    segs: Segment[]; sB: Structure; joinGap?: number;
}): Hunk[] {
    const items: { b: number[]; kind: string; picture?: Picture; detail?: Change }[] = [
        ...picture.map((p) => ({ b: p.b, kind: 'picture', picture: p })),
        ...structure.map((s) => ({ b: s.b, kind: s.kind, detail: s })),
        ...audio.map((a) => ({ b: a.b, kind: 'audio', detail: { kind: 'audio', ...a, what: a.what || 'Audio changed' } })),
    ].sort((x, y) => x.b[0] - y.b[0]);
    const groups: { b: number[]; items: typeof items }[] = [];
    for (const it of items) {
        const g = groups.at(-1);
        if (g && it.b[0] <= g.b[1] + joinGap) { g.b[1] = Math.max(g.b[1], it.b[1]); g.items.push(it); }
        else groups.push({ b: [...it.b], items: [it] });
    }
    const T = sB?.tracks || {};
    const chapterAt = (t: number) => { let name = ''; for (const c of T.chapters || []) if (c.start <= t + 0.5) name = c.label || name; return name; };
    return groups.map((g, k) => {
        const pics = g.items.map(i => i.picture).filter(p => p != null);
        const kinds = [...new Set(g.items.map((i) => i.kind))].sort((x, y) => KIND_ORDER.indexOf(x) - KIND_ORDER.indexOf(y));
        const len = pics.reduce((s, p) => s + (p.b[1] - p.b[0]), 0) || 1;
        const hunk = {
            id: 'h' + (k + 1), b: [+g.b[0].toFixed(3), +g.b[1].toFixed(3)],
            a: [+toAOrNear(segs, g.b[0]).toFixed(3), +toAOrNear(segs, Math.max(g.b[0], g.b[1] - 1e-3)).toFixed(3)],
            kinds,
            ...(pics.length && { score: +(pics.reduce((s, p) => s + p.score * (p.b[1] - p.b[0]), 0) / len).toFixed(4), peak: Math.max(...pics.map((p) => p.peak)), regions: mergeBoxes(pics.flatMap((p) => p.regions)) }),
            ...(pics.some((p) => p.approx) && { approx: true }),
            details: g.items.map(i => i.detail).filter(d => d != null),
            targets: {
                shots: (T.shots || []).filter(s => overlap([s.start, s.end], g.b)).map(s => s.id),
                voice: (T.voice || []).filter((l) => overlap([l.start, l.end], g.b)).map((l) => l.id),
                chapter: chapterAt(g.b[0]),
            },
        };
        if (hunk.a[1] < hunk.a[0]) hunk.a[1] = hunk.a[0];
        return hunk;
    });
}

function mergeBoxes(boxes: Box[], max = PICTURE.maxRegions) {
    const list = boxes.map((b) => ({ ...b }));
    const area = (b: Box) => b.w * b.h;
    const join = (p: Box, q: Box) => { const x = Math.min(p.x, q.x), y = Math.min(p.y, q.y); return { x, y, w: Math.max(p.x + p.w, q.x + q.w) - x, h: Math.max(p.y + p.h, q.y + q.h) - y }; };
    for (;;) {
        let best = null;
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
            const u = join(list[i], list[j]), grow = area(u) - area(list[i]) - area(list[j]);
            const touching = grow <= 1e-9;   // one inside the other, or overlapping enough that the union adds nothing
            if (touching || list.length > max) if (!best || grow < best.grow) best = { i, j, u, grow };
        }
        if (!best) break;
        list[best.i] = best.u; list.splice(best.j, 1);
    }
    const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
    return list.map((b) => ({ x: r4(b.x), y: r4(b.y), w: r4(b.w), h: r4(b.h) }));
}

/* ------------------------------------------------------------ notes */

/**
 * Check the previous round's notes against what changed.
 *   notes   that round's notes, each { id, t, to?, ctx?, resolution?: { status } }   (times on A's clock)
 *   sA      A's structure, or just { tracks: { shots, voice } } with { id, start, end } clips
 *   → { checks: { [noteId]: { status, window: [b0, b1], hunks: [ids], changed } }, hunks with `notes` and `inScope` set }
 * A note's window is where a fix for it would show: the stretch it marks, or the clip it names; otherwise the voice
 * line being spoken at that moment (a note is usually about what is being said and shown just then); the shot it sits
 * in when that shot is short; failing both, a few seconds around it. Films here often have shots a minute or two long, so a
 * whole long shot would make every change in it "asked for" and no answer ever "unchanged".
 * A change is "in scope" when it lies in the window of a note that was not declined.
 */
export function checkNotes(hunks: Hunk[], notes: ReviewNote[], segs: Segment[], sA: Structure, { pad = 1, around = 4, shortShot = 20 } = {}) {
    const shotsA = sA?.tracks?.shots || [], voiceA = sA?.tracks?.voice || [];
    const checks: Record<string, { status: string; window: number[]; hunks: string[]; changed: boolean }> = {};
    const windows: { id: string; win: number[] }[] = [];
    for (const n of notes || []) {
        if (!Number.isFinite(n.t)) continue;
        const status = n.resolution?.status || 'open';
        const n0 = n.t, n1 = Number.isFinite(n.to) ? n.to! : n.t;
        let a0 = n0, a1 = n1;
        // the short shots the note itself lies in (not their neighbours: widening must not walk from shot to shot)
        const own = shotsA.filter(s => s.end - s.start <= shortShot && s.start <= n1 && n0 < s.end);
        const target = noteClipTarget(n);
        // Labelled shots still live in the unsplit shots table of a checkpoint.
        const track = target?.track;
        const rows = track && Object.hasOwn(sA?.tracks || {}, track) ? sA.tracks[track] : undefined;
        const shot = target?.kind === 'shot' || track === 'broll' || (!rows && !target?.kind && n.edit?.type === 'timing');
        const named = rows?.find(c => c.id === target?.id)
            ?? (shot ? shotsA.find(c => c.id === target?.id) : undefined);
        if (named) { a0 = Math.min(a0, named.start); a1 = Math.max(a1, named.end); }
        else if (!Number.isFinite(n.to)) {
            const line = voiceA.find((l) => n.t >= l.start - 0.3 && n.t < l.end + 0.3);
            if (line) { a0 = Math.min(a0, line.start); a1 = Math.max(a1, line.end); }
            else if (!own.length) { a0 = Math.max(0, n.t - around); a1 = n.t + around; }
        }
        for (const s of own) { a0 = Math.min(a0, s.start); a1 = Math.max(a1, s.end); }
        const b0 = toB(segs, a0), b1 = Math.max(b0, toB(segs, Math.max(a0, a1 - 2 * EPS)));
        const win = [+b0.toFixed(3), +b1.toFixed(3)];
        const hit = hunks.filter(h => overlap(h.b, win, pad)).map(h => h.id);
        checks[n.id] = { status, window: win, hunks: hit, changed: hit.length > 0 };
        if (status !== 'declined') windows.push({ id: n.id, win });
    }
    const marked = hunks.map(h => {
        const by = windows.filter((x) => overlap(h.b, x.win, pad)).map((x) => x.id);
        return { ...h, notes: by, inScope: by.length > 0 };
    });
    return { checks, hunks: marked };
}
