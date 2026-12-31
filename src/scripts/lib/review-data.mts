import { errorMessage } from './errors.mjs';
import type { Caption, Wave, Clip, ReviewData } from '../../types/review.js';
import type { ProjectConfig } from '../../types/project.js';
/** Read-only assembly data. Audio times are already on the finished-film clock. */
import { translate } from '../../templates/vk-review-i18n.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { deps, pool, readJson, sha, writeJsonAtomic } from './core.mjs';

import { matchingMix, editorManifest } from './mix-editor.mjs';

const PEAKS_PER_SECOND = 25, MAX_WAVE_SECONDS = 10000;

/**
 * Sample peaks for display, 25 a second, never used for editing. Read at the file's own rate and across its own
 * channels: resampling drops the hiss and clicks a reviewer looks for, and a mono downmix changes the level.
 */
export async function waveform(file: string, ffmpeg: string, cacheDir: string | null): Promise<Wave> {
    const stat = fs.statSync(file);
    const key = sha(['peaks-v2', file, stat.size, stat.mtimeMs]);
    const cached = cacheDir && path.join(cacheDir, `${key}.json`);
    const saved = cached && readJson<Wave>(cached);
    if (saved) return saved;
    const result = await new Promise<Wave>((resolve, reject) => {
        // AU puts the rate and channel count in a small fixed header, so one pass gives both the format and the samples.
        const p = spawn(ffmpeg, ['-v', 'error', '-i', file, '-vn', '-c:a', 'pcm_s16be', '-f', 'au', 'pipe:1']);
        const timer = setTimeout(() => p.kill(), 60000);
        const peaks: number[] = [];
        let rest: Buffer = Buffer.alloc(0), err = '', rate = 0, channels = 0, frames = 0, peak = 0, binEnd = 0;
        const closeBin = () => { peaks.push(Math.round(peak / 32768 * 10000) / 10000); peak = 0; };
        p.on('error', reject);
        p.stdout.on('data', (chunk: Buffer) => {
            let data = rest.length ? Buffer.concat([rest, chunk]) : chunk;
            if (!rate) {
                if (data.length < 24 || data.length < data.readUInt32BE(4)) { rest = data; return; }
                rate = data.readUInt32BE(16); channels = data.readUInt32BE(20);
                data = data.subarray(data.readUInt32BE(4));
                binEnd = Math.round(rate / PEAKS_PER_SECOND);
            }
            const size = channels * 2, whole = data.length - data.length % size;
            rest = data.subarray(whole);
            if (!cached) { frames += whole / size; }
            else for (let at = 0; at < whole; at += size) {
                if (frames === binEnd) { closeBin(); binEnd = Math.round((peaks.length + 1) * rate / PEAKS_PER_SECOND); }
                for (let c = 0; c < size; c += 2) { const v = Math.abs(data.readInt16BE(at + c)); if (v > peak) peak = v; }
                frames++;
            }
            if (frames > MAX_WAVE_SECONDS * rate) p.kill();
        });
        p.stderr.on('data', b => { err = (err + b).slice(-500); });
        p.on('close', code => {
            clearTimeout(timer);
            if (code !== 0 || !rate) return reject(new Error(err || 'waveform decode failed'));
            if (cached && frames) closeBin();
            resolve({ duration: frames / rate, peaks });
        });
    });
    if (!cacheDir || !cached) return result;
    fs.mkdirSync(cacheDir, { recursive: true });
    writeJsonAtomic(cached, result);
    return result;
}

/** SRT → [{start, end, text}] on the clock the file was written in (captions are on the finished-film clock). */
export function parseSrt(source: string) {
    const time = (s: string) => { const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(s); return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +('0.' + m[4]) : NaN; };
    return source.replace(/\r/g, '').split(/\n\s*\n/).map(block => {
        const rows = block.trim().split('\n');
        const at = rows.findIndex(r => r.includes('-->'));
        if (at < 0) return null;
        const [a, b] = rows[at].split('-->');
        const text = rows.slice(at + 1).join(' ').replace(/<[^>]+>/g, '').trim();
        return { start: time(a), end: time(b), text };
    }).filter((l): l is Caption => !!l && !!l.text && Number.isFinite(l.start) && Number.isFinite(l.end) && l.end > l.start);
}

/**
 * The prompter script for recording on the review page: what the voice says, line by line, on the film clock.
 * Order: --script / video-kit.json "prompter" → the captions file that matches the mix (out/mix-v5.wav ↔ captions-v5.srt)
 * → the newest captions*.srt beside the mix or in out/. A JSON file may hold [{start,end,text}] or [{a,b,t}] (film seconds).
 */
