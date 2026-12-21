import type { Anchor, Clip, ReviewDetails, Track } from '../types/review.js';
import type { AlignmentSpan, Clock, ResolvedClip, ResolvedTimeline, ResolvedTrack, Timebase, TimelineProblem } from '../types/timeline.js';

type InputClock = Clock | 'source' | undefined;
type Classification = Pick<ResolvedTrack, 'medium' | 'role'>;

export function normalizeClock(clock?: string): Clock {
    return clock === 'film' || clock === 'page' ? clock : 'story';
}

/** The output rate defaults to the film page's native rate when no fps is configured. */
export function sourceFpsFor(outputFps: number, speed?: number): number {
    return speed ? outputFps / speed : outputFps;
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

/** IDs shared by multiple shots need a track to identify them, even after one is deleted. */
export function repeatedIds(clips: readonly { id: string }[]) {
    const seen = new Set<string>(), repeated = new Set<string>();
    for (const c of clips) {
        const id = String(c.id);
        if (seen.has(id)) repeated.add(id);
        seen.add(id);
    }
    return repeated;
}

export function shotTrackId(main: string, tag: string | undefined, reserved: ReadonlySet<string>) {
    return tag && tag !== 'main' && !reserved.has(tag) ? tag : main;
}

// Imported proposals can name a clip without the inspector's explicit anchor.
export function noteClipTarget({ ctx, edit }: Anchor): NonNullable<Anchor['ctx']>['target'] {
    if (ctx?.target) return ctx.target;
    if (edit?.type === 'timing' || edit?.type === 'text') return { track: edit.track, id: edit.id };
}

/** Earlier notes may have only a kind (or a conventional track name) and a local id. */
export function sameAnchor(target: NonNullable<Anchor['ctx']>['target'], kind: 'shot' | 'voice', clip: Record<string, string>) {
    if (!target) return false;
    if (target.ref && clip.ref) return target.ref === clip.ref;
    const targetKind = target.kind || (target.track === 'shots' || target.track === 'broll' ? 'shot' : target.track);
    return targetKind === kind && target.id === clip.id;
}

export function findClip(timeline: ResolvedTimeline, ref: string): ResolvedClip | undefined {
    for (const track of timeline.tracks) {
        const match = track.clips.find(clip => clip.ref === ref);
        if (match) return match;
    }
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

function cutTrack(cuts: readonly number[], duration: number): Track {
    return { id: 'cuts', label: 'Cuts', kind: 'shot', clips: [0, ...cuts].map((start, i, all) => ({
        id: `cut-${i}`, start, end: all[i + 1] ?? duration,
    })) };
}

function resolveClip(c: Clip, track: ResolvedTrack, ref: string, start: number, end: number, clock: Clock, timebase: Timebase): ResolvedClip {
    const clip: ResolvedClip = { id: String(c.id), ref, start, end };
    for (const key of ['label', 'text', 'chapter', 'say', 'speaker'] as const) {
        if (typeof c[key] === 'string') clip[key] = c[key];
    }
    if (clock === 'story') { clip.sourceStart = c.start; clip.sourceEnd = c.end; }
    if (c.take !== undefined) clip.take = c.take;
    if (c.seam !== undefined) clip.seam = c.seam;
    if (c.speechStart != null) clip.speechStart = toFilm(c.speechStart, clock, timebase);
    if (c.speechEnd != null) clip.speechEnd = toFilm(c.speechEnd, clock, timebase);
    if (c.bars) clip.bars = c.bars;
    if (c.media) clip.media = c.media;

    // Legacy source is a component description, a declaration file or an audio path.
    const [file, symbol] = c.source?.split(' · ') ?? [];
    const implementation = c.file || (track.medium === 'video' && symbol && file);
    if (implementation) {
        clip.implementation = { file: implementation };
        if (c.component || symbol) clip.implementation.symbol = c.component || symbol;
    }
    if (track.decl) clip.decl = { ...track.decl };
    else if (file && (track.medium === 'text' || track.medium === 'data')) clip.decl = { file };
    if (c.source && file !== implementation && file !== clip.decl?.file) clip.source = c.source;
    return clip;
}

/** Resolve the legacy page tables without changing the shot sequence used for comparison. */
export function assembleTimeline(
    details: ReviewDetails | null | undefined, cuts: readonly number[], timebase: Timebase, audioTracks: readonly Track[] = [],
    // Optional side table for the inspector. Keep waveforms and other display data out of the portable timeline.
    inputs?: Map<string, { track: Track; clip: Clip }>,
): ResolvedTimeline {
    const duration = timebase.totalFrames / timebase.outputFps;
    const timeline: ResolvedTimeline = {
        schema: 2, clock: 'film', timebase, duration, cuts: cuts.map(t => toFilm(t, 'page', timebase)),
        alignment: [], tracks: [], problems: [], capabilities: { clipPicking: false, layerFiltering: false },
    };
    const { tracks, problems, alignment } = timeline;
    const hasVoice = audioTracks.some(t => t.kind === 'voice');
    const page = details?.tracks?.filter(t => !(hasVoice && t.kind === 'voice' && t.auto));
    const sources = page ?? [cutTrack(timeline.cuts, duration)];
    const clock = page ? normalizeClock(details?.clock) : 'film';
    const reserved = new Set([...sources, ...audioTracks].filter(t => !isReviewTrack(t)).map(t => t.id));
    const tagged = new Map<string, ResolvedTrack>();
    const ids = new Map<string, Set<string>>();
    const refs = new Set<string>();

    function reference(trackId: string, id: string, tag: string) {
        // Preserve the original ids even for malformed input. Ref lookup uses the
        // published value, so a literal "%2F" or "~2" cannot hide another clip.
        const trackIds = ids.get(trackId) ?? new Set<string>();
        ids.set(trackId, trackIds);
        const base = clipRef(trackId.replaceAll('/', '%2F') || '_', id.replaceAll('/', '%2F') || '_');
        let ref = base;
        for (let n = 2; refs.has(ref); n++) ref = `${base}~${n}`;
        if (trackIds.has(id)) problems.push({ code: 'clip.duplicateId', severity: 'warning', trackId, clipRef: ref, params: { id } });
        if (!id || id.includes('/')) problems.push({ code: 'clip.invalidId', severity: 'warning', trackId, clipRef: ref, params: { id } });
        if (!trackId || trackId.includes('/') || tag.includes('/')) problems.push({ code: 'track.invalidId', severity: 'warning', trackId, clipRef: ref, params: { tag: tag || trackId } });
        refs.add(ref);
        trackIds.add(id);
        return ref;
    }

    function add(source: Track, origin: ResolvedTrack['origin'], clock: Clock) {
        const classification = classifyLegacyTrack(source);
        if (!classification || !Array.isArray(source.clips)) return;
        const video = classification.medium === 'video';
        const main: ResolvedTrack = {
            ...classification, id: source.id, label: typeof source.label === 'string' ? source.label : source.id,
            origin, order: 0, overlap: 'allow', clips: [],
            ...(source.declFile && { decl: { file: source.declFile } }),
        };
        tracks.push(main);
        if (video) timeline.primaryVideoTrackId ??= main.id;

        for (const c of source.clips) {
            const id = String(c.id);
            const start = toFilm(c.start, clock, timebase), end = toFilm(c.end, clock, timebase);
            if (!Number.isFinite(c.start) || !Number.isFinite(c.end) || !Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
                problems.push({ code: 'clip.invalidTime', severity: 'warning', trackId: main.id, params: { id } });
                continue;
            }
            let track = main;
            const tag = video && typeof c.track === 'string' ? c.track : '';
            const lane = shotTrackId(main.id, tag, reserved);
            if (lane !== main.id) {
                if (!tagged.has(lane)) {
                    const layer: ResolvedTrack = { ...main, id: lane, role: lane, label: lane, order: tagged.size + 1, clips: [] };
                    tagged.set(lane, layer);
                    tracks.push(layer);
                }
                track = tagged.get(lane)!;
            } else if (tag && tag !== 'main' && tag !== main.id) {
                problems.push({ code: 'track.conflict', severity: 'warning', trackId: main.id, params: { id, tag } });
            }

            const ref = reference(track.id, id, tag);
            inputs?.set(ref, { track: source, clip: c });
            track.clips.push(resolveClip(c, track, ref, start, end, clock, timebase));
            if (video) alignment.push({ id, start, end, clipRef: ref });
        }
    }
    for (const source of sources) add(source, page ? 'page' : 'inferred', clock);
    for (const source of audioTracks) add(source, 'profile', 'film');
    const problem = validateAlignment(alignment);
    if (problem) problems.push(problem);
    return timeline;
}
