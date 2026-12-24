import type { Box, Director } from '../types/review.js';
import type { Change, Hunk, Segment } from '../types/comparison.js';
import type { Geometry, CompareApi } from '../types/player.js';
import { reviewLanes } from './vk-review-inspector.js';
import { reviewer, shortTime } from './vk-review-dom.js';
import { msg } from './vk-review-i18n.mjs';
/**
 * The compare view of the review page: this round beside the round before it.
 *
 * The page's own iframe keeps showing the film under review ("现在"). When comparing, a second iframe shows the
 * checkpoint the previous round was reviewed from ("上一轮"), served on the same origin under /__vk/tree/<id>/, and is
 * driven to the same moment of the film on every frame (hooks.frame). "The same moment" goes through the alignment
 * table of the diff: when a shot got longer, later shots are compared with themselves, not with what used to be on
 * screen at that second.
 *
 * Four ways to look: 切换 (one picture, X flips), 并排, 划变 (a divider to drag), 差异 (the two pictures subtracted).
 * What changed comes from /__vk/diff (scripts/lib/diff-job.mjs). summarizeChanges turns it into the rows of the 改动 tab,
 * which are also the marks on the axis, what N / Shift+N walk and what L loops. Each answered note of the previous round
 * gets 看前后, or 没看到变化 when nothing changed where it pointed.
 *
 * The clock, the sound and the notes stay the page's: time is always this round's film time.
 */
const css = `
#cmp-toggle { white-space: nowrap; display: inline-flex; align-items: center; gap: 6px; }
#cmp-toggle[aria-pressed="true"] { background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent-l); }
#cmp-toggle .n { font: 12px var(--mono); color: var(--accent-l); }
/* Equal sides keep the walk buttons in place while the modes bring their own controls. */
#cmp-row { flex: none; display: grid; grid-template-columns: minmax(max-content, 1fr) auto minmax(max-content, 1fr); align-items: center; gap: 8px 12px; padding: 12px 20px 0; font-size: 13px; }
#cmp-row > :first-child { display: flex; gap: 12px; }
#cmp-row > :last-child { justify-self: end; }
@media (max-width: 1000px) { #cmp-row { display: flex; flex-wrap: wrap; } }
#cmp-row .seg { display: inline-flex; gap: 2px; padding: 2px; border-radius: 8px; background: var(--panel); box-shadow: inset 0 0 0 1px var(--line); }
#cmp-row .seg button { height: 28px; padding: 0 12px; border: 0; border-radius: 6px; background: transparent; color: var(--dim); white-space: nowrap; }
#cmp-row .seg button:hover { color: var(--ink); }
#cmp-row .seg button[aria-pressed="true"] { background: rgba(255,255,255,.14); color: var(--ink); }
#cmp-row .walk { display: inline-flex; align-items: center; }
#cmp-row .walk button, #cmp-row .tog { height: 28px; padding: 0 9px; border: 0; border-radius: 6px; background: transparent; color: var(--text); white-space: nowrap; }
#cmp-row .walk button:hover, #cmp-row .tog:hover { background: var(--hover); color: var(--ink); }
#cmp-row .walk span { min-width: 76px; text-align: center; color: var(--ink); font-variant-numeric: tabular-nums; white-space: nowrap; }
#cmp-row .tog[aria-pressed="true"] { color: var(--accent-l); background: color-mix(in srgb, var(--accent) 16%, transparent); }
#frame-old { position: absolute; left: 0; top: 0; border: 0; transform-origin: 0 0; background: #000; }
#box.cmp-flip.side-old #frame, #box.cmp-flip.side-new #frame-old { visibility: hidden; }
#box.cmp-diff #frame { mix-blend-mode: difference; }
#box.cmp-diff.boost { filter: brightness(3.2) contrast(1.15); }
.cmp-badge { position: absolute; z-index: 6; top: 8px; padding: 2px 8px; border-radius: 999px; background: rgba(8,9,10,.94); box-shadow: 0 0 0 1px rgba(255,255,255,.1); color: #d0d3d8; font: 12px/1.6 var(--sans); pointer-events: none; white-space: nowrap; }
.cmp-badge.new { color: #f7f8f8; }
.cmp-badge.old { color: var(--accent-l); }
#cmp-divider { position: absolute; z-index: 7; top: 0; bottom: 0; width: 17px; margin-left: -8px; cursor: ew-resize; touch-action: none; }
#cmp-divider::before { content: ''; position: absolute; left: 8px; top: 0; bottom: 0; width: 1px; background: rgba(247,248,248,.85); box-shadow: 0 0 0 1px rgba(0,0,0,.5); }
#cmp-divider::after { content: '‹ ›'; position: absolute; left: -6px; top: 50%; width: 29px; height: 20px; margin-top: -10px; border-radius: 999px; background: rgba(247,248,248,.92); color: #08090a; font: 11px/20px var(--sans); text-align: center; }
.cmp-region { position: absolute; z-index: 5; pointer-events: none; box-sizing: border-box; border: 1px dashed rgba(255,199,158,.9); box-shadow: 0 0 0 1px rgba(0,0,0,.6); border-radius: 2px; }
#cmp-wait { position: absolute; z-index: 8; left: 50%; bottom: 10px; transform: translateX(-50%); padding: 3px 10px; border-radius: 999px; background: rgba(8,9,10,.82); color: var(--dim); font-size: 12px; pointer-events: none; }
#cmp-pane { flex: 1; min-height: 0; overflow: auto; padding: 0 12px 16px; font-size: 13px; line-height: 20px; }
.cmp-head { padding: 12px 8px 8px; }
.cmp-head h2 { margin: 0; font-size: 15px; line-height: 22px; font-weight: 600; color: var(--ink); }
.cmp-head p { margin: 4px 0 0; color: var(--dim); }
.cmp-head p.out, .cmp-item .out { color: var(--accent-l); }
.cmp-item .out { display: inline-block; }
.cmp-head p.err { color: var(--warn); }
.cmp-group { margin: 12px 8px 2px; font-size: 12px; font-weight: 500; color: var(--dim); }
.cmp-group .out { font-weight: 400; color: var(--accent-l); }
.cmp-item { border-radius: 8px; overflow-wrap: anywhere; }
.cmp-item:hover { background: var(--soft); }
.cmp-item.cur { background: color-mix(in srgb, var(--accent) 16%, transparent); }
.cmp-go, .cmp-quiet { display: grid; grid-template-columns: 44px minmax(0, 1fr) auto; gap: 0 8px; width: 100%; padding: 8px; }
.cmp-go { border: 0; background: transparent; text-align: left; border-radius: 8px; color: var(--dim); }
.cmp-go:hover { color: var(--dim); }
.cmp-go .t, .cmp-quiet .t { font: 12px/20px var(--mono); }
.cmp-go .k { color: var(--ink); }
.cmp-go .s { font-size: 12px; white-space: nowrap; }
.cmp-go .d { grid-column: 2 / -1; }
.cmp-item.cur .cmp-go .d { color: var(--text); }
.cmp-quiet { color: var(--dim); }
.cmp-body { padding: 0 8px 8px 60px; }
/* Closed rows show the first wording only as it reads now. */
.cmp-item:not(.cur) :is(.more, .was), .cmp-item:not(.cur) .cmp-body:not(:has(> p)) { display: none; }
.cmp-body p { margin: 0 0 4px; color: var(--text); }
.cmp-body p.gone { color: var(--dim); }
.cmp-body p s { color: var(--dim); }
.cmp-body p ins { color: var(--ink); text-decoration: none; background: color-mix(in srgb, var(--accent) 24%, transparent); border-radius: 3px; }
.cmp-item:not(.cur) .cmp-body p:not(.was) { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.cmp-body p.for, .cmp-body p.quote, .cmp-item:not(.cur) .cmp-body p.for { color: var(--dim); display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
.cmp-body button { height: 26px; padding: 0 10px; font-size: 12px; background: transparent; }
.cmp-foot { margin: 16px 8px 0; padding-top: 12px; border-top: 1px solid var(--line); color: var(--dim); }
.cmp-layers { display: flex; flex-wrap: wrap; gap: 6px; margin: 4px 0 12px; }
.cmp-layers button { padding: 3px 9px; font-size: 12px; background: transparent; }
.cmp-layers button[aria-pressed="true"] { color: var(--ink); background: var(--hover); }
.cmp-files summary { cursor: pointer; }
.cmp-files summary:hover { color: var(--ink); }
.cmp-files ul { margin: 6px 0 0; padding: 0; list-style: none; font: 12px/1.7 var(--mono); overflow-wrap: anywhere; }
.prev-row .cmp-watch { margin-left: 6px; padding: 0 8px; font-size: 12px; }
.prev-row .cmp-silent { color: var(--warn); background: color-mix(in srgb, var(--warn) 14%, transparent); font-weight: 500; font-size: 12px; border-radius: 4px; padding: 1px 6px; margin-left: 6px; white-space: nowrap; }
`;

