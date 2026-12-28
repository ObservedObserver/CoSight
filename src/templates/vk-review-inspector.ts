import type { Edit, Wave, Director, Clip, Track, ReviewDetails, ReviewData } from '../types/review.js';
import type { ProbeResult, InspectorApi, ScriptSection, Target } from '../types/player.js';
import type { ResolvedClip, ResolvedTrack, Timebase } from '../types/timeline.js';
import { $, node, reviewer, settled } from './vk-review-dom.js';
import { msg, htmlText } from './vk-review-i18n.mjs';
import { assembleTimeline, classifyLegacyTrack, frameAt, fromFilm, isReviewTrack, legacyKind, repeatedIds, toFilm } from './vk-timeline.mjs';

type Layer = Pick<ResolvedTrack, 'medium' | 'role'>;
type DisplayClip = Clip & ResolvedClip & Layer & { trackId: string; trackLabel: string; kind: string; idScope?: 'track' };
type Lane = Omit<Track, 'clips'> & Layer & { order: number; clips: DisplayClip[]; stem?: WaveSpan };
/** A waveform and the film second it begins at. */
type WaveSpan = { start: number; wave: Wave };

const group = (tr: Lane) => tr.kind === 'diff' || tr.kind === 'chapter' ? tr.kind : tr.medium;
const groupRank = { diff: 0, chapter: 1, video: 2, audio: 3, text: 4, data: 5 };
const audioRank = (tr: Lane) => tr.kind === 'voice' ? 0 : tr.kind === 'take' ? 1 : 2;
const implementationLabel = ({ implementation }: ResolvedClip) => implementation && [implementation.file, implementation.symbol].filter(Boolean).join(' · ');

// Review-only lanes already use film seconds and never participate in shot alignment or voice replacement.
function overlay(tr: Track): Lane {
    const layer = classifyLegacyTrack(tr) ?? { medium: tr.kind === 'take' ? 'audio' : 'data', role: tr.kind };
    const clips = tr.clips.filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.start < c.end).map(c => ({
        ...c, ...layer, kind: c.kind || tr.kind, trackId: tr.id, trackLabel: tr.label,
        ref: tr.id + '/' + c.id, key: 'review:' + tr.id + '/' + c.id,
    }));
    return { ...tr, ...layer, order: 0, clips };
}

export function reviewLanes(info: ReviewDetails | undefined, cuts: number[], timebase: Timebase, audio: Track[], extra: Track[]) {
    const inputs = new Map<string, { track: Track; clip: Clip }>();
    const timeline = assembleTimeline(info, cuts, timebase, audio, inputs);
    const repeated = repeatedIds(timeline.alignment);
    const lanes: Lane[] = timeline.tracks.map(tr => {
        const { medium, role, order, id } = tr, kind = legacyKind(tr);
        const inferred = tr.origin === 'inferred';
        const label = inferred ? msg('timeline.cuts') : medium === 'video' && role === 'broll' ? msg('track.broll') : tr.label;
        const clips = tr.clips.map((c, i) => {
            const raw = inputs.get(c.ref)!.clip;
            const source = raw.source || implementationLabel(c);
            return { ...raw, ...c, source, label: c.label || c.id, medium, role, kind: medium === 'video' ? kind : raw.kind || kind,
                trackId: id, trackLabel: label, key: c.ref,
                ...(medium === 'video' && repeated.has(c.id) && { idScope: 'track' as const }),
                ...(tr.origin === 'page' && { sourceStart: raw.start, sourceEnd: raw.end }),
                ...(inferred && { label: msg('timeline.clip', i + 1), context: msg('timeline.unnamed'),
                    sourceStart: fromFilm(c.start, 'page', timebase), sourceEnd: fromFilm(c.end, 'page', timebase) }) };
        });
        const auto = clips.length > 0 && inputs.get(clips[0].ref)!.track.auto;
        return { id, label, kind, medium, role, order, auto, clips };
    });
    for (const tr of [...(info?.tracks || []), ...audio].filter(isReviewTrack).concat(extra)) lanes.push(overlay(tr));
    lanes.sort((a, b) => groupRank[group(a)] - groupRank[group(b)]
        || (a.medium === 'video' ? b.order - a.order : a.medium === 'audio' ? audioRank(a) - audioRank(b) : 0));
    return { lanes, primaryId: timeline.primaryVideoTrackId, cuts: timeline.cuts };
}

export function searchClips(clips: DisplayClip[], query: string) {
    const terms = query.toLocaleLowerCase().trim().split(/\s+/);
    return clips.filter(c => {
        const role = c.role.toLocaleLowerCase(), track = c.trackId.toLocaleLowerCase();
        const fields = [c.label, c.text, c.id, c.take, c.trackLabel, c.ref, role, track].map(v => String(v || '').toLocaleLowerCase());
        return terms.every(term => {
            if (term.startsWith('role:')) return role === term.slice(5);
            if (term.startsWith('track:')) return track === term.slice(6);
            return fields.some(field => field.includes(term));
        });
    });
}

const icon = (path: string) => `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
const ICONS = {
    search: icon('M11 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M10 10l3.5 3.5'),
    minus: icon('M4 8h8'), plus: icon('M4 8h8M8 4v8'),
    thumbs: icon('M2.5 4.5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1zM2.5 10.5l3-3 3 3 2-2 3 2.5'),
    refresh: icon('M13 8a5 5 0 1 1-1.5-3.5M13 2.5V5h-2.5'),
    solo: icon('M2.5 6v4H5l3 2.5v-9L5 6zM10.5 6a3 3 0 0 1 0 4M12.5 4a6 6 0 0 1 0 8'),
};
// Stretches the timeline offers to show, in seconds. A pinch can stop anywhere in between, down to MIN_SPAN.
const SPANS = [2, 5, 10, 20, 60, 180, 600], MIN_SPAN = .5;

/** Timeline inspection and optional project-specific audio controls. */
export function mountInspector(api: InspectorApi) {
    const side = $('side'), composer = $('add'), notesPane = node('div'); notesPane.id = 'notes-pane';
    for (const child of [...side.children]) if (child !== composer) notesPane.append(child);
    const head = node('div'), tabs = node('div'), actions = node('div');
    head.id = 'side-head'; tabs.id = 'side-tabs'; actions.id = 'side-actions'; tabs.setAttribute('role', 'tablist');
    head.append(tabs, actions);
    const inspectTab = node('button', msg('inspect.tab')), notesTab = node('button');
    notesTab.innerHTML = `${htmlText('notes.tab')}<em id="notes-count"></em>`;
    inspectTab.id = 'inspect-tab'; notesTab.id = 'notes-tab';
    for (const b of [notesTab, inspectTab]) { b.setAttribute('role', 'tab'); tabs.append(b); }
    const pane = node('section'); pane.id = 'inspect-pane';
    pane.innerHTML = `<div class="inspect-heading">${htmlText('inspect.now')}<span id="now-time"></span></div><div id="active-clips"></div>`
        + `<div class="inspect-heading">${htmlText('inspect.selected')}</div><div id="selection-hint" class="detail-empty">${htmlText('inspect.select')}</div><div id="clip-detail"></div>`
        + `<details id="project-info"><summary>${htmlText('inspect.project')}<span id="info-count"></span></summary><div id="project-title">${htmlText('inspect.assembly')}</div><div id="mix-summary" class="inspect-caption"></div><div id="inspect-status" role="status"></div>`
        + `<div class="inspect-heading">${htmlText('inspect.layers')}</div><ol id="layer-list"></ol><p id="layer-description" class="inspect-caption"></p></details>`;
    side.prepend(head, pane, notesPane);
    $('notes-count').textContent = String(api.notes().length || '');
    // Side panes by name; other modules (the recorder, the compare view) add theirs through the returned addTab.
    const panes = new Map<string, [HTMLElement, HTMLElement]>([['notes', [notesTab, notesPane]], ['inspect', [inspectTab, pane]]]);
    let currentTab = 'notes';
    function tab(which: string) {
        const target = panes.get(which);
        if (!target || target[0].hidden) return;
        currentTab = which;
        for (const [name, [button, body]] of panes) { body.hidden = name !== which; button.setAttribute('aria-selected', String(name === which)); }
        for (const el of actions.children) (el as HTMLElement).classList.toggle('off', (el as HTMLElement).dataset.tab !== which);
        fitTabs();
        dispatchEvent(new CustomEvent('vk-side-tab', { detail: which }));
    }
    /** A control at the right end of the tab row, there only while its tab is open. */
    function tabAction(name: string, el: HTMLElement) {
        el.dataset.tab = name;
        el.classList.toggle('off', name !== currentTab);
        actions.append(el);
        fitTabs();
    }
    // Four English names and a control do not fit a 300 px rail: tighten first, then give the control its own line.
    function fitTabs() {
        head.className = '';
        for (const step of ['tight', 'wrap']) if (head.scrollWidth > head.clientWidth) head.classList.add(step);
    }
    new ResizeObserver(fitTabs).observe(head);
    new MutationObserver(fitTabs).observe(head, { childList: true, characterData: true, attributes: true, attributeFilter: ['hidden'], subtree: true });
    inspectTab.onclick = () => tab('inspect'); notesTab.onclick = () => tab('notes'); tab('notes');
    tabAction('notes', $('copy'));

    const assembly = node('section'); assembly.id = 'assembly'; assembly.setAttribute('aria-label', msg('timeline.readOnly'));
    assembly.innerHTML = `
      <div id="assembly-notice"><span id="assembly-note" hidden></span></div>
      <div id="timeline-bar" class="whole"><div id="timeline-bar-track" role="scrollbar" tabindex="0" aria-controls="timeline-scroll" aria-orientation="horizontal" aria-valuemin="0" aria-label="${htmlText('timeline.bar')}" title="${htmlText('timeline.barHint')}"><i id="timeline-thumb"></i></div></div>
      <div id="assembly-grid"><div id="lane-labels"></div><div id="timeline-scroll"><div id="timeline-space"><canvas id="assembly-canvas" tabindex="0" role="slider" aria-label="${htmlText('timeline.slider')}" aria-valuemin="0"></canvas></div></div></div>
