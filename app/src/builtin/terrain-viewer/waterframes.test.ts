import assert from "node:assert/strict";
import { test } from "node:test";
import { countingGl, tinyTga } from "../../lib/testhelpers/countinggl";
import { decodeImage } from "../../lib/image/index";
import { TerrainRenderer } from "./renderer";
import { hdCubeFaces } from "./groundart";
import { SunShadowMap } from "../../lib/model/sunshadow";
import { ViewDepth } from "../../lib/model/viewdepth";

// The water's animation frames are textures of the view: a reload of the tileset's art (an import changed) sets the
// look and its frames again, and the frames before must be deleted, not left to the garbage collector.

const img = () => decodeImage(tinyTga(), "frame.tga");
const look = { rate: 15, shallowMin: [0, 0, 0, 0], shallowMax: [0, 0, 0, 0], deepMin: [0, 0, 0, 0], deepMax: [0, 0, 0, 0], lit: false };

/** A renderer with only what setWaterLook and setWaterFrame use: the whole view needs a real canvas. */
function waterOnly() {
  const c = countingGl();
  const r = Object.create(TerrainRenderer.prototype) as TerrainRenderer;
  Object.assign(r, { gl: c.gl, waterLook: { ...look, frames: [] }, waterFrameShown: -1, replays: new Map() });
  return { c, r };
}

test("water frames: setting the look again deletes the frames before; five reloads keep the count flat", () => {
  const { c, r } = waterOnly();
  const load = () => {
    r.setWaterLook(look, 45);
    for (let i = 0; i < 45; i++) r.setWaterFrame(i, img());
  };
  load();
  assert.equal(c.live.texture.size, 45);
  for (let n = 0; n < 5; n++) load();
  assert.equal(c.live.texture.size, 45, "the frames of the looks before are gone");
  assert.deepEqual(c.bad, [], "nothing deleted twice");
});

test("water frames: a frame set twice deletes the one it replaces; one past the look's count makes nothing", () => {
  const { c, r } = waterOnly();
  r.setWaterLook(look, 2);
  r.setWaterFrame(0, img());
  r.setWaterFrame(0, img());
  r.setWaterFrame(5, img());
  assert.equal(c.live.texture.size, 1);
  assert.equal(c.deletes.texture, 1);
  assert.deepEqual(c.bad, []);
});

test("HD water's sky cube: one texture, the one before deleted on a reload, none for faces that aren't six squares", () => {
  const { c, r } = waterOnly();
  const faces = () => Array.from({ length: 6 }, img);
  for (let n = 0; n < 4; n++) r.setWaterCube(faces());
  assert.equal(c.live.texture.size, 1, "the cubes before are gone");
  // Five faces, or one of another size, set none (and take the old cube away); null takes it away too.
  r.setWaterCube(faces().slice(0, 5));
  assert.equal(c.live.texture.size, 0);
  r.setWaterCube(faces());
  r.setWaterCube([...faces().slice(0, 5), { ...img(), width: 4, height: 4 }]);
  assert.equal(c.live.texture.size, 0);
  r.setWaterCube(faces());
  r.setWaterCube(null);
  assert.equal(c.live.texture.size, 0);
  assert.deepEqual(c.bad, [], "nothing deleted twice");
  // What a lost context makes again: the last cube set, or nothing after a clear.
  const replays = (r as unknown as { replays: Map<string, () => void> }).replays;
  assert.equal(replays.has("waterCube"), false);
  r.setWaterCube(faces());
  assert.equal(replays.has("waterCube"), true);
});

test("ground marks: an image set again (an import reload) deletes the texture it replaces; another path keeps its own", () => {
  const { c, r } = waterOnly();
  Object.assign(r, { splatTextures: new Map() });
  for (let n = 0; n < 4; n++) r.setSplatTexture("ReplaceableTextures\\Splats\\HumanUberSplat.blp", img());
  assert.equal(c.live.texture.size, 1, "the textures before are gone");
  // The same path in other letters is the same mark.
  r.setSplatTexture("replaceabletextures\\splats\\humanubersplat.blp", img());
  assert.equal(c.live.texture.size, 1);
  r.setSplatTexture("ReplaceableTextures\\Splats\\OrcUberSplat.blp", img());
  assert.equal(c.live.texture.size, 2, "control: another mark is a texture of its own");
  assert.deepEqual(c.bad, [], "nothing deleted twice");
});

