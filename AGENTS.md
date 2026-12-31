# CoSight development

## Sign the macOS result before pushing

GitHub runs Linux on every push. It runs macOS only when the push carries no
signed result from a trusted Mac. After the last commit and right before
pushing, run `npm run sign`. It fetches `main`, tests a clean copy of the
commit and adds a `Proof-CI` line to its message. It takes about six minutes,
so run it in the background.

Fix real test failures. If port 4699 is taken or another run is active, wait
and run it again. If signing isn't possible, push without it and
GitHub runs macOS. Never copy or write a `Proof-CI` line by hand, and never
rewrite a pushed commit to add one. See [the test guide](tests/README.md#sign-the-macos-result).

## Clean up merged worktrees

This Mac has little free disk space, so a work item isn't finished until its
worktree is gone. Every time a work item's changes merge into `main` or the
designated branch where development will continue, remove its worktree in the
same session. Also delete the temporary clones, copied sites and
`node_modules` you created for it. Skip anything still needed for active work.

Before removal, verify that the merge covers the latest worktree commit.
Check for uncommitted changes, untracked files, and ignored files worth
keeping. If the worktree is locked or you're unsure whether it's safe to
remove, leave it in place and report why.

From another checkout, run `git worktree remove <path>` without `--force`.
Confirm removal with `git worktree list`. Keep the main checkout and branches
intact. In your final message, say what you removed and what you left in place.
