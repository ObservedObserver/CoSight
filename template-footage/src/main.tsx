import { mountGraphics } from '{{kitName}}/runtime';
import * as graphics from './graphics';

// The page draws only what is code. The footage is cut by `vk cut render`, which lays these graphics over it.
await mountGraphics(graphics);
