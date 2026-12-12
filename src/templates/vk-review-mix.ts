import { errorMessage } from './vk-review-dom.js';
import type { ReviewData } from '../types/review.js';
import type { Gains } from '../types/project.js';
import { msg, htmlText } from './vk-review-i18n.mjs';
// Audition is local to this tab. Only an explicit save or reset changes the cut.
export function mountMixEditor(panel: HTMLElement, profile: NonNullable<ReviewData['mixEditor']>, audition: (src: string) => void) {
    type Values = Pick<Gains, 'voiceDb' | 'musicDb'>;
    type Saved = Gains & { url: string };
    panel.innerHTML = `
        <h3>${htmlText('mix.title')}</h3>
        <div class="mix-modes" role="group" aria-label="${htmlText('mix.tracks')}">
            <button id="mix-mode-edited">${htmlText('mix.edited')}</button><button id="mix-mode-original">${htmlText('mix.original')}</button>
            <button id="mix-mode-voice">${htmlText('mix.voice')}</button><button id="mix-mode-music">${htmlText('mix.music')}</button>
        </div>
        <div class="mix-gain"><label for="mix-voice-db">${htmlText('track.vocals')}</label>
            <input type="range" id="mix-voice-db" min="-24" max="0" step="1" value="0"><output for="mix-voice-db" id="mix-voice-value">0 dB</output></div>
        <div class="mix-gain"><label for="mix-music-db">${htmlText('track.music')}</label>
            <input type="range" id="mix-music-db" min="-24" max="0" step="1" value="0"><output for="mix-music-db" id="mix-music-value">0 dB</output></div>
        <div class="mix-actions"><button id="mix-discard" class="ghost">${htmlText('mix.discard')}</button><button id="mix-reset" class="ghost">${htmlText('mix.reset')}</button><button id="mix-save" class="primary">${htmlText('save')}</button></div>
        <div id="mix-status" role="status"></div><button id="mix-reload" hidden>${htmlText('mix.reload')}</button>`;

    const field = (id: string) => panel.querySelector<HTMLInputElement | HTMLButtonElement>('#mix-' + id)!;
    const endpoints: Record<string, string> = { original: profile.originalUrl, voice: profile.voiceUrl, music: profile.musicUrl };
    const modes = ['edited', ...Object.keys(endpoints)];
    const base = '/__vk/mix?' + new URLSearchParams({ id: profile.id });
    const tracks = ['voice', 'music'] as const;
    const gains = () => ({ voiceDb: Number(field('voice-db').value), musicDb: Number(field('music-db').value) });
    const equal = (a: Values | null, b: Values | null) => !!a && !!b && a.voiceDb === b.voiceDb && a.musicDb === b.musicDb;
    const neutral = { voiceDb: 0, musicDb: 0 };
    const status = (text = "") => { field('status').textContent = text; };

    let saved: Saved | null = null, prepared: Saved | null = null;
    let mode = 'edited', pendingTimer = 0, preparing = false, writing = false, conflict = false;
    // Avoid generating an intermediate mix for every key repeat or rapid change.
    let previewVersion = 0, queued = false;
    function controls() {
        const disabled = writing || !saved;
        const changed = !equal(saved, gains());
        for (const track of tracks) {
            const slider = field(track + '-db');
            slider.disabled = disabled;
            field(track + '-value').textContent = slider.value + ' dB';
            slider.setAttribute('aria-valuetext', slider.value + ' dB');
        }
        for (const key of modes) {
            const button = field('mode-' + key);
            button.disabled = disabled;
            button.setAttribute('aria-pressed', String(mode === key));
        }
        field('save').disabled = disabled || !changed || conflict;
        field('discard').disabled = disabled || !changed;
        field('reset').disabled = disabled || conflict || (equal(saved, neutral) && !changed);
        panel.dispatchEvent(new CustomEvent('mixstate', { detail: { changed: !!saved && changed } }));
    }
    function setGains(values: Values) {
        for (const track of tracks) field(track + '-db').value = String(values[track === 'voice' ? 'voiceDb' : 'musicDb']);
    }
    async function request(values?: Values, preview = false): Promise<Saved> {
        const response = await window.vkFetch(base + (preview ? '&preview=1' : ''), {
            method: values ? 'POST' : 'GET',
            cache: 'no-store',
            headers: values ? { 'content-type': 'application/json' } : {},
            body: values ? JSON.stringify({ ...values, revision: saved!.revision }) : undefined,
        });
        if (!response.ok) {
            if (response.status === 409) {
                conflict = true;
                field('reload').hidden = false;
                throw new Error(msg('mix.conflict'));
            }
            throw new Error(msg('mix.request', response.status));
        }
        const result = await response.json();
        if (!Number.isFinite(result.voiceDb) || !Number.isFinite(result.musicDb) || !result.url || result.revision == null) {
            throw new Error(msg('mix.readFailed'));
        }
        return result;
    }
    function cancelPreview() {
        clearTimeout(pendingTimer);
        queued = false;
        previewVersion++;
    }
    function showEditState() {
        status(equal(saved, gains()) ? msg('mix.savedLevels') : msg('mix.preview'));
    }
    function queuePreview() {
        cancelPreview();
        mode = 'edited';
        controls();
        const draft = gains();
        const ready = [saved, prepared].find(mix => equal(mix, draft));
        if (ready || equal(draft, neutral)) {
            audition(ready?.url || profile.originalUrl);
            showEditState();
            return;
        }
        status(msg('mix.preparing'));
        pendingTimer = window.setTimeout(() => { queued = true; prepare(); }, 220);
    }
    async function prepare() {
        if (!queued || preparing || writing || mode !== 'edited') return;
        queued = false;
        preparing = true;
        const version = previewVersion;
        try {
            const mix = await request(gains(), true);
            if (version === previewVersion) {
                prepared = mix;
                audition(mix.url);
                showEditState();
            }
        } catch (error) {
            if (version === previewVersion) status(errorMessage(error));
        } finally {
            preparing = false;
            controls();
            if (queued && !conflict) prepare();
        }
    }
    function selectMode(next: string) {
        if (next === 'edited') { queuePreview(); return; }
        cancelPreview();
        mode = next;
        audition(endpoints[next]);
        controls();
        status(next === 'original' ? msg('mix.originalPreview') : msg('mix.stemsPreview'));
    }
    async function load() {
        cancelPreview();
        writing = true;
        field('reload').hidden = true;
        controls();
        status(msg('mix.loading'));
        try {
            saved = await request();
            conflict = false;
            mode = 'edited';
            setGains(saved!);
            audition(saved.url);
            showEditState();
        } catch (error) {
            field('reload').hidden = false;
            status(errorMessage(error));
        } finally { writing = false; controls(); }
    }
    async function save(values: Values) {
        cancelPreview();
        writing = true;
        controls();
        status(msg('mix.saving'));
        try {
            saved = await request(values);
            setGains(saved!);
            mode = 'edited';
            audition(saved.url);
            status(equal(saved, neutral) ? msg('mix.restored') : msg('mix.saved'));
        } catch (error) {
            status(errorMessage(error));
        } finally { writing = false; controls(); }
    }
    for (const key of modes) field('mode-' + key).onclick = () => selectMode(key);
    for (const track of tracks) {
        const slider = field(track + '-db');
        slider.oninput = () => { cancelPreview(); controls(); status(msg('mix.release')); };
        slider.onchange = queuePreview;
    }
    field('save').onclick = () => save(gains());
    field('discard').onclick = () => { setGains(saved!); queuePreview(); };
    field('reset').onclick = () => save(neutral);
    field('reload').onclick = load;
    load();
}
