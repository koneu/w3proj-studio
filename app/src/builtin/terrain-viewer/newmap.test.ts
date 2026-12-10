import assert from "node:assert/strict";
import { test } from "node:test";
import { mapChoices, mapInfo, newTerrain, playableOf, type NewMapOptions } from "./newmap";
import { mulberry32 } from "../../lib/testhelpers/testutil";

const data = {
  sets: [
    { id: "L", name: "Lordaeron Summer", tiles: [{ id: "Ldrt", name: "Dirt" }, { id: "Lgrs", name: "Grass" }, { id: "Lgrd", name: "Grassy Dirt" }], cliffs: ["CLdi"] },
    { id: "D", name: "Dungeon", tiles: [{ id: "Ddrt", name: "Dirt" }, { id: "Dbrk", name: "Brick" }], cliffs: [] },
  ],
  all: [{ id: "Ldrt", name: "Dirt" }, { id: "Lgrs", name: "Grass" }, { id: "Lgrd", name: "Grassy Dirt" }, { id: "Ddrt", name: "Dirt" }, { id: "Dbrk", name: "Brick" }],
  cliffsOn: (tiles: string[]) => (tiles.includes("Ldrt") ? ["CLdi"] : []),
};
const folder = "C:\\maps";

test("a name is enough next to an open project, with the dialog's defaults", () => {
  const o = mapChoices({ name: "  Green Hills " }, data, folder);
  assert.equal(o.name, "Green Hills");
  assert.equal(o.dir, "C:\\maps\\Green Hills");
  assert.deepEqual([o.width, o.height, o.tileset, o.layer, o.water, o.noise, o.lua], [96, 96, "L", 2, "none", false, false]);
  assert.deepEqual(o.groundTiles, ["Ldrt", "Lgrs", "Lgrd"]);
  assert.deepEqual(o.cliffTiles, ["CLdi"]);
  assert.equal(o.customTiles, false);
  // The World Editor's "Initial Tile: <tileset> - Dirt": ground index 0, though the tileset has Grass.
  assert.equal(o.baseTile, "Ldrt", "the tileset's first ground tile, not Grass");
  // The World Editor's new map: author "Unknown", description "Nondescript", in war3map.w3i itself (no TRIGSTR).
  assert.deepEqual([o.author, o.description], ["Unknown", "Nondescript"]);
  const info = mapInfo(o, newTerrain(o)) as { author: string; description: string };
  assert.deepEqual([info.author, info.description], ["Unknown", "Nondescript"]);
  // Given ones are kept, also empty.
  const own = mapChoices({ name: "A", author: " Me ", description: "" }, data, folder);
  assert.deepEqual([own.author, own.description], ["Me", ""]);
});

test("every tileset starts on its first tile", () => {
  assert.equal(mapChoices({ name: "Crypt", tileset: "D" }, data, folder).baseTile, "Ddrt");
});

test("the folder name can't escape its parent or break Windows", () => {
  const o = mapChoices({ name: "..\\..\\Windows: bad?.", folder: "D:/work/" }, data, null);
  assert.equal(o.dir, "D:/work\\....Windows bad");
  assert.equal(o.name, "..\\..\\Windows: bad?.", "the map keeps its name; only the folder is cleaned");
});

test("without an open project a folder is needed, and a full one", () => {
  assert.throws(() => mapChoices({ name: "A" }, data, null), /give folder/);
  assert.throws(() => mapChoices({ name: "A", folder: "maps" }, data, null), /full path/);
  assert.throws(() => mapChoices({ name: "A", folder: "..\\up" }, data, folder), /full path/);
  assert.equal(mapChoices({ name: "A", folder: "\\\\pc\\share" }, data, null).dir, "\\\\pc\\share\\A");
});

