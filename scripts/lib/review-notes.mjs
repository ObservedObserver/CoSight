import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sha, writeJsonAtomic } from './core.mjs';
import { rounds } from './review-rounds.mjs';

export const legacyFile = root => path.join(root, '.video-kit', 'review-notes.json');
export const currentRound = (root, page) => rounds(root, page).at(-1)?.id ?? 0;
const conflict = message => Object.assign(new Error(message), { status: 409 });

function pidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return e.code !== 'ESRCH';
    }
}

const LOCK_STALE_MS = 60_000;

// The critical section is synchronous. CLI imports, Vite and round changes share this lock.
export async function withReviewLock(root, update) {
    const file = path.join(root, '.video-kit', 'review-write.lock');
    const mine = String(process.pid);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (let attempt = 0; ; attempt++) {
        try {
            fs.symlinkSync(mine, file);
            break;
        } catch (e) {
            if (e.code !== 'EEXIST') throw e;
            // Reclaim lock left behind by a crashed writer or stuck beyond LOCK_STALE_MS.
            let reclaimed = false;
            try {
                const target = fs.readlinkSync(file);
                const stat = fs.lstatSync(file);
                const pid = Number(target);
                const stale = !pidAlive(pid) || Date.now() - stat.mtimeMs > LOCK_STALE_MS;
                if (stale && fs.readlinkSync(file) === target) {
                    fs.unlinkSync(file);
                    reclaimed = true;
                }
            } catch (probeErr) {
                if (probeErr.code === 'ENOENT') reclaimed = true;
            }
            if (reclaimed) continue;
            if (attempt >= 100) throw conflict('审片文件正被占用，请重试。锁文件 ' + file + ' 指向写入进程 PID。');
            await delay(30);
        }
    }
    try { return update(); }
    finally {
        try {
            if (fs.readlinkSync(file) === mine) fs.unlinkSync(file);
        } catch (e) {
            if (e.code !== 'ENOENT') throw e;
        }
    }
}

export function readLegacy(file) {
    let source;
    try { source = fs.readFileSync(file, 'utf8'); }
    catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    const rows = JSON.parse(source);
    if (!Array.isArray(rows)) throw new Error('审片文件应为 JSON 数组');
    const seen = new Set();
    return rows.map(n => {
        const note = { ...n, round: n.round ?? 0 };
        if (!n.id) {
            const signature = !n.role && /\s*[(（]by\s+([^()（）\n]+)[)）]\s*$/i.exec(n.text);
            if (signature) {
                note.text = n.text.slice(0, signature.index);
                note.role = signature[1].trim();
            }
            const base = sha([n.page, note.round, n.at, n.t, note.text, note.role, n.audio]);
            note.id = base;
            for (let i = 2; seen.has(note.id); i++) note.id = base + '-' + i;
        }
        if (seen.has(note.id)) throw new Error('审片意见 ID 重复：' + note.id);
        seen.add(note.id);
        return note;
    });
}

const storeDir = root => path.join(root, '.video-kit', 'review-notes');
export function reviewerFile(root, page, round, role) {
    if (!role) return legacyFile(root);
    const slug = role.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 36) || 'agent';
    const author = slug + '-' + sha(role);
    return path.join(storeDir(root), sha(page), 'r' + round, author + '.json');
}
function readBatch(file) {
    const batch = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(batch.notes)) throw new Error('意见文件缺少 notes：' + file);
    return batch.notes.map(n => ({ ...n, page: batch.page, round: batch.round, ...(batch.role && {role:batch.role}) }));
}
// A running older Vite process can serve these static files until it reloads its plugin.
// The catalog contains paths only. The review text stays in its author's file.
export function updateCatalog(root) {
    const dir = storeDir(root);
    if (!fs.existsSync(dir)) return;
    const files = fs.readdirSync(dir, {recursive:true}).filter(f => f.endsWith('.json')).sort();
    const catalog = {};
    for (const f of files) {
        const [cut, round] = f.split(path.sep);
        const key = cut + '/' + round;
        (catalog[key] ??= []).push(f.split(path.sep).join('/'));
    }
    writeJsonAtomic(path.join(root, '.video-kit', 'review-catalog.json'), catalog);
}
function writeBatch(file, page, round, role, rows) {
    fs.mkdirSync(path.dirname(file), {recursive:true});
    writeJsonAtomic(file, { page, round, ...(role && {role}), notes: rows.map(({page, round, role, ...n}) => n) });
}
export function readNotes(root, page, round) {
    const dir = page == null ? storeDir(root) : path.join(storeDir(root), sha(page), 'r' + round);
    const rows = fs.existsSync(dir)
        ? fs.readdirSync(dir, {recursive:true}).filter(f => f.endsWith('.json')).flatMap(f => readBatch(path.join(dir, f))) : [];
    const ids = new Set(rows.map(n => n.id));
    return rows.concat(readLegacy(legacyFile(root)).filter(n => !ids.has(n.id) && (page == null || (n.page === page && n.round === round))));
}

