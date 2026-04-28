/**
 * Tests for buildWorkspaceContextBlock — the system-prompt augmentation
 * that informs the model about workspace mode and the active repo.
 *
 * The block is empty for single-repo users (no marker) and populated
 * when a `.gsd-workspace.json` is found above cwd. GSD_HOME is
 * redirected to a tmp dir so the per-workspace state file (which holds
 * the active-repo selection) is isolated from the real `~/.gsd`.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildWorkspaceContextBlock } from "../bootstrap/system-context.ts";
import { WORKSPACE_MARKER_FILENAME } from "../workspace.ts";
import { setActiveRepo } from "../workspace-state.ts";

function withTmpHome<T>(fn: (workspaceRoot: string, repos: string[]) => T): T {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "gsd-ws-block-home-")));
  const ws = realpathSync(mkdtempSync(join(tmpdir(), "gsd-ws-block-")));
  // Two child repos so the block has something to enumerate.
  const repos = ["alpha", "beta"];
  for (const r of repos) mkdirSync(join(ws, r, ".git"), { recursive: true });
  const prev = process.env["GSD_HOME"];
  process.env["GSD_HOME"] = home;
  try {
    return fn(ws, repos);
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

test("buildWorkspaceContextBlock returns empty string when no marker is in scope", () => {
  withTmpHome((ws) => {
    // No marker written — workspace mode is off.
    assert.strictEqual(buildWorkspaceContextBlock(ws), "");
  });
});

test("buildWorkspaceContextBlock surfaces workspace root and active repo from default_repo", () => {
  withTmpHome((ws) => {
    writeMarker(ws, {
      version: 1,
      repos: [{ name: "alpha", path: "alpha" }, { name: "beta", path: "beta" }],
      default_repo: "alpha",
    });
    const block = buildWorkspaceContextBlock(ws);
    assert.match(block, /\[WORKSPACE CONTEXT/);
    assert.match(block, new RegExp(`Workspace root: ${ws.replace(/\\/g, "/")}`));
    assert.match(block, /Active repo: alpha/);
    // Active repo gets the asterisk prefix; beta does not.
    assert.match(block, /\* alpha → alpha/);
    assert.match(block, /  beta → beta/);
  });
});

test("buildWorkspaceContextBlock prefers state.active_repo over default_repo", () => {
  withTmpHome((ws) => {
    writeMarker(ws, {
      version: 1,
      repos: [{ name: "alpha", path: "alpha" }, { name: "beta", path: "beta" }],
      default_repo: "alpha",
    });
    setActiveRepo(ws, "beta");
    const block = buildWorkspaceContextBlock(ws);
    assert.match(block, /Active repo: beta/);
    assert.match(block, /\* beta → beta/);
    // alpha is unmarked.
    assert.match(block, /  alpha → alpha/);
  });
});

test("buildWorkspaceContextBlock walks up from a subdirectory to find the marker", () => {
  withTmpHome((ws) => {
    writeMarker(ws, {
      version: 1,
      repos: [{ name: "alpha", path: "alpha" }],
      default_repo: "alpha",
    });
    // Pretend the user's cwd is several levels deep inside the active repo.
    const deep = join(ws, "alpha", "src", "nested");
    mkdirSync(deep, { recursive: true });
    const block = buildWorkspaceContextBlock(deep);
    assert.match(block, /\[WORKSPACE CONTEXT/);
    assert.match(block, /Active repo: alpha/);
  });
});

test("buildWorkspaceContextBlock reports no active repo when state and default_repo are unset", () => {
  withTmpHome((ws) => {
    writeMarker(ws, {
      version: 1,
      repos: [{ name: "alpha", path: "alpha" }],
    });
    const block = buildWorkspaceContextBlock(ws);
    assert.match(block, /Active repo: \(none/);
    // No asterisk on alpha because nothing is active.
    assert.match(block, /  alpha → alpha/);
  });
});

test("buildWorkspaceContextBlock includes guidance about /gsd command scope", () => {
  withTmpHome((ws) => {
    writeMarker(ws, {
      version: 1,
      repos: [{ name: "alpha", path: "alpha" }],
      default_repo: "alpha",
    });
    const block = buildWorkspaceContextBlock(ws);
    assert.match(block, /target the active repo only/);
    assert.match(block, /Switch the active repo with \/gsd repo use/);
    assert.match(block, /absolute paths/);
  });
});
