/** What to look at and listen to again in a cut. Findings are places to check, never a verdict that the cut is good. */
import type { CutDoc, PlacedClip } from '../../types/cut.js';
import { exec, run } from './core.mjs';
import { errorMessage } from './errors.mjs';
import { speaking, type CutContext } from './cut-render.mjs';
import type { Footage } from './footage.mjs';
import { differences, join, quietFloor, sentences, tokens, transcribe, wordsOf, type Word } from './transcript.mjs';

export interface Finding { ref: string; frame: number; code: string; message: string }

const framing = (c: PlacedClip) => JSON.stringify([c.zoom ?? 1, c.focus ?? 0, c.fit ?? 0, c.box ?? 0]);
/** From the edit alone: half sentences, noisy cuts, jumps, flashes and things that came loose. */
export async function readFindings(ctx: CutContext, shots: Map<string, { t: number; score: number }[]> = new Map()): Promise<Finding[]> {
    const { doc, film, words, footage } = ctx, { fps } = doc, out: Finding[] = [], main = film.clips.filter(c => c.kind === 'main'), covers = film.clips.filter(c => c.kind === 'cover');
    const add = (c: PlacedClip, frame: number, code: string, message: string) => out.push({ ref: c.ref, frame, code, message });
    for (const p of film.problems) out.push({ ref: p.ref, frame: film.clips.find(c => c.ref === p.ref)?.start ?? 0, code: p.code, message: p.message });
    const said = main.map(c => c.media && !c.mute && words.has(c.media) ? wordsOf(words.get(c.media)!, c, fps) : []);
    const inSentence = new Map<string, number[]>(), gone = new Set<string>();
    for (const [id, list] of words) { const at: number[] = []; sentences(list).forEach(([a, b], n) => { for (let i = a; i <= b; i++) at[i] = n; }); inSentence.set(id, at); }
    for (const [k, c] of main.entries()) {
        if (!c.media) continue;
        const mine = said[k], list = words.get(c.media), at = inSentence.get(c.media), prev = main[k - 1], next = main[k + 1];
        if (mine.length && list && at) {
            const a = mine[0].index, b = mine.at(-1)!.index, before = prev?.media === c.media ? said[k - 1].at(-1)?.index : undefined, after = next?.media === c.media ? said[k + 1][0]?.index : undefined;
            if (a > 0 && at[a - 1] === at[a] && !(before !== undefined && before < a && at[before] === at[a])) add(c, c.start, 'starts-mid-sentence', `starts mid-sentence, after “${join(list.slice(Math.max(0, a - 4), a))}”`);
            if (b + 1 < list.length && at[b + 1] === at[b] && !(after !== undefined && after > b && at[after] === at[b])) add(c, c.end, 'ends-mid-sentence', `stops mid-sentence, before “${join(list.slice(b + 1, b + 5))}”`);
        }
        let levels = new Int8Array();
        if (!c.mute) try { levels = await footage.get(c.media)!.levels() as typeof levels; } catch (e) {
            // the cut can still be read and edited while its footage is away
            if (!gone.has(c.media)) add(c, c.start, 'missing', errorMessage(e));
            gone.add(c.media);
        }
        if (levels.length) {
            const floor = Math.max(quietFloor(levels), -70), level = (f: number) => { const i = Math.round(f / fps * 100); return Math.max(levels[i - 1] ?? -100, levels[i] ?? -100); };
            // where the sound is cut, which with lead and tail is not where the picture is
            const speed = c.speed ?? 1, starts = c.in! - (c.start - c.heard[0]) * speed, ends = c.out! + (c.heard[1] - c.end) * speed;
            const joined = (a?: PlacedClip, b?: PlacedClip) => !!a && !!b && a.media === b.media && a.out === b.in;
            if (starts > 0 && !joined(prev, c) && level(starts) > floor + 18 && level(starts) > -50) add(c, c.heard[0], 'noisy-in', `sound is running through the way in (${level(starts)} dB)`);
            if (!joined(c, next) && level(ends) > floor + 18 && level(ends) > -50) add(c, c.heard[1], 'noisy-out', `sound is running through the way out (${level(ends)} dB)`);
        }
        const hidden = next && covers.some(o => !o.box && o.start <= next.start && o.end >= next.start);
        if (shots.has(c.media) && next?.media === c.media && c.out !== next.in && !hidden && framing(c) === framing(next)) {
            const lo = Math.min(c.out!, next.in!) / fps, hi = Math.max(c.out!, next.in!) / fps;
            if (!shots.get(c.media)!.some(s => s.score >= 10 && s.t > lo && s.t < hi)) add(next, next.start, 'jump', 'jump cut: the same shot on both sides');
        }
    }
    // what a full-size cover hides cannot be seen
    const unseen = (f: number) => covers.some(o => !o.box && o.start <= f && f < o.end);
    for (const c of [...main, ...covers]) for (const s of shots.get(c.media ?? '') ?? []) {
        const f = s.t * fps, near = 0.35 * fps;
        if (s.score < 10 || !(f > c.in! + 0.5) || !(f < c.in! + (c.end - c.start) * (c.speed ?? 1) - 0.5)) continue;
        const after = (f - c.in!) / (c.speed ?? 1), left = c.end - c.start - after;
        if (after < near && !(c.kind === 'main' && unseen(c.start))) add(c, c.start, 'stray-shot', `another shot shows for its first ${(after / fps).toFixed(2)} s`);
        if (left < near && !(c.kind === 'main' && unseen(c.end - 1))) add(c, c.end, 'stray-shot', `another shot shows for its last ${(left / fps).toFixed(2)} s`);
    }
    for (const c of covers) for (const m of main.slice(1)) for (const [edge, name] of [[c.start, 'starts'], [c.end, 'ends']] as const) {
        const d = edge - m.start;
        if (d && Math.abs(d) < 0.3 * fps) add(c, edge, 'flash', `${name} ${Math.abs(d)} frames ${d < 0 ? 'before' : 'after'} the cut to ${m.ref}: the picture underneath flashes`);
    }
    const over = film.clips.filter(c => c.kind === 'graphic').sort((a, b) => a.start - b.start);
    for (const c of over) {
        const before = over.filter(o => o !== c && o.end <= c.start && c.start - o.end <= 0.2 * fps).at(-1), gap = before ? c.start - before.end : 0;
        if (gap && !over.some(o => o !== c && o.start <= before!.end && o.end >= c.start)) add(c, c.start, 'flash', `starts ${gap} frame${gap > 1 ? 's' : ''} after ${before!.ref} ends: the picture without graphics flashes`);
    }
    return out.sort((a, b) => a.frame - b.frame);
}

