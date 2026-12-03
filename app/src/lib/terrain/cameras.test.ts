import assert from "node:assert/strict";
import { test } from "node:test";
import { readFixture } from "../testhelpers/testutil";
import { CAMERA_FIELDS, CAMERA_RANGES, type CameraField, cameraFieldName, cameraMarkers, DEPTH_OF_FIELD, typedCameraValue, EDITOR_VIEW_CLIP, FAR_CLIP, MARKER_RGB, MARKER_STRIDE, markerHandles, nameDepthOfField, segmentDistance, stepFarClip, targetInCameraBounds, VIEW_OUTSIDE_BOUNDS, ViewClipping, viewDepthRange, lensMatrix, lensPoint, levelAxes, rollMatrix, rollPoint, unlensPoint, unrollPoint, validLens, viewInCameraBounds, FREE_LOOK_DISTANCE, FREE_MARKER_DISTANCE, freeCameraAt, lookCamera, markerCamera, sightPoint, type MarkerMesh } from "./cameras";

/** The corners of cameraMarkers' triangles as [x, y, z], their normals and their colours. */
const part = (data: number[], from: number, to: number) => Array.from({ length: data.length / MARKER_STRIDE }, (_, i) => data.slice(i * MARKER_STRIDE + from, i * MARKER_STRIDE + to));
const corners = (data: number[]) => part(data, 0, 3);
const normals = (data: number[]) => part(data, 3, 6);
const colours = (data: number[]) => part(data, 6, 10);

test("cameraMarkers: the World Editor's marker, an arrow from a small camera to the target, scaled by the distance", () => {
  // Looking west along the ground (as we-drive's flat cameras of distance 500, 1000 and 2000): the arrow's tip on the
  // target, the camera's back 0.365 of the distance east of it, nothing beyond (no footprint, no eye-to-target wedge).
  for (const distance of [500, 1000, 2000]) {
    const c = { targetX: -1200, targetY: 600, zOffset: 0, rotation: 180, angleOfAttack: 0, distance, fieldOfView: 70 };
    const data = cameraMarkers([c], () => 50);
    assert.equal(data.length % (3 * MARKER_STRIDE), 0, "whole triangles of 10 floats a corner");
    const p = corners(data);
    const xs = p.map((v) => v[0]), ys = p.map((v) => v[1]), zs = p.map((v) => v[2]);
    assert.ok(Math.abs(Math.min(...xs) + 1200) < 1e-6, `the tip is the target (${Math.min(...xs)})`);
    assert.ok(Math.abs(Math.max(...xs) - (-1200 + 0.365 * distance)) < 1e-6, `the back at 0.365 of ${distance} (${Math.max(...xs)})`);
    // Narrow: the camera is about a fortieth of the distance across, standing on the target's height (the ground's 50).
    assert.ok(Math.max(...ys.map((y) => Math.abs(y - 600))) <= 0.013 * distance + 1e-9);
    assert.ok(Math.min(...zs) > 50 - 0.012 * distance && Math.max(...zs) < 50 + 0.03 * distance);
  }
  // The same marker twice as far is the same shape twice as big: world-sized, not a fixed size on screen.
  const one = corners(cameraMarkers([{ targetX: 0, targetY: 0, rotation: 30, angleOfAttack: 304, distance: 800, fieldOfView: 70 }], () => 0));
  const two = corners(cameraMarkers([{ targetX: 0, targetY: 0, rotation: 30, angleOfAttack: 304, distance: 1600, fieldOfView: 70 }], () => 0));
  assert.equal(one.length, two.length);
  one.forEach((v, i) => v.forEach((x, k) => assert.ok(Math.abs(x * 2 - two[i][k]) < 1e-6)));
});

test("cameraMarkers: the camera leans back up toward its eye, the target stands its height offset over the ground", () => {
  // Rotation 90 and angle of attack 304 (the game camera, looking north and 56 degrees down): the camera lies south of
  // the target and above it, as the eye.
  const c = { targetX: 100, targetY: 200, zOffset: 30, rotation: 90, angleOfAttack: 304, distance: 1000, fieldOfView: 70 };
  const p = corners(cameraMarkers([c], (x, y) => (x === 100 && y === 200 ? 64 : NaN)));
  const top = p.reduce((a, b) => (b[2] > a[2] ? b : a)), tip = p.reduce((a, b) => (b[2] < a[2] ? b : a));
  assert.ok(Math.hypot(tip[0] - 100, tip[1] - 200, tip[2] - 94) < 0.01 * 1000, `the lowest point is at the target, 64 + 30 high: ${tip}`);
  assert.ok(top[1] < 200 - 150 && top[2] > 94 + 250, `the camera is south of the target and over it: ${top}`);
  assert.ok(p.every((v) => Math.abs(v[0] - 100) < 15), "it stays in the camera's vertical plane, give or take its width");
});

