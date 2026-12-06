// The ground's and the water's vertex data, cut into square chunks of tiles, so that an edit (a brush stamp, an undo)
// makes again only the chunks whose tiles it touched instead of the whole map (on a 360x360 map a whole rebuild took
// about 440 ms a stamp). Plain data, no WebGL: the renderer uploads the chunks it is told changed.

import { darkWaterCorners } from "../../lib/terrain/area";
import { MAP_EDGE, cornerNormal, rampLift, type Corner, type Terrain } from "../../lib/terrain/w3e";

/** A box of corners (x0, y0, x1, y1, inclusive). */
export type CornerBox = readonly [number, number, number, number];

/** Tiles along a chunk's side. 32: a chunk's whole rebuild is a few ms, and a 360x360 map draws 144 of them. */
export const CHUNK = 32;

/** Texture slot of the tileset's blight (beyond any ground tile index). */
export const BLIGHT_TEXTURE = 100;

/** Floats per ground vertex (position, normal, the tile's own coordinate, cell, shade) and per water vertex
 *  (position, texture coordinate, depth in cliff layers, dark). */
export const GROUND_FLOATS = 10, WATER_FLOATS = 7;

/** How far (in corners) a corner's change reaches into the vertices made from its neighbours: a normal reads the
 *  corners one off (cornerNormal), and their ramp lift the corners one further (rampLift); one more to be safe. */
const REACH = 3;

/** What of a corner the water reads. */
type WaterCorner = Pick<Corner, "height" | "water" | "hasWater" | "layer">;

/**
 * A tile's water, its four corners given in any fixed order: the surface height and the depth (world units; how clear
 * the water is) at each, or null where no water is drawn (no corner has water, or the ground is above the surface at
 * all four).
 *
 * Corners without water (the shore) keep their own stored level, so the surface tilts from the lake's level down to it
 * and the ground cuts it off where the two cross: a dry corner stored far below (the default, -89.6 on Lordaeron; -346
 * under map 03's bank) gives a hard edge part-way across the tile (53% of the way for 100 deep over -89.6), one stored
 * at the lake's level a smooth fade. As the World Editor draws it (we-drive, SD, a round
 * lake 100 deep with its shore corners at 0: the stepped outline, the chamfers at the north-east corners, a dry
 * band cut off at the ground; against Studio's flat surface the mean difference of the lake 13.0, with the tilt 9.3).
 * Their depth is their own level's, as the World Editor fades it. On a cliff tile the dry corners are on the cliff top,
 * but the wall goes down into the water: they keep the wet corners' level and depth (no fade to clear at the wall).
 */
export function waterTile(cs: readonly WaterCorner[]): { z: number[]; depth: number[] } | null {
  if (!cs.some((c) => c.hasWater) || cs.every((c) => c.water <= c.height)) return null;
  const wet = cs.filter((c) => c.hasWater);
  const level = Math.max(...wet.map((c) => c.water));
  const cliff = !cs.every((c) => c.layer === cs[0].layer);
  const wetDepth = Math.max(...wet.map((c) => c.water - c.height));
  return {
    z: cs.map((c) => (c.hasWater || !cliff ? c.water : level)),
    depth: cs.map((c) => (!c.hasWater && cliff ? wetDepth : c.water - c.height)),
  };
}

/** Tiles around a water tile whose models count as possibly under its surface (wetLevels). */
const WET_REACH = 1;

/**
 * Per tile (row by row, `tilesX` × `tilesY`), the highest water surface within `reach` tiles of it, -Infinity where
 * there's none: a model standing on such a tile no higher than about that level may show through HD water (the water
 * pass's depth picture of the models takes only those: renderer.ts underWater). `surface(x, y)`: a tile's highest
 * surface, null without water.
 */
