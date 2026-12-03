// we-camera.mjs: looks, the terrain's centre, the camera objects we-drive adds for --look, and Studio's camera for
// the World Editor's view (its own eye, docs/testing/cameras-and-views.md "The editor's own eye").

import test from "node:test";
import assert from "node:assert/strict";
import { studioLighting, WE_FIXED_HOUR } from "./we-camera.mjs";
import { addLookCameras, fartherPark, lookCamera, lookName, PARK_NAMES, parkingLooks, parseLook, resolveLook, studioCamera, terrainCentre, terrainHead, WE_OPENING, WE_VIEW } from "./we-camera.mjs";
import * as weCamera from "./we-camera.mjs";
import { eyeOf } from "../src/builtin/terrain-viewer/freelook";
import { mat4 } from "../src/lib/model/renderer";
import { lensMatrix } from "../src/lib/terrain/cameras";

test("parseLook: the target, then distance, angle of attack, field of view and rotation; the rest the opening camera's", () => {
  assert.deepEqual(parseLook("100,-200"), { center: false, x: 100, y: -200, ...WE_OPENING });
  assert.deepEqual(parseLook("1,2,2500,300,60,45"), { center: false, x: 1, y: 2, distance: 2500, aoa: 300, fov: 60, rotation: 45, roll: 0 });
  assert.equal(parseLook("1,2,,,,,30").roll, 30, "the roll comes last");
  assert.equal(lookCamera({ ...parseLook("1,2,,,,,30") }, 0, 3, false).roll, 30, "and goes into the camera object");
  assert.deepEqual(parseLook("center"), { center: true, x: null, y: null, ...WE_OPENING });
  assert.equal(parseLook("centre,1800").distance, 1800);
  assert.equal(parseLook("1,2,,,,0").rotation, 0, "an empty value keeps the default");
  assert.equal(parseLook("1,2,,,,0").distance, 3000);
  for (const bad of ["1", "x,2", "1,2,3,4,5,6,7,8", "1,2,0", "1,2,-5", "middle"]) assert.throws(() => parseLook(bad), Error, bad);
});

test("the terrain's centre is offset + (corners - 1) * 64, from war3map.w3e.txt's head", () => {
  const head = terrainHead("W3E version 11\ntileset L\ncorners 5 3\noffset -128 -64\n\n[height]\n");
  assert.deepEqual(head, { width: 5, height: 3, offsetX: -128, offsetY: -64 });
  assert.deepEqual(terrainCentre(head), [128, 64]);
  assert.deepEqual(terrainCentre({ width: 97, height: 129, offsetX: -3328, offsetY: -4352 }), [-3328 + 96 * 64, -4352 + 128 * 64]);
  assert.throws(() => terrainHead("W3E version 11\n"), /corners and offset/);
  const look = resolveLook(parseLook("center,2000"), head);
  assert.equal(look.x, 128);
  assert.equal(look.y, 64);
  assert.equal(look.distance, 2000);
});

const DEG = Math.PI / 180;
// Through the namespace: so this file still builds against a we-camera.mjs without them (scripts/fails-without.mjs).
const { eyePixel, targetRow } = weCamera;

/** Where Studio's terrain view draws a world point with app-drive's camera `c` (studioCamera's values) on a canvas of
 *  WE_VIEW's size: the renderer's own chain (renderer.ts drawFrame: perspective, lookAt from its eye, the lens). */
function studioPixel(c, p) {
  const { width: W, height: H } = WE_VIEW;
  const target = [c.x, c.y, 0];
  const eye = eyeOf({ target, yaw: c.yaw * DEG, pitch: c.pitch * DEG, distance: c.distance });
  const level = mat4.mul(mat4.perspective(c.fov * DEG, W / H, 10, 100000), mat4.lookAt(eye, target, [0, 0, 1]));
  const m = c.sx === undefined ? level : mat4.mul(lensMatrix({ sx: c.sx, sy: c.sy, cx: c.cx, cy: c.cy }), level);
  const clip = [0, 1, 2, 3].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
  return [((clip[0] / clip[3] + 1) / 2) * W, ((1 - clip[1] / clip[3]) / 2) * H];
}

