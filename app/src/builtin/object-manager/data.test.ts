import assert from "node:assert/strict";
import { test } from "node:test";
import { ProjectGuard, buildTree, matchSet, editCommand, editLabel, groupActions, idsInText, mapSummary, markUnused, nodeActions, objectKinds, objectRefs, placedPath, scriptUses, triggersUsing, unusedWhy, usedIds, usedKey, wordsOf, guiWords, type MapContents, type Node } from "./data";

const ids = new Set(["Xs01", "Y01q", "h000"]);

test("object references: lists and single values, not the object itself", () => {
  const refs = objectRefs([{ ext: "w3u", label: "Unit", objects: [
    { id: "h000", base: "hfoo", mods: [{ value: "AHbz,Y01q,Xs01" }, { value: 12 }, { value: "h000" }] },
    { base: "hpea", mods: [{ value: "Y01q" }] },
  ] }], ids, (id) => id.toUpperCase());
  assert.deepEqual([...refs.get("Y01q")!.keys()].sort(), ["Unit: H000", "Unit: HPEA"]);
  assert.deepEqual(refs.get("Y01q")!.get("Unit: H000"), { kind: "object", ext: "w3u", id: "h000" });
  assert.equal(refs.has("h000"), false);
});

test("object references in a version 3 object's sets", () => {
  const refs = objectRefs([{ ext: "w3a", label: "Ability", objects: [{ id: "Xs01", base: "AHbz", sets: [{ mods: [{ value: "Y01q" }] }] }] }], ids, (id) => id);
  assert.deepEqual([...refs.get("Y01q")!.keys()], ["Ability: Xs01"]);
});

test("ids in texts: whole words of JASS, Lua and JSON only", () => {
  assert.deepEqual(idsInText("call CreateUnit(p, 'h000', 0, 0, 0)", ids), ["h000"]);
  assert.deepEqual(idsInText('CreateItem(FourCC("Xs01"), 0, 0) "id":"Y01q"', ids).sort(), ["Xs01", "Y01q"]);
  assert.deepEqual(idsInText("xh000 h0001 h000x", ids), []);
});

test("only custom objects count, wherever they are in the tree", () => {
  const tree: Node[] = [{ label: "Custom", children: [{ label: "Units", children: [
    { label: "a", ref: "aaaa", custom: true }, { label: "b", ref: "bbbb", custom: true },
  ] }] }, { label: "Placed", ref: "cccc" }];
  assert.equal(markUnused(tree, (id) => id === "aaaa"), 1);
  const units = tree[0].children![0].children!;
  assert.equal(units[0].unused, false);
  assert.equal(units[1].unused, true);
  assert.equal(tree[1].unused, undefined);
});

test("project guard: a build for the previous project is dropped after a switch", () => {
  const g = new ProjectGuard("A");
  const slow = g.begin();
  assert.equal(g.valid(slow, "A"), true);
  assert.equal(g.switched("A"), false, "same project: no switch");
  assert.equal(g.switched("B"), true);
  assert.equal(g.valid(slow, "B"), false, "old build, even though the root now differs from its own");
  assert.equal(g.valid(slow, "A"), false);
  const fresh = g.begin();
  assert.equal(g.valid(fresh, "B"), true);
});

test("project guard: switching back and forth keeps only the last build", () => {
  const g = new ProjectGuard("A");
  const a1 = g.begin();
  g.switched("B"); const b = g.begin();
  g.switched("A"); const a2 = g.begin();
  assert.equal(g.valid(a1, "A"), false);
  assert.equal(g.valid(b, "A"), false);
  assert.equal(g.valid(a2, "A"), true);
});

test("project guard: rows of another project are not owned", () => {
  const g = new ProjectGuard("A");
  assert.equal(g.owns("A", "A"), true);
  g.switched("B");
  assert.equal(g.owns("A", "B"), false);
  assert.equal(g.owns("B", "B"), true);
});

test("project guard: rows aren't owned while another project is open but unannounced", () => {
  const g = new ProjectGuard("A");
  // Opening B failed half way: the workspace holds B, the guard was never told, A's rows still show.
  assert.equal(g.owns("A", "B"), false);
  assert.equal(g.owns("A", "A"), true);
});