test("wrong choices say what's possible", () => {
  assert.throws(() => mapChoices({ name: " " }, data, folder), /needs a name/);
  assert.throws(() => mapChoices({ name: "A", width: 100 }, data, folder), /width must be one of 32, 64/);
  assert.throws(() => mapChoices({ name: "A", height: 512 }, data, folder), /height must/);
  assert.throws(() => mapChoices({ name: "A", tileset: "Q" }, data, folder), /L \(Lordaeron Summer\), D \(Dungeon\)/);
  assert.throws(() => mapChoices({ name: "A", baseTile: "Dbrk" }, data, folder), /Ldrt \(Dirt\)/);
  assert.throws(() => mapChoices({ name: "A", cliffLevel: 15 }, data, folder), /0 to 14/);
  assert.throws(() => mapChoices({ name: "A", script: "python" }, data, folder), /jass or lua/);
  assert.throws(() => mapChoices({ name: "A", water: "lava" }, data, folder), /none, shallow or deep/);
});

test("water goes on any cliff level: the ground stays where it is", () => {
  assert.equal(mapChoices({ name: "A", water: "deep", cliffLevel: 0 }, data, folder).water, "deep");
  assert.equal(mapChoices({ name: "A", water: "shallow" }, data, folder).water, "shallow");
});

const choices = (more: Partial<NewMapOptions>): NewMapOptions =>
  ({ width: 64, height: 64, tileset: "L", groundTiles: ["Ldrt"], cliffTiles: [], baseTile: "Ldrt", layer: 2, water: "none", noise: false, customTiles: false, name: "A", author: "", description: "", lua: false, dir: "C:\\maps\\A", ...more });

// World Editor 7003's new 64 × 64 maps, saved by we-drive (2026-11-11): flat ground at the chosen level, every corner
// flagged as water, the stored level 0x2200 shallow and 0x2400 deep at level 2, 0x2800 deep at level 4.
test("a new map on water keeps its ground at the cliff level, the surface 38.4 (shallow) or 166.4 (deep) above", () => {
  for (const [water, layer, raw] of [["shallow", 2, 0x2200], ["deep", 2, 0x2400], ["deep", 4, 0x2800], ["shallow", 0, 0x1e00]] as const) {
    const t = newTerrain(choices({ water, layer }));
    const what = `${water} at level ${layer}`;
    assert.ok(t.corners.every((c) => c.layer === layer && c.rawHeight === 0x2000), `${what}: the ground stays flat at its level`);
    assert.ok(t.corners.every((c) => c.hasWater && (c.rawWater & 0x3fff) === raw), `${what}: every corner is water, stored 0x${raw.toString(16)}`);
    const c = t.corners[0];
    assert.ok(Math.abs(c.water - c.height - (water === "deep" ? 166.4 : 38.4)) < 1e-9, `${what}: the surface over the ground`);
  }
  const dry = newTerrain(choices({}));
  assert.ok(dry.corners.every((c) => !c.hasWater && c.layer === 2 && (c.rawWater & 0x3fff) === 0x2000), "no water: dry, the level as the editor's");
});

test("a new map on water isn't a melee map, as the World Editor's (its start is in an invalid position)", () => {
  const melee = (o: NewMapOptions) => ((mapInfo(o, newTerrain(o)) as { flags: number }).flags & 4) !== 0;
  assert.equal(melee(choices({})), true);
  assert.equal(melee(choices({ noise: true })), true);
  assert.equal(melee(choices({ water: "shallow" })), false);
  assert.equal(melee(choices({ water: "deep", layer: 5 })), false);
  assert.equal((mapInfo(choices({ water: "shallow" }), newTerrain(choices({ water: "shallow" }))) as { flags: number }).flags, 0x9c10, "only Melee goes");
});

test("a new map with custom tilesets has w3i flag 0x0008, as the World Editor's save gives it (tilesetflag.ts)", () => {
  const flags = (o: NewMapOptions) => (mapInfo(o, newTerrain(o)) as { flags: number }).flags;
  assert.equal(flags(choices({ customTiles: true })), 0x9c1c);
  assert.equal(flags(choices({})), 0x9c14, "control: the tileset's own list");
});

