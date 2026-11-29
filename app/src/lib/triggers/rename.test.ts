// Renaming generated globals in triggers (rename.ts) and telling which objects were renamed since the
// last save (renamed.ts).

import assert from "node:assert/strict";
import { test } from "node:test";
import { applyRenames, countRenames, globalRenames, renameInText } from "./rename";
import { SavedNames } from "./renamed";
import type { Eca, Param, TriggerFile } from "./wtg";

const v = (value: string): Param => ({ type: 1, value });
const eca = (name: string, params: Param[], children: Eca[] = []): Eca => ({ kind: 2, name, enabled: true, params, children });
const file = (ecas: Eca[]): TriggerFile => ({
  reforged: true, version: 7, counts: [], unknown: 2, variables: [],
  items: [{ type: 8, name: "T", description: "", isComment: 0, id: 1, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 0, ecas }],
});

test("names become globals as the map script makes them; unchanged ones are left out", () => {
  assert.deepEqual([...globalRenames("rct", [["Arena Gate", "Arena Door"], ["Same", "Same"], ["A B", "A_B"]])], [["gg_rct_Arena_Gate", "gg_rct_Arena_Door"]]);
});

test("script text changes only whole identifiers, all renames in one pass", () => {
  const r = new Map([["gg_rct_A", "gg_rct_B"], ["gg_rct_B", "gg_rct_A"]]);
  assert.equal(renameInText("call F(gg_rct_A, gg_rct_B, gg_rct_AB, xgg_rct_A, gg_rct_A2)", r), "call F(gg_rct_B, gg_rct_A, gg_rct_AB, xgg_rct_A, gg_rct_A2)");
  assert.equal(renameInText("gg_rct_A", new Map()), "gg_rct_A");
});

