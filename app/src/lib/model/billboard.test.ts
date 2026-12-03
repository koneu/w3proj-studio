import assert from "node:assert/strict";
import { test } from "node:test";
import { BILLBOARD_GLSL, billboardAxes, billboardNodes, billboardPoint, MAX_BILLBOARDS } from "./billboard";
import { mat4, ModelGpu, type Mat4, type Vec3 } from "./renderer";

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(...a);

/** The SD torch's glow card (TorchHuman.mdx geoset 1): a square in the node's YZ plane round its pivot. */
const PIVOT: Vec3 = [0, -0.369, 107.749];
const CARD: Vec3[] = [[0, -22.87, 130.25], [0, -22.87, 85.25], [0, 22.13, 130.25], [0, 22.13, 85.25]];

/** An instance standing at (x, y) turned `yaw` radians and scaled `s`. */
function placed(x: number, y: number, yaw: number, s: number): Mat4 {
  const m = mat4.identity();
  m[0] = Math.cos(yaw) * s; m[1] = Math.sin(yaw) * s; m[4] = -Math.sin(yaw) * s; m[5] = Math.cos(yaw) * s; m[10] = s;
  m[12] = x; m[13] = y;
  return m;
}

function viewProj(eye: Vec3, target: Vec3): Mat4 {
  return mat4.mul(mat4.perspective(0.8, 1.4, 10, 10000), mat4.lookAt(eye, target, [0, 0, 1]));
}

test("billboard: a card on a billboarded node faces the camera from any side and any instance turn, keeping its size", () => {
  const target: Vec3 = [-1024, -512, 100];
  for (const eye of [[-1024, -1400, 1000], [0, -512, 600], [-1024, 400, 300], [-1024, -500, 1500]] as Vec3[]) {
    const axes = billboardAxes(viewProj(eye, target));
    const back = sub(eye, target), b = back.map((v) => v / len(back)) as Vec3;
    for (const yaw of [0, Math.PI / 2, (3 * Math.PI) / 2, 1]) {
      for (const s of [1, 2]) {
        const toWorld = placed(-1024, -512, yaw, s);
        const p = CARD.map((v) => billboardPoint(toWorld, PIVOT, v, axes));
        const normal = cross(sub(p[1], p[0]), sub(p[2], p[0]));
        assert.ok(Math.abs(dot(normal, b)) / len(normal) > 0.999, `faces the eye ${eye} at turn ${yaw}`);
        assert.ok(Math.abs(len(sub(p[1], p[0])) - 45 * s) < 1e-3, "its height, times the instance's scale");
        assert.ok(Math.abs(len(sub(p[2], p[0])) - 45 * s) < 1e-3, "its width, times the instance's scale");
        // The card's top stays up on the screen, its +Y side to the right.
        assert.ok(dot(sub(p[0], p[1]), axes[2]) > 0 && dot(sub(p[2], p[0]), axes[1]) > 0);
      }
    }
  }
});

test("billboard: the pivot stays where the pose and the instance put it", () => {
  const axes = billboardAxes(viewProj([0, -1000, 800], [0, 0, 0]));
  const node = mat4.node(PIVOT, [5, 0, 10], [0, 0, 0, 1], [0.5, 0.5, 0.5]);
  const toWorld = mat4.mul(placed(300, 200, 2, 2), node);
  const got = billboardPoint(toWorld, PIVOT, PIVOT, axes);
  const want: Vec3 = [0, 1, 2].map((i) => toWorld[i] * PIVOT[0] + toWorld[4 + i] * PIVOT[1] + toWorld[8 + i] * PIVOT[2] + toWorld[12 + i]) as Vec3;
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(got[i] - want[i]) < 1e-3);
  // The node's own scale (0.5) and the instance's (2) both count.
  const top = billboardPoint(toWorld, PIVOT, [PIVOT[0], PIVOT[1], PIVOT[2] + 10], axes);
  assert.ok(Math.abs(len(sub(top, got)) - 10) < 1e-3);
});

