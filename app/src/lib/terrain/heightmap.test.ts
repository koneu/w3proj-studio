import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { test } from "node:test";
import { crc32 } from "../image/png";
import { decodeGrayPng, encodeGrayPng } from "../image/gray";
import { addNoise, defaultRange, encodeHeightMap, erode, heightPixels, importHeights, placeOf, readHeightMap, resample, smoothNoise, wholePlace, type HeightPlace } from "./heightmap";
import type { Corner, Terrain } from "./w3e";

/** A map of made-up heights (stored words), every corner on a cliff level of its own choosing. */
function make(width: number, height: number, word: (x: number, y: number) => number, layer: (x: number, y: number) => number = () => 2): Terrain {
  const corners: Corner[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const raw = word(x, y), l = layer(x, y);
      corners.push({
        height: (raw - 0x2000) / 4 + (l - 2) * 128, water: 0, texture: 0, variation: 0, cliffVariation: 0, cliffTexture: 0,
        layer: l, ramp: x === 1, blight: false, hasWater: y === 0, boundary: false, rawHeight: raw, rawWater: 0x2000, texExtra: 0,
      });
    }
  }
  return { version: 12, tileset: "L", customTilesets: false, customTilesetsRaw: 0, groundTiles: ["Ldrt"], cliffTiles: ["CLdi"], width, height, offsetX: -256, offsetY: -256, trailer: new Uint8Array(0), corners };
}
const words = (t: Terrain) => t.corners.map((c) => c.rawHeight);
const OPTIONS = { mode: "replace" as const, cliffs: false };

test("a 16-bit export read back with its own range gives every stored word back, the lowest and the highest included", async () => {
  // Words from the lowest to the highest a corner holds, and everything between: the span is the most there is.
  const t = make(7, 5, (x, y) => (x + y * 7 === 0 ? -0x8000 : x + y * 7 === 1 ? 0x7fff : (x * 9973 + y * 31337) % 65536 - 0x8000));
  const before = words(t);
  const { width, height, pixels, min, max, cliffs } = heightPixels(t, wholePlace(t).rect, false);
  assert.deepEqual([width, height, min, max, cliffs], [7, 5, -0x8000 - 0x2000, 0x7fff - 0x2000, false]);
  const img = await readHeightMap(await encodeHeightMap({ width, height, pixels, min, max, cliffs }));
  assert.equal(img.bits, 16);
  assert.deepEqual(img.range, { min, max, cliffs: false });
  const r = defaultRange(img);
  const u = make(7, 5, () => 0x2000);
  const done = importHeights(u, wholePlace(u), img, { ...OPTIONS, min: r.min, max: r.max });
  assert.deepEqual(words(u), before);
  assert.equal(done.clamped, 0);
  assert.equal(done.changed.length, before.filter((w) => w !== 0x2000).length);
});

test("exact round trips hold for every span, and with the cliff levels in", async () => {
  for (const [span, cliffs] of [[0, false], [1, false], [3, false], [255, false], [1000, false], [65534, false], [65535, false], [4000, true]] as const) {
    const t = make(9, 4, (x, y) => -0x8000 + (x === 3 && y === 2 ? span : Math.round(((x * 7 + y * 13) % 10) * span / 10)), (x, y) => 1 + ((x + y) % 4));
    const before = words(t), layers = t.corners.map((c) => c.layer);
    const e = heightPixels(t, wholePlace(t).rect, cliffs);
    const img = await readHeightMap(await encodeHeightMap(e));
    const u = make(9, 4, () => 0x1000, (x, y) => 1 + ((x + y) % 4));
    const r = defaultRange(img);
    importHeights(u, wholePlace(u), img, { mode: "replace", cliffs: r.cliffs, min: r.min, max: r.max });
    assert.deepEqual(words(u), before, `span ${span}, cliffs ${cliffs}`);
    assert.deepEqual(u.corners.map((c) => c.layer), layers);
  }
});

test("a flat map exports as black and imports flat; the picture's row 0 is the north", () => {
  const t = make(3, 3, (_x, y) => 0x2000 + y * 40);
  const e = heightPixels(t, wholePlace(t).rect, false);
  assert.deepEqual([...e.pixels.subarray(0, 3)], [65535, 65535, 65535]);
  assert.deepEqual([...e.pixels.subarray(6, 9)], [0, 0, 0]);
  const flat = heightPixels(make(3, 3, () => 0x2000), wholePlace(t).rect, false);
  assert.ok(flat.pixels.every((p) => p === 0) && flat.min === 0 && flat.max === 0);
});

