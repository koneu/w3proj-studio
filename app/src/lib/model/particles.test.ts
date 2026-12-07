import assert from "node:assert/strict";
import { test } from "node:test";
import type { Model, ParticleEmitter2, Track } from "./mdx";
import { particleDensity, ParticleInstance, ParticleRenderer, SOFT_DEPTH_UNIT, softFade, spriteCell, tailQuad, type SpriteItem } from "./particles";
import { Quads } from "./quads";
import { mat4, poseNodes, type Clock } from "./renderer";

/** A model with one emitter at (0, 0, 100) shooting straight up. */
function model(over: Partial<ParticleEmitter2> = {}): Model {
  const node = { name: "Fire", objectId: 0, parentId: -1, flags: 0, kind: "pre2" };
  const e: ParticleEmitter2 = {
    node, speed: 100, variation: 0, latitude: 0, gravity: 0, lifespan: 1, emissionRate: 10, width: 0, length: 0,
    filterMode: 1, rows: 1, columns: 1, headOrTail: 0, tailLength: 1, time: 0.5,
    segmentColor: [[1, 1, 1], [1, 1, 1], [1, 1, 1]], segmentAlpha: [255, 255, 0], segmentScaling: [10, 10, 10],
    headIntervals: [0, 0, 1], headDecayIntervals: [0, 0, 1], tailIntervals: [0, 0, 1], tailDecayIntervals: [0, 0, 1],
    textureId: 0, squirt: false, priorityPlane: 0, replaceableId: 0, ...over,
  };
  return {
    version: 800, name: "test", extent: { radius: 0, min: [0, 0, 0], max: [0, 0, 0] },
    sequences: [{ name: "Stand", start: 0, end: 1000, moveSpeed: 0, flags: 0, rarity: 0, extent: { radius: 0, min: [0, 0, 0], max: [0, 0, 0] } }],
    globalSequences: [], textures: [], materials: [], geosets: [], geosetAnims: [], nodes: [node],
    pivots: new Float32Array([0, 0, 100]), particleEmitters2: [e], ribbons: [], textureAnims: [], skipped: [], warnings: [],
  };
}
const clock: Clock = { frame: 0, seqStart: 0, seqEnd: 1000, time: 0 };
const track = (times: number[], values: number[]): Track => ({ interp: 0, globalSeq: -1, times: new Uint32Array(times), values: new Float32Array(values), size: 1 });

/** Steps `n` times by `dt` at a standing pose (instance at the origin). */
function run(m: Model, n: number, dt: number, c: Clock = clock) {
  const p = new ParticleInstance(m, () => 0.5);
  const nodes = poseNodes(m, c);
  for (let i = 0; i < n; i++) p.step(dt, c, nodes, mat4.identity());
  return p;
}

test("emission rate: 10 per second spawn 10 in a second, each living its lifespan", () => {
  const p = run(model({ lifespan: 5 }), 10, 0.1);
  assert.equal(p.count, 10);
  // With a lifespan of 1 s the stream settles at rate × lifespan (steps exact in binary).
  assert.equal(run(model({ emissionRate: 8 }), 40, 0.125).count, 8);
});

test("particles start at the pivot, fly along +Z at their speed and fall with gravity", () => {
  const p = run(model({ emissionRate: 1, lifespan: 10 }), 1, 1);
  const first = p.emitters[0].particles[0];
  assert.deepEqual([first.x, first.y, first.z], [0, 0, 100]);
  assert.equal(first.vz, 100);
  const falling = run(model({ emissionRate: 1, lifespan: 10, gravity: 50 }), 3, 1).emitters[0].particles[0];
  // Spawned at the end of the first step, then 2 s of flight: v = 100 - 2·50, z = 100 + 100·2 - ½·50·2².
  assert.equal(falling.vz, 0);
  assert.equal(falling.z, 200);
});

/** A random stream that is the same every run (a linear congruential generator). */
const seeded = (seed: number) => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);

