import type { ReviewMedia, ReviewRound, Edit, Region, DraftNote, NoteErrorCode, Resolution, ReviewNote, Director } from '../types/review.js';
import type { Axis, AxisChange, AxisChapter, Hooks, ExtraTimeline, Target, PastTree, Inspector, Picker, Comparison } from '../types/player.js';
import { errorMessage, moments, node, reviewer, settled, shared as severalPeople, shortTime, $ } from './vk-review-dom.js';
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
  // No such route, or a page for an answer: a plain file server. Any other failure may be over in a moment.
  if (!r.ok) throw Object.assign(Error(), { noServer: r.status < 500 });
  const result: RoundState = await r.json().catch(e => { throw Object.assign(Error(), { noServer: e instanceof SyntaxError }); });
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
let unreached = false;   // the project did not answer yet: notes stay in this browser until it does
const initialState = !blind || P.has('round') ? await readRound(P.get('round'), true).catch(e => { unreached = !blind && !e.noServer; return null; }) : null;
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
$('project-cut').textContent = page; $('project-cut').hidden = !page;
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
// Shown while it needs attention. Sound that simply works says nothing.
const audioStatus = (s: string) => { $('audio-status').textContent = $('audio-status').title = s; };   // the title is whole where the row cuts it short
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
  audioStatus(audio.readyState < 3 ? msg('audio.loading') : '');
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
  audio.addEventListener('canplay', () => { if (!audioFailed) audioStatus(''); });
  audio.addEventListener('playing', () => { if (!audioFailed) audioStatus(''); });
  audio.addEventListener('waiting', () => { if (playing) audioStatus(msg('audio.buffering')); });
  audio.addEventListener('error', diagnoseAudio);
  // the mix may be shorter than the film: keep going on the wall clock from where it ended
  audio.addEventListener('ended', () => { if (playing) { film0 = audio.duration; wall0 = performance.now(); audioStatus(''); } });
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
const hooks: Hooks = { tick: [], pause: [], seek: [], frame: [], fit: [] };
let compare: Comparison | null = null, stageCols = 1;   // the compare view (vk-review-compare.js)
const extraTimeline: ExtraTimeline = window.extraTimeline = { tracks: [], version: 0 };   // lanes other modules add to the timeline drawer (the user's takes)
const filmTime = () => !playing ? film0 : needsAudio() ? (audio.readyState >= 1 && !audio.seeking ? audio.currentTime : film0) : film0 + (performance.now() - wall0) / 1000 * rate;

// Where the note being written points: a time, or a stretch (draftTo), a chosen clip, a box on the picture.
type Note = DraftNote & Pick<Partial<ReviewNote>, 'at' | 'resolution' | 'superseded'>;
/** `round`: where new notes go, when that is not the round on screen. `local`: into this browser, whatever the project says. `copies`: see copyOf. */
type Mutation = ['append', { role?: string; notes: Note[]; round?: number; local?: boolean }] | ['delete', { id?: string; role?: string; was: Note }]
  | ['update', { id?: string; note: Note; seen: string; was: Note; copies: Note[] }];
