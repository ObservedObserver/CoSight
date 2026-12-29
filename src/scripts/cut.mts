/**
 * vk cut: edit real footage from the command line. Guide: docs/cutting-footage.md
 *
 *   new FOLDER [--from PATH] [--as ID] [--fps N] [--size WxH]    start a project, and import a folder or file
 *   import PATH… [--as ID] [--lang zh-CN]              add footage (the originals are only read; folders inside are not)
 *   media [ID] [--lang L] [--gain dB] [--track N] [--file PATH] [--fix "heard=right"] [--note TEXT] [--remove]
 *   text ID [--find REGEX] [--from T --to T] [--import FILE] [--again]     what is said, by sentence
 *   shots ID [--from T --to T] [--sensitivity 10]      its shots, as a list and a contact sheet
 *   look ID [--from T --to T] [--n 12]                 frames of a source, with the words said at each
 *
 *   place ID MEDIA --from "words" --to "words" [--drop "words"]… [--after CLIP | --before CLIP] [--zoom 1.15]
 *   place ID MEDIA --in T --out T                      the same by source time   also --speed --fit --focus x,y --box --gain --mute
 *   cover ID MEDIA --in T [--out T] --on "words" [--until "words"] [--inset br] [--box x,y,w,h] [--fit cover] [--sound]
 *   graphic ID Component|--text "…" --on "words" (--until "words" | --for S) [--props JSON]
 *   graphic ID Component|--text "…" --for S (--after CLIP | --before CLIP)      a full-screen card between clips
 *   cue CLIP NAME="words"…     moments inside a graphic, also as --cue NAME="words". NAME= removes one
 *   sound ID MEDIA [--at T] [--in T --out T] [--gain -14] [--duck -8] [--fade-in S] [--fade-out S] [--loop]
 *
 *   drop CLIP "words"          take words out of a clip          trim CLIP --in ±S | --out ±S    (@T: a source time)
 *   split CLIP --at "words"    in two, before those words        roll CLIP --by ±S   move the cut after it
 *   keep CLIP…                 when words it hung on were cut: leave it where it is now
 *   move CLIP --after CLIP     reorder                           slip CLIP --by ±S   other part, same length
 *   remove CLIP                                                  set CLIP KEY VALUE  any field of film.json
 *   captions on|off [--size N] [--pos top]                       do '[{"op":…}]'     several edits, all or nothing
 *   undo [ID]                  take back your latest edit, or an earlier one and keep the rest      log
 *   restore                    the last good film.json, if a change by hand broke it
 *
 *   show [--full] [--json]                 the cut as a script, with what to look at again
 *   frame T… [--burn]                      single frames of the film as they will look, without a render
 *   render [--profile final] [--out F] [--force]     an MP4 and its captions (720p draft by default)
 *   check [--no-listen]                    listen back to the render and list places to review
 *   sheet                                  first, middle and last frame of every clip in the render
 *
 * T is seconds, m:ss.ss or a frame like 370f. Every edit takes --plan (show, change nothing), --json and --who NAME.
 * place, cover, graphic and sound take --replace, to put a new clip where the one of that name is.
 * --expect '{"main/a#out":120}' refuses the edit when someone else has changed that value since.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { CutClip, CutDoc, CutMedia, CutOp, Moment, PlacedClip } from '../types/cut.js';
import type { CliArgs } from '../types/project.js';
import { applyOps, CutError, format, freeId, fullRef, isSource, newCut, resolveCut, under, validate } from '../templates/vk-cut.mjs';
import { CUT_ART } from '../templates/vk-cut-art.mjs';
import { BOOL, deps, fmtMB, launch, loadConfig, parseTime, readJson, renderLock, resolveProfile, run, shown, tc, writeJsonAtomic } from './lib/core.mjs';
import { createCut, edit, hasCut, readCut, receipts, restoreCut, type EditResult } from './lib/cut-store.mjs';
import { listenBack, mainLanguage, measureFile, readFindings, type Finding } from './lib/cut-check.mjs';
import { captionsOf, fingerprint, renderCut, renderFrames, type CutContext } from './lib/cut-render.mjs';
import { Footage, mediaFiles } from './lib/footage.mjs';
import { scaffold } from './init.mjs';
import { writeSheets } from './lib/sheetpage.mjs';
import { requireExport } from './stage.mjs';
import { fixed, join, langOf, locate, parseTranscript, saveTranscript, sentences, snap, spokenIn, transcribe, wordsOf, type Spoken, type Word } from './lib/transcript.mjs';

const str = (v: unknown, what: string) => { if (typeof v !== 'string' || !v) throw new Error(what); return v; };
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

/** Seconds, m:ss.ss or 370f → frames. A leading + or - is allowed where `signed`. */
function frames(v: unknown, fps: number, what: string, signed = false): number {
    const s = String(v).trim(), sign = signed && /^[+-]/.test(s) ? (s[0] === '-' ? -1 : 1) : 1, body = signed ? s.replace(/^[+-]/, '') : s;
    return sign * (/^\d+f$/.test(body) ? parseInt(body) : Math.round(parseTime(body, what) * fps));
}
const isTime = (v: unknown) => typeof v === 'string' && /^(\d+f|\d+(\.\d+)?|(\d+:){1,2}\d+(\.\d+)?)$/.test(v);

/* ---------------------------------------------------------------- reading */

interface Open extends CutContext { spoken: Map<string, Spoken> }
async function open(args: CliArgs, doc?: CutDoc): Promise<Open> {
    const cfg = loadConfig(args), { chromium, ffmpeg } = deps(cfg.dir);
    doc ??= readCut(cfg.dir);
    const footage = new Map<string, Footage>(), words = new Map<string, Word[]>(), spoken = new Map<string, Spoken>();
    const used = new Set(doc.tracks.flatMap(t => t.clips.map(c => c.media)).filter(Boolean) as string[]);
    for (const id of used) {
        const m = doc.media[id], s = spokenIn(cfg.dir, id, m);
        // nothing is read from the footage here, so a cut whose footage is away can still be shown and edited
        footage.set(id, new Footage(cfg.dir, m.file, ffmpeg, m.track));
        if (s) { spoken.set(id, s); words.set(id, s.words); }
    }
    return { cfg, doc, film: resolveCut(doc), ffmpeg, chromium, footage, words, spoken };
}
/** Another file at the same path would be cut in the wrong places without anyone noticing. */
function sameFile(ctx: Open, id: string, f: Footage) {
    const m = ctx.doc.media[id];
    f.stat();
    if (m.mark !== undefined && m.mark !== f.mark()) throw new CutError('changed', `${m.file} is not the file that was imported as ${id}. To use it from now on: vk cut media ${id} --file ${JSON.stringify(m.file)}`);
}
async function source(ctx: Open, id: string): Promise<Footage> {
    if (!Object.hasOwn(ctx.doc.media, id)) throw new Error(`no media called ${id}. Imported: ${Object.keys(ctx.doc.media).join(', ') || 'nothing yet'}`);
    const m = ctx.doc.media[id];
    let f = ctx.footage.get(id);
    if (!f) ctx.footage.set(id, f = new Footage(ctx.cfg.dir, m.file, ctx.ffmpeg, m.track));
    sameFile(ctx, id, f);
    return f;
}
const heardIn = (ctx: Open, id: string) => ctx.spoken.get(id) ?? spokenIn(ctx.cfg.dir, id, ctx.doc.media[id]);
/** The transcript, made now if there is none in the language asked for. */
async function speech(ctx: Open, id: string, again = false): Promise<Spoken> {
    if (!Object.hasOwn(ctx.doc.media, id)) await source(ctx, id);
    const m = ctx.doc.media[id], lang = langOf(ctx.doc, id);
    let s = again ? null : heardIn(ctx, id);
    if (!s) {
        const f = await source(ctx, id), { file, samples } = await f.pcm();
        if (!samples) throw new Error(`${id} has no sound`);
        const t0 = Date.now();
        console.error(`listening to ${id} (${tc(samples / 48000)}, ${lang}) on this machine …`);
        const t = await transcribe(ctx.ffmpeg, ['-f', 's16le', '-ar', '48000', '-ac', '2', '-i', file], lang, true);
        // somebody may have imported or corrected one in the meantime
        s = again ? null : spokenIn(ctx.cfg.dir, id, m);
        const kept = s ? null : saveTranscript(ctx.cfg.dir, id, m, t, await f.levels());
        if (s) console.error('  a transcript was added while this one was made, and that one is used');
        else console.error(`  ${t.words.length} words in ${((Date.now() - t0) / 1000).toFixed(0)} s (${t.engine})`);
        if (kept) console.error(`  the transcript it replaces is in ${shown(kept)}`);
        s ??= spokenIn(ctx.cfg.dir, id, m)!;
    }
    ctx.spoken.set(id, s); ctx.words.set(id, s.words);
    return s;
}
/** Words with the loudness around them, which is what a cut point is chosen by. */
const audible = async (ctx: Open, id: string) => ({ ...await speech(ctx, id), levels: await (await source(ctx, id)).levels() });

