// Makes target/soundinfo/soundinfo.w3x for test.md "A map that imports its own UI\SoundInfo\*.slk": flat.w3x (the World
// Editor's own new 64x64 map) importing UI\SoundInfo\AbilitySounds.slk, a self-made table of one label, W3ProjZap
// (its file the game's Blizzard loop). Whether the editor's sound label lists (an ability's Effect Sound in the Object
// Editor) show W3ProjZap, the game's labels or both says whether it reads the map's table.
//
// Not answered yet (we-drive, 2026-12-05): F6 opens on Abilities > Aerial Shackles; a double click on "Sound - Effect
// Sound" (367,677) opens "Edit Ability Value - Sound Set": a category list (Units, focused), a filter box (Tab) and the
// label list (Shift+Tab from the box). Its drop-down lists don't show in screen pictures; "a" left the category at
// Units; with "W3ProjZap" in the filter the label list held only NONE under Units (Down changed nothing), so the
// label's own category has to be chosen first (its name and place in the list are unknown).
//
//   node tests/fixtures/we-specs/make-soundinfo.mjs <w3proj cli> <game folder> [--out DIR] [--allow-stale]
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const [cli, game] = argv.slice(0, 2).map((p) => (p ? resolve(p) : p));
if (!game) { console.error("usage: make-soundinfo.mjs <w3proj cli> <game folder> [--out DIR]"); process.exit(2); }
requireFresh(cli, "cli");
let out = resolve(here, "..", "..", "..", "target", "soundinfo");
for (let i = 2; i < argv.length; i++) {
  if (argv[i] === "--out" && argv[i + 1] !== undefined) out = resolve(argv[++i]);
  else if (argv[i] !== "--allow-stale") { console.error(`unknown argument ${argv[i]}`); process.exit(2); }
}
const run = (...args) => {
  const r = spawnSync(cli, args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
};
const COLUMNS = ["SoundName", "AnimationEventCode", "FileNames", "Volume", "VolumeVariance", "Pitch", "PitchVariance", "MaximumConcurrentInstances",
  "Priority", "Channel", "Flags", "MinDistance", "MaxDistance", "DistanceCutoff", "EAXFlags", "version", "RolloffPoints"];
const ROW = ["W3ProjZap", "_", "Abilities/Spells/Human/Blizzard/BlizzardLoop1.flac", 127, 0, 1, 1, -1, 10, 13, "WANT3D,IGNOREUSERNAME", 750, 3000, 3000, "SpellsEAX", 0, "_"];
const cell = (x, y, v) => `C;X${x}${y ? `;Y${y}` : ""};K${typeof v === "number" ? v : `"${v}"`}`;
const slk = ["ID;PWXL;N;E", `B;X${COLUMNS.length};Y2;D0`, ...COLUMNS.map((c, i) => cell(i + 1, i === 0 ? 1 : 0, c)), ...ROW.map((v, i) => cell(i + 1, i === 0 ? 2 : 0, v)), "E", ""].join("\r\n");
const PATH = "UI\\SoundInfo\\AbilitySounds.slk";

const scratch = mkdtempSync(join(tmpdir(), "we-soundinfo-"));
try {
  const dir = join(scratch, "map");
  run("unpack", join(here, "flat.w3x"), dir, "--game", game);
  const map = join(dir, "map");
  const file = join(map, ...PATH.split("\\"));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, slk);
  const imp = join(map, "war3map.imp.json");
  if (existsSync(imp)) throw new Error("flat.w3x has imports now: merge them here");
  writeFileSync(imp, JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [{ flags: 21, path: PATH }] }, null, 2));
  mkdirSync(out, { recursive: true });
  run("pack", "--keep-objects", dir, "-o", join(out, "soundinfo.w3x"), "--force-stale");
  console.log(join(out, "soundinfo.w3x"));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