let editorId = 0;
const placed = (id: string, player?: number) => ({ id, position: [64 * editorId, 0], editorId: editorId++, ...(player === undefined ? {} : { player }) });
const contents = (extra: Partial<MapContents> = {}): MapContents => ({
  units: [placed("hfoo", 0), placed("hfoo", 0), placed("hkni", 1), placed("nwlf", 24), placed("sloc", 0), placed("ratc", 27)],
  doodads: [placed("LTlt"), placed("LTlt"), placed("ARrk")],
  kindOf: (id) => (id === "ratc" ? "w3t" : id === "LTlt" ? "w3b" : id === "ARrk" ? "w3d" : "w3u"),
  nameOf: (id) => id,
  custom: [{ ext: "w3u", label: "Units", ids: [{ id: "h000", base: "hfoo" }] }, { ext: "w3a", label: "Abilities", ids: [{ id: "A000", base: "AHbz" }, { id: "A001", base: "AHbz" }] }],
  regions: [{ name: "Gate", left: 0, right: 1, bottom: 0, top: 1 }], cameras: [], sounds: [{ name: "gg_snd_Boom", file: "Boom.wav", flags: 0 }],
  triggers: { reforged: false, version: 7, counts: [], unknown: 2, variables: [{ name: "Count", type: "integer" } as never], items: [
    { type: 4, id: 0, name: "Cat", isComment: 0, expanded: 1, parent: -1 } as never,
    { type: 8, name: "Init", description: "", isComment: 0, id: 0, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 0, ecas: [] },
    { type: 16, name: "Note", description: "", isComment: 1, id: 1, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 0, ecas: [] },
  ] },
  imports: [], objects: [], texts: [],
  info: { name: "Smoke", playableWidth: 84, playableHeight: 76, tileset: "L" },
  ...extra,
});

test("Map Summary: what the map holds, counted per kind as the World Editor's rows", () => {
  const rows = new Map(mapSummary(contents()));
  assert.equal(rows.get("Map Name"), "Smoke");
  assert.equal(rows.get("Playable Map Size"), "84 × 76");
  // Start locations and items aren't units; units are counted per owner too.
  assert.equal(rows.get("Total Units"), "4");
  assert.equal(rows.get("Units (Player 1)"), "2");
  assert.equal(rows.get("Units (Player 2)"), "1");
  assert.equal(rows.get("Units (Neutral Hostile)"), "1");
  assert.equal(rows.get("Items"), "1");
  assert.equal(rows.get("Doodads (Trees/Destructibles)"), "2");
  assert.equal(rows.get("Doodads (Other)"), "1");
  assert.equal(rows.get("Regions"), "1");
  assert.equal(rows.get("Cameras"), "0");
  // Comments aren't triggers.
  assert.equal(rows.get("Triggers"), "1");
  assert.equal(rows.get("Variables"), "1");
  assert.equal(rows.get("Sounds"), "1");
  assert.equal(rows.get("Custom Objects (Total)"), "3");
  assert.equal(rows.get("Custom Units"), "1");
  assert.equal(rows.get("Custom Abilities"), "2");
  assert.equal(rows.get("Custom Upgrades"), "0");
  // Without war3map.w3i: no name rows, the counts still.
  assert.equal(new Map(mapSummary(contents({ info: null }))).has("Map Name"), false);
});

test("Object Manager actions: rename and delete where the owning editor can, play for sounds", () => {
  const tree = buildTree(contents());
  const find = (label: RegExp): Node => {
    const walk = (ns: Node[]): Node | undefined => { for (const n of ns) { if (label.test(n.label)) return n; const k = walk(n.children ?? []); if (k) return k; } return undefined; };
    return walk(tree)!;
  };
  const custom = find(/^h000$/), placedType = find(/^hfoo \(2\)$/), trigger = find(/^Init$/), sound = find(/^Boom$/), variable = find(/^Count$/), region = find(/^Gate$/);
  assert.deepEqual(nodeActions(custom), { edit: true, rename: true, remove: true, play: false });
  // A standard object's type: only going to it. A region: renamed and deleted in the terrain editor's Regions tab.
  assert.deepEqual(nodeActions(placedType), { edit: true, rename: false, remove: false, play: false });
  assert.deepEqual(nodeActions(region), { edit: true, rename: true, remove: true, play: false });
  // A placed object: deleted in the terrain editor, not renamed (the World Editor has no rename for gg_unit_… names).
  const placedOne = placedType.children![0];
  assert.deepEqual(nodeActions(placedOne), { edit: true, rename: false, remove: true, play: false });
  assert.equal(placedOne.placed, true);
  assert.deepEqual(region.item, { group: "regions", name: "Gate" });
  assert.deepEqual(nodeActions(trigger), { edit: true, rename: true, remove: true, play: false });
  assert.deepEqual(nodeActions(sound), { edit: true, rename: true, remove: true, play: true });
  assert.deepEqual(sound.target, { kind: "sounds", name: "gg_snd_Boom", file: "Boom.wav" });
  assert.deepEqual(nodeActions(variable), { edit: true, rename: true, remove: true, play: false });
  // A group has nothing to go to.
  assert.deepEqual(nodeActions(tree[0]), { edit: false, rename: false, remove: false, play: false });
});

