// The Analysis layers of the terrain view: doodad density, blocked pathing and walking distance from the start
// locations, each a coloured picture over the ground (one pixel per pathing cell, as the other ground layers) with a
// legend. The computations here are pure; viewcontrol.ts draws them and analysislayer.ts reads the map's data.

/** The pathing cell's side, in world units. */
export const CELL = 32;
/** The block the density and blocked share are counted in: 4 x 4 pathing cells, one terrain cell (128 units). */
export const BLOCK = 4;

/** Viridis, written out at every tenth (matplotlib's): perceptually even, readable on dark and light ground and
 *  distinguishable with the common colour blindnesses. */
export const VIRIDIS: readonly (readonly [number, number, number])[] = [
  [68, 1, 84], [72, 36, 117], [65, 68, 135], [53, 95, 141], [42, 120, 142], [33, 145, 140],
  [34, 168, 132], [68, 191, 112], [122, 209, 81], [189, 223, 38], [253, 231, 37],
];

/** The ramp's colour at `t` (0 to 1, clamped), between its stops. */
export function rampColour(t: number): [number, number, number] {
  const x = (Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0) * (VIRIDIS.length - 1);
  const i = Math.min(VIRIDIS.length - 2, Math.floor(x)), f = x - i, a = VIRIDIS[i], b = VIRIDIS[i + 1];
  return [Math.round(a[0] + (b[0] - a[0]) * f), Math.round(a[1] + (b[1] - a[1]) * f), Math.round(a[2] + (b[2] - a[2]) * f)];
}

/** A CSS gradient of the ramp, left to right (the legend's bar). */
export const rampGradient = (): string => `linear-gradient(to right, ${VIRIDIS.map((c, i) => `rgb(${c.join(",")}) ${Math.round((i / (VIRIDIS.length - 1)) * 100)}%`).join(", ")})`;

/** Blocks of `block` cells over a grid of `w` x `h` cells. */
export const blocksOf = (w: number, h: number, block = BLOCK) => ({ bw: Math.ceil(w / block), bh: Math.ceil(h / block) });

/** How many of the placed objects stand in each block of `block` cells (the grid starts at offsetX, offsetY and is
 *  `w` x `h` cells); what stands outside the grid, or has no finite place, isn't counted. */
export function densityGrid(objects: readonly { position: readonly number[] }[], offsetX: number, offsetY: number, w: number, h: number, block = BLOCK) {
  const { bw, bh } = blocksOf(w, h, block), counts = new Uint16Array(bw * bh);
  const side = CELL * block;
  let max = 0;
  for (const o of objects) {
    const x = o.position[0], y = o.position[1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const bx = Math.floor((x - offsetX) / side), by = Math.floor((y - offsetY) / side);
    if (bx < 0 || by < 0 || bx >= bw || by >= bh) continue;
    const n = Math.min(65535, counts[by * bw + bx] + 1);
    counts[by * bw + bx] = n;
    if (n > max) max = n;
  }
  return { counts, bw, bh, max };
}

/** The share, 0 to 1, of the cells of each block that have a flag of `mask` in the pathing map (a block at the grid's
 *  edge counts the cells it has). */
export function blockedShare(cells: Uint8Array, w: number, h: number, mask: number, block = BLOCK) {
  const { bw, bh } = blocksOf(w, h, block), share = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      let blocked = 0, n = 0;
      for (let y = by * block; y < Math.min(h, (by + 1) * block); y++) {
        for (let x = bx * block; x < Math.min(w, (bx + 1) * block); x++) { n++; if (cells[y * w + x] & mask) blocked++; }
      }
      share[by * bw + bx] = n ? blocked / n : 0;
    }
  }
  return { share, bw, bh };
}

/** Walking distance, in world units, from the nearest of the `sources` (cell positions) over the cells that aren't
 *  `blocked`, in the eight directions (a diagonal step only between two free cells, as a unit can't cut a corner);
 *  Infinity where none reaches. A source's own cell counts as open. Worked in slices: after `sliceMs` it hands the
 *  turn back with `yieldNow` and checks `cancelled`, then returns null if it is. */
