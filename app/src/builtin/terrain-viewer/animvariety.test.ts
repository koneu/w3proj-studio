import assert from "node:assert/strict";
import { test } from "node:test";
import { animationSlot, animationVariants, instancePhase, instanceSeed, modelSlot, phaseBit, PHASES, phasesNamed } from "./animvariety";
import { ObjectLoader, paintOf, plainSkin, variationColors, withObjectArt, type Placed, type Skin } from "./objects";
import { parseMdx } from "../../lib/model/mdx";
import { ModelGpu, standClock, type Clock } from "../../lib/model/renderer";
import { TerrainRenderer, type ObjectBatch, type ObjectInstance } from "./renderer";

function fakeGl(): WebGL2RenderingContext {
  return new Proxy({ getError: () => 0, getAttribLocation: () => 0, getExtension: () => null, getParameter: () => 16384 } as Record<string, unknown>, {
    get: (t, k) => (k in t ? t[k as string] : typeof k === "string" && /^[A-Z_0-9]+$/.test(k) ? 1 : () => ({})),
  }) as unknown as WebGL2RenderingContext;
}

/** An MDX of nothing but these animations (name, start, end). */
function mdxOfSequences(seqs: [string, number, number][]): Uint8Array {
  const size = 132 * seqs.length;
  const buf = new Uint8Array(4 + 12 + 8 + size);
  const dv = new DataView(buf.buffer);
  const tag = (p: number, s: string) => { for (let i = 0; i < 4; i++) buf[p + i] = s.charCodeAt(i); };
  tag(0, "MDLX");
  tag(4, "VERS"); dv.setUint32(8, 4, true); dv.setUint32(12, 800, true);
  tag(16, "SEQS"); dv.setUint32(20, size, true);
  seqs.forEach(([name, start, end], i) => {
    const p = 24 + 132 * i;
    for (let k = 0; k < name.length; k++) buf[p + k] = name.charCodeAt(k);
    dv.setUint32(p + 80, start, true);
    dv.setUint32(p + 84, end, true);
  });
  return buf;
}

const unit: Skin = { ...plainSkin("w3u", "Units\\Test\\Guy\\Guy"), moveType: "foot" };
const guys = (n: number): Placed[] => Array.from({ length: n }, (_, i) => ({ id: "hfoo", variation: 0, position: [i * 130 + 17, (i * 37) % 900, 0], angle: 0, scale: [1, 1, 1] }));

test("an instance's seed is stable and differs between places and types", () => {
  assert.equal(instanceSeed("hfoo", 100, 200), instanceSeed("hfoo", 100, 200));
  const seeds = new Set(guys(40).map((p) => instanceSeed(p.id, p.position[0], p.position[1])));
  assert.ok(seeds.size > 35, `${seeds.size} different seeds of 40`);
  assert.notEqual(instanceSeed("hfoo", 1, 2), instanceSeed("hkni", 1, 2));
});

test("variants and start moments are spread over the seeds, and never out of range", () => {
  const slots = guys(60).map((p) => animationSlot(instanceSeed(p.id, p.position[0], p.position[1]), 3));
  assert.deepEqual([...new Set(slots.map((s) => s.variant))].sort(), [0, 1, 2]);
  assert.equal(new Set(slots.map((s) => s.phase)).size, PHASES);
  assert.ok(slots.every((s) => s.phase >= 0 && s.phase < 1));
  // Control: a model with a single Stand has only the one variant.
  assert.ok(guys(60).every((p) => animationSlot(instanceSeed(p.id, p.position[0], p.position[1]), 1).variant === 0));
});

