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
    language: HTMLSelectElement;
    'rec-device': HTMLSelectElement;
    'timeline-zoom': HTMLSelectElement;
    'cmp-panel': HTMLDetailsElement;
    'prev-round': HTMLDetailsElement;
    'project-info': HTMLDetailsElement;
    'takes-box': HTMLDetailsElement;
    'assembly-canvas': HTMLCanvasElement;
    'rec-badge-meter': HTMLCanvasElement;
    'rec-meter': HTMLCanvasElement;
    tl: HTMLCanvasElement;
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
