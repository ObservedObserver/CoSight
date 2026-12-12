import { msg, htmlText } from './vk-review-i18n.mjs';
/**
 * Voice recording on the review page: the user reads the narration over the playing film.
 *
 * - R (or ● 录音) opens the 录音 tab, counts down 3 s, then records the microphone while the film plays at 1×.
 *   The film's own track can be muted (原音) so you only hear yourself; the picture keeps rendering as usual.
 * - Capture is lossless PCM from an AudioWorklet. Alignment to the film is measured, not assumed: every frame pairs the
 *   audio context clock and the film clock with performance.now(), and the take is trimmed so sample 0 sits at `start`.
 * - Stopping (R, space, a jump, the film's end) saves the take into the project (.video-kit/voice-takes, via the Vite
 *   plugin). The page marks takes 新录 / 留用 / 删除; whether one goes into the film is the agent's decision (vk takes).
 * - The prompter shows the screen's current line highlighted and the next lines, from the captions of this cut.
 * - 我的录音 plays your saved takes in place over the film; the takes also appear as a lane in the timeline drawer.
 */
const WORKLET = `
class VkRecorder extends AudioWorkletProcessor {
  constructor() {
    super(); this.on = false; this.buf = new Float32Array(4096); this.n = 0;
    this.port.onmessage = (e) => {
      if (e.data === 'start') { this.on = true; this.first = true; this.n = 0; }
      else if (e.data === 'stop') { this.on = false; this.flush(); this.port.postMessage({ done: true }); }
    };
  }
  flush() { if (this.n) { const out = this.buf.slice(0, this.n); this.port.postMessage({ pcm: out }, [out.buffer]); this.n = 0; } }
  process(inputs) {
    if (this.on) {
      if (this.first) { this.port.postMessage({ first: currentTime }); this.first = false; }
      const ch = inputs[0] && inputs[0][0];
      const len = ch ? ch.length : 128;
      for (let i = 0; i < len; i++) { this.buf[this.n++] = ch ? ch[i] : 0; if (this.n === this.buf.length) this.flush(); }
    }
    return true;
  }
}
registerProcessor('vk-recorder', VkRecorder);
`;

