// The game's facts a split project records for its pathing and shadows (derivedinputs.ts): writeDerived over a fake
// app records them while it makes the files with the game, and a replay with no game at all makes the same bytes. A
// type the record lacks refuses both files; damaged records never throw or hang.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { W3Api } from "../../extensions/api";
import { towerModel } from "../../lib/testhelpers/tower";
import { encodeBlp1Jpeg } from "../../lib/image/encode";
import { parseMdx } from "../../lib/model/mdx";
import { toClassicMdx } from "../../lib/model/classic";
import type { Terrain } from "../../lib/terrain/w3e";
import { newTerrain, type NewMapOptions } from "./newmap";
import { loadSkins, type Placed } from "./objects";
import { writeDerived } from "./derive";
import { alphaMask, f32, Facts, indices, INPUTS_FILE, INPUTS_FORMAT, numbers, parseInputs, saveInputs, serializeInputs, triangles, type InputsDoc } from "./derivedinputs";

const flat = (): Terrain =>
  newTerrain({ width: 16, height: 16, tileset: "L", groundTiles: ["Ldrt"], cliffTiles: [], baseTile: "Ldrt", layer: 2, water: "none", noise: false, customTiles: false } as unknown as NewMapOptions);

function slk(rows: string[][]) {
  const out = ["ID;PWXL;N;E"];
  rows.forEach((row, y) => row.forEach((v, x) => { if (v !== "") out.push(`C;X${x + 1};Y${y + 1};K"${v}"`); }));
  return [...out, "E"].join("\r\n");
}

/** A white (blocks everything) uncompressed TGA of w × h pixels. */
function whiteTga(w: number, h: number): Uint8Array {
  const b = new Uint8Array(18 + w * h * 3).fill(255);
  b.fill(0, 0, 18);
  b[2] = 2; b[12] = w; b[14] = h; b[16] = 24; b[17] = 0x20;
  return b;
}

const FOOT = "PathTextures\\8x8Test.tga";
const MODE = "hd-derived-inputs";
const game: Record<string, string> = {
  "TerrainArt\\Terrain.slk": slk([["tileID", "walkable", "flyable", "buildable"], ["Ldrt", "1", "1", "1"]]),
  "Doodads\\Doodads.slk": slk([["doodID", "pathTex"], ["LBox", FOOT], ["LTow", "_"], ["LAlp", "_"], ["YCav", FOOT], ["LNew", FOOT]]),
  "Units\\DestructableData.slk": slk([["DestructableID", "pathTex", "walkable"]]),
  "TerrainArt\\Water.slk": slk([["waterID", "height"], ["LSha", "-0.7"]]),
  "Doodads\\DoodadSkins.txt": "[LBox]\nfile=Doodads\\Box\nshadow=0\n[LTow]\nfile=Doodads\\Tower\nshadow=1\n[LAlp]\nfile=Doodads\\Pillar\nshadow=1\n[YCav]\nfile=Doodads\\Cave\nshadow=1\n[LNew]\nfile=Doodads\\Tower\nshadow=1",
  "Units\\DestructableSkin.txt": "", "Units\\UnitSkin.txt": "", "Units\\ItemSkin.txt": "", "Units\\UnitData.slk": "ID;P\nE",
};
const TOWER = towerModel(0, 600);
// An alpha-tested pillar whose texture is too clear to cast (alpha 100, under the cut-off of 192) where its faces sample
// it: cast whole if its alpha map were lost.
const PILLAR = (() => {
  const m = parseMdx(towerModel(1, 400));
  m.textures = [{ replaceableId: 0, path: "Doodads\\Leaves.blp", flags: 0 }];
  return toClassicMdx(m, (i) => m.textures[i].path);
})();
const LEAVES = encodeBlp1Jpeg(8, 8, new Uint8Array(8 * 8 * 4).fill(100), 85, { alpha: true });
const gameRead = async (p: string) => {
  if (p === FOOT) return whiteTga(8, 8);
  if (/(Tower|Cave)\.mdx$/i.test(p)) return TOWER;
  if (/Pillar\.mdx$/i.test(p)) return PILLAR;
  if (/Leaves\.blp$/i.test(p)) return LEAVES;
  throw new Error(`not found: ${p}`);
};
const noGame = async (p: string): Promise<Uint8Array> => { throw new Error(`no game: ${p}`); };