test("the cliff level's part counts only when asked", () => {
  const t = make(2, 1, () => 0x2000, (x) => (x ? 4 : 2));
  assert.deepEqual([heightPixels(t, wholePlace(t).rect, false).min, heightPixels(t, wholePlace(t).rect, false).max], [0, 0]);
  const e = heightPixels(t, wholePlace(t).rect, true);
  assert.deepEqual([e.min, e.max, e.cliffs], [0, 1024, true]);
});

test("an 8-bit picture is read as it is, black and white at the range asked", async () => {
  const png = await encodeGrayPng(3, 1, [0, 128, 255], 8);
  const img = await readHeightMap(png);
  assert.deepEqual([img.bits, img.range], [8, null]);
  assert.deepEqual(defaultRange(img), { min: 0, max: 256, cliffs: false });
  const t = make(3, 1, () => 0x2000);
  importHeights(t, wholePlace(t), img, { ...OPTIONS, min: -100, max: 100 });
  // -100 + 200 × 128/255 = 0.39 world units: 2 words; the ends are exactly the range's.
  assert.deepEqual(words(t).map((w) => w - 0x2000), [-400, 2, 400]);
});

test("a colour PNG is read by its luminance; other layouts are read too", async () => {
  // RGB, 2 pixels: pure white and pure green; written by hand with Node's zlib.
  const row = [0, 255, 255, 255, 0, 255, 0];
  const raw = Uint8Array.from(row);
  const png = pngOf(2, 1, 8, 2, deflateSync(raw));
  const img = await decodeGrayPng(png);
  assert.deepEqual([...img.grey], [255, Math.round(0.7152 * 255)]);
  // Grey 4 bit, 3 pixels 0, 7, 15 (packed in one byte pair), with a Sub filter on the line.
  const g4 = await decodeGrayPng(pngOf(3, 1, 4, 0, deflateSync(Uint8Array.from([0, 0x07, 0xf0]))));
  assert.deepEqual([...g4.grey], [0, 119, 255]);
  // Sub filter (1) on 8-bit grey: 10, +5, +5.
  const sub = await decodeGrayPng(pngOf(3, 1, 8, 0, deflateSync(Uint8Array.from([1, 10, 5, 5]))));
  assert.deepEqual([...sub.grey], [10, 15, 20]);
});

/** A PNG with a given pixel stream, for layouts the writer doesn't make. */
function pngOf(width: number, height: number, depth: number, color: number, data: Uint8Array): Uint8Array {
  const be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const chunk = (type: string, d: number[]) => {
    const body = [...type].map((c) => c.charCodeAt(0)).concat(d);
    return [...be(d.length), ...body, ...be(crc32(Uint8Array.from(body)))];
  };
  return Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, ...chunk("IHDR", [...be(width), ...be(height), depth, color, 0, 0, 0]), ...chunk("IDAT", [...data]), ...chunk("IEND", [])]);
}

test("hostile PNGs are refused, not read: cut off, damaged, interlaced, a bomb", async () => {
  const good = await encodeGrayPng(4, 4, new Uint16Array(16), 16);
  await assert.rejects(decodeGrayPng(good.subarray(0, 40)), /cut off|damaged/);
  const bad = good.slice(); bad[good.length - 20] ^= 255;
  await assert.rejects(decodeGrayPng(bad), /damaged|cut off|header/);
  await assert.rejects(decodeGrayPng(new Uint8Array([1, 2, 3])), /not a PNG/);
  const be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const chunk = (type: string, d: number[]) => { const body = [...type].map((c) => c.charCodeAt(0)).concat(d); return [...be(d.length), ...body, ...be(crc32(Uint8Array.from(body)))]; };
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  const interlaced = Uint8Array.from([...sig, ...chunk("IHDR", [...be(1), ...be(1), 8, 0, 0, 0, 1]), ...chunk("IEND", [])]);
  await assert.rejects(decodeGrayPng(interlaced), /interlaced/);
  const huge = Uint8Array.from([...sig, ...chunk("IHDR", [...be(60000), ...be(60000), 8, 0, 0, 0, 0]), ...chunk("IEND", [])]);
  await assert.rejects(decodeGrayPng(huge), /too large/);
  // A header for 2 × 2 whose data inflates to a megabyte.
  const bomb = pngOf(2, 2, 8, 0, deflateSync(new Uint8Array(1 << 20)));
  await assert.rejects(decodeGrayPng(bomb), /longer than its header/);
  // No data at all.
  await assert.rejects(decodeGrayPng(pngOf(2, 2, 8, 0, deflateSync(new Uint8Array(2)))), /cut off/);
});

