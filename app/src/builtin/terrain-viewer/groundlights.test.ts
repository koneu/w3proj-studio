import assert from "node:assert/strict";
import { test } from "node:test";
import type { Model } from "../../lib/model/mdx";
import { placedLights, type LightBatch } from "./groundlights";

/** A model with no nodes to pose but its lights (their pivots at the node ids) and a Stand sequence. */
function model(lights: Partial<NonNullable<Model["lights"]>[number]>[], pivots: number[]): Model {
  return {
    nodes: [], pivots: new Float32Array(pivots), globalSequences: [],
    sequences: [{ name: "Stand", start: 0, end: 1000, moveSpeed: 0, nonLooping: false, rarity: 0, extent: { radius: 0, min: [0, 0, 0], max: [0, 0, 0] } }],
    lights: lights.map((l, i) => ({ node: { objectId: i, parentId: -1, name: `L${i}` }, type: 0, attenuationStart: 80, attenuationEnd: 200, color: [1, 1, 1], intensity: 1, ...l })),
  } as unknown as Model;
}
const turned = (deg: number, x: number, y: number) => {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, x, y, 0, 1]);
};

test("each placed doodad's and unit's omni light is placed through the object's matrix, coloured by its intensity", () => {
  const lamp = model([{ intensity: 11, fixed: { color: [1, 1, 1], intensity: 11, shadowStart: 0, shadowEnd: 0, quadratic: 0.0005, linear: 0, damping: 0 } }], [2, 37, 93]);
  const batches: LightBatch[] = [{ group: "doodads", gpu: { model: lamp, props: [] }, instances: [{ world: turned(270, 100, 200) }, { world: turned(0, -50, 0) }] }];
  const lights = placedLights(batches, () => true, () => undefined);
  assert.equal(lights.length, 2);
  // Turned 270 degrees: (2, 37) goes to (37, -2).
  assert.deepEqual(lights[0].pos.map((v) => Math.round(v)), [137, 198, 93]);
  assert.deepEqual(lights[1].pos.map((v) => Math.round(v)), [-48, 37, 93]);
  assert.deepEqual(lights[0].color, [11, 11, 11]);
  assert.deepEqual(lights[0].falloff, [0, 0, 0.0005]);
});

test("lights of other groups, hidden batches, other light types and dark lights don't count", () => {
  const one = (l: Partial<NonNullable<Model["lights"]>[number]>) => model([l], [0, 0, 50]);
  const inst = [{ world: turned(0, 0, 0) }];
  const batches: LightBatch[] = [
    { group: "cliffs", gpu: { model: one({}), props: [] }, instances: inst },
    { group: "units", gpu: { model: one({ type: 1 }), props: [] }, instances: inst },
    { group: "units", gpu: { model: one({ intensity: 0 }), props: [] }, instances: inst },
    { group: "doodads", gpu: { model: one({ color: [0, 0, 0] }), props: [] }, instances: inst },
    { group: "doodads", gpu: { model: one({}), props: [] }, instances: inst },
    { group: "units", gpu: { model: one({ color: [1, 0.5, 0.25], intensity: 2 }), props: [] }, instances: inst },
  ];
  const hidden = batches[4];
  const lights = placedLights(batches, (b) => b !== hidden, () => undefined);
  assert.equal(lights.length, 1);
  assert.deepEqual(lights[0].color, [2, 1, 0.5]);
});

test("an animated intensity is taken at the model's Stand moment", () => {
  const brazier = model([{ intensity: 10, intensityTrack: { interp: 1, globalSeq: -1, times: new Uint32Array([0, 500, 1000]), values: new Float32Array([10, 4, 10]), size: 1 } as never }], [0, 0, 60]);
  const batches: LightBatch[] = [{ group: "doodads", gpu: { model: brazier, props: [] }, instances: [{ world: turned(0, 0, 0) }] }];
  const at = (frame: number) => placedLights(batches, () => true, () => ({ clock: { frame, seqStart: 0, seqEnd: 1000, time: frame }, globalSeqs: [] }))[0].color[0];
  assert.equal(at(0), 10);
  assert.equal(at(500), 4);
  assert.ok(Math.abs(at(250) - 7) < 1e-6);
});
