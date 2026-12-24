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
const server = await createServer({
    configFile: false, plugins: [videoKit()],
    server: { host: '127.0.0.1', port: 0 },
});
try {
    await server.listen();
    const base = 'http://127.0.0.1:' + server.httpServer.address().port;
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
