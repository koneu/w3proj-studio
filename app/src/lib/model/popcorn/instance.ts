// The PopcornFX emitters (CORN) of one placed Reforged model: each runs its effect (sim.ts) at its node, switched on
// and off by the model's animation (the emitter's guide text and visibility track), with the emitter's multipliers
// handed to the effect as its `Game.*` attributes.

import { sample, type Clock, type Mat4, type Vec3 } from "../renderer";
import type { Model, PopcornEmitter } from "../mdx";
import type { PopcornEffect } from "./effect";
import type { PopcornScene } from "./scene";
import { PopcornSim, type SpriteBatch } from "./sim";

/** The game's file of an emitter's effect: `….pkfx` is stored as `….pkb`. "" when the emitter names no file. */
export function effectFile(path: string): string {
  const p = path.trim().replace(/\\/g, "/");
  return /\.pkfx$/i.test(p) ? `${p.slice(0, -5)}.pkb` : /\.pkb$/i.test(p) ? p : "";
}

/** Reads an emitter's guide (`Always=on, Death=off, Decay=off`): whether the effect runs in the animation `name`.
 *  An animation's own entry (it counts for "Death - 2" too) wins over "Always"; the game's models spell that one
 *  several ways (`Alwyas`, `Allways`). Without a guide the effect runs. */
export function guideAllows(guide: string, name: string): boolean {
  let always: boolean | null = null, own: boolean | null = null, ownLength = -1;
  const seq = name.trim().toLowerCase();
  for (const part of guide.split(",")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase(), value = part.slice(eq + 1).trim().toLowerCase();
    if (!key || (value !== "on" && value !== "off")) continue;
    if (/^al+w?[ya]{1,2}s$/.test(key)) always = value === "on";
    else if (seq.startsWith(key) && key.length > ownLength) { own = value === "on"; ownLength = key.length; }
  }
  return own ?? always ?? true;
}

interface EmitterState {
  emitter: PopcornEmitter;
  sim: PopcornSim | null;
  visible: boolean;
  lastFrame: number;
  matrix: Float32Array;
}

/** A multiplier of a CORN emitter: 0 without a track is "not set" in the game's models (1.0 everywhere else). */
const multiplier = (v: number) => (Number.isFinite(v) && v !== 0 ? v : 1);

export class PopcornInstance {
  private states: EmitterState[];
  /** Team colour handed to the effects (`Game.TeamColor`). */
  teamColor: [number, number, number] = [1, 0.01, 0.01];

  /** `effects`: the effect of each of the model's emitters (null: not there or not readable). */
  constructor(readonly model: Model, effects: readonly (PopcornEffect | null)[], random: () => number = Math.random) {
    this.states = (model.popcorn ?? []).map((emitter, i) => ({
      emitter, sim: effects[i] ? new PopcornSim(effects[i], random) : null, visible: false, lastFrame: -1, matrix: new Float32Array(16),
    }));
  }

  get count() { return this.states.reduce((n, s) => n + (s.sim?.count ?? 0), 0); }

  /** What the effects' particles collide with (PopcornSim.scene). */
  set scene(scene: PopcornScene | null) { for (const s of this.states) if (s.sim) s.sim.scene = scene; }

  /** Script failures of the effects (see PopcornSim.errors). */
  get errors(): string[] { return this.states.flatMap((s) => s.sim?.errors ?? []); }

  /** Advances `dt` seconds. `nodeWorld`: the model's node matrices at `clock`; `world`: where the instance stands. */
  step(dt: number, clock: Clock, nodeWorld: Mat4[], world: Mat4, eye: Vec3) {
    const m = this.model, gs = m.globalSequences;
    const name = m.sequences.find((s) => s.start === clock.seqStart && s.end === clock.seqEnd)?.name ?? "";
    for (const s of this.states) {
      const sim = s.sim, e = s.emitter;
      if (!sim) continue;
      const node = nodeWorld[e.node.objectId];
      const visible = !!node && guideAllows(e.guide, name) && (!e.visibilityTrack || sample(e.visibilityTrack, clock, gs, [1])[0] > 0);
      // The animation came round again: an effect that has played out (a one-shot) plays again.
      const wrapped = s.lastFrame >= 0 && clock.frame < s.lastFrame;
      s.lastFrame = clock.frame;
      if (visible && (!s.visible || (wrapped && sim.count === 0))) sim.start();
      else if (!visible && s.visible) sim.stop();
      s.visible = visible;
      if (!visible && sim.count === 0) continue;

      const rate = e.emissionRateTrack ? sample(e.emissionRateTrack, clock, gs, [e.emissionRate])[0] : multiplier(e.emissionRate);
      const alpha = e.alphaTrack ? sample(e.alphaTrack, clock, gs, [e.alpha])[0] : multiplier(e.alpha);
      sim.setAttribute("Game.EmissionRateMultiplier", [rate]);
      sim.setAttribute("Game.LifespanMultiplier", [multiplier(e.lifeSpan)]);
      sim.setAttribute("Game.SpeedMultiplier", [multiplier(e.speed)]);
      sim.setAttribute("Game.ColorMultiplier", [1, 1, 1, alpha]);
      sim.setAttribute("Game.TeamColor", [...this.teamColor, 1]);

      // The emitter stands at its node's pivot.
      const M = s.matrix, id = e.node.objectId;
      if (node) {
        const px = m.pivots[id * 3] ?? 0, py = m.pivots[id * 3 + 1] ?? 0, pz = m.pivots[id * 3 + 2] ?? 0;
        for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) {
          M[c * 4 + r] = world[r] * node[c * 4] + world[4 + r] * node[c * 4 + 1] + world[8 + r] * node[c * 4 + 2] + (c === 3 ? world[12 + r] : 0);
        }
        M[12] += M[0] * px + M[4] * py + M[8] * pz;
        M[13] += M[1] * px + M[5] * py + M[9] * pz;
        M[14] += M[2] * px + M[6] * py + M[10] * pz;
        M[15] = 1;
        // The simulation scales the whole effect by the emitter's scale (PopcornSim.step): a script that multiplies by
        // Game.Scale itself sees 1, so the scale counts once.
        sim.setAttribute("Game.Scale", [1]);
      }
      sim.step(dt, M, eye);
    }
  }

  /** The quads of every emitter's particles now (game units). */
  quads(eye: Vec3): SpriteBatch[] {
    return this.states.flatMap((s) => (s.sim && s.sim.count ? s.sim.quads(eye) : []));
  }
}
