// What the terrain view shows, as the World Editor's View menu has it: each layer on or off, the terrain textured,
// as a wireframe or hidden, and game view (View > Lock to Game View Settings, key V), which shows the map as the
// game would and nothing of the editor's own. And the World Editor's keys for those items in the view.
// No editor state here: the viewer passes what it has, the tests pass made-up values.

import type { GridSize } from "./viewcmds";
import { WHEEL_ZOOM } from "./wheelzoom";
import { sample, type Clock } from "../../lib/model/sampling";
import type { Track } from "../../lib/model/mdx";

export type TerrainLook = "textured" | "wireframe" | "hidden";
export const TERRAIN_LOOKS: readonly TerrainLook[] = ["textured", "wireframe", "hidden"];
/** View > Terrain's key (Ctrl+T) goes round: textured, wireframe, hidden (the World Editor, we-drive 2026-11-09). */
export const nextTerrainLook = (t: TerrainLook): TerrainLook => TERRAIN_LOOKS[(TERRAIN_LOOKS.indexOf(t) + 1) % TERRAIN_LOOKS.length];

/** Everything the view can show or leave out. The first group is what the map looks like, the second the editor's
 *  own marks over it. */
export interface ViewSet {
  terrain: TerrainLook;
  /** View > Foliage (Ctrl+F): the ground's grass and stones (HD and the 3.0 art; foliage.ts). */
  foliage: boolean;
  doodads: boolean;
  units: boolean;
  water: boolean;
  blight: boolean;
  cliffs: boolean;
  effects: boolean;
  weather: boolean;
  /** The map's day and night lighting (off: an even light). */
  lighting: boolean;
  fog: boolean;
  grid: GridSize;
  naval: boolean;
  heights: boolean;
  cameras: boolean;
  /** Pathing - Ground. */
  pathing: boolean;
  regions: boolean;
  /** The Analysis layers (analysis.ts): doodads per block, the share of blocked pathing, walking distance from the
   *  start locations. Studio's own, view state only; game view hides them with the editor's marks. */
  analysisDensity: boolean;
  analysisBlocked: boolean;
  analysisDistance: boolean;
  /** The Replay layer (replaylayer.ts): the orders of a replay opened with Replay: Open…, per player. View state only. */
  replayOrders: boolean;
  lightRanges: boolean;
  /** View > Camera Bounds (B): a line round the map's camera bounds. */
  cameraBounds: boolean;
  /** View > Info Display (I): the start locations, and a ring round each unit that drops items. */
  info: boolean;
  /** A split terrain's subterrains: their rectangles (where corner and object ownership changes) and names. Studio's
   *  own mark (the World Editor has no subterrains); game view hides it with the editor's marks. */
  subterrains: boolean;
  /** A ring round each creep as far as it acquires targets (where it wakes up and attacks). Studio's own mark (the
   *  World Editor has none); game view hides it with the editor's marks. */
  acquireRanges: boolean;
}

/** The layers that are a picture laid over the ground (built per pathing cell, see refreshLayers). */
export const GROUND_LAYERS = ["naval", "heights", "cameras", "pathing", "regions", "analysisDensity", "analysisBlocked", "analysisDistance", "replayOrders"] as const;
export type GroundLayer = (typeof GROUND_LAYERS)[number];
/** The layers a View command switches on and off. */
export type ToggleLayer = GroundLayer | "lightRanges" | "cameraBounds" | "foliage" | "doodads" | "units" | "blight" | "info" | "effects" | "cliffs" | "subterrains" | "acquireRanges";

export interface Shown extends ViewSet {
  /** The start locations and the start buildings drawn in their rings (with Info Display). */
  starts: boolean;
}

