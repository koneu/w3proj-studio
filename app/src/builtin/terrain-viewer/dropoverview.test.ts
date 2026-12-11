// The Drop Tables overview's rows, sums, marks, grouping, sorting and filtering, on made-up units and tables.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  cellText, filterRows, guideLevels, overview, sortRows, summaryText,
  type ItemFacts, type OverviewInput, type OverviewTable, type OverviewUnit,
} from "./dropoverview";
import type { DropItem, Drops } from "./unitprops";

const items: ItemFacts = {
  name: (id) => ({ aaaa: "Alpha Blade", bbbb: "Beta Ring" })[id],
  gold: (id) => ({ aaaa: 100, bbbb: 50 })[id],
  level: (id) => ({ aaaa: 2, bbbb: 1 })[id],
  // Any Permanent (class 1) of level 1 costs 60 on average; everything else is unknown.
  randomGold: (c, l) => (c === 1 && l === 1 ? 60 : undefined),
};
const own = (...sets: DropItem[][]): Drops => ({ mode: "custom", sets });
// Random items: YiI1 Permanent level 1, YiI3 Permanent level 3, YiI/ any level, YkI4 a Power Up level 4.
const rand = (id: string, chance = 100): DropItem => ({ id, chance });
let n = 0;
const creep = (x: number, y: number, level: number, drops: Drops, more: Partial<OverviewUnit> = {}): OverviewUnit =>
  ({ ref: `r${n++}`, id: "nogr", name: "Ogre", kind: "unit", x, y, player: 24, owner: "Neutral Hostile", level, drops, ...more });
const input = (units: OverviewUnit[], more: Partial<OverviewInput> = {}): OverviewInput =>
  ({ units, tables: [], starts: [], melee: true, items, ...more });
const rules = (rows: { marks: { rule: string }[] }[]) => rows.flatMap((r) => r.marks.map((m) => m.rule));

test("a map with no drops answers plainly", () => {
  const ov = overview(input([creep(0, 0, 3, { mode: "none" })], { tables: [] }));
  assert.equal(ov.total.expectedItems, 0);
  assert.equal(ov.total.expectedGold, null);
  assert.ok(ov.notes.some((x) => /Nothing on the map drops/.test(x)) || ov.rows.length === 1);
  const empty = overview(input([], { tables: [] }));
  assert.deepEqual(empty.rows, []);
  assert.deepEqual(empty.groups, []);
  assert.ok(empty.notes[0].startsWith("Nothing on the map drops items"));
});

test("one row per drop, a camp's rows grouped, with the camp's total level", () => {
  const a = creep(0, 0, 3, own([rand("YiI1", 60), { id: "aaaa", chance: 40 }], [rand("YiI1")]));
  const b = creep(200, 0, 4, { mode: "none" });
  const far = creep(5000, 5000, 5, own([rand("YiI3")]));
  const ov = overview(input([a, b, far], { melee: false }));
  assert.deepEqual(ov.rows.map((r) => [r.group, r.who, r.set, r.item, r.chance]), [
    ["Camp 1", "Ogre", 1, "any Permanent level 3", 100],
    ["Camp 2", "Ogre", 1, "any Permanent level 1", 60], ["Camp 2", "Ogre", 1, "Alpha Blade", 40], ["Camp 2", "Ogre", 2, "any Permanent level 1", 100],
  ]);
  // North first: the far camp (y 5000) is Camp 1, the pair at the origin Camp 2.
  assert.deepEqual(ov.groups.filter((g) => g.kind === "camp").map((g) => [g.title, g.level, g.creeps, g.droppers]), [["Camp 1", 5, 1, 1], ["Camp 2", 7, 2, 1]]);
  const camp2 = ov.rows.filter((r) => r.group === "Camp 2");
  assert.deepEqual(camp2.map((r) => [r.set, r.item, r.chance, r.random, r.itemClass, r.itemLevel]), [
    [1, "any Permanent level 1", 60, true, "Permanent", 1], [1, "Alpha Blade", 40, false, undefined, 2], [2, "any Permanent level 1", 100, true, "Permanent", 1],
  ]);
  assert.ok(camp2.every((r) => r.editable && r.level === 3 && r.owner === "Neutral Hostile"));
});

