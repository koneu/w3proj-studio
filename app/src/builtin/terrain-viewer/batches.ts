// What the terrain renderer (renderer.ts) draws, as plain data, and the pure rules it draws them by: rings, markers,
// what a pick finds, placed objects' instances and batches (their groups' order, particles, which go in the water's
// depth picture or cast the sun's shadow, their edge shade and light), and the editor's solid marks' look. renderer.ts
// re-exports them, so the modules that name them keep importing them from there.

import type { SceneLight } from "../../lib/model/dnclight";
import type { Model } from "../../lib/model/mdx";
import { particleDensity, ParticleInstance } from "../../lib/model/particles";
import type { PopcornEffect } from "../../lib/model/popcorn/effect";
import { NO_TEAM, type Clock, type EdgeShade, type InstanceRuns, type Mat4, type ModelGpu, type Vec3 } from "../../lib/model/renderer";
import { hdMarkerLight, type Tone } from "../../lib/model/tone";
import { waterSurfaceAt, type Terrain } from "../../lib/terrain/w3e";
import type { Placed } from "./objects";

/** Ground light without the map's lighting: an even light, slopes as bright as flat ground. The World Editor's view
 *  with Lighting off shows its planes falling 0.125 to 1.5 a tile within 0.03 of flat ground in SD and within 0.05 in HD
 *  (we-drive, branch fix-slope-light, 2026-12-02), where the soft ambient and light from the south-west this was took
 *  0.34 off a plane falling 1.5 a tile east. */
export const GROUND_DEFAULT: SceneLight = { dir: [0, 0, 1], diffuse: [0, 0, 0], ambient: [1, 1, 1] };

/** A ground-following circle (selection, brush outline). */
export interface Ring {
  x: number;
  y: number;
  /** Height of the ring when it doesn't follow the ground: round a doodad that has a height of its own. */
  z?: number;
  r: number;
  rgb: Vec3;
  /** A square outline (half side `r`) instead of a circle. */
  square?: boolean;
  /** A closed line through these points (x, y; on the ground or at `z`) instead of a circle: `x`, `y`, `r` unused. */
  outline?: readonly (readonly [number, number])[];
  /** An `outline` drawn as the editor draws its camera bounds: one pixel wide, each pixel fully covered (the canvas
   *  smooths a GL line over two pixels at half strength). */
  crisp?: boolean;
  /** With `crisp`: two pixels wide (each pixel also fills its right and lower neighbour), as the editor's selected camera circle. */
  wide?: boolean;
  /** A disc (half transparent, in the ring's colour) instead of a line; needs `r`. */
  filled?: boolean;
}

export interface Marker {
  x: number;
  y: number;
  z: number;
  rgb: Vec3;
}

/** What a placed object is, for picking. */
export interface PickInfo {
  /** Object data kind: w3d, w3b, w3u or w3t. */
  kind: string;
  id: string;
  /** Base object of a custom id. */
  base?: string;
  /** Position in the placement file's list. */
  index: number;
  placed: Placed;
  model: string;
  /** Model scale on top of the placement's own (units' skin scale). */
  extraScale: number;
  /** The scales it's drawn within (objects.ts scaleRange: a doodad type's minScale to maxScale); none: as stored. */
  scaleRange?: readonly [number, number];
}

export interface ObjectInstance {
  world: Mat4;
  team: number;
  /** Which of its model's start moments it stands in (animvariety instancePhase, 0 to PHASES - 1; none: the first),
   *  so copies of one model move out of step in one draw. */
  phase?: number;
  pick?: PickInfo;
  /** World-space bounding sphere [x, y, z, r]. */
  sphere?: [number, number, number, number];
  /** The model's own bounding sphere [x, y, z, r], in model space: `sphere` is it placed by `world`. */
  bounds?: readonly [number, number, number, number];
  /** Drawn with another instance (a doodad's click helper): `world` is the owner's world times `local`, made again
   *  each frame, so it moves and turns with the owner. Such an instance has no `pick` of its own. */
  follows?: { owner: ObjectInstance; local: Mat4 };
}

/** Particle emitters drawn for a batch's instances: the model's own, or (`classic`) those of the
 *  game's classic model for a Reforged one whose effects are PopcornFX. */
export interface EffectSource {
  model: Model;
  textures: (WebGLTexture | null)[];
  nodeWorld: Mat4[];
  clock: Clock;
  classic: boolean;
  /** The model's PopcornFX emitters (CORN): the effect of each (null: none) and their pictures by name as they load
   *  (a loader keeps them while a shown effect has them, as it keeps `textures`). */
  popcorn?: { effects: (PopcornEffect | null)[]; textures: Map<string, WebGLTexture | null> };
}

/** The order object groups are drawn in; others come after, in the order they came. */
export const GROUP_ORDER = ["cliffs", "specials", "shoreline", "doodads", "units"];

/** Whether a group's particles are drawn after the water, over it: the shoreline's waves. The World Editor's foam on a
 *  shore tile whose surface tilts down to its dry corners lies over that water (SD, `make-water-lake.mjs --depth 100`,
 *  16 frames with and without the map's shore waves, branch fix-foam-dots 2026-12-03); drawn before it, as every other
 *  model's particles are (a footman's under the surface stays under it), the water covered most of it. */
