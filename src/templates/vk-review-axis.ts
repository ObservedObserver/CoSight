import type { AxisApi, AxisChange, AxisChapter } from '../types/player.js';
import type { ReviewNote, DraftNote } from '../types/review.js';
import type { Reviewer } from './vk-review-dom.js';
import { $, moments, node, reviewer, settled, shared } from './vk-review-dom.js';
import { msg } from './vk-review-i18n.mjs';
/**
 * The axis above the play button: who spoke about which moment, where more than one reviewer did, and what changed
 * in this round. Everything shares the horizontal scale of #track, so a mark sits right above its moment on the bar.
 *
 * The page owns the notes, the hidden reviewers and the clock. The axis draws them and hands clicks back.
 */
export type AxisNote = DraftNote & Pick<Partial<ReviewNote>, 'resolution'>;
export interface Row { key: string; name: string; color: string; round: boolean; members: Reviewer[]; notes: AxisNote[] }
export interface Mark { x: number; width: number; notes: AxisNote[] }
export interface Stretch { x: number; width: number; added: boolean; rows: AxisChange[] }

const OTHERS = '\0others', MIXED = '#b4b9c2';
const FIRST = ['codex', 'gemini', 'claude'];
const OWN_ROWS = 3, PREVIEW = 6;
export const MIN_STRETCH = 6;

/**
 * One row per reviewer, the person first. Agents keep a fixed order, so a new note never makes rows trade places.
 * Past three agents the rest share a row, unless that would leave a single one in it: its own name takes no more room.
 */
export function authorRows(notes: readonly AxisNote[]): Row[] {
    const rows = new Map<string, Row>();
    const add = (who: Reviewer) => rows.set(who.key, { ...who, members: [who], notes: [] }).get(who.key)!;
    // Kept without notes too: otherwise the picture above would jump when the first one is written.
    const me = add(reviewer());
    for (const n of notes) {
        const who = reviewer(n.role);
        (rows.get(who.key) ?? add(who)).notes.push(n);
    }
    const rank = (r: Row) => (FIRST.indexOf(r.key) + 1) || FIRST.length + 1;
    const agents = [...rows.values()].filter(r => r !== me).sort((a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : 1));
    if (agents.length > OWN_ROWS + 1) {
        const rest = agents.splice(OWN_ROWS);
        agents.push({ key: OTHERS, name: '', color: MIXED, round: false, members: rest.flatMap(r => r.members), notes: rest.flatMap(r => r.notes) });
    }
    const all = [me, ...agents];
    for (const row of all) row.notes.sort((a, b) => a.t - b.t);
    return all;
}

/** Width of a mark in px: a dot for one note, a badge that fits the number for several. */
export const markWidth = (count: number, round: boolean) => count > 1 ? Math.max(15, 8 + 7 * String(count).length) : round ? 12 : 10;

/**
 * Notes that would overlap at this scale become one mark. It stays on its first note: that is where a click goes, and
 * it keeps a chain of close notes from pulling the mark away from all of them. `x` maps film time to px.
 */
export function marks(notes: readonly AxisNote[], x: (t: number) => number, round: boolean): Mark[] {
    const out: Mark[] = [];
    for (const n of [...notes].sort((a, b) => a.t - b.t)) {
        out.push({ x: x(n.t), width: markWidth(1, round), notes: [n] });
        // A merged mark is wider, so it can reach the one before it.
        for (let a = out.at(-2), b = out.at(-1)!; a && b.x - a.x < (a.width + b.width) / 2 + 1; a = out.at(-2), b = out.at(-1)!) {
            out.pop();
            a.notes.push(...b.notes);
            a.width = markWidth(a.notes.length, round);
        }
    }
    return out;
}

/** The highlighted stretches: moments with several reviewers, wide enough to hold the marks that carry their notes. */
export function bands(drawn: readonly Mark[]): { x: number; width: number }[] {
    const holder = new Map(drawn.flatMap(m => m.notes.map(n => [n, m] as const)));
    const spans = moments([...holder.keys()]).filter(shared).map(moment => {
        const on = moment.map(n => holder.get(n)!), pad = (m: Mark) => Math.max(8, m.width / 2 + 2);
        return [Math.min(...on.map(m => m.x - pad(m))), Math.max(...on.map(m => m.x + pad(m)))];
    }).sort((a, b) => a[0] - b[0]);
    const out: number[][] = [];
    for (const [a, b] of spans) {   // two translucent bands on top of each other would read as a third state
        const last = out.at(-1);
        if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
    }
    return out.map(([a, b]) => ({ x: a, width: b - a }));
}

