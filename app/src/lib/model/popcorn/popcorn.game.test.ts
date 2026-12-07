// PopcornFX effects of the game itself: what the reader and the interpreter make of real `.pkb` files, held against
// numbers read off their scripts by hand (docs/formats/popcornfx.md). Only numbers and field names are here, no bytes
// of the game's files. Skipped without the game (and the release CLI that reads it); the corpus tier needs it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { gameFiles } from "../../testhelpers/gamefiles";
import { mulberry32, skipOrFail } from "../../testhelpers/testutil";
import { parseMdx } from "../mdx";
import { drawable, effectTextures, parseEffect, type PopcornEffect } from "./effect";
import { PopcornInstance, effectFile, guideAllows } from "./instance";
import type { PopcornScene } from "./scene";
import { PopcornSim, UNIT } from "./sim";
import { PopcornWeather, WEATHER_SIZE } from "./weather";

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const EYE: [number, number, number] = [400, -400, 400];
const HD = "War3.w3mod:_HD.w3mod:";
const WHY = "no game or release CLI (.game-path, target/release/w3proj)";

const effectOf = (path: string): PopcornEffect | null => { const [f] = gameFiles([path]); return f ? parseEffect(f.bytes) : null; };
/** The effect after `seconds` at 30 steps a second, with a fixed dice. */
function played(effect: PopcornEffect, seconds: number) {
  const sim = new PopcornSim(effect, mulberry32(1));
  sim.start();
  for (let i = 0; i < Math.round(seconds * 30); i++) sim.step(1 / 30, IDENTITY, EYE);
  return sim;
}
/** A layer's particles as their fields by name (each a list of four lanes). */
function particles(sim: PopcornSim, layer: number): Record<string, number[]>[] {
  const l = (sim as unknown as { layers: { def: { fields: string[] }; parts: { f: Float64Array }[] }[] }).layers[layer];
  return l.parts.map((p) => Object.fromEntries(l.def.fields.map((name, i) => [name, [...p.f.subarray(i * 4, i * 4 + 4)]])));
}
/** Flat ground at `z` (game units) everywhere. */
const terrainSceneOf = (z: number): PopcornScene => ({ surfaceAt: () => z });
const fieldLike =(p: Record<string, number[]>, re: RegExp) => { const k = Object.keys(p).find((n) => re.test(n)); assert.ok(k, `no field ${re}`); return p[k]; };

test("the Boneyard's working glow: three a second, 0.8 s each, green, growing smaller", (ctx) => {
  const effect = effectOf(`${HD}Buildings/Undead/BoneYard/BoneYard_Working.pkb`);
  if (!effect) return skipOrFail(ctx, WHY);
  assert.deepEqual([effect.layers.length, effect.start, effect.warnings], [3, [0], []]);
  assert.deepEqual(effect.layers.map((l) => l.renderers.length), [0, 0, 1]);
  const r = effect.layers[2].renderers[0];
  assert.deepEqual([r.kind, r.blend, r.mode, r.atlas], ["billboard", 0, 0, [1, 1]]);
  const sim = played(effect, 4);
  assert.deepEqual(sim.errors, []);
  // The root has fired and gone; one emitter particle stays while the effect runs.
  assert.deepEqual([particles(sim, 0).length, particles(sim, 1).length], [0, 1]);
  const glows = particles(sim, 2);
  // 3 a second × 0.8 s.
  assert.ok(glows.length >= 2 && glows.length <= 3, `${glows.length} glows`);
  for (const p of glows) {
    assert.equal(p["self.invLife"][0], 1.25);
    const size = fieldLike(p, /__Size$/)[0], c = fieldLike(p, /__Color$/);
    // The size curve runs from 3.51 down to 0.68, times a factor of 0.8 to 1.1 drawn at birth.
    assert.ok(size > 0.68 * 0.8 - 0.01 && size < 3.51 * 1.1 + 0.01, `size ${size}`);
    assert.ok(c[1] > c[0] && c[1] > c[2] && c[3] > 0 && c[3] <= 1, `colour ${c}`);
    // Born inside a disc of radius 0.15 around the emitter, on its plane.
    const pos = fieldLike(p, /__Position$/);
    assert.ok(Math.hypot(pos[0], pos[1]) <= 0.15 + 1e-6 && Math.abs(pos[2]) < 1e-9, `position ${pos}`);
  }
  assert.equal(sim.quads(EYE).reduce((n, b) => n + b.quads.length / 54, 0), glows.length);
  // The effect stopped: the emitter ends itself, the glows live out.
  sim.stop();
  for (let i = 0; i < 30; i++) sim.step(1 / 30, IDENTITY, EYE);
  assert.equal(sim.count, 0);
});