export function particlesAfterWater(group: string): boolean {
  return group === "shoreline";
}

/** The particles of a placed model (doodad, unit, shore wave, …) as the World Editor runs them at a particle detail
 *  (terrain.particles.detail): at its default, medium, half each emitter's steady emission rate. At the model's own
 *  rate Studio's shore foam had twice the light of the editor's (SD, `make-water-lake.mjs --depth 100`). Weather
 *  keeps its own rates. */
export function placedParticles(model: Model, detail: unknown, random: () => number = Math.random): ParticleInstance {
  return new ParticleInstance(model, random, undefined, particleDensity(detail));
}

/** The batches with one group's replaced, at the group's place in GROUP_ORDER. */
export function withGroup<B extends { group: string }>(batches: readonly B[], group: string, replacement: readonly B[]): B[] {
  const rank = (g: string) => { const i = GROUP_ORDER.indexOf(g); return i < 0 ? GROUP_ORDER.length : i; };
  const others = batches.filter((b) => b.group !== group);
  const at = others.findIndex((b) => rank(b.group) > rank(group));
  return at < 0 ? [...others, ...replacement] : [...others.slice(0, at), ...replacement, ...others.slice(at)];
}

/** One model placed any number of times; `group` is a toggle name (e.g. "doodads"). */
export interface ObjectBatch {
  group: string;
  gpu: ModelGpu;
  instances: ObjectInstance[];
  effects?: EffectSource;
  /** Bend the model onto the ground height map (cliffs). */
  followGround?: boolean;
  /** Drawn see-through with this colour and alpha, among the blended layers (start buildings). */
  tint?: [number, number, number, number];
  /** Every layer's colour is multiplied by this (r, g, b in 0-1; a unit's Tinting Color), nothing else changes. */
  paint?: [number, number, number];
  /** Only the editor shows it (start locations, start buildings): left out in game view (`showEditorOnly`). */
  editorOnly?: boolean;
  /** Copies that never move (the ground's foliage, `instances` empty): their world matrices one after the other
   *  (INSTANCE_BYTES each, uploaded once), in chunks culled whole by a sphere [x, y, z, r] instead of one by one. */
  fixed?: FixedInstances;
  /** DrawOptions.alphaMip of its cut-out layers (the foliage's grass). */
  alphaMip?: number;
  /** DrawOptions.mipCap of its layers (the foliage's grass: the full-size texture at every distance). */
  mipCap?: number;
  /** Foliage.txt's WindStrength: the clumps sway by it (sway.ts); 0 or none: still. */
  wind?: number;
}

/** ObjectBatch.fixed. */
export interface FixedInstances {
  data: Float32Array;
  chunks: { first: number; count: number; sphere: [number, number, number, number] }[];
}

/** The runs of fixed instances to draw: the chunks in view (`inView`), neighbours in the buffer joined into one run. */
export function fixedRuns(chunks: FixedInstances["chunks"], inView: (sphere: [number, number, number, number]) => boolean): InstanceRuns["runs"] {
  const runs: InstanceRuns["runs"] = [];
  for (const c of chunks) {
    if (!c.count || !inView(c.sphere)) continue;
    const last = runs[runs.length - 1];
    if (last && last.first + last.count === c.first) last.count += c.count;
    else runs.push({ team: NO_TEAM, first: c.first, count: c.count });
  }
  return runs;
}

/** Whether a batch's models standing in HD water go into its depth picture (drawWaterDepth), so the water over them
 *  is as shallow as it is to them. Not see-through previews, cliffs or the shoreline's waves; nor the editor's own
 *  marks (start locations and their start buildings, `editorOnly`): the World Editor shows the start location's ring
 *  under HD water, coloured by it as the ground there, where in the depth picture the water over the flat ring
 *  thinned to nothing and the ring lay on top. */
export function inWaterDepth(b: Pick<ObjectBatch, "group" | "tint" | "followGround" | "editorOnly">): boolean {
  return !b.tint && !b.followGround && b.group !== "shoreline" && !b.editorOnly;
}

/** Whether water is drawn anywhere over the rectangle (x0, y0 its south-west corner), sampled every 32 units. */
export function rectHasWater(t: Terrain, x0: number, y0: number, w: number, h: number): boolean {
  const nx = Math.max(1, Math.ceil(w / 32)), ny = Math.max(1, Math.ceil(h / 32));
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) if (waterSurfaceAt(t, x0 + (w * i) / nx, y0 + (h * j) / ny) !== null) return true;
  return false;
}

/** Whether a batch's objects cast HD's real shadows: not see-through previews, the shoreline's waves or the cliffs.
 *  The World Editor's HD view casts nothing from cliffs, nor from the ground itself: cliff.w3m's picture is the same
 *  with View > Shadows on and off (we-drive, 2026-11-09). */
export function castsSunShadow(b: Pick<ObjectBatch, "group" | "instances" | "tint" | "followGround">): boolean {
  return b.instances.length > 0 && !b.tint && !b.followGround && b.group !== "cliffs" && b.group !== "shoreline";
}