test("billboard: an orthographic view (the top view) faces straight up", () => {
  const ortho = mat4.identity();
  ortho[0] = 0.01; ortho[5] = 0.01; ortho[10] = -0.001;
  const [back, right, up] = billboardAxes(ortho);
  const r = (v: Vec3) => v.map((x) => Math.round(x) + 0);
  assert.deepEqual(r(back), [0, 0, 1]);
  assert.deepEqual(r(right), [1, 0, 0]);
  assert.deepEqual(r(up), [0, 1, 0]);
});

test("billboard: only flag 0x8 nodes, with their pivot and id, at most MAX_BILLBOARDS", () => {
  const node = (objectId: number, flags: number) => ({ name: `n${objectId}`, objectId, parentId: -1, flags, kind: "bone" });
  const got = billboardNodes({ nodes: [node(0, 256), node(1, 264), node(2, 512)], pivots: new Float32Array([0, 0, 0, ...PIVOT, 0, 0, 91]) });
  assert.deepEqual(Array.from(got), [0, Math.fround(-0.369), Math.fround(107.749), 1]);
  const many = Array.from({ length: 12 }, (_, i) => node(i, 8));
  assert.equal(billboardNodes({ nodes: many, pivots: new Float32Array(36) }).length, MAX_BILLBOARDS * 4);
  assert.match(BILLBOARD_GLSL, /vec3 billboardPlace\(mat4 toWorld, vec3 pivot, vec3 p\)/);
  assert.match(BILLBOARD_GLSL, /mat3 billboardAxes\(\)/);
});

test("billboard: the model shader is told the billboarded nodes of the model it draws (the SD torch's glow card)", () => {
  const calls: [string, unknown][] = [];
  const base: Record<string, unknown> = {
    getExtension: () => null, getError: () => 0, getAttribLocation: () => 0, NO_ERROR: 0,
    getUniformLocation: (_p: unknown, name: string) => name,
    uniform1i: (loc: string, v: number) => { calls.push([loc, v]); },
    uniform4fv: (loc: string, v: Float32Array) => { calls.push([loc, Array.from(v)]); },
  };
  const gl = new Proxy(base, {
    get: (t, k) => (k in t ? t[k as string] : typeof k === "string" && /^[A-Z_0-9]+$/.test(k) ? 1 : () => ({})),
  }) as unknown as WebGL2RenderingContext;
  const layer = { filterMode: 3, shadingFlags: 33, textureIds: [0], textureAnimId: -1, coordId: 0, alpha: 0.5 };
  const model = {
    nodes: [{ name: "TorchPole", objectId: 0, parentId: -1, flags: 256, kind: "bone" }, { name: "Plane01", objectId: 1, parentId: -1, flags: 264, kind: "bone" }],
    pivots: new Float32Array([0, 0, 0, ...PIVOT]),
    textures: [{ replaceableId: 0, path: "Textures\\Yellow_Glow3.blp", flags: 0 }], materials: [{ priorityPlane: 0, flags: 0, layers: [layer] }],
    geosets: [{ positions: new Float32Array(CARD.flat()), normals: new Float32Array(12), uvs: new Float32Array(8), faces: new Uint16Array([0, 1, 2, 2, 1, 3]), vertexGroups: new Uint8Array(4), groups: [[1]], materialId: 0, lod: 0 }],
    geosetAnims: [], globalSequences: [], textureAnims: [], sequences: [], particleEmitters2: [], ribbons: [],
  } as unknown as ConstructorParameters<typeof ModelGpu>[1];
  const gpu = new ModelGpu(gl, model);
  gpu.pose({ frame: 0, seqStart: 0, seqEnd: 0, time: 0 });
  calls.length = 0;
  gpu.drawInstances(new Float32Array(16), { buffer: {} as WebGLBuffer, runs: [{ team: 0, first: 0, count: 1 }] }, {});
  assert.deepEqual(calls.filter(([n]) => n === "uBillboards").map(([, v]) => v), [1]);
  assert.deepEqual(calls.filter(([n]) => n === "uBillboard").map(([, v]) => v), [[0, Math.fround(-0.369), Math.fround(107.749), 1]]);
});