/**
 * What the view draws: the set as it is, or in game view the game's picture. The World Editor's game view greys out
 * every View item and draws the map as the game does: terrain textured, doodads, units, water, blight, lighting,
 * weather and fog on (docs/testing/editor-tooling.md: its fog map shows only fog colour with game view on), and none of the editor's
 * marks: no grid, pathing, regions, camera objects, camera bounds, light ranges or start locations (we-drive,
 * map 03 with regions, a camera, lights, every one of those items on, 2026-11-09). Turned off, the items are as they
 * were. Studio's own marks (height map, naval pathing) go with the editor's.
 *
 * Info Display (View menu, I, on by default) draws the start locations, a ring of white marks round every unit that
 * drops items, and the units placed with the target acquisition "camp" (-2) in navy (CAMP_TINT); turned off, all go and the units stay as they are (we-drive, SD, a copy of (2)EchoIsles with footmen
 * of players 1, 2, 6, Neutral Hostile and Neutral Passive and one with an item set, 2026-11-09).
 */
export function shownView(set: ViewSet, gameView: boolean): Shown {
  if (!gameView) return { ...set, starts: set.info };
  return {
    terrain: "textured", foliage: true, doodads: true, units: true, water: true, blight: true, cliffs: true, effects: true, weather: true,
    lighting: true, fog: true,
    grid: "none", naval: false, heights: false, cameras: false, pathing: false, regions: false, lightRanges: false,
    analysisDensity: false, analysisBlocked: false, analysisDistance: false, replayOrders: false,
    cameraBounds: false, info: false, starts: false, subterrains: false, acquireRanges: false,
  };
}

// ---- subterrains -------------------------------------------------------------------------------

/** The colour of the subterrain overlay's lines: magenta, as the Large grid's yellow (and the Medium's white, the Small's
 *  grey) would swallow an orange one at fit zoom. The labels (styles.css .subterrain-name) are the same colour. */
export const SUBTERRAIN_RGB: [number, number, number] = [255, 64, 224];

/** A subterrain's outline on the ground, world coordinates: the rectangle of corners it owns, from its first corner to
 *  where the next subterrain's first corner would be (an object is owned by the rectangle `[offset + 128·x,
 *  offset + 128·(x + w))`, crates/w3proj terrain_objects.rs), so neighbours share the line between them. */
export function subterrainOutline(s: { x: number; y: number; w: number; h: number }, offsetX: number, offsetY: number): [number, number][] {
  const x0 = offsetX + 128 * s.x, y0 = offsetY + 128 * s.y, x1 = offsetX + 128 * (s.x + s.w), y1 = offsetY + 128 * (s.y + s.h);
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}

// ---- info display ------------------------------------------------------------------------------

/** The ring Info Display draws round a unit that drops items (white, as the editor's marks). */
export const DROP_RING = { r: 44, rgb: [255, 255, 255] as [number, number, number] };

/** Info Display's rings: one round each placed unit with an item table or item sets of its own (start locations and
 *  items have none). */
export function dropRings(units: readonly { id: string; position: readonly number[]; itemTable?: number; itemSets?: readonly unknown[] }[]): RangeRing[] {
  const out: RangeRing[] = [];
  for (const u of units) {
    const drops = (u.itemTable ?? -1) >= 0 || (u.itemSets?.length ?? 0) > 0;
    const [x, y] = u.position;
    if (drops && u.id !== "sloc" && Number.isFinite(x) && Number.isFinite(y)) out.push({ x, y, r: DROP_RING.r, rgb: DROP_RING.rgb });
  }
  return out;
}

/** Info Display's tint of a unit placed with the target acquisition "camp" (-2: any owner, with or without drops or hit
 *  points; we-drive, SD, make-info-tint.mjs): the model's layers multiplied by a navy, the texture still showing as
 *  its light and dark (a unit's Tinting Color does the same, `paint`). */
export const CAMP_TINT: [number, number, number] = [0.07, 0.08, 1];
/** The paint of a camp unit's batch: its type's own Tinting Color times CAMP_TINT. */
export const campPaint = (own?: readonly number[]): [number, number, number] =>
  [CAMP_TINT[0] * (own?.[0] ?? 1), CAMP_TINT[1] * (own?.[1] ?? 1), CAMP_TINT[2] * (own?.[2] ?? 1)];