test("a picture of another size is resampled bilinearly, corners on corners", () => {
  // 2 × 2 → 3 × 3: the middle is the mean of the four, the sides the means of the pairs.
  const out = resample([0, 1, 1, 0], 2, 2, 3, 3);
  assert.deepEqual([...out], [0, 0.5, 1, 0.5, 0.5, 0.5, 1, 0.5, 0]);
  const same = resample([0.25, 0.5, 0.75, 1], 2, 2, 2, 2);
  assert.deepEqual([...same], [0.25, 0.5, 0.75, 1]);
  // Down: 3 × 1 → 2 × 1 keeps the ends.
  assert.deepEqual([...resample([0, 0.5, 1], 3, 1, 2, 1)], [0, 1]);
});

test("an import of another size fills the map with the resampled picture", () => {
  const t = make(5, 5, () => 0x2000);
  // 2 × 2 picture: north-west white, the rest black.
  importHeights(t, wholePlace(t), { width: 2, height: 2, grey: Float64Array.from([1, 0, 0, 0]) }, { ...OPTIONS, min: 0, max: 100 });
  const at = (x: number, y: number) => (t.corners[y * 5 + x].rawHeight - 0x2000) / 4;
  assert.equal(at(0, 4), 100);       // north-west corner
  assert.equal(at(4, 0), 0);         // south-east
  assert.equal(at(2, 2), 25);        // the middle: a quarter
  assert.ok(at(1, 4) > at(2, 4) && at(2, 4) > at(3, 4));
});

test("heights past what a word holds are cut off and counted; add adds; cliffs, ramps and water stay", () => {
  const t = make(2, 1, (x) => (x ? 0x7ff0 : 0x2000), (x) => (x ? 5 : 2));
  const r = importHeights(t, wholePlace(t), { width: 2, height: 1, grey: Float64Array.from([1, 1]) }, { mode: "add", cliffs: false, min: 100, max: 100 });
  assert.equal(r.clamped, 1);
  assert.deepEqual(words(t), [0x2000 + 400, 0x7fff]);
  assert.deepEqual(t.corners.map((c) => [c.layer, c.ramp, c.hasWater, c.rawWater]), [[2, false, true, 0x2000], [5, true, true, 0x2000]]);
  assert.equal(t.corners[1].height, (0x7fff - 0x2000) / 4 + 3 * 128);
  // Replace below the lowest word.
  const low = make(1, 1, () => 0x2000);
  const l = importHeights(low, wholePlace(low), { width: 1, height: 1, grey: Float64Array.from([0]) }, { ...OPTIONS, min: -20000, max: -19000 });
  assert.deepEqual([low.corners[0].rawHeight, l.clamped], [-0x8000, 1]);
  assert.throws(() => importHeights(low, wholePlace(low), { width: 1, height: 1, grey: Float64Array.from([0]) }, { ...OPTIONS, min: 5, max: 1 }), /lowest height first/);
});

test("an import into a selection changes the corners of its mask and no others", () => {
  const t = make(6, 6, () => 0x2000);
  const place = placeOf(t, [1 * 6 + 1, 1 * 6 + 2, 2 * 6 + 1, 3 * 6 + 3]) as HeightPlace;
  assert.deepEqual(place.rect, { x0: 1, y0: 1, x1: 3, y1: 3 });
  const r = importHeights(t, place, { width: 3, height: 3, grey: new Float64Array(9).fill(1) }, { ...OPTIONS, min: 10, max: 10 });
  assert.deepEqual(r.changed.sort((a, b) => a - b), [7, 8, 13, 21]);
  const moved = t.corners.flatMap((c, i) => (c.rawHeight !== 0x2000 ? [i] : []));
  assert.deepEqual(moved, [7, 8, 13, 21]);
  assert.equal(t.corners[7].rawHeight, 0x2000 + 40);
});

