import type { Clip, Director, Edit, Region, ReviewNote, Track } from './review.js';
import type { $ } from '../templates/vk-review-dom.js';

export interface Geometry { w: number; h: number; s: number; pw: number; gap: number; cols: number }
export interface Hooks {
    tick: ((t: number) => void)[];
    pause: (() => void)[];
    seek: ((t: number) => void)[];
    frame: ((frame: number) => void | Promise<void>)[];
    draw: ((g: CanvasRenderingContext2D, x: (time: number) => number, mid: number, height: number) => void)[];
    fit: ((geometry: Geometry) => void)[];
}
export interface ExtraTimeline {
    tracks: Track[];
    version: number;
    actions?: (clip: Clip) => HTMLElement[];
}
export interface Target extends Clip { track: string; ref: string; role: string; kindLabel?: string; idScope?: 'track' }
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
    notes(): import('./review.js').DraftNote[];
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
    drawTrack(): void;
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
        'vk-note-edit': CustomEvent<{ edit: Edit; target: Target; text: string; span?: number[] }>;
        'vk-side-tab': CustomEvent<string>;
    }
    interface HTMLElementEventMap {
        mixstate: CustomEvent<{ changed: boolean }>;
        gesturestart: MouseEvent & { scale: number };
        gesturechange: MouseEvent & { scale: number };
    }
}