export function prompterScript(cfg: ProjectConfig, audioPath: string | null, explicit?: string) {
    const read = (file: string) => {
        const text = fs.readFileSync(file, 'utf8');
        if (/\.json$/i.test(file)) {
            type Row = Partial<Caption> & { a?: number; b?: number; t?: string };
            const rows: Row[] | { lines?: Row[] } = JSON.parse(text);
            return (Array.isArray(rows) ? rows : rows.lines || []).map(r => ({ start: Number(r.start ?? r.a), end: Number(r.end ?? r.b), text: String(r.text ?? r.t ?? '').trim() }))
                .filter(l => l.text && Number.isFinite(l.start) && Number.isFinite(l.end));
        }
        return parseSrt(text);
    };
    const given = explicit || cfg.prompter || cfg.review?.prompter;
    if (given) {
        const file = path.resolve(cfg.dir, given);
        if (!fs.existsSync(file)) throw Object.assign(new Error(translate('en', 'data.scriptMissing', given)), { missingScript: given });
        return { source: path.relative(cfg.dir, file), lines: read(file) };
    }
    const dirs = [...new Set([audioPath && path.dirname(audioPath), path.join(cfg.dir, 'out')].filter((x): x is string => !!x))].filter(d => fs.existsSync(d));
    const candidates = [];
    if (audioPath) {
        const suffix = path.basename(audioPath, path.extname(audioPath)).replace(/^mix/i, '');
        for (const d of dirs) candidates.push(path.join(d, `captions${suffix}.srt`));
    }
    const newest = dirs.flatMap(d => fs.readdirSync(d).filter(f => /^captions.*\.srt$/i.test(f)).map(f => path.join(d, f)))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    const file = [...candidates, ...newest].find(f => fs.existsSync(f));
    return file ? { source: path.relative(cfg.dir, file), lines: read(file) } : null;
}

// Older rounds only recorded the source mix in the checkpoint. Reuse the exact CLI cache key
// for their default script, including the cut and speed. Never pick a file by recency.
export function reviewDataName(cfg: ProjectConfig, audioPath: string | null, script?: string, data?: ReviewData) {
    const key: unknown[] = [cfg.query, audioPath, cfg.speed, script || null];
    // The same mix path can be reused with different tracks or script text in later rounds.
    if (data) key.push({ ...data, generatedAt: undefined });
    return `vk-review-data-${sha(key)}.json`;
}

// Backward-compatible display strings in the stored data have a fixed language.
const legacy = (key: string, ...args: unknown[]) => translate('en', key, ...args);
function warn(data: ReviewData, key: string, ...args: unknown[]) {
    data.warningMessages.push([key, ...args]);
    data.warnings.push(legacy(key, ...args));
}