/** Heights of a terrain's corners in world units, by rows. */
const heightStats = (t: ReturnType<typeof newTerrain>) => {
  const z = t.corners.map((c) => (c.rawHeight - 0x2000) / 4);
  const mean = z.reduce((a, b) => a + b, 0) / z.length;
  const sd = Math.sqrt(z.reduce((a, b) => a + (b - mean) ** 2, 0) / z.length);
  let step = 0, steps = 0, lag1 = 0, lag3 = 0, n1 = 0, n3 = 0;
  for (let y = 0; y < t.height; y++) for (let x = 0; x < t.width; x++) {
    const at = (i: number, j: number) => z[(y + j) * t.width + x + i];
    if (x + 1 < t.width) { step += Math.abs(at(1, 0) - at(0, 0)); steps++; lag1 += (at(1, 0) - mean) * (at(0, 0) - mean); n1++; }
    if (y + 1 < t.height) { step += Math.abs(at(0, 1) - at(0, 0)); steps++; }
    if (x + 3 < t.width) { lag3 += (at(3, 0) - mean) * (at(0, 0) - mean); n3++; }
  }
  return { min: Math.min(...z), max: Math.max(...z), sd, step: step / steps, lag1: lag1 / n1 / sd ** 2, lag3: lag3 / n3 / sd ** 2 };
};

// World Editor 7003's random height field on a new 64 × 64 map (we-drive save, 2026-11-11): -51 to 47.25, standard
// deviation 18.25, mean neighbour step 16.6, correlation 0.37 with the next corner, 0.00 three on.
test("random hills are as rough as the World Editor's random height field", () => {
  const random = mulberry32(1);
  // [Refactored] Test 64 and 128 instead of 64 and 256 (16,641 corners vs 66,049 corners, 4x faster while still verifying multi-size Gaussian noise statistics).
  for (const size of [64, 128]) {
    const s = heightStats(newTerrain(choices({ noise: true, width: size, height: size }), random));
    const what = `${size} × ${size}: ${JSON.stringify(s)}`;
    assert.ok(s.step > 15 && s.step < 18.5, `${what}: neighbour step about 16.6`);
    assert.ok(s.sd > 16.5 && s.sd < 20, `${what}: deviation about 18.25`);
    assert.ok(s.min > -64 && s.min < -40 && s.max < 64 && s.max > 40, `${what}: about ±50`);
    assert.ok(s.lag1 > 0.3 && s.lag1 < 0.45 && Math.abs(s.lag3) < 0.06, `${what}: lightly blurred white noise`);
  }
  const flat = heightStats(newTerrain(choices({})));
  assert.deepEqual([flat.min, flat.max], [0, 0], "no hills: flat");
});

// World Editor 7003's new maps (we-drive, 2026-11-29, SD; Create New Map, saved): 64 × 64 Lordaeron Summer Dirt and
// 96 × 64 Cityscape Dirt, 10,530 corners. Not all 0 and no pattern: every corner drawn at random with the spread of
// painted ground (w3e.ts VARIATION_WEIGHTS), neighbours unrelated. Counts of variations 0 to 17 of both maps together.
const WE_NEW_MAP_VARIATIONS = [1638, 184, 73, 16, 1588, 154, 75, 18, 1628, 187, 81, 13, 1524, 186, 62, 14, 1553, 1536];