/* ---------------------------------------------------------------- showing the cut */

function rows(ctx: Open, findings: Finding[], full = false) {
    const { doc, film, words } = ctx, { fps } = doc, t = (f: number) => tc(f / fps), out: string[] = [];
    const flags = new Map<string, string[]>();
    for (const f of findings) flags.set(f.ref, [...(flags.get(f.ref) ?? []), f.message]);
    const width = Math.max(8, ...film.clips.map(c => c.ref.length));
    const line = (c: PlacedClip) => {
        const src = c.media ? `${c.media} ${t(c.in!)}–${t(c.in! + (c.end - c.start) * (c.speed ?? 1))}` : c.graphic ?? 'text';
        const said = c.kind === 'main' && c.media && !c.mute && words.has(c.media) ? `“${join(wordsOf(words.get(c.media)!, c, fps))}”` : c.text !== undefined ? `“${c.text}”` : '';
        const extra = [c.zoom && c.zoom !== 1 && `zoom ${c.zoom}`, c.speed && c.speed !== 1 && `speed ${c.speed}`, c.inset && `speaker ${c.inset.corner}`, c.box && 'box', c.mute && 'mute', c.gain && `${c.gain} dB`, c.lead && `sound in ${c.lead}f`, c.tail && `sound out ${c.tail}f`].filter(Boolean).join(' ');
        out.push([`${t(c.start)}–${t(c.end)}`, (c.kind === 'main' ? '' : '  ') + c.ref.padEnd(width), src, extra && `[${extra}]`, full ? said : clip(said, 120)].filter(Boolean).join('  '));
        for (const m of flags.get(c.ref) ?? []) out.push(`${' '.repeat(18)}! ${m}`);
    };
    for (const c of [...film.clips].sort((a, b) => a.start - b.start || Number(b.kind === 'main') - Number(a.kind === 'main'))) line(c);
    return out;
}
const cachedShots = (ctx: Open) => { const out = new Map<string, { t: number; score: number }[]>(); for (const [id, f] of ctx.footage) { let s = null; try { s = readJson<{ t: number; score: number }[]>(f.at('shots.json')); } catch { /* the footage is away */ } if (s) out.set(id, s); } return out; };

/** Apply edits and say what became of the film: its length, the clips touched and anything that came loose. */
const who = (args: CliArgs) => (typeof args.who === 'string' ? args.who : 'agent');
async function commit(args: CliArgs, ops: CutOp[], note: string[] = [], undo?: string | true) {
    const cfg = loadConfig(args), plan = !!args.plan;
    let expect;
    if (args.expect !== undefined) { try { expect = JSON.parse(String(args.expect)); } catch { throw new Error('--expect must be JSON, like \'{"main/a#out":120}\''); } }
    const r: EditResult = await edit(cfg.dir, { ...(undo ? { undo } : { ops }), plan, expect, by: who(args) });
    const { doc, before, after } = r, t = (f: number) => tc(f / doc.fps), had = new Set(before.problems.map(p => p.ref + p.code));
    const loose = after.problems.filter(p => !had.has(p.ref + p.code)), touched = new Set(r.changes.map(c => c.path.split('#')[0]).filter(p => !p.startsWith('track:')));
    for (const o of ops) if (o.op === 'move') touched.add(fullRef(doc, o.clip));
    // what hangs on the film without being part of the edit: say so when it now sits on something else
    const moved = after.clips.filter(c => {
        const was = before.clips.find(b => b.ref === c.ref);
        return was && c.kind !== 'main' && !touched.has(c.ref) && typeof c.at !== 'number' && !loose.some(p => p.ref === c.ref) && under(before, was) !== under(after, c);
    }).map(c => c.ref);
    // the edit is saved by now: whatever goes wrong while looking it over must not make it seem to have failed
    let findings: Finding[] = [];
    try {
        const ctx = await open(args, doc);
        findings = (await readFindings(ctx, cachedShots(ctx))).filter(f => touched.has(f.ref) && !after.problems.some(p => p.ref === f.ref && p.code === f.code));
    } catch (e) { note = [...note, `${plan ? '' : 'saved, but '}could not be looked over: ${(e as Error).message}`]; }
    if (args.json) {
        console.log(JSON.stringify({ ok: true, id: r.receipt?.id ?? null, plan, note, changes: r.changes, order: r.order, frames: [before.frames, after.frames], loose, moved, findings,
            clips: after.clips.filter(c => touched.has(c.ref)) }, null, 1));
        return;
    }
    const head = plan ? 'plan (nothing changed)' : r.receipt?.id ?? 'no change';
    console.log(`${head} · film ${before.frames === after.frames ? t(after.frames) : `${t(before.frames)} → ${t(after.frames)}`}`);
    for (const n of note) console.log('  ' + n);
    for (const ref of touched) {
        const now = after.clips.find(c => c.ref === ref), was = before.clips.find(c => c.ref === ref);
        if (now) console.log(`  ${was ? '' : 'new '}${ref}  ${t(now.start)}–${t(now.end)}${was && (was.start !== now.start || was.end !== now.end) ? `  (was ${t(was.start)}–${t(was.end)})` : ''}${now.beats && Object.keys(now.beats).length ? `  cues ${Object.entries(now.beats).map(([k, f]) => `${k} ${t(now.start + f)}`).join(', ')}` : ''}`);
        else if (was) console.log(`  gone ${ref}`);
    }
    // a component keeps its own time: only cues move with the words
    for (const c of after.clips) { const was = before.clips.find(b => b.ref === c.ref), a = c.end - c.start, b = was ? was.end - was.start : a; if (c.graphic && Math.abs(a - b) > 2) console.log(`  ! ${c.ref}: lasts ${(a / doc.fps).toFixed(1)} s now, was ${(b / doc.fps).toFixed(1)} s. ${c.cues ? 'Its cues follow the words' : 'Whatever is timed inside it does not follow: use --cue for that'}`); }
    for (const ref of moved) console.log(`  ! ${ref}: starts over another part of the film now, at ${t(after.clips.find(c => c.ref === ref)!.start)}`);
    for (const p of loose) console.log(`  ! ${p.ref}: ${p.message}`);
    for (const f of findings) console.log(`  ! ${f.ref}: ${f.message}`);
}

/* ---------------------------------------------------------------- anchors */

/** Words of the cut in film order, so a quote may run across clips. */
function script(ctx: Open) {
    return ctx.film.clips.filter(c => c.kind === 'main' && c.media && !c.mute && ctx.words.has(c.media)).flatMap(c => wordsOf(ctx.words.get(c.media!)!, c, ctx.doc.fps).map(w => ({ ...w, src: [w.a, w.b], clip: c, a: w.start / ctx.doc.fps, b: w.end / ctx.doc.fps })));
}
function onWords(ctx: Open, quote: string, edge: 'start' | 'end', after = -1, before = Infinity): { moment: Moment; film: number } {
    const list = script(ctx);
    if (!list.length) throw new Error('there are no words in the cut yet: place some speech first, or use --at');
    if (/^s\d+(-s?\d+)?$/.test(quote.trim())) {
        // numbers from `vk cut text` count the sentences of one source; the film has them in another order, or twice
        const n = Number(/\d+/.exec(quote)![0]), said = [...new Set(list.map(w => w.clip.media!))].flatMap(id => { const ws = ctx.words.get(id)!, r = sentences(ws)[n]; return r ? [`  ${quote} of ${id}: “${clip(join(ws.slice(r[0], r[1] + 1)), 100)}”`] : []; });
        throw new CutError('quote', `${quote} is a sentence number of a source. In the film, quote the words${said.length ? ':\n' + said.join('\n') : ''}`);
    }
    const from = list.findIndex(w => w.a * ctx.doc.fps >= after - 0.5);
    let to = list.filter(w => w.a * ctx.doc.fps < before).length - 1;
    if (to < from) to = list.length - 1;
    // the first words after a start are meant; inside a clip, words said twice there have to be told apart
    const [i, j] = locate(list, quote, before < Infinity ? 'the words under that clip' : 'the cut', [Math.max(0, from), to], after >= 0 && before === Infinity), w = list[edge === 'start' ? i : j], c = w.clip, fps = ctx.doc.fps;
    const src = edge === 'start' ? Math.max(c.in!, Math.min(c.out! - 1, Math.floor(w.src[0] * fps))) : Math.max(c.in! + 1, Math.min(c.out!, Math.ceil(w.src[1] * fps)));
    return { moment: { media: c.media!, src, mid: Math.max(c.in!, Math.min(c.out! - 1, Math.floor((w.src[0] + w.src[1]) / 2 * fps))), clip: c.ref }, film: c.start + Math.round((src - c.in!) / (c.speed ?? 1)) };
}
/** A film time, held to the footage playing there unless --fixed. */
function atTime(ctx: Open, v: unknown, fixedTime: boolean): Moment {
    const f = frames(v, ctx.doc.fps, '--at'), c = ctx.film.clips.find(c => c.kind === 'main' && c.start <= f && f < c.end);
    if (fixedTime || !c) return f;
    return c.media ? { media: c.media, src: Math.min(c.out! - 1, c.in! + Math.round((f - c.start) * (c.speed ?? 1))), clip: c.ref } : { clip: c.ref, offset: f - c.start };
}
/** Where a clip starts or ends now, held to the footage under that frame. */
function momentAt(ctx: Open, f: number, end: boolean): Moment {
    const c = ctx.film.clips.find(c => c.kind === 'main' && (end ? c.start < f && f <= c.end : c.start <= f && f < c.end));
    if (!c?.media) return c ? { clip: c.ref, offset: f - c.start } : f;
    const src = Math.round(c.in! + (f - c.start) * (c.speed ?? 1));
    return { media: c.media, src: end ? Math.max(c.in! + 1, Math.min(c.out!, src)) : Math.min(c.out! - 1, src), clip: c.ref };
}
/** Moments inside a graphic that plays from `start` to `end`. null takes one away. */
function cuesFrom(ctx: Open, list: string[], start: number, end: number) {
    const cues: Record<string, Moment | null> = {};
    for (const one of list) {
        const eq = one.indexOf('='), name = one.slice(0, eq), quote = one.slice(eq + 1);
        if (eq < 1 || !/^[A-Za-z_$][\w$]*$/.test(name)) throw new Error(`a cue is NAME="words", with a name the component can use, not ${one}`);
        cues[name] = quote ? onWords(ctx, quote, 'start', start, end).moment : null;
    }
    return cues;
}
function placement(ctx: Open, args: CliArgs, fallback?: Moment): { at: Moment; film: number } {
    if (args.on !== undefined) { const { moment, film } = onWords(ctx, str(args.on, '--on needs the words it starts on'), 'start'); return { at: moment, film }; }
    if (args.at !== undefined) return { at: atTime(ctx, args.at, !!args.fixed), film: frames(args.at, ctx.doc.fps, '--at') };
    if (fallback !== undefined) return { at: fallback, film: 0 };
    throw new Error('say where it starts: --on "words in the cut" or --at TIME');
}
const range = (args: CliArgs, fps: number, last: number): [number, number] => [args.from !== undefined ? frames(args.from, fps, '--from') : 0, args.to !== undefined ? frames(args.to, fps, '--to') : last];

