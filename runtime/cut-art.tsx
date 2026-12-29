import React, { useLayoutEffect, useRef } from 'react';
import { paintCaption, paintMotion, paintStill, paintTitle, type CUT_ART } from 'cosight/cut-art';
import { director } from './director';
import { useTime } from './timeline';

function Canvas({ draw }: { draw: (ctx: CanvasRenderingContext2D) => void }) {
    const canvas = useRef<HTMLCanvasElement>(null);
    useLayoutEffect(() => {
        const ctx = canvas.current!.getContext('2d')!;
        ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
        draw(ctx);
    }, [draw]);
    return <canvas ref={canvas} width={director.width} height={director.height} style={{ display: 'block' }} />;
}

function Motion({ source = 'orbit', offset = 0 }: { source?: string; offset?: number }) {
    const local = useTime();
    return <Canvas draw={ctx => paintMotion(ctx, source, offset + local)} />;
}

function NativeTitle({ title = '', subtitle = '', dur, motion = false, offset = 0, hidden }: {
    title?: string; subtitle?: string; dur: number; motion?: boolean; offset?: number; hidden?: boolean;
}) {
    const local = useTime();
    if (hidden) return null;
    return <Canvas draw={ctx => paintTitle(ctx, title, subtitle, local, dur, motion, offset)} />;
}

function NativeCaption({ text = '', size = 36, top = false, hidden }: { text?: string; size?: number; top?: boolean; hidden?: boolean }) {
    if (hidden) return null;
    return <Canvas draw={ctx => paintCaption(ctx, text, size, top)} />;
}

/** Decode before the director is ready, including a still first shown on a seek. */
export async function portableGraphics(stills: unknown[]) {
    const images = new Map<string, HTMLImageElement>();
    for (const data of new Set(stills)) {
        if (typeof data !== 'string' || !/^data:image\/(png|jpeg);base64,/i.test(data)) throw new Error('Still needs a PNG or JPEG data URL in props.image');
        const image = new Image();
        image.src = data;
        await image.decode();
        images.set(data, image);
    }
    function Still({ image }: { image: string }) {
        return <Canvas draw={ctx => paintStill(ctx, images.get(image)!)} />;
    }
    return { Still, Motion, NativeTitle, NativeCaption } satisfies Record<typeof CUT_ART[number], unknown>;
}
