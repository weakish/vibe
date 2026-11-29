---
description: Multi-agent git hygiene for this working tree
---

## Git (multi-agent cwd)

Other agents may be editing different files here. Never touch their unstaged/staged/untracked files.

- Stage/commit only files **you** changed in **this** session; verify with `git status` first
- If you added, edited, or deleted any non-gitignored file this session, **commit before finishing your turn** — follow Contributing, stage your files, and commit. Never ask the user whether to commit
- Never push or force-push (even if asked). Only merge into `master` when explicitly asked and it is a fast-forward merge (`git merge --ff-only`)
- Never: `git reset --hard`, `git checkout .`, `git clean -fd`, `git stash`, `git add -A`, `git add .`, `git commit --no-verify`
- Rebase conflicts: resolve only your files; otherwise abort and ask
- Issues/PRs: only when explicitly asked; PRs must be drafts
