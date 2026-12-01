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
import { alphaMask, f32, Facts, i16, indices, INPUTS_FILE, INPUTS_FORMAT, numbers, parseInputs, readInputs, saveInputs, serializeInputs, triangles, u32, type InputsDoc } from "./derivedinputs";
import { decodeMeshes, encodeMeshes, MESHES_FILE, MESHES_GIT_RULE, sha256, withMeshesRule } from "./derivedmeshes";
import { clearShadowMeshes, meshFact } from "./shadowmap";
import { castShadow, type ShadowMesh } from "./shadows";
import { mulberry32, skipOrFail } from "../../lib/testhelpers/testutil";
import { gameCli, mainCheckout } from "../../lib/testhelpers/gamefiles";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A model's shadow as format /1 wrote it (each vertex with its texture coordinates, 32-bit indices, an alpha map per
 *  face): what older records hold. */
const format1Mesh = (m: ShadowMesh) => m.uvs && m.faceAlpha && m.alphaPaths
  ? { p: f32.encode(m.positions), f: { u32: u32.encode(m.faces) }, uv: f32.encode(m.uvs), fa: i16.encode(m.faceAlpha), ap: m.alphaPaths }
  : { p: f32.encode(m.positions), f: { u32: u32.encode(m.faces) } };

/** A record (its text, and its models' file where it has one) as readInputs reads it: every fact in its section. */
async function loadRecord(text: string, meshes?: Uint8Array): Promise<{ doc: InputsDoc | null; problem?: string }> {
  const notFound = (p: string) => Object.assign(new Error(`${p}: No such file or directory (os error 2)`), { kind: "NotFound" });
  return readInputs({
    workspace: {
      readText: async (p: string) => { if (p === INPUTS_FILE) return text; throw notFound(p); },
      readBytes: async (p: string) => { if (p === MESHES_FILE && meshes) return meshes; throw notFound(p); },
    },
  } as unknown as W3Api);
}

/** A loaded record (every fact inline) as a format /1 record: its models' shadows and vertex indices in /1's encodings. */
function toFormat1(loaded: InputsDoc): string {
  const doc = structuredClone(loaded);
  for (const [k, v] of Object.entries(doc.shadows?.facts ?? {})) {
    if (k.startsWith("mesh:") && v && typeof v === "object" && "p" in v) doc.shadows!.facts[k] = format1Mesh(meshFact.decode(v) as ShadowMesh);
    else if (v && typeof v === "object" && "f" in v && "p" in v) doc.shadows!.facts[k] = { ...v, f: { u32: u32.encode(indices.decode((v as { f: unknown }).f)) } };
  }
  return serializeInputs(doc).replace(INPUTS_FORMAT, "w3proj.derived-inputs/1");
}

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
      readBytes: async (p: string) => writes.get(p) ?? Promise.reject(Object.assign(new Error(`${p}: No such file or directory (os error 2)`), { kind: "NotFound" })),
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
  return {
    wpm: writes.get("map/war3map.wpm"), shd: writes.get("map/war3map.shd"), recorded: texts.get(INPUTS_FILE), meshes: writes.get(MESHES_FILE),
    gitattributes: texts.get(".gitattributes"), errors, warnings,
  };
}

const replaying = (doc: InputsDoc) => ({ pathing: Facts.replaying(doc.pathing!), shadows: Facts.replaying(doc.shadows!) });

