/**
 * film.json: a cut made of footage. Every time is a whole number of frames at the film's own rate, so nothing is
 * rounded twice. `in`, `out` and `src` count frames from the start of a source file, `at` and `frames` count film frames.
 */
export interface CutMedia {
    /** Absolute, or relative to the project. The file is only ever read. */
    file: string;
    /** Length of the file in film-rate frames. */
    frames: number;
    kind: 'video' | 'audio';
    /** What the file was when it was imported (size and a sample of its content), so another file at its path is noticed. */
    mark?: string;
    /** Which of the file's sound tracks to use, from 1. The first with sound in it by default. */
    track?: number;
    lang?: string;
    /** Corrections to the transcript, heard → right. Applied wherever the words are used. */
    fix?: Record<string, string>;
    /** dB on top of the automatic level. */
    gain?: number;
    note?: string;
}
/** A place in the film: a frame, the edge of a clip, or the moment a source frame plays. */
export type Moment = number | ClipMoment | SourceMoment;
export interface ClipMoment { clip: string; edge?: 'start' | 'end'; offset?: number }
/**
 * Stays with what is said: it follows that source frame wherever the cut puts it. `clip` names the clip it belongs to, so
 * the same words used elsewhere in the film never attract it. `mid` is the middle of the word: while that is still in the
 * cut the word counts as said, even when a few frames of it were cut.
 */
export interface SourceMoment { media: string; src: number; mid?: number; clip?: string; offset?: number }

export interface CutClip {
    id: string;
    media?: string;
    in?: number;
    out?: number;
    speed?: number;
    /** A component exported from src/graphics.tsx, or a line of text drawn by the kit. */
    graphic?: string;
    text?: string;
    props?: Record<string, unknown>;
    /** Length of a graphic, in frames. */
    frames?: number;
    /** Where a clip off the main track starts, and optionally where it ends. */
    at?: Moment;
    to?: Moment;
    /** Named moments inside a graphic. The component gets them as `cues`, in seconds from its start. */
    cues?: Record<string, Moment>;
    zoom?: number;
    /** Centre of the zoom as fractions of the picture, [0.5, 0.5] by default. */
    focus?: [number, number];
    fit?: 'contain' | 'cover';
    /** Where footage sits, as fractions of the frame [x, y, w, h]. The whole frame by default. */
    box?: [number, number, number, number];
    /** While this cover plays, keep the main picture in a corner. */
    inset?: { corner: 'tl' | 'tr' | 'bl' | 'br'; size: number };
    gain?: number;
    mute?: boolean;
    /** Frames by which the sound starts before the picture and ends after it (J-cut and L-cut). May be negative. */
    lead?: number;
    tail?: number;
    fadeIn?: number;
    fadeOut?: number;
    /** dB a sound drops while someone on the main track is speaking. */
    duck?: number;
    loop?: boolean;
    /** This clip is a further piece of the clip of that name, left when words were taken out of it. */
    part?: string;
    note?: string;
}
export type TrackKind = 'main' | 'cover' | 'graphic' | 'sound';
export interface CutTrack { id: string; kind: TrackKind; clips: CutClip[] }
export interface CutDoc {
    schema: 1;
    fps: number;
    width: number;
    height: number;
    captions?: { burn?: boolean; size?: number; pos?: 'bottom' | 'top' };
    media: Record<string, CutMedia>;
    tracks: CutTrack[];
}
export interface PlacedClip extends CutClip { ref: string; track: string; kind: TrackKind; start: number; end: number;
    /** `cues` in film frames from the start of the clip. */
    beats?: Record<string, number>;
    /** Film frames between which its sound is heard, with lead and tail as far as there is room for them. */
    heard: [number, number];
    /** Frames that do not fit before the film ends. */
    over?: number;
}
export type CutProblem = { ref: string; cue?: string; code: 'detached' | 'late-start' | 'cut-short' | 'past-end' | 'cue-lost' | 'cue-outside' | 'lead-lost'; message: string };
export interface ResolvedCut { frames: number; clips: PlacedClip[]; problems: CutProblem[] }

export type CutOp =
    | { op: 'insert'; track: string; clip: CutClip; after?: string; before?: string }
    | { op: 'remove'; clip: string }
    | { op: 'move'; clip: string; after?: string; before?: string }
    | { op: 'trim'; clip: string; edge: 'in' | 'out'; by?: number; to?: number }
    | { op: 'roll'; clip: string; by: number }
    | { op: 'slip'; clip: string; by: number }
    | { op: 'split'; clip: string; src: number; id?: string }
    | { op: 'cutout'; clip: string; from: number; to: number }
    | { op: 'set'; clip: string; key: string; value: unknown }
    | { op: 'media'; id: string; media: CutMedia | null }
    | { op: 'setMedia'; id: string; key: string; value: unknown }
    | { op: 'fix'; id: string; heard: string; right: string | null }
    | { op: 'film'; key: string; value: unknown };
export interface CutChange { path: string; before: unknown; after: unknown }
export interface OrderChange { track: string; before: string[]; after: string[] }
export interface CutOutcome { doc: CutDoc; changes: CutChange[]; order: OrderChange[]; before: ResolvedCut; after: ResolvedCut }
export interface CutReceipt {
    id: string; at: string; by: string;
    ops?: CutOp[]; undoes?: string; undone?: string; lost?: boolean; outside?: boolean; label?: string;
    changes: CutChange[]; order: OrderChange[]; frames: [number, number]; sha: string;
}