// The CLI needs the same measured durations, without writing review snapshots or waveform caches.
export async function profileData(cfg: ProjectConfig, audioPath: string | null, mode: 'timeline' | 'review') {
    const profiles = cfg.review?.profiles || [];
    const profile = profiles.find(p => audioPath && path.resolve(cfg.dir, p.audio) === audioPath &&
        Object.entries(p.query || {}).every(([k, v]) => String(cfg.query[k] ?? '') === String(v)));
    const data: ReviewData = { version: 1, clock: 'film', generatedAt: new Date().toISOString(), audio: audioPath ? path.relative(cfg.dir, audioPath) : null, tracks: [], warnings: [], warningMessages: [] };
    if (!profile) {
        warn(data, 'data.noProfile');
    } else {
        const voice: { lines: VoiceLine[]; speed?: number } | null = readJson(path.resolve(cfg.dir, profile.voice));
        const meta: { lines: { id: string; take?: string; who?: string }[] } | null = profile.meta ? readJson(path.resolve(cfg.dir, profile.meta)) : null;
        const byId = new Map((meta?.lines || []).map(l => [l.id, l]));
        if (!voice?.lines) warn(data, 'data.voiceMissing');
        else if (Math.abs(Number(voice.speed ?? 1) - Number(cfg.speed ?? 1)) > 1e-6) {
            warn(data, 'data.speed');
        } else {
            data.speed = voice.speed ?? 1;
            const cache = mode === 'review' ? path.join(cfg.dir, '.video-kit', 'review-waveforms') : null;
            const ffmpeg = deps(cfg.dir).ffmpeg;
            const clips = await pool(voice.lines, 3, async (l, i) => {
                const extra = byId.get(l.id);
                const at = Number(l.at ?? l.start);
                const file = path.resolve(cfg.dir, l.file);
                const clip: Clip & { speaker: string } = { id: l.id, label: l.id, text: l.text, start: at, end: at + Number(l.wav_dur ?? l.dur), speechStart: l.start, speechEnd: l.end,
                    source: l.file, take: l.take || extra?.take || null, speaker: extra?.who || 'N', kind: 'voice' };
                const previous = voice.lines[i - 1];
                // Distinguish a different recording from an ordinary file/line boundary. Unknown provenance is not a seam claim.
                const prevTake = previous && (previous.take || byId.get(previous.id)?.take);
                clip.seam = !!(i && clip.take && prevTake && clip.take !== prevTake);
                try { clip.wave = await waveform(file, ffmpeg, cache); clip.end = at + clip.wave.duration; }
                catch { clip.missingWave = true; }
                return clip;
            });
            for (const speaker of [...new Set(clips.map(c => c.speaker))]) {
                const speakerName = profile.speakers?.[speaker] || (speaker === 'N' ? null : speaker);
                data.tracks.push({ id: `voice-${speaker}`, declFile: profile.voice, speakerName, label: legacy('track.voice') + ' · ' + (speakerName ?? legacy('data.narrator')),
                    kind: 'voice', clips: clips.filter(c => c.speaker === speaker) });
            }
            const absent = clips.filter(c => c.missingWave).length;
            if (absent) warn(data, 'data.wave', absent);
            if (profile.music) {
                const file = path.resolve(cfg.dir, profile.music);
                const clip: Clip = { id: 'music-bed', label: legacy('track.music'), kind: 'music', start: 0, end: Math.max(...clips.map(c => c.end)), source: profile.music };
                try { clip.wave = await waveform(file, ffmpeg, cache); clip.end = clip.wave.duration; }
                catch { warn(data, 'data.music'); }
                data.tracks.push({ id: 'music', ...(cfg.configFile && { declFile: path.relative(cfg.dir, cfg.configFile) }), label: legacy('track.music'), kind: 'music', clips: [clip] });
            }
            const report = profile.report ? readJson<MixReport>(path.resolve(cfg.dir, profile.report)) : null;
            if (report) {
                data.mix = { lufs: report.mix_lufs, truePeak: report.mix_true_peak_dbfs, voiceEnd: report.voice_end, duration: report.film_len };
                // Only numeric source-bar tuples are music edit boundaries. Other reports name a pre-rendered bed.
                const runs = (report.music_runs || report.wolf_runs || []).filter(r => r.length === 3 && r.every(Number.isFinite));
                if (runs.length) data.tracks.push({ id: 'music-edits', label: legacy('track.arrangement'), kind: 'marker', clips: runs.map((r, i) => ({
                    id: `music-run-${i}`, bars: [r[1], r[2]], label: legacy('data.bars', r[1], r[2]), start: Math.max(0, r[0]), end: runs[i + 1]?.[0] ?? report.film_len,
                    kind: 'music', text: legacy('data.range'), source: profile.report,
                })) });
            }
        }
    }
    return data;
}

export async function buildReviewData(cfg: ProjectConfig, audioPath: string | null, { script }: { script?: string } = {}) {
    const data = await profileData(cfg, audioPath, 'review');
    try {
        const found = prompterScript(cfg, audioPath, script);
        const voiceLines = data.tracks.filter(t => t.kind === 'voice').flatMap(t => t.clips).filter(c => c.text)
            .map(c => ({ start: c.speechStart ?? c.start, end: c.speechEnd ?? c.end, text: String(c.text).replace(/[{}]/g, '') }));
        if (found?.lines.length) data.prompter = found;
        else if (voiceLines.length) data.prompter = { sourceKey: 'data.source', source: legacy('data.source'), lines: voiceLines.sort((a, b) => a.start - b.start) };
    } catch (e) { if (e instanceof Error && 'missingScript' in e && e.missingScript) warn(data, 'data.scriptMissing', e.missingScript); else warn(data, 'data.script', errorMessage(e)); }
    const editable = matchingMix(cfg, audioPath);
    if (editable) {
        if ([editable.voice, editable.music, editable.adapter].filter((x): x is string => !!x).every(file => fs.existsSync(file))) {
            data.mixEditor = editorManifest(editable);
        } else warn(data, 'data.stems');
    }
    const filename = reviewDataName(cfg, audioPath, script, data);
    const dir = path.join(cfg.dir, '.video-kit', 'review-data');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, filename);
    writeJsonAtomic(target, data);
    // Kept for good, like the round's checkpoint: a few dozen KB each, and an old round cannot rebuild its own.
    return `.video-kit/review-data/${filename}`;
}

interface VoiceLine extends Caption {
    id: string;
    file: string;
    take?: string;
    at?: number;
    wav_dur?: number;
    dur?: number;
}

interface MixReport {
    mix_lufs: number;
    mix_true_peak_dbfs: number;
    voice_end: number;
    film_len: number;
    music_runs?: number[][];
    wolf_runs?: number[][];
}
