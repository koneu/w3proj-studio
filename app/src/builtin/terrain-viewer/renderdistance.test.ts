// The render distance (terrain.renderDistance): placed objects beyond it from the camera aren't gathered for drawing, nor
// picked or boxed; the rule (farview.ts beyondDistance), the gather over it (renderer.ts gatherInstances), the reuse of
// the last gather (gatherScene, sameGather) and the pick (pickObject). Headless: the renderer's methods run on a stand-in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { beyondDistance, renderDistanceSetting, sameGather } from "./farview";
import { TerrainRenderer, type ObjectBatch, type ObjectInstance } from "./renderer";
import { objectsInRect } from "./objects";

const at = (x: number, r = 10, group = "doodads"): { group: string; inst: ObjectInstance } => {
  const world = new Float32Array(16);
  world[0] = world[5] = world[10] = world[15] = 1;
  world[12] = x;
  const placed = { id: "xxxx", position: [x, 0, 0] };
  const inst = { world, team: 0, sphere: [x, 0, 0, r], pick: { kind: "w3d", id: "xxxx", placed } } as unknown as ObjectInstance;
  return { group, inst };
};

test("an object is beyond the distance when the nearest point of its sphere is further from the eye; 0 is off", () => {
  const eye = [0, 0, 0], w = new Float32Array(16);
  assert.equal(beyondDistance(eye, [1000, 0, 0, 50], w, 950), false, "its near side, at 950, is within");
  assert.equal(beyondDistance(eye, [1000, 0, 0, 50], w, 949), true, "just beyond");
  assert.equal(beyondDistance(eye, [600, 600, 600, 0], w, 1000), true, "3-D: 1039 away");
  assert.equal(beyondDistance(eye, [600, 600, 600, 0], w, 1040), false);
  assert.equal(beyondDistance(eye, [1000, 0, 0, 50], w, 0), false, "off");
  w[12] = 5000;
  assert.equal(beyondDistance(eye, undefined, w, 4000), true, "without a sphere, by its origin");
  assert.equal(renderDistanceSetting(0), 0);
  assert.equal(renderDistanceSetting(-5), 0);
  assert.equal(renderDistanceSetting("900"), 0);
  assert.equal(renderDistanceSetting(NaN), 0);
  assert.equal(renderDistanceSetting(1500), 1500);
});

const gl = { createBuffer: () => ({}), bindBuffer: () => {}, bufferData: () => {}, bufferSubData: () => {}, ARRAY_BUFFER: 1, DYNAMIC_DRAW: 2 };
function gatherCount(group: string, distance: number, planes: Float32Array | null = null, lift?: [number, number]): number {
  const insts = [at(100), at(800), at(5000)].map((s) => s.inst);
  const batch = { group, instances: insts, gpu: {} } as unknown as ObjectBatch;
  const me = { gl, renderDistance: distance, instanceBuffers: new Map(), instanceData: new Float32Array(0), eye: () => [0, 0, 0],
    culledGroup: (TerrainRenderer.prototype as any).culledGroup, beyondRenderDistance: TerrainRenderer.prototype.beyondRenderDistance };
  const out = (TerrainRenderer.prototype as any).gatherInstances.call(me, batch, planes, me.instanceBuffers, { lift });
  return out.runs.reduce((n: number, r: { count: number }) => n + r.count, 0);
}

test("the gather leaves out doodads and units beyond the distance, and only those", () => {
  assert.equal(gatherCount("doodads", 0), 3, "off: all, as before");
  assert.equal(gatherCount("doodads", 500), 1);
  assert.equal(gatherCount("units", 900), 2);
  assert.equal(gatherCount("doodads", 100000), 3, "control: a far limit");
  assert.equal(gatherCount("cliffs", 500), 3, "the cliffs stay");
  assert.equal(gatherCount("shoreline", 500), 3, "the shore stays");
  assert.equal(gatherCount("specials", 500), 3);
});

test("the last gather is not reused after the distance changed", () => {
  const scene = (distance: number) => (TerrainRenderer.prototype as any).gatherScene.call({ batches: [], campTint: false, renderDistance: distance, batchShown: () => true, casts: () => true }, false);
  assert.equal(sameGather(scene(0), scene(0)), true, "control: unchanged");
  assert.equal(sameGather(scene(500), scene(500)), true);
  assert.equal(sameGather(scene(0), scene(500)), false, "switched on");
  assert.equal(sameGather(scene(500), scene(900)), false, "changed");
});

test("a click picks what is within the distance, not what is beyond it; markers' stand-ins stay", () => {
  const near = at(100), far = at(3000);
  const pick = (distance: number, extra: typeof near[] = []) => {
    const batch = { group: "doodads", instances: [near.inst, far.inst], editorOnly: false } as unknown as ObjectBatch;
    const me = { batches: [batch], hiddenGroups: new Set<string>(), showEditorOnly: true, renderDistance: distance, eye: () => [0, 0, 0] };
    const ray = (x: number) => ({ origin: [x, 0, 500] as [number, number, number], dir: [0, 0, -1] as [number, number, number] });
    return [ray(100), ray(3000)].map((r) => TerrainRenderer.prototype.pickObject.call(me as unknown as TerrainRenderer, r, undefined, extra)?.pick?.placed ?? null);
  };
  assert.deepEqual(pick(0), [near.inst.pick!.placed, far.inst.pick!.placed], "off: both");
  assert.deepEqual(pick(1000), [near.inst.pick!.placed, null], "the far one can't be clicked");
  const stray = at(3000, 10, "units");
  assert.equal(pick(1000, [stray])[1], stray.inst.pick!.placed, "a marker's stand-in is drawn, so it is picked");
});

test("a selection box takes no object beyond the distance (as a hidden group's aren't), the camera's own beyondRenderDistance", () => {
  const list = [at(100), at(3000)];
  const me = { renderDistance: 1000 };
  const eye = [0, 0, 0] as [number, number, number];
  const seen = list.filter((s) => !TerrainRenderer.prototype.beyondRenderDistance.call(me as unknown as TerrainRenderer, s.inst, eye));
  const box = (src: typeof list) => objectsInRect(src, () => [5, 5], new Set(), new Set(["w3d"]), 0, 0, 10, 10).length;
  assert.equal(box(list), 2, "control: without the distance both are in the box");
  assert.equal(box(seen), 1);
});
