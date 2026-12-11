import React from 'react';
import { clamp, Easing, useAbsTime } from '{{kitName}}/runtime';
import { ACCENT, DIM, INK, LINE, MONO, SANS } from '../theme';

/** Shot 3. A row of rendered segments; one is edited and only that one is drawn again. */
export function Rerender({ from }: { from: number; to: number }) {
    const t = useAbsTime() - from;
    const edited = 4;
    const redo = Easing.smooth(clamp((t - 0.9) / 1.0));
    return (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', fontFamily: SANS }}>
            <div style={{ display: 'flex', gap: 14 }}>
                {Array.from({ length: 9 }, (_, i) => {
                    const hot = i === edited;
                    return (
                        <div key={i} style={{ position: 'relative', width: 150, height: 92, borderRadius: 10, border: `2px solid ${hot ? ACCENT : LINE}`, overflow: 'hidden', opacity: clamp((t - i * 0.05) / 0.4) }}>
                            <div style={{ position: 'absolute', inset: 0, background: hot ? ACCENT : DIM, opacity: hot ? 0.28 : 0.14, width: hot ? `${redo * 100}%` : '100%' }} />
                        </div>
                    );
                })}
            </div>
            <div style={{ marginTop: 52, fontFamily: MONO, fontSize: 32, color: INK }}>
                9 segments · <span style={{ color: ACCENT }}>1 rendered</span>, 8 reused
            </div>
        </div>
    );
}
