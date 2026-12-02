// Weather: a row of Weather.slk as a particle emitter. The game's weather models hold no emitters of the
// kind drawn here, while the table has them in full, so the emitter is made from the row.

import type { Model, ParticleEmitter2 } from "./mdx";
import type { Mat4 } from "./renderer";

/** The ground a weather covers. */
export interface WeatherBox { left: number; right: number; bottom: number; top: number }

export interface WeatherEffect {
  /** A model of one emitter; the emitter is changed as the box moves. */
  model: Model;
  /** The texture, without its extension. */
  texture: string;
  /** How high above the ground it starts. */
  height: number;
  /** The row's particles; WEATHER_DENSITY of them are alive at once over GAME_VIEW. */
  particles: number;
  /** Which way it flies, as the world's +Z tilted, and how far sideways over its life. */
  tilt: Mat4;
  drift: [number, number];
  /** The row's useFog: the map's fog goes over it (0: it stays clear, as a mist that is fog itself). */
  fogged: boolean;
  /** The row's AmbientSound: a SoundName of UI\SoundInfo\AmbienceSounds.slk that plays while it's shown; "" for none. */
  sound: string;
}

/** A row's text cell that names something ("-" and "_" are the tables' none). */
const named = (v: string | undefined): string => { const t = (v ?? "").trim(); return t === "-" || t === "_" ? "" : t; };

/** The ground a game camera sees, which a row's particle count is taken to fill. */
export const GAME_VIEW = 2400;
/** How much of a row's `particles` is alive at once over a game view (the classic weather; HD's goes by
 *  popcorn/weather.ts). Counted in SD against the World Editor at the same camera (we-drive 2026-12-02, regions of 1408
 *  by 1408 with RLhr and RLlr on the checker map, `--look ±1728,0,1650,304,70,90`, six pictures each against the same
 *  view without weather, streaks as joined blobs of brighter pixels): the editor's 185 and 87 streaks against Studio's
 *  76 and 37 with a quarter, so 0.6. (A quarter came from 2026-11-20's HD pixel counts, ambiguous as Studio's streaks
 *  were longer and wider then; with the streaks drawn as the editor's, particles.ts tailQuad, 185 and 80 streaks.) */
export const WEATHER_DENSITY = 0.6;
/** The most particles of one weather, on a big region or from far away. */
export const MOST_PARTICLES = 6000;

const number = (row: Record<string, string>, key: string) => Number(row[key]) || 0;

/** The emitter turned by the row's angx about the world's x axis, then by angy about its y axis (degrees), so that a
 *  falling particle goes toward -x by angy and +y by angx. The World Editor's classic rain leans so, the same way in the
 *  world from every side (we-drive SD, branch fix-rain-grass, 2026-12-02: RLhr's streaks, angx and angy 10, meet in one
 *  vanishing point per view, from four cameras, 57 and 20 degrees down, facing north, east and west, which one world
 *  direction fits: 11.5 degrees toward -x and 11.6 toward +y; RLlr's, both 5, 5.4 and 8.3 from one view). Branch
 *  we-compare-5 had read them as upright by eye, and Studio drew them straight down since. */
export function weatherTilt(angx: number, angy: number): Mat4 {
  const ax = (angx * Math.PI) / 180, ay = (angy * Math.PI) / 180;
  const [sx, cx, sy, cy] = [Math.sin(ax), Math.cos(ax), Math.sin(ay), Math.cos(ay)];
  return new Float32Array([cy, 0, -sy, 0, sx * sy, cx, sx * cy, 0, cx * sy, -sx, cx * cy, 0, 0, 0, 0, 1]);
}

