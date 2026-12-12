import type { ReviewRound } from '../../types/review.js';
import type { ProjectConfig } from '../../types/project.js';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { sha, writeJsonAtomic } from './core.mjs';
import { matchingMix } from './mix-editor.mjs';

function roundFile(root: string, page: string) {
    return path.join(root, '.video-kit', 'review-rounds', sha(page) + '.json');
}
export function rounds(root: string, page: string): ReviewRound[] {
    const file = roundFile(root, page);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).rounds : [];
}
export function startRound(root: string, page: string, fingerprint: string | null, force = false) {
    const history = rounds(root, page);
    const last = history.at(-1);
    if (last && !force && last.fingerprint === fingerprint) return last.id;
    const id = (last?.id || 0) + 1;
    history.push({ id, at: new Date().toISOString(), fingerprint: fingerprint ?? last?.fingerprint ?? null });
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