/** Whether a light has a sun to cast HD's real shadows: a lighting model with ambient light alone has none (the World
 *  Editor's HD view shows no shadow under one: make-light-hd.mjs --sun 0 --amb 1, we-drive 2026-12-03, where Studio drew
 *  the trees' shadows lighter than the lit ground, its shade's ambient). */
export function hasSun(light: Pick<SceneLight, "diffuse"> | null): boolean {
  return !!light && Math.max(...light.diffuse) > 0;
}

/** How high over a cliff level a cliff model's foot is lit as the ground (DrawOptions.cliffFoot). Both art sets'
 *  straight cliffs rise to 17 and then 31 units before the face: in the classic ones that is all grass, in Reforged's
 *  the rock already starts above 17 (compared with the World Editor, docs/testing/lighting-and-shadows.md). */
export const CLIFF_FOOT = { classic: 40, hd: 17 };

/** How a batch's models take the border's shade past the playable map (EdgeShade's mode). The World Editor (we-drive,
 *  game view on and off, branch border-shade-models, 2026-11-13; docs/testing/terrain-and-water.md "Border shade"): the cliffs and the special
 *  doodads, which are the ground's, as the ground and per pixel ("pixel": a cliff fades across the edge as the ground,
 *  three tiles past it a hollow keeps 0.146 of its colour, the SD ground 0.149); units, items and start locations black,
 *  whole, when the tile under them lies past the edge ("tile": a footman at the edge's corner line is lit, one 64
 *  further out black, in both modes); doodads and trees so in SD, and in HD the whole model as the ground at its origin
 *  ("object": a tree on the corner line is shaded whole, a hay cart 32 inside lit; three tiles out a tree keeps 0.107,
 *  a hay cart 0.071, the HD ground 0.088). The shore's waves lie on the border's black water: black. */
export function edgeMode(b: Pick<ObjectBatch, "group" | "followGround">, tone: Tone): EdgeShade["mode"] {
  // The ground's foliage (HD only) fades per pixel as the ground under it: the editor's clumps in the fade keep the
  // ground's light there (checker map, `--look -3600,0,1200,270`, columns 870 to 900: green 69 on ground of 71), where
  // "object"'s unspread shade at their origins left Studio's twice as bright as the ground (119 on 59; branch
  // fix-rain-grass, 2026-12-02).
  if (b.group === "cliffs" || b.group === "foliage" || b.followGround) return "pixel";
  return b.group === "doodads" && tone === 2 ? "object" : "tile";
}

/** Which of the map's two lights a batch's models take (the unit light: the World Editor's for units; lighting.ts
 *  ownLightFile says which of war3map.w3l's slots that is): units, doodads and trees the unit light, the ground's own
 *  models (cliffs, special doodads, the shore's waves) the terrain light. On light-slots-*.w3x (make-light-slots.mjs:
 *  a green first slot, a magenta second, each switched off in turn; we-drive, branch we-compare-13, 2026-11-19, game
 *  view) the editor's rocks and trees went with the first slot, as the footmen, in SD (rock 45, 40, 19 with both, 47,
 *  47, 20 with the first alone, 85, 45, 33 with the second alone) and in HD, and the ground with the second. */
export function lightSlotOf(group: string): "unit" | "terrain" {
  return group === "units" || group === "doodads" ? "unit" : "terrain";
}

/** Whether a set of solid marks (setShapes' triangles, 10 floats a corner) is see-through: some corner's alpha under 1.
 *  Such a set is blended over what's drawn and writes no depth, so each face blends over those behind it whatever the
 *  order: as the World Editor draws its camera model (blended at alpha 0.5, the lens showing through the box). */
export function shapesSeeThrough(triangles: readonly number[]): boolean {
  for (let i = 9; i < triangles.length; i += 10) if (triangles[i] < 1) return true;
  return false;
}

/** The light solid marks (setShapes: the camera model) are lit by: in HD the camera model's (tone.ts hdMarkerLight) of
 *  the units' light, in SD that light as it is, without the map's lighting the ground's even light (GROUND_DEFAULT:
 *  with Lighting off the editor's camera model keeps its colour on every face). */
export function shapeLight(tone: Tone, unitLight: SceneLight | null): SceneLight {
  if (!unitLight) return GROUND_DEFAULT;
  return tone === 2 ? hdMarkerLight(unitLight) : unitLight;
}

/** The one colour (r, g, b in 0..1) of a set of solid marks (setShapes' triangles), or null when their corners' colours
 *  differ or there are none: HD blends a see-through set of one colour before the picture's curve (drawLinearShapes). */
export function shapesTint(triangles: readonly number[]): Vec3 | null {
  if (triangles.length < 10) return null;
  const tint: Vec3 = [triangles[6], triangles[7], triangles[8]];
  if (!tint.every((v) => Number.isFinite(v))) return null;
  for (let i = 10; i + 9 < triangles.length; i += 10) {
    if (triangles[i + 6] !== tint[0] || triangles[i + 7] !== tint[1] || triangles[i + 8] !== tint[2]) return null;
  }
  return tint;
}
