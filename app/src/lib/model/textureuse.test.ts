import assert from "node:assert/strict";
import { test } from "node:test";
import type { Model, Track } from "./mdx";
import { textureUses } from "./textureuse";

/** A square of `side` units with the texture `times` over it. */
const square = (side: number, times: number, over: object = {}) => ({
  positions: new Float32Array([0, 0, 0, side, 0, 0, side, side, 0, 0, side, 0]), normals: new Float32Array(12),
  uvs: new Float32Array([0, 0, times, 0, times, times, 0, times]), faces: new Uint16Array([0, 1, 2, 0, 2, 3]),
  vertexGroups: new Uint8Array(4), groups: [[0]], materialId: 0, lod: 0, ...over,
});
const layer = (textureIds: number[], over: object = {}) => ({ filterMode: 0, shadingFlags: 0, textureIds, textureAnimId: -1, coordId: 0, alpha: 1, ...over });
const model = (over: object) => ({
  globalSequences: [], geosetAnims: [], textureAnims: [], particleEmitters2: [], ribbons: [], materials: [{ layers: [layer([0])] }], geosets: [square(100, 1)], ...over,
}) as unknown as Model;
const track = (times: number[], values: number[], over: object = {}): Track => ({ interp: 1, globalSeq: -1, times: new Uint32Array(times), values: new Float32Array(values), size: 1, ...over }) as unknown as Track;
const stand = { frame: 1000, seqStart: 1000, seqEnd: 2000, time: 0 };
const uses = (m: Model, nodes: ArrayLike<number>[] = []) => textureUses(m, stand, nodes);
/** Within the quarter octave the spreads are counted in, and never above: rather too fine than too coarse. */
const about = (got: number | undefined, want: number, why?: string) => assert.ok(got !== undefined && got <= want * 1.0001 && got > want / 1.2, `${why ?? ""}: ${got}, not ${want}`);

test("the spread is the texture's sides per model unit", () => {
  about(uses(model({})).get(0)?.spread, 1 / 100);
  about(uses(model({ geosets: [square(100, 8)] })).get(0)?.spread, 8 / 100, "repeated eight times");
  const turned = [...square(100, 1).uvs].reverse();
  about(uses(model({ geosets: [square(100, 1, { uvs: new Float32Array(turned) })] })).get(0)?.spread, 1 / 100, "mirrored");
});

test("the part where the texture runs slowest decides, unless it is a few stretched corners", () => {
  about(uses(model({ geosets: [square(100, 8), square(100, 1)] })).get(0)?.spread, 1 / 100);
  about(uses(model({ geosets: [square(100, 8), square(10, 0.01)] })).get(0)?.spread, 8 / 100, "a hundredth of the surface");
  about(uses(model({ geosets: [square(100, 8), square(20, 0)] })).get(0)?.spread, 8 / 100, "a plain coloured part");
  assert.ok(uses(model({ geosets: [square(100, 0)] })).get(0)!.spread < 1e-6, "all plain colours: the GPU reads the finest level");
});

test("bones that scale the mesh, the second coordinates, and a texture animation that enlarges count", () => {
  const big = new Float32Array([4, 0, 0, 0, 0, 4, 0, 0, 0, 0, 4, 0, 0, 0, 0, 1]), gone = new Float32Array(16);
  about(uses(model({}), [big]).get(0)?.spread, 1 / 400);
  about(uses(model({}), [gone]).get(0)?.spread, 1 / 100, "scaled to nothing at this moment");
  const two = square(100, 1, { uvs2: square(100, 8).uvs });
  const both = uses(model({ geosets: [two], materials: [{ layers: [layer([0]), layer([1], { coordId: 1 })] }] }));
  about(both.get(0)?.spread, 1 / 100);
  about(both.get(1)?.spread, 8 / 100);
  about(uses(model({ materials: [{ layers: [layer([0], { textureAnimId: 0 })] }], textureAnims: [{ scaling: track([0], [0.25, 0.25, 1], { size: 3 }) }] })).get(0)?.spread, 1 / 400);
});

test("only what the standing model shows: no corpse, no part going up, no lower detail level; a flipbook's every picture", () => {
  const parts = {
    geosets: [0, 1, 2, 3, 4].map((materialId) => square(100, 1, { materialId, lod: materialId === 4 ? 1 : 0 })),
    materials: [0, 1, 2, 3, 4].map((i) => ({ layers: [layer([i])] })),
    geosetAnims: [
      { geosetId: 1, alpha: 1, alphaTrack: track([0, 1000, 2000, 3000], [1, 0, 0, 1]) },
      { geosetId: 2, alpha: 0 },
      { geosetId: 3, alpha: 1, alphaTrack: track([1000, 1500, 2000], [0, 1, 0]) },
    ],
  };
  assert.deepEqual([...uses(model(parts)).keys()], [0, 3], "shown at one moment of the sequence is shown");
  const flip = layer([0, 9, 1], { textureTrack: track([0, 100], [5, 6], { interp: 0 }) });
  assert.deepEqual([...uses(model({ materials: [{ layers: [flip] }] })).keys()].sort(), [0, 1, 5, 6, 9]);
  const fade = { materials: [{ layers: [layer([0]), layer([1], { filterMode: 2, alphaTrack: track([0, 500], [1, 0]) })] }] };
  assert.deepEqual([...uses(model(fade)).keys()], [0], "a layer faded out before the sequence stays so");
});

test("cut-outs and particles are told apart", () => {
  const m = model({ materials: [{ layers: [layer([0], { filterMode: 1 }), layer([1])] }, { layers: [layer([3])] }], particleEmitters2: [{ textureId: 2 }, { textureId: 1 }], ribbons: [{ materialId: 1 }] });
  assert.deepEqual([...uses(m)].map(([i, u]) => [i, u.cut, u.particles, u.spread === Infinity]), [[0, true, false, false], [1, false, true, false], [2, false, true, true], [3, false, true, true]]);
});

test("a damaged model gives some answer", () => {
  const bad = square(100, 1, { faces: new Uint16Array([0, 1, 900, 2, 2, 2, 0, 1, 2]), positions: new Float32Array([0, 0, 0, NaN, 0, 0, 1, 1, Infinity, 0, 1, 0]), uvs: new Float32Array(0), groups: [] });
  assert.equal(uses(model({ geosets: [bad, square(100, 1, { materialId: 7 })] })).get(0)?.spread, Infinity);
});
