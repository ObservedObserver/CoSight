// Read-only acceptance of the hosted review page on real films, one Vite server at a time.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { useBrowsers } from '../scripts/lib/env.mjs';

const kit = path.resolve(import.meta.dirname, '..');
const require = createRequire(path.join(kit, 'tests/fixture/package.json'));
useBrowsers();

export async function freePort() {
    const socket = net.createServer();
    await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
    const { port } = socket.address();
    await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
    return port;
}

// Read the actual merged clip passed to the recorder when the user selects a search result.
// Use the existing callback synchronously, restoring it before returning control to the page.
export async function inspectClip(page, id, lane, readPeaks = false) {
    return page.evaluate(({ id, lane, readPeaks }) => {
        const search = document.querySelector('#assembly-search');
        search.value = id;
        search.dispatchEvent(new Event('input'));
        const button = [...document.querySelectorAll('#search-results button')].find(b =>
            b.querySelector('small').textContent.endsWith(' · ' + lane + ' · ' + id));
        if (!button) throw new Error('Missing search result: ' + lane + ' / ' + id);
        let selected;
        const actions = extraTimeline.actions;
        extraTimeline.actions = c => {
            const peaks = c.wave?.peaks ?? [];
            selected = { peakCount: peaks.length, source: c.source, start: c.start, end: c.end };
            if (readPeaks) selected.peaks = peaks;
            return actions?.(c) || [];
        };
        try { button.click(); } finally { extraTimeline.actions = actions; }
        if (!selected) throw new Error('No selected clip: ' + id);
        selected.detail = Object.fromEntries([...document.querySelectorAll('#clip-detail .detail-pair')]
            .map(row => [...row.children].map(span => span.textContent)));
        return selected;
    }, { id, lane, readPeaks });
}

export function readLanes() {
    return [...document.querySelectorAll('.lane-label')].map(el => {
        const summary = el.querySelector('small').textContent;
        const count = /^(\d+) (?:章|个|句|段编排)$/.exec(summary);
        // A single music clip shows its filename in place of a count.
        return { label: el.firstChild.textContent, count: count ? Number(count[1]) : 1 };
    });
}

function projects(root, depth = 0) {
    const entries = fs.readdirSync(root, { withFileTypes: true });
    const config = entries.find(e => /^vite\.config\.(?:[cm]?[jt]s)$/.test(e.name));
    const found = config && entries.some(e => e.name === 'video-kit.json')
        ? [{ root, configFile: path.join(root, config.name) }] : [];
    if (depth < 5) {
        for (const entry of entries) {
            if (!entry.isDirectory() || entry.name.startsWith('.') || ['node_modules', 'archive'].includes(entry.name)) continue;
            found.push(...projects(path.join(root, entry.name), depth + 1));
        }
    }
    return found;
}

function newestMix(root) {
    const out = path.join(root, 'out');
    if (!fs.existsSync(out)) return null;
    return fs.readdirSync(out).filter(f => /^mix.*\.wav$/i.test(f)).map(name =>
        ({ name, stat: fs.statSync(path.join(out, name), { throwIfNoEntry: false }) }))
        .filter(f => f.stat?.isFile()).sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs || a.name.localeCompare(b.name))[0]?.name;
}

async function snapshot(page, record) {
    record.lanes = await page.evaluate(readLanes);
    const state = await page.evaluate(() => {
        const film = document.querySelector('#frame')?.contentWindow;
        const note = document.querySelector('#assembly-note');
        return {
            auto: film?.__reviewAuto ?? null, manual: !!film?.__reviewDetails && !film.__reviewDetails.auto,
            note: note && !note.hidden ? note.textContent : null,
            voice: (film?.__reviewDetails?.tracks || []).filter(t => t.kind === 'voice')
                .map(t => ({ label: t.label, ids: t.clips.filter(c => c.end > c.start).map(c => c.id) })),
        };
    });
    record.auto = state.auto;
    record.assemblyNote = state.note;
    record.projectDetails = state.manual;
    return state.voice;
}

async function inspect(page, record) {
    page.on('pageerror', error => record.pageErrors.push(error.message));
    page.on('console', msg => {
        if (msg.type() === 'error') record.consoleErrors.push({ text: msg.text(), location: msg.location() });
    });
    const start = performance.now();
    try {
        const response = await page.goto(record.url, { waitUntil: 'domcontentloaded', timeout: 120000 });
        if (response?.headers()['x-vk-review'] !== '1') throw new Error('Project did not serve the hosted review page');
        await page.waitForFunction(() => document.querySelector('#frame')?.contentWindow?.__director?.ready,
            null, { timeout: 120000 });
        await page.waitForFunction(() => document.querySelector('#frame')?.contentWindow?.__reviewAuto &&
            document.querySelector('.lane-label'), null, { timeout: 120000 });
        // Includes the body of the stems response and the probe's lazy scene imports. Let the
        // inspector finish its next rebuild after the last network response.
        await page.waitForLoadState('networkidle', { timeout: 120000 });
        await page.waitForFunction(() => {
            const film = document.querySelector('#frame').contentWindow;
            const tracks = film.__reviewDetails?.tracks;
            const note = document.querySelector('#assembly-note');
            if (!note) return false;
            if (!tracks) return !note.hidden && note.textContent.includes(film.__reviewAuto.reason);
            return note.hidden && tracks.filter(t => t.kind === 'shot').every(t =>
                [...document.querySelectorAll('.lane-label')].some(row => row.firstChild.textContent === t.label));
        });
        const voice = await snapshot(page, record);
        record.loadSeconds = +((performance.now() - start) / 1000).toFixed(2);
        record.voiceSamples = [];
        for (const { label, ids } of voice) {
            const lane = record.lanes.find(l => l.label === label || l.label === label + ' · 混音波形');
            if (!lane || !ids.length) continue;
            for (const id of new Set([ids[0], ids[Math.floor(ids.length / 2)], ids.at(-1)])) {
                const clip = await inspectClip(page, id, lane.label);
                record.voiceSamples.push({ lane: lane.label, id, peaks: clip.peakCount });
            }
        }
        record.voiceWaveforms = record.voiceSamples.length ? record.voiceSamples.some(c => c.peaks > 0) : null;
        if (record.lanes.some(l => l.label === '配乐')) {
            const musicId = await page.evaluate(() => document.querySelector('#frame').contentWindow.__reviewDetails
                ?.tracks?.find(t => t.label === '配乐')?.clips[0]?.id ?? 'music-bed');
            record.music = (await inspectClip(page, musicId, '配乐')).source;
        }
        const auto = record.auto;
        record.status = record.projectDetails ? 'project details' : auto.ok ? 'auto' :
            /没有导出 SHOTS|切点或总长不同/.test(auto.reason) && !auto.problems.length ? 'expected fallback' : 'probe failure';
    } finally {
        record.loadSeconds ??= +((performance.now() - start) / 1000).toFixed(2);
        if (!record.lanes) await snapshot(page, record).catch(() => {});
    }
}

