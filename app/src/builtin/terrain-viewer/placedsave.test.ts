import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readModel } from "../../lib/model/mdl";
import type { Model } from "../../lib/model/mdx";
import { editorDooVersion, lightBlocks } from "../../lib/terrain/dooversion";
import { placedText } from "../../lib/terrain/owner";
import { startLocations } from "../../lib/terrain/startlocations";
import { REQUIRES_TFT } from "../../lib/terrain/tftflag";
import { heightAt, parseW3e, type Terrain } from "../../lib/terrain/w3e";
import { w3eFromText } from "../../lib/terrain/w3etext";
import { readTypeModel, typeModelPaths, type Placed, type Skin } from "./objects";
import { afterPlacedEdit, doodadLightsOf, settlePlacedEdit, storedFlags, type PlacedEditAfter, type SaveRulesIo } from "./placedsave";
import type { PlacedFile } from "./placement";

const footman = () => ({ id: "hfoo", player: 0, position: [0, 0, 0] }) as unknown as Placed;
const unitsDoc = (subversion: number) => { const units = [footman()]; return { doc: { version: 8, subversion, units } as Record<string, unknown>, list: units }; };
const info = (flags: number) => JSON.stringify({ flags, players: [], forces: [] });
const edit = (over: Partial<PlacedEditAfter> & Pick<PlacedEditAfter, "doc" | "list">): PlacedEditAfter => ({
  key: "units", infoText: info(0), startsBefore: null, flagsAfter: async (i) => i.flags, ...over,
});

test("an AI tool's units edit under flag 0x4000 writes subversion 11 with item tables and hero attributes, as the terrain view's save", async () => {
  const { doc, list } = unitsDoc(9);
  await afterPlacedEdit(edit({ doc, list, infoText: info(REQUIRES_TFT) }));
  assert.equal(doc.subversion, 11);
  const u = list[0] as unknown as Record<string, unknown>;
  assert.deepEqual([u.itemTable, u.strength, u.agility, u.intelligence], [-1, 0, 0, 0]);
});

test("the flag the edit's save sets counts: a placed tavern under a w3i without 0x4000 gives 11 too", async () => {
  const { doc, list } = unitsDoc(9);
  const w3i = await afterPlacedEdit(edit({ doc, list, flagsAfter: async (i) => i.flags | REQUIRES_TFT }));
  assert.equal(doc.subversion, 11);
  assert.equal(JSON.parse(w3i!).flags, REQUIRES_TFT);
});

test("without flag 0x4000, or with a w3i that can't be read, the units stay subversion 9", async () => {
  for (const infoText of [info(0), "{ not json", null]) {
    const { doc, list } = unitsDoc(9);
    await afterPlacedEdit(edit({ doc, list, infoText }));
    assert.equal(doc.subversion, 9, String(infoText));
    assert.equal("itemTable" in list[0], false);
  }
});

test("a ground tool's units go by the stored flags; a w3i missing or unreadable gives none", async () => {
  const reading = (text: string | null) => async (path: string) => { assert.equal(path, "map/war3map.w3i.json"); return text; };
  assert.equal(await storedFlags(reading(info(REQUIRES_TFT | 4))), REQUIRES_TFT | 4);
  for (const text of [null, "{ not json", "null", JSON.stringify({ flags: "x" })]) assert.equal(await storedFlags(reading(text)), undefined, String(text));
  assert.equal(await storedFlags(async () => { throw new Error("raw"); }), undefined);
});

test("a doodads edit leaves the doodads file alone under the flag", async () => {
  const doodads = [footman()], doc = { version: 8, subversion: 9, doodads } as Record<string, unknown>;
  await afterPlacedEdit(edit({ key: "doodads", doc, list: doodads, infoText: info(REQUIRES_TFT) }));
  assert.equal(doc.subversion, 9);
});

// settlePlacedEdit on the mini map (version-8 placement files, a w3i whose one player has no start location), as
// index.ts editPlaced runs it: with the terrain editor open the doodads' lights come from its loader's models, closed
// from the files read the same way (placedSaveIo); everything else from the saved project either way.

/** A file of the mini map, found from where the tests run (app/ or the repository). */
function miniMap(name: string): string {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    const p = join(dir, "tests", "fixtures", "mini-map", "map", name);
    if (existsSync(p)) return readFileSync(p, "utf8");
    if (dirname(dir) === dir) throw new Error("tests/fixtures/mini-map not found");
  }
}

