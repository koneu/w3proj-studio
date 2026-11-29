import assert from "node:assert/strict";
import { test } from "node:test";
import { animationSlot, animationVariants, instanceSeed, PHASES, splitByAnimation } from "./animvariety";
import { ObjectLoader, paintOf, plainSkin, variationColors, withObjectArt, type Placed, type Skin } from "./objects";
import { standClock } from "../../lib/model/renderer";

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

test("instances of a model with several Stands are drawn in different variants and from different moments, the same at every load", async () => {
  const seqs: [string, number, number][] = [["Stand", 0, 1000], ["Stand - 2", 2000, 3000], ["Stand - 3", 4000, 5000]];
  const load = async () => {
    const loader = new ObjectLoader(fakeGl(), () => Promise.resolve(mdxOfSequences(seqs)), () => {});
    return loader.load("units", guys(50), new Map([["hfoo", unit]]), () => 0);
  };
  const out = await load();
  const looks = out.batches.map((b) => `${b.gpu.variant}@${b.gpu.phase}`);
  assert.equal(new Set(looks).size, out.batches.length, "a batch per variant and moment");
  assert.ok(new Set(out.batches.map((b) => b.gpu.variant)).size === 3);
  assert.ok(new Set(out.batches.map((b) => b.gpu.phase)).size === PHASES);
  assert.equal(out.batches.reduce((n, b) => n + b.instances.length, 0), 50, "every instance is drawn once");
  for (const b of out.batches) assert.equal(standClock(b.gpu.model, [], b.gpu.variant).seqStart, [0, 2000, 4000][b.gpu.variant]);
  // Stable: the same placements land in the same batches.
  const again = await load();
  const where = (o: typeof out) => new Map(o.batches.flatMap((b) => b.instances.map((i) => [i.pick!.index, `${b.gpu.variant}@${b.gpu.phase}`] as const)));
  assert.deepEqual([...where(again)], [...where(out)]);
  // Control: one still Stand keeps a single batch.
  const plain = new ObjectLoader(fakeGl(), () => Promise.resolve(mdxOfSequences([["Stand", 0, 1000]])), () => {});
  assert.equal((await plain.load("units", guys(50), new Map([["hfoo", unit]]), () => 0)).batches.length, 1);
});

test("splitByAnimation puts an instance without a seed in the first variant", () => {
  const g = splitByAnimation([{}, { seed: 0 }], 3);
  assert.equal(g.length, 1);
  assert.equal(g[0].items.length, 2);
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

test("a destructable's and an item's colour fields, and the tinting fields of a unit, are read from the map's object data", () => {
  const skins = new Map([["B000", plainSkin("w3b", "D\\B")], ["I000", plainSkin("w3t", "I\\I")]]);
  const b = withObjectArt(skins, [{ kind: "w3b", original: [{ base: "B000", mods: [{ field: "bvcr", value: 10 }, { field: "bvcb", value: 20 }, { field: "btco", value: 3 }] }] }]);
  assert.deepEqual([b.get("B000")?.red, b.get("B000")?.green, b.get("B000")?.blue, b.get("B000")?.teamColor], [10, undefined, 20, 3]);
  const t = withObjectArt(skins, [{ kind: "w3t", original: [{ base: "I000", mods: [{ field: "iclg", value: 7 }] }] }]);
  assert.equal(t.get("I000")?.green, 7);
});
