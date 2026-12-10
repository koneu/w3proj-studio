import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { FieldMeta, KindData } from "../../lib/objects/metadata";
import { parseTooltip, type TooltipRef } from "../../lib/text/tooltip";
import { referencedValue } from "./tooltiprefs";

const field = (id: string, name: string, repeat: number, data = 0): FieldMeta => ({ id, field: name, repeat, label: name, category: "", type: "real", valueType: "real", slk: "AbilityData", index: 0, data, sort: "", use: {} });
const FIELDS = [field("Hbz1", "Data", 3, 1), field("acdn", "Cool", 3), field("anam", "Name", 0)];
const kd = {
  baseIds: ["AHbz"],
  fieldsFor: () => FIELDS,
  defaultValue: (_b: string, f: FieldMeta, level: number) => (f.id === "Hbz1" ? String(level * 10) : f.id === "anam" ? "Blizzard" : undefined),
} as unknown as KindData;
const ref = (text: string): TooltipRef => {
  let got: TooltipRef | undefined;
  parseTooltip(text, (r) => { got = r; return 1; });
  return got!;
};
const str = (v: unknown) => (v === "TRIGSTR_001" ? "Frost" : null);

describe("referencedValue", () => {
  const data = {
    custom: [{ id: "A000", base: "AHbz", mods: [{ field: "Hbz1", type: "real" as const, level: 2, value: 77 }, { field: "anam", type: "string" as const, value: "TRIGSTR_001" }] }],
    original: [{ base: "AHbz", mods: [{ field: "acdn", type: "real" as const, level: 1, value: 9 }] }],
  };
  it("takes the object's own modification first", () => {
    assert.equal(referencedValue(ref("<A000,DataA2>"), data, kd, str), 77);
  });
  it("falls back to the game's value, level 1 without a number", () => {
    assert.equal(referencedValue(ref("<A000,DataA3>"), data, kd, str), "30");
    assert.equal(referencedValue(ref("<A000,DataA>"), data, kd, str), "10");
  });
  it("reads what the map changes of the base object, and a game object by its own id", () => {
    assert.equal(referencedValue(ref("<A000,Cool1>"), data, kd, str), 9);
    assert.equal(referencedValue(ref("<AHbz,DataA2>"), data, kd, str), "20");
  });
  it("shows a string through the string table", () => {
    assert.equal(referencedValue(ref("<A000,Name>"), data, kd, str), "Frost");
  });
  it("answers nothing for an unknown object or field", () => {
    assert.equal(referencedValue(ref("<A999,DataA1>"), data, kd, str), undefined);
    assert.equal(referencedValue(ref("<A000,Nope1>"), data, kd, str), undefined);
  });
});
