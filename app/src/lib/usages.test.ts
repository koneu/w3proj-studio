import assert from "node:assert/strict";
import { test } from "node:test";
import {
  blankGenerated, customTextUsages, dropUsages, fileUsages, findUsages, mapInfoUsages, objectFieldUsages, objectPathUsages, inSubproject, placedUsages, scriptUsages, soundFileUsages, specialUsages,
  stringUsages, triggerUsages, unusedImportsReport, usageSummary, type ObjectKind, type Place, type Usage, type UsageSources,
} from "./usages";
import type { Eca, Param, TriggerFile, TriggerItem } from "./triggers/wtg";

const param = (type: number, value: string, extra: Partial<Param> = {}): Param => ({ type, value, ...extra });
const eca = (params: Param[], children: Eca[] = []): Eca => ({ kind: 2, name: "X", enabled: true, params, children });
const trigger = (name: string, ecas: Eca[], extra: Partial<TriggerItem> = {}): TriggerItem =>
  ({ type: 8, name, description: "", isComment: 0, id: 1, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 0, ecas, ...extra });
const fileOf = (items: TriggerItem[]): TriggerFile => ({ reforged: false, version: 7, counts: [], unknown: 2, variables: [], items });
const nameOf = (id: string) => ({ h001: "Footman", A000: "Smash" }[id] ?? id);

test("scriptUsages: JASS rawcodes, Lua FourCC and udg_ names by line; nothing for a longer id or name", () => {
  const text = ["call CreateUnit(p, 'h001', 0, 0, 0)", "local u = FourCC(\"h001\")", "call X('h0012')", "set udg_Score = 1", "set udg_Score2 = 1"].join("\n");
  assert.deepEqual(scriptUsages("map/a.j", text, { kind: "object", id: "h001" }).map((u) => u.place), [
    { kind: "script", path: "map/a.j", line: 1 }, { kind: "script", path: "map/a.j", line: 2 }]);
  assert.deepEqual(scriptUsages("map/a.j", text, { kind: "variable", name: "Score" }).map((u) => (u.place as { line: number }).line), [4]);
  // Control: another id finds nothing.
  assert.equal(scriptUsages("map/a.j", text, { kind: "object", id: "h002" }).length, 0);
});

test("scriptUsages: a generated script's globals and InitGlobals are not uses, and the line numbers stay", () => {
  const script = ["globals", "integer udg_Score = 0", "endglobals", "function InitGlobals takes nothing returns nothing", "set udg_Score = 0", "endfunction", "function Main takes nothing returns nothing", "set udg_Score = 5", "endfunction"].join("\n");
  assert.equal(blankGenerated(script).split("\n").length, 9);
  const subject = { kind: "variable", name: "Score" } as const;
  assert.deepEqual(scriptUsages("map/war3map.j", script, subject, true).map((u) => (u.place as { line: number }).line), [8]);
  assert.equal(scriptUsages("map/war3map.j", script, subject, false).length, 3);
});

test("triggerUsages: object parameters, variables and text inside custom script actions", () => {
  const file = fileOf([
    trigger("Spawn", [eca([param(3, "h001")]), eca([], [eca([param(1, "Score"), param(0, "h001", { call: { kind: 1, name: "f", hasParams: true, params: [param(3, "h001")] } })])])]),
    trigger("Script", [eca([param(3, "call CreateUnit(p, 'h001', 0, 0, 0)")])]),
    trigger("Other", [eca([param(3, "h002")])]),
    trigger("Comment", [eca([param(3, "h001")])], { isComment: 1 }),
  ]);
  const found = triggerUsages(file, { kind: "object", id: "h001" });
  assert.deepEqual(found.map((u) => [u.place, u.count]), [[{ kind: "trigger", name: "Spawn" }, 3], [{ kind: "trigger", name: "Script" }, 1]]);
  assert.deepEqual(triggerUsages(file, { kind: "variable", name: "Score" }).map((u) => u.place), [{ kind: "trigger", name: "Spawn" }]);
  assert.equal(triggerUsages(null, { kind: "object", id: "h001" }).length, 0);
});

