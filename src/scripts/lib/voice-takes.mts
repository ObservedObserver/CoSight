import type { Prompter, TakeMeta, Take, TakeIndex } from '../../types/review.js';
import { msg } from './i18n.mjs';
/**
 * Voice takes recorded on the review page: the user's own narration over the playing film.
 *
 * Layout, per cut (page query), next to the review notes:
 *   .video-kit/voice-takes/<sha(page)>/takes.json   structured index (schema below)
 *   .video-kit/voice-takes/<sha(page)>/<id>.wav     mono 24-bit WAV; sample 0 sits at film time `start`
 *   .video-kit/voice-takes/<sha(page)>/trash/       takes the user deleted on the page (kept until an agent purges them)
 *
 * The page only records and marks takes (new / keep / discarded). Whether a take goes into the film is the agent's call:
 * it reads the index (vk takes), and records its verdict in `decision` (vk takes --decide).
 *
 * takes.json = { schema: 1, page, takes: [{
 *   id, page, round, createdAt,
 *   start, end, duration,            finished-film seconds (the clock of the review page, notes and captions)
 *   file,                            project-relative path of the WAV
 *   sampleRate, bitDepth, channels,
 *   from,                            playhead when the take began (film seconds)
 *   lines: [{ start, end, text }],   prompter lines the take covers; script = where they came from (e.g. out/captions-v5.srt)
 *   sync: { trimmed, spread, inputLatency, device },   seconds trimmed before film start, alignment spread, mic latency
 *   filmAudio: 'muted' | 'audible',  whether the film's own track played while recording
 *   status: 'new' | 'keep' | 'discarded',
 *   note,                            the user's own label, optional
 *   decision: null | { status: 'merged' | 'rejected' | 'pending', note, by, at }
 * }] }
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { sha, writeJsonAtomic, readJson } from './core.mjs';

export const takesRoot = (root: string) => path.join(root, '.video-kit', 'voice-takes');
export const takesDir = (root: string, page: string) => path.join(takesRoot(root), sha(page));
const indexFile = (root: string, page: string) => path.join(takesDir(root, page), 'takes.json');
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

export const USER_STATUSES = ['new', 'keep', 'discarded'];
export const DECISIONS = ['merged', 'rejected', 'pending'];

export function readTakes(root: string, page: string): TakeIndex {
    const saved = readJson<TakeIndex>(indexFile(root, page));
    if (saved && !Array.isArray(saved.takes)) throw new Error(msg('take.index') + indexFile(root, page));
    return saved || { schema: 1, page, takes: [] };
}

/** Every cut's index (for `vk takes` without a matching query). */
export function readAllTakes(root: string): TakeIndex[] {
    const dir = takesRoot(root);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).map(h => readJson<TakeIndex>(path.join(dir, h, 'takes.json'))).filter((x): x is TakeIndex => !!x && Array.isArray(x.takes));
}

function writeTakes(root: string, page: string, index: TakeIndex) {
    fs.mkdirSync(takesDir(root, page), { recursive: true });
    writeJsonAtomic(indexFile(root, page), { schema: 1, page, takes: index.takes });
}

export const takeFile = (root: string, take: Take) => path.join(root, take.file);

/** Checks the uploaded bytes are the PCM WAV the page writes and reads its format. */
export function wavInfo(buf: Buffer) {
    if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw fail(415, msg('take.wav'));
    let at = 12, fmt = null, data = null;
    while (at + 8 <= buf.length) {
        const id = buf.toString('ascii', at, at + 4), size = buf.readUInt32LE(at + 4);
        if (id === 'fmt ') fmt = { format: buf.readUInt16LE(at + 8), channels: buf.readUInt16LE(at + 10), sampleRate: buf.readUInt32LE(at + 12), bitDepth: buf.readUInt16LE(at + 22) };
        if (id === 'data') { data = Math.min(size, buf.length - at - 8); break; }
        at += 8 + size + (size & 1);
    }
    if (!fmt || data == null || fmt.format !== 1 || !fmt.channels || !fmt.sampleRate || !fmt.bitDepth) throw fail(415, msg('take.format'));
    return { ...fmt, duration: data / (fmt.channels * fmt.bitDepth / 8) / fmt.sampleRate };
}

const num = (v: unknown, what: string, { min = -Infinity, max = Infinity } = {}) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw fail(400, what + msg('take.invalid'));
    return Math.round(v * 1000) / 1000;
};
const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '');

