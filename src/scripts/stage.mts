import type { CliArgs, ProjectConfig } from '../types/project.js';
/**
 * vk stage                                   which stage the project is in
 * vk stage export --by "<the user's words>"  the user asked for the finished file: final renders are allowed
 * vk stage draft                             back to drafting (a new round of changes)
 *
 * A project is in the draft stage unless the user has asked for the export. While drafting, the film is shown on
 * the review page (vk review), given to AI reviewers as a proxy (vk proxy) and checked with vk check, and
 * `vk render --profile final` refuses to run: a full final render takes minutes and nobody has approved the cut
 * yet. The export approval lapses after 12 hours, so the next round of work starts as a draft again.
 * The stage lives in <project>/.video-kit/stage.json (not part of the render cache's source hash).
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, readJson, writeJsonAtomic } from './lib/core.mjs';

const HOURS = 12;
const file = (cfg: ProjectConfig) => path.join(cfg.dir, '.video-kit', 'stage.json');
const hm = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

export function readStage(cfg: ProjectConfig) {
    const s = readJson<{ stage: 'draft' | 'export'; at: string; by?: string }>(file(cfg));
    if (s?.stage === 'export' && typeof s.at === 'string') {
        const until = new Date(Date.parse(s.at) + HOURS * 3600e3);
        if (Date.now() < until.getTime()) return { stage: 'export' as const, by: s.by, at: new Date(s.at), until };
        return { stage: 'draft' as const, lapsed: s };
    }
    return { stage: 'draft' as const };
}

/** Throws, with what to do instead, unless the user has asked for the export. */
export function requireExport(cfg: ProjectConfig) {
    const s = readStage(cfg);
    if (s.stage === 'export') return;
    throw new Error(
        `this project is in the draft stage${s.lapsed ? ` (the export approval of ${hm(new Date(s.lapsed.at))} has lapsed)` : ''}, and a final render is the export step.\n` +
            '  for the user to watch:  vk review --audio <mix>   the live page with sound, nothing to render\n' +
            '  for an AI reviewer:     vk proxy --audio <mix>    a small 15 fps MP4, re-rendering only what changed\n' +
            '  to check it yourself:   vk check                  page errors and blank stretches, no MP4\n' +
            'When the user has asked for the finished file:  vk stage export --by "<their words>"  and render again.'
    );
}

export default async function stage(args: CliArgs) {
    const cfg = loadConfig(args);
    const want = args._[0];
    if (want === 'export') {
        const by = typeof args.by === 'string' ? args.by.trim() : '';
        if (!by) throw new Error('say what the user asked for: vk stage export --by "<their words>"');
        fs.mkdirSync(path.dirname(file(cfg)), { recursive: true });
        writeJsonAtomic(file(cfg), { stage: 'export', by, at: new Date().toISOString() });
    } else if (want === 'draft') {
        fs.mkdirSync(path.dirname(file(cfg)), { recursive: true });
        writeJsonAtomic(file(cfg), { stage: 'draft', at: new Date().toISOString() });
    } else if (want !== undefined) throw new Error('usage: vk stage [export --by "<the user\'s words>" | draft]');
    const s = readStage(cfg);
    console.log(s.stage === 'export' ? `stage: export (asked ${hm(s.at)}: "${s.by}"; final renders allowed until ${hm(s.until)})` : `stage: draft (review page, proxy and check; no final render)${s.lapsed ? ' · the last export approval has lapsed' : ''}`);
}
