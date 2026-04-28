/**
 * Slice 6 of workspace mode — isInheritedRepo workspace exception.
 *
 * Repos registered in a `.gsd-workspace.json` are deliberate workspace
 * members, not children of an unrelated parent project. isInheritedRepo
 * must return false for them so the init wizard does not suggest a
 * stray inner `git init`.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execSync } from "node:child_process";

import { isInheritedRepo } from "../repo-identity.ts";
import { WORKSPACE_MARKER_FILENAME } from "../workspace.ts";

function run(command: string, cwd: string): void {
  execSync(command, { cwd, stdio: ["ignore", "pipe", "pipe"] });
}

function makeRepo(parent: string, name: string): string {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  run("git init -b main", dir);
  run('git config user.name "Pi Test"', dir);
  run('git config user.email "pi@example.com"', dir);
  writeFileSync(join(dir, "README.md"), `# ${name}\n`, "utf-8");
  run("git add README.md", dir);
  run('git commit -m "init"', dir);
  return realpathSync(dir);
}

test("isInheritedRepo returns false for a repo registered in a workspace marker", () => {
  const ws = realpathSync(mkdtempSync(join(tmpdir(), "gsd-rid-ws-")));
  try {
    const alphaRoot = makeRepo(ws, "alpha");
    // Sibling subdir inside the repo — pre-workspace this would normally be
    // classified as inherited if the repo's git root were ever an ancestor
    // without a .gsd. The workspace marker overrides that classification.
    const subDir = join(alphaRoot, "src");
    mkdirSync(subDir, { recursive: true });

    writeFileSync(
      join(ws, WORKSPACE_MARKER_FILENAME),
      JSON.stringify({
        version: 1,
        repos: [{ name: "alpha", path: "alpha" }],
        default_repo: "alpha",
      }),
      "utf-8",
    );

    // The repo's own root is not "inherited" — it IS the root. This is
    // the existing return-false-for-equal-root branch and is the case the
    // user encounters when running gsd directly inside a workspace repo.
    assert.strictEqual(isInheritedRepo(alphaRoot), false);

    // A subdirectory inside the workspace-managed repo: pre-Slice-6 this
    // could erroneously return true when no .gsd was set up yet (the walk
    // up to the workspace root would find no .gsd anywhere). With the
    // workspace exception in place, this is recognised as a deliberate
    // workspace member and returns false.
    assert.strictEqual(isInheritedRepo(subDir), false);
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
});

test("isInheritedRepo behaviour outside a workspace is unchanged", () => {
  // Without a workspace marker, a subdirectory of a git repo that has no
  // .gsd is the original "inherited" case and must still return true.
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "gsd-rid-noworkspace-")));
  try {
    const repoRoot = makeRepo(parent, "lonely");
    const subDir = join(repoRoot, "src");
    mkdirSync(subDir, { recursive: true });
    assert.strictEqual(isInheritedRepo(subDir), true);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
