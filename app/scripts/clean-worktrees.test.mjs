import assert from "node:assert/strict";
import { test } from "node:test";
import { isInside, parseWorktrees, planVerify, planWorktrees } from "../../scripts/clean-worktrees.mjs";

const main = "/r";
const parent = "/r/.worktrees";
const base = { merged: true, dirty: false, locked: false, detached: false, prunable: false, atBase: false, ageHours: 100 };
const wt = (name, over = {}) => ({ path: `/r/.worktrees/${name}`, branch: name, ...base, ...over });
const plan = (list, current = "/r/.worktrees/me") => planWorktrees(list, { main, current, parent });
const of = (list, name) => plan(list).find((p) => p.branch === name);

test("merged and clean goes", () => {
  const p = of([wt("done")], "done");
  assert.equal(p.action, "remove");
});

test("everything that must stay stays, each with its reason", () => {
  const list = [
    { path: main, branch: "dev", ...base },
    wt("me"),
    wt("dirty", { dirty: true }),
    wt("unmerged", { merged: false }),
    wt("locked", { locked: true }),
    wt("detached", { detached: true, branch: null }),
    wt("gone", { prunable: true }),
    { path: "/elsewhere/other", branch: "other", ...base },
    wt("fresh", { atBase: true, ageHours: 2 }),
  ];
  const got = Object.fromEntries(plan(list).map((p) => [p.path, p]));
  for (const p of Object.values(got)) assert.equal(p.action, "keep", p.path);
  assert.match(got[main].reason, /main checkout/);
  assert.match(got["/r/.worktrees/me"].reason, /current/);
  assert.match(got["/r/.worktrees/dirty"].reason, /uncommitted/);
  assert.match(got["/r/.worktrees/unmerged"].reason, /not merged/);
  assert.match(got["/r/.worktrees/locked"].reason, /locked/);
  assert.match(got["/r/.worktrees/detached"].reason, /detached/);
  assert.match(got["/r/.worktrees/gone"].reason, /prune/);
  assert.match(got["/elsewhere/other"].reason, /outside/);
  assert.match(got["/r/.worktrees/fresh"].reason, /no commits of its own/);
});

test("a merged worktree on the base's tip goes once it is old enough", () => {
  assert.equal(of([wt("old", { atBase: true, ageHours: 30 })], "old").action, "remove");
});

test("the main checkout is kept even if it looks merged and clean and sits under .worktrees", () => {
  const p = planWorktrees([{ path: "/r/.worktrees/x", branch: "x", ...base }], { main: "/r/.worktrees/x", current: "/q", parent });
  assert.equal(p[0].action, "keep");
});

test("isInside refuses the folder itself, siblings that share a prefix, and parents", () => {
  assert.equal(isInside("/r/.worktrees", "/r/.worktrees/a"), true);
  assert.equal(isInside("/r/.worktrees", "/r/.worktrees"), false);
  assert.equal(isInside("/r/.worktrees", "/r/.worktrees-old/a"), false);
  assert.equal(isInside("/r/.worktrees", "/r"), false);
});

test("parseWorktrees reads branch, detached, locked and prunable", () => {
  const text = [
    "worktree /r", "HEAD aaa", "branch refs/heads/dev", "",
    "worktree /r/.worktrees/a", "HEAD bbb", "branch refs/heads/feat/a", "locked reason here", "",
    "worktree /t/old", "HEAD ccc", "detached", "prunable gitdir file points to non-existent location", "",
  ].join("\n");
  const [m, a, d] = parseWorktrees(text);
  assert.deepEqual([m.path, m.branch, m.locked], ["/r", "dev", false]);
  assert.deepEqual([a.branch, a.locked], ["feat/a", true]);
  assert.deepEqual([d.detached, d.prunable, d.branch], [true, true, null]);
});

test("verify builds older than the limit go, newer and `current` stay", () => {
  const now = Date.UTC(2026, 11, 1);
  const day = 24 * 3600 * 1000;
  const got = planVerify([
    { name: "old", mtimeMs: now - 5 * day },
    { name: "new", mtimeMs: now - 1 * day },
    { name: "current", mtimeMs: now - 30 * day },
  ], { now, days: 3 });
  assert.deepEqual(got.map((g) => g.action), ["remove", "keep", "keep"]);
});
