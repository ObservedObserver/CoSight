import type { CliArgs } from '../types/project.js';
/**
 * vk diff [--round N] [--a cp-… --b cp-…] [--json] [--force]     what changed between two versions of the film
 * vk checkpoint [--list] [--reason "…"]                          freeze the project as it is now / list
 * vk checkpoint --prune [--rounds N]                             clear the caches of older rounds; with --rounds, also
 *                                                                delete all but the last N rounds of each cut for good
 *
 * With no arguments, `vk diff` compares the current review round with the round before it: the checkpoint each round's
 * review link was made from (lib/trees.mjs). It prints one line per change point with the film time, what kind of
 * change it is, the shots it touches and the review notes of the round before that it answers, then two checks:
 *   - notes answered "Done" where nothing changed in the picture, the wording or the timing,
 *   - changes that no note asked for.
 * Nothing is rendered: both versions are walked at 5 frames per second as `vk check` does (about half a minute for a
 * 12-minute film, cached per checkpoint). Exit code 0 whatever it finds; 1 when it cannot compare.
 */
import { loadConfig, tc } from './lib/core.mjs';
import { computeDiff, pruneVersionCaches, roundPair, withNotes } from './lib/diff-job.mjs';
import { rounds } from './lib/review-rounds.mjs';
import { STATUSES, notesWithStatus } from './lib/review-status.mjs';
import { createCheckpoint, keepRecentRounds, listCheckpoints, pruneCheckpoints, readCheckpoint } from './lib/trees.mjs';

const KIND: Record<string, string> = { picture: 'Picture', shots: 'Shot changes', timing: 'Timing', voice: 'Voice', subtitle: 'Subtitles', text: 'On-screen text', chapter: 'Chapters', audio: 'Audio' };

async function audioModule() {
    try { return (await import('./lib/audio-diff.mjs')).audioChanges; } catch { return null; }
}