/** Whether a placed unit (a doo's) has the target acquisition -2, the one Info Display tints. */
export const isCampUnit = (placed: unknown): boolean => (placed as { targetAcquisition?: number } | undefined)?.targetAcquisition === -2;

/** Whether the camp tint is drawn: Info Display and units shown, and the setting terrain.infoDisplay.campTint on. */
export const campTintShown = (info: boolean, units: boolean, setting: boolean): boolean => info && units && setting;

// ---- acquire ranges ----------------------------------------------------------------------------

/** The colour of the acquire range rings. */
export const ACQUIRE_RGB: [number, number, number] = [255, 96, 48];
/** Neutral Hostile, the creeps' player (war3mapUnits.doo). */
const CREEP_PLAYER = 24;

/**
 * Acquire ranges: a ring round each placed creep (a Neutral Hostile unit) as far as it acquires targets in the game,
 * which is where it wakes up and attacks. A placed unit's target acquisition is -1 for its type's own range
 * (`typeRange`, uacq; 0 when the type doesn't attack or isn't known), -2 for "camp" (`campRange`: the map script sets
 * 200, lib/script/units.ts) or a range of its own. None for a unit that acquires nothing.
 */
export function acquireRings(
  units: readonly { id: string; position: readonly number[]; player?: number; targetAcquisition?: number }[],
  typeRange: (unit: { id: string }) => number, campRange = 200,
): RangeRing[] {
  const out: RangeRing[] = [];
  for (const u of units) {
    if (u.player !== CREEP_PLAYER || u.id === "sloc") continue;
    const set = u.targetAcquisition ?? -1;
    const r = set === -2 ? campRange : set > 0 ? set : typeRange(u);
    const [x, y] = u.position;
    if (r > 0 && Number.isFinite(r) && Number.isFinite(x) && Number.isFinite(y)) out.push({ x, y, r, rgb: ACQUIRE_RGB });
  }
  return out;
}

/** Whether any of the ground layers is drawn. */
export const anyGroundLayer = (s: Pick<ViewSet, GroundLayer>) => GROUND_LAYERS.some((k) => s[k]);

/** The tab that draws a ground layer itself while it's open, by layer: the Regions, Pathing and Cameras tabs lay their
 *  own picture over the ground. */
export const TAB_DRAWN: Partial<Record<GroundLayer, string>> = { regions: "regions", pathing: "pathing", cameras: "cameras" };

/** The ground layers the view draws: those shown, except the one the open tab (`activeGroup`) draws itself, which
 *  would show twice; the layer's picture would also lag behind what the tab moves, as it follows finished edits only
 *  (a camera dragged in the Cameras tab, round 2 2026-11-11). */
export function groundLayersDrawn(shown: Pick<ViewSet, GroundLayer>, activeGroup: string | null): Record<GroundLayer, boolean> {
  return Object.fromEntries(GROUND_LAYERS.map((k) => [k, shown[k] && (activeGroup === null || TAB_DRAWN[k] !== activeGroup)])) as Record<GroundLayer, boolean>;
}

// ---- light ranges ------------------------------------------------------------------------------

/** A circle on the ground: centre, radius, colour 0–255. With `z` it stands at that height instead of following the
 *  ground, `filled` is a disc instead of a line. */
export interface RangeRing { x: number; y: number; r: number; rgb: [number, number, number]; z?: number; filled?: boolean }

/** What lightRings needs of a model's light (lib/model/mdx.ts ModelLight). */
export interface RangeLight {
  color: readonly number[];
  intensity: number;
  colorTrack?: { values: ArrayLike<number>; size: number };
  /** With a model's Track (times and all) the ring can pulse (LightPulse); a bare one is taken as its mean. */
  intensityTrack?: { values: ArrayLike<number>; size: number } & Partial<Pick<Track, "times" | "globalSeq" | "interp" | "inTan" | "outTan">>;
}

