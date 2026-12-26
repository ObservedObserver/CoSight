/**
 * film.json on disk. Every change goes through edit(): the CLI and the page share its lock, its log and its undo.
 * Each edit leaves a receipt in .video-kit/edits/. A copy of the last known document sits beside them, so a change
 * made by hand in between becomes a receipt too and can be undone like the rest.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CutDoc, CutOp, CutOutcome, CutReceipt } from '../../types/cut.js';
import { applyOps, changesOf, CutError, format, resolveCut, revert, same, validate, valuesAt } from '../../templates/vk-cut.mjs';
import { errorMessage } from './errors.mjs';
import { withReviewLock } from './review-notes.mjs';

export const CUT_FILE = 'film.json';
export const cutFile = (root: string) => path.join(root, CUT_FILE);
export const hasCut = (root: string) => fs.existsSync(cutFile(root));
const editsDir = (root: string) => path.join(root, '.video-kit', 'edits');
const lastFile = (root: string) => path.join(editsDir(root), 'last.json');
const hash = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);

function put(file: string, text: string) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
}
function parse(text: string, name: string): CutDoc {
    let doc;
    try { doc = JSON.parse(text); } catch (e) { throw new CutError('schema', `${name} is not valid JSON: ${errorMessage(e)}. Fix it, or go back to the last good version with vk cut restore`); }
    return validate(doc);
}
/** Every time in the file is a number of frames. Another rate would move each cut to other words. */
function sameRate(root: string, doc: CutDoc) {
    let was: number | undefined;
    try { was = JSON.parse(fs.readFileSync(lastFile(root), 'utf8')).fps; } catch { return; }
    if (was !== undefined && was !== doc.fps) throw new CutError('fps', `"fps" was changed from ${was} to ${doc.fps}, and every time in ${CUT_FILE} counts frames, so each cut would land on other words. Set it back to ${was}. For another rate start a new film with vk cut new FOLDER --fps ${doc.fps}`);
}
export function readCut(root: string): CutDoc {
    if (!hasCut(root)) throw new CutError('missing', fs.existsSync(lastFile(root)) ? `${CUT_FILE} is gone from ${root}. vk cut restore brings back the last version` : `there is no ${CUT_FILE} in ${root}: start with vk cut new FOLDER, or pass --project`);
    const doc = parse(fs.readFileSync(cutFile(root), 'utf8'), CUT_FILE);
    sameRate(root, doc);
    return doc;
}
export function receipts(root: string): CutReceipt[] {
    let names: string[] = [];
    try { names = fs.readdirSync(editsDir(root)); } catch {}
    const all = names.filter(n => /^e\d+\.json$/.test(n)).sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1))).flatMap((n): CutReceipt[] => {
        try { return [JSON.parse(fs.readFileSync(path.join(editsDir(root), n), 'utf8'))]; } catch (e) {
            // one damaged entry must not stop all work; its number stays taken
            console.error(`warning: ${path.join(editsDir(root), n)} cannot be read (${errorMessage(e)}), so that edit cannot be undone`);
            return [{ id: n.slice(0, -5), at: new Date(0).toISOString(), by: '?', label: 'unreadable', lost: true, changes: [], order: [], frames: [0, 0], sha: '' }];
        }
    });
    // an edit is undone while an undo of it stands, and an undo stands until it is undone itself
    const by = new Map<string, string>();
    for (const r of [...all].reverse()) if (r.undoes && !r.lost && !by.has(r.id)) by.set(r.undoes, r.id);
    return all.map(({ undone: _, ...r }) => (r.lost ? { ...r, undone: 'never saved' } : by.has(r.id) ? { ...r, undone: by.get(r.id) } : r));
}
const saveReceipt = (root: string, { undone: _, ...r }: CutReceipt) => put(path.join(editsDir(root), r.id + '.json'), JSON.stringify(r, null, 1));

export function createCut(root: string, doc: CutDoc) {
    if (hasCut(root)) throw new CutError('exists', `${cutFile(root)} already exists`);
    if (fs.existsSync(lastFile(root))) throw new CutError('exists', `a film was cut here before and its last version is still there. vk cut restore brings it back. To start over, use another folder`);
    fs.mkdirSync(editsDir(root), { recursive: true });
    const text = format(validate(doc));
    put(cutFile(root), text);
    put(lastFile(root), text);
}

/** Put the last document an edit wrote back. The one it replaces is kept beside it. */
export async function restoreCut(root: string) {
    return withReviewLock(root, () => {
        let last: string;
        try { last = fs.readFileSync(lastFile(root), 'utf8'); } catch { throw new CutError('ref', 'there is no earlier version to go back to'); }
        parse(last, 'the last saved cut');
        const now = hasCut(root) ? fs.readFileSync(cutFile(root), 'utf8') : null, kept = path.join(root, `film.replaced-${Date.now()}.json`);
        if (now === last) return null;
        if (now !== null) put(kept, now);
        put(cutFile(root), last);
        return now === null ? cutFile(root) : kept;
    });
}