const MODES = [['flip', msg('compare.flip')], ['side', msg('compare.side')], ['wipe', msg('compare.wipe')], ['diff', msg('compare.diff')]];

/** This round's film time → the previous round's (the alignment table of the diff; mirrors toAOrNear in lib/diff.mjs). */
export function mapToOld(segs: Segment[], tB: number) {
    if (!segs?.length) return tB;
    let t = 0;
    for (const s of segs) {
        if (s.b && tB >= s.b[0] - EPS && tB < s.b[1] - EPS) {
            if (!s.a) return t;
            if (s.kind === 'replaced') return s.a[0] + Math.min(s.a[1] - s.a[0], tB - s.b[0]);
            return s.a[0] + (tB - s.b[0]) * ((s.a[1] - s.a[0]) / (s.b[1] - s.b[0]));
        }
        if (s.a) t = s.a[1];
    }
    return t;
}

/* ---------------------------------------------------------------- what changed, in words a reviewer can read */

type Say = (key: string, ...args: unknown[]) => string;
interface Named { start: number; end: number; label?: string }
/** The film under review as its own timeline describes it, in film seconds. Anything unknown is left empty. */
export interface FilmParts { shots: (Named & { id?: string })[]; chapters: Named[]; lines: { start: number; end: number; text: string }[] }
/** The parts of a diff the summary reads: the stored result, with or without the notes it was checked against. */
export interface DiffInput {
    align: Segment[];
    hunks: (Hunk & { notes?: string[] })[];
    checks?: Record<string, { status: string; window: number[] }>;
    /** The notes the hunks were linked to, at their time in the round before. */
    notes?: Record<string, { t: number }>;
    layers?: Record<string, { hunks: { b: number[] }[] }>;
    durations?: { a: number; b: number };
}
export type Fact =
    | { kind: 'voice'; how: 'edited' | 'added' | 'removed'; items: Change[] }
    | { kind: 'text' | 'subs' | 'chapter' | 'line'; items: Change[] }
    | { kind: 'picture' }
    /** The picture changed somewhere in the hunk, and this is one of the places it can be. */
    | { kind: 'maybe' }
    /** `over`: the shot this happened in, when it runs longer than the row. */
    | { kind: 'length'; delta: number; over?: number[] }
    | { kind: 'swap'; seconds: number }
    | { kind: 'retake'; items: Change[] }
    | { kind: 'sound'; items: Change[] };
export interface ChangeRow {
    id: string; hunk: string; start: number; end: number;
    type: 'changed' | 'added' | 'removed' | 'replaced';
    facts: Fact[];
    /** added: the chapter it opens (`fresh`) or was put into. */
    chapter?: string; fresh?: boolean;
    /** removed and replaced: the old part, in the seconds of the round before. */
    old?: number[];
    /** Shot names, or just how many when only the cuts are known. */
    shots: string[]; shotCount: number;
    /** The hunk has a changed picture and the diff does not say whether it is in this row. */
    pictureUnplaced: boolean;
    regions?: Box[]; approx?: boolean;
    /** Notes of the round before whose window this row falls in. */
    notes: string[]; outside: boolean;
    quote?: string;
}
export interface QuietRow { start: number; end: number; kind: 'same' | 'sound' | 'layers'; layers: string[]; shotCount: number }
export interface ChangeSummary {
    rows: ChangeRow[]; quiet: QuietRow[];
    durations: { a: number; b: number };
    /** Found all over the film, so said once instead of row by row. */
    everywhere: { retakes: number; sound: boolean };
}

const EPS = 1e-3;
const LONG_PART = 20;   // seconds: a stretch longer than this is split at the edits inside it
const CALM = 3;         // edits closer than this read as one
const JOIN_GAP = 0.6;   // as in lib/diff.mjs: findings further apart than this never share a hunk
const SLIVER = 0.5;     // a swapped piece shorter than this is rounding at a cut or the film's end
const QUIET_MIN = 10;   // an unchanged stretch worth its own line
const cut = (a: number[], b: number[]) => Math.min(a[1], b[1]) - Math.max(a[0], b[0]);
const lengthOf = (part?: number[]) => part ? part[1] - part[0] : 0;
const span = (items: { b: number[] }[]) => [Math.min(...items.map(i => i.b[0])), Math.max(...items.map(i => i.b[1]))];
/** The parts of [from, to] that no span covers. */
function gaps([from, to]: number[], spans: number[][]) {
    const out: number[][] = [];
    let at = from;
    for (const [s, e] of [...spans].sort((x, y) => x[0] - y[0])) {
        if (s > at) out.push([at, Math.min(s, to)]);
        at = Math.max(at, e);
        if (at >= to) break;
    }
    if (at < to) out.push([at, to]);
    return out.filter(([s, e]) => e > s);
}

const isRetake = (d: Change) => d.kind === 'voice' && d.before == null && d.after == null;
const isQuiet = (d: Change) => d.kind === 'audio' || isRetake(d);
const isWording = (d: Change) => d.kind === 'voice' && !isRetake(d);

const durationsOf = ({ align, durations }: DiffInput) => durations ?? {
    a: Math.max(0, ...align.map(s => s.a?.[1] ?? 0)), b: Math.max(0, ...align.map(s => s.b?.[1] ?? 0)),
};

/**
 * Turn the hunks of a diff into rows a reviewer reads top to bottom. A hunk joins everything that touches in time, so
 * one can span the whole film; the alignment table takes it apart again: added parts by chapter, removed and replaced
 * parts on their own, and long kept parts at the edits inside them. Rows never overlap, except that a removed part is a
 * point in this round and shares its start with whatever follows.
 *
 * Only what the diff records is stated. It does not say where inside a hunk the picture changed. What no other finding
 * covers must be a picture change, or the hunk would have ended there; elsewhere it stays a possibility.
 */
