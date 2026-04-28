/**
 * Per-workspace state — tracks which repo is currently "active" within a
 * workspace. Persisted at `~/.gsd/workspaces/<workspace-id>/state.json`,
 * where `workspace-id` is the sha256 of the absolute workspace root path.
 *
 * Workspaces (unlike projects) don't have remote URLs to identify them by,
 * so the absolute path is the natural stable key. Two workspaces in
 * different parent directories get different state files; renaming a
 * workspace directory effectively starts fresh state, which is the
 * expected behaviour for `mv ~/work ~/work2` style moves.
 *
 * Single-repo users never touch this directory tree.
 */

import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import { atomicWriteSync } from "./atomic-write.js";
import { loadWorkspace } from "./workspace.js";

/** State persisted to disk for a single workspace. */
export interface WorkspaceState {
  /** Name (from the marker's repos[].name) of the currently active repo. */
  active_repo?: string;
  /** ISO timestamp of the last write — diagnostic only, not used for logic. */
  last_used?: string;
}

// ─── Path layout ───────────────────────────────────────────────────────────────

function gsdHome(): string {
  return process.env["GSD_HOME"] || join(homedir(), ".gsd");
}

/**
 * Stable identifier for a workspace, derived from its absolute root path.
 * Used as the directory name under `~/.gsd/workspaces/`.
 */
export function workspaceId(rootPath: string): string {
  return createHash("sha256").update(rootPath).digest("hex").slice(0, 16);
}

/** Absolute directory path where this workspace's state lives. */
export function workspaceStateDir(rootPath: string): string {
  return join(gsdHome(), "workspaces", workspaceId(rootPath));
}

/** Absolute path to the state.json file for this workspace. */
export function workspaceStatePath(rootPath: string): string {
  return join(workspaceStateDir(rootPath), "state.json");
}

// ─── Read ──────────────────────────────────────────────────────────────────────

/**
 * Load workspace state from disk. Returns `null` if the state file is
 * missing or malformed — callers should treat both as "no preference yet"
 * and fall back to the workspace marker's `default_repo`.
 */
export function loadState(rootPath: string): WorkspaceState | null {
  const path = workspaceStatePath(rootPath);
  if (!existsSync(path)) return null;

  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;

  const state: WorkspaceState = {};
  if (typeof obj["active_repo"] === "string" && obj["active_repo"].length > 0) {
    state.active_repo = obj["active_repo"];
  }
  if (typeof obj["last_used"] === "string") {
    state.last_used = obj["last_used"];
  }
  return state;
}

/** Convenience: read the active repo name, or `null` if none is set. */
export function getActiveRepo(rootPath: string): string | null {
  return loadState(rootPath)?.active_repo ?? null;
}

// ─── Write ─────────────────────────────────────────────────────────────────────

/** Persist workspace state atomically. Creates parent directories as needed. */
export function saveState(rootPath: string, state: WorkspaceState): void {
  const payload: WorkspaceState = {
    ...state,
    last_used: new Date().toISOString(),
  };
  atomicWriteSync(workspaceStatePath(rootPath), JSON.stringify(payload, null, 2));
}

/**
 * Set the active repo name. Loads existing state first to preserve any
 * additional fields a future revision might add to state.json.
 */
export function setActiveRepo(rootPath: string, name: string): void {
  const existing = loadState(rootPath) ?? {};
  saveState(rootPath, { ...existing, active_repo: name });
}

// ─── Active repo resolution ────────────────────────────────────────────────────

/**
 * Resolve the absolute filesystem path of the currently-active repo for a
 * workspace, applying the lookup chain:
 *
 *   1. `state.json`'s `active_repo`, if it names a repo present in the marker
 *   2. the marker's `default_repo`, if set
 *   3. `null` — caller should surface a "no active repo" error
 *
 * Names that don't appear in the marker's `repos[]` are ignored (treated as
 * stale state); this keeps the resolver robust against repos being removed
 * from the marker without first updating state.json.
 *
 * Returns absolute paths even when the marker stores them relative to the
 * workspace root.
 */
export function resolveActiveRepoPath(workspaceRoot: string): string | null {
  const ws = loadWorkspace(workspaceRoot);
  if (!ws) return null;

  const candidates: string[] = [];
  const stateName = getActiveRepo(workspaceRoot);
  if (stateName) candidates.push(stateName);
  if (ws.default_repo) candidates.push(ws.default_repo);

  for (const name of candidates) {
    const repo = ws.repos.find((r) => r.name === name);
    if (!repo) continue;
    return isAbsolute(repo.path) ? repo.path : join(workspaceRoot, repo.path);
  }

  return null;
}