export default async function diff(args: CliArgs) {
    const cfg = loadConfig(args);
    const page = new URLSearchParams(cfg.query).toString();
    let a, b, round = null;
    if (args.a || args.b) {
        a = readCheckpoint(cfg.dir, String(args.a));
        b = readCheckpoint(cfg.dir, String(args.b));
        if (!a || !b) throw new Error('Provide two checkpoint IDs with --a and --b (vk checkpoint --list)');
    } else {
        round = Number(args.round ?? rounds(cfg.dir, page).at(-1)?.id ?? 0);
        const pair = roundPair(cfg, page, round);
        if (!pair.a || !pair.b) throw new Error(pair.reason);
        ({ a, b } = pair);
    }
    const log = args.background || args.json ? null : (s: string) => console.error('  ' + s);
    const stored = await computeDiff(cfg, a, b, { force: !!args.force, lanes: args.background ? 2 : args.lanes ? Number(args.lanes) : null, log, audio: await audioModule() });
    if (args.background) return;
    const notes = round ? notesWithStatus(cfg.dir, page, round - 1) : [];
    const result = withNotes(cfg, stored, notes);
    if (args.json) return console.log(JSON.stringify(result, null, 1));

    const head = round ? `R${round - 1} → R${round}` : `${a.id} → ${b.id}`;
    if (result.identical) return console.log(`diff ${head}: files are identical`);
    const f = result.files, nFiles = f.changed.length + f.added.length + f.removed.length;
    console.log(`diff ${head}: changes: ${result.hunks.length} · files affected: ${nFiles}` + (result.durations && Math.abs(result.durations.a - result.durations.b) > 0.05 ? ` · Duration ${tc(result.durations.a)} → ${tc(result.durations.b)}` : ''));
    const layers = Object.entries(result.layers);
    if (layers.length) console.log('Additional comparisons (review panel or --json): ' + layers.map(([key, layer]) => key + ' ' + layer.hunks.length).join(' · '));
    if (result.structured && !(result.structured.a && result.structured.b)) console.log(`  (No shot list: ${result.structured.reason || 'No readable shot list for this cut'}. Compared frames at matching times only.)`);
    const noteLabel = (id: string) => { const n = notes.find((x) => x.id === id); return n ? `${id.slice(0, 6)} (${STATUSES[n.resolution?.status || 'open']})` : id.slice(0, 6); };
    for (const h of result.hunks) {
        const share = h.peak != null ? ` · Up to ${(h.peak * 100).toFixed(h.peak < 0.1 ? 1 : 0)}% of the frame` : '';
        console.log(`  ${h.id.padEnd(4)} ${tc(h.b[0])}–${tc(h.b[1])}  ${h.kinds.map((k) => KIND[k] || k).join(' + ')}${share}${h.approx ? ' (duration changed, approximate difference)' : ''}`
            + (h.targets.shots.length ? ` · Shots: ${h.targets.shots.slice(0, 4).join(', ')}${h.targets.shots.length > 4 ? ` … ${h.targets.shots.length} total` : ''}` : '')
            + (h.notes.length ? ` · Linked notes: ${h.notes.map(noteLabel).join(', ')}` : round ? ' · No linked notes' : ''));
        for (const d of h.details.slice(0, 6)) console.log(`         ${d.what}${d.id ? ' ' + d.id : ''}${d.before != null && d.after != null ? `: “${d.before}” → “${d.after}”` : d.after != null ? `: “${d.after}”` : d.before != null ? `: “${d.before}”` : ''}`);
        if (h.details.length > 6) console.log(`         … ${h.details.length - 6} more`);
    }
    if (round) {
        const silent = notes.filter((n) => n.resolution?.status === 'done' && result.checks[n.id] && !result.checks[n.id].changed);
        const extra = result.hunks.filter(h => !h.inScope);
        if (silent.length) {
            console.log(`Marked done with no changes detected (${silent.length}):`);
            for (const n of silent) console.log(`  ${n.id.slice(0, 6)}  ${tc(n.t)}  ${String(n.text).replace(/\s+/g, ' ').slice(0, 60)}`);
        }
        if (extra.length) console.log(`Changes outside notes (${extra.length}): ${extra.map(h => `${h.id} ${tc(h.b[0])}`).join(' · ')}`);
        if (!silent.length && !extra.length && notes.length) console.log('All notes marked done have changes. No changes outside notes.');
    }
    const shown = [...f.changed.map((x) => 'Changed ' + x), ...f.added.map((x) => 'Added ' + x), ...f.removed.map((x) => 'Removed ' + x)];
    if (shown.length) console.log('Files: ' + shown.slice(0, 12).join(' · ') + (shown.length > 12 ? ` … ${shown.length} total` : ''));
    if (result.errors?.length) console.log(`Page errors in new version (${result.errors.length}), first at ${tc(result.errors[0].t)}: ${result.errors[0].text}`);
}

export async function checkpoint(args: CliArgs) {
    const cfg = loadConfig(args);
    if (args.prune) {
        let removed = 0;
        if (args.rounds !== undefined) {
            if (!/^[1-9]\d*$/.test(String(args.rounds))) throw new Error('--rounds needs the number of rounds to keep, 1 or more. Nothing was deleted');
            removed = pruneCheckpoints(cfg.dir, keepRecentRounds(cfg.dir, { rounds: Number(args.rounds) })).length;
        }
        const { fingerprints, caches, diffs } = pruneVersionCaches(cfg);
        return console.log(`checkpoint: removed ${removed} checkpoints, ${fingerprints} fingerprints, ${caches} dependency caches and ${diffs} comparisons. Checkpoints left: ${listCheckpoints(cfg.dir).length}`
            + (args.rounds === undefined ? '\n  --rounds N also deletes all but the last N rounds of each cut. They cannot be restored' : ''));
    }
    if (args.list) {
        const all = listCheckpoints(cfg.dir);
        if (!all.length) return console.log('checkpoint: none yet');
        for (const cp of all) {
            const refs = (cp.refs || []).map((r) => (r.round != null ? `R${r.round}${r.page ? ' ' + r.page : ''}` : r.reason)).join(' · ');
            console.log(`${cp.id}  ${String(cp.at).slice(0, 16).replace('T', ' ')}  ${cp.files} files  ${refs}`);
        }
        return;
    }
    const made = createCheckpoint(cfg.dir, { reason: args.reason ? String(args.reason) : 'manual' });
    console.log(`checkpoint: ${made.id}${made.created ? '' : ' (same content as an existing checkpoint)'}`);
}
