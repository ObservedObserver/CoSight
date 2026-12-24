import { errorCode } from './errors.mjs';
import type { Resolution, ReviewNote } from '../../types/review.js';
/**
 * What the agent did about each review note: the other half of the notes loop. The reviewer writes notes on the page
 * (review-notes.mjs); the agent answers each one with `vk notes --resolve`, and the page shows the answer beside the
 * note and, in the next round, in "上一轮的处理结果" so the reviewer can check every point against the new picture.
 *
 * Stored apart from the notes, per cut, in .video-kit/review-status/<cut>.json: { [noteId]: { status, reply, by, at, rev } }.
 * An answer belongs to the wording it was given for (`rev`). Editing the note leaves this file alone; readers go through
 * `withAnswers`, which stops counting the answer.
 * The page never writes here (there is no HTTP route for it); only the CLI does.
 */
import fs from 'node:fs';
import path from 'node:path';
import { sha, tc, writeJsonAtomic } from './core.mjs';
import { readNotes } from './review-notes.mjs';
import { rounds } from './review-rounds.mjs';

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

// Answers from before `rev` existed can only be placed by time.
const answers = (r: Resolution, edited = '') => (r.rev == null ? !edited || r.at > edited : r.rev === edited);

/** Notes with the agent's answer attached: `resolution` while it counts, `superseded` once the note was edited after it. */
export function withAnswers(root: string, notes: ReviewNote[]): ReviewNote[] {
    const cuts = new Map<string, Record<string, Resolution>>();
    return notes.map(n => {
        if (!cuts.has(n.page)) cuts.set(n.page, readStatus(root, n.page));
        const answer = cuts.get(n.page)![n.id];
        return answer ? { ...n, [answers(answer, n.edited) ? 'resolution' : 'superseded']: answer } : n;
    });
}

/** Notes of one round with their answers (see withAnswers). */
export const notesWithStatus = (root: string, page: string, round: number) => withAnswers(root, readNotes(root, page, round));

/** Notes the round before the current one left without an answer that counts: written, or edited after their answer, as it ended. */
export function unansweredBefore(root: string, page: string) {
    const now = rounds(root, page).at(-1);
    return now && !now.cleared ? notesWithStatus(root, page, now.id - 1).filter(n => !n.resolution) : [];
}

/** `ref` is a note id or the start of one (at least 4 characters), looked up in this cut's notes of every round. */
export function findNote(root: string, page: string, ref: string) {
    const all = readNotes(root).filter(n => n.page === page);
    const hits = all.filter(n => n.id === ref || (ref.length >= 4 && n.id.startsWith(ref)));
    if (!hits.length) throw new Error('Note not found: ' + ref);
    if (hits.length > 1) throw new Error(`“${ref}” matches ${hits.length} notes. Add more characters to the ID.`);
    return hits[0];
}

export function resolveNote(root: string, page: string, ref: string, { status, reply = '', by = 'agent', seen }: { status: string; reply?: string; by?: string; seen?: string }) {
    if (!Object.hasOwn(STATUSES, status)) throw new Error('--as must be one of ' + Object.keys(STATUSES).join(' | '));
    if (status !== 'done' && status !== 'open' && !String(reply).trim()) throw new Error('Use --reply to explain a decline or ask a question');
    const note = findNote(root, page, ref), target = file(root, page), notes = readStatus(root, page);
    // The agent may have read the note before the edit. It must not close wording it never saw, nor take back an answer to it.
    if (note.edited && seen !== note.edited) {
        throw new Error(`Note ${note.id.slice(0, 8)} was edited. It now reads: ${tc(note.t)}${note.to ? '–' + tc(note.to) : ''} “${note.text}”. Check your work against it (vk notes shows it in full), then add --seen ${note.edited}`);
    }
    if (status === 'open') delete notes[note.id];
    else notes[note.id] = { status, ...(String(reply).trim() && { reply: String(reply).trim().slice(0, 2000) }), by: String(by), at: new Date().toISOString(), rev: note.edited ?? '' };
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeJsonAtomic(target, { page, notes });
    return { note, resolution: notes[note.id] || null };
}