test("a model of one still Stand is not told apart; several Stands are", async () => {
  const models: [string, [string, number, number][], number | null][] = [
    ["one", [["Stand", 0, 1000], ["Walk", 2000, 3000]], null],
    ["three", [["Stand", 0, 1000], ["Stand - 2", 2000, 3000], ["Stand - 3", 4000, 5000]], 3],
    ["ready is another pose", [["Stand", 0, 1000], ["Stand Ready", 2000, 3000]], null],
  ];
  for (const [name, seqs, want] of models) {
    const loader = new ObjectLoader(fakeGl(), () => Promise.resolve(mdxOfSequences(seqs)), () => {});
    const gpu = await loader.modelFor(unit, 0);
    assert.equal(animationVariants(gpu.model, []), want, name);
  }
});

test("a model with several Stands stands in one of them from a moment of its own, one batch for all its instances, the same at every load", async () => {
  const seqs: [string, number, number][] = [["Stand", 0, 1000], ["Stand - 2", 2000, 3000], ["Stand - 3", 4000, 5000]];
  const slotOf = async (file: string) => {
    const loader = new ObjectLoader(fakeGl(), () => Promise.resolve(mdxOfSequences(seqs)), () => {});
    const out = await loader.load("units", guys(50), new Map([["hfoo", { ...unit, file }]]), () => 0);
    assert.equal(out.batches.length, 1, "instancing: one batch however many instances");
    assert.equal(out.batches[0].instances.length, 50);
    const g = out.batches[0].gpu;
    assert.equal(standClock(g.model, [], g.variant).seqStart, [0, 2000, 4000][g.variant]);
    return `${g.variant}@${g.phase}`;
  };
  const files = Array.from({ length: 24 }, (_, i) => `Units\\Test\\Guy${i}\\Guy${i}`);
  const slots = await Promise.all(files.map(slotOf));
  assert.deepEqual(await Promise.all(files.map(slotOf)), slots, "stable");
  assert.ok(new Set(slots.map((s) => s.split("@")[0])).size === 3, "variants differ between models");
  assert.ok(new Set(slots.map((s) => s.split("@")[1])).size >= PHASES / 2, "start moments differ between models");
  // Control: one still Stand is at the start, in the first.
  const plain = new ObjectLoader(fakeGl(), () => Promise.resolve(mdxOfSequences([["Stand", 0, 1000]])), () => {});
  const g = (await plain.load("units", guys(5), new Map([["hfoo", unit]]), () => 0)).batches[0].gpu;
  assert.deepEqual([g.variant, g.phase], [0, 0]);
});

test("modelSlot is the first Stand at the start for a model with nothing to tell apart", async () => {
  const loader = new ObjectLoader(fakeGl(), () => Promise.resolve(mdxOfSequences([["Stand", 0, 1000]])), () => {});
  assert.deepEqual(modelSlot((await loader.modelFor(unit, 0)).model, "x"), { variant: 0, phase: 0 });
});

test("a unit's tint and a doodad variation's colour reach the batch it is drawn in", async () => {
  const mdx = () => Promise.resolve(mdxOfSequences([["Stand", 0, 1000]]));
  const red: Skin = { ...unit, red: 255, green: 40, blue: 40 };
  const out = await new ObjectLoader(fakeGl(), mdx, () => {}).load("units", guys(2), new Map([["hfoo", red]]), () => 0);
  assert.deepEqual(out.batches[0].paint, [1, 40 / 255, 40 / 255]);
  assert.equal((await new ObjectLoader(fakeGl(), mdx, () => {}).load("units", guys(2), new Map([["hfoo", unit]]), () => 0)).batches[0].paint, undefined);
  // Doodad variations: 0 is plain, 1 is red-ish; the batches differ.
  const tree: Skin = { ...plainSkin("w3d", "Doodads\\T\\T"), numVar: 2, varColors: [[255, 255, 255], [255, 128, 0]] };
  const trees: Placed[] = [{ ...guys(1)[0], id: "LTlt", variation: 0 }, { ...guys(1)[0], id: "LTlt", variation: 1 }];
  const forest = await new ObjectLoader(fakeGl(), mdx, () => {}).load("doodads", trees, new Map([["LTlt", tree]]), () => 0);
  assert.deepEqual(forest.batches.map((b) => b.paint), [undefined, [1, 128 / 255, 0]]);
});

