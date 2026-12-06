import assert from "node:assert/strict";
import { test } from "node:test";
import { createTexture } from "./gltexture";
import type { Track } from "./mdx";
import { BoneStore, flushBones, ModelGpu, poseNodes, textureMatrix, type Clock } from "./renderer";

/** A WebGL2 context that does nothing and keeps the calls made to it, with their arguments; it knows S3TC (so a BC3
 *  texture is made as one, and its opacity known: gltexture isOpaqueTexture). */
function countingGl() {
  const calls: { name: string; args: unknown[] }[] = [];
  const s3tc = { COMPRESSED_RGBA_S3TC_DXT5_EXT: 1, COMPRESSED_RGBA_S3TC_DXT1_EXT: 2, COMPRESSED_RGBA_S3TC_DXT3_EXT: 3 };
  const base: Record<string, unknown> = { getError: () => 0, getAttribLocation: () => 0, getExtension: (n: string) => (n === "WEBGL_compressed_texture_s3tc" ? s3tc : null), NO_ERROR: 0, isContextLost: () => false };
  const gl = new Proxy(base, {
    get: (t, k) => {
      if (k in t) return t[k as string];
      if (typeof k === "string" && /^[A-Z_0-9]+$/.test(k)) return k;
      return (...args: unknown[]) => { calls.push({ name: String(k), args }); return {}; };
    },
  }) as unknown as WebGL2RenderingContext;
  const count = (n: string) => calls.filter((c) => c.name === n).length;
  return { gl, calls, uploads: () => count("texSubImage2D"), draws: () => calls.filter((c) => c.name === "drawElementsInstanced").map((c) => c.args[4]) };
}

const track = (times: number[], values: number[], size: number): Track =>
  ({ interp: 1, globalSeq: -1, times: new Uint32Array(times), values: new Float32Array(values), size }) as unknown as Track;

type Layer = { filterMode: number; textureId?: number; alpha?: Track; textureAnimId?: number };

/** A model with one bone (moving along x when `moves`), geosets of one triangle each, each with its material of the
 *  given layers; textures by id. */
function model(opts: { moves?: boolean; materials: Layer[][]; geosetAlpha?: Track; textureAnims?: unknown[] }) {
  const textures = Array.from({ length: 4 }, (_, i) => ({ replaceableId: 0, path: `t${i}.blp`, flags: 0 }));
  return {
    nodes: [{ parentId: -1, translation: opts.moves === false ? undefined : track([0, 1000], [0, 0, 0, 100, 0, 0], 3) }], pivots: new Float32Array(3),
    textures,
    materials: opts.materials.map((layers) => ({ priorityPlane: 0, flags: 0, layers: layers.map((l) => ({ filterMode: l.filterMode, shadingFlags: 0, textureIds: [l.textureId ?? 0], textureAnimId: l.textureAnimId ?? -1, coordId: 0, alpha: 1, alphaTrack: l.alpha })) })),
    geosets: opts.materials.map((_, i) => ({ positions: new Float32Array(9), normals: new Float32Array(9), uvs: new Float32Array(6), faces: new Uint16Array([0, 1, 2]), vertexGroups: new Uint8Array(3), groups: [[0]], materialId: i, lod: 0 })),
    geosetAnims: opts.geosetAlpha ? [{ geosetId: 0, alpha: 1, color: [1, 1, 1], alphaTrack: opts.geosetAlpha }] : [],
    globalSequences: [], textureAnims: opts.textureAnims ?? [], sequences: [{ name: "Stand", start: 0, end: 1000 }],
  } as unknown as ConstructorParameters<typeof ModelGpu>[1];
}

const at = (frame: number): Clock => ({ frame, seqStart: 0, seqEnd: 1000, time: frame });
const viewProj = new Float32Array(16);
const one = { buffer: {} as WebGLBuffer, runs: [{ team: 0, first: 0, count: 1 }] };