test("cameraMarkers: one colour before light, unit normals pointing out of each part; a broken camera is left out", () => {
  const c = { targetX: 0, targetY: 0, rotation: 0, angleOfAttack: 0, distance: 1000, fieldOfView: 70 };
  const data = cameraMarkers([c], () => 0);
  for (const col of colours(data)) assert.deepEqual(col, [...MARKER_RGB.map((v) => v / 255), 1], "the light is the renderer's, not baked in");
  for (const n of normals(data)) assert.ok(Math.abs(Math.hypot(n[0], n[1], n[2]) - 1) < 1e-9, `a unit normal: ${n}`);
  // Looking east along the ground: the arrowhead's base faces back (west of it is the tip, east the camera), the box's
  // top faces up and its bottom down.
  const ns = normals(data);
  assert.ok(ns.some((n) => n[2] > 0.99) && ns.some((n) => n[2] < -0.99), "faces up and faces down");
  assert.ok(ns.some((n) => n[1] > 0.99) && ns.some((n) => n[1] < -0.99), "faces to both sides");
  // Every face points away from the inside of its part: the box's top corners (highest) have normals facing up.
  const p = corners(data), top = Math.max(...p.map((v) => v[2]));
  assert.ok(p.every((v, i) => v[2] < top - 1e-6 || ns[i][2] >= -1e-9), "no face at the very top points down");
  assert.deepEqual(cameraMarkers([{ ...c, distance: NaN }, { ...c, distance: 0 }, { ...c, rotation: Infinity }, { ...c, zOffset: NaN }], () => 0), []);
  assert.deepEqual(cameraMarkers([c], () => NaN), [], "a target off the ground's numbers");
  assert.equal(cameraMarkers([c, { ...c, targetX: 500 }], () => 0).length, 2 * cameraMarkers([c], () => 0).length, "one marker per camera");
});

/** A made-up camera model in a MarkerMesh's units (+x to the target, +y the camera's left, +z up): a tip at the origin,
 *  a box from 1000 to 1100 behind it, and one corner far out on the left (+y) and up, to tell the sides apart. */
const MESH: MarkerMesh = {
  positions: [0, 0, 0, -1000, 30, 0, -1000, -30, 0, -1100, 30, 60, -1100, -30, -50, -1050, 200, 120],
  normals: [1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, -1, 0, 0],
  faces: [0, 1, 2, 3, 4, 5],
  alpha: 0.5,
};

test("cameraMarkers with the editor's model: its tip on the target, its back at 0.365 of the distance, see-through", () => {
  // Looking east along the ground: the model's +x runs east, its left (+y) north, its up up.
  const c = { targetX: 100, targetY: 200, zOffset: 10, rotation: 0, angleOfAttack: 0, distance: 2000, fieldOfView: 70 };
  const data = cameraMarkers([c], () => 50, undefined, MESH);
  assert.equal(data.length, 6 * MARKER_STRIDE, "one corner per face corner");
  const p = corners(data), k = (0.365 * 2000) / 1100;
  assert.deepEqual(p[0].map((v) => Math.round(v * 1e6) / 1e6), [100, 200, 60], "the tip on the target, 50 + 10 high");
  assert.ok(Math.abs(Math.min(...p.map((v) => v[0])) - (100 - 0.365 * 2000)) < 1e-6, "the back 0.365 of the distance behind");
  assert.ok(Math.abs(p[5][1] - (200 + 200 * k)) < 1e-6, `the model's left is the camera's left, north: ${p[5]}`);
  assert.ok(Math.abs(p[5][2] - (60 + 120 * k)) < 1e-6, `its up is up: ${p[5]}`);
  const n = normals(data);
  assert.deepEqual(n[0].map(Math.round), [1, 0, 0], "a normal toward the target points east");
  assert.deepEqual(n[1].map(Math.round), [0, 1, 0], "one to the left points north");
  for (const col of colours(data)) assert.deepEqual(col, [...MARKER_RGB.map((v) => v / 255).slice(0, 3), 0.5], "the model's alpha, the marker's colour");
  // Twice the distance: twice the size, as the drawn-in marker.
  const far = corners(cameraMarkers([{ ...c, distance: 4000 }], () => 50, undefined, MESH));
  assert.ok(Math.abs((far[5][1] - 200) - 2 * (p[5][1] - 200)) < 1e-6);
});

test("cameraMarkers with the editor's model: its geoset's colour (79, 111, 247 for the game's), unless one is given", () => {
  // The World Editor's camera model is CameraHelper.mdx's white texture under its geoset colour; with Lighting off in
  // HD its box seen from behind is 80, 110, 246 over brown ground (we-drive 2026-12-03), where MARKER_RGB (66, 112,
  // 228, fitted on the drawn-in parts) left Studio's red 14 and blue 20 low.
  const c = { targetX: 0, targetY: 0, rotation: 90, angleOfAttack: 304, distance: 1000, fieldOfView: 70 };
  const own = [79 / 255, 111 / 255, 247 / 255] as const;
  for (const col of colours(cameraMarkers([c], () => 0, undefined, { ...MESH, color: own }))) assert.deepEqual(col, [...own, 0.5]);
  for (const col of colours(cameraMarkers([c], () => 0, [10, 20, 30], { ...MESH, color: own }))) assert.deepEqual(col, [10 / 255, 20 / 255, 30 / 255, 0.5], "a colour given wins");
  for (const col of colours(cameraMarkers([c], () => 0, undefined, { ...MESH, color: [NaN, 0, 0] }))) assert.deepEqual(col, [...MARKER_RGB.map((v) => v / 255), 0.5], "a colour that isn't one: the marker's");
  for (const col of colours(cameraMarkers([c], () => 0, undefined, { ...MESH, color: own, faces: [0, 1] }))) assert.deepEqual(col, [...MARKER_RGB.map((v) => v / 255), 1], "control: the drawn-in parts keep theirs");
});

