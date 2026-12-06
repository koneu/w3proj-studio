import assert from "node:assert/strict";
import { test } from "node:test";
import { imageOf, runJob } from "../work/decodejob";
import { blockDataSize } from "./dxt";
import { decodeImage, type DecodedImage } from "./index";
import { dropLevels, droppable, halve, levelForNeed, shrinkImage } from "./shrink";

/** A DDS of BC1 blocks with `mips` levels; each level's bytes are its number. */
function dds(width: number, height: number, mips: number): Uint8Array {
  const sizes = Array.from({ length: mips }, (_, i) => blockDataSize("bc1", Math.max(1, width >> i), Math.max(1, height >> i)));
  const b = new Uint8Array(128 + sizes.reduce((a, n) => a + n, 0)), v = new DataView(b.buffer);
  b.set([0x44, 0x44, 0x53, 0x20]);
  v.setUint32(4, 124, true);
  v.setUint32(8, 0x21007, true);
  v.setUint32(12, height, true);
  v.setUint32(16, width, true);
  v.setUint32(28, mips, true);
  v.setUint32(76, 32, true);
  v.setUint32(80, 4, true);
  b.set([0x44, 0x58, 0x54, 0x31], 84);
  let at = 128;
  sizes.forEach((n, i) => { b.fill(i, at, at + n); at += n; });
  return b;
}

/** An uncompressed 32-bit TGA, its texels a pattern. */
function tga(width: number, height: number): Uint8Array {
  const b = new Uint8Array(18 + width * height * 4);
  b.set([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, width & 255, width >> 8, height & 255, height >> 8, 32, 8 | 0x20]);
  for (let i = 18; i < b.length; i++) b[i] = (i * 37) & 255;
  return b;
}

test("the level for a need: the smallest with at least so many texels along a side, never under 256", () => {
  const at = (need: number) => levelForNeed(2048, 2048, need, 11);
  assert.deepEqual([0, 100, 256, 257, 512, 513, 1024, 1025, 2048, 99999, Infinity].map(at), [3, 3, 3, 2, 2, 1, 1, 0, 0, 0, 0]);
  assert.equal(levelForNeed(2048, 512, 0, 9), 2, "a side is the root of the area: 1024 here");
  assert.equal(levelForNeed(256, 256, 0, 8), 0, "a small texture stays whole");
  assert.equal(levelForNeed(2048, 2048, 0, 1), 1, "no further than the file allows");
});

test("blocks: the file's smaller levels, unchanged, as an image of that size", () => {
  const whole = decodeImage(dds(2048, 1024, 12), "a.dds");
  const small = shrinkImage(whole, 0);
  assert.deepEqual([small.width, small.height, small.from], [512, 256, { width: 2048, height: 1024, level: 2, most: 8 }]);
  assert.deepEqual(small.blocks!.levels.map((l) => [l.width, l.height, l.data.length, l.data[0]]),
    whole.blocks!.levels.slice(2).map((l) => [l.width, l.height, l.data.length, l.data[0]]));
  assert.equal(small.blocks!.levels[0].data.buffer.byteLength, small.blocks!.levels.reduce((n, l) => n + l.data.length, 0), "the file's large levels aren't kept for them");
  assert.deepEqual([small.mip(0).width, small.mip(0).height], [512, 256], "decoded where a GPU doesn't take blocks");
  // From a larger version to the small one (texturestream place), as from the file.
  const twice = dropLevels(shrinkImage(whole, 600), 1);
  assert.deepEqual([twice.width, twice.from], [512, small.from]);
  assert.deepEqual(Buffer.from(twice.blocks!.levels[0].data), Buffer.from(small.blocks!.levels[0].data));
});

test("a file without smaller levels, or with sides a GPU can't start at, isn't shrunk past them", () => {
  assert.equal(shrinkImage(decodeImage(dds(2048, 2048, 1), "a.dds"), 0).width, 2048, "no mip levels stored");
  assert.equal(shrinkImage(decodeImage(dds(2048, 2048, 2), "a.dds"), 0).width, 1024, "one");
  assert.equal(droppable(decodeImage(dds(1048, 1048, 5), "a.dds")), 1, "524 is a multiple of 4, 262 isn't");
  assert.equal(droppable({ width: 600, height: 300 }), 2, "pixels: 300×150, 150×75, and no further");
});

test("pixels: halved as the mip levels are, the mean of four", () => {
  assert.deepEqual([...halve({ width: 2, height: 2, rgba: new Uint8ClampedArray([0, 10, 20, 255, 4, 10, 20, 255, 8, 10, 20, 255, 12, 14, 21, 0]) }).rgba], [6, 11, 20, 191]);
  const whole = decodeImage(tga(1024, 512), "a.tga"), small = shrinkImage(whole, 300);
  assert.deepEqual([small.width, small.height, small.from.level], [512, 256, 1]);
  assert.deepEqual(Buffer.from(small.mip(0).rgba), Buffer.from(halve(whole.mip(0)).rgba));
});

test("a decode job with a need gives the shrunk image, one without the whole", () => {
  const job = (bytes: Uint8Array, name: string, need?: number): DecodedImage & { from?: unknown } => {
    const r = runJob({ kind: "image", bytes, name, ...(need === undefined ? {} : { need }) });
    assert.ok(r.ok && "image" in r);
    return imageOf(structuredClone(r.image), bytes, name);
  };
  const b = dds(2048, 2048, 12), t = tga(1024, 1024);
  assert.deepEqual([job(b, "a.dds").width, job(b, "a.dds").from], [2048, undefined]);
  assert.equal(job(b, "a.dds", 0).width, 256);
  assert.deepEqual(Buffer.from(job(b, "a.dds", 0).mip(0).rgba), Buffer.from(decodeImage(b, "a.dds").mip(3).rgba), "the level decoded on demand is the shrunk image's own");
  assert.deepEqual([job(t, "a.tga", 0).width, job(t, "a.tga", 0).mip(0).rgba.length], [256, 256 * 256 * 4]);
});
