import assert from "node:assert/strict";
import { test } from "node:test";
import { applyRandom, autoCycleDelay, autoCycleLine, startAutoCycle, cycledId, cycledRandomLabel, levelBytes, levelOf, positionsFor, randomName, randomOf, placeAngle, randomWhatOf, rollLook, type LookOptions } from "./randomplace";

const tree = { numVar: 10, randScale: true, minScale: 0.8, maxScale: 1.2, fixedRot: null };
const plain: LookOptions = { variation: null, randomVariation: false, randomRotation: false, randomScale: "off" };
/** A fixed sequence of "random" numbers, so every roll is known. */
const seq = (...v: number[]) => { let i = 0; return () => v[i++ % v.length]; };
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

test("Random Rotation turns doodads only: a unit or an item keeps facing 270", () => {
  const on = { ...plain, randomRotation: true };
  assert.ok(near(rollLook({ ...tree, kind: "w3d" }, on, () => 0.25).angle, Math.PI / 2));
  for (const kind of ["w3u", "w3t"]) assert.ok(near(rollLook({ ...tree, kind }, on, () => 0.25).angle, (270 * Math.PI) / 180), kind);
});

test("with nothing random a placement is the first variation, facing 270, unscaled", () => {
  const look = rollLook(tree, plain, () => { throw new Error("no roll wanted"); });
  assert.deepEqual(look, { variation: 0, angle: (270 * Math.PI) / 180, scale: [1, 1, 1] });
  // Unknown type: the same.
  assert.deepEqual(rollLook(null, { ...plain, randomVariation: true, randomScale: "symmetric" }, () => 0.5).scale, [1, 1, 1]);
});

test("a chosen variation wins over random, and stays inside the type's", () => {
  assert.equal(rollLook(tree, { ...plain, variation: 3, randomVariation: true }, () => 0.99).variation, 3);
  assert.equal(rollLook(tree, { ...plain, variation: 42 }).variation, 9);
  assert.equal(rollLook(tree, { ...plain, variation: -1 }).variation, 0);
  assert.equal(rollLook(tree, { ...plain, randomVariation: true }, () => 0.55).variation, 5);
  assert.equal(rollLook(tree, { ...plain, randomVariation: true }, () => 0.999999).variation, 9);
  assert.equal(rollLook({ ...tree, numVar: 1 }, { ...plain, randomVariation: true }, () => 0.9).variation, 0);
});

test("random rotation, but a fixed rotation always wins", () => {
  assert.ok(near(rollLook(tree, { ...plain, randomRotation: true }, () => 0.25).angle, Math.PI / 2));
  assert.ok(near(rollLook({ ...tree, fixedRot: 90 }, { ...plain, randomRotation: true }, () => 0.25).angle, Math.PI / 2));
  assert.ok(near(rollLook({ ...tree, fixedRot: 0 }, { ...plain, randomRotation: true }, () => 0.75).angle, 0));
});

test("random scale: symmetric, asymmetric, Z only, XY only, within the type's range", () => {
  const r = () => seq(0, 0.5, 1);
  assert.deepEqual(rollLook(tree, { ...plain, randomScale: "symmetric" }, r()).scale, [0.8, 0.8, 0.8]);
  const a = rollLook(tree, { ...plain, randomScale: "asymmetric" }, r()).scale;
  assert.ok(near(a[0], 0.8) && near(a[1], 1) && near(a[2], 1.2), String(a));
  const z = rollLook(tree, { ...plain, randomScale: "z" }, seq(1)).scale;
  assert.ok(z[0] === 1 && z[1] === 1 && near(z[2], 1.2), String(z));
  const xy = rollLook(tree, { ...plain, randomScale: "xy" }, r()).scale;
  assert.ok(near(xy[0], 0.8) && near(xy[1], 1) && xy[2] === 1, String(xy));
  // Not for types that may not be placed scaled, or have no range.
  assert.deepEqual(rollLook({ ...tree, randScale: false }, { ...plain, randomScale: "symmetric" }, () => 1).scale, [1, 1, 1]);
  assert.deepEqual(rollLook({ ...tree, maxScale: 0.8 }, { ...plain, randomScale: "asymmetric" }, () => 1).scale, [1, 1, 1]);
});

test("random levels are three little-endian bytes, any is ffffff", () => {
  assert.equal(levelBytes(1), "010000");
  assert.equal(levelBytes(10), "0a0000");
  assert.equal(levelBytes(-1), "ffffff");
  assert.equal(levelBytes(300), "2c0100");
  // The level is the first two bytes; the third is a random item's equipment type and tag (World Editor 2.0,
  // tests/we-compare/script-items.json script-items-3: Level 2, Head, Shop is 020028; its Any Level ffff00).
  assert.deepEqual(["020028", "ffff00", "ffffff", "2c0100", "ff0000", "nonsense"].map(levelOf), [2, -1, -1, 300, 255, -1]);
  assert.equal(levelBytes(3, "28"), "030028");
  assert.equal(levelBytes(-1, "28"), "ffff28");
});