export interface Heard { match: number; planned: number; heard: number; lang: string; differences: { frame: number; ref: string; planned: string; heard: string }[] }
/** Listen to the finished file again and compare it with the words that were meant to be in it. */
export async function listenBack(ctx: CutContext, file: string, lang: string): Promise<Heard> {
    const { doc, words, ffmpeg } = ctx, { fps } = doc;
    const plan = speaking(ctx).flatMap(c => wordsOf(words.get(c.media!)!, c, fps).flatMap(w => tokens(w.text).map(t => ({ t, frame: w.start, ref: c.ref })))).sort((a, b) => a.frame - b.frame);
    const got = (await transcribe(ffmpeg, ['-i', file], lang)).words.flatMap((w: Word) => tokens(w.text).map(t => ({ t, a: w.a })));
    const diff = differences(plan.map(p => p.t), got.map(g => g.t)), wrong = diff.reduce((n, d) => n + Math.max(d.ni, d.nj), 0);
    return {
        match: Math.max(0, 1 - wrong / Math.max(1, plan.length, got.length)), planned: plan.length, heard: got.length, lang,
        differences: diff.map(d => { const p = plan[Math.min(d.i, plan.length - 1)]; return { frame: p?.frame ?? (got[d.j]?.a ?? 0) * fps, ref: p?.ref ?? '', planned: join(plan.slice(d.i, d.i + d.ni).map(x => ({ text: x.t }))), heard: join(got.slice(d.j, d.j + d.nj).map(x => ({ text: x.t }))) }; }),
    };
}

