// Run without a listening socket. Exercise concurrent CLI imports and the actual preview middleware.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import videoKit from '../vite-plugin.mjs';
import { readNotes, reviewerFile, legacyFile } from '../scripts/lib/review-notes.mjs';
import { startRound } from '../scripts/lib/review-rounds.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-review-test-'));
const vk = fileURLToPath(new URL('../vk', import.meta.url));
const cli = (...args) => promisify(execFile)(vk,[...args,'--project',root]);
const page = 'comp=zhh', round = 1;
let handler;
videoKit().configureServer({ config:{root}, middlewares:{use(route,fn){ if (route === '/__vk/notes') handler=fn; }} });
function request(method, data, extraHeaders = {}) {
    return new Promise(resolve => {
        const req = Object.assign(new PassThrough(), {method, url:'/?page=comp%3Dzhh&round=1', headers:{'content-type':'application/json', host:'localhost:4699', ...extraHeaders}});
        handler(req, {setHeader(){},end(body){resolve({status:this.statusCode, ...JSON.parse(body)});}});
        req.end(typeof data === 'string' ? data : data ? JSON.stringify({page,round,...data}) : '');
    });
}
try {
    fs.writeFileSync(path.join(root,'video-kit.json'),'{}');
    startRound(root,page,'initial');
    fs.writeFileSync(legacyFile(root),JSON.stringify([{page,round,t:10,text:'旧评语（保留） （by Reviewer A）',at:'2026-11-01'}]));
    const batch=path.join(root,'submission.json');
    fs.writeFileSync(batch,JSON.stringify({page,round,role:'Reviewer B',notes:[{t:10,text:'独立意见'}]}));
    await Promise.all([cli('notes','--import',batch),cli('notes','--import',batch),
        request('POST',{action:'append',notes:[{id:'owner-1',t:10,text:'我的意见'}]})]);
    let result=await request('GET');
    assert.equal(result.schema,2);
    assert.equal(result.notes.length,3);
    assert.equal(result.notes.find(n=>n.role==='Reviewer A').text,'旧评语（保留）');
    for (const role of [undefined,'Reviewer A','Reviewer B']) {
        const group=JSON.parse(fs.readFileSync(reviewerFile(root,page,round,role)));
        if (role) { assert.equal(group.role,role); assert.equal(group.notes.length,1); }
        else { assert.equal(group.length,1); assert.equal(group[0].text,'我的意见'); }
    }
    assert.equal((await request('POST',{notes:[]})).status,409);
    const rejected = await request('POST',{action:'append',notes:[{t:5,text:'将回滚'},{t:-1,text:'非法时间'}]});
    assert.equal(rejected.status,400); assert.equal(readNotes(root).length,3);
    assert.equal((await request('POST',{action:'delete',id:'owner-1'})).status,200);
    result=await request('GET'); assert.equal(result.notes.length,2);
    assert(result.notes.every(n=>n.role));
    await cli('notes','--clear');
    assert.equal((await request('POST',{action:'append',notes:[{t:1,text:'旧轮写入'}]})).status,409);
    assert.equal((await request('GET')).notes.length,2);
    assert((await cli('notes','--history')).stdout.includes('[Reviewer B]'));
    // P0-2: stale dead-PID lock is reclaimed automatically without 409
    fs.symlinkSync('999999', path.join(root, '.video-kit', 'review-write.lock'));
    assert.equal((await request('POST', {round: 2, action:'new'})).status, 200);
    // P0-2: malformed Origin returns 403 instead of throwing uncaught exception
    assert.equal((await request('POST', {action:'append', notes:[]}, {origin: 'not-a-valid-url'})).status, 403);
    // P0-2: oversized POST returns 413 cleanly
    assert.equal((await request('POST', 'x'.repeat(2_100_000))).status, 413);
    console.log('passed: legacy attribution, independent files, concurrent import and browser append, retry, atomic validation, deletion, round isolation, stale lock recovery and middleware guards');
} finally { fs.rmSync(root,{force:true,recursive:true}); }
