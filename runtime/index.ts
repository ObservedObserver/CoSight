/**
 * The page side of the kit: a virtual clock (`director`), React helpers that read it, and `mountFilm`, which turns a
 * set of compositions into a page that vk can render, check and review.
 *
 *   import { mountFilm, useTime, Seq, interp } from 'cosight/runtime';
 *
 * A film does not have to use this module, or React: vk only needs the page contract (docs/page-contract.md).
 */
export { director, registerShadowRoot } from './director';
export type { Cue } from './director';
export * from './timeline';
export { mountFilm } from './mount';
export type { Composition, MountOptions } from './mount';
export { mountGraphics } from './graphics';
export type { GraphicProps } from './graphics';
