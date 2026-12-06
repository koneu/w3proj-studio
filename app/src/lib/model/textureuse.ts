// How large each texture of a model has to be for a given size of the model on screen: from how far its texture
// coordinates run over the surface, so a texture loaded at that size is read by the GPU at the same mip levels as the
// whole one would be (lib/model/texturestream.ts).

import type { Geoset, Model, Track } from "./mdx";
import { sampleHeld, type Clock } from "./sampling";

/** What a model does with one of its textures while it stands. */
export interface TextureUse {
  /** How much of the texture (1: its whole side) runs over one model unit, where it runs slowest: there the GPU reads the
   *  finest level. Shown at p pixels per model unit, the texture is needed with p / spread texels along a side.
   *  Infinity: on no surface. */
  spread: number;
  /** It cuts holes (an alpha-tested or blended layer's picture): the sun's shadow map reads it too. */
  cut: boolean;
  /** A particle or ribbon emitter shows it, at sizes the model's surface says nothing about. */
  particles: boolean;
}

/** The part of a surface, by area, that may have its texture run slower than `spread` says: a few stretched corners of
 *  a mesh don't decide for the whole texture. */
const STRETCHED = 0.05;
/** Triangles looked at per geoset at most, evenly over it. */
const SAMPLED = 1000;
/** Spreads are counted in quarter octaves, from 2^-LOWEST on. */
const PER_OCTAVE = 4, LOWEST = 24, BINS = 48 * PER_OCTAVE;

/** Surface area by spread; `flat`: area whose texture coordinates are one point or line (a plain colour). */
interface Spreads { bins: Float64Array; flat: number; total: number }
const none = (): Spreads => ({ bins: new Float64Array(BINS), flat: 0, total: 0 });

const scaleOf = (m: ArrayLike<number> | undefined) => {
  if (!m) return 1;
  const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
  const s = Math.cbrt(Math.abs(det));
  // A part scaled to nothing now is seen at some other moment, at its own size.
  return s > 0.01 && Number.isFinite(s) ? s : 1;
};

function measure(g: Geoset, uvs: Float32Array, nodeWorld: readonly ArrayLike<number>[]): Spreads {
  const out = none(), f = g.faces, p = g.positions, count = Math.floor(f.length / 3), step = Math.max(1, Math.floor(count / SAMPLED));
  const scales = new Map<number, number>();
  for (let t = 0; t < count; t += step) {
    const a = f[t * 3], b = f[t * 3 + 1], c = f[t * 3 + 2];
    const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
    const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
    const bone = g.groups[g.skin ? g.skin[a * 8] : g.vertexGroups[a]]?.[0] ?? -1;
    let s = scales.get(bone);
    if (s === undefined) scales.set(bone, (s = scaleOf(nodeWorld[bone])));
    const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) * s * s;
    const uv = Math.abs((uvs[b * 2] - uvs[a * 2]) * (uvs[c * 2 + 1] - uvs[a * 2 + 1]) - (uvs[c * 2] - uvs[a * 2]) * (uvs[b * 2 + 1] - uvs[a * 2 + 1]));
    // (A damaged model's indices and coordinates can be anything: NaN is left out here too.)
    if (!(area > 0) || !Number.isFinite(area) || !(uv >= 0) || !Number.isFinite(uv)) continue;
    out.total += area;
    const spread = Math.sqrt(uv / area);
    if (!(spread > 2 ** -LOWEST)) { out.flat += area; continue; }
    out.bins[Math.min(BINS - 1, Math.floor((Math.log2(spread) + LOWEST) * PER_OCTAVE))] += area;
  }
  return out;
}

function add(into: Spreads, s: Spreads, factor: number) {
  const shift = Math.round(Math.log2(factor) * PER_OCTAVE);
  for (let i = 0; i < BINS; i++) if (s.bins[i]) into.bins[Math.min(BINS - 1, Math.max(0, i + shift))] += s.bins[i];
  into.flat += s.flat;
  into.total += s.total;
}

