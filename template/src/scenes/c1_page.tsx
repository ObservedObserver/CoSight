import React from 'react';
import { Easing, interp, useAbsTime } from '{{kitName}}/runtime';
import { ACCENT, DIM, INK, LINE, MONO, SANS } from '../theme';

type ShotProps = { from: number; to: number };
const centre: React.CSSProperties = { position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', fontFamily: SANS };

/** Shot 1. Everything is computed from `t`: no timers, no CSS transitions, so frame N always looks the same. */
export function Title({ from }: ShotProps) {
    const t = useAbsTime() - from;
    const rise = interp(t, [0.2, 1.1], [0, 1], { easing: Easing.swift });
    return (
        <div style={centre}>
            <div style={{ fontFamily: MONO, fontSize: 24, letterSpacing: '0.08em', color: DIM, opacity: interp(t, [0, 0.6], [0, 1]) }}>video-kit</div>
            <div style={{ marginTop: 28, fontSize: 104, fontWeight: 600, letterSpacing: '-0.02em', color: INK, opacity: rise, transform: `translateY(${(1 - rise) * 24}px)` }}>A film is a web page</div>
        </div>
    );
}

/** Shot 2. A dot on a curve and the clock that puts it there. */
export function Clock({ from, to }: ShotProps) {
    const t = useAbsTime() - from;
    const p = interp(t, [0.3, to - from - 0.4], [0, 1], { easing: Easing.smooth });
    const W = 1200, H = 360;
    const y = (x: number) => H / 2 - Math.sin(x * Math.PI * 2) * 130;
    const path = Array.from({ length: 121 }, (_, i) => `${i ? 'L' : 'M'}${((i / 120) * W).toFixed(1)},${y(i / 120).toFixed(1)}`).join(' ');
    return (
        <div style={centre}>
            <svg width={W} height={H} style={{ overflow: 'visible' }}>
                <path d={path} fill="none" stroke={LINE} strokeWidth={3} />
                <circle cx={p * W} cy={y(p)} r={16} fill={ACCENT} />
            </svg>
            <div style={{ marginTop: 56, fontFamily: MONO, fontSize: 40, color: INK }}>
                frame = f(<span style={{ color: ACCENT }}>t = {(from + t).toFixed(2)} s</span>)
            </div>
        </div>
    );
}
