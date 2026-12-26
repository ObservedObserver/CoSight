// A page on another site must not reach the review routes by pointing its own domain at this machine (DNS rebinding).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from 'vite';
import videoKit from '../vite-plugin.mjs';

const ask = (port, host, { method = 'GET', body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/__vk/notes', method, headers: { ...headers, host } }, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.once('error', reject);
    req.end(body);
});

test('review routes answer only to this machine and the hosts the project allows', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-host-'));
    fs.writeFileSync(path.join(root, 'index.html'), '<p>film</p>');
    fs.writeFileSync(path.join(root, 'video-kit.json'), '{}');
    const server = await createServer({ root, configFile: false, logLevel: 'error', plugins: [videoKit()], server: { host: '127.0.0.1', port: 0, hmr: false, allowedHosts: ['.studio.test'] } });
    t.after(async () => { await server.close(); fs.rmSync(root, { recursive: true, force: true }); });
    await server.listen();
    const { port } = server.httpServer.address();
    for (const name of ['localhost', '127.0.0.1', '[::1]', 'film.localhost', '192.168.1.20', 'mac.studio.test']) assert.equal(await ask(port, `${name}:${port}`), 200, name);
    for (const name of ['evil.example', 'localhost.evil.example', 'studio.test.evil.example', '127.0.0.1.evil.example']) {
        assert.equal(await ask(port, `${name}:${port}`), 403, name);
        // the same origin as far as the browser can tell, so the origin check alone would let it write
        assert.equal(await ask(port, `${name}:${port}`, { method: 'POST', body: '{"page":"x","round":0,"notes":[]}', headers: { origin: `http://${name}:${port}`, 'content-type': 'application/json' } }), 403, name);
    }
});
