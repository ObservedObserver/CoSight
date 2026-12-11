import vo from './vo.json';

/**
 * The narration, line by line, on the film clock. Shots take their timing from here (`at('l2')`), so when the voice
 * is recorded and this table is replaced with the real times, the picture follows without edits to the scenes.
 * `file` is the line's audio clip, relative to the project; empty until there is a recording.
 */
export type VoiceLine = { id: string; text: string; start: number; end: number; file: string };
export const LINES = vo.lines as VoiceLine[];
/** True while the times are an estimate (no recording yet); the review page labels the lane accordingly. */
export const VO_ESTIMATED = vo.estimated === true;
export const VO_TOTAL = vo.total as number;

const byId: Record<string, VoiceLine> = Object.fromEntries(LINES.map((l) => [l.id, l]));
/** Start of a line in seconds; throws on an unknown id, so a renamed line never silently moves a cut. */
export function at(id: string) {
    const line = byId[id];
    if (!line) throw new Error(`no voice line ${id}`);
    return line.start;
}
