import assert from "node:assert/strict";
import { test } from "node:test";
import { applySky } from "../../lib/terrain/atmosphere";
import { BORDER_ALPHA, BORDER_SPREAD, borderShade, hdBorderKeep } from "../../lib/terrain/area";
import { mapEdgeTiles, markMapEdge, type Terrain } from "../../lib/terrain/w3e";
import type { SceneLight } from "../../lib/model/dnclight";
import { groundFloor, groundLight, groundNormal, shadeWrap } from "../../lib/model/tone";
import type { Model, ParticleEmitter2 } from "../../lib/model/mdx";
import { mat4, MODEL_TEXTURE_UNITS, poseNodes, type Vec3 } from "../../lib/model/renderer";
import * as R from "./renderer";
import { castsSunShadow, edgeMode, GROUND_DEFAULT, hasSun, inWaterDepth, lightSlotOf, particlesAfterWater, placedParticles, playRect, TerrainRenderer, waterTile, wetLevels, withGroup } from "./renderer";
import { HD_WATER_EDGE, HD_WATER_EDGE_KEEP, hdWaterEdgeLit, meanRedGreen, mirrorGroups, waterLight, waterRamp, waterShadowDark, waterShadowKeep } from "./waterlook";

test("HD's real shadows are cast by units and doodads, not by cliffs, shoreline waves or see-through previews", () => {
  const one = [{ world: new Float32Array(16), team: 0 }];
  assert.equal(castsSunShadow({ group: "units", instances: one }), true);
  assert.equal(castsSunShadow({ group: "doodads", instances: one }), true);
  // cliff.w3m in the World Editor's HD view: the same picture with View > Shadows on and off.
  assert.equal(castsSunShadow({ group: "cliffs", instances: one, followGround: true }), false);
  assert.equal(castsSunShadow({ group: "shoreline", instances: one }), false);
  assert.equal(castsSunShadow({ group: "units", instances: one, tint: [1, 1, 1, 0.5] }), false, "a start building's see-through look");
  assert.equal(castsSunShadow({ group: "units", instances: [] }), false);
});

test("a light without a sun casts no real shadows (the editor's HD view under ambient light alone)", () => {
  assert.equal(hasSun({ diffuse: [0, 0, 0] }), false, "make-light-hd.mjs --sun 0 --amb 1: no shadow in the editor");
  assert.equal(hasSun(null), false);
  assert.equal(hasSun({ diffuse: [0.2, 0.2, 0.3] }), true, "control: a dim sun (the night's moon) casts");
});

test("HD water's depth picture takes units and doodads, not the start locations: their ring lies under the water", () => {
  assert.equal(inWaterDepth({ group: "units" }), true, "control: a naga in the lake");
  assert.equal(inWaterDepth({ group: "doodads" }), true);
  assert.equal(inWaterDepth({ group: "units", editorOnly: true }), false, "a start location (sloc): the World Editor draws its ring under HD water");
  assert.equal(inWaterDepth({ group: "units", tint: [1, 1, 1, 0.5], editorOnly: true }), false);
  assert.equal(inWaterDepth({ group: "cliffs", followGround: true }), false);
  assert.equal(inWaterDepth({ group: "shoreline" }), false);
});

test("HD water's depth picture sits on a texture unit no model draw samples, so the models can be drawn into it", () => {
  // It stays bound on its unit after the water; the next frame draws the models into it. On a unit the model shader
  // samples (the ground shadows' 6, as it was) WebGL refuses those draws as a feedback loop: the picture stays empty
  // and a footman on a 100 deep bed showed only its plume over the water.
  assert.equal(typeof R.WATER_DEPTH_UNIT, "number");
  assert.ok(MODEL_TEXTURE_UNITS.length >= 8, "control: the model shader's units are listed");
  assert.ok(MODEL_TEXTURE_UNITS.includes(6), "control: the ground shadows' unit is one of them");
  assert.ok(!MODEL_TEXTURE_UNITS.includes(R.WATER_DEPTH_UNIT), `unit ${R.WATER_DEPTH_UNIT} is sampled by the model shader`);
  // WebGL 2 promises 16 units to a fragment shader.
  assert.ok(R.WATER_DEPTH_UNIT >= 0 && R.WATER_DEPTH_UNIT < 16);
  // The water's mirror of the models and its depth, the same way.
  for (const unit of [R.WATER_MIRROR_UNIT, R.WATER_MIRROR_DEPTH_UNIT]) {
    assert.ok(!MODEL_TEXTURE_UNITS.includes(unit) && unit >= 0 && unit < 16 && unit !== R.WATER_DEPTH_UNIT, `unit ${unit}`);
  }
  assert.notEqual(R.WATER_MIRROR_UNIT, R.WATER_MIRROR_DEPTH_UNIT);
});

test("HD water mirrors each model standing in it in the surface where it stands, one mirror per surface level", () => {
  const at = (x: number, y: number) => ({ world: Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, 0, 1]) });
  const tree = at(1408, 256), foot = at(1024, 256), other = at(5000, 0), dry = at(-512, 256), lake2 = at(6000, 0);
  // A lake at 129.6 (40 deep over 89.6), another at 60, and land.
  const level = (x: number) => (x < 0 ? null : x < 4096 ? 129.6 : x < 5500 ? 60.1 : 59.95);
  const groups = mirrorGroups(new Map([["trees", [tree]], ["units", [foot, dry, other, lake2]]]), level);
  assert.deepEqual(groups.map((g) => g.level).sort((a, b) => a - b), [60, 129.5], "levels a quarter apart or less are one mirror");
  const lake = groups.find((g) => g.level === 129.5)!;
  assert.deepEqual([...lake.batches.keys()], ["trees", "units"]);
  assert.deepEqual(lake.batches.get("units"), [foot]);
  assert.deepEqual(groups.find((g) => g.level === 60)!.batches.get("units"), [other, lake2]);
  assert.ok(!groups.some((g) => [...g.batches.values()].flat().includes(dry)), "a model with no water near isn't mirrored");
  // A turtle on a deep bed whose bounds stay under the surface: nothing to mirror; one reaching over it is.
  const sunk = { ...at(1024, 600), sphere: [1024, 600, 40, 60] }, wading = { ...at(1024, 640), sphere: [1024, 640, 40, 100] };
  const deep = mirrorGroups(new Map([["units", [sunk, wading]]]), level);
  assert.deepEqual(deep[0].batches.get("units"), [wading]);
});