// ------------------------------------------------------------------ the store

test("the bone store hands out ranges that don't overlap, takes them back joined, and reuses them", () => {
  const { gl } = countingGl();
  const s = new BoneStore(gl, 1);
  const a = s.alloc(100), b = s.alloc(200), c = s.alloc(300);
  assert.deepEqual([a, b, c], [0, 100, 300]);
  s.release(b, 200);
  assert.equal(s.alloc(250), 600, "the gap of 200 is too short");
  assert.equal(s.alloc(150), 100, "a shorter one fits the gap");
  s.release(100, 150);
  s.release(a, 100);
  assert.equal(s.alloc(300), 0, "the freed ranges are joined into one of 300");
});

test("a range comes zeroed; the texture grows when full, keeping what was written", () => {
  const { gl, calls } = countingGl();
  const s = new BoneStore(gl, 1);
  const a = s.alloc(1000);
  s.data.fill(7, a * 4, (a + 1000) * 4);
  s.release(a, 1000);
  const again = s.alloc(10);
  assert.deepEqual([...s.data.subarray(again * 4, again * 4 + 40)], new Array(40).fill(0), "zeroed: a model not posed yet draws as nothing");
  s.data.fill(5, again * 4, again * 4 + 40);
  const made = calls.filter((c) => c.name === "texImage2D").length;
  const big = s.alloc(3000);
  assert.equal(calls.filter((c) => c.name === "texImage2D").length, made + 1, "made again, bigger");
  assert.ok(s.rows * 1024 >= 3010, `room for both: ${s.rows} rows`);
  assert.equal(big, 10, "the gap at the end grew into the new rows");
  assert.equal(s.data[again * 4], 5, "what was there is kept");
  assert.equal((calls.filter((c) => c.name === "texImage2D").at(-1)!.args[8] as Float32Array)[again * 4], 5, "and uploaded with the new texture");
});

test("flush uploads the written texels' rows in one call, and nothing when nothing was written", () => {
  const { gl, calls, uploads } = countingGl();
  const s = new BoneStore(gl, 8);
  s.flush();
  assert.equal(uploads(), 0, "nothing written");
  s.written(1500, 4);
  s.written(5000, 8);
  s.flush();
  const up = calls.filter((c) => c.name === "texSubImage2D");
  assert.equal(up.length, 1);
  assert.deepEqual([up[0].args[3], up[0].args[5]], [1, 4], "rows 1 to 4");
  s.flush();
  assert.equal(uploads(), 1, "written once, uploaded once");
});

test("flush leaves out long stretches of rows nobody wrote", () => {
  const { gl, calls } = countingGl();
  const s = new BoneStore(gl, 64);
  const uploaded = () => { calls.length = 0; s.flush(); return calls.filter((c) => c.name === "texSubImage2D").map((c) => [c.args[3], c.args[5], (c.args[8] as Float32Array).byteOffset / 16384, (c.args[8] as Float32Array).length / 4096]); };
  // A range over two rows, one 8 rows on (joined), one 9 rows further (apart), one in the last row.
  s.written(2 * 1024 + 1000, 100);
  s.written(12 * 1024, 4);
  s.written(22 * 1024, 4);
  s.written(63 * 1024 + 1020, 4);
  assert.deepEqual(uploaded(), [[2, 11, 2, 11], [22, 1, 22, 1], [63, 1, 63, 1]], "first row, rows, and the same of the data");
  assert.deepEqual(uploaded(), [], "each once");
  s.written(22 * 1024, 4);
  assert.deepEqual(uploaded(), [[22, 1, 22, 1]], "what went up before isn't sent again");
});

// ------------------------------------------------------------------ uploads per frame