let draftT: number | null = null, draftTo: number | null = null;
let draftTarget: Target | null = null, draftRegion: Region | null = null, draftEdit: Edit | null = null;
let draftPinned = false, rangeIn: number | null = null;
let draftWords = '';                    // the text a proposal came with, to tell whether the reviewer has touched it
let draftRound: number | null = null;   // the round it was started in, when that is not the one on screen
// The clip last clicked on the timeline, while the playhead is still inside it.
let picked: Target | null = null;
let inspectorApi: Inspector | null = null, picker: Picker | null = null;
let axis: Axis | null = null;
let chapters: AxisChapter[] = [], axisCuts: number[] = [];
let changes: AxisChange[] = [], pickChange: (id: string) => void = () => {};
let lastTimeText = '';
let cachedCutsSrc: number[] | null = null, cachedCutsPerSec = 0, cachedCuts: number[] = [];
let pendingFrame: number | null = null, rafId = 0;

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
// The bar is plain elements placed by percentage, so it needs neither a redraw on resize nor the axis module.
const along = (t: number) => (total ? Math.max(0, Math.min(1, t / total)) * 100 : 0) + '%';
function paintTrack() {
  $('track-head').style.left = along(cur);
  const range = markedRange(), el = $('track-range');
  el.hidden = !range;
  if (range) { el.style.left = along(range.a); el.style.width = `max(2px, calc(${along(range.b)} - ${along(range.a)}))`; }
  axis?.setTime(cur);
}
/** The stretch being marked with I / O, or the one the note being written is pinned to. */
const markedRange = () => draftT !== null && draftTo !== null ? { a: draftT, b: draftTo } : rangeIn !== null ? { a: rangeIn, b: Math.max(rangeIn, cur) } : null;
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
  if (nextTime !== lastTimeText) {
    $('time-cur').textContent = tc(cur); $('time-total').textContent = ' / ' + tc(total); lastTimeText = nextTime;
    const track = $('track');
    track.setAttribute('aria-valuemax', total.toFixed(2)); track.setAttribute('aria-valuenow', cur.toFixed(2)); track.setAttribute('aria-valuetext', nextTime);
    markCurrentNote(); paintEdit();
  }
  paintTrack();
  if (picked && !insideClip(picked)) picked = null;
  followComposer();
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
  if (t >= total) { pause(); show(total); return; }
  show(t);
  for (const f of hooks.tick) f(cur);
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
  if (audioSrc && !audioFailed && audio.readyState >= 3) audioStatus('');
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
const MENUS = [['round-chip', 'round-menu'], ['rate-pill', 'rate-menu'], ['mix-toggle', 'mix-pop'], ['more-toggle', 'more-menu'], ['shortcuts-toggle', 'shortcuts']];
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
const key = (id = round) => id ? baseKey + ':round:' + id : baseKey;
const say = (s: string) => { $('copied').textContent = s; };
let doneTimer = 0, doneText = '';
/** Good news leaves by itself, and at the latest when writing starts again: nothing may move under someone typing. */
function done(s: string) { say(s); doneText = s; clearTimeout(doneTimer); doneTimer = window.setTimeout(clearDone, 6000); }
function clearDone() { if (doneText && $('copied').textContent === doneText) say(''); doneText = ''; }
function readLocal(from = key()): Note[] {
  try {
    return JSON.parse(localStorage.getItem(from) || '[]').map((n: Note) => {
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
/** The round on screen ended while a note was being written. The composer stays, and the note goes to the round that is open now. */
let carrying = false;
const canWrite = () => round === currentRound || carrying;
const roundName = (id: number) => id ? msg('round.name', id) : msg('round.legacyNotes');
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
  carrying = past && readyForNotes && !blind && (!composerFree() || document.activeElement === $('text') || !!inspectorApi?.unsent());
  $('text').disabled = !canWrite(); $('save').disabled = writing || !canWrite();
  $('save').textContent = carrying ? msg('notes.saveTo', currentRound) : msg('notes.save');
  $('round-new').disabled = past;
  $('round-banner').hidden = !past;
  if (past) {
    $('round-banner').replaceChildren();
    const head = document.createElement('b'); head.textContent = carrying ? msg('round.started', currentRound) : msg('round.view', roundName(round));
    const back = document.createElement('button'); back.id = 'round-back'; back.textContent = msg('round.back') + roundName(currentRound);
    back.onclick = () => navigateRound(currentRound);
    $('round-banner').append(head, document.createElement('br'), carrying ? msg('round.carry', currentRound) : pastTree ? msg('round.frozen', roundName(round)) : msg('round.noSnapshot', roundName(round)), document.createElement('br'), back);
    $('round-confirm').hidden = true;
  }
  $('composer').hidden = !canWrite();
  $('readonly-note').hidden = canWrite();
  $('unreached').hidden = !unreached;
}
$('round-new').onclick = () => {
  if (!readyForNotes || round !== currentRound) return;
  if (editDirty()) { closeMenus(); editSays(msg('round.finishEdit')); showNote(edit!.el); edit!.input.focus(); return; }
  if (inspectorApi?.unsent()) { closeMenus(); inspectorApi.tab('inspect'); say(msg('round.finishEdit')); return; }
  $('round-confirm-text').textContent = msg('round.confirmText', (currentRound + 1), (currentRound ? roundName(currentRound) : msg('round.legacy')));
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
let writing = false, refreshId = 0, lastSeen = '', refusal = '', unanswered = false;
/** What would change the draft, an edit or a stored note is off until the write under way is over. Typing never is. */
let pressed: Element | null = null;   // a button loses the focus while it is off
function setWriting(on: boolean) {
  writing = on;
  if (on) pressed = document.activeElement;
  for (const el of document.querySelectorAll<HTMLFieldSetElement | HTMLButtonElement>('fieldset, #undo, #recover, #round-new-confirm')) el.disabled = on;
  $('save').disabled = on || !canWrite();
  if (on) return;
  if (document.activeElement === document.body && pressed instanceof HTMLButtonElement && pressed.isConnected) pressed.focus({ preventScroll: true });
  if ($('copied').textContent === msg('notes.busy')) say(doneText);
  if (edit?.el.querySelector('.edit-says')!.textContent === msg('notes.busy')) editSays(edit.clash);
}
/** A row of such buttons. */
function controls(cls: string) { const row = node('fieldset', null, cls); row.disabled = writing; return row; }
/** Keys and the timeline can still ask for it. */
function stillWriting() { if (writing) say(msg('notes.busy')); return writing; }
let history: { id: number; at?: string }[] = [], localOnly: Note[] = [];
const sameNote = (a: Note, b: Note) => a.t === b.t && a.text === b.text && (a.role || '') === (b.role || '') && (a.audio || '') === (b.audio || '');
// Two notes can say the same about different places, so what they say only decides where one has no ID, from before there were any.
const sameRecord = (a: Note, b: Note) => a.id && b.id ? a.id === b.id : sameNote(a, b);
const sameRow = (a: Note, b: Note) => a.id || b.id ? a.id === b.id : a.at === b.at && sameNote(a, b);
// A note keeps its element, its open state and its place in the list by this key. Notes from before IDs existed can repeat.
const noteKeys = new WeakMap<Note, string>();
const plainKey = (n: Note) => n.id ?? JSON.stringify([n.at, n.t, n.role, n.text]);
const noteKey = (n: Note) => noteKeys.get(n) ?? plainKey(n);
function showNotes(rows: Note[]) {
  notes = rows.sort((a,b) => a.t - b.t);
  const used = new Set<string>();
  for (const n of notes) { let k = plainKey(n); while (used.has(k)) k += '+'; used.add(k); noteKeys.set(n, k); }
  renderNotes(); axis?.setNotes(notes);
}
async function readStaticRound(selected: number) {
  const catalog = await fetch('/.video-kit/review-catalog.json', {cache:'no-store', signal:AbortSignal.timeout(8000)});
  if (!catalog.ok || !catalog.headers.get('content-type')?.includes('json')) return [];
  const cut = await cutId();
  const files = (await catalog.json())[cut + '/r' + selected] || [];
  const groups = await Promise.all(files.map(async (name: string) => {
    const res = await fetch('/.video-kit/review-notes/' + name, {cache:'no-store', signal:AbortSignal.timeout(8000)});
    if (!res.ok) throw Error();
    const batch = await res.json();
    return batch.notes.map((n: Note) => ({...n, role:batch.role}));
  }));
  return groups.flat();
}
let gathered = false;
/** Notes that never reached the project and were kept for a round that has ended, or before the round was known, move to the open one. */
async function gatherLocal({ schema, selected, current }: RoundState) {
  if (gathered || schema !== 2 || selected !== current) return;
  gathered = true;
  for (const from of Object.keys(localStorage)) {
    const id = from === baseKey ? 0 : from.startsWith(baseKey + ':round:') ? Number(from.slice(baseKey.length + 7)) : NaN;
    if (!Number.isInteger(id) || id === current || !readLocal(from).some(n => !n.at)) continue;
    const there = id < current ? (await readRound(String(id))).notes ?? [] : [];
    const rows = readLocal(from), unsent = rows.filter(n => !n.at && !there.some(other => sameRecord(n, other)));
    const moved = unsent.map(n => id && id < current ? { ...n, text: msg('notes.fromRound', id) + n.text } : n);
    localStorage.setItem(key(current), JSON.stringify([...readLocal(key(current)), ...moved]));
    localStorage.setItem(from, JSON.stringify(rows.filter(n => n.at)));
  }
}
/** `own`: the read that ends a write. No other may run before it. */
async function refreshNotes(initial = false, own = false) {
  if (!initial && ((!shared && !legacyServer && !unreached) || (writing && !own))) return;
  const request = ++refreshId;
  try {
    const result = initial ? initialState : await readRound(unreached ? P.get('round') : String(round));
    if (!result || !Array.isArray(result.history) || !Array.isArray(result.notes)) throw Error();
    if (result.schema !== 2) {
      const files = await readStaticRound(result.selected);
      result.notes = files.concat(result.notes.filter(n => !files.some(other => sameRecord(n, other))));
    }
    await gatherLocal(result).catch(() => {});
    if (request !== refreshId) return;
    unreached = false;
    if ($('copied').textContent === msg('notes.retry')) say('');
    shared = result.schema === 2; legacyServer = !shared; currentRound = result.current; round = result.selected; history = result.history;
    // Older pages cached shared records as well as browser-only drafts. Only offer
    // unsent drafts (no server creation time) for explicit recovery.
    const rows = result.notes;
    localOnly = readLocal().filter(n => !n.at && !rows.some(other => sameRecord(n, other)));
    showPrevious(result.previous);
    $('recover').hidden = !(shared || legacyServer) || (legacyServer && localOnly.every(n => n.role)) || !localOnly.length || round !== currentRound;
    $('recover').textContent = msg('notes.syncCount', localOnly.length);
    const next = [...rows, ...localOnly].sort((a,b) => a.t - b.t);
    const seen = JSON.stringify([next, round === currentRound, localOnly.length]);
    readyForNotes = true;
    if (initial || seen !== lastSeen) { lastSeen = seen; showNotes(next); }
    settleDelete();
  } catch {
    // What was refused is not being tried again, so that message must not be replaced by one that says so.
    if (!initial) { if (!unreached && !refusal) say(msg('notes.retry')); return; }
    currentRound = Math.max(round, playback?.current ?? 0, Number(localStorage.getItem(baseKey + ':latest') || 0));
    if (!P.has('round')) round = currentRound;
    history = Array.from({length: Math.min(currentRound,1000)}, (_,i) => ({id:i+1}));
    readyForNotes = true; showNotes(readLocal());
  }
  if (initial) restoreDraft();
  roundControls(history);
}
/** The notes as the server stored them. Older servers do not say. */
async function postChange(body: unknown): Promise<Note[] | undefined> {
  // Everything waits for this answer. One that never comes is treated like a lost connection.
  const response = await vkFetch('/__vk/notes', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body), signal:AbortSignal.timeout(15000)});
  const { error, code, notes: stored } = await response.json().catch(() => ({}));
  if (response.ok) return stored;
  throw Object.assign(Error(error || msg('notes.failed')), { status: response.status, code });
}
const conflict = (key: string, code: NoteErrorCode) => Object.assign(Error(msg(key)), { status: 409, code });
const stampOf = (n: Note) => n.edited ?? '';
const words = ({ t, to, text, region, edit }: Note) => JSON.stringify([t, to, text, region, edit]);
const sameWords = (a: Note, b: Note) => words(a) === words(b) && stampOf(a) === stampOf(b);
/** The same note keeps its ID while saving it is tried again, so what an earlier try did store is found and not stored twice. */
function copyOf(copies: Note[], note: Note): Note & { id: string } {
  const plain = (n: Note) => JSON.stringify({ ...n, id: undefined, at: undefined });
  let copy = copies.find(c => plain(c) === plain(note));
  if (!copy) copies.push(copy = { ...note, id: crypto.randomUUID() });
  return copy as Note & { id: string };
}
// Older servers drop the `edited` stamp. The page still says so until it is reloaded.
const editedHere = new Set<string>();
async function sendUpdate({ id, note, seen, was, copies }: Extract<Mutation, ['update', unknown]>[1]) {
  try { return await postChange({page, round, action:'update', id, note, seen}); }
  catch (e) {
    const { status, code } = e as { status?: number; code?: NoteErrorCode };
    if (status !== 409 || code) throw e;
    // A conflict without a code comes from a dev server started before notes could be edited: it does not know the action.
    // Save the new wording as its own note, then drop the old one. This order cannot lose it, and the new ID keeps an answer
    // to the old wording from counting for this one.
    const read = async () => (await readRound(String(round))).notes ?? [];
    const mine = (n: Note) => copies.some(c => c.id === n.id);
    const before = await read(), now = before.find(n => n.id === id), copy = copyOf(copies, note);
    if (now && !sameWords(now, was)) throw conflict('notes.stale', 'stale');
    if (!now && !before.some(mine)) throw conflict('notes.gone', 'gone');
    await postChange({page, round, action:'append', notes:[copy]});
    editedHere.add(copy.id);
    let clash = false;
    try {
      const rows = await read(), old = rows.find(n => n.id === id);
      clash = !!old && !sameWords(old, was);   // another tab wrote in between: take ours back and let the reviewer decide
      if (clash) await postChange({page, round, action:'delete', id: copy.id});
      else for (const n of rows) if (n.id !== copy.id && (n.id === id || mine(n))) await postChange({page, round, action:'delete', id: n.id, seen: stampOf(n)});
    } catch { throw Object.assign(Error(msg('notes.halfSaved')), { stored: true }); }
    if (clash) throw conflict('notes.stale', 'stale');
  }
}
function sendChange(...mutation: Mutation) {
  const [action, payload] = mutation;
  if (action === 'update') return sendUpdate(payload);
  if (action === 'append') return postChange({page, action, round: payload.round ?? round, role: payload.role, notes: payload.notes});
  return postChange({page, round, action, id: payload.id, role: payload.role, seen: stampOf(payload.was)});
}
/** The note as it now reads, in place of the stored one. Anchors it no longer has must not survive from the old row. */
function rewritten({ to: _to, ctx: _ctx, region: _region, edit: _edit, ...row }: Note, note: Note): Note {
  return { ...row, ...note, edited: new Date().toISOString() };
}
function changeRows(rows: Note[], ...mutation: Mutation): Note[] {
  const [action, payload] = mutation;
  if (action === 'append') {
    for (const n of payload.notes) if (!rows.some(old => sameRow(old, n))) rows.push(n);
    return payload.notes;
  }
  const index = rows.findIndex(n => sameRow(n, payload.was));
  if (index < 0) throw conflict('notes.gone', 'gone');
  if (!sameWords(rows[index], payload.was)) throw conflict('notes.stale', 'stale');
  if (action === 'delete') return rows.splice(index, 1);
  rows[index] = rewritten(rows[index], payload.note);
  editedHere.add(plainKey(rows[index]));
  return [rows[index]];
}
// The old server accepts a snapshot of this cut's owner file. Read it inside
// the browser lock so two preview tabs cannot overwrite each other's edits.
// Agent batches are not part of this snapshot.
async function writeLegacyChange(...mutation: Mutation) {
  const [action, payload] = mutation;
  const params = new URLSearchParams({page,round:String(round),schema:'2'});
  const response = await vkFetch('/__vk/notes?' + params,{cache:'no-store'});
  if (!response.ok) throw Error(msg('notes.readFailed'));
  const latest = await response.json();
  if (latest.current !== round) throw Error(msg('notes.changed'));
  if (latest.schema === 2) return sendChange(...mutation);
  if ('role' in payload && payload.role) throw Error(msg('notes.ownerOnly'));
  const rows: Note[] = latest.notes;
  if (action === 'append') for (const n of payload.notes) n.at ??= new Date().toISOString();
  changeRows(rows, ...mutation);
  await postChange({page,round,notes:rows});
  return undefined;
}
/** Not in the project: either there is no server, or this one is still waiting to be synced from this browser. */
const isLocal = (n: Note) => !(shared || legacyServer) || localOnly.some(x => plainKey(x) === plainKey(n));
/** What was stored, where that is known; false when it was not. */
async function mutate(...mutation: Mutation): Promise<{ notes?: Note[] } | false> {
  const payload = mutation[1], into = mutation[0] === 'append' ? mutation[1].round ?? round : round;
  const local = 'was' in payload ? isLocal(payload.was) : payload.local || !(shared || legacyServer);
  const saved = (text: string) => done(mutation[0] === 'delete' ? '' : text);   // a deletion is reported beside its undo button
  if (writing || !readyForNotes || into !== currentRound) return false;
  setWriting(true); refusal = ''; unanswered = false; refreshId++;
  try {
    let stored: Note[] | undefined;
    if (!local) {
      if (shared) stored = await sendChange(...mutation);
      else stored = await navigator.locks.request('vk:owner:' + key(), () => writeLegacyChange(...mutation));
      saved(msg('notes.savedTo', into));
    } else {
      const rows = readLocal(key(into));
      stored = changeRows(rows, ...mutation);
      localStorage.setItem(key(into), JSON.stringify(rows)); if (!shared && !legacyServer) showNotes(rows);
      saved(msg('notes.local'));
    }
    return { notes: stored };
  } catch (e) {
    const { status, stored } = e as { status?: number; stored?: boolean };
    unanswered = !local && !(status && status < 500);
    refusal = (stored ? '' : msg('notes.unsaved')) + errorMessage(e); say(refusal); return false;
  } finally {
    if (shared || legacyServer) await refreshNotes(false, true);
    setWriting(false); roundControls(history);
  }
}
// ---------- a half-written note outlives the page: another round, a reload, another language ----------
const draftKey = baseKey + ':draft';
/** False when the browser would not keep it. A past round has no composer, and leaves alone what the open round put here. */
function stashDraft() {
  if (blind || (readyForNotes && !canWrite())) return true;
  const text = $('text').value;
  try {
    if (text.trim() || draftPinned || rangeIn !== null) sessionStorage.setItem(draftKey, JSON.stringify({ at: round, from: draftRound ?? round, text, draftWords, draftT, draftTo, draftTarget, draftRegion, draftEdit, draftPinned, rangeIn, waiting }));
    else if (readyForNotes) sessionStorage.removeItem(draftKey);
    return true;
  } catch { return false; }
}
function restoreDraft() {
  let saved;
  try { saved = JSON.parse(sessionStorage.getItem(draftKey) || 'null'); } catch {}
  // Written on this round's page, it comes back there even when the round has ended since.
  if (blind || !saved || !composerFree() || (round !== currentRound && saved.at !== round)) return;
  ({ draftWords, draftT, draftTo, draftTarget, draftRegion, draftEdit, draftPinned, rangeIn, waiting = null } = saved);
  draftRound = saved.from === round ? null : saved.from;
  $('text').value = saved.text;
  growNote();
}
addEventListener('pagehide', stashDraft);
// The words of an edit are not kept, so the browser asks first.
addEventListener('beforeunload', e => { if (editDirty()) e.preventDefault(); });
/** Load the page again at the same place with the draft kept. False when an open edit would be lost. */
function reloadHere(params: Record<string, string> = {}) {
  if (writing || $('mix-dot')?.hidden === false || document.querySelector('.edit-box textarea:not([hidden])') || editDirty()) return false;
  const url = new URL(location.href);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  if (D) url.searchParams.set('t', String(cur));
  if (inspectorApi) url.searchParams.set('panel', inspectorApi.current());
  if (readyForNotes) url.searchParams.set('round', String(round));
  if (!stashDraft()) return false;
  if (params.lang) try { localStorage.setItem(preferenceKey, params.lang); } catch {}
  location.replace(url);
  return true;
}
// Switching reloads the modules and the film probe together.
selector.onchange = () => {
  const next = selector.value;
  selector.value = language;
  if (!reloadHere({ lang: next })) alert(msg('language.unsaved'));
};
window.setInterval(() => { if (!document.hidden) refreshNotes(); }, 3000);
addEventListener('focus', () => refreshNotes());
addEventListener('storage', e => { if (legacyServer) refreshNotes();
  else if (!shared && readyForNotes && e.key === key()) showNotes(readLocal()); });

// ---------- notes list: follows playback, long notes fold, own notes are edited in place, delete can be undone ----------
let curKey = '', follow = true;
const hiddenPeople = new Set<string>();       // reviewer keys
let filter: 'all' | 'shared' = 'all';
let groups: Note[][] = [], listed: Note[] = [];   // what the list shows: one group per card
let noteEls = new Map<string, { made: string; el: HTMLElement }>(), cards = new Map<string, HTMLElement>();
const unfolded = new Set<string>();
interface Editing {
  key: string;
  /** What is being rewritten, and what is stored now. They part when the note changes somewhere else after writing began. */
  note: Note; latest: Note;
  t: number | null; noProposal: boolean;
  /** Said until the reviewer saves or cancels: saving replaces someone's change, or writes a deleted note again. */
  clash: string; gone: boolean; saving: boolean;
  copies: Note[]; el: HTMLElement; input: HTMLTextAreaElement;
}
let edit: Editing | null = null;

/** Put `wanted` into `parent` in this order. `keep` is never detached: moving it would take the focus and the IME from it. */
function arrange(parent: Element, wanted: HTMLElement[], keep?: HTMLElement) {
  for (const el of [...parent.children]) if (!wanted.includes(el as HTMLElement)) el.remove();
  if (wanted.every((el, i) => parent.children[i] === el)) return;
  const at = keep?.parentElement === parent ? wanted.indexOf(keep) : -1;
  if (at < 0) { parent.append(...wanted); return; }
  for (const el of wanted.slice(0, at)) parent.insertBefore(el, keep!);
  parent.append(...wanted.slice(at + 1));
}
const elOf = (n: Note) => noteEls.get(noteKey(n))?.el ?? null;
/**
 * What to call each agent, in two parts of which the second is never cut. The family's name does while it is alone;
 * several roles of one family go by their full names, and those mostly differ at the end.
 */
let roleNames = new Map<string, [string, string]>();
function nameRoles() {
  const families = new Map<string, Set<string>>();
  for (const { role } of notes) if (role) { const { key } = reviewer(role); families.set(key, (families.get(key) ?? new Set()).add(role)); }
  roleNames = new Map([...families.values()].flatMap(set => {
    const roles = [...set]; if (roles.length < 2) return [[roles[0], [reviewer(roles[0]).name, '']] as const];
    const letters = roles.map(r => [...r]), same = letters[0].findIndex((c, i) => letters.some(other => other[i] !== c));
    const lead = same < 0 ? letters[0].length : same;
    return roles.map((r, i) => [r, lead && letters[i].length > lead ? [letters[i].slice(0, lead).join(''), letters[i].slice(lead).join('')] : [r, '']] as const);
  }) as [string, [string, string]][]);
}
function renderNotes() {
  const pane = $('notes');
  checkEdit();
  nameRoles();
  const several = new Set(notes.map(n => n.role || '')).size > 1;
  if (!several) filter = 'all';
  const visible = notes.filter(n => !hiddenPeople.has(reviewer(n.role).key));
  const together = several ? moments(visible).filter(severalPeople).length : 0;
  // The note being edited stays, whatever the filter says and even if it was deleted somewhere else.
  const rows = !edit ? visible : visible.filter(n => noteKey(n) !== edit!.key).concat(edit.note).sort((a, b) => a.t - b.t);
  const mine = (group: Note[]) => !!edit && group.includes(edit.note);
  groups = several ? moments(rows).filter(g => filter === 'all' || severalPeople(g) || mine(g)) : rows.map(n => [n]);
  listed = groups.flat();

  const anchor = edit?.el.closest<HTMLElement>('.moment') ?? [...pane.children].find(c => (c as HTMLElement).offsetTop + c.clientHeight > pane.scrollTop) as HTMLElement | undefined;
  const offset = anchor ? anchor.offsetTop - pane.scrollTop : 0;
  const els: typeof noteEls = new Map();
  for (const n of listed) {
    const k = noteKey(n), editing = edit?.key === k, can = actions(n);
    const made = editing ? 'edit' : JSON.stringify([n, can, wasEdited(n), roleNames.get(n.role || '')]), old = noteEls.get(k);
    els.set(k, editing ? { made, el: edit!.el } : old?.made === made ? old : { made, el: noteElement(n, can) });
  }
  noteEls = els;
  const editCard = edit?.el.closest<HTMLElement>('.moment') ?? undefined, next = new Map<string, HTMLElement>();
  for (const group of groups) {
    const k = noteKey(group[0]), cached = cards.get(k);
    const card = (mine(group) && editCard) || (cached && cached !== editCard ? cached : null) || momentCard();
    fillCard(card, group, several);
    next.set(k, card);
  }
  cards = next;
  pane.classList.toggle('many', several);
  arrange(pane, [...cards.values()], editCard);
  measureNotes();   // before the scroll position is put back: a note that folds changes the height above it
  if (anchor?.isConnected) pane.scrollTop = anchor.offsetTop - offset;

  pane.dataset.empty = !notes.length ? msg('notes.empty') : !visible.length ? msg('notes.allHidden') : msg('notes.noneShared');
  const count = $('notes-count'); if (count) count.textContent = notes.length ? String(notes.length) : '';
  $('notes-filter').hidden = !several;
  if (several) showFilter(visible.length, together);
  showCopy();
  paintEdit();
  const before = curKey, last = listed.filter(isPast).at(-1);
  curKey = ''; markCurrentNote(listed.find(n => noteKey(n) === before && last && sameInstant(n, last)));
}
function showFilter(all: number, together: number) {
  const box = $('notes-filter');
  if (!box.firstChild) for (const value of ['all', 'shared'] as const) {
    const b = node('button'); b.type = 'button'; b.dataset.filter = value;
    if (value === 'shared') b.title = msg('notes.sharedHint');
    b.onclick = () => { filter = value; $('notes').scrollTop = 0; renderNotes(); };
    box.append(b);
  }
  for (const b of box.querySelectorAll('button')) {
    b.textContent = b.dataset.filter === 'all' ? msg('notes.all', all) : msg('notes.shared', together);
    b.setAttribute('aria-pressed', String(b.dataset.filter === filter));
  }
}
function momentCard() {
  const card = node('div', null, 'moment'), head = node('div', null, 'moment-head'), time = node('button', null, 'time');
  time.type = 'button'; time.title = msg('notes.jump');
  head.append(time, node('span')); card.append(head, node('div'));
  return card;
}
function fillCard(card: HTMLElement, group: Note[], several: boolean) {
  const [head, body] = card.children, time = head.querySelector('button')!, people = new Set(group.map(n => n.role || '')).size;
  const at = shortTime(group[0].t);
  if (time.textContent !== at) time.textContent = at;
  time.onclick = () => openNote(group[0]);
  head.querySelector('span')!.textContent = people > 1 ? msg('notes.people', people, group.length) : '';
  for (const n of group) {   // the card already says when; a note repeats it only where it says something else
    const own = noteEls.get(noteKey(n))!.el.querySelector<HTMLElement>('.t')!;
    own.hidden = several && own.textContent === at;
  }
  card.classList.toggle('editing', !!edit && group.includes(edit.note));
  card.classList.toggle('group', group.length > 1);
  arrange(body, group.map(n => noteEls.get(noteKey(n))!.el), edit?.el);
}
const timeLabel = (n: Note) => shortTime(n.t) + (n.to ? '–' + shortTime(n.to) : '');
const exactTime = (n: Note) => tc(n.t) + (n.to ? '–' + tc(n.to) : '');
const wasEdited = (n: Note) => !!n.edited || editedHere.has(plainKey(n));
function actions(n: Note) {
  const open = readyForNotes && round === currentRound;
  return { edit: open && !n.role, remove: open && !(legacyServer && n.role) };
}
/** Time, who, and which shot: the same first line whether the note is read or edited. */
function noteHeader(n: Note) {
  const who = reviewer(n.role), header = node('header'), time = node('button', timeLabel(n), 't time'), role = node('span', null, 'role'), mark = node('i', null, who.round ? 'round' : null);
  time.type = 'button'; time.title = exactTime(n) + '\n' + msg('notes.jump'); time.onclick = () => openNote(n);
  const [lead, tail] = roleNames.get(n.role || '') ?? [who.name || msg('axis.you'), ''], name = node('span', null, 'name');
  name.append(node('span', lead)); if (tail) name.append(node('span', tail, 'tail'));
  role.append(mark, name); if (n.role) role.title = n.role;
  const { shot, voice, target } = n.ctx || {}, about = node('span', shot && !sameAnchor(target, 'shot', shot) ? anchorLabel(shot, 'shot') : '', 'about');
  about.title = [shot && msg('notes.shot') + [shot.ref || shot.id, shot.source].filter(Boolean).join(' · '), voice && msg('notes.voice') + [voice.id, voice.text].filter(Boolean).join(' · ')].filter(Boolean).join('\n');
  header.append(time, role, about);
  return header;
}
function noteElement(n: Note, can: { edit: boolean; remove: boolean }) {
  const el = node('article', null, 'note' + (n.role ? ' agent' : '')), k = noteKey(n), header = noteHeader(n);
  el.dataset.note = n.id || ''; el.style.setProperty('--reviewer', reviewer(n.role).color);
  if (wasEdited(n)) header.append(node('span', msg('notes.wasEdited'), 'was'));
  header.append(node('span', null, 'grow'));
  const text = node('p', n.text, 'm'), chips = anchorChips(n), row = node('div', null, 'anchor'), acts = controls('acts');
  if (n.resolution && !n.resolution.reply) header.append(resolutionBox(n.resolution));
  if (can.edit) {
    const b = node('button', msg('notes.edit'), 'edit quiet'); b.type = 'button'; b.setAttribute('aria-label', msg('notes.editLabel')); b.onclick = () => startEdit(n);
    text.ondblclick = () => startEdit(n);
    acts.append(b);
  }
  if (can.remove) {
    const b = node('button', msg('delete'), 'x quiet'); b.type = 'button'; b.setAttribute('aria-label', msg('notes.delete')); b.onclick = () => removeNote(n);
    acts.append(b);
  }
  header.append(acts); row.append(...chips);
  const more = node('button', msg('more'), 'more quiet'); more.type = 'button'; more.hidden = true;
  const fold = (open: boolean) => { el.classList.toggle('open', open); more.textContent = msg(open ? 'less' : 'more'); if (open) { unfolded.add(k); more.hidden = false; } else unfolded.delete(k); };
  more.onclick = () => fold(!el.classList.contains('open'));
  el.append(header, text, more);
  if (chips.length) el.append(row);
  if (n.resolution?.reply) el.append(resolutionBox(n.resolution));
  if (n.superseded) { const box = resolutionBox(n.superseded); box.classList.add('old'); box.title = msg('notes.oldAnswerHint'); box.prepend(msg('notes.oldAnswer')); el.append(box); }
  if (unfolded.has(k)) fold(true);
  return el;
}

// ---------- proposals: a concrete change the note carries, and the words that say it ----------
const EDIT_NAMES = { text: msg('edit.text'), timing: msg('edit.timing'), gap: msg('edit.gap'), gain: msg('edit.gain') };
const signed = (v: number, digits?: number) => (v > 0 ? '+' : '−') + (digits === undefined ? Math.abs(v) : Math.abs(v).toFixed(digits));
function proposalText(e: Edit) {
  const from = e.type === 'text' && [...e.from].length > 14 ? [...e.from].slice(0, 12).join('') + '…' : e.type === 'text' ? e.from : '';
  const what = e.type === 'text' ? msg('label.quote', from) + ' → ' + msg('label.quote', e.to)
    : e.type === 'timing' ? ([['edit.start', e.start], ['edit.end', e.end]] as const).flatMap(([name, v]) => v ? [msg(name) + ' ' + tc(v.from) + ' → ' + tc(v.to)] : []).join(' · ')
    : e.type === 'gap' ? e.after + ' ' + signed(e.delta) + msg('time.unit')
    : (e.track === 'music' ? msg('track.music') : msg('track.vocals')) + ' ' + signed(e.db) + ' dB';
  return msg('edit.prefix') + EDIT_NAMES[e.type] + msg('label.separator') + what;
}
/**
 * The proposal as it should read once `before`, the words it was saved or handed over with, have become `now`. New wording
 * typed into the sentence changes the proposal too. Null when the words no longer say what it does: the agent would get
 * two different instructions.
 */
function keepUp(e: Edit, before: string, now: string): Edit | null {
  if (before === now) return e;
  if (e.type === 'text') for (const catalog of Object.values(catalogs)) {   // the note may have been written in the other language
    const [lead, close] = String(catalog['edit.replace']).split(/\{\d\}/).slice(1), open = lead.at(-1)!;
    if (!before.includes(lead + e.to + close)) continue;
    const [head, rest, again] = now.split(lead);
    // Words put before it may turn it around (不要把…), so only what follows the same beginning is still this proposal.
    if (rest === undefined || again !== undefined || head !== before.split(lead)[0]) return null;
    if (rest.startsWith(e.to + close)) return rest.slice(e.to.length + close.length).includes(open) ? null : e;
    let depth = 1, end = -1;
    for (let i = 0; i < rest.length && end < 0; i++) { if (rest[i] === close) depth--; else if (rest[i] === open) depth++; if (!depth) end = i; }
    const to = rest.slice(0, Math.max(0, end)).trim();
    return to && to !== e.from.trim() && !rest.slice(end + 1).includes(open) ? { ...e, to } : null;
  }
  if (e.type === 'text') return !before.includes(e.to) || now.includes(e.to) ? e : null;
  // What it is about is said in front of its numbers: up to the last of them the words have to stay. Anything may follow.
  const said = e.type === 'timing' ? [e.start, e.end].flatMap(v => v ? [tc(v.to), signed(v.to - v.from, 2)] : [])
    : e.type === 'gap' ? [signed(e.delta, 2)] : [signed(e.db) + ' dB'];
  const end = Math.max(...said.map(s => before.includes(s) ? before.lastIndexOf(s) + s.length : 0));
  return now.startsWith(before.slice(0, end)) && !(end && /^[.\d]*\d/.test(now.slice(end))) ? e : null;
}
const X_ICON = '<svg class="svg car" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
/** Something a note points at or carries, with a button that takes it off. */
function tag(text: string, title: string | undefined, drop: () => void, cls = '') {
  const t = node('span', null, 'tag ' + cls), x = node('button');
  t.title = title || text; x.type = 'button'; x.innerHTML = X_ICON; x.setAttribute('aria-label', msg('notes.remove') + text);
  x.onmousedown = (e) => e.preventDefault(); x.onclick = drop;   // the caret stays in the note
  t.append(node('span', text), x);
  return t;
}
const proposalTag = (e: Edit | null, drop: () => void) => e ? tag(proposalText(e), undefined, drop) : tag(msg('edit.dropped'), msg('edit.droppedHint'), drop, 'off');

// ---------- editing a note in place ----------
const typed = () => edit?.input.value.trim() ?? '';
const editDirty = () => !!edit && (typed() !== edit.note.text.trim() || (edit.t !== null && edit.t !== edit.note.t) || edit.noProposal);
const editSays = (text: string) => { const el = edit?.el.querySelector('.edit-says'); if (el && el.textContent !== text) el.textContent = text; };
/** The proposal the note keeps if it is saved as it stands. */
const editProposal = () => edit?.note.edit && !edit.noProposal ? keepUp(edit.note.edit, edit.note.text.trim(), typed()) : null;
function startEdit(n: Note) {
  if (stillWriting()) return;
  if (edit && noteKey(n) !== edit.key) {
    if (editDirty()) { editSays(msg('notes.finishEdit')); showNote(edit.el); edit.input.focus({ preventScroll: true }); return; }
    edit = null;
  }
  if (edit || !actions(n).edit) return;
  if (playing) pause();
  const el = node('article', null, 'note'), header = noteHeader(n), input = node('textarea', null, 'edit-note');
  el.style.setProperty('--reviewer', reviewer(n.role).color);
  header.querySelector<HTMLElement>('.t')!.onclick = () => { if (edit) goTo({ t: edit.t ?? edit.note.t, region: edit.note.region }); };
  input.value = n.text; input.setAttribute('aria-label', msg('notes.editLabel'));
  input.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.isComposing || e.keyCode === 229) return;   // Enter that commits an IME composition
    // As in the composer, Esc goes back to the picture and keeps what was written. Only 取消 throws it away.
    if (e.key === 'Escape') { e.preventDefault(); if (editDirty() || edit?.gone) backToPicture(); else endEdit(); }
    else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); saveEdit(); }
  });
  input.addEventListener('input', () => { if (edit && round === currentRound) editSays(edit.clash); paintProposal(); });
  const acts = controls('edit-acts'), move = node('button', null, 'edit-move quiet'), cancel = node('button', msg('cancel'), 'ghost edit-cancel'), save = node('button', msg('notes.editSave'), 'edit-save');
  for (const b of [move, cancel, save]) b.type = 'button';
  move.title = msg('notes.moveHint');
  move.onclick = () => { if (!edit) return; edit.t = cur; paintEdit(); edit.input.focus(); };
  cancel.onclick = endEdit; save.onclick = saveEdit;
  acts.append(move, node('span', null, 'grow'), cancel, save);
  const says = node('div', null, 'edit-says'); says.setAttribute('role', 'status');
  el.append(header, input, controls('edit-tags'), says, acts);
  edit = { key: noteKey(n), note: n, latest: n, t: null, noProposal: false, clash: '', gone: false, saving: false, copies: [], el, input };
  renderNotes(); paintProposal();
  input.focus({ preventScroll: true }); input.setSelectionRange(input.value.length, input.value.length);
  showNote(el, 'instant');
}
function endEdit() { edit = null; renderNotes(); backToPicture(); }
/** What only the playhead changes in the open editor. */
function paintEdit() {
  if (!edit || !D) return;
  const { note } = edit, t = edit.t ?? note.t, move = edit.el.querySelector<HTMLButtonElement>('.edit-move')!;
  const label = msg('notes.moveTo', shortTime(cur)); if (move.textContent !== label) move.textContent = label;
  move.disabled = frameAt(t, timebase(D)) === frameAt(cur, timebase(D));
  const time = edit.el.querySelector<HTMLElement>('.t')!, at = timeLabel(editedNote()); if (time.textContent !== at) time.textContent = at;
  if (edit.t !== null) time.hidden = false;
}
function paintProposal() {
  if (!edit) return;
  const box = edit.el.querySelector<HTMLElement>('.edit-tags')!, had = edit.note.edit && !edit.noProposal, now = editProposal(), state = JSON.stringify([had, now]);
  edit.el.querySelector<HTMLElement>('.edit-move')!.hidden = !!now;   // a proposed change carries its own times
  if (box.dataset.state === state) return;
  box.dataset.state = state;
  box.replaceChildren(...(had ? [proposalTag(now, () => { if (edit) { edit.noProposal = true; paintProposal(); edit.input.focus(); } })] : []));
}
/** Someone else may change or delete the note meanwhile. Say so, and leave what is being written alone. */
function checkEdit() {
  if (!edit || edit.saving) return;
  if (round !== currentRound) { editSays(msg('notes.roundOver')); return; }
  const found = notes.find(n => noteKey(n) === edit!.key), before = edit.latest;
  const clash = (text: string) => { edit!.clash = text; editSays(text); };
  if (!found) { if (!edit.gone) { edit.gone = true; clash(msg('notes.goneHere')); } return; }
  if (edit.gone) { edit.gone = false; clash(''); }
  edit.latest = found;
  if (!editDirty() && !edit.clash) {   // nothing of the reviewer's to lose: go on from the new version
    edit.note = found;
    const { selectionStart, selectionEnd } = edit.input;
    if (edit.input.value !== found.text) { edit.input.value = found.text; edit.input.setSelectionRange(selectionStart, selectionEnd); }
    paintProposal();
  } else if (!sameWords(before, found)) {
    clash(words(editedNote()) === words(found) ? '' : msg('notes.changedHere', timeLabel(found), found.text));
  }
}
function editedNote(): Note {
  const { id, t, text, audio, to, ctx, region } = edit!.note, at = edit!.t ?? t, change = editProposal();
  const note: Note = { ...(id && { id }), t: at, text: typed() || text, ...(audio && { audio }), ...(to && { to }), ...(ctx && { ctx }), ...(region && { region }), ...(change && { edit: change }) };
  if (at === t) return note;
  // A stretch keeps its length. What was under the playhead is read again; a chosen clip stays only if it is there too.
  delete note.to; delete note.ctx;
  if (to) { const end = Math.min(total, at + to - t); if (end > at) note.to = end; }
  const here = inspectorApi?.contextAt?.(at) || {}, target = ctx?.target;
  const next = { ...here, ...(target && inspectorApi?.has(target, at) && { target }) };
  if (Object.keys(next).length) note.ctx = next;
  // The box stays, but what was in it belongs to the other picture.
  if (region) { const { x, y, w, h } = region; note.region = { x, y, w, h }; }
  return note;
}
async function saveEdit() {
  if (!edit) return;
  if (writing) { editSays(msg('notes.busy')); return; }
  if (!typed()) { editSays(msg('notes.editEmpty')); edit.input.focus(); return; }
  if (!edit.gone && !edit.clash && !editDirty()) { endEdit(); return; }
  const mine = edit, note = editedNote(), { latest } = mine;
  mine.saving = true;
  const saved = mine.gone ? await mutate('append', { notes: [copyOf(mine.copies, note)] })
    : await mutate('update', { id: latest.id, note, seen: stampOf(latest), was: latest, copies: mine.copies });
  mine.saving = false;
  if (edit !== mine) return;
  if (saved && typed() === note.text) { endEdit(); return; }
  if (saved) {
    // More was typed meanwhile. Go on from what this save stored: the list may already hold someone's change to it.
    const now = saved.notes?.[0] ?? notes.find(n => mine.copies.some(c => c.id === n.id)) ?? notes.find(n => noteKey(n) === mine.key) ?? note;
    Object.assign(mine, { key: noteKey(now), note: now, latest: now, t: null, noProposal: false, clash: '', gone: false, copies: [] });
    editSays('');
  }
  renderNotes(); paintProposal();
  if (!saved && !edit.el.querySelector('.edit-says')!.textContent) editSays(refusal);
}
const RES: Record<string, string> = { done: msg('status.done'), declined: msg('status.declined'), question: msg('status.question') };
function resolutionBox(r: Resolution) {
  const box = node('div', null, 'res res-' + r.status);
  box.append(node('b', RES[r.status] || r.status), ...(r.reply ? [r.reply] : []));
  return box;
}
function anchorLabel(clip: Record<string, string | undefined>, field: 'target' | 'shot') {
  const { id, label, kind, ref, role } = clip;
  if (field === 'shot' && !ref) return id;
  const video = field === 'shot' || kind === 'shot';
  if (!video || !ref || !role || role === 'main') return label || id;
  return (role === 'broll' ? msg('track.broll') : role) + ' · ' + (label || id);
}
// Small labels under a note for what its writer pointed at (what merely played at that moment is in the header's tooltip); the picture-region one shows the box again when clicked.
function anchorChips(n: Note) {
  const out = [], c = n.ctx || {}, chip = (text: string, title?: string) => { const e = document.createElement('span'); e.textContent = text; e.title = title || text; return e; };
  if (n.edit) out.push(chip(msg('edit.prefix') + (EDIT_NAMES[n.edit.type] || n.edit.type), proposalText(n.edit)));
  if (c.target) out.push(chip(msg('notes.target') + anchorLabel(c.target, 'target'), [c.target.kind, c.target.ref || c.target.id, c.target.source].filter(Boolean).join(' · ')));
  if (n.region) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = msg('notes.region') + (n.region.el?.text ? msg('label.separator') + n.region.el.text.slice(0, 14) : '');
    b.title = [n.region.el?.text, n.region.el?.comp && '<' + n.region.el.comp + '>'].filter(Boolean).join(' ') || msg('notes.showRegion');
    b.onclick = () => openNote(n);
    out.push(b);
  }
  return out;
}
// The round before this one, with what the agent did about each point: click a time to check it in the new picture.
function showPrevious(prev?: {round: number; notes: ReviewNote[]} | null) {
  const box = $('prev-round'), rows = prev?.notes || [];
  box.hidden = !rows.length;
  if (!prev || !rows.length) return;
  const roundOf = prev.round, count = (k: string) => rows.filter(n => (n.resolution?.status || 'open') === k).length;
  $('prev-title').textContent = msg('round.previousResults', prev.round);
  $('prev-count').textContent = [[count('done'), msg('status.done')], [count('declined'), msg('status.declined')], [count('question'), msg('status.question')], [count('open'), msg('status.open')]].filter(([n]) => n).map(([n, l]) => n + ' ' + l).join(' · ');
  const key = JSON.stringify(rows); if (box.dataset.key === key) return; box.dataset.key = key;
  $('prev-list').replaceChildren(...rows.slice().sort((a, b) => a.t - b.t).map(n => {
    const row = document.createElement('div'); row.className = 'prev-row'; row.dataset.note = n.id || '';
    const t = document.createElement('button'); t.type = 'button'; t.className = 't time'; t.textContent = shortTime(n.t); t.title = tc(n.t) + '\n' + msg('notes.jumpCurrent');
    t.onclick = () => goTo(n);
    const st = n.resolution?.status || 'open', b = document.createElement('b'); b.className = 'res-' + st; b.textContent = RES[st] || msg('status.open');
    const text = document.createElement('p'); text.textContent = n.text;
    row.append(t, b, text);
    if (n.resolution?.reply) { const reply = document.createElement('div'); reply.className = 'reply'; reply.textContent = n.resolution.reply; row.append(reply); }
    const again = node('button', msg('notes.notFixed'), 'unfixed'); again.type = 'button'; again.title = msg('notes.notFixedHint');
    again.onclick = () => { goTo(n); followUp(msg('notes.notFixedText', roundOf, shortTime(n.t))); };
    row.append(again);
    return row;
  }));
  dispatchEvent(new CustomEvent('vk-prev-rendered'));
}
function measureNotes() {
  for (const el of $('notes').querySelectorAll<HTMLElement>('.note:not(.open)')) {
    const m = el.querySelector<HTMLElement>('.m'); if (m?.clientHeight) el.querySelector<HTMLElement>('.more')!.hidden = m.scrollHeight <= m.clientHeight + 2;
  }
}
new ResizeObserver(measureNotes).observe($('notes'));
const halfFrame = () => D ? .5 / perSec() : .02;
/** Where the playhead stands on this note. One past the end (the film got shorter) is on the last frame. */
const at = (n: Note) => D ? Math.max(0, Math.min(n.t, total - 1 / perSec())) : n.t;
const isPast = (n: Note) => at(n) <= cur + halfFrame();
const sameInstant = (a: Note, b: Note) => Math.abs(at(a) - at(b)) <= halfFrame();
/** `opened` wins over the other notes of the same instant, and keeps doing so until the playhead reaches another one. */
function markCurrentNote(opened?: Note) {
  const past = listed.filter(isPast), last = past.at(-1), marked = past.find(n => noteKey(n) === curKey);
  const now = opened ?? (marked && sameInstant(marked, last!) ? marked : last), k = now ? noteKey(now) : '';
  if (k !== curKey) {
    for (const el of $('notes').querySelectorAll('.cur')) el.classList.remove('cur');
    curKey = k;
    const el = now && elOf(now);
    if (el) {
      el.classList.add('cur'); el.closest('.moment')!.classList.add('cur');
      if (follow && playing && !edit) showNote(el);
    }
  }
  showPosition();
}
let owed = '';   // the note to scroll to once the list is on screen
/** Scroll a note into view, with its whole card when that fits. What can be seen already stays where it is. */
function showNote(el: HTMLElement, behavior: ScrollBehavior = 'smooth') {
  const pane = $('notes'), room = pane.clientHeight, card = el.closest<HTMLElement>('.moment')!;
  if (!room) { owed = el.dataset.note || ''; return; }
  owed = '';
  const whole = card.offsetHeight + 16 <= room, box = (whole ? card : el).getBoundingClientRect();
  const top = box.top - pane.getBoundingClientRect().top - pane.clientTop + pane.scrollTop, bottom = top + box.height;
  const seen = top >= pane.scrollTop && bottom <= pane.scrollTop + room;
  // Also when it is in view, so that a scroll still on its way to an earlier note does not carry it off.
  const to = seen ? pane.scrollTop : whole || top < pane.scrollTop || box.height + 16 > room ? top - 8 : bottom + 8 - room;
  const far = Math.abs(to - pane.scrollTop) > room * 2;   // past dozens of notes the scrolling would only be a blur to wait for
  pane.scrollTo({ top: Math.max(0, to), behavior: seen || far ? 'instant' : behavior });
}
/** Show this note in the list, whatever is hidden or filtered out right now. */
function reveal(n: Note) {
  const wasHidden = hiddenPeople.delete(reviewer(n.role).key);
  if (wasHidden) axis?.setNotes(notes);
  if (wasHidden) renderNotes();
  if (!listed.some(x => noteKey(x) === noteKey(n))) { filter = 'all'; renderNotes(); }
}
/** Make this note the current one. The tab that is open stays open. */
function present(n?: Note) {
  if (!n) return;
  reveal(n); markCurrentNote(n);
  const el = elOf(n); if (el) showNote(el);
}
/** Every way to what a note is about. It is judged by this round's picture, also inside the stretch being looped. */
function goTo({ t, region }: Pick<Note, 't' | 'region'>) {
  pause(); compare?.leaveLoop();
  seek(t); picker?.show(region ?? draftRegion);
}
function openNote(n: Note) {
  follow = true; $('follow-now').hidden = true;
  inspectorApi?.tab('notes');
  goTo(n); present(n);
}
// Previous / next note: walks what the list shows. With 多方都提到 on, that is one stop per moment.
const stops = () => filter === 'shared' ? groups.filter(severalPeople).map(g => g[0]) : listed;
/** From the current note while the playhead is on it, so that several of one instant each get their turn; else by time. */
function neighbour(dir: 1 | -1) {
  const list = stops(), i = list.findIndex(n => noteKey(n) === curKey);
  if (i >= 0 && Math.abs(at(list[i]) - cur) <= halfFrame()) return list[i + dir];
  return dir > 0 ? list.find(n => !isPast(n)) : list.filter(n => at(n) < cur - halfFrame()).at(-1);
}
function showPosition() {
  const list = stops();
  $('note-nav').hidden = !list.length;
  if (!list.length) return;
  const i = list.findIndex(n => noteKey(n) === curKey), text = msg('notes.position', (i < 0 ? list.filter(isPast).length : i + 1) || '–', list.length), el = $('note-pos');
  if (el.textContent !== text) el.textContent = text;
  // aria-disabled: a button that disables itself while focused would swallow the player's shortcuts.
  $('note-prev').setAttribute('aria-disabled', String(!neighbour(-1))); $('note-next').setAttribute('aria-disabled', String(!neighbour(1)));
}
function stepNote(dir: 1 | -1) { const n = neighbour(dir); if (n) openNote(n); }
$('note-prev').onclick = () => stepNote(-1);
$('note-next').onclick = () => stepNote(1);
const showCopy = () => { $('copy').hidden = !notes.length || (!!inspectorApi && inspectorApi.current() !== 'notes'); };
addEventListener('vk-side-tab', () => {
  showCopy();
  const n = owed && notes.find(n => n.id === owed), el = n && elOf(n); if (el) showNote(el, 'instant');
});
// Your own scrolling pauses the follow; "回到当前" resumes it.
for (const type of ['wheel', 'touchstart', 'keydown']) $('notes').addEventListener(type, () => { if (playing && follow) { follow = false; $('follow-now').hidden = false; } }, { passive: true });
$('follow-now').onclick = () => {
  follow = true; $('follow-now').hidden = true;
  const el = noteEls.get(curKey)?.el; if (el) showNote(el);
};
/** `local`: it was only in this browser, and that is where undo puts it back. */
interface Deleted { note: Note; local: boolean }
let lastDeleted: Deleted | null = null, doubted: Deleted | null = null, toastTimer = 0;
function offerUndo(gone: Deleted) {
  lastDeleted = gone;
  $('toast-text').textContent = msg('notes.deletedAt', shortTime(gone.note.t)); $('toast').hidden = false;
  const expire = () => {
    if (writing) toastTimer = window.setTimeout(expire, 3000);   // the button was off, so that time does not count
    else { $('toast').hidden = true; lastDeleted = null; }
  };
  clearTimeout(toastTimer); toastTimer = window.setTimeout(expire, 6000);
}
async function removeNote(n: Note) {
  const one = { note: n, local: isLocal(n) };
  if (await mutate('delete', {id:n.id, role:n.role, was:n})) { offerUndo(one); return; }
  // No answer: it may have been deleted all the same. The list shows that, now or once the project can be read again.
  if (unanswered) { doubted = one; if (isGone(n)) settleDelete(); }
}
const isGone = (n: Note) => !notes.some(x => noteKey(x) === noteKey(n));
function settleDelete() {
  if (!doubted) return;
  if (isGone(doubted.note)) { offerUndo(doubted); if ($('copied').textContent === refusal) say(''); }
  doubted = null;
}
$('undo').onclick = async () => {
  const deleted = lastDeleted; if (!deleted) return;
  clearTimeout(toastTimer);
  const { note: n, local } = deleted;
  const note: Note = { id: n.id, t: n.t, text: n.text, ...(n.audio && { audio: n.audio }), ...(n.to && { to: n.to }), ...(n.ctx && { ctx: n.ctx }), ...(n.region && { region: n.region }), ...(n.edit && { edit: n.edit }), ...(n.edited && { edited: n.edited }) };
  if ((local || !shared) && n.role) note.role = n.role;
  const into = currentRound;   // its own round may have ended since
  const restored = await mutate('append', { ...(n.role && { role: n.role }), notes: [note], local, ...(into !== round && { round: into }) });
  if (lastDeleted !== deleted) return;
  // This is the only copy left: the button stays until it is stored, however long the server is away.
  if (!restored) { $('toast-text').textContent = msg('notes.undoRetry'); return; }
  lastDeleted = null; $('toast').hidden = true;
  done(into === round ? msg('notes.restoredAt', shortTime(n.t)) : msg('notes.restoredTo', round, into));
  present(notes.find(x => x.id === n.id));
};
$('recover').onclick = async () => {
  const offered = localOnly.filter(n => !legacyServer || !n.role);
  for (const role of new Set(offered.map(n => n.role))) {
    // Another tab may have changed one since it was offered, or change it while it is being sent. The words stored here win.
    const sent = readLocal().filter(n => !n.at && n.role === role && offered.some(o => sameRecord(o, n)));
    if (sent.length && !await mutate('append', { role, notes: sent })) return;
    localStorage.setItem(key(), JSON.stringify(readLocal().flatMap(n => {
      const was = sent.find(o => sameRecord(o, n));
      return !was ? [n] : sameWords(was, n) ? [] : [{ ...n, id: crypto.randomUUID() }];   // its ID now belongs to what was sent
    })));
  }
  await refreshNotes();
};

