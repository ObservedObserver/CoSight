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
import { CutError } from '../../templates/vk-cut.mjs';
import { exec, readJson, run, shown, tc } from './core.mjs';
import { KIT_DIR } from './env.mjs';
import { FRAME_BYTES, RATE } from './footage.mjs';

/** a, b: seconds in the source file. */
export interface Word { a: number; b: number; text: string; conf?: number | null }
export interface Transcript {
    engine: string;
    lang: string;
    /** The language asked for and the file listened to (CutMedia.mark): another language or file needs a new transcript. */
    asked?: string;
    mark?: string;
    /** The sound track listened to. */
    track?: number;
    approx?: boolean;
    words: Word[];
    /** The same speech from the recognizer that times words well. Only while a transcript is being made. */
    times?: Word[] | null;
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const SAME: Record<string, string> = { '1st': 'first', '2nd': 'second', '3rd': 'third', '&': 'and' };
/** Text as comparable tokens: lower case, no punctuation, one per CJK character. */
export const tokens = (s: string) => (s.toLowerCase().replace(/’/g, "'").match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])[\p{L}\p{N}'])+|&/gu) ?? []).map(t => SAME[t] ?? t);
export function join(words: { text: string }[]) {
    let out = '';
    for (const { text } of words) out += out && text && !(CJK.test(out.at(-1)!) || CJK.test(text[0]) || /^[\p{P}]/u.test(text) && !/^["'“‘([]/.test(text)) && !/[，。！？、；：]$/.test(out) ? ' ' + text : text;
    return out;
}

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

const stamp = (s: string) => s.trim().replace(',', '.').split(':').reduce((n, x) => n * 60 + Number(x), 0);
/** Whisper JSON (word times), this tool's own JSON, SRT or VTT. Subtitles have no word times: they are spread out. */
export function parseTranscript(text: string, lang: string): Transcript {
    if (/^\s*[[{]/.test(text)) {
        const j = JSON.parse(text), rows = Array.isArray(j) ? j : j.words ?? (j.segments ?? []).flatMap((s: { words?: unknown[] }) => s.words ?? []);
        const words: Word[] = rows.map((w: Record<string, unknown>) => ({ a: Number(w.a ?? w.start), b: Number(w.b ?? w.end), text: String(w.text ?? w.word ?? '').trim(), conf: (w.conf ?? w.probability ?? null) as number | null })).filter((w: Word) => w.text);
        if (!words.length || words.some(w => !(w.b >= w.a))) throw new CutError('transcript', 'the JSON has no words with "start" and "end". With Whisper use --word_timestamps True');
        return { engine: j.engine ?? 'imported', lang: j.lang ?? j.language ?? lang, approx: j.approx === true || undefined, words: words.sort((x, y) => x.a - y.a) };
    }
    const words: Word[] = [];
    for (const block of text.replace(/\r/g, '').split(/\n\s*\n/)) {
        const m = /([\d:.,]+)\s*-->\s*([\d:.,]+)[^\n]*\n([\s\S]+)/.exec(block);
        if (!m) continue;
        const a = stamp(m[1]), b = stamp(m[2]), parts = m[3].replace(/<[^>]+>|\{[^}]+\}/g, '').replace(/\n/g, ' ').match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]\p{P}*|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])\S)+/gu) ?? [];
        const total = parts.reduce((n, p) => n + p.length, 0) || 1;
        let at = 0;
        for (const p of parts) { words.push({ a: a + (b - a) * at / total, b: a + (b - a) * (at + p.length) / total, text: p, conf: null }); at += p.length; }
    }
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

/* ---------------------------------------------------------------- words, sentences, quotes */

/** Punctuation that came back as a word of its own, or at the front of the next one, belongs to the word before it. */
export function whole(words: Word[]): Word[] {
    const out: Word[] = [];
    for (const w of words) {
        const [, lead, rest] = /^([，。！？、；：,.!?;:…]*)\s*([\s\S]*)$/.exec(w.text)!, prev = out.at(-1);
        if (lead && prev && !/[\p{P}]$/u.test(prev.text)) prev.text += lead;
        if (rest && tokens(rest).length) out.push({ ...w, text: lead && !prev ? w.text : rest }); else if (rest && prev) prev.text += rest;
    }
    return out;
}
/** Level of the 50 ms around each 10 ms step, so one quiet sample between two syllables does not look like a pause. */
const smooth = (levels: Int8Array, k: number) => { let m = -100; for (let i = Math.max(0, k - 2); i <= Math.min(levels.length - 1, k + 2); i++) if (levels[i] > m) m = levels[i]; return m; };
/** How many letters it takes to say a word: "85%" is written short and said long. The same as its length for plain words. */
function letters(text: string) {
    const caps = (text.match(/\p{Lu}/gu) ?? []).length > 1 && !/\p{Ll}/u.test(text);
    let n = 0;
    for (const ch of text) n += /\p{N}/u.test(ch) ? 6 : /[%‰°$€£¥]/.test(ch) ? 7 : caps && /\p{Lu}/u.test(ch) ? 4 : 1;
    return n;
}
/**
 * The recognizer hides a pause inside the word after it: "how. [pause] In" comes back with "In" lasting a second.
 * Such a word is longer than anyone takes to say it. Its start moves to the end of the quiet stretch inside it. Quiet
 * is judged against the sound right there, because music under the voice never gets silent.
 */