/** Put a clip in, or in place of the one that has its name, together with the pieces that dropping words made of it. */
function put(ctx: Open, args: CliArgs, track: string, clip: CutClip, where: { after?: string; before?: string } = {}): CutOp[] {
    const list = ctx.doc.tracks.find(t => t.id === track)?.clips ?? [], i = list.findIndex(c => c.id === clip.id), insert: CutOp = { op: 'insert', track, clip, ...where };
    if (i < 0) return [insert];
    if (!args.replace) throw new CutError('duplicate', `${track}/${clip.id} already exists. Add --replace to put this in its place, or use another name`);
    const old = list.filter(c => c.id === clip.id || c.part === clip.id), rest = list.filter(c => !old.includes(c)), before = list.slice(0, i).filter(c => !old.includes(c));
    if (where.after === undefined && where.before === undefined && rest.length) Object.assign(insert, before.length ? { after: `${track}/${before.at(-1)!.id}` } : { before: `${track}/${rest[0].id}` });
    // what hung on a piece of the old one hangs on the new one
    const gone = new Set(old.map(c => `${track}/${c.id}`)), ref = `${track}/${clip.id}`, again: CutOp[] = [];
    const hold = (on: string, key: string, m?: Moment) => { if (isSource(m) && m.clip !== undefined && m.clip !== ref && gone.has(m.clip)) again.push({ op: 'set', clip: on, key, value: { ...m, clip: ref } }); };
    for (const t of ctx.doc.tracks) for (const c of t.clips) if (!gone.has(`${t.id}/${c.id}`)) { const on = `${t.id}/${c.id}`; hold(on, 'at', c.at); hold(on, 'to', c.to); for (const [k, m] of Object.entries(c.cues ?? {})) hold(on, `cues.${k}`, m); }
    return [...old.map((c): CutOp => ({ op: 'remove', clip: `${track}/${c.id}` })), insert, ...again];
}

/* ---------------------------------------------------------------- commands */

const slug = (name: string) => path.parse(name).name.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')|| 'clip';
/** The start of a long file name, whole words only. */
const short = (id: string) => (id.length <= 24 ? id : id.slice(0, 25).replace(/-[^-]*$/, '').slice(0, 24));
async function gather(root: string, ffmpeg: string, files: string[], fps: number | null, args: CliArgs, taken: string[]) {
    const out: { id: string; media: CutMedia; line: string; probe: Awaited<ReturnType<Footage['probe']>> }[] = [];
    if (args.as && files.length > 1) throw new Error('--as names one file');
    for (const file of files) {
        const f = new Footage(root, file, ffmpeg);
        let p, length;
        try { p = await f.probe(); length = await f.length(); } catch (e) { console.log(`  skipped ${path.basename(file)}: ${(e as Error).message}`); continue; }
        const rate = fps ?? filmRate(p.video?.fps ?? 30), many = p.audio.length > 1, track = many ? await f.sound() + 1 : undefined, id = freeId([...taken, ...out.map(o => o.id)].map(id => ({ id })), args.as ? String(args.as) : short(slug(file)));
        if (args.as && id !== args.as) throw new Error(`there is already media called ${args.as}`);
        const rel = path.relative(root, file), media: CutMedia = { file: rel.startsWith('..') || path.isAbsolute(rel) ? file : rel, frames: Math.max(1, Math.floor(length * rate + 1e-6)), kind: p.video ? 'video' : 'audio', mark: f.mark(), ...(track && { track }), ...(typeof args.lang === 'string' && { lang: args.lang }) };
        const v = p.video, table = v ? await f.frames() : [], gaps = table.slice(1).map((t, i) => t - table[i]), mid = [...gaps].sort((a, b) => a - b)[gaps.length >> 1] ?? 0, uneven = gaps.filter(g => Math.abs(g - mid) > mid * 0.2 + 0.0011).length;
        const peaks = many ? await f.trackPeaks() : [];
        const past = v ? await f.soundAfterPicture() : 0;
        const notes = [...p.notes, ...(past > 0.5 ? [`the picture ends ${past.toFixed(1)} s before the sound: its last picture stays`] : []), ...(many ? [`${peaks.length} sound tracks: using ${track}${peaks[track! - 1] <= -60 ? ', and all are silent' : peaks.some(db => db <= -60) ? ` (silent: ${peaks.flatMap((db, i) => db <= -60 ? [i + 1] : []).join(', ')})` : ''}. Choose with vk cut media ${id} --track N`] : []), ...(uneven > gaps.length * 0.01 ? ['uneven frame rate: handled'] : []), ...(v?.rotation ? [`turned ${v.rotation}° by the camera: handled`] : [])];
        out.push({ id, media, probe: p, line: [`  ${id.padEnd(14)}`, tc(length), v ? `${v.width}x${v.height} ${v.fps} fps ${v.codec}` : 'sound only', p.audio.length ? `${p.audio[(track ?? 1) - 1].codec} ${p.audio[(track ?? 1) - 1].channels}` : 'silent', path.basename(file)].join('  ') + notes.map(n => `\n${' '.repeat(18)}${n}`).join('') });
    }
    return out;
}
const filmRate = (fps: number) => (fps > 55 ? 30 : fps > 45 ? 25 : fps > 27 ? 30 : fps > 24.5 ? 25 : 24);

