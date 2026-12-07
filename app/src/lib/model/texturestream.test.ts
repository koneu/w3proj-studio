import assert from "node:assert/strict";
import { test } from "node:test";
import type { DecodedImage } from "../image/index";
import { shrinkImage } from "../image/shrink";
import { countingGl } from "../testhelpers/countinggl";
import { KEEP_MS, largeBytes, planTextures, StreamedTexture, TextureStream, wantedLevel, type StreamState } from "./texturestream";

const MB = 1024 * 1024;

/** A 2048×2048 texture of one byte per texel (a third more with its levels), loaded small. */
const state = (over: Partial<StreamState> & { name?: string } = {}): StreamState & { name?: string } => ({
  width: 2048, height: 2048, most: 9, low: 3, level: 3, perTexel: 4 / 3, smallBytes: (4 / 3) * 65536, need: 0, usedAt: 0, loading: null, retryAt: 0, ...over,
});
const full = largeBytes(state(), 0);

test("the level follows the need, and a large version costs four times the next", () => {
  assert.deepEqual([0, 200, 300, 600, 1500, Infinity].map((need) => wantedLevel(state({ need }), 0)), [3, 3, 2, 1, 0, 0]);
  assert.equal(wantedLevel(state({ need: 1500 }), 1), 1, "lowered by one");
  assert.equal(Math.round(full / MB * 10) / 10, 5.3);
  assert.equal(largeBytes(state(), 1), full / 4);
  assert.equal(largeBytes(state(), 3), 0, "the small one is counted apart");
});

test("what is in view is loaded, the furthest from its need first; what isn't keeps its size", () => {
  const a = state({ need: 600, name: "a" }), b = state({ need: 2000, name: "b" }), c = state({ level: 0, name: "c" }), d = state({ name: "d" });
  const p = planTextures([a, b, c, d], 100 * MB, 0, 4, 1000);
  assert.deepEqual(p.load.map((l) => [l.texture.name, l.level]), [["b", 0], ["a", 1]]);
  assert.deepEqual([p.drop, p.lowered], [[], 0], "room enough: the one not in view stays large");
  assert.equal(planTextures([a, b], 100 * MB, 0, 1, 1000).load.length, 1, "no more than may be started");
  assert.equal(planTextures([state({ need: 2000, loading: 0 })], 100 * MB, 0, 4, 1000).load.length, 0, "not twice");
  assert.equal(planTextures([state({ need: 2000, retryAt: 2000 })], 100 * MB, 0, 4, 1000).load.length, 0, "a file that couldn't be read waits");
  assert.equal(planTextures([state({ need: 2000, width: 0, height: 0 })], 100 * MB, 0, 4, 1000).load.length, 0, "not loaded yet");
});

test("over the limit the large ones not needed for longest go, and not at once after use", () => {
  const limit = full * 2.5, now = 100_000;
  const old = state({ level: 0, usedAt: 1, name: "old" }), recent = state({ level: 0, usedAt: now - 100, name: "recent" });
  const wanted = state({ need: 2000, name: "wanted" });
  let p = planTextures([recent, old, wanted], limit, 0, 4, now);
  assert.deepEqual([p.drop.map((t) => t.name), p.load.map((l) => l.texture.name)], [["old"], ["wanted"]], "one makes room for one");
  // Only one used a moment ago is there to give up: it is waited for.
  const other = state({ level: 0, need: 2000, usedAt: now, name: "in view" });
  p = planTextures([recent, other, wanted], limit, 0, 4, now);
  assert.deepEqual([p.drop, p.load], [[], []]);
  p = planTextures([recent, other, wanted], limit, 0, 4, now + KEEP_MS);
  assert.deepEqual([p.drop.map((t) => t.name), p.load.map((l) => l.texture.name)], [["recent"], ["wanted"]]);
  p = planTextures([state({ level: 0, usedAt: now, name: "recent" }), other, wanted], limit, 0, 4, now, true);
  assert.deepEqual(p.drop.map((t) => t.name), ["recent"], "a picture doesn't wait");
  // A limit set lower takes effect at once.
  p = planTextures([state({ level: 0, usedAt: now }), state({ level: 0, usedAt: now })], full * 1.5, 0, 4, now);
  assert.equal(p.drop.length, 1);
});