test("pathing and shadows replayed from a split project's record, with no game, are the bytes made with the game", async () => {
  const made = await run({ withGame: true });
  assert.deepEqual(made.errors, []);
  assert.ok(made.wpm && made.shd && made.recorded, "made both and recorded the facts");
  // The models' shadows and alpha maps in their own file, which the JSON names by length and hash; the LFS line added.
  assert.ok(made.meshes, "the models' file written");
  const json = parseInputs(made.recorded!);
  assert.ok(!Object.keys(json.shadows!.facts).some((k) => k.startsWith("mesh:") || k.startsWith("alpha:")), "no model in the JSON");
  assert.deepEqual(json.shadows!.meshes, { bytes: made.meshes!.length, sha256: await sha256(made.meshes!) });
  assert.ok(made.gitattributes?.includes(MESHES_GIT_RULE), "the LFS line");
  const { doc: loaded, problem } = await loadRecord(made.recorded!, made.meshes);
  assert.equal(problem, undefined);
  const doc = loaded!;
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

  // Records of format /1 (older Studio's) and /2 (every fact inline) replay to the same bytes.
  const old = toFormat1(doc);
  assert.match(old, /"u32"/);
  const inline2 = serializeInputs(doc).replace(INPUTS_FORMAT, "w3proj.derived-inputs/2");
  for (const [form, text] of [["/1", old], ["/2", inline2]]) {
    const r = await loadRecord(text);
    const from = await run({ withGame: false, facts: replaying(r.doc!) });
    assert.deepEqual(from.errors, []);
    assert.deepEqual(from.wpm, made.wpm, `the pathing map from a ${form} record`);
    assert.deepEqual(from.shd, made.shd, `the shadow map from a ${form} record`);
  }
  // Deterministic: the meshes read again (not the session's kept encodings), the same bytes in both files.
  clearShadowMeshes();
  const twice = await run({ withGame: true });
  assert.equal(twice.recorded, made.recorded, "two records of the same map are the same text");
  assert.deepEqual(twice.meshes, made.meshes, "and the same models' file");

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
  const wide = Uint32Array.from([0, 70000, 3, 0xffffffff, 0, 5, 5]);
  assert.deepEqual(indices.decode(indices.encode(wide)), wide, "indices as varint deltas, up and down, the largest");
  assert.deepEqual([...indices.decode({ u16: "AAABAAIA" })], [0, 1, 2], "format /1's 16-bit indices");
  assert.deepEqual([...indices.decode({ u32: u32.encode(Uint32Array.from([70000])) })], [70000], "format /1's 32-bit indices");
  assert.throws(() => indices.decode({ d: "gICAgICAgIA=" }), "a varint that doesn't end");
  assert.throws(() => indices.decode({ d: "AQ==" }), "an index under 0");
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
  // Every fact inline (as /2 kept them), so the models' facts are damaged too.
  const text = serializeInputs((await loadRecord(made.recorded!, made.meshes)).doc!);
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

  // The models' file damaged (bytes changed, cut short, grown): decodeMeshes throws an Error or gives facts a replay
  // can take or refuse; never anything else, never a hang.
  const bin = made.meshes!;
  let decoded = 0;
  for (let round = 0; round < 400; round++) {
    let b = bin.slice();
    const how = rnd(3);
    if (how === 0) for (let k = 1 + rnd(4); k > 0; k--) b[rnd(b.length)] = rnd(256);
    else if (how === 1) b = b.slice(0, rnd(b.length));
    else b = Uint8Array.from([...b, ...Array.from({ length: 1 + rnd(8) }, () => rnd(256))]);
    let facts: Record<string, unknown>;
    try { facts = decodeMeshes(b); } catch (e) { assert.ok(e instanceof Error); continue; }
    decoded++;
    const doc = parseInputs(made.recorded!);
    const r = await run({ withGame: false, facts: { pathing: Facts.replaying(doc.pathing!), shadows: Facts.replaying({ settings: doc.shadows!.settings, facts: { ...doc.shadows!.facts, ...facts } }) } });
    assert.ok(r.shd === undefined || r.shd.length === made.shd!.length);
  }
  assert.ok(decoded > 10, `rounds that decoded: ${decoded}`);
});