test("a frame's poses of many models are one upload, each model's bones in its own range", () => {
  const { gl, calls, uploads } = countingGl();
  const m = model({ materials: [[{ filterMode: 0 }]] });
  const gpus = Array.from({ length: 5 }, () => new ModelGpu(gl, m));
  flushBones(gl);
  const before = uploads();
  gpus.forEach((g, i) => g.pose(at(100 * i)));
  for (const g of gpus) g.drawInstances(viewProj, one, { pass: "all" });
  assert.equal(uploads() - before, 1, "five poses, one upload at the first draw");
  const bases = gpus.map((g) => g.boneRange.base);
  assert.equal(new Set(bases).size, 5, "five ranges");
  const up = calls.filter((c) => c.name === "texSubImage2D").at(-1)!, row = up.args[3] as number, data = up.args[8] as Float32Array;
  gpus.forEach((g, i) => {
    const o = (g.boneRange.base - row * 1024) * 4;
    assert.deepEqual([...data.subarray(o, o + 16)], [...poseNodes(m, at(100 * i))[0]], `model ${i}'s pose in its range`);
  });
  // Control: the next frame's poses are uploaded again.
  gpus.forEach((g, i) => g.pose(at(100 * i + 1)));
  flushBones(gl);
  assert.equal(uploads() - before, 2);
});

test("no upload for a model whose pose didn't change: the same moment again, or a still sequence", () => {
  const { gl, uploads } = countingGl();
  const gpu = new ModelGpu(gl, model({ materials: [[{ filterMode: 0 }]] }));
  gpu.pose(at(300));
  flushBones(gl);
  const before = uploads(), poses = gpu.fullPoses;
  gpu.pose(at(300));
  flushBones(gl);
  assert.equal(uploads(), before, "the same moment: nothing to upload");
  assert.equal(gpu.fullPoses, poses, "nor posed again");
  // Controls: another moment, and the same moment with a geoset hidden, pose and upload.
  gpu.pose(at(301));
  flushBones(gl);
  assert.equal(uploads(), before + 1, "another moment is uploaded");
  gpu.hidden.add(0);
  gpu.pose(at(301));
  flushBones(gl);
  assert.equal(uploads(), before + 2, "a geoset hidden poses again");
  // A model in which nothing moves: posed once.
  const still = new ModelGpu(gl, model({ moves: false, materials: [[{ filterMode: 0 }]] }));
  still.pose(at(0));
  flushBones(gl);
  const s0 = uploads();
  still.pose(at(500));
  flushBones(gl);
  assert.equal(uploads(), s0, "a still sequence at another moment: nothing");
});

test("the same moment again keeps the clock the caller gave, even one changed in place", () => {
  const { gl } = countingGl();
  const gpu = new ModelGpu(gl, model({ materials: [[{ filterMode: 0 }]] }));
  const clock = at(100);
  gpu.pose(clock);
  clock.frame = 200;
  gpu.pose(clock);
  assert.equal(gpu.fullPoses, 2, "a clock object moved on in place is a new moment");
});

test("posePhases uploads only the phases whose moment changed; none when none did", () => {
  const { gl, calls, uploads } = countingGl();
  const gpu = new ModelGpu(gl, model({ materials: [[{ filterMode: 0 }]] }));
  gpu.posePhases([at(0), at(250), at(500)]);
  flushBones(gl);
  const before = uploads();
  gpu.posePhases([at(0), at(250), at(500)]);
  flushBones(gl);
  assert.equal(uploads(), before, "the same moments: nothing");
  // Control: one phase moved on: only its texels (one row here) go up.
  gpu.posePhases([at(0), at(250), at(510)]);
  flushBones(gl);
  assert.equal(uploads(), before + 1);
  const up = calls.filter((c) => c.name === "texSubImage2D").at(-1)!;
  const { base, stride } = gpu.boneRange;
  assert.equal(up.args[3], Math.floor((base + 2 * stride) / 1024), "from the moved phase's row");
});

