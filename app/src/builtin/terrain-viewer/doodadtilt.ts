// A doodad's Roll and Pitch and its lights: the 3.0 fields of war3map.doo version 13 that the World Editor's Doodad
// Properties edit (crates/w3proj/formats/doodads.json, top). The codec keeps them as u32s: `trailer` is [placement id,
// Roll, Pitch], the two angles the bits of 32-bit floats in radians (15 and 30 degrees typed gave 0.2618 and 0.5236);
// `extras` holds one block of nine u32s per light: [the model light's index, Casts Shadows 0/1, Color ARGB, then as
// float bits Intensity, Shadow Start, Shadow End, Quadratic, Linear Falloff and Damping], the last three the dialog's
// value times 0.0001, 0.01 and 0.000001 in 32-bit floats (3 typed gave 966609233, one below 0.0003's bits).
//
// Drawn as the game turns a model (BlzSetSpecialEffectOrientation's yaw, pitch, roll): about the world's z by the
// facing, then about the model's y by the pitch, then about its x by the roll, each the right-handed way (a positive
// pitch dips the model's front, +x, down). An edit here changes only the field edited: the placement id and every
// other dword stay as they were.

/** A u32's bits as a 32-bit float. */
export function f32OfBits(u: number): number {
  const v = new DataView(new ArrayBuffer(4));
  v.setUint32(0, u >>> 0, true);
  return v.getFloat32(0, true);
}

/** A number as the u32 bits of the 32-bit float nearest it. */
export function bitsOfF32(f: number): number {
  const v = new DataView(new ArrayBuffer(4));
  v.setFloat32(0, f, true);
  return v.getUint32(0, true);
}

/** Whether `v` is a v13 doodad's trailer: three u32s (placement id, Roll, Pitch). */
export const isTiltTrailer = (v: unknown): v is number[] =>
  Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= 0xffffffff);

/** A doodad's Roll and Pitch in radians, or null when its file has none (a version before 13, units). A value that
 *  isn't a finite float counts as 0 for drawing. */
export function tiltOf(entry: object): { roll: number; pitch: number } | null {
  const t = (entry as { trailer?: unknown }).trailer;
  if (!isTiltTrailer(t)) return null;
  const fin = (u: number) => { const f = f32OfBits(u); return Number.isFinite(f) ? f : 0; };
  return { roll: fin(t[1]), pitch: fin(t[2]) };
}

/** The trailer with Roll (`which` "roll") or Pitch set to `radians`; the placement id and the other angle as they were. */
export function withTilt(trailer: readonly number[], which: "roll" | "pitch", radians: number): number[] {
  const out = [...trailer];
  out[which === "roll" ? 1 : 2] = bitsOfF32(radians);
  return out;
}

/** Degrees (the dialog's unit) to radians, and back for showing (rounded to 4 places: a float's noise isn't shown). */
export const toRadians = (deg: number) => (deg * Math.PI) / 180;
export const toDegrees = (rad: number) => Math.round(((rad * 180) / Math.PI) * 1e4) / 1e4;

/** The rotation of a placed model, column-major 3×3 (columns: where its x, y and z axes point): Rz(yaw)·Ry(pitch)·Rx(roll). */
export function tiltRotation(yaw: number, pitch: number, roll: number): [number, number, number, number, number, number, number, number, number] {
  const cz = Math.cos(yaw), sz = Math.sin(yaw), cy = Math.cos(pitch), sy = Math.sin(pitch), cx = Math.cos(roll), sx = Math.sin(roll);
  return [
    cz * cy, sz * cy, -sy,
    cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx,
    cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx,
  ];
}

/** A light's fields as the Lights tab shows them. */
export type LightKey = "shadows" | "color" | "intensity" | "shadowStart" | "shadowEnd" | "quadratic" | "linear" | "damping";
export const LIGHT_KEYS: readonly LightKey[] = ["shadows", "color", "intensity", "shadowStart", "shadowEnd", "quadratic", "linear", "damping"];

/** Where each field is in a light's block, and the factor between the dialog's value and the stored float (none: a
 *  whole number as it is). */
const LIGHT_SLOTS: Record<LightKey, { at: number; scale?: number }> = {
  shadows: { at: 1 }, color: { at: 2 }, intensity: { at: 3, scale: 1 }, shadowStart: { at: 4, scale: 1 }, shadowEnd: { at: 5, scale: 1 },
  quadratic: { at: 6, scale: 0.0001 }, linear: { at: 7, scale: 0.01 }, damping: { at: 8, scale: 0.000001 },
};

/** Whether `v` is a light block: nine u32s. */
export const isLightBlock = (v: unknown): v is number[] =>
  Array.isArray(v) && v.length === 9 && v.every((x) => typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= 0xffffffff);

/** A dialog value shown without a float's noise (0.0003 / 0.0001 shows 3, not 2.9999998). */
const shown = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(7)) : v);

/** One field of a light block as the dialog shows it: Casts Shadows 0/1, the colour as its ARGB number, the rest as
 *  numbers in the dialog's units. */
export function lightValue(block: readonly number[], key: LightKey): number {
  const { at, scale } = LIGHT_SLOTS[key];
  if (scale === undefined) return block[at] >>> 0;
  return shown(f32OfBits(block[at]) / scale);
}

/** Why `value` can't be stored in a light's field `key`, or null. */
export function checkLightValue(key: LightKey, value: number): string | null {
  if (key === "shadows") return value === 0 || value === 1 ? null : "Casts Shadows is on (1) or off (0).";
  if (key === "color") return Number.isInteger(value) && value >= 0 && value <= 0xffffffff ? null : "A colour is an ARGB number from 0 to 0xFFFFFFFF.";
  const stored = Math.fround(value * Math.fround(LIGHT_SLOTS[key].scale!));
  return Number.isFinite(value) && Number.isFinite(stored) ? null : "A light's value is a number a 32-bit float holds.";
}

/** The block with field `key` set to `value` (checked first: checkLightValue); every other dword as it was. */
export function withLightValue(block: readonly number[], key: LightKey, value: number): number[] {
  const out = [...block];
  const { at, scale } = LIGHT_SLOTS[key];
  // The editor's float product: the typed value times the scale as a 32-bit float, rounded to one.
  out[at] = scale === undefined ? value >>> 0 : bitsOfF32(Math.fround(value * Math.fround(scale)));
  return out;
}
