import type { CliArgs } from '../types/project.js';
/**
 * vk sheet video.mp4 [--n 12 | --every 10 | --times 3,7.5] [--out file.jpg]   contact sheet of an MP4 (hardware decode)
 * vk measure file                                                            integrated loudness, LRA, true peak
 * vk loudness in.wav --target -16 [--tp -1.5] --out out.wav                  one linear gain to target + brickwall
 * vk mux video.mp4 audio.wav --out final.mp4                                 copy the picture, AAC (AudioToolbox) sound
 */
import fs from 'node:fs';
import path from 'node:path';
import { audioCodec, deps, exec, fmtMB, fmtS, launch, loadConfig, parseTimes, pool, run, shown, tc } from './lib/core.mjs';
import { layoutFor, writeSheets } from './lib/sheetpage.mjs';

async function probeVideo(ffmpeg: string, file: string) {
    // ffmpeg-static ships no ffprobe: read the header ffmpeg prints (it exits 1 without an output)
    const { err } = await exec(ffmpeg, ['-hide_banner', '-i', file]);
    const d = err.match(/Duration: (\d+):(\d+):([\d.]+)/);
    const v = err.match(/Video: .*?, (\d{2,5})x(\d{2,5})/);
    const fps = err.match(/([\d.]+) fps/);
    if (!d) throw new Error(`cannot read ${file}`);
    return { dur: +d[1] * 3600 + +d[2] * 60 + +d[3], w: v ? +v[1] : 1920, h: v ? +v[2] : 1080, fps: fps ? +fps[1] : null };
}

export async function sheet(args: CliArgs) {
    const cfg = loadConfig(args);
    const { chromium, ffmpeg } = deps(cfg.dir);
    const file = path.resolve(String(args._[0] ?? ''));
    if (!fs.existsSync(file)) throw new Error('usage: vk sheet video.mp4 [--n 12 | --every 10 | --times a,b]');
    const t0 = Date.now();
    const v = await probeVideo(ffmpeg, file);
    const posInt = (x: unknown, what: string) => {
        const n = Number(x);
        if (!Number.isInteger(n) || n < 1) throw new Error(`${what} must be a whole number ≥ 1 (got ${x})`);
        return n;
    };
    let times = [];
    if (args.times) times = parseTimes(args.times, '--times');
    else if (args.every) {
        const e = Number(args.every);
        if (!(e > 0)) throw new Error(`--every must be > 0 seconds (got ${args.every})`);
        for (let t = 0; t < v.dur && times.length < 500; t += e) times.push(t);
    } else {
        const n = posInt(args.n ?? 12, '--n');
        times = Array.from({ length: n }, (_, i) => ((i + 0.5) * v.dur) / n);
    }
    const per = args.per !== undefined ? posInt(args.per, '--per') : null;
    const lay = layoutFor(v.w, v.h);
    const tw = lay.tile * 2; // decode at 2× tile width so the sheet stays sharp
    const frames = await pool(times, 6, async (t: number) => {
        const ss = String(Math.max(0, Math.min(t, v.dur - 0.05)));
        const { out } = await run(ffmpeg, ['-loglevel', 'error', ...(process.platform === 'darwin' ? ['-hwaccel', 'videotoolbox'] : []), '-ss', ss, '-i', file, '-frames:v', '1', '-vf', `scale=${tw}:-2`, '-q:v', '3', '-f', 'image2pipe', '-c:v', 'mjpeg', '-']);
        return { buf: out, label: tc(t) };
    });
    const { dir, name } = path.parse(file);
    const outFile = path.resolve(String(args.out ?? path.join(dir, `${name}-sheet.jpg`)));
    if (outFile === file) throw new Error('--out would overwrite the video');
    const browser = await launch(chromium);
    try {
        const files = await writeSheets(browser, frames, { file: outFile, ...lay, perSheet: per ?? lay.cols * (lay.cols === 6 ? 2 : 4), title: path.basename(file) });
        console.log(`sheet: ${frames.length} frames of ${path.basename(file)} (${fmtS(v.dur)}) in ${fmtS((Date.now() - t0) / 1000)} → ${files.map((f) => shown(f)).join(', ')}`);
    } finally {
        await browser.close();
    }
}

async function loudnessOf(ffmpeg: string, file: string) {
    const { err } = await run(ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-']);
    const tail = err.slice(err.lastIndexOf('Summary:'));
    const num = (re: RegExp) => {
        const m = tail.match(re);
        return m ? Number(m[1]) : NaN;
    };
    return { I: num(/I:\s+(-?[\d.]+) LUFS/), LRA: num(/LRA:\s+([\d.]+) LU/), TP: num(/True peak:\s+Peak:\s+(-?[\d.]+|-inf) dBFS/) };
}

export async function measure(args: CliArgs) {
    const { ffmpeg } = deps(loadConfig(args).dir);
    const file = path.resolve(String(args._[0] ?? ''));
    const m = await loudnessOf(ffmpeg, file);
    console.log(`${path.basename(file)}: ${m.I} LUFS integrated · LRA ${m.LRA} LU · true peak ${m.TP} dBTP`);
}

export async function loudness(args: CliArgs) {
    const { ffmpeg } = deps(loadConfig(args).dir);
    const src = path.resolve(String(args._[0] ?? ''));
    const out = path.resolve(String(args.out ?? src.replace(/(\.\w+)$/, '-norm$1')));
    const target = Number(args.target ?? -16);
    const tp = Number(args.tp ?? -1.5);
    const m = await loudnessOf(ffmpeg, src);
    // one linear gain (keeps the dynamic arc; loudnorm rides the gain when peaks are high), then a brickwall
    const gain = +(target - m.I).toFixed(2);
    // sample-peak limiter 0.7 dB under the true-peak ceiling (alimiter takes 0.0625–1); latency=1 removes its
    // lookahead delay so the sound stays on the picture
    const limit = Math.min(1, Math.max(0.0625, Math.pow(10, (tp - 0.7) / 20))).toFixed(4);
    if (out === src) throw new Error('--out must differ from the input');
    await run(ffmpeg, ['-y', '-loglevel', 'error', '-i', src, '-af', `volume=${gain}dB,alimiter=limit=${limit}:attack=4:release=60:level=disabled:latency=1`, '-ar', '48000', out]);
    const n = await loudnessOf(ffmpeg, out);
    console.log(`loudness: ${m.I} → ${n.I} LUFS (gain ${gain} dB) · LRA ${n.LRA} LU · true peak ${n.TP} dBTP → ${shown(out)}`);
}

export async function mux(args: CliArgs) {
    const { ffmpeg } = deps(loadConfig(args).dir);
    const [video, audio] = args._.map((p: string) => path.resolve(String(p)));
    if (!video || !audio) throw new Error('usage: vk mux video.mp4 audio.wav --out final.mp4');
    const out = path.resolve(String(args.out ?? video.replace(/\.mp4$/, '-mux.mp4')));
    const partial = out.replace(/\.mp4$/, '.partial.mp4');
    await run(ffmpeg, ['-y', '-loglevel', 'error', '-i', video, '-i', audio, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', audioCodec(ffmpeg), '-b:a', String(args.bitrate ?? '256k'), '-ar', '48000', '-shortest', '-movflags', '+faststart', partial]);
    fs.renameSync(partial, out);
    console.log(`mux → ${shown(out)} (${fmtMB(fs.statSync(out).size)})`);
}
