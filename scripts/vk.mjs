#!/usr/bin/env node
/**
 * Video kit CLI — one entry for every render/check/export step. See ../SKILL.md.
 *   node <kit>/scripts/vk.mjs <command> [args]      (run from the project folder, or pass --project DIR)
 */
import { msg, withLanguage } from './lib/i18n.mjs';
import { languages, resolveLanguage } from '../templates/vk-review-i18n.mjs';
import { parseArgs } from './lib/core.mjs';

const COMMANDS = {
    render: async (a) => (await import('./render.mjs')).default(a),
    proxy: async (a) => (await import('./render.mjs')).default({ ...a, profile: 'draft', proxy: true }),
    check: async (a) => (await import('./check.mjs')).default(a),
    stage: async (a) => (await import('./stage.mjs')).default(a),
    stills: async (a) => (await import('./stills.mjs')).stills(a),
    probe: async (a) => (await import('./stills.mjs')).probe(a),
    sheet: async (a) => (await import('./media.mjs')).sheet(a),
    measure: async (a) => (await import('./media.mjs')).measure(a),
    loudness: async (a) => (await import('./media.mjs')).loudness(a),
    mux: async (a) => (await import('./media.mjs')).mux(a),
    thumbs: async (a) => (await import('./thumbs.mjs')).default(a),
    review: async (a) => (await import('./tools.mjs')).review(a),
    notes: async (a) => (await import('./tools.mjs')).notes(a),
    takes: async (a) => (await import('./tools.mjs')).takes(a),
    bench: async (a) => (await import('./tools.mjs')).bench(a),
    diff: async (a) => (await import('./diff.mjs')).default(a),
    checkpoint: async (a) => (await import('./diff.mjs')).checkpoint(a),
    disk: async (a) => (await import('./disk.mjs')).default(a),
    init: async (a) => (await import('./init.mjs')).default(a),
    dev: async (a) => (await import('./dev.mjs')).default(a),
    doctor: async (a) => (await import('./doctor.mjs')).doctor(a),
    setup: async (a) => (await import('./doctor.mjs')).setup(a),
};

const args = parseArgs(process.argv.slice(2));
const cmd = args._.shift();
args.lang ??= process.env.COSIGHT_LANG || undefined;
if (args.lang !== undefined && !languages.includes(args.lang)) {
    console.error('--lang: ' + languages.join(' | '));
    process.exit(1);
}
const language = resolveLanguage(args.lang, process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG);
if (args.help || !Object.hasOwn(COMMANDS, cmd)) {
    withLanguage(language, () => console.log(msg('cli.usage', Object.keys(COMMANDS).join(' | '), languages.join('|'))));
    process.exit(cmd && !args.help ? 1 : 0);
}
withLanguage(language, () => COMMANDS[cmd](args)).catch((e) => {
    console.error(process.env.VK_DEBUG ? e.stack : `vk ${cmd}: ${e.message}`);
    process.exit(1);
});
