// Ground foliage (the World Editor's View > Foliage, HD and the 3.0 art only): grass, weeds, small rocks and bones
// scattered over the ground by tile type, from the game's Environment\Foliage\Foliage.txt. A section per tile id
// ([Lgrs], [blig] for blight) lists models and per model its Density, FoliageSnap and WindStrength. The models exist
// only in _HD.w3mod and _DE.w3mod, so the classic view draws none.
//
// Measured in the HD World Editor (we-drive, branch feat/foliage, 2026-11-29; make-foliage.mjs maps, angle 304 and
// straight down, View > Foliage on and off, the clumps counted as blobs of the difference; docs/testing/foliage.md):
//  - Its amount is the preference Video > Foliage (Off, Low, Medium, High; WorldEditPreferences [Video] Foliage=0..3).
//    Off draws nothing although View > Foliage is checked. Low, Medium and High draw 0.5, 0.75 and 1 of High's clumps,
//    and each level's clumps are a subset of the next's (FOLIAGE_LEVELS, foliageKept).
//  - The same places every time: across editor starts, levels and toggles (placement is a function of the map).
//  - The amount follows the tile type's densities linearly (Idrt, Adrg, Ldrg, Gdrt, Bdrg patches of 8x8 tiles):
//    FOLIAGE_PER_TILE clumps per tile per unit of Density at High.
//  - A corner's tile decides the ground around it (a lone Lgrs corner grows a patch a tile across, 2x2 corners one of
//    two tiles), as the ground textures blend: foliageTileAt takes the nearest corner.
//  - Slopes keep their foliage (20 to 70 degree ramps): per unit of map area it is the same, so a steep face shows less
//    per unit of its surface. Water doesn't stop it (clumps show under 6 and 60 deep water). Blight has its own ([blig]:
//    bones). The ground round a cliff, which shows the cliff type's ground tile (Ldrt for CLdi), has none.
//  - Nothing past a camera distance of 4000 was missing (no distance cut-off seen).
// Not measured, chosen here: where exactly the clumps go (a jittered grid per tile type, FOLIAGE_JITTER: the editor's
// are as even, its places can't be matched), their turn (random), FoliageSnap read as the
// largest tilt toward the ground's slope in degrees (100: always along the slope), no foliage on the cliff tiles
// themselves. The wind (the editor sways the grass by WindStrength at High only; its models have no animation of their
// own) is the model shader's (lib/model/sway.ts, foliageWind).

import { heightAt, type Terrain } from "../../lib/terrain/w3e";
import { parseIni } from "../../lib/formats/text";
import type { FixedInstances } from "./renderer";

/** One model of a tile type's foliage. */
export interface FoliageModel {
  /** Model path as the table names it (".mdl" or none; the loader reads the .mdx). */
  path: string;
  /** Clumps per FOLIAGE_PER_TILE-th of a tile at High. */
  density: number;
  /** FoliageSnap: the largest tilt toward the slope in degrees (90 and more: along the slope). */
  snap: number;
  /** WindStrength (not drawn). */
  wind: number;
}

/** Tile id ("blig" for blight) → its models with a density above 0. */
export type FoliageTable = Map<string, FoliageModel[]>;

/** Video > Foliage's levels: the share of High's clumps each draws (11, 16 and 22 of one patch's clumps). */
export const FOLIAGE_LEVELS = { low: 0.5, medium: 0.75, high: 1 } as const;
export type FoliageLevel = keyof typeof FOLIAGE_LEVELS;
/** The level a setting's value names (anything else: low, the level the World Editor this was measured beside uses). */
export const foliageLevel = (v: unknown): FoliageLevel => (v === "medium" || v === "high" || v === "low" ? v : "low");

/** The WindStrength a model's clumps sway by at a level: the World Editor sways the grass at High only (we-drive
 *  2026-12-05, a 48x48 Lgrs field, frames 1.2 to 16 s apart: High changed 3,000 to 11,000 pixels a pair, Medium and Low
 *  none at all), so Low and Medium stand still. */
export const foliageWind = (level: FoliageLevel, wind: number): number => (level === "high" && wind > 0 ? wind : 0);

