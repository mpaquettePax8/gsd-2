/**
 * Slice 6 of workspace mode — init-wizard short-circuit tests.
 *
 * `showProjectInit` must not offer `git init` when the user is sitting
 * at a workspace root (no .git here, but multiple sibling git repos)
 * or already inside a workspace marker's scope. Those cases route the
 * user to /gsd repo init / /gsd repo use instead.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { handleWorkspaceModeShortCircuit } from "../init-wizard.ts";
import { WORKSPACE_MARKER_FILENAME } from "../workspace.ts";

interface CapturedNotice { content: string; level: string }

function makeFakeCtx(): { ctx: any; notices: CapturedNotice[] } {
  const notices: CapturedNotice[] = [];
  const ctx = {
    cwd: "/tmp",
    projectRoot: "/tmp",
    ui: {
      notify: (content: string, level: string) => { notices.push({ content, level }); },
    },
  };
  return { ctx, notices };
}

function withTmpDir<T>(prefix: string, fn: (dir: string) => T): T {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  try {
    return fn(dir);
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

test("returns null in a single-repo dir with no marker (wizard proceeds normally)", () => {
  withTmpDir("gsd-iw-single-", (dir) => {
    const { ctx } = makeFakeCtx();
    const result = handleWorkspaceModeShortCircuit(ctx, dir, /* isGitRepo */ true);
    assert.strictEqual(result, null);
  });
});

test("returns null for an empty non-repo dir with no marker", () => {
  withTmpDir("gsd-iw-empty-", (dir) => {
    const { ctx } = makeFakeCtx();
    const result = handleWorkspaceModeShortCircuit(ctx, dir, /* isGitRepo */ false);
    assert.strictEqual(result, null);
  });
});

test("short-circuits with /gsd repo init suggestion when sibling git repos are present", () => {
  withTmpDir("gsd-iw-multirepo-", (dir) => {
    mkdirSync(join(dir, "alpha", ".git"), { recursive: true });
    mkdirSync(join(dir, "beta", ".git"), { recursive: true });
    const { ctx, notices } = makeFakeCtx();
    const result = handleWorkspaceModeShortCircuit(ctx, dir, /* isGitRepo */ false);
    assert.deepStrictEqual(result, { completed: false, bootstrapped: false });
    assert.strictEqual(notices.length, 1);
    assert.match(notices[0]!.content, /workspace root/);
    assert.match(notices[0]!.content, /\/gsd repo init/);
  });
});

test("does not short-circuit when only one sibling git repo exists", () => {
  withTmpDir("gsd-iw-onerepo-", (dir) => {
    mkdirSync(join(dir, "alpha", ".git"), { recursive: true });
    const { ctx } = makeFakeCtx();
    const result = handleWorkspaceModeShortCircuit(ctx, dir, /* isGitRepo */ false);
    assert.strictEqual(result, null);
  });
});

test("short-circuits inside an existing workspace marker scope", () => {
  withTmpDir("gsd-iw-inworkspace-", (dir) => {
    writeFileSync(
      join(dir, WORKSPACE_MARKER_FILENAME),
      JSON.stringify({ version: 1, repos: [{ name: "alpha", path: "alpha" }] }),
      "utf-8",
    );
    mkdirSync(join(dir, "alpha", ".git"), { recursive: true });
    const { ctx, notices } = makeFakeCtx();
    // Even though alpha has its own .git, the workspace-marker takes precedence
    // because /gsd init at the workspace root means "no active repo resolvable".
    const result = handleWorkspaceModeShortCircuit(ctx, dir, /* isGitRepo */ false);
    assert.deepStrictEqual(result, { completed: false, bootstrapped: false });
    assert.match(notices[0]!.content, /GSD workspace/);
    assert.match(notices[0]!.content, /\/gsd repo use/);
  });
});