/**
 * What a mark's preview lists: its own notes, then what else was said at those moments. The first of its own is there
 * however low the limit, and every reviewer is in before anyone's second note.
 */
export function preview(mark: readonly AxisNote[], visible: readonly AxisNote[], limit = PREVIEW) {
    const own = new Set(mark), touched = moments(visible).filter(m => m.some(n => own.has(n))), all = touched.flat();
    const seen = new Set<string>(), first: AxisNote[] = [], again: AxisNote[] = [], others = (n: AxisNote) => Number(!own.has(n));
    for (const n of all.sort((a, b) => others(a) - others(b) || a.t - b.t)) {
        const who = n.role || '';
        (seen.has(who) ? again : first).push(n);
        seen.add(who);
    }
    const items = [...first, ...again].slice(0, limit).sort((a, b) => others(a) - others(b) || a.t - b.t);
    return { items, more: all.length - items.length, single: touched.length < 2 };
}

/**
 * Changes as boxes that never overlap, so each can be clicked. One too short to see is drawn wider than it is; the next
 * box starts after it, or joins it when too little would be left. A shared box takes the kind of its longest change.
 */
export function stretches(rows: readonly AxisChange[], x: (t: number) => number): Stretch[] {
    const out: Stretch[] = [];
    for (const row of [...rows].sort((a, b) => a.start - b.start)) {
        const last = out.at(-1), from = Math.max(x(row.start), last ? last.x + last.width : 0);
        const end = Math.max(x(row.end), x(row.start) + MIN_STRETCH);
        if (last && end - from < MIN_STRETCH - .01) last.rows.push(row);
        else out.push({ x: from, width: end - from, added: row.added, rows: [row] });
    }
    const length = (c: AxisChange) => c.end - c.start;
    for (const s of out) s.added = s.rows.reduce((a, b) => length(b) > length(a) || (length(b) === length(a) && !b.added) ? b : a).added;
    return out;
}

/** Clicking the same mark again goes to the next item in it. */
export const following = <T,>(items: readonly T[], last: (item: T) => boolean) => items[(items.findIndex(last) + 1) % items.length];