test("stepped half as often, the particles are the same: steady emission and exact flight (frames at 30 a second)", () => {
  // A fire: slow, spread, no gravity; a waterfall: fast, along a line, falling. Rates and steps exact in binary (64
  // and 32 steps a second stand for 60 and 30).
  const fire = model({ speed: 60, variation: 0.3, latitude: 20, width: 40, length: 40, emissionRate: 40, lifespan: 1.5 });
  const fall = model({ speed: 400, variation: 0.1, latitude: 5, width: 200, emissionRate: 96, lifespan: 2, gravity: 600 });
  for (const [name, m] of [["fire", fire], ["waterfall", fall]] as const) {
    const at = (steps: number) => {
      const p = new ParticleInstance(m, seeded(7));
      const nodes = poseNodes(m, clock);
      for (let i = 0; i < steps * 3; i++) p.step(1 / steps, clock, nodes, mat4.identity());
      return p.emitters[0].particles;
    };
    const often = at(64), half = at(32);
    assert.ok(often.length > 50, `${name}: a stream of ${often.length}`);
    assert.equal(half.length, often.length, `${name}: as many particles`);
    let worst = 0;
    often.forEach((p, i) => { const q = half[i]; worst = Math.max(worst, Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z), Math.abs(p.age - q.age)); });
    assert.ok(worst < 1e-6, `${name}: each particle where the other stepping has it (${worst} apart at most)`);
  }
});

test("visibility off stops emission; squirt emits a burst only when passing a key", () => {
  assert.equal(run(model({ visibilityTrack: track([0], [0]) }), 10, 0.1).count, 0);
  const squirt = model({ squirt: true, lifespan: 10, emissionRateTrack: track([500], [7]) });
  const p = new ParticleInstance(squirt, () => 0.5);
  const nodes = poseNodes(squirt, clock);
  for (const frame of [0, 400, 600, 800]) p.step(0.1, { ...clock, frame }, nodes, mat4.identity());
  assert.equal(p.count, 7);
});

test("a density below 1 lets that share of the steady emission out; a squirt's burst keeps its count", () => {
  const steady = model({ lifespan: 10 });
  const half = new ParticleInstance(steady, () => 0.5, undefined, 0.5);
  const nodes = poseNodes(steady, clock);
  for (let i = 0; i < 10; i++) half.step(0.1, clock, nodes, mat4.identity());
  assert.equal(half.count, 5);
  // Spaced by the halved rate: the first out flew twice as long as with the full rate when the next came.
  const [a, b] = half.emitters[0].particles;
  assert.equal(Math.round(a.z - b.z), 20);
  const squirt = model({ squirt: true, lifespan: 10, emissionRateTrack: track([500], [7]) });
  const p = new ParticleInstance(squirt, () => 0.5, undefined, 0.5);
  const sn = poseNodes(squirt, clock);
  for (const frame of [0, 400, 600]) p.step(0.1, { ...clock, frame }, sn, mat4.identity());
  assert.equal(p.count, 7);
});

test("particle detail: low, medium and high emit a quarter, half and all; anything else is medium", () => {
  assert.deepEqual(["low", "medium", "high"].map(particleDensity), [0.25, 0.5, 1]);
  for (const odd of [undefined, null, "", "ultra", 2, "toString"]) assert.equal(particleDensity(odd), 0.5, String(odd));
});

test("sprite cells walk through the interval, repeating `repeat` times", () => {
  assert.equal(spriteCell([0, 0, 1], 0.7), 0);
  assert.equal(spriteCell([0, 3, 1], 0), 0);
  assert.equal(spriteCell([0, 3, 1], 0.5), 2);
  assert.equal(spriteCell([0, 3, 1], 0.99), 3);
  assert.equal(spriteCell([10, 13, 2], 0.5), 10);
  assert.equal(spriteCell([10, 13, 2], 0.25), 12);
});

/** The model above with a ribbon at the emitter's node instead of particles. */
function ribbonModel(over: Partial<import("./mdx").RibbonEmitter> = {}): Model {
  const m = model();
  m.particleEmitters2 = [];
  m.ribbons = [{
    node: m.nodes[0], heightAbove: 10, heightBelow: 5, alpha: 1, color: [1, 0, 0], lifespan: 1, textureSlot: 0,
    emissionRate: 8, rows: 1, columns: 1, materialId: 0, gravity: 0, ...over,
  }];
  return m;
}

test("ribbons: a segment per emission, from heightAbove to heightBelow along the node's Y, aging out", () => {
  const p = run(ribbonModel(), 4, 0.125);
  const s = p.ribbons[0];
  assert.equal(s.segments.length, 4);
  assert.deepEqual(s.head, { a: [0, 10, 100], b: [0, -5, 100] });
  // The stream settles at rate × lifespan (8 per second, 1 s).
  assert.equal(run(ribbonModel(), 40, 0.125).ribbons[0].segments.length, 8);
  assert.deepEqual(s.color, [1, 0, 0, 1]);
});

