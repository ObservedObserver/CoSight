import type { Edit, DraftNote, Wave, Director, Clip, Track, ReviewDetails, ReviewData } from '../types/review.js';
import type { ProbeResult, InspectorApi } from '../types/player.js';
import type { ResolvedClip, ResolvedTrack, Timebase } from '../types/timeline.js';
import { $, node } from './vk-review-dom.js';
import { msg, htmlText } from './vk-review-i18n.mjs';
import { assembleTimeline, classifyLegacyTrack, frameAt, fromFilm, isReviewTrack, legacyKind, repeatedIds, toFilm } from './vk-timeline.mjs';

type Layer = Pick<ResolvedTrack, 'medium' | 'role'>;
type DisplayClip = Clip & ResolvedClip & Layer & { trackId: string; trackLabel: string; kind: string; idScope?: 'track' };
type Lane = Omit<Track, 'clips'> & Layer & { order: number; clips: DisplayClip[] };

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
    return { lanes, primaryId: timeline.primaryVideoTrackId };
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

/** Timeline inspection and optional project-specific audio controls. */
export function mountInspector(api: InspectorApi) {
    const side = $('side'), notesPane = node('div'); notesPane.id = 'notes-pane';
    for (const child of [...side.children]) notesPane.append(child);
    const tabs = node('div'); tabs.id = 'side-tabs'; tabs.setAttribute('role', 'tablist');
    const inspectTab = node('button', msg('inspect.tab')), notesTab = node('button');
    notesTab.innerHTML = `${htmlText('notes.tab')}<em id="notes-count"></em>`;
    inspectTab.id = 'inspect-tab'; notesTab.id = 'notes-tab';
    for (const b of [notesTab, inspectTab]) { b.setAttribute('role', 'tab'); tabs.append(b); }
    const pane = node('section'); pane.id = 'inspect-pane';
    pane.innerHTML = `<div class="inspect-heading">${htmlText('inspect.now')}<span id="now-time"></span></div><div id="active-clips"></div>`
        + `<div class="inspect-heading">${htmlText('inspect.selected')}</div><div id="selection-hint" class="detail-empty">${htmlText('inspect.select')}</div><div id="clip-detail"></div>`
        + `<details id="project-info"><summary>${htmlText('inspect.project')}<span id="info-count"></span></summary><div id="project-title">${htmlText('inspect.assembly')}</div><div id="mix-summary" class="inspect-caption"></div><div id="inspect-status" role="status"></div>`
        + `<div class="inspect-heading">${htmlText('inspect.layers')}</div><ol id="layer-list"></ol><p id="layer-description" class="inspect-caption"></p></details>`;
    side.append(tabs, pane, notesPane);
    $('notes-count').textContent = String(api.notes?.().length || '');
    // Side panes by name; other modules (the recorder) add theirs through the returned addTab.
    const panes = new Map<string, [HTMLElement, HTMLElement]>([['notes', [notesTab, notesPane]], ['inspect', [inspectTab, pane]]]);
    let currentTab = 'notes';
    function tab(which: string) {
        currentTab = which;
        for (const [name, [button, body]] of panes) { body.hidden = name !== which; button.setAttribute('aria-selected', String(name === which)); }
        dispatchEvent(new CustomEvent('vk-side-tab', { detail: which }));
    }
    inspectTab.onclick = () => tab('inspect'); notesTab.onclick = () => tab('notes'); tab('notes');
    // M must still take the reviewer straight to a note, even with details open.
    addEventListener('keydown', e => { if ((e.key === 'm' || e.key === 'M') && !['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as Element).tagName)) { tab('notes'); $('text').focus(); } });

    const assembly = node('section'); assembly.id = 'assembly'; assembly.setAttribute('aria-label', msg('timeline.readOnly'));
    const zoomSteps = [1, 2, 4, 8, 16, 32, 64, 128, 256];
    assembly.innerHTML = `
      <div id="assembly-toolbar">
        <button id="assembly-collapse" class="tbtn" aria-expanded="false"><span class="car">▴</span> ${htmlText('timeline.title')}</button>
        <span id="assembly-summary"></span>
        <span id="assembly-note" hidden></span>
        <div class="timeline-tools" role="group" aria-label="${htmlText('timeline.zoom')}">
          <button id="timeline-zoom-out" aria-label="${htmlText('timeline.out')}" title="${htmlText('timeline.out')}">−</button>
          <select id="timeline-zoom" aria-label="${htmlText('timeline.scale')}">
            ${zoomSteps.map(scale => `<option value="${scale}">${scale}×</option>`).join('')}
          </select>
          <button id="timeline-zoom-in" aria-label="${htmlText('timeline.in')}" title="${htmlText('timeline.in')}">＋</button>
          <button id="timeline-fit" title="${htmlText('timeline.fitHint')}">${htmlText('timeline.fit')}</button>
        </div>
        <span id="timeline-span"></span>
        <input id="assembly-search" type="search" title="${htmlText('search.hint')}" placeholder="${htmlText('timeline.search')}" aria-label="${htmlText('timeline.search')}">
        <button id="thumbs-action" class="tbtn" hidden></button>
        <button id="locate-playhead">${htmlText('timeline.locate')}</button>
      </div>
      <div id="search-results" aria-live="polite" hidden></div>
      <div id="assembly-grid"><div id="lane-labels"></div><div id="timeline-scroll"><div id="timeline-space"><canvas id="assembly-canvas" tabindex="0" role="slider" aria-label="${htmlText('timeline.slider')}" aria-valuemin="0"></canvas></div></div></div>
`;
    document.body.append(assembly);
    // The timeline is a drawer under the picture: closed by default so the picture gets the room; T toggles it.
    const DRAWER_KEY = 'vk-review:timeline-open';
    let drawerOpen = false;
    function setDrawer(open: boolean, remember = true) {
        drawerOpen = open;
        document.body.classList.toggle('timeline-open', open);
        for (const id of ['timeline-toggle', 'assembly-collapse']) $(id).setAttribute('aria-expanded', String(open));
        $('assembly-collapse').querySelector('.car')!.textContent = open ? '▾' : '▴';
        if (remember) try { localStorage.setItem(DRAWER_KEY, open ? '1' : '0'); } catch {}
        resize(); if (open) locate(); api.fit();
    }
    $('timeline-toggle').hidden = false;
    $('timeline-toggle').onclick = () => setDrawer(!drawerOpen);
    $('assembly-collapse').onclick = () => setDrawer(!drawerOpen);

    const scroll = $('timeline-scroll'), space = $('timeline-space'), canvas = $('assembly-canvas');
    const RULER = 28;
    // Lanes are as tall as what they show: a thin strip for chapters and text layers, room for a waveform or a filmstrip.
    const LANE_H: Record<string, number> = { chapter: 26, shot: 46, voice: 52, take: 52, music: 38, text: 28, marker: 28, diff: 24 };
    let tracks: Lane[] = [], flat: DisplayClip[] = [], selected: DisplayClip | null = null, zoom = 1, width = 1, audioData: ReviewData | null = null, dataWarning = '', seenDirector: Director | null = null, seenDetails: ReviewDetails | undefined | null = null, seenError: string | null | undefined = null;
    let activeKey = '', dirty = true, lastT = -1, mounted = false, seenExtra: number | undefined, seenAuto: ProbeResult | undefined;
    type Stems = Awaited<ReturnType<typeof import('../scripts/lib/review-stems.mjs').stemsResponse>>;
    type Strip = { cell: number[]; count: number; every: number; cols: number; perSheet: number; generatedAt: string; urls: string[] };
    let stems: Stems | null = null, strip: (Strip & { images: (HTMLImageElement | null)[] }) | null = null;
    let tops: number[] = [], heights: number[] = [], basic = false, soloUrl = '';
    let primaryId: string | undefined, tagged = false;
    const primary = (tr: Lane) => tr.medium === 'video' && tr.id === primaryId;
    const laneH = (tr: Lane) => primary(tr) && strip?.images.some(Boolean) ? 68 : LANE_H[tr.kind] ?? 46;
    const separator = (i: number) => i > 0 && group(tracks[i]) !== group(tracks[i - 1]);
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
    const clean = (s: unknown) => String(s ?? '').replace(/[{}]/g, '');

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
            const end = Math.min(limit(), toFilm(music.wave.duration, 'page', timebase));
            overlays.push({ id: 'music', label: msg('track.music'), kind: 'music', clips: [{ id: 'music-bed', label: music.file.split('/').pop(), kind: 'music', start: 0, end, source: music.file,
                wave: { duration: end, peaks: music.wave.peaks },
                context: msg('timeline.musicFile') + (music.choices ? msg('timeline.otherChoices') + music.choices.filter(f => f !== music.file).join('、') : '') }] });
        }
        ({ lanes: tracks, primaryId } = reviewLanes(info, d.cuts || [], timebase, audio, overlays));
        tagged = tracks.some(tr => tr.medium === 'video' && tr.order > 0);
        attachStems();
        seenExtra = api.extraVersion?.(); seenAuto = api.auto?.();
        flat = tracks.flatMap(tr => tr.clips);
        selected = selected ? flat.find(c => c.key === selected?.key) || null : null;
        $('project-title').textContent = info?.title || msg('inspect.assembly');
        if (info?.title) document.title = info.title + msg('review.suffix');
        const voiceCount = flat.filter(c => c.kind === 'voice').length;
        const shotCount = flat.filter(c => c.medium === 'video').length;
        const mix = audioData?.mix;
        $('mix-summary').textContent = msg('inspect.summary', shotCount, voiceCount, api.tc(api.total()), mix?.lufs != null ? ' · ' + msg('mix.original') + ' ' + mix.lufs + ' LUFS' : '');
        $('assembly-summary').textContent = msg('timeline.summary', shotCount, voiceCount ? msg('timeline.voice', voiceCount) : '', tracks.some(t => t.kind === 'music') ? ' · ' + msg('track.music') : '');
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
        $('lane-labels').replaceChildren(node('div', msg('timeline.clock'), 'lane-ruler'), ...tracks.map((t, i) => {
            const e = node('div', t.label, 'lane-label' + (heights[i] < 40 ? ' slim' : '')); e.dataset.count = String(t.clips.length); e.style.height = heights[i] + 'px';
            if (separator(i)) e.classList.add('group-start');
            if (t.medium === 'video' && t.order > 0) e.style.color = kindStyle(t).dot;
            const count = t.kind === 'music' && t.clips.length === 1 ? (t.clips[0].label || '') : msg(
                t.kind === 'marker' ? 'timeline.arrangements' : t.kind === 'voice' ? 'timeline.lines' : t.kind === 'chapter' ? 'timeline.chapters' : 'timeline.clips', t.clips.length);
            e.append(node('small', count)); e.title = t.label + ' · ' + count;
            const stem = t.kind === 'music' ? stems?.music : t.kind === 'voice' && t.auto ? stems?.voice : null;
            if (stem && Math.abs(factor - 1) < 1e-6 && api.auditionSource && api.audioSrc) {
                const url = '/' + stem.file.split('/').map(encodeURIComponent).join('/');
                const solo = node('button', msg('timeline.solo'), 'solo'); solo.title = msg('timeline.soloHint');
                solo.setAttribute('aria-pressed', String(soloUrl === url));
                solo.onclick = () => { soloUrl = soloUrl === url ? '' : url; try { api.auditionSource(soloUrl || api.audioSrc!); } catch {} rebuild(); };
                e.append(solo);
            }
            return e;
        }));
        activeKey = ''; resize();
        if (!mounted) {
            const span = Number(new URLSearchParams(location.search).get('span'));
            if (span > 0 && Number.isFinite(span)) setZoom(limit() / span, api.current(), scroll.clientWidth / 2);
            else if (limit() > 90) setZoom(limit() / 60, api.current(), scroll.clientWidth / 2);   // about a minute around the playhead
        }
        showSelection(); if (!results.hidden) search(); mounted = true;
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
        if (voice) for (const c of voice.clips) {
            // the voice stem runs on the page clock, the mix on the film clock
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
    let thumbsTimer = 0, thumbsSeen = '';
    function showThumbs(data: { status: string; index?: Strip; stale?: boolean }) {
        const action = $('thumbs-action'), index = data.index;
        action.hidden = false;
        action.disabled = data.status === 'building';
        action.textContent = data.status === 'building' ? msg('thumbs.building') : !index ? msg('thumbs.build') : data.stale ? msg('thumbs.stale') : '';
        action.title = msg('thumbs.hint');
        if (!action.textContent) action.hidden = true;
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
    $('thumbs-action').onclick = () => loadThumbs(true);
    function drawStrip(g: CanvasRenderingContext2D, c: Clip, x0: number, left: number, right: number, top: number, hgt: number) {
        if (!strip) return;
        const th = hgt, tw = th * strip.cell[0] / strip.cell[1];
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
        const shade = g.createLinearGradient(0, top, 0, top + hgt);
        shade.addColorStop(0, 'rgba(8,9,10,.82)'); shade.addColorStop(.42, 'rgba(8,9,10,.18)'); shade.addColorStop(1, 'rgba(8,9,10,.3)');
        g.fillStyle = shade; g.fillRect(left, top, right - left, hgt);
    }

    function resize() {
        const viewport = Math.max(1, scroll.clientWidth);
        width = Math.max(viewport, viewport * zoom);
        space.style.width = `${width}px`;
        layoutLanes();
        const h = lanesBottom();
        space.style.height = `${h}px`; canvas.style.width = `${viewport}px`; canvas.style.height = `${h}px`;
        const dpr = Math.min(devicePixelRatio || 1, 2);
        if (canvas.width !== Math.round(viewport * dpr)) canvas.width = Math.round(viewport * dpr);
        if (canvas.height !== Math.round(h * dpr)) canvas.height = Math.round(h * dpr);
        refreshZoomControls(); dirty = true; api.fit();
    }

    function selectClip(c: DisplayClip, seek = true) {
        selected = c; showSelection(); tab('inspect'); dirty = true;
        if (seek) { api.seek(Math.max(0, c.start)); locate(c.start); }
    }
    function noteTarget(c: DisplayClip) {
        return { track: c.trackId, kind: c.kind, kindLabel: c.trackLabel, id: c.id, ref: c.ref, role: c.role,
            idScope: c.idScope,
            label: clean(c.text || c.label).slice(0, 60), source: c.source || '', start: c.start, end: c.end };
    }
    function showSelection() {
        const panel = $('clip-detail'); panel.replaceChildren(); $('selection-hint').hidden = !!selected;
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
        fitClip.onclick = () => zoomToClip(c);
        panel.append(fitClip);
        if (!['take', 'music'].includes(c.kind || '')) {
            const noteIt = node('button', msg('clip.note')); noteIt.id = 'note-on-clip';
            noteIt.title = msg('clip.noteHint');
            noteIt.onclick = () => dispatchEvent(new CustomEvent('vk-note-target', { detail: noteTarget(c) }));
            panel.append(noteIt);
        }
        if (api.canNote?.() && !basic) editControls(panel, c);
        for (const button of api.clipActions?.(c) || []) panel.append(button);   // e.g. 试听 / 删除 for the user's own takes
    }

    // Proposing a concrete change to the selected clip. Nothing here changes the film: each control hands the page a note
    // that carries the proposal (review-notes.mjs, cleanEdit); the agent applies it in the source and answers the note.
    function propose(c: DisplayClip, edit: Edit, text: string, span?: number[]) {
        dispatchEvent(new CustomEvent('vk-note-edit', { detail: { edit, text, span,
            target: noteTarget(c) } }));
    }
    function editControls(panel: HTMLElement, c: DisplayClip) {
        const box = node('div', null, 'edit-box'); box.append(node('div', msg('edit.title'), 'edit-title'));
        const row = (...children: HTMLElement[]) => { const r = node('div', null, 'edit-row'); r.append(...children); box.append(r); return r; };
        const sec = (v: number) => (v > 0 ? '+' : '−') + Math.abs(v).toFixed(2) + msg('time.unit');
        const words = clean(c.text || c.label);
        if (['text', 'chapter', 'voice'].includes(c.kind || '') && words) {
            const open = node('button', msg('edit.text')), area = node('textarea'), send = node('button', msg('edit.send'), 'primary');
            area.value = words; area.hidden = send.hidden = true; area.rows = 3; area.setAttribute('aria-label', msg('edit.newText'));
            open.onclick = () => { area.hidden = send.hidden = false; open.hidden = true; area.focus(); area.select(); };
            area.addEventListener('keydown', e => e.stopPropagation());
            send.onclick = () => { const to = area.value.trim(); if (!to || to === words) { area.focus(); return; }
                area.hidden = send.hidden = true; open.hidden = false;
                propose(c, { type: 'text', track: c.trackId, id: c.id, from: words, to, ...(c.source && { source: c.source }) }, msg('edit.replace', c.trackLabel, to)); };
            row(open); box.append(area); row(send);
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
    function search() {
        const q = input.value.trim();
        results.replaceChildren();
        results.hidden = !q;
        if (!q) return;
        const w = Math.min(assembly.clientWidth - 16, Math.max(input.offsetWidth, 320));
        results.style.width = w + 'px';
        results.style.left = Math.min(input.offsetLeft, assembly.clientWidth - w - 8) + 'px';
        const below = innerHeight - input.getBoundingClientRect().bottom;
        const above = below < Math.min(340, innerHeight / 2);
        results.style.top = above ? 'auto' : (input.offsetTop + input.offsetHeight + 6) + 'px';
        results.style.bottom = above ? (assembly.clientHeight - input.offsetTop + 6) + 'px' : 'auto';
        const hits = searchClips(flat, q);
        for (const c of hits) {
            const b = node('button', clean(c.text || c.label || c.id).slice(0, 66)); b.append(node('small', `${api.tc(c.start)} · ${c.trackLabel} · ${c.id}`));
            b.onclick = () => { selectClip(c); closeSearch(); canvas.focus({ preventScroll: true }); };
            results.append(b);
        }
        results.scrollTop = 0;
        if (!hits.length) results.append(node('div', msg('search.empty'), 'inspect-caption'));
    }
    input.oninput = search;
    input.addEventListener('focus', search);
    function searchKey(e: KeyboardEvent) {
        if (e.isComposing || results.hidden) return;
        if (e.key === 'Escape') { e.preventDefault(); closeSearch(); canvas.focus({ preventScroll: true }); return; }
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
    function locate(t = api.current()) { scroll.scrollLeft = Math.max(0, t / limit() * width - scroll.clientWidth / 2); dirty = true; }
    $('locate-playhead').onclick = () => locate();
    const zoomSelect = $('timeline-zoom');
    const maxZoom = zoomSteps[zoomSteps.length - 1];
    function refreshZoomControls() {
        let custom = zoomSelect.querySelector<HTMLOptionElement>('[data-custom]');
        if (!zoomSteps.includes(zoom)) {
            if (!custom) { custom = document.createElement('option'); custom.dataset.custom = ''; zoomSelect.append(custom); }
            custom.value = String(zoom);
            custom.textContent = Number(zoom.toFixed(2)) + '×';
        } else custom?.remove();
        zoomSelect.value = String(zoom);
        $('timeline-zoom-out').disabled = zoom <= 1;
        $('timeline-zoom-in').disabled = zoom >= maxZoom;
        $('timeline-span').textContent = msg('timeline.visible') + Number((limit() / zoom).toFixed(1)) + msg('time.unit');
    }
    let paintFrame = 0;
    function repaint() {
        dirty = true;
        if (!paintFrame) paintFrame = requestAnimationFrame(() => {
            paintFrame = 0;
            if (mounted) draw();
        });
    }
    function setZoom(nextZoom: number, anchorTime: number, anchorX: number) {
        zoom = Math.min(maxZoom, Math.max(1, nextZoom));
        width = scroll.clientWidth * zoom;
        space.style.width = width + 'px';
        scroll.scrollLeft = anchorTime / limit() * width - anchorX;
        refreshZoomControls();
        repaint();
    }
    function zoomToClip(clip: Clip) {
        const duration = clip.end - clip.start;
        setZoom(limit() / (duration * 1.15), clip.start + duration / 2, scroll.clientWidth / 2);
    }
    function zoomAtPlayhead(scale: number) {
        const x = xAt(api.current());
        const anchorX = x >= 0 && x <= scroll.clientWidth ? x : scroll.clientWidth / 2;
        setZoom(scale, fromX(anchorX), anchorX);
    }
    $('timeline-zoom-in').onclick = () => zoomAtPlayhead(zoomSteps.find(v => v > zoom) || maxZoom);
    $('timeline-zoom-out').onclick = () => zoomAtPlayhead(zoomSteps.slice().reverse().find(v => v < zoom) || 1);
    $('timeline-fit').onclick = () => setZoom(1, 0, 0);
    zoomSelect.onchange = () => setZoom(Number(zoomSelect.value), api.current(), scroll.clientWidth / 2);
    // Desktop WebKit emits GestureEvents for a trackpad pinch; Chromium emits Ctrl+wheel.
    let trackpadPinch: { zoom: number; time: number } | null = null;
    const gestureX = (e: MouseEvent) => e.clientX >= scroll.getBoundingClientRect().left && e.clientX <= scroll.getBoundingClientRect().right
        ? e.clientX - scroll.getBoundingClientRect().left : scroll.clientWidth / 2;
    scroll.addEventListener('gesturestart', e => {
        if (!mounted || pinch) return;
        e.preventDefault();
        const x = gestureX(e);
        trackpadPinch = { zoom, time: fromX(x) };
    }, { passive: false });
    scroll.addEventListener('gesturechange', e => {
        if (!trackpadPinch || pinch || !(e.scale > 0)) return;
        e.preventDefault();
        setZoom(trackpadPinch.zoom * e.scale, trackpadPinch.time, gestureX(e));
    }, { passive: false });
    scroll.addEventListener('gestureend', () => { trackpadPinch = null; });
    scroll.addEventListener('wheel', e => {
        if (!(e.ctrlKey || e.metaKey) || !e.deltaY || !mounted) return;
        e.preventDefault();
        if (trackpadPinch || pinch) return;
        const px = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? scroll.clientWidth : 1;
        const delta = Math.max(-150, Math.min(150, e.deltaY * px));
        const x = e.clientX - scroll.getBoundingClientRect().left;
        setZoom(zoom * Math.exp(-delta * .009), fromX(x), x);
    }, { passive: false });
    scroll.addEventListener('scroll', repaint);
    const clipAt = (row: number, t: number) => tracks[row]?.clips.find(c => c.start <= t && t < c.end);
    canvas.addEventListener('dblclick', e => {
        const r = canvas.getBoundingClientRect();
        const t = fromX(e.clientX - r.left);
        const row = rowAt(e.clientY - r.top);
        const clip = clipAt(row, t);
        if (clip) { selectClip(clip); zoomToClip(clip); }
    });
    new ResizeObserver(resize).observe(scroll);

    // A saved note can be a few milliseconds before the frame it displays.
    function atFrame(t: number) {
        const time = frameAt(t, timebase) / timebase.outputFps;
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
            b.title = c.text || c.label || ''; b.onclick = () => selectClip(c, false); return b;
        }));
        if (!active.length) $('active-clips').append(node('div', msg('clip.none'), 'inspect-caption'));
    }

    const waveScales = new WeakMap<object, number>();
    // Lane colours carry meaning: shots neutral, voice teal, music warm orange, text layers violet.
    const KIND: Record<string, { fill: string; line: string; dot: string; wave?: string }> = {
        broll: { fill: 'rgba(93,181,255,.16)', line: 'rgba(93,181,255,.52)', dot: '#5db5ff' },
        secondary: { fill: 'rgba(240,146,185,.12)', line: 'rgba(240,146,185,.4)', dot: '#f092b9' },
        shot: { fill: '#18191c', line: '#2c2e33', dot: '#5c6068' },
        voice: { fill: 'rgba(78,216,180,.11)', line: 'rgba(78,216,180,.34)', wave: 'rgba(78,216,180,.72)', dot: '#4ed8b4' },
        music: { fill: 'rgba(255,159,90,.07)', line: 'rgba(255,159,90,.26)', wave: 'rgba(255,159,90,.55)', dot: '#ff9f5a' },
        text: { fill: 'rgba(185,166,255,.09)', line: 'rgba(185,166,255,.28)', dot: '#b9a6ff' },
        chapter: { fill: 'rgba(247,248,248,.045)', line: 'rgba(247,248,248,.2)', dot: '#d0d3d8' },
        diff: { fill: 'rgba(255,159,90,.22)', line: 'rgba(255,159,90,.6)', dot: '#ff9f5a' },   // change points of the compare view
        take: { fill: 'rgba(247,248,248,.06)', line: 'rgba(247,248,248,.32)', wave: 'rgba(247,248,248,.7)', dot: '#f7f8f8' },   // the user's own recordings
    };
    function kindStyle({ kind, medium, role }: Layer & { kind: string }) {
        if (medium === 'video' && role !== 'main') return role === 'broll' ? KIND.broll : KIND.secondary;
        return KIND[kind] || (kind === 'marker' ? KIND.text : KIND.shot);
    }
    const LABEL_FONT = "11px 'Inter Tight', 'PingFang SC', system-ui, sans-serif", RULER_FONT = "11px 'JetBrains Mono', ui-monospace, Menlo, monospace";
    function draw() {
        const dpr = Math.min(devicePixelRatio || 1, 2), g = canvas.getContext('2d')!, w = scroll.clientWidth, h = lanesBottom();
        g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
        g.fillStyle = '#0a0b0c'; g.fillRect(0, 0, w, h);
        const pxPerSec = width / limit();
        const step = [0.1, .25, .5, 1, 2, 5, 10, 20, 30, 60, 120, 300, 600].find(s => s * pxPerSec >= 85) || 1200;
        const first = Math.floor(fromX(0) / step) * step;
        g.font = RULER_FONT;
        for (let t = first; t <= fromX(w) + step; t += step) {
            const x = Math.round(xAt(t)) + .5;
            g.strokeStyle = 'rgba(255,255,255,.05)'; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke();
            g.fillStyle = '#6c7078'; g.fillText(api.tc(t), x + 5, 17);
        }
        g.strokeStyle = 'rgba(255,255,255,.08)'; g.beginPath(); g.moveTo(0, RULER - .5); g.lineTo(w, RULER - .5); g.stroke();
        tracks.forEach((tr, row) => {
            const top = tops[row], hgt = heights[row], ks = kindStyle(tr);
            const slim = hgt < 40, pad = slim ? 3 : 6, film = primary(tr) && hgt > 60 && strip;
            if (separator(row)) { g.fillStyle = 'rgba(255,255,255,.22)'; g.fillRect(0, top, w, 1); }
            g.strokeStyle = 'rgba(255,255,255,.05)'; g.beginPath(); g.moveTo(0, top + hgt - .5); g.lineTo(w, top + hgt - .5); g.stroke();
            for (const c of tr.clips) {
                const x0 = xAt(c.start), x1 = xAt(c.end), left = Math.max(0, x0), right = Math.min(w, x1);
                if (right < 0 || left > w || right <= left) continue;
                const cw = Math.max(1, right - left - 1), sel = selected?.key === c.key;
                g.save(); g.beginPath(); g.rect(left, top + pad, cw, hgt - pad * 2); g.clip();
                g.fillStyle = sel ? ks.line : ks.fill; g.fillRect(left, top + pad, cw, hgt - pad * 2);
                if (film) drawStrip(g, c, x0, left, right, top + pad, hgt - pad * 2);
                if (c.wave?.peaks?.length) {
                    const peaks = c.wave.peaks, duration = c.wave.duration;
                    const scaleKey = tr.auto ? tr : peaks;   // slices of one stem share a scale, so quiet lines look quiet
                    if (!waveScales.has(scaleKey)) waveScales.set(scaleKey, 1 / (tr.auto ? tr.clips.flatMap(k => k.wave?.peaks || []) : peaks).reduce((m, v) => Math.max(m, v), .015));
                    const scale = waveScales.get(scaleKey)!;
                    g.strokeStyle = ks.wave || 'rgba(208,211,216,.5)';
                    const mid = slim ? top + hgt / 2 : top + hgt - pad - (hgt - pad * 2 - 16) / 2 - 1, reach = slim ? hgt / 2 - pad - 1 : (hgt - pad * 2 - 18) / 2; g.beginPath();
                    for (let x = Math.ceil(left); x < right; x += 2) {
                        const t0 = Math.max(0, fromX(x) - c.start), t1 = Math.min(duration, fromX(x + 2) - c.start);
                        const a = Math.floor(t0 / duration * peaks.length), b = Math.min(peaks.length, Math.max(a + 1, Math.ceil(t1 / duration * peaks.length)));
                        let peak = 0; for (let i = a; i < b; i++) peak = Math.max(peak, peaks[i] || 0);
                        const amp = Math.max(.5, peak * scale * reach); g.moveTo(x, mid - amp); g.lineTo(x, mid + amp);
                    }
                    g.stroke();
                }
                let labelX = Math.max(left + 5, x0 + 6);
                if (ks === KIND.broll && cw >= 18) {
                    g.fillStyle = ks.dot; g.fillRect(left + 3, top + pad + 3, 12, 13);
                    g.font = LABEL_FONT; g.fillStyle = '#0a0b0c'; g.fillText(msg('track.brollBadge'), left + 5, top + pad + 14);
                    labelX = left + 19;
                }
                g.fillStyle = sel ? '#f7f8f8' : tr.kind === 'chapter' ? '#f7f8f8' : '#d0d3d8'; g.font = LABEL_FONT;
                const wavy = !!c.wave?.peaks?.length;
                if (x1 - x0 > 30 && !(slim && wavy)) g.fillText(clean(c.kind === 'voice' || c.kind === 'take' ? c.label + ' ' + (c.text || '') : c.label), labelX, slim ? top + hgt / 2 + 4 : top + pad + 14);
                if (c.speechStart != null && c.speechEnd != null) {
                    g.fillStyle = 'rgba(166,240,220,.85)';
                    for (const t of [c.speechStart, c.speechEnd]) g.fillRect(xAt(t), top + hgt - 10, 1, 4);
                }
                g.restore();
                if (cw > 2) { g.strokeStyle = sel ? '#f7f8f8' : ks.line; g.lineWidth = sel ? 1.5 : 1; g.strokeRect(left + .5, top + pad + .5, cw - 1, hgt - pad * 2 - 1); g.lineWidth = 1; }
                if (c.seam) { g.fillStyle = '#f7f8f8'; const x = x0; g.beginPath(); g.moveTo(x, top + 1); g.lineTo(x + 4, top + 5); g.lineTo(x, top + 9); g.lineTo(x - 4, top + 5); g.fill(); }
            }
        });
        const marked = api.range?.();   // the stretch being marked for a note (I / O, or a chosen clip)
        if (marked && marked.b > marked.a) { g.fillStyle = 'rgba(247,248,248,.07)'; g.fillRect(xAt(marked.a), RULER, Math.max(1, xAt(marked.b) - xAt(marked.a)), h - RULER); g.fillStyle = 'rgba(247,248,248,.5)'; g.fillRect(xAt(marked.a), RULER - 3, Math.max(1, xAt(marked.b) - xAt(marked.a)), 2); }
        for (const n of api.notes?.() || []) {   // review notes, the same pins as on the scrub bar
            const nx = xAt(n.t); if ((n.to ? xAt(n.to) : nx) < -4 || nx > w + 4) continue;
            g.fillStyle = api.noteColor(n.role);
            if (n.to) g.fillRect(nx, RULER - 7, Math.max(2, xAt(n.to) - nx), 2);
            g.beginPath(); g.arc(nx, RULER - 6, 3, 0, Math.PI * 2); g.fill();
        }
        const x = xAt(api.current());
        g.fillStyle = '#f7f8f8'; g.fillRect(x - .75, 0, 1.5, h); g.beginPath(); g.moveTo(x - 5, 0); g.lineTo(x + 5, 0); g.lineTo(x, 7); g.fill();
        canvas.setAttribute('aria-valuemax', String(limit())); canvas.setAttribute('aria-valuenow', String(api.current())); canvas.setAttribute('aria-valuetext', api.tc(api.current()));
    }
    let drag: { id: number; x: number; left: number } | null = null, pinch: { distance: number; zoom: number; time: number } | null = null, suppressSeek = false;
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
        const span = fingerSpan(touches);
        pinch = { distance: span.distance, zoom, time: fromX(span.x) };
        suppressSeek = true;
    }, { passive: false });
    canvas.addEventListener('touchmove', e => {
        if (!pinch || e.targetTouches.length !== 2) return;
        if (e.cancelable) e.preventDefault();
        const span = fingerSpan(e.targetTouches);
        setZoom(pinch.zoom * span.distance / pinch.distance, pinch.time, span.x);
    }, { passive: false });
    const endPinch = () => { pinch = null; };
    canvas.addEventListener('touchend', endPinch);
    canvas.addEventListener('touchcancel', endPinch);
    canvas.addEventListener('click', e => {
        if (suppressSeek) return;
        const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
        const t = fromX(x), row = rowAt(y);
        const c = clipAt(row, t);
        if (c) selectClip(c, false);
        api.seek(t); dirty = true;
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
    let seenNotes: DraftNote[] | null = null;
    const timer = window.setInterval(() => {
        if (api.director() && (api.director() !== seenDirector || api.details() !== seenDetails || api.error() !== seenError || !mounted || api.extraVersion?.() !== seenExtra || api.auto?.() !== seenAuto)) rebuild();
        if (!mounted) return;
        if (api.notes && api.notes() !== seenNotes) { seenNotes = api.notes(); dirty = true; }
        const t = api.current();
        if (dirty || t !== lastT) { draw(); updateActive(t); dirty = false; lastT = t; }
    }, 100);
    addEventListener('pagehide', () => clearInterval(timer), { once: true });
    let seenRange = '';
    window.setInterval(() => { const r = api.range?.(), k = r ? r.a + ':' + r.b : ''; if (k !== seenRange) { seenRange = k; dirty = true; } }, 100);
    return {
        tab, current: () => currentTab,
        /** What the timeline has at film time t, for a note written there (nothing when only cut points are known). */
        contextAt(t: number) {
            if (basic || !mounted) return {};
            const inside = atFrame(t);
            const of = (pick: (track: Lane) => boolean) => tracks.filter(pick).flatMap(tr => tr.clips).find(inside);
            const shot = of(tr => tr.kind === 'shot'), voice = of(tr => tr.kind === 'voice'), chapter = of(tr => tr.kind === 'chapter'), sub = of(tr => tr.id === 'subs');
            return {
                ...(chapter && { chapter: chapter.label }),
                ...(shot && { shot: { id: shot.id, ref: shot.ref, role: shot.role, ...(shot.idScope && { idScope: shot.idScope }), ...(shot.source && { source: shot.source }) } }),
                ...(voice && { voice: { id: voice.id, text: clean(voice.text || ''), ...(voice.source && { source: voice.source }) } }),
                ...(sub && { sub: sub.label }),
            };
        },
        addTab(name: string, label: string, body: HTMLElement, before: string | null = null) {
            const button = node('button', label); button.id = name + '-tab'; button.setAttribute('role', 'tab');
            button.onclick = () => tab(name);
            const ref = before && panes.get(before)?.[0];
            ref ? tabs.insertBefore(button, ref) : tabs.append(button);
            body.hidden = true; side.append(body); panes.set(name, [button, body]);
            return button;
        },
    };
}
