/**
 * The cut in film.json: where everything lands, and the edits that change it. Pure functions with no Node or DOM, so
 * the command line and the browser share one set of rules. See src/types/cut.d.ts for the document.
 */
import type { ClipMoment, CutChange, CutClip, CutDoc, CutOp, CutOutcome, CutProblem, CutTrack, Moment, OrderChange, PlacedClip, ResolvedCut, SourceMoment, TrackKind } from '../types/cut.js';
export type * from '../types/cut.js';

/** The sampling rule for film.json media marks. Keep even repeated windows for old projects. */
export function recordingSamples(size: number) {
    const length = Math.min(size, 1 << 16);
    return { length, offsets: Array.from({ length: 16 }, (_, i) => Math.floor((size - length) * i / 15)) };
}
export function formatRecordingMark(size: number, digest: Uint8Array): string {
    return size + '-' + Array.from(digest.subarray(0, 6), n => n.toString(16).padStart(2, '0')).join('');
}
/** Check the bytes of the actual File or stored Blob, even if its original path now points elsewhere. */
export async function recordingMark(file: Blob): Promise<string> {
    const { length, offsets } = recordingSamples(file.size), data = new Uint8Array(length * offsets.length);
    const reads = new Map<number, Promise<ArrayBuffer>>();
    await Promise.all(offsets.map(async (offset, i) => {
        const read = reads.get(offset) ?? file.slice(offset, offset + length).arrayBuffer();
        reads.set(offset, read);
        data.set(new Uint8Array(await read), i * length);
    }));
    return formatRecordingMark(file.size, new Uint8Array(await crypto.subtle.digest('SHA-256', data)));
}

export class CutError extends Error {
    code: string;
    data?: unknown;
    status = 409;
    constructor(code: string, message: string, data?: unknown) {
        super(message);
        this.code = code;
        this.data = data;
    }
}
const bad = (code: string, message: string, data?: unknown): never => { throw new CutError(code, message, data); };
const clone = <T,>(v: T): T => structuredClone(v);
export const same = (a: unknown, b: unknown): boolean => {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const x = Object.entries(a).filter(e => e[1] !== undefined), y = b as Record<string, unknown>;
    return x.length === Object.values(b).filter(v => v !== undefined).length && x.every(([k, v]) => same(v, y[k]));
};
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const num = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
export const isSource = (m: Moment | undefined): m is SourceMoment => typeof m === 'object' && m !== null && 'media' in m;
const isClip = (m: Moment | undefined): m is ClipMoment => typeof m === 'object' && m !== null && 'clip' in m && !('media' in m);

/** Track and clip ids are used in addresses (main/intro) and file names. */
export const ID = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,63}$/u;
const TRACKS: [string, TrackKind][] = [['main', 'main'], ['cover', 'cover'], ['graphics', 'graphic'], ['sound', 'sound']];
export const newCut = (fps: number, width: number, height: number): CutDoc =>
    ({ schema: 1, fps, width, height, media: {}, tracks: TRACKS.map(([id, kind]) => ({ id, kind, clips: [] })) });

/* ---------------------------------------------------------------- checking a document */

const FIELDS: Record<string, (v: unknown) => boolean> = {
    in: v => isInt(v) && v >= 0, out: v => isInt(v) && v > 0, frames: v => isInt(v) && v > 0,
    speed: v => num(v, 0.1, 16), zoom: v => num(v, 1, 8), gain: v => num(v, -60, 40), duck: v => num(v, -60, 0),
    lead: isInt, tail: isInt, fadeIn: v => isInt(v) && v >= 0, fadeOut: v => isInt(v) && v >= 0,
    mute: v => typeof v === 'boolean', loop: v => typeof v === 'boolean', part: v => typeof v === 'string',
    text: v => typeof v === 'string', graphic: v => typeof v === 'string' && /^[A-Za-z_$][\w$]*$/.test(v), note: v => typeof v === 'string', media: v => typeof v === 'string',
    props: v => !!v && typeof v === 'object' && !Array.isArray(v),
    fit: v => v === 'contain' || v === 'cover',
    focus: v => Array.isArray(v) && v.length === 2 && v.every(x => num(x, 0, 1)),
    box: v => Array.isArray(v) && v.length === 4 && v.every(x => num(x, 0, 1)) && v[2] > 0 && v[3] > 0 && v[0] + v[2] <= 1.0001 && v[1] + v[3] <= 1.0001,
    inset: v => !!v && typeof v === 'object' && ['tl', 'tr', 'bl', 'br'].includes((v as { corner: string }).corner) && num((v as { size: number }).size, 0.05, 0.9),
    at: moment, to: moment,
    cues: v => !!v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).every(([k, m]) => /^[A-Za-z_$][\w$]*$/.test(k) && moment(m)),
};
function moment(v: unknown) {
    if (isInt(v)) return v >= 0;
    if (!v || typeof v !== 'object') return false;
    const m = v as Partial<ClipMoment & SourceMoment>;
    if ((m.offset !== undefined && !isInt(m.offset)) || (m.mid !== undefined && !isInt(m.mid))) return false;
    return m.media !== undefined ? typeof m.media === 'string' && isInt(m.src) && m.src >= 0 : typeof m.clip === 'string' && (m.edge === undefined || m.edge === 'start' || m.edge === 'end');
}
/** Fields that only mean something on some tracks. Anywhere else they would be ignored in silence. */
const ONLY: Record<string, TrackKind[]> = { box: ['main', 'cover'], inset: ['cover'], zoom: ['main', 'cover'], focus: ['main', 'cover'], fit: ['main', 'cover'], loop: ['sound'], duck: ['sound', 'cover'], cues: ['main', 'graphic'], props: ['main', 'graphic'], lead: ['main'], tail: ['main'], part: ['main'], frames: ['main', 'graphic'] };
const OF_FOOTAGE = ['speed', 'gain', 'mute', 'fadeIn', 'fadeOut', 'lead', 'tail', 'zoom', 'focus', 'fit', 'box', 'in', 'out'] as const;
/** The same for the entries of "media". Whatever is not listed, or is of another type, would change the film in silence. */
const MEDIA_FIELDS: Record<string, (v: unknown) => boolean> = {
    file: v => typeof v === 'string' && !!v, frames: v => isInt(v) && v > 0, kind: v => v === 'video' || v === 'audio', mark: v => typeof v === 'string', track: v => isInt(v) && v > 0,
    lang: v => typeof v === 'string', gain: v => num(v, -60, 40), note: v => typeof v === 'string', fix: v => !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(x => typeof x === 'string'),
};
const HEAD = ['schema', 'fps', 'width', 'height', 'captions', 'media', 'tracks', '$schema'];
const lengthOf = (c: CutClip) => c.media ? Math.max(1, Math.round((c.out! - c.in!) / (c.speed ?? 1))) : c.frames!;

