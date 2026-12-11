/** Timeline inspection and optional project-specific audio controls. */
export function mountInspector(api) {
    const $ = id => document.getElementById(id);
    const node = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
    const side = $('side'), notesPane = node('div'); notesPane.id = 'notes-pane';
    for (const child of [...side.children]) notesPane.append(child);
    const tabs = node('div'); tabs.id = 'side-tabs'; tabs.setAttribute('role', 'tablist');
    const inspectTab = node('button', '详情'), notesTab = node('button');
    notesTab.innerHTML = '意见<em id="notes-count"></em>';
    inspectTab.id = 'inspect-tab'; notesTab.id = 'notes-tab';
    for (const b of [notesTab, inspectTab]) { b.setAttribute('role', 'tab'); tabs.append(b); }
    const pane = node('section'); pane.id = 'inspect-pane';
    pane.innerHTML = '<div class="inspect-heading">此刻<span id="now-time"></span></div><div id="active-clips"></div>'
        + '<div class="inspect-heading">选中片段</div><div id="selection-hint" class="detail-empty">点「此刻」里的一行或时间线上的片段，查看台词、时间和来源。</div><div id="clip-detail"></div>'
        + '<details id="project-info"><summary>工程信息<span id="info-count"></span></summary><div id="project-title">视频组装</div><div id="mix-summary" class="inspect-caption"></div><div id="inspect-status" role="status"></div>'
        + '<div class="inspect-heading">主要合成层 · 从上到下</div><ol id="layer-list"></ol><p id="layer-description" class="inspect-caption"></p></details>';
    side.append(tabs, pane, notesPane);
    $('notes-count').textContent = api.notes?.().length || '';
    // Side panes by name; other modules (the recorder) add theirs through the returned addTab.
    const panes = new Map([['notes', [notesTab, notesPane]], ['inspect', [inspectTab, pane]]]);
    let currentTab = 'notes';
    function tab(which) {
        currentTab = which;
        for (const [name, [button, body]] of panes) { body.hidden = name !== which; button.setAttribute('aria-selected', String(name === which)); }
        dispatchEvent(new CustomEvent('vk-side-tab', { detail: which }));
    }
    inspectTab.onclick = () => tab('inspect'); notesTab.onclick = () => tab('notes'); tab('notes');
    // M must still take the reviewer straight to a note, even with details open.
    addEventListener('keydown', e => { if ((e.key === 'm' || e.key === 'M') && !['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) { tab('notes'); $('text').focus(); } });

    const assembly = node('section'); assembly.id = 'assembly'; assembly.setAttribute('aria-label', '只读组装时间线');
    const zoomSteps = [1, 2, 4, 8, 16, 32, 64, 128, 256];
    assembly.innerHTML = `
      <div id="assembly-toolbar">
        <button id="assembly-collapse" class="tbtn" aria-expanded="false"><span class="car">▴</span> 时间线</button>
        <span id="assembly-summary"></span>
        <span id="assembly-note" hidden></span>
        <div class="timeline-tools" role="group" aria-label="时间线缩放">
          <button id="timeline-zoom-out" aria-label="缩小时间线" title="缩小时间线">−</button>
          <select id="timeline-zoom" aria-label="时间线倍率">
            ${zoomSteps.map(scale => `<option value="${scale}">${scale}×</option>`).join('')}
          </select>
          <button id="timeline-zoom-in" aria-label="放大时间线" title="放大时间线">＋</button>
          <button id="timeline-fit" title="缩放以显示全片">全片</button>
        </div>
        <span id="timeline-span"></span>
        <input id="assembly-search" type="search" placeholder="搜索台词、镜头或录音" aria-label="搜索台词、镜头或录音">
        <button id="thumbs-action" class="tbtn" hidden></button>
        <button id="locate-playhead">回到播放头</button>
      </div>
      <div id="search-results" aria-live="polite" hidden></div>
      <div id="assembly-grid"><div id="lane-labels"></div><div id="timeline-scroll"><div id="timeline-space"><canvas id="assembly-canvas" tabindex="0" role="slider" aria-label="组装时间线，使用左右方向键逐帧定位" aria-valuemin="0"></canvas></div></div></div>
`;
    document.body.append(assembly);
    // The timeline is a drawer under the picture: closed by default so the picture gets the room; T toggles it.
    const DRAWER_KEY = 'vk-review:timeline-open';
    let drawerOpen = false;
    function setDrawer(open, remember = true) {
        drawerOpen = open;
        document.body.classList.toggle('timeline-open', open);
        for (const id of ['timeline-toggle', 'assembly-collapse']) $(id).setAttribute('aria-expanded', String(open));
        $('assembly-collapse').querySelector('.car').textContent = open ? '▾' : '▴';
        if (remember) try { localStorage.setItem(DRAWER_KEY, open ? '1' : '0'); } catch {}
        resize(); if (open) locate(); api.fit();
    }
    $('timeline-toggle').hidden = false;
    $('timeline-toggle').onclick = () => setDrawer(!drawerOpen);
    $('assembly-collapse').onclick = () => setDrawer(!drawerOpen);

    const scroll = $('timeline-scroll'), space = $('timeline-space'), canvas = $('assembly-canvas');
    const RULER = 28;
    // Lanes are as tall as what they show: a thin strip for chapters and text layers, room for a waveform or a filmstrip.
    const LANE_H = { chapter: 26, shot: 46, voice: 52, take: 52, music: 38, text: 28, marker: 28, diff: 24 };
    let tracks = [], flat = [], selected = null, zoom = 1, width = 1, audioData = null, dataWarning = '', seenDirector = null, seenDetails = null, seenError = null;
    let activeKey = '', dirty = true, lastT = -1, mounted = false, seenExtra, seenAuto;
    let stems = null, strip = null, tops = [], heights = [], basic = false, soloUrl = '';
    const laneH = tr => tr.kind === 'shot' && strip?.images.some(Boolean) ? 68 : LANE_H[tr.kind] ?? 46;
    const lanesBottom = () => tops.length ? tops.at(-1) + heights.at(-1) : RULER;
    function layoutLanes() {
        tops = []; heights = [];
        let y = RULER;
        for (const tr of tracks) { const h = laneH(tr); tops.push(y); heights.push(h); y += h; }
    }
    const rowAt = y => tops.findIndex((top, i) => y >= top && y < top + heights[i]);

    const limit = () => api.total() || 1;
    const xAt = t => t / limit() * width - scroll.scrollLeft;
    const fromX = x => Math.max(0, Math.min(limit(), (x + scroll.scrollLeft) / width * limit()));
    const clean = s => String(s ?? '').replace(/[{}]/g, '');

    function rebuild() {
        const d = api.director(); if (!d) return;
        const info = api.details();
        seenDirector = d; seenDetails = info; seenError = api.error();
        const factor = d.fps / api.fps();
        const sourceTime = t => (Number(t) + Number(d.lead || 0)) * factor;
        basic = !info?.tracks;
        let sourceTracks = info?.tracks || [{ id: 'cuts', label: '切点区间', kind: 'shot', clips: [0, ...(d.cuts || [])].map((start, i, a) => ({ id: `cut-${i}`, label: `片段 ${i + 1}`, start, end: a[i + 1] ?? d.totalFrames / d.fps, kind: 'shot', context: '工程未提供镜头名称；此区间来自现有切点。' })) }];
        // A project that lists its voice segments in video-kit.json (review.profiles) keeps that lane; the page's own
        // voice lines are the fallback every film has.
        if (audioData?.tracks?.some(t => t.kind === 'voice')) sourceTracks = sourceTracks.filter(t => !(t.kind === 'voice' && t.auto));
        tracks = sourceTracks.map(tr => ({ ...tr, clips: tr.clips.map(c => ({ ...c, sourceStart: c.start, sourceEnd: c.end, start: sourceTime(c.start), end: sourceTime(c.end) })) }));
        tracks.push(...(audioData?.tracks || []), ...(api.extraTracks?.() || []));
        attachStems(factor, Number(d.lead || 0));
        seenExtra = api.extraVersion?.(); seenAuto = api.auto?.();
        const order = { diff: -2, chapter: -1, shot: 0, voice: 1, take: 2, music: 3, text: 4, marker: 5 };   // changes since the last round on top
        tracks.sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9));
        tracks = tracks.map(tr => ({ ...tr, clips: tr.clips.filter(c => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start).map(c => ({ ...c, trackId: tr.id, trackLabel: tr.label, key: `${tr.id}:${c.id}` })) }));
        flat = tracks.flatMap(tr => tr.clips);
        selected = selected ? flat.find(c => c.key === selected.key) || null : null;
        $('project-title').textContent = info?.title || '视频组装';
        if (info?.title) document.title = info.title + ' · CoSight 审片';
        const voiceCount = flat.filter(c => c.kind === 'voice').length;
        const shotCount = tracks.find(t => t.kind === 'shot')?.clips.length || 0;
        const mix = audioData?.mix;
        $('mix-summary').textContent = `${shotCount} 个镜头区间 · ${voiceCount} 段配音 · ${api.tc(api.total())}${mix?.lufs != null ? ` · 原混音 ${mix.lufs} LUFS` : ''}`;
        $('assembly-summary').textContent = `${shotCount} 个镜头${voiceCount ? ` · ${voiceCount} 段配音` : ''}${tracks.some(t => t.kind === 'music') ? ' · 配乐' : ''} · 按 T 展开`;
        // The "not wired" messages of the explicit route do not apply once the page's own modules filled the timeline.
        const wired = tracks.some(t => t.kind === 'voice');
        const warnings = [...(audioData?.warnings || []).filter(w => !(wired && /尚未接入/.test(w))), wired ? '' : dataWarning, ...(stems?.warnings || []), ...(info?.problems || [])];
        if (api.error()) warnings.push('画面组装详情加载失败；已显示基础切点。');
        const auto = api.auto?.();
        const note = $('assembly-note');
        note.hidden = !basic;
        if (basic) {
            note.textContent = '只有切点' + (auto?.reason ? ' · ' + auto.reason : auto ? '' : ' · 预览服务还没更新，重启后可显示镜头名');
            note.title = '这条时间线只按切点分段。工程按约定导出 SHOTS / CHAPTERS / LINES（见 CoSight 的 SKILL.md）后，会自动显示镜头名、章节、配音和字幕。';
            warnings.push('时间线只有切点：' + (auto?.reason || '预览服务启动时的 CoSight 插件还不支持自动读取，重启预览服务即可。'));
        }
        if (mix?.duration && Math.abs(mix.duration - api.total()) > .5) warnings.push('混音报告时长与画面相差超过 0.5 秒，请确认是否使用同一版本。');
        $('inspect-status').textContent = warnings.filter(Boolean).join('\n');
        $('info-count').textContent = warnings.filter(Boolean).length ? warnings.filter(Boolean).length + ' 条提示' : '';
        $('layer-description').textContent = info?.description || '仍可使用原有播放、逐帧定位和审片意见。';
        $('layer-list').replaceChildren(...(info?.layers || []).map(l => { const li = node('li'); li.append(node('strong', l.label), node('small', l.source)); return li; }));
        layoutLanes();
        $('lane-labels').replaceChildren(node('div', '成片时间', 'lane-ruler'), ...tracks.map((t, i) => {
            const e = node('div', t.label, 'lane-label' + (heights[i] < 40 ? ' slim' : '')); e.style.height = heights[i] + 'px';
            const count = t.kind === 'music' && t.clips.length === 1 ? (t.clips[0].label || '') : `${t.clips.length} ${t.kind === 'marker' ? '段编排' : t.kind === 'voice' ? '句' : t.kind === 'chapter' ? '章' : '个'}`;
            e.append(node('small', count)); e.title = t.label + ' · ' + count;
            const stem = t.kind === 'music' ? stems?.music : t.kind === 'voice' && t.auto ? stems?.voice : null;
            if (stem && Math.abs(factor - 1) < 1e-6 && api.auditionSource && api.audioSrc) {
                const url = '/' + stem.file.split('/').map(encodeURIComponent).join('/');
                const solo = node('button', '独听', 'solo'); solo.title = '只听这一条的原始素材（电平未经混音）；再点一次回到混音';
                solo.setAttribute('aria-pressed', String(soloUrl === url));
                solo.onclick = () => { soloUrl = soloUrl === url ? '' : url; try { api.auditionSource(soloUrl || api.audioSrc); } catch {} rebuild(); };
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
        showSelection(); search(); mounted = true;
    }

    // Waveforms for the page's voice lines and the music lane, from the stems the server found beside the mix.
    function slicePeaks(wave, from, to) {
        const rate = wave.peaks.length / wave.duration;
        const a = Math.max(0, Math.floor(from * rate)), b = Math.min(wave.peaks.length, Math.ceil(to * rate));
        return b > a ? wave.peaks.slice(a, b) : null;
    }
    function attachStems(factor, lead) {
        if (!stems) return;
        const voice = tracks.find(t => t.kind === 'voice' && t.auto);
        if (voice) for (const c of voice.clips) {
            // the voice stem runs on the page clock, the mix on the film clock
            const peaks = stems.voice ? slicePeaks(stems.voice.wave, c.sourceStart + lead, c.sourceEnd + lead) : stems.mix ? slicePeaks(stems.mix.wave, c.start, c.end) : null;
            if (peaks) c.wave = { duration: c.end - c.start, peaks };
        }
        if (voice && !stems.voice && stems.mix) voice.label += ' · 混音波形';
        if (stems.music && !tracks.some(t => t.kind === 'music')) {
            const end = Math.min(limit(), stems.music.wave.duration * factor);
            const name = stems.music.file.split('/').pop();
            tracks.push({ id: 'music', label: '配乐', kind: 'music', clips: [{ id: 'music-bed', label: name, kind: 'music', start: 0, end, source: stems.music.file,
                wave: { duration: end, peaks: stems.music.wave.peaks },
                context: '按文件名约定找到的配乐底轨；电平以混音为准。' + (stems.music.choices ? ' 同版本还有：' + stems.music.choices.filter(f => f !== stems.music.file).join('、') : '') }] });
        }
    }
    async function loadStems() {
        if (!api.audioSrc) return;
        try {
            const r = await vkFetch('/__vk/stems?' + new URLSearchParams({ audio: api.audioSrc }), { cache: 'no-store' });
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
    function showThumbs(data) {
        const action = $('thumbs-action'), index = data.index;
        action.hidden = false;
        action.disabled = data.status === 'building';
        action.textContent = data.status === 'building' ? '正在生成缩略图…' : !index ? '生成缩略图' : data.stale ? '缩略图是旧版 · 更新' : '';
        action.title = '在镜头轨里每隔几秒放一张小画面。生成一次约半分钟，在后台进行。';
        if (!action.textContent) action.hidden = true;
        clearTimeout(thumbsTimer);
        if (data.status === 'building') thumbsTimer = setTimeout(loadThumbs, 2500);
        if (!index?.urls?.length) return;
        const key = index.generatedAt + index.urls.join();
        if (key === thumbsSeen) return;
        thumbsSeen = key;
        const next = { ...index, images: index.urls.map(() => null) };
        index.urls.forEach((url, i) => { const img = new Image(); img.onload = () => { next.images[i] = img; if (strip !== next) { strip = next; rebuild(); } dirty = true; }; img.src = url; });
    }
    async function loadThumbs(start = false) {
        try {
            const r = await vkFetch(thumbsUrl(), { method: start ? 'POST' : 'GET', cache: 'no-store' });
            if (!r.ok || !/json/.test(r.headers.get('content-type') || '')) return;
            const data = await r.json();
            if (data.schema === 1) showThumbs(data);
        } catch {}
    }
    $('thumbs-action').onclick = () => loadThumbs(true);
    function drawStrip(g, c, x0, left, right, top, hgt) {
        const th = hgt, tw = th * strip.cell[0] / strip.cell[1];
        const perSheet = strip.perSheet, cols = strip.cols, [cw, ch] = strip.cell;
        const n0 = Math.max(0, Math.floor((left - x0) / tw));
        for (let n = n0, x = x0 + n0 * tw; x < right; n++, x += tw) {
            const k = Math.max(0, Math.min(strip.count - 1, Math.floor(fromX(Math.min(x + tw / 2, xAt(c.end) - 1)) / strip.every)));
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

    function selectClip(c, seek = true) {
        selected = c; showSelection(); tab('inspect'); dirty = true;
        if (seek) { api.seek(Math.max(0, c.start)); locate(c.start); }
    }
    function showSelection() {
        const panel = $('clip-detail'); panel.replaceChildren(); $('selection-hint').hidden = !!selected;
        if (!selected) return;
        const c = selected;
        panel.append(node('h3', `${c.trackLabel} · ${c.id}`));
        panel.append(node('div', c.text || c.label, 'clip-copy'));
        const pair = (label, value) => { if (value == null || value === '') return; const row = node('div', null, 'detail-pair'); row.append(node('span', label), node('span', value)); panel.append(row); };
        pair('成片位置', `${api.tc(c.start)} – ${api.tc(c.end)}`);
        pair('片段长度', `${(c.end - c.start).toFixed(3)} 秒`);
        if (c.speechStart != null) pair('口播范围', `${api.tc(c.speechStart)} – ${api.tc(c.speechEnd)}`);
        if (c.sourceStart != null) pair('源时间', `${api.tc(c.sourceStart)} – ${api.tc(c.sourceEnd)}`);
        pair('录音来源', c.take); pair('接缝', c.seam ? '此片段更换了录音来源' : null);
        pair('所在章节', c.chapter); pair('配音读法', c.say);
        pair('素材 / 代码', c.source); pair('说明', c.context);
        if (c.missingWave) pair('波形', '无法读取；此处按时间表显示');
        const jump = node('button', '定位到片段起点'); jump.onclick = () => { api.seek(c.start); locate(c.start); }; panel.append(jump);
        const fitClip = node('button', '放大到此片段');
        fitClip.onclick = () => zoomToClip(c);
        panel.append(fitClip);
        if (!['take', 'music'].includes(c.kind)) {
            const noteIt = node('button', '对这个片段记意见'); noteIt.id = 'note-on-clip';
            noteIt.title = '意见会带上这个片段的名字、时间范围和源文件';
            noteIt.onclick = () => dispatchEvent(new CustomEvent('vk-note-target', { detail: { track: c.trackId, kind: c.kind, kindLabel: c.trackLabel, id: c.id, label: clean(c.text || c.label).slice(0, 60), source: c.source || '', start: c.start, end: c.end } }));
            panel.append(noteIt);
        }
        if (api.canNote?.() && !basic) editControls(panel, c);
        for (const button of api.clipActions?.(c) || []) panel.append(button);   // e.g. 试听 / 删除 for the user's own takes
    }

    // Proposing a concrete change to the selected clip. Nothing here changes the film: each control hands the page a note
    // that carries the proposal (review-notes.mjs, cleanEdit); the agent applies it in the source and answers the note.
    function propose(c, edit, text, span) {
        dispatchEvent(new CustomEvent('vk-note-edit', { detail: { edit, text, span,
            target: { track: c.trackId, kind: c.kind, kindLabel: c.trackLabel, id: c.id, label: clean(c.text || c.label).slice(0, 60), source: c.source || '', start: c.start, end: c.end } } }));
    }
    function editControls(panel, c) {
        const box = node('div', null, 'edit-box'); box.append(node('div', '提出修改', 'edit-title'));
        const row = (...children) => { const r = node('div', null, 'edit-row'); r.append(...children); box.append(r); return r; };
        const sec = v => (v > 0 ? '+' : '−') + Math.abs(v).toFixed(2) + ' 秒';
        const words = clean(c.text || c.label);
        if (['text', 'chapter', 'voice'].includes(c.kind) && words) {
            const open = node('button', '改文字'), area = node('textarea'), send = node('button', '提交改动', 'primary');
            area.value = words; area.hidden = send.hidden = true; area.rows = 3; area.setAttribute('aria-label', '新的文字');
            open.onclick = () => { area.hidden = send.hidden = false; open.hidden = true; area.focus(); area.select(); };
            area.addEventListener('keydown', e => e.stopPropagation());
            send.onclick = () => { const to = area.value.trim(); if (!to || to === words) { area.focus(); return; }
                propose(c, { type: 'text', track: c.trackId, id: c.id, from: words, to, ...(c.source && { source: c.source }) }, `${c.trackLabel}改为「${to}」`); };
            row(open); box.append(area); row(send);
        }
        if (['shot', 'chapter', 'text'].includes(c.kind)) {
            const edge = (name, key, from) => {
                const b = node('button', name + '改到播放头');
                b.title = '先把播放头停在想要的那一帧，再点这里';
                b.onclick = () => { const to = +api.current().toFixed(3);
                    if (Math.abs(to - from) < .02 || (key === 'start' ? to >= c.end : to <= c.start)) { b.textContent = '播放头要停在新的' + name + '位置'; setTimeout(() => { b.textContent = name + '改到播放头'; }, 1800); return; }
                    propose(c, { type: 'timing', track: c.trackId, id: c.id, [key]: { from, to }, ...(c.source && { source: c.source }) }, `${c.trackLabel} ${c.id} 的${name}改到 ${api.tc(to)}（${sec(to - from)}）`,
                        key === 'start' ? [to, c.end] : [c.start, to]); };
                return b;
            };
            row(edge('起点', 'start', c.start), edge('终点', 'end', c.end));
        }
        if (c.kind === 'voice') {
            const amount = node('input'); amount.type = 'number'; amount.step = '0.1'; amount.value = '0.3'; amount.min = '-5'; amount.max = '5'; amount.setAttribute('aria-label', '停顿变化的秒数');
            amount.addEventListener('keydown', e => e.stopPropagation());
            const send = node('button', '提交');
            send.onclick = () => { const delta = Number(amount.value); if (!Number.isFinite(delta) || !delta) { amount.focus(); return; }
                propose(c, { type: 'gap', after: c.id, delta }, `配音 ${c.id} 之后的停顿 ${sec(delta)}`); };
            row(node('span', '这句之后的停顿'), amount, node('span', '秒'), send);
        }
        if (c.kind === 'music' || c.kind === 'voice') {
            const marked = api.range?.(), track = c.kind === 'music' ? 'music' : 'voice', name = c.kind === 'music' ? '配乐' : '人声';
            if (marked && marked.b > marked.a + .05) {
                const pick = node('select'); pick.setAttribute('aria-label', name + '音量变化');
                for (const db of [-9, -6, -3, 3, 6]) { const o = node('option', (db > 0 ? '+' : '−') + Math.abs(db) + ' dB'); o.value = db; pick.append(o); }
                pick.value = '-3';
                const send = node('button', '提交');
                send.onclick = () => propose(c, { type: 'gain', track, db: Number(pick.value) }, `${api.tc(marked.a)}–${api.tc(marked.b)} 这一段${name} ${Number(pick.value) > 0 ? '+' : '−'}${Math.abs(pick.value)} dB`, [marked.a, marked.b]);
                row(node('span', `标出的这一段${name}`), pick, send);
            } else if (c.kind === 'music') row(node('span', '调某一段的音量：先用 I / O 标出这一段，再选中配乐', 'inspect-caption'));
        }
        if (box.children.length > 1) panel.append(box);
    }

    function search() {
        const q = $('assembly-search').value.trim().toLocaleLowerCase();
        const results = $('search-results'), input = $('assembly-search'); results.replaceChildren();
        results.hidden = !q;
        if (!q) return;
        results.style.left = input.offsetLeft + 'px';
        results.style.top = (input.offsetTop + input.offsetHeight + 6) + 'px';
        results.style.width = Math.max(input.offsetWidth, 320) + 'px';
        const hits = flat.filter(c => [c.label, c.text, c.id, c.take].some(v => String(v || '').toLocaleLowerCase().includes(q)));
        for (const c of hits.slice(0, 25)) {
            const b = node('button', clean(c.text || c.label).slice(0, 66)); b.append(node('small', `${api.tc(c.start)} · ${c.trackLabel} · ${c.id}`));
            b.onclick = () => { selectClip(c); closeSearch(); }; results.append(b);
        }
        if (!hits.length) results.append(node('div', '没有匹配项', 'inspect-caption'));
        if (hits.length > 25) results.append(node('div', `显示前 25 项，共 ${hits.length} 项`, 'inspect-caption'));
    }
    const closeSearch = () => { $('search-results').hidden = true; };
    $('assembly-search').oninput = search;
    $('assembly-search').addEventListener('focus', search);
    $('assembly-search').addEventListener('keydown', e => { if (e.key === 'Escape') { closeSearch(); e.target.blur(); } });
    addEventListener('pointerdown', e => { if (!e.target.closest?.('#search-results, #assembly-search')) closeSearch(); }, true);
    function locate(t = api.current()) { scroll.scrollLeft = Math.max(0, t / limit() * width - scroll.clientWidth / 2); dirty = true; }
    $('locate-playhead').onclick = () => locate();
    const zoomSelect = $('timeline-zoom');
    const maxZoom = zoomSteps[zoomSteps.length - 1];
    function refreshZoomControls() {
        let custom = zoomSelect.querySelector('[data-custom]');
        if (!zoomSteps.includes(zoom)) {
            if (!custom) { custom = document.createElement('option'); custom.dataset.custom = ''; zoomSelect.append(custom); }
            custom.value = String(zoom);
            custom.textContent = Number(zoom.toFixed(2)) + '×';
        } else custom?.remove();
        zoomSelect.value = String(zoom);
        $('timeline-zoom-out').disabled = zoom <= 1;
        $('timeline-zoom-in').disabled = zoom >= maxZoom;
        $('timeline-span').textContent = '可见 ' + Number((limit() / zoom).toFixed(1)) + ' 秒';
    }
    let paintFrame = 0;
    function repaint() {
        dirty = true;
        if (!paintFrame) paintFrame = requestAnimationFrame(() => {
            paintFrame = 0;
            if (mounted) draw();
        });
    }
    function setZoom(nextZoom, anchorTime, anchorX) {
        zoom = Math.min(maxZoom, Math.max(1, nextZoom));
        width = scroll.clientWidth * zoom;
        space.style.width = width + 'px';
        scroll.scrollLeft = anchorTime / limit() * width - anchorX;
        refreshZoomControls();
        repaint();
    }
    function zoomToClip(clip) {
        const duration = clip.end - clip.start;
        setZoom(limit() / (duration * 1.15), clip.start + duration / 2, scroll.clientWidth / 2);
    }
    function zoomAtPlayhead(scale) {
        const x = xAt(api.current());
        const anchorX = x >= 0 && x <= scroll.clientWidth ? x : scroll.clientWidth / 2;
        setZoom(scale, fromX(anchorX), anchorX);
    }
    $('timeline-zoom-in').onclick = () => zoomAtPlayhead(zoomSteps.find(v => v > zoom) || maxZoom);
    $('timeline-zoom-out').onclick = () => zoomAtPlayhead(zoomSteps.slice().reverse().find(v => v < zoom) || 1);
    $('timeline-fit').onclick = () => setZoom(1, 0, 0);
    zoomSelect.onchange = () => setZoom(Number(zoomSelect.value), api.current(), scroll.clientWidth / 2);
    // Desktop WebKit emits GestureEvents for a trackpad pinch; Chromium emits Ctrl+wheel.
    let trackpadPinch = null;
    const gestureX = e => e.clientX >= scroll.getBoundingClientRect().left && e.clientX <= scroll.getBoundingClientRect().right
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
    canvas.addEventListener('dblclick', e => {
        const r = canvas.getBoundingClientRect();
        const t = fromX(e.clientX - r.left);
        const row = rowAt(e.clientY - r.top);
        const clip = tracks[row]?.clips.find(c => c.start <= t && c.end >= t);
        if (clip) zoomToClip(clip);
    });
    new ResizeObserver(resize).observe(scroll);

    function updateActive(t) {
        const active = flat.filter(c => c.start <= t && c.end > t && c.kind !== 'music');
        $('now-time').textContent = api.tc(t);
        const key = active.map(c => c.key).join('|') + '#' + (selected?.key || ''); if (key === activeKey) return; activeKey = key;
        $('active-clips').replaceChildren(...active.map(c => {
            const b = node('button', null, 'active-clip' + (selected?.key === c.key ? ' sel' : ''));
            b.style.setProperty('--kind', kindStyle(c.kind).dot);
            b.append(node('i'), node('em', c.trackLabel), node('span', clean(c.text || c.label)));
            b.title = c.text || c.label; b.onclick = () => selectClip(c, false); return b;
        }));
        if (!active.length) $('active-clips').append(node('div', '当前没有已登记的片段', 'inspect-caption'));
    }

    const waveScales = new WeakMap();
    // Lane colours carry meaning: shots neutral, voice teal, music warm orange, text layers violet.
    const KIND = {
        shot: { fill: '#18191c', line: '#2c2e33', dot: '#5c6068' },
        voice: { fill: 'rgba(78,216,180,.11)', line: 'rgba(78,216,180,.34)', wave: 'rgba(78,216,180,.72)', dot: '#4ed8b4' },
        music: { fill: 'rgba(255,159,90,.07)', line: 'rgba(255,159,90,.26)', wave: 'rgba(255,159,90,.55)', dot: '#ff9f5a' },
        text: { fill: 'rgba(185,166,255,.09)', line: 'rgba(185,166,255,.28)', dot: '#b9a6ff' },
        chapter: { fill: 'rgba(247,248,248,.045)', line: 'rgba(247,248,248,.2)', dot: '#d0d3d8' },
        diff: { fill: 'rgba(255,159,90,.22)', line: 'rgba(255,159,90,.6)', dot: '#ff9f5a' },   // change points of the compare view
        take: { fill: 'rgba(247,248,248,.06)', line: 'rgba(247,248,248,.32)', wave: 'rgba(247,248,248,.7)', dot: '#f7f8f8' },   // the user's own recordings
    };
    function kindStyle(kind) { return KIND[kind] || (kind === 'marker' ? KIND.text : KIND.shot); }
    const LABEL_FONT = "11px 'Inter Tight', 'PingFang SC', system-ui, sans-serif", RULER_FONT = "11px 'JetBrains Mono', ui-monospace, Menlo, monospace";
    function draw() {
        const dpr = Math.min(devicePixelRatio || 1, 2), g = canvas.getContext('2d'), w = scroll.clientWidth, h = lanesBottom();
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
            const top = tops[row], hgt = heights[row], ks = kindStyle(tr.kind);
            const slim = hgt < 40, pad = slim ? 3 : 6, film = tr.kind === 'shot' && hgt > 60 && strip;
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
                    const scale = waveScales.get(scaleKey);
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
                g.fillStyle = sel ? '#f7f8f8' : tr.kind === 'chapter' ? '#f7f8f8' : '#d0d3d8'; g.font = LABEL_FONT;
                const wavy = !!c.wave?.peaks?.length;
                if (x1 - x0 > 30 && !(slim && wavy)) g.fillText(clean(c.kind === 'voice' || c.kind === 'take' ? c.label + ' ' + (c.text || '') : c.label), Math.max(left + 5, x0 + 6), slim ? top + hgt / 2 + 4 : top + pad + 14);
                if (c.speechStart != null) {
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
    let drag = null, pinch = null, suppressSeek = false;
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
    function endDrag(e) {
        if (drag?.id !== e.pointerId) return;
        drag = null;
        canvas.classList.remove('is-panning');
    }
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) canvas.addEventListener(name, endDrag);

    function fingerSpan(touches) {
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
        const c = tracks[row]?.clips.find(c => c.start <= t && c.end >= t);
        if (c) selectClip(c, false);
        api.seek(t); dirty = true;
    });
    canvas.addEventListener('mousemove', e => {
        const r = canvas.getBoundingClientRect(), t = fromX(e.clientX - r.left), row = rowAt(e.clientY - r.top);
        const c = tracks[row]?.clips.find(c => c.start <= t && c.end >= t);
        canvas.title = c ? `${c.id} · ${api.tc(c.start)}–${api.tc(c.end)}\n${c.text || c.label}${c.take ? '\n录音：' + c.take : ''}` : api.tc(t);
    });
    function editorMatchesCut(editor) {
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
        if (!api.dataUrl) { dataWarning = '此链接未包含音频组装信息；重新运行 vk review 可生成。'; return; }
        try {
            const u = new URL(/^(?:https?:|\/)/.test(api.dataUrl) ? api.dataUrl : '/' + api.dataUrl, location.href);
            if (u.origin !== location.origin) throw new Error('cross origin');
            const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error(r.status);
            const data = await r.json(); if (data.version !== 1 || data.clock !== 'film' || !Array.isArray(data.tracks)) throw new Error('schema');
            audioData = data;
            const editor = data.mixEditor;
            if (editor && editorMatchesCut(editor)) {
                const panel = node('section');
                panel.id = 'mix-editor';
                panel.setAttribute('aria-label', '分轨试听与音量');
                $('mix-pop').append(panel);   // opened from the 混音 button in the control row
                $('mix-wrap').hidden = false;
                panel.addEventListener('mixstate', e => { $('mix-dot').hidden = !e.detail.changed; });
                import('./vk-review-mix.js')
                    .then(({ mountMixEditor }) => mountMixEditor(panel, editor, api.auditionSource))
                    .catch(() => { panel.textContent = '音量编辑器加载失败，请刷新审片页。'; });
            }
        } catch { dataWarning = '音频组装信息不可用，播放与审片意见仍可使用。'; }
        if (api.director()) rebuild();
    }
    // Open until the reviewer closes it: the tracks are the first thing people look for, and a closed drawer hid them.
    let rememberedOpen = true;
    try { rememberedOpen = localStorage.getItem(DRAWER_KEY) !== '0'; } catch {}
    setDrawer(rememberedOpen || Number(new URLSearchParams(location.search).get('span')) > 0, false);
    loadAudio(); loadStems(); loadThumbs();
    let seenNotes = null;
    const timer = setInterval(() => {
        if (api.director() && (api.director() !== seenDirector || api.details() !== seenDetails || api.error() !== seenError || !mounted || api.extraVersion?.() !== seenExtra || api.auto?.() !== seenAuto)) rebuild();
        if (!mounted) return;
        if (api.notes && api.notes() !== seenNotes) { seenNotes = api.notes(); dirty = true; }
        const t = api.current();
        if (dirty || t !== lastT) { draw(); updateActive(t); dirty = false; lastT = t; }
    }, 100);
    addEventListener('pagehide', () => clearInterval(timer), { once: true });
    let seenRange = '';
    setInterval(() => { const r = api.range?.(), k = r ? r.a + ':' + r.b : ''; if (k !== seenRange) { seenRange = k; dirty = true; } }, 100);
    return {
        tab, current: () => currentTab,
        /** What the timeline has at film time t, for a note written there (nothing when only cut points are known). */
        contextAt(t) {
            if (basic) return {};
            const inside = c => c.start <= t + 1e-3 && c.end > t + 1e-3;
            const of = pick => tracks.filter(pick).flatMap(tr => tr.clips).find(inside);
            const shot = of(tr => tr.kind === 'shot'), voice = of(tr => tr.kind === 'voice'), chapter = of(tr => tr.kind === 'chapter'), sub = of(tr => tr.id === 'subs');
            return {
                ...(chapter && { chapter: chapter.label }),
                ...(shot && { shot: { id: shot.id, ...(shot.source && { source: shot.source }) } }),
                ...(voice && { voice: { id: voice.id, text: clean(voice.text || ''), ...(voice.source && { source: voice.source }) } }),
                ...(sub && { sub: sub.label }),
            };
        },
        addTab(name, label, body, before = null) {
            const button = node('button', label); button.id = name + '-tab'; button.setAttribute('role', 'tab');
            button.onclick = () => tab(name);
            const ref = before && panes.get(before)?.[0];
            ref ? tabs.insertBefore(button, ref) : tabs.append(button);
            body.hidden = true; side.append(body); panes.set(name, [button, body]);
            return button;
        },
    };
}