test("dispose gives the model's range back: the next model takes it", () => {
  const { gl } = countingGl();
  const m = model({ materials: [[{ filterMode: 0 }]] });
  const a = new ModelGpu(gl, m);
  a.posePhases([at(0), at(100), at(200)]);
  const { base, stride, room } = a.boneRange;
  assert.equal(room, 3);
  a.dispose();
  // The next model's three phases fit where the first's were.
  const b = new ModelGpu(gl, m);
  b.posePhases([at(0), at(100), at(200)]);
  assert.equal(b.boneRange.base, base, "the range given back");
  // Control: a model made while the second is alive gets a range apart from it.
  const c = new ModelGpu(gl, m);
  const cb = c.boneRange.base;
  assert.ok(cb + stride <= b.boneRange.base || cb >= b.boneRange.base + 3 * stride, "no overlap");
});

// ------------------------------------------------------------------ the layers' list

test("the layers' list is kept from pose to pose while what is drawn stays the same (the control for the triggers)", () => {
  const { gl } = countingGl();
  const gpu = new ModelGpu(gl, model({ materials: [[{ filterMode: 0 }, { filterMode: 2, textureId: 1 }]] }));
  gpu.pose(at(0));
  const list = gpu.drawList;
  for (const f of [100, 200, 300]) gpu.pose(at(f));
  assert.equal(gpu.fullPoses, 4, "posed every time (the bone moves)");
  assert.equal(gpu.layerLists, 1, "the list made once");
  assert.equal(gpu.drawList, list, "and not sorted again");
});

test("hiding or showing a geoset makes the layers' list again", () => {
  const { gl, draws } = countingGl();
  const gpu = new ModelGpu(gl, model({ materials: [[{ filterMode: 0 }], [{ filterMode: 0, textureId: 1 }]] }));
  gpu.pose(at(0));
  assert.equal(gpu.drawList.length, 2);
  gpu.hidden.add(1);
  gpu.pose(at(0));
  assert.equal(gpu.layerLists, 2);
  assert.deepEqual(gpu.drawList.map((d) => d.texIndex), [0], "the hidden geoset's layer is gone");
  gpu.drawInstances(viewProj, one, { pass: "all" });
  assert.deepEqual(draws(), [1]);
  gpu.hidden.add(1);
  gpu.pose(at(5));
  assert.equal(gpu.layerLists, 2, "hiding it again changes nothing");
  gpu.hidden.delete(1);
  gpu.pose(at(5));
  assert.equal(gpu.layerLists, 3);
  assert.deepEqual(gpu.drawList.map((d) => d.texIndex), [0, 1], "shown again");
});