// ---------- writing: a note belongs to the frame on screen when writing started ----------
// Keep film seconds intact through save and seek. Rounding to the displayed time can cross a frame boundary.
function clearAnchor() { draftTo = null; draftTarget = null; draftRegion = null; draftEdit = null; draftPinned = false; rangeIn = null; draftRound = null; picker?.show(null); }
/** Nothing written or pinned yet: the note would be about whatever is on screen. */
const composerFree = () => !$('text').value.trim() && !draftPinned;
const insideClip = (c: Target) => { const edge = halfFrame(); return cur >= c.start - edge && cur < c.end - edge; };
let composerTime = '';
/** The time chip runs with the playhead until something is written, and so does the clip it was offered with. */
function followComposer() {
  if (blind || !canWrite()) return;
  const offered = composerFree() ? picked : draftTarget;
  if (composerFree() && rangeIn === null && offered === draftTarget) {
    const at = $('note-at').querySelector('.at'), now = tc(cur);
    if (!at) { noteAt(); return; }
    if (draftT !== null) draftT = cur;
    if (at.textContent !== now) at.textContent = now;
  } else noteAt();
}
function noteAt() {
  if (blind || !canWrite()) return;
  const el = $('note-at'), free = composerFree();
  if (free) { draftTarget = picked; draftRound = null; draftT = document.activeElement === $('text') ? cur : null; }
  const t = draftT ?? cur, moved = !!D && !free && !draftPinned && frameAt(t, timebase(D)) !== frameAt(cur, timebase(D));
  const proposal = draftEdit && keepUp(draftEdit, draftWords, $('text').value.trim());
  const state = JSON.stringify([free, free ? 0 : t, draftTo, draftTarget?.ref, draftTarget?.label, draftRegion, !!draftEdit, proposal, rangeIn, moved && tc(cur)]);
  const label = tc(t) + (draftTo !== null ? '–' + tc(draftTo) : '');
  if (state === composerTime) { const at = el.querySelector('.at'); if (at && at.textContent !== label) at.textContent = label; return; }
  composerTime = state;
  const at = node('span', label, 'at');
  el.replaceChildren(at);
  if (rangeIn !== null) el.append(node('span', msg('range.hintEnd', tc(rangeIn)), 'hint'));
  const drop = (off: () => void) => () => { off(); if (draftTo === null && !draftTarget && !draftRegion && !draftEdit) draftPinned = false; noteAt(); paintTrack(); };
  if (draftEdit) el.append(proposalTag(proposal, drop(() => { draftEdit = null; })));
  if (draftTarget) el.append(tag((draftTarget.kindLabel || msg('clip')) + msg('label.separator') + (draftTarget.label || draftTarget.id), draftTarget.source, drop(() => { draftTarget = picked = null; draftTo = null; draftEdit = null; }), draftTarget.kind === 'voice' ? 'voice' : ''));
  else if (draftTo !== null) el.append(tag(msg('range.label'), msg('range.hint'), drop(() => { draftTo = null; })));
  if (draftRegion) el.append(tag(msg('notes.region') + (draftRegion.el?.text ? msg('label.separator') + draftRegion.el.text.slice(0, 12) : ''), draftRegion.el?.comp, drop(() => { draftRegion = null; picker?.show(null); })));
  if (moved) {
    const now = node('button', msg('notes.useNow') + tc(cur)); now.type = 'button'; now.id = 'note-at-now';
    now.onmousedown = (e) => e.preventDefault();   // keep the caret in the note
    now.onclick = () => { draftT = cur; draftTarget = picked; draftRound = null; noteAt(); };
    el.append(now);
  }
}
function growNote() {
  const t = $('text');
  t.style.height = 'auto';
  t.style.height = Math.min(Math.max(88, t.scrollHeight + 2), Math.max(96, $('side').clientHeight * .42)) + 'px';
}
function beginDraft() {
  clearDone();
  if (playing) pause();
  if (composerFree()) draftT = cur;
  noteAt();
}
function backToPicture() { (document.activeElement as HTMLElement | null)?.blur?.(); noteAt(); }
let attempts: Note[] = [], attemptsFor = 0;
let sending: string | null = null;   // what is being saved, while the box still begins with it untouched
async function addNote() {
  const input = $('text'), text = input.value.trim();
  if (!text) { input.focus(); return false; }
  if (stillWriting()) return false;
  const t = draftT ?? cur, into = carrying ? currentRound : round, offered = picked;
  let target = draftTarget, change = draftEdit && keepUp(draftEdit, draftWords, text);
  // Begun in an earlier round: the film may have lost the clip since, and the proposal with it.
  if (target && (draftRound ?? round) !== into && inspectorApi?.has(target) === false) { target = null; change = null; }
  // what was under the playhead when this was written, so the agent knows which shot and line "here" is
  const ctx = { ...(inspectorApi?.contextAt?.(t) || {}), ...(target && { target: {
    track: target.track, kind: target.kind, id: target.id, ref: target.ref,
    role: target.role, label: target.label, source: target.source, idScope: target.idScope,
  } }) };
  if (attemptsFor !== into) { attempts = []; attemptsFor = into; }   // an ID belongs to the round it was sent to
  const note = copyOf(attempts, { t, text, ...(audioSrc && { audio: audioSrc }), ...(draftTo !== null && draftTo > t && { to: draftTo }),
    ...(Object.keys(ctx).length && { ctx }), ...(draftRegion && { region: draftRegion }), ...(change && { edit: change }) });
  sending = text;
  const saved = await mutate('append', { notes: [note], ...(into !== round && { round: into }) });
  // What was typed meanwhile is not in the project yet. Behind the saved words it stays alone; written anew, all of it does.
  const cleared = sending !== null || !input.value.trim(), more = cleared ? input.value.trimStart().slice(text.length).trimStart() : '';
  sending = null;
  if (!saved) return false;
  attempts = [];
  if (cleared) {
    input.value = more; growNote(); clearAnchor(); paintTrack();
    draftT = more ? t : null;
    if (picked === offered) picked = null;
    noteAt();
  }
  stashDraft(); present(notes.find(n => n.id === note.id));
  if (cleared && !more) backToPicture();
  if (carrying) roundControls(history);
  if (cleared && !more) { const next = waiting; waiting = null; if (next) takeUp(next); } else if (waiting) say(msg('notes.nextWaits'));
  return true;
}
$('save').onclick = addNote;
$('text').addEventListener('focus', beginDraft);
$('text').addEventListener('blur', () => window.setTimeout(noteAt));
$('text').addEventListener('beforeinput', () => {   // all of it replaced at once, maybe by words that begin the same
  const { selectionStart, selectionEnd, value } = $('text');
  if (sending !== null && !value.slice(0, selectionStart).trim() && selectionEnd >= value.indexOf(sending) + sending.length) sending = null;
});
$('text').addEventListener('input', () => {
  if (sending !== null && !$('text').value.trimStart().startsWith(sending)) sending = null;
  growNote(); noteAt();
});
$('text').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.isComposing || e.keyCode === 229) return;   // Enter that commits an IME composition
  if (e.key === 'Escape') { e.preventDefault(); if (!$('text').value.trim()) { draftT = null; clearAnchor(); paintTrack(); } backToPicture(); say($('text').value.trim() ? msg('notes.draft') : ''); return; }
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); addNote(); }
});
// A stretch (I / O), a clip chosen on the timeline, or a box on the picture: each pins the note being written to it.
function pinRange(a: number, b: number) {
  if (draftRegion && a !== draftT) { const { x, y, w, h } = draftRegion; draftRegion = { x, y, w, h }; }   // what was in the box is of the other picture
  draftT = a; draftTo = b; draftPinned = true; rangeIn = null; draftRound = null;
}
/** Mark another stretch for the note being written. A proposal was for the old one, and so were the words it came with. */
function markRange(a: number, b: number) {
  if (draftEdit && $('text').value.trim() === draftWords) { $('text').value = ''; growNote(); }
  draftEdit = null; draftTarget = null;
  pinRange(a, b); openComposer();
}
function openComposer() { pause(); $('text').focus(); noteAt(); paintTrack(); }
/** Start a note with these words. A note already being written is never overwritten. */
function followUp(text: string) {
  const input = $('text');
  if (input.value.trim() && !input.value.startsWith(text)) { input.focus(); say(msg('notes.finishDraft')); return; }
  if (!input.value.trim()) { clearAnchor(); picked = null; draftT = cur; input.value = text; growNote(); say(''); }
  input.focus(); input.setSelectionRange(input.value.length, input.value.length); noteAt();
}
// A clip clicked on the timeline is only offered: the tag comes with no end time, goes away with one click, and leaves by
// itself when the playhead does. A note already being written keeps pointing where it pointed.
addEventListener('vk-clip-picked', (e) => { if (!canWrite()) return; picked = e.detail; noteAt(); });
interface Suggestion { target: Target; span: [number, number]; edit?: Edit; text?: string }
let waiting: Suggestion | null = null;
function takeUp({ target, span: [a, b], edit, text = '' }: Suggestion) {
  draftEdit = edit ?? null; draftTarget = target;
  if (edit) { draftRegion = null; picker?.show(null); $('text').value = text; draftWords = text.trim(); growNote(); }
  pinRange(a, b); openComposer();
}
/**
 * Clear the composer for `next`. A proposal nobody touched was meant as it is, so it is saved first. Anything the reviewer
 * wrote stays, and the newcomer has to wait: false.
 */
