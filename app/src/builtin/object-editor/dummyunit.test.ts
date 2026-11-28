import assert from "node:assert/strict";
import { test } from "node:test";
import { DUMMY_FIELDS, dummyFieldsFor } from "./dummyunit";

test("the dummy preset: the game's dummy-unit values, each field once, those a base lacks named", () => {
  const ids = DUMMY_FIELDS.map((f) => f.field);
  assert.equal(new Set(ids).size, ids.length);
  const v = Object.fromEntries(DUMMY_FIELDS.map((f) => [f.field, f.value]));
  assert.deepEqual([v.umdl, v.uabi, v.umvt, v.ufoo, v.ucol, v.utar], ["Doodads\\Cinematic\\Empty\\Empty.mdl", "Aloc", "fly", 0, 0, "invulnerable"]);
  const some = dummyFieldsFor(new Set(["uabi", "umdl", "uhpm"]));
  assert.deepEqual(some.set.map((f) => f.field), ["umdl", "uabi"]);
  assert.equal(some.missing.length, ids.length - 2);
});
