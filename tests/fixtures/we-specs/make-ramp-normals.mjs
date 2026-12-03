// Makes ramp-normals.w3x for comparing the light on ramps with the World Editor's (lit over unlit; the ramp corners'
// normals, w3e.ts cornerNormal), from flat.w3x (the World Editor's own new 64x64 Lordaeron Summer map: ground 0 on
// level 2; playable corners x 6..58, y 8..60):
//
//   node tests/fixtures/we-specs/make-ramp-normals.mjs <w3proj cli> <game folder> [out file] [--sun S --amb A --tilt D --toward west|south --shadow I] [--across U]
//
// With --sun the map lights itself (war3map.w3l, both slots) by one sun of intensity S and ambient A, D degrees from
// straight down towards the west (default) or south, shadow intensity I (lightmodel.mjs); without, the tileset's light.
// With --across the ground round both walls rises north by U a tile (the ramps lie across a slope; the planes as they are).
//
// Two north-south walls with a ramp through each in every band of rows, and between them plain planes:
//   wall A  corners x <= 16 one level up; a ramp down to the east over corner columns 16 (upper level), 17 (lower level,
//           the lifted middle) and 18 (lower level)
//   wall B  corners x >= 48 one level up; a ramp down to the west over columns 48, 47 (middle) and 46
//   planes  x 24..30 a plane falling east, x 34..40 one falling west, by `plane` a tile
// Band k (k = 0..6) is rows y 9 + 7k .. 15 + 7k; the ramp corners are its rows 10 + 7k .. 14 + 7k (5 corners, 4 tiles).
// In each band the ground under wall A's ramp (and 4 tiles west, 6 east of it) is a plane rising east by `ramp` a tile
// (negative: falling while the ramp falls too); under wall B's the same mirrored (rising west by `ramp` a tile from
// column 48). Band 5's walls are levels 5 over 4.
// No doodads, no shadows (the map's shadow file stays flat.w3x's empty one).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";
import { lightFileName, lightMdl } from "./lightmodel.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const LIGHT_OPTS = ["--sun", "--amb", "--tilt", "--toward", "--shadow", "--across"];
const opt = (name, def) => { const i = args.indexOf(name); return i < 0 ? def : args[i + 1]; };
const [cli, game, outArg] = args.filter((a, i) => !a.startsWith("--") && !LIGHT_OPTS.includes(args[i - 1])).map((p) => resolve(p));
if (!game) { console.error("usage: make-ramp-normals.mjs <w3proj cli> <game folder> [out file] [--sun S --amb A --tilt D --toward west|south --shadow I] [--across U]"); process.exit(2); }
/** --across: the ground round the walls (x <= 22 and x >= 42, blending to none over two tiles towards the planes) rises
 *  north by U world units a tile, so every ramp lies on ground sloping across its climb. */
