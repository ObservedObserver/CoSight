import type { Browser } from 'playwright-core';
import type { ProbeMessage, ProbeResult } from '../../types/player.js';
import type { ProjectConfig } from '../../types/project.js';
import { sourceFpsFor } from '../../templates/vk-timeline.mjs';
import { openPage } from './core.mjs';

/** Comparison requires the probe. Live queries can also use a page's own details or just its cuts. */
export async function readReviewPage(browser: Browser, cfg: ProjectConfig, { requireProbe = false, onError = () => {} }: {
    requireProbe?: boolean; onError?: (text: string) => void;
} = {}) {
    const base = cfg.url.replace(/\/$/, '');
    let probe: string | null;
    try {
        const r = await fetch(base + '/__vk/probe-url', { signal: AbortSignal.timeout(5000) });
        probe = r.ok && /json/.test(r.headers.get('content-type') || '') ? (await r.json()).url : null;
    } catch { probe = null; }
    if (!probe && requireProbe) return null;
    const open = (fps: number | null) => openPage(browser, { ...cfg, query: { ...cfg.query, review: '1' } },
        { fps, size: cfg.size || [1920, 1080], onError });
    let film = await open(cfg.fps ? sourceFpsFor(cfg.fps, cfg.speed) : null);
    // Like probeClock, learn the native output rate first for speed-only cuts.
    const outputFps = cfg.fps ?? film.info.fps;
    if (!cfg.fps && cfg.speed && cfg.speed !== 1) {
        await film.page.close();
        film = await open(sourceFpsFor(outputFps, cfg.speed));
    }
    const { page } = film;
    try {
        const got = await page.evaluate(async ({ url, requireProbe }) => {
            let reason: ProbeMessage = '';
            let problems: ProbeResult['timelineProblems'];
            let failed = false;
            if (url && (requireProbe || !window.__reviewDetails)) {
                try {
                    const auto: ProbeResult = (await import(url)).default;
                    reason = auto?.reason || '';
                    problems = auto?.timelineProblems;
                } catch (e) {
                    failed = true;
                    reason = String(e instanceof Error ? e.message : e);
                }
            }
            const d = window.__director, details = window.__reviewDetails;
            return { reason, problems, details: !(failed && requireProbe) && Array.isArray(details?.tracks) ? details : undefined,
                cuts: d.cuts || [], lead: Number(d.lead || 0), sourceFps: d.fps, totalFrames: d.totalFrames };
        }, { url: probe, requireProbe });
        const { lead, sourceFps, totalFrames, details, cuts, reason, problems } = got;
        const timebase = { lead, sourceFps, outputFps, totalFrames };
        return { details, cuts, reason, problems, timebase };
    } finally {
        await page.close();
    }
}