/** Throws a CutError naming the first thing wrong. Whatever passes here can be resolved and rendered. */
export function validate(doc: CutDoc): CutDoc {
    if (!doc || typeof doc !== 'object' || doc.schema !== 1) bad('schema', 'film.json: "schema" must be 1');
    if (!isInt(doc.fps) || doc.fps < 1 || doc.fps > 120 || 48000 % doc.fps) bad('fps', `film.json: "fps" must be a whole number that divides 48000 (24, 25, 30, 50, 60), got ${doc.fps}`);
    for (const k of ['width', 'height'] as const) if (!isInt(doc[k]) || doc[k] < 16 || doc[k] > 8192 || doc[k] % 2) bad('size', `film.json: "${k}" must be an even number of pixels`);
    for (const k of Object.keys(doc)) if (!HEAD.includes(k)) bad('field', `film.json: unknown field "${k}"`);
    const cap = doc.captions;
    if (cap !== undefined && (!cap || typeof cap !== 'object' || Object.entries(cap).some(([k, v]) => !(k === 'burn' ? typeof v === 'boolean' : k === 'size' ? num(v, 8, 400) : k === 'pos' ? v === 'bottom' || v === 'top' : false)))) bad('value', 'film.json: "captions" takes burn (true or false), size (a number) and pos (bottom or top)');
    if (!doc.media || typeof doc.media !== 'object' || !Array.isArray(doc.tracks)) bad('schema', 'film.json needs "media" and "tracks"');
    for (const [id, m] of Object.entries(doc.media)) {
        if (!ID.test(id)) bad('id', `media "${id}": use letters, digits, - and _`);
        if (typeof m?.file !== 'string' || !isInt(m.frames) || m.frames < 1 || !['video', 'audio'].includes(m.kind)) bad('media', `media ${id} needs "file", "frames" and "kind"`);
        for (const [k, v] of Object.entries(m)) if (v !== undefined && !(Object.hasOwn(MEDIA_FIELDS, k) ? MEDIA_FIELDS[k](v) : bad('field', `media ${id}: unknown field "${k}"`))) bad('value', `media ${id}: ${JSON.stringify(v)} is not a valid "${k}"`);
    }
    if (doc.tracks.filter(t => t.kind === 'main').length !== 1) bad('tracks', 'film.json needs exactly one track of kind "main"');
    const refs = new Set<string>();
    for (const track of doc.tracks) {
        if (!ID.test(track.id) || !TRACKS.some(([, kind]) => kind === track.kind) || !Array.isArray(track.clips)) bad('tracks', `track ${track.id}: "kind" must be main, cover, graphic or sound`);
        if (refs.has(track.id)) bad('duplicate', `two tracks are called ${track.id}`);
        refs.add(track.id);
        for (const c of track.clips) {
            const ref = track.id + '/' + c.id;
            if (typeof c.id !== 'string' || !ID.test(c.id)) bad('id', `clip "${c.id}" on ${track.id}: use letters, digits, - and _`);
            if (refs.has(ref)) bad('duplicate', `two clips are called ${ref}`);
            refs.add(ref);
            for (const [k, v] of Object.entries(c)) if (k !== 'id' && v !== undefined && !(Object.hasOwn(FIELDS, k) ? FIELDS[k](v) : bad('field', `${ref}: unknown field "${k}"`))) bad('value', `${ref}: ${JSON.stringify(v)} is not a valid "${k}"`);
            for (const k of Object.keys(ONLY)) if (c[k as 'box'] !== undefined && !ONLY[k].includes(track.kind)) bad('field', `${ref}: "${k}" does nothing on a ${track.kind} clip`);
            if (c.media === undefined) for (const k of OF_FOOTAGE) if (c[k] !== undefined) bad('field', `${ref}: "${k}" only works on footage`);
            if (c.cues && !c.graphic) bad('field', `${ref}: only a component from src/graphics.tsx can use "cues"`);
            if ([c.media, c.graphic, c.text].filter(v => v !== undefined).length !== 1) bad('clip', `${ref} needs one of "media", "graphic" or "text"`);
            if (c.media !== undefined) {
                const m = Object.hasOwn(doc.media, c.media) ? doc.media[c.media] : bad('media', `${ref}: no media called ${c.media}`);
                if (track.kind === 'graphic') bad('clip', `${ref}: footage goes on the main or cover track`);
                if (m.kind === 'audio' && track.kind !== 'sound') bad('clip', `${ref}: ${c.media} has no picture, put it on the sound track`);
                if (c.in === undefined) bad('clip', `${ref} needs "in"`);
                if (c.out === undefined && !c.to) bad('clip', `${ref} needs "out"`);
                if (c.in! >= m.frames || (c.out !== undefined && (c.out <= c.in! || c.out > m.frames))) bad('range', `${ref} uses frames ${c.in}–${c.out ?? ''} of ${c.media}, which has ${m.frames}`);
            } else {
                if (track.kind === 'cover' || track.kind === 'sound') bad('clip', `${ref}: a ${track.kind} clip needs "media"`);
                if (c.frames === undefined && !(track.kind === 'graphic' && c.to)) bad('clip', `${ref} needs "frames"`);
            }
            if (track.kind === 'main' && (c.at !== undefined || c.to !== undefined)) bad('clip', `${ref}: clips on the main track follow each other, "at" and "to" do not apply`);
            if (track.kind !== 'main' && c.at === undefined) bad('clip', `${ref} needs "at"`);
        }
    }
    return doc;
}