export function tidy(words: Word[], levels: Int8Array): Word[] {
    if (!levels.length) return words;
    return words.map(w => {
        const n = letters(w.text), short = n > [...w.text].length, usual = 0.3 + (CJK.test(w.text) ? 0.25 : 0.05) * n;
        if (w.b - w.a <= Math.max(0.55, usual)) return w;
        const from = Math.floor(w.a * 100), to = Math.min(levels.length, Math.floor(w.b * 100));
        let low = 0, high = -100, at = -1;
        for (let k = from; k < to; k++) { const v = smooth(levels, k); if (v <= low) { low = v; at = k; } if (v > high) high = v; }
        if (at < 0 || high - low < 10) return w;
        const quiet = low + Math.min(8, (high - low) / 2);
        let end = at;
        while (end < to && smooth(levels, end) <= quiet) end++;
        // numbers and spelled-out names have gaps between their syllables too: only a part long enough for all of it will do
        if (to - end >= (short ? 3.5 * n : 100 * Math.min(0.25, (CJK.test(w.text) ? 0.1 : 0.04) * n))) return { ...w, a: end / 100 };
        // nothing is left of the word behind the quiet: it was said before the pause, not after it
        while (at > from && smooth(levels, at - 1) <= quiet) at--;
        return at - from >= (short ? 3.5 * n : 6) ? { ...w, b: at / 100 } : w;
    });
}
/** Aligned differences between two token lists, close to the diagonal (both come from the same film). */
export function differences(a: string[], b: string[], band = 240): { i: number; ni: number; j: number; nj: number }[] {
    // nothing alike to line up, and the table would take hundreds of megabytes
    if (!a.length || !b.length || (a.length + 1) * (2 * (band + Math.abs(a.length - b.length)) + 1) > 4e7) return a.length || b.length ? [{ i: 0, ni: a.length, j: 0, nj: b.length }] : [];
    const reach = band + Math.abs(a.length - b.length), W = 2 * reach + 1, cost = new Uint32Array((a.length + 1) * W).fill(1e9), at = (i: number, j: number) => i * W + j - i + reach;
    for (let i = 0; i <= a.length; i++) for (let j = Math.max(0, i - reach); j <= Math.min(b.length, i + reach); j++) {
        let v = i || j ? 1e9 : 0;
        if (i && j) v = Math.min(v, cost[at(i - 1, j - 1)] + (a[i - 1] === b[j - 1] ? 0 : 3));
        if (i && j - i + 1 <= reach) v = Math.min(v, cost[at(i - 1, j)] + 2);
        if (j && i - j + 1 <= reach) v = Math.min(v, cost[at(i, j - 1)] + 2);
        cost[at(i, j)] = v;
    }
    const out: { i: number; ni: number; j: number; nj: number }[] = [];
    for (let i = a.length, j = b.length; i || j;) {
        const v = cost[at(i, j)];
        let di = 0, dj = 0;
        if (i && j && v === cost[at(i - 1, j - 1)] + (a[i - 1] === b[j - 1] ? 0 : 3)) di = dj = 1;
        else if (i && j - i + 1 <= reach && v === cost[at(i - 1, j)] + 2) di = 1;
        else dj = 1;
        if (!(di && dj && a[i - 1] === b[j - 1])) {
            const d = out.at(-1);
            if (d && d.i === i && d.j === j) { d.i -= di; d.ni += di; d.j -= dj; d.nj += dj; } else out.push({ i: i - di, ni: di, j: j - dj, nj: dj });
        }
        i -= di; j -= dj;
    }
    return out.reverse();
}

/** Dictation hands out numbers and initials in parts, "8" "5" "% ", with a space only after the last one. */
function rejoined(times: Word[]): Word[] {
    const out: Word[] = [];
    for (const w of times) {
        const p = out.at(-1);
        if (p && ((/[\d.,:$€£¥]$/.test(p.text) && /^[\d.,:%‰°]/.test(w.text) && /\d/.test(p.text + w.text)) || (/(^|\P{L})\p{Lu}+$/u.test(p.text) && /^\p{Lu}+(\P{L}|$)/u.test(w.text)))) Object.assign(p, { text: p.text + w.text, b: w.b });
        else out.push({ ...w });
    }
    return out;
}
/**
 * Put the times of one recognizer on the words of another. The speech model hears the right words but places them up to
 * half a second early, which cuts off the ends of sentences. A word both heard gets the time dictation gave it. A word
 * only one of them heard keeps its own time, moved by what the words around it were off by.
 */