test("customTextUsages: the text belongs to the trigger it is stored for, the header has its own entry", () => {
  const file = fileOf([trigger("A", [], { isCustom: true }), trigger("B", [], { isCustom: true })]);
  const found = customTextUsages(file, { header: "// 'h001' here", texts: ["nothing", "x\ncall F('h001')"] }, { kind: "object", id: "h001" });
  assert.deepEqual(found.map((u) => [u.label, u.place]), [["Trigger B", { kind: "trigger", name: "B" }], ["Custom script header", { kind: "trigger", name: "" }]]);
  assert.match(found[0].detail ?? "", /line 2/);
});

test("objectFieldUsages: ids in lists, one entry per object and field, not the object itself", () => {
  const kinds: ObjectKind[] = [
    { ext: "w3u", label: "Unit", objects: [
      { id: "h002", base: "hfoo", mods: [{ field: "uabi", value: "A000,A001" }, { field: "utra", value: "h001;h001" }, { field: "unam", value: "Footman" }] },
      { id: "h001", base: "hfoo", mods: [{ field: "utra", value: "h001" }] },
    ] },
    { ext: "w3a", label: "Ability", objects: [{ base: "AHhb", id: "A001", sets: [{ mods: [{ field: "aart", value: "A000" }] }] }] },
  ];
  const found = objectFieldUsages(kinds, "h001", nameOf);
  assert.deepEqual(found.map((u) => [u.label, u.detail, u.count]), [["Unit: h002 (h002)", "field utra", 2]]);
  const ab = objectFieldUsages(kinds, "A000", nameOf);
  assert.deepEqual(ab.map((u) => [u.label, u.place]), [
    ["Unit: h002 (h002)", { kind: "object", ext: "w3u", id: "h002", field: "uabi" }],
    ["Ability: A001 (A001)", { kind: "object", ext: "w3a", id: "A001", field: "aart" }]]);
  // Control: a field filter drops the ones not meant to hold ids.
  assert.equal(objectFieldUsages(kinds, "A000", nameOf, (f) => f === "uabi").length, 1);
});

test("objectPathUsages: a model or icon field naming the import, with or without its extension", () => {
  const kinds: ObjectKind[] = [{ ext: "w3u", label: "Unit", objects: [
    { id: "h001", base: "hfoo", mods: [{ field: "umdl", value: "war3mapImported\\foot.mdx" }, { field: "uico", value: "war3mapImported\\other.blp" }] }] }];
  assert.deepEqual(objectPathUsages(kinds, "war3mapImported\\foot.mdx", nameOf).map((u) => u.detail), ["field umdl"]);
  assert.equal(objectPathUsages(kinds, "war3mapImported\\none.mdx", nameOf).length, 0);
});

test("dropUsages: placed units' and destructibles' item sets and the map's item tables", () => {
  const units = [{ id: "ngol", position: [10, 20, 0], itemSets: [[{ id: "I001", chance: 50 }, { id: "I002", chance: 50 }], [{ id: "I001", chance: 100 }]] }, { id: "hfoo", position: [0, 0, 0], itemSets: [] }];
  const doodads = [{ id: "LTlt", position: [5, 6, 0], editorId: 3, itemSets: [[{ id: "I001", chance: 100 }]] }];
  const tables = [{ number: 0, name: "Loot", sets: [[{ id: "I001", chance: 100 }]] }, { number: 1, sets: [[{ id: "I002", chance: 100 }]] }];
  const found = dropUsages(units, doodads, tables, "I001", nameOf);
  assert.deepEqual(found.map((u) => [u.count, u.place.kind]), [[2, "point"], [1, "point"], [1, "info"]]);
  assert.deepEqual(found[1].place, { kind: "point", x: 5, y: 6, id: "LTlt", editorId: 3 });
  assert.equal(dropUsages(units, doodads, "garbage", "I002", nameOf).length, 1);
});