export function summarizeChanges(diff: DiffInput, parts: FilmParts, layer = 'local'): ChangeSummary {
    const { align } = diff;
    const hunks = layer === 'local' ? diff.hunks : (diff.layers?.[layer]?.hunks ?? []) as DiffInput['hunks'];
    const durations = durationsOf(diff);
    const all = hunks.flatMap(h => h.details);
    const retakes = all.filter(isRetake);
    let everywhere = { retakes: 0, sound: false };
    if (layer === 'local') {
        const spoken = Math.max(parts.lines.length, new Set(hunks.flatMap(h => h.targets.voice)).size);
        const [first, last] = retakes.length ? span(retakes) : [0, 0];
        const mostLines = retakes.length >= 5 && retakes.length >= spoken / 2 && last - first >= durations.b / 2;
        const kept = align.reduce((n, s) => n + (s.a && s.b ? s.b[1] - s.b[0] : 0), 0);
        const sounding = all.filter(d => d.kind === 'audio');
        const heard = kept - gaps([0, durations.b], [...sounding.map(d => d.b), ...align.filter(s => !s.a).map(s => s.b!)]).reduce((n, [s, e]) => n + e - s, 0);
        everywhere = { retakes: mostLines ? retakes.length : 0, sound: sounding.length > 0 && (mostLines || heard >= kept * .6) };
    }
    let rows = split(everywhere);
    // When the sound is all that changed, it is the news and gets its rows.
    if (!rows.length && (everywhere.retakes || everywhere.sound)) rows = split(everywhere = { retakes: 0, sound: false });

    const windows = Object.entries(diff.checks ?? {});
    for (const [id, { status, window: [from, to] }] of windows) {
        if (status === 'declined') continue;
        // The question of checkNotes in lib/diff.mjs, asked of the rows: a hunk over the whole film would answer every
        // note. Its margin of a second only counts where the window itself has no change, or it would claim the neighbours.
        const point = to - from < EPS;
        const gone = point ? rows.filter(r => r.type === 'removed' && Math.abs(r.start - from) < .01) : [];
        const at = diff.notes?.[id]?.t;
        const hit = gone.length ? gone : rows.filter(r => point ? from >= r.start - EPS && from < r.end - EPS
            // A part removed where the window begins is the note's only if the note was written on it.
            : r.type === 'removed' && Math.abs(r.start - from) < .01 ? at != null && at >= r.old![0] && at < r.old![1]
            : cut([r.start, r.end], [from, to]) > EPS);
        for (const r of hit.length ? hit : rows.filter(r => cut([r.start, r.end], [from - 1, to + 1]) > 0)) r.notes.push(id);
    }
    for (const row of rows) row.outside = windows.length > 0 && !row.notes.length;
    return { rows, quiet: layer === 'local' ? quietParts() : [], durations, everywhere };

    function split(lifted: typeof everywhere) {
        return hunks.flatMap(h => {
            // The other layers are single kinds of difference with nothing to take apart.
            const out = layer === 'local' ? rowsOf(h, lifted) : [make(h, 'changed', h.b, facts(h.details))];
            const hasPicture = h.kinds.includes('picture');
            if (hasPicture) {
                const compared = out.filter(r => r.type === 'changed');
                if (out.length === 1 && compared.length) {
                    out[0].facts = [...out[0].facts.filter(f => f.kind !== 'maybe' && f.kind !== 'picture'), { kind: 'picture' }];
                    out[0].regions = h.regions;
                } else for (const r of compared) r.pictureUnplaced = !has(r, 'picture') && !has(r, 'maybe');
            }
            out.forEach((r, i) => {
                r.id = out.length > 1 ? h.id + '.' + (i + 1) : h.id;
                r.facts.sort((x, y) => ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind));
                if (h.approx && out.length === 1 && has(r, 'length')) r.approx = true;
            });
            return out;
        });
    }

    function make(h: Hunk, type: ChangeRow['type'], [start, end]: number[], facts: Fact[] = []): ChangeRow {
        const shots = type === 'removed' ? [] : parts.shots.filter(s => cut([s.start, s.end], [start, end]) >= Math.min(s.end - s.start, end - start) / 2);
        return {
            id: h.id, hunk: h.id, start, end, type, facts, pictureUnplaced: false, notes: [], outside: false,
            shots: shots.flatMap(s => s.id ?? []), shotCount: shots.length,
            quote: type === 'removed' ? undefined : parts.lines.find(l => cut([l.start, l.end], [start, end]) > Math.min(.5, (end - start) / 2))?.text,
        };
    }

    function rowsOf(h: Hunk, lifted: typeof everywhere) {
        const out: ChangeRow[] = [];
        const own = h.details.filter(d => !(d.kind === 'shots' || (d.kind === 'timing' && d.track === 'shots')) &&
            !(lifted.retakes && isRetake(d)) && !(lifted.sound && d.kind === 'audio'));
        const left = new Set(own);
        const take = (test: (d: Change) => boolean) => { const got = own.filter(d => left.has(d) && test(d)); for (const d of got) left.delete(d); return got; };
        /** The structural finding this segment left in the hunk; a layer's hunks have none. */
        const finding = (s: Segment) => h.details.find(d => (d.kind === 'shots' || d.kind === 'timing' && d.track === 'shots') &&
            (s.a ? !!d.a && Math.abs(d.a[0] - s.a[0]) < .01 && Math.abs(d.a[1] - s.a[1]) < .01 : !d.a && Math.abs(d.b[0] - s.b![0]) < .01));
        // Sound runs on across cuts, so it counts wherever it is heard, and always where most of it is: a click is short.
        const home = new Map(own.filter(d => d.kind === 'audio').map(d => [d, align.reduce<Segment | undefined>((best, s) =>
            s.b && cut(d.b, s.b) > (best?.b ? cut(d.b, best.b) : EPS) ? s : best, undefined)]));
        let at = 0;
        for (const s of align) {
            if (s.kind === 'removed') {
                const found = finding(s);
                if (found) {
                    // What went with it is filed at the same instant, with no wording for this round.
                    const gone = take(d => d.before != null && d.after == null && Math.abs(d.b[0] - at) < .01);
                    // The subtitles and the names on screen went with the shots; which words were spoken is worth knowing.
                    const row = make(h, 'removed', found.b, wordingFacts(gone.filter(d => d.kind === 'voice' || d.kind === 'chapter')));
                    row.old = s.a;
                    row.shots = found.ids ?? []; row.shotCount = row.shots.length;
                    row.quote = gone.find(isWording)?.before;
                    out.push(row);
                }
                continue;
            }
            const b = s.b!;
            at = b[1];
            const part = [Math.max(b[0], h.b[0]), Math.min(b[1], h.b[1])];
            if (part[1] - part[0] <= EPS) continue;
            const inside = (d: Change) => d.b[0] >= b[0] - .005 && d.b[0] < b[1] - .005;
            const found = finding(s);
            if (s.kind === 'added') { if (found) { take(inside); out.push(...addedRows(h, b, found.ids ?? [])); } continue; }
            if (s.kind === 'replaced') {
                if (!found) continue;
                const row = make(h, 'replaced', b, wordingFacts(take(inside)));
                row.old = s.a;
                out.push(row);
                continue;
            }
            const sound = [...home].filter(([d, most]) => most === s || cut(d.b, part) > .3).map(([d]) => d);
            const details = [...take(d => d.kind !== 'audio' && inside(d)), ...sound];
            const delta = found?.kind === 'timing' ? found.delta ?? 0 : 0;
            out.push(...keptRows(h, s, part, details, delta));
        }
        return absorb(out, h, own.length > 0);
    }

    function addedRows(h: Hunk, b: number[], ids: string[]) {
        const named = h.details.filter(d => d.kind === 'chapter' && d.after != null);
        const chapters: Named[] = parts.chapters.length ? parts.chapters
            : named.map((d, i) => ({ start: d.b[0], end: named[i + 1]?.b[0] ?? durations.b, label: d.after }));
        const starts = [b[0], ...chapters.map(c => c.start).filter(t => t > b[0] + SLIVER && t < b[1] - SLIVER), b[1]];
        return starts.slice(0, -1).map((start, i) => {
            const row = make(h, 'added', [start, starts[i + 1]]);
            const chapter = chapters.find(c => start >= c.start - SLIVER && start < c.end - SLIVER);
            row.chapter = chapter?.label;
            // A new opening shot in an old chapter is not a new chapter: its name must be new and all of it added.
            row.fresh = !!chapter && Math.abs(chapter.start - start) < SLIVER && chapter.end <= b[1] + SLIVER && named.some(d => d.after === chapter.label);
            if (!parts.shots.length && starts.length === 2) { row.shots = ids; row.shotCount = ids.length; }
            return row;
        });
    }

    function keptRows(h: Hunk, s: Segment, part: number[], details: Change[], delta: number) {
        const pictured = h.kinds.includes('picture');
        const picture = pictured ? gaps(part, h.details.map(d => d.b)).filter(([x, y]) =>
            y - x > JOIN_GAP + .01 || (y - x > .02 && (x <= h.b[0] + EPS || y >= h.b[1] - EPS))) : [];
        const length: Fact[] = Math.abs(delta) >= .05 ? [{ kind: 'length', delta }] : [];
        const maybe = (free: number[]) => pictured && free[1] - free[0] >= CALM ? [make(h, 'changed', free, [{ kind: 'maybe' }])] : [];
        if (!details.length && !picture.length && !length.length) return maybe(part);
        const seen: Fact[] = picture.length ? [{ kind: 'picture' }] : [];
        const whole = () => [make(h, 'changed', part, [...length, ...facts(details), ...seen])];
        if (part[1] - part[0] <= LONG_PART) return whole();
        // A chapter name is filed at the instant it appears; that alone is no place to split a shot.
        const names = details.filter(d => d.kind === 'chapter'), edits = details.filter(d => d.kind !== 'chapter');
        if (!edits.length) return length.length || names.length ? whole() : [make(h, 'changed', [picture[0][0], picture.at(-1)![1]], seen)];

        const clusters: Change[][] = [];
        for (const d of [...edits].sort((x, y) => x.b[0] - y.b[0])) {
            const last = clusters.at(-1);
            if (last && d.b[0] - span(last)[1] <= CALM) last.push(d); else clusters.push([d]);
        }
        const spans = clusters.map(c => { const [x, y] = span(c); return [Math.max(part[0], x), Math.min(part[1], y)]; });
        if (spans.reduce((n, [x, y]) => n + y - x, 0) >= .6 * (part[1] - part[0])) return whole();
        const rows = clusters.map((c, i) => make(h, 'changed', spans[i], facts(c)));
        // Between two edits, all the picture changes read as one.
        const between = new Map<number, number[]>();
        for (const g of picture) for (const free of gaps(g, spans)) {
            const i = spans.filter(([x]) => x < free[0]).length, known = between.get(i);
            between.set(i, known ? [known[0], free[1]] : free);
        }
        for (const [i, free] of between) {
            const beside = [rows[i - 1], rows[i]].find(r => r && cut([r.start - CALM, r.end + CALM], free) >= free[1] - free[0]);
            if (!beside) rows.push(make(h, 'changed', free, [{ kind: 'picture' }]));
            else if (!has(beside, 'picture')) beside.facts.push({ kind: 'picture' });
        }
        for (const free of gaps(part, rows.map(r => [r.start, r.end]))) rows.push(...maybe(free));
        rows.sort((x, y) => x.start - y.start);
        for (const d of names) {
            const row = rows.find(r => d.b[0] < r.end + CALM && !has(r, 'maybe')) ?? rows[0];
            const known = row.facts.find(f => f.kind === 'chapter');
            if (known?.kind === 'chapter') known.items.push(d); else row.facts.push({ kind: 'chapter', items: [d] });
        }
        if (length.length) (rows.find(r => !has(r, 'maybe')) ?? rows[0]).facts.push({ kind: 'length', delta, over: s.b! });
        return rows;
    }

    /** Pieces too short to see are told with the row they touch; neighbours that say the same become one. */
    function absorb(rows: ChangeRow[], h: Hunk, news: boolean) {
        const out: ChangeRow[] = [];
        const isSliver = (r: ChangeRow) => r.type !== 'changed' && !r.fresh && lengthOf(r.old) < SLIVER && (r.type === 'removed' || r.end - r.start < SLIVER);
        for (const r of rows) {
            const last = out.at(-1);
            if (last && has(last, 'maybe') && has(r, 'maybe') && r.start - last.end < SLIVER) {
                out[out.length - 1] = make(h, 'changed', [last.start, r.end], last.facts);
                continue;
            }
            if (!isSliver(r) || !last || r.start - last.end > SLIVER) { out.push(r); continue; }
            last.end = Math.max(last.end, r.end);
            const known = last.facts.find(f => f.kind === 'swap');
            const seconds = Math.max(lengthOf(r.old), r.type === 'removed' ? 0 : r.end - r.start);
            if (known) known.seconds += seconds; else last.facts.push({ kind: 'swap', seconds });
        }
        // Never drop a finding this function has no rule for.
        if (!out.length && (news || !h.details.some(isQuiet))) out.push(make(h, 'changed', h.b, h.kinds.includes('picture') ? [...facts(h.details), { kind: 'picture' }] : facts(h.details)));
        return out;
    }

    function quietParts() {
        const { b } = durations, least = Math.min(QUIET_MIN, b / 10);
        const layers = Object.entries(diff.layers ?? {});
        const busy = rows.map(r => [r.start, r.end]);
        const shotCount = (free: number[]) => parts.shots.filter(s => s.start >= free[0] - .1 && s.end <= free[1] + .1).length;
        const calm: QuietRow[] = gaps([0, b], [...busy, ...hunks.map(h => h.b)]).map(free => {
            const names = layers.filter(([, l]) => l.hunks.some(h => cut(h.b, free) > EPS)).map(([name]) => name);
            return { start: free[0], end: free[1], kind: names.length ? 'layers' : 'same', layers: names, shotCount: shotCount(free) };
        });
        for (const h of hunks) for (const free of gaps(h.b, busy)) {
            if (!h.kinds.includes('picture')) calm.push({ start: free[0], end: Math.min(free[1], b), kind: 'sound', layers: [], shotCount: shotCount(free) });
        }
        return calm.filter(q => q.end - q.start >= least).sort((x, y) => x.start - y.start);
    }
}