export async function walkDistance(
  blocked: Uint8Array, w: number, h: number, sources: readonly (readonly [number, number])[],
  opts: { sliceMs?: number; yieldNow?: () => Promise<void>; cancelled?: () => boolean; now?: () => number } = {},
): Promise<Float32Array | null> {
  const { sliceMs = 8, yieldNow = () => new Promise<void>((r) => setTimeout(r, 0)), cancelled = () => false, now = () => performance.now() } = opts;
  const dist = new Float32Array(w * h).fill(Infinity);
  // A binary heap of (distance, cell); a cell may be in it more than once, the older entries are skipped.
  let cap = 1024, size = 0, keys = new Float32Array(cap), cellsIn = new Int32Array(cap);
  const push = (key: number, cell: number) => {
    if (size === cap) {
      cap *= 2;
      const k = new Float32Array(cap), c = new Int32Array(cap);
      k.set(keys); c.set(cellsIn);
      keys = k; cellsIn = c;
    }
    let i = size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      keys[i] = keys[p]; cellsIn[i] = cellsIn[p];
      i = p;
    }
    keys[i] = key; cellsIn[i] = cell;
  };
  const pop = () => {
    const top = cellsIn[0], key = keys[--size], cell = cellsIn[size];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= size) break;
      if (c + 1 < size && keys[c + 1] < keys[c]) c++;
      if (keys[c] >= key) break;
      keys[i] = keys[c]; cellsIn[i] = cellsIn[c];
      i = c;
    }
    keys[i] = key; cellsIn[i] = cell;
    return top;
  };
  for (const [sx, sy] of sources) {
    if (!Number.isInteger(sx) || !Number.isInteger(sy) || sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
    dist[sy * w + sx] = 0;
    push(0, sy * w + sx);
  }
  const DIAGONAL = CELL * Math.SQRT2;
  let started = now(), pops = 0;
  while (size > 0) {
    if ((++pops & 2047) === 0 && now() - started > sliceMs) {
      await yieldNow();
      if (cancelled()) return null;
      started = now();
    }
    const at = cellsIn[0], d = keys[0];
    pop();
    if (d > dist[at]) continue;
    const x = at % w, y = (at - x) / w;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || blocked[ny * w + nx]) continue;
        if (dx && dy && (blocked[y * w + nx] || blocked[ny * w + x])) continue;
        const nd = d + (dx && dy ? DIAGONAL : CELL), to = ny * w + nx;
        if (nd < dist[to]) { dist[to] = nd; push(nd, to); }
      }
    }
  }
  return dist;
}

/** Paints `values` (one per block of `block` cells, `vw` per row) as a W x H picture of RGBA bytes on the ramp from
 *  `lo` to `hi`. A value that is `skip`ped or not finite stays clear. */
export function paintGrid(values: ArrayLike<number>, vw: number, block: number, W: number, H: number, lo: number, hi: number, alpha = 0.62, skip: (v: number) => boolean = () => false): { rgba: Uint8Array; painted: number } {
  const rgba = new Uint8Array(W * H * 4), a = Math.round(alpha * 255), span = hi - lo || 1;
  let painted = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = values[Math.floor(y / block) * vw + Math.floor(x / block)];
      if (!Number.isFinite(v) || skip(v)) continue;
      const [r, g, b] = rampColour((v - lo) / span), i = (y * W + x) * 4;
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a;
      painted++;
    }
  }
  return { rgba, painted };
}

/** What the legend shows: the layer's title, the colour scale's ends with their units, or a note instead of a scale. */
export interface Legend { title: string; lo?: string; hi?: string; note?: string }

/** A mark on the map: a gold mine with its gold, a creep camp with its total level. */
export interface Marker { x: number; y: number; text: string; kind: "mine" | "camp"; title: string }