test("placedUsages: one entry per type counted with the placed objects under it; carried items and abilities apart", () => {
  const units = [
    { id: "h001", position: [1, 2, 0], editorId: 7 }, { id: "h001", position: [3, 4, 0] },
    { id: "Hpal", position: [0, 0, 0], inventory: [{ id: "I001" }], abilities: [{ id: "A000" }] },
  ];
  const found = placedUsages(units, [{ id: "h001", position: [9, 9, 0] }], "h001", nameOf);
  assert.equal(found.length, 1);
  assert.equal(found[0].count, 3);
  assert.deepEqual(found[0].children?.map((c) => c.place), [
    { kind: "point", x: 1, y: 2, id: "h001", editorId: 7 }, { kind: "point", x: 3, y: 4, id: "h001", editorId: undefined }, { kind: "point", x: 9, y: 9, id: "h001", editorId: undefined }]);
  assert.deepEqual(found[0].place, found[0].children?.[0].place);
  assert.equal(placedUsages(units, [], "I001", nameOf)[0].detail, "1 placed");
  assert.equal(placedUsages(units, [], "I001", nameOf)[0].children?.[0].detail, "carries it");
  assert.equal(placedUsages(units, [], "zzzz", nameOf).length, 0);
});

test("the search also finds a placed object's skin and random picks, the map info's lists and placed objects' globals", () => {
  const units = [{ id: "hfoo", position: [0, 0, 0], skinId: "h001" }, { id: "Hpal", position: [1, 1, 0], randomUnits: [{ id: "h001" }] }, { id: "hpea", position: [2, 2, 0], randomId: "h001" }];
  assert.deepEqual(placedUsages(units, [], "h001", nameOf).map((u) => [u.label, u.count]), [["With its look: Footman (h001)", 1], ["As a random pick: Footman (h001)", 2]]);
  const info = { techs: [{ id: "h001" }, { id: "h002" }], upgrades: [{ id: "h001" }], unitTables: [{ number: 3, name: "G", lines: [{ ids: ["h001", "h001"] }, { ids: ["hfoo"] }] }] };
  assert.deepEqual(mapInfoUsages(info, "h001").map((u) => [u.category, u.label, u.count]), [
    ["Map info", "Techtree availability", 1], ["Map info", "Upgrade availability", 1], ["Map info", "Random group G (3)", 2]]);
  assert.deepEqual(mapInfoUsages(info, "hpea"), []);
  assert.deepEqual(mapInfoUsages("garbage", "h001"), []);
  // gg_unit_h001_0003 names a placed h001: a use in GUI (a variable parameter) and in script; gg_unit_h0012_0003 isn't.
  const file = fileOf([trigger("G", [eca([param(1, "gg_unit_h001_0003"), param(1, "gg_unit_h0012_0003")])])]);
  assert.equal(triggerUsages(file, { kind: "object", id: "h001" })[0]?.count, 1);
  assert.equal(scriptUsages("map/a.j", "call KillUnit(gg_unit_h001_0003)\ncall KillUnit(xgg_unit_h001_0003)", { kind: "object", id: "h001" }).length, 1);
});

test("fileUsages and findUsages: the file search's answer and every kind in the view's order", () => {
  const files = { files: [{ path: "map/war3map.j", count: 2 }], raw: ["map/war3map.w3u"], built: [{ path: "map/a.lua", lines: [4, 9] }] };
  assert.deepEqual(fileUsages(files).map((u) => [u.label, u.count]), [["map/war3map.j", 2], ["map/war3map.w3u", 1], ["map/a.lua:4", 2]]);
  const s: UsageSources = {
    triggers: fileOf([trigger("T", [eca([param(3, "h001")])])]), custom: null, nameOf,
    scripts: [{ path: "map/lib.j", text: "x 'h001'", generated: false }],
    kinds: [{ ext: "w3u", label: "Unit", objects: [{ id: "h002", base: "hfoo", mods: [{ field: "utra", value: "h001" }] }] }],
    units: [{ id: "h001", position: [0, 0, 0], itemSets: [] }], doodads: [], itemTables: [],
  };
  assert.deepEqual(findUsages({ kind: "object", id: "h001" }, s).map((u) => u.category), ["Triggers", "Scripts", "Object fields", "Placed objects"]);
  assert.deepEqual(findUsages({ kind: "variable", name: "Nope" }, s), []);
  assert.deepEqual(findUsages({ kind: "import", path: "x\\y.mdx" }, { ...s, files }).map((u) => u.category), ["Files", "Files", "Files"]);
});