test("expected items and gold per camp and for the map, with unpriced items left out", () => {
  // Set 1: 60% a level 1 Permanent (60 gold) and 40% Alpha Blade (100): 1 item, 36 + 40 gold. Set 2: 50% of Beta Ring: 0.5 item, 25 gold.
  const a = creep(0, 0, 3, own([rand("YiI1", 60), { id: "aaaa", chance: 40 }], [{ id: "bbbb", chance: 50 }]));
  // A power-up of level 2 has no known cost: its half item counts as an item, not as gold.
  const b = creep(5000, 5000, 5, own([{ id: "YkI2", chance: 50 }]));
  const ov = overview(input([a, b]));
  const [far, near] = ov.groups.filter((g) => g.kind === "camp");
  assert.deepEqual([near.expectedItems, near.expectedGold, near.unpriced], [1.5, 101, 0]);
  assert.deepEqual([far.expectedItems, far.expectedGold, far.unpriced], [0.5, null, 0.5]);
  assert.deepEqual([ov.total.expectedItems, ov.total.expectedGold, ov.total.unpriced], [2, 101, 0.5]);
  assert.equal(summaryText(near), "1.5 items expected · 101 gold");
  assert.equal(summaryText(far), "0.5 items expected · gold unknown");
  // Chances past 100 are picked by share: a set of 80 + 80 is one item, not 1.6.
  const over = overview(input([creep(0, 0, 3, own([{ id: "aaaa", chance: 80 }, { id: "bbbb", chance: 80 }]))], { melee: false }));
  assert.equal(over.total.expectedItems, 1);
  assert.equal(over.total.expectedGold, 75);
});

test("a map item table: its rows, and the units that use it read its sets", () => {
  const table: OverviewTable = { number: 3, name: "Loot", sets: [[{ id: "aaaa", chance: 100 }], [rand("YiI1", 70)]] };
  const a = creep(0, 0, 3, { mode: "table", table: 3 });
  const ov = overview(input([a], { tables: [table], melee: false }));
  assert.deepEqual(ov.rows.filter((r) => r.source === "table").map((r) => [r.group, r.set, r.item, r.chance, r.editable]), [
    ["Loot (table #3)", 1, "Alpha Blade", 100, false], ["Loot (table #3)", 2, "any Permanent level 1", 70, false],
  ]);
  const viaTable = ov.rows.filter((r) => r.source === "unit");
  assert.deepEqual(viaTable.map((r) => [r.via, r.item, r.editable]), [[3, "Alpha Blade", false], [3, "any Permanent level 1", false]]);
  assert.equal(ov.groups.find((g) => g.kind === "camp")!.expectedItems, 1.7);
  // A table that isn't in the map is said so; tables that couldn't be read leave the rows out.
  const missing = overview(input([creep(0, 0, 3, { mode: "table", table: 9 })], { tables: [], melee: false }));
  assert.ok(missing.rows[0].item.includes("#9 isn't in the map"));
  assert.ok(missing.notes.some((x) => x.includes("table #9")));
  assert.ok(overview(input([a], { tables: null, melee: false })).notes[0].includes("couldn't be read"));
});

test("a destructable that drops is listed on its own, a unit that drops nothing is not", () => {
  const crate: OverviewUnit = { ref: "c", id: "BTcr", name: "Crate", kind: "destructable", x: 10, y: 20, owner: "", drops: own([rand("YiI1")]) };
  const ov = overview(input([crate], { melee: false }));
  assert.deepEqual(ov.rows.map((r) => [r.group, r.who, r.owner]), [["Crate at 10, 20", "Crate", ""]]);
  assert.equal(ov.groups[0].kind, "object");
});