const css = `
#axis { position: relative; }
#axis-people, #axis-changes { position: relative; }
#axis button { min-width: 0; min-height: 0; }
#axis .axis-line, #axis .axis-row { display: flex; align-items: center; }
#axis .axis-row { height: 18px; }
#axis .axis-row.me { height: 22px; }
#axis .axis-name { flex: none; width: var(--gutter, 104px); min-width: 0; padding: 0 12px 0 16px; font-size: 12px; line-height: 18px; color: var(--dim); text-align: left; white-space: nowrap; }
#axis button.axis-name { height: 100%; display: flex; align-items: center; gap: 6px; border: 0; border-radius: 4px; background: transparent; color: var(--text); }
#axis button.axis-name:hover { background: var(--hover); color: var(--ink); }
#axis button.axis-name:focus-visible { outline-offset: -2px; }
#axis .axis-name b { flex: 1; min-width: 0; font-weight: 400; overflow: hidden; text-overflow: ellipsis; }
#axis .axis-name em { flex: none; font-style: normal; color: var(--dim); font-variant-numeric: tabular-nums; }
#axis button.axis-name[aria-pressed="false"] { color: var(--dim); }
#axis button.axis-name[aria-pressed="false"] b { text-decoration: line-through; }
#axis button.axis-name[aria-pressed="false"] .axis-who { opacity: .35; }
#axis .axis-name.changes { display: flex; color: var(--accent-l); }
#axis .axis-name.changes em { color: inherit; }
#axis.no-chapters .axis-line .axis-name { visibility: hidden; }
.axis-who { flex: none; box-sizing: border-box; width: 8px; height: 8px; border-radius: 2px; border: 2px solid var(--who); background: var(--who); }
.axis-who.round { border-radius: 50%; }
.axis-who.settled { background: transparent; }
.axis-lane { position: relative; flex: 1; min-width: 0; height: 100%; }
.axis-lane::before { content: ''; position: absolute; left: 0; right: 0; top: 50%; height: 1px; background: rgba(255,255,255,.07); }
#axis-bands { position: absolute; left: var(--gutter, 104px); right: 0; top: 0; bottom: 0; pointer-events: none; }
#axis-bands i { position: absolute; top: 0; bottom: 0; border-radius: 4px; background: rgba(255,255,255,.13); }
#axis-now { position: absolute; left: var(--gutter, 104px); top: 0; bottom: 0; width: 1px; background: rgba(247,248,248,.55); pointer-events: none; }
#axis .axis-mark { position: absolute; top: 0; height: 100%; padding: 0; border: 0; border-radius: 0; background: transparent; }
#axis .axis-mark:focus-visible { outline: 0; }
.axis-mark .dot { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); display: grid; place-items: center; box-sizing: border-box; border: 2px solid var(--who); border-radius: 2px; background: var(--who); color: #08090a; font: 600 12px/11px var(--sans); font-variant-numeric: tabular-nums; }
.axis-mark.round .dot { border-radius: 8px; }
.axis-mark.settled .dot { background: #0d0e10; color: var(--who); }
.axis-mark:hover .dot { filter: brightness(1.2); }
.axis-mark.now .dot { box-shadow: 0 0 0 3px rgba(255,255,255,.35); }
.axis-mark:focus-visible .dot { outline: 2px solid var(--ink); outline-offset: 2px; }
.axis-mark .span { position: absolute; left: 50%; top: 0; bottom: 0; }
.axis-mark .span::before { content: ''; position: absolute; left: 0; right: 0; top: 50%; height: 6px; margin-top: -3px; box-sizing: border-box; border-radius: 0 2px 2px 0; border: 1px solid var(--who); background: color-mix(in srgb, var(--who) 55%, #0d0e10); }
.axis-mark .span.settled::before { background: #0d0e10; }
#axis-changes .axis-row { height: 18px; }
#axis .axis-change { position: absolute; top: 4px; height: 10px; padding: 0; border: 1px solid var(--accent); border-radius: 2px; background: var(--accent); }
#axis .axis-change.added { background: color-mix(in srgb, var(--accent) 28%, #0d0e10); }
#axis .axis-change:hover { filter: brightness(1.2); }
#axis .axis-change:focus-visible { outline: 2px solid var(--ink); outline-offset: 1px; z-index: 1; }
#track-parts { position: absolute; inset: 0; pointer-events: none; }
#track-parts div { position: absolute; top: 2px; bottom: 2px; padding: 0 4px; box-sizing: border-box; display: flex; align-items: center; border-radius: 3px; box-shadow: inset 0 0 0 1px rgba(255,255,255,.1); background: #17191c; color: var(--dim); font-size: 12px; pointer-events: auto; }
#track-parts div span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#track-parts div.now { background: #2b2e34; color: var(--ink); }
#track-parts svg { position: absolute; left: 0; bottom: 2px; width: 100%; height: 5px; pointer-events: none; }
#track-view { position: absolute; top: 0; bottom: 0; box-sizing: border-box; border: 1.5px solid var(--text); border-radius: 4px; pointer-events: none; }
@media (max-width: 540px) { #axis .axis-name { padding: 0 15px 0 10px; } #axis button.axis-name { gap: 4px; } }
#axis-pop { position: absolute; z-index: 50; bottom: calc(100% + 10px); width: 360px; max-width: 100%; padding: 10px 14px 12px; border-radius: 8px; background: #1b1d21; box-shadow: 0 0 0 1px rgba(255,255,255,.16), 0 12px 32px rgba(0,0,0,.6); font-size: 13px; line-height: 20px; color: var(--ink); pointer-events: none; }
#axis-pop time { font: 12px/18px var(--mono); color: var(--dim); }
#axis-pop .item { display: flex; gap: 8px; margin-top: 6px; }
#axis-pop .item .axis-who { margin-top: 6px; }
#axis-pop .item p { margin: 0; min-width: 0; overflow-wrap: anywhere; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
#axis-pop .item b { font-weight: 600; margin-right: 8px; }
#axis-pop .item time { margin-right: 8px; }
#axis-pop .more { margin-top: 6px; padding-left: 16px; font-size: 12px; color: var(--dim); }
`;