test("solid marks with a corner under full alpha are see-through (blended, writing no depth); opaque ones aren't", () => {
  const corner = (a: number) => [0, 0, 0, 0, 0, 1, 0.3, 0.4, 0.9, a];
  assert.equal(R.shapesSeeThrough([...corner(1), ...corner(1), ...corner(1)]), false, "control: the drawn-in marker parts");
  assert.equal(R.shapesSeeThrough([...corner(1), ...corner(0.5), ...corner(1)]), true, "the editor's camera model at 0.5");
  assert.equal(R.shapesSeeThrough([]), false);
});

test("solid marks of one colour have it as their tint (HD blends them before the picture's curve); mixed ones none", () => {
  const corner = (r: number, a = 0.5) => [0, 0, 0, 0, 0, 1, r, 0.4, 0.9, a];
  assert.deepEqual(R.shapesTint([...corner(0.3), ...corner(0.3), ...corner(0.3, 1)]), [0.3, 0.4, 0.9], "the camera model: one colour");
  assert.equal(R.shapesTint([...corner(0.3), ...corner(0.31), ...corner(0.3)]), null, "two colours: blended as they are");
  assert.equal(R.shapesTint([]), null);
  assert.equal(R.shapesTint([...corner(Number.NaN), ...corner(Number.NaN), ...corner(Number.NaN)]), null);
});

test("solid marks' light: HD's camera model light of the units' light, SD's as it is, the even light without one", () => {
  // The World Editor's HD camera model at 06:00 under Lordaeron's game light is about as bright as with Lighting off
  // (we-drive 2026-12-03: 87, 118, 255 against 80, 110, 246 seen from behind), cliff.w3m's light makes it light cyan.
  const lordaeron: SceneLight = { dir: [-0.5083, -0.509, 0.6946], diffuse: [0.772, 0.772, 0.902], ambient: [0, 0, 0], shadow: 0.35, fill: 0.5 };
  const hd = R.shapeLight(2, lordaeron);
  // An HD model's floor (0.50) and the lift (0.10, with the ambient since branch fix-map-lights) on every face.
  assert.ok(hd.floor && Math.abs(hd.floor[1] + hd.ambient[1] - 0.597) < 0.01, `HD: floor ${hd.floor}, ambient ${hd.ambient}`);
  assert.ok(Math.abs(hd.ambient[1] - 0.096) < 0.01, `HD: the lift ${hd.ambient}`);
  assert.equal(hd.fill, undefined, "no fill: the level's share doesn't reach it");
  assert.deepEqual(R.shapeLight(1, lordaeron), lordaeron, "SD: the units' light as it is");
  assert.deepEqual(R.shapeLight(2, null), GROUND_DEFAULT, "Lighting off: its own colour on every face");
  assert.deepEqual(R.shapeLight(1, null), GROUND_DEFAULT);
});

test("past the playable map cliffs and specials shade as the ground, placed models go black (doodads as the ground in HD)", () => {
  for (const tone of [1, 2] as const) {
    assert.equal(edgeMode({ group: "cliffs", followGround: true }, tone), "pixel", `cliffs, tone ${tone}`);
    // The special doodads: drawn with the doodads, standing on the ground's height map.
    assert.equal(edgeMode({ group: "doodads", followGround: true }, tone), "pixel", `specials, tone ${tone}`);
    assert.equal(edgeMode({ group: "units" }, tone), "tile", `units, items and start locations, tone ${tone}`);
    assert.equal(edgeMode({ group: "shoreline" }, tone), "tile", `the shore's waves, tone ${tone}`);
  }
  assert.equal(edgeMode({ group: "doodads" }, 1), "tile", "SD doodads and trees");
  assert.equal(edgeMode({ group: "doodads" }, 2), "object", "HD doodads and trees");
  // The ground's foliage (HD) fades as the ground per pixel: the World Editor's clumps in the border fade keep the
  // ground's light (green 69 on 71), where shading each clump by its origin left them twice the ground's (119 on 59).
  assert.equal(edgeMode({ group: "foliage" }, 2), "pixel", "HD foliage");
});

test("the map's two lights: units, doodads and trees by the unit light, the ground's own models by the terrain light", () => {
  // The World Editor on light-slots-*.w3x (make-light-slots.mjs; branch we-compare-13, SD and HD): rocks, trees, a hay
  // cart, a granary and a crate went with the first slot, as the footmen; the ground with the second.
  assert.equal(lightSlotOf("units"), "unit");
  assert.equal(lightSlotOf("doodads"), "unit", "doodads and trees (destructables)");
  for (const group of ["cliffs", "specials", "shoreline"]) assert.equal(lightSlotOf(group), "terrain", group);
});