test("cameraMarkers: a model it can't draw falls back to the drawn-in marker", () => {
  const c = { targetX: 0, targetY: 0, rotation: 90, angleOfAttack: 304, distance: 1000, fieldOfView: 70 };
  const own = cameraMarkers([c], () => 0);
  for (const bad of [
    { ...MESH, faces: [0, 1, 6] },
    { ...MESH, faces: [0, 1] },
    { ...MESH, positions: [NaN, ...Array.from(MESH.positions).slice(1)] },
    { ...MESH, normals: [0, 0, 1] },
    { ...MESH, positions: Array.from(MESH.positions).map((v, i) => (i % 3 === 0 ? Math.abs(v) : v)) },
    { ...MESH, alpha: NaN },
  ]) assert.deepEqual(cameraMarkers([c], () => 0, undefined, bad), own);
  assert.notDeepEqual(cameraMarkers([c], () => 0, undefined, MESH), own, "control: the model itself is drawn");
  assert.deepEqual(cameraMarkers([{ ...c, distance: 0 }], () => 0, undefined, MESH), [], "a broken camera is left out with it too");
});

test("markerHandles: the arrow's tip on the target, the camera's box from its lens to its back, as drawn", () => {
  const c = { targetX: -1200, targetY: 600, zOffset: 20, rotation: 180, angleOfAttack: 0, distance: 1000, fieldOfView: 70 };
  const m = markerHandles(c, () => 50)!;
  assert.deepEqual(m.target.map((v) => Math.round(v * 1e6) / 1e6), [-1200, 600, 70]);
  // Looking west: the box lies east of the target, its back where the marker ends.
  const xs = corners(cameraMarkers([c], () => 50)).map((v) => v[0]);
  assert.ok(Math.abs(m.back[0] - Math.max(...xs)) < 1e-6, `${m.back[0]} against ${Math.max(...xs)}`);
  assert.ok(m.front[0] > -1200 + 200 && m.front[0] < m.back[0], `the lens between: ${m.front[0]}`);
  assert.ok(m.width > 10 && m.width < 40, `about a fortieth of the distance across: ${m.width}`);
  assert.equal(markerHandles({ ...c, distance: 0 }, () => 0), null);
  assert.equal(markerHandles(c, () => NaN), null);
});

test("segmentDistance: to the nearest point of the segment, its ends included", () => {
  assert.equal(segmentDistance(5, 3, [0, 0], [10, 0]), 3);
  assert.equal(segmentDistance(-4, 3, [0, 0], [10, 0]), 5);
  assert.equal(segmentDistance(13, 4, [0, 0], [10, 0]), 5);
  assert.equal(segmentDistance(3, 4, [0, 0], [0, 0]), 5, "a segment of no length is its point");
});

test("nameDepthOfField: older JSON's unknown becomes DoF Distance, DoF Scale and Pos Absolute Z", () => {
  // The World Editor's camera dialog: 0, 123 and 2.5 typed there are the three floats in this order (2026-11-12).
  const old: Record<string, unknown> = { name: "look", unknown: [0, 123, 2.5] };
  nameDepthOfField(old);
  assert.deepEqual(old, { name: "look", dofDistance: 0, dofScale: 123, posAbsoluteZ: 2.5 });
  // A named value wins, as the codec reads it.
  const both: Record<string, unknown> = { dofScale: 7, unknown: [1, 2, 3] };
  nameDepthOfField(both);
  assert.deepEqual(both, { dofScale: 7, dofDistance: 1, posAbsoluteZ: 3 });
  // A classic camera stays without them, unless a version 3 save fills them.
  const classic: Record<string, unknown> = { name: "c" };
  nameDepthOfField(classic);
  assert.deepEqual(classic, { name: "c" });
  nameDepthOfField(classic as Record<string, unknown>, true); // (deepEqual narrowed its type)
  assert.deepEqual(classic, { name: "c", dofDistance: 0, dofScale: 0, posAbsoluteZ: 0 });
  assert.deepEqual(DEPTH_OF_FIELD, ["dofDistance", "dofScale", "posAbsoluteZ"]);
});

test("viewInCameraBounds: Enforce Camera Bounds refuses a view whose target is outside the camera bounds, as the World Editor", () => {
  // The empty 64x64 map's w3i: left, bottom; right, top; left, top; right, bottom.
  const bounds = [-2816, -3328, 2816, 2816, -2816, 2816, 2816, -3328];
  // The World Editor made these cameras (we-drive 2026-11-14)...
  for (const [x, y] of [[2816, 0], [2700, 0], [0, 0], [0, -3000], [2700, 300]]) assert.ok(viewInCameraBounds(bounds, x, y), `${x}, ${y} is inside`);
  // ...and refused these: inside the playable part (3328) and the map (4096), but past the camera bounds.
  for (const [x, y] of [[3000, 0], [2820, 0], [4096, 0], [0, 2900]]) assert.ok(!viewInCameraBounds(bounds, x, y), `${x}, ${y} is outside`);
  // Every edge is inside, a step past it isn't.
  assert.ok(viewInCameraBounds(bounds, -2816, -3328) && viewInCameraBounds(bounds, 2816, 2816));
  assert.ok(!viewInCameraBounds(bounds, -2816.5, 0) && !viewInCameraBounds(bounds, 0, -3328.5) && !viewInCameraBounds(bounds, 0, 2816.5));
  // The corners in another order give the same rectangle.
  assert.ok(!viewInCameraBounds([2816, 2816, -2816, -3328, 2816, -3328, -2816, 2816], 3000, 0));
  // Only the first two corners (left, bottom, right, top).
  assert.ok(!viewInCameraBounds([-100, -100, 100, 100], 101, 0) && viewInCameraBounds([-100, -100, 100, 100], 100, 0));
  // No bounds to go by: nothing is refused.
  for (const none of [null, undefined, [], [1, 2, 3], [0, 0, NaN, 5], [5, 5, 5, 5], "x" as unknown as number[]]) assert.ok(viewInCameraBounds(none, 1e9, -1e9));
  assert.match(VIEW_OUTSIDE_BOUNDS, /outside of the world camera bounds/);
});

