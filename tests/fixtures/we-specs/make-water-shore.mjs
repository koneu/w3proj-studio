// Makes water-shore-d<D>.w3x for comparing the shore waves of every corner pattern against the World Editor, from
// flat.w3x (the editor's own new 64x64 Lordaeron Summer map, level 2, height 0):
//
//   node tests/fixtures/we-specs/make-water-shore.mjs <w3proj cli> <game folder> [out folder] [--depth D]
//
// --depth D makes the water D deep (default 100; 1..400). Sixteen patterns of corners with water (the others dry, level
// 0) stand 5 corners apart in four rows of four (corner coordinates, x east, y north; the world is (corner - 32) * 128),
// the first pattern's lower-left corner at (22, 22), each pattern's offsets from its lower-left corner, in row-by-row
// order from the south-west (so, the second row from the south starts at corner y 27):
//   a single corner; two side by side (west-east, south-north); two diagonal (rising, falling); three (an L missing the
//   north-east, north-west, south-west, south-east corner); a 2x2 block; a line of three (west-east, south-north); a 3x3
//   block; 3x2 and 2x3 blocks; a plus. The out folder is target/water-shore of the checkout by default.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

/** The sixteen patterns: corner offsets (x east, y north) of the corners with water. */
export const PATTERNS = [
  [[0, 0]],
  [[0, 0], [1, 0]],
  [[0, 0], [0, 1]],
  [[0, 0], [1, 1]],
  [[0, 1], [1, 0]],
  [[0, 0], [1, 0], [0, 1]],
  [[0, 0], [1, 0], [1, 1]],
  [[1, 0], [0, 1], [1, 1]],
  [[0, 0], [0, 1], [1, 1]],
  [[0, 0], [1, 0], [0, 1], [1, 1]],
  [[0, 0], [1, 0], [2, 0]],
  [[0, 0], [0, 1], [0, 2]],
  [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1], [0, 2], [1, 2], [2, 2]],
  [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1]],
  [[0, 0], [1, 0], [0, 1], [1, 1], [0, 2], [1, 2]],
  [[1, 0], [0, 1], [1, 1], [2, 1], [1, 2]],
];
/** The corner (x, y) of the first pattern's lower-left corner and the distance between patterns. */
export const ORIGIN = 22, STEP = 5;
/** The corners with water of all patterns, as "x,y" keys. */
export function waterCorners() {
  const set = new Set();
  PATTERNS.forEach((p, k) => {
    const bx = ORIGIN + (k % 4) * STEP, by = ORIGIN + Math.floor(k / 4) * STEP;
    for (const [dx, dy] of p) set.add(`${bx + dx},${by + dy}`);
  });
  return set;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--depth");
  const depth = at >= 0 ? argv.splice(at, 2)[1] : undefined;
  const [cli, game, outArg] = argv.slice(0, 3).map((p) => (p ? resolve(p) : p));
  requireFresh(cli, "cli"); // refuses a stale binary (--allow-stale / W3_ALLOW_STALE=1 overrides)
  if (!game || (depth !== undefined && !(/^\d+$/.test(depth) && +depth >= 1 && +depth <= 400))) {
    console.error("usage: make-water-shore.mjs <w3proj cli> <game folder> [out folder] [--depth 1-400]");
    process.exit(2);
  }
  const outDir = outArg || resolve(here, "..", "..", "..", "target", "water-shore");
  const run = (...args) => {
    const r = spawnSync(cli, args, { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  };
  const N = 65;
  const rows = (f, sep = "") => Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_, x) => f(x, N - 1 - r)).join(sep));
  // the surface is the stored level less 89.6, so a level of 89.6 + D is D deep over ground 0
  const LEVEL = 89.6 + Number(depth ?? 100);
  const wet = waterCorners();
  const lake = (x, y) => (wet.has(`${x},${y}`) ? LEVEL : 0);

  const scratch = mkdtempSync(join(tmpdir(), "we-specs-water-shore-"));
  try {
    const dir = join(scratch, "map");
    run("unpack", join(here, "flat.w3x"), dir, "--game", game);
    // An unpack writes the terrain split (map/terrain/); this script edits the single file.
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
    mkdirSync(outDir, { recursive: true });
    const outFile = join(outDir, `water-shore-d${depth ?? 100}.w3x`);
    run("pack", "--keep-objects", dir, "-o", outFile, "--force-stale");
    console.log(`made ${outFile}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
