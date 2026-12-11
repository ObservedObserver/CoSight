import React from 'react';
import { useAbsTime } from '{{kitName}}/runtime';
import cues from './subs.json';
import { INK, SANS } from './theme';

/** Burned-in subtitles: the cue whose [a, b) holds the clock. Delete this layer to ship a separate .srt instead. */
export function Subtitles() {
    const t = useAbsTime();
    const cue = (cues as { a: number; b: number; t: string }[]).find((c) => t >= c.a && t < c.b);
    if (!cue) return null;
    return (
        <div style={{ position: 'absolute', left: 0, right: 0, bottom: 92, textAlign: 'center', fontFamily: SANS, fontSize: 34, fontWeight: 500, color: INK, textShadow: '0 2px 12px rgba(0,0,0,0.6)' }}>
            {cue.t}
        </div>
    );
}