async function create(args: CliArgs) {
    if (!args._.length) throw new Error('usage: vk cut new FOLDER [--from PATH]');
    const from = args.from === undefined ? null : mediaFiles([str(args.from, '--from needs a folder or file')]), dir = path.resolve(String(args._[0]));
    if (hasCut(dir)) throw new Error(`${shown(dir)} already has a film.json: use vk cut import there`);
    const { ffmpeg } = deps(dir);
    // the first picture decides the shape and the rate, before anything is written
    let first = null;
    for (const f of from?.files ?? []) { try { const p = await (await import('./lib/footage.mjs')).probe(ffmpeg, f); if (p.video) { first = p.video; break; } } catch { /* reported by the import below */ } }
    const fps = args.fps !== undefined ? Number(args.fps) : filmRate(first?.fps ?? 30), size = args.size ?? (first && first.height > first.width ? '1080x1920' : '1920x1080');
    const [w, h] = String(size).split('x').map(Number), doc = validate(newCut(fps, w, h));
    await scaffold({ ...args, fps: String(fps), size: `${w}x${h}` }, 'template-footage');
    createCut(dir, doc);
    if (from) await bring({ ...args, project: dir }, from, dir, ffmpeg, doc);
    console.log(`next, in ${shown(dir)}: vk cut text ID to read what is said, then vk cut place`);
}
async function bring(args: CliArgs, { files, skipped, folders }: ReturnType<typeof mediaFiles>, dir: string, ffmpeg: string, doc: CutDoc) {
    let fresh: string[] = [], got: Awaited<ReturnType<typeof gather>> = [];
    for (let tries = 0; ; tries++) {
        const known = new Set(Object.values(doc.media).map(m => path.resolve(dir, m.file)));
        fresh = files.filter(f => !known.has(f));
        got = await gather(dir, ffmpeg, fresh, doc.fps, args, Object.keys(doc.media));
        if (!got.length) break;
        try { await edit(dir, { ops: got.map(g => ({ op: 'media', id: g.id, media: g.media })), by: who(args), label: 'import' }); break; } catch (e) {
            // someone else imported something of the same name meanwhile
            if (!(e instanceof CutError && e.code === 'duplicate') || tries > 20) throw e;
            doc = readCut(dir);
        }
    }
    const names = (list: string[]) => `${list.slice(0, 6).map(f => path.basename(f)).join(', ')}${list.length > 6 ? `, and ${list.length - 6} more` : ''}`;
    if (args.json) console.log(JSON.stringify({ ok: got.length > 0 || fresh.length === 0, added: got.map(g => ({ id: g.id, ...g.media, probe: g.probe })), alreadyThere: files.length - fresh.length, unreadable: fresh.length - got.length, notFootage: skipped, foldersNotRead: folders }, null, 1));
    else {
        console.log(`${got.length} added, ${doc.fps} fps film${files.length - fresh.length ? `, ${files.length - fresh.length} already there` : ''}`);
        for (const g of got) console.log(g.line);
        if (skipped.length) console.log(`  not footage: ${names(skipped)}`);
        if (folders.length) console.log(`  folders inside are not read, import them by name: ${names(folders)}`);
    }
    // nothing came in: a script that goes on from here has to notice
    if (!got.length && (fresh.length || !files.length)) process.exitCode = 1;
}

async function text(args: CliArgs) {
    const ctx = await open(args), id = str(args._[0], 'usage: vk cut text ID'), f = await source(ctx, id), { fps } = ctx.doc;
    if (args.import) {
        const t = parseTranscript(fs.readFileSync(path.resolve(String(args.import)), 'utf8'), langOf(ctx.doc, id));
        const kept = saveTranscript(ctx.cfg.dir, id, ctx.doc.media[id], t, await f.levels());
        ctx.spoken.delete(id);
        if (kept) console.log(`the transcript it replaces is in ${shown(kept)}`);
        console.log(`${id}: ${t.words.length} words imported${t.approx ? '. Subtitles have no word times, so cuts made by quoting them are approximate' : ''}`);
        if (!args.find && args.from === undefined) return;
    }
    const s = await speech(ctx, id, !!args.again), [a, b] = range(args, fps, Infinity), find = args.find ? new RegExp(String(args.find), 'i') : null;
    const list = sentences(s.words).map(([i, j], n) => ({ n, a: s.words[i].a, b: s.words[j].b, text: join(s.words.slice(i, j + 1)), unsure: s.words.slice(i, j + 1).filter(w => (w.conf ?? 1) < 0.4).map(w => w.text) })).filter(x => x.b * fps >= a && x.a * fps <= b && (!find || find.test(x.text)));
    if (args.json) return console.log(JSON.stringify({ id, engine: s.engine, lang: s.lang, approx: s.approx, sentences: list }, null, 1));
    for (const x of list) console.log(`s${x.n}  ${tc(x.a)}–${tc(x.b)}  ${x.text}${x.unsure.length ? `   [unsure: ${clip(x.unsure.join(' '), 60)}]` : ''}`);
    if (!list.length) console.log(find ? 'nothing matches' : 'no speech found');
}

async function sheetOf(ctx: Open, items: { buf: Buffer; label: string }[], name: string, title: string, portrait: boolean) {
    const out = path.join(ctx.cfg.dir, 'out', 'cut', name), browser = await launch(ctx.chromium);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const safe = (s: string) => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!).replace(/\n/g, '<br>');
    try {
        const files = await writeSheets(browser, items.map(i => ({ ...i, label: safe(i.label) })), { file: out, cols: portrait ? 8 : 6, tile: portrait ? 200 : 310, perSheet: portrait ? 24 : 30, title: safe(title) });
        // pages of an earlier, longer set would look like part of this one. Only pages written here are known by name
        const list = path.join(ctx.cfg.dir, '.video-kit', 'cut', 'sheets.json'), all = readJson<Record<string, string[]>>(list) ?? {};
        for (const f of all[name] ?? []) if (!files.some(x => path.basename(x) === f)) fs.rmSync(path.join(path.dirname(out), path.basename(f)), { force: true });
        fs.mkdirSync(path.dirname(list), { recursive: true });
        writeJsonAtomic(list, { ...all, [name]: files.map(f => path.basename(f)) });
        return files;
    } finally { await browser.close(); }
}
const wordsBetween = (words: Word[] | undefined, a: number, b: number) => clip(join((words ?? []).filter(w => (w.a + w.b) / 2 >= a && (w.a + w.b) / 2 < b)), 90);

async function shots(args: CliArgs) {
    const ctx = await open(args), id = str(args._[0], 'usage: vk cut shots ID'), f = await source(ctx, id), { fps } = ctx.doc, min = Number(args.sensitivity ?? 10), length = ctx.doc.media[id].frames;
    const [a, b] = range(args, fps, length), at = [0, ...(await f.shots()).filter(s => s.score >= min).map(s => Math.round(s.t * fps)), length];
    const list = at.slice(1).map((end, i) => ({ start: at[i], end })).filter(s => s.end - s.start > 2 && s.end > a && s.start < b);
    if (args.json) return console.log(JSON.stringify({ id, shots: list }, null, 1));
    const words = heardIn(ctx, id)?.words;
    for (const s of list) console.log(`${tc(s.start / fps)}–${tc(s.end / fps)}  ${((s.end - s.start) / fps).toFixed(1)} s  ${wordsBetween(words, s.start / fps, s.end / fps)}`);
    const most = 120, pick = list.length > most ? list.filter((_, i) => i % Math.ceil(list.length / most) === 0) : list, v = (await f.probe()).video!;
    // one picture says little about a shot that lasts for minutes
    const items = [], every = Math.max(20, pick.reduce((n, s) => n + s.end - s.start, 0) / fps / Math.max(1, most - pick.length));
    for (const s of pick) {
        const n = Math.max(1, Math.floor((s.end - s.start) / fps / every));
        for (let i = 0; i < n; i++) { const t = (s.start + (s.end - s.start) * (i + 0.5) / n) / fps; items.push({ buf: await f.still(t, 480), label: n > 1 ? `${tc(t)} (${tc(s.start / fps)}–${tc(s.end / fps)})` : `${tc(s.start / fps)}–${tc(s.end / fps)}` }); }
    }
    if (items.length) console.log(`→ ${(await sheetOf(ctx, items, `shots-${id}.jpg`, `${id}: ${list.length} shots${pick.length < list.length ? `, ${pick.length} shown` : ''}`, v.height > v.width)).map(shown).join(', ')}`);
}
async function look(args: CliArgs) {
    const ctx = await open(args), id = str(args._[0], 'usage: vk cut look ID --from T --to T'), f = await source(ctx, id), { fps } = ctx.doc, n = Math.min(120, Math.max(1, Number(args.n ?? 12))), [a, b] = range(args, fps, ctx.doc.media[id].frames), v = (await f.probe()).video;
    if (!v) throw new Error(`${id} has no picture`);
    const words = heardIn(ctx, id)?.words, step = (Math.min(b, ctx.doc.media[id].frames) - a) / n, items = [];
    for (let i = 0; i < n; i++) { const t = (a + i * step) / fps; items.push({ buf: await f.still(t, 480), label: `${tc(t)}\n${wordsBetween(words, t, t + step / fps)}` }); }
    console.log(`→ ${(await sheetOf(ctx, items, `look-${id}.jpg`, `${id} ${tc(a / fps)}–${tc(b / fps)}`, v.height > v.width)).map(shown).join(', ')}`);
}

