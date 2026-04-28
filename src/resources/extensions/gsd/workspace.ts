/**
 * Workspace mode — multi-repo workspace detection.
 *
 * A "workspace" is a parent directory containing multiple sibling git
 * repositories. Workspace mode is opt-in: a directory becomes a workspace
 * iff it contains a `.gsd-workspace.json` marker. In the absence of any
 * marker, gsd behaves identically to single-repo mode.
 *
 * This module owns:
 *   - the marker filename and JSON schema
 *   - upward walk to discover the workspace root from a starting path
 *   - validated loading of a marker file
 *   - direct-child repo discovery (used to auto-populate the marker)
 *
 * Cross-cutting state (active repo, per-workspace storage) lives in later
 * slices — this module is intentionally stateless and side-effect-free
 * apart from filesystem reads.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

// ─── Types & constants ─────────────────────────────────────────────────────────

/** Filename of the workspace marker placed at the workspace root. */
export const WORKSPACE_MARKER_FILENAME = ".gsd-workspace.json";

/** Currently supported workspace marker schema version. */
export const WORKSPACE_SCHEMA_VERSION = 1 as const;

/** A repo entry inside a workspace marker. `path` is relative to the workspace root. */
export interface WorkspaceRepo {
  /** Short name used in `/gsd repo use <name>`. Must be unique within a workspace. */
  name: string;
  /** Path to the repo, relative to the workspace root (no leading `./`). */
  path: string;
}

/** Validated, parsed workspace marker. */
export interface Workspace {
  version: typeof WORKSPACE_SCHEMA_VERSION;
  repos: WorkspaceRepo[];
  /** Optional name of the repo to treat as active when no per-workspace state exists yet. */
  default_repo?: string;
}

/** Reason a marker file was rejected. Returned alongside `null` from loadWorkspace via the *Result variant. */
export interface WorkspaceLoadError {
  reason: string;
}

// ─── Marker discovery (upward walk) ────────────────────────────────────────────

/**
 * Walk upward from `startPath` looking for a `.gsd-workspace.json` marker.
 * Returns the absolute directory containing the marker, or `null` if none is
 * found before reaching `$HOME` or the filesystem root.
 *
 * `$HOME` itself is **not** searched — placing a marker directly in the home
 * directory would turn every subdirectory into a workspace, which is almost
 * never what the user wants.
 *
 * Symlinks are followed by the OS for directory traversal but `realpath`
 * resolution is not applied to avoid surprising the user when they
 * intentionally arrange a workspace under a symlinked path.
 */
export function findWorkspaceRoot(startPath: string): string | null {
  let current = isAbsolute(startPath) ? startPath : resolve(startPath);
  const home = homedir();

  // Tight loop bound — even ridiculous trees won't exceed this on real hardware.
  for (let i = 0; i < 256; i++) {
    if (current === home) return null;

    if (existsSync(join(current, WORKSPACE_MARKER_FILENAME))) {
      return current;
    }

    const parent = dirname(current);
    if (parent === current) return null; // reached fs root
    current = parent;
  }

  return null;
}

// ─── Marker loading & validation ───────────────────────────────────────────────

/**
 * Read and validate the workspace marker at `rootPath`. Returns the parsed
 * `Workspace` on success, or `null` if the marker is missing, unreadable,
 * malformed, or schema-incompatible.
 *
 * For diagnostic context, prefer `loadWorkspaceWithError` which surfaces
 * the rejection reason.
 */
export function loadWorkspace(rootPath: string): Workspace | null {
  const result = loadWorkspaceWithError(rootPath);
  return result.workspace;
}

/**
 * Diagnostic variant of `loadWorkspace`. Returns either a validated workspace
 * or an error object describing why the marker was rejected. Useful for the
 * init wizard and doctor commands which want to explain configuration issues.
 */