test("a model's shadow recorded compactly (format /2) and as format /1 casts the very cells the model itself casts", () => {
  const rnd = mulberry32(0x5ad0);
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
  // Few distinct coordinates: many vertices repeat one (seams), some only in their texture coordinates.
  const n = 90, coords = [-90, -40.5, 0, 33.25, 80], heights = [0, 60, 150.5, 300], uvSet = [0, 0.25, 0.5, 0.75, 1, 1.5];
  const positions = new Float32Array(n * 3), uvs = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    positions.set([pick(coords), pick(coords), pick(heights)], i * 3);
    uvs.set([pick(uvSet), pick(uvSet)], i * 2);
  }
  // Seams: vertices 50 to 79 repeat 0 to 29, the first half with their texture coordinates.
  for (let i = 0; i < 30; i++) {
    positions.copyWithin((50 + i) * 3, i * 3, i * 3 + 3);
    if (i < 15) uvs.copyWithin((50 + i) * 2, i * 2, i * 2 + 2);
  }
  // The last vertex far out and in no face: it widens the cells looked at.
  positions.set([900, -700, 50], (n - 1) * 3);
  const faces: number[] = [], faceAlpha: number[] = [];
  const face = (a: number, b: number, c: number, k: number) => { faces.push(a, b, c); faceAlpha.push(k); };
  for (let f = 0; f < 140; f++) face(Math.floor(rnd() * 80), Math.floor(rnd() * 80), Math.floor(rnd() * 80), pick([-1, -1, 0, 1]));
  face(3, 3, 7, -1); face(4, 9, 4, 0);                   // a corner twice
  face(10, 11, 12, 1); face(10, 11, 12, 1);              // twice over
  // A triangle of its own, alpha-tested and then solid: the same corners, each face counts.
  positions.set([300, 300, 200, 420, 300, 200, 360, 420, 200], 85 * 3);
  uvs.set([0, 0, 1, 0, 0.5, 1], 85 * 2);
  face(85, 86, 87, 0); face(85, 86, 87, -1);
  const holes = (seed: number) => { const r = mulberry32(seed); return { width: 8, height: 8, alpha: Uint8Array.from({ length: 64 }, () => (r() < 0.5 ? 0 : 255)) }; };
  const alphaMaps = [holes(1), holes(2)];
  const m: ShadowMesh = { positions, faces: Uint32Array.from(faces), uvs, faceAlpha: Int16Array.from(faceAlpha), alphaMaps, alphaPaths: ["a.blp", "b.blp"] };
  const now = meshFact.encode(m) as Record<string, unknown>;
  const asNow = meshFact.decode(JSON.parse(JSON.stringify(now))) as ShadowMesh;
  const asOld = meshFact.decode(JSON.parse(JSON.stringify(format1Mesh(m)))) as ShadowMesh;
  assert.ok(asNow.positions.length < positions.length && asNow.faces.length < faces.length, "welded, and faces left out");
  assert.ok(JSON.stringify(now).length < JSON.stringify(format1Mesh(m)).length);
  const terrain = flat();
  const ground = Float32Array.from({ length: (terrain.width - 1) * (terrain.height - 1) * 16 }, (_, i) => (i % 7) * 9 - 20);
  let cells = 0;
  for (const [angle, scale, sun] of [[0, 1, { azimuth: 225, elevation: 30 }], [1.1, 0.7, { azimuth: 200, elevation: 35 }], [4, 1.3, { azimuth: 90, elevation: 50 }]] as const) {
    const cast = (mesh: ShadowMesh) => {
      const out = new Uint8Array(ground.length);
      castShadow(out, terrain, { mesh: { ...mesh, alphaMaps }, x: terrain.offsetX + 1024, y: terrain.offsetY + 1024, z: 0, angle, scale: [scale, scale, scale] }, sun, ground);
      return out;
    };
    const want = cast(m);
    cells += want.filter((v) => v).length;
    assert.deepEqual(cast(asNow), want, `format /2, angle ${angle}`);
    assert.deepEqual(cast(asOld), want, `format /1, angle ${angle}`);
  }
  assert.ok(cells > 100, `the model casts (${cells} cells)`);
  // Damaged: a run past the faces, an alpha-tested face past the coordinates, a map that isn't there.
  const bad = (o: Record<string, unknown>) => assert.throws(() => meshFact.decode({ ...now, ...o }));
  bad({ far: [-1, faces.length] });
  bad({ ua: f32.encode(new Float32Array(2)) });
  bad({ far: [5, (now.far as number[]).reduce((s, v, i) => (i % 2 ? s + v : s), 0)] });
  bad({ far: "x" });
});

