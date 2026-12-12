// The view's camera as the timeline's fields and back (cinematicview.ts), and the view the Camera Editor makes of a camera.

import assert from "node:assert/strict";
import { test } from "node:test";
import { stateOfView, viewOfState } from "./cinematicview";
import type { CamState } from "../../lib/triggers/cinematic";

const ground = (x: number, y: number) => 100 + x / 10 + y / 20;

test("a camera state to the view and back keeps every field", () => {
  const s: CamState = { x: 300, y: -200, z: 40, distance: 1800, angleOfAttack: 304, rotation: 120, fieldOfView: 70, roll: 15, farZ: 5000 };
  const v = viewOfState(s, 16 / 9, ground);
  assert.deepEqual(v.target, [300, -200, ground(300, -200) + 40]);
  assert.equal(v.distance, 1800);
  const back = stateOfView(v, 16 / 9, ground, 5000);
  for (const k of Object.keys(s) as (keyof CamState)[]) assert.ok(Math.abs(back[k] - s[k]) < 1e-6, `${k}: ${back[k]} is not ${s[k]}`);
});

test("the view's yaw and pitch point from the target to the eye, as the Camera Editor's view of a camera", () => {
  const v = viewOfState({ x: 0, y: 0, z: 0, distance: 1000, angleOfAttack: 304, rotation: 90, fieldOfView: 70, roll: 0, farZ: 1 }, 4 / 3, ground);
  assert.ok(Math.abs(v.yaw - (90 + 180) * Math.PI / 180) < 1e-9);
  assert.ok(Math.abs(v.pitch - 56 * Math.PI / 180) < 1e-9);
});