test("studioCamera is the editor's own eye: the look's target and distance, pitch 360 - angle of attack, the eye's field of view and lens", () => {
  // WE_EYE: tanY 0.3782 (vertical field of view 41.433), tanX 0.5079 across (sx = 0.3782 * 1184 / 844 / 0.5079), the
  // target on row 325.1 at 304 and 382.85 at 330 (cy = 1 - 2 row / 844).
  assert.deepEqual(studioCamera(resolveLook(parseLook("center"), { width: 5, height: 3, offsetX: -128, offsetY: -64 })),
    { x: 128, y: 64, distance: 3000, pitch: 56, yaw: -90, fov: 41.433, sx: 1.04461, sy: 1, cx: 0, cy: 0.22962 });
  assert.deepEqual(studioCamera(parseLook("100,50,1200,330")), { x: 100, y: 50, distance: 1200, pitch: 30, yaw: -90, fov: 41.433, sx: 1.04461, sy: 1, cx: 0, cy: 0.09277 });
  // Straight down stops short of 90 (Studio's eye has the world's z for up); between two measured rows the row is blended.
  assert.equal(studioCamera(parseLook("0,0,1200,270")).pitch, 89.95);
  assert.equal(targetRow(270), 219.8);
  assert.equal(targetRow(302), (313.9 + 325.1) / 2);
  assert.equal(targetRow(359), 407.9, "beyond the last row, the last row");
});

test("Studio's view with studioCamera puts the ground and upright things on the editor's pixels", () => {
  // The editor's eye's pixels of the look's target, points of the ground and a point 200 high (an obelisk's tip is about
  // that), at angles of attack 304, 330 and 280: the editor's ground pictures lie within 0.1 px of them (make-we-eye.mjs,
  // fit over the whole picture), its obelisks' tops and bottoms within 2 px (heights within 1.3 %).
  const seen = {
    "100,50,1200,304": [[[100, 50, 0], [592, 325.1]], [[-200, -300, 0], [243.8, 647.5]], [[400, 0, 0], [890.3, 364.6]], [[400, 0, 200], [939.5, 247]]],
    "100,50,1200,330": [[[100, 50, 0], [592, 382.9]], [[-200, -300, 0], [202.1, 600.6]], [[400, 0, 0], [894.3, 407]], [[400, 0, 200], [922.9, 226.4]]],
    "100,50,1200,280": [[[100, 50, 0], [592, 252.4]], [[400, 0, 0], [885.5, 298.5]], [[400, 0, 200], [943.7, 268.6]]],
  };
  const misses = [];
  for (const [spec, points] of Object.entries(seen)) {
    const c = studioCamera(parseLook(spec));
    for (const [p, want] of points) {
      const got = studioPixel(c, p);
      if (Math.hypot(got[0] - want[0], got[1] - want[1]) >= 0.15) misses.push(`${spec} ${p}: Studio draws it at ${got.map((v) => v.toFixed(1))}, the editor at ${want}`);
    }
  }
  assert.deepEqual(misses, []);
});

test("Studio's view with studioCamera draws everything where the editor's eye (eyePixel) does", () => {
  // Measured in the editor's pictures (branch fix-we-camera, make-we-eye.mjs): the look's target on targetRow, in the middle column.
  assert.deepEqual(eyePixel(parseLook("100,50,1200,304"), [100, 50, 0]).map((v) => Math.round(v * 100) / 100), [592, 325.1]);
  for (const spec of ["100,50,800,304", "100,50,1500,330", "-300,700,1200,280", "0,0,1200,340,70,0", "500,-200,2000,315,70,215"]) {
    const look = parseLook(spec), c = studioCamera(look);
    for (const p of [[look.x, look.y, 0], [look.x - 400, look.y + 300, 0], [look.x + 350, look.y - 150, 0], [look.x + 200, look.y + 200, 300], [look.x - 250, look.y, 180]]) {
      const want = eyePixel(look, p), got = studioPixel(c, p);
      assert.ok(Math.hypot(got[0] - want[0], got[1] - want[1]) < 0.05, `${spec} ${p}: Studio ${got}, the editor's eye ${want}`);
    }
  }
});