test("more in view than fits: everything a level less, the same plan every time, and raised again only with room to spare", () => {
  const limit = full * 4, textures = Array.from({ length: 8 }, () => state({ need: 2000 }));
  let lowered = 0, now = 0, loads = 0;
  const round = () => {
    const p = planTextures(textures, limit, lowered, 4, now += 1000);
    lowered = p.lowered;
    for (const t of p.drop) t.level = t.low;
    for (const { texture, level } of p.load) { texture.level = level; loads++; }
    return p;
  };
  for (let i = 0; i < 4; i++) round();
  assert.deepEqual([lowered, loads, new Set(textures.map((t) => t.level))], [1, 8, new Set([1])]);
  for (let i = 0; i < 20; i++) round();
  assert.equal(loads, 8, "nothing is loaded and given up in turns");
  // Four would just fit, and that isn't room to spare; three are.
  textures.slice(4).forEach((t) => { t.need = 0; });
  round();
  assert.equal(lowered, 1);
  textures[3].need = 0;
  for (let i = 0; i < 4; i++) round();
  assert.deepEqual([lowered, textures.slice(0, 3).map((t) => t.level)], [0, [0, 0, 0]]);
});

test("a limit under the small versions alone gives up everything large and asks for nothing more", () => {
  const p = planTextures([state({ need: 300, level: 2, name: "a" }), state({ level: 0 })], 1000, 0, 4, 10_000);
  assert.equal(p.drop.length, 2);
  assert.equal(p.load.length, 0);
});

// ---- the GL side

const pixels = (side: number): DecodedImage => ({
  format: "t", width: side, height: side, hasAlpha: true, mipCount: 1, mip: () => ({ width: side, height: side, rgba: new Uint8ClampedArray(side * side * 4) }),
});

/** A stream with one texture (1024×1024 pixels, small at 256) whose reads are answered by hand. */
function setup() {
  const c = countingGl(), drawn = { now: 0 };
  const stream = new TextureStream(c.gl, () => { drawn.now++; });
  const reads: { need: number; answer: (side?: number) => Promise<void>; fail: () => Promise<void> }[] = [];
  const settle = () => new Promise<void>((done) => setTimeout(done));
  const t = stream.add(new StreamedTexture([true, false]));
  t.read = (need) => new Promise((resolve, reject) => {
    reads.push({ need, answer: (side = 1024) => { resolve(shrinkImage(pixels(side), need)); return settle(); }, fail: () => { reject(new Error("gone")); return settle(); } });
  });
  const model = { texture: null as WebGLTexture | null }, effect = { texture: null as WebGLTexture | null };
  t.hold((x) => { model.texture = x; });
  t.hold((x) => { effect.texture = x; });
  const live = () => c.live.texture.size;
  return { c, stream, t, reads, model, effect, live, drawn };
}

test("a larger version takes the small one's place wherever it is held, and the small one's again when it goes", async () => {
  const { c, stream, t, reads, model, effect, live, drawn } = setup();
  stream.place(t, shrinkImage(pixels(1024), 0));
  const small = t.handle;
  assert.ok(small && model.texture === small && effect.texture === small);
  assert.deepEqual([t.width, t.low, t.level, live()], [1024, 2, 2, 1]);
  stream.look(new Map([[t, 400]]));
  stream.update(1000);
  assert.equal(reads.length, 1);
  assert.equal(model.texture, small, "drawn with until the larger one is there");
  await reads[0].answer();
  assert.deepEqual([t.level, live(), drawn.now], [1, 2, 1]);
  assert.ok(model.texture !== small && model.texture === t.handle && effect.texture === t.handle);
  // Closer still: the middle one is deleted, the small one kept.
  const middle = t.handle!;
  stream.look(new Map([[t, Infinity]]));
  stream.update(2000);
  await reads[1].answer();
  assert.deepEqual([t.level, live(), c.live.texture.has(middle), c.live.texture.has(small!)], [0, 2, false, true]);
  // Out of view and over the limit.
  stream.look(new Map());
  stream.limit = 1 * MB;
  stream.update(3000 + KEEP_MS);
  assert.deepEqual([model.texture === small, effect.texture === small, live(), reads.length], [true, true, 1, 2], "no file is read for it");
  assert.deepEqual(c.bad, [], "nothing deleted twice");
});

