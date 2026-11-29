// Makes maps for measuring how the editor's HD view lights models and ground under one known light (branch
// fix/lighting-cluster): flat Barrens ground (flat.w3x), HD models in a ring round the centre (footmen, a farm and a
// barracks, rocks, trees, a hay cart, a granary, a crate) and war3map.w3l naming ONE lighting model for both slots:
// a single directional sun and an ambient light, white (or --color R,G,B), the sun turned --tilt degrees from straight
// down towards the south (the light's direction is +Z turned about X, dnclight.ts lightAt).
//
//   node tests/fixtures/we-specs/make-light-hd.mjs <w3proj cli> <game folder> <out.w3x> --sun S --amb A [--tilt D] [--color R,G,B]
//
// The lighting model's file name carries the values (the editor caches a lighting model by name inside one process).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const [cli, game, out] = args.slice(0, 3).map((p) => (p ? resolve(p) : p));
const opt = (name, def) => { const i = args.indexOf(name); return i < 0 ? def : args[i + 1]; };
if (!out) { console.error("usage: make-light-hd.mjs <w3proj cli> <game folder> <out.w3x> --sun S --amb A [--tilt D] [--color R,G,B] [--empty] [--hill H,S] [--shadow I]"); process.exit(2); }
requireFresh(cli, "cli");
const sun = Number(opt("--sun", "1")), amb = Number(opt("--amb", "0")), tilt = Number(opt("--tilt", "0"));
const shadow = Number(opt("--shadow", "0")); // the light's shadow intensity
const [cr, cg, cb] = opt("--color", "1,1,1").split(",").map(Number);
const hill = opt("--hill", null)?.split(",").map(Number); // H,S: a round hill H units high, S wide (a gaussian), in the middle
const empty = args.includes("--empty"); // no models: the ground alone, to tell the models' pixels from it
const run = (...a) => {
  const r = spawnSync(cli, a, { encoding: "utf8", env: { ...process.env, W3PROJ_GAME: game } });
  if (r.status !== 0) throw new Error(`w3proj ${a.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout;
};
const table = (file, cols) => run("game", "slk", file, "--col", cols).trim().split("\n").slice(1).map((l) => l.split("\t"));
const TILESET = "B";
const ground = table("TerrainArt/Terrain.slk", "tileID").map(([id]) => id).filter((id) => id.startsWith(TILESET)).slice(0, 6);
const cliffs = table("TerrainArt/CliffTypes.slk", "cliffID,groundTile").filter(([, g]) => g.startsWith(TILESET)).slice(0, 2).map(([id]) => id);

const tag = `s${sun}-a${amb}-t${tilt}-c${cr}.${cg}.${cb}-i${shadow}`.replace(/[^a-z0-9.-]/gi, "_");
const hex = (s) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h.toString(16).padStart(8, "0"); };
const guid = (n) => `${hex(tag + n)}-1111-4111-8111-${hex(tag + n + "x").padStart(8, "0")}1111`;
const SLOT1 = `${guid(1)}.mdl`;
const half = (tilt * Math.PI) / 360;
const q = [Math.sin(half), 0, 0, Math.cos(half)];
const lightMdl = (name) => `Version {
\tFormatVersion 800,
}
Model "${name}" {
\tNumLights 1,
\tBlendTime 150,
}
Sequences 1 {
\tAnim "Stand" {
\t\tInterval { 333, 60333 },
\t}
}
GlobalSequences 1 {
\tDuration 0,
}
Light "FDirectSun" {
\tDirectional,
\tstatic AttenuationStart 80,
\tstatic AttenuationEnd 200,
\tstatic Intensity ${sun},
\tstatic Color { ${cb}, ${cg}, ${cr} },
\tstatic AmbIntensity ${amb},
\tstatic AmbColor { ${cb}, ${cg}, ${cr} },
\tstatic ShadowIntensity ${shadow},
\tRotation 2 {
\t\tDontInterp,
\t\tGlobalSeqId 0,
\t\t333: { ${q.join(", ")} },
\t\t17235: { ${q.join(", ")} },
\t}
}
PivotPoints 1 {
\t{ 0, 0, 400 },
}
`;

mkdirSync(dirname(out), { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), "we-light-hd-"));
try {
  const dir = join(scratch, "map");
  run("unpack", join(here, "flat.w3x"), dir);
  if (existsSync(join(dir, "map", "terrain", "terrain.json"))) run("terrain", "merge", dir);
  const m = (f) => join(dir, "map", f);
  const info = JSON.parse(readFileSync(m("war3map.w3i.json"), "utf8"));
  info.tileset = TILESET;
  writeFileSync(m("war3map.w3i.json"), JSON.stringify(info));
  const lines = readFileSync(m("war3map.w3e.txt"), "utf8").split("\n");
  const set = (prefix, to) => {
    const at = lines.findIndex((l) => l.startsWith(prefix));
    if (at < 0) throw new Error(`no "${prefix}" line in the w3e text`);
    lines[at] = to;
  };
  set("tileset ", `tileset ${TILESET}`);
  set("custom-tilesets ", "custom-tilesets 1");
  set("ground ", `ground ${ground.join(" ")}`);
  set("cliffs ", `cliffs ${cliffs.join(" ")}`);
  if (hill) {
    const at = lines.findIndex((l) => l.startsWith("[height]"));
    if (at < 0) throw new Error("no [height] section in the w3e text");
    let end = at + 1;
    while (end < lines.length && lines[end] !== "" && !lines[end].startsWith("[")) end++;
    const [h0, sigma] = hill;
    // a corner stores a quarter of a world unit; the corners are 128 apart, the middle one at 32 (a 64 x 64 map)
    lines.splice(at, end - at, "[height]", ...Array.from({ length: 65 }, (_, y) =>
      Array.from({ length: 65 }, (_, x) => Math.round(4 * h0 * Math.exp(-(((x - 32) * 128) ** 2 + ((y - 32) * 128) ** 2) / (sigma * sigma)))).join(" ")));
  }
  writeFileSync(m("war3map.w3e.txt"), lines.join("\n"));

  const units = JSON.parse(readFileSync(m("war3mapUnits.doo.json"), "utf8"));
  const template = units.units[0];
  (empty ? [] : [["hfoo", -384, 256], ["hfoo", -256, 384], ["hfoo", -128, 256], ["hhou", -800, -128], ["hbar", 800, -128]]).forEach(([id, x, y], i) =>
    units.units.push({ ...template, id, skinId: id, position: [x, y, 0], angle: 4.712389, player: 0, editorId: i + 1, trailer: [0, 0] }));
  writeFileSync(m("war3mapUnits.doo.json"), JSON.stringify(units, null, 2));
  const doo = JSON.parse(readFileSync(m("war3map.doo.json"), "utf8"));
  (empty ? [] : [["BRrk", 256, 256], ["BRrk", 512, 256], ["BRrk", 384, 512], ["BTtw", 256, -512], ["BTtw", 384, -512], ["BTtw", 512, -512],
    ["LOch", -512, -384], ["LSgr", -192, -448], ["LTcr", 64, -320]]).forEach(([id, x, y], n) =>
    doo.doodads.push({ id, variation: 0, position: [x, y, 0], angle: 4.712389, scale: [1, 1, 1], skinId: id, preFlags: 4294967295, flags: 2, life: 100, itemTable: -1, itemSets: [], editorId: n, trailer: [n, 0, 0], extras: [] }));
  writeFileSync(m("war3map.doo.json"), JSON.stringify(doo, null, 2));

  writeFileSync(m(SLOT1), lightMdl("HdLight"));
  writeFileSync(m("war3map.imp.json"), JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [{ flags: 29, path: SLOT1 }] }, null, 2));
  const w3l = JSON.parse(readFileSync(m("war3map.w3l.json"), "utf8"));
  Object.assign(w3l, { terrainModel: SLOT1, unitModel: SLOT1, terrainEnabled: 1, unitEnabled: 1 });
  writeFileSync(m("war3map.w3l.json"), JSON.stringify(w3l, null, 2));
  run("pack", "--keep-objects", dir, "-o", out, "--force-stale");
  console.log(`${out}: sun ${sun}, ambient ${amb}, tilt ${tilt}, colour ${cr},${cg},${cb} (${SLOT1})`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