test("ribbons: gravity pulls old segments down; hidden emitters stop and lose their head", () => {
  const falling = run(ribbonModel({ gravity: 100, emissionRate: 1, lifespan: 10 }), 3, 1).ribbons[0].segments[0];
  // Spawned in the first step, then two steps of 1 s: v = -200, z = 100 - 100 - 200.
  assert.equal(falling.vz, -200);
  assert.equal(falling.a[2], -200);
  const hidden = run(ribbonModel({ visibilityTrack: track([0], [0]) }), 10, 0.125).ribbons[0];
  assert.equal(hidden.segments.length, 0);
  assert.equal(hidden.head, null);
});

test("an emitter turned by a track on a global sequence of length 0 shoots along the held turn", () => {
  const m = model({ emissionRate: 1, lifespan: 10 });
  const s = Math.SQRT1_2;
  // A quarter turn about Y at key 3633 (outside every sequence): +Z becomes +X.
  m.globalSequences = [0];
  m.nodes[0].rotation = { interp: 0, globalSeq: 0, times: new Uint32Array([3633]), values: new Float32Array([0, s, 0, s]), size: 4 };
  const p = run(m, 1, 1).emitters[0].particles[0];
  assert.ok(Math.abs(p.vx - 100) < 1e-3 && Math.abs(p.vz) < 1e-3, `velocity ${p.vx}, ${p.vy}, ${p.vz}`);
  // Control: in a sequence of length 1000 the key is never reached, so the emitter stays upright.
  m.globalSequences = [1000];
  const up = run(m, 1, 1).emitters[0].particles[0];
  assert.ok(Math.abs(up.vz - 100) < 1e-3, "upright");
});

test("a weather's tail runs its texture's u from the drop up the streak, a scale wide; a model's v, twice the scale", () => {
  // A drop at the origin falling at 1200 with a 0.14 s tail (RLhr), seen from the side (+x); scale 1.5.
  const corners = (kind: string) => {
    const list = new Quads();
    tailQuad(list, { node: { name: "", objectId: 0, parentId: -1, flags: 0, kind }, tailLength: 0.14, rows: 1, columns: 1 }, [0, 0, 0], [0, 0, -1200], [1000, 0, 0], 1.5, 0, [1, 1, 1, 1]);
    const out = list.view();
    assert.equal(out.length, 6 * 9);
    return Array.from({ length: 6 }, (_, i) => ({ y: out[i * 9 + 1], z: out[i * 9 + 2], u: out[i * 9 + 3], v: out[i * 9 + 4] }));
  };
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-4;
  const rain = corners("weather");
  for (const c of rain) {
    // u: 0 at the drop (z 0), 1 at the tail's end 168 up; v across.
    assert.ok(near(c.u, c.z / 168), `u ${c.u} at z ${c.z}`);
    assert.ok(near(Math.abs(c.y), 0.75), `y ${c.y}`);
  }
  // v: one edge of the picture along each side.
  const vOf = (side: number) => new Set(rain.filter((c) => Math.sign(c.y) === side).map((c) => c.v));
  assert.deepEqual([[...vOf(1)].length, [...vOf(-1)].length], [1, 1]);
  assert.deepEqual(new Set([...vOf(1), ...vOf(-1)]), new Set([0, 1]));
  assert.ok(near(Math.max(...rain.map((c) => c.y)) - Math.min(...rain.map((c) => c.y)), 1.5), "a scale wide");
  // The control: a model's tail keeps its v along the streak, the scale to either side.
  const model = corners("pre2");
  assert.ok(near(Math.max(...model.map((c) => c.y)) - Math.min(...model.map((c) => c.y)), 3));
  for (const c of model) assert.ok(near(c.v, 1 - c.z / 168), `v ${c.v} at z ${c.z}`);
});

/** A ParticleRenderer, and the vertices its draws upload, a list per group. */
function uploading() {
  const uploads: number[][] = [];
  const base: Record<string, unknown> = { getExtension: () => null, getError: () => 0, getAttribLocation: () => 0, bufferData: (_t: number, data: Float32Array) => { uploads.push([...data]); } };
  const gl = new Proxy(base, {
    get: (t, k) => (k in t ? t[k as string] : typeof k === "string" && /^[A-Z_0-9]+$/.test(k) ? 1 : () => ({})),
  }) as unknown as WebGL2RenderingContext;
  return { renderer: new ParticleRenderer(gl), uploads };
}

