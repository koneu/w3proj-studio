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
//   water  a lake 60 deep (corners x 23..41, y 27..41: world x -1152..1152, y -640..1152, up to the cliffs' feet, so the
//          cliffs' baked shadows in war3map.shd lie on its west and south rims) with a tree LTlt at (-512, 256)
//          and a hay cart LOch at (512, 256) in it, a barracks hbar of player 1 in its south-west corner at (-832,
//          -384), whose shadow image lies on the water, the start location at (0, -128), and a plateau one level up
//          round it (corners x <= 22 or >= 42, y <= 26 or >= 42), so cliffs cast shadows near the water;
//          war3map.shd is rebuilt (w3proj rebuild --only=shd,wpm)
//   fog<S> (S 0..5) the w3i's terrain fog of style S (0 Linear, 1 Exponential, 2 Exponential 2, 3 Height, 4 New
//          Exponential 1, 5 New Exponential 2) from 500 to 3000, density 0.0005, colour (255, 128, 64), the terrain
//          fog block's Height Start 300, Height End 0; the tilt map's objects as things to see. Letters after S: "m"
//          its Max Opacity 0.5 (1 otherwise), "h" Height Start 100, End -100 (the ground halfway), "d" density 0.002, "z" start 0 and "s" start 1000 (500 otherwise)
//   minimap the tilt map with a war3mapMap.blp of its own: quarters red, green, blue, white and a black diagonal
//   minimapimp the same with war3mapMap.blp listed in war3map.imp (a custom minimap as the Import Manager lists it)
//   defend a custom doodad D000 (a hay cart with the model DefendCaster.mdl) three times on y 0, the middle one scale 2
//   cliffs3 three plateaus, each of another of the map's three cliff types (CLdi CLgr CFgr)
//   shadowimg  shadow images: a barricade LTba, crates LTcr, barrels LTbs and a tree LTlt on y 128 (x -768, -256, 256,
//          768) and a barracks hbar at (0, -512)
//   stepx / stepy one straight cliff (128) across the whole map: high where corner x (stepx) or y (stepy) <= 31, so
//          world x or y <= -128, the cliff's middle at -64 (for the camera ground's profile across a cliff)
//   time<T> (T 1..4) war3mapExtra.txt TimeOfDay T on the tilt map
//   hour<T> (T 0..4) TimeOfDay T (0: left to the editor) on the bare map lit by a lighting model of its own (war3map.w3l,
//          both slots) whose sun shines straight down, no ambient light, its colour running linearly over the day: red
//          hour / 24, green 0.5, blue 1 - hour / 24 (ground light-hour; the hour the view stands at from the colour)
//   night  TimeOfDay 4 on the bare map (the night's ground without model lights)
//   nlamp1 TimeOfDay 4, one lamp post LOlp at (0, 0); dlamp1 the same at TimeOfDay 2 (noon)
//   nlamp2 TimeOfDay 4, two lamp posts at (-128, 0) and (128, 0) (their lights overlap)
//   nlampcliff TimeOfDay 4, a plateau one level up east of corner x 33 (world x 64), a lamp post at (-64, 0), a hay cart
//          LOch at (-64, -192) and a footman hfoo of player 1 at (-192, 0)
//   nbrazier TimeOfDay 4, a glowing brazier LObz (an animated light) at (0, 0) and a glowing torch LOtz at (0, -512)
//   nlamps200 TimeOfDay 4, 200 lamp posts on a 20 x 10 grid 192 apart round the centre (frame time)
//   hourh<T> (T 1..4) as hour<T>, the colour's track Hermite with flat tangents instead of linear
//   ambcolor a lighting model of its own (both slots) with no sun (intensity 0) and an ambient light of intensity 0.8,
//          its colour red 1, green 0.5, blue 0, and a hay cart LOch at (0, 0): whether the ground takes the ambient colour
//   plamp<V> TimeOfDay 4, one custom lamp post at (0, 0) whose model is the game's classic lamp post with its light
//          changed (imported as war3mapImported\lamp<V>.mdx; the game's model is read through the CLI, not kept): V
//          "e400" attenuation end 400 (200), "s0" start 0 (80), "i2" intensity 2 (11), "red" colour 1, 0, 0 as stored
//          (1, 1, 1)
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const [cli, game, outDir] = process.argv.slice(2, 5).map((p) => (p ? resolve(p) : p));
const usage = "usage: make-picture-checks.mjs <w3proj cli> <game folder> <out folder> [tilt|dead|water|minimap|minimapimp|defend|cliffs3|stepx|stepy|shadowimg|fog0..fog5[m][h][d][z|s]|time1..time4|hour0..hour4|night|nlamp1|dlamp1|nlamp2|nlampcliff|nbrazier|nlamps200…]";
if (!outDir) { console.error(usage); process.exit(2); }
requireFresh(cli, "cli"); // refuses a stale binary (--allow-stale / W3_ALLOW_STALE=1 overrides)
const KNOWN = /^(tilt|dead|water|minimap|minimapimp|defend|cliffs3|stepx|stepy|shadowimg|fog[0-5]m?h?d?[zs]?|time[1-4]|hour[0-4]|hourh[1-4]|ambcolor|night|nlamp1|dlamp1|nlamp2|nlampcliff|nbrazier|nlamps200|plamp(e400|s0|i2|red))$/;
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
  shadowimg(dir) {
    edit(dir, "war3map.doo.json", (doo) => {
      doo.doodads.push(doodad("LTba", -768, 128), doodad("LTcr", -256, 128), doodad("LTbs", 256, 128), doodad("LTlt", 768, 128));
    });
    edit(dir, "war3mapUnits.doo.json", (u) => { u.units.push(unit(u.units[0], "hbar", 0, -512, 0, 1)); });
  },
  water(dir) {
    const lake = (x, y) => x >= 23 && x <= 41 && y >= 27 && y <= 41;
    const high = (x, y) => y >= 42 || x >= 42 || x <= 22 || y <= 26;
    // the surface is the stored level less 89.6: 60 deep over ground 0; the text keeps the level x 4
    terrain(dir, {
      water: [(x, y) => (lake(x, y) ? Math.round((89.6 + 60) * 4) : 0), " "],
      flags: [(x, y) => (lake(x, y) ? "4" : "0"), ""],
      layer: [(x, y) => (high(x, y) ? "3" : "2"), ""],
      "cliff-texture": [() => "0", ""],
    });
    edit(dir, "war3map.doo.json", (doo) => { doo.doodads.push(doodad("LTlt", -512, 256), doodad("LOch", 512, 256)); });
    edit(dir, "war3mapUnits.doo.json", (u) => {
      u.units[0].position = [0, -128, 0]; // the start location in the lake, off the plateau
      u.units.push(unit(u.units[0], "hbar", -832, -384, 0, 1));
    });
  },
  stepx(dir) { terrain(dir, { layer: [(x) => (x <= 31 ? "3" : "2"), ""], "cliff-texture": [() => "0", ""] }); },
  stepy(dir) { terrain(dir, { layer: [(x, y) => (y <= 31 ? "3" : "2"), ""], "cliff-texture": [() => "0", ""] }); },
  fog(dir, style, letters) {
    const capped = letters.includes("m"), half = letters.includes("h"), dense = letters.includes("d");
    const start = letters.includes("z") ? 0 : letters.includes("s") ? 1000 : 500;
    MAKE.tilt(dir);
    edit(dir, "war3map.w3i.json", (w3i) => {
      w3i.flags |= 0x2000; // Fog on
      // stored blue first: the colour (255, 128, 64)
      w3i.fog = { ...(w3i.fog ?? {}), style, start, end: 3000, density: dense ? 0.002 : 0.0005, color: [64, 128, 255, 255] };
      w3i.terrainFog = { ...(w3i.terrainFog ?? {}), heightStart: half ? 100 : 300, heightEnd: half ? -100 : 0, linearStart: start, linearEnd: 3000, maxOpacity: capped ? 0.5 : 1 };
    });
  },
  async minimap(dir) {
    MAKE.tilt(dir);
    // A war3mapMap.blp of its own (JPEG BLP, 256 x 256): quarters red (north-west), green (north-east), blue
    // (south-west) and white (south-east) with a black diagonal from the north-west corner, nothing like the ground.
    const { encodeBlp1Jpeg } = await import(pathToFileURL(join(here, "..", "..", "..", "app", "src", "lib", "image", "encode.ts")).href);
    const S = 256, px = new Uint8Array(S * S * 4);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const q = (y < S / 2 ? 0 : 2) + (x < S / 2 ? 0 : 1);
      const c = Math.abs(x - y) < 4 ? [0, 0, 0] : [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]][q];
      px.set([...c, 255], (y * S + x) * 4);
    }
    writeFileSync(join(dir, "map", "war3mapMap.blp"), encodeBlp1Jpeg(S, S, px, 90));
  },
  async minimapimp(dir) {
    // The same picture listed as an import (war3map.imp), as the Import Manager lists a custom minimap.
    await MAKE.minimap(dir);
    writeFileSync(join(dir, "map", "war3map.imp.json"), JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [{ flags: 13, path: "war3mapMap.blp" }] }, null, 2));
  },
  defend(dir) {
    // D000: a hay cart whose model is the Defend ability's caster effect (classic: no Stand, its first animation
    // "Nothing" holds the shockwave's layer and texture animations without keys), at (-512, 0), (0, 0) scale 2, (512, 0)
    const mods = [{ field: "dfil", type: "string", value: "Abilities\\Spells\\Human\\Defend\\DefendCaster.mdl", level: 0, data: 0 }, { field: "dvar", type: "int", value: 1, level: 0, data: 0 }];
    writeFileSync(join(dir, "map", "war3map.w3d.json"), JSON.stringify({ format: "w3proj.objects/1", version: 3, original: [], custom: [{ base: "LOch", id: "D000", mods }] }, null, 2));
    edit(dir, "war3map.doo.json", (doo) => { doo.doodads.push(doodad("D000", -512, 0), doodad("D000", 0, 0, { scale: [2, 2, 2] }), doodad("D000", 512, 0)); });
  },
  cliffs3(dir) {
    // Three plateaus one level up (corners y 28..36; x 16..24, 28..36, 40..48), each of one of three cliff types:
    // Lordaeron's dirt and grass cliffs and the Felwood grass cliff (CFgr)
    const box = (x) => (x >= 16 && x <= 24 ? 0 : x >= 28 && x <= 36 ? 1 : x >= 40 && x <= 48 ? 2 : -1);
    const up = (x, y) => y >= 28 && y <= 36 && box(x) >= 0;
    terrain(dir, {
      layer: [(x, y) => (up(x, y) ? "3" : "2"), ""],
      "cliff-texture": [(x, y) => (up(x, y) ? String(box(x)) : "0"), ""],
    });
    const w3e = join(dir, "map", "war3map.w3e.txt");
    writeFileSync(w3e, readFileSync(w3e, "utf8").replace(/^cliffs .*$/m, "cliffs CLdi CLgr CFgr"));
  },
  time(dir, t) { MAKE.tilt(dir); writeFileSync(join(dir, "map", "war3mapExtra.txt"), `[MapExtraInfo]\nTimeOfDay=${t}\n\n`); },
  hour(dir, t, hermite = false) {
    if (t > 0) timeOfDay(dir, t);
    const file = hermite ? "44444444-4444-4444-8444-444444444444.mdl" : "33333333-3333-4333-8333-333333333333.mdl";
    writeFileSync(join(dir, "map", file), hourRampMdl(hermite));
    writeFileSync(join(dir, "map", "war3map.imp.json"), JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [{ flags: 29, path: file }] }, null, 2));
    edit(dir, "war3map.w3l.json", (w3l) => { Object.assign(w3l, { terrainModel: file, unitModel: file, terrainEnabled: 1, unitEnabled: 1 }); });
  },
  ambcolor(dir) {
    const file = "55555555-5555-4555-8555-555555555555.mdl";
    // the light model's text with the sun off and an orange ambient light (MDL colours stored b, g, r)
    const text = hourRampMdl(false).replace("Model \"HourRamp\"", "Model \"AmbColor\"").replace("static Intensity 1,", "static Intensity 0,")
      .replace("static AmbIntensity 0,", "static AmbIntensity 0.8,").replace("static AmbColor { 0, 0, 0 },", "static AmbColor { 0, 0.5, 1 },");
    writeFileSync(join(dir, "map", file), text);
    writeFileSync(join(dir, "map", "war3map.imp.json"), JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [{ flags: 29, path: file }] }, null, 2));
    edit(dir, "war3map.w3l.json", (w3l) => { Object.assign(w3l, { terrainModel: file, unitModel: file, terrainEnabled: 1, unitEnabled: 1 }); });
    edit(dir, "war3map.doo.json", (doo) => { doo.doodads.push(doodad("LOch", 0, 0)); });
  },
  night(dir) { timeOfDay(dir, 4); },
  nlamp1(dir) { timeOfDay(dir, 4); edit(dir, "war3map.doo.json", (doo) => { doo.doodads.push(doodad("LOlp", 0, 0)); }); },
  dlamp1(dir) { timeOfDay(dir, 2); edit(dir, "war3map.doo.json", (doo) => { doo.doodads.push(doodad("LOlp", 0, 0)); }); },
  nlamp2(dir) { timeOfDay(dir, 4); edit(dir, "war3map.doo.json", (doo) => { doo.doodads.push(doodad("LOlp", -128, 0), doodad("LOlp", 128, 0)); }); },
  nlampcliff(dir) {
    timeOfDay(dir, 4);
    terrain(dir, { layer: [(x) => (x >= 33 ? "3" : "2"), ""], "cliff-texture": [() => "0", ""] });
    edit(dir, "war3map.doo.json", (doo) => { doo.doodads.push(doodad("LOlp", -64, 0), doodad("LOch", -64, -192)); });
    edit(dir, "war3mapUnits.doo.json", (u) => { u.units.push(unit(u.units[0], "hfoo", -192, 0, 0, 1)); });
  },
  nbrazier(dir) { timeOfDay(dir, 4); edit(dir, "war3map.doo.json", (doo) => { doo.doodads.push(doodad("LObz", 0, 0), doodad("LOtz", 0, -512)); }); },
  nlamps200(dir) {
    timeOfDay(dir, 4);
    edit(dir, "war3map.doo.json", (doo) => {
      for (let i = 0; i < 20; i++) for (let j = 0; j < 10; j++) doo.doodads.push(doodad("LOlp", (i - 9.5) * 192, (j - 4.5) * 192));
    });
  },
};

