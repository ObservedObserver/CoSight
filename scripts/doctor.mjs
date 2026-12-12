/**
 * vk doctor   what the kit needs from this machine and from the project, one line each; exit code 2 when a
 *             required piece is missing
 * vk setup    install the Chromium build the kit's playwright-core drives
 *   --browsers <folder>   install it there and remember the folder in the per-user settings (lib/env.mjs)
 *   --with-deps           also install the system libraries Chromium needs (Linux; asks for sudo)
 */
import { msg } from './lib/i18n.mjs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, launch, ffmpegPath, encoders, audioCodec, usableProfile, PROFILES } from './lib/core.mjs';
import { KIT_DIR, kitPackage, locate, versionOf, useBrowsers, userConfigFile, writeUserConfig } from './lib/env.mjs';
import { hasPluginConfigured, serverAnswers } from './lib/project-id.mjs';

const NODE_MIN = [20, 11];

/**
 * Start the Chromium a headless launch uses (the headless shell, whose path playwright-core does not expose) and ask
 * it for a WebGL context. { ok, webgl } or { ok: false, missing, error }.
 */
async function tryChromium(found) {
    let browser;
    try {
        browser = await launch(found.req('playwright-core').chromium);
        const page = await browser.newPage();
        const webgl = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
        return { ok: true, webgl };
    } catch (e) {
        const error = String(e.message).split('\n')[0];
        return { ok: false, missing: /Executable doesn't exist/.test(error), error };
    } finally {
        await browser?.close().catch(() => {});
    }
}

export async function doctor(args) {
    let failed = 0;
    const row = (level, what, text) => {
        if (level === 'FAIL') failed++;
        console.log(`${level.padEnd(4)}  ${what.padEnd(15)} ${text}`);
    };

    const [major, minor] = process.versions.node.split('.').map(Number);
    const nodeOk = major > NODE_MIN[0] || (major === NODE_MIN[0] && minor >= NODE_MIN[1]);
    row(nodeOk ? 'ok' : 'FAIL', 'node', process.versions.node + (nodeOk ? '' : msg('doctor.min', NODE_MIN.join('.'))));
    row('ok', 'CoSight', `${kitPackage().version ?? 'no version'} · ${KIT_DIR}`);

    const cfg = loadConfig(args);
    const pw = locate('playwright-core', cfg.dir);
    if (!pw) row('FAIL', 'playwright-core', msg('doctor.missing', cfg.dir, KIT_DIR));
    else {
        row('ok', 'playwright-core', msg('doctor.version', versionOf('playwright-core', pw) ?? '?', pw.from));
        const where = useBrowsers();
        const source = where.dir ? msg('doctor.from', where.dir, where.from === 'env' ? 'PLAYWRIGHT_BROWSERS_PATH' : msg('doctor.settings', userConfigFile())) : msg('doctor.default');
        const started = await tryChromium(pw);
        if (started.ok) row(started.webgl ? 'ok' : 'warn', 'chromium', msg('doctor.starts', source, started.webgl ? msg('doctor.gl') : msg('doctor.noGl')));
        else if (started.missing) row('FAIL', 'chromium', msg('doctor.install', source));
        else row('FAIL', 'chromium', msg('doctor.failed', process.platform === 'linux' ? msg('doctor.linux') : '', started.error));
    }

    const ffmpeg = ffmpegPath(cfg.dir);
    const version = spawnSync(ffmpeg, ['-version'], { encoding: 'utf8' });
    if (version.status !== 0) row('FAIL', 'ffmpeg', msg('doctor.ffmpeg', ffmpeg));
    else {
        const have = encoders(ffmpeg);
        const picture = [have.has('libx264') && 'libx264', have.has('h264_videotoolbox') && 'VideoToolbox'].filter(Boolean);
        const draft = usableProfile(ffmpeg, PROFILES.preview).codec === PROFILES.preview.codec ? '' : msg('doctor.software');
        const text = `${/version (\S+)/.exec(version.stdout)?.[1] ?? '?'} · ${ffmpeg} · h264: ${picture.join(' + ') || 'none'} · aac: ${audioCodec(ffmpeg)}${draft}`;
        row(have.has('libx264') ? 'ok' : 'FAIL', 'ffmpeg', have.has('libx264') ? text : msg('doctor.codec', text));
    }

    if (!cfg.configFile) row('note', 'project', msg('doctor.noConfig', cfg.dir));
    else {
        const parts = [`${cfg.configFile} → ${cfg.url}`];
        let level = 'ok';
        try {
            createRequire(path.join(cfg.dir, 'package.json')).resolve('vite');
        } catch {
            level = 'warn';
            parts.push(msg('doctor.vite'));
        }
        parts.push(hasPluginConfigured(cfg.dir) ? msg('doctor.plugin') : msg('doctor.noPlugin'));
        try {
            parts.push(await serverAnswers(cfg) ? msg('doctor.online') : msg('doctor.offline'));
        } catch (error) {
            level = 'FAIL';
            parts.push(error.message);
        }
        row(level, 'project', parts.join(' · '));
    }
    if (failed) process.exitCode = 2;
}

export async function setup(args) {
    const cfg = loadConfig(args);
    const pw = locate('playwright-core', cfg.dir);
    if (!pw) throw new Error(msg('setup.missing', cfg.dir, KIT_DIR));
    let where = useBrowsers();
    if (args.browsers !== undefined) {
        if (args.browsers === true) throw new Error(msg('setup.usage'));
        const dir = path.resolve(String(args.browsers));
        fs.mkdirSync(dir, { recursive: true });
        writeUserConfig({ browsers: dir });
        if (where.from === 'env' && path.resolve(where.dir) !== dir) console.log(msg('setup.env', where.dir));
        process.env.PLAYWRIGHT_BROWSERS_PATH = dir;
        where = { dir, from: 'user config' };
    }
    const cli = path.join(path.dirname(pw.req.resolve('playwright-core/package.json')), 'cli.js');
    const r = spawnSync(process.execPath, [cli, 'install', ...(args['with-deps'] ? ['--with-deps'] : []), 'chromium-headless-shell'], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error(msg('setup.exit', r.status ?? r.signal));
    const started = await tryChromium(pw);
    if (!started.ok) throw new Error(msg('setup.failed', started.error));
    console.log(msg('setup.ready', versionOf('playwright-core', pw) ?? '?', where.dir || msg('doctor.default'), where.from === 'user config' ? msg('setup.saved', userConfigFile()) : ''));
}
