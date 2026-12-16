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
const videoKit = (await import(path.join(KIT, 'vite-plugin.mjs'))).default;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const vk = (...args) => new Promise((res) => { const p = spawn('node', [path.join(KIT, 'scripts/vk.mjs'), ...args, '--project', FX], { stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; p.stdout.on('data', (d) => (o += d)); p.stderr.on('data', (d) => (o += d)); p.on('close', (code) => res({ code, out: o.trim() })); });
let fails = 0;
const ok = (name, cond, detail = '') => { if (!cond) fails++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? `\n     ${String(detail).replace(/\n/g, '\n     ')}` : ''}`); };
const cd = path.join(FX, 'src/shots_cd.tsx');
const orig = fs.readFileSync(cd, 'utf8');
fs.rmSync(path.join(FX, '.video-kit'), { recursive: true, force: true });
const server = await createServer({ configFile: path.join(FX, 'vite.config.mjs'), logLevel: 'error', plugins: [videoKit()] });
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
    await page.waitForFunction(() => /已存入项目/.test(document.getElementById('copied').textContent), null, { timeout: 5000 });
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
    ok('current agent notes exclude old feedback', (await vk('notes')).out.includes('none saved'));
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
    await page.waitForFunction(() => document.getElementById('copied').textContent.includes('已存入项目'));
    ok('manual round has its own agent feedback', (await vk('notes')).out.includes('[R3]'));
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
