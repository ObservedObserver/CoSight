// Controls shared by the page and the optional review panels.
interface Controls {
    'cmp-toggle': HTMLButtonElement;
    'timeline-zoom-in': HTMLButtonElement;
    'timeline-zoom-out': HTMLButtonElement;
    frame: HTMLIFrameElement;
    audio: HTMLAudioElement;
    'blind-link': HTMLAnchorElement;
    text: HTMLTextAreaElement;
    rate: HTMLInputElement;
    'assembly-search': HTMLInputElement;
    'rec-mute-film': HTMLInputElement;
    'mine-toggle': HTMLInputElement;
    language: HTMLSelectElement;
    'rec-device': HTMLSelectElement;
    'timeline-zoom': HTMLSelectElement;
    'prev-round': HTMLDetailsElement;
    'project-info': HTMLDetailsElement;
    'takes-box': HTMLDetailsElement;
    'assembly-canvas': HTMLCanvasElement;
    'rec-badge-meter': HTMLCanvasElement;
    'rec-meter': HTMLCanvasElement;
    'rec-start': HTMLButtonElement;
    'thumbs-action': HTMLButtonElement;
    'round-new': HTMLButtonElement;
    save: HTMLButtonElement;
}

export function $<K extends keyof Controls>(id: K): Controls[K];
export function $(id: string): HTMLElement;
export function $(id: string) {
    return document.getElementById(id)!;
}

export function node<T extends keyof HTMLElementTagNameMap>(tag: T, text?: string | null, cls?: string | null) {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    if (cls) element.className = cls;
    return element;
}

export function errorMessage(error: unknown) {
    return error instanceof Error ? error.message : String(error);
}

/** Film time without the hundredths, for lists and labels. Rounded like the player's clock, so 0:59.999 never reads 0:59. */
export function shortTime(t: number) {
    const s = Math.floor(Math.round(Math.max(0, t) * 100) / 100);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

/** Who wrote a note, as the axis and the notes list show them: one colour and one row per person or model family. */
export interface Reviewer { key: string; name: string; color: string; round: boolean }
// Not the colours the timeline already uses: teal voice, violet text, orange changes.
const FAMILIES: [RegExp, Reviewer][] = [
    [/codex|openai|\bgpt/i, { key: 'codex', name: 'Codex', color: '#7db4ff', round: false }],
    [/gemini/i, { key: 'gemini', name: 'Gemini', color: '#f19ac2', round: false }],
    [/claude|\b(?:opus|sonnet|haiku|fable)\b/i, { key: 'claude', name: 'Claude', color: '#e6cf7a', round: false }],
];
const OTHERS = ['#a9d6b5', '#d9b8a0', '#a8c9d4', '#c8c2b8'];

/** The same model under a longer name keeps its colour; a role nobody knows gets one from its own name. */
export function reviewer(role?: string): Reviewer {
    if (!role) return { key: '', name: '', color: '#f7f8f8', round: true };
    const known = FAMILIES.find(([name]) => name.test(role));
    if (known) return known[1];
    let hash = 0;
    for (const ch of role) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
    return { key: role, name: role, color: OTHERS[hash % OTHERS.length], round: false };
}

export const MOMENT_SECONDS = 3;
/** Notes about the same few seconds, in time order. The span is measured from the first one, so notes never chain across a scene. */
export function moments<T extends { t: number }>(notes: readonly T[]): T[][] {
    const out: T[][] = [];
    for (const n of [...notes].sort((a, b) => a.t - b.t)) {
        const last = out.at(-1);
        if (last && n.t - last[0].t <= MOMENT_SECONDS) last.push(n); else out.push([n]);
    }
    return out;
}
/** Two reviewers or more spoke about this moment. Two agents of one family still count as two. */
export const shared = (moment: readonly { role?: string }[]) => new Set(moment.map(n => n.role || '')).size > 1;
/** Nothing left to do for the agent. A question waits for the reviewer, so it stays open. */
export const settled = (n: { resolution?: { status: string } }) => ['done', 'declined'].includes(n.resolution?.status || '');