test("specialUsages: the special doodads of the type, by tile, under one entry", () => {
  const specials = [{ id: "YTlc", x: 3, y: 2 }, { id: "YOlc", x: 4, y: 2 }, { id: "YTlc", x: 9, y: 1 }];
  const [u, ...rest] = specialUsages(specials, "YTlc", nameOf);
  assert.deepEqual(rest, []);
  assert.deepEqual([u.label, u.count, u.place], ["Special doodads: YTlc (YTlc)", 2, { kind: "tile", x: 3, y: 2 }]);
  assert.deepEqual(u.children?.map((c) => c.label), ["YTlc at tile (3, 2)", "YTlc at tile (9, 1)"]);
  assert.deepEqual(specialUsages(undefined, "YTlc", nameOf), []);
  assert.deepEqual(specialUsages("junk" as never, "YTlc", nameOf), []);
});

test("inSubproject: a chapter's usage led by the chapter, its place the chapter's file (a script line stays one)", () => {
  const base = "maps/Ch1/";
  const u = (place: Place): Usage => ({ category: "Triggers", label: "X", count: 1, place });
  const at = (p: Place) => inSubproject(u(p), base, "Ch1", "map/triggers/triggers.json").place;
  assert.equal(inSubproject(u({ kind: "info" }), base, "Ch1", "map/war3map.wtg").label, "Ch1: X");
  assert.deepEqual(at({ kind: "script", path: "maps/Ch1/map/a.j", line: 3 }), { kind: "script", path: "maps/Ch1/map/a.j", line: 3 });
  assert.deepEqual(at({ kind: "trigger", name: "T" }), { kind: "file", path: "maps/Ch1/map/triggers/triggers.json" });
  assert.deepEqual(at({ kind: "object", ext: "w3t", id: "I000" }), { kind: "file", path: "maps/Ch1/map/war3map.w3t.json" });
  assert.deepEqual(at({ kind: "info" }), { kind: "file", path: "maps/Ch1/map/war3map.w3i.json" });
  assert.deepEqual(at({ kind: "tile", x: 1, y: 2 }), { kind: "file", path: "maps/Ch1/map/war3map.doo.json" });
  const parent = inSubproject({ ...u({ kind: "point", x: 0, y: 0 }), children: [u({ kind: "point", x: 1, y: 1 })] }, base, "Ch1", "");
  assert.deepEqual(parent.children?.[0].place, { kind: "file", path: "maps/Ch1/map/war3mapUnits.doo.json" });
});

test("an import is found as the file of the map's sounds, under Sounds, in place of the sound list's file", () => {
  const sounds = [{ name: "gg_snd_Horn", file: "war3mapImported\\horn.flac" }, { name: "gg_snd_Other", file: "Sound\\Other.flac" }, { name: "gg_snd_Up", file: "WAR3MAPIMPORTED/HORN.FLAC" }];
  assert.deepEqual(soundFileUsages(sounds, "war3mapImported\\horn.flac").map((u) => [u.category, u.label, u.place]), [
    ["Sounds", "Sound Horn", { kind: "sound", name: "gg_snd_Horn" }], ["Sounds", "Sound Up", { kind: "sound", name: "gg_snd_Up" }]]);
  assert.deepEqual(soundFileUsages([{ name: 3, file: null }] as never, "x"), []);
  const s: UsageSources = { triggers: null, custom: null, scripts: [], kinds: [], units: [], doodads: [], itemTables: [], nameOf };
  const files = { files: [{ path: "map/war3map.w3s.json", count: 1 }, { path: "map/lib.j", count: 1 }], raw: ["map/war3map.w3s"], built: [] };
  const subject = { kind: "import", path: "war3mapImported\\horn.flac" } as const;
  assert.deepEqual(findUsages(subject, { ...s, files, sounds }).map((u) => [u.category, u.label]), [["Sounds", "Sound Horn"], ["Sounds", "Sound Up"], ["Files", "map/lib.j"]]);
  // Control: without the sounds known, the sound list's file is listed as a file.
  assert.deepEqual(findUsages(subject, { ...s, files }).map((u) => u.label), ["map/war3map.w3s.json", "map/lib.j", "map/war3map.w3s"]);
});

