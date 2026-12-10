import assert from "node:assert/strict";
import { test } from "node:test";
import { groundHeight, setGroundHeight, type Corner, type Terrain } from "../../lib/terrain/w3e";
import { slopeGrid, STEEP_NOTE_SLOPE, WALKABLE_NOTE } from "../../lib/terrain/slope";
import type { ToolShape } from "../../lib/terrain/shapes";
import { sculptCorners } from "./aitools";
import { selectRemovals } from "./aiedits";
import { bandsOf, groundHeights, heightReport, lineSpots, makeTerrace, paintSlopes, rimSpots, slopeSelection, twinTerrace, type TerraceCounts } from "./shapetools";
import { mulberry32 } from "../../lib/testhelpers/testutil";

/** 32 × 32 tiles from (0, 0), flat at level 2, ground 0, tile slot 0. */
function flat(n = 33): Terrain {
  const c = { height: 0, water: 0, texture: 0, variation: 0, layer: 2, ramp: false, blight: false, hasWater: false, boundary: false, rawHeight: 0x2000, rawWater: 0 } as Corner;
  return { tileset: "L", groundTiles: ["Ldrt", "Lgrs", "Lrok"], width: n, height: n, offsetX: 0, offsetY: 0, corners: Array.from({ length: n * n }, () => ({ ...c })) } as unknown as Terrain;
}
const at = (x: number, y: number) => y * 33 + x;
const square: ToolShape = { kind: "polygon", points: [[1536, 1536], [2560, 1536], [2560, 2560], [1536, 2560]] };
const zero = (): TerraceCounts => ({ cornersRaised: 0, cornersLowered: 0, topCorners: 0, slopeCorners: 0, slopeCornersPainted: 0, topCornersPainted: 0, rampCorners: 0, rampsCut: 0, rampsAsked: 0 });
const ramp = { points: [[2048, 2048], [256, 2048]] as [number, number][], width: 256 };
const options = { height: 256, slopeWidth: 256, profile: "linear" as const, ramps: [ramp], rampLength: 1024 };

test("paint_slopes picks exactly the corners steeper than above (and below below), in the shape or anywhere", () => {
  const t = flat();
  // A ridge along x = 16 rising 0, 40, 100, 220 per corner outward-in: slopes 40, 60, 120 between them.
  for (let y = 0; y < 33; y++) for (let x = 0; x < 33; x++) setGroundHeight(t.corners[at(x, y)], [0, 40, 100, 220][Math.max(0, 3 - Math.abs(x - 16))] ?? 0);
  const slopes = slopeGrid(t);
  for (const [above, below] of [[50, undefined], [100, undefined], [50, 100], [0, undefined]] as const) {
    const picked = new Set(slopeSelection(t, above, below, null));
    for (let i = 0; i < t.corners.length; i++) assert.equal(picked.has(i), slopes[i] > above && (below === undefined || slopes[i] < below), `corner ${i} slope ${slopes[i]} above ${above} below ${below}`);
    assert.ok(picked.size > 0);
  }
  // In a box only.
  const box: ToolShape = { kind: "box", area: { left: 0, bottom: 0, right: 4096, top: 1024 } };
  assert.ok(slopeSelection(t, 50, undefined, box).every((i) => Math.floor(i / 33) <= 8));
  // Painting changes the tile of every picked corner that had another, and nothing else.
  const r = paintSlopes(t, 100, undefined, null, 2, mulberry32(1));
  assert.deepEqual(new Set(r.changed), new Set(r.selected));
  assert.ok(t.corners.every((c, i) => (c.texture === 2) === r.selected.includes(i)));
  assert.deepEqual(paintSlopes(t, 100, undefined, null, 2, mulberry32(1)).changed, [], "twice changes nothing");
});

test("a terrace with a rock slope and one ramp is one call: top, slope painted, ramp floor unpainted, counted", () => {
  const t = flat(), counts = zero();
  const changed = makeTerrace(t, square, options, { slope: () => 2, top: () => 1 }, mulberry32(2), counts);
  assert.equal(groundHeight(t.corners[at(16, 16)]), 256);
  assert.equal(groundHeight(t.corners[at(11, 20)]), 128, "half way down the slope, away from the ramp");
  assert.equal(t.corners[at(11, 20)].texture, 2, "rock on the slope");
  assert.equal(t.corners[at(16, 16)].texture, 1, "the top's tile");
  for (const y of [15, 16, 17]) for (const x of [6, 8, 10, 11]) assert.equal(t.corners[at(x, y)].texture, 0, `ramp floor ${x}, ${y} unpainted`);
  assert.equal(t.corners[at(25, 25)].texture, 0, "beyond the slope");
  assert.equal(counts.topCorners, 81);
  assert.equal(counts.rampsCut, 1);
  assert.equal(counts.rampsAsked, 1);
  assert.equal(counts.slopeCornersPainted, counts.slopeCorners);
  assert.equal(counts.topCornersPainted, 81);
  assert.equal(counts.cornersRaised, changed.filter((i) => groundHeight(t.corners[i]) > 0).length);
  assert.equal(counts.cornersLowered, 0);
  // The ramp's floor is gentler than the slope beside it.
  const slopes = slopeGrid(t);
  assert.ok(slopes[at(9, 16)] <= 256 / 8 + 1e-9, `ramp ${slopes[at(9, 16)]}`);
  assert.ok(slopes[at(11, 19)] >= 128 - 1e-9, `slope ${slopes[at(11, 19)]}`);
});

