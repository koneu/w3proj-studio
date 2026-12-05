// Makes target/doodad-varcolor/doodad-varcolor.w3x for test.md "Doodad variation colours from object data": flat.w3x
// (the World Editor's own new 64x64 Lordaeron Summer map) with the Rock Chunks LRrk (10 variations) changed in the map's
// object data: Tinting Color dvr1/dvg1/dvb1 at level 1 green (0,255,0), at level 2 red (255,0,0), level 3 left as the
// game's. Three of them placed at y 0, x -256 (variation 0), 0 (variation 1) and 256 (variation 2): which one the editor
// draws green and which red says which variation a level colours (Studio: level n colours variation n - 1,
// terrain-viewer/objects.ts withObjectArt). Look with we-drive `--look 0,0,900` and app-drive `--camera we:0,0,900`.
//
//   node tests/fixtures/we-specs/make-doodad-varcolor.mjs <w3proj cli> <game folder> [--out DIR] [--allow-stale]
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const [cli, game] = argv.slice(0, 2).map((p) => (p ? resolve(p) : p));
if (!game) { console.error("usage: make-doodad-varcolor.mjs <w3proj cli> <game folder> [--out DIR]"); process.exit(2); }
requireFresh(cli, "cli");
let out = resolve(here, "..", "..", "..", "target", "doodad-varcolor");
for (let i = 2; i < argv.length; i++) {
  if (argv[i] === "--out" && argv[i + 1] !== undefined) out = resolve(argv[++i]);
  else if (argv[i] !== "--allow-stale") { console.error(`unknown argument ${argv[i]}`); process.exit(2); }
}
const run = (...args) => {
  const r = spawnSync(cli, args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
};
const colour = (level, [r, g, b]) => [["dvr1", r], ["dvg1", g], ["dvb1", b]].map(([field, value]) => ({ field, type: "int", value, level, data: 0 }));

const scratch = mkdtempSync(join(tmpdir(), "we-doodad-varcolor-"));
try {
  const dir = join(scratch, "map");
  run("unpack", join(here, "flat.w3x"), dir, "--game", game);
  // An unpack writes the terrain and placed objects split (map/terrain/); this script edits them as single files.
  if (existsSync(join(dir, "map", "terrain", "terrain.json"))) run("terrain", "merge", dir);
  writeFileSync(join(dir, "map", "war3map.w3d.json"), JSON.stringify({ format: "w3proj.objects/1", version: 3,
    original: [{ base: "LRrk", mods: [...colour(1, [0, 255, 0]), ...colour(2, [255, 0, 0])] }], custom: [] }, null, 2));
  const file = join(dir, "map", "war3map.doo.json");
  const doc = JSON.parse(readFileSync(file, "utf8"));
  for (const variation of [0, 1, 2]) doc.doodads.push({
    id: "LRrk", variation, position: [-256 + variation * 256, 0, 0], angle: Math.fround(4.7124), scale: [1.5, 1.5, 1.5], skinId: "LRrk",
    preFlags: 4294967295, flags: 2, life: 100, itemTable: -1, itemSets: [], editorId: 4294967295, trailer: [doc.doodads.length, 0, 0], extras: [] });
  writeFileSync(file, JSON.stringify(doc, null, 2));
  mkdirSync(out, { recursive: true });
  run("pack", "--keep-objects", dir, "-o", join(out, "doodad-varcolor.w3x"), "--force-stale");
  console.log(join(out, "doodad-varcolor.w3x"));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
