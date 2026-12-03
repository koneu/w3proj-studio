import assert from "node:assert/strict";
import { test } from "node:test";
import { mat4, type Vec3 } from "./renderer";
import { eyeDistance, mirroredHeight, mirrorViewProj, ViewDepth, waterSeenDepth } from "./viewdepth";

/** A point through a column-major 4×4: clip coordinates. */
const clip = (m: ArrayLike<number>, p: number[]) => [0, 1, 2, 3].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);

test("the mirror view shows a point above the water where its mirror image lies, and cuts away what stood under it", () => {
  // The editor's look 1408,256,1000,330 in Studio's terms, roughly: 1000 away, 34 degrees down, a lake surface at 40.
  const eye: Vec3 = [1408, 256 - 1000 * Math.cos(0.6), 1000 * Math.sin(0.6)], near = 30, far = 10000, level = 40, k = near / 60;
  const viewProj = mat4.mul(mat4.perspective(Math.PI / 4, 1184 / 844, near, far), mat4.lookAt(eye, [1408, 256, 0], [0, 0, 1]));
  const m = mirrorViewProj(viewProj, level, k);
  for (const [x, y, h] of [[1408, 256, 10], [1450, 300, 55], [1300, 200, 1]]) {
    const seen = clip(m, [x, y, level + h]), image = clip(viewProj, [x, y, level - h]);
    // On the picture where the mirror image (as deep under the surface as the point stood above it) is.
    assert.ok(Math.abs(seen[0] / seen[3] - image[0] / image[3]) < 1e-5 && Math.abs(seen[1] / seen[3] - image[1] / image[3]) < 1e-5, `${x},${y},${h}`);
    assert.ok(Math.abs(seen[3] - image[3]) < 1e-3, "at the image's distance");
    // Kept: between the near and far planes.
    assert.ok(seen[2] >= -seen[3] && seen[2] <= seen[3], `${h} above the surface is kept: z ${seen[2]}, w ${seen[3]}`);
  }
  // A trunk's part under the water would mirror to above the surface: cut away by the near plane.
  const under = clip(m, [1408, 256, level - 20]);
  assert.ok(under[2] < -under[3], `20 under the surface is cut: z ${under[2]}, w ${under[3]}`);
  // Control: the same point is in the plain view.
  const plain = clip(viewProj, [1408, 256, level - 20]);
  assert.ok(plain[2] >= -plain[3], "control: the plain view keeps it");
  // On the surface itself: the near plane.
  const on = clip(m, [1408, 256, level]);
  assert.ok(Math.abs(on[2] + on[3]) < 1e-3);
});

test("the water tells from a mirror's depth how high above the surface the mirrored point stood", () => {
  const eye: Vec3 = [1408, 256 - 1000 * Math.cos(0.6), 1000 * Math.sin(0.6)], near = 30, far = 10000, level = 40, k = near / 60;
  const viewProj = mat4.mul(mat4.perspective(Math.PI / 4, 1184 / 844, near, far), mat4.lookAt(eye, [1408, 256, 0], [0, 0, 1]));
  const m = mirrorViewProj(viewProj, level, k);
  const forward = (() => { const f = [1408 - eye[0], 256 - eye[1], -eye[2]], l = Math.hypot(...f); return f.map((v) => v / l); })();
  for (const [x, y, h] of [[1408, 256, 5], [1450, 300, 30], [1380, 240, 59]]) {
    const c = clip(m, [x, y, level + h]), d = (c[2] / c[3] + 1) / 2;
    // The surface's point on the same pixel: where the ray from the eye to the mirror image crosses the surface.
    const img = [x, y, level - h], ray = img.map((v, i) => v - eye[i]), len = Math.hypot(...ray), view = ray.map((v) => v / len);
    const along = (eye[2] - level) / -view[2];
    const got = mirroredHeight(d, k, along, -view[2], view[0] * forward[0] + view[1] * forward[1] + view[2] * forward[2]);
    assert.ok(Math.abs(got - h) < 0.05, `${h} above the surface read back as ${got}`);
  }
  assert.equal(mirroredHeight(1, k, 500, 0.1, 1), Infinity, "a depth that can't be on the ray");
});

test("a depth picture's value gives back the eye distance it was drawn at, for the terrain view's projection", () => {
  // The terrain view's near and far planes at a camera distance of 1500 (renderer.ts drawFrame).
  const near = Math.max(10, 1500 / 50), far = 1500 * 10;
  const p = mat4.perspective(Math.PI / 4, 1184 / 844, near, far);
  for (const z of [near, 200, 1369, 4000, far]) {
    // A point z in front of the eye (eye space looks along -z): its depth as the GPU writes it (0–1).
    const clipZ = p[10] * -z + p[14], clipW = p[11] * -z + p[15];
    const d = (clipZ / clipW + 1) / 2;
    assert.ok(Math.abs(eyeDistance(d, near, far) - z) < z * 1e-5, `${z}: ${eyeDistance(d, near, far)}`);
  }
});

