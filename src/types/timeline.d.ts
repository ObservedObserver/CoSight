import type { Box } from './review.js';

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export type Clock = 'story' | 'page' | 'film';
export interface Timebase { sourceFps: number; outputFps: number; lead: number; totalFrames: number }
export interface SourceLocation { file: string; symbol?: string; line?: number; lineHint?: number }
export interface AlignmentSpan { id: string; start: number; end: number; clipRef?: string }
export interface TimelineEvent { id: string; ref: string; at: number; type: string; params?: Record<string, JsonValue> }

export interface TimelineProblem {
    code: string;
    severity: 'error' | 'warning' | 'info';
    trackId?: string;
    clipRef?: string;
    location?: SourceLocation;
    params?: Record<string, JsonValue>;
}

export interface ResolvedTimeline {
    schema: 2;
    clock: 'film';
    duration: number;
    timebase: Timebase;
    primaryVideoTrackId?: string;
    alignment: AlignmentSpan[];
    cuts: number[];
    tracks: ResolvedTrack[];
    capabilities: { clipPicking: boolean; layerFiltering: boolean };
    problems: TimelineProblem[];
}

export interface ResolvedTrack {
    id: string;
    medium: 'video' | 'audio' | 'text' | 'data';
    role: string;
    label: string;
    order: number;
    origin: 'page' | 'profile' | 'manifest' | 'inferred' | 'runtime';
    overlap: 'allow' | 'warn' | 'forbid';
    decl?: SourceLocation;
    stemId?: string;
    clips: ResolvedClip[];
    events?: TimelineEvent[];
}

export interface ResolvedClip {
    id: string;
    ref: string;
    start: number; end: number;
    sourceStart?: number; sourceEnd?: number;
    label?: string; text?: string;
    source?: string;
    implementation?: SourceLocation;
    decl?: SourceLocation;
    attach?: { ref: string; edge: 'start' | 'end'; offset: number };
    coverage?: { bounds: 'full' | Box; opaque: boolean | 'unknown'; basis: 'declared' | 'measured' };
    media?: { src: string; in: number; out: number; rate?: number; audioRef?: string };
    premount?: number; postmount?: number;
    meta?: Record<string, JsonValue>;
    chapter?: string; say?: string; take?: string | null; speaker?: string; seam?: boolean;
    speechStart?: number; speechEnd?: number; bars?: number[];
}