test("the aura's ring on the ground: flat, 0.15 above the emitter, about 0.55 across, 2.5 s each", (ctx) => {
  const effect = effectOf(`${HD}Abilities/Spells/Other/GeneralAuraTarget/GeneralAuraTarget.pkb`);
  if (!effect) return skipOrFail(ctx, WHY);
  const ring = effect.layers.findIndex((l) => l.renderers.some((r) => r.mode === 5));
  assert.ok(ring > 0, "a layer drawn in the plane of its normal");
  const sim = played(effect, 6);
  assert.deepEqual(sim.errors, []);
  const rings = particles(sim, ring);
  // 0.6 a second × 2.5 s.
  assert.ok(rings.length >= 1 && rings.length <= 2, `${rings.length} rings`);
  for (const p of rings) {
    assert.equal(Math.fround(p["self.invLife"][0]), Math.fround(0.4));
    assert.deepEqual(fieldLike(p, /__Position$/).slice(0, 3).map((x) => +x.toFixed(4)), [0, 0, 0.15]);
    assert.deepEqual(fieldLike(p, /__NormalAxis$/).slice(0, 3), [0, 0, 1]);
    const size = fieldLike(p, /__Size$/)[0];
    assert.ok(size > 0.5 && size < 0.6, `size ${size}`);
  }
  // Drawn flat: every corner of a ring's quad at the same height, 15 game units up.
  const flat = sim.quads(EYE).flatMap((b) => [...b.quads].filter((_, i) => i % 9 === 2)).filter((z) => Math.abs(z - 0.15 * UNIT) < 1e-3);
  assert.ok(flat.length >= rings.length * 6, `${flat.length} corners at the ring's height`);
});

test("a torch fire (TH_Fire): fire from a flipbook, embers, smoke blended over it and a glow", (ctx) => {
  const effect = effectOf(`${HD}Doodads/LordaeronSummer/Props/TorchHuman/TH_Fire.pkb`);
  if (!effect) return skipOrFail(ctx, WHY);
  const drawn = effect.layers.flatMap((l) => l.renderers);
  assert.deepEqual(drawn.map((r) => [r.kind, r.blend, r.atlas.join("x"), r.textureId >= 0]),
    [["billboard", 0, "8x8", true], ["billboard", 0, "4x2", true], ["billboard", 2, "8x8", true], ["billboard", 0, "1x1", false]]);
  assert.equal(effectTextures(effect).length, 4);
  assert.ok(effectTextures(effect).every((t) => t.startsWith(HD) && t.endsWith(".dds")));
  const sim = played(effect, 3);
  assert.deepEqual(sim.errors, []);
  const batches = sim.quads(EYE);
  // Three additive pictures and the smoke's blended one.
  assert.deepEqual(batches.map((b) => b.filter).sort(), [0, 1, 1, 1]);
  for (const b of batches) {
    assert.ok(b.quads.length > 0 && b.quads.length % 54 === 0);
    assert.ok(b.quads.every(Number.isFinite), "every number of every vertex");
    // Flames, embers, smoke and glow stay over the torch: their centres within 0.2 of the effect's units beside it
    // and up to 1.5 above, none below.
    for (let i = 0; i < b.quads.length; i += 54) {
      const x = (b.quads[i] + b.quads[i + 18]) / 2, y = (b.quads[i + 1] + b.quads[i + 19]) / 2, z = (b.quads[i + 2] + b.quads[i + 20]) / 2;
      assert.ok(Math.hypot(x, y) < 0.2 * UNIT && z >= 0 && z < 1.5 * UNIT, `centre ${x}, ${y}, ${z}`);
    }
  }
  // A flipbook cell is an eighth of the picture.
  const fire = batches.find((b) => /Fire/.test(b.texture))!;
  assert.equal(Math.fround(Math.abs(fire.quads[9 + 3] - fire.quads[3])), Math.fround(1 / 8));
});

