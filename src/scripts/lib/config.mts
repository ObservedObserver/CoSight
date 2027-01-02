import fs from 'node:fs';
import path from 'node:path';
import type { CliArgs, ProjectConfig } from '../../types/project.js';
import { errorMessage } from './errors.mjs';

/** Flags that never take a value, so `--yes some/dir` keeps the dir as a positional argument. */
export const BOOL = new Set(['yes', 'force', 'no-cache', 'no-wait', 'no-deps', 'full', 'save', 'clear', 'with-deps', 'detach', 'stop', 'status', 'plan', 'burn', 'loop', 'fixed', 'again', 'json', 'sound', 'remove', 'no-listen', 'replace', 'mute', 'help', 'check', 'refresh']);
/** Flags that may be given several times: every value is kept. */
const MANY = new Set(['drop', 'cue', 'fix']);

export function parseArgs(argv: string[]) {
    const out: CliArgs = { _: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith('--')) {
            out._.push(a);
            continue;
        }
        const k = a.slice(2);
        const eq = k.indexOf('=');
        if (eq >= 0) {
            const name = k.slice(0, eq), v = k.slice(eq + 1);
            out[name] = MANY.has(name) ? [...((out[name] as string[]) ?? []), v] : v;
            continue;
        }
        const v = argv[i + 1];
        const takes = !BOOL.has(k) && v !== undefined && !v.startsWith('--') && (k !== 'shot' || /\.(png|jpe?g)$/i.test(v));
        if (takes) {
            out[k] = MANY.has(k) ? [...((out[k] as string[]) ?? []), v] : v;
            i++;
        } else out[k] = true;
    }
    return out;
}

/** "12.5", "1:05.2" or "1:02:03" → seconds; throws on anything else. */
export function parseTime(tok: unknown, what = 'time') {
    const s = String(tok).trim();
    const parts = s.split(':');
    if (!s || parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) throw new Error(`bad ${what} "${tok}" (use seconds like 4.5 or m:ss.ss)`);
    return parts.reduce((acc, p) => acc * 60 + Number(p), 0);
}
export const parseTimes = (s: unknown, what?: string) =>
    String(s)
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
        .map((x) => parseTime(x, what));

function upFind(start: string, test: (dir: string) => boolean) {
    let d = path.resolve(start);
    for (;;) {
        if (test(d)) return d;
        const up = path.dirname(d);
        if (up === d) return null;
        d = up;
    }
}

const DEFAULTS: ConfigDefaults = {
    url: 'http://localhost:5173',
    query: {},
    size: null, // [w, h]; read from __director.width/height when absent
    fps: null, // timeline fps; the page's own when absent
    preroll: 3, // seconds stepped before any start point (0 for engines whose frames are pure functions of t)
    workers: 'auto',
    out: 'out/kit',
    name: 'film',
    watch: ['src', 'public', 'index.html'],
    deps: true, // follow which functions each segment runs (lib/deps.mjs); false = one hash for the whole project
    // Where the review timeline finds the film's own tables (templates/vk-review-probe.js), relative to the project.
    layout: {
        film: 'src/film.tsx', // SHOTS, FILM_DURATION
        chapters: 'src/chapters.tsx', // CHAPTERS
        voice: 'src/vo.ts', // LINES, VO_ESTIMATED
        lang: 'src/lang.ts', // LANG, when there are several subtitle files
        scenes: ['src/scenes/c[0-9]*.tsx', 'src/scenes/s[0-9]*.tsx', 'src/scenes/end.tsx'], // the modules shots come from
        subs: 'src/subs*.json', // [{ a, b, t }]
        music: 'out/music', // music beds, next to the mix: <name>-<version>.flac|wav
    },
};
/** Settings shared by every project below a folder: the nearest file of this name above the project. */
export const WORKSPACE_DEFAULTS = 'video-kit.defaults.json';
/** One level deep: `layout` and `review` of a later source add to the earlier one's instead of replacing it. */
type ConfigDefaults = Pick<ProjectConfig, 'url' | 'query' | 'size' | 'fps' | 'preroll' | 'workers' | 'out' | 'name' | 'watch' | 'deps' | 'layout'>;
type ConfigLayer = Partial<Omit<ProjectConfig, 'layout' | 'watch'>> & { layout?: Partial<ProjectConfig['layout']>; watch?: string | string[] };
const NESTED = ['layout', 'review'] as const;
function layer(base: ConfigLayer, over: ConfigLayer) {
    const out = { ...base, ...over };
    for (const k of NESTED) if (base[k] && over[k] && typeof base[k] === 'object' && typeof over[k] === 'object' && !Array.isArray(over[k])) out[k] = { ...base[k], ...over[k] };
    return out;
}
function readConfigFile(file: string): ConfigLayer {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        throw new Error(`${file}: ${errorMessage(e)}`);
    }
}
/** Always part of the source hash: build config changes can change every frame. */
export const ALWAYS = ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'package.json', 'video-kit.json'];