const ORDER: Fact['kind'][] = ['voice', 'text', 'picture', 'maybe', 'length', 'chapter', 'subs', 'line', 'retake', 'sound', 'swap'];
const has = (row: ChangeRow, kind: Fact['kind']) => row.facts.some(f => f.kind === kind);

function wordingFacts(details: Change[]): Fact[] {
    const spoken = details.filter(isWording);
    const of = (how: 'edited' | 'added' | 'removed', test: (d: Change) => boolean): Fact[] => {
        const items = spoken.filter(test);
        return items.length ? [{ kind: 'voice', how, items }] : [];
    };
    const pick = (kind: 'text' | 'subs' | 'chapter', name: string): Fact[] => {
        let items = details.filter(d => d.kind === name);
        // Subtitles follow the voice: they are news only where the spoken line stayed the same.
        if (kind === 'subs') items = items.filter(d => !spoken.some(v => cut([v.b[0] - 1, v.b[1] + 1], d.b) > 0));
        return items.length ? [{ kind, items }] : [];
    };
    return [
        ...of('edited', d => d.before != null && d.after != null), ...of('added', d => d.before == null), ...of('removed', d => d.after == null),
        ...pick('text', 'text'), ...pick('chapter', 'chapter'), ...pick('subs', 'subtitle'),
    ];
}
function facts(details: Change[]): Fact[] {
    const retake = details.filter(isRetake), line = details.filter(d => d.kind === 'timing');
    // A line that was rewritten or recorded again sounds different: only other changes of sound are news.
    const voice = [...details.filter(isWording), ...retake];
    const sound = details.filter(d => d.kind === 'audio' && !voice.some(v => cut([v.b[0] - 1, v.b[1] + 1], d.b) > 0));
    return [
        ...wordingFacts(details),
        ...(line.length ? [{ kind: 'line' as const, items: line }] : []),
        ...(retake.length ? [{ kind: 'retake' as const, items: retake }] : []),
        ...(sound.length ? [{ kind: 'sound' as const, items: sound }] : []),
    ];
}

const amount = (seconds: number, say: Say) => {
    const s = Math.abs(seconds);
    return s >= 60 ? say(Math.round(s) % 60 ? 'changes.minutes' : 'changes.wholeMinutes', Math.floor(Math.round(s) / 60), Math.round(s) % 60) : say('changes.seconds', s >= 10 ? Math.round(s) : +s.toFixed(1));
};

const how = (items: Change[]) => items.every(d => d.before == null) ? 'added' : items.every(d => d.after == null) ? 'removed' : 'edited';
function phrase(f: Fact, say: Say) {
    switch (f.kind) {
        case 'voice': return say('changes.voice.' + (f.how === 'edited' && f.items.every(d => !wordEdit(d.before!, d.after!)) ? 'rewritten' : f.how), f.items.length);
        case 'text': case 'subs': return say('changes.' + f.kind + '.' + how(f.items), f.items.length);
        case 'length': return f.over ? say(f.delta > 0 ? 'changes.partLonger' : 'changes.partShorter', amount(f.delta, say), shortTime(f.over[0]), shortTime(f.over[1]))
            : say(f.delta > 0 ? 'changes.longer' : 'changes.shorter', amount(f.delta, say));
        case 'swap': return say('changes.swap', +f.seconds.toFixed(1) || .1);
        case 'chapter': {
            const [only] = f.items;
            if (f.items.length === 1 && only.before != null && only.after != null) return say('changes.chapterNow', only.before, only.after);
            return say(how(f.items) === 'removed' ? 'changes.goneChapters' : 'changes.chapter', f.items.length);
        }
        // One finding on its own already has words, with the amount in them.
        case 'sound': case 'line': return f.items.length === 1 ? f.items[0].what : say('changes.' + f.kind);
        case 'picture': case 'maybe': return say('changes.' + f.kind);
        default: return say('changes.' + f.kind, f.items.length);
    }
}

/** The one thing to know about a row, then everything else that happened there. */
export function describeRow(row: ChangeRow, say: Say = msg) {
    const rest = row.facts.map(f => phrase(f, say)), length = row.end - row.start;
    let title;
    if (row.type === 'added') {
        title = row.fresh ? row.chapter! : say('changes.addedPart', amount(length, say));
        if (!row.fresh && row.chapter) rest.unshift(say('changes.inChapter', row.chapter));
    } else if (row.type === 'removed') title = say('changes.removedPart', amount(lengthOf(row.old), say));
    else if (row.type === 'replaced') { title = say('changes.replacedPart'); rest.unshift(say('changes.wasNow', amount(lengthOf(row.old), say), amount(length, say))); }
    else title = rest.shift() ?? say('changes.unnamed');
    return { title, rest };
}
/** The same row where nothing around it says that it is new: the axis, the summary. */
export const rowTitle = (row: ChangeRow, say: Say = msg) => {
    const { title } = describeRow(row, say);
    return row.fresh ? say('changes.newChapter', title) : title;
};

