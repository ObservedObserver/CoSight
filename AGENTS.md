# CoSight development

## Clean up merged worktrees

Once a worktree's changes have merged into `main` or the designated branch
where development will continue, remove the worktree promptly to free disk
space. Skip it if anyone still needs it for active work.

Before removal, verify that the merge covers the latest worktree commit.
Check for uncommitted changes, untracked files, and ignored files worth
keeping. If the worktree is locked or you're unsure whether it's safe to
remove, leave it in place and report why.

From another checkout, run `git worktree remove <path>` without `--force`.
Confirm removal with `git worktree list`. Keep the main checkout and branches
intact.