/** The moment of the light's model animation a pulsing ring is drawn at: its Stand sequence's clock and the model's
 *  global sequence lengths (lib/model/renderer.ts sample). */
export interface LightPulse { clock: Clock; globalSeqs: number[] }

/** The mean of a track's keys, component `k` of `size`; null without keys. */
function keyMean(track: { values: ArrayLike<number>; size: number } | undefined, k: number): number | null {
  if (!track || track.size < 1) return null;
  const n = Math.floor(track.values.length / track.size);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += track.values[i * track.size + k];
  return n > 0 && Number.isFinite(sum) ? sum / n : null;
}

/** A light's colour (as stored, 0–1 each) and intensity, the mean of their keys when they're animated; with `pulse`
 *  the intensity at that moment of its track (the ring follows the light's brightness as it flickers). */
function lightLook(light: RangeLight, pulse?: LightPulse): { color: [number, number, number]; intensity: number } {
  const color = [0, 1, 2].map((k) => keyMean(light.colorTrack?.size === 3 ? light.colorTrack : undefined, k) ?? light.color[k] ?? 1) as [number, number, number];
  const mean = keyMean(light.intensityTrack, 0) ?? light.intensity;
  const track = light.intensityTrack;
  if (pulse && track?.times && track.times.length > 0 && track.size === 1) {
    const [v] = sample(track as Track, pulse.clock, pulse.globalSeqs, [mean]);
    if (Number.isFinite(v)) return { color, intensity: v };
  }
  return { color, intensity: mean };
}

/**
 * How far the World Editor's Light Ranges ring reaches from a light (world units) whose brightness is `brightness`:
 * its intensity times the length of its colour (lightBrightness). Neither the attenuation start and end nor the
 * object's scale change it. Measured with we-drive (branch light-radius, 2026-11-13, HD, top-down cameras, Ruins
 * Brazier copies with one value changed each; target/evidence/light-radius): brightness 0.17, 0.43, 0.81, 1.5, 3.2,
 * 6.4, 12.9 and 83 drew rings of 206, 278, 332, 376, 441, 493, 543 and 658. The ring is where the logarithm of the
 * brightness, a quadratic of the distance, reaches 0: ln b = -3.8 + 0.009197 r + 4.883e-6 r² (within 2.3% of every
 * measurement). 0 for a light too dim to reach anywhere.
 */
export function lightRangeRadius(brightness: number): number {
  const c0 = -3.8, c1 = 0.009197, c2 = 4.883e-6;
  if (!(brightness > 0) || !Number.isFinite(brightness)) return 0;
  const disc = c1 * c1 - 4 * c2 * (c0 - Math.log(brightness));
  return disc > c1 * c1 ? (-c1 + Math.sqrt(disc)) / (2 * c2) : 0;
}

/** A light's brightness for its Light Ranges ring: intensity times the colour's length (white of 1 is √3, pure red,
 *  green or blue 1: those three drew the same ring, white one √3 times as bright, grey 0.5 at 3 the same as white at
 *  1.5). */
export function lightBrightness(light: RangeLight, pulse?: LightPulse): number {
  const { color, intensity } = lightLook(light, pulse);
  return intensity * Math.hypot(...color);
}

/** Where a light is in the world: its pivot in the model through the object's `world` matrix (column-major 4×4). */
function lightPoint(world: ArrayLike<number>, pivot: readonly number[]): [number, number, number] {
  const [px, py, pz] = [pivot[0] ?? 0, pivot[1] ?? 0, pivot[2] ?? 0];
  return [
    world[0] * px + world[4] * py + world[8] * pz + world[12],
    world[1] * px + world[5] * py + world[9] * pz + world[13],
    world[2] * px + world[6] * py + world[10] * pz + world[14],
  ];
}

