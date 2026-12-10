// The "leaks" check through the Problems run: a GUI trigger with "Position of unit" and no remove is listed, its quick fix
// makes the edit through the project's edit log (one step) and the trigger is then not listed, and the same trigger written
// with the remove by hand never was. Script text in the custom script header is looked at too.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { W3Api } from "../../extensions/api";
import { MCP_EDITS_SERVICE } from "../../extensions/services";
import { fakeReadTriggers } from "../../lib/testhelpers/triggers";
import { TRIGGERS_ROOT } from "../../lib/triggers/project";
import { mapChecks } from "./mapchecks";
import { RunScope } from "./runscope";

const TRIGGER_DATA = `
[TriggerTypes]
integer=0,1,1,Integer
unit=0,1,1,Unit
unitcode=0,1,1,Unit-Type,integer
player=0,1,1,Player
location=0,1,1,Point
scriptcode=0,0,0,Script Code,string
AnyGlobal=0,0,0,Any Variable
[TriggerActions]
MakeUnit=0,unitcode,player,location
_MakeUnit_DisplayName="Create Unit At Point"
SetVariable=0,AnyGlobal,Null
CustomScriptCode=0,scriptcode
[TriggerCalls]
GetUnitLoc=0,1,location,unit
_GetUnitLoc_DisplayName="Position of Unit"
TriggerUnit=0,0,unit
`;
const COMMON = "native GetUnitLoc takes unit whichUnit returns location\nnative RemoveLocation takes location whichLocation returns nothing\nnative GetLocationX takes location l returns real\n";

const call = (name: string, params: unknown[] = []) => ({ type: 2, value: name, call: { kind: 3, name, hasParams: true, params, trailer: 0 } });
const eca = (name: string, params: unknown[]) => ({ kind: 2, name, enabled: true, params, children: [] });
const make = (loc: unknown) => eca("MakeUnit", [{ type: 3, value: "hfoo" }, { type: 0, value: "PlayerRed" }, loc]);
const tree = (ecas: unknown[], variables: unknown[] = []) => JSON.stringify({
  reforged: false, version: 4, counts: [], unknown: 2, variables,
  items: [{ type: 8, name: "Spawn", description: "", isComment: 0, id: 50331649, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 0, ecas }],
});

/** A fake project whose edit log writes straight into `files`; `edits` records the titles of its steps. */
function project(files: Record<string, string>) {
  const edits: string[] = [];
  const w3 = {
    workspace: {
      project: () => ({ root: "/p", name: "p" }),
      files: () => Object.keys(files).map((path) => ({ path, size: 1, modified: 1 })),
      readText: async (p: string) => { if (p in files) return files[p]; throw new Error(`no ${p}`); },
      readTriggers: fakeReadTriggers((p) => files[p]),
      // What the backend's plan does, for the tree alone: the root file's text.
      planTriggers: async (save: { file: unknown }) => ({ write: [{ path: TRIGGERS_ROOT, text: JSON.stringify(save.file) }], delete: [] }),
      exists: async (p: string) => p in files,
    },
    game: { readText: async (p: string) => { if (p === "UI\\TriggerData.txt") return TRIGGER_DATA; if (/common\.j$/i.test(p)) return COMMON; if (/blizzard\.j$/i.test(p)) return ""; throw new Error(`no ${p}`); }, resolveMany: async () => [] },
    backend: { invoke: async () => { throw new Error("not here"); } },
    services: {
      get: async (id: string) => {
        assert.equal(id, MCP_EDITS_SERVICE);
        return { edit: async (title: string, change: () => Promise<{ path: string; text: string | null }[]>) => { edits.push(title); for (const f of await change()) if (f.text !== null) files[f.path] = f.text; return true; } };
      },
    },
  } as unknown as W3Api;
  const run = () => mapChecks(w3, () => new RunScope(w3)).find((c) => c.id === "leaks")!.run();
  return { run, edits };
}

test("a trigger with Position of Unit and no remove is listed; the quick fix makes one edit and the trigger is no longer listed", async () => {
  const files: Record<string, string> = { [TRIGGERS_ROOT]: tree([make(call("GetUnitLoc", [call("TriggerUnit")]))]) };
  const { run, edits } = project(files);
  const found = await run();
  assert.deepEqual(found.map((p) => [p.severity, p.location, p.message]), [["info", "Spawn", "Action 1: Create Unit At Point: Position of Unit makes a point and nothing removes it; RemoveLocation would"]]);
  assert.deepEqual(found[0].reveal, { command: "w3.triggers.reveal", args: ["Spawn", { id: 50331649, path: [0] }] });
  assert.deepEqual(found[0].fixes?.map((f) => f.label), ["Store and remove"]);
  await found[0].fixes![0].run();
  assert.equal(edits.length, 1);
  assert.deepEqual(await run(), []);
  const after = JSON.parse(files[TRIGGERS_ROOT]);
  assert.deepEqual(after.items[0].ecas.map((e: { name: string }) => e.name), ["SetVariable", "MakeUnit", "CustomScriptCode"]);
  assert.deepEqual(after.variables.map((v: { name: string; type: string }) => [v.name, v.type]), [["TempPoint", "location"]]);
  // A second click on the old button changes nothing and says why.
  await assert.rejects(found[0].fixes![0].run(), /Nothing was changed/);
  assert.equal(JSON.stringify(JSON.parse(files[TRIGGERS_ROOT])), JSON.stringify(after));
});

test("the same trigger written with the remove by hand is not listed", async () => {
  const hand = [eca("SetVariable", [{ type: 1, value: "TempPoint" }, call("GetUnitLoc", [call("TriggerUnit")])]), make({ type: 1, value: "TempPoint" }), eca("CustomScriptCode", [{ type: 3, value: "call RemoveLocation(udg_TempPoint)" }])];
  assert.deepEqual(await project({ [TRIGGERS_ROOT]: tree(hand) }).run(), []);
  assert.deepEqual(await project({ "map/war3map.w3i.json": "{}" }).run(), []);
});

test("a leak in the custom script header is listed at its line; the removed one is not", async () => {
  const header = (body: string) => `function Boot takes unit u returns nothing\n    local location l = GetUnitLoc(u)\n${body}endfunction\n`;
  const files = (text: string) => ({ [TRIGGERS_ROOT]: tree([]), "map/triggers/header.j": text });
  const found = await project(files(header(""))).run();
  assert.deepEqual(found.map((p) => [p.severity, p.location, p.message]), [["info", "map/triggers/header.j:2", "line 2: Boot: point made by GetUnitLoc is kept in l and never removed; RemoveLocation would remove it"]]);
  assert.deepEqual(await project(files(header("    call RemoveLocation(l)\n"))).run(), []);
});
