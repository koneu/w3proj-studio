import assert from "node:assert/strict";
import { test } from "node:test";
import type { Model } from "../model/mdx";
import { gameFiles } from "../testhelpers/gamefiles";
import { skipOrFail } from "../testhelpers/testutil";
import { CAMERA_MODEL_PATH, cameraMarkerMesh, forgetCameraMarkerMesh, markerMeshOf } from "./cameramodel";
import { cameraMarkers, MARKER_STRIDE } from "./cameras";
import { forgetGameTables } from "../modecache";
import { tinyMdx } from "../testhelpers/countinggl";

/** A model of one geoset (one triangle) on a material whose first layer has `alpha`. */
const model = (alpha: number, faces = [0, 1, 2]) => ({
  geosets: [{ positions: new Float32Array([0, 0, 0, -10, 1, 0, -10, -1, 2]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), faces: new Uint16Array(faces), materialId: 0 }],
  materials: [{ priorityPlane: 0, flags: 0, layers: [{ filterMode: 2, shadingFlags: 0, textureIds: [0], textureAnimId: -1, coordId: 0, alpha }] }],
}) as unknown as Model;

test("markerMeshOf: the first geoset's triangles and its layer's alpha; nothing for a model without triangles", () => {
  const m = markerMeshOf(model(0.5))!;
  assert.deepEqual(Array.from(m.faces), [0, 1, 2]);
  assert.equal(m.positions.length, 9);
  assert.equal(m.alpha, 0.5);
  assert.equal(markerMeshOf(model(0.5, [])), null);
  assert.equal(markerMeshOf({ geosets: [], materials: [] } as unknown as Model), null);
  assert.equal(markerMeshOf(model(Number.NaN))!.alpha, 1, "an alpha that isn't a number: opaque");
  assert.equal(m.color, undefined, "no geoset animation: no colour of its own");
  const tinted = { ...model(0.5), geosetAnims: [{ geosetId: 1, alpha: 1, color: [1, 0, 0] }, { geosetId: 0, alpha: 1, color: [0.31, 0.435, 0.969] }] } as unknown as Model;
  assert.deepEqual(markerMeshOf(tinted)!.color, [0.31, 0.435, 0.969], "the first geoset's animation colour");
  const broken = { ...model(0.5), geosetAnims: [{ geosetId: 0, alpha: 1, color: [Number.NaN, 0, 0] }] } as unknown as Model;
  assert.equal(markerMeshOf(broken)!.color, undefined, "a colour that isn't one: none");
});

test("cameraMarkerMesh: the game's model read once; a read that fails or bytes that aren't a model give none, tried again", async () => {
  forgetCameraMarkerMesh();
  const asked: string[] = [];
  const failing = async (p: string) => { asked.push(p); throw new Error("no game"); };
  assert.equal(await cameraMarkerMesh(failing), null);
  assert.equal(await cameraMarkerMesh(async (p) => { asked.push(p); return new Uint8Array([1, 2, 3]); }), null, "not a model");
  assert.deepEqual(asked, [CAMERA_MODEL_PATH, CAMERA_MODEL_PATH], "asked again after each failure");
  forgetCameraMarkerMesh();
});

test("cameraMarkerMesh: a model read is read again once the game folder changes (forgetGameTables)", async () => {
  forgetCameraMarkerMesh();
  let reads = 0;
  const read = async () => { reads++; return tinyMdx("x.blp"); };
  const mesh = await cameraMarkerMesh(read);
  assert.ok(mesh, "a model with triangles is kept");
  assert.equal(await cameraMarkerMesh(read), mesh, "control: kept while the folder stays");
  assert.equal(reads, 1);
  forgetGameTables();
  assert.notEqual(await cameraMarkerMesh(read), mesh, "read again from the new folder");
  assert.equal(reads, 2);
  forgetCameraMarkerMesh();
});

test("the game's camera model (when the game is there): seen from behind a box taller than wide, the reels above it", (ctx) => {
  const [file] = gameFiles([`War3.w3mod:${CAMERA_MODEL_PATH.replace(/\\/g, "/")}`]);
  if (!file) return skipOrFail(ctx, "no game files (W3PROJ_GAME, .game-path and the release CLI)");
  forgetCameraMarkerMesh();
  return cameraMarkerMesh(async () => file.bytes).then((mesh) => {
    forgetCameraMarkerMesh();
    assert.ok(mesh, "read and parsed");
    assert.equal(mesh.alpha, 0.5, "the editor blends it at half alpha");
    assert.deepEqual(mesh.color?.map((v) => Math.round(v * 255)), [79, 111, 247], "its geoset's blue");
    // Its parts behind the lens (the box and the reels), in its own units: x back from the tip, y across, z up.
    const p = mesh.positions, behind: number[][] = [];
    let back = 0;
    for (let i = 0; i < p.length; i += 3) back = Math.max(back, -p[i]);
    for (let i = 0; i < p.length; i += 3) if (-p[i] > 0.75 * back) behind.push([p[i], p[i + 1], p[i + 2]]);
    const ys = behind.map((v) => v[1]), zs = behind.map((v) => v[2]);
    const wide = Math.max(...ys) - Math.min(...ys), tall = Math.max(...zs) - Math.min(...zs);
    assert.ok(tall > 1.5 * wide, `taller than wide from behind: ${tall.toFixed(1)} by ${wide.toFixed(1)}`);
    // Drawn as a marker: whole triangles, at the model's alpha.
    const data = cameraMarkers([{ targetX: 0, targetY: 0, rotation: 90, angleOfAttack: 304, distance: 2000, fieldOfView: 70 }], () => 0, undefined, mesh);
    assert.equal(data.length, mesh.faces.length * MARKER_STRIDE);
  });
});
