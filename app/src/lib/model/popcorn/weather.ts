// HD weather: the PopcornFX effect of a weather type's Reforged model (Weather.slk's modelFile, e.g.
// Environment/Weather/RainLightSplash.mdx, whose one CORN emitter names RainLightSplash.pkb), run around the camera.
// The effects read three attributes: `Weather.TileCenter` (where the drops start: the middle of the square they fall
// in, at the row's height over the ground), `Weather.Size` (that square's sides) and `Weather.EmissionRate` (a
// multiplier of the drops a second, however big the square).
//
// What the World Editor shows (we-drive, HD, 2026-12-02; RLls and RLhs over regions of 256, 1024 and 3072 square and as
// the map's weather; pictures from 1400, 450 and 700 away at the editor's opening angle): the streaks fill the whole
// view, as densely over the 256 region (whose drops fall far outside it) as over the 3072 one and the map's weather;
// a view of no region showed none. So the weather follows the camera: a region's while the camera looks at a place
// inside it, the map's always. How many streaks a view shows set WEATHER_EMISSION (Studio's pictures of the same
// cameras, the same count of streaks between two frames). The editor drew no splash rings in any picture, also from 450
// away; Studio's drops splash on the terrain (scene.ts), as the effect is made to.

import type { Vec3 } from "../renderer";
import type { WeatherBox } from "../weather";
import type { PopcornEffect } from "./effect";
import type { PopcornScene } from "./scene";
import { PopcornSim, UNIT, type SpriteBatch } from "./sim";

/** The side of the square the drops start in, around what the camera looks at (game units). */
export const WEATHER_SIZE = 2048;
/** The effects' emission rate (`Weather.EmissionRate`), see the head of this file. */
export const WEATHER_EMISSION = 10;
/** What a weather that comes on is run for before it is first drawn: the rain is already falling. */
const WARM_SECONDS = 1;
const WARM_STEP = 0.1;
const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** Whether a weather shows with the camera looking at (x, y): the map's (no box) always, a region's inside it. */
export function weatherOn(box: WeatherBox | null, x: number, y: number): boolean {
  return !box || (x >= box.left && x <= box.right && y >= box.bottom && y <= box.top);
}

/** One weather's PopcornFX effects around the camera. */
export class PopcornWeather {
  private sims: PopcornSim[];
  private on = false;
  /** What the drops land on (`scene.intersect`); null: nothing, they fall through. */
  scene: PopcornScene | null = null;

  /** `effects`: the model's emitters' effects (drawable ones); `height`: the row's height over the ground (game units). */
  constructor(readonly effects: readonly PopcornEffect[], readonly height: number, random: () => number = Math.random) {
    this.sims = effects.map((e) => new PopcornSim(e, random));
  }

  /** Particles alive. */
  get count() { let n = 0; for (const s of this.sims) n += s.count; return n; }
  /** Whether the weather is on (it may be off with drops still falling). */
  get running() { return this.on; }

  /** Advances `dt` seconds with the camera looking at (x, y) on ground `z`. `box`: the region's (null: the map's
   *  weather). Off it emits nothing and what falls lives out; coming on, it is warmed up. */
  step(dt: number, box: WeatherBox | null, x: number, y: number, z: number, eye: Vec3) {
    const on = weatherOn(box, x, y) && Number.isFinite(x) && Number.isFinite(y);
    const centre = [x / UNIT, y / UNIT, ((Number.isFinite(z) ? z : 0) + this.height) / UNIT];
    const warm = on && !this.on;
    this.on = on;
    for (const sim of this.sims) {
      sim.scene = this.scene;
      if (on) {
        sim.setAttribute("Weather.TileCenter", centre);
        sim.setAttribute("Weather.Size", [WEATHER_SIZE / UNIT, WEATHER_SIZE / UNIT]);
        sim.setAttribute("Weather.EmissionRate", [WEATHER_EMISSION]);
      }
      if (warm) {
        sim.start();
        if (sim.count === 0) for (let t = 0; t < WARM_SECONDS; t += WARM_STEP) sim.step(WARM_STEP, IDENTITY, eye);
      } else if (!on && sim.running) sim.stop();
      if (!on && sim.count === 0) continue;
      sim.step(dt, IDENTITY, eye);
    }
  }

  /** The quads of the particles now (game units). */
  quads(eye: Vec3): SpriteBatch[] {
    const out: SpriteBatch[] = [];
    for (const s of this.sims) if (s.count) out.push(...s.quads(eye));
    return out;
  }

  /** Script failures of the effects (PopcornSim.errors). */
  get errors(): string[] { return this.sims.flatMap((s) => s.errors); }
}
