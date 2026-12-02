// A map for looking at two HD pictures beside the World Editor's: a PopcornFX torch and a Necropolis.
// Into <repo>/target/torch-necro/:
//   node tests/fixtures/we-specs/make-torch-necro.mjs <w3proj cli> <game folder>
//   torch-necro.w3x  flat.w3x (the editor's own new 64x64 Lordaeron Summer map, level 2 everywhere) with
//     a Lordaeron torch LOth at scale 2 at (-1024, 0) and one at scale 1 at (-1024, -512) (doodads),
//     a lamp post LOlp at (-1024, 512) (an HD model without PopcornFX: the control),
//     torches at the type's least and most scale, 0.8 at (-2112, 0) and 1.2 at (-1984, 0) (is the effect scaled?),
//     a Necropolis unpl of player 1 at (1024, 0) and a Lordaeron town hall htow of player 1 at (1024, -1024) (the
//     control building).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const [cli, game] = process.argv.slice(2, 4).map((p) => (p ? resolve(p) : p));
if (!game) { console.error("usage: make-torch-necro.mjs <w3proj cli> <game folder>"); process.exit(2); }
requireFresh(cli, "cli");
const env = { ...process.env, W3PROJ_GAME: game };
const run = (...args) => {
  const r = spawnSync(cli, args, { env, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout;
};
const doodad = (k, id, x, y, scale) => ({
  id, variation: 0, position: [x, y, 0], angle: (270 * Math.PI) / 180, scale: [scale, scale, scale], skinId: id,
  preFlags: 4294967295, flags: 2, life: 100, itemTable: -1, itemSets: [], editorId: 4294967295, trailer: [k, 0, 0], extras: [],
});
const DOODADS = [["LOth", -1024, 0, 2], ["LOth", -1024, -512, 1], ["LOlp", -1024 + 32, 512 + 32, 1], ["LOth", -2112, 0, 0.8], ["LOth", -1984, 0, 1.2]];
const UNITS = [["unpl", 1024, 0], ["htow", 1024, -1024]];

const final = join(repo, "target", "torch-necro");
const out = `${final}.new`;
const scratch = mkdtempSync(join(tmpdir(), "we-specs-inputs-"));
try {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const dir = join(scratch, "map");
  run("unpack", join(here, "flat.w3x"), dir, "--game", game);
  if (existsSync(join(dir, "map", "terrain", "terrain.json"))) run("terrain", "merge", dir);
  const map = join(dir, "map");
  const dooFile = join(map, "war3map.doo.json");
  const doo = JSON.parse(readFileSync(dooFile, "utf8"));
  doo.doodads = DOODADS.map(([id, x, y, s], k) => doodad(k, id, x, y, s));
  writeFileSync(dooFile, JSON.stringify(doo, null, 1));
  const unitsFile = join(map, "war3mapUnits.doo.json");
  const units = JSON.parse(readFileSync(unitsFile, "utf8"));
  const template = units.units[0];
  for (const [i, [id, x, y]] of UNITS.entries()) {
    units.units.push({ ...template, id, skinId: id, position: [x, y, 0], angle: (270 * Math.PI) / 180, scale: [1, 1, 1], player: 0, editorId: i + 1, trailer: [0, 0] });
  }
  writeFileSync(unitsFile, JSON.stringify(units, null, 2));
  run("rebuild", dir, "--only", "wpm,shd,minimap", "--game", game);
  run("pack", "--keep-objects", dir, "-o", join(out, "torch-necro.w3x"), "--force-stale");
  rmSync(final, { recursive: true, force: true });
  renameSync(out, final);
  console.log(`made ${join(final, "torch-necro.w3x")}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