/** A model with one light (as mdl.test.ts's), for the tree type. */
const TREE_MDL = `Version { FormatVersion 800, }
Model "Tree" { NumLights 1, }
Light "Omni01" { ObjectId 0, Omnidirectional, static AttenuationStart 60, static AttenuationEnd 250, static Intensity 7.5, static Color { 0.2, 0.4, 0.8 }, }
PivotPoints 1 { { 0, 0, 100 }, }
`;
const skin = (over: Partial<Skin>): Skin => ({ kind: "w3u", file: "", numVar: 1, texId: 0, texFile: "", modelScale: 1, minScale: 1, maxScale: 1, randScale: false, fixedRot: null, uberSplat: "", ...over });
/** ATtr has a model with a light, LOtr's model isn't there (it keeps its []), the footman walks. */
const SKINS = new Map([
  ["ATtr", skin({ kind: "w3d", file: "Doodads/Tree.mdl" })],
  ["LOtr", skin({ kind: "w3d", file: "Doodads/Missing.mdl" })],
  ["hfoo", skin({ file: "Units/Footman.mdl", moveType: "foot" })],
]);
const skinOf = (p: Placed) => SKINS.get(p.id);
const art = new Map([["Doodads/Tree.mdx", new TextEncoder().encode(TREE_MDL)]]);
const readArt = async (p: string) => { const b = art.get(p); if (!b) throw new Error(`not found: ${p}`); return b; };

/** The terrain editor closed: each model read from the files (index.ts placedSaveIo). */
const closedLights: SaveRulesIo["lights"] = (list) => doodadLightsOf(list, skinOf, (s, v) => readTypeModel(s, v, readArt));
/** The terrain editor open: the models its loader holds (ObjectLoader.modelFor reads typeModelPaths once and keeps it). */
const openLights = (): SaveRulesIo["lights"] => {
  const loaded = new Map<string, Promise<Model>>();
  return (list) => doodadLightsOf(list, skinOf, (s, v) => {
    const p = typeModelPaths(s, v);
    let m = loaded.get(p.path);
    if (!m) loaded.set(p.path, (m = readModel([p.path, p.plain, p.reforged], readArt)));
    return m;
  });
};
const miniTerrain = () => parseW3e(w3eFromText(miniMap("war3map.w3e.txt")));
const rules = (lights: SaveRulesIo["lights"], over: Partial<SaveRulesIo> = {}): SaveRulesIo => ({
  open: null, groundOnSave: true, terrain: async () => miniTerrain(), objects: async () => ({ skinOf, unitMovesKnown: true }),
  lights, surroundings: async () => null, ...over,
});

type Entry = Placed & Record<string, unknown>;
/** An AI tool's edit of one of the mini map's placement files, settled as editPlaced settles it. `before` changes the
 *  file as stored (before the edit reads it). */
async function mcpEdit(key: "doodads" | "units", change: (f: PlacedFile) => void, io: SaveRulesIo, before?: (list: Entry[]) => void) {
  const name = key === "units" ? "war3mapUnits.doo" : "war3map.doo";
  const doc = JSON.parse(miniMap(`${name}.json`)) as Record<string, unknown>;
  const list = doc[key] as Entry[];
  before?.(list);
  const startsBefore = key === "units" ? structuredClone(startLocations(list)) : null;
  const file: PlacedFile = { name, key, doc, list, json: true, dirty: false, idLayout: null };
  change(file);
  const r = await settlePlacedEdit({ key, doc, list, file, infoText: key === "units" ? miniMap("war3map.w3i.json") : null, startsBefore, flagsAfter: async (i) => i.flags }, io);
  return { text: placedText(doc), doc, list, ...r };
}
const removeLast = (f: PlacedFile) => { f.list.pop(); };
const placeCopy = (x: number, y: number, z: number) => (f: PlacedFile) => {
  const e = structuredClone(f.list[0]) as Entry;
  e.position = [x, y, z];
  delete e.extras;
  f.list.push(e);
};

test("an AI tool's doodads edit writes version 13 with the models' lights, the same bytes with the terrain editor open and closed", async () => {
  for (const change of [removeLast, placeCopy(192, -64, 0)]) {
    const closed = await mcpEdit("doodads", change, rules(closedLights));
    const open = await mcpEdit("doodads", change, rules(openLights()));
    assert.equal(open.text, closed.text);
    assert.equal(closed.doc.version, 13);
    const want = lightBlocks((await readModel(["Doodads/Tree.mdx"], readArt)).lights);
    assert.equal(want?.length, 1, "control: the tree's model has a light");
    for (const d of closed.list.filter((e) => e.id === "ATtr")) assert.deepEqual(d.extras, want);
    // A model that can't be read gives none: the next save tries again.
    for (const d of closed.list.filter((e) => e.id === "LOtr")) assert.deepEqual(d.extras, []);
  }
});

