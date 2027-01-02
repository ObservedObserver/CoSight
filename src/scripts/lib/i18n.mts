import { AsyncLocalStorage } from 'node:async_hooks';
import { languages, resolveLanguage, translate } from '../../templates/vk-review-i18n.mjs';

// Only review requests set a locale. Shared validation and diagnostics default to English.
const locale = new AsyncLocalStorage<string>();
export const withReviewLanguage = <T,>(language: string | string[] | undefined, run: () => T) => locale.run(resolveLanguage(language), run);
export const msg = (key: string, ...args: unknown[]) => translate(locale.getStore() ?? 'en', key, ...args);

// Hosted pages and copies made by the CLI must have the same assets.
export const UI_FILES = [
    'vk-review.html', 'vk-review.js', 'vk-review-dom.js', 'vk-review-inspector.js', 'vk-review-inspector.css', 'vk-review-mix.js',
    'vk-review-record.js', 'vk-review-worklet.js', 'vk-review-pick.js', 'vk-review-compare.js', 'vk-review-axis.js', 'vk-review-update.js', 'vk-review-i18n.mjs',
    'vk-timeline.mjs', ...languages.map(lang => `vk-review-${lang}.mjs`),
];
