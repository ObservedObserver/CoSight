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
import { msg } from './lib/i18n.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, readJson, writeJsonAtomic } from './lib/core.mjs';

const HOURS = 12;
const file = (cfg) => path.join(cfg.dir, '.video-kit', 'stage.json');
const hm = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

export function readStage(cfg) {
    const s = readJson(file(cfg));
    if (s?.stage === 'export' && typeof s.at === 'string') {
        const until = new Date(Date.parse(s.at) + HOURS * 3600e3);
        if (Date.now() < until.getTime()) return { stage: 'export', by: s.by, at: new Date(s.at), until };
        return { stage: 'draft', lapsed: s };
    }
    return { stage: 'draft' };
}

/** Throws, with what to do instead, unless the user has asked for the export. */
export function requireExport(cfg) {
    const s = readStage(cfg);
    if (s.stage === 'export') return;
    throw new Error(
        msg('stage.refused', s.lapsed ? msg('stage.expired', hm(new Date(s.lapsed.at))) : '') +
            msg('stage.watch') +
            msg('stage.proxy') +
            msg('stage.check') +
            msg('stage.approve')
    );
}

export default async function stage(args) {
    const cfg = loadConfig(args);
    const want = args._[0];
    if (want === 'export') {
        const by = typeof args.by === 'string' ? args.by.trim() : '';
        if (!by) throw new Error(msg('stage.words'));
        fs.mkdirSync(path.dirname(file(cfg)), { recursive: true });
        writeJsonAtomic(file(cfg), { stage: 'export', by, at: new Date().toISOString() });
    } else if (want === 'draft') {
        fs.mkdirSync(path.dirname(file(cfg)), { recursive: true });
        writeJsonAtomic(file(cfg), { stage: 'draft', at: new Date().toISOString() });
    } else if (want !== undefined) throw new Error(msg('stage.usage'));
    const s = readStage(cfg);
    console.log(s.stage === 'export' ? msg('stage.export', hm(s.at), s.by, hm(s.until)) : msg('stage.draft', s.lapsed ? msg('stage.lapsed') : ''));
}