/** Clumps per tile per unit of Density at High. The editor showed 216 grass clumps (blobs of the foliage's difference)
 *  on 1396.5 tiles × density (Adrg, Bdrg and Ldrg patches and six views of a 48x48 Ldrg field), 0.155 ± 0.011 if every
 *  blob is one clump; Studio's grid at 0.155 gave 247 blobs on the same views (321 against the editor's 298 over the
 *  whole pictures), so 0.14 (tests/we-compare/foliage-counts.md). With the full-size texture (FOLIAGE_MIP_CAP), even
 *  levels (foliageRank) and no shadow, 0.16 matched the editor at Low on a Lgrs field and HillsbradCreek, 700, 1600 and
 *  3000 away (we-drive 2026-12-05, FOLIAGE_MATCH). */
export const FOLIAGE_PER_TILE = 0.16;

/** The editor against Studio at Low, Foliage on against off (we-drive / app-drive 2026-12-05, branch we-foliage-checks):
 *  tufts (blobs of the pixels changed by more than 30, grown by 9 pixels, of 300 pixels or more, 120 at 3000) and
 *  amount (% of the pixels changed by more than 60), summed over each group's views. Before: tufts -43, -22, +100 %
 *  and amount +12, -12, -63 % on the field, amount -11, -19, -68 % on HillsbradCreek. */
export const FOLIAGE_MATCH = {
  field700: { editor: { tufts: 157, amount: 24.65 }, studio: { tufts: 157, amount: 25.43 } },
  field1600: { editor: { tufts: 218, amount: 12.39 }, studio: { tufts: 223, amount: 12.52 } },
  field3000: { editor: { tufts: 287, amount: 12.27 }, studio: { tufts: 233, amount: 12.0 } },
  hillsbrad700: { editor: { tufts: 117, amount: 15.26 }, studio: { tufts: 115, amount: 14.99 } },
  hillsbrad1600: { editor: { tufts: 180, amount: 9.1 }, studio: { tufts: 163, amount: 9.24 } },
  hillsbrad3000: { editor: { tufts: 146, amount: 3.58 }, studio: { tufts: 207, amount: 3.16 } },
} as const;

/** The most a tile type's densities count for, summed (planFoliage's cell size). */
export const FOLIAGE_DENSITY_MAX = 120;

/** Tiles per side of a chunk: the renderer culls foliage by chunk. */
export const FOLIAGE_CHUNK = 16;

/** The most clumps a map gets: past it every model's share is lowered alike (a 480x480 map of thick grass would want
 *  millions). */
export const FOLIAGE_CAP = 400_000;

/** The models of a list, cut to the shortest of the three lists: Foliage.txt's own lists end in a comma (Idrt) and a
 *  path without its ".mdl" (Adrg's third). */
const items = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim());

/** Foliage.txt as tile id → models. A section without models, densities of 0 or ones that aren't numbers, and paths
 *  that are empty are left out; extra densities or paths past the shorter list too. */
export function parseFoliage(text: string): FoliageTable {
  const out: FoliageTable = new Map();
  for (const [id, keys] of parseIni(text)) {
    if (id.toLowerCase() === "foliageglobal") continue;
    const paths = items(keys.get("model")), dens = items(keys.get("density")), snaps = items(keys.get("foliagesnap")), winds = items(keys.get("windstrength"));
    const models: FoliageModel[] = [];
    for (let i = 0; i < Math.min(paths.length, dens.length); i++) {
      const path = paths[i], density = Number(dens[i]);
      if (!path || !Number.isFinite(density) || density <= 0) continue;
      const snap = Number(snaps[i] ?? snaps[0]), wind = Number(winds[i] ?? winds[0]);
      models.push({ path: /\.md[lx]$/i.test(path) ? path : `${path}.mdl`, density: Math.min(density, 1000), snap: Number.isFinite(snap) ? snap : 0, wind: Number.isFinite(wind) ? wind : 0 });
    }
    if (models.length) out.set(id, models);
  }
  return out;
}

/** A model's clumps in chunk order: world matrices, 16 floats each (column-major; element 3, the instance's phase, 0),
 *  and per chunk the range and the box its clumps' origins lie in. */
export interface FoliageBatchPlan {
  path: string;
  /** The model's WindStrength. */
  wind: number;
  data: Float32Array;
  chunks: { first: number; count: number; min: [number, number, number]; max: [number, number, number] }[];
}

/** The finest mip level the grass's texture is read at (DrawOptions.mipCap): the full-size one at every distance. The
 *  World Editor's blades stay thin, crisp and olive against the ground from 700 to 3000 away; Studio's read from the
 *  hardware's mips (with their alpha grown by 0.35 a level, so they wouldn't fall under the cut) blurred into fat,
 *  ground-coloured blobs: on a Lgrs field at Low the amount (pixels changed by more than 60 by Foliage on against off)
 *  fell from the editor's +12 % at 700 to -63 % at 3000 (we-drive 2026-12-05). */
