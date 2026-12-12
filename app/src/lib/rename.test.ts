import assert from "node:assert/strict";
import { test } from "node:test";
import { objectIdProblem, renameInSources, validVariableName, variableNameProblem, type IdOwner } from "./rename";
import { findUsages, REF_KINDS, refKindsFor, type RenameSubject, type Usage, type UsageSources } from "./usages";
import type { Eca, Param, TriggerFile, TriggerItem } from "./triggers/wtg";

const param = (type: number, value: string, extra: Partial<Param> = {}): Param => ({ type, value, ...extra });
const eca = (name: string, params: Param[], children: Eca[] = []): Eca => ({ kind: 2, name, enabled: true, params, children });
const trigger = (name: string, ecas: Eca[], extra: Partial<TriggerItem> = {}): TriggerItem =>
  ({ type: 8, name, description: "", isComment: 0, id: 1, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 0, ecas, ...extra });

const OBJ: RenameSubject = { kind: "object", id: "h001" };
const VAR: RenameSubject = { kind: "variable", name: "Score" };
const NEW_ID = "h009", NEW_NAME = "Points";
const SUBJECTS: readonly RenameSubject[] = [OBJ, VAR];

/** A made-up map where the unit h001 and the variable Score are referred to in every kind of place, in code only. */
function fixture(): UsageSources {
  const file: TriggerFile = {
    reforged: true, version: 7, counts: [], unknown: 2,
    variables: [
      { name: "Score", type: "integer", unknown: 1, isArray: true, arraySize: 4, initialized: false, initialValue: "", id: 0, parent: -1 },
      { name: "Idx", type: "integer", unknown: 1, isArray: false, arraySize: 1, initialized: false, initialValue: "", id: 1, parent: -1 },
    ],
    items: [
      { type: 64, id: 0, name: "Score", parent: -1 },
      trigger("Spawn", [
        eca("CreateNUnitsAtLoc", [param(0, "1"), param(3, "h001"), param(1, "gg_unit_h001_0007")]),
        eca("SetVariable", [param(1, "Score", { index: param(1, "Idx") }), param(0, "1")], [
          eca("CustomScriptCode", [param(3, "call CreateUnit(p, 'h001', 0, 0, 0)")]),
        ]),
        eca("CustomScriptCode", [param(3, "set udg_Score[1] = 2")]),
      ]),
      trigger("Text", [], { isCustom: true, id: 2 }),
    ],
  };
  const itemTables = [{ number: 0, name: "Loot", sets: [[{ id: "h001", chance: 100 }]] }];
  return {
    triggers: file,
    custom: { header: "function H takes nothing returns integer\n    return 'h001'\nendfunction\n", texts: [null, "function T takes nothing returns nothing\n    set udg_Score[0] = udg_Score[1]\n    call RemoveUnit(gg_unit_h001_0007)\nendfunction\n"] },
    scripts: [
      { path: "map/lib.j", text: "function L takes nothing returns nothing\n    call CreateItem('h001', 0, 0)\n    set udg_Score[2] = 0\nendfunction\n", generated: false },
      { path: "map/lib.lua", text: "local t = FourCC(\"h001\")\nudg_Score[3] = 1\n", generated: false },
    ],
    kinds: [
      { ext: "w3u", label: "Unit", objects: [
        { id: "h001", base: "hfoo", end: "h001", mods: [{ field: "utra", value: "h001" }] } as never,
        { id: "h002", base: "hfoo", mods: [{ field: "utra", value: "h001,hfoo" }] },
        // Its Skin half.
        { id: "h001", base: "hfoo", mods: [{ field: "umdl", value: "x.mdx" }] },
      ] },
      { ext: "w3a", label: "Ability", objects: [{ id: "A000", base: "AHhb", sets: [{ mods: [{ field: "areq", value: "h001" }] }] }] },
    ],
    units: [
      { id: "h001", position: [1, 2, 0], skinId: "h001", editorId: 7, itemSets: [] },
      { id: "Hpal", position: [0, 0, 0], skinId: "h001", inventory: [{ id: "h001" }], abilities: [{ id: "h001" }], itemSets: [[{ id: "h001", chance: 50 }]], randomUnits: [{ id: "h001" }] },
    ],
    doodads: [{ id: "LTlt", position: [5, 6, 0], itemSets: [[{ id: "h001", chance: 100 }]] }],
    // Special doodads of the type (made up: a unit id stands in for a cliff doodad's here).
    specials: [{ id: "h001", x: 3, y: 2 }, { id: "YTlc", x: 4, y: 2 }],
    itemTables,
    mapInfo: { techs: [{ players: 1, id: "h001" }], upgrades: [{ players: 1, id: "h001", level: 0, availability: 2 }], unitTables: [{ number: 0, name: "G", positions: [0], lines: [{ chance: 100, ids: ["h001", "hfoo"] }] }], itemTables },
    nameOf: (id) => id,
    language: "jass",
    holdsIds: (_ext, field) => field === "utra" || field === "areq",
  };
}

