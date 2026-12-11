import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { CUTS, Film, TOTAL } from './film';

const P = new URLSearchParams(location.search);
const fps = Number(P.get('fps') || 30);
const root = createRoot(document.getElementById('root')!);
const draw = (t: number) => flushSync(() => root.render(<Film t={t} />));
const director = { ready: false, fps, totalFrames: Math.round(TOTAL * fps), cuts: CUTS, width: 640, height: 360, cues: [], setFrame: async (f: number) => {
        draw(f / fps);
        // like the real engines, a frame is not done until its images are decoded
        await Promise.all([...document.images].map((im) => im.decode().catch(() => {})));
    },
};
(window as any).__director = director;
draw(Number(P.get('t') || 0));
director.ready = true;