async function media(args: CliArgs) {
    const ctx = await open(args), id = args._[0];
    if (id === undefined) {
        if (args.json) return console.log(JSON.stringify(ctx.doc.media, null, 1));
        for (const [k, m] of Object.entries(ctx.doc.media)) {
            let size = 'sound', wrong = '';
            try { const f = await source(ctx, k), v = (await f.probe()).video; if (v) size = `${v.width}x${v.height}`; } catch (e) { size = '?'; wrong = `\n${' '.repeat(16)}! ${(e as Error).message.replace('media ID', 'media ' + k)}`; }
            console.log([k.padEnd(14), tc(m.frames / ctx.doc.fps), size, m.lang ?? 'en-US', heardIn(ctx, k) ? 'transcribed' : 'no transcript', m.file, m.note].filter(Boolean).join('  ') + wrong);
        }
        return;
    }
    if (!Object.hasOwn(ctx.doc.media, id)) throw new Error(`no media called ${id}`);
    if (args.remove) return commit(args, [{ op: 'media', id, media: null }]);
    const ops: CutOp[] = [], set = (key: string, value: unknown) => ops.push({ op: 'setMedia', id, key, value });
    if (args.lang) set('lang', String(args.lang));
    if (args.gain !== undefined) set('gain', Number(args.gain));
    if (args.note !== undefined) set('note', String(args.note));
    const note: string[] = [], m = ctx.doc.media[id];
    if (args.file) {
        const f = new Footage(ctx.cfg.dir, path.resolve(String(args.file)), ctx.ffmpeg, m.track), p = await f.probe(), rel = path.relative(ctx.cfg.dir, f.file), mark = f.mark();
        if (m.kind === 'video' && !p.video) throw new Error(`${f.file} has no picture, and ${id} is used as video`);
        set('file', rel.startsWith('..') || path.isAbsolute(rel) ? f.file : rel); set('mark', mark); set('frames', Math.max(1, Math.floor(await f.length() * ctx.doc.fps + 1e-6)));
        if (m.mark !== undefined && m.mark !== mark) note.push('this is not the same file as before, so every cut in it has to be checked again, and it will be listened to again');
    }
    if (args.track !== undefined) {
        const n = Number(args.track), f = new Footage(ctx.cfg.dir, m.file, ctx.ffmpeg, n);
        await f.sound();
        if ((await f.trackPeaks())[n - 1] <= -60) note.push(`track ${n} is silent`);
        set('track', n);
    }
    let words = args.fix ? (await speech(ctx, id)).words : [];
    for (const one of (args.fix as unknown as string[] | undefined) ?? []) {
        const eq = String(one).indexOf('=');
        if (eq < 1) throw new Error('--fix "heard=right"');
        const wrong = String(one).slice(0, eq).trim(), right = String(one).slice(eq + 1).trim(), next = fixed(words, { [wrong]: right });
        if (next.length === words.length && next.every((w, i) => w.text === words[i].text)) throw new Error(`“${wrong}” is not in the transcript of ${id}`);
        words = next;
        ops.push({ op: 'fix', id, heard: wrong, right });
        note.push(`“${wrong}” now reads “${right}” wherever ${id} is used`);
    }
    if (!ops.length) return console.log(JSON.stringify({ id, ...ctx.doc.media[id], ...(await (await source(ctx, id)).probe()) }, null, 1));
    return commit(args, ops, note);
}

/** How footage is shown and heard, for every command that puts some in. */
const looks = (args: CliArgs): Partial<CutClip> => ({
    ...(args.zoom !== undefined && { zoom: Number(args.zoom) }), ...(args.speed !== undefined && { speed: Number(args.speed) }), ...(args.gain !== undefined && { gain: Number(args.gain) }),
    ...(args.fit !== undefined && { fit: args.fit as 'cover' }), ...(args.focus !== undefined && { focus: String(args.focus).split(',').map(Number) as [number, number] }),
    ...(args.box !== undefined && { box: String(args.box).split(',').map(Number) as CutClip['box'] }), ...(args.mute && { mute: true }),
});
async function place(args: CliArgs) {
    const ctx = await open(args), [id, m] = args._, { fps } = ctx.doc, usage = 'usage: vk cut place ID MEDIA --from "first words" --to "last words"   (or --in T --out T)';
    str(id, usage); str(m, usage);
    await source(ctx, m);
    const main = ctx.doc.tracks.find(t => t.kind === 'main')!, all = ctx.doc.media[m].frames, base = looks(args);
    if (args.from !== undefined && (args.in !== undefined || args.out !== undefined)) throw new Error('choose the part by words (--from, --to) or by time (--in, --out), not both');
    const spans: { in: number; out: number }[] = [], note: string[] = [];
    if (args.from !== undefined) {
        const s = await audible(ctx, m), [i, j0] = locate(s.words, String(args.from), m);
        const j = args.to !== undefined ? locate(s.words, String(args.to), m, /^s\d/.test(String(args.to)) ? undefined : [i, s.words.length - 1], true)[1] : j0;
        if (j < i) throw new Error('--to comes before --from');
        let parts: [number, number][] = [[i, j]];
        for (const d of (args.drop as unknown as string[] | undefined) ?? []) {
            const [x, y] = locate(s.words, d, 'the words placed', [i, j]);
            parts = parts.flatMap(([a, b]): [number, number][] => (x > b || y < a ? [[a, b]] : ([[a, x - 1], [y + 1, b]] as [number, number][]).filter(([p, q]) => p <= q)));
        }
        if (!parts.length) throw new Error('--drop takes out everything');
        for (const [a, b] of parts) {
            const p = snap(s, a, 'in', fps, all), q = snap(s, b, 'out', fps, all);
            spans.push({ in: p.frame, out: Math.max(p.frame + 1, q.frame) });
            note.push(`“${clip(join(s.words.slice(a, b + 1)), 150)}”`);
        }
        if (s.approx) note.push('the word times come from subtitles, so listen to these cuts');
    } else if (args.in !== undefined || args.out !== undefined) spans.push({ in: frames(args.in ?? 0, fps, '--in'), out: args.out !== undefined ? frames(args.out, fps, '--out') : all });
    else throw new Error(usage);
    const taken = main.clips.filter(c => !(args.replace && c.part === id)), ops: CutOp[] = [];
    let after = args.after as string | undefined;
    for (const [n, span] of spans.entries()) {
        const c: CutClip = { id: freeId(taken, n ? `${id}-${n + 1}` : id), media: m, ...span, ...base, ...(n && { part: id }) };
        if (!n) c.id = id;
        taken.push(c);
        const where = n ? { after } : args.before ? { before: String(args.before) } : after ? { after } : {};
        ops.push(...(n ? [{ op: 'insert' as const, track: main.id, clip: c, ...where }] : put(ctx, args, main.id, c, where)));
        after = `${main.id}/${c.id}`;
    }
    return commit(args, ops, note);
}

async function cover(args: CliArgs) {
    const ctx = await open(args), [id, m] = args._, { fps } = ctx.doc, usage = 'usage: vk cut cover ID MEDIA --in T [--out T] --on "words" [--until "words"]';
    str(id, usage); str(m, usage);
    await source(ctx, m);
    const { at, film } = placement(ctx, args), start = args.in !== undefined ? frames(args.in, fps, '--in') : 0, c: CutClip = { id, media: m, in: start, at, ...looks(args) };
    if (args.until !== undefined) c.to = onWords(ctx, String(args.until), 'end', film).moment;
    else c.out = args.out !== undefined ? frames(args.out, fps, '--out') : args.for !== undefined ? start + Math.max(1, Math.round(frames(args.for, fps, '--for') * (c.speed ?? 1))) : ctx.doc.media[m].frames;
    if (args.inset) c.inset = { corner: (args.inset === true ? 'br' : args.inset) as 'br', size: Number(args['inset-size'] ?? 0.24) };
    if (args.sound) c.mute = false;
    return commit(args, put(ctx, args, 'cover', c));
}
async function graphic(args: CliArgs) {
    const ctx = await open(args), { fps } = ctx.doc, usage = 'usage: vk cut graphic ID Component --on "words" --until "words"   (or --text "…", --for SECONDS)', id = str(args._[0], usage);
    const c: CutClip = { id, ...(args.text !== undefined ? { text: String(args.text) } : { graphic: str(args._[1], usage) }) };
    if (args.props) { try { c.props = JSON.parse(String(args.props)); } catch { throw new Error('--props must be JSON, like \'{"title":"Hello"}\''); } }
    if (args.sub) c.props = { ...c.props, sub: String(args.sub) };
    if (args.pos) c.props = { ...c.props, pos: String(args.pos) };
    if (args.for !== undefined) c.frames = frames(args.for, fps, '--for');
    if (c.graphic && !CUT_ART.some(name => name === c.graphic)) {
        const file = path.join(ctx.cfg.dir, 'src', 'graphics.tsx');
        if (fs.existsSync(file) && !new RegExp(`\\b${c.graphic.replace(/\$/g, '\\$')}\\b`).test(fs.readFileSync(file, 'utf8'))) throw new Error(`src/graphics.tsx has no ${c.graphic}: write the component there first`);
    }
    if (args.after || args.before || (args.on === undefined && args.at === undefined)) {
        if (!c.frames) throw new Error('a card between clips needs --for SECONDS');
        if (args.cue || args.until !== undefined) throw new Error('nothing is said during a card between clips, so --cue and --until have no words to hold on to');
        return commit(args, put(ctx, args, ctx.doc.tracks.find(t => t.kind === 'main')!.id, c, args.after ? { after: String(args.after) } : args.before ? { before: String(args.before) } : {}));
    }
    const { at, film } = placement(ctx, args);
    c.at = at;
    if (args.until !== undefined) c.to = onWords(ctx, String(args.until), 'end', film).moment;
    else if (!c.frames) throw new Error('say how long: --until "words" or --for SECONDS');
    if (args.cue) {
        // where it ends once it is in the film
        const plan = applyOps(ctx.doc, put(ctx, args, 'graphics', c)).after.clips.find(x => x.ref === 'graphics/' + id);
        c.cues = Object.fromEntries(Object.entries(cuesFrom(ctx, args.cue as unknown as string[], plan?.start ?? film, plan?.end ?? Infinity)).filter((e): e is [string, Moment] => e[1] !== null));
    }
    return commit(args, put(ctx, args, 'graphics', c));
}
async function sound(args: CliArgs) {
    const ctx = await open(args), [id, m] = args._, { fps } = ctx.doc, usage = 'usage: vk cut sound ID MEDIA [--at T | --on "words"] [--gain dB] [--duck dB]';
    str(id, usage); str(m, usage);
    await source(ctx, m);
    const { at } = placement(ctx, { ...args, ...(args.at !== undefined && args.on === undefined && { fixed: true }) }, 0), c: CutClip = { id, media: m, in: args.in !== undefined ? frames(args.in, fps, '--in') : 0, out: args.out !== undefined ? frames(args.out, fps, '--out') : ctx.doc.media[m].frames, at };
    if (args.for !== undefined) c.out = c.in! + Math.max(1, Math.round(frames(args.for, fps, '--for') * Number(args.speed ?? 1)));
    for (const k of ['gain', 'duck', 'speed'] as const) if (args[k] !== undefined) c[k] = Number(args[k]);
    if (args['fade-in'] !== undefined) c.fadeIn = frames(args['fade-in'], fps, '--fade-in');
    if (args['fade-out'] !== undefined) c.fadeOut = frames(args['fade-out'], fps, '--fade-out');
    if (args.loop) c.loop = true;
    return commit(args, put(ctx, args, 'sound', c));
}

