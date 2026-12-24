export interface TimeChange { from: number; to: number }
export type Edit = { source?: string } & (
    | { type: 'text'; track: string; id: string; from: string; to: string }
    | { type: 'timing'; track: string; id: string; start?: TimeChange; end?: TimeChange }
    | { type: 'gap'; after: string; delta: number }
    | { type: 'gain'; track: 'music' | 'voice'; db: number }
);
export interface Box { x: number; y: number; w: number; h: number }
export interface Region extends Box { el?: { text?: string; comp?: string; tag?: string } }
export interface Anchor {
    to?: number;
    ctx?: {
        chapter?: string;
        sub?: string;
        shot?: Record<string, string>;
        voice?: Record<string, string>;
        target?: Record<string, string | undefined>;
    };
    region?: Region;
    edit?: Edit;
}
export interface DraftNote extends Anchor {
    id?: string;
    page?: string;
    round?: number;
    t: number;
    text: string;
    audio?: string;
    role?: string;
    /** When the reviewer last changed the saved note (ISO). Absent while it is as first written. */
    edited?: string;
}
/** `rev` is the `edited` stamp of the note it answers ('' when unedited). An answer to older wording no longer counts. */
export interface Resolution { status: string; by: string; at: string; reply?: string; rev?: string }
export interface ReviewNote extends DraftNote {
    id: string;
    page: string;
    round: number;
    at: string;
    resolution?: Resolution;
    /** The answer given before the note was edited; the note is open again. */
    superseded?: Resolution;
}
export interface ReviewMedia {
    audio: string | null;
    details: string | null;
    /** `speed` is absent from rounds recorded before it was stored. */
    clock?: { fps: string | null; outfps: string | null; speed?: string | null; size: string | null; path: string | null };
}
/** `cleared`: opened by `vk notes --clear`, so what the round before left unanswered was put away on purpose. */
export interface ReviewRound { id: number; at: string; fingerprint: string | null; media?: ReviewMedia; cleared?: true }
/**
 * Why a change to the notes was refused, as `code` beside `error` in the response. A 409 without one comes from a server
 * that does not know the action: every other conflict is named.
 * stale: changed since `seen` · gone: deleted · round: its round has ended · locked: another writer is busy, try again ·
 * used: the ID belongs to a different note · owner: an agent's note, which the page cannot edit
 */
export type NoteErrorCode = 'stale' | 'gone' | 'round' | 'locked' | 'used' | 'owner';
export interface NoteUpdate {
    page: string;
    round: number;
    role?: string;
    action: 'append' | 'delete' | 'update';
    notes?: DraftNote[];
    id?: string;
    /** update: the whole note as it should read now. */
    note?: DraftNote;
    /** update, and optionally delete: the `edited` stamp the reviewer was looking at ('' when unedited); another tab's change wins with a 409. */
    seen?: string;
}
export interface Caption { start: number; end: number; text: string }
export interface Prompter { source: string; sourceKey?: string; lines: Caption[] }
export interface Wave { duration: number; peaks: number[] }
export interface TakeMeta {
    start: number;
    from?: number;
    sync?: { trimmed?: number; spread?: number | null; inputLatency?: number | null; device?: string };
    filmAudio?: string;
    note?: string;
}
export interface Take extends TakeMeta {
    id: string; page: string; round: number; createdAt: string;
    file: string; end: number; duration: number;
    sampleRate: number; bitDepth: number; channels: number;
    lines: Caption[]; script: string | null;
    status: string; decision: { status: string; note: string; by: string; at: string } | null;
    url?: string; wave?: Wave; missingWave?: boolean;
}
export interface TakeIndex { schema: number; page: string; takes: Take[] }
export interface Director {
    fps: number;
    totalFrames: number;
    width?: number;
    height?: number;
    pure?: boolean;
    lead?: number;
    duration?: number;
    cuts?: number[];
    cues?: { t: number; [field: string]: unknown }[];
    ready: boolean;
    setFrame(frame: number): void | Promise<void>;
}
export interface Clip {
    key?: string; trackId?: string; trackLabel?: string; say?: string; sourceStart?: number; sourceEnd?: number; context?: string; hunk?: string;
    id: string; start: number; end: number; label?: string; text?: string;
    source?: string; kind?: string; file?: string; chapter?: string;
    track?: string; component?: string;
    media?: import('./timeline.js').ResolvedClip['media'];
    take?: string | null; speaker?: string; seam?: boolean; speechStart?: number; speechEnd?: number;
    wave?: Wave; missingWave?: boolean; bars?: number[];
}
export interface Track {
    id: string;
    kind: string;
    label: string;
    clips: Clip[];
    declFile?: string;
    speakerName?: string | null;
    auto?: boolean;
}
export interface ReviewDetails {
    clock: string;
    title?: string;
    tracks: Track[];
    auto?: boolean;
    problems?: string[]; description?: string;
    layers?: { label: string; source: string }[];
    duration?: number;
}
export interface ReviewData extends ReviewDetails {
    version: number;
    generatedAt: string;
    audio: string | null;
    warnings: string[];
    warningMessages: [string, ...unknown[]][];
    speed?: number;
    prompter?: Prompter;
    mix?: { lufs: number; truePeak: number; voiceEnd: number; duration: number };
    mixEditor?: ReturnType<typeof import('../scripts/lib/mix-editor.mjs').editorManifest>;
}
declare global {
    interface Window {
        __director: Director;
        __vkGL: HTMLCanvasElement[];
        __vkDecoded?: WeakSet<HTMLImageElement>;
        __reviewDetails?: ReviewDetails;
        __vkReviewMessage?: (key: string, ...args: unknown[]) => string;
        vkFetch: typeof fetch;
    }
}
