import type { Caption, Take, ReviewData } from '../types/review.js';
import type { RecorderApi, ScriptSection } from '../types/player.js';
import { errorMessage, $, node, shortTime } from './vk-review-dom.js';
import { msg, htmlText } from './vk-review-i18n.mjs';
/**
 * The 口播 tab: the narration of the film, line by line under its chapters, and the user's own recordings of it.
 *
 * - The list follows playback and stops following while the user scrolls it. A click goes to a line and selects its clip.
 * - ● 录音 swaps the list for the recorder: microphone, muting and the prompter. R starts at once from anywhere: it
 *   counts down 3 s, then records the microphone while the film plays at 1×.
 *   The film's own track can be muted so you only hear yourself; the picture keeps rendering as usual.
 * - Capture is lossless PCM from an AudioWorklet. Alignment to the film is measured, not assumed: every frame pairs the
 *   audio context clock and the film clock with performance.now(), and the take is trimmed so sample 0 sits at `start`.
 * - Stopping (R, space, a jump, the film's end) saves the take into the project (.video-kit/voice-takes, via the Vite
 *   plugin). The page marks takes 新录 / 留用 / 删除; whether one goes into the film is the agent's decision (vk takes).
 * - The prompter shows the screen's current line highlighted and the next lines, from the captions of this cut.
 * - 我的录音 plays your saved takes in place over the film; the takes also appear as a lane in the timeline drawer.
 */