const same = (n: AxisNote) => n.id ?? [n.role, n.t, n.text].join('\0');
const nameOf = (role?: string) => role || msg('axis.you');

export function mountAxis(api: AxisApi) {
    const style = document.createElement('style'); style.textContent = css; document.head.append(style);
    const axis = $('axis'), people = $('axis-people'), changesBox = $('axis-changes'), track = $('track'), parts = $('track-parts'), view = $('track-view');
    const line = node('i'); line.id = 'axis-now'; axis.prepend(line);
    const pop = node('div'); pop.id = 'axis-pop'; pop.setAttribute('role', 'tooltip'); pop.hidden = true; axis.append(pop);

    let notes: AxisNote[] = [], chapters: AxisChapter[] = [], cuts: number[] = [], changes: AxisChange[] = [];
    let pick: (id: string) => void = () => {}, range: { a: number; b: number } | null = null, now = 0;
    let width = track.clientWidth, total = api.total();
    let drawn: { button: HTMLButtonElement; notes: AxisNote[] }[] = [], sections: HTMLElement[] = [];
    let opened: string | null = null, picked: string | null = null;   // last item each kind of mark went to
    const X = (t: number) => total > 0 ? Math.max(0, Math.min(1, t / total)) * width : 0;
    const px = (v: number) => v.toFixed(2) + 'px';
    const clock = (t: number) => api.tc(t).replace(/\.\d+$/, '');   // hundredths only get in the way of finding a moment

    // ---------- preview ----------
    let popFor: HTMLElement | null = null;
    function hidePop() { popFor?.removeAttribute('aria-describedby'); popFor = null; pop.hidden = true; }
    function showPop(from: HTMLElement, x: number, content: (limit: number) => HTMLElement[]) {
        hidePop();
        popFor = from; from.setAttribute('aria-describedby', pop.id);
        pop.hidden = false;
        // It grows upwards. The pointer cannot get into it to scroll, so in a low window it lists fewer.
        let limit = PREVIEW;
        do pop.replaceChildren(...content(limit)); while (pop.getBoundingClientRect().top < 8 && --limit);
        const gutter = axis.clientWidth - width, w = pop.offsetWidth;
        pop.style.left = px(Math.max(0, Math.min(axis.clientWidth - w, Math.max(gutter, gutter + x - w / 2))));
    }
    /** Preview on hover and on keyboard focus. A press focuses the button as well, and must not bring back what the click closed. */
    function previews(button: HTMLButtonElement, x: number, content: (limit: number) => HTMLElement[]) {
        const open = () => showPop(button, x, content), close = () => { if (popFor === button) hidePop(); };
        button.onpointerenter = open; button.onpointerleave = close; button.onblur = close;
        button.onfocus = () => { if (button.matches(':focus-visible')) open(); };
    }
    /** After a mouse click the keyboard goes back to the film: Space plays and the arrows step frames. */
    function clicks(button: HTMLButtonElement, run: () => void) {
        button.onpointerdown = e => e.stopPropagation();   // a press here is not the start of a scrub
        button.onclick = e => { hidePop(); if (e.detail) button.blur(); run(); };
    }
    function swatch(color: string, round: boolean, done = false) {
        const i = node('i', null, 'axis-who' + (round ? ' round' : '') + (done ? ' settled' : ''));
        i.style.setProperty('--who', color);
        return i;
    }
    function item(mark: HTMLElement, name: string, text: string, at?: string) {
        const row = node('div', null, 'item'), p = node('p');
        if (at) p.append(node('time', at));
        if (name) p.append(node('b', name));
        p.append(text); row.append(mark, p);
        return row;
    }
    const more = (n: number) => n > 0 ? [node('div', msg('axis.more', n), 'more')] : [];

    // ---------- people ----------
    const visible = () => { const off = api.hidden(); return notes.filter(n => !off.has(reviewer(n.role).key)); };
    function drawPeople() {
        const off = api.hidden(), shown = visible(), marksDrawn: Mark[] = [];
        // Notes sync while someone is on the axis, so the keyboard keeps its place across a redraw.
        const active = document.activeElement as HTMLElement | null, held = active && people.contains(active) ? active : null;
        const heldNote = drawn.find(d => d.button === held)?.notes[0], heldRow = held?.closest<HTMLElement>('.axis-row')?.dataset.row;
        const hovered = drawn.find(d => d.button === popFor)?.notes[0], hoveredRow = popFor?.closest<HTMLElement>('.axis-row')?.dataset.row;
        if (hovered) hidePop();
        drawn = [];
        const layer = node('div'); layer.id = 'axis-bands';
        const rows = authorRows(notes).map(row => {
            const el = node('div', null, 'axis-row' + (row.round ? ' me' : '')); el.dataset.row = row.key;
            const name = row.key === OTHERS ? msg('axis.others') : row.name || msg('axis.you');
            const on = row.members.some(m => !off.has(m.key));
            const label = node('button', null, 'axis-name'), open = row.notes.filter(n => !settled(n)).length;
            label.type = 'button'; label.setAttribute('aria-pressed', String(on));
            label.append(swatch(row.color, row.round), node('b', name), node('em', String(row.notes.length)));
            const roles = [...new Set(row.notes.map(n => n.role || ''))].filter(r => r && r !== name);
            label.title = [msg(on ? 'axis.hide' : 'axis.show', name), ...roles, msg('axis.count', row.notes.length) + msg('axis.comma') + msg('axis.open', open)].join('\n');
            label.setAttribute('aria-label', name + msg('axis.comma') + msg('axis.count', row.notes.length) + msg('axis.comma') + msg('axis.open', open));
            clicks(label, () => { for (const m of row.members) if (off.has(m.key) !== on) api.toggle(m.key); });
            const lane = node('div', null, 'axis-lane'); lane.setAttribute('role', 'group'); lane.setAttribute('aria-label', msg('axis.from', name));
            const mine = row.notes.filter(n => !off.has(reviewer(n.role).key));
            const placed = total > 0 && width > 0 ? marks(mine, X, row.round) : [];
            placed.forEach((m, i) => {
                const gap = Math.min(24, m.x - (placed[i - 1]?.x ?? -Infinity), (placed[i + 1]?.x ?? Infinity) - m.x);
                lane.append(markButton(m, row, Math.max(m.width, gap), shown));
            });
            marksDrawn.push(...placed);
            rove(lane);
            el.append(label, lane);
            return el;
        });
        for (const b of bands(marksDrawn)) { const i = node('i'); i.style.left = px(b.x); i.style.width = px(b.width); layer.append(i); }
        people.replaceChildren(layer, ...rows);
        markNow();
        const find = (n?: AxisNote, row?: string) => n && drawn.find(d => d.button.closest<HTMLElement>('.axis-row')!.dataset.row === row && d.notes.some(o => same(o) === same(n)))?.button;
        if (held) (find(heldNote, heldRow) ?? rows.find(r => r.dataset.row === heldRow)?.querySelector<HTMLElement>('.axis-name'))?.focus({ preventScroll: true });
        const again = find(hovered, hoveredRow); if (again && !popFor && again.matches(':hover, :focus-visible')) again.dispatchEvent(new PointerEvent('pointerenter'));
    }
    const when = (n: AxisNote) => clock(n.t) + (n.to && n.to > n.t ? '–' + clock(n.to) : '');
    function markButton(m: Mark, row: Row, hit: number, shown: AxisNote[]) {
        const count = m.notes.length, done = m.notes.every(settled), one = m.notes[0];
        const colors = new Set(m.notes.map(n => reviewer(n.role).color));
        const b = node('button', null, 'axis-mark' + (row.round ? ' round' : '') + (done ? ' settled' : '')); b.type = 'button';
        b.style.left = px(m.x - hit / 2); b.style.width = px(hit);
        b.style.setProperty('--who', colors.size > 1 ? MIXED : [...colors][0]);
        const long = m.notes.filter(n => n.to && n.to > n.t);
        if (long.length) {
            const span = node('span', null, 'span' + (long.every(settled) ? ' settled' : ''));
            span.style.width = px(X(Math.max(...long.map(n => n.to!))) - m.x);
            b.append(span);
        }
        const dot = node('span', count > 1 ? String(count) : null, 'dot');
        dot.style.width = px(m.width); dot.style.height = px(count > 1 ? 15 : m.width);
        b.append(dot);
        const names = [...new Set(m.notes.map(n => nameOf(n.role)))].join(msg('axis.comma'));
        b.setAttribute('aria-label', [
            count > 1 ? clock(one.t) : when(one), names,
            count > 1 ? msg('axis.count', count) : '',
            done ? msg('axis.settled') : msg('axis.open', m.notes.filter(n => !settled(n)).length),
        ].filter(Boolean).join(msg('axis.comma')) + msg('label.separator') + one.text.slice(0, 80));
        previews(b, m.x, limit => {
            const { items, more: rest, single } = preview(m.notes, shown, limit), at = clock(items[0].t);
            return [
                ...(single ? [node('time', items.length > 1 ? at : when(items[0]))] : []),
                ...items.map(n => { const who = reviewer(n.role); return item(swatch(who.color, who.round, settled(n)), nameOf(n.role), n.text.slice(0, 300), single && clock(n.t) === at ? undefined : when(n)); }),
                ...more(rest),
            ];
        });
        clicks(b, () => {
            const next = following(m.notes, n => same(n) === opened && near(n));
            opened = same(next); api.openNote(next);
        });
        drawn.push({ button: b, notes: m.notes });
        return b;
    }

    // ---------- the playhead ----------
    // A note can lie past the end when the film got shorter within a round. The playhead stops before it.
    const near = (n: AxisNote) => now > Math.min(n.t, total) - .6 && now < Math.max(n.t, n.to ?? 0) + .6;
    function markNow() {
        line.style.transform = `translateX(${px(X(now))})`;
        for (const d of drawn) { const on = d.notes.some(near); if (d.button.classList.contains('now') !== on) d.button.classList.toggle('now', on); }
        chapters.forEach((c, i) => { const on = now >= c.start - 1e-3 && now < c.end - 1e-3; if (sections[i] && sections[i].classList.contains('now') !== on) sections[i].classList.toggle('now', on); });
    }

    // ---------- the bar ----------
    function drawParts() {
        axis.classList.toggle('no-chapters', !chapters.length);
        sections = total > 0 ? chapters.map(c => {
            const el = node('div'), w = X(c.end) - X(c.start);
            el.style.left = px(X(c.start)); el.style.width = px(Math.max(1, w - 2)); el.title = clock(c.start) + ' ' + c.label;
            el.append(node('span', c.label));
            return el;
        }) : [];
        parts.replaceChildren(...sections);
        // One character and dots say nothing: a name is whole, or keeps at least two, or stays in the tooltip.
        const tight = sections.map(el => el.firstElementChild as HTMLElement).filter(name => name.clientWidth < 36 && name.scrollWidth > name.clientWidth);
        for (const name of tight) { name.parentElement!.style.padding = '0'; name.remove(); }
        // In a long film the cuts sit so close that the ticks would only make a solid line.
        const path = total > 0 && width / cuts.length >= 6 ? cuts.filter(c => c > 0 && c < total).map(c => `M${Math.round(X(c)) + .5} 0v5`).join('') : '';
        if (path) {
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS(svg.namespaceURI, 'path');
            p.setAttribute('d', path); p.setAttribute('stroke', 'rgba(255,255,255,.3)'); svg.setAttribute('aria-hidden', 'true');
            svg.append(p); parts.append(svg);
        }
        markNow();
    }
    function drawView() {
        view.hidden = !range || !total;
        if (!range || !total) return;
        view.style.left = px(X(range.a)); view.style.width = px(Math.max(6, X(range.b) - X(range.a)));
    }

    // ---------- changes ----------
    function drawChanges() {
        const held = changesBox.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.id : undefined;
        if (popFor && changesBox.contains(popFor)) hidePop();
        changesBox.hidden = !changes.length;
        if (!changes.length) { changesBox.replaceChildren(); return; }
        const row = node('div', null, 'axis-row'), label = node('span', null, 'axis-name changes'), lane = node('div', null, 'axis-lane');
        label.append(node('b', msg('axis.changes')), node('em', String(changes.length)));
        lane.setAttribute('role', 'group'); lane.setAttribute('aria-label', msg('axis.changes'));
        const kind = (c: AxisChange) => msg(c.added ? 'axis.added' : 'axis.changed'), span = (c: AxisChange) => clock(c.start) + '–' + clock(c.end);
        for (const s of total > 0 && width > 0 ? stretches(changes, X) : []) {
            const b = node('button', null, 'axis-change' + (s.added ? ' added' : '')), first = s.rows[0]; b.type = 'button'; b.dataset.id = first.id;
            b.style.left = px(Math.min(s.x, width - s.width)); b.style.width = px(s.width > MIN_STRETCH ? s.width - 1 : s.width);
            b.setAttribute('aria-label', [span(first), s.rows.length > 1 ? msg('axis.changeCount', s.rows.length) : kind(first)].join(msg('axis.comma')) + msg('label.separator') + first.title);
            previews(b, s.x + s.width / 2, limit => [
                ...s.rows.slice(0, limit).map(c => item(swatch('var(--accent)', false, c.added), kind(c), c.title, span(c))),
                ...more(s.rows.length - limit),
            ]);
            clicks(b, () => { const next = following(s.rows, c => c.id === picked); picked = next.id; pick(next.id); });
            lane.append(b);
        }
        rove(lane); row.append(label, lane); changesBox.replaceChildren(row);
        if (held !== undefined) [...lane.querySelectorAll<HTMLElement>('button')].find(b => b.dataset.id === held)?.focus({ preventScroll: true });
    }

    // ---------- keyboard ----------
    // One Tab stop per lane, arrows between its marks: two hundred notes must not take two hundred Tabs to get past.
    const buttons = (lane: Element) => [...lane.querySelectorAll<HTMLButtonElement>('button')];
    function rove(lane: Element, to = buttons(lane)[0]) { for (const b of buttons(lane)) b.tabIndex = b === to ? 0 : -1; }
    axis.addEventListener('focusin', e => { const b = e.target as HTMLButtonElement, lane = b.closest('.axis-lane'); if (lane) rove(lane, b); });
    axis.addEventListener('keydown', e => {
        const at = (e.target as Element).closest<HTMLButtonElement>('button'), lane = at?.closest('.axis-lane');
        if (!at || e.metaKey || e.ctrlKey || e.altKey) return;
        // The page plays on Space. On a name, a toggle, it has to press the button instead.
        if (!lane) { if (e.code === 'Space') e.stopPropagation(); return; }
        const list = buttons(lane), i = list.indexOf(at);
        let to: HTMLButtonElement | undefined;
        if (e.key === 'ArrowLeft') to = list[i - 1] ?? at;
        else if (e.key === 'ArrowRight') to = list[i + 1] ?? at;
        else if (e.key === 'Home') to = list[0];
        else if (e.key === 'End') to = list.at(-1);
        else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            const lanes = [...axis.querySelectorAll('.axis-lane')].filter(l => l.querySelector('button')), next = lanes[lanes.indexOf(lane) + (e.key === 'ArrowUp' ? -1 : 1)];
            const from = at.offsetLeft + at.offsetWidth / 2, off = (b: HTMLElement) => Math.abs(b.offsetLeft + b.offsetWidth / 2 - from);
            to = next ? buttons(next).reduce((a, b) => off(b) < off(a) ? b : a) : at;
        } else if (e.key === 'Escape' && !pop.hidden) { hidePop(); to = at; }
        if (!to) return;
        e.preventDefault(); e.stopPropagation();   // the page steps frames with the same arrows
        to.focus();
    });

    function draw() { drawParts(); drawPeople(); drawChanges(); drawView(); }
    /** The length is known only once the film has loaded, and nothing announces it. */
    function measure() {
        const w = track.clientWidth, t = api.total();
        if (w === width && t === total) return false;
        width = w; total = t; draw();
        return true;
    }
    new ResizeObserver(measure).observe(track);
    document.fonts.addEventListener('loadingdone', drawParts);   // which names fit was measured with the fallback font
    draw();

    return {
        setNotes(next: AxisNote[]) { notes = next; if (!measure()) drawPeople(); },
        setTimeline(next: AxisChapter[], at: number[]) { chapters = next; cuts = at; if (!measure()) drawParts(); },
        setChanges(rows: AxisChange[], choose: (id: string) => void) { changes = rows; pick = choose; picked = null; if (!measure()) drawChanges(); },
        setView(next: { a: number; b: number } | null) { range = next; if (!measure()) drawView(); },
        setTime(t: number) { now = t; if (api.total() !== total) measure(); else markNow(); },
    };
}
