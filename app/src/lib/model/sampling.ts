// Keyframe sampling of MDX tracks (pure, no GL): lib/model/renderer.ts re-exports it.

import type { Track } from "./mdx";

export interface Clock {
  /** Current frame within the sequence interval. */
  frame: number;
  seqStart: number;
  seqEnd: number;
  /** Milliseconds since start, for global sequences. */
  time: number;
  /** The pose stays at `frame`: the sequence isn't played (a destructable placed dead, at its Death's end). */
  hold?: boolean;
}

/** What sampling a track's key times found last: whether they never go down (as the format has them;
 *  checked once per list), the keys of the interval asked for last, and the key the last moment came
 *  after. A pose asks for the same interval frame after frame, at moments a little later each time. */
interface KeyLookup { sorted: boolean; start: number; end: number; first: number; last: number; at: number }
const keyLookups = new WeakMap<Uint32Array, KeyLookup>();
function keyLookup(times: Uint32Array): KeyLookup {
  let k = keyLookups.get(times);
  if (!k) {
    let sorted = true;
    for (let i = 1; i < times.length && sorted; i++) if (times[i] < times[i - 1]) sorted = false;
    k = { sorted, start: NaN, end: NaN, first: -1, last: -1, at: -1 };
    keyLookups.set(times, k);
  }
  return k;
}

/** The first index in [lo, hi) whose time is at least `v` (`orAbove` false) or above it (true), or hi; times in order. */
function firstFrom(times: Uint32Array, lo: number, hi: number, v: number, orAbove: boolean): number {
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (orAbove ? times[mid] > v : times[mid] >= v) hi = mid; else lo = mid + 1;
  }
  return lo;
}

/** Key k of a track into out (made `size` long). */
function keyInto(values: Float32Array, size: number, k: number, out: number[]): number[] {
  out.length = size;
  for (let j = 0; j < size; j++) out[j] = values[k * size + j];
  return out;
}

/** Samples a track; `fallback` when it has no key inside the interval. */
export function sample(track: Track | undefined, clock: Clock, globalSeqs: number[], fallback: number[]): number[] {
  return sampleInto(track, clock, globalSeqs, fallback, []);
}

const ONE_FALLBACK = [0], ONE_OUT: number[] = [];
/** sample() of a track of single numbers, without an array. */
export function sampleOne(track: Track | undefined, clock: Clock, globalSeqs: number[], fallback: number): number {
  if (!track) return fallback;
  ONE_FALLBACK[0] = fallback;
  return sampleInto(track, clock, globalSeqs, ONE_FALLBACK, ONE_OUT)[0];
}

/** sample() for a layer's alpha and texture animation: where none of the track's keys lies in the sequence, the game
 *  holds the last key before the sequence (the classic Necropolis's walls, faded in over "birth", stand in "Stand").
 *  Where none is before it either: a texture animation shows the track's first key, a layer's alpha (`noneBefore`
 *  "fallback") its static value: DefendCaster's shockwave layer, whose alpha keys (0, 1, 0, 0.74, 0) all lie in "Birth"
 *  after "Nothing", is seen in "Nothing" in the World Editor (we-drive SD, pc-defend.w3x, branch we-picture-checks). */
export function sampleHeld(track: Track | undefined, clock: Clock, globalSeqs: number[], fallback: number[], noneBefore: "first" | "fallback" = "first"): number[] {
  return sampleHeldInto(track, clock, globalSeqs, fallback, [], noneBefore);
}

/** sampleHeld() into `out`, as sampleInto() does. */
export function sampleHeldInto(track: Track | undefined, clock: Clock, globalSeqs: number[], fallback: number[], out: number[], noneBefore: "first" | "fallback" = "first"): number[] {
  const v = sampleInto(track, clock, globalSeqs, fallback, out);
  if (v !== fallback || !track || track.times.length === 0) return v;
  // The latest key before the sequence (keys may be stored out of order), else the first or the fallback.
  const times = track.times, start = clock.seqStart;
  let held = -1;
  if (track.globalSeq < 0) for (let k = 0; k < times.length; k++) if (times[k] < start && (held < 0 || times[k] >= times[held])) held = k;
  if (held < 0 && noneBefore === "fallback" && track.globalSeq < 0) return fallback;
  return keyInto(track.values, track.size, Math.max(held, 0), out);
}