test("Object Manager: an import row can be renamed and removed (through the Import Manager); the group can't", () => {
  const tree = buildTree(contents({ imports: ["war3mapImported\\a.mdx"] }));
  const imp = tree.find((n) => n.label.startsWith("Imported files"))!.children![0];
  assert.deepEqual(imp.target, { kind: "imports", path: "war3mapImported\\a.mdx" });
  assert.deepEqual(nodeActions(imp), { edit: true, rename: true, remove: true, play: false });
  // Control: a target without the path (nothing to name to the Import Manager) offers neither.
  assert.deepEqual(nodeActions({ label: "x", target: { kind: "imports" } }), { edit: true, rename: false, remove: false, play: false });
});

test("Object Manager groups: Expand or Collapse, and the editor of their entries; cameras are renamed in their tab", () => {
  const tree = buildTree(contents({ cameras: [{ name: "Intro", targetX: 0, targetY: 0 }] }));
  const group = (start: string) => tree.find((n) => n.label.startsWith(start))!;
  const labels = (n: Node, open = false) => groupActions(n, open).map((a) => a.label);
  assert.deepEqual(labels(group("Units")), ["Expand", "Open Object Editor"]);
  assert.deepEqual(labels(group("Units"), true), ["Collapse", "Open Object Editor"]);
  // While a filter is on the groups open by themselves: no toggle that would do nothing, open or not.
  assert.deepEqual(groupActions(group("Units"), true, true).map((a) => a.label), ["Open Object Editor"]);
  assert.deepEqual(groupActions(group("Units"), false, true).map((a) => a.label), ["Open Object Editor"]);
  assert.deepEqual(group("Units").opens, { label: "Open Object Editor", command: "w3.objectEditor.open", args: ["w3u"] });
  assert.deepEqual(group("Regions").opens, { label: "Open Regions Tab", command: "w3.terrain.groupItemAction", args: ["regions", null, "select"] });
  assert.deepEqual(group("Cameras").opens?.args, ["cameras", null, "select"]);
  assert.equal(group("Triggers").opens?.command, "w3.triggers.open");
  assert.equal(group("Imported files").opens?.command, "w3.imports.open");
  // A group with nothing under it still opens its editor; nothing to expand.
  assert.deepEqual(labels(group("Imported files")), ["Open Import Manager"]);
  // A kind of custom objects opens that kind; the custom objects' group only expands.
  const customs = group("Custom objects");
  assert.deepEqual(labels(customs), ["Expand"]);
  assert.deepEqual(customs.children!.find((n) => n.label.startsWith("Abilities"))!.opens?.args, ["w3a"]);
  // Control: an entry without children or editor has no group menu.
  assert.deepEqual(groupActions({ label: "x" }, false), []);
  const cam = group("Cameras").children![0];
  assert.deepEqual(cam.item, { group: "cameras", name: "Intro" });
  assert.deepEqual(nodeActions(cam), { edit: true, rename: true, remove: true, play: false });
});

test("project guard: a project that is open but not yet announced is stale until switched", () => {
  const g = new ProjectGuard("A");
  assert.equal(g.stale("A"), false);
  assert.equal(g.stale("B"), true, "open() already set B, onDidChange has not fired");
  g.switched("B");
  assert.equal(g.stale("B"), false);
});

