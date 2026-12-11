import assert from "node:assert/strict";
import { test } from "node:test";
import { readRecording, type Recording } from "../../lib/recording";
import { clock, mapKey, MAX_TIMELINE, playerRgb, recordedNote, replayEnd, replayPicture, traceNote, type ReplayData, type ReplayOrder } from "./replaylayer";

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

/** A recording as lib/recording.ts reads it: unit 1 (player 0) walks east along row 16, unit 2 (player 1) stands at
 *  (-320, 320) and dies at 3 s, killed by unit 1. Player 0's recorded colour is 2 (teal). */
function recording(): Recording {
  return readRecording([[
    "w3ps 1 m r 0 2000 0", "c 2 1",
    "p 0 1 0 100 -320 0", "p 2000 1 0 100 0 0", "p 4000 1 0 100 320 0",
    "p 0 2 1 100 -320 320", "d 3000 2 1 100 1 -320 320",
  ].map((s) => `call Preload( "${s}" )`).join("\n")], "m", "r");
}

test("a recording: each unit's path up to the time in its owner's recorded colour, its place as a dot, a cross where it died", () => {
  const rec = recording();
  const p = replayPicture(null, 10_000, false, -512, -512, 32, 32, rec);
  // Unit 1's two steps, and unit 2's last point to where it died (the same cell).
  assert.deepEqual(p.recorded, { units: { 0: 1, 1: 1 }, deaths: { 1: 1 }, segments: 3 });
  // Halfway along unit 1's path (cell 11, row 16), its owner's recorded colour 2, not player 0's red.
  assert.deepEqual(pixel(p.rgba, 32, 11, 16), [...playerRgb(2), 170]);
  // Its place at the end (320, 0: cell 26, 16) is a dot; the dead unit's (cell 6, 26) a cross, centre and corners.
  assert.deepEqual(pixel(p.rgba, 32, 26, 16)[3], 220);
  for (const [x, y] of [[6, 26], [4, 24], [8, 28], [4, 28], [8, 24]]) assert.deepEqual(pixel(p.rgba, 32, x, y), [...playerRgb(1), 255], `cross at ${x},${y}`);
  assert.equal(pixel(p.rgba, 32, 6, 24)[3], 0, "between the cross's top arms is clear");
  assert.deepEqual(pixel(p.rgba, 32, 6, 25), [0, 0, 0, 200], "a dark rim beside an arm");
});

test("a recording and the scrubber: points, segments and deaths after the time are left out", () => {
  const rec = recording();
  const at = (ms: number) => replayPicture(null, ms, false, -512, -512, 32, 32, rec).recorded;
  assert.deepEqual(at(2500), { units: { 0: 1, 1: 1 }, deaths: {}, segments: 1 });
  assert.deepEqual(at(3000), { units: { 0: 1, 1: 1 }, deaths: { 1: 1 }, segments: 2 });
  // Before the dying unit's death: a dot where it stands, no cross.
  const before = replayPicture(null, 2500, false, -512, -512, 32, 32, rec);
  assert.deepEqual(pixel(before.rgba, 32, 6, 26)[3], 220);
  assert.equal(pixel(before.rgba, 32, 4, 24)[3], 0);
  // Nothing recorded yet before the first tick's time? The first points are at 0, so at 0 there are dots only.
  assert.deepEqual(at(0), { units: { 0: 1, 1: 1 }, deaths: {}, segments: 0 });
});

test("a recording with a replay: the orders' dots go over the paths; the heat map counts orders only", () => {
  const rec = recording();
  const r = replay([order(1000, 1, 0, 0)]);
  const both = replayPicture(r, 10_000, false, -512, -512, 32, 32, rec);
  assert.deepEqual(both.drawn, { 1: 1 });
  assert.equal(both.recorded.segments, 3);
  // The order at (0, 0), cell 16, 16, lies on unit 1's path: the order's dot is on top.
  assert.deepEqual(pixel(both.rgba, 32, 16, 16), [...playerRgb(0), 235]);
  const heat = replayPicture(r, 10_000, true, -512, -512, 32, 32, rec);
  assert.deepEqual(heat.recorded, { units: {}, deaths: {}, segments: 0 });
  assert.equal(heat.max, 1);
});

test("the legend's sentence for a recording names its interval, and the replay's dots when both are open", () => {
  assert.equal(recordedNote(2000, false), "Recorded unit positions (every 2 s) and deaths.");
  assert.equal(recordedNote(500, true), "Recorded unit positions (every 0.5 s) and deaths. Dots: orders given in the replay.");
});

test("map names compare without folders, case or extension; times read as the CLI prints them", () => {
  assert.equal(mapKey("Maps\\Test\\WorldEditTestMap.w3x"), "worldedittestmap");
  assert.equal(mapKey("build/WorldEditTestMap.W3M"), "worldedittestmap");
  assert.equal(mapKey(undefined), "");
  assert.deepEqual([clock(0), clock(65_400), clock(3_725_000)], ["0:00", "1:05", "1:02:05"]);
});

test("the trace note says what the timeline lists and that repeats within a tick are folded, with how many entries are", () => {
  const rec = readRecording([["w3ps 2 m r 0 2000 0", "g 10 A 200 200", "g 20 B 1 1", "g 2010 A 150 150"].map((r) => `\tcall Preload( "${r}" )`).join("\n")], "m", "r");
  assert.equal(traceNote(rec), "Trigger trace: 3 entries. A trigger that fires again within one 2 s tick is one entry with its count (×n); 2 entries are folded so.");
  const one = readRecording([["w3ps 2 m r 0 500 0", "g 10 A 1 1"].map((r) => `\tcall Preload( "${r}" )`).join("\n")], "m", "r");
  assert.equal(traceNote(one), "Trigger trace: 1 entry. A trigger that fires again within one 0.5 s tick is one entry with its count (×n).");
  const many = { ...rec, triggers: Array.from({ length: MAX_TIMELINE + 5 }, (_, i) => ({ t: i, name: "A", fires: 1, passes: 1 })) };
  assert.match(traceNote(many), new RegExp(`${MAX_TIMELINE + 5} entries, the first ${MAX_TIMELINE} listed`));
});