test("the view's tiles past the playable map follow the w3i's complements once read, the terrain's marks before", () => {
  const t = { width: 9, height: 7, corners: Array.from({ length: 63 }, () => ({ rawWater: 0 })) } as unknown as Terrain;
  markMapEdge(t, [1, 1, 1, 1]);
  const edgeTiles = (complements: number[] | null) => TerrainRenderer.prototype.edgeTiles.call({ terrain: t, complements } as unknown as TerrainRenderer);
  const count = (a: Uint8Array) => a.reduce((n, v) => n + v, 0);
  assert.equal(count(edgeTiles(null)), 48 - 6 * 4, "the marks: margins 1");
  assert.equal(count(edgeTiles([3, 1, 1, 1])), 48 - 4 * 4, "the w3i: left margin 3");
  assert.equal(edgeTiles([3, 1, 1, 1])[2 * 8 + 2], 1, "tile 2, 2 is past the w3i's left margin");
});

test("HD water's dark edge goes by the playable rectangle round the tiles the border leaves", () => {
  const t = { width: 9, height: 7, offsetX: -512, offsetY: -384, corners: Array.from({ length: 63 }, () => ({ rawWater: 0 })) } as unknown as Terrain;
  markMapEdge(t, [2, 1, 1, 2]);
  assert.deepEqual(playRect(t, mapEdgeTiles(t)), [-512 + 256, -384 + 128, -512 + 7 * 128, -384 + 4 * 128]);
  // Nothing playable: an empty rectangle in the middle, so all of the water is dark.
  assert.deepEqual(playRect(t, new Uint8Array(48).fill(1)), [0, 0, 0, 0]);
});

test("HD water past its dark edge keeps the border's HD share of its colour and reflection, not black", () => {
  // we-drive and app-drive, ws-L and ws-A from make-water-tilesets.mjs --shore, game view (branch we-compare-15): past
  // the edge the editor's 96 deep water was 2.4, 2.9, 7.2 (Lordaeron) and 2.1, 2.7, 6.9 (Ashenvale); Studio's black
  // water gave 1, 0, 0 and 0, 0, 0, with this share 2.3, 3.4, 4.3 and 1.6, 2.8, 4.6.
  assert.equal(HD_WATER_EDGE_KEEP, hdBorderKeep(BORDER_ALPHA / 255));
  assert.ok(HD_WATER_EDGE_KEEP > 0.018 && HD_WATER_EDGE_KEEP < 0.019, String(HD_WATER_EDGE_KEEP));
});

test("HD water darkens at the border where the editor's does, hard, about 35 units inside", () => {
  // we-drive and app-drive, wt-L.w3x of make-water-tilesets.mjs, HD game view, the west and east edges across the view
  // over 96 deep water (2026-11-19): the editor's blue went from a tenth to nine tenths of the way between dark and lit
  // at 31.6 and 40.6 units inside, half at 35. The picture's blue from the water's light (linear 0.0553 lit) over what's
  // seen through it (0.0008), in sRGB, as the shader composes it.
  const enc = (l: number) => (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055);
  const water = 0.0553, through = 0.0008;
  const share = (edge: readonly [number, number], u: number) => {
    const at = (lit: number) => enc(through + water * lit);
    return (at(hdWaterEdgeLit(u, edge)) - at(HD_WATER_EDGE_KEEP)) / (at(1) - at(HD_WATER_EDGE_KEEP));
  };
  const where = (edge: readonly [number, number], f: number) => {
    for (let u = 0; u < 100; u += 0.1) if (share(edge, u) >= f) return u;
    return Infinity;
  };
  const seen = [[0.1, 31.6], [0.5, 35], [0.9, 40.6]];
  for (const [f, u] of seen) assert.ok(Math.abs(where(HD_WATER_EDGE, f) - u) <= 1.5, `${f}: ${where(HD_WATER_EDGE, f).toFixed(1)} against ${u}`);
  // The control: the edge before (10, 42) put the half 12 units nearer the border, the tenth 18.
  assert.ok(Math.abs(where([10, 42], 0.5) - 35) > 10 && Math.abs(where([10, 42], 0.1) - 31.6) > 15);
  // Dark past the playable map, the water's own colour back in full well inside.
  assert.ok(Math.abs(hdWaterEdgeLit(-50) - HD_WATER_EDGE_KEEP) < 1e-12);
  assert.ok(Math.abs(hdWaterEdgeLit(0) - HD_WATER_EDGE_KEEP) < 1e-12);
  assert.equal(hdWaterEdgeLit(HD_WATER_EDGE[1] + 1), 1);
});

test("the border shade's texel in a tile's middle is shaded exactly where the tile lies past the playable map", () => {
  // The "tile" mode reads it (lib/model/renderer.ts instanceEdge): 4 texels a tile, the middle one at 4 t + 2.
  const t = { width: 9, height: 7, corners: Array.from({ length: 63 }, () => ({ rawWater: 0 })) } as unknown as Terrain;
  markMapEdge(t, [2, 1, 1, 2]);
  const marks = mapEdgeTiles(t);
  // Texels on the cells' corners, and (as each graphics mode draws it) on the cells' middles along an axis.
  for (const spread of [{ x: false, y: false }, BORDER_SPREAD.sd, BORDER_SPREAD.hd]) {
    const { rgba, width } = borderShade(t, marks, spread);
    let past = 0;
    for (let ty = 0; ty < 6; ty++) for (let tx = 0; tx < 8; tx++) {
      const shaded = rgba[((4 * ty + 2) * width + 4 * tx + 2) * 4 + 3] > 0;
      assert.equal(shaded, marks[ty * 8 + tx] === 1, `tile ${tx}, ${ty}, ${JSON.stringify(spread)}`);
      if (shaded) past++;
    }
    // The marks round the playable 5 by 3 tiles.
    assert.equal(past, 48 - 15);
    // A tile's edge texel is shaded beside a marked tile (the fade over the first playable cell), its middle not.
    assert.ok(rgba[((4 * 3 + 2) * width + 4 * 2) * 4 + 3] > 0);
    assert.equal(rgba[((4 * 3 + 2) * width + 4 * 2 + 2) * 4 + 3], 0);
  }
});