function find(ctx: Open, ref: unknown, usage: string): PlacedClip {
    const full = fullRef(ctx.doc, str(ref, usage)), c = ctx.film.clips.find(c => c.ref === full);
    if (c) return c;
    if (ctx.doc.tracks.some(t => t.clips.some(c => t.id + '/' + c.id === full))) throw new CutError('detached', `${full} is in film.json but has no place in the film: ${ctx.film.problems.find(p => p.ref === full)?.message}. Put it on other words with the command that made it and --replace, or take it out: vk cut remove ${full}`);
    throw new Error(`no clip ${full}. The cut has ${ctx.film.clips.map(c => c.ref).join(', ') || 'no clips yet'}`);
}
/** Words inside one clip, as a range of its source. */
async function inside(ctx: Open, c: PlacedClip, quote: string) {
    if (!c.media) throw new Error(`${c.ref} is not footage`);
    const s = await audible(ctx, c.media), mine = wordsOf(s.words, { ...c, heard: [c.start, c.end] }, ctx.doc.fps);
    if (!mine.length) throw new Error(`nothing is said in ${c.ref}`);
    return { s, at: locate(s.words, quote, c.ref, [mine[0].index, mine.at(-1)!.index]), first: mine[0].index, last: mine.at(-1)!.index };
}
async function drop(args: CliArgs) {
    const usage = 'usage: vk cut drop CLIP "words to take out"', ctx = await open(args), c = find(ctx, args._[0], usage), quote = str(args._[1], usage), { s, at: [i, j], first, last } = await inside(ctx, c, quote), { fps } = ctx.doc;
    // the edges of the hole are the way out of the word before and the way in of the word after
    const from = i > first ? snap(s, i - 1, 'out', fps, c.out!).frame : c.in!, to = j < last ? snap(s, j + 1, 'in', fps, c.out!).frame : c.out!;
    if (to <= from) throw new Error(`there is no gap around “${quote}” to cut in: take out a longer phrase`);
    return commit(args, [{ op: 'cutout', clip: c.ref, from, to }], [`out: “${join(s.words.slice(i, j + 1))}” (${((to - from) / fps).toFixed(2)} s)`]);
}
async function trim(args: CliArgs) {
    const ctx = await open(args), c = find(ctx, args._[0], 'usage: vk cut trim CLIP --in ±S | --out ±S'), ops: CutOp[] = [];
    for (const edge of ['in', 'out'] as const) if (args[edge] !== undefined) {
        const v = String(args[edge]);
        if (!/^[+@-]/.test(v)) throw new Error(`--${edge} ${v} could mean two things: +${v} or -${v} moves the edge by that much, @${v} sets it to that time in the source`);
        ops.push({ op: 'trim', clip: c.ref, edge, ...(v[0] === '@' ? { to: frames(v.slice(1), ctx.doc.fps, '--' + edge) } : { by: frames(v, ctx.doc.fps, '--' + edge, true) }) });
    }
    if (!ops.length) throw new Error('trim needs --in or --out: +0.5 or -0.5 moves the edge, @12.5 sets it to that source time');
    return commit(args, ops);
}
async function keep(args: CliArgs) {
    const ctx = await open(args), ops: CutOp[] = [], usage = 'usage: vk cut keep CLIP…';
    if (!args._.length) throw new Error(usage);
    for (const r of args._) {
        const c = find(ctx, r, usage), codes = ctx.film.problems.filter(p => p.ref === c.ref).map(p => p.code), set = (key: string, value: unknown) => ops.push({ op: 'set', clip: c.ref, key, value });
        if (codes.includes('late-start')) set('at', momentAt(ctx, c.start, false));
        if (codes.includes('cut-short')) {
            if (c.to !== undefined) set('to', momentAt(ctx, c.end, true));
            else throw new Error(`${c.ref} runs out of footage: choose another part of it with slip, or a shorter one with trim`);
        }
        if (codes.includes('lead-lost')) set('lead', c.start - c.heard[0] || null);
        for (const name of Object.keys(c.cues ?? {})) {
            const f = c.beats![name];
            if (f === undefined) set('cues.' + name, null);
            else if (f < 0 || f >= c.end - c.start) set('cues.' + name, momentAt(ctx, f < 0 ? c.start : c.end - 1, false));
        }
    }
    return ops.length ? commit(args, ops) : console.log('nothing there has lost its words');
}
async function cue(args: CliArgs) {
    const usage = 'usage: vk cut cue CLIP NAME="words"…', ctx = await open(args), c = find(ctx, args._[0], usage);
    if (!c.graphic) throw new Error(`${c.ref} is not a component from src/graphics.tsx`);
    if (args._.length < 2) return console.log(Object.entries(c.beats ?? {}).map(([k, f]) => `${k}  ${tc((c.start + f) / ctx.doc.fps)}  ${(f / ctx.doc.fps).toFixed(2)} s in`).join('\n') || 'no cues');
    // one value each, so two agents naming different cues of one graphic keep each other's
    return commit(args, Object.entries(cuesFrom(ctx, args._.slice(1), c.start, c.end)).map(([name, value]) => ({ op: 'set', clip: c.ref, key: 'cues.' + name, value })));
}
async function frame(args: CliArgs) {
    const ctx = await open(args), { doc, film, cfg } = ctx, at = [...new Set(args._.map(t => frames(t, doc.fps, 'time')))].sort((a, b) => a - b);
    if (!at.length) throw new Error('usage: vk cut frame T…   (film times)');
    if (at.some(f => f >= film.frames)) throw new Error(`the film ends at ${tc(film.frames / doc.fps)}`);
    for (const id of new Set(film.clips.filter(c => c.media && at.some(f => c.start <= f && f < c.end)).map(c => c.media!))) await source(ctx, id);
    const dir = path.join(cfg.dir, 'out', 'cut', 'frames');
    fs.mkdirSync(dir, { recursive: true });
    const files = await renderFrames(ctx, at, f => path.join(dir, `${String(f).padStart(6, '0')}.png`), args.burn ? true : !!doc.captions?.burn);
    for (const [i, f] of files.entries()) console.log(`${tc(at[i] / doc.fps)}  ${shown(f)}`);
    if (files.length > 1) console.log(`→ ${(await sheetOf(ctx, files.map((f, i) => ({ buf: fs.readFileSync(f), label: tc(at[i] / doc.fps) })), 'frames.jpg', 'frames of the film', doc.height > doc.width)).map(shown).join(', ')}`);
}
async function split(args: CliArgs) {
    const ctx = await open(args), c = find(ctx, args._[0], 'usage: vk cut split CLIP --at "words" | --at T'), v = args.at;
    if (v === undefined) throw new Error('split needs --at "words" (before them) or --at FILM_TIME');
    let src;
    if (isTime(v)) src = Math.round(c.in! + (frames(v, ctx.doc.fps, '--at') - c.start) * (c.speed ?? 1));
    else { const { s, at: [i] } = await inside(ctx, c, String(v)); src = snap(s, i, 'in', ctx.doc.fps, c.out!).frame; }
    return commit(args, [{ op: 'split', clip: c.ref, src, ...(args.id && { id: String(args.id) }) }]);
}

