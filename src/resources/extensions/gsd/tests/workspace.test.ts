/**
 * Tests for workspace.ts — marker discovery, validation, and repo scanning.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join } from "node:path";

import {
  WORKSPACE_MARKER_FILENAME,
  WORKSPACE_SCHEMA_VERSION,
  discoverRepos,
  findWorkspaceRoot,
  loadWorkspace,
  loadWorkspaceWithError,
  validateWorkspace,
} from "../workspace.ts";

function makeTmp(prefix: string): { dir: string; cleanup: () => void } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  return {
    dir,
    cleanup: () => {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    },
  };
}

function writeMarker(dir: string, body: unknown): void {
  writeFileSync(join(dir, WORKSPACE_MARKER_FILENAME), JSON.stringify(body), "utf-8");
}

// ─── findWorkspaceRoot ─────────────────────────────────────────────────────────

test("findWorkspaceRoot returns the workspace root when called from the root itself", () => {
  const { dir, cleanup } = makeTmp("gsd-ws-root-");
  try {
    writeMarker(dir, { version: 1, repos: [] });
    assert.strictEqual(findWorkspaceRoot(dir), dir);
  } finally {
    cleanup();
  }
});

test("findWorkspaceRoot walks upward from a nested subdirectory", () => {
  const { dir, cleanup } = makeTmp("gsd-ws-walk-");
  try {
    writeMarker(dir, { version: 1, repos: [{ name: "a", path: "a" }] });
    const nested = join(dir, "deeply", "nested", "path");
    mkdirSync(nested, { recursive: true });
    assert.strictEqual(findWorkspaceRoot(nested), dir);
  } finally {
    cleanup();
  }
});

test("findWorkspaceRoot returns null when no marker exists in any ancestor", () => {
  const { dir, cleanup } = makeTmp("gsd-ws-none-");
  try {
    const nested = join(dir, "child");
    mkdirSync(nested);
    // No marker anywhere — walk should bottom out at fs root or $HOME and return null.
    assert.strictEqual(findWorkspaceRoot(nested), null);
  } finally {
    cleanup();
  }
});

test("findWorkspaceRoot does NOT search $HOME itself", () => {
  // We can't safely write a marker into the real $HOME, so instead verify the
  // boundary behavior: starting from $HOME directly returns null even if a
  // descendant might have a marker (we don't read descendants from $HOME).
  // The important guarantee is that starting at $HOME does not match a marker
  // even if one happens to exist there.
  assert.strictEqual(findWorkspaceRoot(homedir()), null);
});

// ─── validateWorkspace ─────────────────────────────────────────────────────────

test("validateWorkspace accepts a minimal valid marker", () => {
  const { workspace, error } = validateWorkspace({ version: 1, repos: [] });
  assert.strictEqual(error, undefined);
  assert.deepStrictEqual(workspace, { version: 1, repos: [] });
});

test("validateWorkspace accepts a marker with repos and default_repo", () => {
  const { workspace, error } = validateWorkspace({
    version: 1,
    repos: [{ name: "alpha", path: "alpha" }, { name: "beta", path: "beta" }],
    default_repo: "alpha",
  });
  assert.strictEqual(error, undefined);
  assert.strictEqual(workspace?.default_repo, "alpha");
  assert.strictEqual(workspace?.repos.length, 2);
});

test("validateWorkspace rejects unsupported version", () => {
  const { workspace, error } = validateWorkspace({ version: 2, repos: [] });
  assert.strictEqual(workspace, null);
  assert.match(error?.reason ?? "", /Unsupported version/);
});

test("validateWorkspace rejects missing version", () => {
  const { workspace, error } = validateWorkspace({ repos: [] });
  assert.strictEqual(workspace, null);
  assert.match(error?.reason ?? "", /Unsupported version/);
});

test("validateWorkspace rejects non-object root", () => {
  const cases: unknown[] = [null, "string", 42, [{ version: 1 }]];
  for (const c of cases) {
    const { workspace } = validateWorkspace(c);
    assert.strictEqual(workspace, null, `should reject ${JSON.stringify(c)}`);
  }
});

test("validateWorkspace rejects missing or non-array repos", () => {
  const { workspace, error } = validateWorkspace({ version: 1 });
  assert.strictEqual(workspace, null);
  assert.match(error?.reason ?? "", /repos/);
});

test("validateWorkspace rejects repo entries with empty name or path", () => {
  const r1 = validateWorkspace({ version: 1, repos: [{ name: "", path: "x" }] });
  assert.strictEqual(r1.workspace, null);
  const r2 = validateWorkspace({ version: 1, repos: [{ name: "x", path: "" }] });
  assert.strictEqual(r2.workspace, null);
});

test("validateWorkspace rejects duplicate repo names", () => {
  const { workspace, error } = validateWorkspace({
    version: 1,
    repos: [{ name: "x", path: "a" }, { name: "x", path: "b" }],
  });
  assert.strictEqual(workspace, null);
  assert.match(error?.reason ?? "", /Duplicate/);
});

test("validateWorkspace rejects default_repo that does not match any entry", () => {
  const { workspace, error } = validateWorkspace({
    version: 1,
    repos: [{ name: "a", path: "a" }],
    default_repo: "missing",
  });
  assert.strictEqual(workspace, null);
  assert.match(error?.reason ?? "", /default_repo/);
});

// ─── loadWorkspace / loadWorkspaceWithError ────────────────────────────────────

test("loadWorkspace returns null and an error for missing markers", () => {
  const { dir, cleanup } = makeTmp("gsd-ws-missing-");
  try {
    assert.strictEqual(loadWorkspace(dir), null);
    const { workspace, error } = loadWorkspaceWithError(dir);
    assert.strictEqual(workspace, null);
    assert.match(error?.reason ?? "", /No \.gsd-workspace\.json/);
  } finally {
    cleanup();
  }
});

test("loadWorkspace returns null and an error for malformed JSON", () => {
  const { dir, cleanup } = makeTmp("gsd-ws-malformed-");
  try {
    writeFileSync(join(dir, WORKSPACE_MARKER_FILENAME), "{ not valid", "utf-8");
    const { workspace, error } = loadWorkspaceWithError(dir);
    assert.strictEqual(workspace, null);
    assert.match(error?.reason ?? "", /not valid JSON/);
  } finally {
    cleanup();
  }
});

test("loadWorkspace returns parsed workspace for a valid marker", () => {
  const { dir, cleanup } = makeTmp("gsd-ws-valid-");
  try {
    writeMarker(dir, {
      version: 1,
      repos: [{ name: "alpha", path: "alpha" }, { name: "beta", path: "beta" }],
      default_repo: "alpha",
    });
    const ws = loadWorkspace(dir);
    assert.strictEqual(ws?.version, WORKSPACE_SCHEMA_VERSION);
    assert.strictEqual(ws?.repos.length, 2);
    assert.strictEqual(ws?.default_repo, "alpha");
  } finally {
    cleanup();
  }
});

// ─── discoverRepos ─────────────────────────────────────────────────────────────

test("discoverRepos finds direct children with .git directories", () => {
  const { dir, cleanup } = makeTmp("gsd-ws-discover-");
  try {
    for (const name of ["alpha", "beta", "gamma"]) {
      mkdirSync(join(dir, name, ".git"), { recursive: true });
    }
    // Plain directory (no .git) — should be skipped.
    mkdirSync(join(dir, "not-a-repo"));
    // File (not a directory) — should be skipped.
    writeFileSync(join(dir, "README.md"), "hi", "utf-8");
    // Hidden dir — should be skipped.
    mkdirSync(join(dir, ".hidden", ".git"), { recursive: true });

    const repos = discoverRepos(dir);
    assert.deepStrictEqual(
      repos.map((r) => r.name),
      ["alpha", "beta", "gamma"],
    );
    for (const r of repos) {
      assert.strictEqual(r.path, r.name, "path should be the directory name (relative to workspace root)");
    }
  } finally {
    cleanup();
  }
});

test("discoverRepos accepts repos where .git is a file (worktree/submodule form)", () => {
  const { dir, cleanup } = makeTmp("gsd-ws-discover-file-");
  try {
    mkdirSync(join(dir, "linked-worktree"));
    writeFileSync(join(dir, "linked-worktree", ".git"), "gitdir: /elsewhere\n", "utf-8");
    const repos = discoverRepos(dir);
    assert.deepStrictEqual(repos.map((r) => r.name), ["linked-worktree"]);
  } finally {
    cleanup();
  }
});

test("discoverRepos returns [] when the directory is missing or unreadable", () => {
  assert.deepStrictEqual(discoverRepos(join(tmpdir(), "definitely-does-not-exist-" + Date.now())), []);
});
