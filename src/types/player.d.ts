import type { Clip, Director, Edit, Region, ReviewNote, Track } from './review.js';
import type { $ } from '../templates/vk-review-dom.js';

export interface Geometry { w: number; h: number; s: number; pw: number; gap: number; cols: number }
export interface Hooks {
    tick: ((t: number) => void)[];
    pause: (() => void)[];
    seek: ((t: number) => void)[];
    frame: ((frame: number) => void | Promise<void>)[];
    fit: ((geometry: Geometry) => void)[];
}
export interface ExtraTimeline {
    tracks: Track[];
    version: number;
    actions?: (clip: Clip) => HTMLElement[];
}
export interface Target extends Clip { track: string; ref: string; role: string; kindLabel?: string; idScope?: 'track' }
/** A stretch of this round that differs from the round before, as the axis marks it. */
export interface AxisChange { id: string; start: number; end: number; added: boolean; title: string }
export interface AxisChapter { start: number; end: number; label: string }
export interface AxisApi {
    tc(t: number): string;
    total(): number;
    /** People whose notes are hidden, by `reviewer().key`. The page owns the set; the notes list follows it too. */
    hidden(): ReadonlySet<string>;
    toggle(key: string): void;
    /** Go to a note, a moment or a change: pauses, seeks and shows it in the side rail. */
    openNote(note: import('./review.js').DraftNote): void;
}
export type Axis = ReturnType<typeof import('../templates/vk-review-axis.js').mountAxis>;
/** One narration line as the script tab lists it. `key` identifies the clip for `Inspector.pick`. */
export interface ScriptLine { key: string; start: number; end: number; text: string }
export interface ScriptSection { label: string; start: number; lines: ScriptLine[] }
export interface PastTree { id: string; url: string; audioUrl: string | null }
export type ProbeMessage = string | { key: string; args: unknown[] };
export interface ProbeResult { ok: boolean; reason?: ProbeMessage; problems?: ProbeMessage[]; timelineProblems?: import('./timeline.js').TimelineProblem[] }
export type Inspector = ReturnType<typeof import('../templates/vk-review-inspector.js').mountInspector>;
export type Picker = ReturnType<typeof import('../templates/vk-review-pick.js').mountPicker>;
export type Comparison = ReturnType<typeof import('../templates/vk-review-compare.js').mountCompare>;
export interface Player {
    director(): Director | null;
    current(): number;
    total(): number;
    tc(t: number): string;
    seek(t: number): void;
    audioSrc: string | null;
}
export interface InspectorApi extends Player {
    fps(): number;
    details(): Window['__reviewDetails'];
    error(): string | undefined;
    auto(): ProbeResult | undefined;
    canNote(): boolean;
    fit(): void;
    notes(): (import('./review.js').DraftNote & Pick<Partial<ReviewNote>, 'resolution'>)[];
    noteColor(role?: string): string;
    dataUrl: string | null;
    auditionSource(src: string): void;
    pageQuery: string;
    frozen: boolean;
    cutSpeed: number;
    extraTracks(): Track[];
    extraVersion(): number;
    clipActions(clip: Clip): HTMLElement[];
    range(): { a: number; b: number } | null;
    playing(): boolean;
    /** The timeline was rebuilt: what the axis draws from it. */
    onTimeline(info: { chapters: AxisChapter[]; cuts: number[] }): void;
    /** The stretch the open drawer shows, null when it is closed or shows the whole film. */
    onView(range: { a: number; b: number } | null): void;
}
interface PanelApi extends Player {
    inspector: Inspector;
    hooks: Hooks;
    extraTimeline: ExtraTimeline;
    page: string;
    playing(): boolean;
    play(): void;
    pause(): void;
    round(): number;
}
export interface CompareApi extends PanelApi {
    $: typeof $;
    filmQuery(): string;
    frame: HTMLIFrameElement;
    say(text: string): void;
    perSec(): number;
    fit(): void;
    /** Mark these stretches on the axis. `pick` runs when one is clicked. */
    showChanges(rows: AxisChange[], pick: (id: string) => void): void;
    columns(n: number): void;
    currentRound(): number;
    ready(): boolean;
    pastTree(): PastTree | null;
    speed: number;
    auditionSource(src: string): void;
    isShortcut(e: KeyboardEvent): boolean;
}
export interface RecorderApi extends PanelApi {
    audio: HTMLAudioElement;
    dataUrl: string | null;
    filmTime(): number;
    rate(): number;
    setRate(value: number): void;
}
declare global {
    interface Window {
        extraTimeline: ExtraTimeline;
        __reviewError?: string;
        __reviewAuto?: ProbeResult;
        __vkCompare?: Comparison;
    }
    interface WindowEventMap {
        'vk-note-target': CustomEvent<Target>;
        /** Cancelable: preventDefault() before any await refuses the proposal, and the timeline keeps what was typed for it. */
        'vk-note-edit': CustomEvent<{ edit: Edit; target: Target; text: string; span?: number[] }>;
        /** A clip was clicked on the timeline or picked from search or the script. The composer offers it as what the note is about. */
        'vk-clip-picked': CustomEvent<Target | null>;
        /** The timeline is there, or its lines, chapters, shots or length changed. Comes once even for a film with no narration. */
        'vk-script': CustomEvent;
        'vk-side-tab': CustomEvent<string>;
    }
    interface HTMLElementEventMap {
        mixstate: CustomEvent<{ changed: boolean }>;
        gesturestart: MouseEvent & { scale: number };
        gesturechange: MouseEvent & { scale: number };
    }
}