test("targetInCameraBounds: a typed target past the camera bounds lands on the bound, as in the World Editor's Camera Properties", () => {
  const bounds = [-2816, -3328, 2816, 2816, -2816, 2816, 2816, -3328];
  // The World Editor: Target X 3100 of a camera at 2700, -600 became 2816 with Enforce Camera Bounds on.
  assert.deepEqual(targetInCameraBounds(bounds, 3100, -600), [2816, -600]);
  // Inside, and on the bound, a target stays.
  assert.deepEqual(targetInCameraBounds(bounds, 2700, -600), [2700, -600]);
  assert.deepEqual(targetInCameraBounds(bounds, 2816, 2816), [2816, 2816]);
  // Each side, and a corner: the bottom bound (-3328) isn't the top one (2816).
  assert.deepEqual(targetInCameraBounds(bounds, -9000, 0), [-2816, 0]);
  assert.deepEqual(targetInCameraBounds(bounds, 0, 3000), [0, 2816]);
  assert.deepEqual(targetInCameraBounds(bounds, 0, -3000), [0, -3000]);
  assert.deepEqual(targetInCameraBounds(bounds, 5000, -5000), [2816, -3328]);
  // What it holds is what viewInCameraBounds lets through.
  assert.ok(viewInCameraBounds(bounds, ...targetInCameraBounds(bounds, 1e6, -1e6)));
  // The switch off (no bounds passed), a map without bounds, or no number: as typed.
  assert.deepEqual(targetInCameraBounds(null, 3100, -600), [3100, -600]);
  assert.deepEqual(targetInCameraBounds([1, 2, 3], 3100, -600), [3100, -600]);
  assert.deepEqual(targetInCameraBounds(bounds, NaN, 5), [NaN, 5]);
});

test("ViewClipping: a camera from the view takes the view's clipping, the World Editor's own until a camera is looked through", () => {
  // we-compare camera-farz (2026-11-15): the opening view gives far 50000, near 16, at any distance; looking through
  // cameras of distance 500 to 5000 with far 5000 / near 100 or far 9000 / near 50 gave exactly those, not distance + 3000.
  const clip = new ViewClipping();
  assert.deepEqual(clip.current(), { farZ: 50000, nearZ: 16 });
  assert.deepEqual(EDITOR_VIEW_CLIP, { farZ: 50000, nearZ: 16 });
  for (const [distance, farZ, nearZ] of [[500, 5000, 100], [1000, 9000, 50], [1650, 5000, 100], [2000, 9000, 50], [2500, 5000, 100], [3000, 9000, 50], [4000, 5000, 100], [5000, 9000, 50]]) {
    clip.lookThrough({ distance, farZ, nearZ } as { farZ: number; nearZ: number });
    assert.deepEqual(clip.current(), { farZ, nearZ }, `a camera of distance ${distance}`);
  }
  // A camera without numbers there leaves the view's clipping; what current() gives is a copy.
  clip.lookThrough({ farZ: NaN });
  assert.deepEqual(clip.current(), { farZ: 9000, nearZ: 50 });
  clip.current().farZ = 1;
  assert.equal(clip.current().farZ, 9000);
  // Each view starts with the editor's own clipping.
  assert.deepEqual(new ViewClipping().current(), { farZ: 50000, nearZ: 16 });
});

test("stepFarClip: Adjust Clipping steps the far clipping by 1.1 a notch in single precision, within 101 and 100000", () => {
  // we-drive 2026-11-23 (branch feat/camera-cutoff): Create Camera after each run of Ctrl+wheel notches from the
  // opening view (far 50000), the cameras' far as saved (war3map.w3c floats). Negative: Wheel Down (farther).
  const run = (start: number, notches: number[]) => {
    const out: number[] = [];
    let far = start;
    for (const n of notches) {
      for (let i = 0; i < Math.abs(n); i++) far = stepFarClip(far, n < 0);
      out.push(far);
    }
    return out;
  };
  const seen = [55000, 60500, 80525.5, 50000, 45454.543, 34150.67, 100000, 101].map(Math.fround);
  assert.deepEqual(run(50000, [-1, -1, -3, 5, 1, 3, -60, 120]), seen);
  // From a looked-through camera's far 5000 (near 100): two notches nearer 4132.23, two more 3415.07, six farther
  // 6050, sixty nearer 101 (the floor doesn't follow the near clipping), then one farther 111.100006.
  assert.deepEqual(run(5000, [2, 2, -6, 60, -1]), [4132.2314, 3415.0671, 6050, 101, 111.100006].map(Math.fround));
  assert.deepEqual(FAR_CLIP, { step: 1.1, min: 101, max: 100000 });
  // The ends hold: a step past either stays there, and a far beyond them comes back within at the next step.
  assert.equal(stepFarClip(100000, true), 100000);
  assert.equal(stepFarClip(101, false), 101);
  assert.equal(stepFarClip(1e9, false), 100000);
  assert.equal(stepFarClip(1, true), 101);
  assert.equal(stepFarClip(NaN, true), Math.fround(55000));
  // Control: plain double arithmetic gives another 50000 / 1.1 (the editor's is the float's).
  assert.notEqual(Math.fround(50000 / 1.1), stepFarClip(50000, false));
  // ViewClipping keeps the near clipping and a camera made afterwards takes the stepped far.
  const clip = new ViewClipping();
  clip.lookThrough({ farZ: 5000, nearZ: 100 });
  clip.stepFar(false);
  clip.stepFar(false);
  assert.deepEqual(clip.current(), { farZ: Math.fround(4132.2314), nearZ: 100 });
});