const b = (group: string, name: string) => ({ group, name });
const names = (list: { name: string }[]) => list.map((x) => x.name).join(" ");

test("each object group keeps its place in the drawing order, whichever finished loading first", () => {
  // Units first, then cliffs, then doodads, as a slow cliff plan and a fast unit load can land.
  let list = withGroup([], "units", [b("units", "u1")]);
  list = withGroup(list, "cliffs", [b("cliffs", "c1"), b("cliffs", "c2")]);
  list = withGroup(list, "doodads", [b("doodads", "d1")]);
  list = withGroup(list, "shoreline", [b("shoreline", "s1")]);
  assert.equal(names(list), "c1 c2 s1 d1 u1");
  // The other order of arrival draws the same.
  let again = withGroup([], "shoreline", [b("shoreline", "s1")]);
  again = withGroup(again, "doodads", [b("doodads", "d1")]);
  again = withGroup(again, "cliffs", [b("cliffs", "c1"), b("cliffs", "c2")]);
  again = withGroup(again, "units", [b("units", "u1")]);
  assert.equal(names(again), names(list));
});

test("replacing a group swaps only its batches, in their own order", () => {
  const list = [b("cliffs", "c1"), b("doodads", "d1"), b("doodads", "d2"), b("units", "u1")];
  assert.equal(names(withGroup(list, "doodads", [b("doodads", "d3")])), "c1 d3 u1");
  assert.equal(names(withGroup(list, "doodads", [])), "c1 u1");
  assert.equal(names(withGroup(list, "cliffs", [b("cliffs", "c9"), b("cliffs", "c8")])), "c9 c8 d1 d2 u1");
  // A group without a place goes last; the input isn't changed.
  assert.equal(names(withGroup(list, "extra", [b("extra", "x1")])), "c1 d1 d2 u1 x1");
  assert.equal(names(list), "c1 d1 d2 u1");
});

test("HD with the lighting on (the editor's game view) draws no shoreline waves; classic, or unlit, does", () => {
  // A view with nothing but the shoreline's particle emitters: whether it animates says whether they're drawn.
  const animating = Object.getOwnPropertyDescriptor(TerrainRenderer.prototype, "animating")!.get!;
  const view = (tone: number, gameView: boolean, hidden: string[] = []) => ({
    showWater: false, water: { count: 0 }, animate: false, showWeather: false, weather: [], showEffects: true,
    batches: [{ group: "shoreline", instances: [{}], effects: {}, gpu: { model: { sequences: [] } } }],
    hiddenGroups: new Set(hidden), tone, gameView, groupShown: TerrainRenderer.prototype.groupShown,
  });
  assert.equal(animating.call(view(2, true)), false, "HD game view");
  assert.equal(animating.call(view(2, false)), true, "HD, lighting off");
  assert.equal(animating.call(view(1, true)), true, "classic game view");
  assert.equal(animating.call(view(1, false, ["shoreline"])), false, "hidden by its toggle");
  const shown = (tone: number, gameView: boolean, group: string) => TerrainRenderer.prototype.groupShown.call({ hiddenGroups: new Set(), tone, gameView } as unknown as TerrainRenderer, group);
  assert.equal(shown(2, true, "doodads"), true, "only the shoreline");
});

test("game view leaves out the editor-only batches; a wireframe or hidden terrain leaves out the cliffs", () => {
  const view = (o: object) => ({ hiddenGroups: new Set<string>(), tone: 2, gameView: false, groundLook: "textured", showEditorOnly: true, groupShown: TerrainRenderer.prototype.groupShown, ...o }) as unknown as TerrainRenderer;
  const shown = (v: TerrainRenderer, b: { group: string; editorOnly?: boolean }) => TerrainRenderer.prototype.batchShown.call(v, b);
  const starts = { group: "units", editorOnly: true }, units = { group: "units" }, cliffs = { group: "cliffs" };
  assert.equal(shown(view({}), starts), true);
  assert.equal(shown(view({ showEditorOnly: false }), starts), false, "the start locations in game view");
  assert.equal(shown(view({ showEditorOnly: false }), units), true, "the units stay");
  assert.equal(shown(view({ hiddenGroups: new Set(["units"]) }), starts), false, "hidden with the units");
  assert.equal(shown(view({ groundLook: "wireframe" }), cliffs), false);
  assert.equal(shown(view({ groundLook: "hidden" }), cliffs), false);
  assert.equal(shown(view({ groundLook: "hidden" }), units), true);
  assert.equal(shown(view({}), cliffs), true);
});