const CSS = `
#rec-btn { display: inline-flex; align-items: center; gap: 6px; }
#rec-btn i { width: 8px; height: 8px; border-radius: 50%; background: var(--warn); }
#rec-btn.back i { display: none; }
#side-actions > #rec-btn.on { color: var(--ink); background: color-mix(in srgb, var(--warn) 22%, transparent); }
#rec-btn.on i { animation: rec-blink 1s steps(2) infinite; }
@keyframes rec-blink { 50% { opacity: .25; } }
#film-mute[aria-pressed=true] { color: var(--ink); background: var(--on); }
#script-view, #rec-view { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
#script-list { position: relative; flex: 1; min-height: 0; overflow: auto; padding: 0 12px 16px; }
#script-list h3 { margin: 0; padding: 14px 8px 4px; font-size: 12px; line-height: 20px; font-weight: 500; color: var(--dim); }
#script-list .sl { display: grid; grid-template-columns: 40px minmax(0, 1fr); gap: 8px; width: 100%; padding: 8px; border: 0; border-radius: 6px; background: transparent; color: var(--text); font: 13px/21px var(--sans); text-align: left; white-space: normal; overflow-wrap: anywhere; }
#script-list .sl em { font: 12px/21px var(--mono); color: var(--dim); }
#script-list .sl:hover { background: var(--soft); }
#script-list .sl.now { background: var(--on); color: var(--ink); }
#script-list p { margin: 0; padding: 14px 8px 4px; color: var(--dim); }
#script-follow { position: absolute; left: 50%; bottom: 10px; transform: translateX(-50%); padding: 3px 12px; background: var(--pop); box-shadow: 0 0 0 1px rgba(255,255,255,.16), 0 6px 18px rgba(0,0,0,.45); }
#record-pane { display: flex; flex: 1; flex-direction: column; min-height: 0; overflow: hidden; }
.rec-top { padding: 12px 12px 10px; border-bottom: 1px solid var(--line); display: grid; gap: 9px; flex: none; }
#rec-start { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 8px 12px; font-weight: 600; background: var(--ink); color: var(--bg); border-color: var(--ink); }
#rec-start i { width: 9px; height: 9px; border-radius: 50%; background: var(--warn); }
#rec-start kbd { color: var(--dim2); border-color: rgba(0,0,0,.2); }
#rec-start.on { background: color-mix(in srgb, var(--warn) 85%, #000); border-color: transparent; color: #fff; }
#rec-start.on kbd { color: #fff; }
#rec-start.on i { background: #fff; border-radius: 2px; }
#rec-state { color: var(--dim); font-size: 12px; line-height: 1.55; min-height: 18px; }
#rec-state.err { color: var(--warn); }
.rec-mic { display: flex; align-items: center; gap: 8px; min-width: 0; }
.rec-mic select { flex: 1; min-width: 0; font-size: 12px; padding: 3px 6px; background: var(--field); }
#rec-meter { width: 74px; height: 8px; border-radius: 4px; background: rgba(255,255,255,.12); flex: none; }
.rec-check { display: flex; align-items: center; gap: 7px; color: var(--text); font-size: 12.5px; cursor: pointer; }
.rec-check input { accent-color: #f7f8f8; }
.prompter-head { display: flex; align-items: baseline; gap: 8px; padding: 12px 16px 4px; font-size: 12px; color: var(--dim); flex: none; }
.prompter-head span { font: 12px var(--mono); color: var(--dim2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
#prompter { position: relative; flex: 1; min-height: 0; overflow: auto; padding: 6px 8px 0; }
#prompter::after { content: ''; display: block; height: 40vh; }
#prompter .pl { display: block; width: 100%; text-align: left; background: transparent; border: 0; border-radius: 8px; padding: 7px 10px; margin: 1px 0;
  color: var(--dim2); font: 15px/1.6 var(--sans); white-space: normal; cursor: pointer; transition: color .15s, background .15s, font-size .15s; }
#prompter .pl:hover { background: var(--hover); }
#prompter .pl.past { color: #7d828c; }
#prompter .pl.soon { color: var(--text); }
#prompter .pl.next { color: var(--ink); }
#prompter .pl.now { color: var(--ink); background: var(--soft); font-size: 19px; font-weight: 600; box-shadow: inset 3px 0 0 var(--ink); }
#prompter .pl em { display: block; font: 12px var(--mono); font-style: normal; color: var(--dim2); margin-bottom: 1px; }
#prompter .pl.next em { color: var(--ink); }
#prompter-empty { color: var(--dim); padding: 12px 16px; line-height: 1.7; font-size: 12.5px; }
#takes-box { flex: none; max-height: 46%; overflow: auto; border-top: 1px solid var(--line); }
#takes-box summary { display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 9px 14px; color: var(--dim); font-size: 12.5px; list-style: none; }
#takes-box summary::-webkit-details-marker { display: none; }
#takes-box summary::after { content: ''; width: 6px; height: 6px; margin: 0 4px 0 auto; border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(-45deg); }
#takes-box[open] summary::after { transform: rotate(45deg); }
#takes-count { font: 12px var(--mono); color: var(--dim2); }
#takes { padding: 0 8px 10px; }
.takes-listen { padding: 0 14px 8px; }
.take { padding: 8px 8px 9px; border-radius: 8px; }
.take.cur { background: var(--soft); }
.take header { display: flex; align-items: center; gap: 8px; }
.take .t { font: 12px var(--mono); color: var(--ink); background: var(--chip); border: 0; border-radius: 4px; padding: 2px 6px; }
.take .len { color: var(--dim2); font: 12px var(--mono); }
.take .chip { margin-left: auto; font-size: 12px; color: var(--dim); border: 1px solid var(--line2); border-radius: 999px; padding: 0 7px; white-space: nowrap; }
.take .chip.keep { color: var(--ink); border-color: var(--dim2); }
.take .chip.agent { color: #b9a6ff; border-color: rgba(185,166,255,.4); }
.take .m { margin: 5px 0 0; color: var(--text); font-size: 12.5px; line-height: 1.6; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.take .acts { display: flex; gap: 4px; margin-top: 6px; }
.take .acts button { padding: 2px 8px; font-size: 12px; background: transparent; }
.take .acts .x { margin-left: auto; color: var(--text); border-color: var(--line2); }
.take .acts .x:hover, #rec-last .x:hover { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 55%, transparent); background: color-mix(in srgb, var(--warn) 10%, transparent); }
#rec-last { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 8px 10px; border: 1px solid var(--line2); border-radius: 8px; background: var(--field); }
#rec-last .what { flex: 1 1 100%; color: var(--text); font-size: 12.5px; }
#rec-last .what b { color: var(--ink); font-weight: 600; font-family: var(--mono); font-size: 12px; }
#rec-last button { padding: 3px 10px; font-size: 12px; background: transparent; }
#rec-last .x { color: var(--text); }
.take.gone { color: var(--dim); font-size: 12px; display: flex; align-items: center; gap: 8px; }
.take.gone button { padding: 2px 8px; font-size: 12px; margin-left: auto; }
.takes-foot { color: var(--dim2); font-size: 12px; padding: 0 14px 10px; line-height: 1.55; }
#rec-overlay { position: absolute; inset: 0; pointer-events: none; }
#rec-count { position: absolute; inset: 0; display: grid; place-items: center; font: 600 120px/1 var(--sans); color: rgba(247,248,248,.92); text-shadow: 0 4px 40px rgba(0,0,0,.6); }
#rec-badge { position: absolute; left: 28px; top: 24px; display: flex; align-items: center; gap: 8px; padding: 4px 10px 4px 8px; border-radius: 999px; background: rgba(8,9,10,.72);
  border: 1px solid color-mix(in srgb, var(--warn) 50%, transparent); color: var(--ink); font: 12px var(--mono); }
#rec-badge i { width: 8px; height: 8px; border-radius: 50%; background: var(--warn); animation: rec-blink 1s steps(2) infinite; }
#rec-badge canvas { width: 46px; height: 6px; border-radius: 3px; background: rgba(255,255,255,.12); }
`;

const sleep = (ms: number) => new Promise(r => window.setTimeout(r, ms));
const median = (a: number[]) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

function wav24(samples: Float32Array, sampleRate: number) {
    const n = samples.length, buf = new ArrayBuffer(44 + n * 3), v = new DataView(buf);
    const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 3, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sampleRate, true);
    v.setUint32(28, sampleRate * 3, true); v.setUint16(32, 3, true); v.setUint16(34, 24, true); str(36, 'data'); v.setUint32(40, n * 3, true);
    for (let i = 0, o = 44; i < n; i++, o += 3) {
        const x = Math.round(Math.max(-1, Math.min(1, samples[i])) * 8388607);
        v.setUint8(o, x & 255); v.setUint8(o + 1, (x >> 8) & 255); v.setUint8(o + 2, (x >> 16) & 255);
    }
    return new Blob([buf], { type: 'audio/wav' });
}