test("effects of every family read whole and run without a script failing", (ctx) => {
  const paths = [
    "War3.w3mod:Abilities/Spells/Human/StormBolt/StormBoltMissile.pkb",
    `${HD}Abilities/Spells/Human/Blizzard/BlizzardTarget.pkb`,
    `${HD}Abilities/Spells/Human/Thunderclap/ThunderclapTarget.pkb`,
    `${HD}Abilities/Spells/Orc/Shockwave/ShockwaveMissile.pkb`,
    `${HD}SharedFX/Building_Fire_Medium/Building_Fire_Medium.pkb`,
    "War3.w3mod:_DE.w3mod:Buildings/Human/AltarOfKings/AoK_Fire.pkb",
    `${HD}Environment/Weather/RainLightSplash.pkb`,
    "War3.w3mod:_DE.w3mod:Abilities/Ribbon/ChainLightning.pkb",
    "War3.w3mod:_DE.w3mod:SharedFX/Hero_Glow/HeroGlowMini.pkb",
    "War3.w3mod:_DE.w3mod:Abilities/Spells/Other/SelectionMarker/SelectionMarker.pkb",
  ];
  const files = gameFiles(paths);
  if (!files.length) return skipOrFail(ctx, WHY);
  // A path the game no longer has would leave its family unproven.
  assert.deepEqual(paths.filter((p) => !files.some((f) => f.name === p)), [], "files the game doesn't have");
  let scripts = 0, instructions = 0;
  for (const { name, bytes } of files) {
    const effect = parseEffect(bytes);
    assert.deepEqual(effect.warnings, [], name);
    assert.equal(drawable(effect), true, name);
    for (const l of effect.layers) for (const s of [l.init, l.evolve]) if (s) { scripts++; instructions += s.program.instrs.length; }
    const sim = played(effect, 2);
    assert.deepEqual(sim.errors, [], name);
    assert.ok(sim.count > 0, `${name}: nothing alive after two seconds`);
    for (const b of sim.quads(EYE)) assert.ok(b.quads.length % 54 === 0 && b.quads.every(Number.isFinite), name);
  }
  assert.ok(scripts > 150 && instructions > 2500, `${scripts} scripts, ${instructions} instructions`);
});

test("HD's light rain with splashes: drops that reach the ground splash on it; with nothing to hit, none do", (ctx) => {
  const effect = effectOf(`${HD}Environment/Weather/RainLightSplash.pkb`);
  if (!effect) return skipOrFail(ctx, WHY);
  // Layers: the root, the drops' emitter, the drops, the splash's ring, the emitter of its droplets, the droplets.
  assert.equal(effect.layers.length, 6);
  const rain = (scene: PopcornScene | null) => {
    const sim = new PopcornSim(effect, mulberry32(1));
    sim.scene = scene;
    // The drops start over the weather's tile centre, 1000 above a ground at 0 (the effect's 10).
    sim.setAttribute("Weather.TileCenter", [0, 0, 10]);
    sim.setAttribute("Weather.Size", [20, 20]);
    sim.start();
    for (let i = 0; i < 90; i++) sim.step(1 / 30, IDENTITY, EYE);
    assert.deepEqual(sim.errors, []);
    return sim;
  };
  const dry = rain(null);
  assert.ok(particles(dry, 2).length > 20, "drops fall");
  assert.deepEqual([3, 4, 5].map((l) => particles(dry, l).length), [0, 0, 0], "no splash without ground (the control)");
  const wet = rain(terrainSceneOf(0));
  const rings = particles(wet, 3), droplets = particles(wet, 5);
  assert.ok(rings.length >= 2 && droplets.length >= 4, `${rings.length} rings, ${droplets.length} droplets`);
  // A ring lies on the ground (within 15 game units of it, where the drop hit), inside the weather's area.
  for (const p of rings) {
    const pos = fieldLike(p, /__Position$/);
    assert.ok(pos[2] > -0.01 && pos[2] < 0.15 && Math.abs(pos[0]) <= 10 && Math.abs(pos[1]) <= 10, `ring at ${pos}`);
  }
  assert.ok(wet.quads(EYE).some((b) => /Shockwave/.test(b.texture)), "the rings are drawn");
});

