// Two maps for checking app-drive's `--camera we:` against the World Editor's own eye (branch fix-we-camera): the
// camera checker's flat ground (make-camera-checker.mjs: 512-unit cells whose edges are straight lines at known world
// positions) bare, and the same with tall doodads standing on it, so a picture of the one minus the other leaves the
// doodads alone (their top and bottom rows: upright heights) and the bare one gives the ground points.
//
//   node tests/fixtures/we-specs/make-we-eye.mjs <w3proj cli> <game folder> <out folder> [doodad id]
//
// <out>/we-eye-bare.w3x  the checker
// <out>/we-eye.w3x       the checker with the doodad (default COob, an obelisk; scale 1, facing 270) at every point of a
//                        staggered lattice: x = 400 i + 200 (j odd), y = 300 j, i -4..4, j -4..5 (rows 300 apart,
//                        shifted half a step, so a doodad in front doesn't cover the one behind it)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const [cli, game, outDir] = process.argv.slice(2, 5).map((p) => (p ? resolve(p) : p));
const id = process.argv[5] ?? "COob";
if (!outDir) { console.error("usage: make-we-eye.mjs <w3proj cli> <game folder> <out folder> [doodad id]"); process.exit(2); }
requireFresh(cli, "cli");
const env = { ...process.env, W3PROJ_GAME: game };
const run = (cmd, ...args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", env, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout;
};

/** The lattice's points (x, y). */
export const LATTICE = [];
for (let j = -4; j <= 5; j++) for (let i = -4; i <= 4; i++) LATTICE.push([400 * i + (j & 1 ? 200 : 0), 300 * j]);

mkdirSync(outDir, { recursive: true });
const bare = join(outDir, "we-eye-bare.w3x");
run(process.execPath, join(here, "make-camera-checker.mjs"), cli, game, bare);
const scratch = mkdtempSync(join(tmpdir(), "we-eye-"));
try {
  const dir = join(scratch, "map");
  run(cli, "unpack", bare, dir);
  if (existsSync(join(dir, "map", "terrain", "terrain.json"))) run(cli, "terrain", "merge", dir);
  const dooFile = join(dir, "map", "war3map.doo.json");
  const doo = JSON.parse(readFileSync(dooFile, "utf8"));
  doo.doodads = LATTICE.map(([x, y], k) => ({
    id, variation: 0, position: [x, y, 0], angle: (270 * Math.PI) / 180, scale: [1, 1, 1], skinId: id,
    preFlags: 4294967295, flags: 2, life: 100, itemTable: -1, itemSets: [], editorId: 4294967295, trailer: [k, 0, 0], extras: [],
  }));
  writeFileSync(dooFile, JSON.stringify(doo, null, 1));
  // No war3map.shd: the doodads' baked shadows would join the doodads in the difference of the pictures.
  run(cli, "rebuild", dir, "--only", "wpm,minimap", "--game", game);
  run(cli, "pack", "--keep-objects", dir, "-o", join(outDir, "we-eye.w3x"), "--force-stale");
  console.log(`wrote ${bare} and ${join(outDir, "we-eye.w3x")}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
