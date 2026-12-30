/** Node entry point for editors that draw their own graphics and captions. */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CutDoc, CutMedia } from '../types/cut.js';
import { resolveCut, validate } from '../templates/vk-cut.mjs';
import { cutWords, type Transcript } from '../templates/vk-transcript.mjs';
import { resolveProfile } from './lib/core.mjs';
import { renderCut } from './lib/cut-render.mjs';
import { Footage, RATE } from './lib/footage.mjs';
import { renderGuard } from './lib/resources.mjs';

/** Check the CLI's disk and memory limits before a host starts staging large inputs. */
export function prepareRender(dir: string, stagingBytes = 0): () => void {
    if (!Number.isSafeInteger(stagingBytes) || stagingBytes < 0) throw new Error('invalid staging size');
    const guard = renderGuard(dir, dir);
    guard.check(true, stagingBytes);
    return () => guard.check();
}

type Source = Pick<CutMedia, 'file' | 'mark' | 'track'>;

function recording(dir: string, ffmpeg: string, media: Source) {
    const f = new Footage(dir, media.file, ffmpeg, media.track);
    if (!f.stat().isFile()) throw new Error(`${media.file} is not a file`);
    if (media.mark !== undefined && f.mark() !== media.mark) throw new Error(`${media.file} has changed since import`);
    return f;
}

/** The original samples used by the mixer, before clip timing, gain or effects.
 * The caller owns dir and its cache. Read the returned s16le file in chunks.
 * Tracks are one-based in film.json. An omitted track uses the importer's choice.
 */
export async function decodeSourceAudio({ dir, ffmpeg, media }: { dir: string; ffmpeg: string; media: Source }) {
    const f = recording(dir, ffmpeg, media);
    const { audio } = await f.probe();
    if (!audio.length && media.track === undefined) return null;
    const track = await f.sound() + 1;
    const { file, samples } = await f.pcm();
    const damage = await f.soundDamage();
    if (damage || !samples) throw new Error(damage || `No samples decoded from ${media.file}`);
    return { file, samples, sampleRate: RATE, channels: 2 as const, track, tracks: audio.length };
}

export interface RenderLayer {
    /** Absolute path to a PNG, or a transparent movie at the document frame rate. */
    file: string;
    /** Film frames, start inclusive and end exclusive. */
    start: number;
    end: number;
    still: boolean;
    /** Main-track cards go below covers. All other graphics go above them, in array order. */
    card: boolean;
    /** Frames of opacity fade at each edge. Omit for a layer with its own animation. */
    fade?: number;
}
export interface RenderDocumentOptions {
    doc: CutDoc;
    /** Private working directory for this render and its cache. */
    dir: string;
    ffmpeg: string;
    /** Path for a new MP4. Existing files are never replaced. */
    out: string;
    /** All prepared graphics, including any titles and burned-in captions. */
    layers: RenderLayer[];
    /** Source transcripts by media ID, before corrections. Used for mixing and optional SubRip output. */
    transcripts?: Record<string, Transcript>;
    onProgress?: (percent: number) => void;
}
export interface CutRender {
    file: string;
    /** Path to the new subtitle file, or null when no captions exist or another SRT was already there. */
    srt: string | null;
    frames: number;
    pieces: number;
    made: number;
    lufs: number | null;
    seconds: number;
    size: [number, number];
    damaged: { frame: number; message: string; sound?: boolean }[];
    /** Fingerprint of what was rendered. */
    cut: string;
}

/** Render at the document size and rate without loading a project, Vite or Chromium. */
export async function renderDocument({ doc, dir, ffmpeg, out, layers, transcripts = {}, onProgress }: RenderDocumentOptions): Promise<CutRender> {
    const film = resolveCut(validate(doc));
    if (!film.frames) throw new Error('the cut is empty');
    if (film.problems.length) throw new Error(film.problems.map(p => `${p.ref}: ${p.message}`).join('\n'));
    if (!out.endsWith('.mp4')) throw new Error('out must end in .mp4');
    dir = path.resolve(dir);
    out = path.resolve(out);
    if (fs.existsSync(out)) throw new Error(`file already exists: ${out}`);
    onProgress?.(0);

    const footage = new Map<string, Footage>();
    for (const { media } of film.clips) if (media && !footage.has(media)) {
        footage.set(media, recording(dir, ffmpeg, doc.media[media]));
    }
    const prepared = [];
    for (const [order, layer] of layers.entries()) {
        const { file, start, end, still, card, fade = 0 } = layer;
        if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > film.frames
            || !Number.isSafeInteger(fade) || fade < 0 || fade * 2 > end - start
            || typeof still !== 'boolean' || typeof card !== 'boolean') throw new Error(`invalid render layer ${order}`);
        if (!path.isAbsolute(file) || !fs.statSync(file).isFile()) throw new Error(`expected an absolute layer file: ${file}`);
        // An editor can replace a layer in place. Its old pieces must not survive that change.
        const hash = createHash('sha256');
        for await (const data of fs.createReadStream(file)) hash.update(data);
        prepared.push({ ...layer, order, fade, key: hash.digest('hex') });
    }

    // Keep the CLI's temporary output and sidecar cleanup inside a private directory.
    // Publishing by hard link also fails if someone created the destination while rendering.
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const stage = fs.mkdtempSync(path.join(path.dirname(out), '.cosight-export-'));
    try {
        const result = await renderCut({ cfg: { dir }, doc, film, ffmpeg, footage, words: cutWords(doc, transcripts), layers: prepared, onProgress },
            { profile: resolveProfile({ _: [], profile: 'final' }), out: path.join(stage, 'movie.mp4') });
        fs.linkSync(result.file, out);
        let srt: string | null = null;
        if (result.srt) {
            const sidecar = out.replace(/\.mp4$/, '.srt');
            try {
                fs.linkSync(result.srt, sidecar);
                srt = sidecar;
            } catch (err) {
                if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
            }
        }
        onProgress?.(100);
        return { ...result, file: out, srt };
    } finally {
        fs.rmSync(stage, { recursive: true, force: true });
    }
}