test("studioCamera turns with the rotation, and refuses an angle or field of view not measured", () => {
  const east = studioCamera(parseLook("0,0,3000,304,70,0"));
  assert.deepEqual([east.x, east.y, east.yaw], [0, 0, -180], "rotation 0 looks east: the eye is west");
  const south = studioCamera(parseLook("0,0,3000,304,70,270"));
  assert.deepEqual([south.x, south.y, south.yaw], [0, 0, 90]);
  assert.throws(() => studioCamera(parseLook("0,0,3000,360")), /only angles of attack 270 to 360/);
  assert.throws(() => studioCamera(parseLook("0,0,3000,269")), /only angles of attack 270 to 360/);
  assert.throws(() => studioCamera(parseLook("0,0,3000,304,60")), /field of view 70/);
  assert.throws(() => studioCamera(parseLook("center")), /no target/);
});

test("addLookCameras puts the looks first, in the file's version, and keeps the map's cameras after them", () => {
  const theirs = { targetX: 5, targetY: 6, zOffset: 0, rotation: 90, angleOfAttack: 304, distance: 1650, roll: 0, fieldOfView: 70, farZ: 5000, nearZ: 100, name: "Intro" };
  const v0 = { format: "w3proj.cameras/1", version: 0, localAngles: false, cameras: [theirs] };
  const looks = [parseLook("1,2"), parseLook("3,4,2000")];
  const out = addLookCameras(v0, looks);
  assert.deepEqual(out.cameras.map((c) => c.name), [lookName(0), lookName(1), "Intro"]);
  assert.equal(v0.cameras.length, 1, "the given document isn't changed");
  assert.deepEqual(Object.keys(out.cameras[0]), ["targetX", "targetY", "zOffset", "rotation", "angleOfAttack", "distance", "roll", "fieldOfView", "farZ", "nearZ", "name"]);
  assert.equal(out.cameras[1].distance, 2000);
  const local = addLookCameras({ ...v0, localAngles: true }, looks).cameras[0];
  assert.equal(local.localPitch, 0);
  assert.equal(local.dofScale, undefined);
  const v3 = addLookCameras(null, looks);
  assert.equal(v3.version, 3);
  assert.equal(v3.format, "w3proj.cameras/1");
  assert.deepEqual([v3.cameras[0].dofDistance, v3.cameras[0].dofScale, v3.cameras[0].posAbsoluteZ], [0, 0, 0]);
  assert.equal(v3.cameras[0].trailer, 0);
  assert.throws(() => addLookCameras({ version: 0 }, looks), /no cameras list/);
  assert.ok(lookName(0) < lookName(1) && lookName(9) < lookName(10), "the names sort in row order");
  const parks = parkingLooks({ width: 5, height: 3, offsetX: -128, offsetY: -64 });
  const withParks = addLookCameras(v0, looks, parks);
  assert.deepEqual(withParks.cameras.map((c) => c.name), [lookName(0), lookName(1), ...PARK_NAMES, "Intro"]);
  assert.ok(lookName(15) < PARK_NAMES[0] && PARK_NAMES[0] < PARK_NAMES[1], "the parking cameras sort after the looks");
});

test("studioLighting pairs the editor's comparison states with Studio's lighting settings", () => {
  assert.deepEqual(studioLighting("game"), { "terrain.gameView": true, "terrain.lighting.enabled": true, "terrain.lighting.hour": WE_FIXED_HOUR });
  assert.deepEqual(studioLighting("lit"), { "terrain.gameView": false, "terrain.lighting.enabled": true, "terrain.lighting.hour": WE_FIXED_HOUR });
  assert.equal(WE_FIXED_HOUR, 6);
  assert.deepEqual(studioLighting("unlit"), { "terrain.gameView": false, "terrain.lighting.enabled": false });
  assert.throws(() => studioLighting("dusk"), /game, lit or unlit/);
});

test("parkingLooks: opposite corners of the terrain; fartherPark picks the one away from the look", () => {
  const parks = parkingLooks({ width: 65, height: 33, offsetX: -4096, offsetY: -2048 });
  assert.deepEqual(parks.map((p) => [p.x, p.y]), [[-4096, -2048], [4096, 2048]]);
  assert.equal(fartherPark({ x: -3000, y: -1000 }, parks), 1);
  assert.equal(fartherPark({ x: 3000, y: 1000 }, parks), 0);
});
