/**
 * Reading footage. The original file is never written to. Everything worked out from it is kept in
 * .video-kit/media/<key>/, where the key covers the path, the size and the modification time. All of it can be
 * deleted and is made again when needed:
 *   frames.json   when each picture shows (a phone or a screen recording rarely runs at a constant rate)
 *   audio-N.pcm   48 kHz stereo 16-bit, starting where the file starts
 *   levels-N.i8   loudness of every 10 ms, dB
 *   shots.json    changes of shot
 *   source.mkv    the same streams, not re-encoded, for containers that cannot be entered at a chosen picture
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { exec, fmtMB, readJson, run, writeJsonAtomic } from './core.mjs';
import { formatRecordingMark, recordingSamples } from '../../templates/vk-cut.mjs';
import { availableBytes } from './resources.mjs';

export const RATE = 48000;
/** Bytes per sample frame of the PCM: two channels, 16 bit. */
export const FRAME_BYTES = 4;

export interface Probe {
    duration: number;
    video: null | {
        codec: string; pix: string; fps: number;
        /** As shown: rotation and non-square pixels applied. */
        width: number; height: number; rotation: number;
        range: string; matrix: string; primaries: string; transfer: string;
        hdr: 'hlg' | 'pq' | null;
        interlaced: boolean;
    };
    /** Container, as ffmpeg names it. */
    format: string;
    /** The sound tracks that can be read. */
    audio: { stream: number; codec: string; rate: number; channels: string }[];
    /** Things a person should hear about before cutting. */
    notes: string[];
}