test("paintOf: a doodad's variation colour times the type's own", () => {
  assert.deepEqual(paintOf({ varColors: [[255, 255, 255], [0, 255, 255]] }, 1), [0, 1, 1]);
  assert.equal(paintOf({ varColors: [[255, 255, 255], [0, 255, 255]] }, 0), undefined);
  assert.equal(paintOf({ varColors: [[0, 0, 0]] }, 5), undefined, "a variation past the list is plain");
  assert.deepEqual(paintOf({ red: 51, varColors: [[255, 0, 255]] }, 0), [0.2, 0, 1]);
});

test("DoodadSkins' Vertex Colors and the map's dvr1/dvg1/dvb1 give per-variation colours", () => {
  const table: Record<string, string> = { vertr: "255,200", vertg: "255,255", vertb: "255,100" };
  assert.deepEqual(variationColors((k) => table[k]), { varColors: [[255, 255, 255], [200, 255, 100]] });
  assert.deepEqual(variationColors(() => undefined), {}, "no list: plain");
  const skins = new Map([["LTlt", { ...plainSkin("w3d", "Doodads\\T\\T"), numVar: 3 }]]);
  const out = withObjectArt(skins, [{ kind: "w3d", custom: [{ base: "LTlt", id: "D000", mods: [
    { field: "dvr1", value: 10, level: 2 }, { field: "dvg1", value: 20, level: 2 }, { field: "dvb1", value: 30, level: 3 }] }] }]);
  assert.deepEqual(out.get("D000")?.varColors, [[255, 255, 255], [10, 20, 255], [255, 255, 30]]);
  assert.equal(skins.get("LTlt")?.varColors, undefined, "the base type keeps its own");
});

test("dvr1/dvg1/dvb1 at level n colour variation n - 1, as the World Editor draws them", () => {
  // Measured (we-drive, SD, branch we-behaviour-checks, 2026-12-05; make-doodad-varcolor.mjs): LRrk changed in the
  // map's object data to level 1 green and level 2 red, placed at variations 0, 1 and 2: the editor drew variation 0
  // green, variation 1 red and variation 2 in the game's colours.
  const skins = new Map([["LRrk", { ...plainSkin("w3d", "Doodads\\R\\R"), numVar: 10 }]]);
  const colour = (level: number, [r, g, b]: number[]) => [{ field: "dvr1", value: r, level }, { field: "dvg1", value: g, level }, { field: "dvb1", value: b, level }];
  const out = withObjectArt(skins, [{ kind: "w3d", original: [{ base: "LRrk", mods: [...colour(1, [0, 255, 0]), ...colour(2, [255, 0, 0])] }] }]);
  const skin = out.get("LRrk")!;
  assert.deepEqual(paintOf(skin, 0), [0, 1, 0]);
  assert.deepEqual(paintOf(skin, 1), [1, 0, 0]);
  assert.equal(paintOf(skin, 2), undefined);
});

test("a destructable's and an item's colour fields, and the tinting fields of a unit, are read from the map's object data", () => {
  const skins = new Map([["B000", plainSkin("w3b", "D\\B")], ["I000", plainSkin("w3t", "I\\I")]]);
  const b = withObjectArt(skins, [{ kind: "w3b", original: [{ base: "B000", mods: [{ field: "bvcr", value: 10 }, { field: "bvcb", value: 20 }, { field: "btco", value: 3 }] }] }]);
  assert.deepEqual([b.get("B000")?.red, b.get("B000")?.green, b.get("B000")?.blue, b.get("B000")?.teamColor], [10, undefined, 20, 3]);
  const t = withObjectArt(skins, [{ kind: "w3t", original: [{ base: "I000", mods: [{ field: "iclg", value: 7 }] }] }]);
  assert.equal(t.get("I000")?.green, 7);
});

