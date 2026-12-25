#!/usr/bin/env node
/**
 * Runs the kit's test files one after the other (several share port 4699 and the fixture's sources).
 *   node tests/run.mjs [name …] [--timeout 600] [--bail]
 * A name is the part after "test-": `node tests/run.mjs deps snapshot`. One line per file; the output of a file
 * that failed is printed after its line. Exit code 1 when any file failed.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;
const kit = path.dirname(here);
const argv = process.argv.slice(2);
const flag = (name) => {
    const i = argv.indexOf('--' + name);
    if (i < 0) return undefined;
    const takesValue = name === 'timeout';
    return argv.splice(i, takesValue ? 2 : 1)[takesValue ? 1 : 0];
};
const timeout = Number(flag('timeout') ?? 600) * 1000;
const bail = flag('bail') !== undefined;

// suites that only run when asked for: the full run asks for them
const EXTRA_ARGS = { 'test-diff.mjs': ['--browser'], 'test-trees.mjs': ['--browser'] };

const all = fs.readdirSync(here).filter((f) => /^test-.*\.mjs$/.test(f)).sort();
const wanted = argv.length ? argv.map((n) => `test-${n.replace(/^test-|\.mjs$/g, '')}.mjs`) : all;
const missing = wanted.filter((f) => !all.includes(f));
if (missing.length) {
    console.error(`no such test: ${missing.join(', ')}  (have: ${all.map((f) => f.slice(5, -4)).join(' ')})`);
    process.exit(1);
}

function runOne(file) {
    return new Promise((resolve) => {
        const t0 = Date.now();
        const child = spawn(process.execPath, [path.join(here, file), ...(EXTRA_ARGS[file] || [])], { cwd: kit, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '';
        child.stdout.on('data', (d) => (out += d));
        child.stderr.on('data', (d) => (out += d));
        const timer = setTimeout(() => {
            out += `\n(run.mjs: no result after ${timeout / 1000} s, killed)\n`;
            child.kill('SIGKILL');
        }, timeout);
        child.on('close', (code, signal) => {
            clearTimeout(timer);
            resolve({ file, code: code ?? signal, seconds: (Date.now() - t0) / 1000, out });
        });
    });
}

/** What to print of a failed file: the tests in it that failed when it lists them, else its last lines. */
function told(out) {
    const lines = out.trimEnd().split('\n'), broken = [];
    let on = false;
    for (const l of lines) {
        if (/^\s*not ok \d/.test(l)) on = true; else if (/^\s*(ok \d|# |1\.\.\d)/.test(l)) on = false;
        if (on) broken.push(l);
    }
    return broken.length ? broken.slice(0, 200) : lines.slice(-60);
}

let failed = 0;
const t0 = Date.now();
for (const file of wanted) {
    const r = await runOne(file);
    const passed = r.code === 0;
    if (!passed) failed++;
    console.log(`${passed ? 'ok  ' : 'FAIL'} ${file.slice(5, -4).padEnd(16)} ${r.seconds.toFixed(1).padStart(6)} s${passed ? '' : `  (exit ${r.code})`}`);
    if (!passed) console.log(told(r.out).map((l) => '     ' + l).join('\n'));
    if (!passed && bail) break;
}
console.log(`${wanted.length - failed}/${wanted.length} test files passed in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
process.exit(failed ? 1 : 0);