/** The fixed disc the World Editor draws at a light besides its ring: green, this far across (measured: about 48). */
export const LIGHT_DISC_RADIUS = 48;
export const LIGHT_DISC_RGB: [number, number, number] = [0, 255, 0];

/** The Light Ranges disc of one light: green, at the light's height, whatever its brightness (the ring is lightRings').
 *  None in SD (the editor drew nothing there) and for a light with no place. */
export function lightDisc(world: ArrayLike<number>, pivot: readonly number[], graphicsMode = "hd"): RangeRing[] {
  if (graphicsMode === "sd") return [];
  const [x, y, z] = lightPoint(world, pivot);
  if (![x, y, z].every(Number.isFinite)) return [];
  return [{ x, y, z, r: LIGHT_DISC_RADIUS, rgb: LIGHT_DISC_RGB, filled: true }];
}

/**
 * Light Ranges for one light of one placed object: a ring on the ground round where the light is (`pivot`, in the
 * model, through the object's `world` matrix: column-major 4×4), as far as the World Editor draws it
 * (lightRangeRadius: by the light's brightness, not by the object's size), in the light's colour (the file's order
 * read as red, green, blue, as the editor shows it; brightest channel full). None for a light that reaches nowhere,
 * and none in SD (classic graphics, `graphicsMode` "sd"): the editor drew no rings there (light-radius, 2026-11-13).
 */
export function lightRings(world: ArrayLike<number>, pivot: readonly number[], light: RangeLight, graphicsMode = "hd", pulse?: LightPulse): RangeRing[] {
  if (graphicsMode === "sd") return [];
  const [x, y] = lightPoint(world, pivot);
  const r = lightRangeRadius(lightBrightness(light, pulse));
  if (!(r > 0) || !Number.isFinite(x) || !Number.isFinite(y)) return [];
  const { color } = lightLook(light);
  const top = Math.max(...color);
  const rgb = (top > 0 ? color.map((c) => Math.round(255 * Math.max(0, c) / top)) : [255, 255, 255]) as [number, number, number];
  return [{ x, y, r, rgb }];
}

// ---- keys --------------------------------------------------------------------------------------
// The World Editor's keys in its terrain view are the default key bindings of the terrain view's commands
// (extension.json `contributes.keybindings`, all under `terrainFocus`); the user can change them (Keyboard Shortcuts).
// Its View items' keys come from its View menu (we-drive --view-menu): F Fog Effects, G grid, B camera bounds, V game
// view, Ctrl+T terrain, Ctrl+D doodads, Ctrl+U units, W water, H blight, L lighting, E weather, Ctrl+Shift+L light
// ranges, P and N pathing, I info display, Ctrl+R regions, Ctrl+M camera objects. Turning the selection toward the
// pointer is T, as F is Fog Effects. The view reads what a key is bound to (w3.keybindings.commandsFor) and keeps its
// own order: H and V mirror a selection or a paste before they are View keys.

// ---- camera keys -------------------------------------------------------------------------------

/** What a camera key does: pan by a share of the view's height (x right, y up on the screen), zoom (distance times
 *  `zoom`), turn (radians, positive turns the view's left side away) or move the far clipping (`farther`: one notch of
 *  lib/terrain/cameras.ts stepFarClip). */
export type CameraMove = { pan: [number, number] } | { zoom: number } | { turn: number } | { clip: { farther: boolean } };

