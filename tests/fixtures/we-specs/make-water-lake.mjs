// Makes water-lake-d<D>[-r<R>].w3x for comparing a round lake's shore waves and the models standing in water against the
// World Editor, from flat.w3x (the editor's own new 64x64 Lordaeron Summer map, level 2, height 0):
//
//   node tests/fixtures/we-specs/make-water-lake.mjs <w3proj cli> <game folder> [out folder] [--depth D] [--radius R]
//
// --depth D makes the lake D deep (default 100; 1..400), --radius R its radius in corners (default 6; 2..12). The lake is
// round, its centre at the corner (40, 34), the world point (1024, 256) (corner coordinates, x east, y north; the world is
// (corner - 32) * 128): a corner has water when it lies at most R corners from the centre. In it, in world units: a
// footman at (1024, 256), a tree LTlt at (1408, 256) (the Ruins Canopy Tree is `--tree NTtw`), a footman at (640, 256)
// and a murloc (nmrl) at (1024, 640); on land beside the lake a footman at (-512, 256). `--no-models` leaves them all
// out (…-bare.w3x: the picture to subtract when measuring the models' rows). The out folder is
// target/water-lake of the checkout by default.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const option = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const [, value] = argv.splice(i, 2);
  return value;
};
const flag = (name) => {
  const i = argv.indexOf(name);
  if (i >= 0) argv.splice(i, 1);
  return i >= 0;
};
const depth = option("--depth"), radius = option("--radius"), treeArg = option("--tree"), treeId = treeArg ?? "LTlt";
const noModels = flag("--no-models");
const inRange = (v, lo, hi) => v === undefined || (/^\d+$/.test(v) && +v >= lo && +v <= hi);
const [cli, game, outArg] = argv.slice(0, 3).map((p) => (p ? resolve(p) : p));
requireFresh(cli, "cli"); // refuses a stale binary (--allow-stale / W3_ALLOW_STALE=1 overrides)
const usage = "usage: make-water-lake.mjs <w3proj cli> <game folder> [out folder] [--depth 1-400] [--radius 2-12] [--tree ID] [--no-models]";
if (!game || !inRange(depth, 1, 400) || !inRange(radius, 2, 12) || !/^[A-Za-z0-9]{4}$/.test(treeId)) { console.error(usage); process.exit(2); }
const outName = `water-lake-d${depth ?? 100}${radius ? `-r${radius}` : ""}${treeArg ?`-${treeId}` : ""}${noModels ? "-bare" : ""}.w3x`;
const outDir = outArg || resolve(here, "..", "..", "..", "target", "water-lake");
const run = (...args) => {
  const r = spawnSync(cli, args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
};
const N = 65;
const rows = (f, sep = "") => Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_, x) => f(x, N - 1 - r)).join(sep));
// the surface is the stored level less 89.6, so a level of 89.6 + D is D deep over ground 0
const LEVEL = 89.6 + Number(depth ?? 100), R = Number(radius ?? 6);
const lake = (x, y) => ((x - 40) ** 2 + (y - 34) ** 2 <= R * R ? LEVEL : 0);

const scratch = mkdtempSync(join(tmpdir(), "we-specs-water-lake-"));
try {
  const dir = join(scratch, "map");
  run("unpack", join(here, "flat.w3x"), dir, "--game", game);
  // An unpack writes the terrain and placed objects split (map/terrain/); this script edits them as single files.
  if (existsSync(join(dir, "map", "terrain", "terrain.json"))) run("terrain", "merge", dir);
  const w3e = join(dir, "map", "war3map.w3e.txt");
  const lines = readFileSync(w3e, "utf8").split("\n");
  const sections = {
    // the text keeps the water level in world units x 4
    water: rows((x, y) => Math.round(lake(x, y) * 4), " "),
    flags: rows((x, y) => (lake(x, y) ? "4" : "0")),
  };
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\[([a-z-]+)\]/.exec(lines[i]);
    if (m && m[1] in sections) {
      out.push(`[${m[1]}]`, ...sections[m[1]]);
      while (i + 1 < lines.length && lines[i + 1] !== "" && !lines[i + 1].startsWith("[")) i++;
      continue;
    }
    out.push(lines[i]);
  }
  writeFileSync(w3e, out.join("\n"));

  const unitsFile = join(dir, "map", "war3mapUnits.doo.json");
  const units = JSON.parse(readFileSync(unitsFile, "utf8"));
  const template = units.units[0];
  const placed = noModels ? [] : [["hfoo", 1024, 256], ["hfoo", 640, 256], ["nmrl", 1024, 640], ["hfoo", -512, 256]];
  placed.forEach(([id, x, y], k) => units.units.push({
    ...template, id, skinId: id, position: [x, y, 0], player: 0, editorId: k + 1, trailer: [0, 0],
  }));
  writeFileSync(unitsFile, JSON.stringify(units, null, 2));

  const dooFile = join(dir, "map", "war3map.doo.json");
  const doo = JSON.parse(readFileSync(dooFile, "utf8"));
  if (!noModels) doo.doodads.push({
    id: treeId, variation: 0, position: [1408, 256, 0], angle: 0, scale: [1, 1, 1], skinId: treeId, preFlags: 4294967295, flags: 2,
    life: 100, itemTable: -1, itemSets: [], editorId: 100, trailer: [0, 0, 0], extras: [],
  });
  writeFileSync(dooFile, JSON.stringify(doo, null, 2));

  mkdirSync(outDir, { recursive: true });
  run("pack", "--keep-objects", dir, "-o", join(outDir, outName), "--force-stale");
  console.log(`made ${join(outDir, outName)}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