const ACROSS = Number(opt("--across", "0"));
/** --sun: the map gets its own lighting model (lightmodel.mjs) for both slots instead of the tileset's. */
const light = opt("--sun", null) === null ? null : {
  sun: Number(opt("--sun")), amb: Number(opt("--amb", "0")), tilt: Number(opt("--tilt", "0")), toward: opt("--toward", "west"), shadow: Number(opt("--shadow", "0")),
};
requireFresh(cli, "cli"); // refuses a stale binary (--allow-stale / W3_ALLOW_STALE=1 overrides)
const run = (...args) => {
  const r = spawnSync(cli, args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
};
const N = 65;
/** Per band: the ground's rise a tile under the ramps (away from wall A eastward, from wall B westward), the planes'
 *  fall a tile, and the walls' lower level. */
export const BANDS = [
  { ramp: 0, plane: 32, low: 2 },
  { ramp: -83.5, plane: 64, low: 2 },
  { ramp: -40, plane: 96, low: 2 },
  { ramp: 64, plane: 128, low: 2 },
  { ramp: 32, plane: 192, low: 2 },
  { ramp: 0, plane: 16, low: 4 },
  { ramp: -128, plane: 48, low: 2 },
];
const WA = 16, WB = 48;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const bandOf = (j) => clamp(Math.floor((j - 9) / 7), 0, BANDS.length - 1);
/** Ground height (world units, the level not counted) of corner (i, j). */
const ground = (i, j) => {
  const b = BANDS[bandOf(j)];
  // 0 between the planes' tops (x 22..24 and 40..42); the planes make a valley 6 tiles deep.
  const across = ACROSS * (j - 32) * (clamp(24 - i, 0, 2) + clamp(i - 40, 0, 2)) / 2;
  return b.ramp * (clamp(i, WA - 4, WA + 6) - WA - 6) + b.ramp * (WB - clamp(i, WB - 6, WB + 4) - 6)
    - b.plane * (clamp(i, 24, 30) - 24) + b.plane * (clamp(i, 34, 40) - 34) + across;
};
const layer = (i, j) => BANDS[bandOf(j)].low + (i <= WA || i >= WB ? 1 : 0);
const ramp = (i, j) => {
  if (j < 9 || j > 9 + 7 * BANDS.length - 1) return false;
  const r = (j - 9) % 7;
  return r >= 1 && r <= 5 && (Math.abs(i - (WA + 1)) <= 1 || Math.abs(i - (WB - 1)) <= 1);
};

/** A section's rows as the text keeps them: the top row (y = 64) first. */
const rows = (f, sep = "") => Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_, i) => f(i, N - 1 - r)).join(sep));
/** A corner of a cell with corners on two levels or a ramp corner: the editor gives those a cliff texture. */
const onCliff = (i, j) => [[0, 0], [-1, 0], [0, -1], [-1, -1]].some(([di, dj]) => {
  const ti = i + di, tj = j + dj;
  if (ti < 0 || tj < 0 || ti + 1 >= N || tj + 1 >= N) return false;
  const cs = [[ti, tj], [ti + 1, tj], [ti, tj + 1], [ti + 1, tj + 1]];
  return new Set(cs.map(([a, b]) => layer(a, b))).size > 1 || cs.some(([a, b]) => ramp(a, b));
});

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = outArg ?? join(here, "ramp-normals.w3x");
  const scratch = mkdtempSync(join(tmpdir(), "we-specs-ramp-normals-"));
  try {
    const dir = join(scratch, "map");
    run("unpack", join(here, "flat.w3x"), dir, "--game", game);
    // An unpack writes the terrain and placed objects split (map/terrain/); this script edits them as single files.
    if (existsSync(join(dir, "map", "terrain", "terrain.json"))) run("terrain", "merge", dir);
    const w3e = join(dir, "map", "war3map.w3e.txt");
    const lines = readFileSync(w3e, "utf8").split("\n");
    // The text's height is the stored word less 0x2000 (a quarter world unit, the level not counted); its flags the
    // corner's high nibble (1: ramp).
    const sections = {
      height: rows((i, j) => String(Math.round(ground(i, j) * 4)), " "),
      layer: rows((i, j) => layer(i, j).toString(16)),
      flags: rows((i, j) => (ramp(i, j) ? "1" : "0")),
      "cliff-texture": rows((i, j) => (onCliff(i, j) ? "1" : "f")),
    };
    const text = [];
    for (let k = 0; k < lines.length; k++) {
      const m = /^\[([a-z-]+)\]/.exec(lines[k]);
      if (m && m[1] in sections) {
        text.push(`[${m[1]}]`, ...sections[m[1]]);
        while (k + 1 < lines.length && lines[k + 1] !== "" && !lines[k + 1].startsWith("[")) k++;
        continue;
      }
      text.push(lines[k]);
    }
    writeFileSync(w3e, text.join("\n"));
    if (light) {
      const m = (f) => join(dir, "map", f);
      const file = lightFileName(`rn-s${light.sun}-a${light.amb}-t${light.tilt}${light.toward}-i${light.shadow}`.replace(/[^a-z0-9.-]/gi, "_"));
      writeFileSync(m(file), lightMdl("RampLight", light));
      writeFileSync(m("war3map.imp.json"), JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [{ flags: 29, path: file }] }, null, 2));
      const w3l = JSON.parse(readFileSync(m("war3map.w3l.json"), "utf8"));
      Object.assign(w3l, { terrainModel: file, unitModel: file, terrainEnabled: 1, unitEnabled: 1 });
      writeFileSync(m("war3map.w3l.json"), JSON.stringify(w3l, null, 2));
    }
    run("rebuild", dir, "--only", "wpm,minimap", "--game", game);
    run("pack", "--keep-objects", dir, "-o", out, "--force-stale"); // the shadow file stays empty on purpose
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
