import assert from "node:assert/strict";
import { test } from "node:test";
import { bitsOfF32, f32OfBits, lightValue, tiltOf, tiltRotation, toRadians, withLightValue, withTilt } from "./doodadtilt";
import { placement, type Placed } from "./objects";
import { applyChange, checkChange, commonFields, fieldsFor, propSnapshot, restoreProps, type TypeFacts } from "./unitprops";

/** 3×3 column-major product. */
const mul = (a: number[], b: number[]) => Array.from({ length: 9 }, (_, k) => {
  const col = Math.floor(k / 3), row = k % 3;
  return a[row] * b[col * 3] + a[3 + row] * b[col * 3 + 1] + a[6 + row] * b[col * 3 + 2];
});
const rz = (a: number) => [Math.cos(a), Math.sin(a), 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 1];
const ry = (a: number) => [Math.cos(a), 0, -Math.sin(a), 0, 1, 0, Math.sin(a), 0, Math.cos(a)];
const rx = (a: number) => [1, 0, 0, 0, Math.cos(a), Math.sin(a), 0, -Math.sin(a), Math.cos(a)];
const close = (a: readonly number[], b: readonly number[], what: string) =>
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-6, `${what}[${i}]: ${v} against ${b[i]}`));

test("the rotation turns by the facing about z, then the pitch about the model's y, then the roll about its x", () => {
  for (const [yaw, pitch, roll] of [[0, 0, 0], [0.7, 0, 0], [0, 0.4, 0], [0, 0, 0.3], [1.1, -0.5, 2.2], [4, 0.2618, 0.5236]]) {
    close(tiltRotation(yaw, pitch, roll), mul(mul(rz(yaw), ry(pitch)), rx(roll)), `${yaw} ${pitch} ${roll}`);
  }
  // Right-handed: a pitch of 90° points the model's front (+x) down, a roll of 90° its left side (+y) up.
  const p = tiltRotation(0, Math.PI / 2, 0);
  close(p.slice(0, 3), [0, 0, -1], "front after pitch");
  const r = tiltRotation(0, 0, Math.PI / 2);
  close(r.slice(3, 6), [0, 0, 1], "left side after roll");
  // Facing 90° first: the pitch tips the model along its own facing (+y in the world), not along the world's x.
  close(tiltRotation(Math.PI / 2, Math.PI / 2, 0).slice(0, 3), [0, 0, -1], "front after facing and pitch");
  close(tiltRotation(Math.PI / 2, Math.PI / 2, 0).slice(3, 6), [-1, 0, 0], "side after facing and pitch");
});

const doodad = (more: Record<string, unknown> = {}): Placed => ({
  id: "LOlp", variation: 0, position: [32, 64, 8], angle: 1, scale: [1, 2, 3],
  ...({ skinId: "LOlp", preFlags: 0xffffffff, flags: 2, life: 100, itemTable: -1, itemSets: [], editorId: 0xffffffff, trailer: [7, 0, 0], extras: [] }),
  ...more,
} as unknown as Placed);

test("placement turns a v13 doodad by its Roll and Pitch; one without them (and a unit's two-value trailer) only by its facing", () => {
  const roll = 0.5, pitch = 0.25;
  const tilted = doodad({ trailer: [7, bitsOfF32(roll), bitsOfF32(pitch)] });
  const m = placement(tilted, 1);
  const r = tiltRotation(1, Math.fround(pitch), Math.fround(roll));
  close([...m.slice(0, 3), ...m.slice(4, 7), ...m.slice(8, 11)], [r[0], r[1], r[2], r[3] * 2, r[4] * 2, r[5] * 2, r[6] * 3, r[7] * 3, r[8] * 3], "tilted");
  close([...m.slice(12, 16)], [32, 64, 8, 1], "place");
  // Control: the same doodad untilted is the facing alone, the matrix the view always drew.
  const c = Math.cos(1), s = Math.sin(1);
  const flat = [c, s, 0, 0, -s * 2, c * 2, 0, 0, 0, 0, 3, 0, 32, 64, 8, 1];
  close([...placement(doodad(), 1)], flat, "untilted");
  close([...placement(doodad({ trailer: [0, bitsOfF32(roll)] }), 1)], flat, "two-value trailer");
  assert.notDeepEqual([...m], [...placement(doodad(), 1)], "the tilt shows");
  // A stored angle that isn't a float (NaN bits) is drawn as 0, not as a broken matrix.
  assert.ok([...placement(doodad({ trailer: [7, 0x7fc00000, 0xffffffff] }), 1)].every(Number.isFinite));
});

