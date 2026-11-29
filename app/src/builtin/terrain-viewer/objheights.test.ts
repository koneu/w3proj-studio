import assert from "node:assert/strict";
import { test } from "node:test";
import { doodadGround, dropToGround, ELEVATION_RADIUS_UNKNOWN, ELEVATION_SAMPLE_OFFSET, movedHeight, parseHeight, pastedFlags, pastedHeight, placedDrawZ, resetFixedHeight, savedUnitZ, uniformDefaultHeight, uniformHeight, unitDrawHeight, unitGround, unitZTolerance, type DrawnType } from "./objheights";
import { groundUnits } from "./placedsave";
import type { Skin } from "./objects";
import { FIXED_HEIGHT } from "./selectionkeys";
import { floatingLevelAt, heightAt, parseW3e, waterSurfaceAt } from "../../lib/terrain/w3e";
import { w3eFromText } from "../../lib/terrain/w3etext";
import { fragmentOf, turnFragment, type Turn } from "../../lib/terrain/fragment";
import { copyCentre, pasteCentreAt } from "./placement";

test("ships float on the water surface, whatever height the placement file gives them", () => {
  // 03_Water_Ford_Lake_Boats: the transport (hbot), destroyer and battleship are stored at z 0, the sea bed;
  // UnitData.slk gives them movetp "float". In the game they sit on the water.
  assert.equal(unitDrawHeight("float", 0, 38.4), 38.4);
  assert.equal(unitDrawHeight("float", -120, -51.2), -51.2, "a surface below zero");
  // Naga and sea turtles (amph) swim on the surface where there is water, and walk on the ground elsewhere.
  assert.equal(unitDrawHeight("amph", -60, 38.4), 38.4);
  assert.equal(unitDrawHeight("amph", 12, null), 12);
  // Without the ground (a type not known as a unit) the others stay where they are stored.
  for (const m of ["foot", "horse", "fly", "hover", "_", "", undefined]) assert.equal(unitDrawHeight(m, -20, 38.4), -20, String(m));
  // A ship on dry ground (no surface, or the surface under the ground) stays on the ground.
  assert.equal(unitDrawHeight("float", 64, null), 64);
  assert.equal(unitDrawHeight("float", 64, 38.4), 64);
  assert.equal(unitDrawHeight("float", 0, null, { ground: 64, height: 0 }), 64, "on the ground, whatever was stored");
  assert.equal(unitDrawHeight("float", 0, 38.4, { ground: -100, height: 0 }), 38.4, "on the surface over its bed");
});

test("units are drawn at their flying height over the ground, whatever height is stored", () => {
  // we-drive on copies of map 03 (2026-11-09): gryphons (moveHeight 240) stored at 0, 256 and 600 on ground 256 all
  // flew 240 over it; footmen stored at 0, 256 and 600 all stood on it; a footman given 300 flew.
  for (const stored of [0, 256, 600]) {
    assert.equal(unitDrawHeight("fly", stored, null, { ground: 256, height: 240 }), 496, `gryphon stored at ${stored}`);
    assert.equal(unitDrawHeight("foot", stored, null, { ground: 256, height: 0 }), 256, `footman stored at ${stored}`);
  }
  assert.equal(unitDrawHeight("foot", 256, null, { ground: 256, height: 300 }), 556, "a footman with a flying height");
  assert.equal(unitDrawHeight("hover", 0, null, { ground: 256, height: 50 }), 306, "a banshee hovers");
  assert.equal(unitDrawHeight("_", 7, null, { ground: 128, height: 0 }), 128, "a building on the ground");
  // Over water a flyer is over the bed, not the surface (its shadow lies close under it on the lake).
  assert.equal(unitDrawHeight("fly", 0, 38.4, { ground: -300, height: 240 }), -60);
  // A flying ship higher than the surface stays at its height.
  assert.equal(unitDrawHeight("float", 0, 38.4, { ground: -100, height: 200 }), 100);
  // A broken flying height (NaN from a damaged table) counts as none.
  assert.equal(unitDrawHeight("fly", 0, null, { ground: 10, height: NaN }), 10);
  // An object that isn't a unit type (no movement type) keeps its stored height.
  assert.equal(unitDrawHeight(undefined, 77, null, { ground: 10, height: 240 }), 77);
});

