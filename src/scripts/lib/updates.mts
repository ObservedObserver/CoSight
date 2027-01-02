/**
 * Is there a newer CoSight, and can this project move to it? Shared by `vk update`, the line `vk review` and `vk doctor`
 * print for the agent, and the review page's update card.
 *
 * The newest version is what `npm view` reports, so it goes through the same registry, proxy and sign-in as the install
 * that may follow. It is asked at most once a day per machine and sends nothing about the project. Off with
 * VK_NO_UPDATE_CHECK=1 (also NO_UPDATE_NOTIFIER or CI), or "updates": false in the per-user settings.
 *
 * Everything here is imported statically: `vk update` replaces these files on disk while it runs.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { KIT_DIR, readUserConfig, userConfigFile } from './env.mjs';
import { readJson, writeJsonAtomic } from './core.mjs';

export const PACKAGE = 'cosight';
const DAY = 24 * 60 * 60 * 1000;
const AGAIN_AFTER_FAILURE = 60 * 60 * 1000;
const LATER = 7 * DAY;

export const releaseNotes = (version: string) => `https://github.com/ObservedObserver/CoSight/releases/tag/v${version}`;

/* ------------------------------------------------------------ versions */

const numbers = (v: string) => /^(\d+)\.(\d+)\.(\d+)(-)?/.exec(v);
/** Is release `a` newer than installed `b`? A prerelease of the same numbers is older than the release. */
export function newer(a: string | null | undefined, b: string | null | undefined) {
    const x = numbers(a ?? ''), y = numbers(b ?? '');
    if (!x || !y) return false;
    for (let i = 1; i <= 3; i++) if (x[i] !== y[i]) return Number(x[i]) > Number(y[i]);
    return !x[4] && !!y[4];
}

/* ------------------------------------------------------------ how the project has CoSight */

type Manager = 'npm' | 'pnpm' | 'yarn' | 'bun';
const LOCKS: [string, Manager][] = [['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm'], ['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun']];
interface PackageJson { version?: string; workspaces?: unknown; dependencies?: Record<string, string>; devDependencies?: Record<string, string> }

export interface Install {
    /** The folder whose package.json names CoSight. */
    owner: string;
    /** The installed package (through node_modules, so it stays right while the files behind it are replaced). */
    kit: string;
    version: string;
    dev: boolean;
    exact: boolean;
    manager: Manager;
    /** package.json and the lockfile: what an update changes besides node_modules. */
    files: string[];
    workspaceRoot: boolean;
}

const real = (p: string) => { try { return fs.realpathSync(p); } catch { return null; } };

/** The npm install of CoSight a project uses, or null when it is anything an update must leave alone: a source checkout,
 *  a fork, or a node_modules folder shared with other projects. */
export function projectInstall(dir: string): Install | null {
    for (let owner = path.resolve(dir); ; owner = path.dirname(owner)) {
        const pkg = readJson<PackageJson>(path.join(owner, 'package.json'));
        const spec = pkg?.devDependencies?.[PACKAGE] ?? pkg?.dependencies?.[PACKAGE];
        if (spec) return inspect(owner, spec, !!pkg?.devDependencies?.[PACKAGE]);
        if (path.dirname(owner) === owner) return null;
    }
}

function inspect(owner: string, spec: string, dev: boolean): Install | null {
    if (!/^(?:[\^~]?\d+\.\d+\.\d+(?:-[\w.]+)?|latest|file:.*\.tgz)$/.test(spec)) return null;
    let kit = null;
    for (let d = owner; ; d = path.dirname(d)) {
        const modules = path.join(d, 'node_modules'), found = path.join(modules, PACKAGE);
        if (fs.existsSync(path.join(found, 'package.json'))) {
            if (fs.lstatSync(modules).isSymbolicLink()) return null;
            kit = found;
            break;
        }
        if (path.dirname(d) === d) return null;
    }
    if (!real(kit)?.split(path.sep).includes('node_modules')) return null;
    const version = installedVersion(kit);
    if (!version) return null;
    let manager: Manager = 'npm', lock = null, workspaceRoot = false;
    // A lockfile above the package counts only when it belongs to a workspace the package is in.
    for (let d = owner; ; d = path.dirname(d)) {
        const workspace = fs.existsSync(path.join(d, 'pnpm-workspace.yaml')) || !!readJson<PackageJson>(path.join(d, 'package.json'))?.workspaces;
        const found = d === owner || workspace ? LOCKS.find(([file]) => fs.existsSync(path.join(d, file))) : undefined;
        if (found) {
            manager = found[1]; lock = path.join(d, found[0]); workspaceRoot = workspace && d === owner;
            break;
        }
        if (path.dirname(d) === d) break;
    }
    return { owner, kit, version, dev, exact: !/^[\^~]/.test(spec), manager, workspaceRoot, files: [path.join(owner, 'package.json'), ...(lock ? [lock] : [])] };
}

