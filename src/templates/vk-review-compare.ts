import type { Director } from '../types/review.js';
import type { Segment } from '../types/comparison.js';
import type { Geometry, CompareApi } from '../types/player.js';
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
 * Change points come from /__vk/diff (scripts/lib/diff-job.mjs): N / Shift+N walk them, L loops one, and each
 * answered note of the previous round gets 看前后, or 没看到变化 when nothing changed where it pointed.
 *
 * The clock, the sound and the notes stay the page's: time is always this round's film time.
 */
const css = `
#cmp-toggle { font-size: 12.5px; white-space: nowrap; display: inline-flex; align-items: center; gap: 6px; }
#cmp-toggle[aria-pressed="true"] { background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent-l); }
#cmp-toggle .n { font: 11px var(--mono); color: var(--accent-l); background: color-mix(in srgb, var(--accent) 16%, transparent); border-radius: 999px; padding: 0 6px; }
#cmp-row { display: flex; align-items: center; gap: 10px; min-height: 34px; padding: 2px 0 4px; font-size: 12.5px; flex-wrap: wrap; }
#cmp-row .seg { display: inline-flex; border: 1px solid var(--line2); border-radius: 7px; overflow: hidden; }
#cmp-row .seg button { border: 0; border-radius: 0; background: transparent; color: var(--dim); padding: 3px 10px; }
#cmp-row .seg button[aria-pressed="true"] { background: var(--hover); color: var(--ink); }
#cmp-row .nav { display: inline-flex; align-items: center; gap: 4px; }
#cmp-row .nav button { padding: 2px 8px; }
#cmp-row .nav b { font: 12px var(--mono); color: var(--ink); min-width: 46px; text-align: center; font-weight: 400; }
#cmp-row .what { color: var(--text); min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#cmp-row .what i { font-style: normal; color: var(--dim); }
#cmp-row .tog[aria-pressed="true"] { color: var(--accent-l); border-color: color-mix(in srgb, var(--accent) 50%, transparent); background: color-mix(in srgb, var(--accent) 12%, transparent); }
#frame-old { position: absolute; left: 0; top: 0; border: 0; transform-origin: 0 0; background: #000; }
#box.cmp-flip.side-old #frame, #box.cmp-flip.side-new #frame-old { visibility: hidden; }
#box.cmp-diff #frame { mix-blend-mode: difference; }
#box.cmp-diff.boost { filter: brightness(3.2) contrast(1.15); }
.cmp-badge { position: absolute; z-index: 6; top: 8px; padding: 2px 8px; border-radius: 999px; background: rgba(8,9,10,.94); box-shadow: 0 0 0 1px rgba(255,255,255,.1); color: #d0d3d8; font: 11.5px/1.6 var(--sans); pointer-events: none; white-space: nowrap; }
.cmp-badge.new { color: #f7f8f8; }
.cmp-badge.old { color: var(--accent-l); }
#cmp-divider { position: absolute; z-index: 7; top: 0; bottom: 0; width: 17px; margin-left: -8px; cursor: ew-resize; touch-action: none; }
#cmp-divider::before { content: ''; position: absolute; left: 8px; top: 0; bottom: 0; width: 1px; background: rgba(247,248,248,.85); box-shadow: 0 0 0 1px rgba(0,0,0,.5); }
#cmp-divider::after { content: '‹ ›'; position: absolute; left: -6px; top: 50%; width: 29px; height: 20px; margin-top: -10px; border-radius: 999px; background: rgba(247,248,248,.92); color: #08090a; font: 11px/20px var(--sans); text-align: center; }
.cmp-region { position: absolute; z-index: 5; pointer-events: none; box-sizing: border-box; border: 1px dashed rgba(255,199,158,.9); box-shadow: 0 0 0 1px rgba(0,0,0,.6); border-radius: 2px; }
#cmp-wait { position: absolute; z-index: 8; left: 50%; bottom: 10px; transform: translateX(-50%); padding: 3px 10px; border-radius: 999px; background: rgba(8,9,10,.82); color: var(--dim); font-size: 12px; pointer-events: none; }
#cmp-panel { margin: 8px 8px 0; border: 1px solid var(--line); border-radius: 8px; flex: none; max-height: 40%; overflow: auto; }
#cmp-panel summary { display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 8px 10px; color: var(--text); font-size: 12.5px; list-style: none; position: sticky; top: 0; background: var(--panel); z-index: 1; }
#cmp-panel summary::-webkit-details-marker { display: none; }
#cmp-panel summary::after { content: '▸'; margin-left: auto; color: var(--dim2); font-size: 10px; }
#cmp-panel[open] summary::after { content: '▾'; }
#cmp-panel summary span { color: var(--dim); font-size: 12px; }
.cmp-group { padding: 6px 10px 2px; color: var(--dim); font-size: 11.5px; border-top: 1px solid var(--line); }
.cmp-item { padding: 6px 10px 7px; border-top: 1px solid var(--line); font-size: 12.5px; line-height: 1.6; cursor: pointer; overflow-wrap: anywhere; }
.cmp-item:hover { background: var(--soft); }
.cmp-item.cur { background: color-mix(in srgb, var(--accent) 9%, transparent); }
.cmp-item .t { font: 12px var(--mono); color: var(--ink); background: var(--chip); border-radius: 4px; padding: 2px 6px; margin-right: 6px; }
.cmp-item .k { color: var(--text); }
.cmp-item .out { color: var(--accent-l); background: color-mix(in srgb, var(--accent) 14%, transparent); border-radius: 4px; padding: 1px 6px; font-size: 11px; margin-left: 6px; white-space: nowrap; }
.cmp-item p { margin: 3px 0 0; color: var(--dim); }
.cmp-item p s { color: var(--dim2); }
.cmp-item p.for { color: var(--text); display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
.cmp-layers { display: flex; flex-wrap: wrap; gap: 4px; padding: 4px 8px; }
.cmp-layers button { font-size: 11.5px; padding: 3px 7px; }
.cmp-layers button[aria-pressed="true"] { color: var(--accent-l); border-color: var(--accent); }
.cmp-files { padding: 7px 10px 9px; border-top: 1px solid var(--line); color: var(--dim2); font: 11px/1.6 var(--mono); overflow-wrap: anywhere; }
.prev-row .cmp-watch { margin-left: 6px; padding: 0 8px; font-size: 11.5px; }
.prev-row .cmp-silent { color: var(--warn); background: color-mix(in srgb, var(--warn) 14%, transparent); font-weight: 500; font-size: 11px; border-radius: 4px; padding: 1px 6px; margin-left: 6px; white-space: nowrap; }
`;