test("a pasted doodad keeps the height it was copied at when preserving, else stands on the ground", () => {
  // we-drive 2026-11-12: a fixed rock at 200 (copied over ground 0) pasted onto ground 64 stayed at 200, not 264;
  // one at 64 (over ground 64) pasted onto ground 0 stayed at 64; a plain one at 0 stayed at 0 in ground 64.
  assert.equal(pastedHeight(64, 200, true), 200);
  assert.equal(pastedHeight(0, 64, true), 64);
  assert.equal(pastedHeight(64, 0, true), 0, "a doodad that had no height of its own keeps its height too");
  // Off (the editor's default): the ground, fixed or not.
  assert.equal(pastedHeight(64, 200, false), 64);
  assert.equal(pastedHeight(-25, 0, false), -25);
});

test("preserving gives every pasted doodad a fixed height, not preserving takes it away; the other flags stay", () => {
  assert.equal(pastedFlags(2 | FIXED_HEIGHT, true), 2 | FIXED_HEIGHT);
  assert.equal(pastedFlags(2, true), 2 | FIXED_HEIGHT, "a plain doodad pasted with Preserve on is fixed (the editor saved 6)");
  assert.equal(pastedFlags(2 | FIXED_HEIGHT | 1, false), 2 | 1);
  assert.equal(pastedFlags(2, false), 2);
});

test("a height is typed as a plain number", () => {
  assert.equal(parseHeight(" 128 "), 128);
  assert.equal(parseHeight("-16,5"), -16.5);
  assert.equal(parseHeight("+.5"), 0.5);
  for (const bad of ["", "abc", "1e9", "12px", "NaN", "Infinity", "1.2.3", "--4"]) assert.equal(parseHeight(bad), null, bad);
});

test("uniform heights give every doodad the one height and a fixed flag", () => {
  const a = uniformHeight({ position: [10, 20, 5], flags: 2 }, 64);
  assert.deepEqual(a, { position: [10, 20, 64], flags: 2 | FIXED_HEIGHT });
  const noFlags = uniformHeight({ position: [1, 2, 3] }, 64);
  assert.equal(noFlags?.flags, 2 | FIXED_HEIGHT, "a doodad read without flags is a placed one");
  assert.equal(uniformHeight({ position: [1, 2, 64], flags: 2 | FIXED_HEIGHT }, 64), null, "already there");
  assert.deepEqual(uniformHeight({ position: [1, 2, 64], flags: 2 }, 64)?.flags, 2 | FIXED_HEIGHT, "same z, but it followed the ground: now it holds");
});

test("uniform heights default to the selection's mean height, as the World Editor sets them", () => {
  const at = (z: number) => ({ position: [0, 0, z] });
  assert.equal(uniformDefaultHeight([at(100), at(150), at(170.9375)]), 140.3125, "the mean, not the first doodad's height");
  assert.equal(uniformDefaultHeight([at(-32)]), -32);
  assert.equal(uniformDefaultHeight([]), null, "nothing selected");
});

test("resetting a fixed height puts the object on the ground and lets it follow again", () => {
  const r = resetFixedHeight({ position: [10, 20, 300], flags: 2 | FIXED_HEIGHT | 1 }, 96);
  assert.deepEqual(r, { position: [10, 20, 96], flags: 2 | 1 });
  assert.equal(resetFixedHeight({ position: [10, 20, 300], flags: 2 }, 96), null, "no fixed height, nothing to reset");
  assert.equal(resetFixedHeight({ position: [10, 20, 300] }, 96), null);
});

test("dropToGround puts objects on the ground and clears fixed height only for doodads", () => {
  assert.deepEqual(dropToGround({ position: [10, 20, 300], flags: 2 | FIXED_HEIGHT | 1 }, 96, true), { position: [10, 20, 96], flags: 2 | 1 });
  assert.deepEqual(dropToGround({ position: [10, 20, 96], flags: 2 | FIXED_HEIGHT }, 96, true), { position: [10, 20, 96], flags: 2 });
  assert.deepEqual(dropToGround({ position: [10, 20, 300], flags: 2 }, 96, true), { position: [10, 20, 96] });
  assert.equal(dropToGround({ position: [10, 20, 96], flags: 2 }, 96, true), null);
  assert.deepEqual(dropToGround({ position: [10, 20, 300], flags: FIXED_HEIGHT }, 96, false), { position: [10, 20, 96] });
  assert.equal(dropToGround({ position: [10, 20, 96] }, 96, false), null);
});

