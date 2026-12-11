import React from 'react';
import { fmt } from './util';
import { BG } from './theme';

const SIZE = 80;

export function ShotA({ t, label }: { t: number; label: string }) {
    return (
        <div style={{ position: 'absolute', inset: 0, background: BG }}>
            <div style={{ position: 'absolute', left: 40 + t * 60, top: 100, width: SIZE, height: SIZE, background: '#cc2222' }} />
            <div>{label} {fmt(t)}</div>
        </div>
    );
}

export function ShotB({ t, label }: { t: number; label: string }) {
    const color = '#00aa00';
    return (
        <div style={{ position: 'absolute', inset: 0, background: color }}>
            <div>{label} {t.toFixed(1)}</div>
        </div>
    );
}

export function Unused() {
    return <div>never mounted 1</div>;
}
