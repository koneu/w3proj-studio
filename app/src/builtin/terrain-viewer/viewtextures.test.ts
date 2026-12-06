import assert from "node:assert/strict";
import { test } from "node:test";
import { countingGl, tinyMdx } from "../../lib/testhelpers/countinggl";
import { testMdx } from "../../lib/model/testmdx";
import { miniEffect } from "../../lib/model/popcorn/testasm";
import type { ModelGpu } from "../../lib/model/renderer";
import { imageLane, modelLane } from "../../lib/work/decodepool";
import { pixelsPerModelUnit, viewSizes, type ViewSizes } from "./farview";
import { ObjectLoader } from "./objects";
import { TEXTURE_LIMIT_DEFAULT_MB, texelsFor, textureLimit } from "./viewtextures";

// The placed models' textures at the size the view shows them, through the loader: first small, larger when a model is
// near, and what reset(), release() and dispose() do with one that is being loaded in another size.

const SIDE = 1024;
const tga = (side = SIDE) => {
  const b = new Uint8Array(18 + side * side * 4);
  b.set([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, side & 255, side >> 8, side & 255, side >> 8, 32, 8]);
  return b;
};
const turn = () => new Promise<void>((done) => setTimeout(done));
const sizes = (near: [ModelGpu, number][], px = 10): ViewSizes => ({ ...viewSizes([0, 0, 0], [0, 1, 0], 800), near: new Map(near), px: new Map(near.map(([g]) => [g, px])) });

/** Two models with one 1024 texels wide texture; its reads after the first wait for `open`. */
function setup() {
  const c = countingGl(), waiting: (() => void)[] = [];
  let reads = 0, shown: ModelGpu[] = [];
  const loader = new ObjectLoader(c.gl, async (p) => {
    if (/\.mdx$/.test(p)) return tinyMdx("shared.tga", p.startsWith("B") ? 2 : 1);
    if (p !== "shared.tga") throw new Error(`not found: ${p}`);
    if (++reads > 1) await new Promise<void>((go) => { waiting.push(go); });
    return tga();
  }, () => {});
  loader.live = () => ({ gpus: shown, effects: [] });
  const load = async (...paths: string[]) => (await loader.loadModels("doodads", paths.map((path) => ({ path, replaceable: {}, instances: [] })))).batches.map((b) => b.gpu);
  const open = async () => { for (const go of waiting.splice(0)) go(); for (let i = 0; i < 5; i++) await turn(); };
  return { c, loader, load, open, reads: () => reads, show: (...g: ModelGpu[]) => { shown = g; }, use: () => loader.view.stream.use };
}

test("a texture is loaded small, larger for a model near the camera, in every model that has it", async () => {
  const { loader, load, open, use } = setup();
  const [a, b] = await load("A.mdx", "B.mdx");
  await loader.settled();
  const small = a.textures[0];
  assert.ok(small);
  assert.equal(b.textures[0], small);
  assert.ok(use().bytes < 400_000, "256×256, not the file's 1024×1024");
  // One unit of the model shows the whole texture (tinyMdx): so many pixels, so many texels.
  loader.view.look(sizes([[a, 100]]), 1000);
  assert.equal(use().loading, 0, "100 pixels: the small one does");
  loader.view.look(sizes([[a, 1000]]), 1050);
  assert.equal(use().loading, 0, "not looked at again at once");
  loader.view.look(sizes([[a, 1000]]), 2000);
  assert.equal(use().loading, 1);
  await open();
  assert.notEqual(a.textures[0], small);
  assert.equal(b.textures[0], a.textures[0], "the other model draws with the new one too: the old handle is no more");
  assert.ok(use().bytes > SIDE * SIDE * 4);
});

test("reset while a larger version loads: a model still drawn gets it, one no longer drawn leaves nothing behind", async () => {
  const { c, loader, load, open, show, use } = setup();
  const [a] = await load("A.mdx");
  await loader.settled();
  show(a);
  loader.view.look(sizes([[a, 1000]]), 1000);
  const small = a.textures[0]!;
  loader.reset();
  await loader.release();
  assert.ok(c.live.texture.has(small), "still drawn");
  await open();
  assert.ok(a.textures[0] !== small && c.live.texture.has(a.textures[0]!), "a drawn model goes on following its size after the reset");
  // Again, and this time nothing draws it when the file comes.
  loader.view.stream.limit = 1;
  loader.view.look(sizes([]), 9000);
  assert.equal(a.textures[0], small, "given up");
  loader.view.stream.limit = Infinity;
  loader.view.look(sizes([[a, 1000]]), 10_000);
  assert.equal(use().loading, 1);
  show();
  await loader.release();
  assert.equal(a.disposed, true);
  assert.equal(c.live.texture.has(small), false);
  const made = c.creates.texture;
  await open();
  assert.deepEqual([c.creates.texture, use().textures, c.bad], [made, 0, []]);
});