// we-drive 2026-11-12: a rock with flags 6 at 300 over ground 256, nudged right once: on (the default) it was saved at
// 256 with flags 2, off at 300 with flags 6.
test("moving a fixed doodad with Reset Fixed Object Heights on puts it on the ground and clears the flag", () => {
  const rock = { position: [0, 0, 300], flags: 2 | FIXED_HEIGHT };
  assert.deepEqual(movedHeight(rock, 256, true, true), { z: 256, flags: 2 });
  assert.deepEqual(movedHeight({ position: [0, 0, 300], flags: 2 | FIXED_HEIGHT | 1 }, 256, true, true), { z: 256, flags: 2 | 1 }, "other flags stay");
  assert.deepEqual(movedHeight({ position: [0, 0, 300], flags: FIXED_HEIGHT }, 256, true, true), { z: 256, flags: 0 });
});

test("moving a fixed doodad with Reset Fixed Object Heights off keeps its height and flags", () => {
  const rock = { position: [0, 0, 300], flags: 2 | FIXED_HEIGHT };
  assert.deepEqual(movedHeight(rock, 256, true, false), { z: 300, flags: 6 });
});

// Verification round 3 and we-drive 2026-11-13: a 64 x 64 map with a plateau at 256 (x 512..1664, y 256..1408), a ramp
// rising 64 per 128 east (x -1536..-512), a lake with its bed at -128 and its water at the default level (x -1536..-256,
// y -1664..-512); units stored at the heights below, the map saved by the World Editor and read back.
test("savedUnitZ: the World Editor saves every unit on the ground, a ship in water on the surface", () => {
  const N = 65, H = Array.from({ length: N }, () => new Array<number>(N).fill(0)), F = Array.from({ length: N }, () => new Array<number>(N).fill(0));
  const ix = (x: number) => (x + 4096) / 128, row = (y: number) => 64 - (y + 4096) / 128;
  for (let y = 256; y <= 1408; y += 128) for (let x = 512; x <= 1664; x += 128) H[row(y)][ix(x)] = 1024;
  for (let y = 256; y <= 1408; y += 128) for (let x = -1536; x <= -512; x += 128) H[row(y)][ix(x)] = ((x + 1536) / 128) * 64;
  for (let y = -1664; y <= -512; y += 128) for (let x = -1536; x <= -256; x += 128) { H[row(y)][ix(x)] = -512; F[row(y)][ix(x)] = 4; }
  const text = ["W3E version 12", "tileset L", "custom-tilesets 0", "ground Ldrt", "cliffs CLdi", "corners 65 65", "offset -4096 -4096",
    "[height]", ...H.map((r) => r.join(" ")), "[water] all 0", "[water-bits] all 0", "[texture] all 0", "[variation] all 0",
    "[cliff-variation] all 0", "[cliff-texture] all f", "[layer] all 2", "[flags]", ...F.map((r) => r.map(String).join(""))].join("\n");
  const terrain = parseW3e(w3eFromText(text));
  const saved = (moveType: string | undefined, x: number, y: number) => Math.fround(savedUnitZ(moveType, heightAt(terrain, x, y), waterSurfaceAt(terrain, x, y)));
  // [movetp, x, y, the height the World Editor wrote] (the stored heights, 0, 300 or 500, don't count).
  const cases: [string | undefined, number, number, number][] = [
    ["foot", 768, 1024, 256], ["foot", -1024, 768, 64], ["foot", -896, -1024, -128], ["foot", 2048, -1792, 0], ["foot", 128, -128, 0],
    ["fly", 1024, 640, 256], ["fly", -512, -640, -128],
    ["float", -768, -1152, -89.6], ["float", 2048, 2048, 0],
    ["amph", -1152, -1280, -128], ["amph", -640, -768, -128],
    ["_", 1152, 896, 256], ["_", 2560, -2048, 0],
    // An item, a start location: no movement type.
    [undefined, -512, -1408, -128], [undefined, 1280, 1280, 256], [undefined, -2176, 640, 0],
  ];
  for (const [m, x, y, z] of cases) assert.equal(saved(m, x, y), Math.fround(z), `${m} at ${x}, ${y}`);
});

