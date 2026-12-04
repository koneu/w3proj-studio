// PopcornFX effects on made-up data: the `.pkb` container (pkb.ts), an effect read out of it (effect.ts), its
// simulation and quads (sim.ts) and a model's emitters (instance.ts). The made-up effect is testasm.ts's miniEffect;
// the game's own files are in popcorn.game.test.ts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { mulberry32 } from "../../testhelpers/testutil";
import type { Model, PopcornEmitter } from "../mdx";
import { buildEffect, drawable, effectTextures, parseEffect, texturePath, type Curve, type Shape } from "./effect";
import { PopcornInstance, effectFile, guideAllows } from "./instance";
import { parsePkb } from "./pkb";
import { PopcornSim, UNIT, sampleCurve, sampleShape } from "./sim";
import { Asm, MINI, PkbWriter, miniEffect, reg, scriptRecord } from "./testasm";
import { TYPE } from "./vm";

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const at = (x: number, y: number, z: number) => { const m = IDENTITY.slice(); m.set([x, y, z], 12); return m; };
const EYE: [number, number, number] = [0, -1000, 0];
/** Thirty steps a second for `seconds`. */
const play = (sim: PopcornSim, seconds: number, m: Float32Array = IDENTITY) => { for (let i = 0; i < Math.round(seconds * 30); i++) sim.step(1 / 30, m, EYE); };

test("the container: records by class with their fields, strings, and references that find their record", () => {
  const pkb = parsePkb(miniEffect());
  assert.deepEqual(pkb.version, [2, 5, 1, 1]);
  assert.equal(pkb.classes.get("CLayerCompileCache"), 3);
  assert.equal(pkb.classes.get("CCompilerBlobCache"), 5);
  assert.equal(pkb.records.filter((r) => r?.partial).length, 0);
  const graph = pkb.records.find((r) => r?.cls === "CLayerGraphCompileCache")!;
  assert.equal((graph.f[2] as number[]).length, 3);
  assert.equal(pkb.records[(graph.f[2] as number[])[0] - 1]!.cls, "CLayerGraphCompileCache_LayerSlot");
});

test("an emitter scaled by half (the HD torch's node) halves the whole effect: its offsets and its quads' sizes", () => {
  const quadsOf = (scale: number) => {
    const sim = new PopcornSim(parseEffect(miniEffect()), mulberry32(1));
    sim.start();
    const m = at(300, 200, 100);
    m[0] = m[5] = m[10] = scale;
    play(sim, 1, m);
    return sim.quads(EYE)[0].quads;
  };
  const full = quadsOf(1), half = quadsOf(0.5);
  assert.ok(full.length > 0 && half.length === full.length, `${full.length} and ${half.length} floats`);
  for (let i = 0; i < full.length; i += 54) {
    const centre = (q: number[]) => [0, 1, 2].map((c) => (q[i + c] + q[i + 18 + c]) / 2);
    const size = (q: number[]) => Math.hypot(q[i + 9] - q[i], q[i + 10] - q[i + 1], q[i + 11] - q[i + 2]);
    const emitter = [300, 200, 100], f = centre(full), h = centre(half);
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(h[c] - emitter[c] - (f[c] - emitter[c]) / 2) < 1e-3, `offset ${f[c] - emitter[c]} whole, ${h[c] - emitter[c]} at half`);
    assert.ok(Math.abs(f[2] - emitter[2]) > 1, "the made-up effect's offset shows");
    assert.ok(Math.abs(size(half) - size(full) / 2) < 1e-3, `size ${size(full)} whole, ${size(half)} at half`);
  }
});

