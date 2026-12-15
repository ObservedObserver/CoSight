import { errorCode } from './errors.mjs';
import type { Resolution } from '../../types/review.js';
/**
 * What the agent did about each review note: the other half of the notes loop. The reviewer writes notes on the page
 * (review-notes.mjs); the agent answers each one with `vk notes --resolve`, and the page shows the answer beside the
 * note and, in the next round, in "上一轮的处理结果" so the reviewer can check every point against the new picture.
 *
 * Stored apart from the notes, per cut, in .video-kit/review-status/<cut>.json: { [noteId]: { status, reply, by, at } }.
 * The page never writes here (there is no HTTP route for it); only the CLI does.
 */
import fs from 'node:fs';
import path from 'node:path';
import { sha, writeJsonAtomic } from './core.mjs';
import { readNotes } from './review-notes.mjs';

export const STATUSES: Record<string, string> = {
    done: 'Done',
    declined: 'Declined',
    question: 'Needs input',
    open: 'Open',
};
const file = (root: string, page: string) => path.join(root, '.video-kit', 'review-status', sha(page) + '.json');

export function readStatus(root: string, page: string): Record<string, Resolution> {
    try { return JSON.parse(fs.readFileSync(file(root, page), 'utf8')).notes || {}; }
    catch (e) { if (errorCode(e) === 'ENOENT') return {}; throw e; }
}

/** Notes of one round with the agent's answer attached as `resolution` (absent while unanswered). */
export function notesWithStatus(root: string, page: string, round: number) {
    const status = readStatus(root, page);
    return readNotes(root, page, round).map(n => (status[n.id] ? { ...n, resolution: status[n.id] } : n));
}

/** `ref` is a note id or the start of one (at least 4 characters), looked up in this cut's notes of every round. */
export function findNote(root: string, page: string, ref: string) {
    const all = readNotes(root).filter(n => n.page === page);
    const hits = all.filter(n => n.id === ref || (ref.length >= 4 && n.id.startsWith(ref)));
    if (!hits.length) throw new Error('Note not found: ' + ref);
    if (hits.length > 1) throw new Error(`“${ref}” matches ${hits.length} notes. Add more characters to the ID.`);
    return hits[0];
}

export function resolveNote(root: string, page: string, ref: string, { status, reply = '', by = 'agent' }: { status: string; reply?: string; by?: string }) {
    if (!Object.hasOwn(STATUSES, status)) throw new Error('--as must be one of ' + Object.keys(STATUSES).join(' | '));
    if (status !== 'done' && status !== 'open' && !String(reply).trim()) throw new Error('Use --reply to explain a decline or ask a question');
    const note = findNote(root, page, ref), target = file(root, page), notes = readStatus(root, page);
    if (status === 'open') delete notes[note.id];
    else notes[note.id] = { status, ...(String(reply).trim() && { reply: String(reply).trim().slice(0, 2000) }), by: String(by), at: new Date().toISOString() };
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeJsonAtomic(target, { page, notes });
    return { note, resolution: notes[note.id] || null };
}
