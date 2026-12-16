import type { Segment, AudioChange } from '../../types/comparison.js';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { Clip } from '../../types/review.js';

const RATE = 8000;

async function digest(file: string) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
}

// Keep 16 kB/s so the window can start at the actual edit, not at the nearest
// multiple of 100 ms. Snapping each mix independently compares different phonemes.
function decode(file: string, ffmpeg: string) {
    return new Promise<Int16Array>((resolve, reject) => {
        const child = spawn(ffmpeg, ['-v', 'error', '-xerror', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'],
            { stdio: ['ignore', 'pipe', 'pipe'] });
        const chunks: Buffer[] = [];
        let error = '';
        child.stdout.on('data', chunk => chunks.push(chunk));
        child.stderr.on('data', chunk => { error = (error + chunk).slice(-1000); });
        child.once('error', e => reject(new Error(`${file}: ${e.message}`, { cause: e })));
        child.once('close', code => {
            if (code !== 0) return reject(new Error(`${file}: ${error.trim() || 'audio decode failed'}`));
            const pcm = Buffer.concat(chunks);
            resolve(new Int16Array(pcm.buffer, pcm.byteOffset, pcm.length / 2));
        });
    });
}

const sample = (t: number) => Math.round(t * RATE);
const db = (energy: number, count: number) => energy && count ? 10 * Math.log10(energy / count / 32768 ** 2) : -120;
function level(pcm: Int16Array, start: number, end: number) {
    let energy = 0;
    for (let i = start; i < end; i++) energy += pcm[i] ** 2;
    return db(energy, end - start);
}

export interface VoiceComparison {
    a: Clip[];
    b: Clip[];
    matches: Map<string, boolean>;
}

// Compare corresponding lines at their own starts. A shared take label can cover
// many lines. A new recording can even have the same filename and RMS level.
function compareLines(A: Int16Array, B: Int16Array, voice: VoiceComparison) {
    const old = new Map(voice.a.map(c => [c.id, c]));
    const matched = [];
    for (const b of voice.b) {
        const a = old.get(b.id);
        if (!a || a.text !== b.text) continue;
        const i = sample(a.start), j = sample(b.start);
        const n = Math.min(sample(a.end) - i, sample(b.end) - j);
        if (i < 0 || j < 0 || n < RATE / 5 || i + n > A.length || j + n > B.length) continue;
        let aa = 0, bb = 0, ab = 0;
        for (let k = 0; k < n; k++) {
            const x = A[i + k], y = B[j + k];
            aa += x * x; bb += y * y; ab += x * y;
        }
        const quiet = Math.min(db(aa, n), db(bb, n));
        if (quiet < -50) continue; // silence or mute is not evidence of a retake
        // Clip times are rounded to milliseconds. Two different rounding
        // errors can put an unchanged take almost a millisecond out of phase.
        const norm = Math.sqrt(aa * bb);
        let corr = ab / norm;
        for (let lag = 1; lag <= RATE / 1000 && corr < 0.9; lag++) {
            let early = 0, late = 0;
            for (let k = lag; k < n; k++) {
                early += A[i + k] * B[j + k - lag];
                late += A[i + k - lag] * B[j + k];
            }
            corr = Math.max(corr, early / norm, late / norm);
        }
        if (corr > 0.9) {
            voice.matches.set(b.id, true);
            matched.push({ start: b.start, end: b.end, quiet });
        } else if (Math.abs(corr) < 0.3) voice.matches.set(b.id, false);
    }
    return matched;
}

/** Where two mixes differ, coarsely. → [{ b: [t0, t1], a: [t0, t1], what: string, db: number }] in film order. */
export async function audioChanges(fileA: string, fileB: string, { ffmpeg = 'ffmpeg', segs, voice, window = 0.1, thresholdDb = 3, floorDb = -60, joinGap = 0.6, minLength = 0.2 }: {
    ffmpeg?: string; segs?: Segment[]; voice?: VoiceComparison; window?: number; thresholdDb?: number;
    floorDb?: number; joinGap?: number; minLength?: number;
} = {}) {
    const [sa, sb] = await Promise.all([stat(fileA), stat(fileB)]);
    if (sa.isFile() && sb.isFile() && sa.size === sb.size) {
        const [a, b] = await Promise.all([digest(fileA), digest(fileB)]);
        if (a === b) return [];
    }
    if (!Number.isFinite(window) || window <= 0) throw new Error('window must be a positive number of seconds');
    const stride = Math.max(1, Math.round(window * RATE));
    const A = await decode(fileA, ffmpeg);
    const B = await decode(fileB, ffmpeg);
    const matched = voice ? compareLines(A, B, voice) : [];
    const common = Math.min(A.length, B.length) / RATE;
    const alignment: Segment[] = segs?.length ? segs : [{ a: [0, common], b: [0, common], kind: 'same' }];
    const changes: AudioChange[] = [];
    let run: { b: number[]; a: number[]; sum: number; sign: number; mixed: boolean; count: number; low: boolean } | null = null;
    const low = new Set<AudioChange>();
    const close = () => {
        if (run && run.b[1] - run.b[0] >= minLength - 1e-9) {
            const db = Number((run.sum / run.count).toFixed(1)) || 0;
            const what = run.mixed ? 'Audio changed' : `About ${Math.abs(db)} dB ${run.sign > 0 ? 'louder' : 'quieter'}`;
            const change = { b: run.b, a: run.a, what, db };
            changes.push(change);
            if (run.low) low.add(change);
        }
        run = null;
    };
    for (const seg of alignment) {
        close();
        if (!seg.a || !seg.b || seg.kind === 'replaced') continue;
        const [aStart, aEnd] = seg.a, [bStart, bEnd] = seg.b;
        const scale = (aEnd - aStart) / (bEnd - bStart);
        const end = Math.min(bEnd, B.length / RATE, bStart + (A.length / RATE - aStart) / scale);
        for (let i = sample(bStart); i < sample(end); i += stride) {
            const b0 = Math.max(i / RATE, bStart), b1 = Math.min((i + stride) / RATE, end);
            const a0 = aStart + (b0 - bStart) * scale, a1 = aStart + (b1 - bStart) * scale;
            const a = level(A, sample(a0), sample(a1)), b = level(B, i, sample(b1));
            if (Math.max(a, b) <= floorDb || Math.abs(b - a) <= thresholdDb) continue;
            const delta = b - a;
            const gap = run ? b0 - run.b[1] : 0;
            if (gap > 1e-9 && gap >= joinGap - 1e-9) close();
            if (!run) run = { b: [b0, b1], a: [a0, a1], sign: Math.sign(delta), mixed: false, sum: 0, count: 0, low: true };
            run.b[1] = b1;
            run.a[1] = a1;
            run.mixed ||= Math.sign(delta) !== run.sign;
            run.sum += delta;
            run.count++;
            // Repeated changes well below an otherwise matching voice after a
            // shift are often the music continuing on a different clock.
            run.low &&= seg.kind === 'same' && Math.abs(aStart - bStart) > 0.001 && Math.min(a, b) > floorDb &&
                matched.some(c => b0 >= c.start - 1 && b1 <= c.end + 1 && Math.max(a, b) < c.quiet - 6);
        }
    }
    close();
    const quiet = [...low];
    for (let i = 0; i < quiet.length; i++) {
        const nearby = quiet.slice(Math.max(0, i - 2), i + 3);
        const change = quiet[i];
        const repeated = nearby.filter(c => Math.abs(c.b[0] - change.b[0]) < 15).length >= 3;
        // A short pair of quiet fluctuations at the transition into a new
        // music cue can end before a third one appears.
        const pair = nearby.some(c => c !== change && Math.abs(c.b[0] - change.b[0]) < 2);
        if (repeated || pair) change.background = true;
    }
    return changes;
}