test("a placed model's emitters run at the World Editor's default particle detail: half their emission rate", () => {
  // Shoreline0's wave emitter (0.8 a second, 4.5 s each): the editor keeps 1 or 2 of them alive (we-drive, SD, its
  // default [Video] Particles=1), Studio kept 3 or 4, twice the foam's light.
  const node = { name: "Wave", objectId: 0, parentId: -1, flags: 0, kind: "pre2" };
  const e: ParticleEmitter2 = {
    node, speed: 30, variation: 0, latitude: 0, gravity: 0, lifespan: 4.5, emissionRate: 0.8, width: 0, length: 0,
    filterMode: 1, rows: 1, columns: 1, headOrTail: 0, tailLength: 1, time: 0.5,
    segmentColor: [[1, 1, 1], [1, 1, 1], [1, 1, 1]], segmentAlpha: [0, 255, 0], segmentScaling: [30, 80, 70],
    headIntervals: [0, 0, 1], headDecayIntervals: [0, 0, 1], tailIntervals: [0, 0, 1], tailDecayIntervals: [0, 0, 1],
    textureId: 0, squirt: false, priorityPlane: 0, replaceableId: 0,
  };
  const extent = { radius: 0, min: [0, 0, 0] as Vec3, max: [0, 0, 0] as Vec3 };
  const m: Model = {
    version: 800, name: "wave", extent, sequences: [{ name: "Stand", start: 0, end: 1000, moveSpeed: 0, flags: 0, rarity: 0, extent }],
    globalSequences: [], textures: [], materials: [], geosets: [], geosetAnims: [], nodes: [node],
    pivots: new Float32Array([0, 0, 0]), particleEmitters2: [e], ribbons: [], textureAnims: [], skipped: [], warnings: [],
  };
  const clock = { frame: 0, seqStart: 0, seqEnd: 1000, time: 0 }, nodes = poseNodes(m, clock);
  /** The fewest and most alive over 10 s once settled. */
  const alive = (detail: unknown) => {
    const p = placedParticles(m, detail, () => 0.5), counts: number[] = [];
    for (let i = 0; i < 40 * 20; i++) { p.step(0.025, clock, nodes, mat4.identity()); if (i >= 400) counts.push(p.count); }
    return [Math.min(...counts), Math.max(...counts)];
  };
  assert.deepEqual(alive("medium"), [1, 2]);
  assert.deepEqual(alive(undefined), [1, 2]);
  // terrain.particles.detail's other levels: the editor's Particles=2 kept 3 or 4, Particles=0 0 or 1.
  assert.deepEqual(alive("high"), [3, 4]);
  assert.deepEqual(alive("low"), [0, 1]);
});

test("the shoreline's waves are drawn after the water, every other model's particles and the weather before it", () => {
  // The World Editor's foam on a round lake lies over the water of the shore tiles (make-water-lake.mjs --depth 100,
  // SD): drawn before the water, Studio's was covered by it there.
  assert.equal(particlesAfterWater("shoreline"), true);
  for (const group of ["doodads", "units", "cliffs", "specials"]) assert.equal(particlesAfterWater(group), false, group);
  const world = (x: number) => { const m = new Float32Array(16); m[12] = x; return m; };
  const shore = { world: world(1), team: 0 }, tree = { world: world(2), team: 0 };
  const steps: number[] = [];
  const state = { step: (dt: number) => steps.push(dt) };
  const drawn: number[][] = [];
  const view = {
    showEffects: true, showWeather: true, weather: [], target: [0, 0, 0], distance: 1000, lastParticleTime: -1, particleDt: 0,
    hiddenGroups: new Set(), tone: 1, gameView: false, groupShown: TerrainRenderer.prototype.groupShown,
    batches: [
      { group: "shoreline", instances: [shore], effects: { model: {}, textures: [], classic: false }, gpu: {} },
      { group: "doodads", instances: [tree], effects: { model: {}, textures: [], classic: false }, gpu: {} },
    ],
    particleStates: new Map([[shore, state], [tree, state]]), popcornStates: new Map(),
    particleRenderer: { draw: (_vp: unknown, _eye: unknown, items: { world: Float32Array }[]) => drawn.push(items.map((i) => i.world[12])) },
    frameCost: { stepMs: 0, stepped: 0, popcorn: 0 }, thinParticles: false, frameNo: 1, particleOwed: new WeakMap(), popcornOwed: new WeakMap(),
  };
  const draw = TerrainRenderer.prototype["drawParticles"] as (this: unknown, vp: unknown, eye: unknown, fog: null, afterWater?: boolean) => void;
  draw.call(view, new Float32Array(16), [0, 0, 0], null);
  draw.call(view, new Float32Array(16), [0, 0, 0], null, true);
  assert.deepEqual(drawn, [[2], [1]], "the tree's particles first, the waves in the pass after the water");
  assert.equal(steps.length, 2, "each stepped once a frame");
});

test("a far view steps each object's particles every other frame, by the time of both, and draws them every frame", () => {
  const world = (x: number) => { const m = new Float32Array(16); m[12] = x; return m; };
  const a = { world: world(1), team: 0 }, b = { world: world(2), team: 0 };
  const steps = new Map<unknown, number[]>([[a, []], [b, []]]);
  const state = (inst: unknown) => ({ step: (dt: number) => steps.get(inst)!.push(dt) });
  let drawnItems = 0;
  const view = {
    showEffects: true, showWeather: false, weather: [], target: [0, 0, 0], distance: 1000, lastParticleTime: -1, particleDt: 0,
    hiddenGroups: new Set(), tone: 1, gameView: false, groupShown: TerrainRenderer.prototype.groupShown,
    batches: [{ group: "doodads", instances: [a, b], effects: { model: {}, textures: [], classic: false }, gpu: {} }],
    particleStates: new Map([[a, state(a)], [b, state(b)]]), popcornStates: new Map(),
    particleRenderer: { draw: (_vp: unknown, _eye: unknown, items: unknown[]) => { drawnItems += items.length; } },
    frameCost: { stepMs: 0, stepped: 0, popcorn: 0 }, thinParticles: true, frameNo: 0, particleOwed: new WeakMap(), popcornOwed: new WeakMap(),
  };
  const draw = TerrainRenderer.prototype["drawParticles"] as (this: unknown, vp: unknown, eye: unknown, fog: null) => void;
  const dts: number[] = [];
  for (let frame = 1; frame <= 6; frame++) {
    view.frameNo = frame;
    // Each frame some time on (drawParticles measures it from its last call).
    const until = performance.now() + 2;
    while (performance.now() < until) { /* wait */ }
    draw.call(view, new Float32Array(16), [0, 0, 0], null);
    dts.push(view.particleDt);
  }
  assert.equal(drawnItems, 12, "both drawn every frame");
  for (const inst of [a, b]) assert.equal(steps.get(inst)!.length, 3, "each stepped every other frame");
  assert.notDeepEqual(steps.get(a), steps.get(b), "half of them in each frame");
  // What an object wasn't stepped by is added to its next step: none of the time is lost but the last frame's.
  const sum = (v: number[]) => v.reduce((s, x) => s + x, 0);
  const lost = (inst: unknown) => sum(dts) - sum(steps.get(inst)!);
  assert.ok(Math.abs(lost(a)) < 1e-9 || Math.abs(lost(a) - dts[5]) < 1e-9, `a: ${lost(a)}`);
  assert.ok(Math.abs(lost(b)) < 1e-9 || Math.abs(lost(b) - dts[5]) < 1e-9, `b: ${lost(b)}`);
  view.thinParticles = false;
  draw.call(view, new Float32Array(16), [0, 0, 0], null);
  assert.deepEqual([...steps.values()].map((s) => s.length), [4, 4], "control: near, each is stepped every frame");
});