/** Saves an uploaded take. `meta` comes from the page; the WAV header is trusted over it for length and format. */
export function saveTake(root: string, page: string, buf: Buffer, meta: TakeMeta, round = 0, script: Prompter | null = null) {
    if (typeof page !== 'string') throw fail(400, msg('api.page'));
    if (!meta || typeof meta !== 'object') throw fail(400, msg('take.meta'));
    const info = wavInfo(buf);
    if (info.duration < 0.2) throw fail(400, msg('record.short'));
    const now = new Date();
    const id = 'take-' + now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-') + '-' + crypto.randomBytes(2).toString('hex');
    const dir = takesDir(root, page);
    fs.mkdirSync(dir, { recursive: true });
    const wav = path.join(dir, id + '.wav');
    const tmp = wav + '.part';
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, wav);
    const start = num(meta.start, 'start', { min: 0 });
    // The prompter lines the take spans, from the same review data the page showed (the header stays small).
    const lines = (script?.lines || []).filter(l => l.end > start + 0.05 && l.start < start + info.duration - 0.05)
        .map(l => ({ start: l.start, end: l.end, text: String(l.text).slice(0, 400) }));
    const sync = meta.sync && typeof meta.sync === 'object' ? meta.sync : {};
    const take: Take = {
        id, page, round, createdAt: now.toISOString(),
        start, end: Math.round((start + info.duration) * 1000) / 1000, duration: Math.round(info.duration * 1000) / 1000,
        file: path.relative(root, wav).split(path.sep).join('/'),
        sampleRate: info.sampleRate, bitDepth: info.bitDepth, channels: info.channels,
        from: Number.isFinite(meta.from) ? num(meta.from, 'from', { min: 0 }) : start,
        lines, script: script?.source || null,
        sync: {
            trimmed: Number.isFinite(sync.trimmed) ? num(sync.trimmed, 'trimmed') : 0,
            spread: Number.isFinite(sync.spread) ? num(sync.spread, 'spread') : null,
            inputLatency: Number.isFinite(sync.inputLatency) ? num(sync.inputLatency, 'inputLatency') : null,
            device: str(sync.device, 200),
        },
        filmAudio: meta.filmAudio === 'audible' ? 'audible' : 'muted',
        status: 'new',
        note: str(meta.note),
        decision: null,
    };
    const index = readTakes(root, page);
    index.takes.push(take);
    writeTakes(root, page, index);
    return take;
}

/** What the page may change: its own status and label. Deleting moves the WAV to trash/ so it stays recoverable. */
export function updateTake(root: string, page: string, id: string, { status, note }: { status?: string; note?: string } = {}) {
    const index = readTakes(root, page);
    const take = index.takes.find(t => t.id === id);
    if (!take) throw fail(404, msg('take.notFound'));
    if (status != null) {
        if (!USER_STATUSES.includes(status)) throw fail(400, msg('take.status') + USER_STATUSES.join(' / '));
        const dir = takesDir(root, page), trash = path.join(dir, 'trash');
        const name = path.basename(take.file);
        if (status === 'discarded' && take.status !== 'discarded') {
            fs.mkdirSync(trash, { recursive: true });
            if (fs.existsSync(path.join(dir, name))) fs.renameSync(path.join(dir, name), path.join(trash, name));
            take.file = path.relative(root, path.join(trash, name)).split(path.sep).join('/');
        } else if (status !== 'discarded' && take.status === 'discarded') {
            if (fs.existsSync(path.join(trash, name))) fs.renameSync(path.join(trash, name), path.join(dir, name));
            take.file = path.relative(root, path.join(dir, name)).split(path.sep).join('/');
        }
        take.status = status;
    }
    if (note != null) take.note = str(note);
    writeTakes(root, page, index);
    return take;
}

/** The agent's verdict on a take; the page shows it but never writes it. */
export function decideTake(root: string, page: string, id: string, { status, note = '', by = 'agent' }: { status: string; note?: string; by?: string }) {
    if (!DECISIONS.includes(status)) throw fail(400, '--as must be one of ' + DECISIONS.join(' / '));
    const index = readTakes(root, page);
    const take = index.takes.find(t => t.id === id || t.id.endsWith(id));
    if (!take) throw fail(404, 'Take not found: ' + id);
    take.decision = { status, note: str(note, 2000), by: str(by, 80) || 'agent', at: new Date().toISOString() };
    writeTakes(root, page, index);
    return take;
}

/** Permanently removes discarded takes (agent only, after the user agreed). */
export function purgeDiscarded(root: string, page: string) {
    const index = readTakes(root, page);
    const gone = index.takes.filter(t => t.status === 'discarded');
    for (const t of gone) fs.rmSync(takeFile(root, t), { force: true });
    index.takes = index.takes.filter(t => t.status !== 'discarded');
    writeTakes(root, page, index);
    return gone.length;
}
