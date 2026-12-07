import assert from "node:assert/strict";
import { test } from "node:test";
import { countingGl, tinyMdx, tinyTga } from "../testhelpers/countinggl";
import { decodeImage } from "../image/index.ts";
import { parseModel } from "./mdl";
import { ModelGpu, ModelRenderer, vertexBones } from "./renderer";

const still = { frame: 0, seqStart: 0, seqEnd: 1000, time: 0 };
const instance = { buffer: {} as WebGLBuffer, runs: [{ team: 0, first: 0, count: 1 }] };

/** A context with the per-context shared objects already made (they outlive any model), and what is live then. */
function warm() {
  const c = countingGl();
  new ModelGpu(c.gl, parseModel(tinyMdx("a.tga"))).dispose();
  return Object.assign(c, { before: c.snapshot() });
}

test("ModelGpu.dispose deletes exactly what the model made: vertex arrays and buffers", () => {
  const c = warm();
  const gpu = new ModelGpu(c.gl, parseModel(tinyMdx("a.tga", 3)));
  gpu.pose(still);
  // Per geoset: its vertex array, six attribute buffers (a geoset without a second UV set shares one) and the indices
  // (the bones are in the context's shared texture: bonestore.test.ts).
  assert.equal(c.since(c.before).length > 3 * 3, true, "something was made");
  gpu.dispose();
  assert.deepEqual(c.since(c.before), [], "everything made is deleted");
  assert.deepEqual(c.bad, [], "nothing deleted twice or not made here");
});

test("dispose twice deletes nothing the second time; a disposed model poses and draws nothing", () => {
  const c = warm();
  const gpu = new ModelGpu(c.gl, parseModel(tinyMdx("a.tga")));
  gpu.dispose();
  const deletes = { ...c.deletes }, poses = gpu.fullPoses;
  gpu.dispose();
  assert.deepEqual(c.deletes, deletes);
  gpu.pose(still);
  gpu.drawInstances(new Float32Array(16), instance, {});
  gpu.draw(new Float32Array(16), new Float32Array(16));
  assert.equal(gpu.fullPoses, poses, "no pose on deleted textures");
  assert.equal(gpu.disposed, true);
  assert.deepEqual(c.bad, []);
});

test("the wireframe's vertex array and indices are deleted only when a wireframe was drawn", () => {
  const c = warm();
  const plain = new ModelGpu(c.gl, parseModel(tinyMdx("a.tga", 2)));
  const arrays = c.creates.vertexArray;
  plain.pose(still);
  plain.drawInstances(new Float32Array(16), instance, {});
  assert.equal(c.creates.vertexArray, arrays, "no wire array made without a wireframe draw");
  const before = c.deletes.vertexArray;
  plain.dispose();
  assert.equal(c.deletes.vertexArray - before, 2, "one array per geoset, no wire array to delete");

  const wired = new ModelGpu(c.gl, parseModel(tinyMdx("a.tga", 2)));
  wired.pose(still);
  const made = c.creates.vertexArray;
  wired.drawInstances(new Float32Array(16), instance, { wireframe: true });
  assert.equal(c.creates.vertexArray - made, 2, "a wire array per geoset");
  wired.dispose();
  assert.deepEqual(c.since(c.before), []);
  assert.deepEqual(c.bad, []);
});

test("a lower detail level goes to the GPU when it is first shown, not before, and is deleted with the rest", () => {
  const c = warm(), model = parseModel(tinyMdx("a.tga", 2));
  model.geosets[1].lod = 1;
  const gpu = new ModelGpu(c.gl, model);
  gpu.pose(still);
  gpu.drawInstances(new Float32Array(16), instance, {});
  const one = c.since(c.before).length;
  assert.equal(c.live.vertexArray.size, 1, "the full detail only");
  gpu.hidden.delete(1);
  gpu.pose(still);
  gpu.drawInstances(new Float32Array(16), instance, {});
  assert.equal(c.since(c.before).length, one * 2, "shown: as much again");
  gpu.drawInstances(new Float32Array(16), instance, {});
  assert.equal(c.since(c.before).length, one * 2, "once");
  gpu.dispose();
  assert.deepEqual([c.since(c.before), c.bad], [[], []]);
  const never = new ModelGpu(c.gl, model);
  never.dispose();
  assert.deepEqual([c.since(c.before), c.bad], [[], []], "never shown: nothing to delete");
});

test("a vertex's bones and weights go up packed, as the same values; those that don't fit stay floats", () => {
  const model = parseModel(tinyMdx("a.tga")), g = model.geosets[0], plain = () => vertexBones(g), packed = () => vertexBones(g, true);
  // Classic: a vertex group's bones, weighed alike (a third isn't a byte's fraction).
  g.groups = [[4, 300, 7]];
  assert.deepEqual([packed().bones.constructor, packed().weights.constructor], [Uint16Array, Float32Array]);
  assert.deepEqual([...packed().bones], [...plain().bones]);
  assert.deepEqual([...packed().weights], [...plain().weights]);
  // HD: four groups and four weights a vertex.
  g.groups = [[4], [300]];
  g.skin = Uint8Array.from([0, 1, 0, 0, 200, 55, 0, 0, 1, 0, 0, 0, 255, 0, 0, 0, 1, 1, 0, 9, 0, 0, 0, 0]);
  assert.deepEqual([packed().bones.constructor, packed().weights.constructor], [Uint16Array, Uint8Array]);
  assert.deepEqual([...packed().bones], [4, 300, 4, 4, 300, 4, 4, 4, 300, 300, 4, 0]);
  assert.deepEqual([...packed().bones], [...plain().bones]);
  assert.deepEqual([...packed().weights].map((w) => Math.fround(w / 255)), [...plain().weights]);
  // Group numbers past a byte, weights within one; then a weight and an id no packed form holds.
  g.skin = Uint16Array.from(g.skin);
  g.skin[3] = 400;
  assert.equal(packed().weights.constructor, Uint8Array);
  g.skin[4] = 256;
  g.groups[1] = [0xffffffff];
  assert.deepEqual(packed(), plain());
  assert.equal(plain().bones.constructor, Float32Array);
});

