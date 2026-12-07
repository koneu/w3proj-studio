// How placed objects differ in their Stand animation: a model that moves or has several numbered Stands (Stand, Stand 2,
// …) takes one of them and a start moment of its own, from a seed of its file and look, so the trees of a map (several
// models) don't all sway in step. The same at every redraw and reload. The instances of one model are one draw
// (instancing: the draw count doesn't grow with the objects); each of them takes one of PHASES start moments more, from
// a seed of its type and place, and the model is posed at each moment one of its instances names (ModelGpu.posePhases),
// so the copies of one tree don't sway in step either. The Stand variant stays the model's.

import type { Model } from "../../lib/model/mdx";
import { poseStill, standChoice } from "../../lib/model/renderer";

/** How many start moments the models, and the instances of one model, are spread over. */
export const PHASES = 8;

/** A stable seed of a text (and place). */
export function instanceSeed(id: string, x: number, y: number): number {
  let h = 2166136261;
  const mix = (n: number) => { h = Math.imul(h ^ (n & 0xffffffff), 16777619); h ^= h >>> 15; };
  for (let i = 0; i < id.length; i++) mix(id.charCodeAt(i));
  mix(Math.round(x * 4)); mix(Math.round(y * 4));
  h = Math.imul(h ^ (h >>> 13), 0x5bd1e995);
  return (h ^ (h >>> 15)) >>> 0;
}

/** The Stand variant and start moment (0-1 of the animation) of a seed, for a model with `variants` Stand animations. */
export function animationSlot(seed: number, variants: number): { variant: number; slot: number; phase: number } {
  const slot = seed % PHASES;
  const variant = variants > 1 ? Math.floor(seed / PHASES) % variants : 0;
  return { variant, slot, phase: slot / PHASES };
}

/** How many Stand animations tell a model's looks apart, or null where they'd look alike: it has one Stand and nothing
 *  moves in it (most doodads). */
export function animationVariants(model: Model, props: readonly string[] = []): number | null {
  const stands = standChoice(model, props);
  if (!stands.length) return null;
  if (stands.length === 1 && poseStill(model, stands[0].start, stands[0].end)) return null;
  return stands.length;
}

/** The Stand and start moment a model of this file and look is drawn in: its own seed's; the first one at the start for
 *  a model with nothing to tell apart. */
export function modelSlot(model: Model, path: string, props: readonly string[] = []): { variant: number; phase: number } {
  const variants = animationVariants(model, props);
  if (variants === null) return { variant: 0, phase: 0 };
  const { variant, phase } = animationSlot(instanceSeed(`${path.toLowerCase()}|${props.join(",")}`, 0, 0), variants);
  return { variant, phase };
}

/** The start moment (0 to PHASES - 1, in PHASES-ths of the animation after the model's own) of an instance of this type
 *  standing here. */
export function instancePhase(id: string, x: number, y: number): number {
  return instanceSeed(id, x, y) % PHASES;
}

/** An instance's phase as a bit (InstanceRuns.phases); one out of range stands in the first. */
export function phaseBit(phase: number | undefined): number {
  return phase && phase > 0 && phase < PHASES ? 1 << phase : 1;
}

/** The phases the instances drawn of each model name over all its lists, as a bit mask (bit 0, the model's own moment,
 *  always): the moments it is posed at. */
export function phasesNamed<G>(drawn: readonly (readonly [{ gpu: G }, { phases?: number }, ...unknown[]])[]): Map<G, number> {
  const named = new Map<G, number>();
  for (const [b, list] of drawn) named.set(b.gpu, (named.get(b.gpu) ?? 1) | (list.phases ?? 1));
  return named;
}
