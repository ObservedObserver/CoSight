import type { TimelineProblem } from '../types/timeline.js';
import type { ProbeMessage } from '../types/player.js';
/**
 * Runs inside the film page, only when the review page asks for it (never during a render). Reads the film's own
 * modules by the house convention and publishes them as window.__reviewDetails, so the review timeline shows named
 * shots, chapters, voice lines, subtitles and text layers without any per-project wiring:
 *
 *   src/film.tsx      SHOTS: [{ id, from, to, C }]  (+ FILM_DURATION)
 *   src/chapters.tsx  CHAPTERS(): [{ at, name }]     (a function or an array)
 *   src/vo.ts         LINES: [{ id, text, start, end, file, take? }]
 *   src/subs*.json    [{ a, b, t }]
 *   src/scenes/c*_*.tsx | s*_*.tsx | end.tsx   SHOTS / BEATS() / NOTES(), used for the source file of each shot
 *
 * Served by the kit's Vite plugin as a virtual module, so these imports are the same module instances the film uses.
 * A project that sets window.__reviewDetails itself keeps its own version. A composition that does not play src/film.tsx
 * (covers, a short cut with its own shot list) is recognised by its cut points and left on the basic cut view.
 * The probe labels story times as "source" for compatibility. The review page converts them to film time.
 */
// The four lines marked vk:… hold the default layout. A project that sets "layout" in video-kit.json gets them
// rewritten by the plugin when it serves this module (import.meta.glob only takes literals).
type Table<T> = T[] | (() => T[]);
type Marker = { at: number; to?: number; text?: string; head?: string; kicker?: string; sub?: string };
interface FilmModule {
    SHOTS?: { id: string; from: number; to: number; track?: string; C?: { name: string } }[];
    FILM_DURATION?: number;
    CUTS?: unknown;
    LANG?: string;
    CHAPTERS?: Table<{ at: number; name: string }>;
    BEATS?: Table<Marker>;
    NOTES?: Table<Marker>;
    LINES?: { id: string; start: number; end: number; text: string; say?: string; file?: string; take?: string }[];
    VO_ESTIMATED?: boolean;
    default?: { a: number; b: number; t: string }[];
}

