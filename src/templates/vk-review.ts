import type { ReviewMedia, ReviewRound, Edit, Region, DraftNote, Resolution, ReviewNote, Director } from '../types/review.js';
import type { Hooks, ExtraTimeline, Target, PastTree, Inspector, Picker, Comparison } from '../types/player.js';
import { errorMessage, $ } from './vk-review-dom.js';
import { msg, htmlText, catalogs, language, preferenceKey } from './vk-review-i18n.mjs';
import { frameAt, sameAnchor, sourceFpsFor, toFilm } from './vk-timeline.mjs';

document.documentElement.lang = language;
document.title = 'CoSight · ' + msg('review');
for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) el.textContent = msg(el.dataset.i18n!);
for (const attr of ['aria-label', 'title', 'placeholder']) {
  for (const el of document.querySelectorAll<HTMLElement>('[data-' + attr + ']')) el.setAttribute(attr, msg(el.getAttribute('data-' + attr)!));
}

const P = new URLSearchParams(location.search);
const projectKey = P.get('vkProject');
function vkFetch(input: RequestInfo | URL, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  headers.set('x-vk-language', language);
  if (projectKey) headers.set('x-vk-project', projectKey);
  return fetch(input, { ...init, headers });
}
window.vkFetch = vkFetch;
const blind = P.get('view') === 'film';
$('notes').dataset.empty = msg('notes.empty');
const selector = $('language');
for (const [code, catalog] of Object.entries(catalogs)) selector.add(new Option(catalog.nativeName, code));
selector.value = language;
const page = P.get('page') || '';
const baseKey = 'vk-review:' + (projectKey ? projectKey + ':' : '') + location.pathname + '?' + page;
type RoundState = {
  current: number; selected: number; history?: ReviewRound[]; notes?: Note[]; schema?: number;
  media?: ReviewMedia; checkpoint?: PastTree; previous?: { round: number; notes: ReviewNote[] };
};
async function readRound(selected: string | null, initial = false): Promise<RoundState> {
  const params = new URLSearchParams({page, schema:'2'});
  if (selected !== null) params.set('round', selected);
  if (initial) params.set('playback', '1');
  const r = await vkFetch((blind ? '/__vk/round?' : '/__vk/notes?') + params, {cache:'no-store', signal: AbortSignal.timeout(8000)});
  if (!r.ok) throw Error();
  const result: RoundState = await r.json();
  if (!Number.isInteger(result.current) || !Number.isInteger(result.selected)) throw Error();
  return result;
}

// A running older plugin serves the latest templates but only knows about the checkpoint.
// Its frozen audio (including explicit silence) is authoritative. Never infer a mix from a filename.
async function olderMedia(state: RoundState): Promise<ReviewMedia | undefined> {
  const stored = state.history?.find(r => r.id === state.selected)?.media;
  const cp = state.checkpoint;
  if (state.selected !== state.current) return cp && { ...stored, audio: cp.audioUrl, details: stored?.details ?? null };
  if (stored || !cp) return stored;
  const fallback = { audio: cp.audioUrl, details: null };
  if (!cp.audioUrl) return fallback;
  try {
    const response = await vkFetch('/.video-kit/checkpoints/' + cp.id + '.json', {cache:'no-store', signal:AbortSignal.timeout(4000)});
    const ref = (await response.json()).refs.find((r: {page:string; round:number}) => r.page === page && r.round === state.selected);
    const src = ref?.audio?.src;
    if (typeof src !== 'string' || src.startsWith('/')) return fallback;
    const audio = '/' + src.split('/').map(encodeURIComponent).join('/');
    // Returning from history on the old plugin can reuse a verified link from this tab.
    const key = baseKey + ':details:' + state.selected + ':' + cp.id + ':' + cp.audioUrl;
    const details = (P.get('audio') === audio && P.get('details')) || sessionStorage.getItem(key);
    if (details && /^\.video-kit\/review-data\/vk-review-data-[a-f0-9]{16}\.json$/.test(details)) {
      const data = await vkFetch('/' + details, {cache:'no-store', signal:AbortSignal.timeout(4000)});
      if (data.ok && (await data.json()).audio === src) {
        sessionStorage.setItem(key, details);
        return { audio, details };
      }
    }
    return { audio, details:null };
  } catch { return fallback; }
}

async function cutId() {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(page));
  return [...new Uint8Array(digest).slice(0, 8)].map(x => x.toString(16).padStart(2,'0')).join('');
}
// A standalone copy can read CLI bindings without a notes API. It cannot serve historical trees.
async function staticRound(): Promise<RoundState | null> {
  const r = await vkFetch('/.video-kit/review-rounds/' + await cutId() + '.json', {cache:'no-store', signal:AbortSignal.timeout(4000)});
  if (!r.ok) return null;
  const file: { page: string; rounds: ReviewRound[] } = await r.json();
  if (file.page !== page || !file.rounds?.length) return null;
  const current = file.rounds.at(-1)!.id;
  return { current, selected: Number(P.get('round') ?? current), history: file.rounds };
}

// Resolve before setting either src or mounting any consumer of the link (inspector, recorder, compare).
const initialState = !blind || P.has('round') ? await readRound(P.get('round'), true).catch(() => null) : null;
const playback = initialState ?? (P.has('round') ? await staticRound().catch(() => null) : null);
const pastTree = playback && playback.selected !== playback.current ? playback.checkpoint ?? null : null;
// Standalone and hand-written links without a round keep their original parameters.
if (playback?.current || playback?.selected || (!playback && P.has('round'))) {
  const media = playback && (playback.media ?? await olderMedia(playback));
  const set = (name: string, value?: string | null) => value ? P.set(name, value) : P.delete(name);
  set('audio', media?.audio);
  set('details', media?.details);
  if (media?.clock) for (const name of ['fps', 'outfps', 'speed', 'size', 'path'] as const) if (name in media.clock) set(name, media.clock[name]);
  if (!media) $('warn').textContent = msg('round.noMedia');
  else if (!media.details && media.audio) $('warn').textContent = msg('round.noDetails');
  const url = new URL(location.href);
  url.search = P.toString();
  if (url.href !== location.href) window.history.replaceState(window.history.state, '', url);
}
const filmLink = new URL(location.href); filmLink.searchParams.set('view', 'film'); filmLink.searchParams.delete('panel');
$('blind-link').href = filmLink.href;
if (blind) {
  document.body.classList.add('film-only');
  $('side').hidden = true; $('blind-link').hidden = true; $('round-wrap').hidden = true;
}
const fps = Number(P.get('fps') || 0);            // page clock fps (0 = page default)
let outfps = Number(P.get('outfps') || 0);        // frames per second of film time (≠ fps for sped-up cuts)
const cutSpeed = fps && outfps ? outfps / fps : Number(P.get('speed')) || 1;
const audioSrc = P.get('audio');
let activeAudioSrc = audioSrc;
const sizeHint = (P.get('size') || '').split('x').map(Number);
const frame = $('frame'), audio = $('audio');
$('project-cut').textContent = page;
// render mode: the exact picture the renderer captures (no self-scaling, no page controls); ?mode=preview for the page's own preview
const q = new URLSearchParams(page); if (P.get('mode') !== 'preview') q.set('render', '1'); if (fps) q.set('fps', String(fps)); q.set('t', P.get('t') || '0');
q.set('review', '1');
frame.src = (pastTree?.url || P.get('path') || '/') + '?' + q;

const ICON_PLAY = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 1.2v9.6L10.6 6z"/></svg>';
const ICON_PAUSE = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.4 1.4h2.7v9.2H2.4zM6.9 1.4h2.7v9.2H6.9z"/></svg>';
function playLabel(on: boolean) {
  $('play').innerHTML = (on ? ICON_PAUSE : ICON_PLAY) + '<span class="sr">' + (on ? htmlText('player.pause') : htmlText('player.play')) + '</span>';
  $('play').setAttribute('aria-label', on ? msg('player.pauseHint') : msg('player.playHint'));
}
playLabel(false);

