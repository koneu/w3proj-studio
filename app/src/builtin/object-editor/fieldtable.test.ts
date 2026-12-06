import assert from "node:assert/strict";
import { test } from "node:test";
import type { FieldMeta } from "../../lib/objects/metadata";
import {
  boolNote, boxValue, commonFields, effectiveText, fieldLevels, fieldMatches, fieldTooltip, findMod, hiddenByToggles, levelsNote, levelsOf, mixedPlaceholder,
  mixedShown, multiRowClass, newMod, noFieldsText, overRange, parseValue, pasteRefusal, rawAdd, rawKind, removeMod, resetTitle, rowClass, rowValue, sharesValue, valueClass,
} from "./fieldtable";
import type { Mod, Obj } from "./objectlist";

const meta = (over: Partial<FieldMeta> = {}): FieldMeta => ({ id: "uhpm", label: "Hit Points", category: "stats", type: "int", valueType: "int", repeat: 0, data: 0, slk: "UnitBalance", field: "HP", ...over }) as FieldMeta;
const mod = (field: string, value: number | string, level?: number): Mod => ({ field, type: typeof value === "string" ? "string" : "int", value, ...(level === undefined ? {} : { level }) });

test("findMod matches the field and the level (an unset level is 0) in any set", () => {
  const o: Obj = { base: "hfoo", sets: [{ flag: 0, mods: [mod("a", 1)] }, { flag: 1, mods: [mod("a", 2, 2), mod("b", 3)] }] };
  assert.equal(findMod(o, "a", 0)?.m.value, 1);
  assert.equal(findMod(o, "a", 2)?.m.value, 2);
  assert.equal(findMod(o, "a", 1), null);
  assert.equal(findMod(o, "b", 0)?.mods, o.sets![1].mods);
});

test("removeMod takes the found modification out of its own list", () => {
  const o: Obj = { base: "hfoo", mods: [mod("a", 1), mod("b", 2)] };
  removeMod(findMod(o, "a", 0)!);
  assert.deepEqual(o.mods!.map((m) => m.field), ["b"]);
});

test("level count: own field, else the campaign's, else the base's, at least 1", () => {
  assert.equal(levelsOf(3, 5, 7), 3);
  assert.equal(levelsOf(undefined, 5, 7), 5);
  assert.equal(levelsOf(undefined, undefined, 7), 7);
  assert.equal(levelsOf(0, undefined, 7), 1);
  assert.equal(levelsOf("x", undefined, 7), 1);
});

test("a field shows its modification, else the inherited value, else nothing", () => {
  assert.equal(effectiveText({ m: mod("a", 5) }, 9), "5");
  assert.equal(effectiveText(null, 9), "9");
  assert.equal(effectiveText(null, undefined), "");
  assert.equal(rowValue({ m: mod("a", 5) }, 9, "int"), 5);
  assert.equal(rowValue(null, 9, "int"), 9);
  assert.equal(rowValue(null, undefined, "int"), 0);
  assert.equal(rowValue(null, undefined, "string"), "");
});

test("a new modification carries level and data only where the kind has them", () => {
  const f = meta({ data: 2 });
  assert.deepEqual(newMod(f, 0, 5, false), { field: "uhpm", type: "int", value: 5 });
  assert.deepEqual(newMod(f, 3, 5, false), { field: "uhpm", type: "int", value: 5, level: 3 });
  assert.deepEqual(newMod(f, 0, 5, true), { field: "uhpm", type: "int", value: 5, level: 0, data: 2 });
});

test("a value past the field's range is flagged, only if the map sets it", () => {
  const f = meta({ range: { min: 1, max: 10 } } as never);
  assert.equal(overRange({ m: mod("uhpm", 11) }, f), true);
  assert.equal(overRange({ m: mod("uhpm", 0) }, f), true);
  assert.equal(overRange({ m: mod("uhpm", 5) }, f), false);
  assert.equal(overRange(null, f), false);
});

test("row marks: modified rows, rows past a limit, the multi-selection's own", () => {
  assert.equal(rowClass(true, false), "tr");
  assert.equal(rowClass(false, false), "tr.modified");
  assert.equal(rowClass(false, true), "tr.modified.obj-over");
  assert.equal(rowClass(true, true), "tr.obj-over");
  assert.equal(multiRowClass(false, false), "tr");
  assert.equal(multiRowClass(true, true), "tr.modified.obj-over");
});

test("texts of a row: tooltip, reset button, raw kind, level note", () => {
  assert.equal(fieldTooltip(meta()), "stats · int · UnitBalance.HP");
  assert.equal(fieldTooltip(meta({ slk: "" })), "stats · int");
  assert.equal(resetTitle(5, false), "Reset to inherited value: 5");
  assert.equal(resetTitle(5, true), "Reset to the campaign's value: 5");
  assert.equal(resetTitle(undefined, true), "Remove modification");
  assert.equal(rawKind(mod("a", 1)), "int");
  assert.equal(rawKind(mod("a", 1, 2)), "int · lvl 2");
  assert.equal(levelsNote(1), "1 level");
  assert.equal(levelsNote(3), "3 levels");
});

