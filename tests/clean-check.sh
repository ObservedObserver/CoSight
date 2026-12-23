#!/bin/sh
# The macOS check. CI runs it when a push has no signed local result, and `npm run sign` runs it to get one
# (.proof-ci.json). It tests a clean copy of the staged files, so node_modules and compiled output in this
# checkout neither affect the result nor change. Port 4699 must be free for the test fixture.
set -eu
# One run per machine: the fixture's port is fixed. The lock goes away with the process.
if [ -z "${CLEAN_CHECK_LOCKED:-}" ]; then
    CLEAN_CHECK_LOCKED=1 exec lockf -k -t 0 "${TMPDIR:-/tmp}/cosight-clean-check.lock" sh "$0"
fi
if lsof -nP -iTCP:4699 -sTCP:LISTEN >&2; then
    echo "clean-check: the process above uses port 4699, which the tests need. This is not a test failure" >&2
    exit 1
fi
# `npm run` puts this checkout's tools and settings in the environment. Leave them out of the clean copy.
PATH=$(printf '%s' "$PATH" | tr ':' '\n' | grep -v '/node_modules/\.bin$' | paste -sd: -)
for name in $(env | sed -n 's/^\(npm_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$name"; done

cd "$(git rev-parse --show-toplevel)"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
git checkout-index --all --prefix="$work/CoSight/"
cd "$work/CoSight"
npm ci --no-audit --no-fund
npm run typecheck
# Installing also prunes browsers other projects may use, so only do it when Chromium is missing
if ! node scripts/vk.mjs doctor; then
    node scripts/vk.mjs setup
    node scripts/vk.mjs doctor
fi
npm test
sh tests/test-install.sh