/* ---------------------------------------------------------------- where everything lands */

/** Film frame at which source frame `src` of a placed clip shows. */
export const filmFrame = (c: PlacedClip, src: number) => c.start + Math.round((src - c.in!) / (c.speed ?? 1));
/** Source frame shown at film frame `f` of a placed clip (fractional when the clip is not at normal speed). */
export const sourceFrame = (c: PlacedClip, f: number) => c.in! + (f - c.start) * (c.speed ?? 1);

/** Pixel layout shared by the FFmpeg compositor and interactive preview. All crops stay on the chroma grid. */
export function pictureFit(v: { width: number; height: number }, c: CutClip, W: number, H: number, bars: boolean) {
    const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
    const zoom = c.zoom ?? 1, [fx, fy] = c.focus ?? [0.5, 0.5], s = Math[c.fit === 'cover' ? 'max' : 'min'](W / v.width, H / v.height) * zoom;
    const near = (n: number, full: number) => (Math.abs(n - full) <= 2 ? full : even(n)), sw = near(v.width * s, W), sh = near(v.height * s, H), w = Math.min(sw, W), h = Math.min(sh, H);
    const at = (f: number, all: number, part: number) => Math.round(Math.max(0, Math.min(all - part, f * all - part / 2)) / 2) * 2;
    return { sw, sh, w, h, x: at(fx, sw, w), y: at(fy, sh, h), width: bars ? W : w, height: bars ? H : h };
}