const slowLoad = window.setTimeout(() => { if (!D) $('loading').textContent = msg('player.slow'); }, 15000);
let D: Director | null = null, total = 0, rate = 1, playing = false, busy = false, last = -1, wall0 = 0, film0 = 0, cur = 0;
let audioFailed = false, audioAttempt = 0, audioLoad = 0;
const needsAudio = () => audioSrc && !(Number.isFinite(audio.duration) && film0 >= audio.duration);
const audioStatus = (s: string) => { $('audio-status').textContent = s; };
function audioFailure(message: string) {
  pause(); audioFailed = true;
  audioStatus(msg('audio.unavailable'));
  $('warn').textContent = message + msg('label.parens', activeAudioSrc);
  $('audio-retry').hidden = false;
}
async function diagnoseAudio() {
  const generation = audioLoad;
  let reason = msg('audio.failed');
  audioFailure(reason);
  try {
    const response = await fetch(activeAudioSrc!, { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(4000) });
    if (!response.ok) reason = msg('audio.request', response.status);
    else if (/text\/html/i.test(response.headers.get('content-type') || '')) reason = msg('audio.html');
    else reason = msg('audio.decode');
  } catch { reason = msg('audio.offline'); }
  if (generation === audioLoad && audioFailed) $('warn').textContent = reason + msg('label.parens', activeAudioSrc);
}
function startAudio() {
  const attempt = ++audioAttempt;
  if (audioFailed) return;
  if (audio.readyState >= 1) audio.currentTime = film0;
  audio.playbackRate = rate;
  audioStatus(audio.readyState < 3 ? msg('audio.loading') : msg('audio.ready'));
  // Call play during the user gesture even before canplay. Its promise waits for media.
  audio.play().catch((e) => {
    if (attempt !== audioAttempt || !playing || e.name === 'AbortError') return;
    if (audio.error) return; // the media error event provides the URL diagnosis
    audioFailure(e.name === 'NotAllowedError' ? msg('audio.blocked') : msg('audio.cannotPlay'));
  });
}
if (audioSrc) {
  audio.src = audioSrc;
  audioStatus(msg('audio.loading'));
  audio.addEventListener('loadedmetadata', () => {
    audio.currentTime = Math.min(film0, audio.duration);
    if (playing && !needsAudio()) { audio.pause(); wall0 = performance.now(); }
  });
  audio.addEventListener('canplay', () => { if (!audioFailed) audioStatus(msg('audio.ready')); });
  audio.addEventListener('playing', () => { if (!audioFailed) audioStatus(msg('audio.playing')); });
  audio.addEventListener('waiting', () => { if (playing) audioStatus(msg('audio.buffering')); });
  audio.addEventListener('error', diagnoseAudio);
  // the mix may be shorter than the film: keep going on the wall clock from where it ended
  audio.addEventListener('ended', () => { if (playing) { film0 = audio.duration; wall0 = performance.now(); audioStatus(msg('audio.ended')); } });
} else audioStatus(msg('audio.none'));
$('audio-retry').onclick = () => {
  pause(); audioLoad++; audioFailed = false; $('warn').textContent = ''; $('audio-retry').hidden = true;
  audio.load(); play();
};
const tc = (t: number) => { const c = Math.round(Math.max(0, t) * 100), m = Math.floor(c / 6000); return String(m).padStart(2, '0') + ':' + ((c - m * 6000) / 100).toFixed(2).padStart(5, '0'); };
const perSec = () => outfps || D!.fps;
const timebase = (d: Director) => ({ lead: d.lead || 0, sourceFps: d.fps, outputFps: perSec(), totalFrames: d.totalFrames });
// A configured soundtrack is the clock, including while buffering. Never silently run ahead.
// Extension points for the recorder module: it reacts to playback, pauses and jumps without owning the clock.
const hooks: Hooks = { tick: [], pause: [], seek: [], frame: [], draw: [], fit: [] };
let compare: Comparison | null = null, stageCols = 1;   // the compare view (vk-review-compare.js)
const extraTimeline: ExtraTimeline = window.extraTimeline = { tracks: [], version: 0 };   // lanes other modules add to the timeline drawer (the user's takes)
const filmTime = () => !playing ? film0 : needsAudio() ? (audio.readyState >= 1 && !audio.seeking ? audio.currentTime : film0) : film0 + (performance.now() - wall0) / 1000 * rate;

// Where the note being written points: a time, or a stretch (draftTo), a chosen clip, a box on the picture.
type Mutation = ['append', { role?: string; notes: Note[] }] | ['delete', { id?: string; role?: string; localNote?: Note }];
type Note = DraftNote & { at?: string; resolution?: Resolution };
let draft: Note | null = null, draftT: number | null = null, draftTo: number | null = null;
let draftTarget: Target | null = null, draftRegion: Region | null = null, draftEdit: Edit | null = null;
let draftPinned = false, rangeIn: number | null = null;
let inspectorApi: Inspector | null = null, picker: Picker | null = null;
const trackCanvas = $('tl'), trackCtx = trackCanvas.getContext('2d')!;
const TRACK_PAD = 7;
let trackW = 0, trackH = 0, trackDpr = 0, lastDrawnCur = -1, lastTimeText = '';
let cachedCutsSrc: number[] | null = null, cachedCutsPerSec = 0, cachedCuts: number[] = [];
let pendingFrame: number | null = null, rafId = 0, trackColors: string[] | null = null;