export const installedVersion = (kit: string) => readJson<PackageJson>(path.join(kit, 'package.json'))?.version ?? null;
/** Is the code running right now the project's own install? (not a checkout, `npx` or a global install) */
export const runsFrom = (install: Install) => real(install.kit) === real(KIT_DIR);

export function installArgs({ manager, dev, exact, workspaceRoot }: Install, version: string) {
    const what = `${PACKAGE}@${version}`;
    switch (manager) {
        case 'pnpm': return ['add', dev ? '--save-dev' : '--save-prod', ...(exact ? ['--save-exact'] : []), ...(workspaceRoot ? ['--workspace-root'] : []), what];
        case 'yarn': return ['add', ...(dev ? ['--dev'] : []), ...(exact ? ['--exact'] : []), what];
        case 'bun': return ['add', ...(dev ? ['--dev'] : []), ...(exact ? ['--exact'] : []), what];
        default: return ['install', dev ? '--save-dev' : '--save-prod', ...(exact ? ['--save-exact'] : []), '--no-audit', '--no-fund', what];
    }
}
/** Put node_modules back to what package.json and the lockfile say. */
export const reinstallArgs = ({ manager }: Install) =>
    manager === 'npm' ? ['install', '--prefer-offline', '--no-audit', '--no-fund'] : manager === 'pnpm' ? ['install', '--prefer-offline'] : ['install'];

/** An editor can start the preview with a short PATH: npm sits next to the node that is running. */
export const toolEnv = () => ({ ...process.env, PATH: [process.env.PATH, path.dirname(process.execPath)].filter(Boolean).join(path.delimiter) });

/* ------------------------------------------------------------ the newest version */

interface Store { checkedAt?: number; latest?: string; failedAt?: number; skipped?: string; later?: { version: string; until: number } }
const storeFile = () => path.join(path.dirname(userConfigFile()), 'updates.json');
const readStore = (): Store => readJson<Store>(storeFile()) ?? {};
function writeStore(patch: Store) {
    try {
        fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
        writeJsonAtomic(storeFile(), { ...readStore(), ...patch });
    } catch {}   // a read-only home folder: ask again next time
}

export const checksAllowed = () => !process.env.VK_NO_UPDATE_CHECK && !process.env.NO_UPDATE_NOTIFIER && !process.env.CI && readUserConfig().updates !== false;

/** The version behind npm's `latest` tag, as the project's own npm settings see it. Null when npm cannot tell. */
export function askNpm(dir: string, timeout = 15000): Promise<string | null> {
    return new Promise((resolve) => {
        let out = '';
        const child = spawn('npm', ['view', `${PACKAGE}@latest`, 'version', '--json', '--fetch-retries=0', '--fetch-timeout=10000'],
            { cwd: dir, env: toolEnv(), stdio: ['ignore', 'pipe', 'ignore'], timeout });
        child.stdout.on('data', (d) => (out += d));
        child.once('error', () => resolve(null));
        child.once('close', () => {
            const version = /^"?(\d+\.\d+\.\d+)"?$/.exec(out.trim())?.[1] ?? null;
            writeStore(version ? { latest: version, checkedAt: Date.now(), failedAt: undefined } : { failedAt: Date.now() });
            resolve(version);
        });
    });
}

