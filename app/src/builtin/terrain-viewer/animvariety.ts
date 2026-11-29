// How placed objects differ in their Stand animation: each instance has a seed of its own (its type and place), from
// which it takes one of its model's Stand variants (Stand, Stand 2, …) and a start moment, so a forest doesn't sway in
// step. The seed is the same at every redraw and reload. The GPU shares one pose between the instances of a model, so
// the start moments are spread over PHASES poses (a copy of the model per pose and variant, see ObjectLoader).

import type { Model } from "../../lib/model/mdx";
import { poseStill, standChoice } from "../../lib/model/renderer";

/** How many start moments the instances of a model are spread over. */
export const PHASES = 4;

/** A stable seed of a placed object: its type id and place (not its place in the list, which an edit moves). */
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

/** How a model's instances are told apart in their animation, or null where they'd look alike: it has one Stand and
 *  nothing moves in it (most doodads). */
export function animationVariants(model: Model, props: readonly string[] = []): number | null {
  const stands = standChoice(model, props);
  if (!stands.length) return null;
  if (stands.length === 1 && poseStill(model, stands[0].start, stands[0].end)) return null;
  return stands.length;
}

/** The instances grouped by the animation they stand in (`seed` absent: the first variant at the start). */
export function splitByAnimation<T extends { seed?: number }>(items: readonly T[], variants: number): { variant: number; phase: number; items: T[] }[] {
  const groups = new Map<string, { variant: number; phase: number; items: T[] }>();
  for (const it of items) {
    const { variant, slot, phase } = animationSlot(it.seed ?? 0, variants);
    const key = `${variant}|${slot}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { variant, phase, items: [] }));
    g.items.push(it);
  }
  return [...groups.values()];
}