/**
 * The World Editor's camera keys in its terrain view (we-drive, one press each on map 03 at distance 2200 with nothing
 * selected, 2026-11-09): an arrow (or the number pad's) moves the start location in the middle 48 pixels of 844 down
 * the picture, Shift+Up 210; Ctrl+Up and Ctrl+Down zoom in and out by about 11%; Ctrl+Left and Ctrl+Right turn the
 * view about 5°, its left side away for Left. Studio with these steps at the same camera (app-drive --camera
 * we:center,2200): 53 (at 1/17.5) and 261 (at 4.4 times that) before they were tuned to these; zoom 12.7% at 1.12.
 * Alt with an arrow, Insert, Delete, Page Up and Down, Home and End don't move the camera (with something selected the
 * Page keys, Home and End change it: selectionkeys.ts; so do the number pad's 8 2 4 6, which nudge it). The number pad
 * pans only as the arrows it is with Num Lock off: with it on, its digits (plain, Shift, Ctrl) move no camera when
 * nothing is selected (we-drive 2026-11-18, flat.w3x), so they have no camera binding. The pointer at the
 * view's edge scrolls it too (edgeScroll, below). The zoom keys are exactly the wheel's step (WHEEL_ZOOM, 1.1, branch
 * key-zoom: a key press and a notch back give the same picture) about the same point; the view does both by zoomStep.
 * Held, they step once per key repeat: 400 ms held zoomed once, 1500 ms 22 times (the display's repeat starts after
 * 660 ms, 25 a second). The number pad's + and -, and Ctrl+Page Up, don't zoom.
 */
export const CAMERA_STEPS = { pan: 1 / 19, fast: 3.8, zoom: WHEEL_ZOOM, turn: (5 * Math.PI) / 180 };

const PAN = CAMERA_STEPS.pan, FAST = CAMERA_STEPS.pan * CAMERA_STEPS.fast;

/** What each camera command does (the World Editor's Camera - Translate, Translate Fast, Zoom and Rotate; their keys:
 *  the arrows, with Shift faster, Ctrl+Up and Down zoom, Ctrl+Left and Right turn). */
export const CAMERA_COMMANDS: Readonly<Record<string, CameraMove>> = {
  "w3.terrain.camera.panUp": { pan: [0, PAN] },
  "w3.terrain.camera.panDown": { pan: [0, -PAN] },
  "w3.terrain.camera.panLeft": { pan: [-PAN, 0] },
  "w3.terrain.camera.panRight": { pan: [PAN, 0] },
  "w3.terrain.camera.panUpFast": { pan: [0, FAST] },
  "w3.terrain.camera.panDownFast": { pan: [0, -FAST] },
  "w3.terrain.camera.panLeftFast": { pan: [-FAST, 0] },
  "w3.terrain.camera.panRightFast": { pan: [FAST, 0] },
  "w3.terrain.camera.zoomIn": { zoom: 1 / CAMERA_STEPS.zoom },
  "w3.terrain.camera.zoomOut": { zoom: CAMERA_STEPS.zoom },
  "w3.terrain.camera.rotateLeft": { turn: CAMERA_STEPS.turn },
  "w3.terrain.camera.rotateRight": { turn: -CAMERA_STEPS.turn },
  // The World Editor's Camera - Adjust Clipping, Ctrl and the wheel (cameras.ts FAR_CLIP): not a zoom.
  "w3.terrain.camera.clipNearer": { clip: { farther: false } },
  "w3.terrain.camera.clipFarther": { clip: { farther: true } },
};

/** The camera move of the first camera command among `commands` (what a key is bound to, the winner first), or null. */
export function cameraMoveOf(commands: readonly string[]): CameraMove | null {
  for (const c of commands) if (CAMERA_COMMANDS[c]) return CAMERA_COMMANDS[c];
  return null;
}

