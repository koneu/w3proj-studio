// What a region's doodads and trees look like as patterns: chains of objects along a line, clumped or sprinkled
// types. Plain geometry over points, no map access (describe_style, stylereport.ts). A pattern is reported only above
// a clear threshold; below it the answer is "no clear pattern".

import { seeded } from "../../lib/terrain/scatter";

export interface StylePoint { x: number; y: number; id: string }

export interface Chain {
  /** Object ids along the chain. */
  ids: string[];
  /** In words: "LTrc", "LTrc alternating with ARrk/LRrk", "ARrk, LRrk in turn". */
  what: string;
  objects: number;
  /** The typical (median) distance between neighbours, rounded to 10. */
  spacing: number;
  from: [number, number];
  to: [number, number];
}

const dist = (a: StylePoint, b: StylePoint) => Math.hypot(a.x - b.x, a.y - b.y);

/** A spatial hash for neighbour searches within a radius. */
class Hash {
  private cells = new Map<string, number[]>();
  constructor(private pts: readonly StylePoint[], private size: number) {
    pts.forEach((p, i) => {
      const k = this.key(p.x, p.y);
      const l = this.cells.get(k);
      if (l) l.push(i); else this.cells.set(k, [i]);
    });
  }
  private key(x: number, y: number) { return `${Math.floor(x / this.size)},${Math.floor(y / this.size)}`; }
  near(x: number, y: number, r: number): number[] {
    const out: number[] = [];
    const x0 = Math.floor((x - r) / this.size), x1 = Math.floor((x + r) / this.size), y0 = Math.floor((y - r) / this.size), y1 = Math.floor((y + r) / this.size);
    for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) for (const i of this.cells.get(`${cx},${cy}`) ?? []) {
      if (Math.hypot(this.pts[i].x - x, this.pts[i].y - y) <= r) out.push(i);
    }
    return out;
  }
}

const median = (v: readonly number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
};

export interface ChainOptions {
  /** Fewest objects in a chain (default 6). */
  minLength?: number;
  /** Longest gap between neighbours (default 320). */
  maxStep?: number;
  /** Most the steps may vary: standard deviation over the mean (default 0.15). */
  tolerance?: number;
  /** Most the chain may bend between two steps, degrees (default 30: curves are chains, zigzags aren't). */
  bend?: number;
}

/** Objects set along a line or a curve at an even spacing: grown from pairs of near objects, step by step, in a
 *  direction that bends no more than `bend` and a step that stays within a fifth of the spacing. A chain is
 *  reported when it has `minLength` objects, even steps, and little else around it: a row inside a packed field (each
 *  object with several others as near as its chain neighbours) is a field, not a chain. */
export function detectChains(points: readonly StylePoint[], options: ChainOptions = {}): Chain[] {
  const minLength = options.minLength ?? 6, maxStep = options.maxStep ?? 320, tolerance = options.tolerance ?? 0.15;
  const cosBend = Math.cos(((options.bend ?? 30) * Math.PI) / 180);
  const hash = new Hash(points, Math.max(64, maxStep));
  const used = new Set<number>();
  const chains: Chain[] = [];
  for (let start = 0; start < points.length; start++) {
    if (used.has(start)) continue;
    const p = points[start];
    const near = hash.near(p.x, p.y, maxStep).filter((i) => i !== start && !used.has(i)).sort((a, b) => dist(p, points[a]) - dist(p, points[b])).slice(0, 3);
    let best: number[] | null = null;
    for (const q of near) {
      const chain = [start, q], d = dist(p, points[q]);
      if (d < 16) continue;
      // Forward from q, then backward from p.
      grow(chain, d, true);
      grow(chain, d, false);
      if (!best || chain.length > best.length) best = chain;
    }
    if (!best || best.length < minLength) continue;
    const steps = best.slice(1).map((v, i) => dist(points[best![i]], points[v]));
    const mean = steps.reduce((a, b) => a + b, 0) / steps.length;
    const sd = Math.sqrt(steps.reduce((a, b) => a + (b - mean) ** 2, 0) / steps.length);
    if (sd / mean > tolerance) continue;
    const members = new Set(best);
    // Little else around: a field's rows have more neighbours that near.
    let others = 0;
    for (const i of best) others += hash.near(points[i].x, points[i].y, 1.3 * mean).filter((o) => !members.has(o)).length;
    if (others / best.length > 0.6) continue;
    for (const i of best) used.add(i);
    chains.push(describeChain(best.map((i) => points[i]), steps));
  }
  return chains;

  /** Adds objects at the end (forward) or the start of `chain`. */
  function grow(chain: number[], d0: number, forward: boolean) {
    let step = d0;
    for (;;) {
      const cur = points[forward ? chain[chain.length - 1] : chain[0]], prev = points[forward ? chain[chain.length - 2] : chain[1]];
      const ux = cur.x - prev.x, uy = cur.y - prev.y, ul = Math.hypot(ux, uy) || 1;
      let pick = -1, score = Infinity;
      for (const i of hash.near(cur.x, cur.y, step * 1.2)) {
        if (used.has(i) || chain.includes(i)) continue;
        const q = points[i], vx = q.x - cur.x, vy = q.y - cur.y, vl = Math.hypot(vx, vy);
        if (vl < step * 0.8) continue;
        const cos = (ux * vx + uy * vy) / (ul * vl);
        if (cos < cosBend) continue;
        const s = Math.abs(vl - step) / step + (1 - cos);
        if (s < score) { score = s; pick = i; }
      }
      if (pick < 0) return;
      if (forward) chain.push(pick); else chain.unshift(pick);
      step = (step * (chain.length - 2) + dist(cur, points[pick])) / (chain.length - 1);
    }
  }
}