function fit() {
  if (!D) return;
  const box = $('stage').getBoundingClientRect(), st = getComputedStyle($('stage'));
  const bw = box.width - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight), bh = box.height - parseFloat(st.paddingTop) - parseFloat(st.paddingBottom);
  const w = D.width || sizeHint[0] || 1920, h = D.height || sizeHint[1] || 1080;
  const gap = 8, s = Math.max(0.01, Math.min((bw - gap * (stageCols - 1)) / (w * stageCols), bh / h));
  frame.style.width = w + 'px'; frame.style.height = h + 'px'; frame.style.transform = 'scale(' + s + ')';
  const pw = Math.floor(w * s);
  $('box').style.width = pw * stageCols + gap * (stageCols - 1) + 'px'; $('box').style.height = Math.floor(h * s) + 'px';
  for (const f of hooks.fit) f({ w, h, s, pw, gap, cols: stageCols });
}
function sizeTrack() {
  const r = trackCanvas.getBoundingClientRect(), dpr = devicePixelRatio || 1;
  const pw = Math.round(r.width * dpr), ph = Math.round(r.height * dpr);
  trackW = r.width; trackH = r.height; trackDpr = dpr;
  if (pw > 0 && ph > 0 && (trackCanvas.width !== pw || trackCanvas.height !== ph)) {
    trackCanvas.width = pw; trackCanvas.height = ph;
  }
}
function cuts() {
  if (!D) return [];
  const ps = perSec();
  if (D.cuts !== cachedCutsSrc || ps !== cachedCutsPerSec) {
    cachedCutsSrc = D.cuts ?? null;
    cachedCutsPerSec = ps;
    const base = timebase(D);
    cachedCuts = (D.cuts || []).map(c => toFilm(c, 'page', base));
  }
  return cachedCuts;
}
function drawTrack() {
  if (!D || !total) return;
  if (!trackW || !trackH) sizeTrack();
  if (!trackW || !trackH) return;
  if (!trackColors) { const cs = getComputedStyle(document.documentElement); trackColors = ['--track', '--track-cut', '--track-fill', '--bg'].map(n => cs.getPropertyValue(n).trim()); }
  const [base, cutColor, fill, ring] = trackColors, g = trackCtx;
  lastDrawnCur = cur;
  g.setTransform(trackDpr, 0, 0, trackDpr, 0, 0);
  g.clearRect(0, 0, trackW, trackH);
  const span = trackW - TRACK_PAD * 2, X = (t: number) => TRACK_PAD + t / total * span, mid = Math.round(trackH / 2) + 3;
  g.fillStyle = base; g.fillRect(TRACK_PAD, mid - 1.5, span, 3);
  g.fillStyle = cutColor; for (const cut of cuts()) g.fillRect(Math.round(X(cut)), mid - 5, 1, 10);
  g.fillStyle = fill; g.fillRect(TRACK_PAD, mid - 1.5, X(cur) - TRACK_PAD, 3);
  if (rangeIn !== null || (draftT !== null && draftTo !== null)) {   // the stretch being marked with I / O
    const a = draftTo !== null ? draftT! : rangeIn!, b = draftTo ?? Math.max(rangeIn!, cur);
    g.fillStyle = 'rgba(247,248,248,.16)'; g.fillRect(X(a), mid - 6, Math.max(2, X(b) - X(a)), 12);
  }
  for (const n of notes) {
    g.fillStyle = reviewerColor(n.role);
    if (n.to) g.fillRect(X(n.t), 2.5, Math.max(2, X(n.to) - X(n.t)), 2);
    g.beginPath(); g.arc(X(n.t), 3.5, 2.8, 0, Math.PI * 2); g.fill();
  }
  for (const f of hooks.draw) f(g, X, mid, trackH);
  g.beginPath(); g.arc(X(cur), mid, 5.5, 0, Math.PI * 2); g.fillStyle = fill; g.fill(); g.lineWidth = 2; g.strokeStyle = ring; g.stroke();
}
new ResizeObserver(() => { sizeTrack(); drawTrack(); }).observe($('track'));
async function renderFrame(f: number) {
  busy = true;
  try {
    let target: number | null = f;
    while (target !== null) {
      pendingFrame = null;
      if (target === last) break;
      last = target;
      // the other version (compare view) is drawn for the same moment before the next frame is asked for
      try { await Promise.all([D!.setFrame(target), ...hooks.frame.map(f => f(target!))]); } catch (e) { console.error(e); }
      target = pendingFrame;
    }
  } finally {
    busy = false;
  }
}
function show(t: number) {
  if (!D) return;
  cur = Math.max(0, Math.min(total - 1 / perSec(), t));
  const f = frameAt(cur, timebase(D));
  const nextTime = tc(cur) + ' / ' + tc(total);
  if (nextTime !== lastTimeText) { $('time-cur').textContent = tc(cur); $('time-total').textContent = ' / ' + tc(total); lastTimeText = nextTime; markCurrentNote(); }
  if (f === last) { pendingFrame = null; return; }
  if (busy) { pendingFrame = f; return; }
  renderFrame(f);
}
function stopLoop() { if (rafId) { cancelAnimationFrame(rafId); rafId = 0; } }
function startLoop() { if (!rafId && playing) rafId = requestAnimationFrame(tick); }
function tick() {
  rafId = 0;
  if (!D || !playing) return;
  const t = filmTime();
  if (t >= total) { pause(); show(total); drawTrack(); return; }
  show(t);
  for (const f of hooks.tick) f(cur);
  if (cur !== lastDrawnCur) drawTrack();
  if (playing) rafId = requestAnimationFrame(tick);
}
function play() {
  if (!D) return;
  if (audioFailed) { $('audio-retry').focus(); return; }
  if (cur >= total - 2 / perSec()) cur = 0;
  playing = true; film0 = cur; wall0 = performance.now();
  if (needsAudio()) startAudio();
  playLabel(true);
  startLoop();
}
function pause() {
  film0 = Math.min(total, filmTime());
  playing = false;
  stopLoop();
  audioAttempt++;
  if (audioSrc) audio.pause();
  playLabel(false);
  if (audioSrc && !audioFailed && audio.readyState >= 3) audioStatus(msg('audio.ready'));
  drawTrack();
  for (const f of hooks.pause) f();
}
function seek(t: number) {
  for (const f of hooks.seek) f(t);
  t = Math.max(0, Math.min(total, t)); film0 = t; wall0 = performance.now(); last = -1; pendingFrame = null;
  if (audioSrc && !audioFailed) {
    if (audio.readyState >= 1) audio.currentTime = Math.min(t, audio.duration);
    if (playing && needsAudio()) startAudio(); else if (!needsAudio()) audio.pause();
  }
  show(t);
  drawTrack();
  if (draftT !== null) noteAt();
}

// All audition modes use this same media element and film clock.
function auditionSource(src: string) {
  const url = new URL(src, location.href);
  if (url.origin !== location.origin) throw new Error(msg('audio.origin'));
  if (audio.src === url.href && !audioFailed) return;
  const resume = playing;
  pause(); // capture the exact playback position before changing media
  audioLoad++;
  audioFailed = false;
  activeAudioSrc = url.pathname + url.search;
  $('warn').textContent = '';
  $('audio-retry').hidden = true;
  audioStatus(msg('audio.loading'));
  audio.src = url.href;
  audio.load();
  if (resume) {
    playing = true;
    wall0 = performance.now();
    startAudio();
    playLabel(true);
    startLoop();
  }
}

// ---------- popovers: rounds, speed, mix, shortcuts ----------
const MENUS = [['round-chip', 'round-menu'], ['rate-pill', 'rate-menu'], ['mix-toggle', 'mix-pop'], ['shortcuts-toggle', 'shortcuts']];
function openMenu(btn: string, menu: string, open: boolean) {
  $(menu).hidden = !open; $(btn).setAttribute('aria-expanded', String(open));
  if (!open && menu === 'round-menu') $('round-confirm').hidden = true;
}
function closeMenus(except?: string) { for (const [b, m] of MENUS) if (m !== except && !$(m).hidden) openMenu(b, m, false); }
for (const [b, m] of MENUS) $(b).addEventListener('click', () => { const open = $(m).hidden; closeMenus(m); openMenu(b, m, open); });
// Clicks on the control row leave the mix panel open, so you can play while auditioning.
addEventListener('pointerdown', (e) => { if (!(e.target as Element).closest?.('.pop, .pop-btn')) closeMenus((e.target as Element).closest?.('#bar') ? 'mix-pop' : undefined); }, true);
addEventListener('keydown', (e) => { if (e.key === 'Escape' && MENUS.some(([, m]) => !$(m).hidden)) { closeMenus(); e.preventDefault(); } });

