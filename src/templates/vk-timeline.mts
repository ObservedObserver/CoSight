import type { Track } from '../types/review.js';
import type { AlignmentSpan, Clock, ResolvedClip, ResolvedTimeline, ResolvedTrack, Timebase, TimelineProblem } from '../types/timeline.js';

type InputClock = Clock | 'source' | undefined;
type Classification = Pick<ResolvedTrack, 'medium' | 'role'>;

export function normalizeClock(clock?: string): Clock {
    return clock === 'film' || clock === 'page' ? clock : 'story';
}

export function toFilm(t: number, from: InputClock, { lead, sourceFps, outputFps }: Timebase): number {
    const clock = normalizeClock(from);
    if (clock === 'film') return t;
    const page = clock === 'story' ? t + lead : t;
    return sourceFps === outputFps ? page : page * sourceFps / outputFps;
}

export function fromFilm(t: number, to: InputClock, { lead, sourceFps, outputFps }: Timebase): number {
    const clock = normalizeClock(to);
    if (clock === 'film') return t;
    const page = sourceFps === outputFps ? t : t * outputFps / sourceFps;
    return clock === 'story' ? page - lead : page;
}

export function frameAt(filmTime: number, { outputFps, totalFrames }: Timebase): number {
    return Math.max(0, Math.min(totalFrames - 1, Math.round(filmTime * outputFps)));
}

export function clipRef(trackId: string, clipId: string): string {
    if (!trackId || !clipId || trackId.includes('/') || clipId.includes('/')) throw new Error('Invalid track or clip id');
    return `${trackId}/${clipId}`;
}

export function parseClipRef(ref: string) {
    const parts = ref.split('/');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return undefined;
    return { trackId: parts[0], clipId: parts[1] };
}

export function findClip(timeline: ResolvedTimeline, ref: string): ResolvedClip | undefined {
    const address = parseClipRef(ref);
    if (!address) return undefined;
    return timeline.tracks.find(track => track.id === address.trackId)?.clips.find(clip => clip.id === address.clipId);
}

function matchingClips({ tracks }: ResolvedTimeline, matches: (clip: ResolvedClip) => boolean): ResolvedClip[] {
    // Stable sorting keeps declaration order for ties without changing the timeline.
    const video = tracks.filter(track => track.medium === 'video').sort((a, b) => b.order - a.order);
    const others = tracks.filter(track => track.medium !== 'video');
    return [...video, ...others].flatMap(track => track.clips.filter(matches));
}

export function clipsAt(timeline: ResolvedTimeline, t: number): ResolvedClip[] {
    // Only snap the playhead. Clamping an exclusive end would drop the last frame.
    const time = frameAt(t, timeline.timebase) / timeline.timebase.outputFps;
    return matchingClips(timeline, clip => clip.start <= time && time < clip.end);
}

export function clipsOverlapping(timeline: ResolvedTimeline, a: number, b: number): ResolvedClip[] {
    if (a >= b) return [];
    return matchingClips(timeline, clip => clip.start < clip.end && clip.start < b && a < clip.end);
}

export function isReviewTrack({ kind }: Pick<Track, 'kind'>): boolean {
    return kind === 'take' || kind === 'diff';
}

export function classifyLegacyTrack({ id, kind }: Pick<Track, 'id' | 'kind'>): Classification | null {
    if (isReviewTrack({ kind })) return null;
    switch (kind) {
        case 'shot': return { medium: 'video', role: 'main' };
        case 'voice':
        case 'music': return { medium: 'audio', role: kind };
        case 'text': return { medium: 'text', role: id === 'headlines' ? 'title' : id === 'annotations' ? 'annotation' : 'subs' };
        default: return { medium: 'data', role: kind };
    }
}

export function legacyKind({ medium, role }: Classification): string {
    if (medium === 'video') return 'shot';
    if (medium === 'text') return 'text';
    return role;
}

export function validateAlignment(spans: readonly AlignmentSpan[]): TimelineProblem | null {
    for (const [i, span] of spans.entries()) {
        const previous = spans[i - 1];
        if (!Number.isFinite(span.start) || !Number.isFinite(span.end) || span.start >= span.end) {
            return { code: 'alignment.invalidSpan', severity: 'info', params: { id: span.id } };
        }
        if (previous && span.start < previous.end) {
            const code = span.start < previous.start ? 'alignment.outOfOrder' : 'alignment.overlap';
            return { code, severity: 'info', params: { id: span.id, previous: previous.id } };
        }
    }
    return null;
}

export function alignmentOf({ alignment }: ResolvedTimeline): AlignmentSpan[] {
    // An empty sequence lets comparison fall back to elapsed time for overlapping legacy shots.
    return validateAlignment(alignment) ? [] : alignment;
}