export function resolveCut(doc: CutDoc): ResolvedCut {
    const clips: PlacedClip[] = [], problems: CutProblem[] = [], spine: PlacedClip[] = [];
    const main = doc.tracks.find(t => t.kind === 'main')!;
    let t = 0;
    for (const c of main.clips) {
        const start = t;
        t += lengthOf(c);
        spine.push({ ...c, ref: main.id + '/' + c.id, track: main.id, kind: 'main', start, end: t, heard: [start, t] });
    }
    const frames = t;
    for (const c of spine) if (c.media) {
        const speed = c.speed ?? 1, lead = Math.min(c.lead ?? 0, c.start, Math.floor(c.in! / speed));
        c.heard = [c.start - lead, Math.min(frames, c.end + (c.tail ?? 0))];
        if ((c.lead ?? 0) > lead) problems.push({ ref: c.ref, code: 'lead-lost', message: `its sound should start ${c.lead} frames before the picture and there is only room for ${lead}, so its first words would be lost` });
    }
    clips.push(...spine);
    /**
     * Clips that carry on one take: cutting words out leaves several clips where there was one, and what hung on the one
     * hangs on all of them. Another use of the same words, say in a teaser, is not one of them.
     */
    const take = (ref: string | undefined, media: string) => {
        const same = spine.filter(c => c.media), i = same.findIndex(c => c.ref === ref);
        if (i < 0) return null;
        let a = i, b = i;
        while (a > 0 && same[a - 1].media === media && same[a - 1].out! <= same[a].in!) a--;
        while (b < same.length - 1 && same[b + 1].media === media && same[b + 1].in! >= same[b].out!) b++;
        return same.slice(a, b + 1);
    };
    /** The take a moment hangs on. When its clip is gone, that is what cutting words out left of it, and nothing else. */
    const home = (ref: string | undefined, media: string) => take(ref, media) ?? take(spine.find(c => c.part !== undefined && c.track + '/' + c.part === ref)?.ref, media) ?? (ref === undefined ? spine : []);
    /** Film frame of a moment; null when the cut no longer contains it. Ends count as inside the clip they end. */
    const find = (m: Moment, end: boolean): number | null => {
        if (typeof m === 'number') return m;
        const offset = m.offset ?? 0;
        if (isClip(m)) {
            const c = spine.find(c => c.ref === m.clip);
            return c ? c[m.edge ?? 'start'] + offset : null;
        }
        const has = (c: PlacedClip) => c.media === m.media && (m.mid !== undefined ? c.in! <= m.mid && m.mid < c.out! : end ? c.in! < m.src && m.src <= c.out! : c.in! <= m.src && m.src < c.out!);
        const hits = home(m.clip, m.media).filter(has), c = hits.find(c => c.ref === m.clip) ?? hits[0];
        if (!c) return null;
        const f = Math.max(c.start, Math.min(c.end, filmFrame(c, m.src)));
        // a clip runs on for a moment after its last word, and what is held until that word goes with it
        return (end && m.mid !== undefined && c.end - f <= doc.fps / 2 ? c.end : f) + offset;
    };
    for (const track of doc.tracks) if (track.kind !== 'main') for (const c of track.clips) {
        const ref = track.id + '/' + c.id;
        let start = find(c.at!, false), end: number | null = null;
        // the first words it was attached to are gone but a later part is still there
        if (start === null && isSource(c.at) && isSource(c.to) && c.at.media === c.to.media) {
            const { media, src } = c.at, to = c.to.src;
            const rest = home(c.at.clip, media).filter(s => s.media === media && s.in! < to && s.out! > src).sort((a, b) => a.start - b.start)[0];
            if (rest) {
                start = Math.max(rest.start, filmFrame(rest, src)) + (c.at.offset ?? 0);
                problems.push({ ref, code: 'late-start', message: 'the words it should start on are gone, it now starts with the ones after them' });
            }
        }
        if (start === null) {
            problems.push({ ref, code: 'detached', message: 'what it was attached to is no longer in the cut' });
            continue;
        }
        start = Math.max(0, start);
        const place: PlacedClip = { ...c, ref, track: track.id, kind: track.kind, start, end: 0, heard: [0, 0] };
        if (c.to !== undefined) {
            end = find(c.to, true);
            if (end === null || end <= start) {
                const under = spine.find(s => s.start <= start! && start! < s.end);
                end = under?.end ?? frames;
                problems.push({ ref, code: 'cut-short', message: 'the words it should end on are gone, it now ends with the clip under it' });
            }
        } else end = start + (c.loop ? frames : lengthOf(c));
        if (c.media && !c.loop) {
            // a source can run out before the place it should end on
            const has = Math.max(1, Math.round(((c.out ?? doc.media[c.media].frames) - c.in!) / (c.speed ?? 1)));
            if (end - start > has) {
                end = start + has;
                problems.push({ ref, code: 'cut-short', message: `${c.media} runs out ${c.to !== undefined ? 'before the words it should end on' : 'early'}` });
            }
        }
        if (start >= frames) {
            problems.push({ ref, code: 'past-end', message: 'it starts after the film ends' });
            continue;
        }
        place.end = Math.min(end, frames);
        place.heard = [place.start, place.end];
        if (end > frames && track.kind !== 'sound') place.over = end - frames;
        clips.push(place);
    }
    for (const c of clips) if (c.cues) {
        c.beats = {};
        for (const [name, m] of Object.entries(c.cues)) {
            const f = find(m, false);
            if (f === null) { problems.push({ ref: c.ref, code: 'cue-lost', cue: name, message: `the words of its cue "${name}" are gone` }); continue; }
            c.beats[name] = f - c.start;
            if (f < c.start || f >= c.end) problems.push({ ref: c.ref, code: 'cue-outside', cue: name, message: `its cue "${name}" comes ${f < c.start ? `${((c.start - f) / doc.fps).toFixed(1)} s before it appears` : `${((f - c.end) / doc.fps).toFixed(1)} s after it is gone`}` });
        }
    }
    return { frames, clips, problems };
}
/** Which moment of which source plays under the start of a clip: tells whether it still sits on the same words. */
export function under(film: ResolvedCut, c: PlacedClip): string {
    const m = film.clips.find(x => x.kind === 'main' && x.start <= c.start && c.start < x.end);
    return m ? m.media ? `${m.media}@${Math.round(sourceFrame(m, c.start))}` : m.ref : '';
}