/** Where usages are and how often, with `from` written as `to` (to compare the places before and after). */
const placesOf = (list: Usage[], from = "", to = "") => list.map((u) => `${u.category}|${JSON.stringify(u.place).split(from || "\0").join(to)}|${u.count}`).sort();

test("every kind of reference the search knows has a reference in the fixture (a new kind needs one, and a rewrite)", () => {
  for (const k of REF_KINDS) {
    for (const subject of SUBJECTS) {
      if (k.subjects.includes(subject.kind)) assert.ok(k.find(subject, fixture()).length > 0, `${k.id} finds nothing for the ${subject.kind}: add a reference of that kind to the fixture`);
    }
    assert.equal(typeof k.rewrite, "function", `${k.id} has no rewrite`);
  }
  // The search is the kinds' finds and nothing else, so the rename (which runs each kind's rewrite) misses none.
  for (const subject of SUBJECTS) {
    assert.deepEqual(placesOf(findUsages(subject, fixture())), placesOf(refKindsFor(subject).flatMap((k) => k.find(subject, fixture()))));
  }
});

const CASES: [RenameSubject, string][] = [[OBJ, NEW_ID], [VAR, NEW_NAME]];
for (const [subject, to] of CASES) {
  for (const kind of refKindsFor(subject)) {
    test(`rename of the ${subject.kind}, ${kind.id}: the old ${subject.kind === "object" ? "id" : "name"} is found nowhere after, the new one in the same places`, () => {
      const before = kind.find(subject, fixture());
      const s = fixture();
      const { left } = renameInSources(subject, to, s);
      assert.deepEqual(left, [], "the fixture mentions it in code only");
      assert.deepEqual(kind.find(subject, s), [], `${kind.id} still finds the old one`);
      const renamed: RenameSubject = subject.kind === "object" ? { kind: "object", id: to } : { kind: "variable", name: to };
      const from = subject.kind === "object" ? subject.id : subject.name;
      assert.deepEqual(placesOf(kind.find(renamed, s)), placesOf(before, from, to));
      // Control: the new one wasn't there before.
      assert.deepEqual(kind.find(renamed, fixture()), []);
    });
  }
}

test("Change Object Id: the object itself in its file and its Skin half, its end tokens and its own field naming it", () => {
  const s = fixture();
  renameInSources(OBJ, NEW_ID, s);
  const units = s.kinds[0].objects as { id?: string; end?: string; mods?: { value: unknown }[] }[];
  assert.deepEqual(units.map((o) => o.id), ["h009", "h002", "h009"]);
  assert.equal(units[0].end, "h009");
  assert.equal(units[0].mods?.[0].value, "h009");
  assert.equal(units[1].mods?.[0].value, "h009,hfoo", "the list's other id and its separator stay");
  assert.deepEqual(findUsages(OBJ, s), []);
});

test("Rename Variable: the variable and its tree node; GUI, array index and udg_ uses follow, nothing else", () => {
  const s = fixture();
  renameInSources(VAR, NEW_NAME, s);
  assert.deepEqual(s.triggers!.variables.map((v) => v.name), ["Points", "Idx"]);
  assert.equal((s.triggers!.items[0] as { name: string }).name, "Points");
  assert.match(s.custom!.texts[1]!, /set udg_Points\[0\] = udg_Points\[1\]/);
  assert.match(s.scripts[1].text, /^udg_Points\[3\] = 1$/m);
  // Control: the object's references are untouched by a variable's rename.
  assert.equal(findUsages(OBJ, s).length, findUsages(OBJ, fixture()).length);
});

