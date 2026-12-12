// The terrain view's camera as the cinematic timeline's fields (lib/triggers/cinematic.ts CamState) and back: the same
// conversion the Camera Editor makes to look through a camera object (terrain-cameras toView), and its inverse.

import type { TerrainView } from "../../extensions/services";
import { horizontalFov, verticalFov } from "../../lib/terrain/camerafov";
import type { CamState } from "../../lib/triggers/cinematic";

const RAD = Math.PI / 180;
const wrap = (a: number) => ((a % 360) + 360) % 360;

/** The view that looks as the camera `s` does (roll in radians; the far clip isn't part of a view). */
export function viewOfState(s: CamState, aspect: number, ground: (x: number, y: number) => number): TerrainView {
  // The game camera looks along rotation and angle of attack; the view's yaw and pitch point the other way.
  return {
    target: [s.x, s.y, ground(s.x, s.y) + s.z],
    yaw: (s.rotation + 180) * RAD,
    pitch: -((wrap(s.angleOfAttack) + 180) % 360 - 180) * RAD,
    distance: s.distance,
    fov: verticalFov(s.fieldOfView * RAD, aspect),
    roll: s.roll * RAD,
  };
}

/** The camera fields the view `v` has (the inverse of viewOfState); `farZ` is the view's own. */
export function stateOfView(v: { target: readonly number[]; yaw: number; pitch: number; distance: number; fov: number; roll?: number }, aspect: number,
  ground: (x: number, y: number) => number, farZ: number): CamState {
  const a = -v.pitch / RAD;
  return {
    x: v.target[0], y: v.target[1], z: v.target[2] - ground(v.target[0], v.target[1]),
    distance: v.distance,
    angleOfAttack: a < 0 ? a + 360 : a,
    rotation: wrap(v.yaw / RAD - 180),
    fieldOfView: horizontalFov(v.fov, aspect) / RAD,
    roll: (v.roll ?? 0) / RAD,
    farZ,
  };
}