test("viewDepthRange: the far plane is the view's far clipping whatever the zoom, the near one stays short of it", () => {
  // The World Editor zoomed out to 100000 with far 40960 shows nothing: the far plane doesn't follow the distance.
  assert.deepEqual(viewDepthRange(3000, 50000), { near: 60, far: 50000 });
  assert.deepEqual(viewDepthRange(100000, 40960), { near: 2000, far: 40960 });
  assert.deepEqual(viewDepthRange(200, 3415), { near: 10, far: 3415 });
  // At the floor (101) from far out the near plane comes in to keep the projection whole.
  const low = viewDepthRange(20000, 101);
  assert.ok(low.near > 0 && low.near < low.far, JSON.stringify(low));
  // A camera's far that is no use (0, negative, not a number) draws with the editor's own.
  for (const bad of [0, -5, NaN, Infinity]) assert.equal(viewDepthRange(3000, bad).far, 50000, String(bad));
  // Control: the old rule followed the zoom (ten times the distance).
  assert.notEqual(viewDepthRange(3000, 50000).far, 3000 * 10);
});

test("typedCameraValue: a value war3map.w3c's float can't hold is refused for every field, and the cameras stay as they were", () => {
  const camera = () => ({ targetX: 1, targetY: 2, zOffset: 3, rotation: 90, angleOfAttack: 304, distance: 1650, roll: 0, fieldOfView: 70,
    farZ: 5000, nearZ: 16, dofDistance: 0, dofScale: 0, posAbsoluteZ: 0, name: "Look" });
  assert.equal(CAMERA_FIELDS.length, 13);
  for (const [key] of CAMERA_FIELDS) {
    const title = cameraFieldName(key);
    assert.ok(title && !title.includes("("), title);
    const cams = [camera(), camera()];
    const before = structuredClone(cams);
    for (const typed of ["1e39", "-1e39", "Infinity", "NaN", "", "  ", "abc"]) {
      const got = typedCameraValue(cams, cams, key, typed);
      assert.ok("refused" in got, `${key} = ${JSON.stringify(typed)} was taken`);
      assert.ok(got.refused.startsWith(`${title} must be a number`), got.refused);
      assert.deepEqual(cams, before, `${key} = ${typed} changed a camera`);
    }
    // Controls: a plain value goes through (and the float's ends where the field has no narrower range), for the cameras whose value it changes.
    const ends = CAMERA_RANGES[key] ? [] : ["3.4028234663852886e38", "-3.4028234663852886e38"];
    for (const typed of [...ends, key === "farZ" ? "6000" : "100"]) {
      const got = typedCameraValue(cams, cams, key, typed);
      assert.ok(!("refused" in got), `${key} = ${typed} was refused (control)`);
      assert.equal(got.value, Number(typed));
      assert.equal(got.changing.length, 2);
    }
    const same = typedCameraValue(cams, [cams[0]], key, String(cams[0][key]));
    assert.ok(!("refused" in same) && same.changing.length === 0, `${key}: its own value is no change`);
  }
  // A camera no longer in the list (deleted while the value was typed) isn't changed.
  const [a, b] = [camera(), camera()];
  const got = typedCameraValue([a], [a, b], "distance", "2000");
  assert.ok(!("refused" in got) && got.changing.length === 1 && got.changing[0] === a);
});