test("models count as standing in the water on and next to its tiles, up to a little above its surface", () => {
  // A 5 × 4 tile map with one pool tile at (2, 1), its surface at 100, and a higher pool tile at (4, 3), at 300.
  const wet = wetLevels(5, 4, (x, y) => (x === 2 && y === 1 ? 100 : x === 4 && y === 3 ? 300 : null), 1);
  const at = (x: number, y: number) => wet[y * 5 + x];
  assert.equal(at(2, 1), 100);
  assert.equal(at(1, 0), 100, "a tile next to it (across a corner too)");
  assert.equal(at(3, 2), 300, "next to both: the higher surface");
  assert.equal(at(0, 3), -Infinity, "two tiles away: dry");
  assert.equal(at(4, 0), -Infinity);
  // The renderer's test of a model's origin, with that map at offset (0, 0).
  const view = { terrain: { offsetX: 0, offsetY: 0, width: 6, height: 5 }, meshes: { wet } } as unknown as TerrainRenderer;
  const standsIn = (x: number, y: number, z: number) => TerrainRenderer.prototype["underWater"].call(view, new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]));
  assert.equal(standsIn(320, 200, 100), true, "a swimming naga on the surface");
  assert.equal(standsIn(320, 200, -200), true, "a unit wading on the bed");
  assert.equal(standsIn(320, 200, 110), true, "a little above the surface");
  assert.equal(standsIn(320, 200, 300), false, "a flying unit over the water");
  assert.equal(standsIn(200, 64, 100), true, "on the shore tile next to it, at the water's height");
  assert.equal(standsIn(200, 64, 180), false, "a tree on the bank above it");
  assert.equal(standsIn(64, 450, 0), false, "away from the water");
  assert.equal(standsIn(-50, 200, 0), false, "off the map");
});

// Lordaeron Summer's ramp from TerrainArt\Water.slk (Smin/Smax/Dmin/Dmax: r, g, b, a in 0–1).
const LORDAERON = {
  shallowMin: [1, 1, 1, 10 / 255], shallowMax: [117 / 255, 117 / 255, 200 / 255, 219 / 255],
  deepMin: [117 / 255, 117 / 255, 200 / 255, 219 / 255], deepMax: [96 / 255, 96 / 255, 192 / 255, 250 / 255],
};
const near = (a: number[], b: number[]) => assert.ok(a.every((v, k) => Math.abs(v - b[k]) < 1e-6), `${a} ≠ ${b}`);

test("without water tinting the water keeps the tileset's colour ramp", () => {
  const ramp = waterRamp(LORDAERON, null);
  for (const k of ["shallowMin", "shallowMax", "deepMin", "deepMax"] as const) near(ramp[k], LORDAERON[k]);
});

test("the map's water tint multiplies the ramp's colour, stored blue first, as the World Editor draws SD water", () => {
  // 03b_Water_Tint: war3map.w3i holds 100, 100, 255, 255; its script says SetWaterBaseColor( 255, 100, 100, 255 ):
  // red. The World Editor (we-drive, SD, unlit, 2026-11-13) draws its deep water dark purple, 39, 19, 53: the red
  // tint times Lordaeron's blue ramp times the (blue) water texture, whose colour is kept.
  const ramp = waterRamp(LORDAERON, [100, 100, 255, 255]);
  const red = [1, 100 / 255, 100 / 255];
  for (const k of ["shallowMin", "shallowMax", "deepMin", "deepMax"] as const) {
    near(ramp[k], [LORDAERON[k][0] * red[0], LORDAERON[k][1] * red[1], LORDAERON[k][2] * red[2], LORDAERON[k][3]]);
  }
  // Lordaeron's Water00 averages 104, 117, 183: the deep water the shader gives (ramp times texture, alpha 250/255
  // over the bed) comes within a few levels of the editor's.
  const texture = [104, 117, 183], editor = [39, 19, 53];
  const deep = ramp.deepMax.slice(0, 3).map((c, k) => c * texture[k]);
  deep.forEach((v, k) => assert.ok(Math.abs(v - editor[k]) <= 4, `deep water ${deep.map(Math.round)} against the editor's ${editor}`));
  // The tint's alpha makes all of it more see-through, the shore still fading out.
  const half = waterRamp(LORDAERON, [100, 100, 255, 51]);
  near([half.shallowMin[3], half.deepMax[3]], [(10 / 255) * 0.2, (250 / 255) * 0.2]);
});