let round = Number(P.get('round') || 0), currentRound = round, readyForNotes = false;
let notes: Note[] = [], shared = false, legacyServer = false;
const key = () => round ? baseKey + ':round:' + round : baseKey;
const say = (s: string) => { $('copied').textContent = s; };
function reviewerColor(role?: string) {
  if (!role) return '#ff9f5a';
  let hash = 0;
  for (const ch of role) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  return ['#b9a6ff', '#e3a8d2', '#a9d6b5', '#d9c9a3', '#c8c2b8'][hash % 5];
}
function readLocal(): Note[] {
  try {
    return JSON.parse(localStorage.getItem(key()) || '[]').map((n: Note) => {
      if (n.id) return n;
      const match = !n.role && /\s*[(（]by\s+([^()（）\n]+)[)）]\s*$/i.exec(n.text);
      return { ...n, ...(match && {text: n.text.slice(0, match.index), role: match[1].trim()}) };
    });
  } catch { return []; }
}
function navigateRound(id: number) {
  const url = new URL(location.href);
  url.searchParams.delete('audio'); url.searchParams.delete('details');
  url.searchParams.set('round', String(id)); url.searchParams.set('t', D ? String(cur) : P.get('t') || '0');
  url.searchParams.set('panel', 'notes'); location.assign(url);
}
const roundName = (id: number) => id ? 'R' + id : msg('round.legacyNotes');
function roundDate(iso?: string) {
  const d = iso ? new Date(iso) : null;
  if (!d || isNaN(d.getTime())) return '';
  return d.toDateString() === new Date().toDateString() ? msg('round.today') + d.toTimeString().slice(0, 5) : (d.getMonth() + 1) + '-' + String(d.getDate()).padStart(2, '0');
}
function roundControls(history: { id: number; at?: string }[]) {
  const ids = [...new Set([0, ...history.map(r => r.id), round, currentRound])].sort((a,b) => b-a);
  const past = round !== currentRound, at = new Map(history.map(r => [r.id, r.at]));
  $('round-label').textContent = roundName(round) + (past ? msg('round.pastSuffix') : msg('round.currentSuffix'));
  $('round-chip').classList.toggle('hist', past);
  $('round-list').replaceChildren(...ids.map(id => {
    const item = document.createElement('button');
    item.type = 'button'; item.className = 'menu-item' + (id === round ? ' on' : ''); item.dataset.round = String(id);
    item.setAttribute('role', 'menuitemradio'); item.setAttribute('aria-checked', String(id === round));
    const label = document.createElement('span'); label.textContent = roundName(id) + (id === currentRound ? msg('round.currentSuffix') : '');
    const meta = document.createElement('span'); meta.className = 'meta'; meta.textContent = id === round ? '✓' : roundDate(at.get(id));
    item.append(label, meta);
    item.onclick = () => { if (id !== round) navigateRound(id); else closeMenus(); };
    return item;
  }));
  $('round-info').textContent = past ? '' : (shared || legacyServer) ? msg('round.project') : msg('round.local');
  $('text').disabled = $('save').disabled = past;
  $('round-new').disabled = past;
  $('round-banner').hidden = !past;
  if (past) {
    $('round-banner').replaceChildren();
    const head = document.createElement('b'); head.textContent = msg('round.view', roundName(round));
    const back = document.createElement('button'); back.id = 'round-back'; back.textContent = msg('round.back') + roundName(currentRound);
    back.onclick = () => navigateRound(currentRound);
    $('round-banner').append(head, document.createElement('br'), pastTree ? msg('round.frozen', roundName(round)) : msg('round.noSnapshot', roundName(round)), document.createElement('br'), back);
    $('round-confirm').hidden = true;
  }
  $('composer').hidden = $('save').hidden = past;
  $('readonly-note').hidden = !past;
}
$('round-new').onclick = () => {
  if (!readyForNotes || round !== currentRound) return;
  $('round-confirm-text').textContent = msg('round.confirmText', (currentRound + 1), (currentRound ? 'R' + currentRound : msg('round.legacy')));
  $('round-confirm').hidden = false; $('round-new-confirm').focus();
};
$('round-new-cancel').onclick = () => { $('round-confirm').hidden = true; $('round-new').focus(); };
$('round-new-confirm').onclick = async () => {
  if (!readyForNotes || round !== currentRound) return;
  if (shared || legacyServer) {
    try {
      if (writing) return;
      const r = await vkFetch('/__vk/notes', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({page, round, action:'new', audio: audioSrc || undefined})});
      if (!r.ok) throw Error(); navigateRound((await r.json()).current);
    } catch { say(msg('round.failed')); }
  } else {
    localStorage.setItem(baseKey + ':latest', String(currentRound + 1)); navigateRound(currentRound + 1);
  }
};
let writing = false, refreshId = 0;
let history: { id: number; at?: string }[] = [], localOnly: Note[] = [];
const sameNote = (a: Note, b: Note) => a.t === b.t && a.text === b.text && (a.role || '') === (b.role || '') && (a.audio || '') === (b.audio || '');
function showNotes(rows: Note[]) {
  notes = rows.sort((a,b) => a.t - b.t);
  renderNotes(); drawTrack();
}
async function readStaticRound(selected: number) {
  const catalog = await fetch('/.video-kit/review-catalog.json', {cache:'no-store'});
  if (!catalog.ok || !catalog.headers.get('content-type')?.includes('json')) return [];
  const cut = await cutId();
  const files = (await catalog.json())[cut + '/r' + selected] || [];
  const groups = await Promise.all(files.map(async (name: string) => {
    const res = await fetch('/.video-kit/review-notes/' + name, {cache:'no-store'});
    if (!res.ok) throw Error();
    const batch = await res.json();
    return batch.notes.map((n: Note) => ({...n, role:batch.role}));
  }));
  return groups.flat();
}
async function refreshNotes(initial = false) {
  if (!initial && ((!shared && !legacyServer) || writing)) return;
  const request = ++refreshId;
  try {
    const result = initial ? initialState : await readRound(String(round));
    if (!result || !Array.isArray(result.history) || !Array.isArray(result.notes)) throw Error();
    if (result.schema !== 2) {
      const files = await readStaticRound(result.selected);
      result.notes = files.concat(result.notes.filter(n => !files.some(other => sameNote(n, other))));
    }
    if (request !== refreshId) return;
    shared = result.schema === 2; legacyServer = !shared; currentRound = result.current; round = result.selected; history = result.history;
    // Older pages cached shared records as well as browser-only drafts. Only offer
    // unsent drafts (no server creation time) for explicit recovery.
    const rows = result.notes;
    localOnly = readLocal().filter(n => !n.at && !rows.some(other => sameNote(n, other)));
    showPrevious(result.previous);
    $('recover').hidden = !(shared || legacyServer) || (legacyServer && localOnly.every(n => n.role)) || !localOnly.length || round !== currentRound;
    $('recover').textContent = msg('notes.syncCount', localOnly.length);
    const next = [...rows, ...localOnly].sort((a,b) => a.t - b.t);
    if (initial || JSON.stringify(next) !== JSON.stringify(notes) || (round !== currentRound && paneHasDelete())) showNotes(next);
  } catch {
    if (!initial) { say(msg('notes.retry')); return; }
    currentRound = Math.max(round, playback?.current ?? 0, Number(localStorage.getItem(baseKey + ':latest') || 0));
    if (!P.has('round')) round = currentRound;
    history = Array.from({length: Math.min(currentRound,1000)}, (_,i) => ({id:i+1}));
    showNotes(readLocal());
  }
  readyForNotes = true; roundControls(history);
}
async function postChange(body: unknown) {
  const response = await vkFetch('/__vk/notes', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body)});
  if (!response.ok) throw Error((await response.json()).error || msg('notes.failed'));
}
// The old server accepts a snapshot of this cut's owner file. Read it inside
// the browser lock so two preview tabs cannot overwrite each other's edits.
// Agent batches are not part of this snapshot.
async function writeLegacyChange(...[action, payload]: Mutation) {
  const params = new URLSearchParams({page,round:String(round),schema:'2'});
  const response = await vkFetch('/__vk/notes?' + params,{cache:'no-store'});
  if (!response.ok) throw Error(msg('notes.readFailed'));
  const latest = await response.json();
  if (latest.current !== round) throw Error(msg('notes.changed'));
  if (latest.schema === 2) return postChange({page,round,action,...payload});
  if (payload.role) throw Error(msg('notes.ownerOnly'));
  const rows: Note[] = latest.notes;
  if (action === 'append') {
    for (const n of payload.notes) {
      const exists = rows.some(old => (n.id && old.id === n.id) || (old.at === n.at && sameNote(old,n)));
      if (!exists) rows.push({...n, at:n.at || new Date().toISOString()});
    }
  } else {
    const index = rows.findIndex(n => (payload.id && n.id === payload.id) || (n.at === payload.localNote?.at && sameNote(n,payload.localNote!)));
    if (index < 0) return;
    rows.splice(index,1);
  }
  await postChange({page,round,notes:rows});
}
async function mutate(...mutation: Mutation) {
  const [action, payload] = mutation;
  if (writing || !readyForNotes || round !== currentRound) return false;
  writing = true; refreshId++; $('save').disabled = true;
  try {
    if (shared || legacyServer) {
      if (shared) await postChange({page,round,action,...payload});
      else await navigator.locks.request('vk:owner:' + key(), () => writeLegacyChange(...mutation));
      say(msg('notes.savedTo', round));
    } else {
      let rows = readLocal();
      if (action === 'append') rows.push(...payload.notes);
      else rows = rows.filter(n => payload.id ? n.id !== payload.id : !sameNote(n, payload.localNote!));
      localStorage.setItem(key(), JSON.stringify(rows)); if (!legacyServer) showNotes(rows);
      say(msg('notes.local'));
    }
    return true;
  } catch (e) { say(msg('notes.unsaved') + errorMessage(e)); return false; }
  finally { writing = false; await refreshNotes(); roundControls(history); }
}
// Reload the modules and film probe together. Keep the note and its anchors tab-local.
const resumeKey = baseKey + ':switch-language';
selector.onchange = () => {
  const next = selector.value;
  selector.value = language;
  if (writing || $('mix-dot')?.hidden === false || document.querySelector('.edit-box textarea:not([hidden])')) {
    alert(msg('language.unsaved'));
    return;
  }
  const url = new URL(location.href);
  url.searchParams.set('lang', next);
  if (D) url.searchParams.set('t', String(cur));
  if (inspectorApi) url.searchParams.set('panel', inspectorApi.current());
  if (readyForNotes) url.searchParams.set('round', String(round));
  if ($('text').value || draftPinned || rangeIn !== null) {
    try {
      sessionStorage.setItem(resumeKey, JSON.stringify({ url: url.href, text: $('text').value, draft, draftT, draftTo, draftTarget, draftRegion, draftEdit, draftPinned, rangeIn }));
    } catch { alert(msg('language.unsaved')); return; }
  }
  try { localStorage.setItem(preferenceKey, next); } catch {}
  location.replace(url);
};
try {
  const saved = JSON.parse(sessionStorage.getItem(resumeKey) || 'null');
  sessionStorage.removeItem(resumeKey);
  if (saved?.url === location.href) {
    ({ draft, draftT, draftTo, draftTarget, draftRegion, draftEdit, draftPinned, rangeIn } = saved);
    $('text').value = saved.text;
    growNote();
  }
} catch {}
window.setInterval(() => { if (!document.hidden) refreshNotes(); }, 3000);
addEventListener('focus', () => refreshNotes());
addEventListener('storage', e => { if (legacyServer) refreshNotes();
  else if (!shared && readyForNotes && e.key === key()) showNotes(readLocal()); });