test("GUI parameters (nested calls and array indexes too) always follow; script text only when asked", () => {
  const r = globalRenames("rct", [["Old", "New"]]);
  const make = () => file([
    eca("Move", [v("gg_rct_Old"), { type: 2, value: "Center", call: { kind: 3, name: "Center", hasParams: true, params: [v("gg_rct_Old")] } }]),
    eca("If", [], [eca("Pick", [{ type: 1, value: "Arr", index: v("gg_rct_Old") }, v("gg_rct_Older")])]),
    eca("CustomScriptCode", [{ type: 3, value: "call RemoveRect(gg_rct_Old)" }]),
  ]);
  const header = { text: "// gg_rct_Old here\nset x = gg_rct_Old" as string | null };
  const scripts = [{ get: () => header.text, set: (t: string) => { header.text = t; } }];
  const f = make();
  assert.deepEqual(countRenames(f, [header.text], r), { gui: 3, script: 3 });
  assert.deepEqual(applyRenames(f, scripts, r, false), { gui: 3, script: 0 });
  assert.equal(header.text, "// gg_rct_Old here\nset x = gg_rct_Old", "the script wasn't to change");
  assert.match(JSON.stringify(f), /gg_rct_Older/);
  assert.doesNotMatch(JSON.stringify(f).replace(/gg_rct_Older/g, ""), /gg_rct_Old"/);
  const g = make();
  assert.deepEqual(applyRenames(g, scripts, r, true), { gui: 3, script: 3 });
  assert.equal(header.text, "// gg_rct_New here\nset x = gg_rct_New");
  assert.equal((g.items[0] as { ecas: Eca[] }).ecas[2].params[0].value, "call RemoveRect(gg_rct_New)");
});

test("renamed since the last save: edited copies count as the object, undo's old one too; new objects don't", () => {
  type O = { name: string };
  const names = new SavedNames<O>();
  const a: O = { name: "A" }, b: O = { name: "B" };
  names.saved([a, b]);
  assert.deepEqual(names.renamed([a, b]), []);
  const a2 = names.copy(a, { ...a, name: "A2" });
  const fresh: O = { name: "Fresh" };
  assert.deepEqual(names.renamed([a2, b, fresh]), [["A", "A2"]]);
  // Saved: the copy's name is the saved one now; undo brings back the old object, a rename back.
  names.saved([a2, b, fresh]);
  assert.deepEqual(names.renamed([a2, b, fresh]), []);
  assert.deepEqual(names.renamed([a, b]), [["A2", "A"]]);
  // Deleted and made again with the same name: a new object, no rename.
  assert.deepEqual(names.renamed([{ name: "B2" }]), []);
});

test("what one edit renamed: copies of the same object under another name, nothing for new or unchanged ones", () => {
  type O = { name: string; x?: number };
  const names = new SavedNames<O>();
  const a: O = { name: "A" }, b: O = { name: "B" };
  const moved = names.copy(b, { ...b, x: 1 });
  assert.deepEqual(names.renamedBetween([a, b], [a, moved]), [], "moved, not renamed");
  const a2 = names.copy(a, { ...a, name: "A2" });
  const fresh: O = { name: "A" };
  assert.deepEqual(names.renamedBetween([a, b], [a2, b, fresh]), [["A", "A2"]], "a new object with the old name isn't the renamed one");
  assert.deepEqual(names.renamedBetween([a2, b], [a, b]), [["A2", "A"]], "undo is the rename back");
  assert.deepEqual(names.renamedBetween([a, b], [b]), [], "deleted");
});

test("at save: what the open Trigger Editor followed is only kept, the rest is renamed, by object and not by name", () => {
  type O = { name: string };
  const names = new SavedNames<O>();
  const a: O = { name: "A" }, b: O = { name: "B" };
  names.saved([a, b]);
  // A renamed to A2 with the editor following it; B renamed to B2 with no editor open.
  const a2 = names.copy(a, { name: "A2" }), b2 = names.copy(b, { name: "B2" });
  const f = names.follow([a, b], [a2, b]);
  assert.deepEqual(f.pairs, [["A", "A2"]]);
  f.took();
  assert.deepEqual(names.renamedAtSave([a2, b2]), { pending: [["B", "B2"]], followed: [["A", "A2"]] });
  // Undo of the edit: the editor took it back, nothing is followed or pending; redo, followed again.
  f.undo();
  assert.deepEqual(names.renamedAtSave([a, b]), { pending: [], followed: [] });
  f.redo();
  assert.deepEqual(names.renamedAtSave([a2, b]), { pending: [], followed: [["A", "A2"]] });
  // A rename after one the editor didn't get: it holds the saved name, so the second can't be followed.
  const b3 = names.copy(b2, { name: "B3" });
  assert.deepEqual(names.follow([a2, b2], [a2, b3]).pairs, [], "the editor still holds B, not B2");
  // Saved: what the editor holds is the saved name.
  names.saved([a2, b3]);
  assert.deepEqual(names.renamedAtSave([a2, b3]), { pending: [], followed: [] });
});

test("a region given a renamed one's old name before the save: the references to that name aren't renamed", () => {
  type O = { name: string };
  const names = new SavedNames<O>();
  const gate: O = { name: "Gate" };
  names.saved([gate]);
  const door = names.copy(gate, { name: "Door" });
  // Control: nothing new made, the triggers must follow Gate -> Door.
  assert.deepEqual(names.renamedAtSave([door]), { pending: [["Gate", "Door"]], followed: [] });
  // A new region named Gate: references to gg_rct_Gate are its now.
  const newGate: O = { name: "Gate" };
  assert.deepEqual(names.renamedAtSave([door, newGate]), { pending: [], followed: [] });
  // The followed rename: the editor holds Door, and the new Gate's references are left alone at save as well.
  const f = names.follow([gate], [door]);
  f.took();
  assert.deepEqual(names.renamedAtSave([door, newGate]), { pending: [], followed: [["Gate", "Door"]] });
  // Renamed objects swapping names are not "new": both pairs stay.
  const b: O = { name: "B" };
  const names2 = new SavedNames<O>();
  names2.saved([gate, b]);
  const gb = names2.copy(gate, { name: "B" }), bg = names2.copy(b, { name: "Gate" });
  assert.deepEqual(names2.renamedAtSave([gb, bg]).pending, [["Gate", "B"], ["B", "Gate"]]);
});