test("each instance of a model takes a start moment of its own, stable at every load, in one batch however many", async () => {
  const seqs: [string, number, number][] = [["Stand", 0, 1000], ["Walk", 2000, 3000]];
  const phasesOf = async () => {
    const loader = new ObjectLoader(fakeGl(), () => Promise.resolve(mdxOfSequences(seqs)), () => {});
    const out = await loader.load("units", guys(60), new Map([["hfoo", unit]]), () => 0);
    assert.equal(out.batches.length, 1, "instancing: one batch for the 60");
    return out.batches[0].instances.map((i) => i.phase);
  };
  const phases = await phasesOf();
  assert.deepEqual(await phasesOf(), phases, "the same at the next load");
  assert.ok(phases.every((p) => Number.isInteger(p) && p! >= 0 && p! < PHASES));
  assert.equal(new Set(phases).size, PHASES, "spread over every start moment");
  assert.deepEqual(phases, guys(60).map((p) => instancePhase(p.id, p.position[0], p.position[1])), "by type and place");
  // Control: another type at the same places takes other moments.
  assert.notDeepEqual(guys(60).map((p) => instancePhase("hkni", p.position[0], p.position[1])), phases);
});

test("phasesNamed: the phases a model's instances drawn name over all its lists, the first always", () => {
  const a = {}, b = {};
  const mask = (...phases: (number | undefined)[]) => ({ phases: phases.reduce<number>((m, p) => m | phaseBit(p), 1) });
  const named = phasesNamed([[{ gpu: a }, mask(3, undefined)], [{ gpu: b }, {}], [{ gpu: a }, mask(5, 99, -1)]]);
  assert.equal(named.get(a), 1 | (1 << 3) | (1 << 5), "out of range ones are left out (they stand in the first)");
  assert.equal(named.get(b), 1);
});

test("an instance's phase goes into its world matrix's element 3 of the instance buffer, its own matrix unchanged", () => {
  const uploads: Float32Array[] = [];
  const gl = new Proxy({} as Record<string, unknown>, {
    get: (_t, k) => (k === "bufferSubData" ? (_: unknown, __: unknown, data: Float32Array, from: number, n: number) => { uploads.push(data.slice(from, from + n)); }
      : typeof k === "string" && /^[A-Z_0-9]+$/.test(k) ? 1 : () => ({})),
  });
  const world = (x: number) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1]);
  const instances: ObjectInstance[] = [{ world: world(1), team: 0, phase: 5 }, { world: world(2), team: 0 }, { world: world(3), team: 1, phase: 2 }];
  const self = { gl, instanceBuffers: new Map(), instanceData: new Float32Array(16), gatherSeen: [], gatherWidened: [0, 0, 0, 0], underWater: () => false };
  const gather = (TerrainRenderer.prototype as unknown as { gatherInstances: (b: unknown, planes: null) => { phases?: number } }).gatherInstances;
  const list = gather.call(self, { instances } as unknown as ObjectBatch, null);
  assert.equal(list.phases, 1 | (1 << 5) | (1 << 2), "and the list says which phases it names");
  const data = uploads[0];
  assert.deepEqual([data[3], data[19], data[35]], [5, 0, 2], "phase 5, none (the first), 2: element 3 of each");
  assert.deepEqual([data[12], data[28], data[44]], [1, 2, 3], "the rest is the world matrix");
  assert.ok(instances.every((i) => i.world[3] === 0), "the instance's own matrix keeps its 0");
});

