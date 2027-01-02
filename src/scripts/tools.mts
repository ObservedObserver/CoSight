import { errorMessage } from './lib/errors.mjs';
import type { TimeChange, Resolution, ReviewNote, Take } from '../types/review.js';
import type { CliArgs, ProjectConfig } from '../types/project.js';
import { sameAnchor, sourceFpsFor } from '../templates/vk-timeline.mjs';
import { UI_FILES } from './lib/i18n.mjs';
/**
 * vk review [--audio out/mix.wav] [--t 12]   write vk-review.html into the project and print its URL
 * vk notes [--clear]                         the notes of this round, and what the round before left unanswered (--clear archives this round)
 * vk takes [--all] [--decide id --as merged|rejected|pending --note "…"] [--place id,… --out f.wav] [--purge]
 *                                            the voice takes the user recorded on the review page
 * vk bench [--t 30] [--frames 40] [--save]   time 1, 3 and 5 pages, recommend (and save) a worker count
 */
import fs from 'node:fs';
import { hasPluginConfigured, projectId, PROJECT_HEADER, verifyProject } from './lib/project-id.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture, deps, launch, loadConfig, openPage, otherRenders, parseTime, probeClock, readJson, resolveAudioInput, shown, step, tc } from './lib/core.mjs';
import { applyNotes, reviewerFile, readNotes, withReviewLock } from './lib/review-notes.mjs';
import { buildReviewData } from './lib/review-data.mjs';
import { readTakes, readAllTakes, decideTake, purgeDiscarded, takeFile, takesDir } from './lib/voice-takes.mjs';

import { reviewAudioUrl, rounds, startRound, reviewFingerprint } from './lib/review-rounds.mjs';
import { STATUSES, resolveNote, unansweredBefore, withAnswers } from './lib/review-status.mjs';
import { readThumbs, startThumbs } from './lib/review-thumbs.mjs';
import { checkpointOf, createCheckpoint } from './lib/trees.mjs';
import { pruneVersionCaches, startDiff } from './lib/diff-job.mjs';
import { tellAgent } from './lib/updates.mjs';

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function copyReviewTemplates(dir: string) {
    for (const file of UI_FILES) fs.copyFileSync(path.join(KIT, 'templates', file), path.join(dir, file));
}

export async function review(args: CliArgs) {
    const cfg = loadConfig(args);
    try { await openReview(cfg, args); }
    finally { if (!args['refresh-ui']) tellAgent(cfg.dir); }
}

