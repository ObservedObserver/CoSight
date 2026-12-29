import React from 'react';
import { portableGraphics } from './cut-art';
import { mountFilm } from './mount';
import { Seq } from './timeline';

/** The resolved cut, as the kit hands it to the page: film frames, only the clips the page draws. */
type Cut = {
    fps: number;
    width: number;
    height: number;
    frames: number;
    /** Set while the kit renders one graphic: nothing but the graphic may be opaque. */
    transparent?: boolean;
    clips: { ref: string; graphic?: string; props?: Record<string, unknown>; beats?: Record<string, number>; start: number; end: number }[];
};

/**
 * Every graphic gets its clip's "props", `dur` (its length in seconds) and `cues`: the moments named with --cue, in
 * seconds from its start. useTime() is 0 when it appears. Time what happens inside by cues, so it stays on the words
 * after a cut.
 */
export type GraphicProps<P = Record<string, unknown>> = P & { dur: number; cues: Record<string, number> };

/**
 * Show the graphics of film.json. The exported components of `graphics` are what "graphic" in a clip can name.
 * Opened by a person, the page shows them on black, without the footage. `vk cut render` puts them over the picture.
 */
export async function mountGraphics(graphics: Record<string, unknown>, options: { prepare?: () => Promise<unknown>; root?: HTMLElement } = {}) {
    let cut = (window as unknown as { __vkCut?: Cut }).__vkCut;
    if (!cut) {
        const r = await fetch('/__vk/cut');
        if (!r.ok) throw new Error(`film.json could not be read: ${await r.text()}`);
        cut = (await r.json()) as Cut;
    }
    const { fps, width, height, frames, clips, transparent } = cut;
    // A project's own components always take precedence, including its own Still format.
    const stills = Object.hasOwn(graphics, 'Still') ? [] : clips.filter(c => c.graphic === 'Still').map(c => c.props?.image);
    graphics = { ...await portableGraphics(stills), ...graphics };
    for (const c of clips) if (c.graphic && typeof graphics[c.graphic] !== 'function' && typeof graphics[c.graphic] !== 'object') throw new Error(`src/graphics.tsx does not export ${c.graphic} (used by ${c.ref}). It exports ${Object.keys(graphics).join(', ') || 'nothing'}`);
    if (transparent) {
        const style = document.createElement('style');
        style.textContent = 'html, body, #root { background: transparent !important; }';
        document.head.append(style);
    }
    const Stage = () => (
        <>
            {clips.map((c) => {
                if (!c.graphic) return null;
                const G = graphics[c.graphic] as React.ComponentType<Record<string, unknown>>;
                return (
                    <Seq key={c.ref} from={c.start / fps} dur={(c.end - c.start) / fps}>
                        <G {...c.props} dur={(c.end - c.start) / fps} cues={Object.fromEntries(Object.entries(c.beats ?? {}).map(([k, f]) => [k, f / fps]))} />
                    </Seq>
                );
            })}
        </>
    );
    return mountFilm({ ...options, load: () => ({ component: Stage, duration: Math.max(1, frames) / fps, fps, width, height }) });
}
