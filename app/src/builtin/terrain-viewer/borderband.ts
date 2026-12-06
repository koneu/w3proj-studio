// The tiles HD's border shade can reach, as a mesh of their own, so that drawing it costs by the border and not by the
// map: on a 480×480 map the whole-map mesh was 460k triangles and a full-screen copy of the picture each frame.

/** How many tiles round a past-the-edge tile the shade can reach: its texels look one cell (a quarter tile) either side,
 *  the filter one more, the reach and stretch a few units; two tiles holds all of it with room. */
export const BORDER_BAND_MARGIN = 2;
/** Tiles along a chunk of the band: the unit the frustum test and the scissor work in. */
const BAND_CHUNK = 16;

/** A chunk of the band: its world box (x0, y0 to x1, y1) and its run of indices. */
export interface BorderChunk { x0: number; y0: number; x1: number; y1: number; first: number; count: number }

/** The overlay mesh's indices (the quads of overlayShared's, 6 per tile, kept to the tiles within `margin` tiles of a
 *  marked one, `marks` per tile as mapEdgeTiles' and sorted by chunk) and the chunks they make. */
export function borderBandOf(t: { width: number; height: number; offsetX: number; offsetY: number }, marks: ArrayLike<number>, margin: number): { indices: Uint32Array; chunks: BorderChunk[] } {
  const tw = Math.max(0, t.width - 1), th = Math.max(0, t.height - 1);
  // Grown along x, then along y: a tile is in when a marked one lies within `margin` of it in both directions.
  const along = new Uint8Array(tw * th), band = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    if (!marks[y * tw + x]) continue;
    for (let k = Math.max(0, x - margin); k <= Math.min(tw - 1, x + margin); k++) along[y * tw + k] = 1;
  }
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    if (!along[y * tw + x]) continue;
    for (let k = Math.max(0, y - margin); k <= Math.min(th - 1, y + margin); k++) band[k * tw + x] = 1;
  }
  let n = 0;
  for (let i = 0; i < band.length; i++) n += band[i];
  const indices = new Uint32Array(n * 6), chunks: BorderChunk[] = [];
  let at = 0;
  for (let cy = 0; cy * BAND_CHUNK < th; cy++) for (let cx = 0; cx * BAND_CHUNK < tw; cx++) {
    const x0 = cx * BAND_CHUNK, y0 = cy * BAND_CHUNK, x1 = Math.min(tw, x0 + BAND_CHUNK), y1 = Math.min(th, y0 + BAND_CHUNK), first = at;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      if (!band[y * tw + x]) continue;
      const a = y * t.width + x, b = a + 1, c = a + t.width, d = c + 1;
      indices[at++] = a; indices[at++] = b; indices[at++] = d; indices[at++] = a; indices[at++] = d; indices[at++] = c;
    }
    if (at > first) chunks.push({ x0: t.offsetX + x0 * 128, y0: t.offsetY + y0 * 128, x1: t.offsetX + x1 * 128, y1: t.offsetY + y1 * 128, first, count: at - first });
  }
  return { indices, chunks };
}

/** The pixels (x, y, width, height from the bottom left, a little over) the chunks can cover on a canvas of w × h
 *  pixels, seen through `viewProj` between heights zMin and zMax; the whole canvas when one of their corners lies at or
 *  behind the camera. */
export function screenBox(viewProj: ArrayLike<number>, chunks: readonly BorderChunk[], zMin: number, zMax: number, w: number, h: number): [number, number, number, number] {
  const m = viewProj;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of chunks) for (const px of [c.x0, c.x1]) for (const py of [c.y0, c.y1]) for (const pz of [zMin, zMax]) {
    const cw = m[3] * px + m[7] * py + m[11] * pz + m[15];
    if (!(cw > 1e-3)) return [0, 0, w, h];
    const sx = ((m[0] * px + m[4] * py + m[8] * pz + m[12]) / cw * 0.5 + 0.5) * w;
    const sy = ((m[1] * px + m[5] * py + m[9] * pz + m[13]) / cw * 0.5 + 0.5) * h;
    x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
  }
  const bx0 = Math.max(0, Math.floor(x0) - 2), by0 = Math.max(0, Math.floor(y0) - 2);
  const bx1 = Math.min(w, Math.ceil(x1) + 2), by1 = Math.min(h, Math.ceil(y1) + 2);
  return bx1 > bx0 && by1 > by0 ? [bx0, by0, bx1 - bx0, by1 - by0] : [0, 0, 1, 1];
}