/**
 * The World Editor's mouse drags of the camera (we-drive 2026-11-29, branch feat/we-mouse-parity, camera-farz.w3m at
 * its opening view, 1184 x 844: a drag of the right button, the camera read back through Create Camera after each; spec
 * tests/we-compare/camera-mouse.json; its Configure Controls dialog doesn't open under Proton here, so the bindings
 * were found by trying them): the right button alone pans, with Ctrl it turns and tilts, with Shift it zooms, with
 * Ctrl+Shift it moves the far clipping; every other combination (Alt in any, the left and middle buttons) leaves the
 * camera as it is, so the middle button pans nothing (as docs/testing/cameras-and-views.md noted). Amounts follow the
 * pixels dragged, not the time (a 120 px drag in 100 ms and in 1600 ms the same), straight lines in the distance moved:
 *  - pan: 120 px right moved the camera target 170.92 across (1.4243 a pixel at the editor's distance 3000), 120 px
 *    down 252.08 along: 0.0004748 and 0.0007002 of the distance a pixel, the ground following the pointer; the
 *    same at 1156.63 (65.90 and 97.19) and at another tilt, so not the picture's geometry. The view's distance counts
 *    as the camera's, as Create from view takes it (the same picture is 0.9127 of the editor's distance in Studio:
 *    wheelzoom.ts, so a drag moves the picture about 9% less here).
 *  - turn (Ctrl): 120 px right turned the rotation by -8.012 (0.066767 degrees a pixel), 120 px down the angle of attack
 *    by -11.816 (0.098467 a pixel; to the same 1.4748 as the pan: down counts that much more than across). The editor
 *    doesn't stop the tilt at straight down or level: it went through (angle of attack 304 down to 91 and 14.9 after
 *    351). Studio keeps its limits (the picture can't turn over).
 *  - zoom (Shift): the distance times 1 + 0.00035 a pixel down (out), every mouse move once: 120 px down in four moves
 *    of 30 gave 3000 to 3128.26 (1.0105^4), 240 px 3260.47 (1.021^4), up 240 px 1206.02 to 1107.95 (0.979^4); about the
 *    camera target, which stayed (Create Camera: 0, 0).
 *  - clip (Ctrl+Shift): the far clipping plus 0.00035 times the distance a pixel down (nearer: up), the same
 *    amount at far 50000 and 12120: 126.0 per 120 px at distance 3000, 48.6 at 1156.63. Horizontal moves do nothing.
 * Moves of more than about 75 px between two frames count 75 (a 600 px drag in 400 ms at 10 frames a second gave 300):
 * a frame-rate effect of the editor that mouse events one at a time don't show.
 */
export const MOUSE_DRAG = Object.freeze({
  /** Pan: the distance times this, a pixel across and a pixel along. */
  pan: { across: 0.0004748, along: 0.0007002 },
  /** Turn (Ctrl): degrees a pixel, across (the rotation) and down (the angle of attack). */
  turn: { across: 0.0667667, down: 0.0984667 },
  /** Zoom (Shift) and Clip (Ctrl+Shift): the share of the distance (zoom) or of the distance in units of far clipping (clip) a pixel down. */
  zoom: 0.00035,
  clip: 0.00035,
});

/** The ground the camera target moves for a pixel dragged to the right and down with the right button, at the view's `distance`. */
export function dragPanScale(distance: number): { across: number; along: number } {
  const d = Number.isFinite(distance) ? Math.max(0, distance) : 0;
  return { across: d * MOUSE_DRAG.pan.across, along: d * MOUSE_DRAG.pan.along };
}

/** The turn of a Ctrl drag of (dx, dy) pixels: radians to take off the yaw (right turns the view's rotation down) and to add to the pitch (down tilts to straight down). */
export function dragTurn(dx: number, dy: number): { yaw: number; pitch: number } {
  const rad = Math.PI / 180;
  return { yaw: dx * MOUSE_DRAG.turn.across * rad, pitch: dy * MOUSE_DRAG.turn.down * rad };
}

/** The factor a Shift drag of `dy` pixels (down: out) multiplies the distance by, for one mouse move. */
export function dragZoomFactor(dy: number): number {
  return Number.isFinite(dy) ? Math.max(0.1, 1 + MOUSE_DRAG.zoom * dy) : 1;
}

/** The far clipping a Ctrl+Shift drag of `dy` pixels (down: farther) adds at the view's `distance`, for one mouse move. */
export function dragClipDelta(dy: number, distance: number): number {
  return Number.isFinite(dy) && Number.isFinite(distance) ? MOUSE_DRAG.clip * dy * distance : 0;
}

