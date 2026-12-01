import assert from "node:assert/strict";
import { test } from "node:test";
import { flushBones, ModelGpu, PHASE_BINS, poseNodes, type Clock, type InstanceRuns } from "./renderer";

/** A WebGL2 context that does nothing and counts the calls made to it, by name, with their arguments. */
function countingGl() {
  const calls: { name: string; args: unknown[] }[] = [];
  const base: Record<string, unknown> = { getError: () => 0, getAttribLocation: (_p: unknown, name: string) => (name === "aWorld" ? 5 : 0), getExtension: () => null, NO_ERROR: 0 };
  const gl = new Proxy(base, {
    get: (t, k) => {
      if (k in t) return t[k as string];
      if (typeof k === "string" && /^[A-Z_0-9]+$/.test(k)) return k;
      return (...args: unknown[]) => { calls.push({ name: String(k), args }); return {}; };
    },
  }) as unknown as WebGL2RenderingContext;
  return { gl, calls, named: (n: string) => calls.filter((c) => c.name === n) };
}

/** One triangle, one material with the given layers, one texture per layer (replaceable ids given). */
function model(layers: { filterMode: number; replaceableId: number }[]) {
  return {
    nodes: [], textures: layers.map((l, i) => ({ replaceableId: l.replaceableId, path: l.replaceableId ? "" : `t${i}.blp`, flags: 0 })),
    materials: [{ priorityPlane: 0, flags: 0, layers: layers.map((l, i) => ({ filterMode: l.filterMode, shadingFlags: 0, textureIds: [i], textureAnimId: -1, coordId: 0, alpha: 1 })) }],
    geosets: [{ positions: new Float32Array(9), normals: new Float32Array(9), uvs: new Float32Array(6), faces: new Uint16Array([0, 1, 2]), vertexGroups: new Uint8Array(3), groups: [[0]], materialId: 0, lod: 0 }],
    geosetAnims: [], globalSequences: [], textureAnims: [], sequences: [],
  } as unknown as ConstructorParameters<typeof ModelGpu>[1];
}

const viewProj = new Float32Array(16);
const runs: InstanceRuns = { buffer: {} as WebGLBuffer, runs: [{ team: 0, first: 0, count: 5 }, { team: 3, first: 5, count: 2 }, { team: 7, first: 7, count: 1 }] };

test("all instances of a model are one draw call per layer, whatever their player colours", () => {
  const { gl, named } = countingGl();
  const gpu = new ModelGpu(gl, model([{ filterMode: 0, replaceableId: 0 }, { filterMode: 1, replaceableId: 0 }]));
  gpu.pose({ frame: 0, seqStart: 0, seqEnd: 0, time: 0 });
  const before = named("drawElementsInstanced").length;
  gpu.drawInstances(viewProj, runs, { pass: "all" });
  const draws = named("drawElementsInstanced").slice(before);
  assert.deepEqual(draws.map((d) => d.args[4]), [8, 8], "two layers, each drawing the 8 instances at once");
  assert.equal(named("drawElements").length, 0, "nothing drawn one instance at a time");
  assert.equal(named("uniformMatrix4fv").length, 1, "one view matrix for the lot, no world matrix per instance");
});

test("a layer that shows the player colour is drawn once per run, each with its colour's texture", () => {
  const { gl, named, calls } = countingGl();
  const gpu = new ModelGpu(gl, model([{ filterMode: 0, replaceableId: 0 }, { filterMode: 0, replaceableId: 1 }]));
  gpu.pose({ frame: 0, seqStart: 0, seqEnd: 0, time: 0 });
  const from = calls.length;
  gpu.drawInstances(viewProj, runs, { pass: "all" });
  const draws = calls.slice(from).filter((c) => c.name === "drawElementsInstanced").map((d) => d.args[4]);
  assert.deepEqual(draws, [8, 5, 2, 1], "the plain layer at once, the team colour layer run by run");
  // Each run's draw starts at its own instance: the world matrix columns point at first × 64 bytes.
  const offsets = named("vertexAttribPointer").filter((c) => c.args[0] === 5).map((c) => c.args[5]);
  assert.deepEqual(offsets, [0, 5 * 64, 7 * 64], "pointed at each run once (the first run is already where the plain layer left it)");
});

