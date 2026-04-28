/**
 * /gsd repo — workspace mode commands.
 *
 * Manages the `.gsd-workspace.json` marker and the active-repo selection
 * for a workspace. All subcommands operate on the workspace discovered by
 * walking up from `ctx.cwd`; if no workspace is found, most subcommands
 * fail with a friendly message except `init`, which creates one in cwd.
 */

import { existsSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

import type { ExtensionAPI, ExtensionCommandContext } from "@gsd/pi-coding-agent";

import { atomicWriteSync } from "../../atomic-write.js";
import { closeDatabase } from "../../gsd-db.js";
import { _clearGsdRootCache, clearPathCache } from "../../paths.js";
import { invalidateStateCache } from "../../state.js";
import {
  WORKSPACE_MARKER_FILENAME,
  WORKSPACE_SCHEMA_VERSION,
  type Workspace,
  type WorkspaceRepo,
  discoverRepos,
  findWorkspaceRoot,
  loadWorkspace,
  loadWorkspaceWithError,
} from "../../workspace.js";
import { getActiveRepo, setActiveRepo } from "../../workspace-state.js";

function emitRepoMessage(pi: ExtensionAPI, content: string): void {
  pi.sendMessage({ customType: "gsd-repo", content, display: true });
}

function help(): string {
  return [
    "/gsd repo — multi-repo workspace commands",
    "",
    "Subcommands:",
    "  list                    show repos in the workspace, mark the active one",
    "  use <name>              switch the active repo (persists across sessions)",
    "  add <path> [<name>]     add an existing repo to the workspace marker",
    "  remove <name>           remove a repo from the workspace marker",
    "  init                    create a .gsd-workspace.json in the current directory,",
    "                          auto-discovering sibling git repos",
  ].join("\n");
}

function writeMarker(rootPath: string, ws: Workspace): void {
  atomicWriteSync(join(rootPath, WORKSPACE_MARKER_FILENAME), JSON.stringify(ws, null, 2) + "\n");
}

/**
 * Reset all per-project caches that key off the *previous* active repo.
 * Called when /gsd repo use changes the active repo so subsequent handlers
 * re-resolve under the new project without needing a session restart.
 */
function invalidateAfterRepoSwitch(): void {
  // Each of these is best-effort; failures shouldn't block the switch.
  try { closeDatabase(); } catch { /* db may already be closed */ }
  try { _clearGsdRootCache(); } catch { /* no-op */ }
  try { clearPathCache(); } catch { /* no-op */ }
  try { invalidateStateCache(); } catch { /* no-op */ }
}

export async function handleRepoCommand(
  trimmed: string,
  ctx: ExtensionCommandContext,
  pi: ExtensionAPI,
): Promise<boolean> {
  if (!trimmed.startsWith("repo")) return false;

  const repoArgs = trimmed.slice("repo".length).trim();
  if (repoArgs === "" || repoArgs === "help") {
    emitRepoMessage(pi, help());
    return true;
  }

  const [subcommand = "", ...restParts] = repoArgs.split(/\s+/);
  const rest = restParts.join(" ");

  // ── init ────────────────────────────────────────────────────────────────
  if (subcommand === "init") {
    const rootPath = ctx.cwd;
    const markerPath = join(rootPath, WORKSPACE_MARKER_FILENAME);
    if (existsSync(markerPath)) {
      emitRepoMessage(pi, `A workspace marker already exists at ${markerPath}.`);
      return true;
    }
    const repos = discoverRepos(rootPath);
    if (repos.length === 0) {
      emitRepoMessage(
        pi,
        `No git repositories found as direct children of ${rootPath}. ` +
          `Place gsd projects (each with a .git directory) here, then re-run /gsd repo init.`,
      );
      return true;
    }
    const ws: Workspace = {
      version: WORKSPACE_SCHEMA_VERSION,
      repos,
      default_repo: repos[0]!.name,
    };
    writeMarker(rootPath, ws);
    const lines = [
      `Created ${markerPath} with ${repos.length} repo${repos.length === 1 ? "" : "s"}:`,
      ...repos.map((r) => `  - ${r.name} → ${r.path}`),
      "",
      `Default active repo: ${ws.default_repo}`,
      `Switch with /gsd repo use <name>.`,
    ];
    emitRepoMessage(pi, lines.join("\n"));
    return true;
  }

  // For everything except init we need a workspace marker to be in scope.
  const workspaceRoot = findWorkspaceRoot(ctx.cwd);
  if (!workspaceRoot) {
    emitRepoMessage(
      pi,
      `Not inside a workspace (no ${WORKSPACE_MARKER_FILENAME} found in any ancestor). ` +
        `Run /gsd repo init from a directory containing your repos to create one.`,
    );
    return true;
  }

  const { workspace, error } = loadWorkspaceWithError(workspaceRoot);
  if (!workspace) {
    emitRepoMessage(pi, `Workspace marker at ${workspaceRoot} is invalid: ${error?.reason ?? "unknown reason"}.`);
    return true;
  }

  // ── list ────────────────────────────────────────────────────────────────
  if (subcommand === "list") {
    const activeName = getActiveRepo(workspaceRoot) ?? workspace.default_repo ?? null;
    const lines = [`Workspace: ${workspaceRoot}`, ""];
    if (workspace.repos.length === 0) {
      lines.push("(no repos yet — use /gsd repo add <path> to register one)");
    } else {
      for (const repo of workspace.repos) {
        // Use bracketed markers instead of "* " — the TUI renders messages
        // through markdown, and a leading "* " becomes a bullet, swallowing
        // the active-vs-inactive distinction.
        const marker = repo.name === activeName ? "[*] " : "[ ] ";
        lines.push(`${marker}${repo.name}  →  ${repo.path}`);
      }
    }
    if (activeName && !workspace.repos.some((r) => r.name === activeName)) {
      lines.push("", `WARNING: active_repo "${activeName}" no longer matches any entry. Pick another with /gsd repo use <name>.`);
    }
    emitRepoMessage(pi, lines.join("\n"));
    return true;
  }

  // ── use <name> ──────────────────────────────────────────────────────────
  if (subcommand === "use") {
    const name = rest.trim();
    if (!name) {
      emitRepoMessage(pi, "Usage: /gsd repo use <name>");
      return true;
    }
    const repo = workspace.repos.find((r) => r.name === name);
    if (!repo) {
      const known = workspace.repos.map((r) => r.name).join(", ") || "(none)";
      emitRepoMessage(pi, `Unknown repo "${name}". Known: ${known}.`);
      return true;
    }
    setActiveRepo(workspaceRoot, name);
    invalidateAfterRepoSwitch();
    const absPath = isAbsolute(repo.path) ? repo.path : join(workspaceRoot, repo.path);
    emitRepoMessage(pi, `Active repo is now "${name}" (${absPath}). Subsequent /gsd commands target this repo.`);
    return true;
  }

  // ── add <path> [<name>] ─────────────────────────────────────────────────
  if (subcommand === "add") {
    const parts = rest.trim().split(/\s+/);
    const rawPath = parts[0];
    const explicitName = parts[1];
    if (!rawPath) {
      emitRepoMessage(pi, "Usage: /gsd repo add <path> [<name>]");
      return true;
    }
    const absPath = isAbsolute(rawPath) ? rawPath : resolve(ctx.cwd, rawPath);
    if (!existsSync(absPath)) {
      emitRepoMessage(pi, `Path does not exist: ${absPath}`);
      return true;
    }
    if (!existsSync(join(absPath, ".git"))) {
      emitRepoMessage(pi, `${absPath} is not a git repository (no .git entry).`);
      return true;
    }
    // Store relative when the path is inside the workspace; otherwise absolute.
    const rel = relative(workspaceRoot, absPath);
    const storedPath = rel.startsWith("..") || isAbsolute(rel) ? absPath : rel;
    const inferredName = explicitName ?? (rel.startsWith("..") ? absPath.split(/[\\/]/).filter(Boolean).pop()! : rel.split(/[\\/]/)[0]!);

    if (workspace.repos.some((r) => r.name === inferredName)) {
      emitRepoMessage(pi, `A repo named "${inferredName}" already exists in this workspace.`);
      return true;
    }
    const next: WorkspaceRepo[] = [...workspace.repos, { name: inferredName, path: storedPath }];
    const updated: Workspace = workspace.default_repo
      ? { version: WORKSPACE_SCHEMA_VERSION, repos: next, default_repo: workspace.default_repo }
      : { version: WORKSPACE_SCHEMA_VERSION, repos: next };
    writeMarker(workspaceRoot, updated);
    emitRepoMessage(pi, `Added "${inferredName}" → ${storedPath}.`);
    return true;
  }

  // ── remove <name> ───────────────────────────────────────────────────────
  if (subcommand === "remove") {
    const name = rest.trim();
    if (!name) {
      emitRepoMessage(pi, "Usage: /gsd repo remove <name>");
      return true;
    }
    if (!workspace.repos.some((r) => r.name === name)) {
      emitRepoMessage(pi, `No repo named "${name}" in this workspace.`);
      return true;
    }
    const next = workspace.repos.filter((r) => r.name !== name);
    const updated: Workspace = workspace.default_repo && workspace.default_repo !== name
      ? { version: WORKSPACE_SCHEMA_VERSION, repos: next, default_repo: workspace.default_repo }
      : { version: WORKSPACE_SCHEMA_VERSION, repos: next };
    writeMarker(workspaceRoot, updated);
    emitRepoMessage(pi, `Removed "${name}" from workspace.`);
    return true;
  }

  emitRepoMessage(pi, `Unknown repo subcommand "${subcommand}". ${help()}`);
  return true;
}
