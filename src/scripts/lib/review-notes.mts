import { errorCode } from './errors.mjs';
import type { TimeChange, Edit, Anchor, DraftNote, ReviewNote, NoteErrorCode, NoteUpdate } from '../../types/review.js';
import { noteClipTarget } from '../../templates/vk-timeline.mjs';
import { msg } from './i18n.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { sha, writeJsonAtomic } from './core.mjs';
import { rounds } from './review-rounds.mjs';

export const legacyFile = (root: string) => path.join(root, '.video-kit', 'review-notes.json');
export const currentRound = (root: string, page: string) => rounds(root, page).at(-1)?.id ?? 0;
const conflict = (message: string, code?: NoteErrorCode) => Object.assign(new Error(message), { status: 409, code });

function pidAlive(pid: number) {
    if (!Number.isInteger(pid) || pid <= 0) return false;
    try {
        process.kill(pid, 0);
        return true;
    } catch (e) {
        return errorCode(e) !== 'ESRCH';
    }
}

const LOCK_STALE_MS = 60_000;

// The critical section is synchronous. CLI imports, Vite and round changes share this lock.
export async function withReviewLock<T>(root: string, update: () => T) {
    const file = path.join(root, '.video-kit', 'review-write.lock');
    const mine = String(process.pid);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (let attempt = 0; ; attempt++) {
        try {
            fs.symlinkSync(mine, file);
            break;
        } catch (e) {
            if (errorCode(e) !== 'EEXIST') throw e;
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
                if (errorCode(probeErr) === 'ENOENT') reclaimed = true;
            }
            if (reclaimed) continue;
            if (attempt >= 100) throw conflict(msg('notes.locked', file), 'locked');
            await delay(30);
        }
    }
    try { return update(); }
    finally {
        try {
            if (fs.readlinkSync(file) === mine) fs.unlinkSync(file);
        } catch (e) {
            if (errorCode(e) !== 'ENOENT') throw e;
        }
    }
}

export function readLegacy(file: string): ReviewNote[] {
    let source;
    try { source = fs.readFileSync(file, 'utf8'); }
    catch (e) { if (errorCode(e) === 'ENOENT') return []; throw e; }
    const rows = JSON.parse(source);
    if (!Array.isArray(rows)) throw new Error(msg('notes.array'));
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
        if (seen.has(note.id)) throw new Error(msg('notes.duplicate') + note.id);
        seen.add(note.id);
        return note;
    });
}

const storeDir = (root: string) => path.join(root, '.video-kit', 'review-notes');
export function reviewerFile(root: string, page: string, round: number, role?: string) {
    if (!role) return legacyFile(root);
    const slug = role.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 36) || 'agent';
    const author = slug + '-' + sha(role);
    return path.join(storeDir(root), sha(page), 'r' + round, author + '.json');
}
function readBatch(file: string): ReviewNote[] {
    const batch = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(batch.notes)) throw new Error(msg('notes.missing') + file);
    return batch.notes.map((n: ReviewNote) => ({ ...n, page: batch.page, round: batch.round, ...(batch.role && {role:batch.role}) }));
}
// A running older Vite process can serve these static files until it reloads its plugin.
// The catalog contains paths only. The review text stays in its author's file.
export function updateCatalog(root: string) {
    const dir = storeDir(root);
    if (!fs.existsSync(dir)) return;
    const files = fs.readdirSync(dir, {recursive:true, encoding:'utf8'}).filter(f => f.endsWith('.json')).sort();
    const catalog: Record<string, string[]> = {};
    for (const f of files) {
        const [cut, round] = f.split(path.sep);
        const key = cut + '/' + round;
        (catalog[key] ??= []).push(f.split(path.sep).join('/'));
    }
    writeJsonAtomic(path.join(root, '.video-kit', 'review-catalog.json'), catalog);
}
function writeBatch(file: string, page: string, round: number, role: string | undefined, rows: ReviewNote[]) {
    fs.mkdirSync(path.dirname(file), {recursive:true});
    writeJsonAtomic(file, { page, round, ...(role && {role}), notes: rows.map(({page, round, role, ...n}) => n) });
}
export function readNotes(root: string, page?: string, round?: number) {
    const dir = page == null ? storeDir(root) : path.join(storeDir(root), sha(page), 'r' + round);
    const rows = fs.existsSync(dir)
        ? fs.readdirSync(dir, {recursive:true, encoding:'utf8'}).filter(f => f.endsWith('.json')).flatMap(f => readBatch(path.join(dir, f))) : [];
    const ids = new Set(rows.map(n => n.id));
    return rows.concat(readLegacy(legacyFile(root)).filter(n => !ids.has(n.id) && (page == null || (n.page === page && n.round === round))));
}

