import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "../image/index.ts";
import { smallestMipColor } from "../image/mipcolor";
import { parseModel, readModel } from "../model/mdl";
import { runJob, type DecodeJob } from "./decodejob";
import { DecodePool, decodeImageAsync, mipColorAsync, modelLookAsync, parseModelAsync, type WorkerLike } from "./decodepool";

/** A 2×1 uncompressed 32-bit TGA. */
const tga = new Uint8Array([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1, 0, 32, 8, 10, 20, 255, 30, 40, 50, 60, 70, 80, 90]);

test("without workers the same code runs here, and errors keep their message", async () => {
  const pool = new DecodePool(null, 2);
  const got = await decodeImageAsync(tga, "a.tga", pool), want = decodeImage(tga, "a.tga");
  assert.deepEqual(Buffer.from(got.mip(0).rgba), Buffer.from(want.mip(0).rgba));
  await assert.rejects(decodeImageAsync(new Uint8Array(8), "x.blp", pool), (e: Error) => { try { decodeImage(new Uint8Array(8), "x.blp"); } catch (w) { return e.message === (w as Error).message; } return false; });
  await assert.rejects(parseModelAsync(new Uint8Array(8), pool), Error);
});

test("a worker that fails to start or crashes leaves the job to the main thread", async () => {
  const pool = new DecodePool(() => { throw new Error("no worker"); }, 2);
  assert.equal((await decodeImageAsync(tga, "a.tga", pool)).width, 2);
  const crashing = new DecodePool(() => {
    const w: WorkerLike = { onmessage: null, onerror: null, terminate() {}, postMessage() { setTimeout(() => w.onerror?.({}), 1); } };
    return w;
  }, 2);
  const [a, b] = await Promise.all([decodeImageAsync(tga, "a.tga", crashing), decodeImageAsync(tga, "b.tga", crashing)]);
  assert.deepEqual([a.width, b.width], [2, 2]);
});

/** A pool whose "worker" runs the job here but hands the result back through a structured clone, as a message does. */
const cloningPool = () => new DecodePool(() => {
  const w: WorkerLike = {
    onmessage: null, onerror: null, terminate() {},
    postMessage(m) { const { id, job } = structuredClone(m) as { id: number; job: DecodeJob }; const result = structuredClone(runJob(job)); setTimeout(() => w.onmessage?.({ data: { id, result } }), 0); },
  };
  return w;
}, 2);

const MDL = new TextEncoder().encode('Version { FormatVersion 800, }\nModel "x" { NumGeosets 0, BlendTime 150, }\nSequences 1 {\n\tAnim "Stand" {\n\t\tInterval { 0, 1000 },\n\t}\n}\n');

test("the moved callers give the same through a worker pool and the synchronous fallback", async () => {
  for (const pool of [new DecodePool(null, 1), cloningPool()]) {
    assert.deepEqual(await mipColorAsync(tga, "a.tga", pool), smallestMipColor(decodeImage(tga, "a.tga")));
    assert.deepEqual(await parseModelAsync(MDL, pool), parseModel(MDL));
    const want = await readModel(["a.mdx", "b.mdl"], async (p) => { if (p.endsWith(".mdl")) return MDL; throw new Error("missing"); });
    const got = await readModel(["a.mdx", "b.mdl"], async (p) => { if (p.endsWith(".mdl")) return MDL; throw new Error("missing"); }, (b) => parseModelAsync(b, pool));
    assert.deepEqual(got, want);
    await assert.rejects(mipColorAsync(new Uint8Array(8), "x.blp", pool), Error);
  }
});