test("a particle's quad faces the eye: its corners, texture cell and colour, through a model's matrix when it has one", () => {
  // One particle at (10, 20, 100) a quarter through its life, seen from along +y: right is +x seen from there.
  const modelSpace = 0x80000;
  for (const flags of [0, modelSpace]) {
    const m = model({ columns: 2, rows: 2, headIntervals: [3, 3, 1], segmentColor: [[0, 0.5, 1], [1, 0.5, 0], [0, 0, 0]], segmentScaling: [10, 30, 0] });
    m.particleEmitters2[0].node.flags = flags;
    const p = new ParticleInstance(m), world = new Float32Array([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 5, 0, 0, 1]);
    p.emitters[0].particles.push({ x: 10, y: 20, z: 100, vx: 0, vy: 0, vz: 1, age: 0.25 });
    const at = flags ? [25, 40, 200] : [10, 20, 100], { renderer, uploads } = uploading();
    for (let draw = 0; draw < 2; draw++) renderer.draw(mat4.identity(), [at[0], at[1] + 500, at[2]], [{ particles: p, textures: [null], world }]);
    assert.equal(uploads.length, 2);
    // Scale 20 halfway to the middle; the cell is the fourth of 2 by 2.
    const corner = (sx: number, sz: number) => [at[0] + sx * 20, at[1], at[2] + sz * 20, sx < 0 ? 1 : 0.5, sz > 0 ? 0.5 : 1, 0.5, 0.5, 0.5, 1];
    assert.deepEqual(uploads[0], [corner(1, -1), corner(-1, -1), corner(-1, 1), corner(1, -1), corner(-1, 1), corner(1, 1)].flat());
    assert.deepEqual(uploads[1], uploads[0], "the next draw starts its lists anew");
  }
});

test("quads of one picture go up in one list, the given arrays left as they were", () => {
  const quads = (v: number) => new Float32Array(54).fill(v), a = quads(1), b = quads(2), c = quads(3);
  const item = (...list: Float32Array[]): SpriteItem => ({ batches: list.map((q) => ({ texture: "a.dds", filter: 1, quads: q })), textures: new Map() });
  const { renderer, uploads } = uploading();
  renderer.draw(mat4.identity(), [0, 0, 0], [], null, [item(a, b), item(c)]);
  assert.deepEqual(uploads, [[...a, ...b, ...c]]);
  assert.deepEqual([a, b, c], [quads(1), quads(2), quads(3)]);
  renderer.draw(mat4.identity(), [0, 0, 0], [], null, [item(b)]);
  assert.deepEqual(uploads[1], [...b], "and nothing of the last draw");
});

test("Quads grows and keeps what it holds", () => {
  const q = new Quads(9);
  for (let i = 0; i < 5; i++) q.vertex(i, 1, 2, 3, 4, 5, 6, 7, 8);
  q.append([9, 9]);
  assert.equal(q.length, 47);
  assert.deepEqual([...q.view()], [...Array.from({ length: 5 }, (_, i) => [i, 1, 2, 3, 4, 5, 6, 7, 8]).flat(), 9, 9]);
});

/** The uLinear values a ParticleRenderer draw of these sprite items set, one per group drawn. */
function linearOf(sprites: SpriteItem[]): number[] {
  const floats: [string, number][] = [];
  const base: Record<string, unknown> = {
    getExtension: () => null, getError: () => 0, getAttribLocation: () => 0, NO_ERROR: 0, isContextLost: () => false,
    getUniformLocation: (_p: unknown, name: string) => name,
    uniform1f: (loc: string, v: number) => { floats.push([loc, v]); },
  };
  const gl = new Proxy(base, {
    get: (t, k) => (k in t ? t[k as string] : typeof k === "string" && /^[A-Z_0-9]+$/.test(k) ? 1 : () => ({})),
  }) as unknown as WebGL2RenderingContext;
  new ParticleRenderer(gl).draw(mat4.identity(), [0, 0, 0], [], null, sprites);
  return floats.filter(([n]) => n === "uLinear").map(([, v]) => v);
}

