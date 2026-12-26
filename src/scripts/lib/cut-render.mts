/**
 * From film.json to an MP4. ffmpeg reads the original footage, cuts and layers it. The browser draws only what is code:
 * graphics (transparent, one file each), titles and captions (one picture each). The sound is mixed here, sample by
 * sample, so a cut lands on the same frame in picture and sound.
 *
 * The picture is made in pieces of one main clip or less. A piece is named by everything that shapes it and by nothing
 * about its position, so after an edit only the pieces that look different are made again.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Browser } from 'playwright-core';
import type { CutDoc, PlacedClip, ResolvedCut } from '../../types/cut.js';
import type { EncoderProfile, ProjectConfig } from '../../types/project.js';
import { sourceFrame } from '../../templates/vk-cut.mjs';
import { audioCodec, capture, encoderArgs, launch, openPage, patiently, pool, resourceFiles, run, sha, sourceHash, step, usableProfile, writeJsonAtomic, readJson } from './core.mjs';
import { EARLY, Footage, FRAME_BYTES, loudnessOf, pictureAt, RATE, seekTo } from './footage.mjs';
import { renderGuard } from './resources.mjs';
import { audioInput, join, quietFloor, wordsOf, type Word } from './transcript.mjs';
import { servePrivately } from './tree-server.mjs';

/** Raise when the same input would come out different. */
const VERSION = 5;
const PIECE = 300;
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
const onGrid = (n: number) => Math.round(n / 2) * 2;
type Chromium = typeof import('playwright-core').chromium;