test("a random item's new level keeps its equipment type and tag", () => {
  const e: Record<string, unknown> = { id: "iDNR", randomType: 0, randomLevel: "020028", randomClass: 1 };
  applyRandom(e, { what: "item", by: "level", level: 5, itemClass: 1 });
  assert.equal(e.randomLevel, "050028");
  // A unit's (or one that wasn't by level) starts afresh.
  const u: Record<string, unknown> = { id: "uDNR", randomType: 0, randomLevel: "020028", randomClass: 0 };
  applyRandom(u, { what: "unit", by: "level", level: 5 });
  assert.equal(u.randomLevel, "050000");
});

test("a random object's fields are those its kind stores, nothing of another kind stays", () => {
  const e: Record<string, unknown> = { id: "uDNR", randomType: 2, randomUnits: [{ id: "hfoo", chance: 100 }], randomGroup: 1 };
  applyRandom(e, { what: "unit", by: "level", level: 3 });
  assert.deepEqual(e, { id: "uDNR", randomType: 0, randomLevel: "030000", randomClass: 0 });
  applyRandom(e, { what: "item", by: "level", level: -1, itemClass: 2 });
  // The third byte stays (00: any equipment type and tag), as the World Editor's Any Level writes it.
  assert.deepEqual(e, { id: "uDNR", randomType: 0, randomLevel: "ffff00", randomClass: 2 });
  applyRandom(e, { what: "building", by: "level", level: 5 });
  assert.equal(e.randomLevel, "ffffff");
  applyRandom(e, { what: "item", by: "group", group: 4, position: 1 });
  assert.deepEqual(e, { id: "uDNR", randomType: 1, randomGroup: 4, randomPosition: 1 });
});

const groups = [
  { number: 2, name: "Creeps", positions: [0, 1, 2], lines: [{ chance: 60, ids: ["nfoh", "ntav", "ratc"] }, { chance: 40, ids: ["nmoo", "0x00000000", "ckng"] }] },
  { number: 5, name: "Empty", positions: [0], lines: [] },
];

test("a random object's own table (randomType 2), and its choice read back from any layout", () => {
  const e: Record<string, unknown> = { id: "uDNR", randomType: 0, randomLevel: "030000", randomClass: 0 };
  assert.deepEqual(randomOf(e), { by: "level", level: 3, itemClass: 0 });
  applyRandom(e, { what: "unit", by: "table", units: [{ id: "nfsp", chance: 60 }, { id: "nfsh", chance: 40 }] });
  assert.deepEqual(e, { id: "uDNR", randomType: 2, randomUnits: [{ id: "nfsp", chance: 60 }, { id: "nfsh", chance: 40 }] });
  assert.deepEqual(randomOf(e), { by: "table", units: [{ id: "nfsp", chance: 60 }, { id: "nfsh", chance: 40 }] });
  assert.deepEqual(randomOf({ randomType: 1, randomGroup: 2, randomPosition: 1 }), { by: "group", group: 2, position: 1 });
  assert.equal(randomOf({ randomType: 7 }), null);
  // Levels: little-endian, ffffff any; what isn't three bytes of hex is any too (a hand-edited file).
  assert.deepEqual(["010000", "ffffff", "140000", "0001", "zz0000", 5].map(levelOf), [1, -1, 20, -1, -1, -1]);
  assert.equal(levelOf(levelBytes(17)), 17);
  assert.deepEqual(["uDNR", "bDNR", "iDNR", "hfoo"].map(randomWhatOf), ["unit", "building", "item", undefined]);
  assert.equal(randomName({ what: "unit", by: "table", units: [{ id: "nfsp", chance: 100 }] }), "Random Unit (own table of 1)");
});

test("names say what is placed", () => {
  assert.equal(randomName({ what: "unit", by: "level", level: 2 }), "Random Level 2 Neutral Hostile Unit");
  assert.equal(randomName({ what: "unit", by: "level", level: -1 }), "Random Any Neutral Hostile Unit");
  assert.equal(randomName({ what: "building", by: "level", level: -1 }), "Random Neutral Passive Building");
  assert.equal(randomName({ what: "item", by: "level", level: 3, itemClass: 1 }), "Random Level 3 Permanent Item");
  assert.equal(randomName({ what: "item", by: "level", level: 3, itemClass: 0 }), "Random Level 3 Item");
  assert.equal(randomName({ what: "unit", by: "group", group: 2, position: 0 }, groups), "Random Unit (group “Creeps”, position 1)");
  assert.equal(randomName({ what: "unit", by: "group", group: 9, position: 0 }, groups), "Random Unit (group 9, position 1)");
});

test("a group's positions by what they hold", () => {
  assert.deepEqual(positionsFor(groups[0], "unit"), [0]);
  assert.deepEqual(positionsFor(groups[0], "building"), [1]);
  assert.deepEqual(positionsFor(groups[0], "item"), [2]);
  assert.deepEqual(positionsFor({ number: 1, name: "", positions: [0, 0, 2] }, "unit"), [0, 1]);
});