test("the water a pixel shows is the bed's, or less where a model under the surface is nearer", () => {
  // A swimming naga's tail 20 under the surface of water 440 deep: 20 of water in front of it.
  assert.equal(waterSeenDepth(440, 0, -20), 20);
  // Nothing behind the surface but the bed: the bed's depth, as before.
  assert.equal(waterSeenDepth(38, 120, null), 38);
  // A model's point deeper than the bed under the surface (seen at a slant, past a slope): never more than the bed's.
  assert.equal(waterSeenDepth(38, 120, 0), 38);
  // A point at or above the surface: no water in front of it.
  assert.equal(waterSeenDepth(100, 50, 60), 0);
});

/** A WebGL context that records the calls that make and free the depth picture's texture and framebuffer. */
function recordingGl(opts: { complete?: () => boolean; lost?: () => boolean } = {}) {
  const made: string[] = [], freed: string[] = [], sizes: number[][] = [];
  const listeners = new Map<string, () => void>();
  let n = 0;
  const gl = new Proxy({
    canvas: { addEventListener: (k: string, f: () => void) => listeners.set(k, f), removeEventListener: (k: string) => listeners.delete(k) },
    isContextLost: () => opts.lost?.() ?? false,
    createTexture: () => { const t = `tex${n++}`; made.push(t); return t; },
    createFramebuffer: () => { const f = `fbo${n++}`; made.push(f); return f; },
    deleteTexture: (t: string) => freed.push(t),
    deleteFramebuffer: (f: string) => freed.push(f),
    texStorage2D: (_t: number, _l: number, _f: number, w: number, h: number) => sizes.push([w, h]),
    checkFramebufferStatus: () => (opts.complete?.() ?? true ? 36053 : 0),
    FRAMEBUFFER_COMPLETE: 36053,
  } as Record<string, unknown>, {
    get: (t, k) => (k in t ? t[k as string] : typeof k === "string" && /^[A-Z_0-9]+$/.test(k) ? 1 : () => undefined),
  }) as unknown as WebGL2RenderingContext;
  return { gl, made, freed, sizes, lose: () => listeners.get("webglcontextlost")?.(), listeners };
}

test("the depth picture is made at the view's size, made again when it changes, and freed on dispose", () => {
  const r = recordingGl();
  const depth = new ViewDepth(r.gl);
  assert.equal(depth.begin(1184, 844), true);
  const first = depth.end();
  assert.ok(first);
  assert.equal(depth.begin(1184, 844), true, "the same size again: kept");
  assert.equal(depth.end(), first);
  assert.deepEqual(r.sizes, [[1184, 844]]);
  assert.equal(depth.begin(800, 600.4), true);
  assert.notEqual(depth.end(), first, "another size: a new texture");
  assert.deepEqual(r.sizes, [[1184, 844], [800, 600]]);
  assert.equal(r.freed.length, 2, "the old texture and framebuffer were freed");
  depth.dispose();
  assert.deepEqual([...r.freed].sort(), [...r.made].sort(), "everything made is freed");
  assert.equal(r.listeners.size, 0, "the context-loss listener is gone");
});

test("with colour, the mirror's colour texture goes with the depth: made with it, again at another size, freed on dispose", () => {
  const r = recordingGl();
  const plain = new ViewDepth(r.gl);
  plain.begin(10, 10);
  assert.equal(plain.colorTexture, null, "control: no colour without asking");
  plain.dispose();
  const mirror = new ViewDepth(r.gl, true);
  assert.equal(mirror.begin(1184, 844), true);
  const first = mirror.colorTexture;
  assert.ok(first && first !== mirror.end());
  assert.equal(mirror.begin(800, 600), true);
  assert.notEqual(mirror.colorTexture, first, "another size: a new colour texture");
  assert.ok(r.freed.includes(first as unknown as string), "the old one freed");
  mirror.dispose();
  assert.deepEqual([...r.freed].sort(), [...r.made].sort(), "everything made is freed");
  assert.equal(mirror.colorTexture, null);
});

test("a lost context makes the picture again once it's back; a GPU that refuses the framebuffer turns it off", () => {
  let lost = false;
  const r = recordingGl({ lost: () => lost });
  const depth = new ViewDepth(r.gl);
  assert.equal(depth.begin(100, 100), true);
  depth.end();
  lost = true;
  r.lose();
  assert.equal(depth.begin(100, 100), false, "nothing to draw into meanwhile");
  lost = false;
  assert.equal(depth.begin(100, 100), true, "made again");
  assert.equal(r.sizes.length, 2);

  let complete = false;
  const refused = recordingGl({ complete: () => complete });
  const off = new ViewDepth(refused.gl);
  assert.equal(off.begin(100, 100), false);
  assert.deepEqual([...refused.freed].sort(), [...refused.made].sort(), "the incomplete framebuffer is freed");
  complete = true;
  assert.equal(off.begin(100, 100), false, "not tried again every frame");
  assert.equal(refused.made.length, 2);
});