test("typedCameraValue: what the World Editor's Camera Properties would move (we-drive 2026-11-16) is refused, its own limits go through", () => {
  const camera = () => ({ targetX: 0, targetY: 0, zOffset: 0, rotation: 90, angleOfAttack: 304, distance: 1650, roll: 0, fieldOfView: 70,
    farZ: 5000, nearZ: 100 });
  const refused = (key: CameraField, typed: string, c = camera()) => {
    const got = typedCameraValue([c], [c], key, typed);
    assert.ok("refused" in got, `${key} = ${typed} was taken`);
    return got.refused;
  };
  const taken = (key: CameraField, typed: string, c = camera()) => {
    const got = typedCameraValue([c], [c], key, typed);
    assert.ok(!("refused" in got), `${key} = ${typed} was refused: ${"refused" in got ? got.refused : ""}`);
    assert.equal(got.value, Number(typed));
  };
  // [field, the refused values (editor's results), the accepted ones (the ends, and a value inside)]
  const table: [CameraField, string[], string[]][] = [
    ["distance", ["0", "-100", "0.3", "0.49", "100000.5", "1000000"], ["0.5", "1", "100000"]],
    ["rotation", ["-50", "-0.5", "360.5", "400"], ["0", "90", "360"]],
    ["angleOfAttack", ["-100", "360.5", "500"], ["0", "304", "360"]],
    ["roll", ["-1", "360.5", "500"], ["0", "180", "360"]],
    ["fieldOfView", ["0", "4.5", "120.5", "180", "200"], ["5", "70", "119.9", "120"]],
    ["zOffset", ["-4096.5", "4097", "10000000", "-10000000"], ["-4096", "-300", "4096"]],
    ["nearZ", ["-5", "9500.5", "10000000", "4999.5", "5000", "6000"], ["0", "0.5", "4999", "100"]],
    ["farZ", ["0", "1", "10", "50", "-50", "100.5", "100", "100000.5", "10000000"], ["101", "5000", "100000"]],
    // we-drive 2026-11-18 (branch we-compare-4): DoF Distance 0 to 10000, DoF Scale 0 to 1000, Pos Absolute Z ±4096.
    ["dofDistance", ["-100", "-0.5", "10000.5", "10000000"], ["0", "0.3", "10000"]],
    ["dofScale", ["-5", "1000.5", "10000000"], ["0", "0.25", "1000"]],
    ["posAbsoluteZ", ["-4096.5", "4097", "123456", "-10000000"], ["-4096", "-300", "4096"]],
  ];
  for (const [key, bad, good] of table) {
    for (const typed of bad) refused(key, typed);
    for (const typed of good) taken(key, typed);
  }
  // The gap between near and far: far 150 with near 149 and near 100 with far 101 stay, a gap under 1 doesn't.
  taken("farZ", "150", { ...camera(), nearZ: 149 });
  refused("farZ", "150", { ...camera(), nearZ: 149.5 });
  taken("nearZ", "4999", camera());
  assert.match(refused("nearZ", "5000"), /below the far clipping \(5000\)/);
  assert.match(refused("farZ", "101", { ...camera(), nearZ: 100.5 }), /above the near clipping \(100.5\)/);
  assert.match(refused("distance", "0"), /must be from 0\.5 to 100000\./);
  // A camera that already holds an out-of-range value keeps it: typing its own value is no change, no refusal.
  const odd = { ...camera(), distance: 0, fieldOfView: 200 };
  const same = typedCameraValue([odd], [odd], "distance", "0");
  assert.ok(!("refused" in same) && same.changing.length === 0);
});

test("typedCameraValue agrees with every Camera Properties value recorded from the World Editor (camera-region-limits-we.json)", () => {
  const rec = JSON.parse(readFixture("we-specs", "camera-region-limits-we.json")) as { cameras: { field: CameraField; typed: number; we: number; moved?: boolean }[] };
  assert.equal(rec.cameras.length, 51, "the recording's rows");
  // Every row names a field Studio has, and the recording covers the fields it can type (not targetX/targetY).
  for (const row of rec.cameras) assert.ok(CAMERA_FIELDS.some(([k]) => k === row.field), `unknown field ${row.field}`);
  assert.deepEqual([...new Set(rec.cameras.map((r) => r.field))].sort(),
    ["angleOfAttack", "distance", "dofDistance", "dofScale", "farZ", "fieldOfView", "nearZ", "posAbsoluteZ", "roll", "rotation", "zOffset"]);
  let kept = 0, changed = 0;
  for (const row of rec.cameras) {
    const c = { targetX: 0, targetY: 0, zOffset: 1, rotation: 91, angleOfAttack: 305, distance: 1650, roll: 1, fieldOfView: 71, farZ: 5000, nearZ: 100, dofDistance: 1, dofScale: 1, posAbsoluteZ: 1 };
    const got = typedCameraValue([c], [c], row.field, String(row.typed));
    const editorKept = row.we === row.typed && !row.moved;
    if (editorKept) { kept++; assert.ok(!("refused" in got), `${row.field} = ${row.typed}: the editor kept it, Studio refused: ${"refused" in got ? got.refused : ""}`); }
    else { changed++; assert.ok("refused" in got, `${row.field} = ${row.typed}: the editor changed it (to ${row.we}), Studio took it`); }
  }
  assert.deepEqual({ kept, changed }, { kept: 15, changed: 36 });
});

// The World Editor's own cameras from one view (we-drive 2026-11-26, SD, a flat map): Create Camera, then Create Free Camera.
const normalView = { targetX: 500, targetY: 300, zOffset: 0, rotation: 45, angleOfAttack: 320, distance: 1800 };
const flat = () => 0;
const near = (got: number, want: number, what: string, by = 0.03) => assert.ok(Math.abs(got - want) <= by, `${what}: ${got}, want ${want}`);

test("freeCameraAt: a free camera stands at the view's eye, its target one unit ahead, as the World Editor makes it", () => {
  const f = freeCameraAt(normalView, flat);
  near(f.targetX, -474.47357, "X");
  near(f.targetY, -674.4736, "Y");
  near(f.zOffset, 1156.3751, "Z");
  near(f.posAbsoluteZ, 1157.018, "Pos Absolute Z");
  assert.equal(f.distance, 1);
});