export const FOLIAGE_MIP_CAP = 0;

/** How long the view waits after a change of the ground before it plans the foliage again (a stroke's steps come
 *  quicker, so a stroke plans it once, at its end). */
export const FOLIAGE_DELAY_MS = 250;

/** A model's planned clumps as the renderer's fixed instances: each chunk culled by a sphere round its clumps' origins
 *  grown by the model's reach from its origin (`box`, model space). */
export function foliageInstances(plan: FoliageBatchPlan, box: { min: readonly number[]; max: readonly number[] }): FixedInstances {
  const reach = Math.hypot(...[0, 1, 2].map((k) => Math.max(Math.abs(box.min[k] ?? 0), Math.abs(box.max[k] ?? 0))));
  return {
    data: plan.data,
    chunks: plan.chunks.map((c) => {
      const centre = [0, 1, 2].map((k) => (c.min[k] + c.max[k]) / 2);
      const r = Math.hypot(c.max[0] - c.min[0], c.max[1] - c.min[1], c.max[2] - c.min[2]) / 2 + reach;
      return { first: c.first, count: c.count, sphere: [centre[0], centre[1], centre[2], r] };
    }),
  };
}

export interface FoliagePlan {
  models: FoliageBatchPlan[];
  /** Clumps in all. */
  count: number;
  /** The share of the level's clumps kept under FOLIAGE_CAP (1: all). */
  kept: number;
}

export interface FoliageOptions {
  level: FoliageLevel;
  /** The tile id drawn at a corner (index y × width + x): blight's "blig", a cliff's ground tile; undefined: none. */
  tileAt: (corner: number) => string | undefined;
  /** Whether a clump may stand at a world position (a partial load leaves the closed subterrains out). */
  keep?: (x: number, y: number) => boolean;
  cap?: number;
}

/** The tile id drawn at a corner: blight's foliage on blighted corners, else the corner's tile (`drawn`: the ground
 *  list as drawn, drawnGroundTiles), a cliff's ground tile where `overrides` (corner → ground slot, planCliffs) says. */
export function foliageTileAt(t: Pick<Terrain, "corners">, drawn: readonly string[], overrides?: ReadonlyMap<number, number>) {
  return (corner: number): string | undefined => {
    const c = t.corners[corner];
    if (!c) return undefined;
    if (c.blight) return "blig";
    return drawn[overrides?.get(corner) ?? c.texture];
  };
}

/** A tile whose corners lie on different layers, not a ramp: a cliff model stands there. */
function cliffTile(t: Terrain, x: number, y: number): boolean {
  const w = t.width, cs = [t.corners[y * w + x], t.corners[y * w + x + 1], t.corners[(y + 1) * w + x], t.corners[(y + 1) * w + x + 1]];
  return !cs.every((c) => c.layer === cs[0].layer) && !cs.every((c) => c.ramp);
}

/** A small seeded random generator (mulberry32) for one grid cell of a tile type. */
function randoms(seed: number, x: number, y: number, k: number): () => number {
  let s = (seed ^ Math.imul(x + 1, 0x27d4eb2d) ^ Math.imul(y + 1, 0x165667b1) ^ Math.imul(k + 1, 0x9e3779b1)) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let r = Math.imul(s ^ (s >>> 15), 1 | s);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** Whether a clump drawn at High is drawn at a level: its own random number under the level's share (so each level's
 *  clumps are among the next one's, as the editor's are). */
export const foliageKept = (r: number, share: number) => r < share;

/** A grid cell's rank for foliageKept, by its place in a 4x4 ordered dither: a level keeps an even share of the cells
 *  (Low every other one, as a checkerboard), where a random number per cell left pairs of neighbours and bare patches
 *  that merged into a carpet against the editor's evenly spread tufts at Low (we-drive 2026-12-05). */
const DITHER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
export const foliageRank = (i: number, j: number) => (DITHER[(j & 3) * 4 + (i & 3)] + 0.5) / 16;

/** The world matrix of a clump at (x, y) turned by `yaw` and tilted toward the ground's slope by at most `snap`
 *  degrees. */
