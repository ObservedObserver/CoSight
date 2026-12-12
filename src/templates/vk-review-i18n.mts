// Shared by the review UI and Vite plugin. Keep locale selection out of film queries.
import en from './vk-review-en.mjs';
import zh from './vk-review-zh.mjs';

type Message = string | ({ other: string } & Partial<Record<Intl.LDMLPluralRule, string>>);
type Catalog = Record<string, Message> & { nativeName: string };
export const catalogs: Record<string, Catalog> = { en, zh };
export const languages = Object.keys(catalogs);
const pluralRules = Object.fromEntries(languages.map(code => [code, new Intl.PluralRules(code)]));

export function resolveLanguage(...preferences: unknown[]) {
    for (const tag of preferences) {
        const code = String(tag ?? '').toLowerCase().split(/[-_.]/)[0];
        if (languages.includes(code)) return code;
    }
    return 'en';
}

export function translate(lang: string, key: string, ...args: unknown[]) {
    const catalog: Catalog = catalogs[lang] ?? en;
    const entry: Message = Object.hasOwn(catalog, key) ? catalog[key] : Object.hasOwn(en, key) ? (en as Catalog)[key] : key;
    const text = typeof entry === 'string' ? entry : entry[(pluralRules[lang] ?? pluralRules.en).select(Number(args[0]))] ?? entry.other;
    return text.replace(/\{(\d+)\}/g, (_, i) => String(args[i]));
}

export const preferenceKey = 'cosight:language';
function browserLanguage() {
    let saved;
    try { saved = localStorage.getItem(preferenceKey); } catch {}
    return resolveLanguage(new URLSearchParams(location.search).get('lang'), saved, ...navigator.languages, navigator.language);
}

export const language = typeof window === 'undefined' ? 'en' : browserLanguage();
export const msg = (key: string, ...args: unknown[]) => translate(language, key, ...args);

// Only for static labels embedded in the review modules' HTML templates.
export function htmlText(key: string) {
    return msg(key).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
}
