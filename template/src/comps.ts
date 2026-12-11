import type { Composition } from '{{kitName}}/runtime';
import Film, { FILM_CUTS, FILM_DURATION } from './film';

/** The cuts this page can show. `film` is the one video-kit.json renders. */
const COMPS: Record<string, Composition> = {
    film: { component: Film, duration: FILM_DURATION, cuts: FILM_CUTS, width: {{width}}, height: {{height}} },
};

/**
 * Async on purpose: a cut that is not the film (a cover, a short) should be loaded here with a dynamic import,
 * e.g. `if (id.startsWith('cover')) return (await import('./covers')).COVERS[id];`, so the film page never has its
 * code in the module graph and editing it never re-renders the film.
 */
export async function loadComposition(id: string): Promise<Composition | undefined> {
    return COMPS[id];
}