export function foliageMatrix(t: Terrain, x: number, y: number, yaw: number, snap: number): Float32Array {
  const z = heightAt(t, x, y), e = 16;
  const gx = (heightAt(t, x + e, y) - heightAt(t, x - e, y)) / (2 * e), gy = (heightAt(t, x, y + e) - heightAt(t, x, y - e)) / (2 * e);
  const slope = Math.atan(Math.hypot(gx, gy));
  const tilt = snap >= 90 ? slope : Math.min(slope, Math.max(0, snap) * Math.PI / 180);
  const c = Math.cos(yaw), s = Math.sin(yaw);
  // Turn about z, then tilt about the horizontal axis across the slope (up × normal).
  let m = [c, s, 0, -s, c, 0, 0, 0, 1];
  const len = Math.hypot(gx, gy);
  if (tilt > 1e-6 && len > 1e-9) {
    // The ground's normal leans downhill, toward -gradient: turned about (gy, -gx) / len, up goes that way.
    const ax = gy / len, ay = -gx / len, ct = Math.cos(tilt), st = Math.sin(tilt), k = 1 - ct;
    const r = [ct + ax * ax * k, ay * ax * k, -ay * st, ax * ay * k, ct + ay * ay * k, ax * st, ay * st, -ax * st, ct];
    // r × m, both column-major 3×3.
    const out = new Array<number>(9);
    for (let col = 0; col < 3; col++) for (let row = 0; row < 3; row++) {
      out[col * 3 + row] = r[row] * m[col * 3] + r[3 + row] * m[col * 3 + 1] + r[6 + row] * m[col * 3 + 2];
    }
    m = out;
  }
  return new Float32Array([m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0, x, y, z, 1]);
}

/** How far from its grid cell's middle a clump may stand, as a share of the cell (planFoliage): at 0.9 two clumps
 *  stand at least 0.1 cell apart. The editor's clumps stood no closer than about 100 where, by their count, its cells
 *  would be 187 wide (Ldrg), and looked even (no bare patches, no heaps), where clumps placed at random don't. Low keeps
 *  every other cell (foliageRank), so its clumps stand at least about a cell apart; at 0.6 that showed as a lattice,
 *  at 0.3 its rows merged into lines (blob counts of a Lgrs field at Low 3000 away -74 % against the editor's). */
export const FOLIAGE_JITTER = 0.9;

/** A stable number of a tile id, for its grid's seed. */
const idSeed = (id: string) => { let h = 2166136261; for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619); return h >>> 0; };

/** Where a terrain's foliage stands: per model, its clumps in chunks of FOLIAGE_CHUNK tiles (row by row from the
 *  south-west). Each tile type with foliage has a grid of its own over the map whose cells hold one clump each at High,
 *  `128 / √(density × FOLIAGE_PER_TILE)` wide (the type's densities summed), so its ground gets density ×
 *  FOLIAGE_PER_TILE clumps a tile; the clump stands somewhere in the middle FOLIAGE_JITTER of its cell and takes one of
 *  the type's models by their densities (all from a seed of the type and cell). It is kept where the ground there is
 *  of that type (the nearest corner's, foliageTileAt) on a tile without a cliff, and a level keeps its share of them
 *  (foliageKept). */