test("releaseUploaded lets the normals go; the model is drawn, wireframe too, with the buffers it has", () => {
  const c = warm(), model = parseModel(tinyMdx("a.tga")), gpu = new ModelGpu(c.gl, model), buffers = c.creates.buffer;
  assert.equal(model.geosets[0].normals.length, 9, "control: they were there");
  gpu.releaseUploaded();
  const g = model.geosets[0];
  assert.deepEqual([g.normals.length, g.positions.length, g.uvs.length, g.faces.length], [0, 9, 6, 3]);
  gpu.pose(still);
  gpu.drawInstances(new Float32Array(16), instance, { wireframe: true });
  assert.equal(c.creates.buffer - buffers, 1, "the wireframe's indices, no vertices again");
  gpu.dispose();
  assert.deepEqual([c.since(c.before), c.bad], [[], []]);
});

test("a lost context: dispose deletes nothing and doesn't throw", () => {
  const c = warm();
  const gpu = new ModelGpu(c.gl, parseModel(tinyMdx("a.tga")));
  c.lost = true;
  const deletes = { ...c.deletes };
  gpu.dispose();
  assert.deepEqual(c.deletes, deletes);
  assert.equal(gpu.disposed, true);
});

/** A renderer on a fake canvas that hands out the counting context. */
function renderer(c: ReturnType<typeof countingGl>, texture = "a.tga") {
  const canvas = { getContext: () => c.gl, clientWidth: 10, clientHeight: 10 } as unknown as HTMLCanvasElement;
  return new ModelRenderer(canvas, parseModel(tinyMdx(texture)));
}

test("ModelRenderer.free deletes what the renderer made, its textures included, and leaves the context's shared objects", () => {
  const c = warm();
  const r = renderer(c);
  r.setTexture(0, decodeImage(tinyTga(), "a.tga"));
  r.setTexture(0, decodeImage(tinyTga(), "a.tga"));
  assert.equal(c.since(c.before).filter((o) => (o as { kind: string }).kind === "texture").length, 1, "the replaced texture was deleted at once, the new one is live (the bones are in the context's shared texture)");
  r.free();
  assert.deepEqual(c.since(c.before), [], "everything the renderer made is gone");
  const deletes = { ...c.deletes };
  r.free();
  assert.deepEqual(c.deletes, deletes, "twice is nothing");
  r.setTexture(0, decodeImage(tinyTga(), "a.tga"));
  assert.deepEqual(c.since(c.before), [], "a texture that arrives after the free is not made");
  assert.deepEqual(c.bad, []);
  // The next model on the same context still works: the shared program and textures were not deleted.
  const next = renderer(c);
  next.free();
  assert.deepEqual(c.since(c.before), []);
  assert.deepEqual(c.bad, []);
});

test("a context lost: ModelRenderer.free deletes nothing", () => {
  const c = warm();
  const r = renderer(c);
  c.lost = true;
  const deletes = { ...c.deletes };
  r.free();
  assert.deepEqual(c.deletes, deletes);
});

test("a texture that arrives on a lost context: ModelRenderer takes none and throws nothing, and a renderer on the context given back takes it", () => {
  const c = warm(), img = decodeImage(tinyTga(), "a.tga");
  const set = (r: ModelRenderer) => {
    r.setTexture(0, img);
    r.setEffectModel(parseModel(tinyMdx("a.tga")));
    r.setEffectTexture(0, img);
    r.setPopcorn([]);
    r.setPopcornTexture("p", img);
  };
  // The particles' own textures are made with the first effect model: before the loss.
  const r = renderer(c);
  r.setEffectModel(parseModel(tinyMdx("a.tga")));
  const made = c.creates.texture, deleted = c.deletes.texture;
  c.lost = true;
  set(r);
  assert.deepEqual([c.creates.texture, c.deletes.texture], [made, deleted]);
  c.lost = false;
  const next = renderer(c);
  next.setEffectModel(parseModel(tinyMdx("a.tga")));
  const before = c.creates.texture;
  set(next);
  assert.equal(c.creates.texture - before, 3, "model, effect and PopcornFX picture");
  assert.deepEqual(c.bad, []);
});

test("ModelRenderer deletes replaced effect textures and skips loads after dispose()", () => {
  const c = warm();
  const r = renderer(c);
  const fx = parseModel(tinyMdx("a.tga"));
  r.setEffectModel(fx);
  const before = c.live.texture.size;
  r.setEffectTexture(0, decodeImage(tinyTga(), "a.tga"));
  r.setEffectTexture(0, decodeImage(tinyTga(), "a.tga"));
  assert.equal(c.live.texture.size - before, 1, "only the latest effect texture lives");
  r.setEffectModel(fx);
  assert.equal(c.live.texture.size - before, 0, "replacing the effect model deletes old effect textures");
  r.setEffectTexture(0, decodeImage(tinyTga(), "a.tga"));
  const beforeDispose = c.creates.texture;
  r.dispose();
  r.setTexture(0, decodeImage(tinyTga(), "a.tga"));
  r.setEffectTexture(0, decodeImage(tinyTga(), "a.tga"));
  assert.equal(c.creates.texture, beforeDispose, "no textures created after dispose()");
  assert.deepEqual(c.bad, []);
});