/** Project = nearest directory (upwards) holding video-kit.json, else the nearest package.json. */
export function loadConfig(args: Partial<Record<string, unknown>>): ProjectConfig {
    const start = args.project ? path.resolve(String(args.project)) : process.cwd();
    const dir = upFind(start, (d) => fs.existsSync(path.join(d, 'video-kit.json'))) || upFind(start, (d) => fs.existsSync(path.join(d, 'package.json'))) || start;
    const file = path.join(dir, 'video-kit.json');
    const own = fs.existsSync(file) ? readConfigFile(file) : {};
    const sharedDir = upFind(path.dirname(dir), (d) => fs.existsSync(path.join(d, WORKSPACE_DEFAULTS)));
    const shared = sharedDir ? readConfigFile(path.join(sharedDir, WORKSPACE_DEFAULTS)) : {};
    const cfg = { ...layer(layer(DEFAULTS, shared), own), dir, configFile: fs.existsSync(file) ? file : null, defaultsFile: sharedDir ? path.join(sharedDir, WORKSPACE_DEFAULTS) : null, ownWatch: own.watch !== undefined } as ProjectConfig;
    if (typeof cfg.watch === 'string') cfg.watch = [cfg.watch];
    if (!Array.isArray(cfg.watch) || cfg.watch.some((w) => typeof w !== 'string')) throw new Error('video-kit.json: "watch" must be an array of paths');
    if (!/^[\w.-]+$/.test(cfg.name) || cfg.name.startsWith('.')) throw new Error(`video-kit.json: "name" must be a plain file name (got ${cfg.name})`);
    if (args.url) cfg.url = String(args.url);
    if (args.query) cfg.query = { ...cfg.query, ...Object.fromEntries(new URLSearchParams(String(args.query))) };
    if (args.size) cfg.size = String(args.size).split('x').map(Number);
    if (args.preroll !== undefined) cfg.preroll = Number(args.preroll);
    // a second cut of the same project at another speed (e.g. a 9:16 short beside the long film)
    if (args.speed !== undefined) cfg.speed = Number(args.speed);
    if (args.workers !== undefined) cfg.workers = args.workers === 'auto' ? 'auto' : Number(args.workers);
    return cfg;
}

/** Keep audio URLs relative to the configured project even if its directory was
 * reached via a different filesystem alias (e.g. /var and /private/var on macOS). */
export function resolveAudioInput(cfg: ProjectConfig, input: unknown) {
    if (!input) return null;
    const candidates = [path.resolve(String(input)), path.resolve(cfg.dir, String(input))];
    const file = candidates.find(candidate => fs.existsSync(candidate));
    if (!file) throw new Error('--audio ' + input + ': no such file');
    if (file.startsWith(cfg.dir + path.sep)) return file;
    const projectFile = candidates[1];
    if (projectFile.startsWith(cfg.dir + path.sep) && fs.existsSync(projectFile) &&
        fs.realpathSync(projectFile) === fs.realpathSync(file)) return projectFile;
    const root = fs.realpathSync(cfg.dir);
    // Resolve directory aliases, retaining the filename of any symlinked asset.
    const actual = path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
    const relative = path.relative(root, actual);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return file;
    return path.join(cfg.dir, relative);
}
