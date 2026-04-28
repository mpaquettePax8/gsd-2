# Workspace Mode

Workspace mode lets a single `gsd` session work across **multiple sibling git
repositories** in a parent directory, switching the "active" repo as needed.
It is **opt-in** — without a workspace marker, gsd behaves exactly as it
always has for a single repo.

## When to use it

You want workspace mode when:

- You keep several **independent** git repos in one parent directory
  (e.g. `~/work/frontend/`, `~/work/backend/`, `~/work/dotfiles/`).
- You want **one gsd session** open at the top of that parent and the
  ability to read/edit across all of them.
- You want gsd's milestone/worktree/auto features to target one repo at a
  time, but you want to switch which one without restarting gsd.

This is **not** the same as a monorepo. If your repos live inside a
single git repo (Nx, Turborepo, pnpm workspaces, Lerna), gsd already
recognises the layout and you do not need workspace mode.

## Mental model

```
~/work/                              ← workspace root (no .git here)
  .gsd-workspace.json                ←   workspace marker (opt-in)
  frontend/                            ← repo (.git inside)
    .gsd/  →  ~/.gsd/projects/<id>/  ←   per-repo state, unchanged
  backend/                         ← repo
    .gsd/  →  ~/.gsd/projects/<id>/

~/.gsd/                              ← gsd home (already exists)
  projects/<id>/                     ← per-repo state, unchanged
  workspaces/<workspace-id>/         ← workspace-mode addition
    state.json                       ←   { active_repo: "frontend", … }
```

Key properties:

- **The marker is what opts you in.** A `.gsd-workspace.json` file at the
  workspace root turns on workspace mode for any directory beneath it. No
  marker = single-repo mode.
- **One active repo at a time.** All `/gsd …` commands target the active
  repo. Switching is explicit (`/gsd repo use <name>`).
- **Per-repo state stays per-repo.** Each repo keeps its own milestones,
  worktrees, db, and captures under its own `.gsd/` (which symlinks into
  `~/.gsd/projects/<repo-identity>/`).
- **File operations are not scoped.** The agent can `Read`, `Grep`, and
  `Glob` across every repo via absolute paths — that's what makes "one
  session over many repos" work.
- **Backwards compat is strict.** Without a marker, every code path is
  identical to pre-workspace gsd.

## Getting started

From the parent directory containing your repos:

```bash
cd ~/work
gsd
> /gsd repo init
```

`init` auto-discovers direct child directories that contain a `.git` and
writes a `.gsd-workspace.json` marker listing them. The first repo
discovered becomes the default active repo.

If `init` reports "No git repositories found", make sure each repo lives
as a direct child of the workspace root (not nested deeper) and that each
has a real `.git` directory or file.

## The marker file

`.gsd-workspace.json` is a simple JSON document at the workspace root:

```json
{
  "version": 1,
  "repos": [
    { "name": "frontend", "path": "frontend" },
    { "name": "backend", "path": "backend" }
  ],
  "default_repo": "frontend"
}
```

- `version` is currently `1`.
- `repos[].name` is the short name used in `/gsd repo use <name>`. Names
  must be unique within a workspace.
- `repos[].path` is the path to the repo. Relative paths are resolved
  against the workspace root; absolute paths are also accepted (useful
  for repos that live outside the workspace root).
- `default_repo` is optional. When set, it's the repo gsd selects when
  no per-workspace state file has been written yet.

You can hand-edit the marker, or use `/gsd repo add` and `/gsd repo
remove` to manage entries.

## Command reference

All workspace commands live under `/gsd repo`.

| Command | Purpose |
|---|---|
| `/gsd repo` (or `/gsd repo help`) | Print the subcommand cheat sheet. |
| `/gsd repo init` | Create a `.gsd-workspace.json` in cwd, auto-discovering sibling repos. |
| `/gsd repo list` | Show repos in the current workspace; mark the active one with `*`. |
| `/gsd repo use <name>` | Make `<name>` the active repo. Persists across sessions. |
| `/gsd repo add <path> [<name>]` | Register an existing repo with the workspace marker. |
| `/gsd repo remove <name>` | Drop a repo from the workspace marker. |

`use` clears gsd's per-project caches (DB handle, gsdRoot probe, paths,
state) so subsequent `/gsd` commands resolve under the new active repo
without restarting the session.

## Active repo persistence

The active repo is stored in `~/.gsd/workspaces/<id>/state.json`, where
`<id>` is the first 16 hex chars of `sha256(absolute workspace path)`.
This means:

- Two workspaces in different parent directories never collide.
- Renaming the workspace directory effectively starts fresh state — the
  hash changes. (This matches the behaviour of `mv ~/work ~/work2` for
  any path-keyed cache.)
- Multiple gsd processes opened in the same workspace share the active-
  repo selection. `/gsd repo use beta` in one process is visible to
  any gsd process that opens the workspace afterwards.

## Tool calls vs. /gsd commands

A useful mental separation when you're working in workspace mode:

- **Read / Grep / Glob / Edit / Write**: range across the entire
  workspace via absolute paths. The agent is free to inspect or change
  files in any repo.
- **Bash**: runs in cwd. For git operations, ensure cwd is the active
  repo's directory (the system prompt block reminds the agent of this).
- **`/gsd …` commands** (status, milestones, worktrees, auto, etc.):
  always target the **active repo**. They never touch a non-active repo
  in v1.
- **Worktrees**: created under the active repo's `.gsd/worktrees/`. If
  you switch active repo mid-session, existing worktrees stay tied to
  their original repo; new worktrees go to the new active repo.

## What's not in v1

- **Cross-repo milestones.** A milestone is per-repo. There is no v1 way
  to coordinate a single milestone with branches/PRs across multiple
  repos. The design does not preclude this — it's an explicit v2 scope
  decision.
- **`/gsd auto run` orchestrating multiple repos.** Auto-mode runs only
  against the active repo.
- **Workspace-level milestones / preferences.** Each repo keeps its own.

## FAQ

**Q. Do I need to put the marker in `.gitignore`?**
A. The workspace root usually isn't a git repo, so there's nothing to
ignore. If your workspace root happens to be inside a git repo for some
reason, you can ignore the marker if you don't want to commit it — but
committing it is also fine, it's small and stable.

**Q. Can I have nested workspaces?**
A. No — the marker walk stops at the first marker found above your cwd.
Don't place a `.gsd-workspace.json` inside another workspace.

**Q. What happens if I delete a repo registered in the marker?**
A. `/gsd repo list` and `/gsd repo use` will report the missing entry.
Run `/gsd repo remove <name>` to clean up the marker.

**Q. Can two gsd processes target different active repos in the same
workspace at once?**
A. v1 stores active selection per-workspace, not per-process — so the
last `/gsd repo use` wins. If you need two processes pinned to two
different repos simultaneously, run them in separate workspaces (or
without workspace mode).

**Q. Does workspace mode change how `~/.gsd/projects/` works?**
A. No. Each repo gets its own external state directory keyed by
`repoIdentity()` (a hash of remote-url + git-root). Workspace mode just
adds a tiny `~/.gsd/workspaces/<id>/state.json` next to it for the
active-repo selection.
