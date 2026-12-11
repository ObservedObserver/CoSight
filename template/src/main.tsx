import { mountFilm } from '{{kitName}}/runtime';
import { loadComposition } from './comps';

// Opens the cut the URL names (?comp=film) and publishes the clock vk drives it with (window.__director).
await mountFilm({ load: loadComposition, defaultComp: 'film' });
