// Billboarded nodes (MDX node flag 0x8, "Billboarded"): the geometry on such a node turns to face the screen, whatever
// way the model and its parent nodes stand. The node's X axis points out of the screen at the viewer, its Y axis to the
// right and its Z axis up, so a plane drawn in the node's YZ plane (the classic torches' and braziers' glow cards) is
// seen face on; the node's place (its pivot, as its pose and the instance put it) and its scale stay. The World Editor's
// SD torch (LOth) draws its yellow glow so: a card round the torch head seen whole from every side and from above.
//
// The model shader does this per vertex (BILLBOARD_GLSL); the same arithmetic is here in TypeScript for the tests.

import type { Model } from "./mdx";
import type { Mat4, Vec3 } from "./renderer";

/** MDX node flag: the node faces the screen. (The locked kinds, 0x10 to 0x40, turn about one axis only: not drawn so.) */
export const BILLBOARDED = 0x8;
/** Most billboarded nodes the shader turns per model (uBillboard); more are drawn as they stand. */
export const MAX_BILLBOARDS = 8;

/** The billboarded nodes of a model as the shader takes them: per node its pivot (x, y, z) and object id. */
export function billboardNodes(model: Pick<Model, "nodes" | "pivots">): Float32Array {
  const out: number[] = [];
  for (const n of model.nodes) {
    if (!n || !(n.flags & BILLBOARDED) || out.length >= MAX_BILLBOARDS * 4) continue;
    const id = n.objectId;
    out.push(model.pivots[id * 3] ?? 0, model.pivots[id * 3 + 1] ?? 0, model.pivots[id * 3 + 2] ?? 0, id);
  }
  return new Float32Array(out);
}

/** The world directions of a billboarded node's X (toward the viewer), Y (screen right) and Z (screen up) axes for a
 *  view-projection matrix (column-major): a perspective one's last row is minus the view's backward axis, an
 *  orthographic one's third row is. */
export function billboardAxes(viewProj: Mat4): [Vec3, Vec3, Vec3] {
  const row = (r: number): Vec3 => [viewProj[r], viewProj[4 + r], viewProj[8 + r]];
  let back = row(3).map((v) => -v) as Vec3;
  if (dot(back, back) < 1e-12) back = row(2).map((v) => -v) as Vec3;
  back = norm(back);
  const r = row(0), d = dot(r, back);
  const right = norm([r[0] - d * back[0], r[1] - d * back[1], r[2] - d * back[2]]);
  return [back, right, cross(back, right)];
}

/** Where a vertex `v` of a billboarded node lands in the world: `toWorld` is the instance's matrix times the node's
 *  posed matrix, `pivot` the node's pivot. The pivot goes where `toWorld` puts it; the offset from it is scaled by the
 *  length of `toWorld`'s axes and laid along `axes` (billboardAxes). */
export function billboardPoint(toWorld: Mat4, pivot: Vec3, v: Vec3, axes: [Vec3, Vec3, Vec3]): Vec3 {
  const c = transform(toWorld, pivot);
  const s = [0, 1, 2].map((k) => Math.hypot(toWorld[k * 4], toWorld[k * 4 + 1], toWorld[k * 4 + 2]));
  const o = [(v[0] - pivot[0]) * s[0], (v[1] - pivot[1]) * s[1], (v[2] - pivot[2]) * s[2]];
  return [0, 1, 2].map((i) => c[i] + axes[0][i] * o[0] + axes[1][i] * o[1] + axes[2][i] * o[2]) as Vec3;
}

/** The model shader's part (needs uViewProj): billboardOf(id) is the node's entry in uBillboard or -1;
 *  billboardAxes() as above; billboardPlace(toWorld, pivot, p) as billboardPoint. */
export const BILLBOARD_GLSL = `
uniform vec4 uBillboard[${MAX_BILLBOARDS}];
uniform int uBillboards;
int billboardOf(float id) {
  for (int k = 0; k < ${MAX_BILLBOARDS}; k++) {
    if (k >= uBillboards) break;
    if (abs(uBillboard[k].w - id) < 0.5) return k;
  }
  return -1;
}
mat3 billboardAxes() {
  vec3 back = -vec3(uViewProj[0][3], uViewProj[1][3], uViewProj[2][3]);
  if (dot(back, back) < 1e-12) back = -vec3(uViewProj[0][2], uViewProj[1][2], uViewProj[2][2]);
  back = normalize(back);
  vec3 r = vec3(uViewProj[0][0], uViewProj[1][0], uViewProj[2][0]);
  vec3 right = normalize(r - dot(r, back) * back);
  return mat3(back, right, cross(back, right));
}
vec3 billboardPlace(mat4 toWorld, vec3 pivot, vec3 p) {
  vec3 s = vec3(length(toWorld[0].xyz), length(toWorld[1].xyz), length(toWorld[2].xyz));
  return (toWorld * vec4(pivot, 1.0)).xyz + billboardAxes() * ((p - pivot) * s);
}`;

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): Vec3 => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const transform = (m: Mat4, p: Vec3): Vec3 => [0, 1, 2].map((i) => m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + m[12 + i]) as Vec3;