/** The game's classic lamp post model with its light's values changed (`change` gets and edits them as numbers), put
 *  into the map as war3mapImported\lamp<V>.mdx and used by a custom lamp post D001 at (0, 0). */
function patchedLamp(dir, v, change) {
  const r = spawnSync(cli, ["game", "cat", "War3.w3mod:Doodads/LordaeronSummer/Props/LanternPost/LanternPost0.mdx"], { env, maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`w3proj game cat: ${r.stderr}`);
  const buf = Buffer.from(r.stdout);
  // The light's values after its type word and the version 1600 word: attenuation start 80, end 200, colour 1, 1, 1,
  // intensity 11 (lib/model/mdx.ts readLight).
  const at = buf.indexOf(Buffer.from(new Float32Array([80, 200, 1, 1, 1, 11]).buffer));
  if (at < 0) throw new Error("the lamp post's light wasn't found");
  const vals = { start: 80, end: 200, color: [1, 1, 1], intensity: 11 };
  change(vals);
  Buffer.from(new Float32Array([vals.start, vals.end, ...vals.color, vals.intensity]).buffer).copy(buf, at);
  const path = `war3mapImported\\lamp${v}.mdx`;
  mkdirSync(join(dir, "map", "war3mapImported"), { recursive: true });
  writeFileSync(join(dir, "map", "war3mapImported", `lamp${v}.mdx`), buf);
  writeFileSync(join(dir, "map", "war3map.imp.json"), JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [{ flags: 13, path }] }, null, 2));
  const mods = [{ field: "dfil", type: "string", value: path, level: 0, data: 0 }, { field: "dvar", type: "int", value: 1, level: 0, data: 0 }];
  writeFileSync(join(dir, "map", "war3map.w3d.json"), JSON.stringify({ format: "w3proj.objects/1", version: 3, original: [], custom: [{ base: "LOlp", id: "D001", mods }] }, null, 2));
  timeOfDay(dir, 4);
  edit(dir, "war3map.doo.json", (doo) => { doo.doodads.push(doodad("D001", 0, 0)); });
}
const LAMP_CHANGES = {
  e400: (l) => { l.end = 400; },
  s0: (l) => { l.start = 0; },
  i2: (l) => { l.intensity = 2; },
  red: (l) => { l.color = [1, 0, 0]; },
};