test("the container: a class it doesn't know is skipped, a field it doesn't know ends that record only", () => {
  const w = new PkbWriter();
  w.rec("CSomethingNew", [[0, "u", 1], [1, "a", [1, 2, 3]]]);
  w.rec("CLayerCompileCacheField", [[0, "u", w.str("Size")], [77, "u", 5], [1, "u", 9]]);
  w.rec("CLayerCompileCacheField", [[0, "u", w.str("Color")]]);
  const pkb = parsePkb(w.bytes);
  assert.equal(pkb.records[0], null);
  assert.deepEqual([pkb.records[1]!.partial, Object.keys(pkb.records[1]!.f)], [true, ["0"]]);
  assert.deepEqual([pkb.records[2]!.partial, pkb.strings[pkb.records[2]!.f[0] as number]], [false, "Color"]);
  assert.equal(pkb.classes.get("CSomethingNew"), 1);
});

test("the container: damage is refused with an Error or read; never anything else", () => {
  const good = miniEffect();
  assert.throws(() => parsePkb(new Uint8Array(0)), /too short/);
  const magic = good.slice(); magic[0] ^= 1;
  assert.throws(() => parsePkb(magic), /magic/);
  // A record that says it is longer than the file, and an array longer than its record.
  const big = good.slice(); new DataView(big.buffer).setUint32(0x24, 0x7fffffff, true);
  assert.throws(() => parsePkb(big), /record of 2147483647 bytes/);
  let refused = 0, read = 0;
  for (let cut = 0; cut < good.length; cut += 3) {
    try { parseEffect(good.subarray(0, cut)); read++; } catch (e) { assert.ok(e instanceof Error && /^pkb: /.test(e.message), `cut at ${cut}: ${e}`); refused++; }
  }
  assert.ok(refused > 100 && read === 0, `${refused} refused, ${read} read: the string table is at the end, so every cut loses it`);
  // Bytes flipped anywhere: an Error or an effect that can be stepped and drawn.
  const rnd = mulberry32(11);
  let ran = 0;
  for (let round = 0; round < 400; round++) {
    const b = good.slice();
    for (let k = 0; k < 1 + Math.floor(rnd() * 4); k++) b[Math.floor(rnd() * b.length)] = Math.floor(rnd() * 256);
    let effect;
    try { effect = parseEffect(b); } catch (e) { assert.ok(e instanceof Error, String(e)); continue; }
    const sim = new PopcornSim(effect, mulberry32(round));
    sim.start();
    play(sim, 0.5);
    for (const batch of sim.quads(EYE)) assert.equal(batch.quads.length % 54, 0);
    ran++;
  }
  assert.ok(ran > 100, `only ${ran} damaged copies were run`);
});

test("an effect out of the container: layers, the start, events to their layers, a renderer's inputs and picture", () => {
  const e = parseEffect(miniEffect());
  assert.deepEqual(e.warnings, []);
  assert.deepEqual(e.start, [0]);
  assert.deepEqual(e.layers.map((l) => l.fields.length), [2, 3, 5]);
  assert.deepEqual([...e.layers[0].outputs].map(([n, o]) => [n, o.targets]), [["Signal", [1]]]);
  assert.deepEqual([...e.layers[1].outputs].map(([n, o]) => [n, o.targets]), [["__e_Child", [2]]]);
  const r = e.layers[2].renderers[0];
  assert.deepEqual([r.kind, r.position, r.size, r.color, r.rotation, r.blend, r.mode, r.atlas], ["billboard", 2, 3, 4, -1, 0, 0, [1, 1]]);
  assert.equal(r.texture, "War3.w3mod:_HD.w3mod:Textures/FX/Made/Up.dds");
  assert.deepEqual(effectTextures(e), [r.texture]);
  assert.equal(drawable(e), true);
  // PopcornFX's own library pictures aren't in the game.
  assert.equal(texturePath("Popcorn/Textures/FX/Glow.tif"), "");
  assert.equal(texturePath("_DE.w3mod/Textures/FX/UI/A.b.tif"), "War3.w3mod:_DE.w3mod:Textures/FX/UI/A.b.dds");
});