/** What the whole comparison comes to: one line to read first, then the figures behind it. */
export function describeSummary({ rows, quiet, durations, everywhere }: ChangeSummary, say: Say = msg) {
    const { a, b } = durations, details = rows.flatMap(r => r.facts);
    const lines = (how: string) => details.reduce((n, f) => n + (f.kind === 'voice' && f.how === how ? f.items.length : 0), 0);
    const chapters = details.flatMap(f => f.kind === 'chapter' ? f.items : []);
    const fresh = rows.filter(r => r.fresh).length, gone = chapters.filter(c => c.after == null).length;
    const open = rows.filter(r => has(r, 'maybe')).length, sure = rows.length - open, others = sure - fresh;
    const touched = rows.filter(r => !has(r, 'maybe')).reduce((n, r) => n + (r.type === 'added' ? 0 : r.end - r.start), 0);
    const calm = quiet[0]?.kind === 'same' && quiet[0].start < EPS ? quiet[0] : undefined;

    let title;
    const tail = (when: '' | 'later') => fresh ? say(when ? 'changes.laterNewChapters' : 'changes.newChapters', fresh) : say(when ? 'changes.laterMany' : 'changes.many', sure);
    if (rows.length === 1 && !everywhere.retakes && !everywhere.sound) title = say('changes.one', rowTitle(rows[0], say));
    else if (calm) title = say('changes.before', shortTime(calm.end), tail('later'));
    else if (touched >= b * .85) title = say('changes.allOver');
    else title = tail('');
    if (open) title = sure ? title + say('changes.comma') + say('changes.toCheck', open) : say('changes.onlyToCheck', open);

    const about: string[] = [];
    if (shortTime(a) !== shortTime(b)) {
        // One row can account for nearly all of the difference; then say which.
        const gain = (r: ChangeRow) => r.type === 'removed' ? -lengthOf(r.old) : r.type === 'changed' ? r.facts.reduce((n, f) => n + (f.kind === 'length' ? f.delta : 0), 0) : r.end - r.start - lengthOf(r.old);
        const main = rows.length > 1 && !fresh && rows.find(r => Math.abs(gain(r) - (b - a)) <= .2 * Math.abs(b - a));
        about.push(main ? say('changes.lengthMostly', shortTime(a), shortTime(b), shortTime(main.start)) : say('changes.length', shortTime(a), shortTime(b)));
    }
    if (fresh && others) about.push(say('changes.others', others));
    const voice = (['edited', 'added', 'removed'] as const).filter(how => lines(how)).map(how => say('changes.lines.' + how, lines(how)));
    if (voice.length) about.push(say('changes.voiceLines', voice.join(say('changes.comma'))));
    const renamed = chapters.filter(c => c.before != null && c.after != null).length;
    const named = [...(renamed ? [say('changes.renamed', renamed)] : []), ...(gone ? [say('changes.goneChapters', gone)] : [])];
    if (named.length) about.push(say('changes.sentence', named.join(say('changes.comma'))));
    if (everywhere.retakes) about.push(say('changes.retakesEverywhere', everywhere.retakes));
    else if (everywhere.sound) about.push(say('changes.soundEverywhere'));
    const unplaced = rows.filter(r => r.pictureUnplaced).length;
    if (unplaced) about.push(say('changes.pictureUnplaced', unplaced));
    const outside = rows.filter(r => r.outside).length;
    return { title, about, outside: !outside ? '' : outside === rows.length ? say('changes.allOutside') : say('changes.outside', outside) };
}

export type Piece = { type: 'same' | 'old' | 'new'; text: string };
/** The words that differ between two versions of a line with a little around them; null when it was rewritten. */
export function wordEdit(before: string, after: string): Piece[] | null {
    const split = (s: string) => s.match(/[\p{Script=Latin}\p{N}]+|./gsu) ?? [];
    const a = split(before), b = split(after);
    if (!a.length || !b.length || a.length * b.length > 1e6) return null;
    const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
        table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
    if (2 * table[0][0] < .5 * (a.length + b.length)) return null;
    const runs: { same: string[]; old: string; new: string }[] = [{ same: [], old: '', new: '' }];
    for (let i = 0, j = 0; i < a.length || j < b.length;) {
        const last = runs.at(-1)!;
        if (i < a.length && j < b.length && a[i] === b[j]) {
            if (last.old || last.new) runs.push({ same: [a[i]], old: '', new: '' }); else last.same.push(a[i]);
            i++; j++;
        } else if (j >= b.length || (i < a.length && table[i + 1][j] >= table[i][j + 1])) last.old += a[i++];
        else last.new += b[j++];
    }
    // One word kept between two edits is chance: read them as one.
    const merged: typeof runs = [];
    for (const run of runs) {
        const last = merged.at(-1), kept = run.same.join('');
        if (last && run.same.length < 3 && (run.old || run.new)) { last.old += kept + run.old; last.new += kept + run.new; } else merged.push(run);
    }
    const around = 8;
    return merged.flatMap((run, i): Piece[] => {
        const { length } = run.same, text = run.same.join('');
        const from = i ? around : 0, to = run.old || run.new ? around : 0;
        const kept = length <= from + to + 2 ? text : run.same.slice(0, from).join('') + '…' + (to ? run.same.slice(-to).join('') : '');
        return [
            ...(kept ? [{ type: 'same' as const, text: kept }] : []),
            ...(run.old ? [{ type: 'old' as const, text: run.old }] : []), ...(run.new ? [{ type: 'new' as const, text: run.new }] : []),
        ];
    });
}