test("a terrace past the stored ground height is refused whole, and its twin mirrors the ramps", () => {
  const t = flat();
  assert.throws(() => makeTerrace(t, square, { ...options, height: 9000 }, {}, mulberry32(1), zero()), /would go past/);
  assert.ok(t.corners.every((c) => groundHeight(c) === 0), "nothing changed");
  const [twin, o] = twinTerrace(square, options, t);
  assert.equal(twin.kind, "polygon");
  assert.deepEqual(o.ramps[0].points, [[2048, 2048], [3840, 2048]]);
});

test("the height report: what moved, how far, and the slope note from STEEP_NOTE_SLOPE on", () => {
  const t = flat(), before = groundHeights(t);
  setGroundHeight(t.corners[at(5, 5)], 30);
  setGroundHeight(t.corners[at(6, 5)], 10);
  const r = heightReport(before, t, [at(5, 5), at(6, 5), at(7, 5)]);
  assert.deepEqual(r.heightChange, { cornersMoved: 2, max: 30, mean: 20 });
  assert.equal(r.maxSlope, 30);
  assert.equal("walkable" in r, false);
  setGroundHeight(t.corners[at(5, 5)], STEEP_NOTE_SLOPE);
  assert.equal(heightReport(before, t, [at(5, 5)]).walkable, WALKABLE_NOTE);
});

test("smooth moves strength of the way to the neighbours' mean per pass; more passes move further", () => {
  const spike = () => { const t = flat(); setGroundHeight(t.corners[at(16, 16)], 900); return t; };
  const area = { left: 1024, bottom: 1024, right: 3072, top: 3072 };
  const mean = 900 / 9;
  const full = spike();
  sculptCorners(full, area, "ellipse", "smooth", undefined);
  assert.equal(groundHeight(full.corners[at(16, 16)]), mean, "strength 1: all the way, in the middle where the fade is 1");
  const half = spike();
  sculptCorners(half, area, "ellipse", "smooth", undefined, false, { strength: 0.5 });
  assert.equal(groundHeight(half.corners[at(16, 16)]), 900 + (mean - 900) * 0.5);
  const none = spike();
  assert.deepEqual(sculptCorners(none, area, "ellipse", "smooth", undefined, false, { strength: 0 }), []);
  const three = spike();
  sculptCorners(three, area, "ellipse", "smooth", undefined, false, { strength: 0.5, passes: 3 });
  assert.ok(groundHeight(three.corners[at(16, 16)]) < groundHeight(half.corners[at(16, 16)]));
  assert.throws(() => sculptCorners(spike(), area, "ellipse", "smooth", undefined, false, { strength: 2 }), /strength/);
  assert.throws(() => sculptCorners(spike(), area, "ellipse", "smooth", undefined, false, { passes: 0 }), /passes/);
  assert.throws(() => sculptCorners(spike(), area, "ellipse", "raise", 10, false, { passes: 2 }), /for smooth/);
});

test("sculpt modes take a polygon or a path: only corners in it move", () => {
  const t = flat();
  const path: ToolShape = { kind: "path", points: [[512, 2048], [3584, 2048]], width: 512 };
  const changed = sculptCorners(t, path, "ellipse", "raise", 100);
  assert.ok(changed.length > 0);
  assert.ok(changed.every((i) => Math.abs(Math.floor(i / 33) * 128 - 2048) <= 256));
  assert.equal(groundHeight(t.corners[at(16, 16)]), 100, "on the line: the full amount");
  const l: ToolShape = { kind: "polygon", points: [[0, 0], [2048, 0], [2048, 1024], [1024, 1024], [1024, 2048], [0, 2048]] };
  const u = flat();
  sculptCorners(u, l, "ellipse", "flatten", 50, true);
  assert.equal(groundHeight(u.corners[at(12, 12)]), 0, "the L's notch stays");
  assert.equal(groundHeight(u.corners[at(4, 4)]), 50);
});