test("a layer whose script can't be decoded is left out, the others run", () => {
  const w = new PkbWriter();
  const bad = new Asm();
  bad.raw(0x99, 1, 2, 3);
  const broken = w.rec("CLayerCompileCache", [[9, "u", scriptRecord(w, bad, [])]]);
  const fine = new Asm();
  fine.store(fine.constant(TYPE.float, 3), 0);
  const ok = w.rec("CLayerCompileCache", [[2, "a", [w.rec("CLayerCompileCacheField", [[0, "u", w.str("Size")]])]], [9, "u", scriptRecord(w, fine, [["Size", "float"]])]]);
  const slot = (l: number) => w.rec("CLayerGraphCompileCache_LayerSlot", [[0, "u", l]]);
  w.rec("CLayerGraphCompileCache", [[2, "a", [slot(broken), slot(ok)]], [3, "a", [w.rec("CLayerGraphCompileCache_EventSlot", [[1, "i", 0xffffffff], [2, "a", [0, 1]]])]]]);
  const e = buildEffect(parsePkb(w.bytes));
  assert.deepEqual(e.layers.map((l) => l.broken), [true, false]);
  assert.match(e.warnings[0], /layer 0: popcorn script: unknown opcode 0x99/);
  const sim = new PopcornSim(e);
  sim.start();
  play(sim, 0.1);
  assert.equal(sim.count, 1);
  assert.deepEqual(sim.errors, []);
});

test("the made-up effect runs: its rate, its lifetime, where its particles are, what they look like", () => {
  const sim = new PopcornSim(parseEffect(miniEffect()), mulberry32(1));
  sim.start();
  const emitter = at(300, 200, 100);
  play(sim, 2, emitter);
  assert.deepEqual(sim.errors, []);
  // The emitter particle and `rate × life` sparks (one more or less at the step's edges).
  const sparks = sim.count - 1, expected = MINI.rate * MINI.life;
  assert.ok(Math.abs(sparks - expected) <= 1, `${sparks} sparks, expected about ${expected}`);
  const batches = sim.quads(EYE);
  assert.equal(batches.length, 1);
  assert.deepEqual([batches[0].texture, batches[0].filter], ["War3.w3mod:_HD.w3mod:Textures/FX/Made/Up.dds", 1]);
  const q = batches[0].quads;
  assert.equal(q.length, sparks * 54);
  for (let i = 0; i < q.length; i += 54) {
    // The quad's centre is the emitter plus the effect's offset in the game's units; its half-size the particle's.
    const cx = (q[i] + q[i + 18]) / 2, cy = (q[i + 1] + q[i + 19]) / 2, cz = (q[i + 2] + q[i + 20]) / 2;
    assert.ok(Math.abs(cx - (300 + MINI.offset[0] * UNIT)) < 1e-3 && Math.abs(cy - (200 + MINI.offset[1] * UNIT)) < 1e-3 && Math.abs(cz - (100 + MINI.offset[2] * UNIT)) < 1e-3, `centre ${cx}, ${cy}, ${cz}`);
    const half = Math.hypot(q[i + 9] - q[i], q[i + 10] - q[i + 1], q[i + 11] - q[i + 2]) / 2;
    assert.ok(half > 0 && half <= MINI.size * UNIT + 1e-3, `half-size ${half}`);
    assert.deepEqual(q.slice(i + 5, i + 9).map((x) => Math.fround(x)), MINI.colour.map((x) => Math.fround(x)));
  }
  // Stopped: the emitter ends itself, the sparks live out their half second, nothing new comes.
  sim.stop();
  play(sim, 0.2, emitter);
  assert.ok(sim.count > 0 && sim.count < sparks + 1);
  play(sim, 0.5, emitter);
  assert.equal(sim.count, 0);
  assert.deepEqual(sim.quads(EYE), []);
  // And again from the start.
  sim.start();
  play(sim, 1, emitter);
  assert.ok(Math.abs(sim.count - 1 - expected) <= 1);
});