test("draw() of one instance goes through the same path: one instance, its own world matrix uploaded", () => {
  const { gl, named, calls } = countingGl();
  const gpu = new ModelGpu(gl, model([{ filterMode: 0, replaceableId: 0 }]));
  gpu.pose({ frame: 0, seqStart: 0, seqEnd: 0, time: 0 });
  const from = calls.length;
  const world = new Float32Array([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 10, 20, 30, 1]);
  gpu.draw(viewProj, world, { team: 2 });
  const after = calls.slice(from);
  const upload = after.find((c) => c.name === "bufferSubData");
  assert.equal(upload?.args[2], world, "the world matrix goes into the one-instance buffer");
  assert.deepEqual(after.filter((c) => c.name === "drawElementsInstanced").map((d) => d.args[4]), [1]);
  assert.equal(named("drawElements").length, 0);
});

/** The one-layer model with a node that turns half round about z during a Stand of 0-1000 (`still`: it doesn't). */
function turning(still = false) {
  const m = model([{ filterMode: 0, replaceableId: 0 }]) as unknown as Record<string, unknown>;
  const rotation = { interp: 1, globalSeq: -1, times: new Uint32Array([0, 1000]), size: 4,
    values: new Float32Array(still ? [0, 0, 0, 1, 0, 0, 0, 1] : [0, 0, 0, 1, 0, 0, 1, 0]) };
  m.nodes = [{ name: "spin", objectId: 0, parentId: -1, flags: 0, kind: "bone", rotation }];
  m.pivots = new Float32Array(3);
  m.sequences = [{ name: "Stand", start: 0, end: 1000 }];
  return m as unknown as ConstructorParameters<typeof ModelGpu>[1];
}
const at = (frame: number): Clock => ({ frame, seqStart: 0, seqEnd: 1000, time: frame });

/** The bone texture's upload since call `from` (BoneStore.flush: one texSubImage2D), and node 0's matrix of a model's
 *  phase in it. */
function uploaded(calls: { name: string; args: unknown[] }[], from: number) {
  const ups = calls.slice(from).filter((c) => c.name === "texSubImage2D");
  const last = ups.at(-1);
  const row = (last?.args[3] as number) ?? 0, data = last?.args[8] as Float32Array | undefined;
  return {
    count: ups.length,
    rows: (last?.args[5] as number) ?? 0,
    node0: (gpu: ModelGpu, phase: number) => {
      const { base, stride } = gpu.boneRange, o = (base + phase * stride - row * 1024) * 4;
      return [...data!.subarray(o, o + 16)];
    },
  };
}