test("HD water's sky cube file: the second cube's six faces, at most 256 a side; null for another image or broken bytes", () => {
  assert.equal(hdCubeFaces(tinyTga()), null, "not a cube");
  assert.equal(hdCubeFaces(new Uint8Array([0x44, 0x44, 0x53, 0x20, 1, 2, 3])), null, "a broken DDS");
  assert.equal(hdCubeFaces(new Uint8Array(0)), null, "nothing");
});

test("SunShadowMap and ViewDepth detach context-loss listeners on dispose(true) without deleting lost GL handles", () => {
  const c = countingGl();
  let listeners = 0;
  const canvas = {
    addEventListener: () => { listeners++; },
    removeEventListener: () => { listeners--; },
  };
  (c.gl as unknown as { canvas: unknown }).canvas = canvas;
  const sun = new SunShadowMap(c.gl);
  const depth = new ViewDepth(c.gl, true);
  assert.equal(listeners, 2);
  c.lost = true;
  const deletes = { ...c.deletes };
  sun.dispose(true);
  depth.dispose(true);
  assert.equal(listeners, 0, "both context-loss listeners removed");
  assert.deepEqual(c.deletes, deletes, "no delete calls on lost handles");
});

test("TerrainRenderer.drawFrame and drawGrid skip work cleanly when context is lost, and contextRestored disposes sunMap/waterDepth/waterMirror", () => {
  const c = countingGl();
  let listeners = 0;
  const canvas = {
    addEventListener: () => { listeners++; },
    removeEventListener: () => { listeners--; },
  };
  (c.gl as unknown as { canvas: unknown }).canvas = canvas;
  c.lost = true;
  const sun = new SunShadowMap(c.gl);
  const depth = new ViewDepth(c.gl, false);
  const mirror = new ViewDepth(c.gl, true);
  assert.equal(listeners, 3);
  const r = Object.create(TerrainRenderer.prototype) as TerrainRenderer;
  Object.assign(r, {
    gl: c.gl,
    vaoBuffers: new Map(),
    instanceBuffers: new Map(),
    campBuffers: new Map(),
    sunInstanceBuffers: new Map(),
    wetInstanceBuffers: new Map(),
    fixedBuffers: new Map(),
    batches: [],
    ghosts: [],
    particleStates: new WeakMap(),
    popcornStates: new WeakMap(),
    sunMap: sun,
    waterDepth: depth,
    waterMirror: mirror,
    markers: new Map(),
    shapes: new Map(),
    ringSets: new Map(),
    splats: [],
    splatTextures: new Map(),
    unitShadows: [],
    textures: [],
    waterLook: { frames: [] },
    replays: new Map(),
    weather: [],
    makeGpu: () => {},
  });
  (r as unknown as { drawFrame: () => void }).drawFrame();
  (r as unknown as { drawGrid: (m: Float32Array) => void }).drawGrid(new Float32Array(16));
  r.contextRestored();
  assert.equal(listeners, 0, "contextRestored disposed sunMap, waterDepth and waterMirror");
  assert.equal(c.creates.program, 0, "no shader compiled while context lost");
});

test("TerrainRenderer.uniforms caches lookups per WebGLProgram (including null) and refreshes for new programs", () => {
  let lookups = 0;
  const r = Object.create(TerrainRenderer.prototype) as TerrainRenderer;
  Object.assign(r, {
    gl: {
      getUniformLocation: (prog: { tag: string }, name: string) => {
        lookups++;
        return name === "uMissing" ? null : `${prog.tag}:${name}`;
      },
    },
  });
  const uniforms = (r as unknown as { uniforms(p: WebGLProgram): (name: string) => unknown }).uniforms.bind(r);
  const p1 = { tag: "p1" } as unknown as WebGLProgram;
  const p2 = { tag: "p2" } as unknown as WebGLProgram;

  const u1 = uniforms(p1);
  assert.equal(u1("uViewProj"), "p1:uViewProj");
  assert.equal(u1("uMissing"), null);
  assert.equal(lookups, 2);

  // Repeated calls for the same program (even in separate draw passes or for null uniforms) hit the cache.
  assert.equal(uniforms(p1)("uViewProj"), "p1:uViewProj");
  assert.equal(uniforms(p1)("uMissing"), null);
  assert.equal(lookups, 2, "cached hits avoid additional getUniformLocation calls");

  // A new program (e.g. recompiled after contextRestored) gets its own lookup table.
  const u2 = uniforms(p2);
  assert.equal(u2("uViewProj"), "p2:uViewProj");
  assert.equal(lookups, 3);
});
