import assert from "node:assert/strict";
import { test } from "node:test";
import { computeFairness, DEFAULTS, type FairnessInput } from "./fairness";

const W = 120, H = 20, WIDTH = W * 32;
const open = () => ({ blocked: new Uint8Array(W * H), width: W, height: H, offsetX: 0, offsetY: 0 });
const mirror = (x: number) => WIDTH - x;
const row = (r: Awaited<ReturnType<typeof computeFairness>>, id: string) => r!.rows.find((x) => x.id === id)!;

/** Two starts on a made-up open field, the second the mirror image of the first: own mine, expansion, two camps, trees, room. */
function mirrored(): FairnessInput {
  const a = { x: 176, y: 336 };
  const trees: [number, number][] = [];
  for (let i = 0; i < 12; i++) trees.push([a.x + 96 + i * 32, 200], [mirror(a.x + 96 + i * 32), 200]);
  return {
    grid: open(), buildable: new Uint8Array(W * H).fill(1),
    starts: [{ ...a, player: 0 }, { x: mirror(a.x), y: a.y, player: 1 }],
    mines: [{ x: a.x + 320, y: a.y, gold: 12500 }, { x: mirror(a.x + 320), y: a.y, gold: 12500 }, { x: 1328, y: 336, gold: 7500 }, { x: mirror(1328), y: 336, gold: 7500 }],
    camps: [{ x: 688, y: 336, level: 12, creeps: 3 }, { x: mirror(688), y: 336, level: 12, creeps: 3 }, { x: 912, y: 400, level: 18, creeps: 4 }, { x: mirror(912), y: 400, level: 18, creeps: 4 }],
    trees,
  };
}

test("a mirrored map comes out even: no row differs, nothing is marked", async () => {
  const r = (await computeFairness(mirrored()))!;
  assert.equal(r.starts.length, 2);
  assert.equal(r.differing, 0, JSON.stringify(r.rows.filter((x) => x.differs)));
  assert.ok(r.rows.every((x) => x.cells.every((c) => !c.marked)));
  // Control that the rows hold real numbers: the own mine is a walk away, the camps are matched by rank, trees are counted.
  const own = row(r, "mine.own");
  assert.ok(own.cells[0].value! > 100 && own.cells[0].value! < 400, String(own.cells[0].value));
  assert.equal(own.cells[0].value, own.cells[1].value);
  assert.deepEqual(r.rows.map((x) => x.id), ["mine.own", "mine.expansion", "camp.1.walk", "camp.1.level", "camp.2.walk", "camp.2.level", "camp.3.walk", "camp.3.level", "camp.4.walk", "camp.4.level", "lumber", "room"]);
  assert.equal(row(r, "camp.1.level").cells[0].text, "12 (3 creeps)");
  assert.equal(row(r, "lumber").cells[0].value, 12);
  assert.deepEqual([r.tolerance, r.walkRange, r.radius], [DEFAULTS.tolerance, DEFAULTS.walkRange, DEFAULTS.radius]);
});

test("a lopsided map is marked: a wall that lengthens one start's walk, a stronger camp, fewer trees, less room", async () => {
  const input = mirrored();
  // A wall in front of the second start's expansion walk, open only at the top row: a long way round.
  for (let y = 0; y < H - 1; y++) for (let x = 94; x < 96; x++) input.grid.blocked[y * W + x] = 1;
  input.camps[3].level = 30;
  input.trees = input.trees.filter((t) => !(t[0] > WIDTH / 2 && t[0] > 3300));
  for (let y = 0; y < H; y++) for (let x = 100; x < W; x++) input.buildable[y * W + x] = 0;
  const r = (await computeFairness(input))!;
  const exp = row(r, "mine.expansion");
  assert.ok(exp.differs && exp.cells[0].marked && exp.cells[1].marked, JSON.stringify(exp));
  assert.ok(exp.cells[1].value! > exp.cells[0].value!, "the walled start walks further");
  assert.ok(row(r, "camp.2.level").differs, "30 against 18");
  assert.ok(row(r, "lumber").differs && row(r, "lumber").cells[1].value! < 12);
  assert.ok(row(r, "room").differs && row(r, "room").cells[1].value! < row(r, "room").cells[0].value!);
  assert.ok(!row(r, "mine.own").differs && !row(r, "camp.1.level").differs, "control: what wasn't touched isn't marked");
  assert.equal(r.differing, r.rows.filter((x) => x.differs).length);
});

test("the tolerance decides, and the floor keeps one cell off a short distance from being a difference", async () => {
  const input = mirrored();
  input.camps[3].level = 19; // 18 against 19: 5.3 %
  assert.equal(row((await computeFairness({ ...input, tolerance: 15 }))!, "camp.2.level").differs, false);
  assert.equal(row((await computeFairness({ ...input, tolerance: 5 }))!, "camp.2.level").differs, true);
  // Trees: 12 against 11 is 8 %, one tree: under any tolerance, no difference worth marking.
  input.trees = input.trees.slice(0, -1);
  assert.equal(row((await computeFairness({ ...input, tolerance: 0 }))!, "lumber").differs, false);
});