test("the rim's blockers: one per corner at the top of the steep ground, touching, the ramp left open", () => {
  const t = flat();
  makeTerrace(t, square, options, {}, mulberry32(3), zero());
  const plan = rimSpots(t, 64, null, [ramp]);
  assert.ok(plan.spots.length > 20);
  assert.ok(plan.keptOpen > 0);
  const on = new Set(plan.spots.map(([x, y]) => `${x / 128},${y / 128}`));
  // The top's edge corners (12 and 20) see the steep slope beside them: the rim, all round.
  for (const k of [13, 16, 19]) {
    assert.ok(on.has(`20,${k}`) && on.has(`${k},20`) && on.has(`${k},12`), `rim at ${k}`);
  }
  // The ramp (rows 15 to 17 on the west) has no blocker on its floor.
  for (const [x, y] of plan.spots) assert.ok(!(Math.abs(y - 2048) <= 128 && x < 1600), `blocker on the ramp at ${x}, ${y}`);
  // Blockers touch along sides: any two diagonal ones share a side neighbour that has one too.
  for (const s of on) {
    const [x, y] = s.split(",").map(Number);
    for (const [dx, dy] of [[1, 1], [1, -1]]) if (on.has(`${x + dx},${y + dy}`)) assert.ok(on.has(`${x + dx},${y}`) || on.has(`${x},${y + dy}`), `diagonal gap at ${s}`);
  }
  // Nothing at the slope's foot or out on flat ground: the top's outline, and the upper ends of the ramp's side walls
  // (256 either side of its line, which wall its floor off the slope beside it).
  const onOutline = (x: number, y: number) => x >= 1536 && x <= 2560 && y >= 1536 && y <= 2560 && (x === 1536 || x === 2560 || y === 1536 || y === 2560);
  const onRampSide = (x: number, y: number) => Math.abs(Math.abs(y - 2048) - 256) < 1 && x >= 1024 && x <= 1536;
  for (const [x, y] of plan.spots) assert.ok(onOutline(x, y) || onRampSide(x, y), `blocker at ${x}, ${y}`);
  assert.equal(plan.spots.filter(([x, y]) => onOutline(x, y)).length, 32 - 3, "the outline all round but the ramp's three floor corners");
});

test("blockers along a line: the corners nearest it, the open way left out", () => {
  const t = flat();
  const plan = lineSpots(t, [[256, 256], [2304, 256]], false, [{ points: [[1280, 0], [1280, 512]], width: 256 }]);
  assert.deepEqual(plan.spots.map(([x]) => x / 128), [2, 3, 4, 5, 6, 7, 8, 12, 13, 14, 15, 16, 17, 18]);
  assert.equal(plan.keptOpen, 3);
  const ring = lineSpots(t, [[256, 256], [768, 256], [768, 768]], true, []);
  assert.ok(ring.spots.some(([x, y]) => x === 512 && y === 512), "closed: back to the first point along the diagonal");
});

test("bands: points and a width each, the fallback width, refused otherwise", () => {
  assert.deepEqual(bandsOf([{ points: [[0, 0], [1, 1]] }], "ramps", 256), [{ points: [[0, 0], [1, 1]], width: 256 }]);
  assert.deepEqual(bandsOf(undefined, "ramps"), []);
  assert.throws(() => bandsOf([{ points: [[0, 0], [1, 1]] }], "keepOpen"), /keepOpen\[0\] needs a width/);
  assert.throws(() => bandsOf([{ points: [[0, 0]] }], "ramps", 1), /at least 2/);
  assert.throws(() => bandsOf("x", "ramps"), /must be a list/);
});

test("remove_objects' selection by a polygon, and its twin", () => {
  const list = [{ id: "a", position: [100, 100] }, { id: "b", position: [900, 900] }, { id: "c", position: [1900, 1900] }, { id: "d", position: [1100, 100] }];
  const tri: ToolShape = { kind: "polygon", points: [[0, 0], [1000, 0], [0, 1000]] };
  const contains = (x: number, y: number) => x >= 0 && y >= 0 && x + y <= 1000;
  const picked = selectRemovals(list, { area: { left: 0, bottom: 0, right: 1000, top: 1000 }, contains });
  assert.deepEqual([...picked.gone].map((e) => e.id), ["a"], `${tri.kind}: b is in the box but not the triangle`);
  const whole = { left: 0, bottom: 0, right: 2000, top: 2000 };
  const both = selectRemovals(list, { area: { left: 0, bottom: 0, right: 1000, top: 1000 }, whole, contains });
  assert.deepEqual([...both.gone].map((e) => e.id).sort(), ["a", "c"]);
  assert.equal(both.here, 1);
  assert.equal(both.there, 1);
});