/** The ground of tests/fixtures/we-specs/unit-ground-bumpy.w3x (make-building-ground.mjs): every corner at a random
 *  height 0..255 from mulberry32 with the seed 20261118, in corner order from the south-west. */
function bumpyTerrain() {
  let seed = 20261118;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const heights = Array.from({ length: 65 * 65 }, () => Math.floor(random() * 256));
  const rows = Array.from({ length: 65 }, (_, r) => Array.from({ length: 65 }, (_, x) => String(4 * heights[(64 - r) * 65 + x])).join(" "));
  return parseW3e(w3eFromText(["W3E version 12", "tileset L", "custom-tilesets 0", "ground Ldrt", "cliffs CLdi", "corners 65 65", "offset -4096 -4096",
    "[height]", ...rows, "[water] all 0", "[water-bits] all 0", "[texture] all 0", "[variation] all 0",
    "[cliff-variation] all 0", "[cliff-texture] all f", "[layer] all 2", "[flags] all 0"].join("\n")));
}

// we-compare building-ground (branch we-compare-10, 2026-11-18): the World Editor's saves of unit-ground-bumpy.w3x, every
// unit stored at 999 before. [type, x, y, facing, the height the editor wrote]; the types as UnitSkin.txt and
// UnitBalance.slk give them in SD (and HD where marked).
test("unitGround: a building on the highest of its sample points, a unit on their mean, as the World Editor saves them", () => {
  const terrain = bumpyTerrain();
  const merchant = { elevPts: 4, collision: 50, building: true, modelScale: 1 };
  const cases: [string, { elevPts?: number; collision?: number; building?: boolean; modelScale?: number }, number, number, number, number][] = [
    ["goblin merchant", merchant, -250, -2356, 0.82030475, 205.11852],
    ["town hall", { elevPts: 4, collision: 176, building: true, modelScale: 1 }, -2420, -2263, 1.7104226, 215.86775],
    ["tavern", merchant, 315, -1828, 0.2268928, 204.7872],
    ["farm (Scaling Value 0.85)", { ...merchant, collision: 72, modelScale: 0.85 }, 1379, -2705, 2.6005406, 165.76613],
    ["mercenary camp (SD 0.8)", { ...merchant, modelScale: 0.8 }, -1878, -1843, 4.24115, 121.46303],
    ["mercenary camp (HD 1.05)", { ...merchant, modelScale: 1.05 }, -1878, -1843, 4.24115, 126.0839],
    ["merchant with Sample Points 2", { ...merchant, elevPts: 2 }, -1864, 192, 1.2217305, 96.66147],
    ["sea turtle (collision 48)", { elevPts: 4, collision: 48, modelScale: 0.8 }, 2388, -1793, 3.3161256, 156.10303],
    ["hatchling turtle (collision 32)", { elevPts: 4, collision: 32, modelScale: 0.4 }, 792, -1304, 0.6806784, 114.34363],
    ["red dragon (2 points, collision 48)", { elevPts: 2, collision: 48, modelScale: 0.7 }, -2883, -743, 4.9218283, 197.82028],
    ["gryphon rider (2 points, collision 8)", { elevPts: 2, collision: 8, modelScale: 1.2 }, 1364, -753, 3.0543263, 88.49722],
    ["footman given Sample Points 4", { elevPts: 4, collision: 31 }, -1408, 736, 4.066617, 116.60849],
    ["footman", { collision: 31 }, -2714, -2733, 3.3335788, 108.63904],
    ["gold mine (no sample points)", { collision: 50, building: true }, 1769, -2336, 1.0471976, 95.23828],
  ];
  for (const [name, type, x, y, facing, z] of cases) {
    const ground = unitGround(terrain, x, y, facing, type);
    assert.ok(ground !== null && Math.abs(ground - z) < 0.01, `${name}: ${ground} against the editor's ${z}`);
  }
  // Control: the point under the town hall is 11 below the editor's height.
  assert.ok(Math.abs(heightAt(terrain, -2420, -2263) - 215.86775) > 10);
  // Sample Points 3 (the siege engines hmtt, hrtt, ...): no rule found, the save leaves a stored height near the ground alone.
  assert.equal(unitGround(terrain, -347, 1781, 3.7873645, { elevPts: 3, collision: 32 }), null);
  assert.equal(unitZTolerance(false), 32);
  assert.equal(unitZTolerance(true), 0.01);
  // 1 and 8 points, and 4 at a collision size of 0, are the point under it (custom footmen h101, h104, h102).
  for (const type of [{ elevPts: 1, collision: 31 }, { elevPts: 8, collision: 31 }, { elevPts: 4, collision: 0 }]) {
    assert.equal(unitGround(terrain, 100, 200, 1, type), heightAt(terrain, 100, 200), JSON.stringify(type));
  }
  // An unknown type stands on the point under it.
  assert.equal(unitGround(terrain, 100, 200, 1, undefined), heightAt(terrain, 100, 200));
});

