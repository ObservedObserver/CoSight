import React, { useMemo } from 'react';
import { fmt } from './util';
import { table } from './table';

export function ShotC({ t, label }: { t: number; label: string }) {
    return (
        <div style={{ position: 'absolute', inset: 0, background: '#333366' }}>
            <div>{label} {fmt(t)}</div>
        </div>
    );
}

export function ShotD({ t, label }: { t: number; label: string }) {
    // computed once, when the shot mounts
    const rows = useMemo(() => table(), []);
    return (
        <div style={{ position: 'absolute', inset: 0, background: '#663333' }}>
            <div>{label} {rows.join(' ')} {t.toFixed(1)}</div>
            <img src="/dot.svg" style={{ position: 'absolute', left: 300, top: 150, width: 100 }} />
        </div>
    );
}