function slowest(s: Spreads): number {
  if (!s.total) return Infinity;
  // Mostly plain colours picked out of the texture: the GPU reads its finest level at any distance.
  if (s.flat > s.total / 2) return 2 ** -LOWEST;
  const skip = (s.total - s.flat) * STRETCHED;
  let sum = 0;
  // The bin's lower end: rather a level too fine than one too coarse.
  for (let i = 0; i < BINS; i++) if ((sum += s.bins[i]) > skip) return 2 ** (i / PER_OCTAVE - LOWEST);
  return Infinity;
}

/** Whether an opacity is above nothing at any moment of the clock's sequence; `value` gives it where the track has no key
 *  in the sequence. */
function everSeen(track: Track | undefined, clock: Clock, value: () => number): boolean {
  if (!track?.times.length) return value() > 0.01;
  let keys = 0;
  for (let i = 0; i < track.times.length; i++) {
    if (track.globalSeq < 0 && (track.times[i] < clock.seqStart || track.times[i] > clock.seqEnd)) continue;
    keys++;
    if (track.values[i] > 0.01) return true;
  }
  return keys === 0 && value() > 0.01;
}

/** How far a texture animation enlarges the picture at most: the smallest scale of the coordinates (1 without). */
function smallestScale(track: Track | undefined): number {
  let least = 1;
  for (let i = 0; track && i + 1 < track.values.length; i += track.size) {
    const s = Math.sqrt(Math.abs(track.values[i] * track.values[i + 1]));
    if (s < least) least = s;
  }
  return Math.max(least, 1 / 64);
}

/** The textures a model shows in the sequence `clock` stands in, by index, and how it uses each. Parts no moment of the
 *  sequence shows (a corpse, a building going up) use none. `nodeWorld`: the nodes' matrices in a pose of it (bones can
 *  scale a mesh). Lower detail levels don't count: they aren't drawn. */
export function textureUses(model: Model, clock: Clock, nodeWorld: readonly ArrayLike<number>[]): Map<number, TextureUse> {
  const gs = model.globalSequences, surfaces = new Map<number, Spreads>(), cut = new Set<number>(), particles = new Set<number>();
  // Of two animations for one geoset the last counts, as in a pose.
  const seen = new Map(model.geosetAnims.map((ga) => [ga.geosetId, everSeen(ga.alphaTrack, clock, () => ga.alpha)]));
  model.geosets.forEach((g, gi) => {
    if (g.lod > 0 || seen.get(gi) === false) return;
    const measured = new Map<Float32Array, Spreads>();
    for (const layer of model.materials[g.materialId]?.layers ?? []) {
      if (layer.filterMode !== 0 && !everSeen(layer.alphaTrack, clock, () => sampleHeld(layer.alphaTrack, clock, gs, [layer.alpha], "fallback")[0])) continue;
      const uvs = layer.coordId === 1 && g.uvs2?.length ? g.uvs2 : g.uvs;
      let s = measured.get(uvs);
      if (!s) measured.set(uvs, (s = measure(g, uvs, nodeWorld)));
      const factor = smallestScale(model.textureAnims[layer.textureAnimId]?.scaling);
      // Every texture a layer can show in turn: a flipbook's next picture has to be there when it comes.
      const pictures = new Set([layer.textureIds[0], ...(layer.textureTrack?.values ?? [])]);
      const others = [...layer.textureIds.slice(1), ...(layer.slotTracks ?? []).flatMap((t) => [...(t?.values ?? [])])];
      for (const id of new Set([...pictures, ...others])) {
        let sum = surfaces.get(id);
        if (!sum) surfaces.set(id, (sum = none()));
        add(sum, s, factor);
      }
      if (layer.filterMode !== 0) for (const id of pictures) cut.add(id);
    }
  });
  for (const e of model.particleEmitters2) particles.add(e.textureId);
  for (const r of model.ribbons) for (const l of model.materials[r.materialId]?.layers ?? []) for (const id of l.textureIds) particles.add(id);
  return new Map([...new Set([...surfaces.keys(), ...particles])].map((id) => [id, {
    spread: surfaces.has(id) ? slowest(surfaces.get(id)!) : Infinity, cut: cut.has(id), particles: particles.has(id),
  }]));
}