test("a unit with Sample Points is drawn at the height the save writes for it (groundUnits), not at the point under it", () => {
  const terrain = bumpyTerrain();
  const types: [string, DrawnType][] = [
    ["town hall", { elevPts: 4, collision: 176, building: true, modelScale: 1, moveType: "_" }],
    ["building without a movement type", { elevPts: 4, collision: 50, building: true, modelScale: 0.85 }],
    ["sea turtle", { elevPts: 4, collision: 48, modelScale: 0.8, moveType: "foot" }],
    ["red dragon (flies 240 up)", { elevPts: 2, collision: 48, modelScale: 0.7, moveType: "fly", moveHeight: 240 }],
    ["footman (no sample points)", { collision: 31, moveType: "foot" }],
  ];
  for (const [name, type] of types) {
    for (const [x, y, facing] of [[-2420, -2263, 1.7104226], [1379, -2705, 2.6005406], [-2883, -743, 4.9218283]]) {
      const p = { id: "hxxx", variation: 0, position: [x, y, 999] as [number, number, number], angle: facing, scale: [1, 1, 1] as [number, number, number] };
      const drawn = placedDrawZ(terrain, p, type);
      groundUnits([p], terrain, () => type as Skin, () => true);
      assert.ok(Math.abs(drawn - (p.position[2] + (type.moveHeight ?? 0))) < 1e-9, `${name} at ${x}, ${y}: drawn ${drawn}, saved ${p.position[2]}`);
    }
  }
  // Control: the town hall's point under it is 11 below where it is drawn and saved.
  const hall = { position: [-2420, -2263, 0], angle: 1.7104226 };
  assert.ok(Math.abs(placedDrawZ(terrain, hall, types[0][1]) - heightAt(terrain, -2420, -2263)) > 10);
  // Doodads and objects of an unknown type stay at their stored height.
  assert.equal(placedDrawZ(terrain, { position: [0, 0, 123], angle: 0 }, undefined), 123);
  assert.equal(placedDrawZ(terrain, { position: [0, 0, 123], angle: 0 }, { elevPts: 3, building: true }), 123);
});

// we-drive 2026-11-12 again, in a prefix of its own (the item checked by default): an empty 64 x 64 map whose ground rises
// 32 per 128 east of x 512, doodads with flags 6 moved 64 right by Edit > Nudge Selection > Move Right. On: saved at the
// ground where they stopped, 80 at x 832 and 144 at x 1088, flags 2; off: at 400 and 350 with flags 6.
test("on a slope, a moved fixed doodad lands on the ground where it stops, as the World Editor's", () => {
  const row = Array.from({ length: 65 }, (_, c) => Math.max(0, Math.min(1536, (c - 36) * 128))).join(" ");
  const text = ["W3E version 12", "tileset L", "custom-tilesets 0", "ground Ldrt", "cliffs CLdi", "corners 65 65", "offset -4096 -4096",
    "[height]", ...Array.from({ length: 65 }, () => row), "[water] all 0", "[water-bits] all 0", "[texture] all 0", "[variation] all 0",
    "[cliff-variation] all 0", "[cliff-texture] all f", "[layer] all 2", "[flags] all 0"].join("\n");
  const terrain = parseW3e(w3eFromText(text));
  const crate = { position: [768, -128, 400], flags: 6 }, rock = { position: [1024, 128, 350], flags: 6 };
  assert.deepEqual(movedHeight(crate, heightAt(terrain, 832, -128), true, true), { z: 80, flags: 2 });
  assert.deepEqual(movedHeight(rock, heightAt(terrain, 1088, 128), true, true), { z: 144, flags: 2 });
  assert.deepEqual(movedHeight(crate, heightAt(terrain, 832, -128), true, false), { z: 400, flags: 6 });
  assert.deepEqual(movedHeight({ position: [1024, -128, 128], flags: 2 }, heightAt(terrain, 1088, -128), true, false), { z: 144, flags: 2 }, "a plain doodad follows the ground");
});