test("a batch's instances in view go up in runs of one player colour; with none in view no buffer is made", () => {
  const uploads: Float32Array[] = [];
  let buffers = 0;
  const gl = new Proxy({} as Record<string, unknown>, {
    get: (_t, k) => (k === "bufferSubData" ? (_: unknown, __: unknown, data: Float32Array, from: number, n: number) => { uploads.push(data.slice(from, from + n)); }
      : k === "createBuffer" ? () => ({ id: buffers++ }) : typeof k === "string" && /^[A-Z_0-9]+$/.test(k) ? 1 : () => ({})),
  });
  const at = (x: number, team: number): ObjectInstance => ({ world: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, 0, 1]), team, sphere: [x, 0, 0, 1] });
  // Planes that keep x >= 0 (less the sphere's margin).
  const planes = new Float32Array(24);
  for (let p = 0; p < 24; p += 4) planes[p] = 1;
  const self = { gl, instanceBuffers: new Map(), instanceData: new Float32Array(16), gatherSeen: [], gatherWidened: [0, 0, 0, 0], underWater: () => false };
  const gather = (TerrainRenderer.prototype as unknown as { gatherInstances: (b: unknown, planes: Float32Array) => { buffer: unknown; runs: object[] } }).gatherInstances;
  const many = { instances: [at(1, 4), at(2, 0), at(-9000, 0), at(3, 4), at(4, 2), at(5, 0)] };
  assert.deepEqual(gather.call(self, many, planes).runs, [{ team: 4, first: 0, count: 2 }, { team: 0, first: 2, count: 2 }, { team: 2, first: 4, count: 1 }]);
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => uploads[0][i * 16 + 12]), [1, 3, 2, 5, 4]);
  // Fewer than the last call found: nothing of that one is left over.
  assert.deepEqual(gather.call(self, { instances: [at(7, 1)] }, planes).runs, [{ team: 1, first: 0, count: 1 }]);
  assert.deepEqual([uploads[1].length, uploads[1][12], buffers], [16, 7, 2]);
  const none = gather.call(self, { instances: [at(-9000, 0)] }, planes);
  assert.deepEqual([none.runs, none.buffer, buffers, uploads.length], [[], null, 2, 2]);
});

/** poseAnimated over these batches with stand-in models that note the clocks they are posed with; each list is a batch
 *  and the phases drawn of it. */
function poseScene() {
  const posed = new Map<string, (Clock | null)[]>();
  const gpu = (name: string, has = -1) => ({ model: { sequences: [{ name: "Stand", start: 0, end: 1000 }] }, props: [], variant: 0, phase: 0.5, room: 1, hasPhases: (mask: number) => (mask & ~has) === 0,
    posePhases: (c: (Clock | null)[]) => { assert.ok(!posed.has(name), `${name} posed once`); posed.set(name, c); } }) as unknown as ModelGpu;
  type List = [ObjectBatch, { phases: number }];
  const pose = (batches: ObjectBatch[], inView: List[], casting: List[] = [], view: object = {}) => {
    posed.clear();
    const animTime = (TerrainRenderer.prototype as unknown as { animTime: () => number }).animTime;
    const self = { animStart: performance.now(), heldAnimTime: null, animTime, previews: () => [], batches, groupShown: () => true, eye: () => [0, 0, 1000], target: [0, 0, 0], distance: 1000, renderDistance: 0, showEffects: true, ...view };
    (TerrainRenderer.prototype as unknown as { poseAnimated: (v: List[], c: List[]) => void }).poseAnimated.call(self, inView, casting);
    return posed;
  };
  return { gpu, pose };
}
const bits = (...phases: number[]) => ({ phases: phases.reduce((m, p) => m | (1 << p), 1) });