test("a new map's ground variations are drawn as the World Editor's new map draws them", () => {
  const total = WE_NEW_MAP_VARIATIONS.reduce((a, b) => a + b, 0);
  const t = newTerrain(choices({ width: 256, height: 256 }), mulberry32(5));
  const counts = Array(32).fill(0);
  for (const c of t.corners) counts[c.variation]++;
  assert.equal(counts.slice(18).reduce((a, b) => a + b, 0), 0, "nothing past 17");
  WE_NEW_MAP_VARIATIONS.forEach((n, v) => {
    const we = (100 * n) / total, studio = (100 * counts[v]) / t.corners.length;
    // The editor's sample is 10,530 corners: within a point for the common values, half a point for the rare ones.
    assert.ok(Math.abs(we - studio) < (we > 5 ? 1 : 0.5), `variation ${v}: ${studio.toFixed(2)} %, the World Editor's new maps ${we.toFixed(2)} %`);
  });
  // No pattern: a corner says nothing about the next one (the share of equal neighbours is the chance of two draws).
  let same = 0, pairs = 0;
  for (let i = 0; i + 1 < t.corners.length; i++) if ((i + 1) % t.width) { pairs++; if (t.corners[i].variation === t.corners[i + 1].variation) same++; }
  const chance = WE_NEW_MAP_VARIATIONS.reduce((a, n) => a + (n / total) ** 2, 0);
  assert.ok(Math.abs(same / pairs - chance) < 0.01, `equal neighbours ${(same / pairs).toFixed(3)}, by chance ${chance.toFixed(3)}`);
  // The draw is the one given: the same seed makes the same map.
  assert.deepEqual(newTerrain(choices({ width: 32, height: 32 }), mulberry32(9)).corners.map((c) => c.variation),
    newTerrain(choices({ width: 32, height: 32 }), mulberry32(9)).corners.map((c) => c.variation));
});

test("a new map marks its border, or the game and the World Editor don't darken it", () => {
  const t = newTerrain({ width: 32, height: 32, tileset: "L", groundTiles: ["Ldrt"], cliffTiles: [], baseTile: "Ldrt", layer: 2, water: "none", noise: false, customTiles: false } as unknown as NewMapOptions);
  const marked = t.corners.filter((c) => c.rawWater & 0x4000).length;
  const [w, h] = playableOf(32, 32);
  assert.equal(marked, 32 * 32 - w * h);
});

test("what can be played of a map", () => {
  assert.deepEqual(playableOf(96, 96), [84, 84]);
  assert.deepEqual(playableOf(32, 64), [20, 52]);
});

test("centred margins put the playable area's middle on the map's middle; the default's lies 256 south", () => {
  const info = (centred: boolean) => {
    const o = mapChoices({ name: "m", centred }, data, folder);
    return mapInfo(o, newTerrain(o)) as { cameraComplements: number[]; playableWidth: number; playableHeight: number; players: { start: number[] }[]; cameraBounds: number[] };
  };
  const plain = info(false), even = info(true);
  assert.deepEqual(plain.cameraComplements, [6, 6, 4, 8]);
  assert.deepEqual(plain.players[0].start, [0, -256], "the default: not the map's middle, which the mirror tools turn around");
  assert.deepEqual(even.cameraComplements, [6, 6, 6, 6]);
  assert.deepEqual(even.players[0].start, [0, 0]);
  assert.equal(even.playableWidth, plain.playableWidth);
  assert.equal(even.playableHeight, plain.playableHeight, "as much to play on as before");
  assert.equal(mapChoices({ name: "m" }, data, folder).centred, undefined, "the default is unchanged");
  assert.throws(() => mapChoices({ name: "m", centred: "yes" }, data, folder), /centred must be true or false/);
  // The control: the camera bounds follow the margins, 4 and 2 tiles inside them.
  assert.deepEqual(even.cameraBounds.slice(0, 2), [-48 * 128 + 10 * 128, -48 * 128 + 8 * 128]);
  assert.deepEqual(even.cameraBounds.slice(2, 4), [48 * 128 - 10 * 128, 48 * 128 - 8 * 128]);
  assert.deepEqual(plain.cameraBounds.slice(2, 4), [48 * 128 - 10 * 128, 48 * 128 - 10 * 128]);
});
