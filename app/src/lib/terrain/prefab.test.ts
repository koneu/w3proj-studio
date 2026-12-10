import assert from "node:assert/strict";
import { test } from "node:test";
import { fragmentOf, groundOf, stampGround, turnFragment, type Fragment, type Turn } from "./fragment";
import { MAX_SIZE } from "./resize";
import { PREFAB_FORMAT, PREFAB_VERSION, PrefabError, prefabNameOf, prefabNameProblem, readPrefab, usedTiles, writePrefab } from "./prefab";
import { groundHeight, setGroundHeight, setWaterLevel, type Corner, type Terrain } from "./w3e";

// A small asymmetric piece: 3 × 2 corners (2 × 1 tiles), each corner told apart by its height (1 to 6, rows from the
// south), a cliff level higher on the north-east, two tiles, a tree and a footman off the centre.
const corner = (ground: number, texture = 0): Corner => {
  const c: Corner = {
    height: 0, water: 0, texture, variation: 0, cliffVariation: 0, cliffTexture: 0, layer: 2,
    ramp: false, blight: false, hasWater: false, boundary: false, rawHeight: 0x2000, rawWater: 0x2000, texExtra: 0,
  };
  setGroundHeight(c, ground);
  return c;
};
const land = (width: number, height: number, tiles: string[], cliffs = ["CLdi", "CLgr"]): Terrain => ({
  version: 12, tileset: "L", customTilesets: true, customTilesetsRaw: 1, groundTiles: tiles, cliffTiles: cliffs,
  width, height, offsetX: 0, offsetY: 0, corners: Array.from({ length: width * height }, () => corner(0)), trailer: new Uint8Array(0),
});

function piece(): Fragment {
  const t = land(3, 2, ["Ldrt", "Lgrs"]);
  t.corners.forEach((c, i) => setGroundHeight(c, i + 1));
  t.corners[2].texture = 1;
  t.corners[5].texture = 1;
  t.corners[5].layer = 3;
  t.corners[5].cliffTexture = 1;
  t.corners[4].variation = 7;
  t.corners[1].blight = true;
  setWaterLevel(t.corners[0], 0x2100);
  const centre: [number, number] = [128, 64];
  const tree = { list: "doodads" as const, entry: { id: "LTlt", variation: 2, position: [160, 96, 0], angle: 1, scale: [1, 1, 1.5], skinId: "LTlt", flags: 2, life: 100, itemTable: 4, itemSets: [], editorId: 77, trailer: [77, 0, 0] } };
  const footman = { list: "units" as const, entry: { id: "hfoo", variation: 0, position: [64, 32, 0], angle: 0, scale: [1, 1, 1], skinId: "hfoo", flags: 2, player: 3, unknown1: 0, unknown2: 0, hp: -1, mana: -1, itemTable: -1, itemSets: [], gold: 0, targetAcquisition: -1, level: 1, strength: 0, agility: 0, intelligence: 0, inventory: [{ slot: 0, id: "phea" }], abilities: [], randomType: 0, randomLevel: "010000", randomClass: 0, color: -1, waygate: 3, editorId: 12 } };
  return { ...fragmentOf([tree, footman], () => 0, centre), ground: groundOf(t, { x0: 0, y0: 0, x1: 2, y1: 1 }, centre) };
}

/** The prefab's corners as rows from the north, each corner by its height. */
const rows = (f: Fragment) => {
  const g = f.ground!;
  return Array.from({ length: g.height }, (_, y) => g.corners.slice((g.height - 1 - y) * g.width, (g.height - y) * g.width).map((c) => c.ground));
};

test("write, read, write gives the same text, and the fragment read is the one written", () => {
  const text = writePrefab(piece());
  const read = readPrefab(text);
  assert.equal(writePrefab(read), text);
  assert.deepEqual(rows(read), [[4, 5, 6], [1, 2, 3]]);
  assert.deepEqual(read.ground!.at, [-128, -64]);
  assert.deepEqual(read.objects.map((o) => [o.list, o.entry.id, o.at, o.angle]), [["doodads", "LTlt", [32, 32, 0], 1], ["units", "hfoo", [-64, -32, 0], 0]]);
  assert.equal(read.ground!.corners[0].water, 0x2100);
  assert.equal(read.ground!.corners[0].hasWater, true);
  assert.equal(read.ground!.corners[1].blight, true);
  assert.equal(read.ground!.corners[5].layer, 3);
  assert.equal(read.ground!.cliffs[read.ground!.corners[5].cliffTexture], "CLgr");
  assert.deepEqual(usedTiles(read).sort(), ["Ldrt", "Lgrs"]);
});

