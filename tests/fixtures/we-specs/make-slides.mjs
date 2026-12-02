// Makes slides.w3x for the slide and collapse pictures (bugs.md "AutumnLeaves' ramp-lift slope"): flat.w3x (the World
// Editor's own new 64x64 map, level 2) with a plateau two cliff levels up (level 4), corners x 25..39, y 25..37, Grass
// Cliff on its cliff corners, and on two faces a slide and a collapse with the same pathing texture each, all of them
// fitting the face (specialfit.ts): east face (tiles x 39) YCg4 at y 27 and YCp4 at y 32, west face (tiles x 24) YCg2
// at y 27 and YCp2 at y 32. The slide models span two levels (z 0..258), as AutumnLeaves' YCg2/YCg4 at tiles 18,31 and
// 20,31 beside its narrow layer-7 pillar.
//
//   node tests/fixtures/we-specs/make-slides.mjs <w3proj cli> <game folder> [out.w3x]
//
// A tile (x, y) is world -4096 + 128 x. Looks (we-drive `--look`, app-drive `--camera we:` the same): the east face
// from the east 960,-128,1400,330,70,180, the west face from the west -960,-128,1400,330,70,0, the east face from
// above 960,-128,1200.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const [cliArg, gameArg, outArg] = process.argv.slice(2);
const [cli, game] = [cliArg, gameArg].map((p) => (p ? resolve(p) : p));
if (!game) { console.error("usage: make-slides.mjs <w3proj cli> <game folder> [out.w3x]"); process.exit(2); }
requireFresh(cli, "cli");
const outFile = resolve(outArg ?? join(here, "..", "..", "..", "target", "slides", "slides.w3x"));
const run = (...args) => {
  const r = spawnSync(cli, args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
};
const N = 65, X0 = 25, X1 = 39, Y0 = 25, Y1 = 37;
const high = (x, y) => x >= X0 && x <= X1 && y >= Y0 && y <= Y1;
/** A corner of a tile with corners on both levels. */
const onCliff = (x, y) => [[0, 0], [-1, 0], [0, -1], [-1, -1]].some(([dx, dy]) => {
  const tx = x + dx, ty = y + dy;
  const q = [high(tx, ty), high(tx + 1, ty), high(tx, ty + 1), high(tx + 1, ty + 1)];
  return q.some(Boolean) && !q.every(Boolean);
});
/** A section's rows as the text keeps them: the top row (y = 64) first. */
const rows = (f) => Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_, x) => f(x, N - 1 - r)).join(""));
const scratch = mkdtempSync(join(tmpdir(), "we-slides-"));
try {
  const dir = join(scratch, "slides");
  run("unpack", join(here, "flat.w3x"), dir, "--game", game);
  // An unpack writes the terrain and placed objects split (map/terrain/); this script edits them as single files.
  if (existsSync(join(dir, "map", "terrain", "terrain.json"))) run("terrain", "merge", dir);
  const w3e = join(dir, "map", "war3map.w3e.txt");
  const lines = readFileSync(w3e, "utf8").split("\n");
  const sections = { layer: rows((x, y) => (high(x, y) ? "4" : "2")), "cliff-texture": rows((x, y) => (onCliff(x, y) ? "1" : "f")) };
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
  const dooFile = join(dir, "map", "war3map.doo.json");
  const doo = JSON.parse(readFileSync(dooFile, "utf8"));
  doo.specials = [
    { id: "YCg4", z: 0, x: 39, y: 27 }, { id: "YCp4", z: 0, x: 39, y: 32 },
    { id: "YCg2", z: 0, x: 24, y: 27 }, { id: "YCp2", z: 0, x: 24, y: 32 },
  ];
  writeFileSync(dooFile, JSON.stringify(doo, null, 1));
  run("rebuild", dir, "--only", "wpm,shd,minimap", "--game", game);
  run("pack", "--keep-objects", dir, "-o", outFile, "--force-stale");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
console.log(`made ${outFile}`);
