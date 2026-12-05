// Makes lamp-variation.w3x, the input map for measuring which variations the World Editor's SD view draws and its
// doodad palette places, for doodads whose SD art has fewer variation files than numVar says (the lantern post LOlp:
// numVar 6 in DoodadSkins.txt, but only LanternPost0 and 1 in the SD art; wheat LPwh: numVar 5, only Wheat0):
//
//   node tests/fixtures/we-compare/make-lamp-variation-input.mjs <w3proj cli> <out.w3x>
//
// From flat.w3x (the editor's own new 64x64 Lordaeron Summer map). A row of lantern posts, one per variation 0 to 5,
// at y 500 (x -640 to 640, 256 apart), and a row of wheat, variations 0 to 4, at y 0, seen by a camera object at
// 0, 0 from 2500. buildSteps: the variation 0 lamp box-selected and picked into the palette (Ctrl+P), then 12 clicks
// on bare ground at y -500 and -700 (the palette's Random Variation as it is: a --shot-screen shows it), the same for
// the variation 0 wheat at y -900.
//
// Measured (branch feat-night-ground-lights, 2026-12-05, we-drive --mode sd, slot 3; target/evidence/
// feat-night-ground-lights/variation): the editor's SD view draws the map's lantern posts of variations 2 to 5 as its
// checkered cube (0 and 1 as lamps), its wheat 0 to 4 all as wheat. Ctrl+P on the lamp: Place Random Variation is
// ticked, Variation 0. The 12 clicks saved LOlp variations 1 5 0 4 1 0 0 5 4 5 2 5: the editor places all six in SD,
// and draws 2 to 5 as cubes. The six wheat clicks saved 0 0 1 3 4 4. Studio already does the same (placement picks
// 0 to numVar - 1, a model not found is the cube; its picture of the editor's saved map in SD has the same ten cubes),
// so nothing was changed for it.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { addLookCameras, parseLook, resolveLook, terrainHead } from "../../../app/scripts/we-camera.mjs";
import { requireFresh } from "../../binfresh.mjs";
import { project } from "./make-doodad-pick-input.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const LOOK = { x: 0, y: 0, distance: 2500, rotation: 90 };
/** The placed rows: [id, variations, y]. */
export const ROWS = [["LOlp", 6, 500], ["LPwh", 5, 0]];
const xOf = (v) => -640 + 256 * v;
/** Where the clicks place: 6 a row, x -640 to 640. */
export const LAMP_CLICKS = [-500, -700].flatMap((y) => [0, 1, 2, 3, 4, 5].map((v) => [xOf(v), y]));
export const WHEAT_CLICKS = [0, 1, 2, 3, 4, 5].map((v) => [xOf(v), -950]);
const BARE = [900, 250];

const px = (p) => project(LOOK, p).join(",");

/** The editor's steps: the layer, the camera, then each type picked and placed. */
export function buildSteps() {
  const s = [["--key", "m"], ["--sleep", "500"], ["--click", "1396,177"], ["--sleep", "300"], ["--click", "1476,119"], ["--sleep", "2500"], ["--click", px(BARE)], ["--sleep", "500"], ["--key", "d"], ["--sleep", "300"]];
  const pick = ([x, y]) => {
    const a = px([x - 90, y + 80]), b = px([x + 90, y - 60]);
    s.push(["--click", px(BARE)], ["--sleep", "300"], ["--move", a], ["--sleep", "400"], ["--drag", `${a}:${b}@1200`], ["--sleep", "700"], ["--key", "ctrl+p"], ["--sleep", "1000"]);
  };
  const clickAt = (p) => s.push(["--move", px(p)], ["--sleep", "300"], ["--click", px(p)], ["--sleep", "400"]);
  pick([xOf(0), ROWS[0][2]]);
  s.push(["--shot-screen", "${OUT}/palette-lamp.png"]);
  for (const p of LAMP_CLICKS) clickAt(p);
  s.push(["--key", "Escape"], ["--sleep", "300"], ["--key", "Escape"], ["--sleep", "300"]);
  pick([xOf(0), ROWS[1][2]]);
  s.push(["--shot-screen", "${OUT}/palette-wheat.png"]);
  for (const p of WHEAT_CLICKS) clickAt(p);
  s.push(["--key", "Escape"], ["--sleep", "300"], ["--key", "Escape"], ["--sleep", "300"], ["--shot", "${OUT}/view.png"]);
  return s;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cli, out] = process.argv.slice(2).map((p) => (p ? resolve(p) : p));
  if (!out) { console.error("usage: make-lamp-variation-input.mjs <w3proj cli> <out.w3x>"); process.exit(2); }
  requireFresh(cli, "cli");
  const run = (...args) => {
    const r = spawnSync(cli, args, { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  };
  const scratch = mkdtempSync(join(tmpdir(), "we-compare-lampvar-"));
  try {
    const dir = join(scratch, "p");
    run("unpack", join(here, "..", "we-specs", "flat.w3x"), dir, "--game", "none");
    if (existsSync(join(dir, "map", "terrain", "terrain.json"))) run("terrain", "merge", dir);
    const map = join(dir, "map");
    const head = terrainHead(readFileSync(join(map, "war3map.w3e.txt"), "utf8"));
    const dooFile = join(map, "war3map.doo.json");
    const doo = JSON.parse(readFileSync(dooFile, "utf8"));
    doo.doodads = ROWS.flatMap(([id, n, y]) => Array.from({ length: n }, (_, v) => ({
      id, variation: v, position: [xOf(v), y, 0], angle: (270 * Math.PI) / 180, scale: [1, 1, 1], skinId: id, preFlags: 4294967295,
      flags: 2, life: 100, itemTable: -1, itemSets: [], editorId: 4294967295, trailer: [0, 0, 0], extras: [],
    })));
    writeFileSync(dooFile, JSON.stringify(doo, null, 1));
    const camerasFile = join(map, "war3map.w3c.json");
    const cameras = JSON.parse(readFileSync(camerasFile, "utf8"));
    cameras.cameras = [];
    writeFileSync(camerasFile, `${JSON.stringify(addLookCameras(cameras, [resolveLook(parseLook(`${LOOK.x},${LOOK.y},${LOOK.distance}`), head)]), null, 2)}\n`);
    run("pack", "--keep-objects", dir, "-o", out, "--force-stale");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