export function mountCompare(api: CompareApi) {
    const { $ } = api;
    const style = document.createElement('style'); style.textContent = css; document.head.append(style);
    const el = <T extends keyof HTMLElementTagNameMap>(tag: T, cls?: string | null, text?: string | null) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
    const box = $('box'), toggle = $('cmp-toggle'), row = $('cmp-row');
    const pane = el('section'); pane.id = 'cmp-pane';
    // The tab row reads 意见 · 改动 · 口播 · 详情 whichever module arrives first.
    const tab = api.inspector.addTab('changes', msg('changes.tab'), pane, document.getElementById('record-tab') ? 'record' : 'inspect');
    tab.show(false);

    type Diff = ReturnType<typeof import('../scripts/lib/diff-job.mjs').withNotes>;
    interface State { status: string; pair?: { round: number }; diff?: Diff; reason?: string; progress?: number; failed?: boolean }
    let state: State;            // the last answer of /__vk/diff
    let diff: Diff | null = null;             // state.diff when ready
    let on = false, mode = 'flip', side = 'new', loop = false, alternate = false, boost = true, wipeAt = 0.5;
    let found: ChangeSummary | null = null;   // the diff of the open layer as rows
    let main: ChangeRow[] = [];               // the rows of the main layer, whichever is open
    let selected: ChangeRow | null = null;    // the row N / L act on
    let old: HTMLIFrameElement | null = null, oldD: Director | null = null, oldLast = -1, oldBusy: Promise<void> | null = null;   // the other version's iframe and director
    let geometry: Geometry | null = null, pollTimer = 0, audioIsOld = false;
    let layer = 'local';
    const rows = () => found?.rows || [];
    const available = () => ['local', 'motion', 'background', 'band'].filter(key =>
        key === 'local' ? diff?.hunks.length : diff?.layers?.[key]?.hunks.length);
    const roundName = (n: number) => msg('changes.round', n);
    const prevName = () => roundName(state?.pair?.round ?? api.round() - 1);
    const thisName = () => (api.round() === api.currentRound() ? msg('compare.now') : roundName(api.round()));

    /** The page plays the live film; the comparison read the copy kept when the round was opened. Its names may no longer fit. */
    const outdated = () => !!diff && api.round() === api.currentRound() && api.total() > 0 && Math.abs(durationsOf(diff).b - api.total()) > .5;
    /** Shots, chapters and narration of the film in the page, for naming what changed. */
    function filmParts(): FilmParts {
        if (outdated()) return { shots: [], chapters: [], lines: [] };
        const d = api.director(), sections = api.inspector.script();
        const lines = sections.flatMap(s => s.lines);
        if (!d) return { shots: [], chapters: [], lines };
        const info = api.frame.contentWindow?.__reviewDetails;
        const { lanes, primaryId } = reviewLanes(info, d.cuts || [], { lead: Number(d.lead || 0), sourceFps: d.fps, outputFps: api.perSec(), totalFrames: d.totalFrames }, [], []);
        const chapters = lanes.filter(l => l.kind === 'chapter').flatMap(l => l.clips);
        return {
            // Without a shot list the shots are only counted: their names would be made up.
            shots: lanes.filter(l => l.medium === 'video' && l.id === primaryId).flatMap(l => l.clips).map(c => ({ start: c.start, end: c.end, ...(info?.tracks && { id: c.id }) })),
            chapters: chapters.length ? chapters : sections.filter(s => s.label).map((s, i, all) => ({ start: s.start, end: all[i + 1]?.start ?? api.total(), label: s.label })),
            lines,
        };
    }
    function summarize() {
        const parts = filmParts();
        found = diff && summarizeChanges(diff, parts, layer);
        main = !diff ? [] : layer === 'local' ? rows() : summarizeChanges(diff, parts).rows;
        selected = rows().find(r => r.id === selected?.id) || null;
        lastRowKey = '';
        renderToggle(); renderPanel(); decoratePrevious(); publish(); renderRow(); drawRegions();
    }

    /* ---------------------------------------------------------------- data */
    const url = () => '/__vk/diff?' + new URLSearchParams({ page: api.page, round: String(api.round()), ...(Math.abs(api.speed - 1) > 1e-6 && { speed: String(Math.round(api.speed * 1e4) / 1e4) }) });
    let request = 0;
    async function load(start = false): Promise<void> {
        const mine = ++request;
        clearTimeout(pollTimer);
        // Before the film is there its length and its shots are unknown, and any comparison would look out of date.
        if (!api.ready() || !api.director()) { pollTimer = window.setTimeout(() => load(start), 300); return; }
        let next: State;
        try {
            const r = await window.vkFetch(url(), { method: start ? 'POST' : 'GET', cache: 'no-store' });
            if (!r.ok || !/json/.test(r.headers.get('content-type') || '')) throw new Error('unavailable');
            next = await r.json();
        } catch { next = { status: 'unavailable', reason: '' }; }
        if (mine !== request) return;   // the answers changed meanwhile, and a newer request has them
        // One lost request must not close a comparison that is open.
        if (diff && next.reason === '') { pollTimer = window.setTimeout(() => load(), 3000); return; }
        state = next;
        // nothing computed yet: start it once, for the round being reviewed
        if (state.status === 'none' && !start) return load(true);
        diff = state.status === 'ready' ? state.diff ?? null : null;
        if (!available().includes(layer)) layer = available()[0] ?? 'local';
        if (state.status === 'building') pollTimer = window.setTimeout(() => load(), 1500);
        summarize();
        if (on && !diff) setOn(false);
    }

    function renderToggle() {
        const info = $('cmp-info');
        info.hidden = true;
        if (!state || state.status === 'unavailable') {
            toggle.hidden = true;
            if (state?.reason && api.round() > 1) { info.hidden = false; info.textContent = msg('compare.reason') + state.reason; }
            return;
        }
        toggle.hidden = false;
        toggle.replaceChildren();
        if (state.status === 'building' || state.status === 'none') {
            toggle.disabled = true;
            toggle.append(msg('compare.inProgress', prevName()) + (state.progress ? ' ' + Math.round(state.progress * 100) + '%' : '…'));
            return;
        }
        if (!diff) return;
        if (diff.identical || !rows().length) {
            toggle.disabled = true;
            toggle.append(diff.identical ? msg('compare.same', prevName()) : msg('compare.noChanges', prevName()));
            return;
        }
        toggle.disabled = false;
        toggle.setAttribute('aria-pressed', String(on));
        toggle.innerHTML = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="2" y="3" width="4.5" height="10" rx="1"/><rect x="9.5" y="3" width="4.5" height="10" rx="1"/><path d="M8 1.5v13"/></svg>';
        toggle.append(on ? msg('compare.exit') : msg('compare.open', prevName()), ...(on ? [] : [el('span', 'n', String(rows().length))]));
    }

    /* ---------------------------------------------------------------- the other version */
    function ensureOld() {
        if (old || !diff) return;
        const mine = old = el('iframe'); old.id = 'frame-old'; old.title = msg('compare.frame');
        old.src = diff.a.url + '?' + api.filmQuery();
        box.insertBefore(old, api.frame);   // under the current picture: 划变 and 差异 lay the current one over it
        mine.onload = () => {
            if (old !== mine) return;
            oldD = null; oldLast = -1;
            const wait = () => {
                if (old !== mine) return;   // closed, or closed and opened again, while this one was loading
                const d = mine.contentWindow!.__director;
                if (!d || !d.ready) return window.setTimeout(wait, 100);
                oldD = d;
                mine.contentWindow!.addEventListener('keydown', (e) => {
                    if (!api.isShortcut(e)) return;
                    dispatchEvent(new KeyboardEvent('keydown', { code: e.code, key: e.key, shiftKey: e.shiftKey, repeat: e.repeat }));
                    e.stopImmediatePropagation(); e.preventDefault();
                }, true);
                layout(); syncOld(true);
            };
            wait();
        };
    }
    const oldVisible = () => on && !(mode === 'flip' && side === 'new');
    /** Draw the other version at the moment the page is showing. Resolves when it is on screen. */
    function syncOld(force = false, frameOfPage: number | null = null) {
        if (!oldD || !diff || !oldVisible()) return;
        const t = frameOfPage != null ? frameOfPage / api.perSec() : api.current();
        const f = Math.max(0, Math.min(oldD.totalFrames - 1, Math.round(mapToOld(diff.align, t) * api.perSec())));
        if (f === oldLast && !force) return oldBusy ?? undefined;
        oldLast = f;
        oldBusy = Promise.resolve(oldD.setFrame(f)).catch((e) => console.error(e));
        return oldBusy;
    }
    api.hooks.frame.push((f) => syncOld(false, f));

    /* ---------------------------------------------------------------- layout */
    const badges = { old: el('div', 'cmp-badge old'), new: el('div', 'cmp-badge new') };
    const divider = el('div'); divider.id = 'cmp-divider';
    const wait = el('div', null, msg('compare.loading')); wait.id = 'cmp-wait';
    let regionEls: HTMLElement[] = [];
    function layout() {
        if (!on || !geometry) return;
        const { w, h, s, pw, gap } = geometry;
        if (old) Object.assign(old.style, { width: w + 'px', height: h + 'px', transform: 'scale(' + s + ')' });
        box.classList.remove('cmp-flip', 'cmp-side', 'cmp-wipe', 'cmp-diff', 'side-old', 'side-new', 'boost');
        box.classList.add('cmp-' + mode);
        api.frame.style.left = mode === 'side' ? pw + gap + 'px' : '0';
        api.frame.style.clipPath = mode === 'wipe' ? `inset(0 0 0 ${w * wipeAt}px)` : '';
        if (mode === 'flip') box.classList.add('side-' + side);
        if (mode === 'diff' && boost) box.classList.add('boost');
        // which version is where
        badges.old.textContent = prevName(); badges.new.textContent = thisName();
        // The buttons above say which round is on; only the one that is not the film under review needs a reminder on it.
        const showOld = mode !== 'diff' && !(mode === 'flip' && side === 'new'), showNew = mode === 'side' || mode === 'wipe';
        badges.old.hidden = !showOld; badges.new.hidden = !showNew;
        Object.assign(badges.old.style, { left: '8px', right: '' });
        Object.assign(badges.new.style, { left: '', right: '8px' });
        divider.hidden = mode !== 'wipe';
        divider.style.left = pw * wipeAt + 'px';
        wait.hidden = !!oldD || !oldVisible();
        drawRegions();
    }
    api.hooks.fit.push((g) => { geometry = g; layout(); });

    function drawRegions() {
        for (const r of regionEls) r.remove();
        regionEls = [];
        const h = current();
        if (!on || !h?.regions?.length || api.playing() || !geometry) return;
        const { pw, gap } = geometry, hgt = box.clientHeight;
        const offsets = mode === 'side' ? [0, pw + gap] : [0];
        for (const off of offsets) for (const r of h.regions) {
            const m = el('div', 'cmp-region');
            Object.assign(m.style, { left: off + r.x * pw - 3 + 'px', top: r.y * hgt - 3 + 'px', width: r.w * pw + 6 + 'px', height: r.h * hgt + 6 + 'px' });
            box.append(m); regionEls.push(m);
        }
    }

    let dragging = false;
    divider.addEventListener('pointerdown', (e) => { dragging = true; divider.setPointerCapture(e.pointerId); e.preventDefault(); });
    divider.addEventListener('pointermove', (e) => {
        if (!dragging || !geometry) return;
        const r = box.getBoundingClientRect();
        wipeAt = Math.max(0.02, Math.min(0.98, (e.clientX - r.left) / r.width));
        layout();
    });
    divider.addEventListener('pointerup', () => { dragging = false; });

    /* ---------------------------------------------------------------- the bar above the picture */
    const button = (label: string, run: () => void, cls?: string) => { const b = el('button', cls, label); b.type = 'button'; b.onclick = run; return b; };
    const seg = (label: string, ...buttons: HTMLElement[]) => { const s = el('div', 'seg'); s.setAttribute('role', 'group'); s.setAttribute('aria-label', label); s.append(...buttons); return s; };
    const modeButtons = MODES.map(([id, label]) => { const b = button(label, () => setMode(id)); b.dataset.mode = id; return b; });
    const boostB = button(msg('compare.boost'), () => { boost = !boost; layout(); renderRow(); }, 'tog'); boostB.title = msg('compare.boostHint');
    const walk = el('div', 'walk'), count = el('span');
    const prevB = button('‹', () => jump(-1)), nextB = button('›', () => jump(1));
    prevB.title = prevB.ariaLabel = msg('compare.prev'); nextB.title = nextB.ariaLabel = msg('compare.next');
    const loopB = button(msg('compare.loop'), () => setLoop(!loop), 'tog'); loopB.title = msg('compare.loopHint');
    walk.append(prevB, count, nextB, loopB);
    const versions = (['old', 'new'] as const).map(id => { const b = button('', () => flip(id)); b.dataset.side = id; b.title = msg('compare.flipHint'); return b; });
    const versionSeg = seg(msg('compare.version'), ...versions);
    const modes = el('div'), sides = el('div');
    modes.append(seg(msg('compare.mode'), ...modeButtons), boostB); sides.append(versionSeg);
    row.append(modes, walk, sides);

    // A loop starts a little before its row and plays on a little after it.
    const PRE = 0.6, POST = 0.4;
    /** The row under the playhead. Neighbours share an edge and a removed part is a point, so the row being looked at wins. */
    const current = () => {
        const t = api.current(), at = (r: ChangeRow, before = 0, after = 0) => t >= r.start - before - 0.05 && t < r.end + after + 0.05;
        return selected && (loop ? at(selected, PRE, POST) : at(selected)) ? selected : [...rows()].reverse().find(r => at(r)) || null;
    };
    let lastRowKey = '';
    function renderRow() {
        if (!on) return;
        const h = current() || selected, list = rows(), i = h ? list.indexOf(h) : -1;
        const key = [mode, side, loop, alternate, boost, i, list.length].join('|');
        if (key === lastRowKey) return;
        lastRowKey = key;
        for (const b of modeButtons) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
        count.textContent = msg('changes.position', i >= 0 ? i + 1 : '–', list.length);
        versionSeg.hidden = mode !== 'flip';
        for (const b of versions) { b.textContent = b.dataset.side === 'old' ? prevName() : thisName(); b.setAttribute('aria-pressed', String(b.dataset.side === side)); }
        boostB.hidden = mode !== 'diff'; boostB.setAttribute('aria-pressed', String(boost));
        loopB.setAttribute('aria-pressed', String(loop));
        loopB.textContent = loop && alternate ? msg('compare.alternate') : msg('compare.loop');
        markPanel();
    }

    /* ---------------------------------------------------------------- actions */
    function setOn(next: boolean, showList = true) {
        if (next === on) return;
        if (next && !rows().length) return;
        on = next;
        document.body.classList.toggle('comparing', on);
        row.hidden = !on;
        if (on) {
            ensureOld();
            box.append(badges.old, badges.new, divider, wait);
            selected = current() || selected;
            if (showList) api.inspector.tab('changes');
        } else {
            setLoop(false);
            restoreAudio();
            for (const n of [badges.old, badges.new, divider, wait, ...regionEls]) n.remove();
            regionEls = [];
            box.classList.remove('cmp-flip', 'cmp-side', 'cmp-wipe', 'cmp-diff', 'side-old', 'side-new', 'boost');
            api.frame.style.left = '0'; api.frame.style.clipPath = '';
            if (old) { old.remove(); old = null; oldD = null; oldLast = -1; }   // the child server closes itself when idle
            mode = 'flip'; side = 'new';
        }
        api.columns(on && mode === 'side' ? 2 : 1);
        lastRowKey = ''; renderToggle(); renderRow(); markPanel(); layout(); syncOld(true);
    }
    function setMode(next: string) {
        if (!on || !MODES.some(([id]) => id === next)) return;
        mode = next;
        if (mode !== 'flip') { side = 'new'; alternate = false; }
        api.columns(mode === 'side' ? 2 : 1);   // refits, which lays the pictures out again
        applyAudio(); layout(); syncOld(true); renderRow();
    }
    function flip(to?: string) {
        if (!on) return;
        if (mode !== 'flip') { mode = 'flip'; api.columns(1); }
        side = to || (side === 'old' ? 'new' : 'old');
        applyAudio(); layout(); syncOld(true); renderRow();
    }
    function select(h: ChangeRow, { seek = true } = {}) {
        selected = h;
        if (seek) api.seek(Math.max(0, h.start));
        lastRowKey = ''; renderRow(); drawRegions();
    }
    function jump(dir: number) {
        const list = rows(), t = api.current(), h = current();
        // From inside a row its neighbour is next, even one that starts at the same moment.
        const next = dir > 0 ? (h ? list[list.indexOf(h) + 1] : list.find(r => r.start > t + 0.05))
            : h && t < h.start + 0.3 ? list[list.indexOf(h) - 1] : [...list].reverse().find(r => r.start < t - 0.3);
        if (!next) return api.say(dir > 0 ? msg('compare.last') : msg('compare.start'));
        api.say('');
        if (loop && next.type === 'removed') leaveLoop();   // a cut is one instant: there is nothing to loop
        select(next);
    }
    function setLoop(next: boolean, alt = false, keep = false) {
        if (next && !keep) selected = current() || selected || rows()[0];   // L loops the change the playhead is in
        loop = next; alternate = next && alt;
        lastRowKey = ''; renderRow();
    }
    /** The viewer went somewhere else. Alternating is what had put the old picture on, so it goes with the loop. */
    function leaveLoop() {
        if (!on || !loop) return;
        const alternating = alternate;
        setLoop(false);
        if (alternating && side === 'old') flip('new');
    }
    // while looping: back to a little before the change point once it has played out, flipping sides when asked to
    api.hooks.tick.push((t: number) => {
        if (on) renderRow();
        if (!on || !loop || !selected) return;
        if (t >= Math.min(api.total() - 0.05, selected.end + POST) || t < selected.start - PRE - 0.5) {
            if (alternate) { side = side === 'old' ? 'new' : 'old'; applyAudio(); layout(); }
            api.seek(Math.max(0, selected.start - PRE));
        }
    });
    api.hooks.seek.push((t) => {
        // Seeking happens before the time changes, so a loop left here would pull the next play back to its row.
        if (on && loop && selected && (t < selected.start - PRE - 0.5 || t > selected.end + POST)) leaveLoop();
    });
    api.hooks.seek.push(() => { if (on) window.setTimeout(() => { renderRow(); drawRegions(); }); });
    api.hooks.pause.push(() => { if (on) { drawRegions(); renderRow(); } });

    /** 看前后: one row, looping, the picture alternating between the two rounds. */
    function watch(h?: ChangeRow, showList = true) {
        if (!h) return;
        setOn(true, showList);
        if (!on) return;
        mode = 'flip'; side = 'old'; api.columns(1);
        select(h, { seek: false });
        setLoop(true, true, true);
        applyAudio(); layout();
        api.seek(Math.max(0, h.start - PRE));
        syncOld(true);
        api.play();
    }

    /* The previous round's own sound can stand in only when both rounds run on one clock (nothing moved in time). */
    const sameClock = () => !!diff && diff.align.every((s) => s.a && s.b && Math.abs(s.a[0] - s.b[0]) < 0.02 && Math.abs(s.a[1] - s.b[1]) < 0.02);
    function applyAudio() {
        const wantOld = on && mode === 'flip' && side === 'old' && !!diff?.a.audioUrl && diff.a.audioUrl !== diff.b.audioUrl && sameClock() && !!api.audioSrc && !api.pastTree();
        if (wantOld === audioIsOld) return;
        try { api.auditionSource(wantOld ? diff!.a.audioUrl! : api.audioSrc!); audioIsOld = wantOld; } catch (e) { console.warn(e); }
    }
    function restoreAudio() { if (audioIsOld) { try { api.auditionSource(api.audioSrc!); } catch {} audioIsOld = false; } }

    toggle.onclick = () => setOn(!on);

    /* ---------------------------------------------------------------- the 改动 tab */
    function show(h: ChangeRow) {
        setOn(true);
        api.inspector.tab('changes');   // also when the comparison was on already and another tab was open
        api.pause();
        if (loop && h !== selected) leaveLoop();
        select(h);
    }
    /** How a line reads now, with what it replaced; a rewritten line shows both whole. */
    function wording({ before, after }: Change) {
        const line = (cls?: string) => el('p', cls);
        if (before == null || after == null) { const p = line(before == null ? '' : 'gone'); p.append(before == null ? el('ins', null, after) : el('s', null, before)); return [p]; }
        const edit = wordEdit(before, after);
        if (!edit) { const was = line('was'); was.append(el('s', null, before)); return [was, el('p', null, after)]; }
        const p = line();
        for (const { type, text } of edit) p.append(type === 'same' ? text : el(type === 'old' ? 's' : 'ins', null, text));
        return [p];
    }
    /** Something new or gone has no counterpart to flip to. */
    const hasBoth = (h: ChangeRow) => h.type === 'changed' || h.type === 'replaced';
    function item(h: ChangeRow, grouped: boolean) {
        const { title, rest } = describeRow(h), box = el('div', 'cmp-item'), go = button('', () => show(h), 'cmp-go');
        box.dataset.change = h.id; box.dataset.hunk = h.hunk;
        go.append(el('span', 't', shortTime(h.start)), el('span', 'k', grouped ? title : rowTitle(h)),
            el('span', 's', h.shotCount === 1 && h.shots.length ? h.shots[0] : h.shotCount ? msg('changes.shots', h.shotCount) : ''));
        const about = el('span', 'd', rest.join(msg('changes.comma')));
        if (h.outside && !grouped) about.append(...(rest.length ? [msg('changes.comma')] : []), el('span', 'out', msg('changes.notAsked')));
        if (about.textContent) go.append(about);
        const body = el('div', 'cmp-body'), more = el('div', 'more');
        for (const id of h.notes) {
            const n = diff?.notes?.[id];
            if (n) { const p = el('p', 'for', n.role ? msg('changes.noteBy', reviewer(n.role).name, shortTime(n.t), n.text) : msg('changes.note', shortTime(n.t), n.text)); p.dataset.note = id; p.title = n.text; body.append(p); }
        }
        // A single new chapter name is already spelled out above.
        const lines = h.facts.flatMap(f => 'items' in f && (['voice', 'text', 'subs'].includes(f.kind) || f.kind === 'chapter' && !(f.items.length === 1 && how(f.items) === 'edited')) ? f.items : []);
        const written = lines.map(wording);
        if (written.length) { body.append(...written[0]); more.append(...written.slice(1).flat()); }
        else if (h.quote) { const p = el('p', 'quote', msg('label.quote', h.quote)); p.title = h.quote; more.append(p); }
        if (h.shots.length > 1) more.append(el('p', 'gone', h.shots.join(msg('changes.comma'))));
        if (h.approx && has(h, 'picture')) more.append(el('p', 'gone', msg('compare.approx')));
        if (hasBoth(h)) { const b = button(msg('compare.watch'), () => watch(h), 'cmp-watch'); b.title = msg('compare.loopBoth', prevName()); more.append(b); }
        if (more.childNodes.length) body.append(more);
        box.append(go, body);
        return box;
    }
    function quietItem(q: QuietRow) {
        const box = el('div', 'cmp-quiet');
        const text = q.kind === 'same' ? (q.shotCount ? msg('changes.sameShots', q.shotCount) : msg('changes.same'))
            : q.kind === 'sound' ? msg('changes.onlySound') : msg('changes.onlyLayers', q.layers.map(l => msg('compare.layer.' + l)).join(msg('changes.comma')));
        box.append(el('span', 't', shortTime(q.start)), el('span', null, text));
        return box;
    }
    function openLayer(key: string) {
        if (key === layer) return;
        layer = key;
        setLoop(false);
        summarize();
        if (on) selected ??= current() || rows()[0];
        lastRowKey = ''; renderRow(); pane.scrollTop = 0;
    }
    function renderPanel() {
        const list = rows();
        tab.count(list.length); tab.show(!!list.length);
        if (!diff || !found || !list.length) { pane.replaceChildren(); return; }
        const head = el('div', 'cmp-head'), about = describeSummary(found);
        head.append(el('h2', null, layer === 'local' ? about.title : msg('changes.layerTitle', msg('compare.layer.' + layer), list.length)));
        const text = layer === 'local' ? about.about.reduce((text, line) => text ? msg('changes.join', text, line) : line, '') : msg('changes.layer.' + layer);
        if (text) head.append(el('p', null, text));
        if (outdated()) head.append(el('p', 'err', msg('changes.outdated', prevName())));
        if (about.outside && layer === 'local') head.append(el('p', 'out', about.outside));
        if (diff.errors?.length) head.append(el('p', 'err', msg('compare.errors') + api.tc(diff.errors[0].t)));

        const nodes: HTMLElement[] = [], quiet = [...found.quiet];
        list.forEach((h, i) => {
            while (quiet.length && quiet[0].start < h.start) nodes.push(quietItem(quiet.shift()!));
            const run = (from: number) => { let to = from; while (list[to]?.fresh) to++; return list.slice(from, to); };
            const inRun = h.fresh && (list[i - 1]?.fresh || list[i + 1]?.fresh);
            if (inRun && !list[i - 1]?.fresh) {
                const group = el('div', 'cmp-group', msg('changes.newGroup'));
                if (run(i).every(r => r.outside)) group.append(msg('changes.comma'), el('span', 'out', msg('changes.notAsked')));
                nodes.push(group);
            }
            let first = i; while (inRun && list[first - 1]?.fresh) first--;
            const node = item(h, !!inRun);
            // In a run that is only partly outside the notes, each row says so for itself.
            if (inRun && h.outside && !run(first).every(r => r.outside)) node.querySelector('.cmp-go')!.append(el('span', 'd out', msg('changes.notAsked')));
            if (h.type === 'added' && !h.fresh && list[i - 1]?.fresh) nodes.push(el('div', 'cmp-group', ''));
            nodes.push(node);
        });
        nodes.push(...quiet.map(quietItem));

        const foot = el('div', 'cmp-foot'), layers = available();
        if (layers.length > 1) {
            const tabs = el('div', 'cmp-layers');
            for (const key of layers) {
                const n = key === 'local' ? '' : ' ' + diff.layers[key].hunks.length;
                const b = button(msg('compare.layer.' + key) + n, () => openLayer(key));
                b.dataset.layer = key;
                b.setAttribute('aria-pressed', String(key === layer));
                tabs.append(b);
            }
            foot.append(msg('changes.alsoDiffers'), tabs);
        }
        const f = diff.files || {}, files = [...(f.changed || []).map(x => msg('file.changed') + x), ...(f.added || []).map(x => msg('file.added') + x), ...(f.removed || []).map(x => msg('file.removed') + x)];
        if (files.length) {
            const box = el('details', 'cmp-files'), names = el('ul');
            names.append(...files.map(name => el('li', null, name)));
            box.append(el('summary', null, msg('changes.files', files.length)), names);
            foot.append(box);
        }
        const body = el('div'); body.id = 'cmp-list'; body.append(...nodes);
        pane.replaceChildren(head, body, ...(foot.childNodes.length ? [foot] : []));
        marked = undefined; markPanel();
    }
    let marked: string | undefined;
    function markPanel() {
        const id = on ? (current() || selected)?.id : undefined;
        if (id === marked) return;
        marked = id;
        for (const n of pane.querySelectorAll<HTMLElement>('.cmp-item')) {
            const cur = n.dataset.change === id;
            n.classList.toggle('cur', cur);
            n.querySelector('.cmp-go')!.setAttribute('aria-current', String(cur));
            if (cur) n.scrollIntoView({ block: 'nearest' });
        }
    }

    /*
     * The previous round's answered notes: 看前后, what was removed or added there, or 没看到变化 when nothing changed in any
     * layer. A change only another layer has is named as that: a strip or a shift over the whole film touches every note.
     */
    function decoratePrevious() {
        for (const rowEl of document.querySelectorAll<HTMLElement>('#prev-list .prev-row')) {
            rowEl.querySelector('.cmp-watch')?.remove(); rowEl.querySelector('.cmp-silent')?.remove();
            const id = rowEl.dataset.note ?? '', check = diff?.checks?.[id];
            if (!check || check.status === 'declined') continue;   // nothing was promised there
            const anchor = rowEl.querySelector('b');
            const shared = (r: ChangeRow) => cut([r.start, r.end], check.window);
            const bestOf = (list: ChangeRow[]) => list.filter(r => r.notes.includes(id)).sort((x, y) => shared(y) - shared(x))[0];
            const best = bestOf(main), others = check.changed ? [] : available().filter(key => key !== 'local' && diff!.layers[key].checks[id]?.changed);
            if (best) {
                const both = hasBoth(best);
                const b = button(both ? msg('compare.watch') : rowTitle(best), () => {
                    openLayer('local');
                    const h = rows().find(r => r.id === best.id);
                    if (h) both ? watch(h, false) : show(h);
                }, 'cmp-watch');
                if (both) b.title = msg('compare.loopBoth', prevName());
                anchor?.after(b);
            } else if (others.length) {
                const b = button(msg('changes.onlyLayers', others.map(key => msg('compare.layer.' + key)).join(msg('changes.comma'))), () => {
                    openLayer(others[0]);
                    const h = bestOf(rows());
                    if (h) show(h);
                }, 'cmp-watch');
                b.title = others.map(key => msg('changes.layer.' + key)).join('\n');
                anchor?.after(b);
            } else if (!check.changed && check.status === 'done') {
                const m = el('span', 'cmp-silent', msg('compare.silent'));
                m.title = msg('compare.unmodified', prevName());
                anchor?.after(m);
            }
        }
    }
    // Fires when an answer changed. What a change answers depends on that, and the server works it out.
    addEventListener('vk-prev-rendered', () => load());

    function publish() {
        api.showChanges(rows().map(r => ({ id: r.id, start: r.start, end: r.end, added: r.type === 'added', title: rowTitle(r) })),
            id => { const h = rows().find(r => r.id === id); if (h) show(h); });
    }
    // The film's own timeline can arrive after the diff; the rows are named and split by it.
    addEventListener('vk-script', () => { if (diff) summarize(); });

    load();

    return {
        on: () => on,
        /** n / x / v / l from the page's keyboard handler. */
        key(k: string, shift: boolean) {
            if (!on) return false;
            if (k === 'n') jump(shift ? -1 : 1);
            else if (k === 'x') flip();
            else if (k === 'v') setMode(MODES[(MODES.findIndex(([id]) => id === mode) + 1) % MODES.length][0]);
            else if (k === 'l') setLoop(!loop);
            return true;
        },
        /** One picture in the box (before a region is marked on it). */
        single() { if (on && (mode === 'side' || (mode === 'flip' && side === 'old'))) flip('new'); },
        leaveLoop,
        state: () => ({ on, mode, side, loop, alternate, status: state?.status, changes: rows().map(r => r.id), selected: selected?.id || null, oldFrame: oldLast, oldReady: !!oldD, audioIsOld }),
        open: () => setOn(true), close: () => setOn(false), setMode, flip, jump, watch: (id: string) => watch(rows().find(r => r.id === id)), reload: () => load(),
    };
}
