// The terrain view zoomed far out, with much of the map in view (Echo Isles whole, at the view's opening distance): what
// it draws less often there, where a model is a few pixels and a shadow's texel many world units. Nothing changes at
// a normal zoom (FAR_TILE_PX), nor in a frame drawn for a change (an edit, the camera, the size): only frames drawn
// because time moved on (the animation, particles and water) are cheaper.
//  - Models a few pixels on screen are posed every second or fourth of those frames (poseEvery), spread over the frames
//    so the work is even; models whose particles follow their pose, a placement preview's and those never posed are
//    posed every frame.
//  - The sun's shadow map, HD water's depth picture and mirror of the models, and the soft particles' depth picture are
//    drawn every KEEP_FRAMES frames, each on frames of its own, and kept for the frames between, while the camera, the
//    light and the view's size are as they were.
//  - Each object's particles are stepped every few frames (PARTICLES_EVERY, POPCORN_EVERY), by the time since their last
//    step; a PopcornFX effect not stepped shows its last quads again.

import type { ModelGpu, Vec3 } from "../../lib/model/renderer";

/** Gathering the instances in view notes per model the radius in pixels of its largest one (px): `scale` the pixels a
 *  world unit spans one unit from the eye (the canvas's height over 2 tan(fov / 2)). And for its textures' size
 *  (viewtextures.ts) the pixels a model unit spans at most (near; Infinity: needed whole), and the texels of the sun's
 *  shadow map it spans where the model casts into the view (cast). `forward`: the way the camera looks. */
export interface ViewSizes {
  eye: Vec3;
  forward: Vec3;
  scale: number;
  px: Map<ModelGpu, number>;
  near: Map<ModelGpu, number>;
  cast: Map<ModelGpu, number>;
}

/** No sizes noted yet. */
export function viewSizes(eye: Vec3, target: Vec3, scale: number): ViewSizes {
  const d = [target[0] - eye[0], target[1] - eye[1], target[2] - eye[2]], l = Math.hypot(d[0], d[1], d[2]) || 1;
  return { eye, forward: [d[0] / l, d[1] / l, d[2] / l], scale, px: new Map(), near: new Map(), cast: new Map() };
}

/** The largest scale a world matrix gives an axis of its model. */
export function worldScale(m: ArrayLike<number>): number {
  return Math.sqrt(Math.max(m[0] * m[0] + m[1] * m[1] + m[2] * m[2], m[4] * m[4] + m[5] * m[5] + m[6] * m[6], m[8] * m[8] + m[9] * m[9] + m[10] * m[10]));
}

/** The pixels a model unit of an instance spans at most: at the point of its bounding sphere (moved by up to `lift`)
 *  nearest to the camera. */
export function pixelsPerModelUnit(inst: { world: ArrayLike<number>; sphere?: readonly number[] }, s: Pick<ViewSizes, "eye" | "forward" | "scale">, lift = 0): number {
  const b = inst.sphere;
  if (!b) return Infinity;
  const depth = (b[0] - s.eye[0]) * s.forward[0] + (b[1] - s.eye[1]) * s.forward[1] + (b[2] - s.eye[2]) * s.forward[2] - b[3] - lift;
  return (worldScale(inst.world) * s.scale) / Math.max(depth, 16);
}

/** The radius in pixels of a bounding sphere (x, y, z, radius) seen from the eye; one without a sphere counts as large. */
export function sizeOnScreen(sphere: readonly [number, number, number, number] | undefined, s: Pick<ViewSizes, "eye" | "scale">): number {
  if (!sphere) return Infinity;
  const d = Math.hypot(sphere[0] - s.eye[0], sphere[1] - s.eye[1], sphere[2] - s.eye[2]);
  return (sphere[3] * s.scale) / Math.max(d, sphere[3], 1);
}

/** Pixels a world unit spans at the camera's target, for a canvas `height` pixels high, a vertical field of view `fov`
 *  (radians) and the camera `distance` from its target. */
export function pixelsPerUnit(height: number, fov: number, distance: number): number {
  return height / (2 * Math.tan(Math.max(1e-3, fov) / 2) * Math.max(1, distance));
}

/** Below this many pixels for a tile (128 world units) at the camera's target the view is far out. The view 1650 away
 *  (the game camera's distance) shows a tile about 63 pixels wide on a 673 pixels high canvas: far out begins about
 *  three times as far, 5200 there; Echo Isles opens 14 746 away (a tile 7 pixels). */