const DOODAD: TypeFacts = {
  kind: "w3d", hero: false, building: false, invulnerable: false, attacks: false, acquireRange: 0, maxHp: 0, maxMana: 0,
  skills: [], toggles: [], slots: 0, goldMine: false, waygate: false, customColor: false, maxLevel: 10, levelSkip: 2,
};
// The campaign's lamp post light: index 0, no shadows, 0xffff883b, intensity 0, start 0, end 0, quadratic 0.0005, linear 0, damping 0.00001.
const LAMP = [0, 0, 0xffff883b, 0, 0, 0, bitsOfF32(0.0005), 0, bitsOfF32(0.00001)];

test("Roll, Pitch and a light's fields change only their own dwords, in the World Editor's numbers", () => {
  const e = doodad({ trailer: [41, 0, bitsOfF32(0.125)], extras: [LAMP, [...LAMP]] });
  const before = JSON.parse(JSON.stringify(e));
  assert.equal(checkChange(e, DOODAD, { field: "roll", value: 15 }), null);
  assert.ok(applyChange(e, DOODAD, { field: "roll", value: 15 }));
  // 15 degrees as the editor writes them (we-compare format-doodad-props: the f32 of 0.2618).
  assert.deepEqual((e as unknown as { trailer: number[] }).trailer, [41, 1048971922, bitsOfF32(0.125)]);
  assert.ok(applyChange(e, DOODAD, { field: "pitch", value: 30 }));
  assert.deepEqual((e as unknown as { trailer: number[] }).trailer, [41, 1048971922, bitsOfF32(30 * Math.PI / 180)]);
  assert.ok(applyChange(e, DOODAD, { field: "light", index: 1, key: "quadratic", value: 3 }));
  assert.ok(applyChange(e, DOODAD, { field: "light", index: 1, key: "intensity", value: 7 }));
  assert.ok(applyChange(e, DOODAD, { field: "light", index: 1, key: "shadows", value: 1 }));
  const extras = (e as unknown as { extras: number[][] }).extras;
  // 3 typed for Quadratic: 966609233, the editor's float product (one below 0.0003's bits).
  assert.deepEqual(extras[1], [0, 1, 0xffff883b, bitsOfF32(7), 0, 0, 966609233, 0, bitsOfF32(0.00001)]);
  assert.deepEqual(extras[0], LAMP, "the other light stays");
  // Nothing else of the entry changed.
  const after = JSON.parse(JSON.stringify(e));
  delete after.trailer; delete after.extras; delete before.trailer; delete before.extras;
  assert.deepEqual(after, before);
  // Shown back as typed.
  assert.equal(lightValue(extras[1], "quadratic"), 3);
  assert.equal(lightValue(extras[1], "damping"), 10);
  assert.equal(lightValue(extras[1], "color"), 0xffff883b);
  assert.deepEqual(tiltOf(e), { roll: f32OfBits(1048971922), pitch: Math.fround(toRadians(30)) });
  // The same value again changes nothing (no undo step).
  assert.equal(applyChange(e, DOODAD, { field: "roll", value: 15 }), false);
});

