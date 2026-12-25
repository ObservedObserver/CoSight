import { Easing, interp, useTime, type GraphicProps } from '{{kitName}}/runtime';

/**
 * Graphics for this film. Every exported component can be named by a clip:
 *   vk cut graphic flow Steps --on "first words" --until "last words" --props '{"items":["Import","Cut","Export"]}'
 * Draw from useTime(), which is 0 when the graphic appears. `dur` is how long it stays, in seconds. The background is
 * transparent, so the footage shows through wherever nothing is drawn.
 * With --cue two="second thing" the component gets cues.two, the moment those words are said. Here step 1, 2, 3 …
 * appear at cues.s1, cues.s2, cues.s3 … where they are given.
 */
const FONT = "'Inter Tight', Inter, 'Helvetica Neue', 'PingFang SC', system-ui, sans-serif";

export function Steps({ items = [], dur, cues }: GraphicProps<{ items?: string[] }>) {
    const t = useTime();
    const out = interp(t, [dur - 0.3, dur], [1, 0]);
    return (
        <div style={{ position: 'absolute', left: '5%', right: '5%', bottom: '17%', display: 'flex', gap: 24, opacity: out, font: `600 40px/1.3 ${FONT}`, color: '#F2F3F5' }}>
            {items.map((text, i) => {
                const at = cues[`s${i + 1}`] ?? i * 0.35;
                const p = interp(t, [at, at + 0.4], [0, 1], { easing: Easing.outCubic });
                return (
                    <div key={i} style={{ flex: 1, padding: '22px 28px', borderRadius: 14, background: 'rgba(8,9,10,.86)', border: '1px solid rgba(255,255,255,.16)', opacity: p, transform: `translateY(${(1 - p) * 24}px)` }}>
                        <span style={{ color: '#7AA2F7', marginRight: 14 }}>{i + 1}</span>
                        {text}
                    </div>
                );
            })}
        </div>
    );
}