test("object kinds: an open editor's data wins over the saved file, kind by kind, with its names", () => {
  const kinds: [string, string][] = [["w3u", "Units"], ["w3a", "Abilities"], ["w3q", "Upgrades"]];
  const saved = new Map([
    ["w3u", { custom: [{ id: "h000", base: "hfoo" }, { id: "h001", base: "hkni" }], original: [{ base: "hpea", mods: [{ value: 1 }] }] }],
    ["w3a", { custom: [{ id: "A000", base: "AHbz" }] }],
    ["w3q", null],
  ]);
  // The unit editor deleted h001 (unsaved) and renamed h000; abilities have no open editor.
  const live = new Map([["w3u", { custom: [{ id: "h000", base: "hfoo" }], original: [], names: new Map([["h000", "Captain"]]) }]]);
  const k = objectKinds(kinds, saved, live);
  assert.deepEqual(k.custom.map((c) => [c.ext, c.label, c.ids.map((o) => o.id)]), [["w3u", "Units", ["h000"]], ["w3a", "Abilities", ["A000"]], ["w3q", "Upgrades", []]]);
  assert.deepEqual(k.objects.map((o) => [o.label, o.objects.length]), [["Unit", 1], ["Ability", 1], ["Upgrade", 0]]);
  assert.deepEqual([...k.names], [["h000", "Captain"]]);
  // Without an open editor: the saved file, standard objects' changes included.
  const s = objectKinds(kinds, saved, new Map());
  assert.deepEqual(s.custom[0].ids, [{ id: "h000", base: "hfoo" }, { id: "h001", base: "hkni" }]);
  assert.equal(s.objects[0].objects.length, 3);
});

test("placed objects: thousands of one type are grouped without copying the list per object", () => {
  // Many enough that copying the list per object (about 5e10 element copies at this size) is far over the bound. The bound
  // is wide because parallel sessions load the machine; the grouping takes about 0.5 s.
  const many = Array.from({ length: 400000 }, (_, i) => ({ id: "LTlt", position: [i, 0], editorId: i }));
  const t0 = performance.now();
  const tree = buildTree(contents({ units: [], doodads: many }));
  const ms = performance.now() - t0;
  const dest = tree.find((n) => n.label.startsWith("Destructables"))!;
  assert.equal(dest.label, "Destructables (400000)");
  assert.equal(dest.children![0].children!.length, 400000);
  // Copying the list for each object took seconds here; grouping by pushing takes milliseconds.
  assert.ok(ms < 30000, `buildTree took ${ms.toFixed(0)} ms`);
});

test("Edit Object Properties selects a region or camera in its tab; the usage lookup covers regions, cameras and variables", () => {
  const tree = buildTree(contents({ cameras: [{ name: "Intro", targetX: 1, targetY: 2 } as never] }));
  const find = (label: RegExp): Node => {
    const walk = (ns: Node[]): Node | undefined => { for (const n of ns) { if (label.test(n.label)) return n; const k = walk(n.children ?? []); if (k) return k; } return undefined; };
    return walk(tree)!;
  };
  assert.deepEqual(editCommand(find(/^Gate$/)), { command: "w3.terrain.groupItemAction", args: ["regions", "Gate", "select"] });
  assert.deepEqual(editCommand(find(/^Intro$/)), { command: "w3.terrain.groupItemAction", args: ["cameras", "Intro", "select"] });
  assert.equal(editCommand(find(/^Init$/)), null);
  assert.equal(editLabel(find(/^Gate$/)), "Edit Object Properties");
  assert.equal(editLabel({ ...find(/^Gate$/), placed: true }), "Properties…");
  const refs = new Map([["gg_rct_Gate", new Set(["B", "A"])], ["gg_cam_Intro", new Set(["C"])], ["udg:Count", new Set(["A"])]]);
  assert.deepEqual(triggersUsing(refs, find(/^Gate$/)), ["A", "B"]);
  assert.deepEqual(triggersUsing(refs, find(/^Intro$/)), ["C"]);
  assert.deepEqual(triggersUsing(refs, find(/^Count$/)), ["A"]);
  assert.deepEqual(triggersUsing(refs, find(/^Regions/)), []);
});