test("PopcornFX quads of an HD view keep their colours linear: additive and blended ones alike", () => {
  const quad = Array(54).fill(0);
  const batches = (filter: number) => [{ texture: "a.dds", filter, quads: [...quad] }];
  assert.deepEqual(linearOf([{ batches: batches(1), textures: new Map(), linear: true }]), [1]);
  // Blended: drawn for their light and again for what they let through.
  assert.deepEqual(linearOf([{ batches: batches(0), textures: new Map(), linear: true }]), [1, 1]);
  // Control: classic views and the model viewer keep the colours as they are.
  assert.deepEqual(linearOf([{ batches: batches(1), textures: new Map() }]), [0]);
  // One of each in one draw: two groups, not merged.
  assert.deepEqual(linearOf([{ batches: batches(1), textures: new Map(), linear: true }, { batches: batches(1), textures: new Map() }]).sort(), [0, 1]);
});

/** What a ParticleRenderer draw of these sprite items does, in order: "copy" (the picture into a texture), "clear r,g,b",
 *  "blend SRC DST", "mask r,g,b,a", "draw particles" or "draw <program>" (the composite: "curve" when its fragment
 *  shader brings the picture back before HD's curve), "depth on|off". */
function callsOf(sprites: SpriteItem[]): string[] {
  const log: string[] = [];
  const names: Record<number, string> = { 0: "ZERO", 1: "ONE", 0x302: "SRC_ALPHA", 0x303: "ONE_MINUS_SRC_ALPHA" };
  const sources = new Map<object, string>(), programs = new Map<object, string>();
  let program = "";
  const base: Record<string, unknown> = {
    getExtension: () => null, getError: () => 0, getAttribLocation: () => 0, NO_ERROR: 0, isContextLost: () => false,
    getParameter: () => new Float32Array([0.25, 0.5, 0.75, 1]), getShaderParameter: () => true, getProgramParameter: () => true,
    getUniformLocation: (_p: unknown, name: string) => name, drawingBufferWidth: 4, drawingBufferHeight: 4,
    ZERO: 0, ONE: 1, SRC_ALPHA: 0x302, ONE_MINUS_SRC_ALPHA: 0x303, DEPTH_TEST: 0xb71, BLEND: 0xbe2,
    createShader: () => ({}), createProgram: () => ({}),
    shaderSource: (s: object, src: string) => { sources.set(s, src); },
    attachShader: (p: object, s: object) => { programs.set(p, (programs.get(p) ?? "") + sources.get(s)); },
    useProgram: (p: object) => { const src = programs.get(p) ?? ""; program = src.includes("hdUncurve(srgbToLinear(scene))") ? "curve" : src.includes("uLinear") ? "particles" : "other"; },
    copyTexSubImage2D: () => { log.push("copy"); },
    clearColor: (r: number, g: number, b: number) => { log.push(`clear ${r},${g},${b}`); },
    blendFunc: (s: number, d: number) => { log.push(`blend ${names[s]} ${names[d]}`); },
    colorMask: (r: boolean, g: boolean, b: boolean, a: boolean) => { log.push(`mask ${[r, g, b, a].map(Number).join(",")}`); },
    enable: (cap: number) => { if (cap === 0xb71) log.push("depth on"); },
    disable: (cap: number) => { if (cap === 0xb71) log.push("depth off"); },
    drawArrays: () => { log.push(`draw ${program}`); },
    uniform1f: (loc: string, v: number) => { if (loc === "uKeepOn") log.push(`keep ${v}`); },
  };
  const gl = new Proxy(base, {
    get: (t, k) => (k in t ? t[k as string] : typeof k === "string" && /^[A-Z_0-9]+$/.test(k) ? 1 : () => ({})),
  }) as unknown as WebGL2RenderingContext;
  new ParticleRenderer(gl).draw(mat4.identity(), [0, 0, 0], [], null, sprites);
  return log;
}