test("a texture needed large when its file is first read is uploaded so at once", () => {
  const { stream, t, reads, live } = setup();
  stream.look(new Map([[t, 2000]]));
  stream.update(0);
  assert.equal(t.need, 2000, "known to the first read");
  stream.place(t, shrinkImage(pixels(1024), t.need));
  assert.deepEqual([t.level, live(), reads.length], [0, 2, 0], "with its small version beside it");
});

test("a texture deleted while another size is read gets nothing uploaded, nor does a closed view", async () => {
  const { c, stream, t, reads, live } = setup();
  stream.place(t, shrinkImage(pixels(1024), 0));
  stream.look(new Map([[t, 2000]]));
  stream.update(0);
  stream.free(t);
  assert.equal(live(), 0);
  const made = c.creates.texture;
  await reads[0].answer();
  assert.deepEqual([c.creates.texture, live(), stream.use.loading, c.bad], [made, 0, 0, []]);

  const other = setup();
  other.stream.place(other.t, shrinkImage(pixels(1024), 0));
  other.stream.look(new Map([[other.t, 2000]]));
  other.stream.update(0);
  other.stream.dispose();
  const before = other.c.creates.texture;
  await other.reads[0].answer();
  other.stream.look(new Map([[other.t, 2000]]));
  other.stream.update(99_999);
  assert.deepEqual([other.c.creates.texture, other.reads.length], [before, 1]);
});

test("a lost context is left alone", () => {
  const { c, stream, t, reads } = setup();
  stream.place(t, shrinkImage(pixels(1024), 0));
  stream.look(new Map([[t, 2000]]));
  c.lost = true;
  stream.update(0);
  assert.equal(reads.length, 0);
});

test("a file that can't be read again leaves the texture as it was, and is tried again later", async () => {
  const { stream, t, reads, model } = setup();
  stream.place(t, shrinkImage(pixels(1024), 0));
  const small = model.texture;
  stream.look(new Map([[t, 2000]]));
  stream.update(1000);
  await reads[0].fail();
  stream.update(2000);
  assert.deepEqual([reads.length, model.texture === small, stream.counts.failed], [1, true, 1]);
  await stream.sharp(() => 3000);
  assert.equal(reads.length, 1, "nobody waits for it either");
  stream.update(40_000);
  await reads[1].answer();
  assert.equal(t.level, 0);
});

test("between a failed load and its retry nothing is planned, and the retry comes by itself in a still view", async () => {
  const { stream, t, reads } = setup();
  stream.place(t, shrinkImage(pixels(1024), 0));
  // Every plan reads each texture's width.
  let looks = 0, width = t.width;
  Object.defineProperty(t, "width", { get: () => { looks++; return width; }, set: (v: number) => { width = v; } });
  stream.look(new Map([[t, 2000]]));
  stream.update(1000);
  assert.ok(looks > 0, "control: a plan is seen");
  await reads[0].fail();
  // The one plan after the failure finds nothing to do until the retry.
  stream.update(1150);
  looks = 0;
  // The view calls every 150 ms, with no new look (a still camera).
  for (let now = 1300; now < 31_000; now += 150) stream.update(now);
  assert.deepEqual([looks, reads.length], [0, 1], "no plan before the retry is due");
  stream.update(31_000);
  assert.equal(reads.length, 2, "tried again once it is due");
  // It fails again: the same once more, then it is there.
  await reads[1].fail();
  stream.update(31_150);
  looks = 0;
  stream.update(60_900);
  assert.deepEqual([looks, reads.length], [0, 2]);
  stream.update(61_000);
  await reads[2].answer();
  assert.equal(t.level, 0);
});

test("a retry due later isn't lost to another texture's load or to a plan in between", async () => {
  const { stream, t, reads } = setup();
  stream.place(t, shrinkImage(pixels(1024), 0));
  stream.look(new Map([[t, 2000]]));
  stream.update(1000);
  await reads[0].fail();
  // Another texture comes into view and loads meanwhile.
  const other = stream.add(new StreamedTexture([true, true]));
  other.read = (need) => Promise.resolve(shrinkImage(pixels(1024), need));
  stream.place(other, shrinkImage(pixels(1024), 0));
  stream.look(new Map([[t, 2000], [other, 2000]]));
  stream.update(5000);
  await new Promise((done) => setTimeout(done));
  assert.equal(other.level, 0, "control: the other one loaded");
  stream.update(5150);
  stream.update(30_900);
  assert.equal(reads.length, 1);
  stream.update(31_000);
  assert.equal(reads.length, 2);
});