test("classic water is lit by the unit light's intensities alone, as the World Editor's under each tileset's lights", () => {
  // The game's unit lights at 06:00 (ambient colour × intensity, the sun's, its direction) and the editor's deep
  // Lordaeron water under them (we-drive, SD, the w3i's light environment; 39, 46, 136 with View > Lighting off).
  const sun: [number, number, number] = [-0.675, -0.406, 0.616], white: [number, number, number] = [1.295, 1.295, 1.295];
  const lights: [string, SceneLight, number[]][] = [
    ["Lordaeron", { dir: sun, diffuse: white, ambient: [0.252, 0.252, 0.294], levels: [0.3, 1.3] }, [43, 50, 149]],
    ["Ashenvale", { dir: sun, diffuse: white, ambient: [0.395, 0.446, 0.471], levels: [0.5, 1.3] }, [51, 59, 175]],
    ["Felwood", { dir: sun, diffuse: white, ambient: [0.316, 0.357, 0.376], levels: [0.4, 1.3] }, [48, 55, 163]],
    ["Dalaran", { dir: sun, diffuse: white, ambient: [0.609, 0.546, 0.592], levels: [0.7, 1.3] }, [60, 69, 181]],
    // Its light shines upwards: the ambient alone.
    ["Dungeon", { dir: [0.559, -0.298, -0.774], diffuse: [0.307, 0.414, 1.6], ambient: [0.4, 0.4, 0.4], levels: [0.4, 1.6] }, [17, 20, 55]],
  ];
  // Lordaeron's deep ramp (96, 96, 192 at alpha 250) times the light, no brighter than white, times the texture's mean
  // (105, 117.5, 184), over the bed 35, 114, 22: what WATER_FS draws.
  const texture = [105, 117.5, 183.8], bed = [35, 114, 22], alpha = 250 / 255;
  for (const [name, light, editor] of lights) {
    const level = waterLight(light);
    const drawn = LORDAERON.deepMax.slice(0, 3).map((c, k) => Math.min(1, c * level) * texture[k] * alpha + bed[k] * (1 - alpha));
    drawn.forEach((v, k) => assert.ok(Math.abs(v - editor[k]) <= 2.5, `${name}: ${drawn.map(Math.round)} against the editor's ${editor}`));
  }
  // The same grey whatever the ambient's colour, and not the terrain light's level (Lordaeron's 0.2 + 1.3 × 0.616).
  assert.ok(Math.abs(waterLight(lights[0][1]) - 1.1008) < 1e-3);
  assert.ok(Math.abs(waterLight(lights[4][1]) - 0.4) < 1e-9, "a light from below adds nothing");
  // View > Lighting off: as it is. A light that isn't a lighting model's goes by its brightest channels.
  assert.equal(waterLight(null), 1);
  assert.ok(Math.abs(waterLight({ dir: [0, 0, 2], diffuse: [0.2, 0.6, 0.4], ambient: [0.1, 0.3, 0.2] }) - 0.9) < 1e-9);
});

test("classic water takes the objects' shadow images off its surface, not the baked map (war3map.shd)", () => {
  // we-drive SD, pc-water.w3x (branch we-picture-checks): in the cliff's shd cells the editor's lake (60 deep) keeps 0.69,
  // 0.82, 0.96 of its open colour (the bed's shadow seen through), under a barracks' image what Studio's keeps.
  assert.deepEqual(waterShadowDark([0.35, 0.41]), [0, 0.41]);
  assert.deepEqual(waterShadowDark([0.35, 0]), [0, 0], "no images (real shadows stand in): nothing");
});

test("a real shadow on HD water darkens its own colour and reflection by depth, as the editor's", () => {
  // 10 to 12 deep: nothing taken (the shadow shows on the bed seen through); deep water: the measured share; lit: all.
  assert.deepEqual(waterShadowKeep(10, 0), [1, 1, 1]);
  assert.deepEqual(waterShadowKeep(12, 0), [1, 1, 1]);
  // 8 deep and shallower (water-shadows.mjs --game-view on, 2026-12-02): the editor's blue kept over a shadow is 0.547 on
  // average of three rounds, green 0.447; Studio's water keeps A + B × keep of it, A 0.291 / 0.390 (all its own light
  // taken) and B 0.342 / 0.059 (none taken gave 0.633 / 0.449): the keep it needs is 0.75 blue, 0.97 green.
  for (const depth of [8, 6, 2]) {
    const k = waterShadowKeep(depth, 0);
    assert.ok(Math.abs(0.291 + 0.342 * k[2] - 0.547) < 0.03 && Math.abs(0.39 + 0.059 * k[1] - 0.447) < 0.01, `${depth} deep: ${k}`);
  }
  assert.deepEqual(waterShadowKeep(8, 1), [1, 1, 1]);
  assert.deepEqual(waterShadowKeep(200, 1), [1, 1, 1]);
  const deep = waterShadowKeep(130, 0);
  assert.deepEqual(waterShadowKeep(400, 0), deep);
  const a = waterShadowKeep(30, 0), b = waterShadowKeep(45, 0), mid = waterShadowKeep(37.5, 0);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(mid[k] - (a[k] + b[k]) / 2) < 1e-9, "halfway between two knots, halfway between their keeps");
  const half = waterShadowKeep(130, 0.5);
  for (let k = 0; k < 3; k++) assert.ok(Math.abs(half[k] - (1 + deep[k]) / 2) < 1e-9, "half lit, half the shadow");
  // scripts/water-shadows.mjs --game-view on (2026-11-29; Shadows is locked in the game view, so the pictures with no
  // shadow are the same map without the trees): per depth the editor's kept light over a tree's shadow (green, blue) and
  // the keep Studio's water had to take for its own to match: the first rule's 0.585 / 0.78 from 70 deep on gave 0.566 /
  // 0.772 at 80 deep against the editor's 0.618 / 0.779, and so on, and a keep moves the kept light by about its share
  // (B, 0.4 at 45 deep to 1 from 100). The table's keeps are those, to within what two rounds scatter (0.02).
  const needed: [number, number, number][] = [
    // depth, keep green, keep blue
    [20, 0.86, 0.93], [30, 0.79, 0.91], [45, 0.808, 0.888], [60, 0.708, 0.84], [70, 0.69, 0.826],
    [80, 0.66, 0.788], [100, 0.611, 0.772], [130, 0.598, 0.782],
  ];
  for (const [depth, g, b] of needed) {
    const keep = waterShadowKeep(depth, 0);
    assert.ok(Math.abs(keep[1] - g) < 0.02 && Math.abs(keep[2] - b) < 0.02, `${depth} deep: ${keep.map((v) => v.toFixed(3))} against ${g}, ${b}`);
  }
  // from 10 to 12 deep nothing is taken, deeper than 130 the keep stays
  assert.deepEqual(waterShadowKeep(11, 0), [1, 1, 1]);
  assert.ok(waterShadowKeep(130, 0)[1] < waterShadowKeep(60, 0)[1] && waterShadowKeep(60, 0)[1] < waterShadowKeep(20, 0)[1], "darker with depth");
});

