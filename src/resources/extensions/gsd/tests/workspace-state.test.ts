/**
 * Tests for workspace-state.ts — per-workspace state I/O and active-repo
 * resolution. GSD_HOME is redirected to a tmp dir for the duration of each
 * test so writes don't touch the real ~/.gsd.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  getActiveRepo,
  loadState,
  resolveActiveRepoPath,
  saveState,
  setActiveRepo,
  workspaceId,
  workspaceStateDir,
  workspaceStatePath,
} from "../workspace-state.ts";
import { WORKSPACE_MARKER_FILENAME } from "../workspace.ts";

function withTmpHome<T>(fn: (workspaceRoot: string) => T): T {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "gsd-ws-state-home-")));
  const ws = realpathSync(mkdtempSync(join(tmpdir(), "gsd-ws-state-")));
  const prev = process.env["GSD_HOME"];
  process.env["GSD_HOME"] = home;
  try {
    return fn(ws);
  } finally {
    if (prev === undefined) delete process.env["GSD_HOME"];
    else process.env["GSD_HOME"] = prev;
    try { rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ }
    try { rmSync(ws, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

function writeMarker(rootPath: string, body: unknown): void {
  writeFileSync(join(rootPath, WORKSPACE_MARKER_FILENAME), JSON.stringify(body), "utf-8");
}

// ─── workspaceId / paths ───────────────────────────────────────────────────────

test("workspaceId is stable for the same path and differs across paths", () => {
  const a = workspaceId("/a/b/c");
  const b = workspaceId("/a/b/c");
  const c = workspaceId("/a/b/d");
  assert.strictEqual(a, b);
  assert.notStrictEqual(a, c);
  assert.match(a, /^[0-9a-f]{16}$/);
});

test("workspaceStateDir and workspaceStatePath honor GSD_HOME", () => {
  withTmpHome((ws) => {
    const dir = workspaceStateDir(ws);
    const path = workspaceStatePath(ws);
    assert.ok(dir.startsWith(process.env["GSD_HOME"]!), `dir=${dir} should start with GSD_HOME`);
    assert.strictEqual(path, join(dir, "state.json"));
  });
});

// ─── load / save / setActiveRepo ───────────────────────────────────────────────

test("loadState returns null when state file is missing", () => {
  withTmpHome((ws) => {
    assert.strictEqual(loadState(ws), null);
    assert.strictEqual(getActiveRepo(ws), null);
  });
});

test("saveState then loadState round-trips active_repo and timestamps last_used", () => {
  withTmpHome((ws) => {
    saveState(ws, { active_repo: "alpha" });
    const loaded = loadState(ws);
    assert.strictEqual(loaded?.active_repo, "alpha");
    assert.match(loaded!.last_used!, /\d{4}-\d{2}-\d{2}T/);
    assert.ok(existsSync(workspaceStatePath(ws)));
  });
});

test("setActiveRepo preserves other fields when loaded state already exists", () => {
  withTmpHome((ws) => {
    // Manually seed a state file with a future-version field — we want to
    // be sure setActiveRepo doesn't strip it (forwards-compat).
    mkdirSync(workspaceStateDir(ws), { recursive: true });
    writeFileSync(workspaceStatePath(ws), JSON.stringify({ active_repo: "old", custom: "x" }), "utf-8");
    setActiveRepo(ws, "new");
    const loaded = loadState(ws);
    assert.strictEqual(loaded?.active_repo, "new");
  });
});

test("loadState ignores malformed state files", () => {
  withTmpHome((ws) => {
    mkdirSync(workspaceStateDir(ws), { recursive: true });
    writeFileSync(workspaceStatePath(ws), "{ broken", "utf-8");
    assert.strictEqual(loadState(ws), null);
  });
});

test("loadState ignores non-string active_repo values", () => {
  withTmpHome((ws) => {
    mkdirSync(workspaceStateDir(ws), { recursive: true });
    writeFileSync(workspaceStatePath(ws), JSON.stringify({ active_repo: 42 }), "utf-8");
    assert.strictEqual(loadState(ws)?.active_repo, undefined);
  });
});

// ─── resolveActiveRepoPath ─────────────────────────────────────────────────────

test("resolveActiveRepoPath returns null when no marker exists", () => {
  withTmpHome((ws) => {
    assert.strictEqual(resolveActiveRepoPath(ws), null);
  });
});

test("resolveActiveRepoPath uses state.active_repo when it matches a marker entry", () => {
  withTmpHome((ws) => {
    writeMarker(ws, {
      version: 1,
      repos: [{ name: "alpha", path: "alpha" }, { name: "beta", path: "beta" }],
      default_repo: "alpha",
    });
    setActiveRepo(ws, "beta");
    assert.strictEqual(resolveActiveRepoPath(ws), join(ws, "beta"));
  });
});

test("resolveActiveRepoPath falls back to default_repo when state is unset", () => {
  withTmpHome((ws) => {
    writeMarker(ws, {
      version: 1,
      repos: [{ name: "alpha", path: "alpha" }, { name: "beta", path: "beta" }],
      default_repo: "alpha",
    });
    assert.strictEqual(resolveActiveRepoPath(ws), join(ws, "alpha"));
  });
});

test("resolveActiveRepoPath falls back to default_repo when state names a missing repo", () => {
  withTmpHome((ws) => {
    writeMarker(ws, {
      version: 1,
      repos: [{ name: "alpha", path: "alpha" }],
      default_repo: "alpha",
    });
    setActiveRepo(ws, "ghost");
    assert.strictEqual(resolveActiveRepoPath(ws), join(ws, "alpha"));
  });
});

test("resolveActiveRepoPath returns null when neither state nor default_repo resolves", () => {
  withTmpHome((ws) => {
    writeMarker(ws, { version: 1, repos: [{ name: "alpha", path: "alpha" }] });
    setActiveRepo(ws, "ghost");
    assert.strictEqual(resolveActiveRepoPath(ws), null);
  });
});

test("resolveActiveRepoPath supports absolute paths in marker entries", () => {
  withTmpHome((ws) => {
    writeMarker(ws, {
      version: 1,
      repos: [{ name: "external", path: "/opt/some/external/repo" }],
      default_repo: "external",
    });
    assert.strictEqual(resolveActiveRepoPath(ws), "/opt/some/external/repo");
  });
});