test("a doodad placed while the save's light lookup is pending gets its model's lights in that save", async () => {
  const tree = await readModel(["Doodads/Tree.mdx"], readArt);
  const want = lightBlocks(tree.lights);
  const doodad = (variation: number) => ({ id: "ATtr", variation, position: [0, 0, 0], extras: [] }) as unknown as Entry;
  // The editor's live list: the save looks its lights up while the user places another variation.
  const list: Entry[] = [doodad(0)];
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  const asked: number[] = [];
  const pending = doodadLightsOf(list, skinOf, async (_s, v) => { asked.push(v); if (asked.length === 1) await held; return tree; });
  await new Promise((r) => setImmediate(r));
  const placed = doodad(1);
  list.push(placed);
  release();
  const lights = await pending;
  const doc = { version: 13, subversion: 11, doodads: list } as Record<string, unknown>;
  editorDooVersion(doc, lights);
  assert.deepEqual(list[0].extras, want);
  assert.deepEqual(placed.extras, want, "the doodad placed during the lookup has its lights, not []");
  assert.deepEqual(asked, [0, 1]);
  // Without such a race nothing is looked up twice: one lookup per type and variation.
  const once: number[] = [];
  await doodadLightsOf([doodad(0), doodad(0), doodad(2)], skinOf, async (_s, v) => { once.push(v); return tree; });
  assert.deepEqual(once, [0, 2]);
});

test("an AI tool's units edit gives the player without a start one, the units their ground and version 13, open or closed", async () => {
  for (const change of [placeCopy(64, 0, 300), (f: PlacedFile) => { placeCopy(64, 0, 300)(f); f.list.splice(0, 1); }]) {
    const closed = await mcpEdit("units", change, rules(closedLights));
    const open = await mcpEdit("units", change, rules(openLights()));
    assert.equal(open.text, closed.text);
    assert.equal(open.infoText, closed.infoText);
    assert.equal(closed.doc.version, 13);
    assert.deepEqual(closed.startsAdded, [0]);
    const start = closed.list.find((e) => e.id === "sloc");
    // The w3i's start of player 1 (the ground round it isn't read here: at that place itself).
    assert.deepEqual([start?.player, start?.position[0], start?.position[1], start?.variation, start?.level], [0, 0, 0, 0, 0]);
    const placed = closed.list.find((e) => e.id === "hfoo" && e.position[0] === 64);
    assert.equal(placed?.position[2], heightAt(miniTerrain(), 64, 0));
    assert.notEqual(placed?.position[2], 300, "control: the footman was placed off the ground");
  }
});

test("what the save leaves alone the edit leaves alone: grounding off, the map's unit data unread, the terrain unread", async () => {
  const z = async (io: SaveRulesIo) => (await mcpEdit("units", placeCopy(64, 0, 300), io)).list.find((e) => e.position[0] === 64)?.position[2];
  assert.equal(await z(rules(closedLights, { groundOnSave: false })), 300);
  assert.equal(await z(rules(closedLights, { objects: async () => ({ skinOf, unitMovesKnown: false }) })), 300);
  const noGround = await mcpEdit("units", placeCopy(64, 0, 300), rules(closedLights, { terrain: async () => null as Terrain | null }));
  assert.deepEqual([noGround.startsAdded, noGround.list.some((e) => e.id === "sloc"), noGround.doc.version], [[], false, 13]);
});

test("a start deleted by the edit removes its player instead of getting a new one", async () => {
  const r = await mcpEdit("units", (f) => { f.list.splice(f.list.findIndex((e) => e.id === "sloc"), 1); }, rules(closedLights),
    (list) => list.push({ ...structuredClone(list[0]), id: "sloc", player: 0, position: [0, 0, 0] }));
  assert.deepEqual(r.startsAdded, []);
  assert.deepEqual((JSON.parse(r.infoText!) as { players: unknown[] }).players, []);
});

test("a partial load: the files keep their version, and nothing outside the open subterrains changes", async () => {
  const r = await mcpEdit("units", (f) => { placeCopy(64, 0, 300)(f); placeCopy(-64, 0, 300)(f); }, rules(closedLights, { open: (x) => x < 32 }));
  assert.equal(r.doc.version, 8);
  assert.equal(r.list.find((e) => e.position[0] === 64)?.position[2], 300);
  assert.equal(r.list.find((e) => e.position[0] === -64)?.position[2], heightAt(miniTerrain(), -64, 0));
  assert.deepEqual(r.startsAdded, [0]);
  const shut = await mcpEdit("units", removeLast, rules(closedLights, { open: (x) => x > 1000 }));
  assert.deepEqual([shut.startsAdded, shut.startsNotOpen], [[], [0]]);
  const doodads = await mcpEdit("doodads", placeCopy(192, -64, 0), rules(closedLights, { open: () => true }));
  assert.equal(doodads.doc.version, 8);
  assert.equal(doodads.list.at(-1)?.extras, undefined);
});