const t = flat();
const at = (id: string, x: number, y: number): Placed => ({ id, variation: 0, position: [t.offsetX + x * 128, t.offsetY + y * 128, 0], angle: 0, scale: [1, 1, 1], flags: 2 } as Placed);
const DOODADS = [at("LBox", 4, 4), at("LTow", 8, 8), at("LAlp", 11, 5)];
const SPECIALS = [{ id: "YCav", x: 2, y: 10 }];

/** One run of writeDerived on a split project with no stored files: with the game (recording), or replaying `facts`
 *  with no game at all. What it wrote, said, and recorded. */
async function run(opts: { withGame: boolean; facts?: Partial<Record<"pathing" | "shadows", Facts>>; doodads?: Placed[] }) {
  const settings: Record<string, unknown> = {
    "terrain.shadows.update": true, "terrain.pathing.regenerate": true, "terrain.minimap.regenerate": "never", "game.graphicsMode": MODE,
    "terrain.shadows.sunAzimuth": 200, "terrain.shadows.sunElevation": 35, "terrain.pathing.deepWater": 52,
  };
  const readText = async (p: string) => { if (opts.withGame && p in game) return game[p]; throw new Error(`not found: ${p}`); };
  const writes = new Map<string, Uint8Array>(), texts = new Map<string, string>(), errors: string[] = [], warnings: string[] = [];
  const w3 = {
    settings: { get: (k: string) => settings[k] },
    game: { readText },
    workspace: {
      project: () => ({ root: "/p" }),
      files: () => [{ path: "map/terrain/terrain.json" }],
      readBytes: async (p: string) => Promise.reject(Object.assign(new Error(`${p}: No such file or directory (os error 2)`), { kind: "NotFound" })),
      readText: async (p: string) => { if (texts.has(p)) return texts.get(p)!; throw new Error(`${p}: No such file or directory (os error 2)`); },
      writeBytes: async (p: string, b: Uint8Array) => { writes.set(p, b); },
      writeText: async (p: string, s: string) => { texts.set(p, s); },
    },
    backend: { invoke: async (cmd: string) => (cmd === "derived_sources" ? {} : cmd === "terrain_open_state" ? null : undefined) },
    window: { showWarning: (m: string) => { warnings.push(m); }, showError: (m: string) => { errors.push(m); } },
  } as unknown as W3Api;
  const skins = opts.withGame ? await loadSkins(w3) : new Map();
  await writeDerived(w3, {
    now: t, doodads: opts.doodads ?? DOODADS, specials: SPECIALS, baseTerrain: t, baseDoodads: [], units: null,
    skins, baseOf: () => undefined, read: opts.withGame ? gameRead : noGame, filterPathing: () => {}, minimapStale: false,
    facts: opts.facts,
  });
  return { wpm: writes.get("map/war3map.wpm"), shd: writes.get("map/war3map.shd"), recorded: texts.get(INPUTS_FILE), errors, warnings };
}

const replaying = (doc: InputsDoc) => ({ pathing: Facts.replaying(doc.pathing!), shadows: Facts.replaying(doc.shadows!) });

