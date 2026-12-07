// Particle vertices on their way to the GPU: a list of floats that grows and is filled again every frame. Particles are
// made into quads anew each frame, tens of megabytes a second on a large map: as arrays of numbers made for the frame
// that was most of what the page threw away.

import type { Vec3 } from "./vec3";

/** Floats per vertex (position 3, uv 2, colour 4) and per quad (two triangles). */
export const QUAD_STRIDE = 9, QUAD_FLOATS = QUAD_STRIDE * 6;

export class Quads {
  data: Float32Array;
  /** Floats filled so far. */
  length = 0;

  constructor(room = QUAD_FLOATS * 16) { this.data = new Float32Array(room); }

  /** Makes room for `n` more floats and counts them as filled: where the first goes in `data` (asked for after this). */
  add(n: number): number {
    const at = this.length, need = at + n;
    if (need > this.data.length) {
      const old = this.data;
      this.data = new Float32Array(Math.max(need, old.length * 2));
      this.data.set(old.subarray(0, at));
    }
    this.length = need;
    return at;
  }

  append(floats: ArrayLike<number>) {
    const at = this.add(floats.length);
    this.data.set(floats, at);
  }

  /** What is filled, without a copy: valid until the list is filled again. */
  view(): Float32Array { return this.data.subarray(0, this.length); }

  /** One vertex. */
  vertex(x: number, y: number, z: number, u: number, v: number, r: number, g: number, b: number, a: number) {
    const o = this.add(QUAD_STRIDE), d = this.data;
    d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = u; d[o + 4] = v; d[o + 5] = r; d[o + 6] = g; d[o + 7] = b; d[o + 8] = a;
  }

  /** One quad (two triangles) round `c`, of half-size (w, h) along `right` and `up`, its texture from (u0, v1) at the
   *  lower left corner to (u1, v0) at the upper right one. */
  quad(c: Vec3, right: Vec3, up: Vec3, w: number, h: number, u0: number, v0: number, u1: number, v1: number, color: readonly number[]) {
    const o = this.add(QUAD_FLOATS), d = this.data;
    for (let i = 0; i < 6; i++) {
      // Corners (-1,-1), (1,-1), (1,1), (-1,-1), (1,1), (-1,1).
      const sx = i === 1 || i === 2 || i === 4 ? 1 : -1, sy = i === 2 || i === 4 || i === 5 ? 1 : -1, p = o + i * QUAD_STRIDE;
      d[p] = c[0] + right[0] * w * sx + up[0] * h * sy;
      d[p + 1] = c[1] + right[1] * w * sx + up[1] * h * sy;
      d[p + 2] = c[2] + right[2] * w * sx + up[2] * h * sy;
      d[p + 3] = sx > 0 ? u1 : u0;
      d[p + 4] = sy > 0 ? v0 : v1;
      d[p + 5] = color[0]; d[p + 6] = color[1]; d[p + 7] = color[2]; d[p + 8] = color[3];
    }
  }
}