export function loadWorkspaceWithError(rootPath: string): { workspace: Workspace | null; error?: WorkspaceLoadError } {
  const markerPath = join(rootPath, WORKSPACE_MARKER_FILENAME);
  let raw: string;
  try {
    raw = readFileSync(markerPath, "utf-8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return { workspace: null, error: { reason: `No ${WORKSPACE_MARKER_FILENAME} at ${rootPath}` } };
    }
    return { workspace: null, error: { reason: `Failed to read marker: ${(err as Error).message}` } };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { workspace: null, error: { reason: `Marker is not valid JSON: ${(err as Error).message}` } };
  }

  return validateWorkspace(parsed);
}

/**
 * Validate a parsed JSON value against the workspace schema. Exposed for
 * tests and callers that have already obtained the JSON via another route
 * (e.g. /gsd repo init when previewing a draft).
 */
export function validateWorkspace(value: unknown): { workspace: Workspace | null; error?: WorkspaceLoadError } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { workspace: null, error: { reason: "Marker must be a JSON object." } };
  }
  const obj = value as Record<string, unknown>;

  if (obj["version"] !== WORKSPACE_SCHEMA_VERSION) {
    return {
      workspace: null,
      error: { reason: `Unsupported version "${String(obj["version"])}" (expected ${WORKSPACE_SCHEMA_VERSION}).` },
    };
  }

  if (!Array.isArray(obj["repos"])) {
    return { workspace: null, error: { reason: "Field `repos` must be an array." } };
  }

  const repos: WorkspaceRepo[] = [];
  const seenNames = new Set<string>();
  for (let i = 0; i < obj["repos"].length; i++) {
    const entry = obj["repos"][i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return { workspace: null, error: { reason: `repos[${i}] must be an object.` } };
    }
    const name = (entry as Record<string, unknown>)["name"];
    const path = (entry as Record<string, unknown>)["path"];
    if (typeof name !== "string" || name.length === 0) {
      return { workspace: null, error: { reason: `repos[${i}].name must be a non-empty string.` } };
    }
    if (typeof path !== "string" || path.length === 0) {
      return { workspace: null, error: { reason: `repos[${i}].path must be a non-empty string.` } };
    }
    if (seenNames.has(name)) {
      return { workspace: null, error: { reason: `Duplicate repo name "${name}".` } };
    }
    seenNames.add(name);
    repos.push({ name, path });
  }

  let default_repo: string | undefined;
  if (obj["default_repo"] !== undefined) {
    if (typeof obj["default_repo"] !== "string") {
      return { workspace: null, error: { reason: "Field `default_repo` must be a string." } };
    }
    if (!seenNames.has(obj["default_repo"])) {
      return {
        workspace: null,
        error: { reason: `default_repo "${obj["default_repo"]}" does not match any entry in repos.` },
      };
    }
    default_repo = obj["default_repo"];
  }

  const workspace: Workspace = default_repo !== undefined
    ? { version: WORKSPACE_SCHEMA_VERSION, repos, default_repo }
    : { version: WORKSPACE_SCHEMA_VERSION, repos };
  return { workspace };
}

// ─── Repo discovery (used to auto-populate the marker) ─────────────────────────

/**
 * Scan direct children of `rootPath` for git repositories. Returns one
 * `WorkspaceRepo` per child directory that contains a `.git` entry (file
 * or directory — file form is used by git worktrees and submodules).
 *
 * The result is sorted by name for deterministic output. Used by
 * `/gsd repo init` to draft a default marker; users can then trim or
 * rename entries before committing.
 */
export function discoverRepos(rootPath: string): WorkspaceRepo[] {
  let entries: string[];
  try {
    entries = readdirSync(rootPath);
  } catch {
    return [];
  }

  const repos: WorkspaceRepo[] = [];
  for (const entry of entries) {
    if (entry.startsWith(".")) continue; // skip dotfiles, including `.gsd-workspace.json`
    const childPath = join(rootPath, entry);
    let isDir = false;
    try {
      isDir = statSync(childPath).isDirectory();
    } catch {
      continue;
    }
    if (!isDir) continue;
    if (!existsSync(join(childPath, ".git"))) continue;
    repos.push({ name: entry, path: entry });
  }

  repos.sort((a, b) => a.name.localeCompare(b.name));
  return repos;
}