/** sample(), with the value written into `out` (made `size` long) instead of a new array: `out`, or
 *  `fallback` itself when the track has no key inside the interval. For poses, which sample thousands
 *  of tracks a frame. */
export function sampleInto(track: Track | undefined, clock: Clock, globalSeqs: number[], fallback: number[], out: number[]): number[] {
  if (!track || track.times.length === 0) return fallback;
  let t = clock.frame, start = clock.seqStart, end = clock.seqEnd;
  const { times, values, size } = track;
  if (track.globalSeq >= 0) {
    const dur = globalSeqs[track.globalSeq] ?? 0;
    // A global sequence of length 0 holds a constant: the first key, wherever it sits
    // (e.g. shoreline emitters keep their sideways turn there).
    if (dur <= 0) return keyInto(values, size, 0, out);
    start = 0; end = dur; t = clock.time % dur;
  }
  let first = -1, last = -1, i: number;
  const lookup = keyLookup(times), sorted = lookup.sorted;
  if (sorted) {
    // The keys of every sequence are in one list, in time order: the sequence's are found by halving,
    // once for as long as the same interval is asked for.
    if (lookup.start !== start || lookup.end !== end) {
      first = firstFrom(times, 0, times.length, start, false);
      last = firstFrom(times, first, times.length, end, true) - 1;
      if (first > last) first = last = -1;
      lookup.start = start; lookup.end = end; lookup.first = first; lookup.last = last;
    } else {
      first = lookup.first; last = lookup.last;
    }
  } else {
    for (let k = 0; k < times.length; k++) {
      if (times[k] < start || times[k] > end) continue;
      if (first < 0) first = k;
      last = k;
    }
  }
  if (first < 0) return fallback;
  if (t <= times[first] || first === last) return keyInto(values, size, first, out);
  if (t >= times[last]) return keyInto(values, size, last, out);
  // The last key at or before t (t is between the first and the last key here): the one of the last
  // moment when it still is, else found by halving.
  if (sorted) {
    const h = lookup.at;
    i = h >= first && h < last && times[h] <= t && times[h + 1] > t ? h : Math.min(last - 1, Math.max(first, firstFrom(times, first, last + 1, t, true) - 1));
    lookup.at = i;
  } else i = first;
  while (i < last && times[i + 1] <= t) i++;
  const a = i, b = i + 1, u = (t - times[a]) / (times[b] - times[a]);
  if (track.interp === 0) return keyInto(values, size, a, out);
  out.length = size;
  const A = a * size, B = b * size;
  if (size === 4) {
    // Quaternions: slerp for all interpolation types (the shorter way round).
    let d = values[A] * values[B] + values[A + 1] * values[B + 1] + values[A + 2] * values[B + 2] + values[A + 3] * values[B + 3];
    const sign = d < 0 ? -1 : 1;
    d = Math.abs(d);
    if (d > 0.9995) {
      for (let k = 0; k < 4; k++) out[k] = values[A + k] + (sign * values[B + k] - values[A + k]) * u;
      const l = Math.hypot(out[0], out[1], out[2], out[3]);
      for (let k = 0; k < 4; k++) out[k] = out[k] / l;
      return out;
    }
    const th = Math.acos(d), s = Math.sin(th), wa = Math.sin((1 - u) * th) / s, wb = Math.sin(u * th) / s;
    for (let k = 0; k < 4; k++) out[k] = values[A + k] * wa + sign * values[B + k] * wb;
    return out;
  }
  if (track.interp === 1 || !track.inTan || !track.outTan) {
    for (let k = 0; k < size; k++) out[k] = values[A + k] + (values[B + k] - values[A + k]) * u;
    return out;
  }
  const ot = track.outTan, it = track.inTan;
  if (track.interp === 2) {
    // Hermite
    const u2 = u * u, u3 = u2 * u;
    const h1 = 2 * u3 - 3 * u2 + 1, h2 = -2 * u3 + 3 * u2, h3 = u3 - 2 * u2 + u, h4 = u3 - u2;
    for (let k = 0; k < size; k++) out[k] = h1 * values[A + k] + h2 * values[B + k] + h3 * ot[A + k] + h4 * it[B + k];
    return out;
  }
  // Bezier
  const iu = 1 - u;
  for (let k = 0; k < size; k++) out[k] = iu * iu * iu * values[A + k] + 3 * iu * iu * u * ot[A + k] + 3 * iu * u * u * it[B + k] + u * u * u * values[B + k];
  return out;
}