test("freeCameraAt: Z is the target's height itself, whatever the ground; a free camera made from itself stays", () => {
  const hill = (x: number) => (x < 0 ? 200 : 0);
  // A view's own Z offset counts from the ground under its target (here 0).
  const f = freeCameraAt(normalView, hill);
  near(f.posAbsoluteZ, 1157.018, "Pos Absolute Z");
  near(f.zOffset, 1156.3751, "Z, over raised ground too");
  const again = freeCameraAt({ ...normalView, ...f, trailer: 1 }, hill);
  for (const k of ["targetX", "targetY", "zOffset", "posAbsoluteZ"] as const) near(again[k], f[k], k, 1e-6);
  // Looking through it and drawing it start from the same eye, over raised ground too.
  const free = { ...normalView, ...f, fieldOfView: 60, trailer: 1 };
  const eye = sightPoint(free, hill, 0);
  near(eye[2], f.posAbsoluteZ, "eye", 1e-6);
  eye.forEach((v, i) => near(sightPoint(lookCamera(free, hill), hill, 0)[i], v, `looked through from ${i}`, 1e-6));
  [free.targetX, free.targetY, free.zOffset].forEach((v, i) => near(markerHandles(free, hill)!.target[i], v, `drawn at ${i}`, 1e-6));
});

test("lookCamera: a free camera is looked through from farther along its sight: the same eye, a target to turn round", () => {
  const free = { ...normalView, ...freeCameraAt(normalView, flat), trailer: 1 };
  const look = lookCamera(free, flat);
  assert.equal(look.distance, FREE_LOOK_DISTANCE);
  sightPoint(free, flat, 0).forEach((v, i) => near(sightPoint(look, flat, 0)[i], v, `eye ${i}`, 1e-6));
  const normal = { ...normalView, trailer: 0 };
  assert.equal(lookCamera(normal, flat), normal);
});

test("a free camera's marker has one size, its arrow ending at the camera, whatever its distance of 1", () => {
  const free = { ...normalView, ...freeCameraAt(normalView, flat), fieldOfView: 60, trailer: 1 };
  const m = markerCamera(free, flat);
  assert.equal(m.distance, FREE_MARKER_DISTANCE);
  // The selection circle's radius, 0.096 of the marker's distance: 36.8 on the World Editor's picture.
  near(0.096 * m.distance, 36.8, "radius", 0.1);
  const hands = markerHandles(free, flat)!;
  const target = [free.targetX, free.targetY, free.zOffset];
  target.forEach((v, i) => near(hands.target[i], v, `the arrow's tip at the camera ${i}`, 1e-6));
  near(Math.hypot(...hands.back.map((v, i) => v - target[i])), 0.365 * FREE_MARKER_DISTANCE, "the model's length", 1e-6);
  assert.ok(cameraMarkers([free], flat).length > 0);
});

test("freeCameraAt: heights past a camera's range stop at it, X and Y as they are, as the World Editor writes them", () => {
  // From the editor's view of distance 5000 (angle of attack 304) at 0, 0: the eye 4145 up.
  const f = freeCameraAt({ targetX: 0, targetY: 0, zOffset: 0, rotation: 90, angleOfAttack: 304, distance: 5000 }, flat);
  near(f.targetY, -2795.4055, "Y");
  assert.equal(f.zOffset, 4096);
  assert.equal(f.posAbsoluteZ, 4096);
});

test("viewDepthRange: a camera's own near clipping replaces the distance's guess, short of the far plane", () => {
  assert.deepEqual(viewDepthRange(3000, 50000, 16), { near: 16, far: 50000 });
  assert.deepEqual(viewDepthRange(3000, 400, 1000), { near: 100, far: 400 });
  for (const bad of [0, -3, NaN, null, undefined]) assert.deepEqual(viewDepthRange(3000, 50000, bad), viewDepthRange(3000, 50000), String(bad));
});

test("levelAxes: the up direction stands square to the line of sight with Z up, a view straight down keeps X's side", () => {
  const level = levelAxes([1, 0, 0]);
  assert.deepEqual(level.up.map((v) => Math.round(v * 1e6) / 1e6 + 0), [0, 0, 1]);
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const f = [0.3, 0.5, -0.8].map((v) => v / Math.hypot(0.3, 0.5, 0.8)) as [number, number, number];
  const t = levelAxes(f);
  assert.ok(Math.abs(dot(t.up, t.right)) < 1e-9);
  assert.ok(Math.abs(dot(t.up, f)) < 1e-9, "up stays square to the line of sight");
  assert.ok(t.up[2] > 0, "up is up");
});