test("Roll, Pitch and lights are offered only where the file has them, and refused elsewhere", () => {
  assert.deepEqual(fieldsFor(doodad({ extras: [LAMP] }), DOODAD).filter((f) => f === "tilt" || f === "lights"), ["tilt", "lights"]);
  assert.deepEqual(fieldsFor(doodad(), DOODAD).filter((f) => f === "tilt" || f === "lights"), ["tilt"], "no lights, no Lights rows");
  // Control: a version-12 doodad (two trailer values), an older one (none), and a destructable (the dialog has none for it).
  const v12 = doodad({ trailer: [0, 0] });
  const v8 = doodad(); delete (v8 as unknown as Record<string, unknown>).trailer;
  for (const e of [v12, v8]) {
    assert.ok(!fieldsFor(e, DOODAD).includes("tilt"));
    assert.match(checkChange(e, DOODAD, { field: "roll", value: 1 }) ?? "", /no Roll and Pitch/);
  }
  assert.ok(!fieldsFor(doodad({ extras: [LAMP] }), { ...DOODAD, kind: "w3b" }).includes("tilt"));
  assert.match(checkChange(doodad(), DOODAD, { field: "light", index: 0, key: "intensity", value: 1 }) ?? "", /no light 1/);
  assert.match(checkChange(doodad({ extras: [LAMP] }), DOODAD, { field: "light", index: 0, key: "shadows", value: 2 }) ?? "", /on \(1\) or off/);
  assert.match(checkChange(doodad({ extras: [LAMP] }), DOODAD, { field: "light", index: 0, key: "intensity", value: 1e39 }) ?? "", /32-bit float/);
  assert.match(checkChange(doodad(), DOODAD, { field: "pitch", value: Number.NaN }) ?? "", /degrees/);
  // Lights are one doodad's list; Roll and Pitch go to several at once.
  const two = [{ entry: doodad({ extras: [LAMP] }), facts: DOODAD }, { entry: doodad({ extras: [LAMP] }), facts: DOODAD }];
  assert.ok(commonFields(two).includes("tilt"));
  assert.ok(!commonFields(two).includes("lights"));
  assert.ok(commonFields(two.slice(0, 1)).includes("lights"));
});

test("undo of a Roll edit puts the angle back but never an old creation number, nor takes off fields a save added", () => {
  const e = doodad({ trailer: [41, 0, 0], extras: [LAMP] });
  const before = propSnapshot(e);
  applyChange(e, DOODAD, { field: "roll", value: 15 });
  applyChange(e, DOODAD, { field: "light", index: 0, key: "intensity", value: 5 });
  // Meanwhile the creation number changed (renumbered by a save).
  (e as unknown as { trailer: number[] }).trailer[0] = 99;
  restoreProps(e, before);
  assert.deepEqual((e as unknown as { trailer: number[] }).trailer, [99, 0, 0]);
  assert.deepEqual((e as unknown as { extras: number[][] }).extras, [LAMP]);
  // A step from before a save upgraded an older doodad (no trailer, no extras in it) leaves the save's fields alone.
  const upgraded = doodad({ trailer: [5, 0, 0], extras: [LAMP] });
  const old = propSnapshot(doodad());
  delete old.trailer; delete old.extras;
  restoreProps(upgraded, old);
  assert.deepEqual((upgraded as unknown as { trailer: number[] }).trailer, [5, 0, 0]);
  assert.deepEqual((upgraded as unknown as { extras: number[][] }).extras, [LAMP]);
});

test("the helpers keep every other dword as it was", () => {
  assert.deepEqual(withTilt([3, 4, 5], "pitch", 0), [3, 4, 0]);
  assert.deepEqual(withTilt([3, 4, 5], "roll", 0.5), [3, bitsOfF32(0.5), 5]);
  assert.deepEqual(withLightValue(LAMP, "color", 0x80102030), [0, 0, 0x80102030, ...LAMP.slice(3)]);
  assert.equal(f32OfBits(bitsOfF32(0.2618)), Math.fround(0.2618));
});
