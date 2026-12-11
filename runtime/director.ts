import { flushSync } from 'react-dom';

/**
 * The director owns the virtual clock. In render mode the capture script calls
 * `setFrame(f)` for every frame in order; the page renders that instant, waits
 * until asynchronous work has finished (tracked promises, busy checks, DOM
 * mutations under observed roots), freezes CSS animations at the virtual time
 * and only then lets the frame be captured.
 *
 * This object is the page contract of the kit (docs/page-contract.md): it is
 * published as `window.__director`, and vk drives a film through nothing else.
 */

export type Cue = { t: number; type: string; [k: string]: unknown };

type Hook = (t: number) => void;

// rAF stalls in hidden tabs (preview pane); race it with a timeout.
const raf = () =>
    new Promise<void>((r) => {
        let done = false;
        const fin = () => {
            if (!done) {
                done = true;
                r();
            }
        };
        requestAnimationFrame(fin);
        setTimeout(fin, 40);
    });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

class Director {
    fps = 60;
    width = 1920;
    height = 1080;
    duration = 10;
    /** Seconds of film before the story's clock starts (the music-only hook); scenes see film time − lead. */
    lead = 0;
    frame = 0;
    renderMode = false;
    ready = false;

    private listeners = new Set<() => void>();
    private pending = new Set<Promise<unknown>>();
    private busy = new Set<() => boolean>();
    private hooks = new Set<Hook>();
    private tasks = new Set<(t: number) => Promise<void> | void>();
    private roots = new Set<Node>();
    private lastMutation = 0;
    private settleRequests = 0;
    private mo: MutationObserver;
    cues: Cue[] = [];

    constructor() {
        this.mo = new MutationObserver((records) => {
            if (records.length) this.lastMutation = performance.now();
        });
    }

    get time() {
        return this.frame / this.fps;
    }

    get totalFrames() {
        return Math.round(this.duration * this.fps);
    }

    subscribe = (l: () => void) => {
        this.listeners.add(l);
        return () => {
            this.listeners.delete(l);
        };
    };

    getSnapshot = () => this.frame;

    /** Render one frame and resolve once it is safe to capture. */
    async setFrame(f: number) {
        this.frame = f;
        flushSync(() => {
            this.listeners.forEach((l) => l());
        });
        this.flushWaiters();
        for (const task of Array.from(this.tasks)) await task(this.time);
        await this.settle();
        this.runHooks();
    }

    addTask(fn: (t: number) => Promise<void> | void) {
        this.tasks.add(fn);
        return () => {
            this.tasks.delete(fn);
        };
    }

    /** Re-run the per-frame DOM hooks (used after async content appears). */
    runHooks() {
        const t = this.time;
        this.hooks.forEach((h) => {
            try {
                h(t);
            } catch (e) {
                console.error(e);
            }
        });
        // Our own hook-driven mutations must not count as the page still being busy.
        this.mo.takeRecords();
        seekAnimations(t);
    }

    /** Ask the next settle to wait for the DOM to go quiet. */
    requestSettle() {
        this.settleRequests++;
    }

    track<T>(p: Promise<T>): Promise<T> {
        this.pending.add(p);
        this.requestSettle();
        p.finally(() => this.pending.delete(p));
        return p;
    }

    addBusy(fn: () => boolean) {
        this.busy.add(fn);
        return () => {
            this.busy.delete(fn);
        };
    }

    addHook(fn: Hook) {
        this.hooks.add(fn);
        return () => {
            this.hooks.delete(fn);
        };
    }

    observe(root: Node) {
        if (this.roots.has(root)) return;
        this.roots.add(root);
        this.mo.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
        this.requestSettle();
    }

    isBusy() {
        if (this.pending.size > 0) return true;
        for (const b of this.busy) if (b()) return true;
        return false;
    }

    async settle() {
        const start = performance.now();
        const mark = this.lastMutation;
        await raf();
        const slow = this.settleRequests > 0 || this.isBusy() || this.lastMutation !== mark;
        if (!slow) return;
        this.settleRequests = 0;
        const quietMs = 140;
        while (performance.now() - start < 15000) {
            await sleep(16);
            if (this.isBusy()) continue;
            if (performance.now() - this.lastMutation < quietMs) continue;
            if (this.settleRequests > 0) {
                this.settleRequests = 0;
                continue;
            }
            break;
        }
        await document.fonts.ready;
        await raf();
    }

    /** Promise that resolves once the virtual clock reaches `t` (never blocks settle). */
    private waiters: { t: number; resolve: () => void }[] = [];
    /** Scheduled (virtual) time of the script event currently executing, if any. */
    eventTime: number | null = null;
    /** Scene cut times — safe split points for parallel rendering. */
    cuts: number[] = [];
    waitUntil(t: number) {
        if (t <= this.time + 1e-9) return Promise.resolve();
        return new Promise<void>((resolve) => this.waiters.push({ t, resolve }));
    }
    /** Virtual delay measured from the scheduled time of the current script event. */
    delay(seconds: number) {
        return this.waitUntil((this.eventTime ?? this.time) + seconds);
    }
    flushWaiters() {
        const now = this.time;
        const due = this.waiters.filter((w) => w.t <= now + 1e-9);
        this.waiters = this.waiters.filter((w) => w.t > now + 1e-9);
        due.forEach((w) => w.resolve());
        if (due.length) this.requestSettle();
    }

    cue(c: Cue) {
        const t = Math.round(c.t * 1000) / 1000;
        if (!this.cues.some((x) => Math.abs(x.t - t) < 1e-3 && x.type === c.type)) this.cues.push({ ...c, t });
    }
}

export const director = new Director();
(window as any).__director = director;

/* ---------------------------------------------------------------- */
/* Virtual time for CSS animations / transitions.                    */
/* In render mode the capture script freezes the document timeline   */
/* via CDP; here every animation is seeked to its virtual age.       */
/* ---------------------------------------------------------------- */

const shadowRoots = new Set<ShadowRoot>();
export function registerShadowRoot(root: ShadowRoot) {
    shadowRoots.add(root);
    director.observe(root);
}

const born = new WeakMap<Animation, number>();

function seekAnimations(t: number) {
    if (!director.renderMode) return;
    const all = new Set<Animation>(document.getAnimations());
    shadowRoots.forEach((r) => {
        if (r.host.isConnected) r.getAnimations().forEach((a) => all.add(a));
    });
    all.forEach((a) => {
        if (!born.has(a)) born.set(a, t);
        const age = (t - born.get(a)!) * 1000;
        const timing = a.effect?.getComputedTiming();
        const end = typeof timing?.endTime === 'number' ? timing.endTime : Infinity;
        try {
            a.currentTime = Math.min(age, end === Infinity ? age : end);
        } catch (e) {
            /* ignore */
        }
    });
}