async function main() {
    // --workspace: the folder whose film projects (skips hidden subdirectories, archives and dependencies) are opened; the current folder by default
    const { values } = parseArgs({ options: { only: { type: 'string' }, json: { type: 'string' }, workspace: { type: 'string' } } });
    const workspace = path.resolve(values.workspace || process.cwd());
    let output;
    if (values.json) {
        const target = path.resolve(values.json);
        output = fs.existsSync(target) ? fs.realpathSync(target) : path.join(fs.realpathSync(path.dirname(target)), path.basename(target));
        const roots = [kit, os.tmpdir(), '/tmp'].map(p => fs.realpathSync(p));
        if (!roots.some(p => output.startsWith(p + path.sep))) throw new Error('Write the JSON inside the kit directory or a temporary directory');
    }
    const targets = projects(workspace).filter(p => path.relative(workspace, p.root).includes(values.only || ''))
        .sort((a, b) => a.root.localeCompare(b.root));
    if (!targets.length) throw new Error('No matching projects');
    process.env.VK_KIT_DEV = kit;
    const { createServer } = require('vite');
    const { chromium } = require('playwright-core');
    const records = [];
    let browser, browserFailure;
    try {
        for (const { root, configFile } of targets) {
            const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-accept-'));
            const record = { project: path.relative(workspace, root), status: 'load failure', url: null,
                audio: null, lanes: null, voiceWaveforms: null, music: null, assemblyNote: null, auto: null,
                pageErrors: [], consoleErrors: [], loadSeconds: null };
            let server, page;
            const previousDir = process.cwd();
            try {
                const cfg = JSON.parse(fs.readFileSync(path.join(root, 'video-kit.json'), 'utf8'));
                const mix = newestMix(root);
                record.audio = mix ? '/out/' + encodeURIComponent(mix) : null;
                const outfps = cfg.fps ?? 60;
                const query = new URLSearchParams({ page: new URLSearchParams(cfg.query).toString(),
                    fps: String(outfps / (cfg.speed ?? 1)), outfps: String(outfps) });
                if (record.audio) query.set('audio', record.audio);
                const filmPath = new URL(cfg.url || '/', 'http://localhost').pathname;
                if (filmPath !== '/') query.set('path', filmPath);
                process.chdir(root);
                // The native loader avoids Vite's bundled config in node_modules/.vite-temp.
                // Existing project configs use the __dirname Vite normally injects while bundling.
                globalThis.__dirname = root;
                server = await createServer({ root, configFile, configLoader: 'native', cacheDir, logLevel: 'error',
                    server: { host: '127.0.0.1', port: await freePort(), strictPort: true, hmr: false, open: false } });
                await server.listen();
                const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
                record.url = origin + '/__vk/review?' + query;
                const hosted = await fetch(record.url, { method: 'HEAD' });
                record.hostedStatus = hosted.status;
                if (!hosted.ok || hosted.headers.get('x-vk-review') !== '1') throw new Error('Missing hosted review endpoint');
                if (!browser && !browserFailure) {
                    try { browser = await chromium.launch({ headless: true }); }
                    catch (error) { browserFailure = error.message.split('\n').find(s => s.includes('FATAL:')) || error.message.split('\n')[0]; }
                }
                if (browserFailure) {
                    record.status = 'browser unavailable';
                    throw new Error(browserFailure);
                }
                page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
                await inspect(page, record);
            } catch (error) {
                record.error = error.message;
                process.exitCode = 1;
            } finally {
                await page?.close();
                await server?.close();
                delete globalThis.__dirname;
                process.chdir(previousDir);
                fs.rmSync(cacheDir, { recursive: true, force: true });
            }
            if (record.status === 'probe failure' || record.pageErrors.length) process.exitCode = 1;
            records.push(record);
            console.log(record.project + '  ' + record.status + '  ' + (record.error || record.auto?.reason || ''));
        }
    } finally { await browser?.close(); }
    console.table(records.map(r => ({ project: r.project, result: r.status, seconds: r.loadSeconds,
        lanes: r.lanes?.map(l => l.label + ' ' + l.count).join(' / '), waves: r.voiceWaveforms, music: r.music,
        note: r.assemblyNote, 'page/console errors': r.loadSeconds === null ? '—' : r.pageErrors.length + '/' + r.consoleErrors.length })));
    if (output) fs.writeFileSync(output, JSON.stringify(records, null, 2) + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
