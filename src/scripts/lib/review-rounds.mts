import type { CheckpointRef } from '../../types/comparison.js';
import type { ReviewMedia, ReviewRound, ReviewData } from '../../types/review.js';
import type { ProjectConfig } from '../../types/project.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { reviewDataName } from './review-data.mjs';
import { loadConfig, readJson, sha, writeJsonAtomic } from './core.mjs';
import { matchingMix } from './mix-editor.mjs';

function roundFile(root: string, page: string) {
    return path.join(root, '.video-kit', 'review-rounds', sha(page) + '.json');
}
export function rounds(root: string, page: string): ReviewRound[] {
    const file = roundFile(root, page);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).rounds : [];
}
export function startRound(root: string, page: string, fingerprint: string | null, force = false, media?: ReviewMedia, cleared = false) {
    const history = rounds(root, page);
    const last = history.at(-1);
    const reuse = last && !force && last.fingerprint === fingerprint;
    const id = reuse ? last.id : (last?.id || 0) + 1;
    // Reopening an unchanged legacy round fills in its binding without changing the note IDs or date.
    if (reuse) {
        if (!media) return id;
        last.media = media;
    } else {
        media ??= fingerprint === null ? last?.media : undefined;
        history.push({ id, at: new Date().toISOString(), fingerprint: fingerprint ?? last?.fingerprint ?? null, ...(media && { media }), ...(cleared && { cleared }) });
    }
    const file = roundFile(root, page);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJsonAtomic(file, { page, rounds: history });
    return id;
}
export function reviewFingerprint(cfg: ProjectConfig, audio: string | null) {
    const hash = createHash('sha256');
    function visit(file: string) {
        if (!fs.existsSync(file)) return;
        const stat = fs.lstatSync(file);
        hash.update(JSON.stringify(path.relative(cfg.dir, file)));
        if (stat.isDirectory()) {
            for (const entry of fs.readdirSync(file).sort()) visit(path.join(file, entry));
        } else if (stat.isFile() && stat.size <= 1024 * 1024) hash.update(fs.readFileSync(file));
        else hash.update(JSON.stringify([stat.size, stat.mtimeMs]));
    }
    for (const entry of new Set(['src', 'public', 'index.html', ...(cfg.watch || [])])) visit(path.resolve(cfg.dir, entry));
    if (audio) visit(audio);
    const mix = matchingMix(cfg, audio);
    if (mix) {
        const file = path.join(cfg.dir, '.video-kit', 'mix-edits', mix.id + '.json');
        const gains = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
        hash.update(JSON.stringify([gains.voiceDb || 0, gains.musicDb || 0]));
    }
    return hash.update(JSON.stringify([cfg.speed, cfg.fps, cfg.size])).digest('hex');
}

export function reviewAudioUrl(root: string, audio: string) {
    const rel = path.relative(root, audio);
    const enc = (p: string) => p.split(path.sep).map(encodeURIComponent).join('/');
    return rel.startsWith('..') ? `/@fs${enc(audio)}` : `/${enc(rel)}`;
}

// Old round records have a fingerprint but no URL parameters. A checkpoint names the original
// mix. Without one we can only recover the live cut, and only if it still has that fingerprint.
export function legacyReviewMedia(root: string, page: string, row: ReviewRound, next?: ReviewRound, ref?: CheckpointRef): ReviewMedia | undefined {
    const cfg = loadConfig({ project: root, query: page });
    const dir = '.video-kit/review-data/';
    // Old detail files were overwritten when a mix name was reused. Reject later generations.
    const matches = (data: ReviewData | null, audio: string | null) => data?.version === 1 &&
        data.audio === (audio ? path.relative(root, audio) : null) && (!next || data.generatedAt < next.at);
    if (ref) {
        const audio = ref.audio ? path.resolve(root, ref.audio.src) : null;
        const details = dir + reviewDataName(cfg, audio);
        const data = readJson<ReviewData>(path.join(root, details));
        return { audio: audio && reviewAudioUrl(root, audio), details: matches(data, audio) ? details : null };
    }
    if (!row.fingerprint || !fs.existsSync(path.join(root, dir))) return;
    for (const name of fs.readdirSync(path.join(root, dir))) {
        if (!/^vk-review-data-[a-f0-9]{16}\.json$/.test(name)) continue;
        const data = readJson<ReviewData>(path.join(root, dir, name));
        const audio = data?.audio ? path.resolve(root, data.audio) : null;
        if (name !== reviewDataName(cfg, audio) || !matches(data, audio) || (audio && !fs.existsSync(audio))) continue;
        if (reviewFingerprint(cfg, audio) === row.fingerprint) return { audio: audio && reviewAudioUrl(root, audio), details: dir + name };
    }
}
