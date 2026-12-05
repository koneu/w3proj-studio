// Maps for comparing the World Editor's terrain view with Studio's (branch we-picture-checks), from flat.w3x (the
// editor's own new 64x64 Lordaeron Summer map, war3map.doo version 13, ground level 2 at height 0):
//
//   node tests/fixtures/we-specs/make-picture-checks.mjs <w3proj cli> <game folder> <out folder> [variant…]
//
// Variants (all by default), each <out>/pc-<variant>.w3x:
//   tilt   lamp posts LOlp and hay carts LOch at Roll/Pitch (0,0) (15,0) (0,30) (15,30) degrees from the west, x -768,
//          -256, 256, 768: lamp posts facing 0 at y 256, hay carts facing 0 at y -256, lamp posts facing 270 at y -768
//   dead   trees LTlt and barricades LTba alive (life 100) and placed dead (life 0): LTlt at x -768 (alive), -256
//          (dead), LTba at 256 (alive), 768 (dead), y 256; an Ancient of War eaom of player 1 rooted at (-640, -768) and
//          uprooted (the player field's 0x10000) at (640, -768)
//   water  a lake 60 deep (corners x 24..40, y 28..40: world x -1024..1024, y -512..1024) with a tree LTlt at (-512, 256)
//          and a hay cart LOch at (512, 256) in it, a barracks hbar of player 1 on the south shore at (0, -832), and a
//          plateau one level up north of it (corners y 44..64) and east of it (corners x 44..64), so cliffs cast
//          shadows near the water; war3map.shd is rebuilt (w3proj rebuild --only=shd,wpm)
//   fog<S> (S 0..5) the w3i's terrain fog of style S (0 Linear, 1 Exponential, 2 Exponential 2, 3 Height, 4 New
//          Exponential 1, 5 New Exponential 2) from 500 to 3000, density 0.0005, colour (255, 128, 64), the terrain
//          fog block's Height Start 300, Height End 0; the tilt map's objects as things to see. "fog<S>m": its Max
//          Opacity 0.5 (1 otherwise)
//   time<T> (T 1..4) war3mapExtra.txt TimeOfDay T on the tilt map
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const [cli, game, outDir] = process.argv.slice(2, 5).map((p) => (p ? resolve(p) : p));
const usage = "usage: make-picture-checks.mjs <w3proj cli> <game folder> <out folder> [tilt|dead|water|fog0..fog5[m]|time1..time4…]";
if (!outDir) { console.error(usage); process.exit(2); }
requireFresh(cli, "cli"); // refuses a stale binary (--allow-stale / W3_ALLOW_STALE=1 overrides)
const KNOWN = /^(tilt|dead|water|fog[0-5]m?|time[1-4])$/;
const asked = process.argv.slice(5).filter((a) => !a.startsWith("--"));
const bad = asked.filter((a) => !KNOWN.test(a));
if (bad.length) { console.error(`unknown variant ${bad.join(", ")}\n${usage}`); process.exit(2); }
const variants = asked.length ? asked : ["tilt", "dead", "water"];
const env = { ...process.env, W3PROJ_GAME: game };
const run = (...args) => {
  const r = spawnSync(cli, args, { env, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
};
const bits = (f) => { const b = Buffer.alloc(4); b.writeFloatLE(f); return b.readUInt32LE(0); };
const rad = (deg) => (deg * Math.PI) / 180;
const edit = (dir, file, change) => {
  const path = join(dir, "map", file);
  const doc = JSON.parse(readFileSync(path, "utf8"));
  change(doc);
  writeFileSync(path, JSON.stringify(doc, null, 2));
};
let k = 0;
const doodad = (id, x, y, more = {}) => ({
  id, variation: 0, position: [x, y, 0], angle: rad(270), scale: [1, 1, 1], skinId: id, preFlags: 4294967295, flags: 2,
  life: 100, itemTable: -1, itemSets: [], editorId: 100 + k, trailer: [k++, 0, 0], extras: [], ...more,
});
const TILTS = [[0, 0], [15, 0], [0, 30], [15, 30]];
const COLS = [-768, -256, 256, 768];
const tiltDoodads = () => [
  ...TILTS.map(([r, p], i) => doodad("LOlp", COLS[i], 256, { angle: 0, trailer: [k, bits(rad(r)), bits(rad(p))] })),
  ...TILTS.map(([r, p], i) => doodad("LOch", COLS[i], -256, { angle: 0, trailer: [k, bits(rad(r)), bits(rad(p))] })),
  ...TILTS.map(([r, p], i) => doodad("LOlp", COLS[i], -768, { trailer: [k, bits(rad(r)), bits(rad(p))] })),
];
const unit = (template, id, x, y, player, n) => ({
  ...template, id, skinId: id, position: [x, y, 0], angle: rad(270), player, hp: -1, mana: -1, level: 1, gold: 0,
  targetAcquisition: -1, editorId: n, trailer: [0, 0],
});

/** Replaces sections of war3map.w3e.txt by rows made of f(x, y) (corner x east, y north). */
function terrain(dir, sections) {
  const N = 65;
  const rows = (f, sep) => Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_, x) => f(x, N - 1 - r)).join(sep));
  const w3e = join(dir, "map", "war3map.w3e.txt");
  const lines = readFileSync(w3e, "utf8").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\[([a-z-]+)\]/.exec(lines[i]);
    if (m && m[1] in sections) {
      const [f, sep] = sections[m[1]];
      out.push(`[${m[1]}]`, ...rows(f, sep));
      while (i + 1 < lines.length && lines[i + 1] !== "" && !lines[i + 1].startsWith("[")) i++;
      continue;
    }
    out.push(lines[i]);
  }
  writeFileSync(w3e, out.join("\n"));
}

