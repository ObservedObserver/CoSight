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
        test -s node_modules/video-kit/docs/agent-guide.md
        test -s node_modules/video-kit/LICENSE
    )
done