test("View In Object Manager: the rows down to a placed object, by creation number, else by type and place", () => {
  // The World Editor's F1 (Edit > View Selection > View In Object Manager) opens its Object Manager on the selected
  // object: Units, the type's row opened, the object's row (we-drive, branch we-compare-5, 2026-11-18).
  const farm = (editorId: number, x: number) => ({ id: "hhou", position: [x, 0], player: 0, editorId });
  const tree = buildTree(contents({ units: [farm(1, 0), farm(2, 512), placed("hfoo", 0)], doodads: [{ id: "LTlt", position: [64, 64], editorId: 7 }] }));
  const path = placedPath(tree, { id: "hhou", editorId: 2, x: 999, y: 999 });
  assert.deepEqual(path, ["/Units (3)", "/Units (3)/hhou (2)", "/Units (3)/hhou (2)/hhou 0002"]);
  // A ref without a creation number: by type and place.
  assert.deepEqual(placedPath(tree, { id: "LTlt", x: 64, y: 64 }), ["/Destructables (1)", "/Destructables (1)/LTlt (1)", "/Destructables (1)/LTlt (1)/LTlt 0007"]);
  assert.equal(placedPath(tree, { id: "hhou", x: 64, y: 64 }), null, "no farm there");
  assert.equal(placedPath(tree, { id: "hkni", editorId: 1, x: 0, y: 0 }), null, "another type with that number");
});

test("used objects: what only unused objects name is unused too", () => {
  const all = new Set(["h000", "A000", "A001", "B000", "A002", "A003", "h001"]);
  const by = (...users: string[]) => new Map(users.map((id) => [`x: ${id}`, { kind: "object" as const, ext: "w3u", id }]));
  const users = new Map([
    ["A000", by("h000")], // the placed footman's ability
    ["B000", by("A000")], // and that ability's buff
    ["A001", by("h001")], // an unused unit's ability
    ["A002", by("A003")], ["A003", by("A002")], // two that name only each other
    ["h001", by("hpea")], // a game object's (the Peasant builds it)
  ]);
  const used = usedIds(all, (id) => id === "h000", users);
  assert.deepEqual([...used].sort(), ["A000", "A001", "B000", "h000", "h001"]);
  assert.deepEqual([...usedIds(all, () => false, new Map())], []);
});

/** The rows with a `useKey`, marked as index.ts marks them: by `usedKey` against the map's uses. */
function unusedLabels(extra: Partial<MapContents>, uses: Parameters<typeof usedKey>[1]): string[] {
  const tree = buildTree(contents({ cameras: [{ name: "Intro", targetX: 0, targetY: 0 }, { name: "Cut", targetX: 0, targetY: 0 }], regions: [
    { name: "Gate", left: 0, right: 1, bottom: 0, top: 1 }, { name: "Rain", left: 0, right: 1, bottom: 0, top: 1, weather: "0x52524E31", sound: "" },
    { name: "Hum", left: 0, right: 1, bottom: 0, top: 1, weather: "0x00000000", sound: "gg_snd_x" }, { name: "Spare", left: 0, right: 1, bottom: 0, top: 1, weather: "0x00000000", sound: "" }] , ...extra }));
  markUnused(tree, (key) => (key.includes(":") ? usedKey(key, uses) : true));
  const out: string[] = [];
  const walk = (ns: Node[]) => { for (const n of ns) { if (n.unused) out.push(n.label); walk(n.children ?? []); } };
  walk(tree);
  return out;
}

test("Unused only: variables, regions and cameras no text names; a region with weather or a sound is in use", () => {
  const vars = [{ name: "Count", type: "integer" }, { name: "Kept", type: "integer" }, { name: "Other", type: "integer" }] as never;
  const triggers = { ...contents().triggers!, variables: vars };
  const words = wordsOf("call SetCount(udg_count) set GG_RCT_gate = null function F() call x(gg_cam_Intro)");
  assert.deepEqual(unusedLabels({ triggers }, { words, imports: new Set() }), ["Spare", "Cut", "Kept", "Other"]);
  // Names are told case-insensitively; a variable counts as udg_<name>, not as its bare word.
  assert.equal(usedKey("var:Count", { words: wordsOf("count"), imports: null }), false);
  assert.equal(usedKey("var:Count", { words: wordsOf("UDG_COUNT"), imports: null }), true);
  // A text that couldn't be read: nothing is unused.
  assert.deepEqual(unusedLabels({ triggers }, { words: null, imports: null }), []);
});