export interface CutContext {
    cfg: ProjectConfig;
    doc: CutDoc;
    film: ResolvedCut;
    ffmpeg: string;
    chromium: Chromium;
    footage: Map<string, Footage>;
    /** Transcripts by media id, for the media that have one. */
    words: Map<string, Word[]>;
    say?: (line: string) => void;
}
const cacheDir = (cfg: ProjectConfig, name: string) => { const d = path.join(cfg.dir, '.video-kit', 'cut', name); fs.mkdirSync(d, { recursive: true }); return d; };
async function atomically(file: string, make: (tmp: string) => Promise<unknown>) {
    const ext = path.extname(file), tmp = `${file.slice(0, -ext.length)}.${process.pid}.tmp${ext}`;
    try { await make(tmp); fs.renameSync(tmp, file); } finally { fs.rmSync(tmp, { force: true }); }
}
const touch = (file: string) => fs.utimesSync(file, new Date(), new Date());
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
/** What a render that was stopped halfway left behind. */
function sweepStopped(work: string, out: string) {
    for (const n of fs.readdirSync(work)) { const pid = Number(/^r-(\d+)-/.exec(n)?.[1]); if (pid && !alive(pid)) fs.rmSync(path.join(work, n), { recursive: true, force: true }); }
    const dir = path.dirname(out), base = path.basename(out, '.mp4') + '.';
    for (const n of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (n.startsWith(base)) { const pid = Number(/^(\d+)\.partial\.mp4$/.exec(n.slice(base.length))?.[1]); if (pid && !alive(pid)) fs.rmSync(path.join(dir, n), { force: true }); }
}
/** Files nothing has used for a week, and the ones unused for longest where a folder grows past `most` bytes. */
function sweep(dir: string, most: number, since: number) {
    let total = 0;
    const all = fs.readdirSync(dir).filter(n => n !== 'files.json').flatMap(n => { try { const f = path.join(dir, n), s = fs.statSync(f); return [{ f, size: s.size, at: s.mtimeMs }]; } catch { return []; } }).sort((a, b) => b.at - a.at);
    for (const { f, size, at } of all) { total += size; if (at < since && (total > most || Date.now() - at > 7 * 864e5)) fs.rmSync(f, { force: true }); }
}

/* ---------------------------------------------------------------- captions */

export interface Caption { start: number; end: number; text: string }
/** Every clip whose words are heard: the main track, and narration laid over it. What plays under the voice is not. */
export const speaking = ({ doc, film, words }: Pick<CutContext, 'doc' | 'film' | 'words'>) => film.clips.filter(c => c.media && words.has(c.media) && doc.media[c.media] && (c.kind === 'cover' ? c.mute === false : !c.mute && !c.loop && !c.duck));
export function captionsOf(ctx: Pick<CutContext, 'doc' | 'film' | 'words'>): Caption[] {
    // two voices are never mixed into one line: the main track is one stream, each narration is another
    const all = speaking(ctx), main = all.filter(c => c.kind === 'main'), streams = [main, ...all.filter(c => c.kind !== 'main').map(c => [c])];
    const out = streams.flatMap(clips => linesOf(ctx, clips)).sort((a, b) => a.start - b.start || a.end - b.end);
    return out.map((c, i) => ({ ...c, end: Math.max(c.start + 1, Math.min(c.end, out[i + 1]?.start ?? Infinity)) }));
}
function linesOf({ doc, film, words }: Pick<CutContext, 'doc' | 'film' | 'words'>, clips: PlacedClip[]): Caption[] {
    const said = clips.flatMap(c => wordsOf(words.get(c.media!)!, c, doc.fps).map(w => ({ ...w, last: c.heard[1] }))).sort((a, b) => a.start - b.start);
    const stops = (w: { text: string }) => /[.?!…。？！]["'”’)]*$/.test(w.text), text = (ws: typeof said) => join(ws), fits = 44, soon = 0.7 * doc.fps;
    const wide = (s: string) => [...s].reduce((n, ch) => n + (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}，。！？、；：]/u.test(ch) ? 2 : 1), 0);
    // what is said in one breath, then a very short one joins its neighbour where both fit on a line
    const runs: (typeof said)[] = [];
    said.forEach((w, i) => { const prev = said[i - 1]; if (!prev || stops(prev) || w.start - prev.end >= soon) runs.push([w]); else runs.at(-1)!.push(w); });
    for (let i = 1; i < runs.length;) {
        const a = runs[i - 1], b = runs[i], short = Math.min(wide(text(a)), wide(text(b))) <= 12;
        if (short && b[0].start - a.at(-1)!.end < soon && wide(text([...a, ...b])) <= fits) runs.splice(i - 1, 2, [...a, ...b]); else i++;
    }
    const cues: (typeof said)[] = [];
    for (const run of runs) {
        // lines of even length, sooner after a comma than in the middle of a phrase
        const best: { cost: number; from: number }[] = [{ cost: 0, from: 0 }];
        for (let j = 1; j <= run.length; j++) {
            best[j] = { cost: Infinity, from: j - 1 };
            for (let i = j - 1; i >= 0; i--) {
                const w = wide(text(run.slice(i, j)));
                if (w > fits && i < j - 1) break;
                const cost = best[i].cost + (Math.max(0, fits - w) / fits) ** 2 + 0.05 - (j < run.length && /[,，;；:：、]$/.test(run[j - 1].text) ? 0.12 : 0);
                if (cost < best[j].cost) best[j] = { cost, from: i };
            }
        }
        const lines: (typeof said)[] = [];
        for (let j = run.length; j > 0; j = best[j].from) lines.unshift(run.slice(best[j].from, j));
        cues.push(...lines);
    }
    return cues.map((cue, i) => {
        const next = cues[i + 1], last = cue.at(-1)!, start = Math.round(cue[0].start), begins = i === 0 || stops(cues[i - 1].at(-1)!);
        const end = Math.round(Math.min(Math.max(last.end + 0.25 * doc.fps, start + 0.8 * doc.fps), last.last, next ? next[0].start : film.frames));
        // where a cut took away the start of a sentence, what is left still begins with a capital
        return { start, end: Math.max(start + 1, end), text: text(cue).replace(/[，。]$/, '').replace(/^["'“‘(]*\p{Ll}/u, m => (begins ? m.toUpperCase() : m)) };
    });
}
export function srt(captions: Caption[], fps: number) {
    const t = (f: number) => { const ms = Math.round(f / fps * 1000), p = (n: number, w = 2) => String(n).padStart(w, '0'); return `${p(Math.floor(ms / 3.6e6))}:${p(Math.floor(ms / 6e4) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`; };
    return captions.map((c, i) => `${i + 1}\n${t(c.start)} --> ${t(c.end)}\n${c.text}\n`).join('\n');
}

/* ---------------------------------------------------------------- what the browser draws */

const escape = (s: unknown) => String(s ?? '').replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
const FONT = `'Inter Tight',Inter,'Helvetica Neue','PingFang SC','Hiragino Sans GB','Noto Sans SC','Noto Sans CJK SC','Microsoft YaHei',sans-serif`;
function textHtml(text: string, props: Record<string, unknown>, W: number, H: number, captions: boolean) {
    const u = Math.min(W, H) / 1080, size = Number(props.size ?? 64) * u, place = String(props.pos ?? 'lower');
    const box = place === 'center' ? 'align-items:center;justify-content:center;text-align:center' : place === 'top' ? 'align-items:flex-start;justify-content:flex-start' : 'align-items:flex-end;justify-content:flex-start';
    return `<div style="position:absolute;inset:0;display:flex;${box};padding:${84 * u}px ${96 * u}px ${(captions && place === 'lower' ? 168 : 84) * u}px"><div style="max-width:86%;color:${escape(props.color ?? '#fff')};text-shadow:0 ${2 * u}px ${14 * u}px rgba(0,0,0,.55),0 0 ${3 * u}px rgba(0,0,0,.5)">
<div style="font:600 ${size}px/1.2 ${FONT};letter-spacing:-.01em;white-space:pre-wrap">${escape(text)}</div>${props.sub ? `<div style="font:400 ${size * 0.55}px/1.4 ${FONT};margin-top:${10 * u}px;opacity:.86;white-space:pre-wrap">${escape(props.sub)}</div>` : ''}</div></div>`;
}
function captionHtml(text: string, size: number, W: number, H: number, top: boolean) {
    const u = Math.min(W, H) / 1080;
    return `<div style="position:absolute;left:0;right:0;${top ? 'top' : 'bottom'}:${58 * u}px;text-align:center"><span style="display:inline-block;max-width:84%;font:500 ${size * u}px/1.35 ${FONT};color:#fff;background:rgba(8,9,10,.72);border-radius:${8 * u}px;padding:${6 * u}px ${18 * u}px;white-space:pre-wrap">${escape(text)}</span></div>`;
}
interface Layer { order: number; card: boolean; start: number; end: number; file: string; still: boolean; fade: number; key: string }

/** Files the page of this project was seen to load, wherever they are: a change in any of them can change a graphic. */
const seenFile = (cfg: ProjectConfig) => path.join(cacheDir(cfg, 'layers'), 'files.json');
const seen = (cfg: ProjectConfig) => readJson<string[]>(seenFile(cfg)) ?? [];
const graphicKey = (source: string, c: PlacedClip, doc: CutDoc) => sha([VERSION, source, c.graphic, c.props ?? {}, c.beats ?? {}, c.end - c.start, doc.width, doc.height, doc.fps]);
const changedMeanwhile = () => new Error('the source of the graphics changed while they were being drawn. Run it again');

/**
 * One transparent file per graphic, one transparent picture per title or caption. Kept until their source changes.
 * With `only`, graphics that are not drawn yet are drawn at those film frames alone.
 */
async function drawLayers(ctx: CutContext, browser: () => Promise<Browser>, burn: boolean, only?: number[]): Promise<Layer[]> {
    const { cfg, doc, film, ffmpeg } = ctx, { width: W, height: H, fps } = doc, dir = cacheDir(cfg, 'layers'), layers: Layer[] = [], todo: { layer: Layer; html: string }[] = [], coded: { layer: Layer; clip: PlacedClip; at?: number[] }[] = [], known: { layer: Layer; clip: PlacedClip; files: string[]; source: string }[] = [];
    let order = 0;
    const still = (html: string, start: number, end: number, fade: number, card = false) => {
        const key = sha([VERSION, html, W, H]), layer = { order: order++, card, start, end, file: path.join(dir, key + '.png'), still: true, fade, key };
        layers.push(layer);
        if (fs.existsSync(layer.file)) touch(layer.file); else if (!todo.some(t => t.layer.file === layer.file)) todo.push({ layer, html });
    };
    const drawn = film.clips.filter(c => c.graphic !== undefined || c.text !== undefined);
    let files = seen(cfg), source = drawn.some(c => c.graphic) ? sourceHash(cfg, files) : '';
    for (const c of drawn) {
        if (c.text !== undefined) { still(textHtml(c.text, { ...(c.kind === 'main' && { pos: 'center' }), ...c.props }, W, H, burn && doc.captions?.pos !== 'top'), c.start, c.end, c.kind === 'main' ? 0 : Math.min(6, Math.floor((c.end - c.start) / 3)), c.kind === 'main'); continue; }
        const key = graphicKey(source, c, doc), layer = { order: order++, card: c.kind === 'main', start: c.start, end: c.end, file: path.join(dir, key + '.mov'), still: false, fade: 0, key };
        if (fs.existsSync(layer.file)) { touch(layer.file); layers.push(layer); known.push({ layer, clip: c, files, source }); continue; }
        if (!only) { layers.push(layer); coded.push({ layer, clip: c }); continue; }
        const at = only.filter(f => c.start <= f && f < c.end);
        if (at.length) coded.push({ layer, clip: c, at });
    }
    if (burn) for (const c of captionsOf(ctx)) still(captionHtml(c.text, doc.captions?.size ?? 44, W, H, doc.captions?.pos === 'top'), c.start, c.end, 0);

    if (todo.length) {
        const page = await (await browser()).newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
        try {
            await page.setContent('<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent}*{box-sizing:border-box}</style><body></body>');
            for (const { layer, html } of todo) {
                await page.evaluate(async h => { document.body.innerHTML = h; await document.fonts.ready; }, html);
                await atomically(layer.file, async tmp => fs.writeFileSync(tmp, await patiently(() => page.screenshot({ type: 'png', omitBackground: true }))));
            }
        } finally { await page.close(); }
    }
    if (coded.length) {
        if (!fs.existsSync(path.join(cfg.dir, 'node_modules'))) throw new Error(`graphics are drawn by this project's page, which needs its packages: run npm install in ${cfg.dir}`);
        const server = await servePrivately(cfg.dir, cfg.dir), guard = renderGuard(cfg.dir, dir);
        try {
            for (const [i, { layer, clip, at }] of coded.entries()) {
                const t0 = Date.now(), n = clip.end - clip.start;
                source = sourceHash(cfg, files);
                const errors: string[] = [], item = { ref: clip.ref, graphic: clip.graphic, props: clip.props ?? {}, beats: clip.beats, start: 0, end: n };
                const { page, cdp } = await openPage(await browser(), { ...cfg, url: server.url, query: {} }, {
                    fps, size: [W, H], onError: e => { errors.push(e); },
                    track: (async (page: Awaited<ReturnType<Browser['newPage']>>, cdp: Awaited<ReturnType<ReturnType<typeof page.context>['newCDPSession']>>) => {
                        await page.addInitScript(cut => { (window as unknown as { __vkCut: unknown }).__vkCut = cut; }, { fps, width: W, height: H, frames: n, clips: [item], transparent: true });
                        await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
                        return null;
                    }) as never,
                }).catch(e => { throw new Error(`graphic ${clip.ref} (${clip.graphic}) could not be drawn: ${errors[0] ?? e.message}`); });
                /** What the page loaded, once it is certain that none of it changed since the page was opened. */
                const settle = async () => {
                    const urls = await page.evaluate(() => performance.getEntriesByType('resource').map(e => e.name));
                    const loaded = resourceFiles({ ...cfg, url: server.url }, urls).filter(f => !f.includes(`${path.sep}node_modules${path.sep}`));
                    if (sourceHash(cfg, files) !== source || loaded.some(f => fs.statSync(f).mtimeMs >= t0)) throw changedMeanwhile();
                    const all = [...new Set([...files, ...loaded])].sort();
                    if (all.length > files.length) { files = all; writeJsonAtomic(seenFile(cfg), files); source = sourceHash(cfg, files); }
                };
                try {
                    if (at) {
                        for (const f of at) {
                            const file = path.join(dir, `${layer.key}-${f - clip.start}.png`);
                            await step(page, f - clip.start);
                            const png = await capture(cdp, { format: 'png' });
                            await atomically(file, async tmp => fs.writeFileSync(tmp, png));
                            layers.push({ ...layer, start: f, end: f + 1, file, still: true });
                        }
                        if (errors.length) throw new Error(`graphic ${clip.ref} (${clip.graphic}): ${errors[0]}`);
                        await settle();
                        continue;
                    }
                    await atomically(layer.file, async tmp => {
                        const { spawn } = await import('node:child_process');
                        // the browser's own pictures, stored as they are: flat graphics take a fraction of what a video codec with alpha needs
                        const ff = spawn(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', '-', '-c', 'copy', tmp], { stdio: ['pipe', 'ignore', 'pipe'] });
                        let err = '';
                        ff.stderr.on('data', d => (err += d));
                        ff.stdin.on('error', () => {});
                        const done = new Promise<void>((ok, no) => { ff.once('error', no); ff.once('close', code => code ? no(new Error(`ffmpeg: ${err.slice(-300)}`)) : ok()); });
                        done.catch(() => {});
                        for (let f = 0; f < n; f++) {
                            guard.check();
                            await step(page, f);
                            if (!ff.stdin.write(await capture(cdp, { format: 'png' }))) await Promise.race([new Promise(r => ff.stdin.once('drain', r)), done]);
                        }
                        ff.stdin.end();
                        await done;
                        if (errors.length) throw new Error(`graphic ${clip.ref} (${clip.graphic}): ${errors[0]}`);
                        await settle();
                        layer.key = graphicKey(source, clip, doc);
                    });
                    const file = path.join(dir, layer.key + '.mov');
                    if (file !== layer.file) { fs.renameSync(layer.file, file); layer.file = file; }
                    known.push({ layer, clip, files, source });
                } finally { await page.close(); }
                ctx.say?.(`  drew ${clip.ref} (${clip.graphic}, ${n} frames, ${((Date.now() - t0) / 1000).toFixed(1)} s, ${i + 1}/${coded.length})`);
            }
        } finally { await server.close(); }
        // the first ones were named before the page had shown all the files it reads
        const last = sourceHash(cfg, files), then = new Map<string[], string>();
        for (const k of known) {
            if (!then.has(k.files)) then.set(k.files, sourceHash(cfg, k.files));
            if (then.get(k.files) !== k.source) throw changedMeanwhile();
            const key = graphicKey(last, k.clip, doc), file = path.join(dir, key + '.mov');
            if (file !== k.layer.file) { if (fs.existsSync(k.layer.file)) fs.renameSync(k.layer.file, file); Object.assign(k.layer, { key, file }); }
        }
    }
    return only ? layers.sort((a, b) => a.order - b.order) : layers;
}

/* ---------------------------------------------------------------- picture */

/** Scale, crop and pad one source into an area. `bars` fills what is left with black, otherwise the size is returned. */
function geometry(v: { width: number; height: number }, c: PlacedClip, W: number, H: number, bars: boolean) {
    const zoom = c.zoom ?? 1, [fx, fy] = c.focus ?? [0.5, 0.5], s = Math[c.fit === 'cover' ? 'max' : 'min'](W / v.width, H / v.height) * zoom;
    const near = (n: number, full: number) => (Math.abs(n - full) <= 2 ? full : even(n)), sw = near(v.width * s, W), sh = near(v.height * s, H), w = Math.min(sw, W), h = Math.min(sh, H);
    const at = (f: number, all: number, part: number) => Math.round(Math.max(0, Math.min(all - part, f * all - part / 2)) / 2) * 2;
    const crop = w < sw || h < sh ? `,crop=${w}:${h}:${at(fx, sw, w)}:${at(fy, sh, h)}` : '', pad = bars && (w < W || h < H) ? `,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2` : '';
    return { size: [sw, sh], after: crop + pad + ',setsar=1', w: bars ? W : w, h: bars ? H : h };
}
interface Piece { from: number; n: number; args: string[]; key: string }

async function pieces(ctx: CutContext, layers: Layer[], profile: EncoderProfile, W: number, H: number, only?: number[]): Promise<Piece[]> {
    const { doc, film, footage, ffmpeg } = ctx, { fps } = doc, out: Piece[] = [];
    const covers = film.clips.filter(c => c.kind === 'cover');
    /** Exactly n film frames of a clip, starting k frames into it, on time base 1/fps from 0. */
    const read = async (i: number, c: PlacedClip, k: number, n: number, w: number, h: number, bars: boolean) => {
        const f = footage.get(c.media!)!, v = (await f.probe()).video!, table = await f.frames(), speed = c.speed ?? 1;
        const t = sourceFrame(c, c.start + k) / fps, ss = seekTo(table, pictureAt(table, t)), g = geometry(v, c, w, h, bars), color = await f.color();
        const sized = color.startsWith('scale=') ? `scale=${g.size[0]}:${g.size[1]}:flags=bicubic:${color.slice(6)}` : `scale=${g.size[0]}:${g.size[1]}:flags=bicubic,${color}`;
        return {
            input: [...(await f.decoder()), '-ss', ss.toFixed(6), '-t', (n / fps * speed + (t - ss) + 1).toFixed(4), '-i', await f.input()], id: path.basename(f.dir), w: g.w, h: g.h,
            // times stay those of the file (-copyts): shifted to the seek they would be rounded to its time base.
            // time 0 is the moment wanted. Every tick takes the last picture that had started by then, as a player does
            filter: `[${i}:V:0]${await f.repair()}settb=AVTB,setpts=(PTS-${(t + EARLY).toFixed(6)}/TB)/${speed},fps=${fps}:round=up:start_time=0,tpad=stop_mode=clone:stop=${n},trim=end_frame=${n},settb=1/${fps},setpts=N,${sized}${g.after}`,
        };
    };
    const spans: [PlacedClip, number, number][] = [];
    for (const c of film.clips.filter(c => c.kind === 'main')) if (only) spans.push(...only.filter(f => c.start <= f && f < c.end).map((f): [PlacedClip, number, number] => [c, f, f + 1])); else for (let from = c.start; from < c.end; from += PIECE) spans.push([c, from, Math.min(c.end, from + PIECE)]);
    for (const [c, from, to] of spans) {
        const n = to - from, input: string[] = [], flt: string[] = [], ids: string[] = [];
        let i = 0, top = 'b';
        const ground = (label: string) => flt.push(`color=c=0x08090A:s=${W}x${H}:r=${fps}:d=${(n / fps).toFixed(6)},trim=end_frame=${n},settb=1/${fps},setpts=N,format=yuv420p[${label}]`);
        if (c.media) {
            const [bx, by, bw, bh] = c.box ?? [0, 0, 1, 1], w = even(bw * W), h = even(bh * H), r = await read(i++, c, from - c.start, n, w, h, !c.box);
            input.push(...r.input); ids.push(r.id);
            if (!c.box) flt.push(`${r.filter}[b]`);
            else { ground('k'); flt.push(`${r.filter}[m]`, `[k][m]overlay=${onGrid(bx * W + (w - r.w) / 2)}:${onGrid(by * H + (h - r.h) / 2)}:eof_action=pass[b]`); }
        } else ground('b');
        const over = (label: string, x: number | string, y: number | string, format = '') => { flt.push(`[${top}][${label}]overlay=${x}:${y}:eof_action=pass${format}[t${i}]`); top = 't' + i; };
        const put = (some: Layer[]) => { for (const l of some) {
            const a = Math.max(from, l.start), b = Math.min(to, l.end), k = a - l.start, len = l.end - l.start;
            if (a >= b) continue;
            input.push(...(l.still ? [] : ['-ss', Math.max(0, (k - 0.5) / fps).toFixed(6)]), '-i', l.file);
            const fade = l.fade ? `,fade=t=in:st=0:d=${l.fade / fps}:alpha=1,fade=t=out:st=${(len - l.fade) / fps}:d=${l.fade / fps}:alpha=1` : '';
            // a still is decoded and converted once, then repeated
            flt.push(`[${i++}:v]scale=${W}:${H}:flags=bicubic:out_color_matrix=bt709:out_range=tv,format=yuva444p${l.still ? ',loop=loop=-1:size=1:start=0' : ''},trim=end_frame=${b - a},settb=1/${fps},setpts=N+${k}${fade},setpts=N+${a - from}[g${i}]`);
            over('g' + i, 0, 0, ':format=yuv420');
        } };
        // a card on the main track is the picture itself: covers go over it, graphics and captions over both
        put(layers.filter(l => l.card));
        // the speaker in the corner is the main picture, whatever other covers lie on it
        const corners = covers.filter(o => o.inset && o.start < to && o.end > from);
        if (corners.length) { flt.push(`[${top}]split=${corners.length + 1}[base]${corners.map((_, k) => `[in${k}]`).join('')}`); top = 'base'; }
        for (const o of covers) {
            const a = Math.max(from, o.start), b = Math.min(to, o.end);
            if (a >= b) continue;
            const [bx, by, bw, bh] = o.box ?? [0, 0, 1, 1], w = even(bw * W), h = even(bh * H), r = await read(i++, o, a - o.start, b - a, w, h, !o.box);
            input.push(...r.input); ids.push(r.id);
            flt.push(`${r.filter},setpts=N+${a - from}[c${i}]`);
            const small = `in${corners.indexOf(o)}`;
            over('c' + i, onGrid(bx * W + (w - r.w) / 2), onGrid(by * H + (h - r.h) / 2));
            if (o.inset) {
                const { corner, size } = o.inset, iw = even(W * size), ih = even(H * size), m = even(Math.min(W, H) * 0.035);
                flt.push(`[${small}]trim=start_frame=${a - from}:end_frame=${b - from},setpts=N+${a - from},scale=${iw}:${ih}:flags=bicubic[i${i}]`);
                flt.push(`[${top}][i${i}]overlay=${corner[1] === 'l' ? m : W - iw - m}:${corner[0] === 't' ? m : H - ih - m}:eof_action=pass[u${i}]`);
                top = 'u' + i;
            }
        }
        put(layers.filter(l => !l.card));
        const tail = only ? ['-c:v', 'png', '-pix_fmt', 'rgb24', '-f', 'image2', '-update', '1'] : ['-r', String(fps), ...encoderArgs(usableProfile(ffmpeg, profile), W, H, 0).slice(2), '-video_track_timescale', String(fps * 512)];
        if (only) { flt.push(`[${top}]scale=in_color_matrix=bt709:in_range=tv,format=rgb24[png]`); top = 'png'; }
        const args = ['-copyts', '-start_at_zero', ...input, '-filter_complex', flt.join(';'), '-map', `[${top}]`, '-an', '-frames:v', String(n), ...tail];
        out.push({ from, n, args, key: sha([VERSION, ids, layers.filter(l => l.start < to && l.end > from).map(l => l.key), args]) });
    }
    return out;
}

/* ---------------------------------------------------------------- sound */

interface Voice { file: string; have: number; src: number; at: number; n: number; gain: number; fadeIn: number; fadeOut: number; duck: [number, number][] | null; duckBy: number; loop: boolean }
const EDGE = 384; // 8 ms, so a cut in the middle of room tone does not click

export async function soundPlan(ctx: CutContext): Promise<Voice[]> {
    const { cfg, doc, film, footage, words, ffmpeg } = ctx, S = RATE / doc.fps, main = film.clips.filter(c => c.kind === 'main'), out: Voice[] = [];
    const heard = film.clips.filter(c => c.media && (c.kind === 'cover' ? c.mute === false : !c.mute));
    for (const c of heard) for (const g of [c.gain, c.duck, doc.media[c.media!].gain]) if (g !== undefined && !Number.isFinite(g)) throw new Error(`${c.ref}: ${JSON.stringify(g)} is not a level in dB`);
    // one level per file, measured over the parts that are used: neighbours from the same take keep the same level
    const level = new Map<string, number>();
    for (const id of new Set(heard.map(c => c.media!))) {
        const f = footage.get(id)!, { file, samples } = await f.pcm();
        if (!samples) continue;
        const parts = heard.filter(c => c.media === id).map(c => ({ from: Math.round(c.in! * S), to: Math.min(samples, Math.round(Math.min(sourceFrame(c, c.end), c.out ?? Infinity) * S)) })).filter(p => p.to > p.from).sort((a, b) => a.from - b.from);
        const cache = path.join(cacheDir(cfg, 'levels'), sha([file, parts]) + '.json');
        let lufs = readJson<number>(cache);
        if (lufs === null) { lufs = await loudnessOf(ffmpeg, parts.map(p => ({ file, ...p }))); writeJsonAtomic(cache, lufs); }
        // room tone is not a quiet voice: without words in it a source is raised a little, or not at all
        const most = words.get(id)?.length ? 24 : lufs < -45 ? 0 : 12;
        level.set(id, lufs <= -65 ? 0 : Math.max(-24, Math.min(most, -16 - lufs)));
    }
    const talk: [number, number][] = [];
    if (heard.some(c => c.duck)) for (const c of heard.filter(c => !c.duck && !c.loop)) {
        const known = words.get(c.media!), said: [number, number][] = [];
        if (known) for (const w of wordsOf(known, c, doc.fps)) said.push([w.start * S, w.end * S]);
        else {
            // nobody wrote down what is said here, so whatever stands out from the quiet of the source counts as talk
            const levels = await footage.get(c.media!)!.levels(), least = Math.max(-50, quietFloor(levels) + 10), speed = c.speed ?? 1;
            for (let f = c.heard[0]; f < c.heard[1]; f++) { const at = c.in! + (f - c.start) * speed; if ((levels[Math.round(at / doc.fps * 100)] ?? -100) > least) said.push([f * S, (f + 1) * S]); }
        }
        talk.push(...said);
    }
    talk.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < talk.length;) if (talk[i][0] - talk[i - 1][1] < RATE) { talk[i - 1][1] = Math.max(talk[i - 1][1], talk[i][1]); talk.splice(i, 1); } else i++;
    for (const c of heard) {
        const f = footage.get(c.media!)!, pcm = await f.pcm();
        if (!pcm.samples) continue;
        const speed = c.speed ?? 1, [first, last] = c.heard, lead = c.start - first;
        if (last <= first) continue;
        let { file, samples: have } = pcm, src = Math.round((c.in! - lead * speed) * S);
        const n = (last - first) * S;
        // a loop repeats the part between in and out, not the rest of the source
        const round = c.loop ? Math.max(1, Math.round(((c.out ?? doc.media[c.media!].frames) - c.in!) / speed * S)) : Infinity, need = Math.min(n, round);
        if (speed !== 1) {
            const steps: number[] = [];
            for (let r = speed; ;) { if (r < 0.5) { steps.push(0.5); r /= 0.5; } else if (r > 2) { steps.push(2); r /= 2; } else { steps.push(r); break; } }
            file = path.join(cacheDir(cfg, 'speed'), sha([VERSION, pcm.file, src, need, speed]) + '.pcm');
            if (fs.existsSync(file)) touch(file);
            else await atomically(file, tmp => run(ffmpeg, ['-y', '-loglevel', 'error', '-ss', (src / RATE).toFixed(6), '-t', (need * speed / RATE + 0.5).toFixed(4), ...audioInput(pcm.file), '-af', steps.map(x => `atempo=${x}`).join(','), '-c:a', 'pcm_s16le', '-f', 's16le', tmp]));
            have = Math.floor(fs.statSync(file).size / FRAME_BYTES);
            src = 0;
        }
        if (c.loop) have = Math.min(have, src + round);
        // where one take simply runs on into the next clip there is nothing to smooth over
        const i = main.indexOf(c), prev = main[i - 1], next = main[i + 1], runs = (a?: PlacedClip, b?: PlacedClip) => !!a && !!b && a.media === b.media && a.out === b.in && speed === 1 && (a.speed ?? 1) === 1 && (b.speed ?? 1) === 1 && !a.tail && !b.lead && !a.mute && !b.mute && a.gain === b.gain;
        const edge = Math.min(EDGE, Math.floor(n / 4));
        out.push({ file, have, src, at: first * S, n, gain: 10 ** (((level.get(c.media!) ?? 0) + (doc.media[c.media!].gain ?? 0) + (c.gain ?? 0)) / 20),
            fadeIn: c.fadeIn ? c.fadeIn * S : c.kind === 'main' && runs(prev, c) ? 0 : edge, fadeOut: c.fadeOut ? c.fadeOut * S : c.kind === 'main' && runs(c, next) ? 0 : edge,
            duck: c.duck ? talk : null, duckBy: 10 ** ((c.duck ?? 0) / 20), loop: !!c.loop });
    }
    return out;
}
/** Mix the plan into 48 kHz stereo floats, five seconds at a time. */
export function mix(voices: Voice[], total: number, file: string) {
    const out = fs.openSync(file, 'w'), W = RATE * 5, RAMP = RATE * 0.35, files = new Map<string, number>();
    try {
        for (const v of voices) if (!files.has(v.file)) files.set(v.file, fs.openSync(v.file, 'r'));
        for (let w = 0; w < total; w += W) {
            const len = Math.min(W, total - w), acc = new Float32Array(len * 2);
            for (const v of voices) {
                const from = Math.max(w, v.at), to = Math.min(w + len, v.at + v.n);
                for (let a = from; a < to;) {
                    let s = v.src + a - v.at;
                    if (v.loop) s = v.src + (a - v.at) % Math.max(1, v.have - v.src);
                    const n = Math.min(to - a, v.have - s);
                    if (n <= 0) break;
                    const lead = Math.max(0, -s);   // before the file begins there is silence
                    if (lead >= n) { a += n; continue; }
                    const buf = Buffer.alloc((n - lead) * FRAME_BYTES);
                    fs.readSync(files.get(v.file)!, buf, 0, buf.length, (s + lead) * FRAME_BYTES);
                    const x = new Int16Array(buf.buffer, buf.byteOffset, buf.length >> 1);
                    let d = v.duck ? v.duck.findIndex(([, b]) => b + RAMP > a + lead) : -1;
                    for (let k = lead; k < n; k++) {
                        const at = a + k, p = at - v.at;
                        let g = v.gain / 32768;
                        if (p < v.fadeIn) g *= p / v.fadeIn;
                        if (v.n - p < v.fadeOut) g *= (v.n - p) / v.fadeOut;
                        if (d >= 0) {
                            while (d < v.duck!.length && v.duck![d][1] + RAMP <= at) d++;
                            if (d >= v.duck!.length) d = -1;
                            else { const [x0, x1] = v.duck![d], near = Math.min((at - x0 + RAMP) / RAMP, (x1 + RAMP - at) / RAMP); if (near > 0) g *= 1 + (v.duckBy - 1) * Math.min(1, near); }
                        }
                        const o = (at - w) * 2, i = (k - lead) * 2;
                        acc[o] += x[i] * g;
                        acc[o + 1] += x[i + 1] * g;
                    }
                    a += n;
                }
            }
            fs.writeSync(out, new Uint8Array(acc.buffer));
        }
    } finally { fs.closeSync(out); for (const fd of files.values()) fs.closeSync(fd); }
}

/* ---------------------------------------------------------------- all of it */

export interface CutRender { file: string; srt: string | null; frames: number; pieces: number; made: number; lufs: number | null; seconds: number; size: [number, number]; damaged: { frame: number; message: string; sound?: boolean }[]; /** fingerprint() of what was rendered. */ cut: string }
/** Messages of decoders that carry on after a seek and lose nothing. */
const HARMLESS = /co located POCs|mmco: unref|number of reference frames|reference picture missing during reorder|Missing reference picture|Failed setup for format|hwaccel initiali[sz]ation|Last message repeated/;
export async function renderCut(ctx: CutContext, { profile, out, burn = false, target = -16, makeWay, wrote }: { profile: EncoderProfile; out: string; burn?: boolean; target?: number; makeWay?: (file: string) => void; wrote?: (file: string) => void }): Promise<CutRender> {
    const t0 = Date.now(), { cfg, doc, film, ffmpeg, chromium } = ctx, scale = profile.scale, W = even(doc.width * scale), H = even(doc.height * scale);
    // `vk disk --prune` leaves alone what was used lately
    for (const f of ctx.footage.values()) if (fs.existsSync(f.dir)) touch(f.dir);
    let opened: Promise<Browser> | null = null;
    const browser = () => (opened ??= launch(chromium));
    let layers: Layer[];
    try { layers = await drawLayers(ctx, browser, burn); } finally { if (opened) await (await opened as Browser).close(); }

    const cut = fingerprint(ctx), dir = cacheDir(cfg, 'pieces'), list = await pieces(ctx, layers, profile, W, H), file = (p: Piece) => path.join(dir, p.key + '.mp4'), notes = (p: Piece) => path.join(dir, p.key + '.txt');
    const missing = [...new Map(list.filter(p => { if (!fs.existsSync(file(p))) return true; touch(file(p)); if (fs.existsSync(notes(p))) touch(notes(p)); return false; }).map(p => [p.key, p])).values()], guard = renderGuard(cfg.dir, path.dirname(out));
    guard.check(true);
    let done = 0;
    await pool(missing, guard.limited ? 1 : 2, async p => {
        guard.check();
        await atomically(file(p), tmp => run(ffmpeg, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...p.args, tmp]).then(r => {
            // ffmpeg carries on over damaged footage with a frozen picture. Say so, now and every time the piece is reused
            const said = r.err.split('\n').filter(l => l.trim() && !HARMLESS.test(l));
            if (said.length) fs.writeFileSync(notes(p), said[0].replace(/^(\[[^\]]*\] )+/, '').slice(0, 200)); else fs.rmSync(notes(p), { force: true });
        }).catch(e => { throw new Error(`the picture at frame ${p.from} could not be made. ${e.message}`); }));
        if (++done % 10 === 0) ctx.say?.(`  picture ${done}/${missing.length}`);
    });

    sweepStopped(cacheDir(cfg, 'work'), out);
    const work = fs.mkdtempSync(path.join(cacheDir(cfg, 'work'), `r-${process.pid}-`));
    try {
        const index = path.join(work, 'list.txt'), sound = path.join(work, 'mix.f32'), partial = out.replace(/\.mp4$/, `.${process.pid}.partial.mp4`);
        fs.writeFileSync(index, list.map(p => `file '${file(p).replace(/'/g, `'\\''`)}'\n`).join(''));
        const voices = await soundPlan(ctx), total = film.frames * (RATE / doc.fps);
        const raw = ['-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', sound];
        let lufs: number | null = null;
        const heard: string[] = [];
        if (voices.length) {
            mix(voices, total, sound);
            const { err } = await run(ffmpeg, ['-hide_banner', '-nostats', ...raw, '-af', 'ebur128=framelog=quiet', '-f', 'null', '-']);
            const m = /I:\s+(-?[\d.]+) LUFS/.exec(err.slice(err.lastIndexOf('Summary:')));
            lufs = m ? Number(m[1]) : null;
            const gain = lufs === null || lufs <= -65 ? 0 : target - lufs;
            heard.push('-af', `volume=${gain.toFixed(2)}dB,alimiter=limit=0.7762:attack=4:release=60:level=disabled:latency=1`, '-c:a', audioCodec(ffmpeg), '-b:a', '256k', '-ar', String(RATE));
        }
        fs.mkdirSync(path.dirname(out), { recursive: true });
        try {
            await run(ffmpeg, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', index, ...(voices.length ? raw : []), '-map', '0:v', ...(voices.length ? ['-map', '1:a'] : []), '-c:v', 'copy', ...heard, '-movflags', '+faststart', partial]);
            const { out: crc } = await run(ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', partial, '-map', '0:v:0', '-c', 'copy', '-f', 'framecrc', '-']);
            const got = crc.toString('latin1').split('\n').filter(l => l && l[0] !== '#').length;
            if (got !== film.frames) throw new Error(`the finished file has ${got} frames, the cut has ${film.frames}`);
            makeWay?.(out);
            fs.renameSync(partial, out);
            wrote?.(out);
        } finally { fs.rmSync(partial, { force: true }); }
        const captions = out.replace(/\.mp4$/, '.srt'), cues = captionsOf(ctx);
        // captions of an earlier render must not stay beside a film they do not fit
        makeWay?.(captions);
        if (cues.length) { await atomically(captions, async tmp => fs.writeFileSync(tmp, srt(cues, doc.fps))); wrote?.(captions); } else fs.rmSync(captions, { force: true });
        for (const d of ['pieces', 'layers', 'speed', 'levels']) sweep(cacheDir(cfg, d), 1.5 * 1024 ** 3, t0 - 6e5);
        const damaged: CutRender['damaged'] = list.filter(p => fs.existsSync(notes(p))).map(p => ({ frame: p.from, message: fs.readFileSync(notes(p), 'utf8') }));
        for (const [id, f] of ctx.footage) {
            const c = film.clips.filter(c => c.media === id && (c.kind === 'cover' ? c.mute === false : !c.mute)).sort((a, b) => a.start - b.start)[0], message = c ? await f.soundDamage() : null;
            if (message) damaged.push({ frame: c.start, message, sound: true });
        }
        return { file: out, cut, damaged, srt: cues.length ? captions : null, frames: film.frames, pieces: list.length, made: missing.length, lufs, seconds: (Date.now() - t0) / 1000, size: [W, H] };
    } finally { fs.rmSync(work, { recursive: true, force: true }); }
}
/** Single film frames as they will look in the render, without rendering it. */
export async function renderFrames(ctx: CutContext, frames: number[], name: (f: number) => string, burn: boolean) {
    const { doc: { width: W, height: H }, chromium, ffmpeg } = ctx;
    let opened: Promise<Browser> | null = null, layers: Layer[];
    try { layers = await drawLayers(ctx, () => (opened ??= launch(chromium)), burn, frames); } finally { if (opened) await (await opened as Browser).close(); }
    for (const p of await pieces(ctx, layers, { scale: 1 } as EncoderProfile, W, H, frames)) await atomically(name(p.from), async tmp => {
        const { err } = await run(ffmpeg, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...p.args, tmp]);
        // ffmpeg can end well without a picture, and an older one of that name must not pass for it
        if (!fs.existsSync(tmp)) throw new Error(`no picture at film frame ${p.from}${err ? `: ${err.trim().slice(-200)}` : ''}`);
    });
    return frames.map(name);
}
/** Everything a render is made from. A render with another fingerprint shows an older film. */
export function fingerprint({ cfg, doc, film, footage, words }: CutContext) {
    const used = [...new Set(film.clips.map(c => c.media).filter(Boolean) as string[])].sort();
    return sha([VERSION, doc, used.map(id => [footage.get(id)!.key, words.get(id)?.map(w => [w.a, w.b, w.text]) ?? null]), film.clips.some(c => c.graphic) ? sourceHash(cfg, seen(cfg)) : '']);
}
