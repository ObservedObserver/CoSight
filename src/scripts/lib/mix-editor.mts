import type { ProjectConfig, MixProfile, Gains } from '../../types/project.js';
import { msg } from './i18n.mjs';
// A cut's saved track gains resolve to the same immutable audio file for review and muxing.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { sha, deps, writeJsonAtomic } from './core.mjs';

const exec = promisify(execFile);
type Levels = Pick<Gains, 'voiceDb' | 'musicDb'>;
const neutral = { voiceDb: 0, musicDb: 0, revision: 0 };
const builds = new Map<string, Promise<void>>();

function sortedQuery(query: Record<string, string>) {
    return Object.entries(query || {}).sort(([a], [b]) => a.localeCompare(b));
}

function projectUrl(root: string, file: string) {
    const relative = path.relative(root, file);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        throw new Error(msg('mix.paths'));
    }
    return '/' + relative.split(path.sep).map(encodeURIComponent).join('/');
}

export function mixProfiles(cfg: ProjectConfig) {
    // cfg.query and cfg.speed may include CLI overrides, so use the cut's declared defaults.
    const defaults: Pick<ProjectConfig, "query" | "speed"> = cfg.configFile ? JSON.parse(fs.readFileSync(cfg.configFile, 'utf8')) : cfg;
    return (cfg.review?.profiles || []).filter(p => p.mixEditor).map(p => {
        const query = { ...defaults.query, ...p.query };
        // An empty profile parameter means its default value (e.g. an absent speaker override).
        for (const key of Object.keys(query)) if (query[key] === '') delete query[key];
        const speed = Number(p.mixEditor!.speed ?? defaults.speed ?? 1);
        const id = sha([sortedQuery(query), p.audio, speed]);
        const editor = p.mixEditor!;
        return {
            id, query, speed, root: cfg.dir,
            original: path.resolve(cfg.dir, p.audio),
            voice: path.resolve(cfg.dir, editor.voice),
            music: path.resolve(cfg.dir, editor.music),
            adapter: editor.adapter ? path.resolve(cfg.dir, editor.adapter) : null,
        };
    });
}

export function matchingMix(cfg: ProjectConfig, audioPath: string | null) {
    if (!audioPath) return null;
    const query = Object.fromEntries(sortedQuery(cfg.query).filter(([, value]) => value !== ''));
    return mixProfiles(cfg).find(p => p.original === audioPath && p.speed === Number(cfg.speed ?? 1) &&
        JSON.stringify(sortedQuery(p.query)) === JSON.stringify(sortedQuery(query))) || null;
}

export function editorManifest(profile: MixProfile) {
    const { id, root, voice, music, original } = profile;
    return { id, query: profile.query, speed: profile.speed, originalUrl: projectUrl(root, original), voiceUrl: projectUrl(root, voice), musicUrl: projectUrl(root, music) };
}

function settingsFile(profile: MixProfile) {
    return path.join(profile.root, '.video-kit', 'mix-edits', profile.id + '.json');
}

function validateGains({ voiceDb, musicDb }: Levels) {
    for (const db of [voiceDb, musicDb]) {
        if (!Number.isInteger(db) || db < -24 || db > 0) throw new Error(msg('mix.gain'));
    }
}

function readSettings(profile: MixProfile): Gains {
    const file = settingsFile(profile);
    if (!fs.existsSync(file)) return { ...neutral };
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    validateGains(value);
    if (!Number.isSafeInteger(value.revision) || value.revision < 0) throw new Error(msg('mix.revision'));
    return value;
}

function checkRevision(current: Gains, requested: number) {
    if (requested !== current.revision) {
        throw Object.assign(new Error(msg('mix.stale')), { status: 409 });
    }
}

