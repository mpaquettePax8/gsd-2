/**
 * Regression guard for Slice 5 of workspace mode.
 *
 * `worktreeHandler` in worktree-command.ts must source `basePath` from
 * `projectRoot(ctx)` so the /worktree command operates against the
 * workspace's active repo. A previous version used `process.cwd()`,
 * which silently misroutes worktree creation when the user runs gsd
 * from the workspace root rather than from inside the active repo.
 *
 * This test enforces the contract structurally on the source file, the
 * same pattern other GSD-extension regression guards use (cf.
 * session-start-footer.test.ts).
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SOURCE = readFileSync(
  join(__dirname, "..", "worktree-command.ts"),
  "utf-8",
);

test("worktree-command imports projectRoot from commands/context", () => {
  assert.match(
    SOURCE,
    /import\s*\{\s*projectRoot\s*\}\s*from\s*"\.\/commands\/context\.js"/,
    "worktree-command must import projectRoot so basePath flows from ctx in workspace mode",
  );
});

test("worktreeHandler does not assign basePath from process.cwd()", () => {
  const handlerStart = SOURCE.indexOf("async function worktreeHandler(");
  assert.ok(handlerStart > -1, "worktreeHandler must exist");
  const nextFunctionIdx = SOURCE.indexOf("\nexport async function handleWorktreeCommand", handlerStart);
  const handlerBody = SOURCE.slice(handlerStart, nextFunctionIdx > -1 ? nextFunctionIdx : SOURCE.length);

  // The handler still uses process.cwd() in legitimate places (e.g. saving
  // cwd before chdir-into-worktree), but `const basePath = process.cwd()`
  // is the specific anti-pattern that broke workspace mode.
  assert.ok(
    !/const\s+basePath\s*=\s*process\.cwd\(\)/.test(handlerBody),
    "basePath in worktreeHandler must come from projectRoot(ctx), not process.cwd()",
  );

  assert.match(
    handlerBody,
    /const\s+basePath\s*=\s*projectRoot\(ctx\)/,
    "worktreeHandler must compute basePath via projectRoot(ctx)",
  );
});
