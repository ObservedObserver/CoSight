#!/bin/sh
# Run from a clean checkout after npm ci. Check both distribution modes with real npm resolution.
set -eu
work=$(mktemp -d)
trap 'node -e "require(\"node:fs\").rmSync(process.argv[1], { recursive: true, force: true })" "$work"' EXIT
archive=$(npm pack --silent --pack-destination "$work")
./vk init "$work/linked"
./vk init "$work/packed" --kit "file:$work/$archive"
for app in linked packed
do
    (
        cd "$work/$app"
        npm install --no-audit --no-fund
        cat > src/shared-cut.ts <<'TS'
import { applyOps, newCut, type CutDoc, type CutOp } from 'cosight/cut';
import { paintCaption, paintMotion, paintStill, paintTitle } from 'cosight/cut-art';
import { renderDocument, type RenderLayer, type CutRender } from 'cosight/cut-render';
import { fixed, type Word } from 'cosight/transcript';
const source: CutDoc = newCut(24, 1280, 720);
const insert: CutOp = { op: 'insert', track: 'main', clip: { id: 'g', text: 'Title', frames: 24 } };
export const result = applyOps(source, insert);
export const words: Word[] = fixed([]);
export function paint(ctx: CanvasRenderingContext2D, image: HTMLImageElement) {
    paintStill(ctx, image);
    paintMotion(ctx, 'orbit', 0);
    paintTitle(ctx, 'Title', '', 0, 1, true, 0);
    paintCaption(ctx, 'Words', 36, false);
}
export const render = (layers: RenderLayer[]): Promise<CutRender> => renderDocument({
    doc: result.doc, dir: '/tmp/work', ffmpeg: 'ffmpeg', out: '/tmp/movie.mp4', layers,
});
// A missing transitive declaration would silently turn this type into any.
// @ts-expect-error the movie frame rate is numeric
source.fps = '24';
TS
        ./node_modules/.bin/tsc --noEmit
        ./node_modules/.bin/vk doctor
        test -s node_modules/cosight/docs/agent-guide.md
        test -s node_modules/cosight/LICENSE
        test -s node_modules/cosight/.types/vite-plugin.d.mts
        # Resolve the public plugin and assets as a consumer, outside this checkout.
        node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import videoKit from 'cosight/vite';
import { newCut, applyOps } from 'cosight/cut';
import { paintCaption, paintMotion, paintStill, paintTitle } from 'cosight/cut-art';
import { prepareRender, renderDocument } from 'cosight/cut-render';
import { fixed } from 'cosight/transcript';
import fs from 'node:fs';
assert.ok(fs.statSync(new URL(import.meta.resolve('cosight/transcribe.swift'))).size > 0);
assert.deepEqual(fixed([]), []);
assert.equal(typeof renderDocument, 'function');
assert.equal(typeof prepareRender, 'function');
for (const paint of [paintCaption, paintMotion, paintStill, paintTitle]) assert.equal(typeof paint, 'function');
assert.equal(applyOps(newCut(24, 1280, 720), { op: 'insert', track: 'main',
    clip: { id: 'g', text: 'Title', frames: 24 } }).after.frames, 24);
const server = await createServer({
    configFile: false, plugins: [videoKit()],
    server: { host: '127.0.0.1', port: 0 },
});
try {
    await server.listen();
    const base = 'http://127.0.0.1:' + server.httpServer.address().port;
    await server.transformRequest('/src/main.tsx');
    await server.waitForRequestsIdle();
    const response = await fetch(base + '/__vk/review');
    assert.equal(response.headers.get('x-vk-review'), '1');
    assert.match(await response.text(), /src="\.\/vk-review\.js"/);
    for (const file of ['vk-review.js', 'vk-review-dom.js', 'vk-review-axis.js', 'vk-review-worklet.js']) {
        const module = await fetch(base + '/__vk/' + file);
        assert.equal(module.status, 200, file);
        assert.match(module.headers.get('content-type'), /javascript/);
        assert.ok((await module.text()).length > 0, file);
    }
    const asset = await fetch(base + '/__vk/vk-review-i18n.mjs');
    assert.match(asset.headers.get('content-type'), /javascript/);
    assert.match(await asset.text(), /resolveLanguage/);
} finally { await server.close(); }
JS
    )
done

# An installed CLI pins itself. A local tarball can still be supplied explicitly.
cd "$work/packed"
./node_modules/.bin/cosight init ../second
node -e "require('node:assert/strict').equal(require('../second/package.json').devDependencies.cosight, require('cosight/package.json').version)"
grep -F 'cosight/vite' ../second/vite.config.ts
grep -F 'cosight/runtime' ../second/src/main.tsx
if ./node_modules/.bin/vk init ../third --kit > "$work/init.log" 2>&1; then
    echo "Installed vk init accepted an empty dependency spec" >&2
    exit 1
fi
grep -F -- '--kit file:' "$work/init.log"
test ! -e ../third
./node_modules/.bin/vk init ../third --kit "file:$work/$archive"
node -e "require('node:assert/strict').equal(require('../third/package.json').devDependencies.cosight, process.argv[1])" "file:$work/$archive"