async function openReview(cfg: ProjectConfig, args: CliArgs) {
    if (args['refresh-ui']) {
        copyReviewTemplates(cfg.dir);
        return console.log('Review interface updated: ' + shown(path.join(cfg.dir, 'vk-review.html')));
    }
    const base = new URL(cfg.url);
    const get = async (p: string, method = 'GET') => {
        try {
            return await fetch(base.origin + p, { method, redirect: 'manual', signal: AbortSignal.timeout(3000) });
        } catch {
            return null;
        }
    };
    // Prefer the Vite plugin's hosted /__vk/review endpoint so templates stay live without copying files into the project root.
    const hosted = await get('/__vk/review', 'HEAD');
    if (hosted) verifyProject(cfg, hosted.headers.get(PROJECT_HEADER), hasPluginConfigured(cfg.dir) || hosted.headers.has('x-vk-review'));
    const page = new URLSearchParams(cfg.query).toString();
    const q = new URLSearchParams({ page });
    if (hosted?.headers.has(PROJECT_HEADER) || hasPluginConfigured(cfg.dir)) q.set('vkProject', projectId(cfg.dir));
    const pagePath = base.pathname.replace(/\/?$/, '/');
    if (pagePath !== '/') q.set('path', pagePath);
    if (cfg.size) q.set('size', cfg.size.join('x'));
    if (cfg.fps) {
        q.set('fps', String(sourceFpsFor(cfg.fps, cfg.speed)));
        q.set('outfps', String(cfg.fps));
    } else if (cfg.speed && cfg.speed !== 1) {
        // The review URL can be generated before the server is up. Read the native rate in the player.
        q.set('speed', String(cfg.speed));
    }
    let audioPath = null;
    if (args.audio) {
        const abs = resolveAudioInput(cfg, args.audio)!;
        audioPath = abs;
        const rel = path.relative(cfg.dir, abs);
        if (rel.startsWith('..')) console.error(`warning: ${abs} is outside the project; the dev server may refuse to serve it (the review page will show an audio error and pause)`);
        q.set('audio', reviewAudioUrl(cfg.dir, abs));
    }
    q.set('details', await buildReviewData(cfg, audioPath, { script: args.script ? String(args.script) : undefined }));
    const fingerprint = reviewFingerprint(cfg, audioPath);
    const media = { audio: q.get('audio'), details: q.get('details'),
        clock: { fps: q.get('fps'), outfps: q.get('outfps'), speed: q.get('speed'), size: q.get('size'), path: q.get('path') } };
    const before = rounds(cfg.dir, page).at(-1)?.id ?? 0;
    const roundId = await withReviewLock(cfg.dir, () => startRound(cfg.dir, page, fingerprint, !!args['new-round'], media));
    // The user may have written or edited a note while the agent was working on the others.
    const left = roundId > before && !args.blind ? unansweredBefore(cfg.dir, page).length : 0;
    if (left) console.error(`note: ${left} note${left === 1 ? '' : 's'} from R${roundId - 1} ${left === 1 ? 'is' : 'are'} unanswered. vk notes lists ${left === 1 ? 'it' : 'them'}.`);
    q.set('round', String(roundId));
    // Freeze what this round is reviewing, so the next round can be compared with it (vk diff, the page's compare view).
    let frozen = false;
    if (cfg.checkpoints !== false) {
        try {
            frozen = !!checkpointOf(cfg.dir, page, roundId);
            if (!frozen) {
                createCheckpoint(cfg.dir, { page, round: roundId, audio: audioPath });
                frozen = true;
                pruneVersionCaches(cfg);
            }
        } catch (e) {
            console.error(frozen ? 'note: could not clean up the caches of older rounds: ' + errorMessage(e) : `note: no checkpoint for this round (${errorMessage(e)}). The next round cannot compare against it.`);
        }
    }
    if (args.blind) q.set('view', 'film');
    if (args.t !== undefined) q.set('t', String(parseTime(args.t, '--t')));
    if (hosted?.headers.get('x-vk-review') === '1') {
        console.log(`${base.origin}/__vk/review?${q}`);
        // The filmstrip in the shot lane: refresh it in the background when the film changed since it was captured.
        if (!args['no-thumbs'] && cfg.thumbs !== false && !args.blind) {
            try { const have = readThumbs(cfg); if (!have || have.stale) startThumbs(cfg, { kit: KIT }); } catch {}
        }
        // What changed since the round before: worked out in the background, the page shows it when it is ready.
        if (frozen && cfg.diff !== false && !args['no-diff'] && !args.blind && roundId > 1) {
            try { startDiff(cfg, page, roundId, { kit: KIT }); } catch {}
        }
        return;
    }
    if (!hosted) {
        const useHosted = hasPluginConfigured(cfg.dir);
        if (!useHosted) copyReviewTemplates(cfg.dir);
        console.log(`${base.origin}${useHosted ? '/__vk/review' : '/vk-review.html'}?${q}`);
        const name = launchName(cfg.dir, base.port);
        console.log(`note: nothing answers at ${base.origin}: start the dev server first (vk dev --detach${name ? `, or the editor's preview "${name}"` : ''}), and keep it running while the user reviews`);
        return;
    }
    // Server answered, but without the hosted UI header (either an older plugin before restart, or no plugin at all).
    copyReviewTemplates(cfg.dir);
    console.log(`${base.origin}/vk-review.html?${q}`);
    if (!args.blind) {
        const r = await get('/__vk/notes');
        if (!r || !/json/.test(r.headers.get('content-type') || '')) console.log('note: notes written on the page stay in the browser here; add the kit\'s Vite plugin to the project to read them with `vk notes` (README.md, Use an existing project)');
    }
}

/** The launch.json entry (found upwards from the project) whose port is the dev server's. */
function launchName(dir: string, port: string) {
    for (let d = dir; ; d = path.dirname(d)) {
        const j = readJson<{ configurations?: { port: number; name: string }[] }>(path.join(d, '.claude', 'launch.json'));
        const hit = j?.configurations?.find(c => String(c.port) === String(port));
        if (hit) return hit.name;
        if (path.dirname(d) === d) return null;
    }
}

export async function notes(args: CliArgs) {
    const cfg = loadConfig(args);
    if (args.import) {
        if (args.clear) throw new Error('Cannot use --import with --clear');
        const batch = JSON.parse(fs.readFileSync(String(args.import), 'utf8'));
        if (typeof batch.role !== 'string' || !batch.role.trim()) throw new Error('Agent notes require a role');
        const result = await withReviewLock(cfg.dir, () => applyNotes(cfg.dir, { ...batch, action: 'append' }));
        return console.log('R' + batch.round + ' · ' + batch.role + ' · Added ' + result.changed + ' · ' + shown(reviewerFile(cfg.dir, batch.page, batch.round, batch.role.trim())));
    }
    if (args.resolve) {
        if (!args.as) throw new Error('--resolve requires --as ' + Object.keys(STATUSES).join('|'));
        const page = new URLSearchParams(cfg.query).toString();
        const { note, resolution } = await withReviewLock(cfg.dir, () => resolveNote(cfg.dir, page, String(args.resolve), { status: String(args.as), reply: args.reply ? String(args.reply) : '', by: args.by ? String(args.by) : 'agent', ...(args.seen && { seen: String(args.seen) }) }));
        return console.log(`${note.id.slice(0, 8)} · R${note.round ?? 0} ${tc(note.t)} → ${resolution ? answerText(resolution, ' · ') : STATUSES.open}`);
    }
    if (args.clear) return withReviewLock(cfg.dir, () => listNotes(cfg, args));
    return listNotes(cfg, args);
}

const answerText = (r: Resolution, separator = ': ') => STATUSES[r.status] + (r.reply ? separator + r.reply : '');

/** One line saying where a note points: the shot and voice line under it, a chosen clip, a box on the picture. */
export function anchorLine(n: ReviewNote) {
    const parts = [], c = n.ctx || {}, quote = (s: string, max = 40) => `“${s.length > max ? s.slice(0, max) + '…' : s}”`;
    const kinds: Record<string, string> = { shot: 'Shot', voice: 'Voice', chapter: 'Chapter', text: 'Text layer', marker: 'Music cues' };
    const shotName = ({ id, ref, role }: Record<string, string | undefined>) => {
        if (!ref || !role || role === 'main') return 'Shot ' + (id || '');
        return role === 'broll' ? 'B-roll ' + ref : ref;
    };
    if (c.target) {
        const { kind, track, id, label, source } = c.target;
        const name = kind === 'shot' ? shotName(c.target) : `${kinds[kind || track || ''] || 'Clip'} ${id || ''}`;
        parts.push(`Target: ${name}${label && label !== id ? ' ' + quote(label) : ''}${source ? ' (' + source + ')' : ''}`.trim());
    }
    if (c.shot && !sameAnchor(c.target, 'shot', c.shot)) {
        parts.push(shotName(c.shot) + (c.shot.source ? ' (' + c.shot.source + ')' : ''));
    }
    if (c.voice && !sameAnchor(c.target, 'voice', c.voice)) parts.push(`Voice ${c.voice.id}${c.voice.text ? ' ' + quote(c.voice.text) : ''}`);
    if (c.chapter) parts.push('Chapter ' + quote(c.chapter));
    if (n.region) {
        const r = n.region, pct = (v: number) => Math.round(v * 100);
        parts.push(`Region x ${pct(r.x)}–${pct(r.x + r.w)}% y ${pct(r.y)}–${pct(r.y + r.h)}%${r.el?.text ? ' ' + quote(r.el.text) : ''}${r.el?.comp ? ' <' + r.el.comp + '>' : ''}`);
    }
    return parts.join(' · ');
}

/** The proposed change a note carries, spelled out for whoever applies it. */
export function editLine(n: ReviewNote) {
    const e = n.edit; if (!e) return '';
    const kinds: Record<string, string> = { shots: 'Shots', voice: 'Voice', chapters: 'Chapters', subs: 'Subtitles', headlines: 'Titles', annotations: 'Annotations', music: 'Music' };
    let what = '';
    if (e.type === 'timing' || e.type === 'text') {
        const target = n.ctx?.target;
        const ref = target?.track === e.track && target.id === e.id ? target.ref : undefined;
        if (e.track === 'broll') what = 'B-roll ' + (ref || `broll/${e.id}`);
        else if (ref && target?.kind === 'shot' && target.role !== 'main') what = ref;
        else what = `${Object.hasOwn(kinds, e.track) ? kinds[e.track] : e.track} ${e.id}`.trim();
    }
    const signed = (v: number, unit: string) => (v > 0 ? '+' : '−') + Math.abs(v) + ' ' + unit;
    const file = e.source ? ` (${e.source})` : '';
    if (e.type === 'text') return `Proposed edit · Text · ${what}${file}: “${e.from}” → “${e.to}”`;
    if (e.type === 'timing') return `Proposed edit · Timing · ${what}${file}: ` + ([['Start', e.start], ['End', e.end]] as const).filter((pair): pair is readonly ['Start', TimeChange] | readonly ['End', TimeChange] => !!pair[1])
        .map(([name, v]) => `${name} ${tc(v.from)} → ${tc(v.to)} (${signed(Math.round((v.to - v.from) * 1000) / 1000, 's')})`).join(', ');
    if (e.type === 'gap') return `Proposed edit · Pause after voice line ${e.after} · ${signed(e.delta, 's')}`;
    if (e.type === 'gain') return `Proposed edit · Volume · ${kinds[e.track] || e.track} at ${tc(n.t)}–${tc(n.to!)} ${signed(e.db, 'dB')}`;
    return 'Proposed edit · ' + JSON.stringify(e);
}

/** For a note the reviewer rewrote: whether it needs a new answer, and what the old one was. */
function editedLine(n: ReviewNote) {
    if (n.resolution || !(n.edited || n.superseded)) return n.edited ? 'Edited ' + n.edited : '';
    return ['Edited' + (n.superseded ? ' after your answer. Open again' : ''), n.superseded && `Earlier answer: ${answerText(n.superseded)}`,
        n.edited && `Answer with --seen ${n.edited}`].filter(Boolean).join(' · ');
}

function listNotes(cfg: ProjectConfig, args: CliArgs) {
    const stored = readNotes(cfg.dir);
    const current = (page: string) => rounds(cfg.dir, page).at(-1)?.id ?? 0;
    const own = withAnswers(cfg.dir, args.history ? stored : stored.filter(n => (n.round ?? 0) === current(n.page)));
    // A note written or edited just before a new round began would otherwise never be seen again.
    const left = args.history ? [] : [...new Set(stored.map(n => n.page))].flatMap(page => unansweredBefore(cfg.dir, page));
    const all = [...own, ...left];
    if (!all.length) {
        if (args.json) return console.log('[]');
        const page = new URLSearchParams(cfg.query).toString();
        return console.log(`review notes: none saved · Current R${current(page)}${stored.length ? ' · Use vk notes --history for past notes' : ''}`);
    }
    const pages = [...new Set(all.map((n) => n.page))];
    const lines = [];
    for (const p of pages) {
        const cut = p || 'default cut', mine = (rows: ReviewNote[]) => rows.filter(n => n.page === p).sort((a, b) => a.t - b.t), old = mine(left);
        lines.push(`[${cut} · Current R${current(p)}]`);
        for (const n of [...mine(own), ...old]) {
            if (n === old[0]) lines.push(`[${cut} · Unanswered from R${n.round ?? 0}]`);
            lines.push(`[R${n.round ?? 0}] ${tc(n.t)}${n.to ? '–' + tc(n.to) : ''}  ${n.text.replace(/\s*\n\s*/g, ' / ')}  [${n.role || 'Me'}]  #${n.id.slice(0, 8)}${n.resolution ? '  → ' + answerText(n.resolution) : ''}`);
            const edited = editedLine(n);
            if (edited) lines.push('       ' + edited);
            const where = anchorLine(n);
            if (where) lines.push('       ' + where);
            if (n.edit) lines.push('       ' + editLine(n));
        }
    }
    if (args.json) return console.log(JSON.stringify(all, null, 1));
    const open = all.filter(n => !n.resolution).length;
    console.log(`review notes: ${all.length}${pages.length === 1 && pages[0] ? ` (${pages[0]})` : ''}, film time, note and reviewer. # marks the note ID${open ? `. Unanswered: ${open}. Run vk notes --resolve <id> --as done|declined|question [--reply "…"] for each note.` : '. All answered.'}\n${lines.join('\n')}`);
    if (args.clear && own.length) {
        for (const page of new Set(own.map(n => n.page))) startRound(cfg.dir, page, null, true, undefined, true);
        console.log('archived to the previous review rounds; the page starts empty again');
    }
}

/**
 * The user's own voice takes for this cut. Times are finished-film seconds; each WAV starts at its `start`.
 * The page only records and marks (new / keep / discard); merging into the film is the agent's decision, recorded with --decide.
 */
export async function takes(args: CliArgs) {
    const cfg = loadConfig(args);
    const page = new URLSearchParams(cfg.query).toString();
    const status = (t: Take) => (t.decision ? `agent:${t.decision.status}` : { new: 'New', keep: 'Keep', discarded: 'Deleted' }[t.status] || t.status);
    if (args.decide) {
        if (!args.as) throw new Error('--decide requires --as merged|rejected|pending');
        const take = await withReviewLock(cfg.dir, () => decideTake(cfg.dir, page, String(args.decide), { status: String(args.as), note: args.note ? String(args.note) : '', by: args.by ? String(args.by) : 'agent' }));
        return console.log(`${take.id} → ${take.decision!.status}${take.decision!.note ? ' · ' + take.decision!.note : ''}`);
    }
    if (args.purge) {
        const n = await withReviewLock(cfg.dir, () => purgeDiscarded(cfg.dir, page));
        return console.log(`Discarded takes deleted: ${n}`);
    }
    const index = readTakes(cfg.dir, page);
    if (args.place) {
        // A film-clock track: silence everywhere except the chosen takes, each at its own start (later ids win on overlap).
        const ids = String(args.place).split(',').map(s => s.trim()).filter(Boolean);
        const chosen = ids.map(id => index.takes.find(t => t.id === id || t.id.endsWith(id)) || (() => { throw new Error('Take not found: ' + id); })());
        const out = path.resolve(String(args.out || path.join('out', 'voice-takes.wav')));
        fs.mkdirSync(path.dirname(out), { recursive: true });
        const { ffmpeg } = deps(cfg.dir);
        const inputs = chosen.flatMap(t => ['-i', takeFile(cfg.dir, t)]);
        const sr = chosen[0]?.sampleRate || 48000;
        const filter = chosen.map((t, i) => `[${i}:a]aresample=${sr},adelay=${Math.round(t.start * 1000)}:all=1[a${i}]`).join(';') +
            ';' + chosen.map((_, i) => `[a${i}]`).join('') + `amix=inputs=${chosen.length}:normalize=0:dropout_transition=0[m]`;
        const { execFileSync } = await import('node:child_process');
        execFileSync(ffmpeg, ['-y', '-v', 'error', ...inputs, '-filter_complex', filter, '-map', '[m]', '-ac', '1', '-c:a', 'pcm_s24le', out]);
        return console.log(`Takes placed on the film clock: ${chosen.length} → ${shown(out)} (silence elsewhere, overlapping takes are summed, so pick one per range)`);
    }
    const rows = (args.all ? index.takes : index.takes.filter(t => t.status !== 'discarded')).sort((a, b) => a.start - b.start);
    if (!rows.length) {
        const others = readAllTakes(cfg.dir).filter(x => x.page !== page && x.takes.length);
        return console.log(`voice takes: none for ${page || 'default cut'}${others.length ? ' · Other cuts with takes: ' + others.map(x => x.page).join(', ') : ''}`);
    }
    const lines = rows.map(t => {
        const said = (t.lines || []).map(l => l.text).join(' ');
        return `${t.id}  ${tc(t.start)}–${tc(t.end)}  ${t.duration.toFixed(1)}s  [${status(t)}]  ${said ? said.slice(0, 60) + (said.length > 60 ? '…' : '') : '(No script)'}`;
    });
    console.log(`voice takes: ${rows.length} (${page}), film time · status · script · index ${shown(path.join(takesDir(cfg.dir, page), 'takes.json'))}\n${lines.join('\n')}`);
}

export async function bench(args: CliArgs) {
    const cfg = loadConfig(args);
    const { chromium } = deps(cfg.dir);
    const others = otherRenders(cfg);
    if (others.length) console.log(`note: other renders are running, so these numbers will be low:\n  ${others.join('\n  ')}`);
    const browser = await launch(chromium);
    try {
        const { info, srcFps } = await probeClock(browser, cfg, { outFps: cfg.fps ?? null });
        const dur = info.total / srcFps;
        const t = args.t !== undefined ? parseTime(args.t, '--t') : dur / 2;
        const n = Math.max(10, Number(args.frames ?? 40));
        const pre = info.pure || cfg.preroll === 0 ? 0 : Math.round(cfg.preroll * srcFps);
        // load + pre-roll are set-up, not throughput: only the stepped-and-captured frames are timed
        const prepare = async (at: number) => {
            const f0 = Math.max(0, Math.min(info.total - n - 1, Math.round(at * srcFps)));
            const { page, cdp } = await openPage(browser, cfg, { t: Math.max(0, f0 - pre) / srcFps, fps: srcFps, size: info.size });
            for (let f = Math.max(0, f0 - pre); f < f0; f++) await step(page, f);
            return { page, cdp, f0 };
        };
        const runLane = async ({ page, cdp, f0 }: Awaited<ReturnType<typeof prepare>>, timing?: { step: number; cap: number }) => {
            for (let f = f0; f < f0 + n; f++) {
                const a = performance.now();
                await step(page, f);
                const b = performance.now();
                await capture(cdp, { quality: 95 });
                if (timing) {
                    timing.step += b - a;
                    timing.cap += performance.now() - b;
                }
            }
        };
        const timing = { step: 0, cap: 0 };
        const solo = await prepare(t);
        const ts = performance.now();
        await runLane(solo, timing);
        const one = n / ((performance.now() - ts) / 1000);
        await solo.page.close();
        const many = async (k: number) => {
            const lanes = await Promise.all(Array.from({ length: k }, (_, i) => prepare((t + (i * dur) / k) % dur)));
            const t1 = performance.now();
            await Promise.all(lanes.map((l) => runLane(l)));
            const fps = (k * n) / ((performance.now() - t1) / 1000);
            await Promise.all(lanes.map((l) => l.page.close()));
            return fps;
        };
        const rates: Record<number, number> = { 1: one, 3: await many(3), 5: await many(5) };
        // fewest pages within 15% of the best throughput (every extra page costs ~0.4–0.6 GB of RAM)
        const best = Math.max(...Object.values(rates));
        const rec = [1, 3, 5].find((k) => rates[k] >= 0.85 * best);
        console.log(
            `bench at ${t.toFixed(1)}s, ${info.size.join('x')}: step ${(timing.step / n).toFixed(1)} ms + capture ${(timing.cap / n).toFixed(1)} ms per frame · ` +
                `pages 1/3/5 → ${[1, 3, 5].map((k) => rates[k].toFixed(1)).join(' / ')} fps total (no encoding) · WebGL covers ${Math.round(info.glCoverage * 100)}% → workers ${rec}`
        );
        if (args.save) {
            const file = path.join(cfg.dir, 'video-kit.json');
            const own = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
            own.workers = rec;
            fs.writeFileSync(file, `${JSON.stringify(own, null, 2)}\n`);
            console.log(`saved workers=${rec} to ${shown(file)}`);
        }
    } finally {
        await browser.close();
    }
}