`;
    document.body.append(assembly);
    const tools = $('timeline-tools');
    tools.innerHTML = `
      <div id="timeline-search">${ICONS.search}<input id="assembly-search" type="search" title="${htmlText('search.hint')}" placeholder="${htmlText('timeline.search')}" aria-label="${htmlText('timeline.search')}">
        <div id="search-results" aria-live="polite" hidden></div></div>
      <div id="timeline-scale" role="group" aria-label="${htmlText('timeline.zoom')}">
        <button id="timeline-zoom-out" aria-label="${htmlText('timeline.out')}" title="${htmlText('timeline.out')}">${ICONS.minus}</button>
        <select id="timeline-zoom" aria-label="${htmlText('timeline.scale')}" title="${htmlText('timeline.scale')}"></select>
        <button id="timeline-zoom-in" aria-label="${htmlText('timeline.in')}" title="${htmlText('timeline.in')}">${ICONS.plus}</button>
      </div>`;
    tools.hidden = false;
    const rulerCell = node('div', null, 'lane-ruler'), backButton = node('button', msg('timeline.locate'));
    backButton.id = 'locate-playhead'; backButton.hidden = true; backButton.onclick = () => { following = true; locate(); };
    rulerCell.append(backButton);
    // The timeline is a drawer under the picture; T toggles it.
    const DRAWER_KEY = 'vk-review:timeline-open';
    let drawerOpen = false;
    function setDrawer(open: boolean, remember = true) {
        drawerOpen = open;
        document.body.classList.toggle('timeline-open', open);
        $('timeline-toggle').setAttribute('aria-expanded', String(open));
        $('timeline-scale').hidden = !open;
        if (remember) try { localStorage.setItem(DRAWER_KEY, open ? '1' : '0'); } catch {}
        if (open) { resize(); locate(); } else api.fit();
    }
    $('timeline-toggle').hidden = false;
    $('timeline-toggle').onclick = () => setDrawer(!drawerOpen);

    const scroll = $('timeline-scroll'), space = $('timeline-space'), canvas = $('assembly-canvas');
    const RULER = 26, NAME_ROW = 18;
    // Sits in the shot lane's name cell, which is rebuilt with the lanes.
    const thumbsAction = node('button', null, 'solo'); thumbsAction.id = 'thumbs-action'; thumbsAction.hidden = true;
    // Lanes are as tall as what they show: room for a waveform or a filmstrip, a thin strip for text.
    const LANE_H: Record<string, number> = { shot: 34, voice: 46, take: 46, music: 30, text: 26, marker: 26 };
    let lanes: Lane[] = [], tracks: Lane[] = [];   // `tracks` are the drawn ones: chapters and changes are on the axis above
    let flat: DisplayClip[] = [], selected: DisplayClip | null = null, span = Infinity, width = 1, audioData: ReviewData | null = null, dataWarning = '', seenDirector: Director | null = null, seenDetails: ReviewDetails | undefined | null = null, seenError: string | null | undefined = null;
    let activeKey = '', dirty = true, lastT = -1, lastTick = 0, wasPlaying = false, mounted = false, seenExtra: number | undefined, seenAuto: ProbeResult | undefined;
    type Stems = Awaited<ReturnType<typeof import('../scripts/lib/review-stems.mjs').stemsResponse>>;
    type Strip = { cell: number[]; count: number; every: number; cols: number; perSheet: number; generatedAt: string; urls: string[] };
    let stems: Stems | null = null, strip: (Strip & { images: (HTMLImageElement | null)[] }) | null = null;
    let tops: number[] = [], heights: number[] = [], basic = false, soloUrl = '';
    let primaryId: string | undefined, tagged = false;
    const primary = (tr: Lane) => tr.medium === 'video' && tr.id === primaryId;
    const laneH = (tr: Lane) => primary(tr) && strip?.images.some(Boolean) ? 68 : LANE_H[tr.kind] ?? 34;
    const lanesBottom = () => tops.length ? tops.at(-1)! + heights.at(-1)! : RULER;
    function layoutLanes() {
        tops = []; heights = [];
        let y = RULER;
        for (const tr of tracks) { const h = laneH(tr); tops.push(y); heights.push(h); y += h; }
    }
    const rowAt = (y: number) => tops.findIndex((top, i) => y >= top && y < top + heights[i]);

    const limit = () => api.total() || 1;
    const xAt = (t: number) => t / limit() * width - scroll.scrollLeft;
    const fromX = (x: number) => Math.max(0, Math.min(limit(), (x + scroll.scrollLeft) / width * limit()));
    const clean = (s: unknown): string => String(s ?? '').replace(/[{}]/g, '');

    function audioWarnings(data: ReviewData | null, wired: boolean) {
        if (!data?.warningMessages) return data?.warnings || [];
        return data.warningMessages.filter(([key]) => !wired || key !== 'data.noProfile').map(args => msg(...args));
    }

    let timebase: Timebase;
    function rebuild() {
        const d = api.director(); if (!d) return;
        const info = api.details();
        seenDirector = d; seenDetails = info; seenError = api.error();
        timebase = { lead: Number(d.lead || 0), sourceFps: d.fps, outputFps: api.fps(), totalFrames: d.totalFrames };
        const factor = timebase.sourceFps / timebase.outputFps;
        basic = !info?.tracks;
        const audio = audioData?.tracks || [], overlays = [...(api.extraTracks?.() || [])];
        const music = stems?.music;
        if (music && ![...(info?.tracks || []), ...audio, ...overlays].some(t => t.kind === 'music')) {
            const length = toFilm(music.wave.duration, 'page', timebase), end = Math.min(limit(), length);
            overlays.push({ id: 'music', label: msg('track.music'), kind: 'music', clips: [{ id: 'music-bed', label: music.file.split('/').pop(), kind: 'music', start: 0, end, source: music.file,
                wave: { duration: length, peaks: music.wave.peaks },
                context: msg('timeline.musicFile') + (music.choices ? msg('timeline.otherChoices') + music.choices.filter(f => f !== music.file).join('、') : '') }] });
        }
        let cuts: number[];
        ({ lanes, primaryId, cuts } = reviewLanes(info, d.cuts || [], timebase, audio, overlays));
        lanes = lanes.filter(tr => tr.kind !== 'diff');
        tracks = lanes.filter(tr => tr.kind !== 'chapter');
        tagged = tracks.some(tr => tr.medium === 'video' && tr.order > 0);
        attachStems();
        seenExtra = api.extraVersion?.(); seenAuto = api.auto?.();
        flat = lanes.flatMap(tr => tr.clips);
        if (selected) {
            selected = flat.find(c => c.key === selected?.key) || null;
            if (!selected) announce(null);
        }
        $('project-title').textContent = info?.title || msg('inspect.assembly');
        if (info?.title) document.title = info.title + msg('review.suffix');
        const voiceCount = flat.filter(c => c.kind === 'voice').length;
        const shotCount = flat.filter(c => c.medium === 'video').length;
        const mix = audioData?.mix;
        $('mix-summary').textContent = msg('inspect.summary', shotCount, voiceCount, api.tc(api.total()), mix?.lufs != null ? ' · ' + msg('mix.original') + ' ' + mix.lufs + ' LUFS' : '');
        // The "not wired" messages of the explicit route do not apply once the page's own modules filled the timeline.
        const wired = tracks.some(t => t.kind === 'voice');
        const warnings = [...audioWarnings(audioData, wired), wired ? '' : dataWarning, ...(stems?.warnings || []), ...(info?.problems || [])];
        if (api.error()) warnings.push(msg('timeline.basic'));
        const auto = api.auto?.();
        const note = $('assembly-note');
        note.hidden = !basic;
        if (basic) {
            note.textContent = msg('timeline.onlyCuts') + (auto?.reason ? ' · ' + auto.reason : auto ? '' : msg('timeline.restart'));
            note.title = msg('timeline.conventions');
            warnings.push(msg('timeline.cutsReason') + (auto?.reason || msg('timeline.oldPlugin')));
        }
        if (mix?.duration && Math.abs(mix.duration - api.total()) > .5) warnings.push(msg('timeline.duration'));
        $('inspect-status').textContent = warnings.filter(Boolean).join('\n');
        $('info-count').textContent = warnings.filter(Boolean).length ? msg('inspect.notices', warnings.filter(Boolean).length) : '';
        $('layer-description').textContent = info?.description || msg('inspect.fallback');
        $('layer-list').replaceChildren(...(info?.layers || []).map(l => { const li = node('li'); li.append(node('strong', l.label), node('small', l.source)); return li; }));
        layoutLanes();
        typical.clear();
        $('lane-labels').replaceChildren(rulerCell, ...tracks.map((t, i) => {
            const e = node('div', null, 'lane-label'), name = node('span', t.label);
            e.dataset.count = String(t.clips.length); e.style.height = heights[i] + 'px'; e.classList.toggle('slim', heights[i] < 40);
            const count = t.kind === 'music' && t.clips.length === 1 ? (t.clips[0].label || '') : msg(
                t.kind === 'marker' ? 'timeline.arrangements' : t.kind === 'voice' ? 'timeline.lines' : 'timeline.clips', t.clips.length);
            e.append(name); e.title = t.label + ' · ' + count + (t.clips.some(c => c.wave) ? '\n' + msg('timeline.waveScale') : '');
            const stem = t.kind === 'music' ? stems?.music : t.kind === 'voice' && t.auto ? stems?.voice : null;
            if (stem && Math.abs(factor - 1) < 1e-6 && api.audioSrc) {
                const url = '/' + stem.file.split('/').map(encodeURIComponent).join('/');
                const solo = node('button', null, 'solo'); solo.innerHTML = ICONS.solo; solo.title = msg('timeline.soloHint');
                solo.setAttribute('aria-label', msg('timeline.soloTrack', t.label));
                solo.setAttribute('aria-pressed', String(soloUrl === url));
                solo.onclick = () => { soloUrl = soloUrl === url ? '' : url; try { api.auditionSource(soloUrl || api.audioSrc!); } catch {} rebuild(); };
                e.append(solo);
            }
            if (primary(t)) e.append(thumbsAction);
            return e;
        }));
        activeKey = ''; fillSpans(); resize();
        if (!mounted) {
            const asked = Number(new URLSearchParams(location.search).get('span'));
            if (asked > 0) setSpan(asked);
            else if (limit() > 90) setSpan(60);
        }
        api.onTimeline({ cuts, chapters: lanes.filter(tr => tr.kind === 'chapter').flatMap(tr => tr.clips)
            .sort((a, b) => a.start - b.start).map(c => ({ start: c.start, end: c.end, label: clean(c.label) })) });
        // Drawing the same clip again would end an input method's composition in the open text box.
        if (!selected || facts(selected) !== shownFacts || !$('clip-detail').querySelector('textarea:not([hidden])')) showSelection();
        if (!results.hidden) search(); mounted = true;
        // Last, so a listener can already ask what the timeline has at some time.
        const named = lanes.filter(tr => tr.kind === 'chapter' || primary(tr)).flatMap(tr => tr.clips).map(c => [c.start, c.end, c.id, c.label]);
        const key = JSON.stringify([api.total(), cuts, named, script()]);
        if (key !== scriptKey) { scriptKey = key; dispatchEvent(new CustomEvent('vk-script')); }
    }

    let scriptKey = '';
    /** Every narration line under the chapter it is spoken in. */
    function script() {
        const chapters = lanes.filter(tr => tr.kind === 'chapter').flatMap(tr => tr.clips).sort((a, b) => a.start - b.start);
        const lines = lanes.filter(tr => tr.kind === 'voice').flatMap(tr => tr.clips).sort((a, b) => a.start - b.start);
        const sections: ScriptSection[] = [];
        let seen: DisplayClip | undefined | null = null;
        for (const c of lines) {
            // A line cut in a few frames before its chapter still belongs to it.
            const at = c.start + Math.min(.5, (c.end - c.start) / 2), chapter = chapters.filter(k => k.start <= at).pop();
            if (!sections.length || chapter !== seen) sections.push({ label: clean(chapter?.label), start: chapter?.start ?? c.start, lines: [] });
            seen = chapter;
            sections.at(-1)!.lines.push({ key: c.key!, start: c.start, end: c.end, text: clean(c.text || c.label) });
        }
        return sections;
    }

    // Waveforms for the page's voice lines and the music lane, from the stems the server found beside the mix.
    function slicePeaks(wave: Wave, from: number, to: number) {
        const rate = wave.peaks.length / wave.duration;
        const a = Math.max(0, Math.floor(from * rate)), b = Math.min(wave.peaks.length, Math.ceil(to * rate));
        return b > a ? wave.peaks.slice(a, b) : null;
    }
    function attachStems() {
        if (!stems) return;
        const voice = tracks.find(t => t.kind === 'voice' && t.auto);
        // The voice stem runs on the page clock, the mix on the film clock.
        if (voice && stems.voice) {
            const { peaks, duration } = stems.voice.wave, start = toFilm(0, 'page', timebase);
            voice.stem = { start, wave: { peaks, duration: toFilm(duration, 'page', timebase) - start } };
        } else if (voice && stems.mix) voice.stem = { start: 0, wave: stems.mix.wave };
        if (voice) for (const c of voice.clips) {
            const peaks = stems.voice ? slicePeaks(stems.voice.wave, fromFilm(c.start, 'page', timebase), fromFilm(c.end, 'page', timebase)) : stems.mix ? slicePeaks(stems.mix.wave, c.start, c.end) : null;
            if (peaks) c.wave = { duration: c.end - c.start, peaks };
        }
        if (voice && !stems.voice && stems.mix) {
            voice.label += msg('timeline.mixWave');
            for (const c of voice.clips) c.trackLabel = voice.label;
        }
    }
    async function loadStems() {
        if (!api.audioSrc) return;
        try {
            const r = await window.vkFetch('/__vk/stems?' + new URLSearchParams({ audio: api.audioSrc }), { cache: 'no-store' });
            if (!r.ok || !/json/.test(r.headers.get('content-type') || '')) return;   // an older dev server answers with the page itself
            const data = await r.json();
            if (data.schema !== 1) return;
            stems = data;
            if (api.director()) rebuild();
        } catch {}
    }
    // Filmstrip in the shot lane: small frames every few seconds of the film, captured by `vk thumbs`.
    const thumbsUrl = () => '/__vk/thumbs?' + new URLSearchParams({ page: api.pageQuery || '', ...(Math.abs(api.cutSpeed - 1) > 1e-6 && { speed: String(Math.round(api.cutSpeed * 1e4) / 1e4) }) });
    thumbsAction.onclick = () => loadThumbs(true);
    let thumbsTimer = 0, thumbsSeen = '';
    function showThumbs(data: { status: string; index?: Strip; stale?: boolean }) {
        const index = data.index, building = data.status === 'building';
        const name = building ? msg('thumbs.building') : !index ? msg('thumbs.build') : data.stale ? msg('thumbs.stale') : '';
        thumbsAction.hidden = !name;
        thumbsAction.disabled = building;
        thumbsAction.innerHTML = index || building ? ICONS.refresh : ICONS.thumbs;
        thumbsAction.setAttribute('aria-label', name);
        thumbsAction.title = building ? name : name + '\n' + msg('thumbs.hint');
        clearTimeout(thumbsTimer);
        if (data.status === 'building') thumbsTimer = window.setTimeout(loadThumbs, 2500);
        if (!index?.urls?.length) return;
        const key = index.generatedAt + index.urls.join();
        if (key === thumbsSeen) return;
        thumbsSeen = key;
        const next = { ...index, images: index.urls.map((): HTMLImageElement | null => null) };
        index.urls.forEach((url, i) => { const img = new Image(); img.onload = () => { next.images[i] = img; if (strip !== next) { strip = next; rebuild(); } dirty = true; }; img.src = url; });
    }
    async function loadThumbs(start = false) {
        try {
            const r = await window.vkFetch(thumbsUrl(), { method: start ? 'POST' : 'GET', cache: 'no-store' });
            if (!r.ok || !/json/.test(r.headers.get('content-type') || '')) return;
            const data = await r.json();
            if (data.schema === 1) showThumbs(data);
        } catch {}
    }
    function drawStrip(g: CanvasRenderingContext2D, c: Clip, x0: number, left: number, right: number, top: number, hgt: number) {
        if (!strip) return;
        const th = hgt, tw = th * strip.cell[0] / strip.cell[1], whole = xAt(c.end) - x0;
        if (whole < tw) x0 -= (tw - whole) / 2;   // a shot narrower than one frame shows its middle
        const perSheet = strip.perSheet, cols = strip.cols, [cw, ch] = strip.cell;
        const n0 = Math.max(0, Math.floor((left - x0) / tw));
        for (let n = n0, x = x0 + n0 * tw; x < right; n++, x += tw) {
            const k = Math.max(0, Math.min(strip.count - 1, Math.floor(fromX(Math.min(x + tw / 2, xAt(c.end) - 1)) / strip.every)));
            // Thumbs are captured at cell midpoints. A coarse cell can show the neighbouring B-roll.
            if (tagged) {
                const sample = frameAt((k + .5) * strip.every, timebase) / timebase.outputFps;
                if (sample < c.start || sample >= c.end) continue;
            }
            const img = strip.images[Math.floor(k / perSheet)]; if (!img) continue;
            const i = k % perSheet;
            g.drawImage(img, (i % cols) * cw, Math.floor(i / cols) * ch, cw, ch, x, top, tw, th);
        }
    }

    function resize() {
        if (!drawerOpen) return;
        const viewport = Math.max(1, scroll.clientWidth), from = fromX(0), next = viewport * limit() / shown();
        if (next !== width) {   // writing the position back would stop a scroll that is still gliding
            width = next;
            space.style.width = `${width}px`;
            place(from / limit() * width);
        }
        layoutLanes();
        const h = lanesBottom();
        space.style.height = `${h}px`; canvas.style.width = `${viewport}px`; canvas.style.height = `${h}px`;
        const dpr = Math.min(devicePixelRatio || 1, 2);
        if (canvas.width !== Math.round(viewport * dpr)) canvas.width = Math.round(viewport * dpr);
        if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
        refreshZoomControls(); dirty = true; api.fit();
    }

    function announce(c: DisplayClip | null) {
        // A music bed or a recording is not something a note can point an agent at, and neither is an unnamed stretch between cuts.
        const detail: Target | null = c && !basic && !['take', 'music'].includes(c.kind) ? noteTarget(c) : null;
        dispatchEvent(new CustomEvent('vk-clip-picked', { detail }));
    }
    function selectClip(c: DisplayClip, seekTo: number | null = c.start) {
        selected = c; showSelection(); dirty = true;
        if (seekTo !== null) { api.seek(Math.max(0, seekTo)); reveal(seekTo); }
        announce(c);   // after the seek, so the page never sees the new clip with the old playhead
    }
    function noteTarget(c: DisplayClip) {
        return { track: c.trackId, kind: c.kind, kindLabel: c.trackLabel, id: c.id, ref: c.ref, role: c.role,
            idScope: c.idScope,
            label: clean(c.text || c.label).slice(0, 60), source: c.source || '', start: c.start, end: c.end };
    }
    // New wording typed for a clip and not sent yet, by clip. It outlives the details, which are drawn again on every pick.
    const unsent = new Map<string | undefined, string>();
    const hasUnsent = () => flat.some(c => unsent.has(c.key));
    addEventListener('beforeunload', e => { if (hasUnsent()) e.preventDefault(); });
    const facts = (c: DisplayClip) => JSON.stringify({ ...c, wave: null });
    let shownFacts = '';
    function showSelection() {
        const panel = $('clip-detail'), typing = panel.querySelector('textarea');
        const caret = typing && typing === document.activeElement ? [typing.selectionStart, typing.selectionEnd] : null, was = panel.dataset.clip;
        panel.replaceChildren(); $('selection-hint').hidden = !!selected;
        shownFacts = selected ? facts(selected) : ''; panel.dataset.clip = selected?.key ?? '';
        if (!selected) return;
        const c = selected;
        panel.append(node('h3', `${c.trackLabel} · ${c.id}`));
        panel.append(node('div', c.text || c.label, 'clip-copy'));
        const pair = (label: string, value: unknown, hidden = false) => {
            if (value == null || value === '') return;
            const row = node('div', null, 'detail-pair');
            row.hidden = hidden;
            row.append(node('span', label), node('span', String(value)));
            panel.append(row);
        };
        pair(msg('clip.ref'), c.ref);
        const implementation = implementationLabel(c);
        pair(msg('clip.implementation'), implementation);
        pair(msg('clip.decl'), c.decl?.file);
        pair(msg('clip.position'), `${api.tc(c.start)} – ${api.tc(c.end)}`);
        pair(msg('clip.length'), msg('seconds', (c.end - c.start).toFixed(3)));
        if (c.speechStart != null && c.speechEnd != null) pair(msg('clip.speech'), `${api.tc(c.speechStart)} – ${api.tc(c.speechEnd)}`);
        if (c.sourceStart != null && c.sourceEnd != null) pair(msg('clip.sourceTime'), `${api.tc(c.sourceStart)} – ${api.tc(c.sourceEnd)}`);
        pair(msg('clip.take'), c.take); pair(msg('clip.seam'), c.seam ? msg('clip.changed') : null);
        pair(msg('clip.chapter'), c.chapter); pair(msg('clip.say'), c.say);
        // Keep the legacy source field available to readers of the panel without showing it twice.
        pair(msg('clip.source'), c.source, c.source === implementation);
        pair(msg('clip.info'), c.context);
        if (c.kind !== 'voice') {
            const lines = flat.filter(line => line.kind === 'voice' && line.start < c.end && c.start < line.end);
            if (lines.length) {
                const related = node('div', null, 'detail-pair'), links = node('div', null, 'related-voice');
                for (const line of lines) {
                    const b = node('button', [line.id, line.text].filter(Boolean).join(' · '));
                    b.onclick = () => selectClip(line);
                    links.append(b);
                }
                related.append(node('span', msg('clip.relatedVoice')), links); panel.append(related);
            }
        }
        if (c.missingWave) pair(msg('clip.wave'), msg('clip.noWave'));
        const jump = node('button', msg('clip.jump')); jump.onclick = () => { api.seek(c.start); locate(c.start); }; panel.append(jump);
        const fitClip = node('button', msg('clip.zoom'));
        fitClip.onclick = () => { if (!drawerOpen) setDrawer(true); zoomToClip(c); };
        panel.append(fitClip);
        if (!['take', 'music'].includes(c.kind || '')) {
            const noteIt = node('button', msg('clip.note')); noteIt.id = 'note-on-clip';
            noteIt.title = msg('clip.noteHint');
            noteIt.onclick = () => dispatchEvent(new CustomEvent('vk-note-target', { detail: noteTarget(c) }));
            panel.append(noteIt);
        }
        if ((api.canNote?.() || unsent.has(c.key)) && !basic) editControls(panel, c);
        for (const button of api.clipActions?.(c) || []) panel.append(button);   // e.g. 试听 / 删除 for the user's own takes
        const area = panel.querySelector('textarea');
        // Without the focus the next letters typed would be the player's shortcuts.
        if (caret && was === c.key && area && !area.hidden) { area.focus({ preventScroll: true }); area.setSelectionRange(caret[0], caret[1]); }
    }

    // Proposing a concrete change to the selected clip. Nothing here changes the film: each control hands the page a note
    // that carries the proposal (review-notes.mjs, cleanEdit); the agent applies it in the source and answers the note.
    // False when the page keeps the note already being written instead.
    function propose(c: DisplayClip, edit: Edit, text: string, span?: number[]) {
        return dispatchEvent(new CustomEvent('vk-note-edit', { cancelable: true, detail: { edit, text, span,
            target: noteTarget(c) } }));
    }
    function editControls(panel: HTMLElement, c: DisplayClip) {
        const box = node('div', null, 'edit-box'); box.append(node('div', msg('edit.title'), 'edit-title'));
        const row = (...children: HTMLElement[]) => { const r = node('div', null, 'edit-row'); r.append(...children); box.append(r); return r; };
        const sec = (v: number) => (v > 0 ? '+' : '−') + Math.abs(v).toFixed(2) + msg('time.unit');
        const words = clean(c.text || c.label);
        if (['text', 'chapter', 'voice'].includes(c.kind || '') && words) {
            const open = node('button', msg('edit.text')), area = node('textarea'), send = node('button', msg('edit.send'), 'primary'), cancel = node('button', msg('cancel'));
            const show = (typing: boolean) => { area.hidden = send.hidden = cancel.hidden = !typing; open.hidden = typing; };
            const close = () => { unsent.delete(c.key); area.value = words; show(false); };
            area.value = unsent.get(c.key) ?? words; area.rows = 3; area.setAttribute('aria-label', msg('edit.newText')); show(unsent.has(c.key));
            open.onclick = () => { show(true); area.focus(); area.select(); };
            area.oninput = () => { const to = area.value.trim(); if (to && to !== words) unsent.set(c.key, area.value); else unsent.delete(c.key); };
            cancel.onclick = () => { close(); open.focus(); };
            area.addEventListener('keydown', e => e.stopPropagation());
            send.onclick = () => { const to = area.value.trim(); if (!to || to === words) { area.focus(); return; }
                if (propose(c, { type: 'text', track: c.trackId, id: c.id, from: words, to, ...(c.source && { source: c.source }) }, msg('edit.replace', c.trackLabel, to))) close(); };
            row(open); box.append(area); row(send, cancel);
        }
        if (c.medium === 'video' || c.kind === 'chapter' || c.kind === 'text') {
            const edge = (name: string, key: string, from: number) => {
                const b = node('button', name + msg('edit.toPlayhead'));
                b.title = msg('edit.seek');
                b.onclick = () => { const to = +api.current().toFixed(3);
                    if (Math.abs(to - from) < .02 || (key === 'start' ? to >= c.end : to <= c.start)) { b.textContent = msg('edit.moveFirst', name); window.setTimeout(() => { b.textContent = name + msg('edit.toPlayhead'); }, 1800); return; }
                    propose(c, { type: 'timing', track: c.trackId, id: c.id, [key]: { from, to }, ...(c.source && { source: c.source }) }, msg('edit.moveTo', c.trackLabel, c.id, name, api.tc(to), sec(to - from)),
                        key === 'start' ? [to, c.end] : [c.start, to]); };
                return b;
            };
            row(edge(msg('edit.start'), 'start', c.start), edge(msg('edit.end'), 'end', c.end));
        }
        if (c.kind === 'voice') {
            const amount = node('input'); amount.type = 'number'; amount.step = '0.1'; amount.value = '0.3'; amount.min = '-5'; amount.max = '5'; amount.setAttribute('aria-label', msg('edit.delta'));
            amount.addEventListener('keydown', e => e.stopPropagation());
            const send = node('button', msg('submit'));
            send.onclick = () => { const delta = Number(amount.value); if (!Number.isFinite(delta) || !delta) { amount.focus(); return; }
                propose(c, { type: 'gap', after: c.id, delta }, msg('edit.pauseAfter', c.id, sec(delta))); };
            row(node('span', msg('edit.pause')), amount, node('span', msg('unit.seconds')), send);
        }
        if (c.kind === 'music' || c.kind === 'voice') {
            const marked = api.range?.(), track = c.kind === 'music' ? 'music' : 'voice', name = c.kind === 'music' ? msg('track.music') : msg('track.vocals');
            if (marked && marked.b > marked.a + .05) {
                const pick = node('select'); pick.setAttribute('aria-label', name + msg('edit.volume'));
                for (const db of [-9, -6, -3, 3, 6]) { const o = node('option', (db > 0 ? '+' : '−') + Math.abs(db) + ' dB'); o.value = String(db); pick.append(o); }
                pick.value = '-3';
                const send = node('button', msg('submit'));
                send.onclick = () => propose(c, { type: 'gain', track, db: Number(pick.value) }, msg('edit.volumeRange', api.tc(marked.a), api.tc(marked.b), name, Number(pick.value) > 0 ? '+' : '−', Math.abs(Number(pick.value))), [marked.a, marked.b]);
                row(node('span', msg('edit.marked', name)), pick, send);
            } else if (c.kind === 'music') row(node('span', msg('edit.markFirst'), 'inspect-caption'));
        }
        if (box.children.length > 1) panel.append(box);
    }

    const input = $('assembly-search'), results = $('search-results');
    const closeSearch = () => { results.hidden = true; };
    // Give the keys back to the player; the canvas cannot take focus while the drawer is closed.
    const leaveSearch = () => { input.blur(); canvas.focus({ preventScroll: true }); };
    function search() {
        const q = input.value.trim();
        results.replaceChildren();
        results.hidden = !q;
        if (!q) return;
        // Over the tracks when there is room under the row, over the picture when the drawer is closed.
        const box = input.parentElement!.getBoundingClientRect(), edge = $('main').getBoundingClientRect().right;
        const below = innerHeight - box.bottom - 16, down = below >= 240, w = Math.min(360, innerWidth - 16);
        results.style.width = w + 'px';
        results.style.left = Math.max(8, Math.min(box.left, edge - w - 8)) - box.left + 'px';
        results.style.top = down ? 'calc(100% + 6px)' : 'auto'; results.style.bottom = down ? 'auto' : 'calc(100% + 6px)';
        results.style.maxHeight = Math.min(320, down ? below : box.top - 16) + 'px';
        const hits = searchClips(flat, q);
        for (const c of hits) {
            const b = node('button', clean(c.text || c.label || c.id).slice(0, 66)); b.append(node('small', `${api.tc(c.start)} · ${c.trackLabel} · ${c.id}`));
            b.onclick = () => { selectClip(c); closeSearch(); leaveSearch(); };
            results.append(b);
        }
        results.scrollTop = 0;
        if (!hits.length) results.append(node('div', msg('search.empty'), 'inspect-caption'));
    }
    input.oninput = search;
    input.addEventListener('focus', search);
    function searchKey(e: KeyboardEvent) {
        if (e.isComposing || results.hidden) return;
        if (e.key === 'Escape') { e.preventDefault(); closeSearch(); leaveSearch(); return; }
        const first = results.querySelector('button');
        if (!first) return;
        if (e.key === 'Enter' && e.target === input) { e.preventDefault(); first.click(); return; }
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const down = e.key === 'ArrowDown', current = e.target;
        const next = current instanceof HTMLButtonElement && (down ? current.nextElementSibling : current.previousElementSibling);
        const button = next || (down ? first : results.lastElementChild);
        if (button instanceof HTMLButtonElement) button.focus();
    }
    input.addEventListener('keydown', searchKey);
    results.addEventListener('keydown', searchKey);
    addEventListener('pointerdown', e => { if (!(e.target as Element).closest?.('#search-results, #assembly-search')) closeSearch(); }, true);
    // The view follows the playhead until the reviewer scrolls it; a jump or a new play takes it up again.
    let following = true, placed = 0;
    function place(left: number) { scroll.scrollLeft = left; placed = scroll.scrollLeft; dirty = true; }
    function locate(t = api.current()) { place(t / limit() * width - scroll.clientWidth / 2); }
    function reveal(t: number) { const x = xAt(t); if (x < 0 || x > scroll.clientWidth) locate(t); }
    const zoomSelect = $('timeline-zoom');
    const shown = () => Math.min(span, limit());
    const spanSteps = () => [...SPANS.filter(s => s < limit() * .9), Infinity];
    const same = (a: number, b: number) => a === b || Math.abs(a - b) < b * .001;
    function spanLabel(s: number) {
        if (s >= limit()) return msg('timeline.showAll');
        return s >= 120 && Number.isInteger(s / 60) ? msg('timeline.showMinutes', s / 60) : msg('timeline.showSeconds', s < 10 ? Number(s.toFixed(1)) : Math.round(s));
    }
    function fillSpans() {
        zoomSelect.replaceChildren(...spanSteps().map(s => new Option(spanLabel(s), String(s))));
        refreshZoomControls();
    }
    function refreshZoomControls() {
        const step = spanSteps().find(s => same(span, s));
        let custom = zoomSelect.querySelector<HTMLOptionElement>('[data-custom]');
        if (step === undefined) {
            if (!custom) { custom = new Option(); custom.dataset.custom = ''; custom.hidden = true; zoomSelect.prepend(custom); }
            custom.value = 'custom'; custom.textContent = spanLabel(span);
        } else custom?.remove();
        zoomSelect.value = step === undefined ? 'custom' : String(step);
        $('timeline-zoom-out').disabled = span >= limit();
        $('timeline-zoom-in').disabled = span <= MIN_SPAN;
    }
    // The scroll bar over the ruler. Its track is the whole film, as wide as the axis, and the thumb is the stretch shown below.
    const bar = $('timeline-bar'), barTrack = $('timeline-bar-track'), thumb = $('timeline-thumb'), MIN_THUMB = 24;
    const thumbWidth = () => Math.max(MIN_THUMB, barTrack.clientWidth * shown() / limit());
    const barRoom = () => Math.max(1, barTrack.clientWidth - thumbWidth()), scrollRoom = () => Math.max(1, width - scroll.clientWidth);
    function drawBar() {
        bar.classList.toggle('whole', shown() >= limit());   // it keeps its height, so zooming never moves the tracks
        thumb.style.width = thumbWidth() + 'px';
        thumb.style.left = Math.min(1, scroll.scrollLeft / scrollRoom()) * barRoom() + 'px';
        barTrack.setAttribute('aria-valuemax', String(Math.max(0, limit() - shown()))); barTrack.setAttribute('aria-valuenow', String(fromX(0)));
        barTrack.setAttribute('aria-valuetext', `${api.tc(fromX(0))} – ${api.tc(fromX(scroll.clientWidth))}`);
    }
    function scrollByHand(left: number) { following = false; place(left); repaint(); }
    let grip: { id: number; x: number } | null = null;   // where on the thumb it is held
    barTrack.addEventListener('pointerdown', e => {
        if (e.button !== 0 || !mounted) return;
        const box = thumb.getBoundingClientRect(), on = e.clientX >= box.left && e.clientX <= box.right;
        grip = { id: e.pointerId, x: on ? e.clientX - box.left : box.width / 2 };   // pressed beside it, the thumb comes to the pointer
        barTrack.setPointerCapture(e.pointerId);
        bar.classList.add('dragging');
        if (!on) dragBar(e);
    });
    function dragBar(e: PointerEvent) {
        if (grip?.id !== e.pointerId) return;
        scrollByHand((e.clientX - barTrack.getBoundingClientRect().left - grip.x) / barRoom() * scrollRoom());
    }
    barTrack.addEventListener('pointermove', dragBar);
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) barTrack.addEventListener(name, e => {
        if (grip?.id !== e.pointerId) return;
        grip = null; bar.classList.remove('dragging');
        if (name === 'pointerup') barTrack.blur();   // the arrows go back to stepping frames
    });
    barTrack.addEventListener('keydown', e => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        const page = scroll.clientWidth, at = scroll.scrollLeft;
        const to = ({ ArrowLeft: at - page / 10, ArrowRight: at + page / 10, PageUp: at - page * .9, PageDown: at + page * .9, Home: 0, End: width } as Record<string, number>)[e.key];
        if (to === undefined) return;
        e.preventDefault(); e.stopPropagation();   // the page steps frames with the same arrows
        scrollByHand(to);
    });
    let paintFrame = 0;
    function repaint() {
        dirty = true;
        if (!paintFrame) paintFrame = requestAnimationFrame(() => {
            paintFrame = 0;
            if (mounted) draw();
        });
    }
    function setSpan(next: number, anchorTime = api.current(), anchorX = scroll.clientWidth / 2) {
        span = next >= limit() * .999 ? Infinity : Math.max(MIN_SPAN, next);
        width = scroll.clientWidth * limit() / shown();
        space.style.width = width + 'px';
        place(anchorTime / limit() * width - anchorX);
        refreshZoomControls();
        repaint();
    }
    /** Zoom with the hand on the tracks: moving the playhead out of view this way is the reviewer's own doing. */
    function zoomByHand(next: number, time: number, x: number) {
        setSpan(next, time, x);
        const head = xAt(api.current());
        if (head < 0 || head > scroll.clientWidth) following = false;
    }
    function zoomToClip(clip: Clip) {
        const duration = clip.end - clip.start;
        setSpan(duration * 1.15, clip.start + duration / 2);
    }
    function zoomAtPlayhead(next: number) {
        const x = xAt(api.current());
        const anchorX = x >= 0 && x <= scroll.clientWidth ? x : scroll.clientWidth / 2;
        setSpan(next, fromX(anchorX), anchorX);
    }
    $('timeline-zoom-in').onclick = () => zoomAtPlayhead(SPANS.filter(s => s < shown() * .99).pop() ?? shown() / 2);
    $('timeline-zoom-out').onclick = () => zoomAtPlayhead(spanSteps().find(s => s > shown() * 1.01) ?? Infinity);
    zoomSelect.onchange = () => { following = true; setSpan(Number(zoomSelect.value)); };
    // Desktop WebKit emits GestureEvents for a trackpad pinch; Chromium emits Ctrl+wheel.
    let trackpadPinch: { span: number; time: number } | null = null;
    const gestureX = (e: MouseEvent) => e.clientX >= scroll.getBoundingClientRect().left && e.clientX <= scroll.getBoundingClientRect().right
        ? e.clientX - scroll.getBoundingClientRect().left : scroll.clientWidth / 2;
    scroll.addEventListener('gesturestart', e => {
        if (!mounted || pinch) return;
        e.preventDefault();
        const x = gestureX(e);
        trackpadPinch = { span: shown(), time: fromX(x) };
    }, { passive: false });
    scroll.addEventListener('gesturechange', e => {
        if (!trackpadPinch || pinch || !(e.scale > 0)) return;
        e.preventDefault();
        zoomByHand(trackpadPinch.span / e.scale, trackpadPinch.time, gestureX(e));
    }, { passive: false });
    scroll.addEventListener('gestureend', () => { trackpadPinch = null; });
    scroll.addEventListener('wheel', e => {
        if (!(e.ctrlKey || e.metaKey) || !e.deltaY || !mounted) return;
        e.preventDefault();
        if (trackpadPinch || pinch) return;
        const px = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? scroll.clientWidth : 1;
        const delta = Math.max(-150, Math.min(150, e.deltaY * px));
        const x = e.clientX - scroll.getBoundingClientRect().left;
        zoomByHand(shown() * Math.exp(delta * .009), fromX(x), x);
    }, { passive: false });
    scroll.addEventListener('scroll', () => {
        if (Math.abs(scroll.scrollLeft - placed) > 1) { placed = scroll.scrollLeft; following = false; }
        repaint();
    });
    const clipAt = (row: number, t: number) => tracks[row]?.clips.find(c => c.start <= t && t < c.end);
    canvas.addEventListener('dblclick', e => {
        const r = canvas.getBoundingClientRect();
        const t = fromX(e.clientX - r.left);
        const row = rowAt(e.clientY - r.top);
        const clip = clipAt(row, t);
        if (clip) { selectClip(clip); zoomToClip(clip); }
    });
    new ResizeObserver(resize).observe(scroll);

    // A saved note can be a few milliseconds before the frame it displays, and a line can start a few after the frame
    // shown for it. Past the last frame there is only the last frame.
    function atFrame(t: number) {
        const last = (timebase.totalFrames - 1) / timebase.outputFps;
        const time = Math.max(Math.min(t, last), frameAt(t, timebase) / timebase.outputFps);
        return (c: Clip) => c.start <= time && time < c.end;
    }
    function updateActive(t: number) {
        const inside = atFrame(t);
        const active = flat.filter(c => inside(c) && c.kind !== 'music');
        $('now-time').textContent = api.tc(t);
        const key = active.map(c => c.key).join('|') + '#' + (selected?.key || ''); if (key === activeKey) return; activeKey = key;
        $('active-clips').replaceChildren(...active.map(c => {
            const b = node('button', null, 'active-clip' + (selected?.key === c.key ? ' sel' : ''));
            b.style.setProperty('--kind', kindStyle(c).dot);
            b.append(node('i'), node('em', c.trackLabel), node('span', clean(c.text || c.label)));
            b.title = c.text || c.label || ''; b.onclick = () => selectClip(c, null); return b;
        }));
        if (!active.length) $('active-clips').append(node('div', msg('clip.none'), 'inspect-caption'));
    }

    // Lane colours carry meaning: voice teal, text violet, music and everything else grey. Orange is for changes only.
    type Style = { fill: string; line: string; sel: string; dot: string; ink: string; wave?: string };
    const grey: Style = { fill: 'rgba(208,211,216,.06)', line: 'rgba(208,211,216,.14)', sel: 'rgba(208,211,216,.2)', dot: '#9298a2', ink: '#d0d3d8', wave: 'rgba(146,152,162,.6)' };
    const KIND: Record<string, Style> = {
        broll: { fill: 'rgba(93,181,255,.14)', line: 'rgba(93,181,255,.3)', sel: 'rgba(93,181,255,.4)', dot: '#5db5ff', ink: '#d9ecff' },
        secondary: { fill: 'rgba(240,146,185,.12)', line: 'rgba(240,146,185,.28)', sel: 'rgba(240,146,185,.34)', dot: '#f092b9', ink: '#fbdfeb' },
        shot: { ...grey, fill: '#17191c', line: 'rgba(255,255,255,.11)', sel: '#33363c' },
        voice: { fill: '#10261f', line: 'rgba(78,216,180,.24)', sel: '#1f5a4c', dot: '#4ed8b4', ink: '#e6f7f2', wave: 'rgba(78,216,180,.75)' },
        text: { fill: 'rgba(185,166,255,.2)', line: 'rgba(185,166,255,.26)', sel: 'rgba(185,166,255,.42)', dot: '#b9a6ff', ink: '#d8cfff' },
        take: { ...grey, line: 'rgba(247,248,248,.24)', dot: '#f7f8f8', ink: '#f7f8f8', wave: 'rgba(247,248,248,.7)' },   // the user's own recordings
    };
    function kindStyle({ kind, medium, role }: Layer & { kind: string }) {
        if (medium === 'video' && role !== 'main') return role === 'broll' ? KIND.broll : KIND.secondary;
        return KIND[kind] || (medium === 'video' ? KIND.shot : grey);
    }
    const LABEL_FONT = "12px 'Inter Tight', 'PingFang SC', 'Noto Sans SC', system-ui, sans-serif", RULER_FONT = "12px 'JetBrains Mono', ui-monospace, Menlo, monospace";
    // Adding up remembered character widths keeps text measuring out of the redraw, ten times a second over hundreds of clips.
    const charWidths = new Map<string, number>();
    document.fonts.addEventListener('loadingdone', () => { charWidths.clear(); dirty = true; });
    /** The text, or as much of it as fits before an ellipsis; nothing when too little would show to mean anything. Expects LABEL_FONT. */
    function fitText(g: CanvasRenderingContext2D, text: string, room: number) {
        const widthOf = (ch: string) => {
            let w = charWidths.get(ch);
            if (w === undefined) charWidths.set(ch, w = g.measureText(ch).width);
            return w;
        };
        const dots = widthOf('…');
        let used = 0, end = 0, fits = 0;
        for (const ch of text) {
            used += widthOf(ch);
            if (used > room) return room >= 40 ? text.slice(0, fits).trimEnd() + '…' : '';
            end += ch.length;
            if (used + dots <= room) fits = end;
        }
        return text;
    }
    // Text lanes switch between captions and thin bars as a whole, so one zoom level never mixes the two.
    const typical = new Map<Lane, number>();
    function typicalLength(tr: Lane) {
        if (!typical.has(tr)) typical.set(tr, tr.clips.map(c => c.end - c.start).sort((a, b) => a - b)[tr.clips.length >> 1] || 0);
        return typical.get(tr)!;
    }
    function rulerTime(t: number, step: number) {
        const digits = step >= 1 ? 0 : step >= .1 ? 1 : 2, whole = Number(t.toFixed(digits));
        const seconds = (whole % 60).toFixed(digits);
        return Math.floor(whole / 60) + ':' + seconds.padStart(digits ? digits + 3 : 2, '0');
    }
    function outline(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
        g.beginPath(); g.roundRect(x, y, Math.max(0, w), h, Math.min(r, Math.max(0, w) / 2));
    }
    // Height is the sample peak in dBFS, the same in every lane: 0 dB fills it, WAVE_FLOOR and below is flat.
    // On a linear scale, noise that is plain to hear at −40 dB would be a hundredth of the height.
    const WAVE_FLOOR = -60;
    const waveHeight = (peak: number) => peak > 0 ? Math.max(0, 1 - 20 * Math.log10(peak) / WAVE_FLOOR) : 0;
    function drawWave(g: CanvasRenderingContext2D, { start, wave: { peaks, duration } }: WaveSpan, left: number, right: number, mid: number, reach: number) {
        const x0 = xAt(start), amps: number[] = [];
        // Columns are counted from the waveform's own start, so the shape does not shimmer while the view scrolls.
        const first = x0 + Math.floor((left - x0) / 2) * 2;
        for (let x = first; x <= right + 2; x += 2) {
            const a = Math.max(0, Math.floor((fromX(x) - start) / duration * peaks.length));
            const b = Math.min(peaks.length, Math.max(a + 1, Math.ceil((fromX(x + 2) - start) / duration * peaks.length)));
            let peak = 0; for (let i = a; i < b; i++) peak = Math.max(peak, peaks[i] || 0);
            amps.push(Math.max(.5, waveHeight(peak) * reach));
        }
        g.beginPath();
        amps.forEach((amp, i) => g.lineTo(first + i * 2, mid - amp));
        for (let i = amps.length - 1; i >= 0; i--) g.lineTo(first + i * 2, mid + amps[i]);
        g.fill();
    }
    function draw() {
        const dpr = Math.min(devicePixelRatio || 1, 2), g = canvas.getContext('2d')!, w = scroll.clientWidth, h = lanesBottom(), now = api.current();
        g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
        const pxPerSec = width / limit();
        const step = [.05, .1, .2, .5, 1, 2, 5, 10, 20, 30, 60, 120, 300, 600].find(s => s * pxPerSec >= 100) || 1200;
        g.font = RULER_FONT;
        for (let i = Math.floor(fromX(0) / step); i * step <= fromX(w); i++) {
            const x = Math.round(xAt(i * step));
            g.fillStyle = 'rgba(255,255,255,.2)'; g.fillRect(x, 0, 1, RULER);
            g.fillStyle = '#9298a2'; g.fillText(rulerTime(i * step, step), x + 6, 14);
        }
        const inside = atFrame(now);
        tracks.forEach((tr, row) => {
            const top = tops[row], hgt = heights[row], ks = kindStyle(tr);
            g.fillStyle = 'rgba(255,255,255,.08)'; g.fillRect(0, top, w, 1);
            const film = primary(tr) && hgt > 60, texty = tr.medium === 'text' || tr.kind === 'marker';
            const bars = texty && typicalLength(tr) * pxPerSec < 60;
            // The clip's box inside the lane, below the separator.
            const y = film ? top + 1 + NAME_ROW : bars ? top + 10 : top + 4, bh = film ? 44 : bars ? 7 : hgt - 7;
            // What the stem holds between the lines: tails, breaths and noise outside every clip. The clips cover the rest.
            if (tr.stem) {
                const left = Math.max(0, xAt(tr.stem.start)), right = Math.min(w, xAt(Math.min(limit(), tr.stem.start + tr.stem.wave.duration)));
                g.save(); g.beginPath(); g.rect(left, y, Math.max(0, right - left), bh); g.clip();
                g.globalAlpha = .55; g.fillStyle = ks.wave!;
                drawWave(g, tr.stem, left, right, y + 28, 10);
                g.restore();
            }
            for (const c of tr.clips) {
                const x0 = xAt(c.start), x1 = xAt(c.end);
                if (x1 < 0 || x0 > w) continue;
                // Off-screen ends sit just outside the view, so a clip that continues shows no edge there.
                const left = Math.max(-4, x0), right = Math.min(w + 4, x1);
                const cw = Math.max(1, right - left - (right - left > 6 ? film ? 2 : 1 : 0)), sel = selected?.key === c.key;
                const from = Math.max(0, left), room = Math.min(w, left + cw) - from;
                outline(g, left, y, cw, bh, texty ? 2 : 3);
                g.fillStyle = sel ? ks.sel : ks.fill; g.fill();
                g.save(); g.clip();
                if (film) drawStrip(g, c, x0, left, left + cw, y, bh);
                const wavy = !!c.wave?.peaks?.length, named = !(wavy && hgt < 40);
                if (wavy) {
                    g.fillStyle = ks.wave!;
                    const span = tr.stem || { start: c.start, wave: c.wave! };
                    if (named) drawWave(g, span, left, left + cw, y + 28, 10); else drawWave(g, span, left, left + cw, y + bh / 2, bh / 2 - 1);
                }
                if (c.speechStart != null && c.speechEnd != null) {
                    g.fillStyle = 'rgba(166,240,220,.85)';
                    for (const t of [c.speechStart, c.speechEnd]) g.fillRect(xAt(t), y + bh - 6, 1, 4);
                }
                g.restore();
                g.font = LABEL_FONT;
                if (film) {
                    g.fillStyle = sel || inside(c) ? '#f7f8f8' : '#9298a2';
                    g.fillText(fitText(g, clean(c.label), room - 2), from, top + 14);
                } else if (named && !bars) {
                    let x = from + (texty ? 6 : 8);
                    if (ks === KIND.broll && room >= 20) {
                        g.fillStyle = ks.dot; g.fillRect(from + 3, y + 5, 14, bh - 10);
                        g.fillStyle = '#08090a'; g.fillText(msg('track.brollBadge'), from + 6, y + bh / 2 + 4);
                        x = from + 22;
                    }
                    const text = c.kind === 'voice' ? c.text || c.label : c.kind === 'take' ? c.label + ' ' + (c.text || '') : c.label;
                    g.fillStyle = sel ? '#f7f8f8' : ks.ink;
                    g.fillText(fitText(g, clean(text).trim(), from + room - x - 5), x, wavy ? y + 15 : y + bh / 2 + 4);
                }
                if (cw > 2) {
                    const inset = sel ? .75 : .5;
                    outline(g, left + inset, y + inset, cw - inset * 2, bh - inset * 2, texty ? 2 : 3);
                    g.strokeStyle = sel ? '#f7f8f8' : ks.line; g.lineWidth = sel ? 1.5 : 1; g.stroke();
                }
                if (c.seam) { g.fillStyle = '#f7f8f8'; g.beginPath(); g.moveTo(x0, top + 1); g.lineTo(x0 + 4, top + 5); g.lineTo(x0, top + 9); g.lineTo(x0 - 4, top + 5); g.fill(); }
            }
        });
        const marked = api.range();   // the stretch being marked for a note (I / O, or a chosen clip)
        if (marked && marked.b > marked.a) {
            const x = xAt(marked.a), mw = Math.max(1, xAt(marked.b) - x);
            g.fillStyle = 'rgba(247,248,248,.07)'; g.fillRect(x, RULER, mw, h - RULER);
            g.fillStyle = 'rgba(247,248,248,.5)'; g.fillRect(x, RULER - 2, mw, 2);
        }
        for (const n of api.notes()) {   // the same marks as on the axis: round for the reviewer, square for an agent, hollow once settled
            const x = xAt(n.t); if ((n.to ? xAt(n.to) : x) < -4 || x > w + 4) continue;
            const who = reviewer(n.role);
            g.fillStyle = g.strokeStyle = who.color; g.lineWidth = 1.5;
            if (n.to) g.fillRect(x, RULER - 5, Math.max(2, xAt(n.to) - x), 2);
            outline(g, x - 3, RULER - 7, 6, 6, who.round ? 3 : 1);
            if (settled(n)) { g.save(); g.globalCompositeOperation = 'destination-out'; g.fill(); g.restore(); g.stroke(); } else g.fill();
        }
        g.fillStyle = '#f7f8f8'; g.fillRect(xAt(now) - 1, 0, 2, h);
        const head = xAt(now); backButton.hidden = head >= -1 && head <= w + 1;
        canvas.setAttribute('aria-valuemax', String(limit())); canvas.setAttribute('aria-valuenow', String(now)); canvas.setAttribute('aria-valuetext', api.tc(now));
        drawBar();
    }
    let drag: { id: number; x: number; left: number } | null = null, pinch: { distance: number; span: number; time: number } | null = null, suppressSeek = false;
    canvas.addEventListener('pointerdown', e => {
        if (e.pointerType !== 'mouse' || e.button !== 0) return;
        suppressSeek = false;
        drag = { id: e.pointerId, x: e.clientX, left: scroll.scrollLeft };
        canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', e => {
        if (!drag || drag.id !== e.pointerId) return;
        const distance = e.clientX - drag.x;
        if (!suppressSeek && Math.abs(distance) < 5) return;
        suppressSeek = true;
        canvas.classList.add('is-panning');
        scroll.scrollLeft = drag.left - distance;
    });
    function endDrag(e: PointerEvent) {
        if (drag?.id !== e.pointerId) return;
        drag = null;
        canvas.classList.remove('is-panning');
    }
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) canvas.addEventListener(name, endDrag);

    function fingerSpan(touches: TouchList) {
        const [a, b] = touches;
        return {
            distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
            x: (a.clientX + b.clientX) / 2 - scroll.getBoundingClientRect().left,
        };
    }
    // Single-finger drags use the browser's native horizontal and vertical scrolling.
    // Take over only while two fingers are on the waveform.
    canvas.addEventListener('touchstart', e => {
        const touches = e.targetTouches;
        if (touches.length === 1) suppressSeek = false;
        if (touches.length !== 2) { pinch = null; return; }
        if (e.cancelable) e.preventDefault();
        const fingers = fingerSpan(touches);
        pinch = { distance: fingers.distance, span: shown(), time: fromX(fingers.x) };
        suppressSeek = true;
    }, { passive: false });
    canvas.addEventListener('touchmove', e => {
        if (!pinch || e.targetTouches.length !== 2) return;
        if (e.cancelable) e.preventDefault();
        const fingers = fingerSpan(e.targetTouches);
        zoomByHand(pinch.span * pinch.distance / fingers.distance, pinch.time, fingers.x);
    }, { passive: false });
    const endPinch = () => { pinch = null; };
    canvas.addEventListener('touchend', endPinch);
    canvas.addEventListener('touchcancel', endPinch);
    canvas.addEventListener('click', e => {
        if (suppressSeek) return;
        const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
        const t = fromX(x), row = rowAt(y);
        const c = clipAt(row, t);
        if (c) selectClip(c, t); else { api.seek(t); dirty = true; }
    });
    canvas.addEventListener('mousemove', e => {
        const r = canvas.getBoundingClientRect(), t = fromX(e.clientX - r.left), row = rowAt(e.clientY - r.top);
        const c = clipAt(row, t);
        canvas.title = c ? `${c.ref} · ${api.tc(c.start)}–${api.tc(c.end)}\n${c.text || c.label}${c.take ? msg('clip.takeTip') + c.take : ''}` : api.tc(t);
    });
    function editorMatchesCut(editor: NonNullable<ReviewData['mixEditor']>) {
        if (!api.audioSrc || new URL(editor.originalUrl, location.href).href !== new URL(api.audioSrc, location.href).href) return false;
        if (editor.speed != null && Math.abs(editor.speed - api.cutSpeed) > 1e-6) return false;
        if (editor.query) {
            const query = new URLSearchParams(api.pageQuery);
            for (const [key, value] of query) if (value && String(editor.query[key] ?? '') !== value) return false;
            for (const [key, value] of Object.entries(editor.query)) if ((query.get(key) || '') !== String(value)) return false;
        }
        return true;
    }
    async function loadAudio() {
        if (!api.dataUrl) { dataWarning = msg('inspect.noData'); return; }
        try {
            const u = new URL(/^(?:https?:|\/)/.test(api.dataUrl) ? api.dataUrl : '/' + api.dataUrl, location.href);
            if (u.origin !== location.origin) throw new Error('cross origin');
            const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error(String(r.status));
            const data = await r.json(); if (data.version !== 1 || data.clock !== 'film' || !Array.isArray(data.tracks)) throw new Error('schema');
            // Only relabel CoSight-generated audio tracks, never the film's own tracks or lines.
            for (const track of data.tracks) {
                if (track.kind === 'voice' && 'speakerName' in track) {
                    track.label = msg('track.voice') + ' · ' + (track.speakerName ?? msg('data.narrator'));
                } else if (track.id === 'music') {
                    track.label = msg('track.music');
                    for (const clip of track.clips) if (clip.id === 'music-bed') clip.label = track.label;
                } else if (track.id === 'music-edits') {
                    track.label = msg('track.arrangement');
                    for (const clip of track.clips) if (clip.bars) {
                        clip.label = msg('data.bars', ...clip.bars);
                        clip.text = msg('data.range');
                    }
                }
            }
            audioData = data;
            const editor = data.mixEditor;
            if (editor && editorMatchesCut(editor)) {
                const panel = node('section');
                panel.id = 'mix-editor';
                panel.setAttribute('aria-label', msg('mix.title'));
                $('mix-pop').append(panel);   // opened from the 混音 button in the control row
                $('mix-wrap').hidden = false;
                panel.addEventListener('mixstate', e => { $('mix-dot').hidden = !e.detail.changed; });
                import('./vk-review-mix.js')
                    .then(({ mountMixEditor }) => mountMixEditor(panel, editor, api.auditionSource))
                    .catch(() => { panel.textContent = msg('mix.failed'); });
            }
        } catch { dataWarning = msg('inspect.noAudio'); }
        if (api.director()) rebuild();
    }
    // Open until the reviewer closes it: the tracks are the first thing people look for, and a closed drawer hid them.
    let rememberedOpen = true;
    try { rememberedOpen = localStorage.getItem(DRAWER_KEY) !== '0'; } catch {}
    setDrawer(rememberedOpen || Number(new URLSearchParams(location.search).get('span')) > 0, false);
    loadAudio(); loadStems();
    if (!api.frozen) loadThumbs(); // Filmstrips describe the live project only.
    let seenNotes = '';
    const timer = window.setInterval(() => {
        if (api.director() && (api.director() !== seenDirector || api.details() !== seenDetails || api.error() !== seenError || !mounted || api.extraVersion?.() !== seenExtra || api.auto?.() !== seenAuto)) rebuild();
        if (!mounted) return;
        const pins = api.notes().map(n => [n.t, n.to, n.role, settled(n)].join()).join('|');
        if (pins !== seenNotes) { seenNotes = pins; dirty = true; }
        const t = api.current(), playing = api.playing(), now = performance.now();
        // While playing, and in the tick that ends it, only a step no playback speed explains is a jump. A hidden tab ticks once a second.
        const jumped = playing || wasPlaying ? t < lastT - .05 || t - lastT > (now - lastTick) / 1000 * 4 + .3 : t !== lastT;
        if (jumped || playing && !wasPlaying) following = true;
        if (drawerOpen && following) {
            // Turn the page at the edge. Sliding ten times a second would keep every label moving.
            if (playing && (xAt(t) < 0 || xAt(t) > scroll.clientWidth - 24)) place(t / limit() * width - scroll.clientWidth * .08);
            else if (jumped) reveal(t);
        }
        lastTick = now; wasPlaying = playing;
        if (dirty || t !== lastT) { if (drawerOpen) draw(); updateActive(t); dirty = false; lastT = t; }
    }, 100);
    addEventListener('pagehide', () => clearInterval(timer), { once: true });
    let seenRange = '';
    window.setInterval(() => { const r = api.range?.(), k = r ? r.a + ':' + r.b : ''; if (k !== seenRange) { seenRange = k; dirty = true; } }, 100);
    return {
        tab, current: () => currentTab,
        /** New wording typed under 改文字 and not handed in yet. */
        unsent: hasUnsent,
        /** What the timeline has at film time t, for a note written there (nothing when only cut points are known). */
        contextAt(t: number) {
            if (basic || !mounted) return {};
            const inside = atFrame(t);
            const of = (pick: (track: Lane) => boolean) => lanes.filter(pick).flatMap(tr => tr.clips).find(inside);
            const shot = of(tr => tr.kind === 'shot'), voice = of(tr => tr.kind === 'voice'), chapter = of(tr => tr.kind === 'chapter'), sub = of(tr => tr.id === 'subs');
            return {
                ...(chapter && { chapter: chapter.label }),
                ...(shot && { shot: { id: shot.id, ref: shot.ref, role: shot.role, ...(shot.idScope && { idScope: shot.idScope }), ...(shot.source && { source: shot.source }) } }),
                ...(voice && { voice: { id: voice.id, text: clean(voice.text || ''), ...(voice.source && { source: voice.source }) } }),
                ...(sub && { sub: sub.label }),
            };
        },
        /** Whether this clip is on the timeline, and under film time t when one is given. Null while only cut points are known. */
        has({ ref, track, kind, id }: { ref?: string; track?: string; kind?: string; id?: string }, t?: number) {
            if (basic || !mounted) return null;
            const inside = t === undefined ? () => true : atFrame(t);
            return flat.some(c => (ref && c.ref ? c.ref === ref : c.id === id && (track ? c.trackId === track : c.kind === kind)) && inside(c));
        },
        script,
        /** Select a narration line (`ScriptLine.key`) and go to it. */
        pick(key: string) { const c = flat.find(k => k.key === key); if (c) selectClip(c); },
        tabAction,
        /** Adds a side tab. The handle changes the number beside its name (0 shows none) and hides or shows the whole tab. */
        addTab(name: string, label: string, body: HTMLElement, before: string | null = null) {
            const button = node('button', label), number = node('em'); button.id = name + '-tab'; button.setAttribute('role', 'tab');
            button.append(number); button.setAttribute('aria-selected', 'false');
            button.onclick = () => tab(name);
            const ref = before && panes.get(before)?.[0];
            ref ? tabs.insertBefore(button, ref) : tabs.append(button);
            body.hidden = true; side.insertBefore(body, composer); panes.set(name, [button, body]);
            return {
                button,
                count(n: number) { number.textContent = n ? String(n) : ''; },
                show(visible: boolean) {
                    if (!visible && currentTab === name) tab('notes');
                    button.hidden = !visible;
                },
            };
        },
    };
}
