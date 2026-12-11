import React, { createContext, useContext, useSyncExternalStore } from 'react';
import { director } from './director';

/* ------------------------------ clock ------------------------------ */

/** Absolute frame of the composition. */
export function useFrame() {
    return useSyncExternalStore(director.subscribe, director.getSnapshot);
}

const OffsetContext = createContext(0);

/** Time in seconds relative to the closest enclosing <Seq>. */
export function useTime() {
    const frame = useFrame();
    const offset = useContext(OffsetContext);
    return frame / director.fps - offset;
}

export function useAbsTime() {
    const frame = useFrame();
    return frame / director.fps - director.lead;
}

/** Film time (s) without the hook lead: for layers drawn before the story starts. */
export function useFilmTime() {
    const frame = useFrame();
    return frame / director.fps;
}

export function useSeqOffset() {
    return useContext(OffsetContext);
}

/**
 * Mounts children while the clock is inside [from - premount, from + dur + postmount).
 * Children see time relative to `from`.
 */
export function Seq({
    from,
    dur,
    premount = 0,
    postmount = 0,
    children,
    style,
    hidden,
}: {
    from: number;
    dur: number;
    premount?: number;
    postmount?: number;
    children: React.ReactNode;
    style?: React.CSSProperties;
    hidden?: boolean;
}) {
    const frame = useFrame();
    const parent = useContext(OffsetContext);
    const t = frame / director.fps - parent;
    if (t < from - premount || t >= from + dur + postmount) return null;
    const active = t >= from && t < from + dur;
    return (
        <OffsetContext.Provider value={parent + from}>
            <div
                style={{
                    position: 'absolute',
                    inset: 0,
                    visibility: active && !hidden ? 'visible' : 'hidden',
                    ...style,
                }}
            >
                {children}
            </div>
        </OffsetContext.Provider>
    );
}

/**
 * Sound-design cues at scene-local times. Registered with the director (absolute time) whenever the
 * clock is inside [at, at + 1) — the cue collector steps every 0.1s, so every cue is seen.
 */
export function useCues(list: [string, number, Record<string, unknown>?][]) {
    const t = useTime();
    const off = useContext(OffsetContext);
    for (const [type, at, extra] of list) if (t >= at && t < at + 1) director.cue({ t: off + at, type, ...(extra ?? {}) });
}

/** Pure clock shift (no mounting / visibility logic): children see `parentTime - by`. */
export function Shift({ by, children }: { by: number; children: React.ReactNode }) {
    const parent = useContext(OffsetContext);
    return <OffsetContext.Provider value={parent + by}>{children}</OffsetContext.Provider>;
}

/* ------------------------------ math ------------------------------ */

export type EasingFn = (x: number) => number;

export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a: number, b: number, p: number) => a + (b - a) * p;
export const prog = (t: number, start: number, dur: number) => clamp((t - start) / dur);

function cubicBezier(x1: number, y1: number, x2: number, y2: number): EasingFn {
    const cx = 3 * x1,
        bx = 3 * (x2 - x1) - cx,
        ax = 1 - cx - bx;
    const cy = 3 * y1,
        by = 3 * (y2 - y1) - cy,
        ay = 1 - cy - by;
    const sx = (t: number) => ((ax * t + bx) * t + cx) * t;
    const sy = (t: number) => ((ay * t + by) * t + cy) * t;
    const dsx = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
    return (x: number) => {
        if (x <= 0) return 0;
        if (x >= 1) return 1;
        let t = x;
        for (let i = 0; i < 8; i++) {
            const e = sx(t) - x;
            const d = dsx(t);
            if (Math.abs(e) < 1e-6) break;
            if (Math.abs(d) < 1e-6) break;
            t -= e / d;
        }
        // fall back to bisection when Newton wanders off
        if (t < 0 || t > 1 || Math.abs(sx(t) - x) > 1e-4) {
            let lo = 0,
                hi = 1;
            t = x;
            for (let i = 0; i < 30; i++) {
                const v = sx(t);
                if (Math.abs(v - x) < 1e-6) break;
                if (v < x) lo = t;
                else hi = t;
                t = (lo + hi) / 2;
            }
        }
        return sy(t);
    };
}

