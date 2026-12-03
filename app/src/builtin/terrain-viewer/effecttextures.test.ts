import assert from "node:assert/strict";
import { test } from "node:test";
import { ObjectLoader } from "./objects";
import { parseMdx } from "../../lib/model/mdx";
import { testMdx } from "../../lib/model/testmdx";
import { miniEffect } from "../../lib/model/popcorn/testasm";

// The particle textures of a model with PopcornFX effects and emitters of its own (in a file apart from objects.test.ts,
// so that scripts/fails-without.mjs builds it against the loader as it was).

/** A WebGL context that accepts every call (nothing is drawn): enough to make models and textures. */
function fakeGl(): WebGL2RenderingContext {
  return new Proxy({ getError: () => 0, getAttribLocation: () => 0, getExtension: () => null, getParameter: () => 16384 } as Record<string, unknown>, {
    get: (t, k) => (k in t ? t[k as string] : typeof k === "string" && /^[A-Z_0-9]+$/.test(k) ? 1 : () => ({})),
  }) as unknown as WebGL2RenderingContext;
}

/** An uncompressed 24-bit TGA of 2 × 2 white pixels. */
/** miniEffect's picture (MINI.texture) by the path the effect reads it from. */
const PICTURE = "War3.w3mod:_HD.w3mod:Textures/FX/Made/Up.dds";
const tga = () => { const b = new Uint8Array(18 + 12).fill(255); b.set([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, 0, 24, 0]); return b; };

test("the test model has PopcornFX effects and emitters of its own, with their texture", () => {
  const m = parseMdx(testMdx({ textures: ["Textures\\Spark.tga"], emitters: [0], popcorn: ["Doodads\\Torch\\Fire.pkfx"] }));
  assert.deepEqual(m.warnings, []);
  assert.deepEqual([m.textures.map((t) => t.path), m.particleEmitters2.map((e) => [e.textureId, ...e.segmentAlpha]), m.popcorn?.map((p) => [p.path, p.guide])],
    [["Textures\\Spark.tga"], [[0, 255, 255, 255]], [["Doodads\\Torch\\Fire.pkfx", "Always=on"]]]);
});

test("a model with PopcornFX effects and emitters of its own: the emitters draw its textures once they have loaded", async () => {
  const model = "Doodads\\Torch\\Torch.mdx";
  let release!: () => void;
  const late = new Promise<void>((done) => { release = done; });
  const files: Record<string, () => Promise<Uint8Array>> = {
    [model]: async () => testMdx({ textures: ["Textures\\Spark.tga"], emitters: [0], popcorn: ["Doodads\\Torch\\Fire.pkfx"] }),
    "Doodads/Torch/Fire.pkb": async () => miniEffect(),
    // The emitters' texture arrives after the model and its effects are there.
    "Textures/Spark.tga": async () => { await late; return tga(); },
  };
  const loader = new ObjectLoader(fakeGl(), (path) => files[path]?.() ?? Promise.reject(new Error(`not found: ${path}`)), () => {});
  const { batches, failed } = await loader.loadModels("doodads", [{ path: model, replaceable: {}, instances: [] }]);
  assert.deepEqual(failed, []);
  const fx = batches[0].effects;
  assert.ok(fx?.popcorn, "the model's PopcornFX effect is read");
  assert.equal(fx.model.particleEmitters2.length, 1, "with its own emitter");
  assert.equal(fx.textures[0], null, "the emitter's texture isn't there yet");
  release();
  await loader.settled();
  assert.ok(batches[0].gpu.textures[0], "the model's texture loaded");
  assert.equal(fx.textures[0], batches[0].gpu.textures[0], "the emitter draws the model's texture once it is loaded");
});

test("a shown model's PopcornFX pictures are kept when the loader forgets what it loaded; once it isn't shown they go", async () => {
  const model = "Doodads\\Torch\\Torch.mdx";
  const deleted: unknown[] = [];
  const gl = fakeGl();
  const files: Record<string, () => Promise<Uint8Array>> = {
    [model]: async () => testMdx({ textures: ["Textures\\Spark.tga"], emitters: [0], popcorn: ["Doodads\\Torch\\Fire.pkfx"] }),
    "Doodads/Torch/Fire.pkb": async () => miniEffect(),
    "Textures/Spark.tga": async () => tga(),
    // The effect's picture as the game stores it (a .dds in the HD art).
    [PICTURE]: async () => tga(),
  };
  const loader = new ObjectLoader(new Proxy(gl, { get: (t, k) => (k === "deleteTexture" ? (x: unknown) => deleted.push(x) : (t as unknown as Record<string | symbol, unknown>)[k]) }),
    (path) => files[path]?.() ?? Promise.reject(new Error(`not found: ${path}`)), () => {});
  const { batches } = await loader.loadModels("doodads", [{ path: model, replaceable: {}, instances: [] }]);
  await loader.settled();
  const fx = batches[0].effects!, picture = fx.popcorn!.textures.get(PICTURE);
  assert.ok(picture, "the effect's picture loaded");
  let shown = true;
  loader.live = () => ({ gpus: shown ? [batches[0].gpu] : [], effects: shown ? [fx] : [] });
  loader.reset();
  await loader.release();
  assert.equal(deleted.includes(picture), false, "a shown effect's picture stays");
  shown = false;
  await loader.release();
  assert.ok(deleted.includes(picture), "deleted once nothing shows it");
});
