/** vk timeline [--at T | --from T --to T] [--track ID] [--role ROLE] [--clip REF] [--note ID] [--source FILE] [--media FILE] [--json] */
import fs from 'node:fs';
import path from 'node:path';
import type { ReviewNote } from '../types/review.js';
import type { CliArgs } from '../types/project.js';
import type { ResolvedClip, ResolvedTimeline, SourceLocation } from '../types/timeline.js';
import { assembleTimeline, clipsAt, clipsOverlapping, findClip, frameAt, fromFilm, noteClipTarget } from '../templates/vk-timeline.mjs';
import { deps, launch, loadConfig, parseTime, resolveAudioInput, tc } from './lib/core.mjs';
import { findNote } from './lib/review-status.mjs';
import { msg } from './lib/i18n.mjs';
import { profileData } from './lib/review-data.mjs';
import { readReviewPage } from './lib/review-page.mjs';
import { anchorLine, editLine } from './tools.mjs';

// A literal match is only a hint. Index each local declaration file once, including duplicate ids.
export function addLineHints(timeline: ResolvedTimeline, dir: string) {
    const root = fs.realpathSync(dir);
    const files = new Map<string, Map<string, number>>();
    for (const track of timeline.tracks) for (const clip of track.clips) {
        if (!clip.decl) continue;
        const file = clip.decl.file;
        if (!files.has(file)) {
            const lines = new Map<string, number>();
            files.set(file, lines);
            try {
                const full = fs.realpathSync(path.resolve(root, file));
                if (!full.startsWith(root + path.sep) || !fs.statSync(full).isFile()) continue;
                const source = fs.readFileSync(full, 'utf8');
                let line = 1, offset = 0;
                for (const match of source.matchAll(/(?:\bid|["']id["'])\s*:\s*(['"`])([^'"\n`]+)\1/g)) {
                    const id = match[2];
                    line += source.slice(offset, match.index).split('\n').length - 1;
                    offset = match.index!;
                    lines.set(id, lines.has(id) ? 0 : line);
                }
            } catch { /* Generated modules need not exist on disk. */ }
        }
        const line = files.get(file)!.get(clip.id);
        if (line) clip.decl.lineHint = line;
    }
}

function distance(a: string, b: string) {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
        let diagonal = row[0];
        row[0] = i;
        for (let j = 1; j <= b.length; j++) {
            const old = row[j];
            row[j] = Math.min(old + 1, row[j - 1] + 1, diagonal + Number(a[i - 1] !== b[j - 1]));
            diagonal = old;
        }
    }
    return row[b.length];
}

function lookup(timeline: ResolvedTimeline, ref: string) {
    const clip = findClip(timeline, ref);
    if (clip) return clip;
    const candidates = timeline.tracks.flatMap(t => t.clips.map(c => ({ ref: c.ref, score: distance(ref, c.ref) })));
    const near = candidates.sort((a, b) => a.score - b.score).slice(0, 3).map(c => c.ref);
    throw new Error(`clip "${ref}" not found` + (near.length ? `; closest refs: ${near.join(', ')}` : ' (no clips)'));
}

function query(timeline: ResolvedTimeline, args: CliArgs) {
    const { timebase } = timeline;
    const t = args.at === undefined ? undefined : parseTime(args.at, '--at');
    const frame = t === undefined ? undefined : frameAt(t, timebase);
    const film = frame === undefined ? undefined : frame / timebase.outputFps;
    const at = film === undefined ? undefined : { film, frame, page: fromFilm(film, 'page', timebase), story: fromFilm(film, 'story', timebase) };
    const active = t === undefined ? null : new Set(clipsAt(timeline, t));
    const from = args.from === undefined ? -Infinity : parseTime(args.from, '--from');
    const to = args.to === undefined ? Infinity : parseTime(args.to, '--to');
    const overlapping = args.from === undefined && args.to === undefined ? null : new Set(clipsOverlapping(timeline, from, to));
    const single = args.clip === undefined ? null : lookup(timeline, String(args.clip));
    const file = (name: string) => path.normalize(name).replaceAll('\\', '/');
    const matches = (c: ResolvedClip) => {
        if ((single && c !== single) || (active && !active.has(c)) || (overlapping && !overlapping.has(c))) return false;
        if (args.source && ![c.implementation?.file, c.decl?.file].some(f => f && file(f) === file(String(args.source)))) return false;
        if (args.media && ![c.media?.src, c.source].some(f => f && file(f) === file(String(args.media)))) return false;
        return true;
    };
    const tracks = timeline.tracks.filter(tr => (!args.role || args.role === tr.role) && (!args.track || args.track === tr.id))
        .map(tr => ({ ...tr, clips: tr.clips.filter(matches) }))
        .filter(tr => tr.clips.length || !(active || overlapping || single || args.media || args.source));
    if (active || !args.json) {
        const rank = { video: 0, text: 1, data: 2, audio: 3 };
        tracks.sort((a, b) => rank[a.medium] - rank[b.medium] || b.order - a.order);
    }
    return { ...timeline, tracks, at };
}

function location(loc: SourceLocation) {
    return loc.file + (loc.lineHint ? `:~${loc.lineHint}` : '') + (loc.symbol ? ` · ${loc.symbol}` : '');
}

export function formatTimeline(timeline: ResolvedTimeline, args: CliArgs) {
    const result = query(timeline, args);
    if (args.json) return JSON.stringify(result, null, 2);
    const { at, tracks, duration, timebase, primaryVideoTrackId, problems } = result;
    const lines = [`film · ${duration.toFixed(2)} s · ${timebase.outputFps} fps · primary ${primaryVideoTrackId ?? '—'}`];
    if (at) {
        const seconds = (t: number) => Number(t.toFixed(3));
        lines.push(`at ${seconds(at.film)} s · frame ${at.frame} · page ${seconds(at.page)} s · story ${seconds(at.story)} s`);
    }
    const width = Math.max(0, ...tracks.map(tr => tr.id.length));
    const roleWidth = Math.max(0, ...tracks.map(tr => tr.role.length));
    for (const tr of tracks) {
        const n = tr.clips.length;
        lines.push(`${tr.medium[0].toUpperCase()}  ${tr.id.padEnd(width)}  ${tr.role.padEnd(roleWidth)}  ${n} clip${n === 1 ? '' : 's'}`);
    }
    lines.push('');
    const time = (t: number) => tc(t).replace(/^00:/, '');
    for (const tr of tracks) for (const c of tr.clips) {
        const title = c.text || c.label;
        lines.push([c.ref, `${time(c.start)}–${time(c.end)}`, tr.role === 'broll' ? 'B-roll' : tr.role,
            title !== c.id && title, c.implementation && location(c.implementation), c.decl && 'placed ' + location(c.decl),
            c.media?.src || c.source, `[${tr.origin}]`].filter(Boolean).join('  '));
        if (args.clip) lines.push(JSON.stringify(c, null, 2));
    }
    if (!tracks.some(tr => tr.clips.length)) lines.push(args.media ? `No clips declare source or media matching "${args.media}" in this selection.` : 'No matching clips.');
    if (problems.length) {
        lines.push('', 'Problems:');
        for (const { code, severity, trackId, clipRef, params } of problems) {
            const detail = code === 'probe.doubleLead' || code === 'probe.missingLead'
                ? msg(code, params?.lead) : params && JSON.stringify(params);
            lines.push([severity, code, clipRef || trackId, detail].filter(Boolean).join('  '));
        }
    }
    return lines.join('\n');
}

// Resolve the saved identity first. Only shots can change tracks by gaining or losing a label.
export function formatTimelineNote(timeline: ResolvedTimeline, note: ReviewNote, json = false) {
    const { ctx, edit } = note;
    const explicit = noteClipTarget(note);
    const target: NonNullable<ReviewNote['ctx']>['target'] = explicit ?? (ctx?.shot ? { ...ctx.shot, kind: 'shot', track: 'shots' }
        : ctx?.voice ? { ...ctx.voice, kind: 'voice', track: 'voice' } : undefined);
    const ref = target?.ref || (target?.track && target.id ? target.track + '/' + target.id : undefined);
    // A legacy playhead note has no saved track. Its inferred shots/ address
    // must not win over another shot that was under the playhead.
    const inferred = target?.kind === 'shot' && !target.ref && !explicit?.track;
    let current = ref && !inferred ? findClip(timeline, ref) : undefined;
    const shot = target?.kind === 'shot' || target?.track === 'shots' || target?.track === 'broll'
        || (!target?.kind && edit?.type === 'timing' && !timeline.tracks.some(tr => tr.id === edit.track) && !['chapters', 'subs', 'headlines', 'annotations'].includes(edit.track));
    let status = current ? 'found' : ref ? 'missing' : 'unanchored';
    const candidates: string[] = [];
    if (!current && shot && target?.id && target.idScope !== 'track') {
        // A lone survivor of two same-ID shots can look just like a relabel.
        // For old notes, require timing evidence before following a different address.
        const frameTime = note.t < timeline.duration ? frameAt(note.t, timeline.timebase) / timeline.timebase.outputFps : note.t;
        const matches = timeline.alignment.filter(s => s.id === target.id && s.clipRef);
        const local = matches.filter(s => note.to == null
            ? s.start <= frameTime && frameTime < s.end
            : s.start < note.to && note.t < s.end);
        if (local.length === 1 && (inferred || matches.length === 1)) {
            current = findClip(timeline, local[0].clipRef!);
            if (current) status = !ref || current.ref === ref ? 'found' : 'moved';
        } else if (matches.length) {
            status = 'ambiguous';
            candidates.push(...matches.map(s => s.clipRef!));
        }
    }
    const changed = (from: number | undefined, now: number) => from != null && Math.abs(from - now) > 1 / timeline.timebase.outputFps + 1e-9;
    const stale = current && edit?.type === 'timing' && (changed(edit.start?.from, current.start) || changed(edit.end?.from, current.end));
    if (json) return JSON.stringify({ note, status, current: current ?? null, ...(candidates.length && { candidates }), ...(stale && { stale }) }, null, 2);
    const lines = [`#${note.id} · R${note.round} · ${tc(note.t)}${note.to ? '–' + tc(note.to) : ''}  ${note.text}`];
    const creation = [anchorLine(note), editLine(note)].filter(Boolean);
    if (creation.length) lines.push('At creation:', ...creation.map(line => '  ' + line));
    if (candidates.length > 1) lines.push(`Current: Multiple shots share this id: ${candidates.join(', ')}. Check the original picture.`);
    else if (candidates.length) lines.push(`Current: Cannot confirm that ${candidates[0]} is the original shot. Check the original time and picture.`);
    else if (!current) lines.push(ref ? `Current: ${ref} not found` : 'No clip target recorded.');
    else {
        const { start, end, implementation, decl } = current;
        lines.push(`Current: ${status === 'moved' ? ref + ' → ' : ''}${current.ref}  ${tc(start)}–${tc(end)}`);
        if (implementation) lines.push('Implementation: ' + location(implementation));
        if (decl) lines.push('Declaration: ' + location(decl));
        if (stale) lines.push(`Stale timing proposal: the clip's timing has changed since the edit was proposed. Current start ${tc(start)}, end ${tc(end)}.`);
    }
    return lines.join('\n');
}

export default async function timeline(args: CliArgs) {
    const cfg = loadConfig(args);
    const note = args.note === undefined ? null : findNote(cfg.dir, new URLSearchParams(cfg.query).toString(), String(args.note));
    const audioPath = resolveAudioInput(cfg, args.audio);
    const browser = await launch(deps(cfg.dir).chromium);
    const page = await readReviewPage(browser, cfg).finally(() => browser.close());
    if (!page) throw new Error('could not read film page');
    const audio = audioPath ? await profileData(cfg, audioPath, 'timeline') : null;
    const result = assembleTimeline(page.details, page.cuts, page.timebase, audio?.tracks);
    if (page.problems) result.problems.push(...page.problems);
    if (!page.details && page.reason) {
        const reason = page.reason;
        result.problems.push(typeof reason === 'string'
            ? { code: 'probe.failed', severity: 'warning', params: { reason } }
            : { code: reason.key, severity: 'info', params: { args: reason.args.map(String) } });
    }
    for (const [code] of audio?.warningMessages ?? []) {
        result.problems.push({ code, severity: code === 'data.noProfile' ? 'info' : 'warning' });
    }
    addLineHints(result, cfg.dir);
    console.log(note ? formatTimelineNote(result, note, !!args.json) : formatTimeline(result, args));
}
