import { msg } from './lib/i18n.mjs';
/**
 * vk diff [--round N] [--a cp-… --b cp-…] [--json] [--force]     what changed between two versions of the film
 * vk checkpoint [--list] [--reason "…"] [--prune]                freeze the project as it is now / list / clean up
 *
 * With no arguments, `vk diff` compares the current review round with the round before it: the checkpoint each round's
 * review link was made from (lib/trees.mjs). It prints one line per change point with the film time, what kind of
 * change it is, the shots it touches and the review notes of the round before that it answers, then two checks:
 *   - notes answered "已改" where nothing changed in the picture, the wording or the timing,
 *   - changes that no note asked for.
 * Nothing is rendered: both versions are walked at 5 frames per second as `vk check` does (about half a minute for a
 * 12-minute film, cached per checkpoint). Exit code 0 whatever it finds; 1 when it cannot compare.
 */
import { loadConfig, tc } from './lib/core.mjs';
import { computeDiff, pruneDiffs, roundPair, withNotes, describeChange } from './lib/diff-job.mjs';
import { pruneFingerprints } from './lib/fingerprint.mjs';
import { rounds } from './lib/review-rounds.mjs';
import { STATUSES, notesWithStatus } from './lib/review-status.mjs';
import { createCheckpoint, keepRecentRounds, listCheckpoints, pruneCheckpoints, readCheckpoint } from './lib/trees.mjs';

const KIND = { picture: msg('diff.picture'), shots: msg('diff.shots'), timing: msg('diff.timing'), voice: msg('track.voice'), subtitle: msg('track.subs'), text: msg('diff.text'), chapter: msg('track.chapter'), audio: msg('diff.audio') };

async function audioModule() {
    try { return (await import('./lib/audio-diff.mjs')).audioChanges; } catch { return null; }
}

export default async function diff(args) {
    const cfg = loadConfig(args);
    const page = new URLSearchParams(cfg.query).toString();
    let a, b, round = null;
    if (args.a || args.b) {
        a = readCheckpoint(cfg.dir, String(args.a));
        b = readCheckpoint(cfg.dir, String(args.b));
        if (!a || !b) throw new Error(msg('diff.ids'));
    } else {
        round = Number(args.round ?? rounds(cfg.dir, page).at(-1)?.id ?? 0);
        const pair = roundPair(cfg, page, round);
        if (pair.reason) throw new Error(pair.reason);
        ({ a, b } = pair);
    }
    const log = args.background || args.json ? null : (s) => console.error('  ' + s);
    const stored = await computeDiff(cfg, a, b, { force: !!args.force, lanes: args.background ? 2 : args.lanes ? Number(args.lanes) : null, log, audio: await audioModule() });
    if (args.background) return;
    const notes = round ? notesWithStatus(cfg.dir, page, round - 1) : [];
    const result = withNotes(cfg, stored, notes);
    if (args.json) return console.log(JSON.stringify(result, null, 1));

    const head = round ? `R${round - 1} → R${round}` : `${a.id} → ${b.id}`;
    if (result.identical) return console.log(msg('diff.identical', head));
    const f = result.files, nFiles = f.changed.length + f.added.length + f.removed.length;
    console.log(msg('diff.summary', head, result.hunks.length, nFiles) + (result.durations && Math.abs(result.durations.a - result.durations.b) > 0.05 ? msg('diff.duration', tc(result.durations.a), tc(result.durations.b)) : ''));
    if (result.structured && !(result.structured.a && result.structured.b)) console.log(msg('diff.fallback', result.structured.reason || msg('probe.unreadable')));
    const noteLabel = (id) => { const n = notes.find((x) => x.id === id); return n ? `${id.slice(0, 6)}（${STATUSES[n.resolution?.status || 'open']}）` : id.slice(0, 6); };
    for (const h of result.hunks) {
        const share = h.peak != null ? msg('diff.peak', (h.peak * 100).toFixed(h.peak < 0.1 ? 1 : 0)) : '';
        console.log(`  ${h.id.padEnd(4)} ${tc(h.b[0])}–${tc(h.b[1])}  ${h.kinds.map((k) => KIND[k] || k).join(' + ')}${share}${h.approx ? msg('diff.approx') : ''}`
            + (h.targets.shots.length ? msg('diff.shotList', h.targets.shots.slice(0, 4).join(', '), h.targets.shots.length > 4 ? msg('diff.total', h.targets.shots.length) : '') : '')
            + (h.notes.length ? msg('diff.notes', h.notes.map(noteLabel).join(', ')) : round ? msg('diff.extra') : ''));
        for (const d of h.details.slice(0, 6)) console.log(`         ${describeChange(d)}${d.id ? ' ' + d.id : ''}${d.before != null && d.after != null ? `：「${d.before}」→「${d.after}」` : d.after != null ? `：「${d.after}」` : d.before != null ? `：「${d.before}」` : ''}`);
        if (h.details.length > 6) console.log(msg('diff.more', h.details.length - 6));
    }
    if (round) {
        const silent = notes.filter((n) => n.resolution?.status === 'done' && result.checks[n.id] && !result.checks[n.id].changed);
        const extra = result.hunks.filter((h) => !h.inScope);
        if (silent.length) {
            console.log(msg('diff.silent', silent.length));
            for (const n of silent) console.log(`  ${n.id.slice(0, 6)}  ${tc(n.t)}  ${String(n.text).replace(/\s+/g, ' ').slice(0, 60)}`);
        }
        if (extra.length) console.log(msg('diff.outside', extra.length, extra.map((h) => `${h.id} ${tc(h.b[0])}`).join(' · ')));
        if (!silent.length && !extra.length && notes.length) console.log(msg('diff.checked'));
    }
    const shown = [...f.changed.map((x) => msg('file.changed') + x), ...f.added.map((x) => msg('file.added') + x), ...f.removed.map((x) => msg('file.removed') + x)];
    if (shown.length) console.log(msg('diff.files') + shown.slice(0, 12).join(' · ') + (shown.length > 12 ? msg('diff.total', shown.length) : ''));
    if (result.errors?.length) console.log(msg('diff.errors', result.errors.length, tc(result.errors[0].t), result.errors[0].text));
}

export async function checkpoint(args) {
    const cfg = loadConfig(args);
    if (args.prune) {
        const removed = pruneCheckpoints(cfg.dir, keepRecentRounds(cfg.dir, { rounds: Number(args.rounds ?? 3) }));
        const alive = new Set(listCheckpoints(cfg.dir).map((c) => c.id));
        const fps = pruneFingerprints(cfg.dir, alive), diffs = pruneDiffs(cfg);
        return console.log(msg('checkpoint.pruned', removed.length, fps, diffs, alive.size));
    }
    if (args.list) {
        const all = listCheckpoints(cfg.dir);
        if (!all.length) return console.log(msg('checkpoint.empty'));
        for (const cp of all) {
            const refs = (cp.refs || []).map((r) => (r.round != null ? `R${r.round}${r.page ? ' ' + r.page : ''}` : r.reason)).join(' · ');
            console.log(msg('checkpoint.row', cp.id, String(cp.at).slice(0, 16).replace('T', ' '), cp.files, refs));
        }
        return;
    }
    const made = createCheckpoint(cfg.dir, { reason: args.reason ? String(args.reason) : 'manual' });
    console.log(`checkpoint: ${made.id}${made.created ? '' : msg('checkpoint.exists')}`);
}
