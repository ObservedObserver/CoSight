/** Transcript operations shared by the footage CLI and desktop editor. No file, audio device or DOM access. */
import type { CutDoc, CutMedia, PlacedClip, ResolvedCut } from '../types/cut.js';
import { resolveCut } from './vk-cut.mjs';

/** a, b: seconds in the source file. */
export interface Word { a: number; b: number; text: string; conf?: number | null }
/** Start and end in source seconds, before estimating individual word times. */
export interface Cue { start: number; end: number; text: string }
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

export function validTime(seconds: number) {
    return Number.isFinite(seconds) && seconds >= 0 && Number.isSafeInteger(Math.round(seconds * 1000));
}

function stamp(s: string, mode: 'strict' | 'cli') {
    // Preserve the CLI's floating-point arithmetic and support for extra fractional digits.
    if (mode === 'cli') return s.replace(',', '.').split(':').reduce((n, x) => n * 60 + Number(x), 0);
    const match = /^(?:(\d+):)?([0-5]?\d):([0-5]\d)(?:[,.](\d{1,3}))?$/.exec(s);
    if (!match) throw new Error('Invalid subtitle timestamp: ' + s);
    const [, hours = '0', minutes, seconds, millis = '0'] = match;
    return ((Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000 + Number(millis.padEnd(3, '0'))) / 1000;
}

/** Read SRT and WebVTT in file order, keeping hard line breaks. The desktop rejects a partial import.
 * The CLI also accepts extra labels, ignores unrecognized blocks and strips arbitrary brace annotations. */
export function parseSubtitleCues(text: string, mode: 'strict' | 'cli' = 'strict'): Cue[] {
    const cues: Cue[] = [];
    // Older exporters sometimes put a cue label on the timing line.
    const timing = mode === 'cli' ? /(?:^|[^\d:.,])([\d:.,]+)\s*-->\s*([\d:.,]+)/
        : /^\s*([\d:.,]+)\s*-->\s*([\d:.,]+)(?:[ \t].*)?$/;
    for (const raw of text.replace(/\r\n?/g, '\n').trim().split(/\n[ \t]*\n+/)) {
        let block = raw.trim();
        if (/^WEBVTT(?:\s|$)/.test(block)) {
            // The CLI also reads a first cue directly after the header, without a blank line.
            if (mode === 'strict') continue;
            block = block.replace(/^[^\n]*\n?/, '').trimStart();
        }
        if (!block || /^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(block)) continue;
        const lines = block.split('\n');
        const at = mode === 'cli' ? lines.findIndex(line => timing.test(line)) : lines[0].includes('-->') ? 0 : 1;
        const match = timing.exec(lines[at] ?? '');
        const body = lines.slice(at + 1).join('\n');
        if (!match || (mode === 'strict' && body.includes('-->'))) {
            if (mode === 'cli') continue;
            throw new Error('Invalid subtitle cue. Check the timestamps and blank lines.');
        }
        const start = stamp(match[1], mode), end = stamp(match[2], mode);
        const value = body.replace(mode === 'cli' ? /<[^>]+>|\{[^}]+\}/g : /<[^>\n]+>|\{\\[^}]+\}/g, '').trim();
        if (!validTime(start) || !validTime(end) || end <= start || !value) {
            if (mode === 'cli') continue;
            throw new Error('Invalid subtitle text or duration.');
        }
        cues.push({ start, end, text: value });
    }
    if (mode === 'strict' && !cues.length) throw new Error('No subtitles found. Use Whisper JSON with word times, SRT or VTT.');
    return cues;
}

/** Estimate word times inside a subtitle. The original cue boundaries can be kept separately. */
export function subtitleWords(text: string, a: number, b: number): Word[] {
    const parts = text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]\p{P}*|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])\S)+/gu) ?? [];
    const total = parts.reduce((n, p) => n + p.length, 0) || 1;
    let at = 0;
    return parts.map(text => {
        const start = at;
        at += text.length;
        return { a: a + (b - a) * start / total, b: a + (b - a) * at / total, text, conf: null };
    });
}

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
export const smooth = (levels: Int8Array, k: number) => { let m = -100; for (let i = Math.max(0, k - 2); i <= Math.min(levels.length - 1, k + 2); i++) if (levels[i] > m) m = levels[i]; return m; };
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

/**
 * Balance the words of one speaker into caption lines. Callers supply sorted words on their own clock
 * (source seconds or film frames) and own clipping, rounding and when to clear the last word.
 */