test("a camp one start can't walk to, and a mine only one start has, are marked", async () => {
  const input = mirrored();
  // A wall the full height of the map right by the second start: it reaches nothing, the first reaches every camp.
  for (let y = 0; y < H; y++) input.grid.blocked[y * W + 109] = 1;
  const r = (await computeFairness(input))!;
  const first = row(r, "camp.1.walk");
  assert.ok(first.differs && first.cells[0].value !== null && first.cells[1].value === null && first.cells[1].text === "unreachable" && first.cells[1].marked, JSON.stringify(first));
  assert.ok(row(r, "mine.own").differs, "the own mine is out of the walled start's reach too");
});

test("one start, no mine, no camp, no start: each answers plainly", async () => {
  const one = mirrored();
  one.starts = one.starts.slice(0, 1);
  const r1 = (await computeFairness(one))!;
  assert.match(r1.notes.join(" "), /one start location/);
  assert.equal(r1.differing, 0);
  assert.equal(r1.rows[0].cells.length, 1);
  assert.ok(r1.rows.every((x) => !x.differs && x.spread === null));

  const bare = mirrored();
  bare.mines = []; bare.camps = [];
  const r2 = (await computeFairness(bare))!;
  assert.match(r2.notes.join(" "), /no gold mines/);
  assert.match(r2.notes.join(" "), /no creep camps/);
  assert.equal(row(r2, "mine.own").cells[0].text, "none");
  assert.equal(row(r2, "mine.expansion").cells[0].text, "none");
  assert.equal(r2.differing, 0, "nothing to compare is nothing that differs");
  assert.deepEqual(r2.rows.map((x) => x.id), ["mine.own", "mine.expansion", "lumber", "room"]);

  const none = (await computeFairness({ ...mirrored(), starts: [] }))!;
  assert.deepEqual(none.rows, []);
  assert.match(none.notes[0], /no start locations/);
});

test("more camps than ranks are said so, and bad choices fall back to the defaults", async () => {
  const input = mirrored();
  for (let i = 0; i < 12; i++) input.camps.push({ x: 1000 + i * 50, y: 500, level: 5, creeps: 2 });
  const r = (await computeFairness({ ...input, tolerance: -3, walkRange: NaN, radius: 0 }))!;
  assert.equal(r.rows.filter((x) => x.id.endsWith(".walk") && x.id.startsWith("camp")).length, 8);
  assert.match(r.notes.join(" "), /nearest/);
  assert.deepEqual([r.tolerance, r.walkRange, r.radius], [15, 1500, 900]);
});

test("cancelling the walk gives nothing", async () => {
  assert.equal(await computeFairness(mirrored(), { cancelled: () => true }), null);
});

test("a mirrored map gives both starts the same walks, whichever side of the mine each comes from", async () => {
  // 60 x 40 cells, turned half round: mines and starts on cell edges, as the building grid puts them.
  const w = 60, h = 40, blocked = new Uint8Array(w * h);
  const stand = (cx: number, cy: number, half: number) => { for (let y = cy - half; y < cy + half; y++) for (let x = cx - half; x < cx + half; x++) blocked[y * w + x] = 1; };
  const place = (cx: number, cy: number) => ({ x: cx * 32, y: cy * 32 });
  const mines: [number, number][] = [[8, 20], [52, 20], [30, 8], [30, 32]];
  for (const [x, y] of mines) stand(x, y, 4);
  // Trees with a 4x4 texture, as OTtw and GTsh have: only cells two away from the middle are open.
  const trees: [number, number][] = [[20, 4], [40, 36]];
  for (const [x, y] of trees) stand(x, y, 2);
  const r = (await computeFairness({
    grid: { blocked, width: w, height: h, offsetX: 0, offsetY: 0 }, buildable: new Uint8Array(w * h), camps: [],
    starts: [{ ...place(20, 20), player: 0 }, { ...place(40, 20), player: 1 }],
    mines: mines.map(([x, y]) => ({ ...place(x, y), gold: 12500 })), trees: trees.map(([x, y]) => [x * 32, y * 32] as const),
  }))!;
  const row = (id: string) => r.rows.find((x) => x.id === id)!.cells.map((c) => c.value);
  assert.equal(row("mine.own")[0], row("mine.own")[1]);
  // Straight to the mine's near side: 12 cells between the middles, 4 of them the mine's, from the cell beside the start.
  assert.equal(row("mine.own")[0], 7 * 32);
  assert.deepEqual(row("lumber"), [2, 2], "trees with a 4x4 footprint count");
});