test("a doodad that was not moved, or has no height of its own, is the same with the switch either way", () => {
  const fixed = { position: [0, 0, 300], flags: 6 };
  for (const on of [true, false]) {
    assert.deepEqual(movedHeight(fixed, 256, false, on), { z: 300, flags: 6 }, `turned in place, switch ${on}`);
    assert.deepEqual(movedHeight({ position: [0, 0, 300], flags: 2 }, 256, true, on), { z: 256, flags: 2 }, `plain, switch ${on}`);
    assert.deepEqual(movedHeight({ position: [0, 0, 300] }, 256, true, on), { z: 256, flags: undefined }, `no flags, switch ${on}`);
  }
});

// we-drive 2026-11-12 (verify round 2, C7): four doodads of a flat map copied and pasted plain, mirrored and turned,
// with Preserve Copied Object Height off (its default) and Reset Fixed Object Heights off and on alike. Each copy was
// saved with flags 2 and height 0 (the ground), and where it went, from the paste's centre, is the turn of where it
// was from the group's; its facing went with it. The group's centre (-512, 0) and the paste centre (384, -576) for the
// pointer at (354, -573.4) are copyCentre's and pasteCentreAt's (placement.test.ts has more pastes).
test("pasted copies, plain, mirrored and turned, as the World Editor's: same offsets turned, flags 2, on the ground", () => {
  const deg = (r: number) => Math.round((r * 180) / Math.PI) % 360;
  const rad = (d: number) => (d * Math.PI) / 180;
  const src = [["LTcr", -640, -128, 300, 30, 6], ["LTbs", -352, -96, 0, 90, 2], ["LRrk", -640, 128, 0, 60, 2], ["LRrk", -384, 128, 150, 120, 6]] as const;
  const fragment = fragmentOf(src.map(([id, x, y, z, a, flags]) => ({ list: "doodads" as const, entry: { id, position: [x, y, z], angle: rad(a), flags } })), () => 0, copyCentre(src.map(([, x, y]) => [x, y])));
  const at = pasteCentreAt(354, -573.4);
  const we: Record<string, [number, number, number][]> = {
    plain: [[256, -704, 30], [544, -672, 90], [256, -448, 60], [512, -448, 120]],
    mirrorY: [[256, -448, 330], [544, -480, 270], [256, -704, 300], [512, -704, 240]],
    mirrorX: [[512, -704, 150], [224, -672, 90], [512, -448, 120], [256, -448, 60]],
    cw: [[256, -448, 300], [288, -736, 0], [512, -448, 330], [512, -704, 30]],
    ccw: [[512, -704, 120], [480, -416, 180], [256, -704, 150], [256, -448, 210]],
  };
  for (const [turn, want] of Object.entries(we)) {
    const f = turn === "plain" ? fragment : turnFragment(fragment, turn as Turn);
    const got = f.objects.map((o) => [at[0] + o.at[0], at[1] + o.at[1], deg(o.angle)]);
    assert.deepEqual(got, want, turn);
    for (const o of f.objects) {
      assert.equal(pastedFlags(Number(o.entry.flags), false), 2, `${turn}: flags`);
      assert.equal(pastedHeight(0, o.z ?? o.at[2], false), 0, `${turn}: height`);
    }
  }
});

