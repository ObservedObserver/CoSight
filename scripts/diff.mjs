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
import { computeDiff, pruneDiffs, roundPair, withNotes } from './lib/diff-job.mjs';
import { pruneFingerprints } from './lib/fingerprint.mjs';
import { rounds } from './lib/review-rounds.mjs';
import { STATUSES, notesWithStatus } from './lib/review-status.mjs';
import { createCheckpoint, keepRecentRounds, listCheckpoints, pruneCheckpoints, readCheckpoint } from './lib/trees.mjs';

const KIND = { picture: '画面', shots: '镜头增删', timing: '时间', voice: '配音', subtitle: '字幕', text: '画面文字', chapter: '章节', audio: '声音' };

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
        if (!a || !b) throw new Error('--a 和 --b 要给两个检查点的编号（vk checkpoint --list）');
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
    if (result.identical) return console.log(`diff ${head}: 两个版本的文件完全相同`);
    const f = result.files, nFiles = f.changed.length + f.added.length + f.removed.length;
    console.log(`diff ${head}: ${result.hunks.length} 处改动 · ${nFiles} 个文件不同` + (result.durations && Math.abs(result.durations.a - result.durations.b) > 0.05 ? ` · 时长 ${tc(result.durations.a)} → ${tc(result.durations.b)}` : ''));
    if (result.structured && !(result.structured.a && result.structured.b)) console.log(`  （没有读到镜头表：${result.structured.reason || '未接入时间线约定'}；只比较了同一时刻的画面）`);
    const noteLabel = (id) => { const n = notes.find((x) => x.id === id); return n ? `${id.slice(0, 6)}（${STATUSES[n.resolution?.status || 'open']}）` : id.slice(0, 6); };
    for (const h of result.hunks) {
        const share = h.peak != null ? ` · 最多 ${(h.peak * 100).toFixed(h.peak < 0.1 ? 1 : 0)}% 画面` : '';
        console.log(`  ${h.id.padEnd(4)} ${tc(h.b[0])}–${tc(h.b[1])}  ${h.kinds.map((k) => KIND[k] || k).join(' + ')}${share}${h.approx ? '（时长变了，画面差异为近似）' : ''}`
            + (h.targets.shots.length ? ` · 镜头 ${h.targets.shots.slice(0, 4).join(', ')}${h.targets.shots.length > 4 ? ' 等 ' + h.targets.shots.length + ' 个' : ''}` : '')
            + (h.notes.length ? ` · 对应意见 ${h.notes.map(noteLabel).join(', ')}` : round ? ' · 没有对应的意见' : ''));
        for (const d of h.details.slice(0, 6)) console.log(`         ${d.what}${d.id ? ' ' + d.id : ''}${d.before != null && d.after != null ? `：「${d.before}」→「${d.after}」` : d.after != null ? `：「${d.after}」` : d.before != null ? `：「${d.before}」` : ''}`);
        if (h.details.length > 6) console.log(`         … 另有 ${h.details.length - 6} 项`);
    }
    if (round) {
        const silent = notes.filter((n) => n.resolution?.status === 'done' && result.checks[n.id] && !result.checks[n.id].changed);
        const extra = result.hunks.filter((h) => !h.inScope);
        if (silent.length) {
            console.log(`写了「已改」但没看到变化（${silent.length}）：`);
            for (const n of silent) console.log(`  ${n.id.slice(0, 6)}  ${tc(n.t)}  ${String(n.text).replace(/\s+/g, ' ').slice(0, 60)}`);
        }
        if (extra.length) console.log(`意见之外的改动（${extra.length}）：${extra.map((h) => `${h.id} ${tc(h.b[0])}`).join(' · ')}`);
        if (!silent.length && !extra.length && notes.length) console.log('每条「已改」都看到了变化，没有意见之外的改动');
    }
    const shown = [...f.changed.map((x) => '改 ' + x), ...f.added.map((x) => '增 ' + x), ...f.removed.map((x) => '删 ' + x)];
    if (shown.length) console.log('文件：' + shown.slice(0, 12).join(' · ') + (shown.length > 12 ? ` … 共 ${shown.length} 个` : ''));
    if (result.errors?.length) console.log(`新版本有页面报错（${result.errors.length}），第一条在 ${tc(result.errors[0].t)}：${result.errors[0].text}`);
}

export async function checkpoint(args) {
    const cfg = loadConfig(args);
    if (args.prune) {
        const removed = pruneCheckpoints(cfg.dir, keepRecentRounds(cfg.dir, { rounds: Number(args.rounds ?? 3) }));
        const alive = new Set(listCheckpoints(cfg.dir).map((c) => c.id));
        const fps = pruneFingerprints(cfg.dir, alive), diffs = pruneDiffs(cfg);
        return console.log(`checkpoint: 清掉 ${removed.length} 个检查点、${fps} 个画面指纹文件、${diffs} 份对比结果；还留着 ${alive.size} 个`);
    }
    if (args.list) {
        const all = listCheckpoints(cfg.dir);
        if (!all.length) return console.log('checkpoint: 还没有检查点');
        for (const cp of all) {
            const refs = (cp.refs || []).map((r) => (r.round != null ? `R${r.round}${r.page ? ' ' + r.page : ''}` : r.reason)).join(' · ');
            console.log(`${cp.id}  ${String(cp.at).slice(0, 16).replace('T', ' ')}  ${cp.files} 个文件  ${refs}`);
        }
        return;
    }
    const made = createCheckpoint(cfg.dir, { reason: args.reason ? String(args.reason) : 'manual' });
    console.log(`checkpoint: ${made.id}${made.created ? '' : '（内容和已有的检查点相同）'}`);
}
