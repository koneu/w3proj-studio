import assert from "node:assert/strict";
import { test } from "node:test";
import { hasMods, keptStandard, listedObjects, matchesFilter, matchesStandard, modLists, objectKey, orderedSelection, ownIconOf, primaryMods, rangeSelection, rowShows, sortStandard, toggleSelection, type Mod, type Obj } from "./objectlist";

const mod = (field: string, value: number | string): Mod => ({ field, type: typeof value === "string" ? "string" : "int", value });
const obj = (base: string, id?: string, ...mods: Mod[]): Obj => ({ base, ...(id ? { id } : {}), mods });
const names: Record<string, string> = { hfoo: "Footman", hpea: "Peasant", h000: "Zed", h001: "Alpha" };
const nameOf = (o: Obj) => names[o.id ?? o.base] ?? "";
const list = (objs: Obj[], filter: string, sortByName: boolean) =>
  listedObjects(objs, { filter, sortByName, name: nameOf, sortKey: nameOf, searchText: (b) => (b === "hfoo" ? "soldier" : "") }).map((o) => o.id ?? o.base);

test("modLists: one list per set, else the object's own, made when missing", () => {
  const withSets: Obj = { base: "hfoo", sets: [{ flag: 1, mods: [mod("a", 1)] }, { flag: 2, mods: [] }] };
  assert.deepEqual(modLists(withSets).map((l) => l.label), ["Set (flag 1)", "Set (flag 2)"]);
  const bare: Obj = { base: "hfoo" };
  assert.equal(modLists(bare)[0].mods, bare.mods);
  assert.deepEqual(bare.mods, []);
  assert.equal(primaryMods(withSets), withSets.sets![0].mods);
});

test("hasMods looks into every set", () => {
  assert.equal(hasMods(obj("hfoo")), false);
  assert.equal(hasMods(obj("hfoo", undefined, mod("a", 1))), true);
  assert.equal(hasMods({ base: "x", sets: [{ flag: 0, mods: [] }, { flag: 1, mods: [mod("a", 1)] }] }), true);
});

test("the filter looks in base, id, name and search text, case-insensitively through the lower-cased filter", () => {
  const o = obj("hfoo", "h000");
  assert.equal(matchesFilter("", o, "x", ""), true);
  assert.equal(matchesFilter("hfoo", o, "x", ""), true);
  assert.equal(matchesFilter("h000", o, "x", ""), true);
  assert.equal(matchesFilter("zed", o, "Zed", ""), true);
  assert.equal(matchesFilter("soldier", o, "x", "Soldier"), true);
  assert.equal(matchesFilter("nothing", o, "x", "y"), false);
});

test("listedObjects keeps the file's order, or sorts by the key, and filters", () => {
  const objs = [obj("hfoo", "h000"), obj("hpea", "h001"), obj("hfoo")];
  assert.deepEqual(list(objs, "", false), ["h000", "h001", "hfoo"]);
  assert.deepEqual(list(objs, "", true), ["h001", "hfoo", "h000"]); // Alpha, Footman, Zed
  assert.deepEqual(list(objs, "soldier", false), ["h000", "hfoo"]);
  assert.deepEqual(list(objs, "alpha", true), ["h001"]);
  // The input list isn't reordered.
  assert.deepEqual(objs.map((o) => o.id ?? o.base), ["h000", "h001", "hfoo"]);
});

test("standard entries: filter on base, label and search text, order by label then base", () => {
  const e = (base: string, label: string) => ({ o: obj(base), label });
  assert.equal(matchesStandard("foot", e("hfoo", "Footman"), ""), true);
  assert.equal(matchesStandard("hfoo footman", e("hfoo", "Footman"), ""), true);
  assert.equal(matchesStandard("zzz", e("hfoo", "Footman"), "soldier"), false);
  const sorted = sortStandard([e("hpea", "B"), e("hfoo", "B"), e("hkni", "A")]).map((x) => x.o.base);
  assert.deepEqual(sorted, ["hkni", "hfoo", "hpea"]);
});

test("objectKey: custom objects by id, game objects by base", () => {
  assert.equal(objectKey(obj("hfoo", "h000")), "c:h000");
  assert.equal(objectKey(obj("hfoo")), "o:hfoo");
});

test("shift-click selects the range between the selected and the clicked object, either way round", () => {
  const v = ["a", "b", "c", "d"].map((b) => obj(b));
  assert.deepEqual([...rangeSelection(v, v[1], v[3])], [v[1], v[2], v[3]]);
  assert.deepEqual([...rangeSelection(v, v[3], v[1])], [v[1], v[2], v[3]]);
  assert.deepEqual([...rangeSelection(v, v[2], v[2])], [v[2]]);
});

test("ctrl-click toggles: leaves a selected object unless it is the only one, joins any other", () => {
  const [a, b, c] = ["a", "b", "c"].map((x) => obj(x));
  const sel = new Set([a, b]);
  assert.equal(toggleSelection(sel, a, a), b);
  assert.deepEqual([...sel], [b]);
  assert.equal(toggleSelection(sel, b, b), b); // the only one stays, and stays selected
  assert.deepEqual([...sel], [b]);
  assert.equal(toggleSelection(sel, b, c), c);
  assert.deepEqual([...sel], [b, c]);
  assert.equal(toggleSelection(sel, b, c), b); // another stays the selected one
});

test("the selection in list order, hidden ones last", () => {
  const [a, b, c, hidden] = ["a", "b", "c", "z"].map((x) => obj(x));
  assert.deepEqual(orderedSelection([a, b, c], new Set([c, hidden, a])), [a, c, hidden]);
});

test("ownIconOf: only a text modification of the icon field counts", () => {
  assert.equal(ownIconOf(obj("hfoo", "h000", mod("uico", "a.blp")), "uico"), "a.blp");
  assert.equal(ownIconOf(obj("hfoo", "h000", mod("uico", 5)), "uico"), undefined);
  assert.equal(ownIconOf(obj("hfoo", "h000", mod("unam", "x")), "uico"), undefined);
  assert.equal(ownIconOf(obj("hfoo", "h000", mod("uico", "a.blp")), undefined), undefined);
});

test("rowShows changes with every part a row shows, and with nothing else", () => {
  const p = { ofCampaign: false, overrides: false, id: "h000", base: "hfoo", name: "N", baseName: "B", ownIcon: null, hasData: true, graphicsMode: "", clash: false };
  const same = rowShows(p);
  assert.equal(rowShows({ ...p }), same);
  for (const change of [{ ofCampaign: true }, { overrides: true }, { id: null }, { base: "x" }, { name: "M" }, { baseName: "C" }, { ownIcon: "a" }, { hasData: false }, { graphicsMode: "hd" }, { clash: true }]) {
    assert.notEqual(rowShows({ ...p, ...change }), same, JSON.stringify(change));
  }
});

test("keptStandard drops unmodified entries that `which` accepts, keeps modified ones and the rest", () => {
  const a = obj("hfoo"), b = obj("hpea", undefined, mod("a", 1)), c = obj("hkni");
  assert.deepEqual(keptStandard([a, b, c], () => true), [b]);
  assert.deepEqual(keptStandard([a, b, c], (o) => o === a), [b, c]);
});
