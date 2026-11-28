import assert from "node:assert/strict";
import { test } from "node:test";
import { campaignCounterpart, inheritedMod, inheritedValue, removeEmptyOverrides, setOverrideField, virtualOverride } from "./campaignoverride";
import type { EditMod, EditObject } from "./objectedit";

const campaign = () => ({
  custom: [{ base: "hfoo", id: "h000", mods: [{ field: "unam", type: "string", value: "Campaign Footman" }, { field: "usca", type: "real", value: 0.95 }] }] as EditObject[],
  original: [{ base: "hpea", mods: [{ field: "uhpm", type: "int", value: 999 }] }] as EditObject[],
});
const mod = (field: string, type: string, value: number | string): EditMod => ({ field, type, value });

test("an object of the chapter is matched to the campaign's by id, a game object by base", () => {
  const c = campaign();
  assert.equal(campaignCounterpart(c, { id: "h000", base: "hfoo" }), c.custom[0]);
  assert.equal(campaignCounterpart(c, { base: "hpea" }), c.original[0]);
  assert.equal(campaignCounterpart(c, { id: "h001", base: "hfoo" }), undefined);
  assert.equal(campaignCounterpart(c, { base: "hfoo" }), undefined);
  assert.equal(campaignCounterpart(null, { id: "h000", base: "hfoo" }), undefined);
  assert.equal(inheritedMod(c.custom[0], "usca", 0)?.value, 0.95);
  assert.equal(inheritedMod(c.custom[0], "uhpm", 0), undefined);
});

test("the first edit writes only the changed field, with the campaign's id and base", () => {
  const c = campaign();
  const o = virtualOverride(3, c.custom[0]);
  assert.deepEqual(o, { base: "hfoo", id: "h000", mods: [] });
  setOverrideField(o, c.custom[0], "usca", 0, 1.25, 0.95, () => mod("usca", "real", 1.25));
  assert.deepEqual(o, { base: "hfoo", id: "h000", mods: [{ field: "usca", type: "real", value: 1.25 }] });
  // A later edit of another field adds it; of the same field changes it. Nothing is copied from the campaign.
  setOverrideField(o, c.custom[0], "uhpm", 0, 600, 420, () => mod("uhpm", "int", 600));
  setOverrideField(o, c.custom[0], "usca", 0, 1.5, 0.95, () => mod("usca", "real", 1.5));
  assert.deepEqual(o.mods, [mod("usca", "real", 1.5), mod("uhpm", "int", 600)]);
  assert.equal(c.custom[0].mods!.length, 2, "the campaign's object isn't changed");
  assert.equal(c.custom[0].mods![1].value, 0.95);
  // Version 2 files keep the end id, as new custom objects do.
  assert.deepEqual(virtualOverride(2, c.custom[0]), { base: "hfoo", id: "h000", end: "h000", mods: [] });
  assert.deepEqual(virtualOverride(3, c.original[0]), { base: "hpea", mods: [] });
});

test("a value equal to the campaign's (or the game's) leaves no modification, and resetting drops the field", () => {
  const c = campaign();
  const o = virtualOverride(3, c.custom[0]);
  setOverrideField(o, c.custom[0], "usca", 0, 0.95, 0.95, () => mod("usca", "real", 0.95));
  assert.deepEqual(o.mods, [], "no change from the campaign's value");
  setOverrideField(o, c.custom[0], "usca", 0, 1.25, 0.95, () => mod("usca", "real", 1.25));
  setOverrideField(o, c.custom[0], "usca", 0, 0.95, 0.95, () => mod("usca", "real", 0.95));
  assert.deepEqual(o.mods, [], "set back to the campaign's value: the field is gone");
  // A field the campaign doesn't set compares with the game's value.
  setOverrideField(o, c.custom[0], "uhpm", 0, 500, 420, () => mod("uhpm", "int", 500));
  setOverrideField(o, c.custom[0], "uhpm", 0, 420, 420, () => mod("uhpm", "int", 420));
  assert.deepEqual(o.mods, []);
  // An ordinary object keeps a modification set to its inherited value, as before.
  const plain: EditObject = { base: "hfoo", id: "h777", mods: [mod("uhpm", "int", 500)] };
  setOverrideField(plain, undefined, "uhpm", 0, 420, 420, () => mod("uhpm", "int", 420));
  assert.deepEqual(plain.mods, [mod("uhpm", "int", 420)]);
});

test("an override with no field left is removed; the chapter's own objects and ones with fields stay", () => {
  const c = campaign();
  const empty: EditObject = { base: "hfoo", id: "h000", mods: [] };
  const own: EditObject = { base: "hfoo", id: "h001", mods: [] };
  const filled: EditObject = { base: "hpea", mods: [mod("uhpm", "int", 5)] };
  const emptyStd: EditObject = { base: "hpea", mods: [] };
  const file = { custom: [empty, own], original: [filled] };
  assert.deepEqual(removeEmptyOverrides(file, c), [empty]);
  assert.deepEqual(file.custom, [own]);
  assert.deepEqual(file.original, [filled]);
  const file2 = { custom: [], original: [emptyStd] };
  assert.deepEqual(removeEmptyOverrides(file2, c), [emptyStd]);
  assert.deepEqual(removeEmptyOverrides({ custom: [empty], original: [] }, null), [], "no campaign, nothing to override");
});

test("with sets, a new field goes into the first set and a found one is changed where it is", () => {
  const c = campaign();
  const o: EditObject = { base: "hfoo", id: "h000", sets: [{ flag: 0, mods: [] }, { flag: 1, mods: [mod("usca", "real", 2)] }] };
  setOverrideField(o, c.custom[0], "uhpm", 0, 600, 420, () => mod("uhpm", "int", 600));
  setOverrideField(o, c.custom[0], "usca", 0, 0.95, 0.95, () => mod("usca", "real", 0.95));
  assert.deepEqual(o.sets, [{ flag: 0, mods: [mod("uhpm", "int", 600)] }, { flag: 1, mods: [] }]);
});

test("the other fields of an override read as the campaign has them, then as the game does", () => {
  const c = campaign();
  c.custom[0].mods!.push(mod("utip", "string", "TRIGSTR_007"));
  const strings = (v: string) => (v === "TRIGSTR_007" ? "Campaign tip" : null);
  assert.equal(inheritedValue(c.custom[0], "usca", 0, strings, 1), 0.95);
  assert.equal(inheritedValue(c.custom[0], "utip", 0, strings, ""), "Campaign tip");
  assert.equal(inheritedValue(c.custom[0], "unam", 0, strings, ""), "Campaign Footman");
  assert.equal(inheritedValue(c.custom[0], "uhpm", 0, strings, 420), 420);
  assert.equal(inheritedValue(undefined, "uhpm", 0, strings, 420), 420);
});
