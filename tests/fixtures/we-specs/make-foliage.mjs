// Makes small maps for measuring the HD ground foliage (View > Foliage) from flat.w3x (the World Editor's own new
// 64x64 Lordaeron Summer map, level 2 everywhere, Ldrt everywhere):
//
//   node tests/fixtures/we-specs/make-foliage.mjs <w3proj cli> <game folder> <out.w3x> [options]
//
// Options (repeatable; corner coordinates, x from the west, y from the south, 0..64, both ends included):
//   --tile T:x0,y0,x1,y1    ground tile T (an index into flat.w3x's list: 0 Ldrt, 1 Ldro, 2 Ldrg, 3 Lrok, 4 Lgrs,
//                           5 Lgrd) on those corners
//   --height H:x0,y0,x1,y1  ground height H (stored quarter units over the layer) on those corners
//   --slope DH:x0,y0,x1,y1  the height rises by DH stored units a corner column, from x0 on, over those corners
//   --slopey DH:x0,y0,x1,y1 the same along y: DH a corner row, from y0 on
//   --layer L:x0,y0,x1,y1   cliff layer L (flat.w3x stands at 2) on those corners
//   --water x0,y0,x1,y1     water at the stored level 512 (surface 38.4) and the water flag on those corners
//   --blight x0,y0,x1,y1    the blight flag on those corners
//   --variation V           every corner's ground variation V (default: flat.w3x's own)
//   --ground A,B,…          the map's ground tile list instead of flat.w3x's (custom tilesets on; tiles of other
//                           tilesets are allowed): the indices of --tile point into it
// World coordinates of corner (x, y): (-4096 + 128 x, -4096 + 128 y).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const [cli, game, out] = args.slice(0, 3).map((p) => (p ? resolve(p) : p));
if (!out) { console.error("usage: make-foliage.mjs <w3proj cli> <game folder> <out.w3x> [--tile T:x0,y0,x1,y1 …]"); process.exit(2); }
requireFresh(cli, "cli"); // refuses a stale binary (--allow-stale / W3_ALLOW_STALE=1 overrides)
const N = 65;
const ops = [];
let variation = null, ground = null;
for (let i = 3; i < args.length; i++) {
  const a = args[i];
  const v = args[++i] ?? "";
  if (a === "--variation") { variation = Number(v); continue; }
  if (a === "--ground") { ground = v.split(","); continue; }
  const kind = a.replace(/^--/, "");
  if (!["tile", "height", "slope", "slopey", "layer", "water", "blight"].includes(kind)) { console.error(`make-foliage.mjs: unknown option ${a}`); process.exit(2); }
  const [val, rect] = kind === "water" || kind === "blight" ? [0, v] : v.split(":");
  const r = (rect ?? "").split(",").map(Number);
  if (r.length !== 4 || r.some((n) => !Number.isInteger(n) || n < 0 || n >= N) || !Number.isFinite(Number(val))) {
    console.error(`make-foliage.mjs: ${a} wants VALUE:x0,y0,x1,y1 of corners 0..64, got ${v}`); process.exit(2);
  }
  ops.push({ kind, val: Number(val), x0: Math.min(r[0], r[2]), y0: Math.min(r[1], r[3]), x1: Math.max(r[0], r[2]), y1: Math.max(r[1], r[3]) });
}
const run = (...a) => {
  const r = spawnSync(cli, a, { encoding: "utf8", env: { ...process.env, W3PROJ_GAME: game } });
  if (r.status !== 0) throw new Error(`w3proj ${a.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout;
};
const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ+/";
// Grids indexed [y][x] with y from the south; written north first.
const grid = (v) => Array.from({ length: N }, () => new Array(N).fill(v));
const height = grid(0), texture = grid(0), layer = grid(2), water = grid(0), flags = grid(0);
for (const o of ops) {
  for (let y = o.y0; y <= o.y1; y++) for (let x = o.x0; x <= o.x1; x++) {
    if (o.kind === "tile") texture[y][x] = o.val;
    else if (o.kind === "height") height[y][x] = o.val;
    else if (o.kind === "slope") height[y][x] += o.val * (x - o.x0);
    else if (o.kind === "slopey") height[y][x] += o.val * (y - o.y0);
    else if (o.kind === "layer") layer[y][x] = o.val;
    else if (o.kind === "blight") flags[y][x] |= 2;
    else { water[y][x] = 512; flags[y][x] |= 4; }
  }
}
const numRows = (g) => Array.from({ length: N }, (_, r) => g[N - 1 - r].join(" "));
const charRows = (g) => Array.from({ length: N }, (_, r) => g[N - 1 - r].map((v) => DIGITS[v]).join(""));
const scratch = mkdtempSync(join(tmpdir(), "we-specs-inputs-"));
try {
  const dir = join(scratch, "map");
  run("unpack", join(here, "flat.w3x"), dir);
  // An unpack writes the terrain and placed objects split (map/terrain/); this script edits them as single files.
  if (existsSync(join(dir, "map", "terrain", "terrain.json"))) run("terrain", "merge", dir);
  const file = join(dir, "map", "war3map.w3e.txt");
  const lines = readFileSync(file, "utf8").split("\n");
  const section = (name, rows) => {
    const at = lines.findIndex((l) => l.startsWith(`[${name}]`));
    if (at < 0) throw new Error(`no [${name}] section`);
    let end = at + 1;
    while (end < lines.length && !lines[end].startsWith("[")) end++;
    lines.splice(at, end - at, `[${name}]`, ...rows, "");
  };
  if (ground) {
    if (ground.length > 16 || ground.some((id) => !/^[A-Za-z]{4}$/.test(id))) throw new Error(`--ground wants up to 16 tile ids, got ${ground.join(",")}`);
    const set = (prefix, to) => { const at = lines.findIndex((l) => l.startsWith(prefix)); if (at < 0) throw new Error(`no "${prefix}" line`); lines[at] = to; };
    set("custom-tilesets ", "custom-tilesets 1");
    set("ground ", `ground ${ground.join(" ")}`);
    // The w3i's flag 0x0008 follows the w3e's custom tilesets flag, as the editor's save leaves it (tilesetflag.ts).
    const w3i = join(dir, "map", "war3map.w3i.json");
    const info = JSON.parse(readFileSync(w3i, "utf8"));
    info.flags = (info.flags | 0x0008) >>> 0;
    writeFileSync(w3i, JSON.stringify(info));
  }
  section("height", numRows(height));
  section("water", numRows(water));
  section("texture", charRows(texture));
  section("layer", charRows(layer));
  section("flags", charRows(flags));
  if (variation !== null) section("variation", charRows(grid(variation)));
  writeFileSync(file, lines.join("\n"));
  run("pack", "--keep-objects", dir, "-o", out, "--force-stale");
  console.log(`${out}: ${ops.length} edits`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
