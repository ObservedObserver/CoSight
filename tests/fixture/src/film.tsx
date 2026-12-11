import React from 'react';
import { ShotA, ShotB } from './shots_ab';
import { ShotC, ShotD } from './shots_cd';
import words from './words.json';

export const TOTAL = 12;
export const CUTS = [3, 6, 9];
const SHOTS = [ShotA, ShotB, ShotC, ShotD];

export function Film({ t }: { t: number }) {
    const i = Math.min(3, Math.floor(t / 3));
    const C = SHOTS[i];
    return (
        <div style={{ position: 'absolute', inset: 0, color: '#fff', font: '40px sans-serif' }}>
            <C key={i} t={t} label={words[i]} />
        </div>
    );
}
