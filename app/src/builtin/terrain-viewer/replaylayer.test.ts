import assert from "node:assert/strict";
import { test } from "node:test";
import { clock, mapKey, playerRgb, replayEnd, replayPicture, type ReplayData, type ReplayOrder } from "./replaylayer";

const order = (timeMs: number, player: number, x: number, y: number, selection = 1, kind = "move"): ReplayOrder =>
  ({ timeMs, player, kind, orderId: 851986, x, y, onObject: false, selection });

/** Two players on a map whose corner is at (-512, -512): 32 x 32 cells (1024 units). */
function replay(orders: ReplayOrder[]): ReplayData {
  const player = (id: number, color: number) => ({ id, name: `P${id}`, slot: id - 1, team: id - 1, color, race: "human", computer: false, observer: false, actions: 0, orders: orders.filter((o) => o.player === id).length });
  return {
    version: 10200, build: 7003, multiplayer: true, lengthMs: 10_000, gameName: "", mapPath: "Maps/Test/A.w3x", creator: "",
    players: [player(1, 0), player(2, 1)], orders, chat: [],
    coverage: { dataBytes: 1, parsedBytes: 1, unparsedBytes: 0, cutBlocks: 0, wholeBlocks: 1, unknownActions: {}, trustedMs: 10_000 }, warnings: [],
  };
}

const pixel = (rgba: Uint8Array, W: number, x: number, y: number) => [...rgba.slice((y * W + x) * 4, (y * W + x) * 4 + 4)];

test("each order is a dot in its player's colour at its cell, counted per player; off the map it is neither drawn nor counted", () => {
  const r = replay([order(1000, 1, 0, 0), order(2000, 2, -400, 300), order(3000, 2, 5000, 0)]);
  const p = replayPicture(r, 10_000, false, -512, -512, 32, 32);
  assert.deepEqual(p.drawn, { 1: 1, 2: 1 });
  assert.deepEqual(pixel(p.rgba, 32, 16, 16), [...playerRgb(0), 235]);
  // (-400, 300): cell (3, 25), blue.
  assert.deepEqual(pixel(p.rgba, 32, 3, 25).slice(0, 3), playerRgb(1));
  // A dot is 5 cells across without its corners: 21 cells, two of them.
  assert.equal(p.painted, 42);
  assert.equal(pixel(p.rgba, 32, 18, 18)[3], 0, "the dot's corner stays clear");
});

test("the scrubber leaves out later orders", () => {
  const r = replay([order(1000, 1, 0, 0), order(5000, 1, 256, 0), order(9000, 2, -256, 0)]);
  assert.deepEqual(replayPicture(r, 4999, false, -512, -512, 32, 32).drawn, { 1: 1 });
  assert.deepEqual(replayPicture(r, 5000, false, -512, -512, 32, 32).drawn, { 1: 2 });
  assert.deepEqual(replayPicture(r, 0, false, -512, -512, 32, 32).drawn, {});
  assert.equal(replayEnd(r), 10_000);
  assert.equal(replayEnd(replay([order(12_000, 1, 0, 0)])), 12_000);
});

test("a line joins a player's orders to the same selection only", () => {
  const same = replayPicture(replay([order(1000, 1, -320, 0), order(2000, 1, 320, 0)]), 10_000, false, -512, -512, 32, 32);
  assert.equal(same.lines, 1);
  // Halfway between the dots (cells 6 and 26 on row 16): the line's colour, fainter than a dot.
  assert.deepEqual(pixel(same.rgba, 32, 16, 16), [...playerRgb(0), 140]);
  for (const [a, b] of [[1, 2], [0, 0]]) {
    const other = replayPicture(replay([order(1000, 1, -320, 0, a), order(2000, 1, 320, 0, b)]), 10_000, false, -512, -512, 32, 32);
    assert.equal(other.lines, 0, `selections ${a} and ${b}`);
    assert.equal(pixel(other.rgba, 32, 16, 16)[3], 0);
  }
  // Another player's order in between doesn't break a player's line.
  const between = replayPicture(replay([order(1000, 1, -320, 0), order(1500, 2, 0, 320), order(2000, 1, 320, 0)]), 10_000, false, -512, -512, 32, 32);
  assert.equal(between.lines, 1);
});

test("the heat map counts orders per block of 4 x 4 cells, all players together", () => {
  const r = replay([order(1, 1, 0, 0), order(2, 2, 10, 10), order(3, 1, 100, 100), order(4, 1, -500, -500)]);
  const p = replayPicture(r, 10_000, true, -512, -512, 32, 32);
  assert.equal(p.max, 3);
  assert.equal(p.lines, 0);
  // Two blocks hold orders: 2 x 16 cells.
  assert.equal(p.painted, 32);
  assert.deepEqual(p.drawn, { 1: 3, 2: 1 });
});

test("map names compare without folders, case or extension; times read as the CLI prints them", () => {
  assert.equal(mapKey("Maps\\Test\\WorldEditTestMap.w3x"), "worldedittestmap");
  assert.equal(mapKey("build/WorldEditTestMap.W3M"), "worldedittestmap");
  assert.equal(mapKey(undefined), "");
  assert.deepEqual([clock(0), clock(65_400), clock(3_725_000)], ["0:00", "1:05", "1:02:05"]);
});