test("a model's look: its textures, materials and geosets as the whole model has them, without the meshes", async () => {
  const material = (alpha: string) => `\tMaterial {\n\t\tLayer {\n\t\t\tFilterMode None,\n\t\t\tstatic TextureID 1,\n\t\t\t${alpha}\n\t\t}\n\t}\n`;
  const bytes = new TextEncoder().encode(`Version { FormatVersion 800, }\nModel "x" { NumGeosets 1, BlendTime 150, }\nTextures 2 {\n\tBitmap { Image "", ReplaceableId 1, }\n\tBitmap { Image "a.blp", }\n}\n`
    + `Materials 2 {\n${material("static Alpha 0,")}${material("Alpha 2 {\n\t\t\t\tLinear,\n\t\t\t\t0: 0,\n\t\t\t\t100: 1,\n\t\t\t}")}}\n`
    + "Geoset {\n\tVertices 3 { { 0, 0, 0 }, { 1, 0, 0 }, { 0, 1, 0 }, }\n\tNormals 3 { { 0, 0, 1 }, { 0, 0, 1 }, { 0, 0, 1 }, }\n\tTVertices 3 { { 0, 0 }, { 1, 0 }, { 0, 1 }, }\n\tVertexGroup { 0, 0, 0, }\n\tFaces 1 3 { Triangles { { 0, 1, 2 }, }, }\n\tGroups 1 1 { Matrices { 0 }, }\n\tMaterialID 1,\n}\n");
  const whole = parseModel(bytes);
  assert.deepEqual([whole.geosets.length, whole.materials.length, !!whole.materials[1].layers[0].alphaTrack], [1, 2, true], "control: the model has them");
  for (const pool of [new DecodePool(null, 1), cloningPool()]) {
    const look = await modelLookAsync(bytes, pool);
    assert.deepEqual(look.textures, [{ replaceableId: 1, path: "" }, { replaceableId: 0, path: "a.blp" }]);
    assert.deepEqual(look.geosets, [{ materialId: 1, lod: whole.geosets[0].lod }]);
    assert.deepEqual(look.materials.map((m) => m.layers), [[{ textureIds: [1], alpha: 0 }], [{ textureIds: [1], alpha: whole.materials[1].layers[0].alpha, alphaTrack: true }]]);
    await assert.rejects(modelLookAsync(new Uint8Array(8), pool), Error);
  }
});

test("a model asked for at full detail comes without the lower levels' meshes, its geosets numbered as before", async () => {
  const geoset = (lod: number) => `Geoset {\n\tVertices 3 { { 0, 0, 0 }, { 1, 0, 0 }, { 0, 1, 0 }, }\n\tNormals 3 { { 0, 0, 1 }, { 0, 0, 1 }, { 0, 0, 1 }, }\n\tTVertices 3 { { 0, 0 }, { 1, 0 }, { 0, 1 }, }\n\tTVertices 3 { { 0, 0 }, { 1, 0 }, { 0, 1 }, }\n\tSkinWeights 3 { ${"{ 0, 0, 0, 0, 255, 0, 0, 0 }, ".repeat(3)}}\n\tFaces 1 3 { Triangles { { 0, 1, 2 }, }, }\n\tGroups 1 1 { Matrices { 0 }, }\n\tMaterialID 0,\n\tLevelOfDetail ${lod},\n\tName "L${lod}",\n}\n`;
  const bytes = new TextEncoder().encode(`Version { FormatVersion 1000, }\nModel "x" { NumGeosets 3, BlendTime 150, }\n${geoset(0)}${geoset(1)}${geoset(0)}`);
  const whole = parseModel(bytes);
  assert.deepEqual(whole.geosets.map((g) => [g.lod, g.positions.length]), [[0, 9], [1, 9], [0, 9]], "control: the file has the lower level");
  for (const pool of [new DecodePool(null, 1), cloningPool()]) {
    const got = await parseModelAsync(bytes, pool, undefined, true);
    assert.deepEqual([got.geosets[0], got.geosets[2]], [whole.geosets[0], whole.geosets[2]]);
    const { lod, lodName, materialId, positions, normals, uvs, uvs2, faces, vertexGroups, groups, skin } = got.geosets[1];
    assert.deepEqual([lod, lodName, materialId], [1, "L1", 0]);
    assert.deepEqual([positions, normals, uvs, uvs2, faces, vertexGroups, groups, skin].map((a) => a?.length ?? 0), [0, 0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual(await parseModelAsync(bytes, pool), whole, "not asked for: everything");
  }
});

test("control: the clone-through pool really goes through the queue (a job that fails comes back as an error)", async () => {
  await assert.rejects(parseModelAsync(new Uint8Array(8), cloningPool()), Error);
});