/* ---------------------------------------------------------------- edits */

/** The whole address of a clip. The track can be left out where only one clip has that name, or one on the main track. */
export function fullRef(doc: CutDoc, ref: string) {
    if (ref.includes('/')) return ref;
    const all = doc.tracks.flatMap(t => t.clips.filter(c => c.id === ref).map(c => ({ kind: t.kind, ref: refOf(t, c) })));
    return (all.find(x => x.kind === 'main') ?? (all.length === 1 ? all[0] : undefined))?.ref ?? 'main/' + ref;
}
function locate(doc: CutDoc, ref: string): { track: CutTrack; i: number; clip: CutClip } {
    if (typeof ref !== 'string' || !ref) bad('op', 'the edit does not say which clip');
    const full = fullRef(doc, ref);
    for (const track of doc.tracks) {
        const i = track.clips.findIndex(c => track.id + '/' + c.id === full);
        if (i >= 0) return { track, i, clip: track.clips[i] };
    }
    const near = doc.tracks.flatMap(t => t.clips.filter(c => full.endsWith('/' + c.id)).map(c => t.id + '/' + c.id));
    return bad('ref', `no clip ${full}${near.length ? `, did you mean ${near.join(' or ')}?` : ''}`);
}
const refOf = (track: CutTrack, clip: CutClip) => track.id + '/' + clip.id;
export function freeId(taken: { id: string }[], want: string) {
    if (!taken.some(c => c.id === want)) return want;
    for (let n = 2; ; n++) if (!taken.some(c => c.id === `${want}-${n}`)) return `${want}-${n}`;
}
const footage = (ref: string, c: CutClip) => { if (!c.media) bad('clip', `${ref} is not footage`); return c as CutClip & { media: string; in: number; out: number }; };
function indexFor(track: CutTrack, { after, before }: { after?: string; before?: string }) {
    if (after === undefined && before === undefined) return track.clips.length;
    const ref = (after ?? before)!, id = ref.includes('/') ? ref : track.id + '/' + ref;
    const i = track.clips.findIndex(c => refOf(track, c) === id);
    if (i < 0) bad('ref', `no clip ${id}`);
    return after !== undefined ? i + 1 : i;
}
/** Anchors that named a clip by its address follow the half of it that still holds what they pointed at. */
function reanchor(doc: CutDoc, from: string, pick: (m: ClipMoment | SourceMoment) => string) {
    for (const t of doc.tracks) for (const c of t.clips) for (const k of ['at', 'to'] as const) {
        const m = c[k];
        if (typeof m === 'object' && m.clip === from) c[k] = { ...m, clip: pick(m) };
    }
    for (const t of doc.tracks) for (const c of t.clips) for (const [k, m] of Object.entries(c.cues ?? {})) if (typeof m === 'object' && m.clip === from) c.cues![k] = { ...m, clip: pick(m) };
}
function splitAt(doc: CutDoc, ref: string, src: number, id?: string, part = false) {
    const { track, i, clip } = locate(doc, ref), c = footage(ref, clip);
    if (track.kind !== 'main') bad('clip', 'only clips on the main track can be split');
    if (!(src > c.in && src < c.out)) bad('range', `frame ${src} is not inside ${refOf(track, clip)} (${c.in}–${c.out})`);
    const b: CutClip = { ...clone(clip), id: id ?? freeId(track.clips, clip.id), in: src };
    if (id && track.clips.some(x => x.id === id)) bad('duplicate', `${id} is taken`);
    clip.out = src;
    delete clip.tail; delete clip.fadeOut; delete b.lead; delete b.fadeIn;
    if (part) b.part = clip.part ?? clip.id; else delete b.part;
    track.clips.splice(i + 1, 0, b);
    const a = refOf(track, clip), second = refOf(track, b);
    reanchor(doc, a, m => isSource(m) ? ((m.mid ?? m.src) >= src ? second : a) : m.edge === 'end' ? second : a);
    return b;
}
const OPS: { [K in CutOp['op']]: (doc: CutDoc, op: Extract<CutOp, { op: K }>) => void } = {
    insert(doc, { track: id, clip, after, before }) {
        const track = doc.tracks.find(t => t.id === id) ?? bad('ref', `no track ${id}`);
        if (track.clips.some(c => c.id === clip.id)) bad('duplicate', `${id}/${clip.id} already exists`);
        track.clips.splice(indexFor(track, { after, before }), 0, clone(clip));
    },
    remove(doc, { clip: ref }) {
        const { track, i } = locate(doc, ref);
        track.clips.splice(i, 1);
    },
    move(doc, { clip: ref, after, before }) {
        const { track, i, clip } = locate(doc, ref);
        if (track.kind !== 'main') bad('clip', `${ref} is placed by "at": set that instead`);
        if (after === undefined && before === undefined) bad('ref', 'say where: after or before which clip');
        const target = locate(doc, (after ?? before)!);
        if (target.track !== track) bad('ref', `${after ?? before} is not on the main track`);
        if (target.clip === clip) return;
        track.clips.splice(i, 1);
        track.clips.splice(track.clips.indexOf(target.clip) + (after !== undefined ? 1 : 0), 0, clip);
    },
    trim(doc, { clip: ref, edge, by, to }) {
        const { track, clip } = locate(doc, ref);
        if (!clip.media) {
            if (edge === 'in' || by === undefined || clip.frames === undefined) bad('clip', `${refOf(track, clip)} is a graphic: only its length changes, with trim out by some frames`);
            clip.frames = Math.max(0, clip.frames! + by!);
            return;
        }
        const v = edge === 'out' ? clip.out : clip.in;
        if (v === undefined) bad('clip', `${refOf(track, clip)} ends at "to": change that instead`);
        clip[edge] = to ?? v! + (by ?? 0);
    },
    roll(doc, { clip: ref, by }) {
        const { track, i, clip } = locate(doc, ref), next = track.clips[i + 1];
        if (track.kind !== 'main' || !next?.media || !clip.media) bad('clip', `${ref} has no footage after it on the main track`);
        const a = footage(ref, clip), b = footage(ref, next);
        a.out += Math.round(by * (a.speed ?? 1));
        b.in += Math.round(by * (b.speed ?? 1));
    },
    slip(doc, { clip: ref, by }) {
        const c = footage(ref, locate(doc, ref).clip);
        c.in += by;
        if (c.out !== undefined) c.out += by;
    },
    split(doc, { clip, src, id }) { splitAt(doc, clip, src, id); },
    cutout(doc, { clip: ref, from, to }) {
        const { track, i, clip } = locate(doc, ref), c = footage(ref, clip);
        if (track.kind !== 'main') bad('clip', 'words can only be taken out of a clip on the main track');
        if (!(from < to) || from >= c.out || to <= c.in) bad('range', `frames ${from}–${to} are not inside ${ref} (${c.in}–${c.out})`);
        if (from <= c.in && to >= c.out) { track.clips.splice(i, 1); return; }
        // sound that ran past an edge would bring back the words just taken out there
        if (from <= c.in) { c.in = to; delete c.lead; return; }
        if (to >= c.out) { c.out = from; delete c.tail; return; }
        splitAt(doc, ref, from, undefined, true).in = to;
    },
    set(doc, { clip: ref, key, value }) {
        const { track, clip } = locate(doc, ref), [head, ...rest] = key.split('.');
        if (key === 'id') {
            if (typeof value !== 'string' || track.clips.some(c => c.id === value)) bad('duplicate', `${value} is taken`);
            const old = refOf(track, clip);
            for (const c of track.clips) if (c.part === clip.id) c.part = value as string;
            clip.id = value as string;
            reanchor(doc, old, () => refOf(track, clip));
            return;
        }
        if (!Object.hasOwn(FIELDS, head) || (rest.length && head !== 'props' && head !== 'cues') || rest.length > 1 || ['__proto__', 'constructor'].includes(rest[0])) bad('field', `${key} cannot be set`);
        const o = rest.length ? ((clip as unknown as Record<string, Record<string, unknown>>)[head] ??= {}) : clip as unknown as Record<string, unknown>, k = rest[0] ?? head;
        if (value === null || value === undefined) delete o[k]; else o[k] = clone(value);
        for (const k of ['props', 'cues'] as const) if (clip[k] && !Object.keys(clip[k]!).length) delete clip[k];
    },
    media(doc, { id, media }) {
        if (media) {
            // two agents may import different files of the same name: the second must not take the first one's place
            if (Object.hasOwn(doc.media, id)) bad('duplicate', `there is already media called ${id}`);
            doc.media[id] = clone(media);
            return;
        }
        if (!Object.hasOwn(doc.media, id)) bad('ref', `no media ${id}`);
        const used = doc.tracks.flatMap(t => t.clips.filter(c => c.media === id).map(c => refOf(t, c)));
        if (used.length) bad('used', `${id} is used by ${used.join(', ')}`);
        delete doc.media[id];
    },
    setMedia(doc, { id, key, value }) {
        const m = Object.hasOwn(doc.media, id) ? doc.media[id] : bad('ref', `no media ${id}`);
        if (!['file', 'frames', 'mark', 'lang', 'track', 'gain', 'note'].includes(key)) bad('field', `${key} cannot be set`);
        const o = m as unknown as Record<string, unknown>;
        if (value === null || value === undefined) delete o[key]; else o[key] = clone(value);
    },
    fix(doc, { id, heard, right }) {
        const m = Object.hasOwn(doc.media, id) ? doc.media[id] : bad('ref', `no media ${id}`);
        if (typeof heard !== 'string' || !heard.trim() || ['__proto__', 'constructor'].includes(heard)) bad('value', 'a correction needs the words that were heard');
        const all = { ...m.fix };
        if (right === null) delete all[heard]; else all[heard] = String(right);
        if (Object.keys(all).length) m.fix = all; else delete m.fix;
    },
    film(doc, { key, value }) {
        if (!['width', 'height', 'captions'].includes(key)) bad('field', `${key} cannot be set`);
        const o = doc as unknown as Record<string, unknown>;
        if (value === null || value === undefined) delete o[key]; else o[key] = clone(value);
    },
};