// Keep the established file as the owner's store: already-running servers and
// older project scripts read it directly. Each agent writes only its own batch.
export function migrateNotes(root: string) {
    const file = legacyFile(root);
    const legacy = readLegacy(file);
    const owners = new Map(legacy.filter(n => !n.role).map(n => [n.id, n]));
    const agents = new Map<string, Map<string, ReviewNote>>();
    for (const n of legacy.filter(n => n.role)) {
        const dest = reviewerFile(root, n.page, n.round, n.role);
        if (!agents.has(dest)) agents.set(dest, new Map((fs.existsSync(dest) ? readBatch(dest) : []).map(x => [x.id,x])));
        if (!agents.get(dest)!.has(n.id)) agents.get(dest)!.set(n.id,n);
    }
    const dir = storeDir(root);
    const splitOwners = fs.existsSync(dir)
        ? fs.readdirSync(dir, {recursive:true, encoding:'utf8'}).filter(f => path.basename(f) === 'owner.json') : [];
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
const short = (v: unknown, n = 400) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined);
const pick = (o: unknown, keys: string[], n?: number) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return undefined;
    const out: Record<string, string> = {};
    for (const k of keys) { const v = short(Reflect.get(o, k), n); if (v) out[k] = v; }
    return Object.keys(out).length ? out : undefined;
};
function cleanAnchor(n: DraftNote) {
    const out: Anchor = {};
    if (n.to != null) {
        if (!Number.isFinite(n.to) || n.to <= n.t) throw new Error(msg('notes.to'));
        out.to = n.to;
    }
    if (n.ctx != null) {
        if (typeof n.ctx !== 'object' || Array.isArray(n.ctx)) throw new Error(msg('notes.ctx'));
        const ctx = { chapter: short(n.ctx.chapter, 80), sub: short(n.ctx.sub, 200), shot: pick(n.ctx.shot, ['id', 'label', 'source', 'ref', 'role', 'idScope']),
            voice: pick(n.ctx.voice, ['id', 'text', 'source']), target: pick(n.ctx.target, ['track', 'kind', 'id', 'label', 'source', 'ref', 'role', 'idScope']) };
        for (const k of Object.keys(ctx) as (keyof typeof ctx)[]) if (ctx[k] === undefined) delete ctx[k];
        if (Object.keys(ctx).length) out.ctx = ctx;
    }
    if (n.region != null) {
        const r = n.region, unit = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1;
        if (!r || typeof r !== 'object' || ![r.x, r.y, r.w, r.h].every(unit) || !(r.w > 0) || !(r.h > 0) || r.x + r.w > 1.0001 || r.y + r.h > 1.0001) throw new Error(msg('notes.bounds'));
        const round4 = (v: number) => Math.round(v * 10000) / 10000;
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
function cleanEdit(e: Edit, note: DraftNote): Edit {
    if (!e || typeof e !== 'object' || Array.isArray(e)) throw new Error(msg('edit.object'));
    const id = (v: unknown) => { const s = short(v, 120); if (!s) throw new Error(msg('edit.track')); return s; };
    const source = short(e.source, 300);
    const base = <T extends Edit,>(edit: T) => ({ ...edit, ...(source && { source }) });
    if (e.type === 'text') {
        if (typeof e.to !== 'string' || !e.to.trim() || typeof e.from !== 'string') throw new Error(msg('edit.words'));
        if (e.to.trim() === e.from.trim()) throw new Error(msg('edit.same'));
        return base({ type: e.type, track: id(e.track), id: id(e.id), from: e.from.slice(0, 2000), to: e.to.trim().slice(0, 2000) });
    }
    if (e.type === 'timing') {
        const edge = (v: TimeChange | undefined) => {
            if (v == null) return undefined;
            if (!Number.isFinite(v.from) || !Number.isFinite(v.to) || v.from < 0 || v.to < 0 || v.from === v.to) throw new Error(msg('edit.times'));
            return { from: v.from, to: v.to };
        };
        const start = edge(e.start), end = edge(e.end);
        if (!start && !end) throw new Error(msg('edit.edges'));
        if ((start?.to ?? start?.from ?? -Infinity) >= (end?.to ?? Infinity)) throw new Error(msg('edit.order'));
        return base({ type: e.type, track: id(e.track), id: id(e.id), ...(start && { start }), ...(end && { end }) });
    }
    if (e.type === 'gap') {
        if (!Number.isFinite(e.delta) || e.delta === 0 || Math.abs(e.delta) > 10) throw new Error(msg('edit.gapRange'));
        return base({ type: e.type, after: id(e.after), delta: Math.round(e.delta * 1000) / 1000 });
    }
    if (e.type === 'gain') {
        if (!['music', 'voice'].includes(e.track)) throw new Error(msg('edit.gainTrack'));
        if (!Number.isFinite(e.db) || e.db === 0 || Math.abs(e.db) > 24) throw new Error(msg('edit.gainRange'));
        if (note.to == null || !(note.to > note.t)) throw new Error(msg('edit.interval'));
        return base({ type: e.type, track: e.track, db: Math.round(e.db * 10) / 10 });
    }
    throw new Error(msg('edit.unknown') + (e as { type: unknown }).type);
}

function fallbackNoteId(base: unknown[], anchor: Anchor, byId: ReadonlyMap<string, ReviewNote>) {
    const target = noteClipTarget(anchor);
    if (!target) return sha(base);
    // Earlier imports without ctx.target used the plain note ID. Reuse it only for
    // the same clip so retries keep their original ID and content conflict checks.
    if (!anchor.ctx?.target) {
        const legacy = byId.get(sha(base));
        if (legacy && !legacy.ctx?.target) {
            const old = noteClipTarget(legacy);
            if (old && old.track === target.track && old.id === target.id) return legacy.id;
        }
    }
    return sha([...base, target.ref || [target.track, target.kind, target.id]]);
}

function cleanNote(n: DraftNote, page: string, round: number, role: string | undefined, byId: ReadonlyMap<string, ReviewNote>): ReviewNote {
    if (!n || !Number.isFinite(n.t) || n.t < 0 || typeof n.text !== 'string' || !n.text.trim()) throw new Error(msg('notes.required'));
    if (n.audio != null && typeof n.audio !== 'string') throw new Error(msg('notes.audio'));
    if (n.id != null && (typeof n.id !== 'string' || !n.id.trim())) throw new Error(msg('notes.id'));
    if (n.role != null && role != null && n.role !== role) throw new Error(msg('notes.role'));
    role = n.role ?? role;
    if (role != null && (typeof role !== 'string' || !role.trim())) throw new Error(msg('notes.roleType'));
    role = role?.trim();
    if (n.edited != null && (typeof n.edited !== 'string' || !isStamp(n.edited))) throw new Error(msg('notes.edited'));
    const anchor = cleanAnchor(n);
    const id = n.id ?? fallbackNoteId([page, round, role, n.t, n.text, n.audio], anchor, byId);
    return { id, page, round, t: n.t, text: n.text, ...(role && { role }), ...(n.audio && { audio: n.audio }), ...anchor,
        // Undoing a delete brings the stamp back, so the answer to that wording counts again. Agent notes are never edited.
        ...(n.edited && !role && { edited: n.edited }), at: new Date().toISOString() };
}

function isStamp(v: string) {
    const ms = Date.parse(v);
    return Number.isFinite(ms) && new Date(ms).toISOString() === v;
}

/** What an edit can change, with the text trimmed: opening a note and saving it as it was must not reopen it. */
const content = ({ t, text, to, ctx, region, edit, audio }: DraftNote) => ({ t, text: text.trim(), to, ctx, region, edit, audio });

function editNote(old: ReviewNote, draft: DraftNote): ReviewNote {
    const { page, round, id } = old;
    if ((draft.id != null && draft.id !== id) || (draft.page != null && draft.page !== page) || (draft.round != null && draft.round !== round)) throw new Error(msg('notes.mismatch'));
    // The mix that was playing when the note was written is not something the reviewer edits.
    const next = cleanNote({ ...draft, id, audio: old.audio, edited: undefined }, page, round, undefined, new Map());
    // Notes saved through an older server were never cleaned, so the draft may match only as it was sent.
    if ([next, { ...draft, audio: old.audio }].some(n => isDeepStrictEqual(content(old), content(n)))) return old;
    // The stamp names this version of the note, so it has to move even when two edits share a millisecond.
    const edited = new Date(Math.max(Date.now(), (Date.parse(old.edited ?? '') || 0) + 1)).toISOString();
    return { ...next, text: next.text.trim(), at: old.at, edited };
}

/** `notes`: what an append or update stored, so that the page can tell it from what it reads back a moment later. */
export function applyNotes(root: string, { page, round, action, notes, role, id, note: draft, seen }: NoteUpdate) {
    if (typeof page !== 'string' || !Number.isSafeInteger(round) || round < 0) throw new Error(msg('notes.cut'));
    if (round !== currentRound(root, page)) throw conflict(msg('notes.ended'), 'round');
    migrateNotes(root);
    role = role?.trim() || undefined;
    const file = reviewerFile(root, page, round, role);
    const all = role ? (fs.existsSync(file) ? readBatch(file) : []) : readLegacy(file);
    const byId = new Map(all.map(n => [n.id, n]));
    let changed = 0;
    const stored: ReviewNote[] = [];
    if (action === 'append') {
        if (!Array.isArray(notes)) throw new Error(msg('notes.batch'));
        for (const n of notes) {
            if ((n?.page != null && n.page !== page) || (n?.round != null && n.round !== round)) throw new Error(msg('notes.mismatch'));
            if (n?.role != null && n.role !== role) throw new Error(msg('notes.singleRole'));
            const note = cleanNote(n, page, round, role, byId);
            const old = byId.get(note.id);
            const anchors = (x: ReviewNote) => JSON.stringify([x.to ?? null, x.ctx ?? null, x.region ?? null, x.edit ?? null]);
            if (old && (['page', 'round', 'role', 't', 'text', 'audio'].some(k => old[k as keyof ReviewNote] !== note[k as keyof ReviewNote]) || anchors(old) !== anchors(note))) throw conflict(msg('notes.used') + note.id, 'used');
            if (!old) { byId.set(note.id, note); changed++; }
            stored.push(old ?? note);
        }
    } else if (action === 'delete') {
        if (typeof id !== 'string' || !id) throw new Error(msg('notes.deleteId'));
        const old = byId.get(id);
        if (old && (old.page !== page || old.round !== round)) throw conflict(msg('notes.wrongRound'), 'round');
        if (old && seen != null && seen !== (old.edited ?? '')) throw conflict(msg('notes.stale'), 'stale');
        if (byId.delete(id)) changed++;
    } else if (action === 'update') {
        if (typeof id !== 'string' || !id || !draft || typeof draft !== 'object') throw new Error(msg('notes.updateId'));
        const old = byId.get(id);
        if (role || draft.role || (!old && readNotes(root, page, round).some(n => n.id === id))) throw Object.assign(new Error(msg('notes.agentOnly')), { status: 403, code: 'owner' satisfies NoteErrorCode });
        if (!old) throw conflict(msg('notes.gone'), 'gone');
        if (old.page !== page || old.round !== round) throw conflict(msg('notes.wrongRound'), 'round');
        if ((seen ?? '') !== (old.edited ?? '')) throw conflict(msg('notes.stale'), 'stale');
        const next = editNote(old, draft);
        if (next !== old) { byId.set(id, next); changed++; }
        stored.push(next);
    } else throw conflict(msg('notes.refresh'));   // no code: this is how a page tells an older server (see NoteErrorCode)
    const creating = !fs.existsSync(file);
    if (changed || (action === 'append' && creating)) {
        if (role) writeBatch(file, page, round, role, [...byId.values()]);
        else writeJsonAtomic(file, [...byId.values()]);
    }
    if (role && creating && action === 'append') updateCatalog(root);
    return { changed, notes: stored };
}