function makeRoom(next: Suggestion) {
  if (waiting || !draftEdit || $('text').value.trim() !== draftWords) { say(msg('notes.finishDraft')); return false; }
  waiting = next;
  addNote().then(ok => { if (!ok) say([refusal, msg('notes.nextWaits')].filter(Boolean).join('\n')); });
  return true;
}
addEventListener('vk-note-target', (e) => {
  const c = e.detail; if (!c || !canWrite() || stillWriting()) return;
  const next: Suggestion = { target: c, span: [c.start, c.end] };
  if (draftEdit) makeRoom(next); else takeUp(next);
});
// A concrete change proposed from the timeline (改文字, 调时间, 停顿, 音量): a note that carries the proposal.
// preventDefault turns it down, and the timeline keeps what was typed there.
addEventListener('vk-note-edit', (e) => {
  const d = e.detail; if (!d?.edit) return;
  if (!canWrite() || stillWriting()) { e.preventDefault(); return; }
  const [a, b] = d.span || [d.target.start, d.target.end];
  const next: Suggestion = { target: d.target, span: [a, b], edit: d.edit, text: d.text };
  const text = $('text').value.trim();
  // The same change with another value corrects the first try. Two notes would contradict each other.
  const again = draftEdit && text === draftWords && proposalKey(draftEdit, draftT, draftTo) === proposalKey(d.edit, a, b);
  if (!text || again) takeUp(next); else if (!makeRoom(next)) e.preventDefault();
});
/** What a proposal changes, whatever it changes it to. */
function proposalKey(e: Edit, a: number | null, b: number | null) {
  return JSON.stringify(e.type === 'gap' ? [e.type, e.after] : e.type === 'gain' ? [e.type, e.track, a, b] : [e.type, e.track, e.id, ...(e.type === 'timing' ? [!!e.start, !!e.end] : [])]);
}
function pickRegion() {
  if (!picker || !D || !canWrite() || stillWriting()) return;
  compare?.single();   // the box is one picture while a region is being marked
  pause(); $('pick-region').classList.add('on');
  picker.start((region) => {
    $('pick-region').classList.remove('on');
    if (!region || stillWriting()) return;
    if (draftT === null || !draftPinned) draftT = cur;
    draftRegion = region; draftPinned = true; picker?.show(region); openComposer();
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
  const txt = notes.map((n) => '[R' + round + ' · ' + (n.role || msg('notes.me')) + '] ' + exactTime(n) + '  ' + n.text + (where(n) ? '  ' + msg('label.parens', where(n)) : '')).join('\n');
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
  $('rate-text').textContent = rate + '×';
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
// Anywhere on the axis that is not a mark or a name works like the bar itself.
let drag = false;
const trackSeek = (e: PointerEvent) => { const r = $('track').getBoundingClientRect(); seek((e.clientX - r.left) / r.width * total); };
$('axis').addEventListener('pointerdown', (e) => {
  if (!D || e.button !== 0 || (e.target as Element).closest('button, #axis-off') || e.clientX < $('track').getBoundingClientRect().left - 8) return;
  drag = true; $('axis').setPointerCapture(e.pointerId); trackSeek(e);
});
$('axis').addEventListener('pointermove', (e) => { if (drag) trackSeek(e); });
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) $('axis').addEventListener(type, () => { drag = false; });
$('track').addEventListener('keydown', (e) => {   // the arrows are the player's own shortcuts
  if (!D || (e.key !== 'Home' && e.key !== 'End')) return;
  e.preventDefault(); pause(); seek(e.key === 'Home' ? 0 : total);
});

// ---------- keyboard ----------
const isReviewShortcut = (e: KeyboardEvent) => !e.metaKey && !e.ctrlKey && !e.altKey && (
  e.code === 'Space' || e.code === 'ArrowRight' || e.code === 'ArrowLeft' ||
  e.key === '[' || e.key === ']' || e.key === ',' || e.key === '.' || e.key === 'm' || e.key === 'M' || e.key === 't' || e.key === 'T' || e.key === '?' || e.key === 'r' || e.key === 'R' ||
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
  else if (e.key === ',' || e.key === '.') { e.preventDefault(); stepNote(e.key === '.' ? 1 : -1); }
  else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); if (!e.repeat) { pause(); $('text').focus(); } }
  else if ((e.key === 'i' || e.key === 'I') && !e.repeat && !blind && canWrite()) { e.preventDefault(); if (stillWriting()) return; rangeIn = cur; say(''); noteAt(); paintTrack(); }
  else if ((e.key === 'o' || e.key === 'O') && !e.repeat && !blind && canWrite()) {
    e.preventDefault();   // the key that opens the composer must not be typed into it
    if (stillWriting()) return;
    if (rangeIn === null) say(msg('range.pressI'));
    else if (cur <= rangeIn + .02) say(msg('range.invalid', tc(rangeIn)));
    else { say(''); markRange(rangeIn, cur); }
  }
  else if ((e.key === 'b' || e.key === 'B') && !e.repeat && !blind) { e.preventDefault(); pickRegion(); }
});
addEventListener('resize', fit);
new ResizeObserver(fit).observe($('stage'));
frame.onload = () => {
  D = null; busy = false; last = -1; pendingFrame = null; lastTimeText = ''; cachedCutsSrc = null; stopLoop();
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
    fit(); seek(Number(P.get('t') || 0));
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
/** In place of the axis: a dot per note and a line per change, on the bar itself. */
function plainMarks(): Axis {
  const layer = node('div'); layer.id = 'track-marks'; $('track').append(layer);
  let rows: Parameters<Axis['setNotes']>[0] = [], stretches: AxisChange[] = [], pick: (id: string) => void = () => {}, drawn = 0;
  const mark = (cls: string, t: number, title: string, go: () => void) => {
    const b = node('button', null, cls); b.type = 'button'; b.tabIndex = -1; b.title = title; b.setAttribute('aria-label', title); b.style.left = along(t);
    b.onclick = e => { if (e.detail) b.blur(); go(); };
    return b;
  };
  const draw = () => {
    drawn = total;
    layer.replaceChildren(...(!total ? [] : [
      ...stretches.map(c => { const b = mark('change', c.start, shortTime(c.start) + ' ' + c.title, () => pick(c.id)); b.style.width = `max(6px, calc(${along(c.end)} - ${along(c.start)}))`; return b; }),
      ...[...rows].sort((a, b) => Number(!a.role) - Number(!b.role)).map(n => {   // the reviewer's own end up on top
        const who = reviewer(n.role), b = mark('dot' + (who.round ? ' round' : '') + (settled(n) ? ' settled' : ''), n.t, timeLabel(n) + ' ' + (n.role || msg('axis.you')) + msg('label.separator') + n.text, () => openNote(n));
        b.style.setProperty('--who', who.color);
        return b;
      })]));
  };
  return {
    setNotes(next) { rows = next; draw(); }, setChanges(next, choose) { stretches = next; pick = choose; draw(); },
    setTime() { if (total !== drawn) draw(); }, setTimeline() {},
  };
}
// The axis draws reviewers, chapters and changes around the bar. A blind viewer must not see any of it.
if (!blind) import('./vk-review-axis.js').then(({ mountAxis }) => {
  axis = mountAxis({ tc: shortTime, total: () => total, hidden: () => hiddenPeople, openNote,
    toggle: (key) => { if (!hiddenPeople.delete(key)) hiddenPeople.add(key); renderNotes(); axis?.setNotes(notes); } });
  axis.setNotes(notes); axis.setTimeline(chapters, axisCuts); axis.setChanges(changes, pickChange); axis.setTime(cur);
}).catch(e => {
  // A dev server started before the axis existed does not serve the module. The marks it is used for most stay on the bar.
  console.warn('axis unavailable', e);
  const hint = node('div', msg('axis.restart')); hint.id = 'axis-off'; $('axis').classList.add('off'); $('axis').prepend(hint);
  axis = plainMarks(); axis.setNotes(notes); axis.setChanges(changes, pickChange);
});
if (!blind) refreshNotes(true);
// A newer CoSight. An older server does not serve the module or the route, and then there is nothing to offer.
if (!blind) import('./vk-review-update.js').then(({ mountUpdate }) => mountUpdate({ before: $('add'), row: $('version'), menu: $('more-toggle'),
  occupied: () => playing || !!document.activeElement?.matches('textarea, input'), reload: () => reloadHere() })).catch(() => {});
if (!blind) import('./vk-review-inspector.js').then(({ mountInspector }) => mountInspector({
  director: () => D, current: () => cur, total: () => total, fps: perSec,
  details: () => frame.contentWindow?.__reviewDetails,
  error: () => frame.contentWindow?.__reviewError,
  auto: () => frame.contentWindow?.__reviewAuto,
  canNote: () => readyForNotes && canWrite(),
  seek: (t: number) => { pause(); seek(t); }, fit, tc,
  notes: () => notes.filter(n => !hiddenPeople.has(reviewer(n.role).key)), noteColor: (role) => reviewer(role).color,
  dataUrl: P.get('details'), audioSrc, auditionSource, pageQuery: page, frozen: !!pastTree, cutSpeed,
  extraTracks: () => extraTimeline.tracks, extraVersion: () => extraTimeline.version, clipActions: (c) => extraTimeline.actions?.(c) || [],
  range: markedRange, playing: () => playing,
  onTimeline: (info) => { chapters = info.chapters; axisCuts = info.cuts; axis?.setTimeline(chapters, axisCuts); },
})).then((inspector) => {
  inspectorApi = inspector;
  $('side-tabs').append($('copy')); showCopy();
  $('notes-count').textContent = notes.length ? String(notes.length) : '';
  if (P.get('panel') === 'inspect') inspector.tab('inspect');
  // Pointing at the picture: a box (or one element) the note is about. Older dev servers do not serve the module yet.
  import('./vk-review-pick.js').then(({ mountPicker }) => {
    picker = mountPicker({ box: $('box'), frame, director: () => D });
    $('pick-region').hidden = false;
    if (draftRegion) picker.show(draftRegion);   // a note brought back from another page
    for (const type of ['seek', 'tick'] as const) hooks[type].push(() => { if (!draftRegion) picker?.show(null); });
  }).catch(() => {});
  // Compare with the round before: the other version beside this one, change points, checks against the answers.
  if (!blind) import('./vk-review-compare.js').then(({ mountCompare }) => {
    compare = mountCompare({
      $, page, filmQuery: () => q.toString(), frame, hooks, extraTimeline, inspector, tc, say,
      director: () => D, current: () => cur, total: () => total, perSec, playing: () => playing,
      play, pause, seek, fit, columns: (n) => { stageCols = n; fit(); },
      round: () => round, currentRound: () => currentRound, ready: () => readyForNotes, pastTree: () => pastTree,
      speed: cutSpeed, audioSrc, auditionSource, isShortcut: isReviewShortcut,
      showChanges: (rows, pick) => { changes = rows; pickChange = pick; axis?.setChanges(rows, pick); },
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
}).catch(e => { console.error(e); $('warn').textContent = msg('timeline.failed'); axisCuts = cuts(); axis?.setTimeline([], axisCuts); });