// we-compare doodad-water-z (2026-11-16, SD): the terrain of make-doodad-water-z.mjs, its doodads opened and saved by the
// World Editor, then all moved 64 east (Select All, Numpad 6) and saved; the heights it wrote (stored ones: 37.5).
test("a floating doodad stands on the water level of its nearest corner when that has water over its ground", () => {
  const N = 65;
  const corners = new Map<string, { ground: number; water: number; wet: boolean; layer: number }>();
  const set = (i: number, j: number, c: Partial<{ ground: number; water: number; wet: boolean; layer: number }>) =>
    corners.set(`${i},${j}`, { ground: 0, water: -89.6, wet: false, layer: 2, ...c });
  const patch = (i0: number, j0: number, f: (i: number, j: number) => Partial<{ ground: number; water: number; wet: boolean; layer: number }>) => {
    for (let i = i0; i <= i0 + 4; i++) for (let j = j0; j <= j0 + 4; j++) set(i, j, f(i, j));
  };
  patch(8, 8, () => ({ ground: -128 }));
  patch(16, 8, () => ({ ground: -128, wet: true }));
  patch(24, 8, () => ({ wet: true }));
  patch(32, 8, (i) => (i % 2 === 0 ? { ground: -128, wet: true } : {}));
  patch(32, 16, (_, j) => (j % 2 === 0 ? { ground: -128, wet: true } : {}));
  patch(44, 8, () => ({ ground: 0, layer: 3, water: -49.6, wet: true }));
  patch(8, 20, (i) => ({ ground: -128, wet: true, water: -89.6 + 30 * (i - 8) }));
  for (let i = 60; i <= 64; i++) for (let j = 8; j <= 12; j++) set(i, j, { ground: -128, wet: true });
  const at = (i: number, j: number) => corners.get(`${i},${j}`) ?? { ground: 0, water: -89.6, wet: false, layer: 2 };
  const rows = (f: (i: number, j: number) => string, sep: string) =>
    Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_, i) => f(i, N - 1 - r)).join(sep));
  const text = ["W3E version 12", "tileset L", "custom-tilesets 0", "ground Ldrt", "cliffs CLdi CLgr", "corners 65 65", "offset -4096 -4096",
    "[height]", ...rows((i, j) => String(Math.round((at(i, j).ground - (at(i, j).layer - 2) * 128) * 4)), " "),
    "[water]", ...rows((i, j) => String(Math.round((at(i, j).water + 89.6) * 4)), " "),
    "[water-bits] all 0", "[texture] all 0", "[variation] all 0", "[cliff-variation] all 0", "[cliff-texture] all f",
    "[layer]", ...rows((i, j) => String(at(i, j).layer), ""), "[flags]", ...rows((i, j) => (at(i, j).wet ? "4" : "0"), "")].join("\n");
  const terrain = parseW3e(w3eFromText(text));
  // [x, y, floats, the height the editor saved]
  const opened: [number, number, boolean, number][] = [
    [-2905.6, -2790.4, true, -128], [-2739.2, -2726.4, true, -128], // no water flag: the ground
    [-1881.6, -2790.4, true, -89.6], [-1715.2, -2726.4, true, -89.6], [-1868.8, -2636.8, false, -128], [-1766.4, -2611.2, true, -89.6],
    [-857.6, -2790.4, true, 0], // water under the ground
    [64, -2816, true, -64], [192, -2688, true, -89.6], [128, -2944, true, 0], [256, -2777.6, true, -89.6], [38.4, -2611.2, true, -89.6],
    [153.6, -1984, true, -64], [345.6, -1856, true, -89.6], [435.2, -1728, true, -64], // halves round up, along x and along y
    [1702.4, -2790.4, true, 0], [1817.6, -2649.6, true, 0], // level 3: the corner's ground is 0, its water -49.6
    [-2905.6, -1280, true, -59.6], [-2854.4, -1241.6, true, -29.6], [-2739.2, -1356.8, true, 0.4], [-2636.8, -1152, true, 0.4],
    [3955.2, -2816, true, -89.6], [4006.4, -2739.2, true, -89.6], [-1536, -256, true, 0], [-1280, -256, false, 0],
  ];
  const nudged: [number, number, boolean, number][] = [
    [-2841.6, -2790.4, true, -128], [-2675.2, -2726.4, true, -128], [-1817.6, -2790.4, true, -89.6], [-1651.2, -2726.4, true, -89.6],
    [-1804.8, -2636.8, false, -128], [-1830.4, -2905.6, true, -89.6], [-1702.4, -2611.2, true, -89.6], [-793.6, -2790.4, true, 0],
    [128, -2816, true, 0], [256, -2688, true, -89.6], [192, -2944, true, -89.6], [320, -2777.6, true, -64], [102.4, -2611.2, true, -25.6],
    [217.6, -1984, true, -64], [409.6, -1856, true, -89.6], [499.2, -1728, true, -64], [1766.4, -2790.4, true, 0], [1881.6, -2649.6, true, 0],
    [-2841.6, -1280, true, -29.6], [-2790.4, -1241.6, true, -29.6], [-2675.2, -1356.8, true, 0.4], [-2572.8, -1152, true, 30.4],
    [4019.2, -2816, true, -89.6], [4070.4, -2739.2, true, -89.6], [-1472, -256, true, 0], [-1216, -256, false, 0],
  ];
  for (const [x, y, floats, z] of [...opened, ...nudged]) {
    assert.ok(Math.abs(Math.fround(doodadGround(terrain, x, y, floats)) - Math.fround(z)) < 0.001, `${floats ? "floating" : "plain"} at ${x}, ${y}: ${doodadGround(terrain, x, y, floats)}, not ${z}`);
  }
  // Control: those that float on water are not where the ground alone would put them.
  assert.equal(opened.filter(([x, y, f, z]) => f && Math.abs(heightAt(terrain, x, y) - z) > 0.001).length, 12);
  assert.equal(floatingLevelAt(terrain, Number.NaN, 0), null);
  assert.equal(floatingLevelAt(terrain, 1e9, -2816), -89.6, "past the edge: the nearest corner on it");
});