/** The effect of a Weather.slk row. */
export function weatherEffect(row: Record<string, string>): WeatherEffect {
  const speed = number(row, "veloc"), lifespan = Math.max(0.05, number(row, "lifespan"));
  const head = number(row, "head") !== 0, tail = number(row, "tail") !== 0;
  const color = (part: string): [number, number, number] => [number(row, `red${part}`) / 255, number(row, `green${part}`) / 255, number(row, `blue${part}`) / 255];
  const cells = (from: string, to: string): [number, number, number] => [number(row, from), number(row, to), 1];
  const emitter: ParticleEmitter2 = {
    node: { name: "weather", objectId: 0, parentId: -1, flags: 0, kind: "weather" },
    speed, variation: number(row, "var"), latitude: number(row, "lati"), gravity: number(row, "accel"), lifespan,
    emissionRate: 0, width: 0, length: 0,
    filterMode: number(row, "alphaMode"),
    rows: Math.max(1, number(row, "texr")), columns: Math.max(1, number(row, "texc")),
    headOrTail: tail ? (head ? 2 : 1) : 0, tailLength: number(row, "taillen"), time: number(row, "midTime"),
    segmentColor: [color("Start"), color("Mid"), color("End")],
    segmentAlpha: [number(row, "alphaStart"), number(row, "alphaMid"), number(row, "alphaEnd")],
    segmentScaling: [number(row, "scaleStart"), number(row, "scaleMid"), number(row, "scaleEnd")],
    headIntervals: cells("hUVStart", "hUVMid"), headDecayIntervals: cells("hUVMid", "hUVEnd"),
    tailIntervals: cells("tUVStart", "tUVMid"), tailDecayIntervals: cells("tUVMid", "tUVEnd"),
    textureId: 0, squirt: false, priorityPlane: 0, replaceableId: 0,
  };
  const model: Model = {
    version: 0, name: `weather ${row.effectID}`, extent: { radius: 0, min: [0, 0, 0], max: [0, 0, 0] }, sequences: [], globalSequences: [], textures: [], materials: [],
    geosets: [], geosetAnims: [], nodes: [emitter.node], pivots: new Float32Array(3), particleEmitters2: [emitter], ribbons: [],
    textureAnims: [], skipped: [], warnings: [],
  };
  const tilt = weatherTilt(number(row, "angx"), number(row, "angy"));
  return {
    model, texture: `${row.texDir}\\${row.texFile}`, height: number(row, "height"), particles: number(row, "particles"),
    // How far a particle goes sideways over its life (the emitter's +Z times its speed, negative for falling).
    tilt, drift: [tilt[8] * speed * lifespan, tilt[9] * speed * lifespan],
    // A row without the column is fogged as before.
    fogged: row.useFog === undefined || named(row.useFog) === "" ? true : Number(row.useFog) !== 0,
    sound: named(row.AmbientSound),
  };
}

/** Sets the emitter for a box at ground height `z`, and gives where it stands. The box's particles keep the
 *  density of a game view, up to MOST_PARTICLES, and start upwind so that they come down over the box. */
export function placeWeather(w: WeatherEffect, box: WeatherBox, z: number): Mat4 {
  const e = w.model.particleEmitters2[0];
  e.width = box.right - box.left;
  e.length = box.top - box.bottom;
  const alive = Math.min(MOST_PARTICLES, (w.particles * WEATHER_DENSITY * e.width * e.length) / (GAME_VIEW * GAME_VIEW));
  e.emissionRate = alive / e.lifespan;
  const world = new Float32Array(w.tilt);
  world[12] = (box.left + box.right) / 2 - w.drift[0] / 2;
  world[13] = (box.bottom + box.top) / 2 - w.drift[1] / 2;
  world[14] = z + w.height;
  return world;
}

/** The box of a weather that follows the view: a game view's size however far the camera is, as in the World Editor
 *  (we-compare looks: from 3000 instead of 1650 it shows a fifth of the streaks, not as many). */
export function viewBox(x: number, y: number): WeatherBox {
  const half = GAME_VIEW / 2;
  return { left: x - half, right: x + half, bottom: y - half, top: y + half };
}