export function mountRecorder(api: RecorderApi) {
    const store = { get: (k: string, d: string) => { try { return localStorage.getItem('vk-review:' + k) ?? d; } catch { return d; } }, set: (k: string, v: string) => { try { localStorage.setItem('vk-review:' + k, v); } catch {} } };
    document.head.append(Object.assign(document.createElement('style'), { textContent: CSS }));

    // ---------- control row: the film's own sound ----------
    const speaker = (on: boolean) => `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6v4h2.3L8 12.7V3.3L4.8 6z"/><path d="${on ? 'M10.6 6a3 3 0 0 1 0 4M12.4 4.2a5.4 5.4 0 0 1 0 7.6' : 'M10.8 6.2l3.4 3.6M14.2 6.2l-3.4 3.6'}"/></svg>`;
    const muteBtn = node('button', null, 'tbtn icon'); muteBtn.id = 'film-mute';
    $('rate-pill').closest('.pop-wrap')!.after(muteBtn);

    function setFilmMuted(on: boolean, remember = true) {
        api.audio.muted = on;
        muteBtn.innerHTML = speaker(!on);
        muteBtn.setAttribute('aria-pressed', String(on));
        muteBtn.ariaLabel = msg('record.mute');
        muteBtn.title = on ? msg('record.unmute') : msg('record.mute');
        if (remember) store.set('film-muted', on ? '1' : '0');
    }
    setFilmMuted(store.get('film-muted', '0') === '1', false);
    muteBtn.onclick = () => setFilmMuted(!api.audio.muted);
    let listen = store.get('listen-mine', '1') === '1';
    function setListen(on: boolean) { listen = on; $('mine-toggle').checked = on; store.set('listen-mine', on ? '1' : '0'); if (!on) mine.pause(); }

    // ---------- 口播 tab ----------
    const pane = node('section'); pane.id = 'record-pane';
    pane.innerHTML = `
      <div id="script-view"><div id="script-list" aria-label="${htmlText('script.lines')}"></div><button id="script-follow" hidden>${htmlText('notes.follow')}</button></div>
      <div id="rec-view" hidden><div class="rec-top">
        <button id="rec-start"><i></i><span>${htmlText('record.start')}</span><kbd>R</kbd></button>
        <div id="rec-state" role="status"></div>
        <div id="rec-last" hidden></div>
        <div class="rec-mic"><select id="rec-device" aria-label="${htmlText('record.mic')}"><option value="">${htmlText('record.default')}</option></select><canvas id="rec-meter" width="148" height="16" aria-hidden="true"></canvas></div>
        <label class="rec-check"><input type="checkbox" id="rec-mute-film"> ${htmlText('record.muteFilm')}</label>
      </div>
      <div class="prompter-head">${htmlText('record.script')}<span id="prompter-source"></span></div>
      <div id="prompter" aria-label="${htmlText('record.script')}"></div></div>
      <details id="takes-box" hidden><summary>${htmlText('record.mine')}<span id="takes-count"></span></summary>
        <label class="rec-check takes-listen"><input type="checkbox" id="mine-toggle"> ${htmlText('script.playTakes')}</label><div id="takes"></div>
        <div class="takes-foot">${htmlText('record.storage')}</div></details>`;
    api.inspector.addTab('record', msg('script.tab'), pane, 'inspect');
    const recBtn = node('button'); recBtn.id = 'rec-btn'; recBtn.append(node('i'), node('span'));
    api.inspector.tabAction('record', recBtn);
    $('mine-toggle').onchange = () => setListen($('mine-toggle').checked);
    let view = 'script';
    function setView(next: 'script' | 'record') {
        view = next;
        $('script-view').hidden = view !== 'script'; $('rec-view').hidden = view !== 'record';
        if (view === 'script') { if (state === 'idle') closeMic(); updateScript(api.current(), true); } else showPrompter();
        setUi();
    }
    $('rec-mute-film').checked = store.get('rec-mute-film', '1') === '1';
    $('rec-mute-film').onchange = () => store.set('rec-mute-film', $('rec-mute-film').checked ? '1' : '0');
    const overlay = node('div'); overlay.id = 'rec-overlay';
    overlay.innerHTML = '<div id="rec-count" hidden></div><div id="rec-badge" hidden><i></i>REC <span id="rec-time">00:00.0</span><canvas id="rec-badge-meter" width="92" height="12"></canvas></div>';
    $('stage').append(overlay);
    const say = (text = "", err = false) => { $('rec-state').textContent = text; $('rec-state').classList.toggle('err', err); };

    // ---------- the script ----------
    let sections: ScriptSection[] = [], script: ScriptSection['lines'] = [], scriptEls: HTMLElement[] = [], captions = false;
    let shownLine = -1, currentLine = -1, following = true, wasPlaying = false, borrowed = false;
    function renderScript() {
        sections = api.inspector.script();
        captions = !sections.length && lines.length > 0;
        if (captions) for (const l of lines) {
            const label = api.inspector.contextAt(l.start).chapter || '';
            if (sections.at(-1)?.label !== label) sections.push({ label, start: l.start, lines: [] });
            sections.at(-1)!.lines.push({ key: '', ...l });
        }
        script = sections.flatMap(s => s.lines);
        // Without captions there is still the narration itself to read from.
        if (!captions && script.length && (borrowed || !lines.length)) { lines = script; borrowed = true; renderPrompter(); }
        scriptEls = [];
        const list = $('script-list'); list.replaceChildren();
        if (!script.length || captions) list.append(node('p', msg(captions ? 'script.captions' : 'script.empty')));
        for (const s of sections) {
            if (s.label) list.append(node('h3', s.label));
            for (const l of s.lines) {
                const b = node('button', null, 'sl'); b.type = 'button';
                b.append(node('em', shortTime(l.start)), node('span', l.text));
                b.onclick = () => {
                    following = true;
                    if (l.key) api.inspector.pick(l.key); else { api.pause(); api.seek(l.start); }
                };
                scriptEls.push(b); list.append(b);
            }
        }
        shownLine = currentLine = -1; updateScript(api.current(), true);
    }
    function updateScript(t: number, force = false) {
        let started = script.length - 1;
        while (started >= 0 && script[started].start > t + 0.04) started--;
        // The pause after a line still belongs to it; a longer silence belongs to nobody.
        const now = started >= 0 && t < script[started].end + 1 ? started : -1;
        if (now !== currentLine) {
            for (const [i, on] of [[currentLine, false], [now, true]] as const) { scriptEls[i]?.classList.toggle('now', on); scriptEls[i]?.setAttribute('aria-current', String(on)); }
            currentLine = now;
        }
        if (view !== 'script') return;
        const list = $('script-list'), el = scriptEls[Math.max(0, started)], height = list.clientHeight;
        if (!height || !el || (!force && (!following || started === shownLine))) return;
        shownLine = started;
        const top = el.offsetTop - list.scrollTop;
        if (top >= height * .1 && top + el.offsetHeight <= height * .8) return;
        const still = force || matchMedia('(prefers-reduced-motion: reduce)').matches;
        list.scrollTo({ top: Math.max(0, el.offsetTop - height * .28), behavior: still ? 'auto' : 'smooth' });
    }
    // The user's own scrolling pauses the follow, as in the notes list; a jump, playing again or the button resumes it.
    function setFollowing(on: boolean) { following = on; $('script-follow').hidden = on; }
    for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const) $('script-list').addEventListener(type, e => {
        // A press on a line is a click; one on the list itself is its scrollbar.
        if (type === 'pointerdown' && e.target !== $('script-list')) return;
        if (e instanceof KeyboardEvent && !['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) return;
        if (api.playing()) setFollowing(false);
    }, { passive: true });
    $('script-follow').onclick = () => { setFollowing(true); updateScript(api.current(), true); };
    addEventListener('vk-script', renderScript);
    // Chapters of a film without voice arrive with no event of their own.
    addEventListener('vk-side-tab', e => { if (e.detail === 'record') { if (captions) renderScript(); else if (view === 'script') updateScript(api.current(), true); else showPrompter(); } });

    // ---------- prompter ----------
    let lines: Caption[] = [], lineEls: HTMLElement[] = [], shownIndex = -2, shownState = '';
    async function loadPrompter() {
        if (!api.dataUrl) return renderPrompter();
        try {
            const u = new URL(/^(?:https?:|\/)/.test(api.dataUrl) ? api.dataUrl : '/' + api.dataUrl, location.href);
            const data: ReviewData = await (await fetch(u, { cache: 'no-store' })).json();
            const found = (data.prompter?.lines || []).filter(l => l.text).sort((a, b) => a.start - b.start);
            if (found.length) { lines = found; borrowed = false; }
            $('prompter-source').textContent = data.prompter?.sourceKey ? msg(data.prompter.sourceKey) : data.prompter?.source || '';
            $('prompter-source').title = data.prompter?.sourceKey ? msg(data.prompter.sourceKey) : data.prompter?.source || '';
        } catch {}
        renderPrompter(); renderScript();
    }
    function renderPrompter() {
        const box = $('prompter');
        box.replaceChildren();
        if (!lines.length) {
            const empty = node('div', msg('record.noScript'));
            empty.id = 'prompter-empty'; box.append(empty);
        }
        lineEls = lines.map(l => {
            const b = node('button', null, 'pl');
            b.append(node('em', api.tc(l.start)), document.createTextNode(l.text));
            b.title = msg('record.jumpLine');
            b.onclick = () => { if (state === 'idle') { api.pause(); api.seek(Math.max(0, l.start - 0.05)); } };
            box.append(b);
            return b;
        });
        showPrompter();
    }
    /** Bring the current line into view, also when it is the one last shown: a hidden list cannot scroll. */
    function showPrompter() { shownIndex = -2; updatePrompter(api.current(), true); }
    // The line on screen now, else the one coming up (with a countdown so you can get ready).
    function updatePrompter(t: number, force = false) {
        if (!lines.length) return;
        let now = -1, next = lines.findIndex(l => l.end > t);
        if (next >= 0 && lines[next].start <= t + 0.04) now = next;
        const focus = now >= 0 ? now : next;
        const wait = now < 0 && next >= 0 ? lines[next].start - t : 0;
        const label = now < 0 && next >= 0 && wait < 6 ? wait.toFixed(1) + msg('record.until') : '';
        const key = focus + ':' + label;
        if (!force && key === shownIndex + ':' + shownState) return;
        lineEls.forEach((el, i) => {
            el.className = 'pl' + (i === now ? ' now' : i === next && now < 0 ? ' next' : i < (focus < 0 ? lines.length : focus) ? ' past' : i <= focus + 4 ? ' soon' : '');
            el.firstChild!.textContent = i === next && now < 0 && label ? label : api.tc(lines[i].start);
        });
        if (focus !== shownIndex && lineEls[focus]) {
            const box = $('prompter'), el = lineEls[Math.max(0, focus)];
            box.scrollTo({ top: Math.max(0, el.offsetTop - box.clientHeight * 0.28), behavior: force ? 'auto' : 'smooth' });
        }
        shownIndex = focus; shownState = label;
    }

    // ---------- takes ----------
    let takes: Take[] = [], gone = new Map<string, Take>();
    const mine = new Audio(); mine.preload = 'auto'; mine.id = 'mine-audio'; mine.hidden = true; document.body.append(mine);
    let mineId: string | null = null;
    async function loadTakes() {
        try {
            const r = await window.vkFetch('/__vk/takes?' + new URLSearchParams({ page: api.page }), { cache: 'no-store' });
            if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
            takes = (await r.json()).takes;
            serverOk = true;
        } catch (e) {
            serverOk = false;
            say(msg('record.offline', errorMessage(e)), true);
        }
        renderTakes();
    }
    let serverOk = true;
    const live = () => takes.filter(t => t.status !== 'discarded');
    function renderTakes() {
        const list = $('takes'); list.replaceChildren();
        const rows = live().sort((a, b) => a.start - b.start);
        $('takes-count').textContent = rows.length ? String(rows.length) : '';
        setListen(listen);
        for (const take of rows) {
            const el = node('article', null, 'take' + (take.status === 'keep' ? ' keep' : ''));
            el.dataset.id = take.id;
            const head = node('header');
            const t = node('button', api.tc(take.start), 't'); t.title = msg('record.jump'); t.onclick = () => { api.pause(); api.seek(take.start); };
            head.append(t, node('span', take.duration.toFixed(1) + msg('time.unit'), 'len'));
            const d = take.decision;
            const chip = d ? node('span', msg('label.agent') + ({ merged: msg('record.merged'), rejected: msg('record.rejected'), pending: msg('record.pending') }[d.status] || d.status), 'chip agent')
                : node('span', take.status === 'keep' ? msg('record.keep') : msg('record.new'), 'chip' + (take.status === 'keep' ? ' keep' : ''));
            if (d?.note) chip.title = d.note;
            head.append(chip);
            const text = take.lines?.length ? take.lines.map(l => l.text).join(' ') : msg('record.noLines');
            const m = node('p', text, 'm'); m.title = text;
            const acts = node('div', null, 'acts');
            const play = node('button', msg('record.preview')); play.onclick = () => { setListen(true); api.pause(); api.seek(take.start); api.play(); };
            const keep = node('button', take.status === 'keep' ? msg('record.unkeep') : msg('record.keep')); keep.onclick = () => update(take, { status: take.status === 'keep' ? 'new' : 'keep' });
            const del = node('button', msg('delete'), 'x'); del.title = msg('record.deleteHint'); del.onclick = () => update(take, { status: 'discarded' });
            acts.append(play, keep, del);
            el.append(head, m, acts);
            list.append(el);
        }
        for (const [id, take] of gone) {
            if (take.status !== 'discarded' && takes.find(t => t.id === id)?.status !== 'discarded') { gone.delete(id); continue; }
            const el = node('div', null, 'take gone');
            el.append(node('span', msg('record.deletedAt', api.tc(take.start))));
            const back = node('button', msg('restore')); back.onclick = () => { gone.delete(id); update(take, { status: 'new' }); };
            el.append(back); list.append(el);
        }
        $('takes-box').hidden = !list.childElementCount;
        // Lanes for the timeline drawer: overlapping takes stack into extra lanes, newest on top.
        const lanes: Take[][] = [];
        for (const take of [...rows].sort((a, b) => a.start - b.start)) {
            let lane = lanes.find(l => l.at(-1)!.end <= take.start + 1e-3);
            if (!lane) lanes.push(lane = []);
            lane.push(take);
        }
        api.extraTimeline.tracks = lanes.map((lane, i) => ({
            id: 'takes-' + i, label: msg('record.mine') + (i ? ' ' + (i + 1) : ''), kind: 'take',
            clips: lane.map(take => ({ id: take.id, label: take.status === 'keep' ? '★' : msg('record.tab'), text: take.lines?.map(l => l.text).join(' ') || '', start: take.start, end: take.end,
                kind: 'take', wave: take.wave, take: take.id, source: take.file, context: (take.decision ? msg('label.agent') + take.decision.status + (take.decision.note ? ' · ' + take.decision.note : '') : take.status === 'keep' ? msg('record.kept') : msg('record.fresh')) })),
        }));
        api.extraTimeline.version++;
        curTake = undefined; markCurrentTake(api.current());
        renderLast();
    }
    // Buttons in the 详情 panel when a take is selected on the timeline.
    api.extraTimeline.actions = clip => {
        const take = clip.kind === 'take' && takes.find(t => t.id === clip.take && t.status !== 'discarded');
        if (!take) return [];
        const play = node('button', msg('record.preview')); play.onclick = () => audition(take);
        const del = node('button', msg('record.delete')); del.onclick = () => update(take, { status: 'discarded' });
        return [play, del];
    };
    function audition(take: Take) { setListen(true); api.pause(); api.seek(take.start); api.play(); }
    // The take just recorded: the place to judge it and throw it away or redo it.
    let lastId: string | null = null, lastGone: (Take & { redo: boolean }) | null = null;
    function renderLast() {
        const bar = $('rec-last');
        const take = lastId && takes.find(t => t.id === lastId);
        bar.replaceChildren();
        if (lastGone) {
            bar.hidden = false;
            const what = node('span', null, 'what'); what.append(msg('record.removed'), node('b', lastGone.duration.toFixed(1) + msg('time.unit')), lastGone.redo ? msg('record.rewound') : '');
            const undo = node('button', msg('undo')); undo.onclick = () => { const t = lastGone!; lastGone = null; lastId = t.id; update(t, { status: 'new' }); };
            bar.append(what, undo);
            return;
        }
        if (!take || take.status === 'discarded' || state !== 'idle') { bar.hidden = true; return; }
        bar.hidden = false;
        const what = node('span', null, 'what'); what.append(msg('record.last'), node('b', api.tc(take.start) + msg('record.begins') + take.duration.toFixed(1) + msg('time.unit')));
        const play = node('button', msg('record.preview')); play.onclick = () => audition(take);
        const redo = node('button', msg('record.redo'), 'x'); redo.title = msg('record.redoHint'); redo.onclick = () => discardLast(take, true);
        const del = node('button', msg('delete'), 'x'); del.onclick = () => discardLast(take, false);
        bar.append(what, play, redo, del);
    }
    async function discardLast(take: Take, redo: boolean) {
        api.pause();
        await update(take, { status: 'discarded' });
        gone.delete(take.id);   // the bar above offers the undo; no second placeholder in the list
        lastGone = { ...take, redo }; lastId = null;
        if (redo) api.seek(take.from ?? take.start);
        renderTakes();
    }
    async function update(take: Take, change: Partial<Take>) {
        try {
            const r = await window.vkFetch('/__vk/takes/update', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page: api.page, id: take.id, ...change }) });
            const body = await r.json();
            if (!r.ok) throw new Error(body.error);
            if (change.status === 'discarded') gone.set(take.id, body);
            if (mineId === take.id) { mine.pause(); mineId = null; }
            await loadTakes();
        } catch (e) { say(msg('record.updateFailed') + errorMessage(e), true); }
    }
    let curTake: string | null | undefined = null;
    function markCurrentTake(t: number) {
        const hit = live().filter(x => x.start <= t && x.end > t).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] || null;
        if (hit?.id === curTake) return;
        curTake = hit?.id || null;
        for (const el of $('takes').querySelectorAll<HTMLElement>('.take[data-id]')) el.classList.toggle('cur', el.dataset.id === curTake);
    }
    // Plays the newest take under the playhead, kept in step with the film clock.
    function monitor(t: number) {
        markCurrentTake(t);
        if (!listen || state !== 'idle') { if (!mine.paused) mine.pause(); return; }
        const take = live().filter(x => x.start <= t && x.end > t + 0.05).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
        if (!take) { if (!mine.paused) mine.pause(); return; }
        if (mineId !== take.id) { mineId = take.id; mine.src = take.url!; }
        mine.playbackRate = api.rate();
        const want = t - take.start;
        if (mine.paused) { if (mine.readyState >= 1) mine.currentTime = want; mine.play().catch(() => {}); }
        else if (Math.abs(mine.currentTime - want) > 0.08) mine.currentTime = want;
    }
    mine.addEventListener('loadedmetadata', () => { if (api.playing() && mineId) { const take = takes.find(x => x.id === mineId); if (take) mine.currentTime = Math.max(0, api.current() - take.start); } });

    // ---------- microphone ----------
    let stream: MediaStream | null = null, ctx: AudioContext | null = null;
    let worklet: AudioWorkletNode | null = null, analyser: AnalyserNode | null = null, meterRaf = 0;
    let settings: MediaTrackSettings & { latency?: number } = {};
    async function listDevices() {
        try {
            const devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
            const sel = $('rec-device'), keep = sel.value || store.get('mic', '');
            sel.replaceChildren(new Option(msg('record.default'), ''), ...devices.filter(d => d.deviceId && d.deviceId !== 'default').map(d => new Option(d.label || msg('record.device') + d.deviceId.slice(0, 6), d.deviceId)));
            if ([...sel.options].some(o => o.value === keep)) sel.value = keep;
        } catch {}
    }
    $('rec-device').onchange = async () => { store.set('mic', $('rec-device').value); closeMic(); if (state === 'idle') { try { await openMic(); say(msg('record.switched')); } catch (err) { say(msg('record.openFailed') + errorMessage(err), true); } } };
    async function openMic() {
        if (stream?.active && ctx?.state !== 'closed') return;
        if (!navigator.mediaDevices?.getUserMedia) throw new Error(msg('record.unsupported'));
        const deviceId = $('rec-device').value || store.get('mic', '');
        stream = await navigator.mediaDevices.getUserMedia({ audio: { ...(deviceId && { deviceId: { exact: deviceId } }), echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } });
        const track = stream.getAudioTracks()[0];
        settings = track.getSettings?.() || {};
        try { ctx = new AudioContext({ latencyHint: 'interactive', ...(settings.sampleRate && { sampleRate: settings.sampleRate }) }); }
        catch { ctx = new AudioContext({ latencyHint: 'interactive' }); }
        if (!ctx.audioWorklet) throw new Error(msg('record.worklet'));
        await ctx.audioWorklet.addModule(new URL('./vk-review-worklet.js', import.meta.url));
        const source = ctx.createMediaStreamSource(stream);
        worklet = new AudioWorkletNode(ctx, 'vk-recorder', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
        analyser = ctx.createAnalyser(); analyser.fftSize = 1024;
        const sink = ctx.createGain(); sink.gain.value = 0;   // pulls the worklet; nothing reaches the speakers
        source.connect(worklet); worklet.connect(sink).connect(ctx.destination); source.connect(analyser);
        worklet.port.onmessage = onWorklet;
        if (ctx.state === 'suspended') await ctx.resume();
        track.addEventListener('ended', () => { if (state === 'recording') stop(msg('record.disconnected')); closeMic(); });
        listDevices(); drawMeter();
    }
    function closeMic() {
        cancelAnimationFrame(meterRaf); meterRaf = 0;
        stream?.getTracks().forEach(t => t.stop()); stream = null;
        ctx?.close().catch(() => {}); ctx = null; worklet = null; analyser = null;
        for (const id of ['rec-meter', 'rec-badge-meter'] as const) { const c = $(id); c.getContext('2d')!.clearRect(0, 0, c.width, c.height); }
    }
    const meterData = new Float32Array(1024);
    let peakHold = 0;
    function drawMeter() {
        cancelAnimationFrame(meterRaf);
        const loop = () => {
            if (!analyser) return;
            analyser.getFloatTimeDomainData(meterData);
            let peak = 0; for (const v of meterData) peak = Math.max(peak, Math.abs(v));
            peakHold = Math.max(peak, peakHold * 0.92);
            const db = 20 * Math.log10(Math.max(peakHold, 1e-5)), level = Math.max(0, Math.min(1, (db + 60) / 60));
            for (const id of ['rec-meter', 'rec-badge-meter'] as const) {
                const c = $(id), g = c.getContext('2d')!;
                g.clearRect(0, 0, c.width, c.height);
                g.fillStyle = peakHold > 0.98 ? '#ff5a52' : db > -6 ? '#ff9f5a' : '#f7f8f8';
                g.fillRect(0, 0, c.width * level, c.height);
            }
            meterRaf = requestAnimationFrame(loop);
        };
        loop();
    }
    // Close the microphone when the tab is not in use, so the system's mic indicator does not stay on.
    addEventListener('vk-side-tab', e => { if (e.detail !== 'record' && state === 'idle') closeMic(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden && state === 'idle') closeMic(); });

    // ---------- recording ----------
    let sampler = 0;
    let state = 'idle', chunks: Float32Array[] = [], firstCtx: number | null = null, pairs: { perf: number; ctx: number; film: number }[] = [], from = 0, savedRate = 1, savedMuted = false, flushed: (() => void) | null = null, countdownAbort: AbortController | null = null;
    function onWorklet(e: MessageEvent<{ first?: number; pcm?: Float32Array; done?: boolean }>) {
        if (e.data.first != null) firstCtx = e.data.first;
        else if (e.data.pcm) chunks.push(e.data.pcm);
        else if (e.data.done) flushed?.();
    }
    function setUi() {
        const on = state === 'recording' || state === 'countdown';
        recBtn.classList.toggle('on', on);
        const back = view === 'record' && state === 'idle';
        recBtn.classList.toggle('back', back);
        recBtn.querySelector('span')!.textContent = state === 'recording' ? msg('record.stop') : state === 'countdown' ? msg('cancel') : back ? msg('script.back') : msg('script.record');
        recBtn.title = state === 'idle' && !back ? msg('script.recordHint') : '';
        $('rec-start').classList.toggle('on', on);
        $('rec-start').querySelector('span')!.textContent = state === 'recording' ? msg('record.stopSave') : state === 'countdown' ? msg('cancel') : state === 'saving' ? msg('saving') : msg('record.start');
        $('language').disabled = state !== 'idle';
        $('rec-start').disabled = recBtn.disabled = state === 'saving' || state === 'arming';
        $('rec-badge').hidden = state !== 'recording';
        if (state !== 'idle') { $('rec-last').hidden = true; lastGone = null; }
        $('rec-device').disabled = state !== 'idle';
        if (state === 'idle' && serverOk) say(lines.length ? msg('record.ready', api.tc(api.current())) : msg('record.readyShort', api.tc(api.current())));
    }
    async function start() {
        if (state !== 'idle' || !api.director()) return;
        if (!serverOk) { await loadTakes(); if (!serverOk) return; }
        api.inspector.tab('record');
        state = 'arming'; setUi(); say(msg('record.opening'));
        try { await openMic(); } catch (e) { state = 'idle'; setUi(); say(msg('record.openFailed') + (e instanceof Error && e.name === 'NotAllowedError' ? msg('record.permission') : errorMessage(e)), true); return; }
        if (api.playing()) api.pause();
        if (api.current() >= api.total() - 0.5) { state = 'idle'; setUi(); say(msg('record.atEnd'), true); return; }
        state = 'countdown'; setUi();
        const abort = new AbortController(); countdownAbort = abort;
        for (const n of [3, 2, 1]) {
            $('rec-count').hidden = false; $('rec-count').textContent = String(n);
            say(msg('record.remaining', n, api.tc(api.current())));
            await sleep(1000);
            if (abort.signal.aborted) return;
        }
        $('rec-count').hidden = true; countdownAbort = null;
        savedRate = api.rate(); if (savedRate !== 1) api.setRate(1);   // the take must run on the real film clock
        savedMuted = api.audio.muted; if ($('rec-mute-film').checked) setFilmMuted(true, false);
        mine.pause();
        from = api.current(); chunks = []; pairs = []; firstCtx = null;
        worklet!.port.postMessage('start');
        state = 'recording'; setUi();
        // Animation frames stop in a background tab; a timer keeps the clock pairs coming.
        clearInterval(sampler); sampler = window.setInterval(() => { if (api.playing()) sample(api.filmTime()); }, 40);
        say(msg('record.live'));
        api.play();
    }
    function cancelCountdown() {
        if (state !== 'countdown') return;
        countdownAbort?.abort(); countdownAbort = null;
        $('rec-count').hidden = true; state = 'idle'; setUi(); say(msg('record.cancelled'));
    }
    function sample(t: number) {
        if (state !== 'recording' || firstCtx == null || !ctx) return;
        const perf = performance.now() / 1000;
        pairs.push({ perf, ctx: ctx.currentTime, film: t });
        const secs = Math.max(0, t - from);
        $('rec-time').textContent = api.tc(secs).slice(0, -1);
        if (api.rate() !== 1) stop(msg('record.speed'));
    }
    async function stop(reason?: string) {
        if (state !== 'recording') return;
        clearInterval(sampler);
        state = 'saving'; setUi(); say(msg('record.saving'));
        if (api.playing()) api.pause();
        await new Promise<void>(resolve => { flushed = resolve; worklet?.port.postMessage('stop'); window.setTimeout(resolve, 1500); });
        flushed = null;
        if (savedRate !== 1) api.setRate(savedRate);
        setFilmMuted(savedMuted, false);
        try {
            const sr = ctx!.sampleRate;
            const moving = pairs.filter(p => p.film > from + 0.05);
            if (firstCtx == null || moving.length < 5) throw new Error(msg('record.short'));
            // ctx clock ↔ wall clock ↔ film clock. The mic sample at context time c was captured inputLatency earlier.
            const ctxToPerf = median(pairs.map(p => p.perf - p.ctx));
            const perfToFilm = median(moving.map(p => p.film - p.perf));
            const latency = Number.isFinite(settings.latency) ? settings.latency! : 0;
            const s0 = firstCtx + ctxToPerf - latency + perfToFilm;   // film time of the first recorded sample
            const late = moving.slice(Math.floor(moving.length / 4)).map(p => p.film - p.perf);
            const spread = late.length ? Math.max(...late) - Math.min(...late) : null;
            const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
            let o = 0; for (const c of chunks) { all.set(c, o); o += c.length; }
            const trim = Math.max(0, from - s0), skip = Math.min(all.length, Math.round(trim * sr));
            const startAt = Math.max(from, s0);
            // Nothing past the film's last frame: the tail after it has no picture to align to.
            const keep = Math.max(0, Math.round((api.total() - startAt) * sr));
            const pcm = all.subarray(skip, Math.min(all.length, skip + keep));
            if (pcm.length < sr * 0.3) throw new Error(msg('record.short'));
            const meta = { start: Math.round(startAt * 1000) / 1000, from, details: api.dataUrl, filmAudio: api.audio.muted || $('rec-mute-film').checked ? 'muted' : 'audible',
                sync: { trimmed: Math.round(trim * 1000) / 1000, spread: spread == null ? null : Math.round(spread * 1000) / 1000, inputLatency: latency || null, device: stream?.getAudioTracks()[0]?.label || '' } };
            const r = await window.vkFetch('/__vk/takes?' + new URLSearchParams({ page: api.page }), { method: 'POST', headers: { 'content-type': 'audio/wav', 'x-vk-take': encodeURIComponent(JSON.stringify(meta)) }, body: wav24(pcm, sr) });
            const body = await r.json();
            if (!r.ok) throw new Error(body.error || 'HTTP ' + r.status);
            lastId = body.id; lastGone = null;
            state = 'idle'; await loadTakes(); setUi();
            say((reason ? reason + ' · ' : '') + msg('record.success', body.duration.toFixed(1), api.tc(body.start)));
        } catch (e) {
            state = 'idle'; setUi(); say(msg('record.failed') + errorMessage(e), true);
        }
        chunks = []; pairs = [];
    }
    function toggle() {
        if (state === 'idle') { api.inspector.tab('record'); setView('record'); start(); }
        else if (state === 'countdown') cancelCountdown();
        else if (state === 'recording') stop();
    }
    recBtn.onclick = () => { if (state === 'idle') setView(view === 'script' ? 'record' : 'script'); else toggle(); };
    $('rec-start').onclick = toggle;
    addEventListener('vk-record-toggle', toggle);
    addEventListener('keydown', e => { if (state === 'countdown' && (e.key === 'Escape' || e.code === 'Space')) { e.preventDefault(); e.stopImmediatePropagation(); cancelCountdown(); } }, true);
    api.hooks.pause.push(() => { mine.pause(); if (state === 'recording') stop(); });
    api.hooks.seek.push(t => { setFollowing(true); updateScript(t); });
    api.hooks.seek.push(() => { if (state === 'recording') stop(msg('record.seek')); else if (state === 'countdown') cancelCountdown(); mine.pause(); });
    api.hooks.tick.push((t: number) => { sample(t); monitor(t); updatePrompter(t); if (!wasPlaying) { wasPlaying = true; setFollowing(true); } updateScript(t); });
    api.hooks.pause.push(() => { wasPlaying = false; });
    addEventListener('beforeunload', e => { if (state === 'recording' || state === 'saving') { e.preventDefault(); e.returnValue = ''; } });

    // Paused stepping and seeking update the prompter too.
    let lastSeen = -1;
    window.setInterval(() => {
        const t = api.current();
        if (t !== lastSeen) { lastSeen = t; if (!api.playing()) { updatePrompter(t); updateScript(t); markCurrentTake(t); if (state === 'idle' && serverOk) setUi(); } }
    }, 150);
    window.setInterval(() => { if (!document.hidden && api.inspector.current() === 'record' && state === 'idle') loadTakes(); }, 6000);
    setUi(); renderScript();
    loadPrompter(); loadTakes();
    if (new URLSearchParams(location.search).get('panel') === 'record') api.inspector.tab('record');
}
