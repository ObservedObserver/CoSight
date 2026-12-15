import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { director } from './director';
import { useFrame } from './timeline';

/** One cut of a film: a component drawn on the virtual clock, and how long and how large it is. */
export type Composition = {
    component: React.ComponentType;
    /** Seconds. */
    duration: number;
    fps?: number;
    /** Scene cuts in story seconds (SHOTS.from). mountFilm adds lead to publish page-time split points. */
    cuts?: number[];
    width?: number;
    height?: number;
    /** Page seconds before the story starts. Scenes see page time − lead. */
    lead?: number;
    /** Awaited before the first frame (preload images, decode fonts, warm up WebGL). */
    prepare?: () => Promise<unknown>;
};

export type MountOptions = {
    /** Composition by id (the page's `?comp=` parameter). Async, so a cut's code loads only when it is asked for. */
    load: (id: string) => Composition | undefined | Promise<Composition | undefined>;
    /** The composition shown without `?comp=`. */
    defaultComp?: string;
    /** Awaited before the first frame, for every composition (fonts, usually). */
    prepare?: () => Promise<unknown>;
    /** Where the film is drawn; `#root` by default. It is sized to the composition. */
    root?: HTMLElement;
};

/** Play / pause, a scrubber and the clock under the stage, when the page is opened by a person (no `?render`). */
function Controls() {
    const frame = useFrame();
    const [playing, setPlaying] = useState(false);
    useEffect(() => {
        if (!playing) return;
        let stop = false;
        const t0 = performance.now() - (director.frame / director.fps) * 1000;
        (async () => {
            while (!stop) {
                const f = Math.floor(((performance.now() - t0) / 1000) * director.fps);
                if (f >= director.totalFrames) break;
                await director.setFrame(f);
                await new Promise((r) => requestAnimationFrame(r));
            }
            setPlaying(false);
        })();
        return () => {
            stop = true;
        };
    }, [playing]);
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.code === 'Space') setPlaying((p) => !p);
            if (e.code === 'ArrowRight') director.setFrame(Math.min(director.totalFrames - 1, director.frame + (e.shiftKey ? director.fps : 1)));
            if (e.code === 'ArrowLeft') director.setFrame(Math.max(0, director.frame - (e.shiftKey ? director.fps : 1)));
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);
    return (
        <div style={{ position: 'fixed', left: 0, right: 0, bottom: 0, height: 56, display: 'flex', alignItems: 'center', gap: 12, padding: '0 16px', background: '#111', color: '#ddd', font: '13px ui-monospace, monospace', zIndex: 99999 }}>
            <button onClick={() => setPlaying((p) => !p)} style={{ width: 70 }}>
                {playing ? 'pause' : 'play'}
            </button>
            <input type="range" min={0} max={director.totalFrames - 1} value={frame} onChange={(e) => director.setFrame(Number(e.target.value))} style={{ flex: 1 }} />
            <span style={{ width: 150, textAlign: 'right' }}>
                {(frame / director.fps).toFixed(2)}s / {director.duration}s
            </span>
        </div>
    );
}

/**
 * Mount the composition the URL asks for and publish it through `window.__director`.
 *
 *   /?comp=<id>              opened by a person: the stage scaled to the window, with play controls
 *   /?comp=<id>&render=1&t=<seconds>&fps=<fps>     opened by vk: the stage at its real size, no controls
 *
 * `director.ready` turns true once the first frame is drawn; vk waits for it.
 */
export async function mountFilm(options: MountOptions) {
    const params = new URLSearchParams(location.search);
    const id = params.get('comp') ?? options.defaultComp ?? 'film';
    const renderMode = params.has('render');
    const comp = await options.load(id);
    if (!comp) throw new Error(`unknown composition ${id}`);

    director.fps = Number(params.get('fps') ?? comp.fps ?? 60);
    director.duration = comp.duration;
    director.lead = comp.lead ?? 0;
    director.cuts = (comp.cuts ?? []).map(c => c + director.lead);
    director.width = comp.width ?? 1920;
    director.height = comp.height ?? 1080;
    director.renderMode = renderMode;

    const rootEl = options.root ?? document.getElementById('root');
    if (!rootEl) throw new Error('mountFilm: the page has no #root element');
    rootEl.style.width = `${director.width}px`;
    rootEl.style.height = `${director.height}px`;

    const fitStage = () => {
        if (renderMode) return;
        const s = Math.min(window.innerWidth / director.width, (window.innerHeight - 56) / director.height);
        rootEl.style.transformOrigin = '0 0';
        rootEl.style.transform = `scale(${s})`;
    };
    window.addEventListener('resize', fitStage);
    fitStage();

    // Before the first frame, so that frame already has the final fonts and assets.
    await Promise.all([options.prepare?.(), comp.prepare?.()]);
    const Comp = comp.component;
    createRoot(rootEl).render(<Comp />);
    if (!renderMode) {
        const controls = document.createElement('div');
        document.body.appendChild(controls);
        createRoot(controls).render(<Controls />);
    }
    const startFrame = Math.round(Number(params.get('t') ?? 0) * director.fps);
    await new Promise((r) => requestAnimationFrame(r));
    await director.setFrame(startFrame);
    // a second pass lets premounted WebGL scenes compile their shaders before the first capture
    await director.setFrame(startFrame);
    director.ready = true;
    return director;
}