export function wetLevels(tilesX: number, tilesY: number, surface: (x: number, y: number) => number | null, reach = WET_REACH): Float32Array {
  const own = new Float32Array(tilesX * tilesY).fill(-Infinity);
  for (let y = 0; y < tilesY; y++) for (let x = 0; x < tilesX; x++) own[y * tilesX + x] = surface(x, y) ?? -Infinity;
  // Spread along the rows, then along the columns: the highest within the square around each tile.
  const rows = new Float32Array(own.length).fill(-Infinity), out = new Float32Array(own.length).fill(-Infinity);
  for (let y = 0; y < tilesY; y++) for (let x = 0; x < tilesX; x++) {
    let m = -Infinity;
    for (let k = Math.max(0, x - reach); k <= Math.min(tilesX - 1, x + reach); k++) m = Math.max(m, own[y * tilesX + k]);
    rows[y * tilesX + x] = m;
  }
  for (let y = 0; y < tilesY; y++) for (let x = 0; x < tilesX; x++) {
    let m = -Infinity;
    for (let k = Math.max(0, y - reach); k <= Math.min(tilesY - 1, y + reach); k++) m = Math.max(m, rows[k * tilesX + x]);
    out[y * tilesX + x] = m;
  }
  return out;
}

/** What the meshes are made from besides the corners. A change of `hidden`, `halo` (compared by identity) or
 *  `showBlight` makes everything again; `skip` and `overrides` are compared entry by entry. */
export interface MeshInputs {
  /** Tiles covered by cliff models and the cliff ground rim: no ground drawn. */
  skip: ReadonlySet<number>;
  /** Ground textures replaced at some corners (corner index → texture). */
  overrides: ReadonlyMap<number, number>;
  /** A partial load's tiles not drawn and drawn dimmed (1 per tile), or null. */
  hidden: Uint8Array | null;
  halo: Uint8Array | null;
  /** Blighted corners draw the blight (BLIGHT_TEXTURE). */
  showBlight: boolean;
  /** The tiles past the playable map (1 per tile), for the water's dark edge. */
  edge: () => ArrayLike<number>;
}

/** A chunk's ground: its quads (4 vertices each, GROUND_FLOATS floats a vertex) grouped by texture, the textures in
 *  rising order; `first` and `quads` count quads from the chunk's start. */
export interface GroundChunk {
  data: Float32Array;
  ranges: { texture: number; first: number; quads: number }[];
}

/** The chunks made again by a build or an update, and the corners whose height or ramp lift may have changed (an
 *  inclusive box: x0, y0, x1, y1), null when none did. */
export interface MeshChanges {
  ground: number[];
  water: number[];
  corners: [number, number, number, number] | null;
}

/** The corner fields the ground and the water are made from, kept per corner to find the corners an edit changed. */
const SNAP = 7;

export class TerrainMeshes {
  readonly chunksX: number;
  readonly chunksY: number;
  readonly ground: GroundChunk[] = [];
  /** Per chunk, its water's triangles (WATER_FLOATS floats a vertex). */
  readonly water: Float32Array[] = [];
  /** Per tile, its water's highest surface; NaN without water. */
  readonly surfaces: Float32Array;
  /** Per tile, the highest water surface near it (wetLevels). */
  readonly wet: Float32Array;
  private snap: Float64Array;
  private inputs: MeshInputs | null = null;

  constructor(readonly terrain: Terrain, readonly chunk = CHUNK) {
    const tw = Math.max(0, terrain.width - 1), th = Math.max(0, terrain.height - 1);
    this.chunksX = Math.ceil(tw / chunk);
    this.chunksY = Math.ceil(th / chunk);
    this.surfaces = new Float32Array(tw * th).fill(NaN);
    this.wet = new Float32Array(tw * th).fill(-Infinity);
    this.snap = new Float64Array(terrain.corners.length * SNAP);
  }

  /** Everything made anew. */
  build(inputs: MeshInputs): MeshChanges {
    this.inputs = { ...inputs };
    this.darkCache = null;
    this.edgeMoved = false;
    const n = this.terrain.corners.length;
    for (let i = 0; i < n; i++) this.snapCorner(i);
    const all = Array.from({ length: this.chunksX * this.chunksY }, (_, k) => k);
    for (const k of all) this.ground[k] = this.buildGround(k, inputs);
    this.makeWater(all, inputs);
    const t = this.terrain;
    return { ground: all, water: all, corners: n ? [0, 0, t.width - 1, t.height - 1] : null };
  }

