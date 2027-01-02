#!/usr/bin/env node
import type { CliArgs } from '../types/project.js';
/**
 * Video kit CLI — one entry for every render/check/export step. See ../SKILL.md.
 *   node <kit>/scripts/vk.mjs <command> [args]      (run from the project folder, or pass --project DIR)
 */
import { parseArgs } from './lib/core.mjs';

const COMMANDS: Record<string, (args: CliArgs) => Promise<unknown>> = {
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
    timeline: async (a) => (await import('./timeline.mjs')).default(a),
    notes: async (a) => (await import('./tools.mjs')).notes(a),
    takes: async (a) => (await import('./tools.mjs')).takes(a),
    bench: async (a) => (await import('./tools.mjs')).bench(a),
    cut: async (a) => (await import('./cut.mjs')).default(a),
    diff: async (a) => (await import('./diff.mjs')).default(a),
    checkpoint: async (a) => (await import('./diff.mjs')).checkpoint(a),
    disk: async (a) => (await import('./disk.mjs')).default(a),
    init: async (a) => (await import('./init.mjs')).default(a),
    dev: async (a) => (await import('./dev.mjs')).default(a),
    doctor: async (a) => (await import('./doctor.mjs')).doctor(a),
    update: async (a) => (await import('./update.mjs')).default(a),
    setup: async (a) => (await import('./doctor.mjs')).setup(a),
};

const args = parseArgs(process.argv.slice(2));
const cmd = args._.shift();
if (!cmd || (args.help && cmd !== 'cut') || !Object.hasOwn(COMMANDS, cmd)) {
    console.log(`usage: vk <${Object.keys(COMMANDS).join(' | ')}> [args]   (details: SKILL.md, or the header of each script)`);
    if (!cmd || cmd === 'timeline') console.log('  vk timeline [--project DIR] [--query QUERY] [--speed N] [--audio FILE] [--json]\n              [--at T] [--from T --to T] [--role ROLE] [--track ID] [--clip TRACK/ID] [--note ID] [--source FILE] [--media FILE]');
    process.exit(cmd && !args.help ? 1 : 0);
}
COMMANDS[cmd](args).catch((e) => {
    console.error(process.env.VK_DEBUG ? e.stack : `vk ${cmd}: ${e.message}`);
    process.exit(1);
});
