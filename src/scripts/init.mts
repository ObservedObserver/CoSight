import type { CliArgs } from '../types/project.js';
/**
 * vk init [folder]   start a film project from the kit's template (template/): a 12-second film of three shots laid
 *                    out the way the review timeline reads it (src/film.tsx, chapters.tsx, vo.ts, subs.json)
 *   --name N      project and output name (default: the folder's name)
 *   --title T     the page title (default: the name)
 *   --port P      dev server port (default: the first free one from 5173)
 *   --size WxH    frame size (default 1920x1080)        --fps F   frame rate (default 60)
 *   --kit SPEC    dependency spec. Defaults to this checkout or the exact installed version.
 *   --force       write into a folder that already has files (existing files are still never overwritten)
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { shown } from './lib/core.mjs';
import { KIT_DIR, kitPackage } from './lib/env.mjs';

const RENAMED: Record<string, string> = { _gitignore: '.gitignore', '_package.json': 'package.json', '_video-kit.json': 'video-kit.json' };

const portFree = (port: number, host: string) =>
    new Promise((resolve) => {
        const s = net.createServer();
        s.once('error', (e: NodeJS.ErrnoException) => resolve(e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT'));
        s.listen(port, host, () => s.close(() => resolve(true)));
    });

async function freePort(from: number) {
    for (let p = from; p < from + 200; p++) if (await portFree(p, '127.0.0.1') && await portFree(p, '::1')) return p;
    throw new Error(`no free port from ${from}`);
}

function files(dir: string, base = dir): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name);
        return e.isDirectory() ? files(p, base) : [path.relative(base, p)];
    });
}

/** Write a project from one of the kit's templates. Existing files are kept. */
export async function scaffold(args: CliArgs, template = 'template') {
    const TEMPLATE = path.join(KIT_DIR, template), dir = path.resolve(String(args._[0] ?? '.'));
    const pkg = kitPackage();
    const name = String(args.name ?? path.basename(dir)).replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '') || 'film';
    const [width, height] = String(args.size ?? '1920x1080').split('x').map(Number);
    if (!(width > 0 && height > 0)) throw new Error(`--size must look like 1920x1080 (got ${args.size})`);
    const fps = Number(args.fps ?? 60);
    if (!(fps > 0)) throw new Error(`--fps must be a number (got ${args.fps})`);
    const port = args.port !== undefined ? Number(args.port) : await freePort(5173);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`--port must be a port number (got ${args.port})`);
    const installed = KIT_DIR.split(path.sep).includes('node_modules');
    if (args.kit !== undefined && (typeof args.kit !== 'string' || !args.kit.trim())) {
        throw new Error('Pass --kit file:/absolute/path/to/cosight.tgz or run vk init from the source checkout.');
    }
    const values: Record<string, unknown> = {
        name, title: String(args.title ?? name), port, width, height, fps,
        kitName: pkg.name,
        kitSpec: args.kit ?? (installed ? pkg.version : `file:${KIT_DIR}`),
    };

    fs.mkdirSync(dir, { recursive: true });
    const present = fs.readdirSync(dir).filter((n) => !n.startsWith('.') && n !== 'node_modules');
    if (present.length && !args.force) throw new Error(`${shown(dir)} is not empty (${present.slice(0, 4).join(', ')}${present.length > 4 ? ', …' : ''}): pick another folder, or pass --force to add the files that are missing`);

    const written = [], kept = [];
    for (const rel of files(TEMPLATE)) {
        const base = path.basename(rel);
        const out = path.join(dir, path.dirname(rel), RENAMED[base] ?? base);
        if (fs.existsSync(out)) {
            kept.push(path.relative(dir, out));
            continue;
        }
        const text = fs.readFileSync(path.join(TEMPLATE, rel), 'utf8').replace(/\{\{(\w+)\}\}/g, (whole, key) => (key in values ? String(values[key]) : whole));
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, text);
        written.push(path.relative(dir, out));
    }
    console.log(`init: ${written.length} files in ${shown(dir)} · ${width}x${height}@${fps} · dev server on port ${port}${kept.length ? ` · kept ${kept.length} existing (${kept.slice(0, 3).join(', ')}${kept.length > 3 ? ', …' : ''})` : ''}`);
    return dir;
}

export default async function init(args: CliArgs) {
    const dir = await scaffold(args);
    console.log(`next: cd ${shown(dir)} && npm install && npx vk doctor && npx vk dev --detach && npx vk review`);
}