test("the placed models are posed at the moments their instances in view name, each model once", () => {
  const { gpu, pose } = poseScene();
  const tree = gpu("tree"), rock = gpu("rock");
  const batches = [{ group: "doodads", gpu: tree, instances: [{ phase: 2 }, { phase: 6 }, { phase: 7 }] }, { group: "doodads", gpu: tree, instances: [{ phase: 3 }] },
    { group: "doodads", gpu: rock, instances: [{}, {}] }] as unknown as ObjectBatch[];
  const posed = pose(batches, [[batches[0], bits(2, 6)], [batches[1], bits(3)], [batches[2], bits()]]);
  const tc = posed.get("tree")!;
  assert.deepEqual(tc.map((c) => c !== null), [true, false, true, true, false, false, true], "phases 0, 2, 3, 6; not 7, which none in view names");
  const frame = (k: number) => tc[k]!.frame;
  for (const k of [2, 3, 6]) {
    const d = (frame(k) - frame(0) + 1000) % 1000;
    assert.ok(Math.abs(d - k * 1000 / PHASES) < 1e-6, `phase ${k} is ${k}/${PHASES} of the Stand later`);
  }
  assert.equal(posed.get("rock")!.length, 1, "a model whose instances name no phase: posed once, as before");
});

test("a model that only casts into the view is posed when its last pose lacks a phase it casts in", () => {
  const { gpu, pose } = poseScene();
  const b = (g: ModelGpu) => ({ group: "doodads", gpu: g, instances: [{}] }) as unknown as ObjectBatch;
  const has = b(gpu("has", bits(1, 3).phases)), lacks = b(gpu("lacks", bits(1).phases)), seen = b(gpu("seen"));
  const posed = pose([has, lacks, seen], [[seen, bits(1)]], [[has, bits(3)], [lacks, bits(3)], [seen, bits(4)]]);
  assert.deepEqual([...posed.keys()], ["lacks", "seen"]);
  assert.deepEqual(posed.get("seen")!.map((c) => c !== null), [true, true, false, false, true], "one in view is posed in what it casts in too");
});

test("a model out of view is posed for its particles only where they are stepped", () => {
  const { gpu, pose } = poseScene();
  const at = (x: number) => { const world = new Float32Array(16); world[12] = x; return { world, sphere: [x, 0, 0, 10] }; };
  const fire = (name: string, x: number) => ({ group: "doodads", gpu: gpu(name), instances: [at(x)], effects: { classic: false } }) as unknown as ObjectBatch;
  // Stepped up to 2.5 times the camera's distance and 1024 from its target (drawParticles).
  const batches = [fire("near", 3500), fire("far", 3600)];
  assert.deepEqual([...pose(batches, []).keys()], ["near"]);
  assert.deepEqual([...pose(batches, [[batches[1], bits()]]).keys()], ["near", "far"], "in view: posed as ever");
  assert.deepEqual([...pose(batches, [], [], { renderDistance: 2000 }).keys()], [], "beyond the render distance");
  assert.deepEqual([...pose(batches, [], [], { showEffects: false }).keys()], [], "no particles shown");
});

test("ModelGpu: a phase not named is left out of the pose, and hasPhases says which the last pose made", () => {
  const model = parseMdx(mdxOfSequences([["Stand", 0, 1000]]));
  const key = (x: number) => [x, 0, 0];
  model.nodes = [{ name: "b", objectId: 0, parentId: -1, flags: 0, kind: "bone", translation: { interp: 1, globalSeq: -1, times: new Uint32Array([0, 1000]), values: new Float32Array([...key(0), ...key(100)]), size: 3 } }];
  const gpu = new ModelGpu(fakeGl(), model), at = (frame: number): Clock => ({ frame, seqStart: 0, seqEnd: 1000, time: frame });
  assert.equal(gpu.hasPhases(1), false, "never posed");
  gpu.posePhases([at(0), null, at(250)]);
  assert.equal(gpu.hasPhases(bits(2).phases), true);
  assert.equal(gpu.hasPhases(bits(1, 2).phases), false);
  assert.equal(gpu.hasPhases(bits(5).phases), false, "past its room");
  assert.equal(gpu.room, 3);
  gpu.posePhases([at(0), at(125), null]);
  assert.equal(gpu.hasPhases(bits(1).phases), true);
  assert.equal(gpu.hasPhases(bits(2).phases), false, "left as it was: not this moment's");
  assert.equal(gpu.posedMesh(2), gpu.posedMesh(0), "a click on one takes the first phase's shape");
});
