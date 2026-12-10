import assert from "node:assert/strict";
import { test } from "node:test";
import { seeded } from "../../lib/terrain/scatter";
import type { StylePoint } from "./placedstyle";
import { describeStyle } from "./stylereport";
import type { StyleCorner, StyleGrid } from "./stylestats";

const W = 40, H = 24;
/** Terraces at 0, 256 and 512 joined by slopes of 64 per tile, rock (slot 1) on the slopes, grass (slot 0) elsewhere. */
const terraced = (x: number) => (x < 8 ? 0 : x < 12 ? (x - 7) * 64 : x < 20 ? 256 : x < 24 ? 256 + (x - 19) * 64 : 512);
const onSlope = (x: number) => (x >= 7 && x <= 11) || (x >= 19 && x <= 23);
const terrain: StyleGrid = {
  width: W, height: H, offsetX: 0, offsetY: 0,
  corners: Array.from({ length: W * H }, (_, i): StyleCorner => ({ height: terraced(i % W), layer: 2, texture: onSlope(i % W) ? 1 : 0 })),
};

function doodads(): StylePoint[] {
  const random = seeded(9), out: StylePoint[] = [];
  // A chain of one type alternating with two others, 130 apart, across the slope.
  for (let i = 0; i < 14; i++) out.push({ x: 300 + i * 130, y: 600, id: i % 2 ? (i % 4 === 1 ? "ARrk" : "LRrk") : "LTrc" });
  // Trees at random over the map, a minority type in two groups.
  for (let i = 0; i < 300; i++) out.push({ x: random() * 4900, y: random() * 2900, id: "LTlt" });
  for (let i = 0; i < 20; i++) out.push({ x: (i < 10 ? 700 : 3900) + random() * 200, y: 2000 + random() * 200, id: "LTbs" });
  return out;
}
const input = {
  terrain, area: null, tileOf: (slot: number) => ["Lgrs", "Lrok"][slot], doodads: doodads(),
  nameOf: (id: string) => ({ LTrc: "Ruins column", ARrk: "Rock", LRrk: "Boulder", LTlt: "Summer Tree Wall", LTbs: "Bush" })[id],
  isTree: (id: string) => id === "LTlt" || id === "LTbs",
};

test("one answer names the rock on the slopes, the chain with its spacing and the clumped accent tree", () => {
  const r = describeStyle(input);
  assert.match(r.tiles.finding, /Lrok lies on the slopes: 100% of the steep corners/);
  assert.match(r.ground.relief, /^Height slopes make the relief/);
  assert.ok(Array.isArray(r.ground.terraces) && r.ground.terraces.length === 3);
  assert.ok(Array.isArray(r.doodads.chains));
  const chain = (r.doodads.chains as { what: string; spacing: number; objects: number }[])[0];
  assert.equal(chain.what, "LTrc alternating with ARrk/LRrk");
  assert.equal(chain.spacing, 130);
  assert.equal(chain.objects, 14);
  assert.deepEqual(r.trees.mix.map((m) => m.id), ["LTlt", "LTbs"]);
  const accent = r.trees.accent as { id: string; pattern: string };
  assert.equal(accent.id, "LTbs");
  assert.equal(accent.pattern, "clumped");
  assert.equal(r.water, "none");
  assert.ok(JSON.stringify(r).length < 4096, `${JSON.stringify(r).length} bytes`);
});

test("a region reports only what is in it, and says when there is no pattern", () => {
  const r = describeStyle({ ...input, area: { left: 0, bottom: 0, right: 6 * 128, top: 20 * 128 }, doodads: input.doodads.filter((p) => p.id === "LTlt") });
  assert.equal(r.tiles.finding, "No tile prefers steep ground.");
  assert.equal(r.ground.terraces, "no clear terraces");
  assert.equal(r.doodads.chains, "no clear chain");
  assert.match(String(r.trees.accent), /^no clear accent tree/);
  assert.throws(() => describeStyle({ ...input, area: { left: 99999, bottom: 0, right: 100000, top: 10 } }), /outside the map/);
});

test("camps and mines are cut to the region", () => {
  const camps = [{ centre: [100, 100] as [number, number], level: 8, creeps: 3 }, { centre: [4000, 2000] as [number, number], level: 12, creeps: 4 }];
  const r = describeStyle({ ...input, area: { left: 0, bottom: 0, right: 1000, top: 1000 }, camps, mines: [[200, 200], [4000, 2000]] });
  assert.deepEqual(r.melee, { camps: [{ at: [100, 100], level: 8, creeps: 3 }], mines: 1 });
});