// Keep the established file as the owner's store: already-running servers and
// older project scripts read it directly. Each agent writes only its own batch.
export function migrateNotes(root) {
    const file = legacyFile(root);
    const legacy = readLegacy(file);
    const owners = new Map(legacy.filter(n => !n.role).map(n => [n.id, n]));
    const agents = new Map();
    for (const n of legacy.filter(n => n.role)) {
        const dest = reviewerFile(root, n.page, n.round, n.role);
        if (!agents.has(dest)) agents.set(dest, new Map((fs.existsSync(dest) ? readBatch(dest) : []).map(x => [x.id,x])));
        if (!agents.get(dest).has(n.id)) agents.get(dest).set(n.id,n);
    }
    const dir = storeDir(root);
    const splitOwners = fs.existsSync(dir)
        ? fs.readdirSync(dir, {recursive:true}).filter(f => path.basename(f) === 'owner.json') : [];
    if (!agents.size && !splitOwners.length) return;
    for (const f of splitOwners) {
        for (const n of readBatch(path.join(dir, f))) if (!owners.has(n.id)) owners.set(n.id, n);
    }
    for (const [dest, group] of agents) {
        const rows = [...group.values()], {page, round, role} = rows[0];
        writeBatch(dest, page, round, role, rows);
    }
    writeJsonAtomic(file, [...owners.values()]);
    for (const f of splitOwners) fs.unlinkSync(path.join(dir, f));
    updateCatalog(root);
}

// Where a note points, beyond its time: an end time (a range), what was on the timeline there when it was written
// (shot, voice line, chapter, subtitle, an explicitly chosen clip) and a rectangle of the picture with the element
// under it. The page fills these in; `vk notes` prints them so the agent does not have to guess what "there" means.
const short = (v, n = 400) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined);
const pick = (o, keys, n) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return undefined;
    const out = {};
    for (const k of keys) { const v = short(o[k], n); if (v) out[k] = v; }
    return Object.keys(out).length ? out : undefined;
};
function cleanAnchor(n) {
    const out = {};
    if (n.to != null) {
        if (!Number.isFinite(n.to) || n.to <= n.t) throw new Error('to 应为晚于 t 的成片秒数');
        out.to = n.to;
    }
    if (n.ctx != null) {
        if (typeof n.ctx !== 'object' || Array.isArray(n.ctx)) throw new Error('ctx 应为对象');
        const ctx = { chapter: short(n.ctx.chapter, 80), sub: short(n.ctx.sub, 200), shot: pick(n.ctx.shot, ['id', 'label', 'source']),
            voice: pick(n.ctx.voice, ['id', 'text', 'source']), target: pick(n.ctx.target, ['track', 'kind', 'id', 'label', 'source']) };
        for (const k of Object.keys(ctx)) if (ctx[k] === undefined) delete ctx[k];
        if (Object.keys(ctx).length) out.ctx = ctx;
    }
    if (n.region != null) {
        const r = n.region, unit = v => Number.isFinite(v) && v >= 0 && v <= 1;
        if (!r || typeof r !== 'object' || ![r.x, r.y, r.w, r.h].every(unit) || !(r.w > 0) || !(r.h > 0) || r.x + r.w > 1.0001 || r.y + r.h > 1.0001) throw new Error('region 应为画面内的 {x,y,w,h}（0–1）');
        const round4 = v => Math.round(v * 10000) / 10000;
        out.region = { x: round4(r.x), y: round4(r.y), w: round4(r.w), h: round4(r.h) };
        const el = pick(r.el, ['text', 'comp', 'tag'], 200);
        if (el) out.region.el = el;
    }
    if (n.edit != null) out.edit = cleanEdit(n.edit, n);
    return out;
}

/**
 * A concrete change the reviewer proposes on the timeline, carried by a note. The page never changes the film:
 * the agent applies the proposal in the source (shot cuts, voice timetable, subtitles, mix) and answers the note.
 *   { type: 'text',   track, id, from, to }                      new wording for a subtitle, chapter name, headline, voice line…
 *   { type: 'timing', track, id, start?: {from,to}, end?: {from,to} }   move a clip's edge (film seconds)
 *   { type: 'gap',    after, delta }                              longer (+) or shorter (−) pause after a voice line, seconds
 *   { type: 'gain',   track: 'music' | 'voice', db }              level change over the note's stretch [t, to]
 */
