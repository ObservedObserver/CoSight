// vk check finds a blank shot and a throwing shot; the review page saves notes into the project; vk notes reads them.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const KIT = path.resolve(process.argv[2] || path.join(here, '..'));
const FX = path.join(here, 'fixture');
const NM = fs.realpathSync(path.join(FX, 'node_modules'));
const { createServer } = await import(path.join(NM, 'vite/dist/node/index.js'));
(await import('../scripts/lib/env.mjs')).useBrowsers();   // before playwright-core loads: it reads the folder once
const { chromium } = (await import(path.join(NM, 'playwright-core/index.js'))).default;
const { UI_FILES } = await import(path.join(KIT, 'scripts/lib/i18n.mjs'));
const { readStructure } = await import(path.join(KIT, 'scripts/lib/fingerprint.mjs'));
const videoKit = (await import(path.join(KIT, 'vite-plugin.mjs'))).default;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const vk = (...args) => new Promise((res) => { const p = spawn('node', [path.join(KIT, 'scripts/vk.mjs'), ...args, '--project', FX], { stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; p.stdout.on('data', (d) => (o += d)); p.stderr.on('data', (d) => (o += d)); p.on('close', (code) => res({ code, out: o.trim() })); });
let fails = 0;
const ok = (name, cond, detail = '') => { if (!cond) fails++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? `\n     ${String(detail).replace(/\n/g, '\n     ')}` : ''}`); };
const cd = path.join(FX, 'src/shots_cd.tsx');
const orig = fs.readFileSync(cd, 'utf8');
fs.rmSync(path.join(FX, '.video-kit'), { recursive: true, force: true });
// Only the clock cases expose the fixture's shots to the probe and use the starter runtime.
const clockFixture = {
    name: 'fixture-review-clocks',
    transform(code, id) {
        if (id !== path.join(FX, 'src/film.tsx')) return;
        return code + `
            const reviewShots = new URLSearchParams(location.search).has('clockCase') && SHOTS.map((C, i) => ({
                id: 'shot-' + i, from: i ? CUTS[i - 1] : 0, to: CUTS[i] ?? TOTAL, C,
            }));
            export { reviewShots as SHOTS };`;
    },
    transformIndexHtml(html, { originalUrl }) {
        if (!originalUrl?.includes('clockCase=')) return;
        return html.replace('src="/src/main.tsx">', `>
            import { mountFilm } from '/@fs/${KIT}/runtime/mount.tsx';
            import { TOTAL, CUTS } from '/src/film.tsx';
            const mode = new URLSearchParams(location.search).get('clockCase');
            const cuts = mode === 'double' ? CUTS.map(t => t + 2) : CUTS;
            const d = await mountFilm({ load: () => ({ component: () => null, duration: TOTAL, cuts, lead: 2 }) });
            if (mode === 'legacy') d.cuts = CUTS;
            if (mode === 'mixed') d.cuts[1] = CUTS[1];
            if (mode === 'film' || mode === 'page') {
                const start = mode === 'film' ? 200 / 60 : 5;
                window.__reviewDetails = { clock: mode, tracks: [{ id: 'shots', kind: 'shot', label: 'Shots',
                    clips: [{ id: 'manual', kind: 'shot', label: 'Manual', start, end: start + 1 }] }] };
            }
        `);
    },
};
async function checkClocks(browser, origin) {
    const page = await browser.newPage();
    // setFrame can still be settling the previous seek. Read the result only after it moves.
    const nextFrame = async () => (await page.waitForFunction(() => document.querySelector('#frame').contentWindow.__director.frame)).jsonValue();
    for (const [clockCase, speed] of [['auto', 1], ['auto', 1.5], ['film', 1.5], ['page', 1.5], ['mixed', 1.5], ['legacy', 1.5], ['double', 1.5]]) {
        const query = { clockCase }, fps = 60, expected = speed === 1 ? 300 : 200;
        const params = new URLSearchParams({ page: new URLSearchParams(query), fps: fps / speed, outfps: fps });
        await page.goto(origin + '/__vk/review?' + params);
        await page.waitForFunction(() => document.querySelector('#frame').contentWindow.__reviewAuto);
        const auto = await page.evaluate(() => document.querySelector('#frame').contentWindow.__reviewAuto.ok);
        ok(`probe at lead 2, ${speed}× (${clockCase})`, auto === (clockCase !== 'mixed'));
        if (clockCase === 'legacy' || clockCase === 'double') {
            const twice = clockCase === 'double';
            const code = twice ? 'probe.doubleLead' : 'probe.missingLead';
            const severity = twice ? 'warning' : 'info';
            const field = twice ? 'Composition.cuts' : '__director.cuts';
            await page.waitForFunction(field => document.querySelector('#inspect-status').textContent.includes(field), field);
            const args = ['timeline', '--query', String(new URLSearchParams(query)), '--speed', String(speed)];
            const result = JSON.parse((await vk(...args, '--json')).out);
            const [problem] = result.problems;
            ok(`${clockCase} reports only the lead mismatch`, result.problems.length === 1 &&
                problem.code === code && problem.severity === severity && problem.params.lead === 2);
            ok(`${clockCase} keeps named shots and published cuts`, result.alignment[1]?.clipRef === 'shots/shot-1' &&
                result.alignment[1].start === 5 / speed && result.cuts[0] === (twice ? 7 : 3) / speed);
            const text = (await vk(...args)).out;
            ok(`${clockCase} CLI explains how to fix cuts`, text.includes(code) && text.includes(field) && text.includes('mountFilm'));
            continue;
        }
        await page.keyboard.press(']');
        const bar = await nextFrame();
        await page.keyboard.press('[');
        await page.waitForFunction(() => document.querySelector('#frame').contentWindow.__director.frame === 0);
        const id = clockCase === 'auto' ? 'shot-1' : clockCase === 'mixed' ? 'cut-1' : 'manual';
        await page.fill('#assembly-search', id);
        await page.locator('#search-results button').click();
        const lane = await nextFrame();
        ok(`${clockCase} lane and playback cut agree at ${speed}×`, bar === expected && lane === bar, `bar ${bar}, lane ${lane}, expected ${expected}`);
        if (clockCase === 'mixed') continue;   // wrong composition, only page cuts are available
        const structure = await readStructure(browser, { dir: FX, url: origin, query, fps, speed });
        const shot = structure.tracks.shots?.find(c => c.id === id);
        ok(`${clockCase} structure agrees at ${speed}×`, structure.ok && Math.round(shot?.start * fps) === expected, structure.reason);
        if (clockCase === 'auto' && speed === 1.5) {
            await page.click('#notes-tab');
            await page.fill('#text', 'fractional cut');
            const posted = page.waitForRequest(r => r.url().endsWith('/__vk/notes') && r.method() === 'POST');
            await page.click('#save');
            const [note] = (await posted).postDataJSON().notes;
            ok('a note displayed as 3.33 s retains the exact time of frame 200',
                note.t === expected / fps && note.ctx?.shot?.id === id && (await page.textContent('.note .t')) === '0:03');
            await page.keyboard.press('[');
            await page.waitForFunction(() => document.querySelector('#frame').contentWindow.__director.frame === 0);
            await page.click('.note .t');
            await page.waitForFunction(t => Number(document.querySelector('#assembly-canvas').getAttribute('aria-valuenow')) === t, note.t);
            ok('jumping to the saved note keeps the same shot active', (await page.textContent('#active-clips')).includes(id));
        }
    }
    await page.close();
}
const server = await createServer({ configFile: path.join(FX, 'vite.config.mjs'), logLevel: 'error', plugins: [videoKit(), clockFixture] });
await server.listen();
try {
    let r = await vk('check');
    ok('check: clean film passes', r.code === 0 && /no page errors/.test(r.out), r.out);
    // shot C draws nothing; shot D throws when it mounts
    fs.writeFileSync(cd, orig.replace("<div>{label} {fmt(t)}</div>", '').replace("background: '#333366'", "background: '#0d0e10'").replace('const rows = useMemo(() => table(), []);', "const rows = useMemo(() => table(), []);\n    if (t > 9.5) throw new Error('shot D broke');"));
    await sleep(500);
    r = await vk('check');
    ok('check: reports the blank shot and the throwing shot, exit 2', r.code === 2 && /bla(nk stage|ck) 00:06\.00–00:09\.\d0/.test(r.out) && /error at 00:09\.[4-9]0.*shot D broke/.test(r.out), r.out);
    fs.writeFileSync(cd, orig);
    await sleep(500);

    r = await vk('review');
    const url = r.out.split('\n')[0];
    const noCopiedTemplates = UI_FILES.every(f => !fs.existsSync(path.join(FX, f)));
    const dataInDotDir = new URL(url).searchParams.get('details')?.startsWith('.video-kit/review-data/') && !fs.readdirSync(FX).some(n => /^vk-review-data-.*\.json$/.test(n));
    ok('review: serves hosted /__vk/review without copying templates or polluting project root', /^http:\/\/localhost:4699\/__vk\/review/.test(url) && !/note:/.test(r.out) && noCopiedTemplates && dataInDotDir, r.out);
    const font = await fetch(new URL('/__vk/font/inter-tight-latin-400-normal.woff2', url));
    const badFont = await fetch(new URL('/__vk/font/..%2F..%2Fpackage.json', url));
    ok('review: UI fonts come from the project\'s @fontsource packages', font.status === 200 && font.headers.get('content-type') === 'font/woff2' && (await font.arrayBuffer()).byteLength > 1000 && badFont.status === 404);
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ locale: 'zh-CN' });
    await page.goto(url + '&t=4');
    await page.waitForFunction(() => document.getElementById('time').textContent.startsWith('00:04.00'), null, { timeout: 20000 });
    await page.click('#notes-tab');
    await page.fill('#text', '这个绿色太刺眼');
    await page.click('#save');
    await page.waitForFunction(() => /已记到第/.test(document.getElementById('copied').textContent), null, { timeout: 5000 });
    await page.keyboard.press('ArrowRight'); // frame step still works after saving
    r = await vk('notes');
    ok('notes: the agent reads what the user wrote, with the film time', /review notes: 1/.test(r.out) && /00:04\.00  这个绿色太刺眼/.test(r.out), r.out);
    // a second visit starts from the project's copy
    const page2 = await (await browser.newContext({ locale: 'en-US' })).newPage();
    await page2.goto(url);
    await page2.waitForFunction(() => document.querySelectorAll('.note').length === 1, null, { timeout: 20000 });
    ok('review: an English browser shows the note saved in Chinese', await page2.textContent('#save') === 'Save' && await page2.textContent('.note .m') === '这个绿色太刺眼');
    await page.click('#rate-pill');
    await page.fill('#rate', '1.03');
    await page.locator('#rate').press('Enter');
    await page.click('#rate-up');
    ok('precise rate and hundredth step', await page.inputValue('#rate') === '1.04' && await page.locator('#audio').evaluate(a => Math.abs(a.playbackRate - 1.04) < .00001));
    ok('regenerating unchanged review reuses round', (await vk('review')).out.includes('round=1'));
    fs.appendFileSync(cd, '\n// revised cut\n');
    ok('changed film starts fresh round', (await vk('review')).out.includes('round=2'));
    r = await vk('notes');
    ok('a note the last round left unanswered is still listed', /Unanswered from R1\]\n\[R1\] .*这个绿色太刺眼/.test(r.out), r.out);
    await vk('notes', '--resolve', /#(\w{8})/.exec(r.out)[1], '--as', 'done');
    ok('current agent notes exclude answered feedback', (await vk('notes')).out.includes('none saved'));
    ok('history retains labeled feedback', (await vk('notes', '--history')).out.includes('[R1] 00:04.00'));
    const oldWrite = await page.request.post(new URL('/__vk/notes',url).href, {data:{page:'', round:1, notes:[]}});
    ok('stale review cannot rewrite archived feedback', oldWrite.status() === 409);
    await page.goto(url.replace('round=1','round=2') + '&panel=notes');
    // The page starts a detached diff on R2. Let it release the shared
    // fixture before a new round and cleanup can remove its checkpoint.
    await page.waitForFunction(() => window.__vkCompare?.state().status === 'ready', null, { timeout: 30000 });
    await page.locator('#round-chip').click();
    await page.locator('#round-new').click();
    await page.locator('#round-new-confirm').click();   // opening a round asks once
    await page.waitForURL('**/*round=3*');
    await page.fill('#text','第三轮');
    await page.click('#save');
    await page.waitForFunction(() => document.getElementById('copied').textContent.includes('已记到第'));
    ok('manual round has its own agent feedback', (await vk('notes')).out.includes('[R3]'));
    await checkClocks(browser, new URL(url).origin);
    await browser.close();
    r = await vk('notes', '--clear');
    const r2 = await vk('notes');
    ok('notes --clear archives them', /archived to/.test(r.out) && /none saved/.test(r2.out), r.out);
    // without the plugin: the review command says so
    server.httpServer.closeAllConnections?.();
    await server.close();
    const plain = await createServer({ configFile: path.join(FX, 'vite.config.mjs'), logLevel: 'error' });
    await plain.listen();
    r = await vk('review');
    ok('review: without the plugin, says notes stay in the browser', /stay in the browser/.test(r.out), r.out);
    // vite's close() can wait forever on a second in-process server; the port is free once the socket closes
    plain.httpServer.closeAllConnections?.();
    await Promise.race([plain.close(), sleep(2000)]);
    r = await vk('review');
    ok('review: with no server, says to start it', /nothing answers/.test(r.out), r.out);
} finally {
    fs.writeFileSync(cd, orig);
    for (const f of ['out', '.video-kit', ...UI_FILES, ...fs.readdirSync(FX).filter(n => /^vk-review-data-.*\.json$/.test(n))]) fs.rmSync(path.join(FX, f), { recursive: true, force: true });
}
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
