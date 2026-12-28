/**
 * What is said in the footage, word by word, and cutting by it. On macOS 26 the system's own recognizer runs on this
 * machine. Anywhere else a transcript is imported (Whisper JSON with word times, or SRT / VTT).
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CutDoc, CutMedia, PlacedClip } from '../../types/cut.js';
import { fixed, join, parseSubtitleCues, retime, sentences, smooth, subtitleWords, tidy, tokens, whole, type Transcript, type Word } from '../../templates/vk-transcript.mjs';
import { CutError } from '../../templates/vk-cut.mjs';
import { exec, readJson, run, shown, tc } from './core.mjs';
import { KIT_DIR } from './env.mjs';
import { FRAME_BYTES, RATE } from './footage.mjs';

export { differences, fixed, join, retime, sentences, tidy, tokens, whole, type Transcript, type Word } from '../../templates/vk-transcript.mjs';

/* ---------------------------------------------------------------- getting one */

function recognizer(): string {
    if (process.platform !== 'darwin' || parseInt(os.release()) < 25) throw new CutError('no-speech', 'speech to text here needs macOS 26. On this machine make a transcript with word times (Whisper: --word_timestamps True --output_format json) and add it with: vk cut text ID --import FILE.json');
    const src = path.join(KIT_DIR, 'templates', 'vk-transcribe.swift'), key = crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex').slice(0, 10);
    const dir = path.join(os.homedir(), '.cache', 'video-kit'), bin = path.join(dir, `transcribe-${key}`);
    if (!fs.existsSync(bin)) {
        fs.mkdirSync(dir, { recursive: true });
        const tmp = `${bin}.${process.pid}`, r = spawnSync('swiftc', ['-O', '-parse-as-library', src, '-o', tmp], { encoding: 'utf8' });
        if (r.status !== 0) throw new CutError('no-speech', r.error ? 'speech to text needs the Swift compiler: run xcode-select --install, or import a transcript with vk cut text ID --import FILE' : `the speech helper did not compile: ${r.stderr.slice(-600)}`);
        fs.renameSync(tmp, bin);
    }
    return bin;
}
export async function transcribe(ffmpeg: string, input: string[], lang: string, times = false): Promise<Transcript> {
    const bin = recognizer(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-speech-'));
    try {
        const wav = path.join(dir, 'a.wav'), json = path.join(dir, 'a.json');
        await run(ffmpeg, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', ...input, '-vn', '-ac', '1', '-ar', '16000', wav]);
        const r = await exec(bin, [wav, lang, json, ...(times ? ['times'] : [])]), got = readJson<Transcript>(json);
        if (r.code === 3) throw new CutError('no-speech', `${r.err.trim()}. Add the language under System Settings, Keyboard, Dictation, or import a transcript with vk cut text ID --import FILE`);
        if (r.code !== 0 || !got) throw new CutError('no-speech', `speech to text failed: ${r.err.trim().slice(-400)}`);
        return { ...got, asked: lang, words: got.words.map(w => ({ ...w, text: w.text.trim() })).filter(w => w.text) };
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Whisper JSON (word times), this tool's own JSON, SRT or VTT. Subtitles have no word times: they are spread out. */
export function parseTranscript(text: string, lang: string): Transcript {
    if (/^\s*[[{]/.test(text)) {
        const j = JSON.parse(text), rows = Array.isArray(j) ? j : j.words ?? (j.segments ?? []).flatMap((s: { words?: unknown[] }) => s.words ?? []);
        const words: Word[] = rows.map((w: Record<string, unknown>) => ({ a: Number(w.a ?? w.start), b: Number(w.b ?? w.end), text: String(w.text ?? w.word ?? '').trim(), conf: (w.conf ?? w.probability ?? null) as number | null })).filter((w: Word) => w.text);
        if (!words.length || words.some(w => !(w.b >= w.a))) throw new CutError('transcript', 'the JSON has no words with "start" and "end". With Whisper use --word_timestamps True');
        return { engine: j.engine ?? 'imported', lang: j.lang ?? j.language ?? lang, approx: j.approx === true || undefined, words: words.sort((x, y) => x.a - y.a) };
    }
    const words = parseSubtitleCues(text, 'cli').flatMap(cue => subtitleWords(cue.text, cue.start, cue.end));
    if (!words.length) throw new CutError('transcript', 'no words found: use Whisper JSON with word times, SRT or VTT');
    return { engine: 'subtitles', lang, approx: true, words };
}

/** Transcripts are part of the film, not of the cache: captions and every quote depend on them. */
export const transcriptFile = (root: string, id: string) => path.join(root, 'transcripts', `${id}.json`);
/** People correct these by hand. A slip of the pen must not look like a source nobody has transcribed yet. */
function current(file: string): Transcript | null {
    let text: string;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
    try { return JSON.parse(text); } catch (e) { throw new CutError('transcript', `${shown(file)} is not valid JSON: ${(e as Error).message}. Correct it, or move it away to have the footage transcribed again`); }
}
const olderDir = (root: string) => path.join(root, 'transcripts', 'older');
const fits = (t: Transcript | null, m: CutMedia) => !!t && Array.isArray(t.words) && !(t.mark && m.mark && t.mark !== m.mark) && (t.track ?? 1) === (m.track ?? 1) && !(t.asked && t.asked !== (m.lang ?? 'en-US'));
/** The transcript of a source as it is now. One set aside earlier fits again after a relink or a language is undone. */
export function readTranscript(root: string, id: string, m: CutMedia): Transcript | null {
    const now = current(transcriptFile(root, id));
    if (fits(now, m)) return now;
    let names: string[] = [];
    try { names = fs.readdirSync(olderDir(root)).filter(n => n.startsWith(`${id}.`) && /^\d+\.json$/.test(n.slice(id.length + 1))).sort().reverse(); } catch {}
    for (const n of names) { const t = readJson<Transcript>(path.join(olderDir(root), n)); if (fits(t, m)) return t; }
    return null;
}
/** Saves a transcript. One that is replaced is kept, because somebody may have corrected it by hand. Returns where. */
export function saveTranscript(root: string, id: string, m: CutMedia, t: Transcript, levels: Int8Array): string | null {
    const file = transcriptFile(root, id), words = whole(t.words);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const { words: list, ...head } = { ...t, times: undefined, mark: m.mark, track: m.track, words: t.times?.length ? retime(words, t.times, levels) : t.engine === 'apple-dictation' ? words : tidy(words, levels) };
    const text = `${JSON.stringify(head).slice(0, -1)},"words":[\n${list.map(w => JSON.stringify(w)).join(',\n')}\n]}\n`;
    let kept: string | null = null;
    try {
        if (fs.readFileSync(file, 'utf8') === text) return null;
        fs.mkdirSync(olderDir(root), { recursive: true });
        kept = path.join(olderDir(root), `${id}.${Date.now()}.json`);
        fs.renameSync(file, kept);
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; kept = null; }
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
    return kept;
}

/* ---------------------------------------------------------------- words and quotes */

export interface Spoken { words: Word[]; approx: boolean; engine: string; lang: string; asked?: string }
export function spokenIn(root: string, id: string, m: CutMedia): Spoken | null {
    const t = readTranscript(root, id, m);
    return t && { words: fixed(t.words, m.fix), approx: !!t.approx, engine: t.engine, lang: t.lang, asked: t.asked };
}

function distance(a: string[], b: string[]) {
    const row = b.map((_, i) => i + 1);
    let left = 0;
    a.forEach((x, i) => { let diag = i; left = i + 1; row.forEach((up, j) => { const v = Math.min(up + 1, left + 1, diag + Number(x !== b[j])); diag = up; row[j] = left = v; }); });
    return left;
}
/**
 * Word index range of a quote, or of sentences "s12" / "s12-s14". It has to be unique inside `within`. Otherwise the
 * error lists the places, or the closest wording when nothing matches.
 */
export function locate(words: Word[], quote: string, name: string, within: [number, number] = [0, words.length - 1], first = false): [number, number] {
    const s = /^s(\d+)(?:-s?(\d+))?$/.exec(quote.trim());
    if (s) {
        const all = sentences(words), a = all[+s[1]], b = all[+(s[2] ?? s[1])];
        if (!a || !b || b[1] < a[0]) throw new CutError('quote', `${name} has sentences s0 to s${all.length - 1}, not ${quote}`);
        if (b[1] < within[0] || a[0] > within[1]) throw new CutError('quote', `${quote} is not in ${name}`);
        return [Math.max(a[0], within[0]), Math.min(b[1], within[1])];
    }
    const want = tokens(quote), have: string[] = [], own: number[] = [];
    if (!want.length) throw new CutError('quote', 'the quote is empty');
    for (let i = within[0]; i <= within[1]; i++) for (const t of tokens(words[i].text)) { have.push(t); own.push(i); }
    const hits: number[] = [];
    for (let i = 0; i + want.length <= have.length; i++) if (want.every((t, k) => have[i + k] === t)) hits.push(i);
    const line = (i: number, n: number) => `${tc(words[own[i]].a)} “${join(words.slice(Math.max(0, own[i] - 3), own[Math.min(own.length - 1, i + n - 1)] + 4))}”`;
    if (!hits.length) {
        let best = Infinity, at = 0;
        for (let i = 0; i + want.length <= have.length; i++) { const d = distance(want, have.slice(i, i + want.length)); if (d < best) { best = d; at = i; } }
        const near = best <= Math.max(1, want.length * 0.4) ? ` Closest: ${line(at, want.length)}` : '';
        throw new CutError('quote', `“${quote}” is not in ${name}${within[0] || within[1] < words.length - 1 ? ' at that point' : ''}.${near}`, near ? { a: words[own[at]].a } : undefined);
    }
    if (hits.length > 1 && !first) throw new CutError('quote', `“${quote}” is in ${name} ${hits.length} times. Quote a few more words:\n${hits.slice(0, 8).map(i => '  ' + line(i, want.length)).join('\n')}`);
    return [own[hits[0]], own[hits[0] + want.length - 1]];
}

/**
 * Where to cut beside a word, as a film-rate frame. Word ends come back early, while the voice is still fading, so the
 * way out is the first quiet moment before the next word, and the way in is the last one before the word starts.
 */
export function snap({ words, levels }: { words: Word[]; levels: Int8Array }, i: number, side: 'in' | 'out', fps: number, max: number) {
    const w = words[i], prev = words[i - 1], next = words[i + 1];
    if (w.a * fps >= max) throw new CutError('range', `“${w.text}” is said at ${tc(w.a)}, after the end of the file (${tc(max / fps)}). The transcript belongs to another version of it`);
    const [lo, hi] = side === 'in' ? [Math.max(0, prev ? prev.b - 0.03 : 0, w.a - 0.4), w.a + 0.03] : [w.b - 0.03, Math.min(next ? next.a + 0.03 : Infinity, w.b + 0.6)];
    const level = (f: number) => { const k = Math.round(f / fps * 100); return levels.length ? Math.max(smooth(levels, k - 1), smooth(levels, k)) : -100; };
    let from = Math.max(0, Math.ceil(lo * fps - 1e-6)), to = Math.min(max, Math.floor(hi * fps + 1e-6));
    if (to < from) from = to = Math.min(max, Math.max(0, Math.round((side === 'in' ? w.a : w.b) * fps)));
    let low = Infinity;
    for (let f = from; f <= to; f++) low = Math.min(low, level(f));
    let best = side === 'in' ? to : from;
    while (level(best) > low + 4) best += side === 'in' ? -1 : 1;
    return { frame: best, db: levels.length ? level(best) : null };
}

/**
 * The words heard while a placed clip plays, with their film frames. A word belongs where its middle is. Sound that
 * leads or trails its picture counts as far as it is really heard.
 */
export function wordsOf(words: Word[], c: PlacedClip, fps: number) {
    const speed = c.speed ?? 1, [from, to] = c.heard, at = (t: number) => c.start + (t * fps - c.in!) / speed;
    return words.flatMap((w, index) => {
        const mid = at((w.a + w.b) / 2);
        return mid < from || mid >= to ? [] : [{ ...w, index, start: Math.max(from, at(w.a)), end: Math.min(to, at(w.b)) }];
    });
}
export const quietFloor = (levels: Int8Array) => { const s = Int8Array.from(levels).sort(); return s[Math.floor(s.length * 0.15)] ?? -100; };
export const audioInput = (pcm: string) => ['-f', 's16le', '-ar', String(RATE), '-ac', String(FRAME_BYTES / 2), '-i', pcm];
export const langOf = (doc: CutDoc, id: string) => doc.media[id].lang ?? 'en-US';
