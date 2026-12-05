// The placed objects' omni lights that light the terrain view's ground (lib/model/pointlights.ts): where each light of
// each placed doodad and unit is in the world, and its colour and intensity at the moment of the model's Stand
// animation (a brazier's flicker follows its intensity track), as the Light Ranges rings take them (viewcontrol.ts).

import type { Model } from "../../lib/model/mdx";
import { poseNodes, sample, standClock, type Clock, type Mat4 } from "../../lib/model/renderer";
import { lightFalloff, type PointLight } from "../../lib/model/pointlights";

/** What placedLights needs of a batch (ObjectBatch). */
export interface LightBatch {
  group: string;
  gpu: { model: Model; props: readonly string[] };
  instances: readonly { world: ArrayLike<number> }[];
}

/** The groups whose models' lights count: placed doodads (destructables among them) and units, as Light Ranges'. */
const LIT_GROUPS = new Set(["doodads", "units"]);

/** A model's omni lights in the model's space at the start of its Stand animation (the node's pose applied to its
 *  pivot), made once per model. */
const placesOf = new WeakMap<Model, { light: NonNullable<Model["lights"]>[number]; at: [number, number, number] }[]>();
function modelLights(model: Model, props: readonly string[]) {
  let list = placesOf.get(model);
  if (list) return list;
  list = [];
  const lights = (model.lights ?? []).filter((l) => l.type === 0);
  if (lights.length) {
    let pose: Mat4[] = [];
    try { pose = poseNodes(model, standClock(model, props)); } catch { pose = []; }
    for (const light of lights) {
      const id = light.node.objectId;
      const p = [model.pivots[id * 3] ?? 0, model.pivots[id * 3 + 1] ?? 0, model.pivots[id * 3 + 2] ?? 0];
      const m = pose[id];
      const at: [number, number, number] = m
        ? [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]]
        : [p[0], p[1], p[2]];
      if (at.every(Number.isFinite)) list.push({ light, at });
    }
  }
  placesOf.set(model, list);
  return list;
}

/**
 * Every omni light of the batches shown (`shown`), placed: through each instance's world matrix (column-major 4x4),
 * its colour and intensity at `moment(batch)` (its Stand clock and global sequence lengths; none: the fixed values).
 * A light that gives no light (intensity or colour 0, or not finite) is left out.
 */
export function placedLights<B extends LightBatch>(batches: readonly B[], shown: (b: B) => boolean, moment: (b: B) => { clock: Clock; globalSeqs: number[] } | undefined): PointLight[] {
  const out: PointLight[] = [];
  for (const b of batches) {
    if (!LIT_GROUPS.has(b.group) || !b.instances.length || !b.gpu.model.lights?.length || !shown(b)) continue;
    const lights = modelLights(b.gpu.model, b.gpu.props);
    if (!lights.length) continue;
    const when = moment(b);
    for (const { light, at } of lights) {
      let intensity = light.intensity;
      let color: readonly number[] = light.color;
      if (when) {
        if (light.intensityTrack?.times.length) intensity = sample(light.intensityTrack, when.clock, when.globalSeqs, [light.intensity])[0];
        if (light.colorTrack?.times.length && light.colorTrack.size === 3) color = sample(light.colorTrack, when.clock, when.globalSeqs, [...light.color]);
      }
      const rgb = [0, 1, 2].map((k) => (color[k] ?? 1) * intensity) as [number, number, number];
      if (!rgb.every(Number.isFinite) || !rgb.some((c) => c > 0)) continue;
      const falloff = lightFalloff(light);
      for (const inst of b.instances) {
        const w = inst.world;
        const pos: [number, number, number] = [
          w[0] * at[0] + w[4] * at[1] + w[8] * at[2] + w[12],
          w[1] * at[0] + w[5] * at[1] + w[9] * at[2] + w[13],
          w[2] * at[0] + w[6] * at[1] + w[10] * at[2] + w[14],
        ];
        if (pos.every(Number.isFinite)) out.push({ pos, color: rgb, falloff });
      }
    }
  }
  return out;
}
