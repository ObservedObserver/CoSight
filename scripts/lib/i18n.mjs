import { AsyncLocalStorage } from 'node:async_hooks';
import { languages, resolveLanguage, translate } from '../../templates/vk-review-i18n.mjs';

// The plugin serves reviewers with different preferences in the same process.
const locale = new AsyncLocalStorage();
export const withLanguage = (language, run) => locale.run(resolveLanguage(language, 'zh'), run);
export const msg = (key, ...args) => translate(locale.getStore() ?? 'zh', key, ...args);

// Hosted pages and copies made by the CLI must have the same assets.
export const UI_FILES = [
    'vk-review.html', 'vk-review-inspector.js', 'vk-review-inspector.css', 'vk-review-mix.js',
    'vk-review-record.js', 'vk-review-pick.js', 'vk-review-compare.js', 'vk-review-i18n.mjs',
    ...languages.map(lang => `vk-review-${lang}.mjs`),
];
