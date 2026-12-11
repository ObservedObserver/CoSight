import React from 'react';
import { useAbsTime } from '{{kitName}}/runtime';
import { DIM, INK, LINE, SANS } from './theme';
import { at } from './vo';

/**
 * The film's table of contents. Name each chapter so that someone who has not watched the film knows what it
 * explains. The same list feeds the bar below, the review page's chapter lane and the description's chapter list.
 */
export const CHAPTERS = (): { at: number; name: string }[] => [
    { at: 0, name: 'A film is a web page' },
    { at: at('l2') - 0.3, name: 'Frames come from the clock' },
    { at: at('l3') - 0.2, name: 'Only changes re-render' },
];

/** A segmented progress line along the bottom edge, one segment per chapter; the current chapter's name is bright. */
export function ChapterBar({ end: filmEnd }: { end: number }) {
    const t = useAbsTime();
    const chapters = CHAPTERS();
    return (
        <div style={{ position: 'absolute', left: 80, right: 80, bottom: 36, display: 'flex', gap: 10, fontFamily: SANS, fontSize: 18 }}>
            {chapters.map((c, i) => {
                const end = chapters[i + 1]?.at ?? filmEnd;
                const done = Math.min(1, Math.max(0, (t - c.at) / (end - c.at)));
                const current = t >= c.at && t < end;
                return (
                    <div key={c.name} style={{ flex: end - c.at, minWidth: 0 }}>
                        <div style={{ color: current ? INK : DIM, opacity: current ? 1 : 0.6, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginBottom: 8 }}>{c.name}</div>
                        <div style={{ height: 4, borderRadius: 2, background: LINE, overflow: 'hidden' }}>
                            <div style={{ width: `${done * 100}%`, height: '100%', background: current ? INK : DIM }} />
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