const CSS = `
#rec-btn { display: inline-flex; align-items: center; gap: 6px; }
#rec-btn i { width: 8px; height: 8px; border-radius: 50%; background: var(--warn); }
#rec-btn.on { color: var(--ink); background: color-mix(in srgb, var(--warn) 22%, transparent); border-color: color-mix(in srgb, var(--warn) 50%, transparent); }
#rec-btn.on i { animation: rec-blink 1s steps(2) infinite; }
@keyframes rec-blink { 50% { opacity: .25; } }
#film-mute.off, #mine-toggle.on { color: var(--ink); border-color: var(--line2); background: var(--hover); }
#film-mute.off { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 50%, transparent); background: color-mix(in srgb, var(--accent) 12%, transparent); }
#record-pane { display: flex; flex: 1; flex-direction: column; min-height: 0; overflow: hidden; }
.rec-top { padding: 12px 12px 10px; border-bottom: 1px solid var(--line); display: grid; gap: 9px; flex: none; }
#rec-start { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 8px 12px; font-weight: 600; background: var(--ink); color: var(--bg); border-color: var(--ink); }
#rec-start i { width: 9px; height: 9px; border-radius: 50%; background: var(--warn); }
#rec-start kbd { color: var(--dim2); border-color: rgba(0,0,0,.2); }
#rec-start.on { background: color-mix(in srgb, var(--warn) 85%, #000); border-color: transparent; color: #fff; }
#rec-start.on i { background: #fff; border-radius: 2px; }
#rec-state { color: var(--dim); font-size: 12px; line-height: 1.55; min-height: 18px; }
#rec-state.err { color: var(--warn); }
.rec-mic { display: flex; align-items: center; gap: 8px; min-width: 0; }
.rec-mic select { flex: 1; min-width: 0; font-size: 12px; padding: 3px 6px; background: var(--field); }
#rec-meter { width: 74px; height: 8px; border-radius: 4px; background: var(--track); flex: none; }
.rec-check { display: flex; align-items: center; gap: 7px; color: var(--text); font-size: 12.5px; cursor: pointer; }
.rec-check input { accent-color: #f7f8f8; }
.prompter-head { display: flex; align-items: baseline; gap: 8px; padding: 12px 16px 4px; font-size: 12px; color: var(--dim); flex: none; }
.prompter-head span { font: 11px var(--mono); color: var(--dim2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
#prompter { position: relative; flex: 1; min-height: 120px; overflow: auto; padding: 6px 8px 40vh; }
#prompter .pl { display: block; width: 100%; text-align: left; background: transparent; border: 0; border-radius: 8px; padding: 7px 10px; margin: 1px 0;
  color: var(--dim2); font: 15px/1.6 var(--sans); white-space: normal; cursor: pointer; transition: color .15s, background .15s, font-size .15s; }
#prompter .pl:hover { background: var(--hover); }
#prompter .pl.past { color: #4a4d53; }
#prompter .pl.soon { color: var(--text); }
#prompter .pl.next { color: var(--ink); }
#prompter .pl.now { color: var(--ink); background: var(--soft); font-size: 19px; font-weight: 600; box-shadow: inset 3px 0 0 var(--ink); }
#prompter .pl em { display: block; font: 11px var(--mono); font-style: normal; color: var(--dim2); margin-bottom: 1px; }
#prompter .pl.next em { color: var(--accent); }
#prompter-empty { color: var(--dim); padding: 12px 16px; line-height: 1.7; font-size: 12.5px; }
#takes-box { flex: none; max-height: 46%; display: flex; flex-direction: column; border-top: 1px solid var(--line); }
#takes-box summary { display: flex; align-items: center; gap: 8px; cursor: pointer; padding: 9px 14px; color: var(--dim); font-size: 12.5px; list-style: none; }
#takes-box summary::-webkit-details-marker { display: none; }
#takes-box summary::after { content: '▸'; margin-left: auto; color: var(--dim2); font-size: 10px; }
#takes-box[open] summary::after { content: '▾'; }
#takes-count { font: 12px var(--mono); color: var(--dim2); }
#takes { overflow: auto; padding: 0 8px 10px; min-height: 0; }
#takes:empty::before { content: attr(data-empty); display: block; color: var(--dim); padding: 4px 6px 8px; font-size: 12px; line-height: 1.6; }
.take { padding: 8px 8px 9px; border-radius: 8px; }
.take.cur { background: var(--soft); }
.take header { display: flex; align-items: center; gap: 8px; }
.take .t { font: 12px var(--mono); color: var(--ink); background: var(--chip); border: 0; border-radius: 4px; padding: 2px 6px; }
.take .len { color: var(--dim2); font: 11.5px var(--mono); }
.take .chip { margin-left: auto; font-size: 11px; color: var(--dim); border: 1px solid var(--line2); border-radius: 999px; padding: 0 7px; white-space: nowrap; }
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
.takes-foot { color: var(--dim2); font-size: 11.5px; padding: 0 14px 10px; line-height: 1.55; }
#rec-overlay { position: absolute; inset: 0; pointer-events: none; }
#rec-count { position: absolute; inset: 0; display: grid; place-items: center; font: 600 120px/1 var(--sans); color: rgba(247,248,248,.92); text-shadow: 0 4px 40px rgba(0,0,0,.6); }
#rec-badge { position: absolute; left: 28px; top: 24px; display: flex; align-items: center; gap: 8px; padding: 4px 10px 4px 8px; border-radius: 999px; background: rgba(8,9,10,.72);
  border: 1px solid color-mix(in srgb, var(--warn) 50%, transparent); color: var(--ink); font: 12px var(--mono); }
#rec-badge i { width: 8px; height: 8px; border-radius: 50%; background: var(--warn); animation: rec-blink 1s steps(2) infinite; }
#rec-badge canvas { width: 46px; height: 6px; border-radius: 3px; background: var(--track); }
`;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const median = a => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

