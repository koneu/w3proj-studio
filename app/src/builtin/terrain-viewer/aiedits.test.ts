import assert from "node:assert/strict";
import { test } from "node:test";
import { removeFilterOf, removeIds, reservedWarnings, selectRemovals, splitWater, thinSpots, thinningOf, twinKeep } from "./aiedits";
import { twinOf } from "./aitools";
import { inArea } from "../../lib/terrain/area";
import { mulberry32 } from "../../lib/testhelpers/testutil";

const whole = { left: -4096, bottom: -4096, right: 4096, top: 4096 };
const obj = (id: string, x: number, y: number, player?: number) => ({ id, position: [x, y, 0], ...(player === undefined ? {} : { player }) });

test("remove_objects with mirror takes the same objects on both sides", () => {
  // A symmetric map with a few strays at the rectangle's edge, the case that gave 111 against 108 with two rectangles.
  const list = [] as ReturnType<typeof obj>[];
  const random = mulberry32(7);
  for (let i = 0; i < 400; i++) {
    const x = (random() * 2 - 1) * 4000, y = (random() * 2 - 1) * 4000;
    list.push(obj("LTlt", x, y), obj("LTlt", ...twinOf(x, y, whole)));
  }
  const area = { left: -3000, bottom: -1000, right: -500, top: 2500 };
  const picked = selectRemovals(list, { ids: ["LTlt"], area, whole });
  const twinArea = twinKeep(area, whole);
  const inA = [...picked.gone].filter((e) => inArea(e.position[0], e.position[1], area)).length;
  const inB = [...picked.gone].filter((e) => inArea(e.position[0], e.position[1], twinArea)).length;
  assert.ok(inA > 20);
  assert.equal(inA, inB, "identical counts on both sides");
  assert.equal(picked.gone.size, inA + inB, "nothing else goes");
  assert.equal(picked.here + picked.there, picked.gone.size);
  // Without mirror only the area itself is cleared.
  assert.equal(selectRemovals(list, { ids: ["LTlt"], area }).gone.size, inA);
});

test("remove_objects: several ids, an owner and a filter combine", () => {
  const list = [obj("LTlt", 0, 0), obj("ATtr", 10, 0), obj("rock", 20, 0), obj("hfoo", 30, 0, 0), obj("hfoo", 40, 0, 1)];
  assert.equal(selectRemovals(list, { ids: ["LTlt", "ATtr"] }).gone.size, 2);
  assert.equal(selectRemovals(list, { ids: ["hfoo"], player: 2 }).gone.size, 1);
  const trees = new Set(["LTlt", "ATtr"]);
  assert.deepEqual([...selectRemovals(list, { matches: (e) => trees.has(e.id) }).gone].map((e) => e.id), ["LTlt", "ATtr"]);
  assert.deepEqual(removeIds("LTlt", ["ATtr", "LTlt"]), ["LTlt", "ATtr"]);
  assert.equal(removeIds(undefined, undefined), null);
  assert.throws(() => removeIds(undefined, []), /ids must list/);
  assert.throws(() => removeIds(undefined, ["x"]), /four characters/);
  assert.equal(removeFilterOf("trees"), "trees");
  assert.equal(removeFilterOf(undefined), null);
  assert.throws(() => removeFilterOf("rocks"), /trees, blocking/);
});

test("a reserved place's twin is the place turned half round, and a path's points follow", () => {
  assert.deepEqual(twinKeep({ left: 100, bottom: 200, right: 300, top: 400 }, whole), { left: -300, bottom: -400, right: -100, top: -200 });
  assert.deepEqual(twinKeep({ points: [[0, 0], [100, 50]] as [number, number][], width: 64 }, whole), { points: [[0, 0], [-100, -50]], width: 64 });
});

test("ignoreReserved placements are warned about by object and reservation", () => {
  const reserved = [{ name: "west road", points: [[-1000, 0], [1000, 0]] as [number, number][], width: 256 }, { name: "camp mouth", left: 2000, bottom: 2000, right: 2400, top: 2400 }];
  const r = reservedWarnings([{ id: "LTlt", x: 0, y: 50 }, { id: "ATtr", x: 2100, y: 2100 }, { id: "LTlt", x: 3000, y: 3000 }], reserved);
  assert.equal(r.count, 2);
  assert.match(r.warnings[0], /LTlt at 0, 50 .*"west road"/);
  assert.match(r.warnings[1], /ATtr at 2100, 2100 .*"camp mouth"/);
  assert.equal(reservedWarnings([{ id: "LTlt", x: 3000, y: 3000 }], reserved).count, 0);
  assert.equal(reservedWarnings(Array.from({ length: 30 }, () => ({ id: "LTlt", x: 0, y: 0 })), reserved).warnings.length, 20);
});

test("rows leave out spots on water and count them", () => {
  const spots = [{ x: 0, y: 0 }, { x: 128, y: 0 }, { x: 256, y: 0 }];
  const r = splitWater(spots, (x) => x >= 128);
  assert.equal(r.wet, 2);
  assert.deepEqual(r.dry, [{ x: 0, y: 0 }]);
});

test("thinning keeps about the target, never more, and a spot with its twin", () => {
  const spots: { x: number; y: number }[] = [];
  for (let x = -3000; x <= 3000; x += 200) for (let y = -3000; y <= 3000; y += 200) spots.push({ x, y });
  const random = mulberry32(3);
  const few = thinSpots(spots, { target: 100 }, random);
  assert.ok(few.length <= 100 && few.length >= 99, `${few.length}`);
  assert.equal(thinSpots(spots, { target: 99999 }, random).length, spots.length);
  assert.equal(thinSpots(spots, {}, random).length, spots.length);
  const half = thinSpots(spots, { keep: 0.5 }, random);
  assert.ok(Math.abs(half.length - spots.length / 2) <= 1);
  const twin = (x: number, y: number): [number, number] => [-x, -y];
  const pairs = thinSpots(spots, { target: 100 }, random, twin);
  const has = new Set(pairs.map((s) => `${s.x},${s.y}`));
  // The middle spot is its own twin; every other kept spot has its twin kept.
  assert.ok(pairs.every((s) => has.has(twin(s.x, s.y).join(","))));
  assert.ok(pairs.length <= 100);
  // The same seed gives the same forest.
  assert.deepEqual(thinSpots(spots, { target: 100 }, mulberry32(9)), thinSpots(spots, { target: 100 }, mulberry32(9)));
  assert.equal(thinningOf(undefined, undefined).target, undefined);
  assert.throws(() => thinningOf(10, 0.5), /not both/);
  assert.throws(() => thinningOf(0, undefined), /whole number/);
  assert.throws(() => thinningOf(undefined, 1.5), /above 0/);
});