test("posePhases poses each phase into its own part of the model's range of the bone texture, and the draw says how many and how far apart", () => {
  const { gl, named, calls } = countingGl();
  const m = turning();
  const gpu = new ModelGpu(gl, m);
  const from = calls.length;
  gpu.posePhases([at(0), at(250), null, at(750)]);
  assert.equal(calls.slice(from).filter((c) => c.name === "texSubImage2D").length, 0, "nothing uploaded by the pose itself");
  flushBones(gl);
  // Room for four phases of 4 texels each (one node), all in the context's texture, which had room.
  assert.equal(calls.slice(from).filter((c) => c.name === "texImage2D").length, 0, "the shared texture had room");
  assert.deepEqual(gpu.boneRange.room, 4);
  const up = uploaded(calls, from);
  assert.equal(up.count, 1, "the first phase and the others in one upload");
  for (const [k, frame] of [[0, 0], [1, 250], [3, 750]] as const) {
    assert.deepEqual(up.node0(gpu, k), [...poseNodes(m, at(frame))[0]], `phase ${k} holds the pose at ${frame}`);
  }
  assert.notDeepEqual(up.node0(gpu, 1), up.node0(gpu, 3), "phases 1 and 3 differ");
  assert.equal(gpu.phases, 4);
  assert.equal(gpu.fullPoses, 1, "one pose of the model (layers, geoset animation) however many phases");
  // Drawn: one draw for every instance whatever phase each names; the shader is told 4 phases, 4 texels apart, and
  // where the model's range starts.
  const before = calls.length;
  gpu.drawInstances(viewProj, runs, { pass: "all" });
  assert.deepEqual(calls.slice(before).filter((c) => c.name === "drawElementsInstanced").map((d) => d.args[4]), [8]);
  assert.deepEqual(named("uniform2i").at(-1)?.args.slice(1), [4, 4]);
  assert.ok(calls.slice(before).some((c) => c.name === "uniform1i" && c.args[1] === gpu.boneRange.base), "the range's start");
  // A plain pose afterwards (animation off): everyone in the first phase again, the range kept.
  const range = gpu.boneRange.base;
  gpu.pose(at(0));
  gpu.drawInstances(viewProj, runs, { pass: "all" });
  assert.deepEqual(named("uniform2i").at(-1)?.args.slice(1), [1, 4]);
  gpu.posePhases([at(10), at(20)]);
  assert.equal(gpu.boneRange.base, range, "a second posePhases with fewer phases reuses the room");
  assert.equal(gpu.phases, 2);
});

test("a model in which nothing moves is posed once, in a single phase, however many are asked for", () => {
  const { gl, named, calls } = countingGl();
  const gpu = new ModelGpu(gl, turning(true));
  const from = calls.length;
  gpu.posePhases([at(0), at(250), at(500)]);
  assert.equal(gpu.phases, 1);
  assert.equal(gpu.boneRange.room, 1, "no room made for phases");
  gpu.drawInstances(viewProj, runs, { pass: "all" });
  assert.equal(uploaded(calls, from).count, 1, "the first phase's bones, once");
  assert.deepEqual(named("uniform2i").at(-1)?.args.slice(1), [1, 4]);
  // Control: the same model turning fills three.
  const moving = new ModelGpu(countingGl().gl, turning());
  moving.posePhases([at(0), at(250), at(500)]);
  assert.equal(moving.phases, 3);
});

test("a phase between two of the sequence's bins is the blend of their poses; a node on a global sequence is posed as is", () => {
  const { gl, calls } = countingGl();
  const m = turning();
  const gpu = new ModelGpu(gl, m);
  const step = 1000 / PHASE_BINS, frame = 5 * step + 0.25 * step;
  const from = calls.length;
  gpu.posePhases([at(0), at(frame)]);
  flushBones(gl);
  const row = uploaded(calls, from).node0(gpu, 1);
  const a = poseNodes(m, at(5 * step))[0], b = poseNodes(m, at(6 * step))[0];
  [...row].forEach((v, i) => assert.ok(Math.abs(v - (a[i] + (b[i] - a[i]) * 0.25)) < 1e-6, `element ${i}`));
  // Control: the blend is not the exact pose there (the node turns along an arc), so the bins are what was used.
  const exact = poseNodes(m, at(frame))[0];
  assert.ok([...row].some((v, i) => Math.abs(v - exact[i]) > 1e-6));
  // A node turned by a global sequence moves with the clock's time, not the frame: posed exactly.
  const g = turning() as unknown as { nodes: { rotation: { globalSeq: number } }[]; globalSequences: number[] };
  g.nodes[0].rotation.globalSeq = 0; g.globalSequences = [1000];
  const gm = g as unknown as ConstructorParameters<typeof ModelGpu>[1];
  const gg = countingGl(), ggpu = new ModelGpu(gg.gl, gm);
  ggpu.posePhases([at(0), at(frame)]);
  flushBones(gg.gl);
  assert.deepEqual(uploaded(gg.calls, 0).node0(ggpu, 1), [...poseNodes(gm, at(frame))[0]]);
});