test("a destructable with an Elevation Sample Radius stands on the mean of the ground 64 off along both axes", () => {
  // make-doodad-open-z.mjs's bumpy ground (32 * ((5i + 3j) mod 7)) and where the World Editor put the destructables on it
  // when it opened the map (we-compare doodad-open-z, 2026-11-16, SD): [corner x, corner y, radius, z].
  const N = 24;
  const rows = (f: (i: number, j: number) => string, sep: string) =>
    Array.from({ length: N }, (_, r) => Array.from({ length: N }, (_, i) => f(i, N - 1 - r)).join(sep));
  const text = ["W3E version 12", "tileset L", "custom-tilesets 0", "ground Ldrt", "cliffs CLdi CLgr", `corners ${N} ${N}`, "offset 0 0",
    "[height]", ...rows((i, j) => String(32 * ((5 * i + 3 * j) % 7) * 4), " "), "[water] all 0", "[water-bits] all 0", "[texture] all 0",
    "[variation] all 0", "[cliff-variation] all 0", "[cliff-texture] all f", "[layer] all 2", "[flags] all 0"].join("\n");
  const terrain = parseW3e(w3eFromText(text));
  const placed: [number, number, number, number][] = [
    [8.25, 8.25, 50, 106.5], [10.75, 8.25, 50, 90], [12.25, 12.75, 50, 107.5], [14.75, 14.75, 50, 90.5], [8, 16, 50, 100], [12.5, 16, 50, 92], // LTw0, ITcr
    [16, 8, 0, 192], [16.5, 10.5, 0, 120], // LTlt
  ];
  for (const [i, j, radius, z] of placed) assert.equal(doodadGround(terrain, i * 128, j * 128, false, radius), z, `${i}, ${j} radius ${radius}`);
  // Control: the point itself, as Studio had it, is elsewhere for all but one of the radius-50 ones.
  assert.equal(placed.filter(([i, j, r, z]) => r > 0 && heightAt(terrain, i * 128, j * 128) !== z).length, 5);
  assert.equal(ELEVATION_SAMPLE_OFFSET, 64);
  assert.ok(ELEVATION_RADIUS_UNKNOWN > 100 && ELEVATION_RADIUS_UNKNOWN <= 128, "100 is known (YT00, LTw2 changed), 128 isn't");
});
