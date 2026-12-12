import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const GiB = 1024 ** 3;
type Pressure = 'normal' | 'warning' | 'critical' | 'unknown';

// Free RAM alone counts reclaimable file caches as busy. Prefer the VM's own signal.
export function memoryPressure(): Pressure {
    if (process.platform === 'darwin') {
        const result = spawnSync('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { encoding: 'utf8', timeout: 1000 });
        if (result.status === 0) {
            const level = Number(result.stdout);
            if (level >= 4) return 'critical';
            if (level >= 2) return 'warning';
            if (level === 1) return 'normal';
        }
    }
    return 'unknown';
}

// The destination and its cache may not exist yet, especially before a snapshot.
export function availableBytes(dir: string): number {
    for (;;) {
        try {
            const { bavail, bsize } = fs.statfsSync(dir);
            return bavail * bsize;
        } catch (e) {
            const parent = path.dirname(dir);
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || parent === dir) throw e;
            dir = parent;
        }
    }
}

export function renderGuard(project: string, output: string, free = availableBytes, pressure = memoryPressure) {
    // macOS swap stays on the boot disk, even if a film is on external storage.
    const dirs = new Set([project, output, os.tmpdir(), ...(process.platform === 'darwin' ? ['/private/var'] : [])]);
    let limited = false;
    let next = 0;
    let failure: Error | undefined;
    function check(force = false, joiningBytes = 0) {
        if (failure) throw failure;
        if (!force && performance.now() < next) return;
        next = performance.now() + 2000;
        try {
            let reason = '';
            for (const dir of dirs) {
                const bytes = free(dir);
                const reserve = 3 * GiB + (dir === output ? joiningBytes : 0);
                if (bytes < reserve) throw new Error(`low disk space at ${dir}: ${(bytes / GiB).toFixed(2)} GiB free. Keep 3 GiB free in addition to the output, then retry.`);
                if (bytes < 6 * GiB) reason = `low disk space at ${dir}`;
            }
            const level = pressure();
            if (level === 'critical') throw new Error('critical memory pressure. Free memory and retry the render.');
            if (level === 'warning') reason = 'memory pressure';
            if (reason && !limited) {
                limited = true;
                console.error(`warning: ${reason}, limiting concurrency to one worker`);
            }
        } catch (e) {
            failure = e as Error;
            throw failure;
        }
    }
    // A scan assigns fixed ranges to pages. Unlike cached renders, it cannot
    // hand off a partial range or publish an incomplete result.
    function checkScan(lanes: number) {
        check();
        if (limited && lanes > 1) throw new Error('resource pressure during parallel scan. Retry when resources are available.');
    }
    return { check, checkScan, get limited() { return limited; } };
}