// The editor's picture with a roll (we-drive 2026-11-29): the start location's ring, 175.4 px above the point the camera
// target shows at ((591.5, 325) of the 1184 x 844 view), stood at (501.5, 173.8) with roll 30, (409.6, 323.9) with 90,
// (591.3, 500.4) with 180 and (682.6, 174.4) with 330 (-30).
test("rollPoint: a positive roll turns the picture's top to the left about the point the target shows at, as the World Editor's", () => {
  const W = 1184, H = 844, aspect = W / H, row = 325, pivotY = 1 - (2 * row) / H;
  const toNdc = (px: number, py: number): [number, number] => [(px / W) * 2 - 1, 1 - (py / H) * 2];
  const toPx = ([x, y]: [number, number]): [number, number] => [((x + 1) / 2) * W, ((1 - y) / 2) * H];
  const ring = toNdc(591.7, 149.6);
  const at = (roll: number) => toPx(rollPoint(ring[0], ring[1], (roll * Math.PI) / 180, aspect, pivotY));
  for (const [roll, x, y] of [[30, 501.5, 173.8], [90, 409.6, 323.9], [180, 591.3, 500.4], [-30, 682.6, 174.4]] as const) {
    const [px, py] = at(roll);
    assert.ok(Math.hypot(px - x, py - y) < 8, `roll ${roll}: (${px.toFixed(1)}, ${py.toFixed(1)}) for the editor's (${x}, ${y})`);
  }
  assert.ok(at(30)[0] < 591.7 && at(-30)[0] > 591.7, "positive: to the left");
  // The point it turns about stays, and no roll changes nothing.
  const pivot: [number, number] = [0, pivotY];
  const stays = rollPoint(pivot[0], pivot[1], 1.2, aspect, pivotY);
  assert.ok(Math.abs(stays[0]) < 1e-12 && Math.abs(stays[1] - pivotY) < 1e-12);
  assert.deepEqual(rollPoint(0.3, -0.4, 0, aspect, pivotY), [0.3, -0.4]);
  assert.deepEqual(rollPoint(0.3, -0.4, Number.NaN, aspect, pivotY), [0.3, -0.4], "no number: no roll");
  // Turning back gives the point.
  const back = unrollPoint(...rollPoint(0.3, -0.4, 0.7, aspect, pivotY), 0.7, aspect, pivotY);
  assert.ok(Math.abs(back[0] - 0.3) < 1e-12 && Math.abs(back[1] + 0.4) < 1e-12);
  // A rigid turn: distances in pixels are kept.
  const a = toPx(rollPoint(-0.5, 0.2, 0.6, aspect, pivotY)), b = toPx(rollPoint(0.4, -0.7, 0.6, aspect, pivotY));
  const a0 = toPx([-0.5, 0.2]), b0 = toPx([0.4, -0.7]);
  assert.ok(Math.abs(Math.hypot(a[0] - b[0], a[1] - b[1]) - Math.hypot(a0[0] - b0[0], a0[1] - b0[1])) < 1e-6);
});

test("rollMatrix does rollPoint on clip coordinates (x and y over w)", () => {
  const aspect = 1.4, pivotY = 0.3, roll = 0.8, w = 5;
  const m = rollMatrix(roll, aspect, pivotY);
  const x = 0.35, y = -0.2, z = 0.4;
  const clip = [x * w, y * w, z * w, w];
  const out = [0, 1, 2, 3].map((r) => m[r] * clip[0] + m[4 + r] * clip[1] + m[8 + r] * clip[2] + m[12 + r] * clip[3]);
  const [rx, ry] = rollPoint(x, y, roll, aspect, pivotY);
  assert.ok(Math.abs(out[0] / out[3] - rx) < 1e-5 && Math.abs(out[1] / out[3] - ry) < 1e-5);
  assert.ok(Math.abs(out[2] - clip[2]) < 1e-6 && Math.abs(out[3] - w) < 1e-6, "depth and w stay");
  assert.deepEqual([...rollMatrix(0, aspect, pivotY)], [...rollMatrix(Number.NaN, aspect, pivotY)]);
});

test("lensMatrix does lensPoint on clip coordinates; unlensPoint undoes it; no lens leaves the point", () => {
  const lens = { sx: 1.0446, sy: 1, cx: 0, cy: 0.2296 }, w = 4;
  const m = lensMatrix(lens);
  const x = -0.6, y = 0.45, z = 0.3;
  const out = [0, 1, 2, 3].map((r) => m[r] * x * w + m[4 + r] * y * w + m[8 + r] * z * w + m[12 + r] * w);
  const [lx, ly] = lensPoint(x, y, lens);
  assert.ok(Math.abs(out[0] / out[3] - lx) < 1e-6 && Math.abs(out[1] / out[3] - ly) < 1e-6);
  assert.ok(Math.abs(lx - (x * 1.0446)) < 1e-9 && Math.abs(ly - (y + 0.2296)) < 1e-9, "scaled, then moved");
  assert.ok(Math.abs(out[2] - z * w) < 1e-6 && Math.abs(out[3] - w) < 1e-6, "depth and w stay");
  const [ux, uy] = unlensPoint(lx, ly, lens);
  assert.ok(Math.abs(ux - x) < 1e-9 && Math.abs(uy - y) < 1e-9);
  assert.deepEqual(lensPoint(x, y, null), [x, y]);
  assert.deepEqual(unlensPoint(x, y, null), [x, y]);
  assert.ok(validLens(lens));
  for (const bad of [null, undefined, { ...lens, sx: 0 }, { ...lens, cy: Number.NaN }, { ...lens, sy: Infinity }]) assert.equal(validLens(bad), false);
});

test("ViewClipping.moveFar: a drag of Adjust Clipping adds to the far clipping, kept within 101 and 100000", () => {
  const clip = new ViewClipping();
  clip.moveFar(126);
  assert.equal(clip.current().farZ, 50126);
  clip.moveFar(-252);
  assert.equal(clip.current().farZ, 49874);
  assert.equal(clip.current().nearZ, EDITOR_VIEW_CLIP.nearZ, "the near clipping stays");
  clip.moveFar(1e9);
  assert.equal(clip.current().farZ, FAR_CLIP.max);
  clip.moveFar(-1e9);
  assert.equal(clip.current().farZ, FAR_CLIP.min);
  clip.moveFar(Number.NaN);
  assert.equal(clip.current().farZ, FAR_CLIP.min, "no number, no change");
});