const NAMES: Record<string, string> = { jump: 'jump cut, the same shot on both sides', 'noisy-in': 'sound is running through the way in', 'noisy-out': 'sound is running through the way out', 'starts-mid-sentence': 'starts mid-sentence', 'ends-mid-sentence': 'stops mid-sentence', 'stray-shot': 'another shot shows for a moment', flash: 'the picture flashes' };
async function show(args: CliArgs) {
    const ctx = await open(args), findings = await readFindings(ctx, cachedShots(ctx)), { doc, film } = ctx;
    if (args.json) return console.log(JSON.stringify({ fps: doc.fps, width: doc.width, height: doc.height, frames: film.frames, clips: film.clips, problems: film.problems, findings }, null, 1));
    console.log(`film ${tc(film.frames / doc.fps)} · ${doc.fps} fps · ${doc.width}x${doc.height} · ${film.clips.length} clips${doc.captions?.burn ? ' · captions in the picture' : ''}`);
    if (film.problems.length) console.log(`these have to be settled before a render (move them, remove them, or accept them with vk cut keep):\n${film.problems.map(p => `  !! ${p.ref}: ${p.message}`).join('\n')}`);
    // the same remark at every other cut would hide the ones that matter: past three it becomes one line
    const rest = findings.filter(f => !film.problems.some(p => p.ref === f.ref && p.code === f.code)), many = [...new Set(rest.map(f => f.code))].filter(code => rest.filter(f => f.code === code).length > 3);
    for (const l of rows(ctx, rest.filter(f => !!args.full || !many.includes(f.code)), !!args.full)) console.log(l);
    if (!args.full) for (const code of many) { const list = rest.filter(f => f.code === code); console.log(`! ${list.length} × ${NAMES[code] ?? code}: ${list.map(f => f.ref.replace(/^main\//, '')).join(', ')}${code === many.at(-1) ? '   (--full shows each in place)' : ''}`); }
    if (!film.clips.length) console.log('empty: vk cut place adds the first clip');
}

/** A file as it is on disk, whatever name leads to it. Changing it by hand changes this. */
const mark = (file: string) => { try { const s = fs.statSync(file); return `${s.dev}:${s.ino}:${s.size}:${Math.round(s.mtimeMs)}`; } catch { return null; } };
/**
 * A render may replace an earlier render. It never replaces footage, or a film or subtitles that came from elsewhere or
 * were changed since. In out/cut such a file is moved aside, anywhere else the render is refused. This is asked before the
 * work starts and again right before each file is written: somebody may correct the subtitles while the render runs.
 */
function makeWay(root: string, doc: CutDoc, file: string, written: string, look = false) {
    const ids = new Set(Object.values(doc.media).flatMap(m => { try { const s = fs.statSync(path.resolve(root, m.file)); return [`${s.dev}:${s.ino}`]; } catch { return []; } }));
    const m = mark(file);
    if (m === null) return;
    if (ids.has(m.split(':').slice(0, 2).join(':'))) throw new CutError('overwrite', `${shown(file)} is footage of this cut, and rendering there would destroy it. Choose another --out`);
    if ((readJson<string[]>(written) ?? []).includes(m)) return;
    if (path.dirname(file) !== path.join(root, 'out', 'cut')) throw new CutError('overwrite', `${shown(file)} exists and was not made by vk cut, or was changed since. Choose another --out, or move it away first`);
    if (look) return;
    const { dir, name, ext } = path.parse(file), to = path.join(dir, `${name}.kept-${Date.now()}${ext}`);
    fs.renameSync(file, to);
    console.log(`${shown(file)} was not written by vk cut, or was changed since: kept as ${shown(to)}`);
}
const damaged = (ctx: Open, list: { frame: number; message: string; sound?: boolean }[] = []) => list.map(d => ({ ...d, ref: ctx.film.clips.find(c => c.kind === 'main' && c.start <= d.frame && d.frame < c.end)?.ref ?? '', message: d.sound ? `the sound of this footage is damaged somewhere: listen for gaps (${d.message})` : `the footage here is damaged and the picture may freeze (${d.message})`, code: 'damaged' }));
const lastRender = (ctx: Open) => path.join(ctx.cfg.dir, '.video-kit', 'cut', 'last-render.json');
async function render(args: CliArgs) {
    const ctx = await open(args), { cfg, doc, film } = ctx;
    if (!film.frames) throw new Error('the cut is empty');
    const burn = args.burn ? true : !!doc.captions?.burn, wrong = film.problems.map(p => `${p.ref}: ${p.message}`);
    const mute: string[] = [];
    for (const id of new Set(film.clips.filter(c => c.kind === 'main' && c.media && !c.mute).map(c => c.media!))) if (!ctx.words.has(id) && (await (await source(ctx, id)).probe()).audio.length) { if (burn) wrong.push(`captions are on and ${id} has no transcript: vk cut text ${id}`); else mute.push(id); }
    if (wrong.length && !args.force) throw new CutError('problems', `the film would not match the cut:\n${wrong.map(w => '  ' + w).join('\n')}\nFix these, accept where a clip is now with vk cut keep CLIP, or pass --force to render it as it is`);
    for (const id of ctx.footage.keys()) await source(ctx, id);
    const name = String(args.profile ?? 'draft'), profile = resolveProfile({ ...args, profile: name === 'draft' ? 'preview' : name } as CliArgs);
    if (name === 'final') requireExport(cfg);
    const out = path.resolve(String(args.out ?? path.join(cfg.dir, 'out', 'cut', `${cfg.name}-${name}.mp4`)));
    if (!out.endsWith('.mp4')) throw new Error('--out must end in .mp4');
    const written = path.join(cfg.dir, '.video-kit', 'cut', 'written.json');
    for (const file of [out, out.replace(/\.mp4$/, '.srt')]) makeWay(cfg.dir, doc, file, written, true);
    ctx.say = l => console.error(l);
    const release = args['no-wait'] ? () => {} : await renderLock(`${cfg.name} cut ${name}`);
    let r: Awaited<ReturnType<typeof renderCut>> | null = null;
    try {
        // another render may have been in the way for minutes
        if (format(readCut(cfg.dir)) === format(doc)) {
            r = await renderCut(ctx, { profile, out, burn, target: Number(args.target ?? -16), makeWay: file => makeWay(cfg.dir, doc, file, written),
                wrote: file => writeJsonAtomic(written, [...(readJson<string[]>(written) ?? []).slice(-200), mark(file)]) });
        }
    } finally { release(); }
    if (!r) { console.error('the cut was changed while this waited: starting again with the new one'); return render(args); }
    writeJsonAtomic(lastRender(ctx), { file: r.file, cut: r.cut, damaged: r.damaged, at: new Date().toISOString() });
    console.log(`${name}: ${tc(r.frames / doc.fps)} ${r.size.join('x')}@${doc.fps} in ${r.seconds.toFixed(1)} s · ${r.made} of ${r.pieces} pieces made, the rest reused → ${shown(r.file)} (${fmtMB(fs.statSync(r.file).size)})${r.srt ? `\ncaptions → ${shown(r.srt)}` : ''}`);
    if (mute.length) console.log(`  no words from ${mute.join(', ')} in the captions: vk cut text ID writes them down`);
    for (const d of damaged(ctx, r.damaged)) console.log(`  ! ${tc(d.frame / doc.fps)}  ${d.ref}: ${d.message}`);
    if (name !== 'final') console.log('next: vk cut check');
}
/** The latest render, as long as it shows the cut as it is now. */
function rendered(ctx: Open, given?: unknown) {
    if (given) { const file = path.resolve(String(given)); if (!fs.existsSync(file)) throw new Error(`there is no ${shown(file)}`); return file; }
    const last = readJson<{ file: string; cut: string }>(lastRender(ctx));
    if (!last || !fs.existsSync(last.file)) throw new Error('nothing rendered yet: run vk cut render first');
    if (last.cut !== fingerprint(ctx)) throw new Error('the cut, its footage, transcripts or graphics changed since the last render: run vk cut render first');
    return last.file;
}
async function check(args: CliArgs) {
    const ctx = await open(args), { doc, film, footage } = ctx, file = rendered(ctx, args._[0]), t = (f: number) => tc(f / doc.fps), shotsOf = new Map<string, { t: number; score: number }[]>();
    for (const [id, f] of footage) {
        const seen = film.clips.filter(c => c.media === id && c.kind !== 'sound').map((c): [number, number] => [Math.max(0, c.in! / doc.fps - 0.5), (c.in! + (c.end - c.start) * (c.speed ?? 1)) / doc.fps + 0.5]);
        if (seen.length) shotsOf.set(id, await f.shotsIn(seen));
    }
    const findings = [...await readFindings(ctx, shotsOf), ...await measureFile(ctx, file), ...(args._[0] ? [] : damaged(ctx, readJson<{ damaged?: { frame: number; message: string; sound?: boolean }[] }>(lastRender(ctx))?.damaged))].sort((a, b) => a.frame - b.frame);
    let heard = null, deaf = '';
    if (args.listen === undefined && args['no-listen'] === undefined && ctx.words.size) try { heard = await listenBack(ctx, file, mainLanguage(doc, film, footage)); } catch (e) { if (!(e instanceof CutError)) throw e; deaf = e.message; }
    if (args.json) return console.log(JSON.stringify({ file, findings, heard, ...(deaf && { notListened: deaf }) }, null, 1));
    console.log(`checked ${shown(file)} (${t(film.frames)})${args._[0] ? '. It is compared with the cut as it is now, which may not be the one it was made from' : ''}`);
    if (heard) {
        console.log(`heard ${heard.heard} words, planned ${heard.planned}: ${(heard.match * 100).toFixed(0)}% the same. The recognizer makes mistakes too, so listen at these places:`);
        for (const d of heard.differences.slice(0, 25)) console.log(`  ${t(d.frame)}  ${d.ref}  ${d.planned ? `planned “${clip(d.planned, 60)}”` : 'extra'}${d.heard ? `, heard “${clip(d.heard, 60)}”` : ', not heard'}`);
        if (heard.differences.length > 25) console.log(`  … and ${heard.differences.length - 25} more (--json lists all)`);
    } else console.log(deaf ? `not listened to: ${deaf}` : 'not listened to');
    console.log(findings.length ? 'look or listen here:' : 'nothing else stands out');
    for (const f of findings) console.log(`  ${t(f.frame)}  ${f.ref}  ${f.message}`);
    console.log('This cannot judge pace, tone or whether the cut makes sense: a person has to watch it.');
}
async function sheet(args: CliArgs) {
    const ctx = await open(args), { doc, film, words, ffmpeg } = ctx, file = rendered(ctx, args._[0]), { fps } = doc, items = [];
    for (const c of film.clips.filter(c => c.kind !== 'sound').sort((a, b) => a.start - b.start)) {
        const said = c.kind === 'main' && c.media && words.has(c.media) ? join(wordsOf(words.get(c.media)!, c, fps)) : c.text ?? '';
        for (const [f, l] of [[c.start, clip(said, 60)], [(c.start + c.end) >> 1, ''], [c.end - 1, said.length > 60 ? '…' + said.slice(-58) : '']] as const) {
            const { out } = await run(ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-ss', Math.max(0, (f - 0.5) / fps).toFixed(5), '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '3', '-f', 'image2pipe', '-c:v', 'mjpeg', '-']);
            items.push({ buf: out, label: `${tc(f / fps)} ${c.ref}\n${l}` });
        }
    }
    console.log(`→ ${(await sheetOf(ctx, items, 'sheet.jpg', `${path.basename(file)}: first, middle and last frame of every clip`, doc.height > doc.width)).map(shown).join(', ')}`);
}
function log(args: CliArgs) {
    const cfg = loadConfig(args), doc = readCut(cfg.dir), list = receipts(cfg.dir);
    if (args.json) return console.log(JSON.stringify(list, null, 1));
    for (const r of list) console.log([r.id, new Date(r.at).toLocaleString('sv-SE').slice(0, 16), r.by, r.undone && `(undone by ${r.undone})`, r.undoes ? `undo ${r.undoes}` : r.outside ? `film.json changed by hand: ${clip(r.changes.map(c => c.path).join(', '), 80)}` : r.label ?? clip(r.ops!.map(o => `${o.op} ${'clip' in o ? (typeof o.clip === 'string' ? o.clip : `${(o as { track: string }).track}/${o.clip.id}`) : 'id' in o ? o.id : 'key' in o ? o.key : ''}`).join(', '), 100), r.frames[0] !== r.frames[1] && `${tc(r.frames[0] / doc.fps)} → ${tc(r.frames[1] / doc.fps)}`].filter(Boolean).join('  '));
    if (!list.length) console.log('no edits yet');
}
const parsed = (v: unknown) => { try { return JSON.parse(String(v)); } catch { return v; } };
/** A clip address, checked by the edit itself. */
const ref = (v: unknown, usage: string) => str(v, usage);