test("a closed view reads no further texture and uploads none that comes late", async () => {
  const { c, loader, load, open, reads } = setup();
  const [a] = await load("A.mdx");
  await loader.settled();
  loader.view.look(sizes([[a, 1000]]), 1000);
  const before = reads(), made = c.creates.texture;
  loader.dispose();
  await open();
  const late = new ObjectLoader(c.gl, async (p) => { if (p !== "A.mdx") assert.fail(`${p} read`); return tinyMdx("shared.tga"); }, () => {});
  late.dispose();
  await late.loadModels("doodads", [{ path: "A.mdx", replaceable: {}, instances: [] }]);
  await late.settled();
  assert.deepEqual([reads(), c.creates.texture], [before, made]);
});

test("an effect's pictures follow the size of the model that runs it", async () => {
  const picture = "War3.w3mod:_HD.w3mod:Textures/FX/Made/Up.dds", c = countingGl();
  const files: Record<string, () => Uint8Array> = {
    "T.mdx": () => testMdx({ textures: ["Spark.tga"], emitters: [0], popcorn: ["Fire.pkfx"] }), "Fire.pkb": miniEffect, "Spark.tga": () => tga(), [picture]: () => tga(),
  };
  const loader = new ObjectLoader(c.gl, async (p) => { if (!files[p]) throw new Error(`not found: ${p}`); return files[p](); }, () => {});
  const { batches: [b] } = await loader.loadModels("doodads", [{ path: "T.mdx", replaceable: {}, instances: [] }]);
  await loader.settled();
  const shown = () => [b.gpu.textures[0], b.effects!.popcorn!.textures.get(picture)];
  const small = shown();
  assert.ok(small[0] && small[1]);
  await loader.view.sharp(sizes([[b.gpu, 0.1]], 4));
  assert.deepEqual(shown(), small, "a few pixels large");
  await loader.view.sharp(sizes([[b.gpu, 0.1]], 60));
  const large = shown();
  assert.ok(large.every((t, i) => t && t !== small[i] && c.live.texture.has(t as object)), "its emitter's and its effect's");
  assert.equal(b.effects!.textures[0], large[0]);
});

test("thousands of objects: only a few files are read ahead of the decoder at a time", async () => {
  const c = countingGl(), open = { models: 0, textures: 0 }, most = { models: 0, textures: 0 };
  const loader = new ObjectLoader(c.gl, async (p) => {
    const k = p.endsWith(".mdx") ? "models" : "textures";
    most[k] = Math.max(most[k], ++open[k]);
    await turn();
    open[k]--;
    return k === "models" ? tinyMdx(p.replace("mdx", "tga")) : tga(4);
  }, () => {});
  const { batches, failed } = await loader.loadModels("doodads", Array.from({ length: 200 }, (_, i) => ({ path: `${i}.mdx`, replaceable: {}, instances: [] })));
  await loader.settled();
  assert.deepEqual([batches.length, failed.length, batches.every((b) => b.gpu.textures[0])], [200, 0, true]);
  assert.deepEqual(most, { models: modelLane.most, textures: imageLane.most });
  assert.equal(loader.busy, false);
});

test("the pixels a model unit spans: by the nearest point of its sphere along the camera's view, and its scale", () => {
  const s = viewSizes([0, 0, 0], [0, 500, 0], 800), world = (k: number) => [k, 0, 0, 0, 0, k, 0, 0, 0, 0, k, 0, 0, 0, 0, 1];
  assert.equal(pixelsPerModelUnit({ world: world(1), sphere: [0, 1100, 0, 100] }, s), 0.8);
  assert.equal(pixelsPerModelUnit({ world: world(2), sphere: [0, 1100, 0, 100] }, s), 1.6);
  assert.equal(pixelsPerModelUnit({ world: world(1), sphere: [900, 1100, 0, 100] }, s), 0.8, "aside: as large as in the middle, a picture plane's distance counts");
  assert.equal(pixelsPerModelUnit({ world: world(1), sphere: [0, 1100, 0, 100] }, s, 200), 1, "a cliff the ground lifts may be that much nearer");
  assert.equal(pixelsPerModelUnit({ world: world(1) }, s), Infinity);
  assert.ok(Number.isFinite(pixelsPerModelUnit({ world: world(1), sphere: [0, 0, 0, 100] }, s)), "the camera in the sphere");
});

test("texels for a use, and the setting's limit", () => {
  const use = { spread: 1 / 256, cut: false, particles: false };
  assert.equal(texelsFor(use, 2, 0), 512);
  assert.equal(texelsFor(use, Infinity, 0), Infinity);
  assert.equal(texelsFor({ ...use, spread: Infinity }, Infinity, 5), 0, "on no surface");
  assert.equal(texelsFor({ ...use, spread: Infinity, particles: true }, 2, 10), 320);
  assert.deepEqual([undefined, "x", NaN, 1000, 1].map((v) => textureLimit(v) / 1024 / 1024), [TEXTURE_LIMIT_DEFAULT_MB, TEXTURE_LIMIT_DEFAULT_MB, TEXTURE_LIMIT_DEFAULT_MB, 1000, 128]);
});
