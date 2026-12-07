// `w3proj rebuild` (rebuild.ts) in this process: the app's code over a backend that answers from a copy of the mini map
// on disk and has no game data (every game command fails, as the CLI's server answers without readable storage).
// The CLI's end-to-end runs (crates/cli/tests/rebuild.rs) need the game, and refuse to start without one; this is the
// part's own decision when the game's data can't be read after all.

import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fixturePath, repoPath } from "../lib/testhelpers/testutil";

const mini = fixturePath("mini-map");

// A scratch folder inside the checkout (git-ignored, like the test runner's own), not the OS temp folder.
const cache = join(repoPath("app", "node_modules"), ".cache", "w3-rebuild-test");
mkdirSync(cache, { recursive: true });
const work = mkdtempSync(join(cache, "run-"));
const gameCalls: string[] = [];
/** What `derived_base` answers per project root: the copy of the last record's sources (none: no copy). */
const bases = new Map<string, { terrain: string; text: string; doodads: string | null }>();

function list(root: string) {
  const files: { path: string; size: number; modified: number }[] = [], folders: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      const rel = relative(root, p).split(sep).join("/");
      if (e.isDirectory()) { folders.push(rel); walk(p); } else {
        const s = statSync(p);
        files.push({ path: rel, size: s.size, modified: Math.floor(s.mtimeMs) });
      }
    }
  };
  walk(root);
  return { files, folders };
}

const g = globalThis as unknown as Record<string, unknown>;
g.window ??= globalThis;
g.__TAURI_INTERNALS__ = {
  async invoke(command: string, args: Record<string, unknown> | Uint8Array, options?: { headers?: Record<string, string> }) {
    if (command.startsWith("game_")) { gameCalls.push(command); throw "game data: no storage in this folder"; }
    const a = args as Record<string, unknown>;
    const path = String(a.path ?? "");
    const root = String(a.root ?? "");
    const stat = (p: string) => { const s = statSync(p); return { size: s.size, modified: Math.floor(s.mtimeMs) }; };
    switch (command) {
      case "derived_base": { const b = bases.get(root); return b ? { terrain: b.terrain, doodads: b.doodads } : null; }
      case "derived_base_terrain": { const b = Buffer.from(bases.get(root)!.text); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
      case "project_open": return { root: path, name: "mini", manifest: {}, default_output: join(path, "build") };
      case "project_files_partial": return { files: list(root).files, unreadable: [] };
      case "project_folders": return list(root).folders;
      case "path_normalize": return path;
      case "fs_exists": return existsSync(path);
      case "fs_stat": case "fs_stat_hashed": return existsSync(path) ? stat(path) : null;
      case "fs_read_text":
        if (!existsSync(path)) throw `${path}: No such file or directory (os error 2)`;
        return readFileSync(path, "utf8");
      case "fs_read_bytes": {
        if (!existsSync(path)) throw `${path}: No such file or directory (os error 2)`;
        const b = readFileSync(path);
        return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
      }
      case "fs_write_text": mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, String(a.text)); return stat(path);
      case "fs_write_bytes": {
        const target = decodeURIComponent(options?.headers?.path ?? "");
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, args as Uint8Array);
        return stat(target);
      }
      default: throw `unexpected ${command}`;
    }
  },
  transformCallback: () => 1, unregisterCallback() {}, convertFileSrc: (p: string) => p,
};

const { rebuild } = await import("./rebuild");

test.after(() => rmSync(work, { recursive: true, force: true }));