const LFS_POINTER = new TextEncoder().encode("version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345\n");

test("the models' file missing, a Git LFS pointer, of another version or damaged: four problems, and no shadows from it", async () => {
  const made = await run({ withGame: true });
  const text = made.recorded!, bin = made.meshes!;
  const other = bin.slice();
  other[other.length - 1] ^= 1;
  const garbage = Uint8Array.from([0x57, 0x33, 0x50, 0x4d, 0x45, 0x53, 0x48, 0, 1, 1, 9, 0x6d]);
  const garbageText = text.replace(/"bytes":\d+,"sha256":"[0-9a-f]+"/, `"bytes":${garbage.length},"sha256":"${await sha256(garbage)}"`);
  const cases: [string, string, Uint8Array | undefined, RegExp][] = [
    ["missing", text, undefined, /derived-meshes\.bin is missing .*git lfs pull/],
    ["an LFS pointer", text, LFS_POINTER, /derived-meshes\.bin is a Git LFS pointer, not the file itself .*git lfs pull/],
    ["another version", text, other, /derived-meshes\.bin isn't the one the record was written with/],
    ["damaged", garbageText, garbage, /derived-meshes\.bin is damaged \(/],
  ];
  for (const [what, t, b, says] of cases) {
    const r = await loadRecord(t, b);
    assert.match(r.problem ?? "", says, what);
    for (const [, , , others] of cases.filter(([w]) => w !== what)) assert.doesNotMatch(r.problem!, others, `${what} is said as itself`);
    assert.ok(r.problem!.includes("with the game"), `${what}: says the game makes it anew`);
    assert.equal(r.doc!.shadows, undefined, `${what}: no shadows section (never "no models")`);
    assert.ok(r.doc!.pathing, `${what}: pathing still replays`);
  }
  // The control: the file as written loads.
  assert.equal((await loadRecord(text, bin)).problem, undefined);
});

test("the record's two files: an old inline record is written in the new form with nothing lost, a models' file that can't be had is kept or written anew, the LFS line added once", async () => {
  const texts = new Map<string, string>(), bytes = new Map<string, Uint8Array>();
  let textWrites = 0;
  const notFound = (p: string) => Object.assign(new Error(`${p}: No such file or directory (os error 2)`), { kind: "NotFound" });
  const w3 = {
    workspace: {
      project: () => ({ root: "/p" }),
      files: () => [{ path: "map/terrain/terrain.json" }],
      readText: async (p: string) => { if (texts.has(p)) return texts.get(p)!; throw notFound(p); },
      writeText: async (p: string, s: string) => { texts.set(p, s); textWrites++; },
      readBytes: async (p: string) => { if (bytes.has(p)) return bytes.get(p)!; throw notFound(p); },
      writeBytes: async (p: string, b: Uint8Array) => { bytes.set(p, b); },
    },
  } as unknown as W3Api;
  const facts = (entries: Record<string, unknown>) => {
    const f = Facts.recording();
    for (const [k, v] of Object.entries(entries)) f.get<unknown>(k, () => v, { encode: (x) => x, decode: (x) => x }, null);
    return f;
  };
  const load = async () => readInputs(w3);
  const mesh = { p: "AACAPwAAAEA=", f: { d: "AAIE" } };
  // A /2 record, every fact inline, and the user's own .gitattributes (CRLF).
  texts.set(INPUTS_FILE, serializeInputs({ shadows: { settings: { s: 1 }, facts: { "mesh:a.mdx": mesh, "alpha:t.blp": { w: 1, h: 1, runs: "AAE=" }, "skin:A": "x" } } }).replace(INPUTS_FORMAT, "w3proj.derived-inputs/2"));
  texts.set(".gitattributes", "* -text\r\n*.mdx filter=lfs diff=lfs merge=lfs -text\r\n");
  const all = (await load()).doc!;
  await saveInputs(w3, "/p", { pathing: facts({ "doodad:A": 1 }) }, false);
  assert.match(texts.get(INPUTS_FILE)!, new RegExp(`"format": "${INPUTS_FORMAT}"`));
  assert.ok(!texts.get(INPUTS_FILE)!.includes("mesh:a.mdx"), "the model moved out of the JSON");
  assert.deepEqual(decodeMeshes(bytes.get(MESHES_FILE)!), { "alpha:t.blp": { w: 1, h: 1, runs: "AAE=" }, "mesh:a.mdx": mesh });
  assert.deepEqual((await load()).doc!.shadows, all.shadows, "nothing of the shadows lost");
  assert.equal(texts.get(".gitattributes"), `* -text\r\n*.mdx filter=lfs diff=lfs merge=lfs -text\r\n# W3Proj Studio's recorded model shadows (binary, large): Git LFS where it is installed.\r\n${MESHES_GIT_RULE}\r\n`, "the user's lines as they were, the rule added");
  const attributes = texts.get(".gitattributes");
  await saveInputs(w3, "/p", { pathing: facts({ "doodad:B": 2 }) }, false);
  assert.equal(texts.get(".gitattributes"), attributes, "added once");

  // The models' file an LFS pointer (a clone without `git lfs pull`): another section's write keeps the shadows section
  // and the pointer as they are; a part's shadow facts write nothing; the whole map's write both anew.
  const good = bytes.get(MESHES_FILE)!;
  bytes.set(MESHES_FILE, LFS_POINTER);
  const json = texts.get(INPUTS_FILE)!;
  await saveInputs(w3, "/p", { pathing: facts({ "doodad:C": 3 }) }, false);
  assert.equal(parseInputs(texts.get(INPUTS_FILE)!).shadows!.meshes!.sha256, parseInputs(json).shadows!.meshes!.sha256, "the shadows section kept, naming its file");
  assert.deepEqual(bytes.get(MESHES_FILE), LFS_POINTER, "the pointer left alone");
  const n = textWrites, kept = texts.get(INPUTS_FILE);
  await saveInputs(w3, "/p", { shadows: facts({ "mesh:b.mdx": mesh }) }, true);
  assert.equal(textWrites, n, "a part's shadow facts write nothing");
  assert.equal(texts.get(INPUTS_FILE), kept);
  await saveInputs(w3, "/p", { shadows: facts({ "mesh:a.mdx": mesh, "alpha:t.blp": { w: 1, h: 1, runs: "AAE=" }, "skin:A": "x" }) }, false);
  assert.deepEqual(bytes.get(MESHES_FILE), good, "the whole map's write the models' file anew, the same bytes as before");
  assert.equal((await load()).problem, undefined);

  // withMeshesRule: none yet, LF, a rule already there.
  assert.equal(withMeshesRule(null), `# W3Proj Studio's recorded model shadows (binary, large): Git LFS where it is installed.\n${MESHES_GIT_RULE}\n`);
  assert.equal(withMeshesRule("*.j diff"), `*.j diff\n# W3Proj Studio's recorded model shadows (binary, large): Git LFS where it is installed.\n${MESHES_GIT_RULE}\n`);
  assert.equal(withMeshesRule(`x\n.w3proj/derived-meshes.bin -filter\n`), null, "the user's own rule for it stays");
});

test("the models' file: every JSON value comes back as it went in, base64 text as its bytes, in the order of the keys", () => {
  const facts = {
    "mesh:z": { p: "AACAPw==", odd: "abcd", notB64: "ab=c", n: [-1, 0, 7, 2 ** 40, -(2 ** 40), 0.5, 1e300], t: true, f: false, z: null, nested: [{ a: [[]] }] },
    "alpha:a": { w: 2, h: 1, runs: "AQE=" },
  };
  const b = encodeMeshes(facts);
  const back = decodeMeshes(b);
  assert.deepEqual(back, JSON.parse(JSON.stringify(facts)));
  assert.deepEqual(Object.keys(back), ["alpha:a", "mesh:z"], "keys in order");
  assert.deepEqual(encodeMeshes({ "alpha:a": facts["alpha:a"], "mesh:z": facts["mesh:z"] }), b, "the same facts, the same bytes");
  assert.ok(b.length < JSON.stringify(facts).length);
  assert.throws(() => decodeMeshes(encodeMeshes({ "skin:A": 1 })), /isn't a model's/, "only models' facts");
  assert.throws(() => decodeMeshes(new TextEncoder().encode("version https://git-lfs")), /not a W3PMESH file/);
  assert.throws(() => decodeMeshes(Uint8Array.from([...b.subarray(0, 8), 2, ...b.subarray(9)])), /version 2/);
});

/** Real maps (the corpus) with the graphics mode their record is made in. */
const REAL_MAPS: [string, "sd" | "hd"][] = [["4_w3c_251104_0950_NorthernIsles.w3x", "sd"], ["blizzard/(2)EchoIsles_S2_v2.2.w3x", "hd"]];

test("real maps split: the record's two files made with the game are the same twice; they, and the /2 and /1 forms, pack the game's pathing and shadows without it; an LFS pointer refuses", async (ctx) => {
  const cli = gameCli(), where = mainCheckout();
  const corpus = where ? process.env.W3PROJ_CORPUS ?? join(where.main, "smoketest_maps") : null;
  const maps = REAL_MAPS.filter(([m]) => corpus && existsSync(join(corpus, m)));
  if (!cli || !cli.install.length || maps.length < REAL_MAPS.length) return skipOrFail(ctx, "no game, release CLI or corpus maps (smoketest_maps)");
  const game = cli.install[1];
  const w3proj = (args: string[], withGame: boolean, ok = true) => {
    const r = spawnSync(cli.bin, args, { encoding: "utf8", env: { ...process.env, W3PROJ_GAME: withGame ? game : "none" }, maxBuffer: 1 << 28 });
    assert.equal(r.status === 0, ok, `w3proj ${args.join(" ")}: ${r.stdout}${r.stderr}`);
    return r.stdout + r.stderr;
  };
  const packed = (map: string, name: string) => spawnSync(cli.bin, ["cat", map, name], { maxBuffer: 1 << 28 }).stdout as Buffer;
  const dir = mkdtempSync(join(tmpdir(), "w3proj-derived-inputs-"));
  try {
    for (const [index, [map, mode]] of maps.entries()) {
      const project = join(dir, "project");
      rmSync(project, { recursive: true, force: true });
      w3proj(["unpack", join(corpus!, map), project], true);
      if (!existsSync(join(project, "map/terrain/terrain.json"))) w3proj(["terrain", "split", project], true);
      const make = () => {
        w3proj(["rebuild", project, "--only=wpm,shd", "--force", "--mode", mode], true);
        return { record: readFileSync(join(project, INPUTS_FILE), "utf8"), meshes: new Uint8Array(readFileSync(join(project, MESHES_FILE))) };
      };
      const { record, meshes } = make();
      assert.ok(record.includes(`"format": "${INPUTS_FORMAT}"`) && record.includes(`"meshes": {"file":"${MESHES_FILE}"`) && !record.includes('"mesh:'), `${map}: the models out of the JSON`);
      assert.ok(Object.keys(decodeMeshes(meshes)).some((k) => k.startsWith("mesh:")), `${map}: in the models' file`);
      assert.ok(readFileSync(join(project, ".gitattributes"), "utf8").includes(MESHES_GIT_RULE), `${map}: the LFS line`);
      const store = join(project, "build/derived");
      const wpm = readFileSync(join(store, "war3map.wpm")), shd = readFileSync(join(store, "war3map.shd"));
      const again = make();
      assert.equal(again.record, record, `${map}: two records are the same text`);
      assert.deepEqual(again.meshes, meshes, `${map}: and the same models' file`);
      const loaded = (await loadRecord(record, meshes)).doc!;
      const clone = (text: string, bin: Uint8Array | null) => {
        // A fresh clone (no build/) without the game.
        const c = join(dir, "clone");
        rmSync(c, { recursive: true, force: true });
        cpSync(project, c, { recursive: true, filter: (p) => p !== join(project, "build") });
        writeFileSync(join(c, INPUTS_FILE), text);
        if (bin) writeFileSync(join(c, MESHES_FILE), bin);
        else rmSync(join(c, MESHES_FILE));
        return c;
      };
      const forms: [string, string, Uint8Array | null][] = [
        ["/3", record, meshes],
        ["/2", serializeInputs(loaded).replace(INPUTS_FORMAT, "w3proj.derived-inputs/2"), null],
        ["/1", toFormat1(loaded), null],
      ];
      for (const [form, text, bin] of forms) {
        const c = clone(text, bin);
        const out = join(dir, "out.w3x");
        const said = w3proj(["pack", c, "-o", out, "--keep-script"], false);
        assert.match(said, /before packing from \.w3proj\/derived-inputs\.json/, `${map} ${form}`);
        assert.deepEqual(packed(out, "war3map.wpm"), wpm, `${map}: the packed pathing from the ${form} record`);
        assert.deepEqual(packed(out, "war3map.shd"), shd, `${map}: the packed shadows from the ${form} record`);
      }
      if (index === 0) {
        // A clone without `git lfs pull`: the models' file an LFS pointer. Without the game the pack refuses, saying so
        // (the control: no shadows packed as if there were no models); with the game a rebuild writes it anew.
        const c = clone(record, LFS_POINTER);
        const said = w3proj(["pack", c, "-o", join(dir, "pointer.w3x"), "--keep-script"], false, false);
        assert.match(said, /derived-meshes\.bin is a Git LFS pointer/, said);
        w3proj(["rebuild", c, "--only=wpm,shd", "--mode", mode], true);
        assert.deepEqual(new Uint8Array(readFileSync(join(c, MESHES_FILE))), meshes, `${map}: the models' file made anew with the game`);
        assert.deepEqual(readFileSync(join(c, "build/derived/war3map.shd")), shd);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a format /1 record a part's facts are added to is written in the new form with its facts kept", async () => {
  let text = ["{", `  "format": "w3proj.derived-inputs/1",`, `  "pathing": {`, `   "settings": {},`, `   "facts": {`, `    "doodad:A": 1`, "   }", "  }", "}", ""].join("\n");
  const w3 = {
    workspace: {
      project: () => ({ root: "/p" }),
      files: () => [{ path: "map/terrain/terrain.json" }],
      readText: async () => text,
      writeText: async (_: string, s: string) => { text = s; },
    },
  } as unknown as W3Api;
  const f = Facts.recording();
  f.get<unknown>("doodad:B", () => 2, { encode: (x) => x, decode: (x) => x }, null);
  await saveInputs(w3, "/p", { pathing: f }, true);
  assert.match(text, new RegExp(`"format": "${INPUTS_FORMAT}"`));
  assert.deepEqual(parseInputs(text).pathing!.facts, { "doodad:A": 1, "doodad:B": 2 });
});