function cleanEdit(e, note) {
    if (!e || typeof e !== 'object' || Array.isArray(e)) throw new Error('edit 应为对象');
    const id = v => { const s = short(v, 120); if (!s) throw new Error('edit 需要 track 和 id'); return s; };
    const source = short(e.source, 300);
    const base = extra => ({ type: e.type, ...extra, ...(source && { source }) });
    if (e.type === 'text') {
        if (typeof e.to !== 'string' || !e.to.trim() || typeof e.from !== 'string') throw new Error('改文字需要原文 from 和新文字 to');
        if (e.to.trim() === e.from.trim()) throw new Error('新文字和原文一样');
        return base({ track: id(e.track), id: id(e.id), from: e.from.slice(0, 2000), to: e.to.trim().slice(0, 2000) });
    }
    if (e.type === 'timing') {
        const edge = v => {
            if (v == null) return undefined;
            if (!Number.isFinite(v.from) || !Number.isFinite(v.to) || v.from < 0 || v.to < 0 || v.from === v.to) throw new Error('调时间需要不同的 from 和 to（成片秒数）');
            return { from: v.from, to: v.to };
        };
        const start = edge(e.start), end = edge(e.end);
        if (!start && !end) throw new Error('调时间至少要改起点或终点');
        if ((start?.to ?? start?.from ?? -Infinity) >= (end?.to ?? Infinity)) throw new Error('起点要在终点之前');
        return base({ track: id(e.track), id: id(e.id), ...(start && { start }), ...(end && { end }) });
    }
    if (e.type === 'gap') {
        if (!Number.isFinite(e.delta) || e.delta === 0 || Math.abs(e.delta) > 10) throw new Error('停顿的变化量 delta 应在 ±10 秒内且不为 0');
        return base({ after: id(e.after), delta: Math.round(e.delta * 1000) / 1000 });
    }
    if (e.type === 'gain') {
        if (!['music', 'voice'].includes(e.track)) throw new Error('音量提案的 track 应为 music 或 voice');
        if (!Number.isFinite(e.db) || e.db === 0 || Math.abs(e.db) > 24) throw new Error('音量变化 db 应在 ±24 dB 内且不为 0');
        if (!(note.to > note.t)) throw new Error('音量提案要记在一段时间上（需要 to）');
        return base({ track: e.track, db: Math.round(e.db * 10) / 10 });
    }
    throw new Error('不认识的编辑提案类型：' + e.type);
}

function cleanNote(n, page, round, role) {
    if (!n || !Number.isFinite(n.t) || n.t < 0 || typeof n.text !== 'string' || !n.text.trim()) throw new Error('意见需要成片秒数 t 和非空 text');
    if (n.audio != null && typeof n.audio !== 'string') throw new Error('audio 应为字符串');
    if (n.id != null && (typeof n.id !== 'string' || !n.id.trim())) throw new Error('id 应为非空字符串');
    if (n.role != null && role != null && n.role !== role) throw new Error('意见角色与整批角色不一致');
    role = n.role ?? role;
    if (role != null && (typeof role !== 'string' || !role.trim())) throw new Error('role 应为非空字符串');
    role = role?.trim();
    const id = n.id ?? sha([page, round, role, n.t, n.text, n.audio]);
    return { id, page, round, t: n.t, text: n.text, ...(role && { role }), ...(n.audio && { audio: n.audio }), ...cleanAnchor(n), at: new Date().toISOString() };
}

export function applyNotes(root, { page, round, action, notes, role, id }) {
    if (typeof page !== 'string' || !Number.isSafeInteger(round) || round < 0) throw new Error('需要明确的 page 和 round');
    if (round !== currentRound(root, page)) throw conflict('此轮审片已结束，请核对版本');
    migrateNotes(root);
    role = role?.trim() || undefined;
    const file = reviewerFile(root, page, round, role);
    const all = role ? (fs.existsSync(file) ? readBatch(file) : []) : readLegacy(file);
    const byId = new Map(all.map(n => [n.id, n]));
    if (action === 'append') {
        if (!Array.isArray(notes)) throw new Error('notes 应为数组');
        for (const n of notes) {
            if ((n?.page != null && n.page !== page) || (n?.round != null && n.round !== round)) throw new Error('意见剪辑或轮次不一致');
            if (n?.role != null && n.role !== role) throw new Error('一份意见文件只能使用一个角色');
            const note = cleanNote(n, page, round, role);
            const old = byId.get(note.id);
            const anchors = x => JSON.stringify([x.to ?? null, x.ctx ?? null, x.region ?? null, x.edit ?? null]);
            if (old && (['page', 'round', 'role', 't', 'text', 'audio'].some(k => old[k] !== note[k]) || anchors(old) !== anchors(note))) throw conflict('意见 ID 已用于其他内容：' + note.id);
            if (!old) byId.set(note.id, note);
        }
    } else if (action === 'delete') {
        if (typeof id !== 'string' || !id) throw new Error('删除意见需要 id');
        const old = byId.get(id);
        if (old && (old.page !== page || old.round !== round)) throw conflict('意见不属于此轮');
        byId.delete(id);
    } else throw conflict('请刷新审片页以使用逐条保存');
    const creating = !fs.existsSync(file);
    if (byId.size !== all.length || (action === 'append' && creating)) {
        if (role) writeBatch(file, page, round, role, [...byId.values()]);
        else writeJsonAtomic(file, [...byId.values()]);
    }
    if (role && creating && action === 'append') updateCatalog(root);
    return { changed: Math.abs(byId.size - all.length) };
}