test("HD weather around the camera: drops start the row's height over the ground, splash on it; a region's only while the camera is in it", (ctx) => {
  const effect = effectOf(`${HD}Environment/Weather/RainLightSplash.pkb`);
  if (!effect) return skipOrFail(ctx, WHY);
  const box = { left: 0, right: 4096, bottom: 0, top: 4096 };
  const sim = (w: PopcornWeather) => (w as unknown as { sims: PopcornSim[] }).sims[0];
  const run = (scene: PopcornScene | null, x = 1000, steps = 60, w = new PopcornWeather([effect], 768, mulberry32(3))) => {
    w.scene = scene;
    for (let i = 0; i < steps; i++) w.step(1 / 30, box, x, 1000, 200, EYE);
    assert.deepEqual(w.errors, []);
    return w;
  };
  const wet = run(terrainSceneOf(200));
  assert.equal(wet.running, true);
  const drops = particles(sim(wet), 2).map((p) => fieldLike(p, /Position/));
  assert.ok(drops.length >= 20, `${drops.length} drops`);
  // Born at 968 (2 + 7.68 in the effect's units) and falling, inside the square around the camera's target.
  for (const d of drops) assert.ok(d[2] <= 9.68 + 1e-6 && d[2] > 1.9 && Math.abs(d[0] - 10) <= WEATHER_SIZE / UNIT / 2 + 1e-6 && Math.abs(d[1] - 10) <= WEATHER_SIZE / UNIT / 2 + 1e-6, `drop at ${d}`);
  const rings = particles(sim(wet), 3).map((p) => fieldLike(p, /__Position$/));
  assert.ok(rings.length >= 10, `${rings.length} rings`);
  for (const pos of rings) assert.ok(pos[2] > 1.99 && pos[2] < 2.15, `ring at ${pos}`);
  assert.ok(wet.quads(EYE).some((b) => /Cleanwave/.test(b.texture)), "the rings are drawn");
  // The control: with nothing to land on, no drop splashes.
  const dry = run(null);
  assert.ok(dry.count > 0);
  assert.equal(dry.quads(EYE).some((b) => /Cleanwave/.test(b.texture)), false);
  // The camera leaves the region: no new drops, and what fell lives out; back in, it rains again at once (warmed up).
  run(terrainSceneOf(200), -500, 120, wet);
  assert.equal(wet.running, false);
  assert.equal(particles(sim(wet), 2).length, 0);
  run(terrainSceneOf(200), 1000, 1, wet);
  assert.ok(particles(sim(wet), 2).length >= 20);
  // Off from the start: nothing runs.
  assert.equal(run(terrainSceneOf(200), -500).count, 0);
});