function paneHasDelete() { return !!$('notes').querySelector('.x:not([hidden])'); }

// ---------- notes list: follows playback, long notes fold, delete can be undone ----------
let curNote = -2, follow = true;
function renderNotes() {
  const pane = $('notes');
  pane.replaceChildren();
  for (const n of notes) {
    const el = document.createElement('article');
    el.className = 'note';
    el.style.setProperty('--reviewer', reviewerColor(n.role));
    el.innerHTML = `<header><button class="t"></button><span class="role"><i></i><span></span></span><button class="x" aria-label="${htmlText('notes.delete')}">${htmlText('delete')}</button></header><p class="m"></p><button class="more" hidden>${htmlText('more')}</button>`;
    const time = el.querySelector<HTMLElement>('.t')!, remove = el.querySelector<HTMLElement>('.x')!, more = el.querySelector<HTMLElement>('.more')!;
    time.textContent = tc(n.t); time.title = msg('notes.jump'); time.onclick = () => { pause(); follow = true; $('follow-now').hidden = true; seek(n.t); };
    el.querySelector<HTMLElement>('.role span')!.textContent = n.role || msg('notes.me');
    el.querySelector<HTMLElement>('.m')!.textContent = n.text;
    if (n.to) time.textContent = tc(n.t) + '–' + tc(n.to);
    const chips = anchorChips(n);
    if (chips.length) { const row = document.createElement('div'); row.className = 'anchor'; row.append(...chips); el.querySelector<HTMLElement>('.m')!.after(row); }
    if (n.resolution) el.insertBefore(resolutionBox(n.resolution), more);
    remove.hidden = round !== currentRound || (legacyServer && !!n.role) || ((shared || legacyServer) && localOnly.includes(n));
    remove.onclick = () => removeNote(n);
    more.onclick = () => { more.textContent = el.classList.toggle('open') ? msg('less') : msg('more'); };
    pane.append(el);
  }
  const count = $('notes-count'); if (count) count.textContent = notes.length ? String(notes.length) : '';
  measureNotes();
  curNote = -2; markCurrentNote();
}
const RES: Record<string, string> = { done: msg('status.done'), declined: msg('status.declined'), question: msg('status.question') };
function resolutionBox(r: Resolution) {
  const box = document.createElement('div'); box.className = 'res res-' + r.status;
  const b = document.createElement('b'); b.textContent = RES[r.status] || r.status;
  box.append(b, r.reply || (r.status === 'done' ? msg('status.applied') : ''));
  return box;
}
function anchorLabel(clip: Record<string, string | undefined>, field: 'target' | 'shot') {
  const { id, label, kind, ref, role } = clip;
  if (field === 'shot' && !ref) return id;
  const video = field === 'shot' || kind === 'shot';
  if (!video || !ref || !role || role === 'main') return label || id;
  return (role === 'broll' ? msg('track.broll') : role) + ' · ' + (label || id);
}
// Small labels under a note saying what it points at; the picture-region one shows the box again when clicked.
function anchorChips(n: Note) {
  const out = [], c = n.ctx || {}, chip = (text: string, title?: string) => { const e = document.createElement('span'); e.textContent = text; e.title = title || text; return e; };
  if (n.edit) { const e = chip(msg('edit.prefix') + (EDIT_NAMES[n.edit.type] || n.edit.type), msg('edit.hint')); e.style.color = 'var(--accent-l)'; out.push(e); }
  if (c.target) out.push(chip(msg('notes.target') + anchorLabel(c.target, 'target'), [c.target.kind, c.target.ref || c.target.id, c.target.source].filter(Boolean).join(' · ')));
  if (c.shot && !sameAnchor(c.target, 'shot', c.shot)) out.push(chip(msg('notes.shot') + anchorLabel(c.shot, 'shot'), [c.shot.ref, c.shot.source].filter(Boolean).join(' · ')));
  if (c.voice && !sameAnchor(c.target, 'voice', c.voice)) out.push(chip(msg('notes.voice') + c.voice.id, c.voice.text));
  if (n.region) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = msg('notes.region') + (n.region.el?.text ? msg('label.separator') + n.region.el.text.slice(0, 14) : '');
    b.title = [n.region.el?.text, n.region.el?.comp && '<' + n.region.el.comp + '>'].filter(Boolean).join(' ') || msg('notes.showRegion');
    b.onclick = () => { pause(); seek(n.t); picker?.show(n.region ?? null); };
    out.push(b);
  }
  return out;
}
// The round before this one, with what the agent did about each point: click a time to check it in the new picture.
function showPrevious(prev?: {round: number; notes: ReviewNote[]} | null) {
  const box = $('prev-round'), rows = prev?.notes || [];
  box.hidden = !rows.length;
  if (!prev || !rows.length) return;
  const count = (k: string) => rows.filter(n => (n.resolution?.status || 'open') === k).length;
  $('prev-title').textContent = msg('round.previousResults', prev.round);
  $('prev-count').textContent = [[count('done'), msg('status.done')], [count('declined'), msg('status.declined')], [count('question'), msg('status.question')], [count('open'), msg('status.open')]].filter(([n]) => n).map(([n, l]) => n + ' ' + l).join(' · ');
  const key = JSON.stringify(rows); if (box.dataset.key === key) return; box.dataset.key = key;
  $('prev-list').replaceChildren(...rows.slice().sort((a, b) => a.t - b.t).map(n => {
    const row = document.createElement('div'); row.className = 'prev-row'; row.dataset.note = n.id || '';
    const t = document.createElement('button'); t.className = 't'; t.textContent = tc(n.t); t.title = msg('notes.jumpCurrent');
    t.onclick = () => { pause(); seek(n.t); picker?.show(n.region || null); };
    const st = n.resolution?.status || 'open', b = document.createElement('b'); b.className = 'res-' + st; b.textContent = RES[st] || msg('status.open');
    const text = document.createElement('p'); text.textContent = n.text;
    row.append(t, b, text);
    if (n.resolution?.reply) { const reply = document.createElement('div'); reply.className = 'reply'; reply.textContent = n.resolution.reply; row.append(reply); }
    return row;
  }));
  dispatchEvent(new CustomEvent('vk-prev-rendered'));
}
function measureNotes() {
  for (const el of $('notes').children) { const m = el.querySelector<HTMLElement>('.m')!; if (m.clientHeight && !el.classList.contains('open')) el.querySelector<HTMLElement>('.more')!.hidden = m.scrollHeight <= m.clientHeight + 2; }
}
new ResizeObserver(measureNotes).observe($('notes'));
function markCurrentNote() {
  let i = -1;
  for (let k = 0; k < notes.length && notes[k].t <= cur + .04; k++) i = k;
  if (i === curNote) return;
  const pane = $('notes');
  pane.children[curNote]?.classList.remove('cur');
  curNote = i;
  const el = pane.children[i] as HTMLElement | undefined;
  if (!el) return;
  el.classList.add('cur');
  if (follow && playing) {
    const top = el.offsetTop, bottom = top + el.offsetHeight;
    if (top < pane.scrollTop || bottom > pane.scrollTop + pane.clientHeight) { pane.scrollTo({ top: Math.max(0, top - 12), behavior: 'smooth' }); }
  }
}
// Your own scrolling pauses the follow; "回到当前" resumes it.
for (const type of ['wheel', 'touchstart', 'keydown']) $('notes').addEventListener(type, () => { if (playing && follow) { follow = false; $('follow-now').hidden = false; } }, { passive: true });
$('follow-now').onclick = () => {
  follow = true; $('follow-now').hidden = true;
  const el = $('notes').children[curNote] as HTMLElement | undefined; if (el) $('notes').scrollTo({ top: Math.max(0, el.offsetTop - 12), behavior: 'smooth' });
};
let lastDeleted: Note | null = null, toastTimer = 0;
async function removeNote(n: Note) {
  if (!await mutate('delete', {id:n.id, role:n.role, ...(!shared && {localNote:n})})) return;
  lastDeleted = n;
  $('toast-text').textContent = msg('notes.deletedAt', tc(n.t));
  $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => { $('toast').hidden = true; lastDeleted = null; }, 6000);
}
$('undo').onclick = async () => {
  const n = lastDeleted; if (!n) return;
  lastDeleted = null; $('toast').hidden = true; clearTimeout(toastTimer);
  const note: Note = { id: n.id, t: n.t, text: n.text, ...(n.audio && { audio: n.audio }), ...(n.to && { to: n.to }), ...(n.ctx && { ctx: n.ctx }), ...(n.region && { region: n.region }), ...(n.edit && { edit: n.edit }) };
  if (!shared && n.role) note.role = n.role;
  if (await mutate('append', { ...(n.role && { role: n.role }), notes: [note] })) say(msg('notes.restoredAt', tc(n.t)));
};
$('recover').onclick = async () => {
  const pending = localOnly.filter(n => !legacyServer || !n.role);
  for (const role of new Set(pending.map(n => n.role))) {
    if (!await mutate('append', {role, notes:pending.filter(n => n.role === role)})) return;
  }
  {
    const remaining = readLocal().filter(n => !pending.some(saved => sameNote(saved,n)));
    localStorage.setItem(key(), JSON.stringify(remaining)); await refreshNotes();
  }
};