const KIND: Record<string, string> = { picture: msg('diff.picture'), shots: msg('diff.shots'), timing: msg('diff.timing'), voice: msg('track.voice'), subtitle: msg('track.subs'), text: msg('diff.text'), chapter: msg('track.chapter'), audio: msg('diff.audio') };
const MODES = [['flip', msg('compare.flip')], ['side', msg('compare.side')], ['wipe', msg('compare.wipe')], ['diff', msg('compare.diff')]];
const EPS = 1e-3;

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

export function mountCompare(api: CompareApi) {
    const { $ } = api;
    const style = document.createElement('style'); style.textContent = css; document.head.append(style);
    const el = <T extends keyof HTMLElementTagNameMap>(tag: T, cls?: string | null, text?: string | null) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
    const box = $('box'), toggle = $('cmp-toggle'), row = $('cmp-row'), panel = $('cmp-panel');

    type Diff = ReturnType<typeof import('../scripts/lib/diff-job.mjs').withNotes>;
    type Row = Diff['hunks'][number];
    interface State { status: string; pair?: { round: number }; diff?: Diff; reason?: string; progress?: number; failed?: boolean }
    let state: State;            // the last answer of /__vk/diff
    let diff: Diff | null = null;             // state.diff when ready
    let on = false, mode = 'flip', side = 'new', loop = false, alternate = false, boost = true, wipeAt = 0.5;
    let selected: Row | null = null;         // the change point N / L act on
    let old: HTMLIFrameElement | null = null, oldD: Director | null = null, oldLast = -1, oldBusy: Promise<void> | null = null;   // the other version's iframe and director
    let geometry: Geometry | null = null, pollTimer = 0, audioIsOld = false;
    let layer = 'local';
    const active = () => layer === 'local' ? diff : diff?.layers?.[layer];
    const hunks = () => active()?.hunks || [];
    const available = () => ['local', 'motion', 'background', 'band'].filter(key =>
        key === 'local' ? diff?.hunks.length : diff?.layers?.[key]?.hunks.length);
    const prevName = () => 'R' + (state?.pair?.round ?? api.round() - 1);
    const thisName = () => (api.round() === api.currentRound() ? msg('compare.now') : 'R' + api.round());

    /* ---------------------------------------------------------------- data */
    const url = () => '/__vk/diff?' + new URLSearchParams({ page: api.page, round: String(api.round()), ...(Math.abs(api.speed - 1) > 1e-6 && { speed: String(Math.round(api.speed * 1e4) / 1e4) }) });
    async function load(start = false): Promise<void> {
        clearTimeout(pollTimer);
        if (!api.ready()) { pollTimer = window.setTimeout(() => load(start), 300); return; }
        try {
            const r = await window.vkFetch(url(), { method: start ? 'POST' : 'GET', cache: 'no-store' });
            if (!r.ok || !/json/.test(r.headers.get('content-type') || '')) throw new Error('unavailable');
            state = await r.json();
        } catch { state = { status: 'unavailable', reason: '' }; }
        // nothing computed yet: start it once, for the round being reviewed
        if (state.status === 'none' && !start) return load(true);
        diff = state.status === 'ready' ? state.diff ?? null : null;
        layer = available()[0] ?? 'local';
        selected = null;
        lastRowKey = '';
        if (state.status === 'building') pollTimer = window.setTimeout(() => load(), 1500);
        renderToggle(); renderPanel(); decoratePrevious(); publishLane(); api.drawTrack();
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
        if (diff.identical || !hunks().length) {
            toggle.disabled = true;
            toggle.append(diff.identical ? msg('compare.same', prevName()) : msg('compare.noChanges', prevName()));
            return;
        }
        toggle.disabled = false;
        toggle.setAttribute('aria-pressed', String(on));
        toggle.append(on ? msg('compare.exit') : msg('compare.open', prevName()), el('span', 'n', String(hunks().length)));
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
        badges.old.textContent = prevName() + msg('compare.old'); badges.new.textContent = thisName();
        const showOld = mode !== 'diff' && !(mode === 'flip' && side === 'new'), showNew = mode !== 'diff' && !(mode === 'flip' && side === 'old');
        badges.old.hidden = !showOld; badges.new.hidden = !showNew;
        Object.assign(badges.old.style, { left: '8px', right: '' });
        Object.assign(badges.new.style, mode === 'flip' ? { left: '8px', right: '' } : { left: '', right: '8px' });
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

    /* ---------------------------------------------------------------- the bar above the scrubber */
    const seg = el('div', 'seg');
    const modeButtons = MODES.map(([id, label]) => { const b = el('button', null, label); b.type = 'button'; b.dataset.mode = id; b.onclick = () => setMode(id); seg.append(b); return b; });
    const nav = el('div', 'nav'), prevB = el('button', null, '‹'), nextB = el('button', null, '›'), count = el('b');
    prevB.title = msg('compare.prev'); nextB.title = msg('compare.next');
    prevB.onclick = () => jump(-1); nextB.onclick = () => jump(1);
    nav.append(prevB, count, nextB);
    const what = el('div', 'what');
    const flipB = el('button', 'tog'); flipB.onclick = () => flip();
    const loopB = el('button', 'tog', msg('compare.loop')); loopB.title = msg('compare.loopHint'); loopB.onclick = () => setLoop(!loop);
    const boostB = el('button', 'tog', msg('compare.boost')); boostB.title = msg('compare.boostHint'); boostB.onclick = () => { boost = !boost; layout(); renderRow(); };
    row.append(seg, nav, what, flipB, boostB, loopB);

    const current = () => { const t = api.current(); return hunks().find(h => t >= h.b[0] - 0.05 && t < h.b[1] + 0.05) || null; };
    function describe(h: Row) {
        const kinds = h.kinds.map((k) => KIND[k] || k).join(' + ');
        const first = h.details?.find((d) => d.before != null || d.after != null);
        return { kinds, text: first ? (first.before != null && first.after != null ? msg('label.quote', first.before) + ' → ' + msg('label.quote', first.after) : first.what + (first.after ? msg('label.quote', first.after) : first.before ? msg('label.quote', first.before) : '')) : h.details?.[0]?.what || '' };
    }
    let lastRowKey = '';
    function renderRow() {
        if (!on) return;
        const h = current() || selected, list = hunks(), i = h ? list.indexOf(h) : -1;
        const key = [mode, side, loop, alternate, boost, i, current() ? 1 : 0].join('|');
        if (key === lastRowKey) return;
        lastRowKey = key;
        for (const b of modeButtons) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
        count.textContent = (i >= 0 ? i + 1 : '–') + ' / ' + list.length;
        what.replaceChildren();
        if (h) {
            const d = describe(h);
            what.append(api.tc(h.b[0]) + '–' + api.tc(h.b[1]) + ' · ' + d.kinds, ...(d.text ? [el('i', null, ' · ' + d.text)] : []), ...(current() ? [] : [el('i', null, msg('compare.away'))]));
            what.title = what.textContent;
        } else what.append(el('i', null, msg('compare.first')));
        flipB.hidden = mode !== 'flip';
        flipB.textContent = side === 'old' ? msg('compare.viewOld', prevName()) : msg('compare.currentHint');
        flipB.setAttribute('aria-pressed', String(side === 'old'));
        boostB.hidden = mode !== 'diff'; boostB.setAttribute('aria-pressed', String(boost));
        loopB.setAttribute('aria-pressed', String(loop));
        loopB.textContent = loop && alternate ? msg('compare.alternate') : msg('compare.loop');
        markPanel();
    }

    /* ---------------------------------------------------------------- actions */
    function setOn(next: boolean) {
        if (next === on) return;
        if (next && (!diff || !hunks().length)) return;
        on = next;
        document.body.classList.toggle('comparing', on);
        row.hidden = !on;
        if (on) {
            ensureOld();
            box.append(badges.old, badges.new, divider, wait);
            if (!selected) selected = current() || hunks()[0];
            panel.open = true;   // the list of changes is what this mode is read by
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
        lastRowKey = ''; renderToggle(); renderRow(); markPanel(); layout(); syncOld(true); api.drawTrack();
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
    function select(h: Row, { seek = true } = {}) {
        if (!h) return;
        selected = h;
        if (seek) api.seek(Math.max(0, h.b[0]));
        lastRowKey = ''; renderRow(); drawRegions();
    }
    function jump(dir: number) {
        const list = hunks(), t = api.current();
        const next = dir > 0 ? list.find(h => h.b[0] > t + 0.05) : [...list].reverse().find((h) => h.b[0] < t - 0.3);
        if (!next) return api.say(dir > 0 ? msg('compare.last') : msg('compare.start'));
        api.say('');
        select(next);
    }
    function setLoop(next: boolean, alt = false, keep = false) {
        loop = next; alternate = next && alt;
        if (loop && !keep) selected = current() || selected || hunks()[0];   // L loops the change the playhead is in
        lastRowKey = ''; renderRow();
    }
    // while looping: back to a little before the change point once it has played out, flipping sides when asked to
    const PRE = 0.6, POST = 0.4;
    api.hooks.tick.push((t: number) => {
        if (on) renderRow();
        if (!on || !loop || !selected) return;
        if (t >= Math.min(api.total() - 0.05, selected.b[1] + POST) || t < selected.b[0] - PRE - 0.5) {
            if (alternate) { side = side === 'old' ? 'new' : 'old'; applyAudio(); layout(); }
            api.seek(Math.max(0, selected.b[0] - PRE));
        }
    });
    api.hooks.seek.push(() => { if (on) window.setTimeout(() => { renderRow(); drawRegions(); }); });
    api.hooks.pause.push(() => { if (on) { drawRegions(); renderRow(); } });

    /** 看前后: the change that answers a note, looping, the picture alternating between the two rounds. */
    function watch(h?: Row) {
        if (!h) return;
        setOn(true);
        if (!on) return;
        mode = 'flip'; side = 'old'; api.columns(1);
        select(h, { seek: false });
        setLoop(true, true, true);
        applyAudio(); layout();
        api.seek(Math.max(0, h.b[0] - PRE));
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

    /* ---------------------------------------------------------------- the list in the side rail */
    function item(h: Row) {
        const d = describe(h), node = el('div', 'cmp-item');
        node.dataset.hunk = h.id;
        node.append(el('span', 't', api.tc(h.b[0])), el('span', 'k', d.kinds));
        if (!h.inScope && state?.pair) node.append(el('span', 'out', msg('compare.extra')));
        for (const id of h.notes || []) {
            const n = diff?.notes?.[id];
            if (n) { const p = el('p', 'for', msg('compare.note') + api.tc(n.t) + ' · ' + n.text); p.dataset.note = id; node.append(p); }
        }
        for (const x of (h.details || []).slice(0, 3)) {
            const p = el('p');
            if (x.before != null && x.after != null) { p.append(x.what + msg('label.separator'), el('s', null, x.before), ' → ' + x.after); }
            else p.textContent = x.what + (x.after ? msg('label.separator') + x.after : x.before ? msg('label.separator') + x.before : '') + (x.id && x.track === 'shots' ? ' ' + x.id : '');
            node.append(p);
        }
        if (h.details?.length > 3) node.append(el('p', null, msg('compare.moreItems', (h.details.length - 3))));
        if (h.approx) node.append(el('p', null, msg('compare.approx')));
        node.onclick = () => { setOn(true); api.pause(); select(h); };
        return node;
    }
    function renderPanel() {
        panel.hidden = !diff || !hunks().length;
        if (!diff || panel.hidden) return;
        const list = hunks(), outside = list.filter(h => !h.inScope), inside = list.filter(h => h.inScope);
        $('cmp-title').textContent = prevName() + ' → ' + thisName() + msg('compare.changes');
        $('cmp-count').textContent = msg('compare.count', list.length) + (outside.length && inside.length ? ' · ' + outside.length + msg('compare.outside') : '');
        const nodes = [];
        if (diff.layers && Object.keys(diff.layers).length) {
            const tabs = el('div', 'cmp-layers');
            for (const key of available()) {
                const count = key === 'local' ? diff.hunks.length : diff.layers[key].hunks.length;
                const button = el('button', null, msg('compare.layer.' + key) + ' · ' + count);
                button.type = 'button';
                button.dataset.layer = key;
                button.setAttribute('aria-pressed', String(key === layer));
                button.onclick = () => {
                    if (key === layer) return;
                    layer = key;
                    selected = current() || hunks()[0];
                    setLoop(false);
                    renderToggle(); renderPanel(); decoratePrevious(); publishLane(); drawRegions(); api.drawTrack();
                    panel.scrollTop = 0;
                };
                tabs.append(button);
            }
            nodes.push(tabs);
        }
        if (inside.length) { if (outside.length) nodes.push(el('div', 'cmp-group', msg('compare.inside'))); nodes.push(...inside.map(item)); }
        if (outside.length) { if (inside.length) nodes.push(el('div', 'cmp-group', msg('compare.unrelated'))); nodes.push(...outside.map(item)); }
        const f = diff.files || {}, files = [...(f.changed || []).map(x => msg('file.changed') + x), ...(f.added || []).map(x => msg('file.added') + x), ...(f.removed || []).map(x => msg('file.removed') + x)];
        if (files.length) nodes.push(el('div', 'cmp-files', files.slice(0, 8).join('\n') + (files.length > 8 ? msg('compare.fileCount', files.length) : '')));
        $('cmp-list').replaceChildren(...nodes);
        if (diff.errors?.length) $('cmp-list').prepend(el('div', 'cmp-group', msg('compare.errors') + api.tc(diff.errors[0].t)));
        markPanel();
    }
    function markPanel() {
        const id = on ? (current() || selected)?.id : undefined;
        for (const n of $('cmp-list').querySelectorAll<HTMLElement>('.cmp-item')) n.classList.toggle('cur', n.dataset.hunk === id);
    }

    /* The previous round's answered notes: 看前后, or 没看到变化 when nothing changed where the note pointed. */
    function decoratePrevious() {
        for (const rowEl of document.querySelectorAll<HTMLElement>('#prev-list .prev-row')) {
            rowEl.querySelector('.cmp-watch')?.remove(); rowEl.querySelector('.cmp-silent')?.remove();
            const check = active()?.checks?.[rowEl.dataset.note ?? ''];
            if (!check || check.status === 'declined') continue;   // nothing was promised there
            const anchor = rowEl.querySelector('b');
            if (check.changed) {
                const b = el('button', 'cmp-watch', msg('compare.watch')); b.type = 'button';
                b.title = msg('compare.loopBoth', prevName());
                b.onclick = () => watch(hunks().find(h => h.id === check.hunks[0]));
                anchor?.after(b);
            } else if (layer === 'local' && check.status === 'done') {
                const m = el('span', 'cmp-silent', msg('compare.silent'));
                m.title = msg('compare.unmodified', prevName());
                anchor?.after(m);
            }
        }
    }
    addEventListener('vk-prev-rendered', decoratePrevious);

    /* ---------------------------------------------------------------- timelines */
    // the scrubber: a mark over each change point (orange: answers a note; hollow: outside every note)
    api.hooks.draw.push((g, X, mid: number) => {
        if (!diff) return;
        for (const h of hunks()) {
            const x0 = X(h.b[0]), x1 = Math.max(x0 + 3, X(h.b[1]));
            g.fillStyle = on ? 'rgba(255,159,90,.95)' : 'rgba(255,159,90,.5)';
            if (h.inScope || !state?.pair) g.fillRect(x0, mid + 5, x1 - x0, 3);
            else { g.fillRect(x0, mid + 5, x1 - x0, 1); g.fillRect(x0, mid + 7, x1 - x0, 1); g.fillRect(x0, mid + 5, 1, 3); g.fillRect(x1 - 1, mid + 5, 1, 3); }
        }
    });
    // the timeline drawer: one lane on top, a clip per change point
    const laneBefore = api.extraTimeline.actions;
    function publishLane() {
        const mine = hunks().length ? [{ id: 'diff', label: prevName() + ' → ' + thisName() + (layer === 'local' ? '' : ' · ' + msg('compare.layer.' + layer)), kind: 'diff', clips: hunks().map(h => {
            const d = describe(h);
            return { id: h.id, label: d.kinds, text: d.text, start: h.b[0], end: Math.max(h.b[1], h.b[0] + 0.2), kind: 'diff', hunk: h.id, context: (h.inScope ? msg('compare.linked') : msg('compare.unrelated')) + (h.targets?.shots?.length ? msg('compare.shots') + h.targets.shots.slice(0, 3).join(', ') : '') };
        }) }] : [];
        api.extraTimeline.tracks = [...api.extraTimeline.tracks.filter(t => t.kind !== 'diff'), ...mine];
        api.extraTimeline.version++;
    }
    api.extraTimeline.actions = (clip) => {
        if (clip.kind !== 'diff') return laneBefore?.(clip) || [];
        const h = hunks().find(x => x.id === clip.hunk);
        if (!h) return [];
        const see = el('button', null, msg('compare.watch')); see.onclick = () => watch(h);
        const side2 = el('button', null, msg('compare.both')); side2.onclick = () => { setOn(true); setMode('side'); api.pause(); select(h); };
        return [see, side2];
    };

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
        state: () => ({ on, mode, side, loop, alternate, status: state?.status, hunks: hunks().length, selected: selected?.id || null, oldFrame: oldLast, oldReady: !!oldD, audioIsOld }),
        open: () => setOn(true), close: () => setOn(false), setMode, flip, jump, watch: (id: string) => watch(hunks().find(h => h.id === id)), reload: () => load(),
    };
}
