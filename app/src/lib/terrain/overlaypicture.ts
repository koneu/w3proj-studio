// The pictures the Regions and Pathing tabs lay over the ground (TerrainViewportHandle.setGroundOverlay): one RGBA texel
// per pathing cell, rows from the south. On a 480×480 map that is 1920×1920 texels, so a drag changes the picture in
// place and says which part changed, instead of making and uploading all of it with every mouse move.

/** Texels from (x0, y0) up to, not including, (x1, y1); empty when x1 <= x0 or y1 <= y0. */
export interface TexelRect { x0: number; y0: number; x1: number; y1: number }

export const NO_TEXELS: TexelRect = { x0: 0, y0: 0, x1: 0, y1: 0 };
export const isEmpty = (r: TexelRect) => r.x1 <= r.x0 || r.y1 <= r.y0;

/** The smallest rectangle holding both; an empty one adds nothing. */
export function unite(a: TexelRect, b: TexelRect): TexelRect {
  if (isEmpty(a)) return b;
  if (isEmpty(b)) return a;
  return { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };
}

const LITTLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
/** A texel's four bytes as the one number a Uint32Array over the picture holds. */
export const texel = (r: number, g: number, b: number, a: number) => (LITTLE ? r | (g << 8) | (b << 16) | (a << 24) : (r << 24) | (g << 16) | (b << 8) | a) >>> 0;

/** The rectangle's texels of `rgba` (`width` texels a row), row after row, for uploading just them. */
export function cutTexels(rgba: Uint8Array, width: number, r: TexelRect): Uint8Array {
  const row = (r.x1 - r.x0) * 4, out = new Uint8Array(row * (r.y1 - r.y0));
  for (let y = r.y0; y < r.y1; y++) {
    const from = (y * width + r.x0) * 4;
    out.set(rgba.subarray(from, from + row), (y - r.y0) * row);
  }
  return out;
}

/** A filled box with an edge one texel wide. */
export interface Box extends TexelRect { fill: number; edge: number }

/** Boxes drawn over each other, the later ones on top (replacing what is below, not blended with it). */
export class BoxPicture {
  readonly rgba: Uint8Array;
  private readonly texels: Uint32Array;
  /** The boxes as drawn last, in their order. */
  private drawn = new Map<string, Box>();
  private order: string[] = [];

  constructor(readonly width: number, readonly height: number) {
    this.texels = new Uint32Array(width * height);
    this.rgba = new Uint8Array(this.texels.buffer);
  }

  /** Makes the picture show `boxes` (inside the picture) and returns the part that was drawn again. */
  draw(boxes: readonly Box[]): TexelRect {
    const now = new Map<string, Box>(), order: string[] = [];
    for (const b of boxes) {
      if (isEmpty(b)) continue;
      const key = `${b.x0},${b.y0},${b.x1},${b.y1},${b.fill},${b.edge}`;
      now.set(key, b);
      order.push(key);
    }
    const before = this.order.filter((k) => now.has(k)), after = order.filter((k) => this.drawn.has(k));
    let dirty = NO_TEXELS;
    // The boxes that stay lie over each other as before: only where one came or went does the picture change.
    if (before.length === after.length && before.every((k, i) => k === after[i])) {
      for (const [k, b] of this.drawn) if (!now.has(k)) dirty = unite(dirty, b);
      for (const [k, b] of now) if (!this.drawn.has(k)) dirty = unite(dirty, b);
    } else dirty = { x0: 0, y0: 0, x1: this.width, y1: this.height };
    this.drawn = now;
    this.order = order;
    if (isEmpty(dirty)) return NO_TEXELS;
    this.fill(dirty, dirty, 0);
    for (const k of order) {
      const b = now.get(k)!;
      this.fill(b, dirty, b.edge);
      this.fill({ x0: b.x0 + 1, y0: b.y0 + 1, x1: b.x1 - 1, y1: b.y1 - 1 }, dirty, b.fill);
    }
    return { x0: dirty.x0, y0: dirty.y0, x1: dirty.x1, y1: dirty.y1 };
  }

  private fill(r: TexelRect, within: TexelRect, value: number) {
    const x0 = Math.max(r.x0, within.x0), x1 = Math.min(r.x1, within.x1);
    if (x1 <= x0) return;
    for (let y = Math.max(r.y0, within.y0), end = Math.min(r.y1, within.y1); y < end; y++) this.texels.fill(value, y * this.width + x0, y * this.width + x1);
  }
}