test("mentions in strings, comments, message parameters and text fields are left and listed, never rewritten", () => {
  const s = fixture();
  const spawn = s.triggers!.items[1] as TriggerItem;
  spawn.ecas.push(eca("DisplayTextToForce", [param(3, "Spawning 'h001' into udg_Score")]), eca("CustomScriptCode", [param(3, "call X('h001') // 'h001' and udg_Score")]));
  s.custom!.header += "// h001 and udg_Score in a comment\n";
  s.scripts[0].text += "// 'h001' here\ncall BJDebugMsg(\"udg_Score 'h001'\")\n";
  s.scripts[1].text += "local s = 'h001' -- FourCC('h001')\n";
  (s.kinds[0].objects[1].mods as { field: string; value: unknown }[]).push({ field: "utip", value: "Trains h001" });
  const { left } = renameInSources(OBJ, NEW_ID, s);
  assert.match(spawn.ecas[3].params[0].value, /Spawning 'h001' into udg_Score/);
  assert.equal(spawn.ecas[4].params[0].value, "call X('h009') // 'h001' and udg_Score");
  assert.match(s.custom!.header!, /\/\/ h001 and udg_Score in a comment/);
  assert.match(s.scripts[0].text, /\/\/ 'h001' here\ncall BJDebugMsg\("udg_Score 'h001'"\)/);
  assert.match(s.scripts[1].text, /local s = 'h001' -- FourCC\('h001'\)/);
  assert.equal((s.kinds[0].objects[1].mods as { value: unknown }[])[1].value, "Trains h001");
  assert.deepEqual(left.map((u) => [u.category, u.label, u.count]), [
    ["Triggers", "Trigger Spawn", 2], ["Triggers", "Custom script header", 1],
    ["Scripts", "map/lib.j:5", 2], ["Scripts", "map/lib.lua:3", 2],
    ["Object fields", "Unit: h002 (h002)", 1],
  ]);
  // What the search still finds of the old id is only where something was left.
  const leftPlaces = new Set(left.map((u) => JSON.stringify(u.place)));
  for (const u of findUsages(OBJ, s)) assert.ok(leftPlaces.has(JSON.stringify(u.place)) || u.category === "Scripts", `${u.label} found but not listed as left`);
});

test("objectIdProblem: the same, malformed, taken, a hero's case, a random id; a free one passes", () => {
  const owner = (id: string): IdOwner => (id === "h002" ? { by: "custom", label: "Unit", name: "Knight" } : id === "hfoo" ? { by: "game", name: "Footman (hfoo)" } : null);
  const ask = (to: string, base = "hfoo", ext = "w3u") => objectIdProblem({ from: "h001", to, ext, base }, owner);
  assert.match(ask("h001")!, /its id already/);
  for (const bad of ["h01", "h0011", "h-01", "h 01", "h0é1", ""]) assert.match(ask(bad)!, /isn't an object id/, bad);
  assert.match(ask("h002")!, /taken: the map's unit Knight/);
  assert.match(ask("hfoo")!, /taken: it's the id of the game's Footman/);
  assert.match(ask("H001")!, /Only a hero's id starts with a capital/);
  assert.match(ask("h00A", "Hpal")!, /hero's id starts with a capital letter/);
  assert.match(ask("0abc", "Hpal")!, /hero's id starts with a capital letter/);
  assert.equal(ask("0abc"), null, "a unit's id may start with a digit");
  assert.match(objectIdProblem({ from: "I000", to: "YiI2", ext: "w3t", base: "ratc" }, owner)!, /random object/);
  // Free ones pass; outside units the case is free.
  assert.equal(ask("h00A"), null);
  assert.equal(ask("H00A", "Hpal"), null);
  assert.equal(objectIdProblem({ from: "A000", to: "a00X", ext: "w3a", base: "AHhb" }, owner), null);
});

test("variableNameProblem: the same, malformed, taken (any case); a free one passes", () => {
  const names = ["Score", "Idx"];
  assert.match(variableNameProblem("Score", "Score", names)!, /its name already/);
  for (const bad of ["1x", "_x", "x_", "a b", "a-b", "", "udg é"]) assert.match(variableNameProblem("Score", bad, names)!, /isn't a variable name/, bad);
  assert.match(variableNameProblem("Score", "idx", names)!, /There already is a variable Idx/);
  assert.equal(variableNameProblem("Score", "score", names), null, "its own name in another case is free");
  assert.equal(variableNameProblem("Score", "Points_2", names), null);
  assert.ok(validVariableName("a_b") && !validVariableName("a_"));
});

test("renameInSources refuses, changing nothing, what has no definition", () => {
  const s = fixture();
  const was = JSON.stringify(s);
  assert.throws(() => renameInSources({ kind: "object", id: "hfoo" }, "h00A", s), /isn't a custom object of this map/);
  assert.throws(() => renameInSources({ kind: "variable", name: "Nope" }, "Yes", s), /no variable Nope/);
  assert.equal(JSON.stringify(s), was);
});