// ---------- writing: a note belongs to the frame on screen when writing started ----------
// Keep film seconds intact through save and seek. Rounding to the displayed time can cross a frame boundary.
function clearAnchor() { draftTo = null; draftTarget = null; draftRegion = null; draftEdit = null; draftPinned = false; rangeIn = null; picker?.show(null); }
const EDIT_NAMES = { text: msg('edit.text'), timing: msg('edit.timing'), gap: msg('edit.gap'), gain: msg('edit.gain') };
function noteAt() {
  const el = $('note-at'), input = $('text');
  if (draftT === null || (document.activeElement !== input && !input.value.trim() && !draftPinned)) { el.textContent = rangeIn !== null ? msg('range.hintEnd', tc(rangeIn)) : msg('notes.hint'); return; }
  const at = document.createElement('span'); at.className = 'at'; at.textContent = msg('notes.at') + tc(draftT) + (draftTo !== null ? '–' + tc(draftTo) : '');
  el.replaceChildren(at);
  const tag = (text: string, title: string | undefined, drop: () => void) => {
    const t = document.createElement('span'); t.className = 'tag'; t.title = title || text;
    const label = document.createElement('span'); label.textContent = text;
    const x = document.createElement('button'); x.type = 'button'; x.textContent = '×'; x.setAttribute('aria-label', msg('notes.remove') + text);
    x.onmousedown = (e) => e.preventDefault(); x.onclick = () => { drop(); draft = null; if (draftTo === null && !draftTarget && !draftRegion && !draftEdit) draftPinned = false; noteAt(); drawTrack(); };
    t.append(label, x); el.append(t);
  };
  if (draftEdit) tag(msg('edit.prefix') + EDIT_NAMES[draftEdit.type], msg('edit.agent'), () => { draftEdit = null; });
  if (draftTarget) tag((draftTarget.kindLabel || msg('clip')) + ' ' + (draftTarget.label || draftTarget.id), draftTarget.source, () => { draftTarget = null; draftTo = null; draftEdit = null; });
  else if (draftTo !== null) tag(msg('range.label'), msg('range.hint'), () => { draftTo = null; });
  if (draftRegion) tag(msg('notes.region') + (draftRegion.el?.text ? msg('label.separator') + draftRegion.el.text.slice(0, 12) : ''), draftRegion.el?.comp, () => { draftRegion = null; picker?.show(null); });
  if (D && !draftPinned && frameAt(draftT, timebase(D)) !== frameAt(cur, timebase(D))) {
    const now = document.createElement('button'); now.type = 'button'; now.id = 'note-at-now'; now.textContent = msg('notes.useNow') + tc(cur);
    now.onmousedown = (e) => e.preventDefault();   // keep the caret in the note
    now.onclick = () => { draftT = cur; draft = null; noteAt(); };
    el.append(now);
  }
}
function growNote() {
  const t = $('text');
  t.style.height = 'auto';
  t.style.height = Math.min(Math.max(48, t.scrollHeight), Math.max(96, $('side').clientHeight * .42)) + 'px';
}
function beginDraft() {
  if (playing) pause();
  if (!draftPinned && (draftT === null || !$('text').value.trim())) draftT = cur;
  noteAt();
}
function backToPicture() { (document.activeElement as HTMLElement | null)?.blur?.(); noteAt(); }
async function addNote() {
  const input = $('text'), text = input.value.trim();
  if (!text) { input.focus(); return; }
  const t = draftT ?? cur;
  if (draft?.text !== text || draft?.t !== t) {
    // what was under the playhead when this was written, so the agent knows which shot and line "here" is
    const ctx = { ...(inspectorApi?.contextAt?.(t) || {}), ...(draftTarget && { target: {
      track: draftTarget.track, kind: draftTarget.kind, id: draftTarget.id, ref: draftTarget.ref,
      role: draftTarget.role, label: draftTarget.label, source: draftTarget.source, idScope: draftTarget.idScope,
    } }) };
    draft = { id: crypto.randomUUID(), t, text, audio: audioSrc || undefined, ...(draftTo !== null && draftTo > t && { to: draftTo }),
      ...(Object.keys(ctx).length && { ctx }), ...(draftRegion && { region: draftRegion }), ...(draftEdit && { edit: draftEdit }) };
  }
  if (legacyServer) draft.at ??= new Date().toISOString();
  if (await mutate('append', {notes:[draft]})) {
    if (input.value.trim() === text) { input.value = ''; draftT = null; clearAnchor(); growNote(); }
    draft = null;
    backToPicture();
  }
}
$('save').onclick = addNote;
$('text').addEventListener('focus', beginDraft);
$('text').addEventListener('blur', () => window.setTimeout(noteAt));
$('text').addEventListener('input', growNote);
$('text').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.isComposing || e.keyCode === 229) return;   // Enter that commits an IME composition
  if (e.key === 'Escape') { e.preventDefault(); if (!$('text').value.trim()) { draftT = null; clearAnchor(); drawTrack(); } backToPicture(); say($('text').value.trim() ? msg('notes.draft') : ''); return; }
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addNote(); }
});
// A stretch (I / O), a clip chosen on the timeline, or a box on the picture: each pins the note being written to it.
function pinRange(a: number, b: number) { draftT = a; draftTo = b; draftPinned = true; draft = null; rangeIn = null; }
function openComposer() { pause(); inspectorApi?.tab?.('notes'); $('text').focus(); noteAt(); drawTrack(); }
addEventListener('vk-note-target', (e) => {
  const c = e.detail; if (!c || round !== currentRound) return;
  draftEdit = null; draftTarget = c; pinRange(c.start, c.end); openComposer();
});
// A concrete change proposed from the timeline (改文字, 调时间, 停顿, 音量): a note that carries the proposal.
addEventListener('vk-note-edit', (e) => {
  const d = e.detail; if (!d?.edit || round !== currentRound) return;
  draftEdit = d.edit; draftTarget = d.target; draftRegion = null;
  const [a, b] = d.span || [d.target.start, d.target.end];
  pinRange(a, b);
  if (!$('text').value.trim()) { $('text').value = d.text; growNote(); }
  openComposer();
});
function pickRegion() {
  if (!picker || !D || round !== currentRound) return;
  compare?.single();   // the box is one picture while a region is being marked
  pause(); $('pick-region').classList.add('on');
  picker.start((region) => {
    $('pick-region').classList.remove('on');
    if (!region) return;
    if (draftT === null || !draftPinned) draftT = cur;
    draftRegion = region; draftPinned = true; draft = null; picker?.show(region); openComposer();
  });
}
$('pick-region').onmousedown = (e) => e.preventDefault();
$('pick-region').onclick = pickRegion;
$('copy').onclick = async () => {
  const where = ({ ctx, region }: Note) => [
    ctx?.target && msg('notes.targetCopy') + anchorLabel(ctx.target, 'target'),
    ctx?.shot && msg('notes.shot') + anchorLabel(ctx.shot, 'shot'),
    ctx?.voice && msg('notes.voice') + ctx.voice.id,
    region && msg('notes.region') + (region.el?.text ? msg('label.quote', region.el.text) : ''),
  ].filter(Boolean).join(' · ');
  const txt = notes.map((n) => '[R' + round + ' · ' + (n.role || msg('notes.me')) + '] ' + tc(n.t) + (n.to ? '–' + tc(n.to) : '') + '  ' + n.text + (where(n) ? '  ' + msg('label.parens', where(n)) : '')).join('\n');
  try { await navigator.clipboard.writeText(txt); $('copied').textContent = msg('notes.copyDone', notes.length); } catch { $('copied').textContent = txt; }
};
$('play').onclick = () => (playing ? pause() : play());

