import assert from "node:assert/strict";
import { test } from "node:test";
import { BLOCKED, NO_BUILD, NO_WALK } from "../../lib/terrain/pathing";
import type { Corner, Terrain } from "../../lib/terrain/w3e";
import { blockBreakdown, CAUSES, causeOf } from "./blockbreakdown";

const corner = (more: Partial<Corner> = {}): Corner => ({ height: 0, water: 0, texture: 0, variation: 0, cliffVariation: 0, cliffTexture: 0, layer: 2, ramp: false, blight: false, boundary: false, hasWater: false, ...more }) as Corner;
/** 5 x 3 corners (4 x 2 tiles, 16 x 8 cells), the two tiles at x 2..3 are a cliff (their corners differ) and the two at x 0..1 plain. */
function ground() {
  const corners: Corner[] = [];
  for (let y = 0; y < 3; y++) for (let x = 0; x < 5; x++) corners.push(corner({ layer: x >= 3 ? 3 : 2 }));
  return { width: 5, height: 3, offsetX: 0, offsetY: 0, corners } as unknown as Terrain;
}
const W = 16, H = 8;
function input(set: (cells: Uint8Array, standing: Uint8Array, destructables: Uint8Array) => void, terrain = ground()) {
  const cells = new Uint8Array(W * H), standing = new Uint8Array(W * H), destructables = new Uint8Array(W * H);
  set(cells, standing, destructables);
  return { terrain, pathing: { cells, width: W, height: H }, standing, destructables, outside: () => false };
}
const at = (x: number, y: number) => y * W + x;

test("each cell is told by its cause: the ground's before objects, open when nothing is in the way", () => {
  const f = input((c, s, d) => {
    c[at(10, 1)] = NO_WALK | BLOCKED | NO_BUILD; // On the cliff tile (corners 2 and 3).
    c[at(2, 1)] = NO_WALK | BLOCKED; // Plain ground nothing walks on.
    d[at(3, 3)] = 1; s[at(4, 3)] = 1;
    d[at(10, 1)] = 1; // A tree on the cliff: the cliff's.
  });
  assert.equal(causeOf(f, at(10, 1)), "cliffs");
  assert.equal(causeOf(f, at(2, 1)), "ground");
  assert.equal(causeOf(f, at(3, 3)), "destructables");
  assert.equal(causeOf(f, at(4, 3)), "doodads");
  assert.equal(causeOf(f, at(0, 0)), "open");
  assert.equal(causeOf({ ...f, outside: (x) => x < 32 }, at(0, 0)), "border");
});

test("deep water is water, not a cliff, and a wet tile counts whole", () => {
  const t = ground();
  for (const i of [0, 1, 5, 6]) Object.assign(t.corners[i], { hasWater: true, water: 50 }); // The tile at 0..1 x 0..1.
  const f = input((c) => { c[at(1, 1)] = NO_WALK | NO_BUILD; }, t);
  assert.equal(causeOf(f, at(1, 1)), "water");
});

test("the breakdown counts a rectangle and its parts, which add up to the whole", () => {
  const f = input((_c, s, d) => { for (let x = 0; x < 4; x++) d[at(x, 0)] = 1; s[at(15, 7)] = 1; });
  const all = blockBreakdown(f, { left: 0, bottom: 0, right: 512, top: 256 }, 2, 2);
  assert.equal(all.cells, 128);
  assert.equal(all.counts.destructables, 4);
  assert.equal(all.counts.doodads, 1);
  assert.equal(all.counts.open, 123);
  assert.equal(all.parts!.length, 4);
  for (const k of CAUSES) assert.equal(all.parts!.reduce((n, p) => n + p.counts[k], 0), all.counts[k], k);
  assert.equal(all.parts![0].counts.destructables, 4, "the south-west part has the trees");
  assert.equal(all.parts![3].counts.doodads, 1);
  // A rectangle takes only its own cells.
  const one = blockBreakdown(f, { left: 0, bottom: 0, right: 128, top: 32 });
  assert.equal(one.cells, 4);
  assert.equal(one.percent.destructables, 100);
  assert.equal(one.parts, undefined);
});