export function captionLines<T extends { text: string; start: number; end: number }>(said: T[], unitsPerSecond = 1) {
    const stops = (w: { text: string }) => /[.?!…。？！]["'”’)]*$/.test(w.text), text = (ws: typeof said) => join(ws), fits = 44, soon = 0.7 * unitsPerSecond;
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
        const begins = i === 0 || stops(cues[i - 1].at(-1)!);
        // where a cut took away the start of a sentence, what is left still begins with a capital
        return { start: cue[0].start, last: cue.at(-1)!, text: text(cue).replace(/[，。]$/, '').replace(/^["'“‘(]*\p{Ll}/u, m => (begins ? m.toUpperCase() : m)) };
    });
}

/** Format an integer millisecond offset for SubRip. */
export function srtTime(ms: number) {
    const p = (n: number, w = 2) => String(n).padStart(w, '0');
    return `${p(Math.floor(ms / 3.6e6))}:${p(Math.floor(ms / 6e4) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
}

/* ---------------------------------------------------------------- captions */

/* The current transcript and any older candidates must match the recording and the requested language. */
export function fitsTranscript(t: Transcript | null, m: CutMedia): t is Transcript {
    return !!t && Array.isArray(t.words) && !(t.mark && m.mark && t.mark !== m.mark)
        && (t.track ?? 1) === (m.track ?? 1) && !(t.asked && t.asked !== (m.lang ?? 'en-US'));
}

/** A host supplies the same raw source transcripts as transcripts/<media id>.json in a footage project. */
export function cutWords(doc: CutDoc, transcripts: Record<string, Transcript>): Map<string, Word[]> {
    const words = new Map<string, Word[]>();
    for (const [id, media] of Object.entries(doc.media)) {
        const t = Object.hasOwn(transcripts, id) ? transcripts[id] : null;
        if (fitsTranscript(t, media)) words.set(id, fixed(t.words, media.fix));
    }
    return words;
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

type CaptionContext = { doc: CutDoc; film: ResolvedCut; words: Map<string, Word[]> };
/** Start inclusive and end exclusive in film frames. */
export interface Caption { start: number; end: number; text: string }
/** Every clip whose words are heard: the main track, and narration laid over it. What plays under the voice is not. */
export const speaking = ({ doc, film, words }: CaptionContext) => film.clips.filter(c => c.media && words.has(c.media) && doc.media[c.media] && (c.kind === 'cover' ? c.mute === false : !c.mute && !c.loop && !c.duck));
export function captionsOf(ctx: CaptionContext): Caption[] {
    // two voices are never mixed into one line: the main track is one stream, each narration is another
    const all = speaking(ctx), main = all.filter(c => c.kind === 'main'), streams = [main, ...all.filter(c => c.kind !== 'main').map(c => [c])];
    const out = streams.flatMap(clips => linesOf(ctx, clips)).sort((a, b) => a.start - b.start || a.end - b.end);
    return out.map((c, i) => ({ ...c, end: Math.max(c.start + 1, Math.min(c.end, out[i + 1]?.start ?? Infinity)) }));
}
function linesOf({ doc, film, words }: CaptionContext, clips: PlacedClip[]): Caption[] {
    const said = clips.flatMap(c => wordsOf(words.get(c.media!)!, c, doc.fps).map(w => ({ ...w, heardUntil: c.heard[1] }))).sort((a, b) => a.start - b.start);
    const lines = captionLines(said, doc.fps);
    return lines.map((line, i) => {
        const last = line.last, start = Math.round(line.start);
        const end = Math.round(Math.min(Math.max(last.end + 0.25 * doc.fps, start + 0.8 * doc.fps), last.heardUntil, lines[i + 1]?.start ?? film.frames));
        return { start, end: Math.max(start + 1, end), text: line.text };
    });
}
export function srt(captions: Caption[], fps: number) {
    const t = (f: number) => srtTime(Math.round(f / fps * 1000));
    return captions.map((c, i) => `${i + 1}\n${t(c.start)} --> ${t(c.end)}\n${c.text}\n`).join('\n');
}

/** Resolve captions on the film clock. Burn-in visibility does not affect subtitle export. */
export function cutCaptions(doc: CutDoc, transcripts: Record<string, Transcript>): Caption[] {
    return captionsOf({ doc, film: resolveCut(doc), words: cutWords(doc, transcripts) });
}