// ---------- speed ----------
function setRate(value: number) {
  if (!Number.isFinite(value) || value < .25 || value > 4) value = rate;
  if (playing) { film0 = filmTime(); wall0 = performance.now(); }
  rate = Math.round(value * 100) / 100;
  audio.playbackRate = rate;
  $('rate').value = rate.toFixed(2);
  $('rate-pill').textContent = rate.toFixed(2) + '×';
  $('rate-pill').classList.toggle('off', rate !== 1);
  $('rate-pill').title = rate !== 1 ? msg('rate.changed') : msg('rate.title');
  for (const b of $('rate-presets').querySelectorAll('button')) b.classList.toggle('on', Number(b.dataset.rate) === rate);
  try { localStorage.setItem(baseKey + ':rate', String(rate)); } catch {}
}
try { setRate(Number(localStorage.getItem(baseKey + ':rate') || 1)); } catch { setRate(1); }
$('rate').onchange = () => setRate($('rate').valueAsNumber);
$('rate').onkeydown = e => { if (e.key === 'Enter') $('rate').blur(); };
$('rate-up').onclick = () => setRate(rate + .01);
$('rate-down').onclick = () => setRate(rate - .01);
for (const b of $('rate-presets').querySelectorAll('button')) b.onclick = () => { setRate(Number(b.dataset.rate)); closeMenus(); };

// ---------- scrub bar ----------
let drag = false;
const trackSeek = (e: PointerEvent) => { const r = $('track').getBoundingClientRect(); seek((e.clientX - r.left - TRACK_PAD) / (r.width - TRACK_PAD * 2) * total); };
$('track').addEventListener('pointerdown', (e) => { if (!D) return; drag = true; $('track').setPointerCapture(e.pointerId); trackSeek(e); });
$('track').addEventListener('pointermove', (e) => { if (drag) trackSeek(e); });
$('track').addEventListener('pointerup', () => { drag = false; });