/** One value per path, so two edits collide only where they touch the same thing. */
function flat(doc: CutDoc) {
    const out = new Map<string, unknown>();
    for (const k of ['fps', 'width', 'height', 'captions'] as const) if (doc[k] !== undefined) out.set('film#' + k, doc[k]);
    for (const [id, m] of Object.entries(doc.media)) {
        out.set('media:' + id, true);
        for (const [k, v] of Object.entries(m)) {
            if (k === 'fix' && v) for (const [heard, right] of Object.entries(v)) out.set(`media:${id}#fix.${heard}`, right);
            else if (v !== undefined) out.set(`media:${id}#${k}`, v);
        }
    }
    for (const track of doc.tracks) out.set('track:' + track.id, track.kind);
    for (const track of doc.tracks) for (const c of track.clips) {
        const ref = refOf(track, c);
        out.set(ref, true);
        for (const [k, v] of Object.entries(c)) {
            if ((k === 'props' || k === 'cues') && v) for (const [p, x] of Object.entries(v)) out.set(`${ref}#${k}.${p}`, x);
            else if (k !== 'id' && v !== undefined) out.set(`${ref}#${k}`, v);
        }
    }
    return out;
}
const order = (doc: CutDoc) => new Map(doc.tracks.map(t => [t.id, t.clips.map(c => c.id)]));
export function changesOf(a: CutDoc, b: CutDoc): { changes: CutChange[]; order: OrderChange[] } {
    const x = flat(a), y = flat(b), changes: CutChange[] = [], orders: OrderChange[] = [], p = order(a), q = order(b);
    for (const path of new Set([...x.keys(), ...y.keys()])) if (!same(x.get(path), y.get(path))) changes.push({ path, before: x.get(path) ?? null, after: y.get(path) ?? null });
    for (const track of new Set([...p.keys(), ...q.keys()])) if (!same(p.get(track), q.get(track))) orders.push({ track, before: p.get(track) ?? [], after: q.get(track) ?? [] });
    return { changes, order: orders };
}
export const valuesAt = (doc: CutDoc, paths: string[]): Record<string, unknown> => { const f = flat(doc); return Object.fromEntries(paths.map(p => [p, f.get(p) ?? null])); };