test("Cycle Random Groups shows each line's object, wrapping, and leaves the rest alone", () => {
  const u = { id: "uDNR", randomType: 1, randomGroup: 2, randomPosition: 0 };
  assert.equal(cycledId(u, groups, 0), "nfoh");
  assert.equal(cycledId(u, groups, 1), "nmoo");
  assert.equal(cycledId(u, groups, 2), "nfoh");
  assert.equal(cycledId(u, groups, -1), "nmoo");
  assert.equal(cycledId({ ...u, id: "iDNR", randomPosition: 2 }, groups, 1), "ckng");
  // An empty slot, an unknown or empty group, other kinds of random objects and plain units show as they are.
  assert.equal(cycledId({ ...u, id: "bDNR", randomPosition: 1 }, groups, 1), undefined);
  assert.equal(cycledId({ ...u, randomGroup: 9 }, groups, 0), undefined);
  assert.equal(cycledId({ ...u, randomGroup: 5 }, groups, 0), undefined);
  assert.equal(cycledId({ ...u, randomType: 0 }, groups, 0), undefined);
  assert.equal(cycledId({ id: "hfoo", randomType: 1, randomGroup: 2 }, groups, 0), undefined);
});

test("scatter and stroke facing follow the same rule as single placement (placeAngle)", () => {
  const unit = { ...tree, kind: "w3u" };
  const r = seq(0.25);
  assert.ok(near(placeAngle(tree, true, r), Math.PI / 2), "doodad rotates randomly when on");
  assert.ok(near(placeAngle(unit, true, r), (270 * Math.PI) / 180), "unit keeps 270 even when on");
  assert.ok(near(placeAngle(tree, false, r), (270 * Math.PI) / 180), "doodad keeps 270 when off");
  assert.ok(near(placeAngle({ ...tree, fixedRot: 90 }, true, r), Math.PI / 2), "fixed rotation wins");
});

test("Auto Cycle Random Groups is a timer: every 3 s, a random line, stops when stopped", () => {
  // The editor's turns came 3.03 s apart on average, singles 2.9 to 3.4 s at 0.5 s sampling (branch we-terrain-items).
  assert.equal(autoCycleDelay(), 3000);
  assert.equal(autoCycleLine(0, () => 0.5), 0);
  assert.deepEqual([0, 0.34, 0.67, 0.999999].map((r) => autoCycleLine(3, () => r)), [1, 2, 3, 3]);
  // A fake clock: timers fire in order of their time.
  let now = 0; const timers: { at: number; f: () => void; id: number }[] = []; let ids = 0;
  const env = { setTimer: (f: () => void, ms: number) => { const t = { at: now + ms, f, id: ++ids }; timers.push(t); return t; },
    clearTimer: (t: unknown) => { const i = timers.indexOf(t as never); if (i >= 0) timers.splice(i, 1); } };
  const advance = (ms: number) => { const end = now + ms; for (;;) { timers.sort((a, b) => a.at - b.at); const t = timers[0]; if (!t || t.at > end) break; timers.shift(); now = t.at; t.f(); } now = end; };
  let ticks = 0;
  const stop = startAutoCycle(() => { ticks++; }, env);
  advance(2999); assert.equal(ticks, 0);
  advance(1); assert.equal(ticks, 1);
  advance(6000); assert.equal(ticks, 3);
  stop(); advance(60000); assert.equal(ticks, 3);
  // A tick that throws doesn't end the timer.
  let n = 0; const stop2 = startAutoCycle(() => { n++; throw new Error("x"); }, env);
  advance(3000); advance(3000); stop2(); assert.equal(n, 2);
});

test("Cycle Random Groups: a position holding a random object's id is named as the World Editor names it", () => {
  const g = [{ number: 0, name: "Special", positions: [0, 1, 2], lines: [{ chance: 25, ids: ["hfoo", "hbar", "ckng"] }, { chance: 25, ids: ["YYU3", "YYB/", "YiI2"] }] }];
  const at = (id: string, position: number, cycle: number) => cycledId({ id, randomType: 1, randomGroup: 0, randomPosition: position }, g, cycle);
  // cycledId hands the id on as it is; the label names what the game picks from it.
  assert.equal(cycledRandomLabel(at("uDNR", 0, 1)), "Random Level 3 Neutral Hostile Unit");
  assert.equal(cycledRandomLabel(at("bDNR", 1, 1)), "Random Neutral Passive Building");
  assert.equal(cycledRandomLabel(at("iDNR", 2, 1)), "Random Level 2 Permanent Item");
  // A plain id and an empty cycle have no such name (the view shows them by their own name or as the question mark).
  assert.equal(cycledRandomLabel(at("uDNR", 0, 0)), undefined);
  assert.equal(cycledRandomLabel(undefined), undefined);
});
