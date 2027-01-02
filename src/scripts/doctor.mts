import { errorMessage } from './lib/errors.mjs';
import type { CliArgs, LocatedPackage } from '../types/project.js';
/**
 * vk doctor   what the kit needs from this machine and from the project, one line each; exit code 2 when a
 *             required piece is missing
 * vk setup    install the Chromium build the kit's playwright-core drives
 *   --browsers <folder>   install it there and remember the folder in the per-user settings (lib/env.mjs)
 *   --with-deps           also install the system libraries Chromium needs (Linux; asks for sudo)
 */
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, launch, ffmpegPath, encoders, audioCodec, usableProfile, PROFILES } from './lib/core.mjs';
import { tellAgent } from './lib/updates.mjs';
import { KIT_DIR, kitPackage, locate, versionOf, useBrowsers, userConfigFile, writeUserConfig } from './lib/env.mjs';
import { hasPluginConfigured, serverAnswers } from './lib/project-id.mjs';

const NODE_MIN = [20, 11];

/**
 * Start the Chromium a headless launch uses (the headless shell, whose path playwright-core does not expose) and ask
 * it for a WebGL context. { ok, webgl } or { ok: false, missing, error }.
 */
async function tryChromium(found: LocatedPackage) {
    let browser;
    try {
        browser = await launch(found.req('playwright-core').chromium);
        const page = await browser.newPage();
        const webgl = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
        return { ok: true, webgl };
    } catch (e) {
        const error = String(errorMessage(e)).split('\n')[0];
        return { ok: false, missing: /Executable doesn't exist/.test(error), error };
    } finally {
        await browser?.close().catch(() => {});
    }
}

export async function doctor(args: CliArgs) {
    let failed = 0;
    const row = (level: string, what: string, text: string) => {
        if (level === 'FAIL') failed++;
        console.log(`${level.padEnd(4)}  ${what.padEnd(15)} ${text}`);
    };

    const [major, minor] = process.versions.node.split('.').map(Number);
    const nodeOk = major > NODE_MIN[0] || (major === NODE_MIN[0] && minor >= NODE_MIN[1]);
    row(nodeOk ? 'ok' : 'FAIL', 'node', process.versions.node + (nodeOk ? '' : ` (the kit needs ${NODE_MIN.join('.')} or newer)`));
    row('ok', 'CoSight', `${kitPackage().version ?? 'no version'} · ${KIT_DIR}`);

    const cfg = loadConfig(args);
    const pw = locate('playwright-core', cfg.dir);
    if (!pw) row('FAIL', 'playwright-core', `not found in the kit or from ${cfg.dir}: run npm install in ${KIT_DIR}`);
    else {
        row('ok', 'playwright-core', `${versionOf('playwright-core', pw) ?? '?'} (from the ${pw.from})`);
        const where = useBrowsers();
        const source = where.dir ? `${where.dir}, from ${where.from === 'env' ? 'PLAYWRIGHT_BROWSERS_PATH' : `the per-user settings ${userConfigFile()}`}` : "Playwright's default folder";
        const started = await tryChromium(pw);
        if (started.ok) row(started.webgl ? 'ok' : 'warn', 'chromium', `starts (${source}) · ${started.webgl ? 'WebGL works' : 'no WebGL: films that draw with three.js or other WebGL code will come out blank'}`);
        else if (started.missing) row('FAIL', 'chromium', `not installed in ${source}: run vk setup`);
        else row('FAIL', 'chromium', `does not start${process.platform === 'linux' ? ' (missing system libraries? run vk setup --with-deps)' : ''}: ${started.error}`);
    }

    const ffmpeg = ffmpegPath(cfg.dir);
    const version = spawnSync(ffmpeg, ['-version'], { encoding: 'utf8' });
    if (version.status !== 0) row('FAIL', 'ffmpeg', `${ffmpeg} does not run: install the kit's dependencies (npm install) or put ffmpeg on PATH`);
    else {
        const have = encoders(ffmpeg);
        const picture = [have.has('libx264') && 'libx264', have.has('h264_videotoolbox') && 'VideoToolbox'].filter(Boolean);
        const draft = usableProfile(ffmpeg, PROFILES.preview).codec === PROFILES.preview.codec ? '' : ' · previews use libx264 here (no hardware encoder)';
        const text = `${/version (\S+)/.exec(version.stdout)?.[1] ?? '?'} · ${ffmpeg} · h264: ${picture.join(' + ') || 'none'} · aac: ${audioCodec(ffmpeg)}${draft}`;
        row(have.has('libx264') ? 'ok' : 'FAIL', 'ffmpeg', have.has('libx264') ? text : `${text} · libx264 is missing, final renders need it`);
    }

    if (!cfg.configFile) row('note', 'project', `no video-kit.json at or above ${cfg.dir} (commands that render a film need one)`);
    else {
        const parts = [`${cfg.configFile} → ${cfg.url}`];
        let level = 'ok';
        try {
            createRequire(path.join(cfg.dir, 'package.json')).resolve('vite');
        } catch {
            level = 'warn';
            parts.push('vite is not installed in the project (frozen exports and round comparison start their own server with it)');
        }
        parts.push(hasPluginConfigured(cfg.dir) ? 'review plugin configured' : 'the kit\'s Vite plugin is not in vite.config (notes written on the review page will not reach the project)');
        try {
            parts.push(await serverAnswers(cfg) ? 'dev server answering' : 'dev server not running');
        } catch (error) {
            level = 'FAIL';
            parts.push(errorMessage(error));
        }
        row(level, 'project', parts.join(' · '));
    }
    if (failed) process.exitCode = 2;
    if (!process.env.VK_UPDATE_JOB) tellAgent(cfg.dir);
}

export async function setup(args: CliArgs) {
    const cfg = loadConfig(args);
    const pw = locate('playwright-core', cfg.dir);
    if (!pw) throw new Error(`playwright-core not found in the kit or from ${cfg.dir}: run npm install in ${KIT_DIR} first`);
    let where = useBrowsers();
    if (args.browsers !== undefined) {
        if (args.browsers === true) throw new Error('usage: vk setup [--browsers <folder>] [--with-deps]');
        const dir = path.resolve(String(args.browsers));
        fs.mkdirSync(dir, { recursive: true });
        writeUserConfig({ browsers: dir });
        if (where.from === 'env' && where.dir && path.resolve(where.dir) !== dir) console.log(`note: PLAYWRIGHT_BROWSERS_PATH is set to ${where.dir} in this shell and takes precedence over the saved folder in later commands`);
        process.env.PLAYWRIGHT_BROWSERS_PATH = dir;
        where = { dir, from: 'user config' };
    }
    const cli = path.join(path.dirname(pw.req.resolve('playwright-core/package.json')), 'cli.js');
    const r = spawnSync(process.execPath, [cli, 'install', ...(args['with-deps'] ? ['--with-deps'] : []), 'chromium-headless-shell'], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`playwright install exited ${r.status ?? r.signal}`);
    const started = await tryChromium(pw);
    if (!started.ok) throw new Error(`the install finished but Chromium does not start: ${started.error}`);
    console.log(`setup: Chromium for playwright-core ${versionOf('playwright-core', pw) ?? '?'} starts · ${where.dir ? `in ${where.dir}` : "in Playwright's default folder"}${where.from === 'user config' ? ` (saved in ${userConfigFile()})` : ''}`);
}