/** Black picture, silence and clips that are much louder or quieter than the rest, measured in the finished file. */
export async function measureFile(ctx: CutContext, file: string): Promise<Finding[]> {
    const { doc, film, ffmpeg } = ctx, { fps } = doc, out: Finding[] = [], under = (f: number) => film.clips.filter(c => c.start <= f && f < c.end).sort((a, b) => ({ sound: 0, main: 1, graphic: 2, cover: 3 })[a.kind] - ({ sound: 0, main: 1, graphic: 2, cover: 3 })[b.kind]).at(-1);
    const { err, code } = await exec(ffmpeg, ['-hide_banner', '-nostats', '-nostdin', '-i', file, '-vf', 'scale=320:-2,blackdetect=d=0.05:pix_th=0.06', '-af', 'silencedetect=n=-50dB:d=1.5', '-f', 'null', '-']);
    if (code !== 0) throw new Error(`${file} cannot be read as a film: ${err.trim().split('\n').at(-1)}`);
    for (const m of err.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)) {
        const f = Math.round(+m[1] * fps), c = under(f);
        if (c?.media) out.push({ ref: c.ref, frame: f, code: 'black', message: `black picture for ${(+m[2] - +m[1]).toFixed(2)} s` });
    }
    const ends = [...err.matchAll(/silence_end: ([\d.]+) \| silence_duration: ([\d.]+)/g)];
    for (const m of ends) { const f = Math.round(Math.max(0, +m[1] - +m[2]) * fps), c = under(f); if (c) out.push({ ref: c.ref, frame: f, code: 'silence', message: `no sound for ${(+m[2]).toFixed(1)} s` }); }
    if (/Audio:/.test(err)) {
        const { out: raw } = await run(ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-']), x = new Int16Array(raw.buffer, raw.byteOffset, raw.length >> 1);
        const loud = film.clips.filter(c => c.kind === 'main' && c.media && !c.mute && c.end - c.start >= fps).map(c => {
            // the loud half of the clip, so pauses do not count
            const from = Math.round(c.start / fps * 8000), to = Math.min(x.length, Math.round(c.end / fps * 8000)), parts: number[] = [];
            for (let i = from; i + 800 <= to; i += 800) { let s = 0; for (let k = i; k < i + 800; k++) s += x[k] * x[k]; parts.push(s / 800); }
            const top = parts.sort((a, b) => b - a).slice(0, Math.max(1, parts.length >> 1));
            return { c, db: 10 * Math.log10(top.reduce((a, b) => a + b, 0) / top.length / 32768 ** 2 + 1e-10) };
        }), mid = loud.map(l => l.db).sort((a, b) => a - b)[loud.length >> 1];
        for (const { c, db } of loud) if (Math.abs(db - mid) > 6) out.push({ ref: c.ref, frame: c.start, code: 'level', message: `${Math.abs(db - mid).toFixed(0)} dB ${db < mid ? 'quieter' : 'louder'} than most of the film` });
    }
    return out.sort((a, b) => a.frame - b.frame);
}
export const mainLanguage = (doc: CutDoc, film: CutContext['film'], footage: Map<string, Footage>) => {
    const n = new Map<string, number>();
    for (const c of film.clips) if (c.kind === 'main' && c.media && footage.has(c.media)) { const l = doc.media[c.media].lang ?? 'en-US'; n.set(l, (n.get(l) ?? 0) + c.end - c.start); }
    return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'en-US';
};
