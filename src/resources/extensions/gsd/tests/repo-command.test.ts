/**
 * Integration tests for /gsd repo subcommands. Exercises init, list, use,
 * add, and remove against a real workspace tree under a tmp dir.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { handleRepoCommand } from "../commands/handlers/repo.ts";
import { WORKSPACE_MARKER_FILENAME } from "../workspace.ts";
import { getActiveRepo } from "../workspace-state.ts";

interface CapturedMessage { content: string }

function makeFakeCtxAndPi(cwd: string): { ctx: any; pi: any; messages: CapturedMessage[] } {
  const messages: CapturedMessage[] = [];
  const ctx = {
    cwd,
    projectRoot: cwd,
    ui: { notify: () => { /* unused by repo handler */ } },
  };
  const pi = {
    sendMessage: (m: { content: string }) => { messages.push({ content: m.content }); },
  };
  return { ctx, pi, messages };
}

async function withWorkspace<T>(fn: (workspaceRoot: string, repos: { name: string; path: string }[]) => Promise<T> | T): Promise<T> {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "gsd-repo-cmd-home-")));
  const ws = realpathSync(mkdtempSync(join(tmpdir(), "gsd-repo-cmd-")));
  // Create two child git repos
  const repos = [
    { name: "alpha", path: "alpha" },
    { name: "beta", path: "beta" },
  ];
  for (const r of repos) mkdirSync(join(ws, r.path, ".git"), { recursive: true });
  const prev = process.env["GSD_HOME"];
  process.env["GSD_HOME"] = home;
  try {
    return await fn(ws, repos);
  } finally {
    if (prev === undefined) delete process.env["GSD_HOME"];
    else process.env["GSD_HOME"] = prev;
    try { rmSync(home, { recursive: true, force: true }); } catch { /* best effort */ }
    try { rmSync(ws, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

function readMarker(ws: string): any {
  return JSON.parse(readFileSync(join(ws, WORKSPACE_MARKER_FILENAME), "utf-8"));
}

// ─── help / unknown ─────────────────────────────────────────────────────────────

test("/gsd repo with no subcommand prints help", async () => {
  const { ctx, pi, messages } = makeFakeCtxAndPi("/tmp");
  const handled = await handleRepoCommand("repo", ctx, pi);
  assert.strictEqual(handled, true);
  assert.match(messages[0]!.content, /Subcommands:/);
});

test("handler returns false when command does not start with 'repo'", async () => {
  const { ctx, pi } = makeFakeCtxAndPi("/tmp");
  assert.strictEqual(await handleRepoCommand("status", ctx, pi), false);
  assert.strictEqual(await handleRepoCommand("auto", ctx, pi), false);
});

// ─── init ───────────────────────────────────────────────────────────────────────

test("/gsd repo init creates a marker with discovered repos", async () => {
  await withWorkspace(async (ws) => {
    const { ctx, pi, messages } = makeFakeCtxAndPi(ws);
    await handleRepoCommand("repo init", ctx, pi);
    const marker = readMarker(ws);
    assert.strictEqual(marker.version, 1);
    assert.deepStrictEqual(marker.repos.map((r: any) => r.name).sort(), ["alpha", "beta"]);
    assert.strictEqual(marker.default_repo, "alpha");
    assert.match(messages[0]!.content, /Created /);
  });
});

test("/gsd repo init refuses to overwrite an existing marker", async () => {
  await withWorkspace(async (ws) => {
    writeFileSync(join(ws, WORKSPACE_MARKER_FILENAME), JSON.stringify({ version: 1, repos: [] }), "utf-8");
    const { ctx, pi, messages } = makeFakeCtxAndPi(ws);
    await handleRepoCommand("repo init", ctx, pi);
    assert.match(messages[0]!.content, /already exists/);
  });
});

test("/gsd repo init reports when no repos are present", async () => {
  await withWorkspace(async () => {
    // Use a fresh tmp dir that has NO child repos
    const empty = realpathSync(mkdtempSync(join(tmpdir(), "gsd-repo-empty-")));
    try {
      const { ctx, pi, messages } = makeFakeCtxAndPi(empty);
      await handleRepoCommand("repo init", ctx, pi);
      assert.match(messages[0]!.content, /No git repositories/);
      assert.strictEqual(existsSync(join(empty, WORKSPACE_MARKER_FILENAME)), false);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

// ─── list ───────────────────────────────────────────────────────────────────────

test("/gsd repo list marks the active repo with [*] and inactive with [ ]", async () => {
  await withWorkspace(async (ws) => {
    const { ctx, pi, messages } = makeFakeCtxAndPi(ws);
    await handleRepoCommand("repo init", ctx, pi);
    messages.length = 0;
    await handleRepoCommand("repo list", ctx, pi);
    const out = messages[0]!.content;
    // Bracketed marker so the TUI's markdown renderer can't swallow it (#auto-bug).
    assert.match(out, /\[\*\] alpha/);
    assert.match(out, /\[ \] beta/);
  });
});

test("/gsd repo list outside a workspace prompts to init", async () => {
  const isolated = realpathSync(mkdtempSync(join(tmpdir(), "gsd-repo-noinit-")));
  const home = realpathSync(mkdtempSync(join(tmpdir(), "gsd-repo-noinit-home-")));
  const prev = process.env["GSD_HOME"];
  process.env["GSD_HOME"] = home;
  try {
    const { ctx, pi, messages } = makeFakeCtxAndPi(isolated);
    await handleRepoCommand("repo list", ctx, pi);
    assert.match(messages[0]!.content, /Not inside a workspace/);
  } finally {
    if (prev === undefined) delete process.env["GSD_HOME"];
    else process.env["GSD_HOME"] = prev;
    rmSync(isolated, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

// ─── use ────────────────────────────────────────────────────────────────────────

test("/gsd repo use <name> persists the active repo", async () => {
  await withWorkspace(async (ws) => {
    const { ctx, pi, messages } = makeFakeCtxAndPi(ws);
    await handleRepoCommand("repo init", ctx, pi);
    messages.length = 0;
    await handleRepoCommand("repo use beta", ctx, pi);
    assert.match(messages[0]!.content, /Active repo is now "beta"/);
    assert.strictEqual(getActiveRepo(ws), "beta");
  });
});

test("/gsd repo use rejects unknown repo names", async () => {
  await withWorkspace(async (ws) => {
    const { ctx, pi, messages } = makeFakeCtxAndPi(ws);
    await handleRepoCommand("repo init", ctx, pi);
    messages.length = 0;
    await handleRepoCommand("repo use ghost", ctx, pi);
    assert.match(messages[0]!.content, /Unknown repo/);
    assert.strictEqual(getActiveRepo(ws), null);
  });
});

test("/gsd repo use without a name prints usage", async () => {
  await withWorkspace(async (ws) => {
    const { ctx, pi, messages } = makeFakeCtxAndPi(ws);
    await handleRepoCommand("repo init", ctx, pi);
    messages.length = 0;
    await handleRepoCommand("repo use", ctx, pi);
    assert.match(messages[0]!.content, /Usage: \/gsd repo use/);
  });
});

// ─── add ────────────────────────────────────────────────────────────────────────

test("/gsd repo add registers a new repo with relative path", async () => {
  await withWorkspace(async (ws) => {
    const { ctx, pi, messages } = makeFakeCtxAndPi(ws);
    await handleRepoCommand("repo init", ctx, pi);
    // Create a third sibling AFTER init so it's not auto-discovered.
    mkdirSync(join(ws, "gamma", ".git"), { recursive: true });
    messages.length = 0;
    await handleRepoCommand("repo add gamma", ctx, pi);
    assert.match(messages[0]!.content, /Added "gamma"/);
    const marker = readMarker(ws);
    assert.strictEqual(marker.repos.find((r: any) => r.name === "gamma").path, "gamma");
  });
});

test("/gsd repo add rejects non-existent paths", async () => {
  await withWorkspace(async (ws) => {
    const { ctx, pi, messages } = makeFakeCtxAndPi(ws);
    await handleRepoCommand("repo init", ctx, pi);
    messages.length = 0;
    await handleRepoCommand("repo add does-not-exist", ctx, pi);
    assert.match(messages[0]!.content, /does not exist/);
  });
});

test("/gsd repo add rejects directories without .git", async () => {
  await withWorkspace(async (ws) => {
    mkdirSync(join(ws, "not-a-repo"));
    const { ctx, pi, messages } = makeFakeCtxAndPi(ws);
    await handleRepoCommand("repo init", ctx, pi);
    messages.length = 0;
    await handleRepoCommand("repo add not-a-repo", ctx, pi);
    assert.match(messages[0]!.content, /not a git repository/);
  });
});

test("/gsd repo add refuses duplicate names", async () => {
  await withWorkspace(async (ws) => {
    const { ctx, pi, messages } = makeFakeCtxAndPi(ws);
    await handleRepoCommand("repo init", ctx, pi);
    messages.length = 0;
    await handleRepoCommand("repo add alpha", ctx, pi);
    assert.match(messages[0]!.content, /already exists/);
  });
});

// ─── remove ─────────────────────────────────────────────────────────────────────

test("/gsd repo remove drops the named entry from the marker", async () => {
  await withWorkspace(async (ws) => {
    const { ctx, pi, messages } = makeFakeCtxAndPi(ws);
    await handleRepoCommand("repo init", ctx, pi);
    messages.length = 0;
    await handleRepoCommand("repo remove beta", ctx, pi);
    assert.match(messages[0]!.content, /Removed "beta"/);
    const marker = readMarker(ws);
    assert.deepStrictEqual(marker.repos.map((r: any) => r.name), ["alpha"]);
  });
});

test("/gsd repo remove clears default_repo when removing the default", async () => {
  await withWorkspace(async (ws) => {
    const { ctx, pi, messages } = makeFakeCtxAndPi(ws);
    await handleRepoCommand("repo init", ctx, pi);
    messages.length = 0;
    await handleRepoCommand("repo remove alpha", ctx, pi);
    const marker = readMarker(ws);
    assert.strictEqual(marker.default_repo, undefined);
  });
});

test("/gsd repo remove rejects unknown names", async () => {
  await withWorkspace(async (ws) => {
    const { ctx, pi, messages } = makeFakeCtxAndPi(ws);
    await handleRepoCommand("repo init", ctx, pi);
    messages.length = 0;
    await handleRepoCommand("repo remove ghost", ctx, pi);
    assert.match(messages[0]!.content, /No repo named/);
  });
});
