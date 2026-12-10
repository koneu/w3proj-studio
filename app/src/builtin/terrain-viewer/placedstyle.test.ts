import assert from "node:assert/strict";
import { test } from "node:test";
import { seeded } from "../../lib/terrain/scatter";
import { chainWords, clumping, detectChains, groupChains, type StylePoint } from "./placedstyle";

/** Points along a line from (x, y) in direction `angle` (radians), `step` apart, with the ids in turn. */
const line = (x: number, y: number, angle: number, step: number, ids: string[], count: number): StylePoint[] =>
  Array.from({ length: count }, (_, i) => ({ x: x + Math.cos(angle) * step * i, y: y + Math.sin(angle) * step * i, id: ids[i % ids.length] }));

test("a row of alternating types is one chain with its spacing", () => {
  const chains = detectChains(line(0, 0, 0.3, 130, ["LTrc", "ARrk"], 12));
  assert.equal(chains.length, 1);
  assert.equal(chains[0].objects, 12);
  assert.equal(chains[0].spacing, 130);
  assert.equal(chains[0].what, "LTrc alternating with ARrk");
});

test("a chain that bends in a curve is found, and jitter inside the tolerance doesn't break it", () => {
  const random = seeded(3);
  const arc = Array.from({ length: 16 }, (_, i) => ({ x: 600 * Math.cos(i * 0.2), y: 600 * Math.sin(i * 0.2), id: "LTrc" }))
    .map((p) => ({ ...p, x: p.x + (random() - 0.5) * 12, y: p.y + (random() - 0.5) * 12 }));
  const chains = detectChains(arc);
  assert.equal(chains.length, 1);
  assert.equal(chains[0].objects, 16);
  assert.ok(Math.abs(chains[0].spacing - 120) <= 10, `spacing ${chains[0].spacing}`);
});

test("one type at every other place, two others between, reads as 'alternating with'", () => {
  assert.equal(chainWords(["A", "x", "A", "y", "A", "x", "A"]), "A alternating with x/y");
  assert.equal(chainWords(["A", "A", "A"]), "A");
  assert.equal(chainWords(["A", "B", "C", "A", "B", "C", "A"]), "A, B, C mixed");
});

test("no chain in a random scatter, a packed field, a zigzag or a short row", () => {
  const random = seeded(5);
  const scatter = Array.from({ length: 200 }, () => ({ x: random() * 3000, y: random() * 3000, id: "LTlt" }));
  assert.equal(detectChains(scatter).length, 0, "random scatter");
  const field: StylePoint[] = [];
  for (let x = 0; x < 12; x++) for (let y = 0; y < 12; y++) field.push({ x: x * 128, y: y * 128, id: "LTlt" });
  assert.equal(detectChains(field).length, 0, "the rows of a packed field are a field");
  const zigzag = Array.from({ length: 12 }, (_, i) => ({ x: i * 100, y: i % 2 ? 100 : 0, id: "A" }));
  assert.equal(detectChains(zigzag).length, 0, "a zigzag bends too much");
  assert.equal(detectChains(line(0, 0, 0, 130, ["A"], 5)).length, 0, "five objects are no chain");
  assert.equal(detectChains(line(0, 0, 0, 130, ["A"], 6)).length, 1, "the control: six are");
  const uneven = [0, 100, 300, 360, 600, 900].map((x) => ({ x, y: 0, id: "A" }));
  assert.equal(detectChains(uneven).length, 0, "uneven steps");
});

test("two parallel rows apart are two chains, grouped in one entry", () => {
  const rows = [...line(0, 0, 0, 130, ["LTrc", "ARrk"], 10), ...line(0, 1500, 0, 130, ["LTrc", "ARrk"], 8)];
  const found = detectChains(rows);
  assert.equal(found.length, 2);
  const groups = groupChains(found);
  assert.equal(groups.length, 1);
  assert.deepEqual([groups[0].chains, groups[0].objects], [2, 18]);
});

/** Trees of "main" over a 3000 x 3000 field at random, plus `count` of "accent" put by `where`. */
function forest(where: (random: () => number, i: number) => [number, number], count = 24, seed = 11): StylePoint[] {
  const random = seeded(seed);
  const trees: StylePoint[] = Array.from({ length: 300 }, () => ({ x: random() * 3000, y: random() * 3000, id: "main" }));
  for (let i = 0; i < count; i++) { const [x, y] = where(random, i); trees.push({ x, y, id: "accent" }); }
  return trees;
}
const accentOf = (trees: StylePoint[]) => trees.filter((p) => p.id === "accent");

test("an accent tree in a few groups is clumped, spread at random is sprinkled", () => {
  const groups = forest((random, i) => [500 + (i % 3) * 1000 + random() * 150, 500 + random() * 150]);
  const clumped = clumping(accentOf(groups), groups);
  assert.equal(clumped?.kind, "clumped");
  assert.ok(clumped!.ratio < 0.75);
  const spread = forest((random) => [random() * 3000, random() * 3000], 24, 12);
  assert.equal(clumping(accentOf(spread), spread)?.kind, "sprinkled");
});

test("an accent tree on a regular grid is evenly spaced; too few or most of the set can't be told", () => {
  const even = forest((_random, i) => [300 + (i % 5) * 600, 300 + Math.floor(i / 5) * 600], 25);
  assert.equal(clumping(accentOf(even), even)?.kind, "even");
  const few = forest((random) => [random() * 3000, random() * 3000], 5);
  assert.equal(clumping(accentOf(few), few), null);
  const most = forest((random) => [random() * 3000, random() * 3000], 600);
  assert.equal(clumping(accentOf(most), most), null, "over 60% of the set is the set");
  assert.deepEqual(clumping(accentOf(even), even), clumping(accentOf(even), even), "the same answer twice");
});