/** What ffmpeg prints about a file (there is no ffprobe in ffmpeg-static). */
export function parseProbe(err: string): Probe {
    const d = /Duration: (\d+):(\d+):([\d.]+)/.exec(err);
    const notes: string[] = [];
    const out: Probe = { duration: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0, format: /Input #0, (.+?), from /.exec(err)?.[1] ?? '', video: null, audio: [], notes };
    const body = err.slice(0, err.search(/\nOutput #|\nStream mapping:/) >>> 0);
    const streams = body.split(/\n(?=\s*Stream #\d+:\d+)/).slice(1);
    let audios = 0;
    for (const s of streams) {
        const line = s.split('\n', 1)[0], v = /: Video: (\w+)(.*)$/.exec(line), a = /: Audio: (\w+)(.*)$/.exec(line), index = +/#\d+:(\d+)/.exec(line)![1];
        if (v && !/\(attached pic\)/.test(line) && !out.video) {
            const size = /, (\d{2,5})x(\d{2,5})/.exec(v[2]);
            if (!size) continue;
            const pix = /, (\w+)(?:\(([^)]*)\))?, \d{2,5}x\d{2,5}/.exec(v[2]), sar = /SAR (\d+):(\d+)/.exec(v[2]);
            const parts = (pix?.[2] ?? '').split(',').map(x => x.trim()), range = parts.find(x => x === 'tv' || x === 'pc') ?? '';
            const color = parts.find(x => /^(bt|smpte|fcc|gbr|arib|iec|unknown)/.test(x)) ?? '', trio = color.includes('/') ? color.split('/') : [color, color, color];
            const known = (x: string) => (x === 'unknown' ? '' : x ?? '');
            const transfer = known(trio[2]), hdr = /arib-std-b67/.test(transfer) ? 'hlg' : /smpte2084/.test(transfer) ? 'pq' : null;
            const rotation = Math.round(Number(/rotation of (-?[\d.]+) degrees/.exec(s)?.[1] ?? 0)), turned = Math.abs(rotation) % 180 === 90;
            const w = Math.round(+size[1] * (sar && +sar[1] && +sar[2] ? +sar[1] / +sar[2] : 1)), h = +size[2];
            const fps = Number(/, ([\d.]+) fps/.exec(v[2])?.[1] ?? /, ([\d.]+) tbr/.exec(v[2])?.[1] ?? 0);
            out.video = { codec: v[1], pix: pix?.[1] ?? '', fps, width: turned ? h : w, height: turned ? w : h, rotation, range, matrix: known(trio[0]), primaries: known(trio[1]), transfer, hdr, interlaced: /(top|bottom)( coded)? first/.test(pix?.[2] ?? '') };
        }
        if (a) {
            audios++;
            const rate = /, (\d+) Hz, ([^,]+)/.exec(a[2]);
            if (rate && a[1] !== 'none') out.audio.push({ stream: index, codec: a[1], rate: +rate[1], channels: rate[2] });
        }
    }
    if (out.video?.hdr) notes.push(`HDR (${out.video.hdr.toUpperCase()}): converted to normal range in the film`);
    if (out.video?.interlaced) notes.push('interlaced: handled');
    if (audios && !out.audio.length) notes.push('its sound cannot be read, only the picture will be used');
    return out;
}
export async function probe(ffmpeg: string, file: string): Promise<Probe> {
    const { err, code } = await exec(ffmpeg, ['-hide_banner', '-nostdin', '-i', file]);
    if (code === null) throw new Error(`${path.basename(file)}: ffmpeg crashed on it`);
    const p = parseProbe(err);
    if (!p.video && !p.audio.length) throw new Error(`${path.basename(file)}: ffmpeg finds no picture or sound in it`);
    return p;
}

export interface Shot { t: number; score: number }

/* ---------------------------------------------------------------- the cache */

/** Program and transport streams have no index: a seek lands between keyframes and starts with broken pictures. */
const UNINDEXED = /^(mpegts|mpeg|mpegvideo|vob)\b/;
const tmpName = (file: string) => `${file}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
/** A picture due within a millisecond is due now. Containers round their times, some to whole milliseconds. */
export const EARLY = 0.001;

export class Footage {
    file: string;
    ffmpeg: string;
    /** Chosen sound track, from 1. */
    track?: number;
    private root: string;
    private where: string | null = null;
    private info: Probe | null = null;
    private table: number[] | null = null;
    private curve: Int8Array | null = null;

    constructor(root: string, file: string, ffmpeg: string, track?: number) {
        this.root = root;
        this.file = path.resolve(root, file);
        this.ffmpeg = ffmpeg;
        this.track = track;
    }
    stat() {
        try { return fs.statSync(this.file); } catch { throw new Error(`${this.file} is missing. If it moved, run: vk cut media ID --file NEW_PATH`); }
    }
    get key() { return path.basename(this.dir); }
    /** Where the work on this file is kept. The file is looked at when this is first needed, not before. */
    get dir() {
        if (this.where) return this.where;
        const st = this.stat(), key = crypto.createHash('sha256').update(`${this.file}\n${st.size}\n${Math.round(st.mtimeMs)}`).digest('hex').slice(0, 12);
        return this.where = path.join(this.root, '.video-kit', 'media', key);
    }
    at(name: string) { return path.join(this.dir, name); }
    /** What tells this file from another at the same path: its size and a sample of its content, not its date. */
    mark() {
        const { size } = this.stat(), { length, offsets } = recordingSamples(size), buf = Buffer.alloc(length);
        const h = crypto.createHash('sha256'), fd = fs.openSync(this.file, 'r');
        try { for (const offset of offsets) h.update(buf.subarray(0, fs.readSync(fd, buf, 0, length, offset))); } finally { fs.closeSync(fd); }
        return formatRecordingMark(size, h.digest());
    }
    private async once<T>(name: string, make: () => Promise<T>): Promise<T> {
        const file = this.at(name), have = readJson<T>(file);
        if (have !== null) return have;
        fs.mkdirSync(this.dir, { recursive: true });
        const value = await make();
        writeJsonAtomic(file, value);
        return value;
    }
    private room(need: number, what: string) {
        const free = availableBytes(this.dir);
        if (free < need + 3 * 1024 ** 3) throw new Error(`${what} of ${path.basename(this.file)} needs ${fmtMB(need)} in ${this.dir} and only ${fmtMB(free)} is free (3 GB stays reserved)`);
    }
    async probe() { return this.info ??= await this.once('probe-2.json', () => probe(this.ffmpeg, this.file)); }

    private async packets(file: string) {
        // the packets are enough: nothing is decoded
        const { out } = await run(this.ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', '-i', file, '-map', '0:V:0', '-c', 'copy', '-f', 'framecrc', '-']);
        const text = out.toString('latin1'), tb = /#tb 0: (\d+)\/(\d+)/.exec(text), times: number[] = [];
        let end = 0, unknown = 0;
        if (tb) for (const line of text.split('\n')) {
            if (!line || line[0] === '#') continue;
            const [, , pts, dur] = line.split(',').map(Number), unit = +tb[1] / +tb[2], t = pts * unit;
            if (!Number.isFinite(t) || Math.abs(t) > 1e7) { unknown++; continue; }
            if (t > -1e-4) { times.push(Math.max(0, Math.round(t * 1e6) / 1e6)); end = Math.max(end, t + (dur > 0 ? dur * unit : 0)); }
        }
        return { times: times.sort((a, b) => a - b), end: Math.round(end * 1e6) / 1e6, unknown };
    }
    /** When each picture shows, and which file to read: the original, or a copy of its streams that can be entered anywhere. */
    private async index(): Promise<{ times: number[]; end: number; copy: boolean }> {
        const have = await this.once('frames-2.json', async () => {
            const p = await this.probe();
            let copy = UNINDEXED.test(p.format), r = copy ? null : await this.packets(this.file);
            // some AVI files give no time for part of their pictures
            if (r && (r.unknown || !r.times.length)) { copy = true; r = null; }
            r ??= await this.packets(await this.streams());
            if (!r.times.length || r.unknown) throw new Error(`${path.basename(this.file)}: its frame times cannot be read. Convert it once, for example: ffmpeg -i FILE -c:v libx264 -crf 16 -c:a aac OUT.mp4`);
            return { times: r.times, end: r.end, copy };
        });
        this.table = have.times;
        return have;
    }
    private async streams() {
        const file = this.at('source.mkv');
        if (!fs.existsSync(file)) {
            fs.mkdirSync(this.dir, { recursive: true });
            this.room(this.stat().size * 1.1, 'an indexed copy');
            const tmp = tmpName(file), audio = (await this.probe()).audio.flatMap(a => ['-map', `0:${a.stream}`]);
            try {
                await run(this.ffmpeg, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-fflags', '+genpts', '-i', this.file, '-map', '0:V:0', ...audio, '-c', 'copy', '-f', 'matroska', tmp]);
                fs.renameSync(tmp, file);
            } finally { fs.rmSync(tmp, { force: true }); }
        }
        return file;
    }
    /** The file to give to ffmpeg. */
    async input() {
        this.dir;   // says so when the file is missing
        if (!(await this.probe()).video) return this.file;
        return (await this.index()).copy ? this.streams() : this.file;
    }
    /** When each picture shows, in seconds from the start of the file, in order. */
    async frames(): Promise<number[]> { return this.table ?? (await this.index()).times; }
    /** Length in seconds. The sound may go on after the last new picture, as in a recording of a still screen. */
    async length() {
        const p = await this.probe();
        if (!p.video) return (await this.pcm()).samples / RATE;
        const { times, end } = await this.index(), gap = times.length > 1 ? (times.at(-1)! - times[0]) / (times.length - 1) : 0;
        return Math.max(end, times.at(-1)! + gap, p.audio.length ? p.duration : 0);
    }

    /** Position in the list of readable sound tracks: the chosen one, or the first that is not silent. */
    async sound(): Promise<number> {
        const { audio } = await this.probe();
        if (this.track !== undefined) {
            if (!audio[this.track - 1]) throw new Error(`${path.basename(this.file)} has ${audio.length} sound track${audio.length === 1 ? '' : 's'}, not ${this.track}`);
            return this.track - 1;
        }
        if (audio.length < 2) return 0;
        const peaks = await this.trackPeaks(), loud = peaks.findIndex(db => db > -60);
        return Math.max(0, loud);
    }
    /** Peak of each sound track in dB, over its first ten minutes. Recorders like to keep a silent track first. */
    async trackPeaks(): Promise<number[]> {
        return this.once('tracks.json', async () => {
            const out = [];
            for (const a of (await this.probe()).audio) { const { err } = await exec(this.ffmpeg, ['-hide_banner', '-nostdin', '-nostats', '-t', '600', '-i', this.file, '-map', `0:${a.stream}`, '-af', 'volumedetect', '-f', 'null', '-']); out.push(Number(/max_volume: (-?[\d.]+) dB/.exec(err)?.[1] ?? -99)); }
            return out;
        });
    }
    /** The sound, decoded once so a cut can be made at any sample. Silence stands in for sound that starts late. */
    async pcm(): Promise<{ file: string; samples: number }> {
        const p = await this.probe();
        if (!p.audio.length) return { file: '', samples: 0 };
        const n = await this.sound(), file = this.at(`audio-${n + 1}.pcm`);
        if (!fs.existsSync(file)) {
            fs.mkdirSync(this.dir, { recursive: true });
            this.room(p.duration * RATE * FRAME_BYTES, 'the sound');
            const input = await this.input(), tmp = tmpName(file);
            try {
                const { err } = await run(this.ffmpeg, ['-hide_banner', '-nostdin', '-y', '-loglevel', 'error', '-i', input, '-map', input === this.file ? `0:${p.audio[n].stream}` : `0:a:${n}`, '-vn',
                    '-af', 'aresample=async=1:first_pts=0', '-ac', '2', '-ar', String(RATE), '-c:a', 'pcm_s16le', '-f', 's16le', tmp]);
                const said = err.split('\n').filter(l => l.trim() && !/Last message repeated/.test(l));
                if (said.length) fs.writeFileSync(file.replace(/\.pcm$/, '.txt'), said[0].replace(/^(\[[^\]]*\] )+/, '').slice(0, 200));
                fs.renameSync(tmp, file);
            } finally { fs.rmSync(tmp, { force: true }); }
        }
        return { file, samples: Math.floor(fs.statSync(file).size / FRAME_BYTES) };
    }

    /** What the decoder said about damaged sound, if anything. */
    async soundDamage(): Promise<string | null> {
        const { file } = await this.pcm();
        try { return file ? fs.readFileSync(file.replace(/\.pcm$/, '.txt'), 'utf8') : null; } catch { return null; }
    }
    /** Seconds of sound after the last picture. */
    async soundAfterPicture() {
        const p = await this.probe();
        return p.video && p.audio.length ? Math.max(0, p.duration - (await this.index()).end) : 0;
    }

    /** dB of every 10 ms, rounded. -100 is silence. */
    async levels(): Promise<Int8Array> {
        if (this.curve) return this.curve;
        const { file: pcm, samples } = await this.pcm();
        if (!samples) return this.curve = new Int8Array();
        const file = pcm.replace(/audio-(\d+)\.pcm$/, 'levels-$1.i8');
        if (!fs.existsSync(file)) {
            const step = RATE / 100, out = new Int8Array(Math.floor(samples / step));
            const fd = fs.openSync(pcm, 'r'), block = Buffer.alloc(step * FRAME_BYTES * 1000);
            try {
                for (let i = 0; i < out.length;) {
                    const got = fs.readSync(fd, block, 0, block.length, i * step * FRAME_BYTES), x = new Int16Array(block.buffer, block.byteOffset, got >> 1);
                    for (let k = 0; (k + 1) * step * 2 <= x.length && i < out.length; k++, i++) {
                        let sum = 0;
                        for (let j = k * step * 2; j < (k + 1) * step * 2; j++) sum += x[j] * x[j];
                        out[i] = Math.max(-100, Math.round(10 * Math.log10(sum / (step * 2) / 32768 ** 2 + 1e-10)));
                    }
                }
            } finally { fs.closeSync(fd); }
            const tmp = tmpName(file);
            fs.writeFileSync(tmp, out);
            fs.renameSync(tmp, file);
        }
        const buf = fs.readFileSync(file);
        return this.curve = new Int8Array(buf.buffer, buf.byteOffset, buf.length);
    }

    private async scan(from?: number, length?: number) {
        // a small picture is enough, and software decoding on all cores beats copying full frames back from the chip
        const { err } = await run(this.ffmpeg, ['-hide_banner', '-nostdin', '-nostats', ...(from !== undefined ? ['-ss', String(from), '-t', String(length)] : []), '-i', await this.input(), '-map', '0:V:0', '-an', '-vf', 'scale=320:-2,scdet=t=3', '-f', 'null', '-']);
        return [...err.matchAll(/lavfi\.scd\.score: ([\d.]+), lavfi\.scd\.time: ([\d.]+)/g)].map(m => ({ t: +m[2] + (from ?? 0), score: +m[1] }));
    }
    /** Changes of shot with how strong each is (0–100). Decodes the whole file once. */
    async shots(): Promise<Shot[]> { return this.once('shots.json', () => this.scan()); }
    /** The same for some stretches only, unless the whole file was done before. */
    async shotsIn(ranges: [number, number][]): Promise<Shot[]> {
        const all = readJson<Shot[]>(this.at('shots.json'));
        if (all) return all;
        const joined: [number, number][] = [];
        for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) if (joined.length && a <= joined.at(-1)![1] + 2) joined.at(-1)![1] = Math.max(joined.at(-1)![1], b); else joined.push([a, b]);
        if (joined.reduce((n, [a, b]) => n + b - a, 0) > await this.length() / 2) return this.shots();
        const out: Shot[] = [];
        for (const [a, b] of joined) out.push(...await this.scan(a, b - a));
        return out;
    }

    /** Hardware decoding where it is known to work. ffmpeg falls back to software for profiles the chip lacks. */
    async decoder() {
        const v = (await this.probe()).video;
        return process.platform === 'darwin' && v && /^(h264|hevc)$/.test(v.codec) ? ['-hwaccel', 'videotoolbox'] : [];
    }
    /** ffmpeg filters that have to see every picture, in order, before anything else. */
    async repair() { return (await this.probe()).video?.interlaced ? 'bwdif=mode=send_frame,' : ''; }
    /** ffmpeg filters that bring this file's colours to BT.709 video range, 8 bit. */
    async color(): Promise<string> {
        const v = (await this.probe()).video!;
        if (v.hdr) return `zscale=tin=${v.hdr === 'hlg' ? 'arib-std-b67' : 'smpte2084'}:min=bt2020nc:pin=bt2020:rin=${v.range === 'pc' ? 'full' : 'limited'}:t=linear:npl=${v.hdr === 'hlg' ? 203 : 100},format=gbrpf32le,zscale=p=bt709,tonemap=mobius:desat=0,zscale=t=bt709:m=bt709:r=limited,format=yuv420p`;
        // An untagged file is what players assume: BT.709 from 720 lines up, BT.601 below.
        const matrix = /gbr/.test(v.matrix) || /^(rgb|bgr|gbr|pal|argb|rgba|bgra|0rgb)/.test(v.pix) ? '' : v.matrix ? (/bt709/.test(v.matrix) ? 'bt709' : /2020/.test(v.matrix) ? 'bt2020' : 'bt601') : Math.min(v.width, v.height) >= 720 ? 'bt709' : 'bt601';
        const full = v.range === 'pc' || /^yuvj/.test(v.pix);
        return `scale=${matrix ? `in_color_matrix=${matrix}:` : ''}in_range=${full || !matrix ? 'pc' : 'tv'}:out_color_matrix=bt709:out_range=tv,format=yuv420p`;
    }
    /** One picture as JPEG, `width` wide. */
    async still(t: number, width: number): Promise<Buffer> {
        const table = await this.frames(), k = pictureAt(table, t), ss = seekTo(table, k);
        const args = ['-hide_banner', '-nostdin', '-loglevel', 'error', ...(await this.decoder()), '-ss', ss.toFixed(6), '-i', await this.input(), '-map', '0:V:0', '-frames:v', '1', '-vf', `${await this.repair()}${await this.color()},scale=${width}:-2,setsar=1`, '-q:v', '3', '-f', 'image2pipe', '-c:v', 'mjpeg', '-'];
        const { out } = await run(this.ffmpeg, args);
        if (!out.length) throw new Error(`${path.basename(this.file)}: no picture at ${t.toFixed(2)} s`);
        return out;
    }
}
/** Index of the picture on screen at time t: the last one that started by then. */
export function pictureAt(table: number[], t: number) {
    let lo = 0, hi = table.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (table[mid] <= t + EARLY) lo = mid; else hi = mid - 1;
    }
    return lo;
}
/** Where to enter the file so that picture k is the first one out. */
export const seekTo = (table: number[], k: number) => Math.max(0, table[k] - (k ? Math.min(0.004, (table[k] - table[k - 1]) / 2) : 0.004));

/** Loudness (LUFS) of stretches of PCM played back to back. */
export function loudnessOf(ffmpeg: string, parts: { file: string; from: number; to: number }[]): Promise<number> {
    return new Promise((resolve, reject) => {
        const p = spawn(ffmpeg, ['-hide_banner', '-nostats', '-f', 's16le', '-ar', String(RATE), '-ac', '2', '-i', '-', '-af', 'ebur128=framelog=quiet', '-f', 'null', '-'], { stdio: ['pipe', 'ignore', 'pipe'] });
        let err = '';
        const closed = new Promise<void>(r => { p.once('close', () => r()); });
        p.stderr.on('data', d => (err += d));
        p.stdin.on('error', () => {});
        p.once('error', reject);
        p.on('close', code => {
            const m = /I:\s+(-?[\d.]+|-inf) LUFS/.exec(err.slice(err.lastIndexOf('Summary:')));
            if (code || !m) reject(new Error(`ffmpeg could not measure the sound: ${err.slice(-300)}`)); else resolve(m[1] === '-inf' ? -70 : Number(m[1]));
        });
        (async () => {
            const block = Buffer.alloc(1 << 20);
            for (const { file, from, to } of parts) {
                const fd = fs.openSync(file, 'r');
                try {
                    for (let at = from * FRAME_BYTES; at < to * FRAME_BYTES;) {
                        const got = fs.readSync(fd, block, 0, Math.min(block.length, to * FRAME_BYTES - at), at);
                        if (!got) break;
                        at += got;
                        if (!p.stdin.write(Buffer.from(block.subarray(0, got)))) await Promise.race([new Promise<void>(r => { p.stdin.once('drain', () => r()); }), closed]);
                    }
                } finally { fs.closeSync(fd); }
            }
            p.stdin.end();
        })().catch(reject);
    });
}

const MEDIA = /\.(mp4|mov|m4v|mkv|webm|avi|mts|m2ts|ts|mpg|mpeg|3gp|mxf|flv|wmv|wav|mp3|m4a|aac|flac|ogg|opus|aif|aiff|caf)$/i;
/** The media files among some paths. A folder stands for the files directly in it. */
export function mediaFiles(paths: string[]) {
    const files: string[] = [], skipped: string[] = [], folders: string[] = [];
    for (const p of paths) {
        const full = path.resolve(p);
        if (!fs.existsSync(full)) throw new Error(`${p}: no such file or folder`);
        if (!fs.statSync(full).isDirectory()) { files.push(full); continue; }
        for (const e of fs.readdirSync(full, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))) {
            if (e.name.startsWith('.')) continue;
            if (e.isDirectory()) { folders.push(path.join(full, e.name)); continue; }
            (MEDIA.test(e.name) ? files : skipped).push(path.join(full, e.name));
        }
    }
    return { files, skipped, folders };
}