test("parseValue: strings as typed, numbers only when whole for int, never empty or NaN, refusals are null", () => {
  assert.equal(parseValue("string", "", false), "");
  assert.equal(parseValue("string", " a ", false), " a ");
  assert.equal(parseValue("string", "a\u0000b", false), null);
  assert.equal(parseValue("string", "a\u{10FF00}b", false), null);
  assert.equal(parseValue("int", "12", false), 12);
  assert.equal(parseValue("int", "1.5", false), null);
  assert.equal(parseValue("int", "", false), null);
  assert.equal(parseValue("int", "  ", false), null);
  assert.equal(parseValue("real", "1.5", false), 1.5);
  assert.equal(parseValue("real", "abc", false), null);
  assert.equal(parseValue("int", "2147483648", false), null);
});

test("value boxes: empty when the selection differs, strings through show, the mixed hint lists four values", () => {
  const up = (s: string) => s.toUpperCase();
  assert.equal(boxValue("string", "ab", false, up), "AB");
  assert.equal(boxValue("int", 7, false, up), "7");
  assert.equal(boxValue("string", "ab", true, up), "");
  assert.deepEqual(mixedShown(["a", "a", "", "b"], (v) => v, up), ["A", "(empty)", "B"]);
  assert.equal(mixedPlaceholder(["1", "2"]), "mixed: 1 / 2");
  assert.equal(mixedPlaceholder(["1", "2", "3", "4", "5"]), "mixed: 1 / 2 / 3 / 4 / …");
  assert.equal(boolNote(true, true), "mixed");
  assert.equal(boolNote(false, true), "inherited");
  assert.equal(boolNote(false, false), "");
  assert.equal(valueClass(true, true), ".inherited.mixed");
  assert.equal(valueClass(false, false), "");
});

test("field list: search, levels, the toggles and their empty texts", () => {
  assert.equal(fieldMatches("", meta()), true);
  assert.equal(fieldMatches("hit", meta()), true);
  assert.equal(fieldMatches("uhpm", meta()), true);
  assert.equal(fieldMatches("mana", meta()), false);
  assert.deepEqual(fieldLevels({ repeat: 0 }, 3), [0]);
  assert.deepEqual(fieldLevels({ repeat: 1 }, 3), [1, 2, 3]);
  assert.equal(hiddenByToggles(true, false, false, true), true);
  assert.equal(hiddenByToggles(false, true, true, false), true);
  assert.equal(hiddenByToggles(true, true, true, true), false);
  assert.equal(hiddenByToggles(false, false, false, false), false);
  assert.match(noFieldsText(true, true), /outside/i);
  assert.equal(noFieldsText(false, true), "No modified fields.");
  assert.equal(noFieldsText(false, false), "No fields match.");
});

test("common fields: only those every object has, repeated per level", () => {
  const a = meta({ id: "a" }), b = meta({ id: "b" }), r = meta({ id: "r", repeat: 1 });
  assert.deepEqual(commonFields([[a, b, r], [r, a]], 2).map((x) => `${x.f.id}${x.level}`), ["a0", "r1", "r2"]);
  assert.deepEqual(commonFields([[a, b]], 1).map((x) => x.f.id), ["a", "b"]);
});

test("multi-selection: shared value, paste refusal", () => {
  assert.equal(sharesValue(["1", "1"]), true);
  assert.equal(sharesValue(["1", "2"]), false);
  assert.equal(pasteRefusal(null, "int"), undefined);
  assert.equal(pasteRefusal({ type: "int" }, "int"), undefined);
  assert.match(pasteRefusal({ type: "real" }, "int")!, /another type/);
});

test("the raw table's add row: four-character ids, typed values, levels only where the table has them", () => {
  const input = { field: "unam", type: "string" as const, level: "0", value: "Hi", hasLevels: false, allowNegative: false };
  assert.deepEqual(rawAdd(input), { mod: { field: "unam", type: "string", value: "Hi" } });
  assert.deepEqual(rawAdd({ ...input, hasLevels: true, level: "" }), { mod: { field: "unam", type: "string", value: "Hi", level: 0, data: 0 } });
  assert.match((rawAdd({ ...input, value: "a\u0000b" }) as { warning: string }).warning, /zero byte/);
  assert.deepEqual(rawAdd({ ...input, hasLevels: true, level: "3" }), { mod: { field: "unam", type: "string", value: "Hi", level: 3, data: 0 } });
  assert.match((rawAdd({ ...input, field: "una" }) as { warning: string }).warning, /four characters/);
  assert.equal((rawAdd({ ...input, type: "int", value: "x" }) as { warning: string }).warning, `"x" is not a valid int.`);
  assert.match((rawAdd({ ...input, type: "int", value: "2147483648" }) as { warning: string }).warning, /^2147483648 /);
});