/** Review a proposed edit before saving. Existing problems are not caused by this edit. */
export function cutImpact({ doc, before, after, changes }: Pick<CutOutcome, 'doc' | 'before' | 'after' | 'changes'>, ops: CutOp[] = []) {
    const key = (p: CutProblem) => p.ref + '#' + p.code + '#' + (p.cue ?? '');
    const had = new Set(before.problems.map(key)), loose = after.problems.filter(p => !had.has(key(p)));
    const touched = new Set(changes.map(c => c.path.split('#')[0]).filter(p => !p.startsWith('track:')));
    for (const o of ops) if (o.op === 'move') touched.add(fullRef(doc, o.clip));
    // what hangs on the film without being part of the edit: say so when it now sits on something else
    const previous = new Map(before.clips.map(c => [c.ref, c])), broken = new Set(loose.map(p => p.ref));
    const moved = after.clips.filter(c => {
        if (c.kind === 'main' || typeof c.at === 'number' || touched.has(c.ref) || broken.has(c.ref)) return false;
        const was = previous.get(c.ref);
        return was && under(before, was) !== under(after, c);
    }).map(c => c.ref);
    return { loose, touched, moved };
}

const outcome = (doc: CutDoc, next: CutDoc): CutOutcome => ({ doc: next, ...changesOf(doc, next), before: resolveCut(doc), after: resolveCut(next) });
/** Apply one edit or a list, all or nothing. Never changes `doc`. */
export function applyOps(doc: CutDoc, ops: CutOp | CutOp[]): CutOutcome {
    const next = clone(doc);
    for (const op of [ops].flat()) {
        if (!op || !Object.hasOwn(OPS, op.op)) bad('op', `unknown edit ${op?.op}`);
        (OPS[op.op] as (doc: CutDoc, op: CutOp) => void)(next, op);
        validate(next);
    }
    return outcome(doc, next);
}