const LAYOUT = {"film":"/src/film.tsx","chapters":"/src/chapters.tsx","voice":"/src/vo.ts","lang":"/src/lang.ts"};   // vk:layout
const core = import.meta.glob<FilmModule>(['/src/film.tsx', '/src/chapters.tsx', '/src/vo.ts', '/src/lang.ts']);   // vk:core
const scenes = import.meta.glob<FilmModule>(['/src/scenes/c[0-9]*.tsx', '/src/scenes/s[0-9]*.tsx', '/src/scenes/end.tsx']);   // vk:scenes
const subtitles = import.meta.glob<FilmModule>('/src/subs*.json');   // vk:subs
const rel = (key: string) => key.replace(/^\//, '');

// The parent chooses the review language independently of the film's LANG.
const msg = window.__vkReviewMessage || ((key: string, ...args: unknown[]) => ({ key, args }));
const problems: ProbeMessage[] = [];
async function load(table: Record<string, () => Promise<FilmModule>>, key: string) {
    if (!table[key]) return null;
    try { return await table[key](); } catch (e) { problems.push(msg('probe.load', rel(key), e instanceof Error ? e.message : String(e))); return null; }
}
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
// These rows were already excluded from the legacy tables. Keep the reason for timeline queries.
const timelineProblems: TimelineProblem[] = [];
function validSpan(trackId: string, id: string, start: number, end: number) {
    if (num(start) && num(end) && end > start) return true;
    timelineProblems.push({ code: 'clip.invalidTime', severity: 'warning', trackId, params: { id } });
    return false;
}
const plain = (s: unknown) => String(s ?? '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
const call = <T>(v?: Table<T>) => { try { return typeof v === 'function' ? v() : v; } catch (e) { problems.push(String(e instanceof Error ? e.message : String(e))); return null; } };

async function build() {
    const d = window.__director;
    if (!d) return { ok: false, reason: msg('probe.director') };
    const film = await load(core, LAYOUT.film);
    const shots = Array.isArray(film?.SHOTS) ? film.SHOTS.filter(s => s && validSpan('shots', s.id, s.from, s.to)) : [];
    if (!shots.length) return { ok: false, reason: msg('probe.shots', rel(LAYOUT.film)) };
    // Is this composition that film? Its cut points are the shot starts, and it is as long as the shot list.
    const lead = Number(d.lead || 0);
    const duration = num(d.duration) ? d.duration : d.totalFrames / d.fps - lead;
    const mine = shots.slice(1).map(s => s.from), cuts = d.cuts || [];
    const matches = (offset: number) => mine.every((c, i) => Math.abs(c + offset - cuts[i]) < 0.02);
    const sameLength = Math.abs((num(film?.FILM_DURATION) ? film.FILM_DURATION : shots.at(-1)!.to) - duration) < 0.12;
    const wrongCut = () => ({ ok: false, reason: msg('probe.wrongCut', rel(LAYOUT.film)) });
    if (!sameLength || mine.length !== cuts.length) return wrongCut();
    // Prefer page time, including empty lists and differences within tolerance. Never repair published cuts here.
    if (!matches(lead)) {
        if (!lead) return wrongCut();
        const code = matches(2 * lead) ? 'probe.doubleLead' : matches(0) ? 'probe.missingLead' : null;
        if (!code) return wrongCut();
        problems.push(msg(code, lead));
        timelineProblems.push({ code, severity: code === 'probe.doubleLead' ? 'warning' : 'info', params: { lead } });
    }

    // Where each shot's component lives: the chapter module that exports it.
    const owners = new Map<unknown, string>();
    const beats = [], notes = [];
    for (const key of Object.keys(scenes).sort()) {
        const mod = await load(scenes, key);
        if (!mod) continue;
        const file = key.replace(/^\//, '');
        for (const value of Object.values(mod)) {
            if (typeof value === 'function') owners.set(value, file);
            else if (value && typeof value === 'object' && !Array.isArray(value)) for (const inner of Object.values(value)) if (typeof inner === 'function') owners.set(inner, file);
        }
        if (mod.CUTS) {   // chapter modules of the current engine: text layers are listed per chapter
            for (const b of call(mod.BEATS) || []) if (b && num(b.at)) beats.push({ ...b, file });
            for (const n of call(mod.NOTES) || []) if (n && num(n.at)) notes.push({ ...n, file });
        }
    }
    const chaptersMod = await load(core, LAYOUT.chapters);
    const chapters = (call(chaptersMod?.CHAPTERS) || []).filter(c => c && num(c.at) && c.name).sort((a, b) => a.at - b.at);
    const chapterAt = (t: number) => { let name = ''; for (const c of chapters) if (c.at <= t + 0.5) name = c.name; return name; };

    const tracks = [];
    if (chapters.length) tracks.push({ id: 'chapters', label: msg('track.chapter'), kind: 'chapter', clips: chapters.map((c, i) => ({
        id: `chapter-${i + 1}`, label: plain(c.name), start: Math.max(0, c.at), end: chapters[i + 1]?.at ?? duration, kind: 'chapter', source: rel(LAYOUT.chapters),
    })) });
    tracks.push({ id: 'shots', label: msg('track.shot'), kind: 'shot', declFile: rel(LAYOUT.film), clips: shots.map(s => {
        const file = owners.get(s.C) || rel(LAYOUT.film);
        return { id: s.id, label: s.id, start: s.from, end: s.to, kind: 'shot', chapter: chapterAt(s.from), file,
            track: s.track, component: s.C?.name, source: file + (s.C?.name ? ' · ' + s.C.name : '') };
    }) });

    const vo = await load(core, LAYOUT.voice);
    const lines = Array.isArray(vo?.LINES) ? vo.LINES.filter(l => l && l.id && validSpan('voice', l.id, l.start, l.end)) : [];
    if (lines.length) tracks.push({ id: 'voice', declFile: rel(LAYOUT.voice), label: vo?.VO_ESTIMATED ? msg('track.estimated') : msg('track.voice'), kind: 'voice', auto: true, clips: lines.map(l => ({
        id: l.id, label: l.id, text: plain(l.text), start: l.start, end: l.end, kind: 'voice', source: l.file || null, take: l.take || null,
        ...(l.say && plain(l.say) !== plain(l.text) && { say: plain(l.say) }),
    })) });

    // Subtitles: the one cue file, or the one for the film's language.
    const subKeys = Object.keys(subtitles);
    let subKey = subKeys.length === 1 ? subKeys[0] : null;
    if (!subKey && subKeys.length) {
        const lang = (await load(core, LAYOUT.lang))?.LANG;
        subKey = subKeys.find(k => lang && k.endsWith(`_${lang}.json`)) || null;
    }
    const cueMod = subKey ? await load(subtitles, subKey) : null;
    const cues = (Array.isArray(cueMod?.default) ? cueMod.default : []).filter((c, i) => c && validSpan('subs', `sub-${i + 1}`, c.a, c.b) && c.t);
    if (cues.length) tracks.push({ id: 'subs', label: msg('track.subs'), kind: 'text', clips: cues.map((c, i) => ({
        id: `sub-${i + 1}`, label: plain(c.t), start: c.a, end: c.b, kind: 'text', source: subKey!.replace(/^\//, ''),
    })) });

    const span = (rows: Marker[], i: number, cap: number) => Math.min(duration, rows[i].to ?? Infinity, rows[i + 1]?.at ?? Infinity, rows[i].at + cap);
    beats.sort((a, b) => a.at - b.at); notes.sort((a, b) => a.at - b.at);
    const heads = beats.filter(b => b.head || b.kicker);
    if (heads.length) tracks.push({ id: 'headlines', label: msg('track.headlines'), kind: 'text', clips: heads.map((b, i) => ({
        id: `head-${i + 1}`, label: plain(b.head || b.kicker), text: plain([b.kicker, b.head, b.sub].filter(Boolean).join(' · ')), start: Math.max(0, b.at), end: span(heads, i, 60), kind: 'text', source: b.file,
    })).filter(c => validSpan('headlines', c.id, c.start, c.end)) });
    const texts = notes.filter(n => n.text);
    if (texts.length) tracks.push({ id: 'annotations', label: msg('track.annotations'), kind: 'text', clips: texts.map((n, i) => ({
        id: `note-${i + 1}`, label: plain(n.text), start: Math.max(0, n.at), end: span(texts, i, 20), kind: 'text', source: n.file,
    })).filter(c => validSpan('annotations', c.id, c.start, c.end)) });

    return { ok: true, details: { title: document.title || '', clock: 'source', auto: true, duration, layers: [], tracks,
        description: msg('probe.description'), problems } };
}

const result = await build().catch(e => ({ ok: false, reason: String(e?.message || e) }));
window.__reviewAuto = { ok: result.ok, reason: result.reason || '', problems, ...(timelineProblems.length && { timelineProblems }) };
// A project's own details win, whether they arrived before or after this.
if ('details' in result && result.details && !window.__reviewDetails) {
    // A headless scan keeps localization keys; the parent UI supplies its own translator.
    Object.assign(window, { __reviewDetails: result.details });
}
export default window.__reviewAuto;
