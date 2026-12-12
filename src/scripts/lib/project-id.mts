import type { ProjectConfig } from '../../types/project.js';
// A local routing check. No project path is exposed to the client.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const PROJECT_HEADER = 'x-vk-project';
export const projectId = (dir: string) => createHash('sha256').update(fs.realpathSync(dir)).digest('hex').slice(0, 24);

export function hasPluginConfigured(dir: string) {
    for (const ext of ['ts', 'js', 'mts', 'mjs', 'cts', 'cjs']) {
        try {
            if (/(?:cosight|video-kit)\/vite|videoKit\s*\(/.test(fs.readFileSync(path.join(dir, 'vite.config.' + ext), 'utf8'))) return true;
        } catch {}
    }
    return false;
}

export function verifyProject(cfg: Pick<ProjectConfig, "dir" | "url">, actual: string | null, required = hasPluginConfigured(cfg.dir)) {
    if (actual ? actual !== projectId(cfg.dir) : required) {
        const issue = actual ? 'a different project is using this address' : 'cannot verify the project (restart Vite with the current CoSight plugin)';
        throw new Error(`${cfg.url}: ${issue}. Check video-kit.json or choose another port.`);
    }
}

export async function serverAnswers(cfg: Pick<ProjectConfig, "dir" | "url">) {
    let response;
    try {
        response = await fetch(cfg.url, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(1500) });
    } catch { return false; }
    verifyProject(cfg, response.headers.get(PROJECT_HEADER));
    return true;
}