export interface EditRequest {
    ops?: CutOp | CutOp[];
    /** Receipt to take back, or true for the latest one. */
    undo?: string | true;
    /** Work it out and write nothing. */
    plan?: boolean;
    /** Values the caller saw (path → value). The edit is refused when one has changed. */
    expect?: Record<string, unknown>;
    by?: string;
    label?: string;
}
export type EditResult = CutOutcome & { receipt: CutReceipt | null };

export async function edit(root: string, { ops, undo, plan = false, expect, by = 'agent', label }: EditRequest): Promise<EditResult> {
    if (!hasCut(root)) readCut(root);   // explains itself, before a lock file is created
    return withReviewLock(root, () => {
        for (let left = 5; ; left--) { const r = attempt(!left); if (r) return r; }
    });
    /** null when film.json was saved by someone else in the meantime: then everything is worked out again from that. */
    function attempt(final: boolean): EditResult | null {
        const text = fs.readFileSync(cutFile(root), 'utf8'), doc = parse(text, CUT_FILE), log = receipts(root);
        sameRate(root, doc);
        let n = log.length ? parseInt(log.at(-1)!.id.slice(1)) : 0;
        const stamp = () => ({ id: 'e' + String(++n).padStart(4, '0'), at: new Date().toISOString() });
        let last: string | null = null;
        try { last = fs.readFileSync(lastFile(root), 'utf8'); } catch {}
        // a crash after the receipt and before the film: the change it describes never happened
        const newest = log.at(-1);
        if (newest && last === text && newest.sha !== hash(text) && !newest.undone) {
            if (!plan) saveReceipt(root, { ...newest, lost: true });
            newest.undone = 'never saved';
            const undid = log.find(r => r.undone === newest.id);
            if (undid) delete undid.undone;
        }
        // a crash after the film and before the copy kept of it: nothing was changed by hand
        if (last !== null && last !== text && newest?.sha === hash(text)) { last = text; if (!plan) put(lastFile(root), text); }
        if (last !== null && last !== text) {
            const old = parse(last, 'the last saved cut'), diff = changesOf(old, doc);
            if (diff.changes.length || diff.order.length) {
                const receipt: CutReceipt = { ...stamp(), by: 'file', outside: true, ...diff, frames: [resolveCut(old).frames, resolveCut(doc).frames], sha: hash(text) };
                log.push(receipt);
                if (!plan) { saveReceipt(root, receipt); put(lastFile(root), text); }
            }
        }
        if (expect) {
            const now = valuesAt(doc, Object.keys(expect)), clash = Object.keys(expect).filter(p => !same(now[p], expect[p]));
            if (clash.length) throw new CutError('conflict', `someone else changed ${clash.join(', ')} meanwhile`, clash.map(p => ({ path: p, expected: expect[p], now: now[p] })));
        }
        let old: CutReceipt | undefined;
        if (undo) {
            old = undo === true ? log.filter(r => !r.undone && !r.undoes).at(-1) : log.find(r => r.id === undo);
            if (!old) throw new CutError('ref', undo === true ? 'nothing to undo' : `no edit ${undo}, see vk cut log`);
            // several people share a cut: taking back "the latest" must not take back someone else's
            if (undo === true && old.by !== by) {
                const mine = log.filter(r => !r.undone && !r.undoes && r.by === by).at(-1);
                throw new CutError('ref', `the latest edit, ${old.id}, was made ${old.outside ? 'in film.json by hand' : `by ${old.by}`}. To take it back: vk cut undo ${old.id}.${mine ? ` Your own latest is ${mine.id}` : ''}`);
            }
            if (old.undone) throw new CutError('ref', `${old.id} was already undone by ${old.undone}`);
        }
        let out: CutOutcome;
        try { out = old ? revert(doc, old) : applyOps(doc, ops ?? []); } catch (e) {
            if (!old || !(e instanceof CutError) || e.code !== 'changed-since') throw e;
            const clash = e.data as { path: string }[] | undefined, paths = new Set(clash?.map(c => c.path)), tracks = new Set(clash ? [] : old.order.map(o => o.track));
            const later = log.slice(log.indexOf(old) + 1).filter(r => !r.undone && (r.changes.some(c => paths.has(c.path)) || r.order.some(o => tracks.has(o.track))));
            throw new CutError(e.code, `${e.message}${later.length ? ` (${later.map(r => `${r.id} by ${r.by}`).join(', ')}, latest last)` : ''}`, e.data);
        }
        if (plan || (!out.changes.length && !out.order.length)) return { ...out, receipt: null };
        if (!final && fs.readFileSync(cutFile(root), 'utf8') !== text) return null;
        const next = format(out.doc);
        const receipt: CutReceipt = { ...stamp(), by, ...(label && { label }), ...(old ? { undoes: old.id } : { ops: [ops ?? []].flat() }),
            changes: out.changes, order: out.order, frames: [out.before.frames, out.after.frames], sha: hash(next) };
        fs.mkdirSync(editsDir(root), { recursive: true });
        // receipt first: a crash in between leaves a log entry whose change is missing, never a change nobody recorded
        saveReceipt(root, receipt);
        put(cutFile(root), next);
        put(lastFile(root), next);
        return { ...out, receipt };
    }
}