async function build(profile: MixProfile, gains: Levels, file: string) {
    const output = path.join(path.dirname(file), randomUUID() + '.partial.wav');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const { original, voice, music, adapter } = profile;
    try {
        if (adapter) {
            const url = pathToFileURL(adapter);
            url.searchParams.set('mtime', String(fs.statSync(adapter).mtimeMs));
            const { writeMix } = await import(/* @vite-ignore */ url.href);
            await writeMix({ original, voice, music, voiceDb: gains.voiceDb, musicDb: gains.musicDb, output });
        } else {
            const filter = '[0:a]volume=' + gains.voiceDb + 'dB[v];[1:a]volume=' + gains.musicDb +
                'dB[m];[v][m]amix=inputs=2:normalize=0';
            await exec(deps(profile.root).ffmpeg, ['-v', 'error', '-nostdin', '-i', voice, '-i', music,
                '-filter_complex', filter, '-c:a', 'pcm_s24le', output]);
        }
        fs.renameSync(output, file);
    } finally {
        fs.rmSync(output, { force: true });
    }
}

function pruneOldMixes(dir: string, keep: string) {
    // Retain several recent A/B comparisons and avoid accumulating hundreds of full-length WAVs.
    const entries = fs.readdirSync(dir).filter(name => /^[a-f0-9]{16}_\d+_\d+\.wav$/.test(name))
        .map(name => path.join(dir, name)).filter(file => file !== keep)
        .map(file => ({ file, time: fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
        .sort((a, b) => b.time - a.time);
    for (const entry of entries.slice(4)) fs.rmSync(entry.file, { force: true });
}

function cacheFile(profile: MixProfile, gains: Levels) {
    const sources = [profile.original, profile.voice, profile.music, profile.adapter].filter(x => x != null);
    const fingerprint = sources.map(file => {
        const { size, mtimeMs } = fs.statSync(file);
        return [file, size, mtimeMs];
    });
    const key = sha(['mix-v1', fingerprint, gains.voiceDb, gains.musicDb]);
    const dir = path.join(profile.root, '.video-kit', 'mix-audio', profile.id);
    return path.join(dir, key + '_' + (-gains.voiceDb) + '_' + (-gains.musicDb) + '.wav');
}

async function materialize(profile: MixProfile, gains: Levels) {
    if (gains.voiceDb === 0 && gains.musicDb === 0) return profile.original;
    const file = cacheFile(profile, gains);
    if (!fs.existsSync(file)) {
        if (!builds.has(file)) builds.set(file, build(profile, gains, file).finally(() => builds.delete(file)));
        await builds.get(file);
        pruneOldMixes(path.dirname(file), file);
    }
    return file;
}

// A review tab may have an old comparison open after its cache entry was evicted.
export async function restoreComparison(cfg: ProjectConfig, urlPath: string) {
    const match = /^\/([a-f0-9]{16})\/([a-f0-9]{16})_(\d{1,2})_(\d{1,2})\.wav$/.exec(urlPath);
    if (!match) return false;
    const profile = mixProfiles(cfg).find(candidate => candidate.id === match[1]);
    if (!profile) return false;
    const gains = { voiceDb: -Number(match[3]), musicDb: -Number(match[4]) };
    validateGains(gains);
    if (path.basename(cacheFile(profile, gains)) !== path.basename(urlPath)) return false;
    await materialize(profile, gains);
    return true;
}

// Snapshot the saved settings when this render starts. Build/recover the file at mux time
// so other A/B comparisons during a long picture render cannot evict its audio.
export function captureRenderAudio(cfg: ProjectConfig, original: string | null) {
    const profile = matchingMix(cfg, original);
    if (!profile) return () => original;
    const settings = readSettings(profile);
    return () => materialize(profile, settings);
}

export async function mixResponse(profile: MixProfile, request?: Gains, save?: boolean) {
    let current = readSettings(profile);
    const gains = request || current;
    if (request) {
        validateGains(gains);
        checkRevision(current, request.revision);
    }
    const file = await materialize(profile, gains);
    if (save && request) {
        // Recheck after async audio creation. No event loop yield between comparison and atomic write.
        current = readSettings(profile);
        checkRevision(current, request.revision);
        if (current.voiceDb !== gains.voiceDb || current.musicDb !== gains.musicDb) {
            current = { voiceDb: gains.voiceDb, musicDb: gains.musicDb, revision: current.revision + 1 };
            const target = settingsFile(profile);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            writeJsonAtomic(target, current);
        }
    }
    return { voiceDb: gains.voiceDb, musicDb: gains.musicDb, revision: current.revision, url: projectUrl(profile.root, file) };
}