test("the file is stable: keys sorted, one corner or object per line, no creation numbers or map references", () => {
  const text = writePrefab(piece());
  assert.equal(writePrefab(piece()), text);
  const lines = text.split("\n");
  // Top-level keys in order.
  const keys = lines.filter((l) => /^ {2}"/.test(l)).map((l) => /^ {2}"(\w+)"/.exec(l)![1]);
  assert.deepEqual(keys, [...keys].sort());
  assert.deepEqual(keys, ["corners", "format", "ground", "objects", "version"]);
  const doc = JSON.parse(text);
  assert.equal(doc.format, PREFAB_FORMAT);
  assert.equal(doc.version, PREFAB_VERSION);
  assert.deepEqual(doc.ground, { at: [-128, -64], height: 2, width: 3 });
  // Six corner lines and two object lines, each a whole JSON object with sorted keys.
  const inner = lines.filter((l) => l.startsWith("    "));
  assert.equal(inner.length, 8);
  for (const l of inner) {
    const v = JSON.parse(l.trim().replace(/,$/, ""));
    assert.deepEqual(Object.keys(v), Object.keys(v).sort());
  }
  assert.equal(inner[0].trim(), '{"blight":false,"boundary":false,"cliff":"CLdi","cliffVariation":0,"ground":1,"hasWater":true,"layer":2,"ramp":false,"tile":"Ldrt","variation":0,"water":8448},');
  for (const gone of ["editorId", "trailer", "itemTable", "waygate", "position", "texExtra"]) assert.equal(text.includes(`"${gone}"`), false, `${gone} isn't written`);
  // The control: the fragment the prefab was made of had them.
  assert.equal(piece().objects[0].entry.editorId, 77);
});

test("a fragment with nothing, or a random unit from a group, isn't saved, saying why", () => {
  assert.throws(() => writePrefab({ format: "w3proj.fragment/1", objects: [] }), PrefabError);
  const f = piece();
  f.objects[1].entry.randomType = 1;
  assert.throws(() => writePrefab(f), (e: Error) => e instanceof PrefabError && /random/.test(e.message) && /hfoo/.test(e.message));
});

test("turned and mirrored: the corners and objects land as worked out by hand", () => {
  const read = readPrefab(writePrefab(piece()));
  const cases: [Turn, number[][], [number, number][]][] = [
    // Seen from above, north up: 4 5 6 over 1 2 3. The tree at (32, 32), the footman at (-64, -32).
    ["cw", [[1, 4], [2, 5], [3, 6]], [[32, -32], [-32, 64]]],
    ["ccw", [[6, 3], [5, 2], [4, 1]], [[-32, 32], [32, -64]]],
    ["mirrorX", [[6, 5, 4], [3, 2, 1]], [[-32, 32], [64, -32]]],
    ["mirrorY", [[1, 2, 3], [4, 5, 6]], [[32, -32], [-64, 32]]],
  ];
  for (const [turn, cells, at] of cases) {
    // Turned, written and read again: the file of a turned piece holds the turn.
    const turned = readPrefab(writePrefab(turnFragment(read, turn)));
    assert.deepEqual(rows(turned), cells, turn);
    assert.deepEqual(turned.objects.map((o) => [o.at[0], o.at[1]]), at, turn);
    // What stands on each corner goes with it: the raised corner (6) keeps its level and cliff type.
    const six = turned.ground!.corners.find((c) => c.ground === 6)!;
    assert.equal(six.layer, 3, turn);
    assert.equal(turned.ground!.cliffs[six.cliffTexture], "CLgr", turn);
  }
  // The angles: the tree faced 1 radian, a quarter turn clockwise is 1 - π/2.
  const cw = turnFragment(read, "cw");
  assert.ok(Math.abs(cw.objects[0].angle - (1 - Math.PI / 2 + Math.PI * 2)) < 1e-9);
});

test("placed in a map that numbers its tiles otherwise, the corners get the same tiles by id", () => {
  const read = readPrefab(writePrefab(piece()));
  const to = land(6, 6, ["Lgrs", "Lrok", "Ldrt"], ["CLgr", "CLdi"]);
  const g = read.ground!;
  stampGround(to, g, [2, 3], g.tiles.map((id) => to.groundTiles.indexOf(id)), g.cliffs.map((id) => to.cliffTiles.indexOf(id)));
  const at = (x: number, y: number) => to.corners[(3 + y) * 6 + 2 + x];
  assert.deepEqual([0, 1, 2].map((x) => to.groundTiles[at(x, 0).texture]), ["Ldrt", "Ldrt", "Lgrs"]);
  assert.deepEqual([0, 1, 2].map((x) => groundHeight(at(x, 1))), [4, 5, 6]);
  assert.equal(to.cliffTiles[at(2, 1).cliffTexture], "CLgr");
  assert.equal(at(2, 1).layer, 3);
});

test("malformed files are refused with a message, never half read", () => {
  const good = JSON.parse(writePrefab(piece()));
  const edit = (change: (d: Record<string, any>) => void) => { const d = structuredClone(good); change(d); return JSON.stringify(d); };
  const bad: [string, string][] = [
    ["not JSON", "{"],
    ["not an object", "[]"],
    ["another format", edit((d) => { d.format = "w3proj.fragment/1"; })],
    ["a newer version", edit((d) => { d.version = 2; })],
    ["no version", edit((d) => { delete d.version; })],
    ["an unknown field", edit((d) => { d.extra = 1; })],
    ["wider than a map", edit((d) => { d.ground.width = MAX_SIZE + 2; })],
    ["a width of 1", edit((d) => { d.ground.width = 1; })],
    ["a fractional height", edit((d) => { d.ground.height = 2.5; })],
    ["too few corners", edit((d) => { d.corners.pop(); })],
    ["corners without ground", edit((d) => { delete d.ground; })],
    ["ground of infinity", writePrefab(piece()).replace('"ground":1,', '"ground":1e999,')],
    ["ground as a string", edit((d) => { d.corners[0].ground = "1"; })],
    ["ground off the quarter grid", edit((d) => { d.corners[0].ground = 1.1; })],
    ["a layer of 16", edit((d) => { d.corners[0].layer = 16; })],
    ["a water level past 14 bits", edit((d) => { d.corners[0].water = 0x4000; })],
    ["a tile id of 3 letters", edit((d) => { d.corners[0].tile = "Ldr"; })],
    ["a raw cliff number naming a listed type", edit((d) => { d.corners[0].cliff = 0; })],
    ["a corner with an extra field", edit((d) => { d.corners[0].texture = 3; })],
    ["a corner that's null", edit((d) => { d.corners[0] = null; })],
    ["objects missing", edit((d) => { delete d.objects; })],
    ["an object in another list", edit((d) => { d.objects[0].list = "regions"; })],
    ["an object at a string", edit((d) => { d.objects[0].at = ["0", 0, 0]; })],
    ["an object far off", edit((d) => { d.objects[0].at = [1e12, 0, 0]; })],
    ["an object with two coordinates", edit((d) => { d.objects[0].at = [0, 0]; })],
    ["an object with a creation number", edit((d) => { d.objects[0].entry.editorId = 3; })],
    ["an object without a type", edit((d) => { delete d.objects[0].entry.id; })],
    ["a scale of two numbers", edit((d) => { d.objects[0].entry.scale = [1, 1]; })],
    ["a negative variation", edit((d) => { d.objects[0].entry.variation = -1; })],
    ["life past a byte", edit((d) => { d.objects[0].entry.life = 256; })],
    ["an inventory item without a slot", edit((d) => { d.objects[1].entry.inventory = [{ id: "phea" }]; })],
    ["a unit field on a doodad", edit((d) => { d.objects[0].entry.player = 1; })],
    ["nothing at all", edit((d) => { delete d.ground; delete d.corners; d.objects = []; })],
    ["free that isn't true", edit((d) => { d.free = false; })],
  ];
  for (const [what, text] of bad) {
    assert.throws(() => readPrefab(text), (e: Error) => e instanceof PrefabError && e.message.length > 10, what);
  }
  // The control: the unchanged file reads.
  assert.doesNotThrow(() => readPrefab(JSON.stringify(good)));
});

test("hostile rounds: cut and flipped files give a fragment or a PrefabError, nothing else, and quickly", () => {
  const text = writePrefab(piece());
  let seed = 12345;
  const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const started = Date.now();
  let refused = 0;
  for (let round = 0; round < 3000; round++) {
    let t = text;
    const how = round % 3;
    if (how === 0) t = t.slice(0, Math.floor(random() * t.length));
    else {
      const chars = [...t];
      for (let i = 0; i < 1 + Math.floor(random() * 4); i++) chars[Math.floor(random() * chars.length)] = how === 1 ? String.fromCharCode(32 + Math.floor(random() * 95)) : "9";
      t = chars.join("");
    }
    try {
      const f = readPrefab(t);
      // What was read writes as a prefab again.
      writePrefab(f);
    } catch (e) {
      assert.ok(e instanceof PrefabError, `round ${round}: ${(e as Error).stack}`);
      refused++;
    }
  }
  assert.ok(refused > 1000, `${refused} of 3000 refused`);
  assert.ok(Date.now() - started < 20_000);
});

test("prefab names and paths", () => {
  assert.equal(prefabNameProblem("Ruined Tower"), null);
  for (const bad of ["", " x", "x.", "a/b", "a\\b", "a:b", "nul", "x".repeat(101)]) assert.ok(prefabNameProblem(bad), bad);
  assert.equal(prefabNameOf("prefabs/Ruined Tower.prefab.json"), "Ruined Tower");
  assert.equal(prefabNameOf("prefabs/sub/a.prefab.json"), null);
  assert.equal(prefabNameOf("map/a.prefab.json"), null);
  assert.equal(prefabNameOf("prefabs/a.json"), null);
});