export function planFoliage(t: Terrain, table: FoliageTable, opts: FoliageOptions): FoliagePlan {
  const w = t.width, h = t.height, tw = w - 1, th = h - 1;
  const cap = opts.cap ?? FOLIAGE_CAP;
  // The corners of each type with foliage, as a box, and the level's expected count: past the cap every model keeps a share.
  const boxes = new Map<string, [number, number, number, number]>();
  let expected = 0;
  for (let i = 0; i < w * h; i++) {
    const id = opts.tileAt(i);
    const models = id === undefined ? undefined : table.get(id);
    if (!models || id === undefined) continue;
    const x = i % w, y = Math.floor(i / w), b = boxes.get(id);
    if (!b) boxes.set(id, [x, y, x, y]);
    else { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); }
    expected += Math.min(models.reduce((n, m) => n + m.density, 0), FOLIAGE_DENSITY_MAX);
  }
  expected *= FOLIAGE_PER_TILE * FOLIAGE_LEVELS[opts.level];
  const kept = expected > cap ? cap / expected : 1;
  const share = FOLIAGE_LEVELS[opts.level] * kept;
  const typeAt = (px: number, py: number) => {
    const x = Math.round((px - t.offsetX) / 128), y = Math.round((py - t.offsetY) / 128);
    return x < 0 || y < 0 || x >= w || y >= h ? undefined : opts.tileAt(y * w + x);
  };
  const bare = (px: number, py: number) => {
    const x = Math.floor((px - t.offsetX) / 128), y = Math.floor((py - t.offsetY) / 128);
    return x < 0 || y < 0 || x >= tw || y >= th || cliffTile(t, x, y);
  };
  const chunksX = Math.ceil(tw / FOLIAGE_CHUNK);
  const chunkOf = (px: number, py: number) => Math.floor((py - t.offsetY) / 128 / FOLIAGE_CHUNK) * chunksX + Math.floor((px - t.offsetX) / 128 / FOLIAGE_CHUNK);
  const byPath = new Map<string, { path: string; wind: number; data: Float32Array; chunk: Int32Array; n: number }>();
  let count = 0;
  for (const [id, [cx0, cy0, cx1, cy1]] of [...boxes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const models = table.get(id)!;
    const total = models.reduce((n, m) => n + m.density, 0);
    // A type's cells are no smaller than its densities summed to FOLIAGE_DENSITY_MAX give (the game's thickest, Zgrs,
    // sums to 51), so a table of huge densities can't make the walk over the cells endless.
    const s = 128 / Math.sqrt(Math.min(total, FOLIAGE_DENSITY_MAX) * FOLIAGE_PER_TILE);
    const seed = idSeed(id);
    const start = randoms(seed, 0, 0, 0);
    const ox = start() * s, oy = start() * s;
    // The cells over the type's corners and the quarter tile round each.
    const x0 = t.offsetX + cx0 * 128 - 64, x1 = t.offsetX + cx1 * 128 + 64, y0 = t.offsetY + cy0 * 128 - 64, y1 = t.offsetY + cy1 * 128 + 64;
    for (let j = Math.floor((y0 - oy) / s); j * s + oy < y1; j++) for (let i = Math.floor((x0 - ox) / s); i * s + ox < x1; i++) {
      const random = randoms(seed, i, j, 1);
      const px = ox + (i + 0.5 + (random() - 0.5) * FOLIAGE_JITTER) * s, py = oy + (j + 0.5 + (random() - 0.5) * FOLIAGE_JITTER) * s;
      let pick = random() * total, mi = 0;
      while (mi < models.length - 1 && pick >= models[mi].density) pick -= models[mi++].density;
      const yaw = random() * Math.PI * 2;
      if (!foliageKept(foliageRank(i, j), share) || typeAt(px, py) !== id || bare(px, py) || (opts.keep && !opts.keep(px, py))) continue;
      const m = models[mi], key = m.path.toLowerCase();
      let entry = byPath.get(key);
      if (!entry) byPath.set(key, (entry = { path: m.path, wind: m.wind, data: new Float32Array(16 * 64), chunk: new Int32Array(64), n: 0 }));
      if (entry.n === entry.chunk.length) {
        const data = new Float32Array(entry.data.length * 2), chunk = new Int32Array(entry.chunk.length * 2);
        data.set(entry.data); chunk.set(entry.chunk);
        entry.data = data; entry.chunk = chunk;
      }
      entry.data.set(foliageMatrix(t, px, py, yaw, m.snap), entry.n * 16);
      entry.chunk[entry.n++] = chunkOf(px, py);
      count++;
    }
  }
  // Each model's clumps put in chunk order (as they came within a chunk), and each chunk's range and box.
  const models = [...byPath.values()].map((e) => {
    const order = Array.from({ length: e.n }, (_, i) => i).sort((a, b) => e.chunk[a] - e.chunk[b] || a - b);
    const data = new Float32Array(e.n * 16), chunks: FoliageBatchPlan["chunks"] = [];
    let last = -1;
    order.forEach((from, at) => {
      data.set(e.data.subarray(from * 16, from * 16 + 16), at * 16);
      if (e.chunk[from] !== last) {
        last = e.chunk[from];
        chunks.push({ first: at, count: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
      }
      const c = chunks[chunks.length - 1];
      c.count++;
      for (let k = 0; k < 3; k++) { c.min[k] = Math.min(c.min[k], data[at * 16 + 12 + k]); c.max[k] = Math.max(c.max[k], data[at * 16 + 12 + k]); }
    });
    return { path: e.path, wind: e.wind, data, chunks };
  });
  models.sort((a, b) => (a.path.toLowerCase() < b.path.toLowerCase() ? -1 : 1));
  return { models, count, kept };
}