test("pathing and shadows replayed from a split project's record, with no game, are the bytes made with the game", async () => {
  const made = await run({ withGame: true });
  assert.deepEqual(made.errors, []);
  assert.ok(made.wpm && made.shd && made.recorded, "made both and recorded the facts");
  const doc = parseInputs(made.recorded!);
  // What was asked of the game, by what asked: the types placed, their footprint, the models and the pillar's texture.
  const keys = Object.keys(doc.pathing!.facts).concat(Object.keys(doc.shadows!.facts));
  for (const k of ["doodad:LBox", "texture:pathtextures\\8x8test.tga", "skin:LTow", "skin:LAlp", "mesh:doodads\\tower.mdx", "mesh:doodads\\pillar.mdx", "special:doodads\\cave.mdx", "doodadTypes"]) {
    assert.ok(keys.includes(k), `${k} recorded: ${keys.join(", ")}`);
  }
  assert.deepEqual(doc.shadows!.settings, { "game.graphicsMode": MODE, "terrain.shadows.sunAzimuth": 200, "terrain.shadows.sunElevation": 35 });
  assert.deepEqual(doc.pathing!.settings, { "terrain.pathing.deepWater": 52 });
  // The pillar's alpha-tested texture, kept as a mask.
  const pillar = doc.shadows!.facts["mesh:doodads\\pillar.mdx"] as { ap?: string[] };
  assert.deepEqual(pillar.ap, ["doodads\\leaves.blp"], "the pillar names its alpha map");
  assert.ok(doc.shadows!.facts["alpha:doodads\\leaves.blp"], "which is recorded");
  // Welded: the tower's 8 corners once each (its geoset has them once already), its 10 triangles.
  const tower = doc.shadows!.facts["mesh:doodads\\tower.mdx"] as { p: string };
  assert.equal(f32.decode(tower.p).length, 8 * 3);

  const again = await run({ withGame: false, facts: replaying(doc) });
  assert.deepEqual(again.errors, []);
  assert.deepEqual(again.wpm, made.wpm, "the pathing map");
  assert.deepEqual(again.shd, made.shd, "the shadow map");
  assert.equal(again.recorded, undefined, "a replay records nothing");

  // The control: with no record and no game, nothing comes out; with one type more than recorded, both are refused.
  const none = await run({ withGame: false, facts: { pathing: Facts.replaying({ settings: {}, facts: {} }), shadows: Facts.replaying({ settings: {}, facts: {} }) } });
  assert.equal(none.wpm, undefined);
  const more = await run({ withGame: false, facts: replaying(doc), doodads: [...DOODADS, at("LNew", 13, 13)] });
  assert.equal(more.wpm, undefined, "no pathing map from a record without LNew");
  assert.equal(more.shd, undefined, "no shadow map from a record without LNew");
  assert.match(more.errors.join(" "), /derived-inputs\.json doesn't have .*doodad:LNew/);
  assert.match(more.warnings.join(" "), /skin:LNew/);
});

test("the record's file: one fact a line, sorted, read back as written; another format or a merge conflict is refused", () => {
  const doc: InputsDoc = { shadows: { settings: { b: 1, a: "x" }, facts: { "z:2": null, "a:1": [1, 2] } }, pathing: { settings: {}, facts: {} } };
  const text = serializeInputs(doc);
  assert.equal(text, [
    "{", `  "format": "${INPUTS_FORMAT}",`,
    `  "pathing": {`, `   "settings": {},`, `   "facts": {}`, "  },",
    `  "shadows": {`, `   "settings": {"a":"x","b":1},`, `   "facts": {`, `    "a:1": [1,2],`, `    "z:2": null`, "   }", "  }", "}", "",
  ].join("\n"));
  assert.deepEqual(parseInputs(text), doc);
  assert.throws(() => parseInputs(text.replace(INPUTS_FORMAT, "w3proj.other/1")));
  assert.throws(() => parseInputs(text.replace(`    "a:1"`, `<<<<<<< HEAD\n    "a:1"`)));

  // Codecs give back what the computation reads.
  const mask = alphaMask(192);
  assert.deepEqual([...mask.decode(mask.encode({ width: 3, height: 1, alpha: new Uint8Array([191, 192, 255]) })).alpha], [0, 255, 255]);
  assert.deepEqual([...mask.decode(mask.encode({ width: 2, height: 2, alpha: new Uint8Array([255, 0, 0, 200]) })).alpha], [255, 0, 0, 255], "a first pixel that casts");
  const big = new Uint8Array(300 * 300).map((_, i) => (i % 1000 < 400 ? 255 : 0));
  assert.deepEqual(mask.decode(mask.encode({ width: 300, height: 300, alpha: big })).alpha, big, "runs over 127 long");
  assert.throws(() => mask.decode({ w: 2, h: 2, runs: "BQ==" }), "runs longer than the map");
  assert.deepEqual([...indices.decode(indices.encode(Uint32Array.from([0, 70000, 3])))], [0, 70000, 3], "32-bit indices where one doesn't fit 16");
  const odd = [0.1, 1 / 3];
  assert.deepEqual(numbers.decode(numbers.encode(odd)), odd, "64-bit where a number isn't a 32-bit float");
  assert.ok("f32" in (numbers.encode([0.5, 2, -3]) as object), "32-bit where each is one");
  assert.deepEqual([...f32.decode(f32.encode(new Float32Array([1.5, -2])))], [1.5, -2]);
  assert.throws(() => triangles.decode(triangles.encode({ positions: [0, 0, 0], faces: [0, 0, 1] })), "a face past the vertices");
  assert.throws(() => f32.decode("abc"), "not whole floats");
});

test("the record is written in place of a section from the whole map, added to from part of it, and only for the project still open", async () => {
  let text: string | undefined, writes = 0, root = "/p", split = true;
  const w3 = {
    workspace: {
      project: () => ({ root }),
      files: () => (split ? [{ path: "map/terrain/terrain.json" }] : []),
      readText: async (p: string) => { if (p === INPUTS_FILE && text !== undefined) return text; throw new Error(`${p}: No such file or directory (os error 2)`); },
      writeText: async (p: string, s: string) => { assert.equal(p, INPUTS_FILE); text = s; writes++; },
    },
  } as unknown as W3Api;
  const facts = (entries: Record<string, unknown>) => {
    const f = Facts.recording();
    for (const [k, v] of Object.entries(entries)) f.get(k, () => v, { encode: (x) => x, decode: (x) => x }, null);
    return f;
  };
  await saveInputs(w3, "/p", { pathing: facts({ "doodad:A": 1, "doodad:B": 2 }) }, false);
  assert.deepEqual(parseInputs(text!).pathing!.facts, { "doodad:A": 1, "doodad:B": 2 });
  await saveInputs(w3, "/p", { pathing: facts({ "doodad:C": 3 }) }, true);
  assert.deepEqual(parseInputs(text!).pathing!.facts, { "doodad:A": 1, "doodad:B": 2, "doodad:C": 3 }, "a part's facts are added");
  await saveInputs(w3, "/p", { shadows: facts({ "skin:A": null }) }, false);
  assert.deepEqual(Object.keys(parseInputs(text!)), ["pathing", "shadows"], "another section stays");
  await saveInputs(w3, "/p", { pathing: facts({ "doodad:A": 1 }) }, false);
  assert.deepEqual(parseInputs(text!).pathing!.facts, { "doodad:A": 1 }, "the whole map's replace the section");
  const n = writes;
  await saveInputs(w3, "/p", { pathing: facts({ "doodad:A": 1 }) }, false);
  assert.equal(writes, n, "the same text isn't written again");
  // A merge conflict left in it: a part's facts leave it so, the whole map's write it anew.
  text = `<<<<<<< HEAD\n${text}`;
  const conflicted = text;
  await saveInputs(w3, "/p", { pathing: facts({ "doodad:C": 3 }) }, true);
  assert.equal(text, conflicted);
  await saveInputs(w3, "/p", { pathing: facts({ "doodad:C": 3 }) }, false);
  assert.deepEqual(parseInputs(text!), { pathing: { settings: {}, facts: { "doodad:C": 3 } } });
  // Another project open meanwhile, or a flat one: nothing written.
  const m = writes;
  root = "/other";
  await saveInputs(w3, "/p", { pathing: facts({ "doodad:D": 4 }) }, false);
  root = "/p";
  split = false;
  await saveInputs(w3, "/p", { pathing: facts({ "doodad:D": 4 }) }, false);
  assert.equal(writes, m);
});

test("a damaged record never throws or hangs a replay: each fact it can't read is missing, and nothing is written from it", async () => {
  const made = await run({ withGame: true });
  const text = made.recorded!;
  let seed = 0x5eed;
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  let parsed = 0;
  for (let round = 0; round < 120; round++) {
    const chars = [...text];
    for (let k = 1 + rnd(4); k > 0; k--) chars[rnd(chars.length)] = String.fromCharCode(32 + rnd(95));
    let doc: InputsDoc;
    try { doc = parseInputs(chars.join("")); } catch { continue; }
    if (!doc.pathing || !doc.shadows) continue;
    parsed++;
    const r = await run({ withGame: false, facts: replaying(doc) });
    // A fact read wrong may still decode (a changed number): then the files come out, else they're refused.
    assert.ok(r.wpm === undefined || r.wpm.length === made.wpm!.length);
  }
  assert.ok(parsed > 10, `rounds that parsed: ${parsed}`);
});