test("a large version waiting for room (KEEP_MS) is still asked for again by itself", async () => {
  const { stream, t, reads } = setup();
  const other = stream.add(new StreamedTexture([true, true]));
  other.read = (need) => Promise.resolve(shrinkImage(pixels(1024), need));
  stream.place(t, shrinkImage(pixels(1024), 0));
  stream.place(other, shrinkImage(pixels(1024), 0));
  // Room for one large version beside the small ones.
  stream.limit = 8 * MB;
  stream.look(new Map([[other, 2000]]));
  stream.update(1000);
  await new Promise((done) => setTimeout(done));
  assert.equal(other.level, 0);
  stream.look(new Map([[t, 2000]]));
  stream.update(1150);
  assert.equal(reads.length, 0, "the other one was used a moment ago");
  for (let now = 1300; now < 1150 + KEEP_MS + 300; now += 150) stream.update(now);
  assert.deepEqual([reads.length, other.level], [1, 2]);
});

test("a context lost while a larger version is read: no failure, no wait, and it loads once the context is back", async () => {
  const { c, stream, t, reads, model } = setup();
  stream.place(t, shrinkImage(pixels(1024), 0));
  const small = model.texture;
  stream.look(new Map([[t, 2000]]));
  stream.update(1000);
  c.lost = true;
  await reads[0].answer();
  assert.deepEqual([stream.counts.failed, t.retryAt, t.level, model.texture === small], [0, 0, 2, true]);
  stream.update(1150);
  assert.equal(reads.length, 1, "nothing is read for a lost context");
  c.lost = false;
  stream.update(1300);
  assert.equal(reads.length, 2, "asked for again at once");
  await reads[1].answer();
  assert.deepEqual([t.level, stream.counts.failed, c.bad], [0, 0, []]);
});

test("a first load on a lost context places nothing and throws nothing", () => {
  const { c, stream, t, model } = setup();
  c.lost = true;
  assert.equal(stream.place(t, shrinkImage(pixels(1024), 0)), null);
  assert.deepEqual([t.width, model.texture], [0, null]);
  c.lost = false;
  assert.ok(stream.place(t, shrinkImage(pixels(1024), 0)));
  assert.deepEqual([t.width, model.texture === t.handle], [1024, true]);
});

test("a context lost between the uploads of the large and the small version leaves the texture as it was", () => {
  const { c, stream, t, model } = setup();
  const image = shrinkImage(pixels(1024), 2000), create = c.gl.createTexture;
  let n = 0;
  c.gl.createTexture = () => { if (n++) c.lost = true; return create(); };
  assert.equal(stream.place(t, image), null);
  // (The large one that was made went with the context: nothing is there to delete.)
  assert.deepEqual([n, t.width, t.handle, model.texture], [2, 0, null, null]);
});

test("a file replaced by one of another size meanwhile: its small version goes too", async () => {
  const { c, stream, t, reads, live } = setup();
  stream.place(t, shrinkImage(pixels(1024), 0));
  const small = t.small!;
  stream.look(new Map([[t, 2000]]));
  stream.update(0);
  await reads[0].answer(2048);
  assert.deepEqual([t.width, t.low, c.live.texture.has(small), live(), c.bad], [2048, 3, false, 2, []]);
});

test("a picture gets what it shows whatever the limit, and waits for it; then the limit counts again", async () => {
  const { stream, t, reads } = setup();
  stream.limit = 1 * MB;
  stream.place(t, shrinkImage(pixels(1024), 0));
  stream.look(new Map([[t, 2000]]));
  stream.update(0);
  assert.equal(reads.length, 0, "5.3 MB don't fit in 1");
  const release = stream.hold(new Map([[t, 2000]]));
  let sharp = false;
  const ready = stream.sharp(() => 100).then(() => { sharp = true; });
  await new Promise((done) => setTimeout(done));
  assert.equal(sharp, false);
  await reads[0].answer();
  await ready;
  assert.equal(t.level, 0);
  // The user's view, drawn meanwhile, doesn't show it: it stays until the picture is taken.
  stream.look(new Map());
  stream.update(50_000);
  assert.equal(t.level, 0);
  release();
  stream.update(90_000);
  assert.equal(t.level, 2);
});
