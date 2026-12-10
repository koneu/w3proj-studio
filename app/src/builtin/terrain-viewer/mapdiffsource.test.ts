import assert from "node:assert/strict";
import { test } from "node:test";
import type { W3Api } from "../../extensions/api";
import { w3eToText } from "../../lib/terrain/w3etext";
import { commitOf, NOT_A_REPOSITORY, readBase, recentCommits, type Commit } from "./mapdiffsource";

type Call = { cmd: string; args: Record<string, unknown> };

/** A w3 whose backend answers by command; `root` null: no project open. */
function fake(answers: Record<string, (args: Record<string, unknown>) => unknown>, root: string | null = "/p") {
  const calls: Call[] = [];
  const w3 = {
    workspace: { project: () => (root ? { root } : null) },
    backend: { invoke: async (cmd: string, args: Record<string, unknown>) => {
      calls.push({ cmd, args });
      if (!answers[cmd]) throw new Error(`unexpected ${cmd}`);
      return answers[cmd](args);
    } },
  } as unknown as W3Api;
  return { w3, calls };
}
const sep = String.fromCharCode(31);
const logLine = (hash: string, subject: string) => [hash, hash.slice(0, 7), "Ann", "2026-12-01", subject].join(sep);
const commit: Commit = { hash: "a".repeat(40), short: "aaaaaaa", author: "Ann", date: "2026-12-01", subject: "raised a hill" };

test("a project that is no repository gets a plain message, and no log is read", async () => {
  const { w3, calls } = fake({ git_status: () => null });
  const r = await recentCommits(w3);
  assert.deepEqual(r, { message: NOT_A_REPOSITORY });
  assert.deepEqual(await commitOf(w3, "HEAD"), { message: NOT_A_REPOSITORY });
  assert.ok(calls.every((c) => c.cmd === "git_status"));
});

test("no project, no commits yet, and the commits that changed the map", async () => {
  assert.deepEqual(await recentCommits(fake({}, null).w3), { message: "Open a project first." });
  const empty = fake({ git_status: () => ({}), tool_run: () => ({ code: 128, stdout: "", stderr: "fatal: your current branch 'main' does not have any commits yet" }) });
  assert.deepEqual(await recentCommits(empty.w3), { commits: [] });
  const listed = fake({ git_status: () => ({}), tool_run: () => ({ code: 0, stdout: `${logLine("b".repeat(40), "second")}\n${logLine("c".repeat(40), "first: with a colon")}\n`, stderr: "" }) });
  const r = await recentCommits(listed.w3) as { commits: Commit[] };
  assert.deepEqual(r.commits.map((c) => [c.short, c.subject]), [["bbbbbbb", "second"], ["ccccccc", "first: with a colon"]]);
  const args = (listed.calls.find((c) => c.cmd === "tool_run")!.args as { args: string[]; exe: string });
  assert.equal(args.exe, "git");
  assert.deepEqual(args.args.slice(-2), ["--", "map"], "only the commits that touched the map");
});

test("a revision git would take for an option is refused before git runs", async () => {
  const { w3, calls } = fake({});
  const r = await commitOf(w3, "--output=x");
  assert.ok("message" in r);
  assert.equal(calls.length, 0);
});

/** A terrain text of a 3 x 3 corner map, made by the app's own codec. */
function terrainText(): string {
  const bytes: number[] = [];
  const u32 = (v: number) => bytes.push(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >> 24) & 255);
  bytes.push(...Buffer.from("W3E!")); u32(12); bytes.push("L".charCodeAt(0)); u32(0);
  u32(1); bytes.push(...Buffer.from("Ldrt")); u32(1); bytes.push(...Buffer.from("CLdi"));
  u32(3); u32(3); u32(new Uint32Array(new Float32Array([-256]).buffer)[0]); u32(new Uint32Array(new Float32Array([-256]).buffer)[0]);
  for (let i = 0; i < 9; i++) bytes.push(0x00, 0x20, 0x00, 0x40, 0x00, 0x00, 0x00, 0x2f);
  return w3eToText(Uint8Array.from(bytes));
}

test("the map of a commit: its terrain and objects as the editor reads them; absent files are empty lists", async () => {
  const units = JSON.stringify({ units: [{ id: "hfoo", position: [1, 2, 0], player: 0x10001, editorId: 4 }] });
  const { w3, calls } = fake({ git_flat_at: () => ({ terrain: terrainText(), doodads: null, units, split: true }) });
  const r = await readBase(w3, commit, () => true);
  assert.ok(!("message" in r), JSON.stringify(r));
  const base = r as Exclude<typeof r, { message: string }>;
  assert.equal(base.terrain.width, 3);
  assert.deepEqual(base.doodads, []);
  // The owner is split from the player's flag bits, as the editor reads the file.
  assert.deepEqual([base.units[0].player, (base.units[0] as { playerFlags?: number }).playerFlags], [1, 0x10000]);
  assert.deepEqual(calls[0], { cmd: "git_flat_at", args: { root: "/p", rev: commit.hash } });
});

test("a commit without the map, with a terrain kept binary, or with files that don't parse gets a message", async () => {
  const none = await readBase(fake({ git_flat_at: () => null }).w3, commit, () => true);
  assert.match((none as { message: string }).message, /didn't exist/);
  const binary = await readBase(fake({ git_flat_at: () => ({ terrain: null, doodads: null, units: null, split: false }) }).w3, commit, () => true);
  assert.match((binary as { message: string }).message, /no readable terrain/);
  const bad = await readBase(fake({ git_flat_at: () => ({ terrain: "not a terrain", doodads: null, units: null, split: false }) }).w3, commit, () => true);
  assert.match((bad as { message: string }).message, /can't be read/);
  const badUnits = await readBase(fake({ git_flat_at: () => ({ terrain: terrainText(), doodads: null, units: "{ nope", split: false }) }).w3, commit, () => true);
  assert.match((badUnits as { message: string }).message, /can't be read/);
  const failed = await readBase(fake({ git_flat_at: () => { throw new Error("the terrain of aaa can't be put together: x"); } }).w3, commit, () => true);
  assert.match((failed as { message: string }).message, /can't be put together/);
});

test("a read that is overtaken (another comparison started) says nothing", async () => {
  const r = await readBase(fake({ git_flat_at: () => ({ terrain: terrainText(), doodads: null, units: null, split: false }) }).w3, commit, () => false);
  assert.deepEqual(r, { message: "" });
});