test("marks are given on a melee map only, and the view says which rules it applied", () => {
  const units = [creep(0, 0, 3, own([{ id: "aaaa", chance: 100 }]))];
  assert.equal(rules(overview(input(units, { melee: false })).rows).length, 0);
  assert.equal(rules(overview(input(units, { melee: null })).rows).length, 0);
  assert.ok(overview(input(units, { melee: false })).notes.some((x) => /isn't a melee map/.test(x)));
  assert.ok(overview(input(units, { melee: null })).notes.some((x) => /isn't known/.test(x)));
  const ov = overview(input(units));
  assert.equal(ov.marked, true);
  assert.deepEqual(ov.rules.map((r) => r.rule), ["owner", "fixed item", "drop level", "powerup level", "no drop", "set total", "mirrored camps"]);
  assert.deepEqual(overview(input(units, { melee: false })).rules, []);
});

test("mark: a drop on a non-hostile unit", () => {
  const shop = creep(0, 0, 0, own([rand("YiI1")]), { player: 27, owner: "Neutral Passive" });
  const mine = creep(3000, 0, 3, own([rand("YiI1")]));
  const rows = overview(input([shop, mine])).rows;
  assert.deepEqual(rows.filter((r) => rules([r]).includes("owner")).map((r) => r.owner), ["Neutral Passive"]);
});

test("mark: a fixed item on a creep, also through a table", () => {
  const fixed = creep(0, 0, 3, own([{ id: "aaaa", chance: 100 }]));
  const random = creep(3000, 0, 3, own([rand("YiI1")]));
  const rows = overview(input([fixed, random])).rows;
  assert.deepEqual(rows.filter((r) => rules([r]).includes("fixed item")).map((r) => r.item), ["Alpha Blade"]);
  const table: OverviewTable = { number: 1, name: "T", sets: [[{ id: "bbbb", chance: 100 }]] };
  const viaTable = overview(input([creep(0, 0, 3, { mode: "table", table: 1 })], { tables: [table] }));
  assert.deepEqual(viaTable.rows.map((r) => [r.source, rules([r])]), [["unit", ["fixed item"]], ["table", ["fixed item"]]]);
  // A table no creep uses isn't marked.
  assert.deepEqual(rules(overview(input([random], { tables: [table] })).rows.filter((r) => r.source === "table")), []);
});

test("mark: a drop level far from what the guide gives the camp's total level (tolerance 1)", () => {
  assert.deepEqual(guideLevels(6), [1]);
  assert.deepEqual(guideLevels(8), [1, 2]);
  assert.deepEqual(guideLevels(15), [1, 3]);
  assert.deepEqual(guideLevels(40), [2, 6]);
  assert.deepEqual(guideLevels(1), [1]);
  // A camp of total level 6: level 1 is the guide's; 2 is within 1 of it; 3 is not; any level is marked too.
  const make = (id: string) => overview(input([creep(0, 0, 3, own([rand(id)])), creep(100, 0, 3, { mode: "none" })])).rows.filter((r) => r.index >= 0);
  assert.deepEqual(rules(make("YiI1")), []);
  assert.deepEqual(rules(make("YiI2")), []);
  assert.deepEqual(rules(make("YiI3")), ["drop level"]);
  assert.deepEqual(rules(make("YiI/")), ["drop level"]);
  assert.ok(make("YiI3")[0].marks[0].text.includes("tolerance 1"));
});

test("mark: power-ups past level 2", () => {
  const rows = overview(input([creep(0, 0, 3, own([rand("YkI4")]))])).rows;
  assert.ok(rules(rows).includes("powerup level"));
});

test("mark: a camp with no drop", () => {
  const ov = overview(input([creep(0, 0, 3, { mode: "none" }), creep(100, 0, 3, own([{ id: "bbbb", chance: 0 }, { id: "0x00000000", chance: 100 }]))]));
  // The second creep's only real item has chance 0: it still "drops" in the editor's sense; the empty slot doesn't count. Make a truly empty camp.
  const empty = overview(input([creep(0, 0, 3, { mode: "none" }), creep(100, 0, 3, { mode: "none" })]));
  const camp = empty.groups.find((g) => g.kind === "camp")!;
  assert.deepEqual(camp.marks.map((m) => m.rule), ["no drop"]);
  assert.equal(empty.rows.length, 1);
  assert.equal(empty.rows[0].item, "Nothing drops");
  assert.deepEqual(rules(empty.rows), ["no drop"]);
  assert.equal(overview(input([creep(0, 0, 3, { mode: "none" })], { melee: false })).groups[0].marks.length, 0);
  assert.equal(ov.groups.find((g) => g.kind === "camp")!.marks.some((m) => m.rule === "no drop"), false);
});

test("mark: a set whose chances don't add up to 100", () => {
  const ov = overview(input([creep(0, 0, 3, own([rand("YiI1", 60), rand("YiI1", 30)], [rand("YiI1", 100)], [rand("YiI1", 80), rand("YiI1", 80)]))]));
  assert.deepEqual(ov.rows.map((r) => [r.set, rules([r])]), [[1, ["set total"]], [1, ["set total"]], [2, []], [3, ["set total"]], [3, ["set total"]]]);
  assert.ok(ov.rows[0].marks[0].text.includes("90%"));
});

test("mark: mirrored camps with different drops, and none for equal ones", () => {
  const same = (x: number, y: number, id: string) => creep(x, y, 3, own([rand(id)]));
  // Starts at both ends; the camp nearest each is at rank 1.
  const starts: [number, number][] = [[0, 0], [10000, 0]];
  const alike = overview(input([same(1500, 0, "YiI1"), same(8500, 0, "YiI1"), same(3000, 3000, "YiI2"), same(7000, 3000, "YiI2")], { starts }));
  assert.ok(!rules(alike.rows).includes("mirrored camps"));
  const differ = overview(input([same(1500, 0, "YiI1"), same(8500, 0, "YiI2"), same(3000, 3000, "YiI2"), same(7000, 3000, "YiI2")], { starts }));
  const marked = differ.rows.filter((r) => rules([r]).includes("mirrored camps"));
  assert.deepEqual(marked.map((r) => r.x).sort((a, b) => (a ?? 0) - (b ?? 0)), [1500, 8500]);
  assert.equal(differ.groups.filter((g) => g.marks.some((m) => m.rule === "mirrored camps")).length, 2);
  // One start has no twin to compare with.
  assert.ok(!rules(overview(input([same(1500, 0, "YiI1"), same(8500, 0, "YiI2")], { starts: [[0, 0]] })).rows).includes("mirrored camps"));
});

test("sorting by a column and filtering by each column", () => {
  const ov = overview(input([creep(0, 0, 3, own([rand("YiI1", 60), { id: "aaaa", chance: 40 }])), creep(5000, 5000, 5, own([rand("YiI3")]))], { melee: false }));
  const by = (key: Parameters<typeof sortRows>[1], d = false) => sortRows(ov.rows, key, d).map((r) => cellText(r, key));
  assert.deepEqual(by("chance"), ["40", "60", "100"]);
  assert.deepEqual(by("chance", true), ["100", "60", "40"]);
  assert.deepEqual(by("item"), ["Alpha Blade", "any Permanent level 1", "any Permanent level 3"]);
  assert.deepEqual(by("level"), ["3", "3", "5"]);
  // Rows with no value stay last whichever way it goes.
  const none = overview(input([creep(0, 0, 3, own([rand("YiI1")]))], { melee: false }));
  assert.equal(sortRows([...none.rows, { ...none.rows[0], itemLevel: undefined, key: "x" }], "itemLevel", true).at(-1)!.key, "x");
  assert.deepEqual(filterRows(ov.rows, { item: "alpha" }).map((r) => r.item), ["Alpha Blade"]);
  assert.deepEqual(filterRows(ov.rows, { group: "camp 1", chance: "100" }).map((r) => r.item), ["any Permanent level 3"]);
  assert.deepEqual(filterRows(ov.rows, { class: "perm", itemLevel: "3" }).map((r) => r.item), ["any Permanent level 3"]);
  assert.equal(filterRows(ov.rows, { who: "  " }).length, ov.rows.length);
  assert.equal(filterRows(ov.rows, { owner: "nobody" }).length, 0);
  // The input isn't changed.
  assert.equal(ov.rows.length, 3);
});