  /** The water made anew everywhere (the playable map, and so its dark edge, changed). */
  rebuildWater(inputs: MeshInputs): number[] {
    if (!this.inputs) return this.build(inputs).water;
    this.inputs.edge = inputs.edge;
    this.darkCache = null;
    const all = Array.from({ length: this.chunksX * this.chunksY }, (_, k) => k);
    this.makeWater(all, inputs);
    return all;
  }

  /** Makes again the chunks that the corners changed since the last build or update, and the inputs, touch. `hint`: the
   *  box of corners (inclusive; x0 > x1 for none) the caller says are the only ones changed, so that the others aren't
   *  looked at (a brush stamp); without it every corner is compared with its snapshot. */
  update(inputs: MeshInputs, hint?: CornerBox | null): MeshChanges {
    const was = this.inputs;
    if (!was || was.hidden !== inputs.hidden || was.halo !== inputs.halo || was.showBlight !== inputs.showBlight) return this.build(inputs);
    const t = this.terrain, W = t.width, tw = W - 1, th = t.height - 1;
    const groundDirty = new Uint8Array(this.chunksX * this.chunksY), waterDirty = new Uint8Array(groundDirty.length);
    /** Marks the chunks holding tiles x0..x1, y0..y1 (inclusive, clamped). */
    const mark = (into: Uint8Array, x0: number, y0: number, x1: number, y1: number) => {
      x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(tw - 1, x1); y1 = Math.min(th - 1, y1);
      if (x0 > x1 || y0 > y1) return;
      for (let cy = Math.floor(y0 / this.chunk); cy <= Math.floor(y1 / this.chunk); cy++) {
        for (let cx = Math.floor(x0 / this.chunk); cx <= Math.floor(x1 / this.chunk); cx++) into[cy * this.chunksX + cx] = 1;
      }
    };
    let box: [number, number, number, number] | null = null;
    const H = t.height;
    const sx0 = hint ? Math.max(0, hint[0]) : 0, sy0 = hint ? Math.max(0, hint[1]) : 0;
    const sx1 = hint ? Math.min(W - 1, hint[2]) : W - 1, sy1 = hint ? Math.min(H - 1, hint[3]) : H - 1;
    for (let sy = sy0; sy <= sy1; sy++) for (let sx = sx0; sx <= sx1; sx++) {
      const i = sy * W + sx;
      if (!this.snapCorner(i)) continue;
      const x = sx, y = sy;
      // The tiles whose vertices read this corner: those with a corner within REACH of it.
      mark(groundDirty, x - REACH - 1, y - REACH - 1, x + REACH, y + REACH);
      mark(waterDirty, x - REACH - 1, y - REACH - 1, x + REACH, y + REACH);
      if (!box) box = [x, y, x, y];
      else { box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y); }
    }
    // A ramp's lift moves the corners next to a changed one too.
    if (box) box = [Math.max(0, box[0] - 1), Math.max(0, box[1] - 1), Math.min(W - 1, box[2] + 1), Math.min(t.height - 1, box[3] + 1)];
    if (was.skip !== inputs.skip) {
      for (const i of was.skip) if (!inputs.skip.has(i)) mark(groundDirty, i % tw, Math.floor(i / tw), i % tw, Math.floor(i / tw));
      for (const i of inputs.skip) if (!was.skip.has(i)) mark(groundDirty, i % tw, Math.floor(i / tw), i % tw, Math.floor(i / tw));
    }
    if (was.overrides !== inputs.overrides) {
      const around = (i: number) => { const x = i % W, y = Math.floor(i / W); mark(groundDirty, x - 1, y - 1, x, y); };
      for (const [i, v] of was.overrides) if (inputs.overrides.get(i) !== v) around(i);
      for (const [i, v] of inputs.overrides) if (was.overrides.get(i) !== v) around(i);
    }
    this.inputs = { ...inputs };
    const ground: number[] = [], water: number[] = [];
    for (let k = 0; k < groundDirty.length; k++) {
      if (groundDirty[k]) { this.ground[k] = this.buildGround(k, inputs); ground.push(k); }
      if (waterDirty[k]) water.push(k);
    }
    if (this.edgeMoved) this.darkCache = null;
    this.edgeMoved = false;
    this.makeWater(water, inputs);
    return { ground, water, corners: box };
  }

  /** Makes the water of chunks `ks` again, and the wet levels round them. */
  private makeWater(ks: readonly number[], inputs: MeshInputs) {
    if (!ks.length) return;
    const dark = this.dark(inputs);
    for (const k of ks) this.water[k] = this.buildWater(k, inputs, dark);
    // The tiles whose level reads a surface made again (WET_REACH round them), worked out from a window twice that
    // far round, which holds every surface they read.
    const t = this.terrain, tw = t.width - 1, th = t.height - 1, s = this.surfaces;
    let [x0, y0, x1, y1] = this.tilesOf(ks[0]);
    for (const k of ks) {
      const r = this.tilesOf(k);
      x0 = Math.min(x0, r[0]); y0 = Math.min(y0, r[1]); x1 = Math.max(x1, r[2]); y1 = Math.max(y1, r[3]);
    }
    const wx0 = Math.max(0, x0 - 2 * WET_REACH), wy0 = Math.max(0, y0 - 2 * WET_REACH);
    const wx1 = Math.min(tw, x1 + 2 * WET_REACH), wy1 = Math.min(th, y1 + 2 * WET_REACH), ww = wx1 - wx0;
    const part = wetLevels(ww, wy1 - wy0, (x, y) => {
      const v = s[(y + wy0) * tw + x + wx0];
      return Number.isNaN(v) ? null : v;
    });
    const ix0 = Math.max(0, x0 - WET_REACH), iy0 = Math.max(0, y0 - WET_REACH), ix1 = Math.min(tw, x1 + WET_REACH), iy1 = Math.min(th, y1 + WET_REACH);
    for (let y = iy0; y < iy1; y++) this.wet.set(part.subarray((y - wy0) * ww + ix0 - wx0, (y - wy0) * ww + ix1 - wx0), y * tw + ix0);
  }

  /** The tile range (x0, y0 inclusive; x1, y1 exclusive) of chunk k. */
  tilesOf(k: number): [number, number, number, number] {
    const t = this.terrain, cx = k % this.chunksX, cy = (k - cx) / this.chunksX;
    const x0 = cx * this.chunk, y0 = cy * this.chunk;
    return [x0, y0, Math.min(t.width - 1, x0 + this.chunk), Math.min(t.height - 1, y0 + this.chunk)];
  }

  /** Takes corner i's fields into the snapshot: true if one differed. */
  private snapCorner(i: number): boolean {
    const c = this.terrain.corners[i], s = this.snap, o = i * SNAP;
    const flags = (c.ramp ? 1 : 0) | (c.blight ? 2 : 0) | (c.hasWater ? 4 : 0) | (c.boundary ? 8 : 0);
    if (((s[o + 2] ^ c.rawWater) & MAP_EDGE) !== 0) this.edgeMoved = true;
    if (s[o] === c.height && s[o + 1] === c.water && s[o + 2] === c.rawWater && s[o + 3] === c.texture && s[o + 4] === c.variation && s[o + 5] === c.layer && s[o + 6] === flags) return false;
    s[o] = c.height; s[o + 1] = c.water; s[o + 2] = c.rawWater; s[o + 3] = c.texture; s[o + 4] = c.variation; s[o + 5] = c.layer; s[o + 6] = flags;
    return true;
  }

  /** The dark water corners, kept until the playable map's edge can have moved (a corner's MAP_EDGE bit changed, the
   *  inputs' edge was replaced): a stamp made the two whole-map arrays again for every changed chunk. */
  private darkCache: Uint8Array | null = null;
  private edgeMoved = false;
  private dark(inputs: MeshInputs): Uint8Array {
    return this.darkCache ??= darkWaterCorners(this.terrain, inputs.edge());
  }

  private buildGround(k: number, inputs: MeshInputs): GroundChunk {
    const t = this.terrain, W = t.width, tw = W - 1, cs = t.corners;
    const [x0, y0, x1, y1] = this.tilesOf(k);
    // Per corner of the chunk: height with the ramp lift, and the normal.
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1, corner = new Float32Array(cw * ch * 4);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const o = ((y - y0) * cw + x - x0) * 4, n = cornerNormal(t, x, y);
      corner[o] = cs[y * W + x].height + rampLift(t, x, y);
      corner[o + 1] = n[0]; corner[o + 2] = n[1]; corner[o + 3] = n[2];
    }
    const { skip, overrides, hidden, halo, showBlight } = inputs;
    const perTexture = new Map<number, number[]>();
    const tex = (i: number) => (cs[i].blight && showBlight ? BLIGHT_TEXTURE : overrides.get(i) ?? cs[i].texture);
    const used: number[] = [];
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const ti = y * tw + x;
        if (skip.has(ti) || hidden?.[ti]) continue;
        const iBl = y * W + x, iBr = iBl + 1, iTl = iBl + W, iTr = iTl + 1;
        const tBl = tex(iBl), tBr = tex(iBr), tTl = tex(iTl), tTr = tex(iTr);
        used.length = 0;
        for (const id of [tBl, tBr, tTl, tTr]) if (!used.includes(id)) used.push(id);
        used.sort((a, b) => a - b);
        // Tiles at the camera boundary are shown darkened, like the editor does.
        // The halo of a partial load (read-only) is dimmed too.
        const shade = (cs[iBl].boundary || cs[iBr].boundary || cs[iTl].boundary || cs[iTr].boundary ? 0.35 : 1) * (halo?.[ti] ? 0.4 : 1);
        for (let u = 0; u < used.length; u++) {
          const id = used[u];
          // Blight covers everything, so it gets its own slot drawn last.
          const cell = u === 0
            ? -1 - cs[iBl].variation
            : (tTl === id ? 8 : 0) | (tTr === id ? 4 : 0) | (tBl === id ? 2 : 0) | (tBr === id ? 1 : 0);
          let quad = perTexture.get(id);
          if (!quad) perTexture.set(id, quad = []);
          const push = (cx: number, cy: number, uu: number, vv: number) => {
            const o = ((cy - y0) * cw + cx - x0) * 4;
            quad!.push(t.offsetX + cx * 128, t.offsetY + cy * 128, corner[o], corner[o + 1], corner[o + 2], corner[o + 3], uu, vv, cell, shade);
          };
          // Image rows run top-down: the tile's north edge is v = 0.
          push(x, y, 0, 1); push(x + 1, y, 1, 1); push(x + 1, y + 1, 1, 0); push(x, y + 1, 0, 0);
        }
      }
    }
    const textures = [...perTexture.keys()].sort((a, b) => a - b);
    const data = new Float32Array(textures.reduce((s, id) => s + perTexture.get(id)!.length, 0));
    const ranges: GroundChunk["ranges"] = [];
    let at = 0;
    for (const texture of textures) {
      const q = perTexture.get(texture)!;
      data.set(q, at * 4 * GROUND_FLOATS);
      ranges.push({ texture, first: at, quads: q.length / (4 * GROUND_FLOATS) });
      at += q.length / (4 * GROUND_FLOATS);
    }
    return { data, ranges };
  }

  private buildWater(k: number, inputs: MeshInputs, dark: Uint8Array): Float32Array {
    const t = this.terrain, W = t.width, tw = W - 1, cs = t.corners, out: number[] = [];
    const [x0, y0, x1, y1] = this.tilesOf(k);
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const ti = y * tw + x;
        this.surfaces[ti] = NaN;
        if (inputs.hidden?.[ti]) continue;
        const four = [cs[y * W + x], cs[y * W + x + 1], cs[(y + 1) * W + x + 1], cs[(y + 1) * W + x]];
        const tile = waterTile(four);
        if (!tile) continue;
        this.surfaces[ti] = Math.max(...tile.z);
        const v = four.map((_, i) => {
          const dx = i === 1 || i === 2 ? 1 : 0, dy = i >= 2 ? 1 : 0;
          return [t.offsetX + (x + dx) * 128, t.offsetY + (y + dy) * 128, tile.z[i], dx, 1 - dy, tile.depth[i] / 128, dark[(y + dy) * W + x + dx]];
        });
        // Split from the south-east to the north-west corner, as the World Editor's water is (a lone dry corner at the
        // north-east cuts a chamfer there, one at the north-west only fades its own half).
        out.push(...v[0], ...v[1], ...v[3], ...v[1], ...v[2], ...v[3]);
      }
    }
    return new Float32Array(out);
  }
}
