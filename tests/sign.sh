#!/bin/sh
# Test the last commit on this machine and add the signed result to its message, so CI can skip macOS.
# Run it right before pushing (see tests/README.md). The commit gets a new ID, so nothing else may point at it yet.
set -eu
cd "$(git rev-parse --show-toplevel)"
stop() { echo "sign: $1" >&2; exit 1; }
command -v proof-ci > /dev/null || stop "proof-ci is not installed. See tests/README.md"
git fetch --quiet origin main
[ -z "$(git status --porcelain)" ] || stop "commit or remove local changes first"
if proof-ci status > /dev/null 2>&1; then echo "sign: the last commit already has a valid result"; exit 0; fi
branch=$(git symbolic-ref --quiet HEAD || true)
others=$(git for-each-ref --contains HEAD --format='%(refname)' refs/heads refs/remotes refs/tags | grep -Fvx "$branch" || true)
[ -z "$others" ] || stop "the last commit is already pushed, tagged or on another branch, so it can't change now:
$others"

head=$(git rev-parse HEAD)
unchanged() {
    [ "$(git rev-parse HEAD)" = "$head" ] && [ "$(git write-tree)" = "$(git rev-parse "$head^{tree}")" ] ||
        stop "someone committed or staged changes meanwhile. Nothing was signed. Run it again"
}
proof-ci prepare
unchanged
message=$(mktemp)
trap 'rm -f "$message"' EXIT
git show -s --no-notes --no-show-signature --format=%B "$head" > "$message"
proof-ci hook "$message"
unchanged
git commit --quiet --amend --only --allow-empty --no-verify --cleanup=whitespace --file "$message"
proof-ci status
