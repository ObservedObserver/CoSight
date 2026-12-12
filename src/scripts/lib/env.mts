import type { LocatedPackage } from '../../types/project.js';
/**
 * What the kit needs from the machine rather than from a project: its own npm dependencies, the per-user settings
 * file, and the folder Playwright keeps Chromium in.
 *
 * Per-user settings: $XDG_CONFIG_HOME/video-kit/config.json, by default ~/.config/video-kit/config.json
 *   { "browsers": "/abs/folder" }   where `vk setup --browsers <folder>` installed Chromium
 *
 * Chromium is looked for, in this order: the PLAYWRIGHT_BROWSERS_PATH environment variable, "browsers" in the
 * per-user settings, Playwright's own default folder (a cache folder that system clean-ups may empty).
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The kit's root folder (the one holding package.json, scripts/ and vite-plugin.mjs). */
export const KIT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function kitPackage(): { name?: string; version?: string } {
    try {
        return JSON.parse(fs.readFileSync(path.join(KIT_DIR, 'package.json'), 'utf8'));
    } catch {
        return {};
    }
}

/* ------------------------------------------------------------ per-user settings */

export const userConfigFile = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'video-kit', 'config.json');

export function readUserConfig(): Record<string, unknown> {
    try {
        const j = JSON.parse(fs.readFileSync(userConfigFile(), 'utf8'));
        return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
    } catch {
        return {};
    }
}

export function writeUserConfig(patch: Record<string, unknown>) {
    const file = userConfigFile();
    const next = { ...readUserConfig(), ...patch };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
    fs.renameSync(tmp, file);
    return next;
}

/* ------------------------------------------------------------ Chromium's folder */

let browsersFrom: string | null = null;

/**
 * Point Playwright at the folder Chromium is in, unless the environment already does. Returns where the folder came
 * from: { dir, from: 'env' | 'user config' | 'playwright default' } (dir is null for Playwright's default).
 */
export function useBrowsers() {
    if (browsersFrom) return { dir: process.env.PLAYWRIGHT_BROWSERS_PATH || null, from: browsersFrom };
    if (process.env.PLAYWRIGHT_BROWSERS_PATH) browsersFrom = 'env';
    else {
        const dir = readUserConfig().browsers;
        if (typeof dir === 'string' && dir && path.isAbsolute(dir)) {
            process.env.PLAYWRIGHT_BROWSERS_PATH = dir;
            browsersFrom = 'user config';
        } else browsersFrom = 'playwright default';
    }
    return { dir: process.env.PLAYWRIGHT_BROWSERS_PATH || null, from: browsersFrom };
}

/* ------------------------------------------------------------ npm dependencies */

const kitRequire = createRequire(path.join(KIT_DIR, 'package.json'));
const installedAsPackage = KIT_DIR.split(path.sep).includes('node_modules');

/**
 * Find one of the kit's dependencies. The kit's own install comes first (its package.json pins the playwright-core
 * whose Chromium build `vk setup` downloads); a kit checked out without an install borrows the project's.
 * Returns { req, file, from: 'kit' | 'project' } or null. `req` resolves further paths of the same install.
 */
export function locate(name: string, projectDir?: string | null) {
    try {
        const file = kitRequire.resolve(name);
        // only the kit's own install counts, not a node_modules that happens to sit in a folder above a bare checkout
        if (installedAsPackage || file.startsWith(KIT_DIR + path.sep)) return { req: kitRequire, file, from: 'kit' };
    } catch {}
    if (projectDir) {
        const req = createRequire(path.join(projectDir, 'package.json'));
        try {
            return { req, file: req.resolve(name), from: 'project' };
        } catch {}
    }
    return null;
}

/** The version in a located dependency's package.json, or null. */
export function versionOf(name: string, found: LocatedPackage): string | null {
    try {
        return JSON.parse(fs.readFileSync(found.req.resolve(`${name}/package.json`), 'utf8')).version || null;
    } catch {
        return null;
    }
}