/** A BC3 texture with every texel opaque (gltexture knows it is). */
function opaqueTexture(gl: WebGL2RenderingContext) {
  // Alpha end points 255 and 255, every texel's index 0 (the first), then the colour bytes.
  const block = [255, 255, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  return createTexture(gl, { format: "t", width: 4, height: 4, hasAlpha: true, mipCount: 1, blocks: { format: "bc3" as const, levels: [{ width: 4, height: 4, data: new Uint8Array(block) }] }, mip() { throw new Error("no decode"); } }, { repeat: [false, false] });
}

test("a blend layer whose fade makes it opaque or blended again is put in order again; one whose class stays isn't", () => {
  const { gl } = countingGl();
  // Layer 0 blends with an opaque texture, fading out from 1 to 0 over 0-1000 (opaque only at full opacity); layer 1 is
  // opaque, drawn after it in the file.
  const fade = track([0, 1000], [1, 0], 1);
  const gpu = new ModelGpu(gl, model({ materials: [[{ filterMode: 2, textureId: 0, alpha: fade }, { filterMode: 0, textureId: 1 }]] }));
  gpu.textures[0] = opaqueTexture(gl);
  gpu.pose(at(0));
  assert.deepEqual(gpu.drawList.map((d) => `${d.texIndex}:${d.mode}`), ["0:0", "1:0"], "at full opacity the blend layer is opaque, in the file's order");
  const sorts = gpu.layerSorts;
  gpu.pose(at(500));
  assert.deepEqual(gpu.drawList.map((d) => `${d.texIndex}:${d.mode}`), ["1:0", "0:2"], "half faded: blended, after the opaque one");
  assert.equal(gpu.layerSorts, sorts + 1, "sorted again");
  gpu.pose(at(600));
  gpu.pose(at(700));
  assert.equal(gpu.drawList.length, 2);
  assert.equal(gpu.layerSorts, sorts + 1, "still blended: not sorted again (control)");
  assert.equal(gpu.layerLists, 1, "the list itself was made once");
  gpu.pose(at(0));
  assert.deepEqual(gpu.drawList.map((d) => `${d.texIndex}:${d.mode}`), ["0:0", "1:0"], "back at full opacity");
});

test("a texture that lands, and one that goes, put the blend layers in order again (opaqueblend.test.ts has the classes)", () => {
  const { gl } = countingGl();
  const gpu = new ModelGpu(gl, model({ materials: [[{ filterMode: 2, textureId: 0 }, { filterMode: 0, textureId: 1 }]] }));
  gpu.pose(at(0));
  assert.deepEqual(gpu.drawList.map((d) => d.texIndex), [1, 0], "no texture yet: blended, after the opaque layer");
  const sorts = gpu.layerSorts;
  assert.deepEqual(gpu.drawList.map((d) => d.texIndex), [1, 0]);
  assert.equal(gpu.layerSorts, sorts, "asked again with nothing changed: not sorted (control)");
  gpu.textures[0] = opaqueTexture(gl);
  assert.deepEqual(gpu.drawList.map((d) => d.texIndex), [0, 1], "an opaque texture landed: opaque, in the file's order");
  assert.equal(gpu.layerSorts, sorts + 1);
  gpu.textures[0] = null;
  assert.deepEqual(gpu.drawList.map((d) => d.texIndex), [1, 0]);
  assert.equal(gpu.layerSorts, sorts + 2);
});

test("a geoset its animation fades out draws nothing; the list stays", () => {
  const { gl, draws } = countingGl();
  // Geoset 0's alpha: 1 until 500, then 0.
  const gpu = new ModelGpu(gl, model({ materials: [[{ filterMode: 0 }], [{ filterMode: 0, textureId: 1 }]], geosetAlpha: { ...track([0, 500], [1, 0], 1), interp: 0 } as Track }));
  gpu.pose(at(100));
  gpu.drawInstances(viewProj, one, { pass: "all" });
  assert.equal(draws().length, 2, "both geosets drawn (control)");
  gpu.pose(at(600));
  const before = draws().length;
  gpu.drawInstances(viewProj, one, { pass: "all" });
  assert.equal(draws().length - before, 1, "the faded geoset isn't drawn");
  assert.equal(gpu.layerLists, 1, "the list wasn't made again");
  gpu.pose(at(100));
  const again = draws().length;
  gpu.drawInstances(viewProj, one, { pass: "all" });
  assert.equal(draws().length - again, 2, "back again");
});

test("a layer's texture animation is worked out in place at each pose, as textureMatrix gives it", () => {
  const { gl } = countingGl();
  const anim = { translation: track([0, 1000], [0, 0, 0, 1, 0.5, 0], 3) };
  const gpu = new ModelGpu(gl, model({ materials: [[{ filterMode: 0, textureAnimId: 0 }]], textureAnims: [anim] }));
  gpu.pose(at(0));
  const m = (gpu.drawList[0] as unknown as { texMatrix: Float32Array }).texMatrix;
  gpu.pose(at(400));
  assert.equal((gpu.drawList[0] as unknown as { texMatrix: Float32Array }).texMatrix, m, "the same matrix, written over");
  assert.deepEqual([...m], [...textureMatrix(anim as never, at(400), [])]);
  assert.notDeepEqual([...m], [...textureMatrix(anim as never, at(0), [])], "it moved (control)");
});