test("set_sky's waterTint is the colour white shallows take, as \"#rrggbb\" and as [red, green, blue]", () => {
  for (const waterTint of ["#dc5028", [220, 80, 40]]) {
    const doc: Record<string, any> = { version: 31, flags: 0 };
    applySky(doc, { waterTint }, { tilesets: [] });
    assert.deepEqual(waterRamp(LORDAERON, doc.waterTint).shallowMin.slice(0, 3).map((c) => Math.round(c * 255)), [220, 80, 40], JSON.stringify(waterTint));
  }
});

test("a texture's mean red and green come from a small mip level", () => {
  const level = (w: number, h: number, rgba: number[]) => ({ width: w, height: h, rgba: new Uint8ClampedArray(rgba) });
  const asked: number[] = [];
  const img = {
    format: "t", width: 64, height: 64, hasAlpha: false, mipCount: 4,
    // Levels 64, 32, 16, 8: the 16-high one is read.
    mip(l: number) { asked.push(l); return l === 2 ? level(1, 2, [255, 51, 255, 255, 0, 0, 0, 255]) : level(1, 1, [9, 9, 9, 255]); },
  };
  assert.deepEqual(meanRedGreen(img), [0.5, 0.1]);
  assert.deepEqual(asked, [2]);
  assert.equal(meanRedGreen({ ...img, mip() { throw new Error("truncated"); } }), null, "an image that can't be decoded");
});

test("a shore corner's water depth and surface are its own stored level's: the water tilts down to it, the ground cuts it", () => {
  // Map 03's lake edge: two wet corners (12 and 21 deep at 247.9) and two dry ones on the bank at 256.
  const wet = (height: number) => ({ height, water: 247.9, hasWater: true, layer: 2 });
  const dry = (water: number) => ({ height: 256, water, hasWater: false, layer: 2 });
  // Dry corners stored far below (the default, -346 under the bank): the surface tilts down to them, under the
  // ground right past the wet corners, so the edge follows the wet corners tile by tile, as in the World Editor.
  const low = waterTile([wet(235.9), wet(226.9), dry(-90), dry(-90)])!;
  assert.deepEqual(low.z, [247.9, 247.9, -90, -90], "the surface tilts down to the stored level");
  near(low.depth, [12, 21, -346, -346]);
  // A round lake 100 deep on flat ground 0, the shore corners stored at 0 (surface -89.6): the surface runs from 100 down
  // to -89.6 and the ground cuts it 53% of the way (the World Editor: stepped outline with a hard edge, not a fade).
  const lake = waterTile([{ height: 0, water: 100, hasWater: true, layer: 2 }, { height: 0, water: 100, hasWater: true, layer: 2 }, { height: 0, water: -89.6, hasWater: false, layer: 2 }, { height: 0, water: -89.6, hasWater: false, layer: 2 }])!;
  near(lake.z, [100, 100, -89.6, -89.6]);
  assert.ok(Math.abs(lake.z[0] / (lake.z[0] - lake.z[2]) - 0.5274) < 1e-3, "53% of the way");
  // Dry corners stored at the lake's level: the water fades out just past them, a smooth edge.
  near(waterTile([wet(235.9), wet(226.9), dry(247.9), dry(247.9)])!.depth, [12, 21, -8.1, -8.1]);
  // A cliff tile: the dry corners on top keep the wet ones' depth (the wall goes down into the water).
  const cliffTop = { height: 384, water: -90, hasWater: false, layer: 3 };
  near(waterTile([wet(235.9), wet(226.9), cliffTop, cliffTop])!.depth, [12, 21, 21, 21]);
  assert.deepEqual(waterTile([wet(235.9), wet(226.9), cliffTop, cliffTop])!.z, [247.9, 247.9, 247.9, 247.9], "the cliff's dry corners keep the lake's level");
  assert.equal(waterTile([dry(-90), dry(-90), dry(-90), dry(-90)]), null, "no wet corner");
  assert.equal(waterTile([{ ...wet(250), water: 247.9 }, dry(247.9), dry(247.9), dry(247.9)]), null, "the ground above the surface everywhere");
});

test("with Lighting off the ground is evenly lit, slopes as bright as flat ground (the World Editor's, SD and HD)", () => {
  // we-drive 2026-12-02 (branch fix-slope-light): the editor's planes falling up to 1.5 a tile within 0.03 / 0.05 of flat ground.
  const l = GROUND_DEFAULT;
  for (const tone of [1, 2] as const) {
    const at = (n: number[]) => groundLight(l.ambient[1], l.diffuse[1], groundNormal(tone, n), l.dir, shadeWrap(tone, l), 0, 1, groundFloor(tone, l));
    const flat = at([0, 0, 1]);
    assert.ok(Math.abs(flat - 1) < 1e-9, `flat ground keeps its texture's colour (${flat})`);
    for (const n of [[0.83, 0, 0.55], [-0.83, 0, 0.55], [0, 0.6, 0.8], [0.3, -0.4, 0.87]]) assert.ok(Math.abs(at(n) - flat) < 1e-9, `tone ${tone}, normal ${n}: ${at(n)}`);
  }
});