const VERBS: Record<string, (args: CliArgs) => unknown> = {
    new: create, media, text, shots, look, place, cover, graphic, cue, sound, drop, trim, keep, split, show, frame, render, check, sheet, log,
    import: async args => { const cfg = loadConfig(args); if (!args._.length) throw new Error('usage: vk cut import PATH…'); return bring(args, mediaFiles(args._), cfg.dir, deps(cfg.dir).ffmpeg, readCut(cfg.dir)); },
    remove: args => commit(args, args._.map(clip => ({ op: 'remove', clip })).concat(args._.length ? [] : [{ op: 'remove', clip: ref(undefined, 'usage: vk cut remove CLIP') }]) as CutOp[]),
    move: args => commit(args, [{ op: 'move', clip: ref(args._[0], 'usage: vk cut move CLIP --after CLIP'), ...(args.after ? { after: String(args.after) } : args.before ? { before: String(args.before) } : {}) }]),
    roll: args => commit(args, [{ op: 'roll', clip: ref(args._[0], 'usage: vk cut roll CLIP --by ±S'), by: frames(args.by, readCut(loadConfig(args).dir).fps, '--by', true) }]),
    slip: args => commit(args, [{ op: 'slip', clip: ref(args._[0], 'usage: vk cut slip CLIP --by ±S'), by: frames(args.by, readCut(loadConfig(args).dir).fps, '--by', true) }]),
    set: args => { if (args._.length < 3) throw new Error('usage: vk cut set CLIP KEY VALUE   (null clears it)'); return commit(args, [{ op: 'set', clip: args._[0], key: args._[1], value: parsed(args._[2]) }]); },
    captions: args => { if (!/^(on|off)$/.test(args._[0] ?? '')) throw new Error('usage: vk cut captions on|off [--size 44] [--pos top]'); const had = readCut(loadConfig(args).dir).captions; return commit(args, [{ op: 'film', key: 'captions', value: { ...had, burn: args._[0] === 'on', ...(args.size !== undefined && { size: Number(args.size) }), ...(args.pos !== undefined && { pos: args.pos }) } }]); },
    do: args => { let ops; try { ops = JSON.parse(str(args._[0], '')); } catch { throw new Error('usage: vk cut do \'[{"op":"trim","clip":"main/a","edge":"out","by":-6}]\''); } return commit(args, [ops].flat()); },
    restore: async args => { const cfg = loadConfig(args), kept = await restoreCut(cfg.dir); console.log(kept === null ? 'film.json is already the last good version' : `film.json is back to the last good version${kept.endsWith('film.json') ? '' : `. The one it replaced is in ${shown(kept)}`}`); },
    undo: args => commit(args, [], [], args._[0] ?? true),
    srt: async args => { const ctx = await open(args); for (const c of captionsOf(ctx)) console.log(`${tc(c.start / ctx.doc.fps)}  ${c.text}`); },
};

/** What each command takes besides --project. Anything else is refused: an option that does nothing looks like it worked. */
const EDITS = 'plan json who expect', TAKES: Record<string, string> = {
    new: 'from as fps size lang who name title port kit force', import: 'as lang who json', media: `lang gain track file fix note remove ${EDITS}`, text: 'find from to import again json', shots: 'from to sensitivity json', look: 'from to n',
    place: `from to drop in out after before zoom focus speed fit box gain mute replace ${EDITS}`, cover: `in out for on at fixed until box inset inset-size fit focus zoom speed gain sound replace ${EDITS}`,
    graphic: `text sub pos props on at fixed until for after before cue replace ${EDITS}`, cue: EDITS, sound: `at on in out for gain duck speed fade-in fade-out loop replace ${EDITS}`,
    drop: EDITS, trim: `in out ${EDITS}`, keep: EDITS, split: `at id ${EDITS}`, roll: `by ${EDITS}`, slip: `by ${EDITS}`, move: `after before ${EDITS}`, remove: EDITS, set: EDITS, captions: `size pos ${EDITS}`, do: EDITS, undo: EDITS,
    log: 'json', restore: '', show: 'full json', frame: 'burn', render: 'profile out force burn target scale crf codec preset q no-wait', check: 'no-listen json', sheet: '', srt: '',
};
function known(verb: string, args: CliArgs) {
    const takes = TAKES[verb].split(' ').filter(Boolean);
    for (const [k, v] of Object.entries(args)) {
        if (k === '_' || k === 'project' || k === 'help') continue;
        if (!takes.includes(k)) throw new Error(`vk cut ${verb} has no --${k}${takes.length ? `. It takes ${takes.map(t => '--' + t).join(', ')}` : ' and takes no options'}`);
        if (v === true && !BOOL.has(k) && k !== 'inset') throw new Error(`--${k} needs a value`);
    }
}

export default async function cut(args: CliArgs) {
    const verb = args._.shift();
    if (!verb || args.help || !Object.hasOwn(VERBS, verb)) {
        const doc = fs.readFileSync(new URL(import.meta.url), 'utf8'), help = /\/\*\*\n([\s\S]*?)\*\//.exec(doc)?.[1].replace(/^ \* ?/gm, '') ?? Object.keys(VERBS).join(' | ');
        if (verb && !args.help) throw new Error(`unknown command "${verb}"\n${help}`);
        return console.log(help.trimEnd());
    }
    try { known(verb, args); await VERBS[verb](args); } catch (e) {
        if (!args.json) throw e;
        console.log(JSON.stringify({ ok: false, code: e instanceof CutError ? e.code : 'error', error: (e as Error).message, data: e instanceof CutError ? e.data : undefined }, null, 1));
        process.exitCode = 1;
    }
}