test("the emitter's turn carries a particle's place; the rate follows the step, not the frame count", () => {
  // A quarter turn about z: the effect's x becomes the world's y.
  const turned = new Float32Array([0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const w = new PkbWriter();
  const a = new Asm();
  a.store(a.call(0, -1, reg(0, TYPE.float3), a.constant(TYPE.float3, 2, 0, 0), a.constant(TYPE.int, 19), reg(9, TYPE.ptr)), 0);
  a.store(a.call(1, -1, reg(1, TYPE.float3), a.constant(TYPE.float3, 2, 0, 0), a.constant(TYPE.int, 17), reg(9, TYPE.ptr)), 1);
  const field = (n: string) => w.rec("CLayerCompileCacheField", [[0, "u", w.str(n)]]);
  const layer = w.rec("CLayerCompileCache", [[2, "a", [field("Turned"), field("Moved")]], [9, "u", scriptRecord(w, a, [["Turned", "float3"], ["Moved", "float3"]], [["xform_l2w_f_masked", -1], ["xform_l2w_f_masked", -1]])]]);
  w.rec("CLayerGraphCompileCache", [[2, "a", [w.rec("CLayerGraphCompileCache_LayerSlot", [[0, "u", layer]])]], [3, "a", [w.rec("CLayerGraphCompileCache_EventSlot", [[1, "i", 0xffffffff], [2, "a", [0]]])]]]);
  const sim = new PopcornSim(parseEffect(w.bytes));
  sim.start();
  turned.set([500, 0, 0], 12);
  sim.step(0.1, turned, EYE);
  const f = (sim as unknown as { layers: { parts: { f: Float64Array }[] }[] }).layers[0].parts[0].f;
  // Mask 19 turns and moves, 17 only moves; the emitter's 500 units are 5 of the effect's.
  assert.deepEqual([...f.subarray(0, 3)].map((x) => +x.toFixed(6)), [5, 2, 0]);
  assert.deepEqual([...f.subarray(4, 7)].map((x) => +x.toFixed(6)), [7, 0, 0]);

  const counts = [10, 60].map((fps) => {
    const s = new PopcornSim(parseEffect(miniEffect()), mulberry32(3));
    s.start();
    for (let i = 0; i < fps * 3; i++) s.step(1 / fps, IDENTITY, EYE);
    return s.count - 1;
  });
  assert.ok(Math.abs(counts[0] - counts[1]) <= 1, `sparks at 10 and 60 steps a second: ${counts}`);
});

test("curves: held outside their keys, straight or Hermite between them", () => {
  const line: Curve = { kind: "curve", dim: 1, times: [0, 0.5, 1], values: [0, 10, 4], tangents: null };
  const v = (c: Curve, t: number) => { const out = [0, 0, 0, 0]; sampleCurve(c, t, out); return out.slice(0, c.dim); };
  assert.deepEqual([v(line, -1), v(line, 0.25), v(line, 0.5), v(line, 0.75), v(line, 2)], [[0], [5], [10], [7], [4]]);
  // Slopes are stored times the segment's length: 0 out of the first key and 2 into the last make an ease-in.
  const ease: Curve = { kind: "curve", dim: 1, times: [0, 1], values: [0, 1], tangents: [0, 0, 2, 2] };
  assert.equal(v(ease, 0.5)[0], 0.25);
  // Two values a key: per key the incoming slopes of all, then the outgoing.
  const two: Curve = { kind: "curve", dim: 2, times: [0, 1], values: [0, 0, 1, 1], tangents: [9, 9, 0, 1, 2, 1, 9, 9] };
  assert.deepEqual(v(two, 0.5), [0.25, 0.5]);
});

test("shapes: points inside their size, authored y up and handed out z up", () => {
  const rnd = mulberry32(5);
  const base = { kind: "shape" as const, position: [0, 0, 0], euler: [0, 0, 0], box: [1, 1, 1], radius: 1, innerRadius: 0, height: 0, scale: [1, 1, 1] };
  const box: Shape = { ...base, type: 0, box: [2, 6, 4], position: [0, 10, 0] };
  for (let i = 0; i < 200; i++) {
    const [x, y, z] = sampleShape(box, rnd);
    // Authored (x, y, z) is (x, -z, y): the box's height of 6 and its lift of 10 are along z.
    assert.ok(Math.abs(x) <= 1 && Math.abs(y) <= 2 && z >= 7 && z <= 13, `${x}, ${y}, ${z}`);
  }
  const shell: Shape = { ...base, type: 1, radius: 3, innerRadius: 2 };
  for (let i = 0; i < 200; i++) { const r = Math.hypot(...sampleShape(shell, rnd)); assert.ok(r >= 2 - 1e-9 && r <= 3 + 1e-9, `radius ${r}`); }
  const disc: Shape = { ...base, type: 3, radius: 0.5 };
  for (let i = 0; i < 200; i++) { const [x, y, z] = sampleShape(disc, rnd); assert.ok(Math.hypot(x, y) <= 0.5 + 1e-9 && Math.abs(z) < 1e-12, `${x}, ${y}, ${z}`); }
});

test("an emitter's guide: an animation's own entry over Always, however Always is spelt", () => {
  assert.equal(guideAllows("Always=on, Death=off, Decay=off", "Stand"), true);
  assert.equal(guideAllows("Always=on, Death=off, Decay=off", "Death"), false);
  assert.equal(guideAllows("Always=on, Death=off", "Death - 2"), false);
  assert.equal(guideAllows("Always=off, Birth=on", "Stand - 1"), false);
  assert.equal(guideAllows("Always=off, Birth=on", "Birth"), true);
  assert.equal(guideAllows("always=On", "Stand"), true);
  assert.equal(guideAllows("Alwyas=off", "Stand"), false);
  assert.equal(guideAllows(" Allways = off ,Stand Work=on", "Stand Work Gold"), true);
  assert.equal(guideAllows("Stand=off, Stand Work=on", "Stand Work"), true);
  assert.equal(guideAllows("", "Stand"), true);
  assert.equal(guideAllows("nonsense", "Stand"), true);
});

test("an emitter's effect file: .pkfx is stored as .pkb; a folder or nothing is no file", () => {
  assert.equal(effectFile("Abilities\\Spells\\Human\\A\\B.pkfx"), "Abilities/Spells/Human/A/B.pkb");
  assert.equal(effectFile("x/y.PKFX "), "x/y.pkb");
  assert.equal(effectFile("Abilities\\Spells\\Human\\A"), "");
  assert.equal(effectFile(""), "");
});

/** A model with one PopcornFX emitter at node 0 (pivot 10, 20, 30) and the animations Stand and Death. */
function emitterModel(over: Partial<PopcornEmitter> = {}): Model {
  const node = { name: "fx", objectId: 0, parentId: -1, flags: 0x1000, kind: "corn" };
  const emitter = { node, lifeSpan: 1, emissionRate: 1, speed: 1, color: [1, 1, 1], alpha: 1, replaceableId: 0, path: "a.pkfx", guide: "Always=on, Death=off", ...over };
  return {
    sequences: [{ name: "Stand", start: 0, end: 1000 }, { name: "Death", start: 2000, end: 3000 }], globalSequences: [], pivots: new Float32Array([10, 20, 30]),
    popcorn: [emitter],
  } as unknown as Model;
}

test("an effect whose script reads Game.Scale on an object placed at scale 2 is scaled once, not twice", () => {
  /** The largest quad's size after a second, of an instance placed at `scale`. */
  const largest = (sizeByScale: boolean, scale: number) => {
    const inst = new PopcornInstance(emitterModel(), [parseEffect(miniEffect({ sizeByScale }))], mulberry32(2));
    const world = at(1000, 0, 0);
    world[0] = world[5] = world[10] = scale;
    for (let i = 0; i < 30; i++) inst.step(1 / 30, { frame: i * 33, seqStart: 0, seqEnd: 1000, time: i * 33 }, [IDENTITY], world, EYE);
    const q = inst.quads(EYE)[0].quads;
    let most = 0;
    for (let i = 0; i < q.length; i += 54) most = Math.max(most, Math.hypot(q[i + 9] - q[i], q[i + 10] - q[i + 1], q[i + 11] - q[i + 2]));
    return most;
  };
  const plain = largest(false, 1);
  assert.ok(plain > 0);
  // Control: the whole effect follows the placed scale.
  assert.ok(Math.abs(largest(false, 2) / plain - 2) < 0.02, `plain effect ${largest(false, 2) / plain}x`);
  // A script that multiplies by Game.Scale sees 1: the effect is already as large as its emitter.
  assert.ok(Math.abs(largest(true, 1) / plain - 1) < 0.02, `reader at 1: ${largest(true, 1) / plain}x`);
  assert.ok(Math.abs(largest(true, 2) / plain - 2) < 0.02, `reader at 2: ${largest(true, 2) / plain}x (4 is scaled twice)`);
});

test("a model's emitter: runs in the animations its guide allows, at its node's pivot, and stops in the others", () => {
  const inst = new PopcornInstance(emitterModel(), [parseEffect(miniEffect())], mulberry32(2));
  const stand = (frame: number) => ({ frame, seqStart: 0, seqEnd: 1000, time: frame });
  const death = (frame: number) => ({ frame, seqStart: 2000, seqEnd: 3000, time: frame });
  const world = at(1000, 0, 0);
  for (let i = 0; i < 30; i++) inst.step(1 / 30, stand(i * 33), [IDENTITY], world, EYE);
  const running = inst.count;
  assert.ok(running >= 5, `${running} particles in Stand`);
  const q = inst.quads(EYE)[0].quads;
  // World 1000 + pivot 10, pivot 20, pivot 30 + the effect's offset.
  assert.ok(Math.abs((q[0] + q[18]) / 2 - 1010) < 1e-3 && Math.abs((q[1] + q[19]) / 2 - 20) < 1e-3 && Math.abs((q[2] + q[20]) / 2 - (30 + MINI.offset[2] * UNIT)) < 1e-3);
  for (let i = 0; i < 30; i++) inst.step(1 / 30, death(2000 + i * 33), [IDENTITY], world, EYE);
  assert.equal(inst.count, 0, "Death=off: the effect was stopped and its particles ended");
  for (let i = 0; i < 30; i++) inst.step(1 / 30, stand(i * 33), [IDENTITY], world, EYE);
  assert.ok(inst.count >= 5, "back in Stand it starts again");
  assert.deepEqual(inst.errors, []);
});

test("a model's emitter: its emission rate reaches the effect; without an effect it is nothing", () => {
  // An effect whose only script stores the attribute.
  const w = new PkbWriter();
  const a = new Asm();
  a.store(a.load(reg(0), 1), 0);
  const layer = w.rec("CLayerCompileCache", [[2, "a", [w.rec("CLayerCompileCacheField", [[0, "u", w.str("Rate")]])]], [9, "u", scriptRecord(w, a, [["Rate", "float"], ["__a_Game.EmissionRateMultiplier", "float"]])]]);
  w.rec("CLayerGraphCompileCache", [[2, "a", [w.rec("CLayerGraphCompileCache_LayerSlot", [[0, "u", layer]])]], [3, "a", [w.rec("CLayerGraphCompileCache_EventSlot", [[1, "i", 0xffffffff], [2, "a", [0]]])]]]);
  const rateOf = (over: Partial<PopcornEmitter>) => {
    const inst = new PopcornInstance(emitterModel(over), [parseEffect(w.bytes)]);
    inst.step(0.1, { frame: 0, seqStart: 0, seqEnd: 1000, time: 0 }, [IDENTITY], IDENTITY, EYE);
    return (inst as unknown as { states: { sim: { layers: { parts: { f: Float64Array }[] }[] } }[] }).states[0].sim.layers[0].parts[0].f[0];
  };
  assert.equal(rateOf({ emissionRate: 2.5 }), 2.5);
  // 0 without a track is "not set" in the game's models.
  assert.equal(rateOf({ emissionRate: 0 }), 1);
  const none = new PopcornInstance(emitterModel(), [null]);
  none.step(0.1, { frame: 0, seqStart: 0, seqEnd: 1000, time: 0 }, [IDENTITY], IDENTITY, EYE);
  assert.deepEqual([none.count, none.quads(EYE)], [0, []]);
});

test("SoftParticles: reads SoftnessDistance only when enabled, scales with emitter unit, and separates batches", () => {
  const onBytes = new Uint8Array(16).fill(255);
  const fBytes = (x: number) => {
    const out = new Uint8Array(16);
    new DataView(out.buffer).setFloat32(0, x, true);
    return out;
  };
  const makeRendererEffect = (specs: { on: boolean; dist?: number }[]) => {
    const w = new PkbWriter();
    const a = new Asm();
    a.store(a.constant(TYPE.float3, 0, 0, 0), 0);
    a.store(a.constant(TYPE.float, 1), 1);
    const field = (n: string) => w.rec("CLayerCompileCacheField", [[0, "u", w.str(n)]]);
    const input = (which: number, f: number) => w.rec("CLayerCompileCacheRendererParticleInput", [[0, "u", which], [1, "u", f]]);
    const renderers = specs.map(({ on, dist }) => {
      const props = [
        w.rec("CLayerCompileCacheRendererProperty", [[0, "u", w.str("GeometryBillboard")], [2, "x", onBytes]]),
        w.rec("CLayerCompileCacheRendererProperty", [[0, "u", w.str("Diffuse.DiffuseMap")], [1, "u", 12], [3, "u", w.str(MINI.texture)]]),
      ];
      if (on) props.push(w.rec("CLayerCompileCacheRendererProperty", [[0, "u", w.str("SoftParticles")], [2, "x", onBytes]]));
      if (dist !== undefined) props.push(w.rec("CLayerCompileCacheRendererProperty", [[0, "u", w.str("SoftParticles.SoftnessDistance")], [1, "u", 7], [2, "x", fBytes(dist)]]));
      return w.rec("CLayerCompileCacheRenderer", [[1, "a", [input(0, 0), input(1, 1)]], [2, "a", props]]);
    });
    const layer = w.rec("CLayerCompileCache", [
      [2, "a", [field("Position"), field("Size")]],
      [8, "a", renderers],
      [9, "u", scriptRecord(w, a, [["Position", "float3"], ["Size", "float"]])],
    ]);
    w.rec("CLayerGraphCompileCache", [
      [2, "a", [w.rec("CLayerGraphCompileCache_LayerSlot", [[0, "u", layer]])]],
      [3, "a", [w.rec("CLayerGraphCompileCache_EventSlot", [[1, "i", 0xffffffff], [2, "a", [0]]])]],
    ]);
    return parseEffect(w.bytes);
  };

  const eff = makeRendererEffect([{ on: true, dist: 0.3 }, { on: false, dist: 0.3 }, { on: true }]);
  const softs = eff.layers[0].renderers.map((r) => r.softness);
  assert.ok(Math.abs(softs[0] - Math.fround(0.3)) < 1e-6);
  assert.equal(softs[1], 0);
  assert.equal(softs[2], 1);

  const sim = new PopcornSim(eff);
  sim.start();
  const half = IDENTITY.slice();
  half[0] = half[5] = half[10] = 0.5;
  sim.step(0.1, half, EYE);
  const batches = sim.quads(EYE);
  assert.equal(batches.length, 3);
  assert.equal(batches.find((b) => b.softness === undefined) !== undefined, true);
  assert.ok(batches.some((b) => Math.abs((b.softness ?? 0) - Math.fround(0.3) * UNIT) < 1e-4));
  assert.ok(batches.some((b) => Math.abs((b.softness ?? 0) - UNIT) < 1e-4));
});
