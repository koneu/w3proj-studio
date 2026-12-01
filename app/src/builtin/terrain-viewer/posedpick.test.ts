// A doodad is picked where it is drawn: an animated model (a swaying tree) by its vertices in the pose drawn for the
// instance's phase, not in the standing pose (renderer.ts pickObject, lib/model ModelGpu.posedMesh). Headless: the model
// is posed on a context that does nothing, pickObject driven without GL.
import assert from "node:assert/strict";
import { test } from "node:test";
import { worldSphere } from "../../lib/model/frustum";
import type { Track } from "../../lib/model/mdx";
import { ModelGpu, type Clock } from "../../lib/model/renderer";
import { boxSphere, placement, type Placed } from "./objects";
import { TerrainRenderer, type ObjectBatch, type ObjectInstance } from "./renderer";

function nullGl() {
  const base: Record<string, unknown> = { getError: () => 0, getAttribLocation: () => 0, getExtension: () => null, NO_ERROR: 0, isContextLost: () => false };
  return new Proxy(base, {
    get: (t, k) => (k in t ? t[k as string] : typeof k === "string" && /^[A-Z_0-9]+$/.test(k) ? k : () => ({})),
  }) as unknown as WebGL2RenderingContext;
}

/** A 40 × 40 × 40 box (12 triangles) on one bone, which moves 200 along x over the Stand (0-1000) when `moves`. Its
 *  extent covers where it goes, as a real model's does. */
function boxModel(moves = true) {
  const p = [-20, -20, 0, 20, -20, 0, 20, 20, 0, -20, 20, 0, -20, -20, 40, 20, -20, 40, 20, 20, 40, -20, 20, 40];
  const faces = [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  const translation = { interp: 1, globalSeq: -1, times: new Uint32Array([0, 1000]), values: new Float32Array([0, 0, 0, 200, 0, 0]), size: 3 } as unknown as Track;
  return {
    nodes: [{ parentId: -1, translation: moves ? translation : undefined }], pivots: new Float32Array(3),
    extent: { min: [-20, -20, 0], max: [220, 20, 40], radius: 120 },
    textures: [{ replaceableId: 0, path: "t.blp", flags: 0 }],
    materials: [{ priorityPlane: 0, flags: 0, layers: [{ filterMode: 0, shadingFlags: 0, textureIds: [0], textureAnimId: -1, coordId: 0, alpha: 1 }] }],
    geosets: [{ positions: new Float32Array(p), normals: new Float32Array(p.length), uvs: new Float32Array(16), faces: new Uint16Array(faces), vertexGroups: new Uint8Array(8), groups: [[0]], materialId: 0, lod: 0 }],
    geosetAnims: [], globalSequences: [], textureAnims: [], sequences: [{ name: "Stand", start: 0, end: 1000 }],
  } as unknown as ConstructorParameters<typeof ModelGpu>[1];
}

const at = (frame: number): Clock => ({ frame, seqStart: 0, seqEnd: 1000, time: frame });

/** One placed doodad of the model at the origin (phase `phase`), and a pick straight down at x. */
function scene(gpu: ModelGpu, phase = 0) {
  const placed = { id: "LTlt", angle: 0, scale: [1, 1, 1], position: [0, 0, 0] } as unknown as Placed;
  const world = placement(placed, 1), local = boxSphere(gpu.model.extent);
  const inst = { world, team: 0, phase, bounds: local, sphere: worldSphere(world, local), pick: { kind: "w3d", id: "LTlt", index: 0, placed, model: "", extraScale: 1 } } as unknown as ObjectInstance;
  const view = { batches: [{ group: "doodads", instances: [inst], gpu } as unknown as ObjectBatch], hiddenGroups: new Set<string>(), showEditorOnly: true } as unknown as TerrainRenderer;
  return { inst, pickAt: (x: number) => TerrainRenderer.prototype.pickObject.call(view, { origin: [x, 0, 500], dir: [0, 0, -1] }) };
}

test("an animated doodad is picked where its pose draws it, not where it stands in the bind pose", () => {
  const gpu = new ModelGpu(nullGl(), boxModel());
  gpu.pose(at(1000));
  const { inst, pickAt } = scene(gpu);
  assert.equal(pickAt(200), inst, "picked at the drawn place (moved 200 along x)");
  assert.equal(pickAt(0), null, "not at the standing pose's place");
  // Halfway through the Stand it is drawn 100 along.
  gpu.pose(at(500));
  assert.equal(pickAt(100), inst);
  assert.equal(pickAt(200), null, "the last pose's place is gone too");
});

test("an instance's phase picks it in that phase's pose", () => {
  const gpu = new ModelGpu(nullGl(), boxModel());
  // Phase 0 at frame 0 (x 0); phase 1 at frame 500 (x 100, between the bins of 0-1000).
  gpu.posePhases([at(0), at(500)]);
  const first = scene(gpu, 0), second = scene(gpu, 1);
  assert.equal(first.pickAt(0), first.inst);
  assert.equal(second.pickAt(100), second.inst, "phase 1 drawn 100 along");
  assert.equal(second.pickAt(0), null);
  // One past the phases posed wraps as in the shader: phase 2 of 2 is the first.
  assert.equal(scene(gpu, 2).pickAt(0) !== null, true);
});

test("a model never posed, or one its pose doesn't move, is picked by its own vertices (no copy)", () => {
  const unposed = new ModelGpu(nullGl(), boxModel());
  assert.equal(unposed.posedMesh(0), null);
  assert.ok(scene(unposed).pickAt(0), "never posed: as stored");
  const still = new ModelGpu(nullGl(), boxModel(false));
  still.pose(at(700));
  assert.equal(still.posedMesh(0), null, "every bone where it stands: the fast path");
  assert.ok(scene(still).pickAt(0));
  assert.equal(scene(still).pickAt(200), null);
  // The skinned copy is made once per pose and phase.
  const moving = new ModelGpu(nullGl(), boxModel());
  moving.pose(at(300));
  assert.equal(moving.posedMesh(0), moving.posedMesh(0), "made once for the pose");
  const before = moving.posedMesh(0);
  moving.pose(at(400));
  assert.notEqual(moving.posedMesh(0), before, "made again for a new pose");
});