const MAKE = {
  tilt(dir) { edit(dir, "war3map.doo.json", (doo) => { doo.doodads.push(...tiltDoodads()); }); },
  dead(dir) {
    edit(dir, "war3map.doo.json", (doo) => {
      doo.doodads.push(doodad("LTlt", -768, 256), doodad("LTlt", -256, 256, { life: 0 }), doodad("LTba", 256, 256), doodad("LTba", 768, 256, { life: 0 }));
    });
    edit(dir, "war3mapUnits.doo.json", (u) => { u.units.push(unit(u.units[0], "eaom", -640, -768, 0, 1), unit(u.units[0], "eaom", 640, -768, 0x10000, 2)); });
  },
  water(dir) {
    const lake = (x, y) => x >= 24 && x <= 40 && y >= 28 && y <= 40;
    const high = (x, y) => y >= 44 || x >= 44;
    // the surface is the stored level less 89.6: 60 deep over ground 0; the text keeps the level x 4
    terrain(dir, {
      water: [(x, y) => (lake(x, y) ? Math.round((89.6 + 60) * 4) : 0), " "],
      flags: [(x, y) => (lake(x, y) ? "4" : "0"), ""],
      layer: [(x, y) => (high(x, y) ? "3" : "2"), ""],
      "cliff-texture": [() => "0", ""],
    });
    edit(dir, "war3map.doo.json", (doo) => { doo.doodads.push(doodad("LTlt", -512, 256), doodad("LOch", 512, 256)); });
    edit(dir, "war3mapUnits.doo.json", (u) => { u.units.push(unit(u.units[0], "hbar", 0, -832, 0, 1)); });
  },
  fog(dir, style, capped) {
    MAKE.tilt(dir);
    edit(dir, "war3map.w3i.json", (w3i) => {
      w3i.flags |= 0x2000; // Fog on
      // stored blue first: the colour (255, 128, 64)
      w3i.fog = { ...(w3i.fog ?? {}), style, start: 500, end: 3000, density: 0.0005, color: [64, 128, 255, 255] };
      w3i.terrainFog = { ...(w3i.terrainFog ?? {}), heightStart: 300, heightEnd: 0, linearStart: 500, linearEnd: 3000, maxOpacity: capped ? 0.5 : 1 };
    });
  },
  time(dir, t) { MAKE.tilt(dir); writeFileSync(join(dir, "map", "war3mapExtra.txt"), `[MapExtraInfo]\nTimeOfDay=${t}\n\n`); },
};

const scratch = mkdtempSync(join(tmpdir(), "we-picture-checks-"));
try {
  const base = join(scratch, "flat");
  run("unpack", join(here, "flat.w3x"), base, "--game", game);
  // An unpack writes the terrain and placed objects split (map/terrain/); this script edits them as single files.
  if (existsSync(join(base, "map", "terrain", "terrain.json"))) run("terrain", "merge", base);
  mkdirSync(outDir, { recursive: true });
  for (const v of variants) {
    const dir = join(scratch, v);
    cpSync(base, dir, { recursive: true });
    k = 0;
    const fog = /^fog([0-5])(m?)$/.exec(v), time = /^time([1-4])$/.exec(v);
    if (fog) MAKE.fog(dir, Number(fog[1]), fog[2] === "m");
    else if (time) MAKE.time(dir, Number(time[1]));
    else MAKE[v](dir);
    if (v === "water") run("rebuild", dir, "--only=shd,wpm", "--force");
    run("pack", "--keep-objects", dir, "-o", join(outDir, `pc-${v}.w3x`), "--force-stale");
    console.log(`made ${join(outDir, `pc-${v}.w3x`)}`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
