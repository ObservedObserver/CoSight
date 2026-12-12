import type { Segment, AudioChange } from '../../types/comparison.js';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { toA } from './diff.mjs';

const RATE = 8000;

async function digest(file: string) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
}

function envelope(file: string, ffmpeg: string, stride: number) {
    return new Promise<{ levels: number[]; duration: number }>((resolve, reject) => {
        const child = spawn(ffmpeg, ['-v', 'error', '-xerror', '-i', file, '-map', '0:a:0', '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'],
            { stdio: ['ignore', 'pipe', 'pipe'] });
        const levels: number[] = [];
        let tail = Buffer.alloc(0), total = 0, count = 0, energy = 0, error = '';
        const flush = () => {
            // Use -120 dBFS for digital silence so a mute has a finite signed difference.
            levels.push(energy === 0 ? -120 : 10 * Math.log10(energy / count / 32768 ** 2));
            energy = 0;
            count = 0;
        };
        child.stdout.on('data', chunk => {
            if (tail.length) chunk = Buffer.concat([tail, chunk]);
            const bytes = chunk.length - chunk.length % 2;
            tail = chunk.subarray(bytes);
            total += bytes / 2;
            for (let i = 0; i < bytes; i += 2) {
                energy += chunk.readInt16LE(i) ** 2;
                if (++count === stride) flush();
            }
        });
        child.stderr.on('data', chunk => { error = (error + chunk).slice(-1000); });
        child.once('error', e => reject(new Error(`${file}: ${e.message}`, { cause: e })));
        child.once('close', code => {
            if (code !== 0) return reject(new Error(`${file}: ${error.trim() || 'audio decode failed'}`));
            if (count) flush();
            resolve({ levels, duration: total / RATE });
        });
    });
}

/** Where two mixes differ, coarsely. → [{ b: [t0, t1], a: [t0, t1], what: string, db: number }] in film order. */
export async function audioChanges(fileA: string, fileB: string, { ffmpeg = 'ffmpeg', segs, window = 0.1, thresholdDb = 3, floorDb = -60, joinGap = 0.6, minLength = 0.2 }: {
    ffmpeg?: string; segs?: Segment[]; window?: number; thresholdDb?: number;
    floorDb?: number; joinGap?: number; minLength?: number;
} = {}) {
    const [sa, sb] = await Promise.all([stat(fileA), stat(fileB)]);
    if (sa.isFile() && sb.isFile() && sa.size === sb.size) {
        const [a, b] = await Promise.all([digest(fileA), digest(fileB)]);
        if (a === b) return [];
    }
    if (!Number.isFinite(window) || window <= 0) throw new Error('window must be a positive number of seconds');
    const stride = Math.max(1, Math.round(window * RATE));
    const A = await envelope(fileA, ffmpeg, stride);
    const B = await envelope(fileB, ffmpeg, stride);
    const common = Math.min(A.duration, B.duration);
    const alignment: Segment[] = segs?.length ? segs : [{ a: [0, common], b: [0, common], kind: 'same' }];
    const changes: AudioChange[] = [];
    let run: { b: number[]; a: number[]; sum: number; sign: number; mixed: boolean; count: number } | null = null, previous = null;
    const close = () => {
        if (run && run.b[1] - run.b[0] >= minLength - 1e-9) {
            const db = Number((run.sum / run.count).toFixed(1)) || 0;
            const what = run.mixed ? 'Audio changed' : `About ${Math.abs(db)} dB ${run.sign > 0 ? 'louder' : 'quieter'}`;
            changes.push({ b: run.b, a: run.a, what, db });
        }
        run = null;
    };
    for (let i = 0; i < B.levels.length; i++) {
        const start = i * stride / RATE, end = Math.min((i + 1) * stride / RATE, B.duration);
        const hit = toA(alignment, (start + end) / 2);
        if (!hit) { close(); continue; }
        const { seg } = hit;
        // Even a cut shorter than one window can separate two non-contiguous stretches of either mix.
        if (previous && seg !== previous && (previous.a[1] !== seg.a[0] || previous.b[1] !== seg.b[0])) close();
        previous = seg;
        const a = A.levels[Math.floor(hit.t * RATE / stride)], b = B.levels[i];
        if (a === undefined || Math.max(a, b) <= floorDb || Math.abs(b - a) <= thresholdDb) continue;

        const scale = (seg.a[1] - seg.a[0]) / (seg.b[1] - seg.b[0]);
        const b0 = Math.max(start, seg.b[0]);
        const b1 = Math.min(end, seg.b[1], seg.b[0] + (A.duration - seg.a[0]) / scale);
        if (b1 <= b0) continue;
        const a0 = seg.a[0] + (b0 - seg.b[0]) * scale, a1 = seg.a[0] + (b1 - seg.b[0]) * scale;
        const delta = b - a;
        const gap = run ? b0 - run.b[1] : 0;
        if (gap > 1e-9 && gap >= joinGap - 1e-9) close();
        if (!run) run = { b: [b0, b1], a: [a0, a1], sign: Math.sign(delta), mixed: false, sum: 0, count: 0 };
        run.b[1] = b1;
        run.a[1] = a1;
        run.mixed ||= Math.sign(delta) !== run.sign;
        run.sum += delta;
        run.count++;
    }
    close();
    return changes;
}