export function retime(words: Word[], parts: Word[], levels: Int8Array): Word[] {
    const times = rejoined(parts);
    const list = (ws: Word[]) => ws.flatMap((w, i) => tokens(w.text).map(t => [t, i] as const)), A = list(words), B = list(times), hit = new Map<number, { a: number; b: number; n: number }>();
    let i = 0, j = 0;
    for (const d of [...differences(A.map(x => x[0]), B.map(x => x[0])), { i: A.length, ni: 0, j: B.length, nj: 0 }]) {
        for (; i < d.i; i++, j++) { const k = A[i][1], g = times[B[j][1]], h = hit.get(k); hit.set(k, h ? { a: Math.min(h.a, g.a), b: Math.max(h.b, g.b), n: h.n + 1 } : { a: g.a, b: g.b, n: 1 }); }
        i = d.i + d.ni; j = d.j + d.nj;
    }
    // the same word said again nearby is not a match: it has to be about where the word was first heard
    for (const [k, h] of hit) { const w = words[k]; if (h.n < tokens(w.text).length || h.a < w.a - 0.4 || h.a > w.b + 0.8 || h.b - h.a > Math.max(2, 0.1 * letters(w.text))) hit.delete(k); }
    const calm = tidy(words, levels), off = words.map((w, k) => { const h = hit.get(k); return h && w.b - w.a < 0.6 ? h.b - w.b : null; });
    const around = (k: number) => {
        const v: number[] = [];
        for (let r = 0; v.length < 7 && r < 25; r++) for (const q of r ? [k - r, k + r] : [k]) { const x = off[q]; if (x !== null && x !== undefined) v.push(x); }
        return v.sort((x, y) => x - y)[v.length >> 1] ?? 0;
    };
    const out = calm.map((w, k) => { const h = hit.get(k), s = h ? 0 : around(k); return { ...words[k], a: Math.max(0, h ? h.a : w.a + s), b: Math.max(0, h ? h.b : w.b + s) }; });
    for (let k = 0; k < out.length; k++) {
        const w = out[k], p = out[k - 1];
        if (p && w.a < p.b) { if (hit.has(k) && !hit.has(k - 1)) { p.a = Math.min(p.a, w.a); p.b = w.a; } else {
            // dictation left this word out and gave its time to the one before: with no room of its own, it takes that back
            const next = out[k + 1], room = (next ? Math.min(next.a, w.b) : w.b) - p.b;
            if (!hit.has(k) && hit.has(k - 1) && room < (w.b - w.a) / 3 && w.a > p.a + 0.05) p.b = w.a; else w.a = p.b;
        } }
        w.b = Math.max(w.a, w.b);
    }
    for (let k = out.length - 2; k >= 0; k--) { out[k].b = Math.min(out[k].b, out[k + 1].a); out[k].a = Math.min(out[k].a, out[k].b); }
    return out.map(w => ({ ...w, a: Math.round(w.a * 1000) / 1000, b: Math.round(w.b * 1000) / 1000 }));
}
/** Apply corrections: inside a word, or across several words that together say the wrong thing. */
export function fixed(words: Word[], fix: Record<string, string> = {}): Word[] {
    let out = words;
    for (const [wrong, right] of Object.entries(fix)) {
        const want = tokens(wrong);
        if (!want.length) continue;
        const next: Word[] = [];
        for (let i = 0; i < out.length;) {
            let n = 0, k = i;
            for (; k < out.length && n < want.length; k++) {
                const t = tokens(out[k].text);
                if (!t.every((x, j) => x === want[n + j])) break;
                n += t.length;
            }
            if (n === want.length && k > i) {
                const tail = /[\p{P}]+$/u.exec(out[k - 1].text)?.[0] ?? '';
                const parts = right.trim().split(/\s+/), said = /[\p{P}]$/u.test(right) ? right : right + tail;
                // word for word where the numbers agree, so each keeps its own time
                if (parts.length === k - i && k - i > 1) parts.forEach((text, n) => next.push({ ...out[i + n], text: n === parts.length - 1 ? text + said.slice(right.length) : text }));
                else if (right) next.push({ ...out[i], b: out[k - 1].b, text: said });
                i = k;
            } else {
                const w = out[i++];
                next.push(CJK.test(wrong) && w.text.includes(wrong) ? { ...w, text: w.text.replaceAll(wrong, right) } : w);
            }
        }
        out = next;
    }
    return out;
}
/** Word index ranges: a sentence ends at its punctuation or at a pause. */
export function sentences(words: Word[]): [number, number][] {
    const out: [number, number][] = [];
    let from = 0;
    words.forEach((w, i) => {
        const next = words[i + 1];
        if (!next || /[.?!。？！…]["'”’)]*$/.test(w.text) || next.a - w.b > 0.8) { out.push([from, i]); from = i + 1; }
    });
    return out;
}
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