function wav24(samples, sampleRate) {
    const n = samples.length, buf = new ArrayBuffer(44 + n * 3), v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 3, true); str(8, 'WAVE'); str(12, 'fmt ');
    v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sampleRate, true);
    v.setUint32(28, sampleRate * 3, true); v.setUint16(32, 3, true); v.setUint16(34, 24, true); str(36, 'data'); v.setUint32(40, n * 3, true);
    for (let i = 0, o = 44; i < n; i++, o += 3) {
        const x = Math.round(Math.max(-1, Math.min(1, samples[i])) * 8388607);
        v.setUint8(o, x & 255); v.setUint8(o + 1, (x >> 8) & 255); v.setUint8(o + 2, (x >> 16) & 255);
    }
    return new Blob([buf], { type: 'audio/wav' });
}

export function mountRecorder(api) {
    const $ = id => document.getElementById(id);
    const node = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
    const store = { get: (k, d) => { try { return localStorage.getItem('vk-review:' + k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem('vk-review:' + k, v); } catch {} } };
    document.head.append(Object.assign(document.createElement('style'), { textContent: CSS }));

    // ---------- control row: record, film audio, my takes ----------
    const rateWrap = $('rate-pill').closest('.pop-wrap');
    const recBtn = node('button', null, 'tbtn'); recBtn.id = 'rec-btn'; recBtn.innerHTML = `<i></i><span>${htmlText('record.tab')}</span>`; recBtn.title = msg('record.hint');
    const muteBtn = node('button', msg('record.original'), 'pill'); muteBtn.id = 'film-mute';
    const mineBtn = node('button', msg('record.mine'), 'pill'); mineBtn.id = 'mine-toggle'; mineBtn.hidden = true; mineBtn.title = msg('record.listen');
    $('row').insertBefore(recBtn, rateWrap); $('row').insertBefore(muteBtn, rateWrap); $('row').insertBefore(mineBtn, rateWrap);

    function setFilmMuted(on, remember = true) {
        api.audio.muted = on;
        muteBtn.textContent = on ? msg('record.muted') : msg('record.original');
        muteBtn.classList.toggle('off', on);
        muteBtn.title = on ? msg('record.unmute') : msg('record.mute');
        if (remember) store.set('film-muted', on ? '1' : '0');
    }
    setFilmMuted(store.get('film-muted', '0') === '1', false);
    muteBtn.onclick = () => setFilmMuted(!api.audio.muted);
    let listen = store.get('listen-mine', '1') === '1';
    function setListen(on) { listen = on; mineBtn.classList.toggle('on', on); mineBtn.textContent = on ? msg('record.listening') : msg('record.mine'); store.set('listen-mine', on ? '1' : '0'); if (!on) mine.pause(); }

    // ---------- 录音 tab ----------
    const pane = node('section'); pane.id = 'record-pane';
    pane.innerHTML = `
      <div class="rec-top">
        <button id="rec-start"><i></i><span>${htmlText('record.start')}</span><kbd>R</kbd></button>
        <div id="rec-state" role="status"></div>
        <div id="rec-last" hidden></div>
        <div class="rec-mic"><select id="rec-device" aria-label="${htmlText('record.mic')}"><option value="">${htmlText('record.default')}</option></select><canvas id="rec-meter" width="148" height="16" aria-hidden="true"></canvas></div>
        <label class="rec-check"><input type="checkbox" id="rec-mute-film"> ${htmlText('record.muteFilm')}</label>
      </div>
      <div class="prompter-head">${htmlText('record.script')}<span id="prompter-source"></span></div>
      <div id="prompter" aria-label="${htmlText('record.script')}"></div>
      <details id="takes-box" open><summary>${htmlText('record.mine')}<span id="takes-count"></span></summary><div id="takes"></div>
        <div class="takes-foot">${htmlText('record.storage')}</div></details>`;
    pane.querySelector('#takes').dataset.empty = msg('record.empty');
    api.inspector.addTab('record', msg('record.tab'), pane, 'inspect');
    $('rec-mute-film').checked = store.get('rec-mute-film', '1') === '1';
    $('rec-mute-film').onchange = e => store.set('rec-mute-film', e.target.checked ? '1' : '0');
    const overlay = node('div'); overlay.id = 'rec-overlay';
    overlay.innerHTML = '<div id="rec-count" hidden></div><div id="rec-badge" hidden><i></i>REC <span id="rec-time">00:00.0</span><canvas id="rec-badge-meter" width="92" height="12"></canvas></div>';
    $('stage').append(overlay);
    const say = (text, err = false) => { $('rec-state').textContent = text; $('rec-state').classList.toggle('err', err); };

    // ---------- prompter ----------
    let lines = [], lineEls = [], shownIndex = -2, shownState = '';
    async function loadPrompter() {
        if (!api.dataUrl) return;
        try {
            const u = new URL(/^(?:https?:|\/)/.test(api.dataUrl) ? api.dataUrl : '/' + api.dataUrl, location.href);
            const data = await (await fetch(u, { cache: 'no-store' })).json();
            lines = (data.prompter?.lines || []).filter(l => l.text).sort((a, b) => a.start - b.start);
            $('prompter-source').textContent = data.prompter?.sourceKey ? msg(data.prompter.sourceKey) : data.prompter?.source || '';
            $('prompter-source').title = data.prompter?.sourceKey ? msg(data.prompter.sourceKey) : data.prompter?.source || '';
        } catch {}
        renderPrompter();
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
        shownIndex = -2; updatePrompter(api.current(), true);
    }
    // The line on screen now, else the one coming up (with a countdown so you can get ready).
    function updatePrompter(t, force = false) {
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
            el.firstChild.textContent = i === next && now < 0 && label ? label : api.tc(lines[i].start);
        });
        if (focus !== shownIndex && lineEls[focus]) {
            const box = $('prompter'), el = lineEls[Math.max(0, focus)];
            box.scrollTo({ top: Math.max(0, el.offsetTop - box.clientHeight * 0.28), behavior: force ? 'auto' : 'smooth' });
        }
        shownIndex = focus; shownState = label;
    }

    // ---------- takes ----------
    let takes = [], gone = new Map();
    const mine = new Audio(); mine.preload = 'auto'; mine.id = 'mine-audio'; mine.hidden = true; document.body.append(mine);
    let mineId = null;
    async function loadTakes() {
        try {
            const r = await vkFetch('/__vk/takes?' + new URLSearchParams({ page: api.page }), { cache: 'no-store' });
            if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
            takes = (await r.json()).takes;
            serverOk = true;
        } catch (e) {
            serverOk = false;
            say(msg('record.offline', e.message), true);
        }
        renderTakes();
    }
    let serverOk = true;
    const live = () => takes.filter(t => t.status !== 'discarded');
    function renderTakes() {
        const list = $('takes'); list.replaceChildren();
        const rows = live().sort((a, b) => a.start - b.start);
        $('takes-count').textContent = rows.length ? String(rows.length) : '';
        mineBtn.hidden = !rows.length; setListen(listen);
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
        // Lanes for the timeline drawer: overlapping takes stack into extra lanes, newest on top.
        const lanes = [];
        for (const take of [...rows].sort((a, b) => a.start - b.start)) {
            let lane = lanes.find(l => l.at(-1).end <= take.start + 1e-3);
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
    function audition(take) { setListen(true); api.pause(); api.seek(take.start); api.play(); }
    // The take just recorded: the place to judge it and throw it away or redo it.
    let lastId = null, lastGone = null;
    function renderLast() {
        const bar = $('rec-last');
        const take = lastId && takes.find(t => t.id === lastId);
        bar.replaceChildren();
        if (lastGone) {
            bar.hidden = false;
            const what = node('span', null, 'what'); what.append(msg('record.removed'), node('b', lastGone.duration.toFixed(1) + msg('time.unit')), lastGone.redo ? msg('record.rewound') : '');
            const undo = node('button', msg('undo')); undo.onclick = () => { const t = lastGone; lastGone = null; lastId = t.id; update(t, { status: 'new' }); };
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
    async function discardLast(take, redo) {
        api.pause();
        await update(take, { status: 'discarded' });
        gone.delete(take.id);   // the bar above offers the undo; no second placeholder in the list
        lastGone = { ...take, redo }; lastId = null;
        if (redo) api.seek(take.from ?? take.start);
        renderTakes();
    }
    async function update(take, change) {
        try {
            const r = await vkFetch('/__vk/takes/update', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ page: api.page, id: take.id, ...change }) });
            const body = await r.json();
            if (!r.ok) throw new Error(body.error);
            if (change.status === 'discarded') gone.set(take.id, body);
            if (mineId === take.id) { mine.pause(); mineId = null; }
            await loadTakes();
        } catch (e) { say(msg('record.updateFailed') + e.message, true); }
    }
    let curTake = null;
    function markCurrentTake(t) {
        const hit = live().filter(x => x.start <= t && x.end > t).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] || null;
        if (hit?.id === curTake) return;
        curTake = hit?.id || null;
        for (const el of $('takes').querySelectorAll('.take[data-id]')) el.classList.toggle('cur', el.dataset.id === curTake);
    }
    // Plays the newest take under the playhead, kept in step with the film clock.
    function monitor(t) {
        markCurrentTake(t);
        if (!listen || state !== 'idle') { if (!mine.paused) mine.pause(); return; }
        const take = live().filter(x => x.start <= t && x.end > t + 0.05).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
        if (!take) { if (!mine.paused) mine.pause(); return; }
        if (mineId !== take.id) { mineId = take.id; mine.src = take.url; }
        mine.playbackRate = api.rate();
        const want = t - take.start;
        if (mine.paused) { if (mine.readyState >= 1) mine.currentTime = want; mine.play().catch(() => {}); }
        else if (Math.abs(mine.currentTime - want) > 0.08) mine.currentTime = want;
    }
    mine.addEventListener('loadedmetadata', () => { if (api.playing() && mineId) { const take = takes.find(x => x.id === mineId); if (take) mine.currentTime = Math.max(0, api.current() - take.start); } });

    // ---------- microphone ----------
    let stream = null, ctx = null, worklet = null, analyser = null, meterRaf = 0, settings = {};
    async function listDevices() {
        try {
            const devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput');
            const sel = $('rec-device'), keep = sel.value || store.get('mic', '');
            sel.replaceChildren(new Option(msg('record.default'), ''), ...devices.filter(d => d.deviceId && d.deviceId !== 'default').map(d => new Option(d.label || msg('record.device') + d.deviceId.slice(0, 6), d.deviceId)));
            if ([...sel.options].some(o => o.value === keep)) sel.value = keep;
        } catch {}
    }
    $('rec-device').onchange = async e => { store.set('mic', e.target.value); closeMic(); if (state === 'idle') { try { await openMic(); say(msg('record.switched')); } catch (err) { say(msg('record.openFailed') + err.message, true); } } };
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
        const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
        await ctx.audioWorklet.addModule(url); URL.revokeObjectURL(url);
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
        for (const id of ['rec-meter', 'rec-badge-meter']) { const c = $(id); c.getContext('2d').clearRect(0, 0, c.width, c.height); }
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
            for (const id of ['rec-meter', 'rec-badge-meter']) {
                const c = $(id), g = c.getContext('2d');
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
    let state = 'idle', chunks = [], firstCtx = null, pairs = [], from = 0, savedRate = 1, savedMuted = false, flushed = null, countdownAbort = null;
    function onWorklet(e) {
        if (e.data.first != null) firstCtx = e.data.first;
        else if (e.data.pcm) chunks.push(e.data.pcm);
        else if (e.data.done) flushed?.();
    }
    function setUi() {
        const on = state === 'recording' || state === 'countdown';
        recBtn.classList.toggle('on', on);
        recBtn.querySelector('span').textContent = state === 'recording' ? msg('record.stop') : state === 'countdown' ? msg('cancel') : msg('record.tab');
        $('rec-start').classList.toggle('on', on);
        $('rec-start').querySelector('span').textContent = state === 'recording' ? msg('record.stopSave') : state === 'countdown' ? msg('cancel') : state === 'saving' ? msg('saving') : msg('record.start');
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
        try { await openMic(); } catch (e) { state = 'idle'; setUi(); say(msg('record.openFailed') + (e.name === 'NotAllowedError' ? msg('record.permission') : e.message), true); return; }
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
        worklet.port.postMessage('start');
        state = 'recording'; setUi();
        // Animation frames stop in a background tab; a timer keeps the clock pairs coming.
        clearInterval(sampler); sampler = setInterval(() => { if (api.playing()) sample(api.filmTime()); }, 40);
        say(msg('record.live'));
        api.play();
    }
    function cancelCountdown() {
        if (state !== 'countdown') return;
        countdownAbort?.abort(); countdownAbort = null;
        $('rec-count').hidden = true; state = 'idle'; setUi(); say(msg('record.cancelled'));
    }
    function sample(t) {
        if (state !== 'recording' || firstCtx == null || !ctx) return;
        const perf = performance.now() / 1000;
        pairs.push({ perf, ctx: ctx.currentTime, film: t });
        const secs = Math.max(0, t - from);
        $('rec-time').textContent = api.tc(secs).slice(0, -1);
        if (api.rate() !== 1) stop(msg('record.speed'));
    }
    async function stop(reason) {
        if (state !== 'recording') return;
        clearInterval(sampler);
        state = 'saving'; setUi(); say(msg('record.saving'));
        if (api.playing()) api.pause();
        await new Promise(resolve => { flushed = resolve; worklet?.port.postMessage('stop'); setTimeout(resolve, 1500); });
        flushed = null;
        if (savedRate !== 1) api.setRate(savedRate);
        setFilmMuted(savedMuted, false);
        try {
            const sr = ctx.sampleRate;
            const moving = pairs.filter(p => p.film > from + 0.05);
            if (firstCtx == null || moving.length < 5) throw new Error(msg('record.short'));
            // ctx clock ↔ wall clock ↔ film clock. The mic sample at context time c was captured inputLatency earlier.
            const ctxToPerf = median(pairs.map(p => p.perf - p.ctx));
            const perfToFilm = median(moving.map(p => p.film - p.perf));
            const latency = Number.isFinite(settings.latency) ? settings.latency : 0;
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
            const r = await vkFetch('/__vk/takes?' + new URLSearchParams({ page: api.page }), { method: 'POST', headers: { 'content-type': 'audio/wav', 'x-vk-take': encodeURIComponent(JSON.stringify(meta)) }, body: wav24(pcm, sr) });
            const body = await r.json();
            if (!r.ok) throw new Error(body.error || 'HTTP ' + r.status);
            lastId = body.id; lastGone = null;
            state = 'idle'; await loadTakes(); setUi();
            say((reason ? reason + ' · ' : '') + msg('record.success', body.duration.toFixed(1), api.tc(body.start)));
        } catch (e) {
            state = 'idle'; setUi(); say(msg('record.failed') + e.message, true);
        }
        chunks = []; pairs = [];
    }
    function toggle() {
        if (state === 'idle') start();
        else if (state === 'countdown') cancelCountdown();
        else if (state === 'recording') stop();
    }
    recBtn.onclick = toggle; $('rec-start').onclick = toggle;
    addEventListener('vk-record-toggle', toggle);
    addEventListener('keydown', e => { if (state === 'countdown' && (e.key === 'Escape' || e.code === 'Space')) { e.preventDefault(); e.stopImmediatePropagation(); cancelCountdown(); } }, true);
    api.hooks.pause.push(() => { mine.pause(); if (state === 'recording') stop(); });
    api.hooks.seek.push(() => { if (state === 'recording') stop(msg('record.seek')); else if (state === 'countdown') cancelCountdown(); mine.pause(); });
    api.hooks.tick.push(t => { sample(t); monitor(t); updatePrompter(t); });
    addEventListener('beforeunload', e => { if (state === 'recording' || state === 'saving') { e.preventDefault(); e.returnValue = ''; } });

    // Paused stepping and seeking update the prompter too.
    let lastSeen = -1;
    setInterval(() => {
        const t = api.current();
        if (t !== lastSeen) { lastSeen = t; if (!api.playing()) { updatePrompter(t); markCurrentTake(t); if (state === 'idle' && serverOk) setUi(); } }
    }, 150);
    setInterval(() => { if (!document.hidden && api.inspector.current() === 'record' && state === 'idle') loadTakes(); }, 6000);
    setUi();
    loadPrompter(); loadTakes();
    if (new URLSearchParams(location.search).get('panel') === 'record') api.inspector.tab('record');
}