test("usageSummary names the count and the first few places; nothing when unused", () => {
  const usages = Array.from({ length: 7 }, (_, i) => ({ category: "Triggers" as const, label: `Trigger T${i}`, count: 2, place: { kind: "trigger" as const, name: `T${i}` } }));
  const text = usageSummary("h001", usages, 3)!;
  assert.match(text, /^h001 is used 14 times in 7 places: Trigger T0; Trigger T1; Trigger T2; and 4 more\.$/);
  assert.equal(usageSummary("h001", []), null);
});

test("unusedImportsReport: unused ones with their sizes, largest first, and the total", () => {
  const sizes: Record<string, number> = { "a.blp": 10, "b.mdx": 500, "c.wav": 40, "d.blp": 7 };
  const r = unusedImportsReport(["a.blp", "b.mdx", "c.wav", "D.BLP", "d.blp"], new Set(["c.wav"]), (p) => sizes[p.toLowerCase()] ?? 0);
  assert.deepEqual(r.rows.map((x) => x.path), ["b.mdx", "a.blp", "D.BLP"]);
  assert.equal(r.total, 517);
});

test("stringUsages: TRIGSTR_ references by number in triggers, custom text, scripts, object fields and the map info", () => {
  const file = fileOf([
    trigger("Talk", [eca([param(0, "PlayerNA"), param(3, "TRIGSTR_007")], [eca([param(3, "TRIGSTR_7 and TRIGSTR_008")])])], { description: "TRIGSTR_009" }),
    trigger("Code", [], { isCustom: true }),
  ]);
  file.variables.push({ name: "Greeting", type: "string", unknown: 0, isArray: false, arraySize: 0, initialized: true, initialValue: "TRIGSTR_010", id: 1, parent: 0 });
  const kinds: ObjectKind[] = [{ ext: "w3u", label: "Unit", objects: [{ id: "h001", base: "hfoo", mods: [{ field: "unam", value: "TRIGSTR_007" }, { field: "utip", value: "plain" }] }] }];
  const found = stringUsages({
    // One text per trigger, in their order (war3map.wct): Code's is the second.
    triggers: file, custom: { header: null, texts: [null, "call DisplayText(\"TRIGSTR_011\")"] },
    scripts: [{ path: "map/lib.lua", text: "a\nprint(\"TRIGSTR_012\")", generated: false }], kinds,
    mapInfo: { name: "TRIGSTR_001", players: [{ name: "TRIGSTR_002" }], forces: [{ name: "plain" }] }, nameOf,
  });
  assert.deepEqual([...found.keys()].sort((a, b) => a - b), [1, 2, 7, 8, 9, 10, 11, 12]);
  // 7: twice in trigger Talk (zero-padded and not), and the unit's name; triggers listed first.
  assert.deepEqual(found.get(7)!.map((u) => [u.label, u.count, u.place]), [
    ["Trigger Talk", 2, { kind: "trigger", name: "Talk" }], ["Unit: Footman (h001)", 1, { kind: "object", ext: "w3u", id: "h001", field: "unam" }]]);
  assert.equal(found.get(9)![0].label, "Trigger Talk", "the trigger's comment");
  assert.equal(found.get(10)![0].label, "Variable Greeting");
  assert.deepEqual(found.get(11)![0].place, { kind: "trigger", name: "Code" });
  assert.deepEqual(found.get(12)![0].place, { kind: "script", path: "map/lib.lua", line: 2 });
  assert.deepEqual(found.get(2)!.map((u) => [u.label, u.place]), [["Map info: players[0].name", { kind: "info" }]]);
  // Control: nothing refers to a number no source names.
  assert.equal(found.has(3), false);
});