export const FAR_TILE_PX = 20;

/** Whether a view showing `ppu` pixels per world unit at its target is far out (FAR_TILE_PX). */
export function isFarView(ppu: number): boolean {
  return ppu * 128 < FAR_TILE_PX;
}

/** How many frames lie between two poses of a model whose largest instance in view has a bounding radius of `px`
 *  pixels, in a far view: every frame from 64 pixels on, else every second (15 poses a second), below 16 pixels every
 *  fourth. A bounding radius is generous: Echo Isles' Lordaeron trees, seen whole, have one of about 40 pixels; its
 *  creeps 8 to 28. */
export function poseEvery(px: number): number {
  return px >= 64 ? 1 : px >= 16 ? 2 : 4;
}

/** Whether a model posed every `every` frames is posed at frame `frame`; `slot` spreads models over the frames. */
export function poseDue(frame: number, every: number, slot: number): boolean {
  return every <= 1 || (frame + slot) % every === 0;
}

/** How many frames of a far view one of its kept pictures serves (keepPicture): 7.5 new ones a second at the 30 frames
 *  a second the animation asks for. */
export const KEEP_FRAMES = 4;

/** Whether a picture of a far view drawn on the frames numbered `phase` modulo KEEP_FRAMES is kept at `frame`: in a
 *  frame drawn because time moved on, when it was drawn (`drawnAt`) on the last such frame (any frame drawn for a
 *  change in between drew it anew, and the next frame draws it again). */
export function keepPicture(frame: number, drawnAt: number, phase: number, timeOnly: boolean, far: boolean): boolean {
  if (!timeOnly || !far) return false;
  const since = (((frame - phase) % KEEP_FRAMES) + KEEP_FRAMES) % KEEP_FRAMES;
  return since !== 0 && drawnAt === frame - since;
}

/** Whether a placed object lies beyond the render distance (terrain.renderDistance, in map units; 0 is off): the
 *  nearest point of its bounding sphere (`sphere`: x, y, z, radius; without one, its origin `world[12..14]`) is further
 *  from the eye than `limit`. Squared, as this runs for every placed object of a frame. */
export function beyondDistance(eye: ArrayLike<number>, sphere: ArrayLike<number> | undefined, world: ArrayLike<number>, limit: number): boolean {
  if (!(limit > 0)) return false;
  const x = sphere ? sphere[0] : world[12], y = sphere ? sphere[1] : world[13], z = sphere ? sphere[2] : world[14];
  const reach = limit + (sphere ? Math.max(0, sphere[3]) : 0);
  const dx = x - eye[0], dy = y - eye[1], dz = z - eye[2];
  return dx * dx + dy * dy + dz * dz > reach * reach;
}

/** The setting terrain.renderDistance as a distance: a finite number above 0, else 0 (off). */
export function renderDistanceSetting(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/** What the objects a frame finds in view and casting depend on besides the camera (TerrainRenderer.gatherScene): per
 *  batch the batch, its instances' array and how many it holds, whether it is shown and whether it casts; and the
 *  switches that sort them. At any zoom, a frame drawn because time moved on, from the last frame's camera, over a scene
 *  that is the same (sameGather) takes the last frame's lists and instance buffers. */
export interface GatherScene {
  batches: { b: object; instances: readonly object[]; count: number; shown: boolean; casts: boolean }[];
  flags: string;
}

/** Whether two scenes are the same for finding what is in view (GatherScene). */
export function sameGather(a: GatherScene, b: GatherScene): boolean {
  if (a.flags !== b.flags || a.batches.length !== b.batches.length) return false;
  for (let i = 0; i < a.batches.length; i++) {
    const x = a.batches[i], y = b.batches[i];
    if (x.b !== y.b || x.instances !== y.instances || x.count !== y.count || x.shown !== y.shown || x.casts !== y.casts) return false;
  }
  return true;
}

/** How many frames of a far view lie between two steps of an object's classic particles, and of its PopcornFX effects
 *  (which run a script for every particle; the ones out of MOST_POPCORN's reach don't step at all). */
export const PARTICLES_EVERY = 2;
export const POPCORN_EVERY = 4;

/** Whether two matrices are the same (a picture made with one is good for the other). */
export function sameMatrix(a: ArrayLike<number> | null | undefined, b: ArrayLike<number> | null | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
