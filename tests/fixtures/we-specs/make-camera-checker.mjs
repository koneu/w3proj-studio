// Makes a checkerboard map for fitting the World Editor's camera to Studio's (branch feat/hd-water-cube):
//
//   node tests/fixtures/we-specs/make-camera-checker.mjs <w3proj cli> <game folder> <out.w3x>
//
// flat.w3x's dry, flat ground in Lordaeron's first tile (Ldrt, brown) and fifth (Lgrs, green), in cells of 4 corners
// (512 units) like a chess board, the corner (0, 0) at a cell's corner: the cell edges are straight lines on the ground
// at known world positions, in a game-view picture of the editor and of Studio alike.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const [cli, game, out] = process.argv.slice(2, 5).map((p) => (p ? resolve(p) : p));
if (!out) { console.error("usage: make-camera-checker.mjs <w3proj cli> <game folder> <out.w3x>"); process.exit(2); }
requireFresh(cli, "cli");
const run = (...args) => {
  const r = spawnSync(cli, args, { encoding: "utf8", env: { ...process.env, W3PROJ_GAME: game } });
  if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout;
};
const scratch = mkdtempSync(join(tmpdir(), "we-camera-checker-"));
try {
  const dir = join(scratch, "map");
  run("unpack", join(here, "flat.w3x"), dir);
  if (existsSync(join(dir, "map", "terrain", "terrain.json"))) run("terrain", "merge", dir);
  const w3i = join(dir, "map", "war3map.w3i.json");
  const info = JSON.parse(readFileSync(w3i, "utf8"));
  info.tileset = "L";
  writeFileSync(w3i, JSON.stringify(info));
  const file = join(dir, "map", "war3map.w3e.txt");
  const lines = readFileSync(file, "utf8").split("\n");
  const set = (prefix, to) => {
    const at = lines.findIndex((l) => l.startsWith(prefix));
    if (at < 0) throw new Error(`no "${prefix}" line in the w3e text`);
    lines[at] = to;
  };
  set("tileset ", "tileset L");
  set("custom-tilesets ", "custom-tilesets 1");
  set("ground ", "ground Ldrt Ldro Ldrg Lrok Lgrs Lgrd");
  const at = lines.findIndex((l) => l.startsWith("[texture]"));
  let end = at + 1;
  while (end < lines.length && !lines[end].startsWith("[")) end++;
  // Rows north first; 65 corners across, the middle (32) the corner (0, 0): cells from there in 4s.
  const rows = Array.from({ length: 65 }, (_, row) => {
    const y = 64 - row; // corner row from the south
    return Array.from({ length: 65 }, (_, x) => ((Math.floor(x / 4) + Math.floor(y / 4)) % 2 ? "4" : "0")).join("");
  });
  lines.splice(at, end - at, "[texture]", ...rows, "");
  writeFileSync(file, lines.join("\n"));
  run("pack", "--keep-objects", dir, "-o", out, "--force-stale");
  console.log(`wrote ${out}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