test("HD's PopcornFX quads are blended with the picture before its curve (the torch's glow adds green and blue)", () => {
  const quad = Array(54).fill(0);
  const item = (filter: number, linear?: boolean): SpriteItem => ({ batches: [{ texture: "a.dds", filter, quads: [...quad] }], textures: new Map(), linear });
  // Additive: the picture copied, the quads' light added over black, copied, then the copies put together through the
  // curve (without the depth test), all of the picture kept (no blended quads: a Necropolis' effect alone turned the
  // whole view black when the composite read a 1-by-1 texture there), and the clear colour given back.
  const add = callsOf([item(1, true)]);
  assert.deepEqual(add.slice(add.indexOf("copy")), ["copy", "clear 0,0,0", "blend SRC_ALPHA ONE", "draw particles", "copy",
    "keep 0", "depth off", "draw curve", "depth on", "clear 0.25,0.5,0.75", "blend SRC_ALPHA ONE_MINUS_SRC_ALPHA"]);
  // Blended: mixed over black for its light, then multiplying white by its (1 - a) in red for what it lets through.
  const blend = callsOf([item(0, true)]);
  assert.deepEqual(blend.slice(blend.indexOf("copy")), ["copy", "clear 0,0,0", "blend SRC_ALPHA ONE_MINUS_SRC_ALPHA", "draw particles", "copy",
    "clear 1,1,1", "mask 1,0,0,0", "blend ZERO ONE_MINUS_SRC_ALPHA", "draw particles", "mask 1,1,1,1", "copy",
    "keep 1", "depth off", "draw curve", "depth on", "clear 0.25,0.5,0.75", "blend SRC_ALPHA ONE_MINUS_SRC_ALPHA"]);
  // Control: classic quads add onto the finished picture, nothing copied.
  const plain = callsOf([item(1)]);
  assert.ok(!plain.includes("copy") && !plain.includes("draw curve"), plain.join("; "));
  assert.ok(plain.includes("blend SRC_ALPHA ONE") && plain.includes("draw particles"));
});

test("softFade fades quadratically with eye-space distance in front of scene depth and stays 1 without softness", () => {
  const near = 10, far = 1000;
  // Convert an eye distance z back to [0, 1] depth buffer value for the test.
  const depthOf = (z: number) => ((far + near - (2 * near * far) / z) / (far - near) + 1) / 2;
  const sceneD = depthOf(200);
  assert.equal(softFade(sceneD, depthOf(250), near, far, 20), 0);
  assert.equal(softFade(sceneD, depthOf(200), near, far, 20), 0);
  assert.ok(Math.abs(softFade(sceneD, depthOf(190), near, far, 20) - 0.25) < 1e-6);
  assert.ok(Math.abs(softFade(sceneD, depthOf(150), near, far, 20) - 1) < 1e-6);
  assert.equal(softFade(sceneD, depthOf(200), near, far, 0), 1);
});

test("ParticleRenderer binds scene depth onto SOFT_DEPTH_UNIT, sets uSoftness per group, and unbinds it after draw", () => {
  const quad = Array(54).fill(0);
  const softValues: number[] = [];
  const depthBinds: unknown[] = [];
  let active = 0;
  const base: Record<string, unknown> = {
    getExtension: () => null, getError: () => 0, getAttribLocation: () => 0, NO_ERROR: 0, isContextLost: () => false,
    getParameter: () => new Float32Array([0, 0, 0, 1]), getShaderParameter: () => true, getProgramParameter: () => true,
    getUniformLocation: (_p: unknown, name: string) => name,
    TEXTURE0: 0x84c0,
    activeTexture: (unit: number) => { active = unit - 0x84c0; },
    bindTexture: (_t: number, tex: unknown) => { if (active === SOFT_DEPTH_UNIT) depthBinds.push(tex); },
    uniform1f: (loc: string, v: number) => { if (loc === "uSoftness") softValues.push(v); },
  };
  const gl = new Proxy(base, {
    get: (t, k) => (k in t ? t[k as string] : typeof k === "string" && /^[A-Z_0-9]+$/.test(k) ? 1 : () => ({})),
  }) as unknown as WebGL2RenderingContext;
  const depthTex = {} as WebGLTexture;
  const sprites: SpriteItem[] = [{
    batches: [
      { texture: "a.dds", filter: 1, quads: [...quad], softness: 15 },
      { texture: "a.dds", filter: 1, quads: [...quad] },
    ],
    textures: new Map(),
    linear: true,
  }];
  new ParticleRenderer(gl).draw(mat4.identity(), [0, 0, 0], [], null, sprites, { texture: depthTex, near: 10, far: 1000 });
  assert.deepEqual(softValues, [15, 0]);
  assert.deepEqual(depthBinds, [depthTex, null]);
});