/** Take back one earlier edit and keep the ones made since. Refuses when a later edit changed the same thing. */
export function revert(doc: CutDoc, { changes, order: orders }: { changes: CutChange[]; order: OrderChange[] }): CutOutcome {
    const now = flat(doc), next = clone(doc);
    const clash = changes.filter(c => !same(now.get(c.path) ?? null, c.after));
    // taking back what made a thing removes all of it, so whatever was done to it since has to be taken back first
    const known = new Set(changes.map(c => c.path));
    for (const c of changes) if (c.before === null && !c.path.includes('#')) for (const [path, value] of now) if (path.startsWith(c.path + '#') && !known.has(path)) clash.push({ path, before: null, after: value });
    if (clash.length) bad('changed-since', `changed since by a later edit: ${clash.map(c => c.path).slice(0, 6).join(', ')}. Undo that one first`, clash.map(c => ({ ...c, now: now.get(c.path) ?? null })));
    const fields = changes.filter(c => c.path.includes('#')), things = changes.filter(c => !c.path.includes('#'));
    for (const { path, before } of things) if (path.startsWith('track:')) {
        const id = path.slice(6);
        if (!before) next.tracks = next.tracks.filter(t => t.id !== id);
        else if (!next.tracks.some(t => t.id === id)) next.tracks.push({ id, kind: before as TrackKind, clips: [] });
    }
    for (const { path, before } of things) {
        if (path.startsWith('track:')) continue;
        if (path.startsWith('media:')) {
            const id = path.slice(6);
            if (before) next.media[id] = {} as CutDoc['media'][string]; else delete next.media[id];
            continue;
        }
        const cut = path.indexOf('/'), track = next.tracks.find(t => t.id === path.slice(0, cut)) ?? bad('ref', `no track ${path.slice(0, cut)}`), id = path.slice(cut + 1);
        if (!before) { track.clips = track.clips.filter(c => c.id !== id); continue; }
        // back after the nearest earlier neighbour that is still there
        const was = orders.find(o => o.track === track.id)?.before ?? [], left = was.slice(0, was.indexOf(id)).reverse().find(n => track.clips.some(c => c.id === n));
        track.clips.splice(left === undefined ? 0 : track.clips.findIndex(c => c.id === left) + 1, 0, { id });
    }
    for (const { path, before } of fields) {
        const cut = path.indexOf('#'), owner = path.slice(0, cut), key = path.slice(cut + 1);
        const target = owner === 'film' ? next : owner.startsWith('media:') ? next.media[owner.slice(6)]
            : next.tracks.flatMap(t => t.clips.map(c => ({ ref: refOf(t, c), c }))).find(x => x.ref === owner)?.c;
        if (!target) continue;   // the whole thing went away above
        const map = owner.startsWith('media:') && key.startsWith('fix.') ? 'fix' : key.startsWith('props.') ? 'props' : key.startsWith('cues.') ? 'cues' : '', holder = target as unknown as Record<string, unknown>;
        const o = map ? (holder[map] ??= {}) as Record<string, unknown> : holder, k = map ? key.slice(map.length + 1) : key;
        if (before === null) delete o[k]; else o[k] = clone(before);
        if (map === 'fix' && !Object.keys(o).length) delete holder.fix;
        for (const k of ['props', 'cues'] as const) if (k in target && !Object.keys((target as CutClip)[k] ?? {}).length) delete (target as CutClip)[k];
    }
    for (const o of orders) {
        const both = new Set(o.before.filter(id => o.after.includes(id))), rank = (list: string[]) => list.filter(id => both.has(id));
        if (same(rank(o.before), rank(o.after))) continue;   // clips came or went, nobody was moved
        const track = next.tracks.find(t => t.id === o.track);
        if (!track) continue;
        const ids = track.clips.map(c => c.id), here = ids.filter(id => both.has(id));
        if (!same(here, o.after.filter(id => here.includes(id)))) bad('changed-since', `clips on ${o.track} were moved again since. Undo that first`);
        const sorted = o.before.filter(id => here.includes(id)), clips = new Map(track.clips.map(c => [c.id, c]));
        const result = [...sorted];
        // clips added since keep the neighbour they have now
        ids.forEach((id, i) => { if (!both.has(id)) { const left = ids.slice(0, i).reverse().find(n => result.includes(n)); result.splice(left === undefined ? 0 : result.indexOf(left) + 1, 0, id); } });
        track.clips = result.map(id => clips.get(id)!);
    }
    validate(next);
    return outcome(doc, next);
}

/** One clip per line keeps text diffs and hand edits small. */
export function format(doc: CutDoc): string {
    const { media, tracks, ...head } = doc, j = (v: unknown) => JSON.stringify(v);
    const rows = Object.entries(head).filter(e => e[1] !== undefined).map(([k, v]) => `  ${j(k)}: ${j(v)}`);
    const items = Object.entries(media).map(([id, m]) => `    ${j(id)}: ${j(m)}`);
    rows.push(`  "media": {${items.length ? '\n' + items.join(',\n') + '\n  ' : ''}}`);
    const line = ({ clips, ...t }: CutTrack) => `    ${j(t).slice(0, -1)},"clips": [${clips.length ? '\n' + clips.map(c => '      ' + j(c)).join(',\n') + '\n    ' : ''}]}`;
    rows.push(`  "tracks": [\n${tracks.map(line).join(',\n')}\n  ]`);
    return `{\n${rows.join(',\n')}\n}\n`;
}