const known = () => {
    const s = readStore(), now = Date.now();
    return { latest: s.latest ?? null, fresh: now - (s.checkedAt ?? 0) < DAY || now - (s.failedAt ?? 0) < AGAIN_AFTER_FAILURE };
};
let asking: Promise<string | null> | null = null;
/** The newest version, from the last day's answer or from npm. */
export async function latestVersion(dir: string) {
    const { latest, fresh } = known();
    if (fresh) return latest;
    asking ??= askNpm(dir).finally(() => { asking = null; });
    return (await asking) ?? latest;
}

/** "Later" comes back in a week, "skip" with the next version. Kept per user: every film has its own port, so the browser
 *  would forget the answer from one film to the next. */
export function dismiss(version: string, how: 'later' | 'skip') {
    writeStore(how === 'skip' ? { skipped: version } : { later: { version, until: Date.now() + LATER } });
}
export function dismissed(version: string) {
    const s = readStore();
    return s.skipped === version || (s.later?.version === version && s.later.until > Date.now());
}

/* ------------------------------------------------------------ an update in progress, and how the last one ended */

export interface UpdateState {
    phase: 'preparing' | 'installing' | 'checking' | 'restarting' | 'restoring' | 'done' | 'failed';
    from: string;
    to: string | null;
    pid: number;
    at: string;
    /** done: did the preview server come back by itself? */
    restart?: 'none' | 'done' | 'manual';
    /** failed: is the project back on `from`? */
    restored?: boolean;
    error?: string;
    /** The review page has shown how it ended. */
    seen?: boolean;
}
export const updateDir = (root: string) => path.join(root, '.video-kit', 'update');
export const UPDATE_LOG = '.video-kit/update/log.txt';
const stateFile = (root: string) => path.join(updateDir(root), 'state.json');
export function writeState(root: string, state: UpdateState) {
    fs.mkdirSync(updateDir(root), { recursive: true });
    writeJsonAtomic(stateFile(root), state);
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
export const isActive = (s: UpdateState | null): s is UpdateState & { phase: Exclude<UpdateState['phase'], 'done' | 'failed'> } => !!s && s.phase !== 'done' && s.phase !== 'failed';
export function readState(root: string): UpdateState | null {
    const s = readJson<UpdateState>(stateFile(root));
    if (isActive(s) && !alive(s.pid)) return { ...s, phase: 'failed', restored: false, error: 'The update was interrupted.' };
    return s;
}

/** The same, without a failure that no longer matters: someone has installed another version since. */
export function relevantState(root: string, version: string | null) {
    const s = readState(root);
    return s?.phase === 'failed' && s.restored && s.from !== version ? null : s;
}

/* ------------------------------------------------------------ what the agent reads */

/** Look for a newer version in the background, so that no command waits for the network. */
function refreshInBackground(dir: string) {
    if (known().fresh) return;
    try {
        const child = spawn(process.execPath, [path.join(KIT_DIR, 'scripts', 'vk.mjs'), 'update', '--refresh', '--project', dir], { detached: true, stdio: 'ignore' });
        child.once('error', () => {});
        child.unref();
    } catch {}
}

/** One or two lines on stderr, after a command the agent runs anyway. */
export function tellAgent(dir: string, { quiet = false } = {}) {
    try {
        if (!checksAllowed()) return;
        const install = projectInstall(dir);
        if (!install || !runsFrom(install)) return;
        refreshInBackground(dir);
        const { latest } = known(), state = relevantState(dir, install.version);
        if (quiet || isActive(state) || !latest || !newer(latest, install.version)) return;
        if (state?.phase === 'failed' && !state.seen) console.error(`note: the last CoSight update did not finish (${state.error ?? 'no reason recorded'}). Log: ${UPDATE_LOG}. Tell the user, fix the cause, then run npx vk update again.`);
        else if (!dismissed(latest)) console.error(`note: CoSight ${latest} is available (this project uses ${install.version}). Tell the user what changed and ask before updating: a new version can change how an unfinished film looks. If they agree, run npx vk update. ${releaseNotes(latest)}`);
    } catch {}   // never in the way of the command itself
}