// ---------- keyboard ----------
const isReviewShortcut = (e: KeyboardEvent) => !e.metaKey && !e.ctrlKey && !e.altKey && (
  e.code === 'Space' || e.code === 'ArrowRight' || e.code === 'ArrowLeft' ||
  e.key === '[' || e.key === ']' || e.key === 'm' || e.key === 'M' || e.key === 't' || e.key === 'T' || e.key === '?' || e.key === 'r' || e.key === 'R' ||
  e.key === 'i' || e.key === 'I' || e.key === 'o' || e.key === 'O' || e.key === 'b' || e.key === 'B' ||
  (!!compare?.on() && 'nNxXvVlL'.includes(e.key))
);
addEventListener('keydown', (e) => {
  if (!isReviewShortcut(e) || ['TEXTAREA', 'INPUT', 'SELECT'].includes((e.target as Element).tagName)) return;
  if (e.key === '?') { e.preventDefault(); $('shortcuts-toggle').click(); return; }
  if (e.key === 't' || e.key === 'T') { if (!$('timeline-toggle').hidden) { e.preventDefault(); $('timeline-toggle').click(); } return; }
  if (!D) return;
  if ('nNxXvVlL'.includes(e.key)) { e.preventDefault(); if (!e.repeat) compare?.key(e.key.toLowerCase(), e.shiftKey); return; }
  if (e.key === 'r' || e.key === 'R') { e.preventDefault(); if (!e.repeat) dispatchEvent(new CustomEvent('vk-record-toggle')); return; }
  if (e.code === 'Space' && (e.target as Element).closest?.('#mix-editor button')) return;
  const fr = 1 / perSec();
  if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) playing ? pause() : play(); }
  else if (e.code === 'ArrowRight') { e.preventDefault(); pause(); seek(cur + (e.shiftKey ? 1 : fr)); }
  else if (e.code === 'ArrowLeft') { e.preventDefault(); pause(); seek(cur - (e.shiftKey ? 1 : fr)); }
  else if (e.key === ']') { const n = cuts().find((c) => c > cur + 1e-3); if (n !== undefined) { pause(); seek(n); } }
  else if (e.key === '[') { const p = cuts().filter((c) => c < cur - 0.05).pop(); pause(); seek(p ?? 0); }
  else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); if (!e.repeat) { pause(); $('text').focus(); } }
  else if ((e.key === 'i' || e.key === 'I') && !e.repeat && !blind && round === currentRound) { e.preventDefault(); rangeIn = cur; say(msg('range.hintOut', tc(rangeIn))); noteAt(); drawTrack(); }
  else if ((e.key === 'o' || e.key === 'O') && !e.repeat && !blind && round === currentRound) {
    e.preventDefault();   // the key that opens the composer must not be typed into it
    if (rangeIn === null) say(msg('range.pressI'));
    else if (cur <= rangeIn + .02) say(msg('range.invalid', tc(rangeIn)));
    else { draftTarget = null; pinRange(rangeIn, cur); say(''); openComposer(); }
  }
  else if ((e.key === 'b' || e.key === 'B') && !e.repeat && !blind) { e.preventDefault(); pickRegion(); }
});
addEventListener('resize', fit);
new ResizeObserver(fit).observe($('stage'));
frame.onload = () => {
  D = null; busy = false; last = -1; pendingFrame = null; lastTimeText = ''; lastDrawnCur = -1; cachedCutsSrc = null; stopLoop();
  $('loading').hidden = false;
  const wait = () => {
    const d = frame.contentWindow!.__director;
    if (!d || !d.ready) return window.setTimeout(wait, 100);
    // A speed-only link needs the composition's own frame rate before it can request the source clock.
    if (!fps && !outfps && cutSpeed !== 1) {
      outfps = d.fps;
      q.set('fps', String(sourceFpsFor(outfps, cutSpeed)));
      frame.src = (pastTree?.url || P.get('path') || '/') + '?' + q;
      return;
    }
    D = d; total = d.totalFrames / perSec(); $('loading').hidden = true; clearTimeout(slowLoad);
    const filmTitle = frame.contentDocument?.title;
    if (filmTitle && $('project-name').textContent === msg('review')) { $('project-name').textContent = filmTitle; document.title = filmTitle + msg('review.suffix'); }
    // Forward only review shortcuts from the film iframe; leave browser/OS shortcuts (Cmd+R, Cmd+C, etc.) intact.
    frame.contentWindow!.addEventListener('keydown', (e) => {
      if (!isReviewShortcut(e)) return;
      if (!e.repeat || e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
        dispatchEvent(new KeyboardEvent('keydown', { code: e.code, key: e.key, shiftKey: e.shiftKey, repeat: e.repeat }));
      }
      e.stopImmediatePropagation();
      e.preventDefault();
    }, true);
    frame.contentWindow!.addEventListener('pointerdown', () => closeMenus(), true);
    fit(); sizeTrack(); renderNotes(); seek(Number(P.get('t') || 0));
    if (playing) startLoop();
    if (!blind) loadProbe(frame.contentWindow!);
  };
  wait();
};
// Ask the film page for its own shot list, chapters, voice lines and subtitles (read by convention, see vk-review-probe.js).
// A dev server started before the kit had the probe answers with the page itself; the timeline then stays on plain cuts.
async function loadProbe(win: Window) {
  try {
    const r = await vkFetch((pastTree?.url || '/') + '__vk/probe-url', { cache: 'no-store' });
    if (!r.ok || !/json/.test(r.headers.get('content-type') || '')) return;
    const { url } = await r.json();
    if (!url || frame.contentWindow !== win) return;
    win.__vkReviewMessage = msg;
    // Absolute: the browser may reuse this compiled function from another project's page, and a relative URL would resolve there.
    await (win as Window & typeof globalThis).Function('u', 'return import(u)')(new URL(url, win.location.href).href);
  } catch (e) {
    console.warn('review probe', e);
    try { win.__reviewAuto ??= { ok: false, reason: msg('probe.failed') + (errorMessage(e)), problems: [] }; } catch {}
  }
}
if (!blind) refreshNotes(true);
if (!blind) import('./vk-review-inspector.js').then(({ mountInspector }) => mountInspector({
  director: () => D, current: () => cur, total: () => total, fps: perSec,
  details: () => frame.contentWindow?.__reviewDetails,
  error: () => frame.contentWindow?.__reviewError,
  auto: () => frame.contentWindow?.__reviewAuto,
  canNote: () => readyForNotes && round === currentRound,
  seek: (t: number) => { pause(); seek(t); }, fit, tc,
  notes: () => notes, noteColor: reviewerColor,
  dataUrl: P.get('details'), audioSrc, auditionSource, pageQuery: page, frozen: !!pastTree, cutSpeed,
  extraTracks: () => extraTimeline.tracks, extraVersion: () => extraTimeline.version, clipActions: (c) => extraTimeline.actions?.(c) || [],
  range: () => (draftT !== null && draftTo !== null ? { a: draftT, b: draftTo } : rangeIn !== null ? { a: rangeIn, b: Math.max(rangeIn, cur) } : null),
})).then((inspector) => {
  inspectorApi = inspector;
  if (P.get('panel') === 'inspect') inspector.tab('inspect');
  // Pointing at the picture: a box (or one element) the note is about. Older dev servers do not serve the module yet.
  import('./vk-review-pick.js').then(({ mountPicker }) => {
    picker = mountPicker({ box: $('box'), frame, director: () => D });
    $('pick-region').hidden = false;
    for (const type of ['seek', 'tick'] as const) hooks[type].push(() => { if (!draftRegion) picker?.show(null); });
  }).catch(() => {});
  // Compare with the round before: the other version beside this one, change points, checks against the answers.
  if (!blind) import('./vk-review-compare.js').then(({ mountCompare }) => {
    compare = mountCompare({
      $, page, filmQuery: () => q.toString(), frame, hooks, extraTimeline, inspector, tc, say,
      director: () => D, current: () => cur, total: () => total, perSec, playing: () => playing,
      play, pause, seek, fit, drawTrack, columns: (n) => { stageCols = n; fit(); },
      round: () => round, currentRound: () => currentRound, ready: () => readyForNotes, pastTree: () => pastTree,
      speed: cutSpeed, audioSrc, auditionSource, isShortcut: isReviewShortcut,
    });
    window.__vkCompare = compare;   // for the kit's own tests (tests/test-compare-ui.mjs)
  }).catch(e => console.warn('compare unavailable', e));   // a dev server started before the kit had it does not serve the module
  // Voice recording over the film (R): takes are saved into the project for the agent to decide on (vk takes).
  import('./vk-review-record.js').then(({ mountRecorder }) => mountRecorder({
    inspector, hooks, extraTimeline, page, audio, audioSrc, dataUrl: P.get('details'), tc,
    director: () => D, current: () => cur, total: () => total, playing: () => playing, filmTime,
    play, pause, seek, rate: () => rate, setRate, round: () => round,
  })).catch(e => {
    // A dev server started before the kit gained recording does not serve the module yet; stay quiet until R is pressed.
    console.warn('recorder unavailable', e);
    addEventListener('vk-record-toggle', () => { $('warn').textContent = msg('record.restart'); });
  });
}).catch(e => { console.error(e); $('warn').textContent = msg('timeline.failed'); });