/** Screen-edge scrolling: the pointer within `edge` CSS pixels of the view's side scrolls toward it, `speed` view
 *  heights a second (about what a held arrow key does). */
export const EDGE_SCROLL = { edge: 6, speed: 1.5 };

/** Where the pointer at (x, y) in a view of `width` × `height` CSS pixels scrolls it: a direction per axis (x right,
 *  y up on the screen, each -1, 0 or 1), or null when it's not at an edge or outside the view. */
export function edgeScroll(x: number, y: number, width: number, height: number, edge = EDGE_SCROLL.edge): [number, number] | null {
  if (![x, y, width, height].every(Number.isFinite) || width <= edge * 4 || height <= edge * 4) return null;
  if (x < 0 || y < 0 || x >= width || y >= height) return null;
  const dx = x < edge ? -1 : x >= width - edge ? 1 : 0;
  const dy = y < edge ? 1 : y >= height - edge ? -1 : 0;
  return dx || dy ? [dx, dy] : null;
}

// ---- camera bounds -----------------------------------------------------------------------------

/** The Camera Bounds line's colour: the editor's line is one pixel of (128, 128, 255) (we-misc-3, we-drive, the
 *  camera-bounds map's east edge, SD unlit; it was (150, 200, 255), a light blue guessed on HillsbradCreek). */
export const CAMERA_BOUNDS_RGB: [number, number, number] = [128, 128, 255];

/** The corners of a map's camera bounds (war3map.w3i: lower left, upper right, upper left, lower right) in the order
 *  round, or null when they aren't all numbers. */
export function cameraBoundsCorners(info: { cameraBounds?: readonly number[] } | null | undefined): [number, number][] | null {
  const b = info?.cameraBounds;
  if (!Array.isArray(b) || b.length < 8 || !b.slice(0, 8).every((n) => Number.isFinite(n))) return null;
  const [x1, y1, x2, y2, x3, y3, x4, y4] = b;
  return [[x1, y1], [x4, y4], [x2, y2], [x3, y3]];
}

/** The points of a closed line through `corners` with no two more than `step` apart, so that it can follow the
 *  ground; at most `max` points (longer steps then). */
export function lineAlong(corners: readonly (readonly [number, number])[], step = 64, max = 4096): [number, number][] {
  if (corners.length < 2) return corners.map(([x, y]) => [x, y]);
  const edges = corners.map((a, i) => [a, corners[(i + 1) % corners.length]] as const);
  const total = edges.reduce((sum, [a, b]) => sum + Math.hypot(b[0] - a[0], b[1] - a[1]), 0);
  const s = Math.max(step, total / max);
  const out: [number, number][] = [];
  for (const [a, b] of edges) {
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / s));
    for (let i = 0; i < n; i++) out.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
  }
  return out;
}

/** Pathing - Ground (P) and Pathing - Naval (N) are one switch in the World Editor (we-compare-6, docs/testing/branch-rounds.md): the one just
 *  turned on switches the other off. The changes to make to the view state for `layer` turned on. */
export function pathingSwitch(layer: string): { naval?: false; pathing?: false } {
  return layer === "naval" ? { pathing: false } : layer === "pathing" ? { naval: false } : {};
}

/** The Analysis layers (doodad density, blocked pathing, walking distance), the Replay layer and the height map each
 *  colour the ground by a scale of their own, so one shows at a time: the one just turned on switches the others off. */
export const SCALE_LAYERS = ["heights", "analysisDensity", "analysisBlocked", "analysisDistance", "replayOrders"] as const;
export function scaleSwitch(layer: string): Partial<Record<(typeof SCALE_LAYERS)[number], false>> {
  return (SCALE_LAYERS as readonly string[]).includes(layer) ? Object.fromEntries(SCALE_LAYERS.filter((l) => l !== layer).map((l) => [l, false])) : {};
}