export const Easing = {
    linear: (x: number) => x,
    inQuad: (x: number) => x * x,
    outQuad: (x: number) => 1 - (1 - x) * (1 - x),
    inOutQuad: (x: number) => (x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2),
    inCubic: (x: number) => x * x * x,
    outCubic: (x: number) => 1 - Math.pow(1 - x, 3),
    inOutCubic: (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2),
    outQuart: (x: number) => 1 - Math.pow(1 - x, 4),
    inQuart: (x: number) => x * x * x * x,
    inOutQuart: (x: number) => (x < 0.5 ? 8 * x * x * x * x : 1 - Math.pow(-2 * x + 2, 4) / 2),
    outQuint: (x: number) => 1 - Math.pow(1 - x, 5),
    inQuint: (x: number) => x * x * x * x * x,
    inOutQuint: (x: number) => (x < 0.5 ? 16 * x ** 5 : 1 - Math.pow(-2 * x + 2, 5) / 2),
    outExpo: (x: number) => (x === 1 ? 1 : 1 - Math.pow(2, -10 * x)),
    inExpo: (x: number) => (x === 0 ? 0 : Math.pow(2, 10 * x - 10)),
    inOutExpo: (x: number) =>
        x === 0 ? 0 : x === 1 ? 1 : x < 0.5 ? Math.pow(2, 20 * x - 10) / 2 : (2 - Math.pow(2, -20 * x + 10)) / 2,
    outBack: (x: number, s = 1.70158) => 1 + (s + 1) * Math.pow(x - 1, 3) + s * Math.pow(x - 1, 2),
    inBack: (x: number, s = 1.70158) => (s + 1) * x * x * x - s * x * x,
    outCirc: (x: number) => Math.sqrt(1 - Math.pow(x - 1, 2)),
    inOutSine: (x: number) => -(Math.cos(Math.PI * x) - 1) / 2,
    outSine: (x: number) => Math.sin((x * Math.PI) / 2),
    /** Drop and bounce twice to rest (Penner). */
    outBounce: (x: number) => {
        const n = 7.5625,
            d = 2.75;
        if (x < 1 / d) return n * x * x;
        if (x < 2 / d) return n * (x -= 1.5 / d) * x + 0.75;
        if (x < 2.5 / d) return n * (x -= 2.25 / d) * x + 0.9375;
        return n * (x -= 2.625 / d) * x + 0.984375;
    },
    bezier: cubicBezier,
    /** Apple-like "ease out" with a long soft landing. */
    smooth: cubicBezier(0.22, 1, 0.36, 1),
    /** Snappy in-out used for camera moves. */
    camera: cubicBezier(0.65, 0, 0.35, 1),
    /** Fast attack, very long tail. */
    swift: cubicBezier(0.16, 1, 0.3, 1),
};

export type Extrapolate = 'clamp' | 'extend';

/** Piecewise interpolation (like Remotion's interpolate). */
export function interp(
    t: number,
    input: number[],
    output: number[],
    opts: { easing?: EasingFn | EasingFn[]; extrapolate?: Extrapolate } = {}
): number {
    const { easing = Easing.linear, extrapolate = 'clamp' } = opts;
    if (t <= input[0]) {
        if (extrapolate === 'clamp') return output[0];
    }
    if (t >= input[input.length - 1]) {
        if (extrapolate === 'clamp') return output[output.length - 1];
    }
    let i = 0;
    while (i < input.length - 2 && t > input[i + 1]) i++;
    const span = input[i + 1] - input[i];
    const raw = span === 0 ? 1 : (t - input[i]) / span;
    const e = Array.isArray(easing) ? easing[i] ?? Easing.linear : easing;
    const p = extrapolate === 'clamp' ? e(clamp(raw)) : e(raw);
    return output[i] + (output[i + 1] - output[i]) * p;
}

/**
 * Damped spring from 0 → 1 evaluated analytically at `t` seconds.
 * stiffness/damping/mass follow the usual react-spring conventions.
 */
export function spring(t: number, { stiffness = 170, damping = 26, mass = 1, velocity = 0 } = {}) {
    if (t <= 0) return 0;
    const w0 = Math.sqrt(stiffness / mass);
    const zeta = damping / (2 * Math.sqrt(stiffness * mass));
    const x0 = -1; // displacement from target
    const v0 = velocity;
    let x: number;
    if (zeta < 1) {
        const wd = w0 * Math.sqrt(1 - zeta * zeta);
        x = Math.exp(-zeta * w0 * t) * (x0 * Math.cos(wd * t) + ((v0 + zeta * w0 * x0) / wd) * Math.sin(wd * t));
    } else if (zeta === 1) {
        x = Math.exp(-w0 * t) * (x0 + (v0 + w0 * x0) * t);
    } else {
        const r1 = -w0 * (zeta - Math.sqrt(zeta * zeta - 1));
        const r2 = -w0 * (zeta + Math.sqrt(zeta * zeta - 1));
        const c2 = (v0 - r1 * x0) / (r2 - r1);
        const c1 = x0 - c2;
        x = c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t);
    }
    return 1 + x;
}

/* --------------------------- keyframes ---------------------------- */

export type Keyframe<T extends Record<string, number>> = { t: number; v: T; ease?: EasingFn };

/** Interpolate a record of numbers along keyframes (ease applies to the segment ending at that key). */
export function keyframes<T extends Record<string, number>>(t: number, kfs: Keyframe<T>[]): T {
    if (t <= kfs[0].t) return { ...kfs[0].v };
    const last = kfs[kfs.length - 1];
    if (t >= last.t) return { ...last.v };
    let i = 0;
    while (i < kfs.length - 2 && t > kfs[i + 1].t) i++;
    const a = kfs[i],
        b = kfs[i + 1];
    const p = (b.ease ?? Easing.camera)(clamp((t - a.t) / (b.t - a.t)));
    const out: Record<string, number> = {};
    for (const k of Object.keys(b.v)) {
        const av = (a.v as any)[k] ?? (b.v as any)[k];
        out[k] = av + ((b.v as any)[k] - av) * p;
    }
    for (const k of Object.keys(a.v)) if (!(k in out)) out[k] = (a.v as any)[k];
    return out as T;
}

/* --------------------------- randomness --------------------------- */

export function mulberry32(seed: number) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Deterministic hash noise in [0,1). */
export function hash01(n: number) {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
    return s - Math.floor(s);
}
