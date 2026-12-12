import type { Wave } from '../../types/review.js';
import type { ProjectConfig } from '../../types/project.js';
import { msg } from './i18n.mjs';
/**
 * The voice and music stems behind a mix, found by the projects' naming convention, with display waveforms.
 * The review timeline draws them under the voice lines and as the music lane, with no per-project configuration.
 *
 *   out/mix-<tag>[-<variant>].wav      the mix the review link plays              (film clock: sped-up cuts included)
 *   out/<tag>/vo.wav                   the assembled voice                         (page clock: speed 1)
 *   out/music/<name>-<tag>.flac|wav    the music bed(s) of that version            (page clock)
 *
 * <variant> picks between several beds (mix-v7-alternate.wav → alternate-bed-v7.flac); otherwise the bed whose name starts with
 * "review.musicPrefer" (video-kit.json or the workspace defaults), else the newest.
 * A project with explicit `review.profiles` in video-kit.json keeps using those (review-data.mjs).
 */
import fs from 'node:fs';
import path from 'node:path';
import { deps } from './core.mjs';
import { waveform } from './review-data.mjs';

const AUDIO = /\.(flac|wav|mp3|m4a|aac|ogg)$/i;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** { tag, variant[], voice, music, musicChoices[], voTag } with absolute paths (null when not found). */
export function discoverStems(cfg: ProjectConfig, audioPath: string | null) {
    const found: { tag: string | null; voTag: string | null; variant: string[]; voice: string | null; music: string | null; musicChoices: string[] } = { tag: null, variant: [], voice: null, music: null, musicChoices: [], voTag: null };
    try {
        const source = fs.readFileSync(path.join(cfg.dir, cfg.layout?.voice || 'src/vo.ts'), 'utf8');
        found.voTag = /['"]\.\/vo_([\w.-]+)\.json['"]/.exec(source)?.[1] || null;
    } catch {}
    if (!audioPath) return found;
    const outDir = path.dirname(audioPath);
    const name = /^mix[-_](.+)$/i.exec(path.basename(audioPath, path.extname(audioPath)))?.[1];   // mix.wav and mixture.wav carry no version
    if (!name) return found;
    // The tag is the longest leading part of the name that has its own folder in out/ (mix-v7-alternate → v7).
    const parts = name.split('-');
    let used = 0;
    for (let n = parts.length; n >= 1; n--) {
        const dir = path.join(outDir, parts.slice(0, n).join('-'));
        if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) { used = n; break; }
    }
    found.tag = parts.slice(0, used || 1).join('-');
    found.variant = parts.slice(used || 1);
    const voice = path.join(outDir, found.tag, 'vo.wav');
    if (fs.existsSync(voice)) found.voice = voice;
    // out/music beside the mix by default; "layout.music" names another folder, relative to the project
    const musicDir = cfg.layout?.music && cfg.layout.music !== 'out/music' ? path.resolve(cfg.dir, cfg.layout.music) : path.join(outDir, 'music');
    if (fs.existsSync(musicDir)) {
        const prefer = String(cfg.review?.musicPrefer || '').toLowerCase();   // which bed to show when the mix's name does not say
        const ofTag = new RegExp('(^|[-_])' + escape(found.tag) + '$', 'i');
        const beds = fs.readdirSync(musicDir).filter(f => AUDIO.test(f) && ofTag.test(f.replace(AUDIO, '')))
            .map(f => ({ f, mtime: fs.statSync(path.join(musicDir, f)).mtimeMs })).sort((a, b) => b.mtime - a.mtime).map(x => x.f);
        found.musicChoices = beds.map(f => path.join(musicDir, f));
        const pick = beds.find(f => found.variant.some(v => f.toLowerCase().startsWith(v.toLowerCase() + '-')))
            || (prefer && beds.find(f => f.toLowerCase().startsWith(prefer))) || beds[0];
        if (pick) found.music = path.join(musicDir, pick);
    }
    return found;
}

/** What the review page asks for: waveforms of the stems behind `audioPath` (or of the mix when there is no voice stem). */
export async function stemsResponse(cfg: ProjectConfig, audioPath: string | null) {
    const found = discoverStems(cfg, audioPath);
    type Stem = { file: string; wave: Wave; choices?: string[] };
    const reply: { schema: number; tag: string | null; voTag: string | null; voice: Stem | null; music: Stem | null; mix: Stem | null; warnings: string[] } = { schema: 1, tag: found.tag, voTag: found.voTag, voice: null, music: null, mix: null, warnings: [] };
    if (!audioPath) return reply;
    const cache = path.join(cfg.dir, '.video-kit', 'review-waveforms');
    const ffmpeg = deps(cfg.dir).ffmpeg;
    const rel = (file: string) => path.relative(cfg.dir, file).split(path.sep).join('/');
    const wave = async (file: string, what: string) => {
        try { return { file: rel(file), wave: await waveform(file, ffmpeg, cache) }; }
        catch { reply.warnings.push(what + msg('stems.wave') + rel(file)); return null; }
    };
    if (found.voice) reply.voice = await wave(found.voice, msg('track.vocals'));
    if (found.music) {
        reply.music = await wave(found.music, msg('track.music'));
        if (reply.music && found.musicChoices.length > 1 && !found.variant.length) reply.music.choices = found.musicChoices.map(rel);
    }
    // No separate voice: the mix itself still shows where the speech is.
    if (!reply.voice && fs.existsSync(audioPath)) reply.mix = await wave(audioPath, msg('track.mix'));
    // The picture follows src/vo_<voTag>.json; a link that plays another version's mix will not line up.
    const sameVersion = (a: string, b: string) => a === b || a.startsWith(b + '-') || b.startsWith(a + '-');   // v3 and v3-103, but not v2 and v20
    if (found.tag && found.voTag && !sameVersion(found.tag, found.voTag)) {
        reply.warnings.push(msg('stems.mismatch', found.voTag, found.tag));
    }
    return reply;
}