/** The kinds in a chain in words: one kind; two kinds alternating; one kind at every other place with others between. */
export function chainWords(ids: readonly string[]): string {
  const kinds = [...new Set(ids)];
  if (kinds.length === 1) return kinds[0];
  for (const parity of [0, 1]) {
    const fixed = ids.filter((_, i) => i % 2 === parity), rest = ids.filter((_, i) => i % 2 !== parity);
    if (new Set(fixed).size === 1 && rest.length) {
      const others = [...new Set(rest)].sort();
      return others.length === 1 && others[0] === fixed[0] ? fixed[0] : `${fixed[0]} alternating with ${others.join("/")}`;
    }
  }
  return `${kinds.sort().join(", ")} mixed`;
}

function describeChain(pts: readonly StylePoint[], steps: readonly number[]): Chain {
  const ids = pts.map((p) => p.id);
  return {
    ids, what: chainWords(ids), objects: pts.length, spacing: Math.round(median(steps) / 10) * 10,
    from: [Math.round(pts[0].x), Math.round(pts[0].y)], to: [Math.round(pts[pts.length - 1].x), Math.round(pts[pts.length - 1].y)],
  };
}

export interface ChainGroup { what: string; chains: number; objects: number; spacing: number; example: { from: [number, number]; to: [number, number] } }

/** Chains with the same words and spacing as one entry; the biggest first. */
export function groupChains(chains: readonly Chain[]): ChainGroup[] {
  const groups = new Map<string, ChainGroup>();
  for (const c of chains) {
    const key = `${c.what}|${c.spacing}`, g = groups.get(key);
    if (g) { g.chains++; g.objects += c.objects; } else groups.set(key, { what: c.what, chains: 1, objects: c.objects, spacing: c.spacing, example: { from: c.from, to: c.to } });
  }
  return [...groups.values()].sort((a, b) => b.objects - a.objects);
}

export type Clumping = "clumped" | "sprinkled" | "even";

/** How a set of objects sits among a bigger set: the mean distance from each to its nearest of its own kind, over what
 *  a random pick of as many from `all` would have (the mean of 12 picks, `seed` fixed so the answer repeats). Under
 *  0.75: clumped; over 1.3: even; between: sprinkled. null when it can't be told: under 6 objects, or more than
 *  60% of the set (then it is the set). Both are cut to 500 objects. */
export function clumping(own: readonly StylePoint[], all: readonly StylePoint[], seed = 1): { ratio: number; kind: Clumping } | null {
  const random = seeded(seed);
  if (own.length < 6 || own.length > 0.6 * all.length) return null;
  const sample = <T>(list: readonly T[], n: number) => {
    if (list.length <= n) return list;
    const a = [...list];
    for (let i = 0; i < n; i++) { const j = i + Math.floor(random() * (a.length - i)); [a[i], a[j]] = [a[j], a[i]]; }
    return a.slice(0, n);
  };
  const nearest = (pts: readonly StylePoint[]) => {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
      let m = Infinity;
      for (let j = 0; j < pts.length; j++) if (i !== j) m = Math.min(m, dist(pts[i], pts[j]));
      sum += m;
    }
    return sum / pts.length;
  };
  const mine = sample(own, 500), k = mine.length;
  // The same share of the set when the own kind was cut: a cut own kind is compared to as many of all.
  const pool = all.length > 4000 ? sample(all, 4000) : all;
  let expected = 0;
  for (let r = 0; r < 12; r++) expected += nearest(sample(pool, k));
  expected /= 12;
  if (!(expected > 0)) return null;
  const ratio = nearest(mine) / expected;
  return { ratio: Math.round(ratio * 100) / 100, kind: ratio < 0.75 ? "clumped" : ratio > 1.3 ? "even" : "sprinkled" };
}