test("the same seed and place give the same noise; another seed or scale gives another", () => {
  const a = make(16, 16, () => 0x2000), b = make(16, 16, () => 0x2000), c = make(16, 16, () => 0x2000), d = make(16, 16, () => 0x2000);
  const ids = a.corners.map((_, i) => i);
  addNoise(a, ids, 7, 6, 200);
  addNoise(b, ids, 7, 6, 200);
  addNoise(c, ids, 8, 6, 200);
  addNoise(d, ids, 7, 3, 200);
  assert.deepEqual(words(a), words(b));
  assert.notDeepEqual(words(a), words(c));
  assert.notDeepEqual(words(a), words(d));
  assert.ok(words(a).some((w) => w > 0x2000) && words(a).some((w) => w < 0x2000));
  assert.ok(words(a).every((w) => Math.abs(w - 0x2000) <= 200));
  // Smooth: neighbours differ by a small part of the amount.
  let steepest = 0;
  for (let y = 0; y < 16; y++) for (let x = 0; x < 15; x++) steepest = Math.max(steepest, Math.abs(a.corners[y * 16 + x].rawHeight - a.corners[y * 16 + x + 1].rawHeight));
  assert.ok(steepest < 100, `steepest step ${steepest}`);
  // The noise is of the place: a stroke over half the corners gives the same words there as over all.
  const half = make(16, 16, () => 0x2000);
  addNoise(half, ids.filter((i) => i % 16 < 8), 7, 6, 200);
  assert.deepEqual(words(half).slice(0, 8), words(a).slice(0, 8));
  assert.ok(Math.abs(smoothNoise(3, 5, 2.5, 9.25)) <= 1);
  assert.throws(() => addNoise(a, ids, 1, 0, 10), /scale/);
  // Only the corners given change.
  const some = make(16, 16, () => 0x2000);
  addNoise(some, [5, 6], 7, 6, 200);
  assert.ok(words(some).every((w, i) => i === 5 || i === 6 || w === 0x2000));
});

test("erosion lowers a spike's peak, fills its surroundings and keeps the sum of the heights", () => {
  const t = make(11, 11, () => 0x2000);
  const middle = 5 * 11 + 5;
  t.corners[middle].rawHeight += 2000; t.corners[middle].height += 500;
  const ids = t.corners.map((_, i) => i), sum = () => words(t).reduce((a, b) => a + b, 0), total = sum();
  const changed = erode(t, ids, 20, 40);
  assert.ok(t.corners[middle].rawHeight < 0x2000 + 2000 - 500, `the peak is at ${t.corners[middle].rawHeight - 0x2000}`);
  assert.ok(t.corners[middle + 1].rawHeight > 0x2000 && t.corners[middle + 12].rawHeight > 0x2000, "the slopes got material");
  assert.equal(sum(), total);
  assert.ok(changed.includes(middle) && changed.length > 9);
  // The derived height follows the word.
  for (const c of t.corners) assert.equal(c.height, (c.rawHeight - 0x2000) / 4);
  // After enough passes no step is steeper than the talus.
  erode(t, ids, 400, 40);
  let steepest = 0;
  for (let y = 0; y < 11; y++) for (let x = 0; x < 10; x++) steepest = Math.max(steepest, Math.abs(t.corners[y * 11 + x].rawHeight - t.corners[y * 11 + x + 1].rawHeight));
  assert.ok(steepest <= 41, `steepest ${steepest}`);
  assert.equal(sum(), total);
  // A hollow fills from its rim.
  const pit = make(7, 7, () => 0x2000);
  pit.corners[24].rawHeight -= 800;
  erode(pit, pit.corners.map((_, i) => i), 5, 20);
  assert.ok(pit.corners[24].rawHeight > 0x2000 - 800);
});

test("erosion leaves corners outside the selection alone and doesn't move material across cliff levels", () => {
  const t = make(9, 3, (x) => (x === 4 ? 0x2000 + 1500 : 0x2000), (x) => (x >= 6 ? 3 : 2));
  const ids = [3, 4, 5, 10, 11, 12, 13, 14, 15, 16, 17].filter((i) => i % 9 >= 3 && i % 9 <= 5 || i === 13 || i === 12 || i === 14);
  const keep = words(t);
  erode(t, ids, 30, 20);
  for (let i = 0; i < 27; i++) if (!ids.includes(i)) assert.equal(t.corners[i].rawHeight, keep[i], `corner ${i} outside the selection`);
  assert.ok(t.corners[13].rawHeight < 0x2000 + 1500);
  // The other cliff level (x 6 and up) gets nothing from the hill beside it, even when the selection reaches over.
  const u = make(9, 1, (x) => (x === 5 ? 0x2000 + 1500 : 0x2000), (x) => (x >= 6 ? 3 : 2));
  erode(u, u.corners.map((_, i) => i), 30, 20);
  assert.equal(u.corners[6].rawHeight, 0x2000);
  assert.throws(() => erode(u, [0], 0, 1), /passes/);
});