test("the HD torch's model: its emitters name the effect, and run it", (ctx) => {
  const [mdx] = gameFiles([`${HD}Doodads/LordaeronSummer/Props/TorchHuman/TorchHuman0.mdx`]);
  if (!mdx) return skipOrFail(ctx, WHY);
  const model = parseMdx(mdx.bytes);
  assert.ok(model.popcorn && model.popcorn.length >= 1, "a CORN chunk's emitters");
  assert.equal(model.skipped.includes("CORN"), false);
  const e = model.popcorn[0];
  assert.match(e.path, /\.pkfx$/i);
  assert.deepEqual([e.lifeSpan, e.emissionRate, e.speed, e.alpha], [1, 1, 1, 1]);
  assert.equal(guideAllows(e.guide, "Stand"), true);
  const [pkb] = gameFiles([`${HD}${effectFile(e.path)}`]);
  assert.ok(pkb, `the effect ${effectFile(e.path)} beside the model`);
  const inst = new PopcornInstance(model, model.popcorn.map(() => parseEffect(pkb.bytes)), mulberry32(4));
  const stand = model.sequences.find((s) => /^stand/i.test(s.name)) ?? model.sequences[0];
  const nodes = Array.from({ length: model.nodes.length }, () => IDENTITY);
  for (let i = 0; i < 60; i++) inst.step(1 / 30, { frame: stand.start, seqStart: stand.start, seqEnd: stand.end, time: i * 33 }, nodes, IDENTITY, EYE);
  assert.deepEqual(inst.errors, []);
  assert.ok(inst.count > 5, `${inst.count} particles`);
  // The fire stands at the emitter's pivot (the torch's head), not at the model's foot.
  const id = e.node.objectId, pivotZ = model.pivots[id * 3 + 2];
  const zs = inst.quads(EYE).flatMap((b) => [...b.quads].filter((_, i) => i % 9 === 2));
  assert.ok(pivotZ > 20 && Math.min(...zs) > pivotZ - 1.5 * UNIT, `pivot at ${pivotZ}, quads from ${Math.min(...zs)}`);
});

test("HD heavy rain: compiled scripts make the same particles as interpreted ones, and the rain's work is counted", (ctx) => {
  const file = `${HD}Environment/Weather/RainHeavySplash.pkb`;
  if (!effectOf(file)) return skipOrFail(ctx, WHY);
  /** The rain over a hilly ground with water on part of it, 150 steps; `compile` false keeps every script interpreted. */
  const rain = (compile: boolean) => {
    const effect = effectOf(file)!;
    const programs = effect.layers.flatMap((l) => [l.init, l.evolve]).filter((x) => !!x).map((x) => x!.program);
    if (!compile) for (const p of programs) p.compiled = null;
    const w = new PopcornWeather([effect], 768, mulberry32(5));
    w.scene = terrainSceneOf(100);
    let loads = 0;
    const orig = PopcornSim.prototype.load;
    PopcornSim.prototype.load = function (...a) { loads++; return orig.apply(this, a); };
    try { for (let i = 0; i < 150; i++) w.step(1 / 30, null, 0, 0, 100, EYE); } finally { PopcornSim.prototype.load = orig; }
    assert.deepEqual(w.errors, []);
    return { w, loads, programs };
  };
  const a = rain(true), b = rain(false);
  assert.ok(a.programs.some((p) => typeof p.compiled === "function"), "the heavy scripts are compiled");
  assert.ok(b.programs.every((p) => p.compiled === null));
  const parts = (w: PopcornWeather) => (w as unknown as { sims: { layers: { parts: { f: Float64Array }[] }[] }[] }).sims[0].layers.map((l) => l.parts.map((p) => [...p.f].map((v) => Object.is(v, -0) ? 0 : v)));
  assert.ok(a.w.count > 500, `${a.w.count} particles`);
  assert.deepEqual(parts(a.w), parts(b.w));
  assert.deepEqual(a.w.quads(EYE), b.w.quads(EYE));
  // The compiled scripts read the particle's fields themselves: the host is asked for the scene's and the clock's
  // values only (the interpreter asks for every field). A bound on the work, not a time.
  assert.ok(a.loads * 3 < b.loads, `${a.loads} loads compiled, ${b.loads} interpreted`);
});