test("Unused only: the map script's own declarations and initialisers don't count as use", () => {
  const jass = "globals\n  integer udg_Count = 0\n  rect gg_rct_Gate = null\nendglobals\nfunction InitGlobals takes nothing returns nothing\n  set udg_Count = 0\nendfunction\nfunction CreateRegions takes nothing returns nothing\n  set gg_rct_Gate = Rect(0., 0., 1., 1.)\nendfunction\nfunction Mine takes nothing returns nothing\n  call RemoveRect(gg_rct_Spare)\nendfunction\n";
  const w = wordsOf(scriptUses(jass));
  assert.deepEqual([w.has("udg_count"), w.has("gg_rct_gate"), w.has("gg_rct_spare")], [false, false, true]);
  const lua = "function InitGlobals()\n  udg_Count = 0\nend\nfunction CreateCameras()\n  gg_cam_Intro = CreateCameraSetup()\nend\nfunction Mine()\n  print(udg_Kept)\nend\n";
  const l = wordsOf(scriptUses(lua));
  assert.deepEqual([l.has("udg_count"), l.has("gg_cam_intro"), l.has("udg_kept")], [false, false, true]);
});

test("Unused only: GUI parameters name variables (as udg_), regions and Custom Script text; initial values count", () => {
  const eca = (params: unknown[], children: unknown[] = []) => ({ kind: 2, name: "X", enabled: true, params, children });
  const file = { ...contents().triggers!, variables: [{ name: "A", type: "string", initialValue: "udg_chained" }] as never, items: [
    { type: 8, name: "T", description: "", isComment: 0, id: 0, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: -1, ecas: [
      eca([{ type: 1, value: "Count" }, { type: 3, value: "x", call: { name: "f", params: [{ type: 1, value: "gg_rct_Gate" }] } }], [eca([{ type: 3, value: "call Foo(gg_cam_Intro)" }, { type: 1, value: "Arr", index: { type: 1, value: "Idx" } }])]),
    ] } as never,
  ] };
  const w = guiWords(file);
  for (const k of ["udg_count", "gg_rct_gate", "gg_cam_intro", "udg_arr", "udg_idx", "udg_chained"]) assert.ok(w.has(k), k);
  assert.equal(w.has("udg_other"), false);
});

test("Unused only: imports by their path; none when the references couldn't be read", () => {
  const imports = ["war3mapImported\\a.mdx", "war3mapImported\\b.blp"];
  const used = new Set(["war3mapimported\\a.mdx"]);
  assert.deepEqual(unusedLabels({ imports }, { words: new Set(), imports: used }).filter((l) => l.startsWith("war3map")), ["war3mapImported\\b.blp"]);
  assert.deepEqual(unusedLabels({ imports }, { words: new Set(), imports: null }).filter((l) => l.startsWith("war3map")), []);
});

test("Unused only: each kind's mark says what was looked at", () => {
  const tree = buildTree(contents({ imports: ["a.blp"], cameras: [{ name: "Intro", targetX: 0, targetY: 0 }] }));
  const all: Node[] = [];
  const walk = (ns: Node[]) => { for (const n of ns) { all.push(n); walk(n.children ?? []); } };
  walk(tree);
  const why = (k: string) => unusedWhy(all.find((n) => n.useKey?.startsWith(k))!, false);
  assert.match(why("var:"), /variable's initial value/);
  assert.match(why("rct:"), /weather effect or ambient sound/);
  assert.match(why("cam:"), /gg_cam_/);
  assert.match(why("imp:"), /path/);
});

test("matchSet: a group stays for a matching child, one walk, unused filter and case", () => {
  const leaf = (label: string, unused?: boolean): Node => ({ label, unused });
  const a = leaf("Footman"), b = leaf("Archer", true), c = leaf("Peasant");
  const g1: Node = { label: "Units", children: [a, b] }, g2: Node = { label: "Other", children: [c] };
  const tree = [g1, g2];
  assert.deepEqual([...matchSet(tree, " FOOT ", false)], [a, g1]);
  assert.deepEqual([...matchSet(tree, "", true)], [b, g1]);
  assert.equal(matchSet(tree, "nothing", false).size, 0);
  assert.equal(matchSet(tree, "", false).size, 5);
  // the detail counts
  assert.ok(matchSet([{ label: "x", detail: "Needle" }], "needle", false).size === 1);
});
