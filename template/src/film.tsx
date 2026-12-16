import React from 'react';
import { useAbsTime } from '{{kitName}}/runtime';
import { ChapterBar } from './chapters';
import { Clock, Title } from './scenes/c1_page';
import { Rerender } from './scenes/c2_cache';
import { Subtitles } from './subs';
import { at, VO_TOTAL } from './vo';

type Shot = {
    id: string; from: number; to: number;
    /** Optional review group. Leave out for the main track. Render order and cuts stay the same. */
    track?: string;
    C: React.ComponentType<{ from: number; to: number }>;
};

/**
 * The shot list: what is on screen from when to when, in story seconds. Cuts sit on the narration
 * (`at('l2')` is where line l2 starts), so they move with the voice. vk renders the film in segments split at these
 * cuts, and the review page shows the list as the shot lane.
 */
export const FILM_DURATION = VO_TOTAL + 0.4;
export const SHOTS: Shot[] = [
    // Example insert: { id: 'desk', from: 4, to: 7, C: Desk, track: 'broll' },
    { id: 'title', from: 0, to: at('l2') - 0.3, C: Title },
    { id: 'clock', from: at('l2') - 0.3, to: at('l3') - 0.2, C: Clock },
    { id: 'rerender', from: at('l3') - 0.2, to: FILM_DURATION, C: Rerender },
];
export const FILM_CUTS = SHOTS.slice(1).map((s) => s.from);

export default function Film() {
    const t = useAbsTime();
    return (
        <div style={{ position: 'absolute', inset: 0, overflow: 'hidden' }}>
            {SHOTS.map((s) => (t >= s.from && t < s.to ? <s.C key={s.id} from={s.from} to={s.to} /> : null))}
            <Subtitles />
            <ChapterBar end={FILM_DURATION} />
        </div>
    );
}
