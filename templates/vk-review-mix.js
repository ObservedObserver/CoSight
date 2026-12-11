// Audition is local to this tab. Only an explicit save or reset changes the cut.
export function mountMixEditor(panel, profile, audition) {
    panel.innerHTML = `
        <h3>分轨试听与音量</h3>
        <div class="mix-modes" role="group" aria-label="试听音轨">
            <button id="mix-mode-edited">调整后</button><button id="mix-mode-original">原混音</button>
            <button id="mix-mode-voice">只听人声</button><button id="mix-mode-music">只听配乐</button>
        </div>
        <div class="mix-gain"><label for="mix-voice-db">人声</label>
            <input type="range" id="mix-voice-db" min="-24" max="0" step="1" value="0"><output for="mix-voice-db" id="mix-voice-value">0 dB</output></div>
        <div class="mix-gain"><label for="mix-music-db">配乐</label>
            <input type="range" id="mix-music-db" min="-24" max="0" step="1" value="0"><output for="mix-music-db" id="mix-music-value">0 dB</output></div>
        <div class="mix-actions"><button id="mix-discard" class="ghost">撤销调整</button><button id="mix-reset" class="ghost">恢复原混音</button><button id="mix-save" class="primary">保存</button></div>
        <div id="mix-status" role="status"></div><button id="mix-reload" hidden>重新读取设置</button>`;

    const field = id => panel.querySelector('#mix-' + id);
    const endpoints = { original: profile.originalUrl, voice: profile.voiceUrl, music: profile.musicUrl };
    const modes = ['edited', ...Object.keys(endpoints)];
    const base = '/__vk/mix?' + new URLSearchParams({ id: profile.id });
    const tracks = ['voice', 'music'];
    const gains = () => ({ voiceDb: Number(field('voice-db').value), musicDb: Number(field('music-db').value) });
    const equal = (a, b) => a && b && a.voiceDb === b.voiceDb && a.musicDb === b.musicDb;
    const neutral = { voiceDb: 0, musicDb: 0 };
    const status = text => { field('status').textContent = text; };

    let saved = null, prepared = null;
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
    function setGains(values) {
        for (const track of tracks) field(track + '-db').value = values[track + 'Db'];
    }
    async function request(values, preview = false) {
        const response = await vkFetch(base + (preview ? '&preview=1' : ''), {
            method: values ? 'POST' : 'GET',
            cache: 'no-store',
            headers: values ? { 'content-type': 'application/json' } : {},
            body: values ? JSON.stringify({ ...values, revision: saved.revision }) : undefined,
        });
        if (!response.ok) {
            if (response.status === 409) {
                conflict = true;
                field('reload').hidden = false;
                throw new Error('另一页已保存新版音量。请重新读取设置后再调整。');
            }
            throw new Error('混音请求失败（HTTP ' + response.status + '），请重试。');
        }
        const result = await response.json();
        if (!Number.isFinite(result.voiceDb) || !Number.isFinite(result.musicDb) || !result.url || result.revision == null) {
            throw new Error('无法读取混音设置，请确认预览服务已更新。');
        }
        return result;
    }
    function cancelPreview() {
        clearTimeout(pendingTimer);
        queued = false;
        previewVersion++;
    }
    function showEditState() {
        status(equal(saved, gains()) ? '已保存的音量' : '试听中 · 尚未保存');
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
        status('正在准备试听，完成后切换…');
        pendingTimer = setTimeout(() => { queued = true; prepare(); }, 220);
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
            if (version === previewVersion) status(error.message);
        } finally {
            preparing = false;
            controls();
            if (queued && !conflict) prepare();
        }
    }
    function selectMode(next) {
        if (next === 'edited') { queuePreview(); return; }
        cancelPreview();
        mode = next;
        audition(endpoints[next]);
        controls();
        status(next === 'original' ? '正在试听原混音' : '正在试听原始分轨');
    }
    async function load() {
        cancelPreview();
        writing = true;
        field('reload').hidden = true;
        controls();
        status('正在读取音量…');
        try {
            saved = await request();
            conflict = false;
            mode = 'edited';
            setGains(saved);
            audition(saved.url);
            showEditState();
        } catch (error) {
            field('reload').hidden = false;
            status(error.message);
        } finally { writing = false; controls(); }
    }
    async function save(values) {
        cancelPreview();
        writing = true;
        controls();
        status('正在保存音量…');
        try {
            saved = await request(values);
            setGains(saved);
            mode = 'edited';
            audition(saved.url);
            status(equal(saved, neutral) ? '已恢复原混音' : '音量已保存，代理片和导出将采用此设置');
        } catch (error) {
            status(error.message);
        } finally { writing = false; controls(); }
    }
    for (const key of modes) field('mode-' + key).onclick = () => selectMode(key);
    for (const track of tracks) {
        const slider = field(track + '-db');
        slider.oninput = () => { cancelPreview(); controls(); status('松开后试听'); };
        slider.onchange = queuePreview;
    }
    field('save').onclick = () => save(gains());
    field('discard').onclick = () => { setGains(saved); queuePreview(); };
    field('reset').onclick = () => save(neutral);
    field('reload').onclick = load;
    load();
}