function timeOfDay(dir, t) { writeFileSync(join(dir, "map", "war3mapExtra.txt"), `[MapExtraInfo]\nTimeOfDay=${t}\n\n`); }

/** A lighting model whose sun shines straight down with no ambient light, its colour linear over the day (the sequence
 *  333..60333 is 0..24 h): red hour / 24, green 0.5, blue 1 - hour / 24 (MDL colours are stored b, g, r). */
function hourRampMdl(hermite) {
  const keys = hermite
    ? "\t\tHermite,\n\t\t333: { 1, 0.5, 0 },\n\t\t\tInTan { 0, 0, 0 },\n\t\t\tOutTan { 0, 0, 0 },\n\t\t60333: { 0, 0.5, 1 },\n\t\t\tInTan { 0, 0, 0 },\n\t\t\tOutTan { 0, 0, 0 },\n"
    : "\t\tLinear,\n\t\t333: { 1, 0.5, 0 },\n\t\t60333: { 0, 0.5, 1 },\n";
  return `Version {
\tFormatVersion 800,
}
Model "HourRamp" {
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
\tstatic Intensity 1,
\tColor 2 {
${keys}\t}
\tstatic AmbIntensity 0,
\tstatic AmbColor { 0, 0, 0 },
\tstatic ShadowIntensity 0,
\tRotation 2 {
\t\tDontInterp,
\t\tGlobalSeqId 0,
\t\t333: { 0, 0, 0, 1 },
\t\t17235: { 0, 0, 0, 1 },
\t}
}
PivotPoints 1 {
\t{ 0, 0, 400 },
}
`;
}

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
    const fog = /^fog([0-5])(m?h?d?[zs]?)$/.exec(v), time = /^time([1-4])$/.exec(v), hour = /^hour(h?)([0-4])$/.exec(v);
    const lamp = /^plamp(\w+)$/.exec(v);
    if (fog) MAKE.fog(dir, Number(fog[1]), fog[2]);
    else if (time) MAKE.time(dir, Number(time[1]));
    else if (hour) MAKE.hour(dir, Number(hour[2]), hour[1] === "h");
    else if (lamp) patchedLamp(dir, lamp[1], LAMP_CHANGES[lamp[1]]);
    else await MAKE[v](dir);
    if (v === "water") run("rebuild", dir, "--only=shd,wpm", "--force");
    run("pack", "--keep-objects", dir, "-o", join(outDir, `pc-${v}.w3x`), "--force-stale");
    console.log(`made ${join(outDir, `pc-${v}.w3x`)}`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
