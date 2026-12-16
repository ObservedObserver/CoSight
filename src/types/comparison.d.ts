import type { Clip, Box } from './review.js';

export interface CheckpointAudio { src: string; file: string }
export interface CheckpointRef {
    at: string; reason?: string; page?: string; round?: number; audio?: CheckpointAudio;
}
export interface Checkpoint {
    schema: number; id: string; at: string; cloned: boolean; files: number; refs: CheckpointRef[];
    ref?: CheckpointRef;
}
export interface Structure {
    ok?: boolean;
    reason?: string;
    duration?: number;
    tracks: Record<string, Clip[]>;
}
export interface Fingerprint {
    version: number; rate: number; w: number; h: number; frames: number;
    duration: number; size: number[]; cuts: number[];
    errors: { t: number; text: string }[];
    data: Buffer; soft: Uint8Array; softRects: Record<number, number[]>;
    structure?: Structure;
}
export type Segment = { by?: string } & (
    | { kind: 'added'; a: null; b: number[] }
    | { kind: 'removed'; a: number[]; b: null }
    | { kind: 'same' | 'retimed' | 'replaced'; a: number[]; b: number[] }
);
export interface Change {
    kind: string; what: string; b: number[]; a?: number[]; track?: string;
    id?: string; ids?: string[]; before?: string; after?: string; db?: number; delta?: number;
}
export interface PictureRun {
    first: number; last: number; sum: number; n: number; peak: number;
    approx: boolean; mask: Uint8Array; frames: number[][];
}
export interface Picture {
    b: number[]; score: number; peak: number; regions: Box[]; approx?: boolean;
}
export interface AudioChange { b: number[]; a: number[]; what: string; db: number; background?: boolean }
export interface Hunk {
    id: string; b: number[]; a: number[]; kinds: string[]; details: Change[];
    targets: { shots: string[]; voice: string[]; chapter: string };
    score?: number; peak?: number; regions?: Box[]; approx?: boolean;
}
export interface DiffSide { tree: string; audio: CheckpointAudio | null }
export interface FilmDiff {
    a: DiffSide; b: DiffSide; identical?: boolean; version: number;
    align: Segment[]; hunks: Hunk[];
    layers?: Partial<Record<'motion' | 'band' | 'background', Hunk[]>>;
    anchorsA: Structure['tracks'];
    files: { added: string[]; changed: string[]; removed: string[] };
    errors: Fingerprint['errors']; ms: number;
    durations?: { a: number; b: number };
    structured?: { a: boolean; b: boolean; reason: string };
}