test("shadows without the game's data keep the stored war3map.shd and say why; the control writes one where none is stored", async () => {
  const project = join(work, "kept");
  cpSync(mini, project, { recursive: true });
  // The baked shadows the World Editor stored (any bytes: they must come back as they were).
  const baked = new Uint8Array(4096).map((_, i) => (i * 7) & 0xff);
  writeFileSync(join(project, "map", "war3map.shd"), baked);
  const report = await rebuild({ root: project, parts: ["shd"], settings: { "game.installDir": join(work, "no-game") } });
  assert.ok(gameCalls.length > 0, "the game was asked (and couldn't answer)");
  const shd = report.parts.find((p) => p.part === "shd");
  assert.equal(shd?.status, "kept", JSON.stringify(report.parts));
  assert.match(shd?.note ?? "", /game.*(couldn't be read|game folder)/);
  assert.match(shd?.note ?? "", /war3map\.shd is kept/);
  assert.deepEqual([...readFileSync(join(project, "map", "war3map.shd"))], [...baked], "the stored shadows are untouched");

  // [Refactored] Reuse `project` in-place for the control instead of recursively copying `mini-map` to disk a second time.
  const doo = JSON.parse(readFileSync(join(project, "map", "war3map.doo.json"), "utf8")) as Record<string, unknown>;
  for (const [k, v] of Object.entries(doo)) if (Array.isArray(v)) doo[k] = [];
  writeFileSync(join(project, "map", "war3map.doo.json"), JSON.stringify(doo));
  const written = (await rebuild({ root: project, parts: ["shd"], settings: { "game.installDir": join(work, "no-game") } })).parts.find((p) => p.part === "shd");
  assert.equal(written?.status, "written", JSON.stringify(written));
  assert.notDeepEqual([...readFileSync(join(project, "map", "war3map.shd"))], [...baked]);
});

test("shadows aren't rebuilt from object data that can't be read: the stored file stays and the part names it; without the file they are", async () => {
  const project = join(work, "damaged");
  cpSync(mini, project, { recursive: true });
  const map = (name: string) => join(project, "map", name);
  const doo = JSON.parse(readFileSync(map("war3map.doo.json"), "utf8")) as Record<string, unknown>;
  for (const [k, v] of Object.entries(doo)) if (Array.isArray(v)) doo[k] = [];
  writeFileSync(map("war3map.doo.json"), JSON.stringify(doo));
  const baked = new Uint8Array(4096).fill(7);
  writeFileSync(map("war3map.shd"), baked);
  writeFileSync(map("war3map.w3d.json"), "{ half");
  const shd = async () => (await rebuild({ root: project, parts: ["shd"], settings: { "game.installDir": join(work, "no-game") } })).parts.find((p) => p.part === "shd");
  const refused = await shd();
  assert.equal(refused?.status, "failed", JSON.stringify(refused));
  assert.match(refused?.note ?? "", /war3map\.w3d can't be read/);
  assert.deepEqual([...readFileSync(map("war3map.shd"))], [...baked]);
  rmSync(map("war3map.w3d.json"));
  assert.equal((await shd())?.status, "written");
});

test("shadows are updated only where the cells changed since the last record's sources; the baked cells elsewhere stay, and force makes them whole", async () => {
  const project = join(work, "incremental");
  cpSync(mini, project, { recursive: true });
  const doo = JSON.parse(readFileSync(join(project, "map", "war3map.doo.json"), "utf8")) as Record<string, unknown>;
  for (const [k, v] of Object.entries(doo)) if (Array.isArray(v)) doo[k] = [];
  writeFileSync(join(project, "map", "war3map.doo.json"), JSON.stringify(doo));
  const settings = { "game.installDir": join(work, "no-game") };
  const now = readFileSync(join(project, "map", "war3map.w3e.txt"), "utf8");
  // The whole prediction, for what changed and what didn't.
  const whole = async () => {
    await rebuild({ root: project, parts: ["shd"], fullShadows: true, settings });
    return new Uint8Array(readFileSync(join(project, "map", "war3map.shd")));
  };
  const predicted = await whole();
  const baked = predicted.map((v, i) => (v ^ 0x5a) | (i & 1)); // every cell differs from the prediction
  const stored = () => writeFileSync(join(project, "map", "war3map.shd"), baked);
  const read = () => new Uint8Array(readFileSync(join(project, "map", "war3map.shd")));
  const changed = (a: Uint8Array) => a.filter((v, i) => v !== baked[i]).length;

  // The record's sources are the saved ones: nothing changed, every baked cell stays (the control: in whole, none does).
  bases.set(project, { terrain: "war3map.w3e.txt", text: now, doodads: JSON.stringify(doo) });
  stored();
  const same = (await rebuild({ root: project, parts: ["shd"], settings })).parts.find((p) => p.part === "shd");
  assert.equal(same?.status, "unchanged", JSON.stringify(same));
  assert.match(same?.note ?? "", /updated only where/);
  assert.equal(changed(read()), 0, "baked cells stay when nothing changed");
  stored();
  await rebuild({ root: project, parts: ["shd"], fullShadows: true, settings });
  assert.equal(changed(read()), baked.length, "force: made in whole, over the baked cells");

  // The ground was other at the last record: the cells it changed take the prediction, the rest stay baked.
  const raised = now.replace(/\[height\][\s\S]*?\n\n/, "[height]\n0 900 0 0 0\n0 900 0 0 0\n0 900 0 0 0\n\n");
  assert.notEqual(raised, now);
  bases.set(project, { terrain: "war3map.w3e.txt", text: raised, doodads: JSON.stringify(doo) });
  stored();
  const some = (await rebuild({ root: project, parts: ["shd"], settings })).parts.find((p) => p.part === "shd");
  assert.equal(some?.status, "written", JSON.stringify(some));
  const n = changed(read());
  assert.ok(n > 0 && n < baked.length, `${n} of ${baked.length} cells changed`);
  read().forEach((v, i) => { if (v !== baked[i]) assert.equal(v, predicted[i], `cell ${i} is the prediction`); });

  // No copy that is the record's: in whole.
  bases.delete(project);
  stored();
  await rebuild({ root: project, parts: ["shd"], settings });
  assert.equal(changed(read()), baked.length);
});
