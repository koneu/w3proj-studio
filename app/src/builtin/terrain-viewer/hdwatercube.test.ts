// The game's water sky cube (`Environment/EnvironmentMap/LordaeronSummer/Water_IBL.dds`) against hdwater.ts's fitted sky
// (HD_SKY). Branch feat-hd-water-cube, 2026-11-29: Studio doesn't draw the cube (docs/testing/terrain-and-water.md "HD
// water's environment cube": with it the water was closer to the editor's looking straight down and at 340, further
// from it through the opening camera turned east and south, where HD_SKY was fitted), but the file's shape and what it
// matches are pinned here, with the DDS reader's slices (lib/image decodeDdsSlice) that read it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { ddsSliceCount, decodeDdsSlice } from "../../lib/image/index";
import { gameFiles } from "../../lib/testhelpers/gamefiles";
import { skipOrFail } from "../../lib/testhelpers/testutil";
import { decode, encode, hdSky } from "./hdwater";

/** One face of a cube: `size` × `size` RGBA texels, rows from the top. */
interface Face { size: number; rgba: Uint8ClampedArray }

/** The colour (linear light) in direction `d` of a cube whose faces are +x, -x, +y, -y, +z, -z, the way Direct3D and OpenGL pick a texel (the nearest). */
function sampleCube(faces: readonly Face[], d: readonly number[]): [number, number, number] {
  const [x, y, z] = d, ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  let face: number, ma: number, sc: number, tc: number;
  if (ax >= ay && ax >= az) { face = x > 0 ? 0 : 1; ma = ax; sc = x > 0 ? -z : z; tc = -y; }
  else if (ay >= az) { face = y > 0 ? 2 : 3; ma = ay; sc = x; tc = y > 0 ? z : -z; }
  else { face = z > 0 ? 4 : 5; ma = az; sc = z > 0 ? x : -x; tc = -y; }
  const f = faces[face];
  const px = (v: number) => Math.min(f.size - 1, Math.max(0, Math.floor(((v / ma + 1) / 2) * f.size)));
  const at = (px(tc) * f.size + px(sc)) * 4;
  return [decode(f.rgba[at]), decode(f.rgba[at + 1]), decode(f.rgba[at + 2])];
}

/** A cube of six flat faces (sRGB red levels), 2 × 2 texels each. */
const flat = (reds: number[]): Face[] => reds.map((r) => ({ size: 2, rgba: new Uint8ClampedArray(Array.from({ length: 4 }, () => [r, 0, 0, 255]).flat()) }));

test("the cube sampler: the cube's y is up, so the water's up (z) is its +y face, and a face's texels run as GL's do", () => {
  const cube = flat([10, 20, 30, 40, 50, 60]);
  const red = (r: number[]) => Math.round(encode(sampleCube(cube, [r[0], r[2], -r[1]])[0]));
  const near = (a: number, b: number) => a === b;
  // Looked up as (x, z, -y): up is the third face, down the fourth, north (+y) the last, south the fifth, east the first.
  assert.ok(near(red([0, 0, 1]), 30) && near(red([0, 0, -1]), 40) && near(red([0, 1, 0]), 60) && near(red([0, -1, 0]), 50) && near(red([1, 0, 0]), 10) && near(red([-1, 0, 0]), 20));
  // One face of 2 x 2 distinct texels (+z): the top row is high y, columns follow x.
  const blank: Face = { size: 2, rgba: new Uint8ClampedArray(16) };
  const z: Face = { size: 2, rgba: new Uint8ClampedArray([10, 0, 0, 255, 20, 0, 0, 255, 30, 0, 0, 255, 40, 0, 0, 255]) };
  const picked = [[-0.5, 0.5], [0.5, 0.5], [-0.5, -0.5], [0.5, -0.5]].map(([x, y]) => Math.round(sampleCube([blank, blank, blank, blank, z, blank], [x, y, 1])[0] * 1e4));
  assert.deepEqual(picked, [10, 20, 30, 40].map((v) => Math.round(decode(v) * 1e4)));
});

test("the game's Water_IBL.dds: two cubes of six faces; the second, looked up as (x, z, -y), is HD_SKY's shape at a gain of about 0.105", (ctx) => {
  const file = gameFiles(["War3.w3mod:_HD.w3mod:Environment/EnvironmentMap/LordaeronSummer/Water_IBL.dds"])[0];
  if (!file) return skipOrFail(ctx, "no game or release CLI (.game-path, target/release/w3proj)");
  assert.equal(ddsSliceCount(file.bytes), 12);
  assert.equal(decodeDdsSlice(file.bytes, 11).mipCount, 10);
  const faces: Face[] = Array.from({ length: 6 }, (_, i) => {
    const m = decodeDdsSlice(file.bytes, 6 + i).mip(2);
    return { size: m.width, rgba: m.rgba };
  });
  // 600 directions on a spiral, at least 0.54 up (HD_SKY's reach).
  const dirs = Array.from({ length: 600 }, (_, i) => {
    const z = 0.54 + (0.46 * (i + 0.5)) / 600, a = i * 2.399963, f = Math.sqrt(1 - z * z);
    return [f * Math.cos(a), f * Math.sin(a), z];
  });
  const stats = (look: (d: number[]) => number[], c: number) => {
    const a = dirs.map((d) => look(d)[c]), b = dirs.map((d) => hdSky(d)[c]);
    const ma = a.reduce((x, y) => x + y, 0) / a.length, mb = b.reduce((x, y) => x + y, 0) / b.length;
    let sab = 0, saa = 0, sbb = 0;
    a.forEach((v, i) => { sab += (v - ma) * (b[i] - mb); saa += (v - ma) ** 2; sbb += (b[i] - mb) ** 2; });
    return { corr: sab / Math.sqrt(saa * sbb), gain: mb / ma };
  };
  const gains = [0.105, 0.105, 0.102];
  for (const c of [0, 1, 2]) {
    const s = stats((d) => sampleCube(faces, [d[0], d[2], -d[1]]), c);
    assert.ok(s.corr > 0.9, `channel ${c}: correlation ${s.corr.toFixed(3)}`);
    assert.ok(Math.abs(s.gain - gains[c]) < 0.012, `channel ${c}: gain ${s.gain.toFixed(4)}`);
  }
  // Control: with up and down swapped (the wrong lookup) the sky doesn't fit.
  assert.ok(stats((d) => sampleCube(faces, [d[0], -d[2], -d[1]]), 0).corr < 0.5);
});
