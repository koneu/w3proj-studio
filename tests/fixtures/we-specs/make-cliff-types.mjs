// Maps for finding which corner of a cliff tile gives its cliff type, and what a type number past the list (or 15)
// draws as, in the World Editor's terrain view (branch fix-cliff-type-rules), from flat.w3x (the editor's own new
// 64x64 Lordaeron Summer map, ground level 2):
//
//   node tests/fixtures/we-specs/make-cliff-types.mjs <w3proj cli> <game folder> <out folder> [variant…]
//
// Each variant is <out>/ct-<variant>.w3x. Every corner holds cliff type 15 (the editor's "none") unless a feature
// below sets it; the cliff list is CLdi CLgr COrd CWsn (0 dirt, 1 grass, 2 Outland abyss, 3 snow) unless a variant
// says otherwise. Features, by corner (x east, y north; world = -4096 + 128 corner):
//   plateau  corners x0..x1, y0..y1 one layer up; `top` the type of its raised corners' outer ring (the inside keeps
//            15, as 32a), `ring` the type of the ring of low corners round it
//   pin      one corner a layer up (or down: a pit) with the nine corners of its 3x3 block typed `labels` (row by row
//            from the south-west), so each of its four cliff tiles holds four different types in another order
//   mark     one corner's type; raise  corners x0..x1, y0..y1 to `layer` with type `type` (a second level)
// What the editor drew (we-drive SD, 2026-12-05) is held in app/src/lib/terrain/cliffs.test.ts (cliffTileType) and
// app/src/builtin/terrain-viewer/cliffs.test.ts (planCliffs' ground and upper tiles).
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const [cli, game, outDir] = process.argv.slice(2, 5).map((p) => (p ? resolve(p) : p));
if (!outDir) { console.error("usage: make-cliff-types.mjs <w3proj cli> <game folder> <out folder> [variant…]"); process.exit(2); }
requireFresh(cli, "cli");
const env = { ...process.env, W3PROJ_GAME: game };
const run = (...args) => {
  const r = spawnSync(cli, args, { env, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
};

// The latin labelling: each of the pin's four tiles has types 0..3, once each, in another corner.
const LATIN = [0, 1, 0, 2, 3, 2, 0, 1, 0];
const plateau = (x0, y0, x1, y1, top, ring = top) => ({ kind: "plateau", x0, y0, x1, y1, top, ring });
const pin = (x, y, layer = 3, labels = LATIN) => ({ kind: "pin", x, y, layer, labels });
/** One corner of cliff type `type`. */
const mark = (x, y, type) => ({ kind: "mark", x, y, type });
// A raised pin whose 3x3 block holds 15, with corners [dx, dy, type] round it (offsets from the pin).
const pinWith = (x, y, marks) => [pin(x, y, 3, Array(9).fill(15)), ...marks.map(([dx, dy, t]) => mark(x + dx, y + dy, t))];
// A 3x3 plateau (raised x0..x0+2, y0..y0+2, all 15) with one corner of type 1 at (dx, dy) from the bottom-left
// corner of its west column's second tile (corner x0-1, y0).
const probe = (x0, y0, dx, dy) => [plateau(x0, y0, x0 + 2, y0 + 2, 15), mark(x0 - 1 + dx, y0 + dy, 1)];

/** Variant → { features, cliffs? (the cliff list), ground? (a ground list of its own: custom tilesets 1) }. */
const VARIANTS = {
  // a: the corner question (pins and pits), an all-15 plateau alone, 32a's row (abyss plateau, two corners, all-15).
  a: { features: [
    pin(20, 42), pin(26, 42, 1), pin(32, 42, 3, [3, 2, 3, 1, 0, 1, 3, 2, 3]), pin(38, 42, 1, [3, 2, 3, 1, 0, 1, 3, 2, 3]),
    plateau(44, 40, 48, 44, 15),
    plateau(16, 26, 20, 30, 2), plateau(24, 26, 28, 30, 15), plateau(32, 26, 36, 30, 15),
    plateau(40, 26, 44, 30, 15), plateau(48, 26, 52, 30, 2),
  ] },
  // b: single type-1 corners at offsets from an all-15 plateau's west column (row 40); a grass plateau west, north,
  // south (snow) and east of all-15 ones; a plateau of type 7, past the list (row 24).
  b: { features: [
    ...probe(8, 40, -1, 0), ...probe(16, 40, -2, 0), ...probe(24, 40, -3, 0), ...probe(32, 40, -2, -1),
    ...probe(40, 40, -2, 1), ...probe(48, 40, -1, -1), ...probe(56, 40, -1, 1),
    plateau(8, 24, 10, 26, 1), plateau(14, 24, 16, 26, 15),
    plateau(26, 24, 28, 26, 15), plateau(26, 30, 28, 32, 1), plateau(26, 18, 28, 20, 3),
    plateau(40, 24, 42, 26, 15), plateau(46, 24, 48, 26, 1),
    plateau(54, 24, 56, 26, 7),
  ] },
  // c: pins whose 3x3 block holds 15, with type 1 (grass) and 3 (snow) corners round them (offsets from the pin);
  // row 24: a plateau of type 7 with a grass corner two west of its west column, an all-15 one with a 7 one west and
  // a grass corner two west.
  c: { features: [
    ...pinWith(8, 40, [[-3, -3, 1]]), ...pinWith(16, 40, [[-2, 2, 1]]),
    ...pinWith(24, 40, [[-3, -1, 1], [-2, -1, 3]]), ...pinWith(32, 40, [[-2, -1, 1], [-3, -1, 3]]),
    ...pinWith(40, 40, [[-1, -3, 1], [-1, -2, 3]]), ...pinWith(48, 40, [[-1, -2, 1], [-1, -3, 3]]),
    ...pinWith(56, 40, [[-3, 1, 1], [1, -3, 3]]),
    plateau(10, 24, 12, 26, 7, 7), mark(7, 25, 1),
    plateau(22, 24, 24, 26, 15), mark(20, 25, 7), mark(19, 25, 1),
    ...pinWith(36, 24, [[-2, -1, 1], [1, -1, 3]]), ...pinWith(48, 24, [[-1, -2, 1], [-1, 1, 3]]),
  ] },
  // d: which of a 15 tile's own corners comes first: pins with two typed corners of their 3x3 block (offsets from
  // the pin), and two pins with corners of the 5x5 round a tile's bottom-left corner.
  d: { features: [
    ...pinWith(12, 40, [[0, -1, 1], [-1, 0, 3]]), ...pinWith(24, 40, [[0, -1, 3], [0, 0, 1]]),
    ...pinWith(36, 40, [[-1, 0, 1], [0, 0, 3]]), ...pinWith(48, 40, [[-2, 1, 1], [0, -3, 3]]),
    ...pinWith(12, 24, [[1, 0, 1], [0, 1, 3]]), ...pinWith(24, 24, [[1, 1, 1], [1, 0, 3]]),
    ...pinWith(36, 24, [[1, 1, 3], [0, 1, 1]]), ...pinWith(48, 24, [[-3, 0, 1], [-1, 2, 3]]),
  ] },
  // e: the abyss cliff with its ground (Oaby) and upper tile (Osmb) in the ground list: abyss plateaus as 32a's P14 at
  // x 16..20 and 28..32, a grass one at 40..44 (y 26..30); a two-level abyss plateau (x 20..28, y 38..46, its middle
  // x 23..25, y 41..43 a level higher)
  e: { ground: "Ldrt Ldro Ldrg Lrok Lgrs Lgrd Oaby Osmb", features: [
    plateau(16, 26, 20, 30, 2), plateau(28, 26, 32, 30, 2), plateau(40, 26, 44, 30, 1),
    plateau(20, 38, 28, 46, 2), { kind: "raise", x0: 23, y0: 41, x1: 25, y1: 43, layer: 4, type: 2 },
  ] },
  // f: Barrens cliffs on Lordaeron, the ground list holding the grass cliff's tile (Bgrr) but not the desert's (Bdsr):
  // a desert plateau (x 16..20), a grass one (28..32) and a two-level desert one (40..48, its middle a level higher)
  f: { ground: "Ldrt Ldro Ldrg Lrok Lgrs Lgrd Bgrr", cliffs: "CBde CBgr CLdi", features: [
    plateau(16, 26, 20, 30, 0), plateau(28, 26, 32, 30, 1),
    plateau(40, 24, 48, 32, 0), { kind: "raise", x0: 43, y0: 27, x1: 45, y1: 29, layer: 4, type: 0 },
  ] },
  // g (we-compare cliff-type-save): where the bottom-left rule and cliffTileType disagree, for what a save writes. The
  // ground list without Oaby and Ysqd (custom tilesets 1); an all-15 plateau (x 24..26, y 30..32) with an abyss corner
  // two west of its west column (21, 31): its west column is COrd; a pin (40, 30) whose 3x3 holds 15 but its top
  // middle corner (40, 31) the city cliff CYsq (CityCliffs models): its two north tiles are CYsq. By the bottom-left
  // corner every cliff tile is CLdi.
  g: { ground: "Ldrt Ldro Ldrg Lrok Lgrs Lgrd", cliffs: "CLdi CLgr COrd CYsq", features: [
    plateau(24, 30, 26, 32, 15), mark(21, 31, 2), ...pinWith(40, 30, [[0, 1, 3]]),
  ] },
};

function edit(dir, { features, cliffs = "CLdi CLgr COrd CWsn", ground }) {
  const N = 65;
  const layer = Array.from({ length: N * N }, () => 2), type = Array.from({ length: N * N }, () => 15);
  for (const f of features) {
    if (f.kind === "plateau") {
      for (let y = f.y0 - 1; y <= f.y1 + 1; y++) for (let x = f.x0 - 1; x <= f.x1 + 1; x++) {
        const inside = x >= f.x0 && x <= f.x1 && y >= f.y0 && y <= f.y1;
        const edge = inside && (x === f.x0 || x === f.x1 || y === f.y0 || y === f.y1);
        if (inside) layer[y * N + x] = 3;
        if (!inside) type[y * N + x] = f.ring;
        else if (edge) type[y * N + x] = f.top;
      }
    } else if (f.kind === "raise") {
      for (let y = f.y0; y <= f.y1; y++) for (let x = f.x0; x <= f.x1; x++) { layer[y * N + x] = f.layer; type[y * N + x] = f.type; }
    } else if (f.kind === "mark") {
      type[f.y * N + f.x] = f.type;
    } else {
      layer[f.y * N + f.x] = f.layer;
      for (let j = 0; j < 9; j++) type[(f.y - 1 + Math.floor(j / 3)) * N + f.x - 1 + (j % 3)] = f.labels[j];
    }
  }
  const rows = (arr) => Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_, x) => arr[(N - 1 - r) * N + x].toString(16)).join(""));
  const sections = { layer: rows(layer), "cliff-texture": rows(type) };
  const w3e = join(dir, "map", "war3map.w3e.txt");
  const lines = readFileSync(w3e, "utf8").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\[([a-z-]+)\]/.exec(lines[i]);
    if (m && m[1] in sections) {
      out.push(`[${m[1]}]`, ...sections[m[1]]);
      while (i + 1 < lines.length && lines[i + 1] !== "" && !lines[i + 1].startsWith("[")) i++;
      continue;
    }
    if (/^cliffs /.test(lines[i])) { out.push(`cliffs ${cliffs}`); continue; }
    if (ground && /^ground /.test(lines[i])) { out.push(`ground ${ground}`); continue; }
    if (ground && /^custom-tilesets /.test(lines[i])) { out.push("custom-tilesets 1"); continue; }
    out.push(lines[i]);
  }
  writeFileSync(w3e, out.join("\n"));
}

const asked = process.argv.slice(5).filter((a) => !a.startsWith("--"));
const bad = asked.filter((a) => !(a in VARIANTS));
if (bad.length) { console.error(`unknown variant ${bad.join(", ")} (known: ${Object.keys(VARIANTS).join(", ")})`); process.exit(2); }
const scratch = mkdtempSync(join(tmpdir(), "we-cliff-types-"));
try {
  const base = join(scratch, "flat");
  run("unpack", join(here, "flat.w3x"), base, "--game", game);
  if (existsSync(join(base, "map", "terrain", "terrain.json"))) run("terrain", "merge", base);
  mkdirSync(outDir, { recursive: true });
  for (const v of asked.length ? asked : Object.keys(VARIANTS)) {
    const dir = join(scratch, v);
    cpSync(base, dir, { recursive: true });
    edit(dir, VARIANTS[v]);
    run("pack", "--keep-objects", dir, "-o", join(outDir, `ct-${v}.w3x`), "--force-stale");
    console.log(`made ${join(outDir, `ct-${v}.w3x`)}`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
