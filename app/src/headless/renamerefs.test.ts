// Change Object Id and Rename Variable over the real backend (`w3proj serve-backend`, headless/rustbackend.ts) on a copy
// of the mini map with made-up references of several kinds: the plan's files written through the MCP edit log (as the
// command does), the references gone from the old name and at the new one, the rest of each file byte for byte, and the
// log's undo putting every file of the project back byte for byte. Refusals change nothing.

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { LiveModel, LiveStep, W3Api } from "../extensions/api";
import { headless } from "./host";
import { rustBackend } from "./rustbackend";
import { fixturePath, repoPath } from "../lib/testhelpers/testutil";
import { readTextFile, writeTextFile } from "../lib/formats/wts";
import { EditLog } from "../builtin/mcp-server/edits";
import { chapterUsages, objectFileStem, planRename, RenameBlocked, takesLive, type RenameEnv } from "../builtin/object-manager/rename";

const cache = join(repoPath("app", "node_modules"), ".cache", "w3-rename-test");
mkdirSync(cache, { recursive: true });
const work = mkdtempSync(join(cache, "run-"));
const backend = rustBackend();
test.after(async () => { await backend.stop(); rmSync(work, { recursive: true, force: true }); });

const json = (root: string, rel: string) => JSON.parse(readFileSync(join(root, rel), "utf8"));
const put = (root: string, rel: string, value: unknown) => writeFileSync(join(root, rel), `${JSON.stringify(value, null, 2)}\n`);

/** A copy of the mini map where the custom unit h001 and the variable fooCount are referred to in several kinds of
 *  place, served. */
function project(name: string): string {
  const root = join(work, name);
  cpSync(fixturePath("mini-map"), root, { recursive: true });
  const w3u = json(root, "map/war3map.w3u.json");
  w3u.custom = [
    { base: "hfoo", id: "h001", mods: [{ field: "unam", type: "string", value: "Made Up" }] },
    { base: "hfoo", id: "h002", mods: [{ field: "utra", type: "string", value: "h001,hfoo" }, { field: "utub", type: "string", value: "Trains h001" }] },
  ];
  put(root, "map/war3map.w3u.json", w3u);
  const units = json(root, "map/war3mapUnits.doo.json");
  units.units[0].id = "h001";
  units.units[0].skinId = "h001";
  put(root, "map/war3mapUnits.doo.json", units);
  const w3i = json(root, "map/war3map.w3i.json");
  w3i.techs = [{ players: 1, id: "h001" }];
  put(root, "map/war3map.w3i.json", w3i);
  const gui = "map/triggers/Foo_Setup/Foo_Init.gui.json";
  const init = readFileSync(join(root, gui), "utf8").replace(/\n  \]\n\}\s*$/, `,
    {"kind":2,"name":"CustomScriptCode","enabled":true,"params":[{"type":3,"value":"call CreateUnit(Player(0), 'h001', 0, 0, 0) // 'h001'"}],"children":[]}
  ]
}
`);
  writeFileSync(join(root, gui), init);
  writeFileSync(join(root, "map/lib.j"), "function Lib takes nothing returns nothing\r\n    call RemoveUnit(gg_unit_h001_0002)\r\n    set udg_fooCount = 1 // udg_fooCount\r\nendfunction\r\n");
  backend.serve(root);
  return root;
}

/** Every file of the project and its hash. */
function hashes(root: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else out.set(relative(root, p).replace(/\\/g, "/"), createHash("sha256").update(readFileSync(p)).digest("hex"));
    }
  };
  walk(root);
  return out;
}

/** The app without a window on the project, and the MCP edit log over its workspace (as the MCP server builds it). */
async function open(root: string): Promise<{ w3: W3Api; log: EditLog }> {
  const h = headless([], {});
  await h.workspace.open(root);
  const w3 = h.w3;
  const log = new EditLog({
    read: (p) => readTextFile(w3.workspace, p).catch(() => null),
    // The headless backend has no delete (the app's does): the file goes from the disk.
    write: async (p, text) => { if (text === null) rmSync(join(root, p)); else await writeTextFile(w3.workspace, p, text); await w3.workspace.refresh(); },
    unsaved: () => [],
    checkpoint: async () => {},
    log: () => {},
  });
  return { w3, log };
}

const env: RenameEnv = {
  holdsIds: (_ext, field) => field === "utra",
  gameOwner: (id) => (id === "hfoo" ? { by: "game", name: "Footman (hfoo)" } : null),
  nameOf: (id) => id,
};

test("Change Object Id h001 → h009: every kind of reference in its file, the rest byte for byte; undo puts every file back", async () => {
  const root = project("object");
  const { w3, log } = await open(root);
  const before = hashes(root);
  const disk = (p: string) => readTextFile(w3.workspace, p).catch(() => null);
  const preview = await planRename(w3, disk, { kind: "object", id: "h001" }, "h009", env);
  assert.deepEqual([...new Set(preview.usages.map((u) => u.category))], ["Triggers", "Scripts", "Object fields", "Placed objects", "Map info"]);
  assert.deepEqual(preview.left.map((u) => u.label).sort(), ["Trigger Foo Init", "Unit: h002 (h002)"]);
  assert.deepEqual(preview.writes.map((w) => w.path).sort(), [
    "map/lib.j", "map/triggers/Foo_Setup/Foo_Init.gui.json", "map/war3map.w3i.json", "map/war3map.w3u.json", "map/war3mapUnits.doo.json"]);

  const wasW3u = readFileSync(join(root, "map/war3map.w3u.json"), "utf8");
  const id = await log.editRecord("Change Object Id h001 to h009", async (read) => {
    const now = await planRename(w3, read, { kind: "object", id: "h001" }, "h009", env);
    assert.equal(now.key, preview.key);
    return now.writes;
  });
  assert.notEqual(id, null);
  const w3u = readFileSync(join(root, "map/war3map.w3u.json"), "utf8");
  // Only the strings changed: the custom id, the list in the other unit; its tooltip stays.
  assert.equal(w3u, wasW3u.replace(`"id": "h001"`, `"id": "h009"`).replace(`"value": "h001,hfoo"`, `"value": "h009,hfoo"`));
  assert.match(w3u, /"Trains h001"/);
  assert.match(readFileSync(join(root, "map/war3mapUnits.doo.json"), "utf8"), /"id": "h009",[\s\S]*"skinId": "h009"/);
  assert.deepEqual(json(root, "map/war3map.w3i.json").techs, [{ players: 1, id: "h009" }]);
  assert.match(readFileSync(join(root, "map/triggers/Foo_Setup/Foo_Init.gui.json"), "utf8"), /CreateUnit\(Player\(0\), 'h009', 0, 0, 0\) \/\/ 'h001'/);
  assert.equal(readFileSync(join(root, "map/lib.j"), "utf8"), "function Lib takes nothing returns nothing\r\n    call RemoveUnit(gg_unit_h009_0002)\r\n    set udg_fooCount = 1 // udg_fooCount\r\nendfunction\r\n");
  // Searched again: the new id has every reference but the mentions, which stay the old id's.
  const count = (list: { count: number }[]) => list.reduce((n, u) => n + u.count, 0);
  const after = await planRename(w3, disk, { kind: "object", id: "h009" }, "h00A", env);
  assert.equal(count(after.usages), count(preview.usages) - count(preview.left));
  assert.deepEqual(after.left, [], "the mentions left say the old id");
  await assert.rejects(planRename(w3, disk, { kind: "object", id: "h001" }, "h00A", env), /isn't a custom object/);

  assert.equal(await log.undo(id!), "Change Object Id h001 to h009");
  assert.deepEqual(hashes(root), before, "undo puts every file back byte for byte");
});

test("Change Object Id in a project with the object folders: the object's file renamed, its place in order.txt kept; undo puts every file back", async () => {
  const root = project("folders");
  // The units as one file per object (map/objects/, object_layout.rs), in an order of their own, h001 with both halves.
  rmSync(join(root, "map/war3map.w3u.json"));
  const dir = join(root, "map/objects/units/custom");
  mkdirSync(dir, { recursive: true });
  put(root, "map/objects/objects.json", { format: "w3proj.objectfolders/1", files: { units: { data: 3, skin: 3 } } });
  put(root, "map/objects/units/custom/h001.json", { id: "h001", base: "hfoo", data: { mods: [{ field: "umvs", type: "int", value: 300 }] }, skin: { mods: [{ field: "unam", type: "string", value: "Made Up" }] } });
  put(root, "map/objects/units/custom/h002.json", { id: "h002", base: "hfoo", data: { mods: [{ field: "utra", type: "string", value: "h001,hfoo" }] }, skin: { mods: [{ field: "utub", type: "string", value: "Trains h001" }] } });
  put(root, "map/objects/units/custom/h003.json", { id: "h003", base: "hfoo", data: { mods: [] } });
  writeFileSync(join(dir, "order.txt"), "h003\nh001\nh002\n");
  const { w3, log } = await open(root);
  const before = hashes(root);
  const disk = (p: string) => readTextFile(w3.workspace, p).catch(() => null);
  const preview = await planRename(w3, disk, { kind: "object", id: "h001" }, "h009", env);
  assert.deepEqual(preview.writes.map((w) => w.path).filter((p) => p.startsWith("map/objects/")).sort(), [
    "map/objects/units/custom/h001.json", "map/objects/units/custom/h002.json", "map/objects/units/custom/h009.json", "map/objects/units/custom/order.txt"]);
  const was1 = readFileSync(join(dir, "h001.json"), "utf8"), was2 = readFileSync(join(dir, "h002.json"), "utf8");
  const id = await log.editRecord("Change Object Id h001 to h009", async (read) => (await planRename(w3, read, { kind: "object", id: "h001" }, "h009", env)).writes);
  assert.notEqual(id, null);
  assert.equal(readFileSync(join(dir, "order.txt"), "utf8"), "h003\nh009\nh002\n");
  assert.deepEqual(readdirSync(dir).sort(), ["h002.json", "h003.json", "h009.json", "order.txt"]);
  assert.equal(readFileSync(join(dir, "h009.json"), "utf8"), was1.replace(`"id": "h001"`, `"id": "h009"`));
  assert.equal(readFileSync(join(dir, "h002.json"), "utf8"), was2.replace(`"value": "h001,hfoo"`, `"value": "h009,hfoo"`));
  // The map's units as the editor reads them: the same order, the new id in its place.
  const flat = JSON.parse((await disk("map/war3map.w3u.json"))!) as { custom: { id: string }[] };
  assert.deepEqual(flat.custom.map((o) => o.id), ["h003", "h009", "h002"]);
  assert.equal(await log.undo(id!), "Change Object Id h001 to h009");
  assert.deepEqual(hashes(root), before, "undo puts every file back byte for byte");
});

test("an object's file name in the object folders, as object_layout.rs file_stem gives it", () => {
  assert.deepEqual(["h001", "H000", "AFfs", "ABCD", "com1", "h0_1", "0xff000041", "abc", "0x12"].map(objectFileStem),
    ["h001", "H000~8", "AFfs~c", "ABCD~f", "0x636f6d31", "0x68305f31", "0xff000041", null, "0x12"]);
});

test("Change Object Id of an object whose file is named in hex: renamed to the new id's file, its place in order.txt kept; undo puts every file back", async () => {
  const root = project("hexnamed");
  rmSync(join(root, "map/war3map.w3u.json"));
  const dir = join(root, "map/objects/units/custom");
  mkdirSync(dir, { recursive: true });
  put(root, "map/objects/objects.json", { format: "w3proj.objectfolders/1", files: { units: { data: 3, skin: 3 } } });
  // h0_1 can't be a file name as it is (object_layout.rs file_stem): its file is named by its bytes in hex.
  put(root, "map/objects/units/custom/0x68305f31.json", { id: "h0_1", base: "hfoo", data: { mods: [{ field: "umvs", type: "int", value: 300 }] } });
  put(root, "map/objects/units/custom/h002.json", { id: "h002", base: "hfoo", data: { mods: [{ field: "utra", type: "string", value: "h0_1,hfoo" }] } });
  writeFileSync(join(dir, "order.txt"), "h002\n0x68305f31\n");
  const { w3, log } = await open(root);
  const before = hashes(root);
  const disk = (p: string) => readTextFile(w3.workspace, p).catch(() => null);
  const plan = await planRename(w3, disk, { kind: "object", id: "h0_1" }, "h009", env);
  assert.deepEqual(plan.writes.map((w) => w.path).filter((p) => p.startsWith("map/objects/")).sort(), [
    "map/objects/units/custom/0x68305f31.json", "map/objects/units/custom/h002.json", "map/objects/units/custom/h009.json", "map/objects/units/custom/order.txt"]);
  const id = await log.editRecord("Change Object Id h0_1 to h009", async (read) => (await planRename(w3, read, { kind: "object", id: "h0_1" }, "h009", env)).writes);
  assert.notEqual(id, null);
  assert.equal(readFileSync(join(dir, "order.txt"), "utf8"), "h002\nh009\n");
  assert.deepEqual(readdirSync(dir).sort(), ["h002.json", "h009.json", "order.txt"]);
  assert.equal(json(root, "map/objects/units/custom/h009.json").id, "h009");
  assert.equal(json(root, "map/objects/units/custom/h002.json").data.mods[0].value, "h009,hfoo");
  assert.deepEqual((JSON.parse((await disk("map/war3map.w3u.json"))!) as { custom: { id: string }[] }).custom.map((o) => o.id), ["h002", "h009"]);
  await log.undo(id!);
  assert.deepEqual(hashes(root), before, "undo puts every file back byte for byte");
});

test("Change Object Id of a doodad placed as special doodads: they follow; undo puts every file back", async () => {
  const root = project("specials");
  const w3d = json(root, "map/war3map.w3d.json");
  w3d.custom = [{ base: "YTlc", id: "d001", mods: [] }];
  put(root, "map/war3map.w3d.json", w3d);
  const doo = json(root, "map/war3map.doo.json");
  doo.specials = [{ id: "d001", z: 0, x: 3, y: 2 }, { id: "YTlc", z: 0, x: 5, y: 2 }, { id: "d001", z: 0, x: 7, y: 2 }];
  put(root, "map/war3map.doo.json", doo);
  const { w3, log } = await open(root);
  const before = hashes(root);
  const disk = (p: string) => readTextFile(w3.workspace, p).catch(() => null);
  const plan = await planRename(w3, disk, { kind: "object", id: "d001" }, "d009", env);
  assert.deepEqual(plan.usages.map((u) => [u.label, u.count]), [["Special doodads: d001 (d001)", 2]]);
  assert.deepEqual(plan.writes.map((w) => w.path).sort(), ["map/war3map.doo.json", "map/war3map.w3d.json"]);
  const id = await log.editRecord("Change Object Id d001 to d009", async (read) => (await planRename(w3, read, { kind: "object", id: "d001" }, "d009", env)).writes);
  assert.notEqual(id, null);
  assert.deepEqual(json(root, "map/war3map.doo.json").specials.map((s: { id: string }) => s.id), ["d009", "YTlc", "d009"]);
  await log.undo(id!);
  assert.deepEqual(hashes(root), before, "undo puts every file back byte for byte");
});

test("refused for a script outside map/: the refusal lists exactly that file, nothing is written", async () => {
  const root = project("outside");
  mkdirSync(join(root, "scripts"), { recursive: true });
  writeFileSync(join(root, "scripts/ext.j"), "function Ext takes nothing returns nothing\n    call CreateUnit(Player(0), 'h001', 0, 0, 0)\nendfunction\n");
  const { w3 } = await open(root);
  const before = hashes(root);
  const disk = (p: string) => readTextFile(w3.workspace, p).catch(() => null);
  const refused = await planRename(w3, disk, { kind: "object", id: "h001" }, "h009", env).then(() => null, (e: unknown) => e);
  assert.ok(refused instanceof RenameBlocked, String(refused));
  assert.deepEqual(refused.blockers, [{ path: "scripts/ext.j", why: "is outside map/ (where this changes files) and refers to it" }]);
  assert.match(refused.message, /scripts\/ext\.j is outside map\//);
  // The preview still has what would change.
  assert.ok(refused.usages.some((u) => u.label === "scripts/ext.j:2"));
  assert.deepEqual(hashes(root), before);
});

/** A copy of the mini campaign whose unit h000 is used in its own objects and in a chapter map kept unpacked under
 *  maps/Ch1 (a copy of the mini map: a placed unit, another object's field, a custom script, a script file); served. */
function campaignProject(name: string): string {
  const root = join(work, name);
  cpSync(fixturePath("mini-campaign"), root, { recursive: true });
  const w3u = json(root, "map/war3campaign.w3u.json");
  w3u.custom.push({ base: "hfoo", id: "h002", mods: [{ field: "utra", type: "string", value: "h000" }] });
  put(root, "map/war3campaign.w3u.json", w3u);
  const ch = join(root, "maps/Ch1");
  cpSync(fixturePath("mini-map"), ch, { recursive: true });
  const units = json(ch, "map/war3mapUnits.doo.json");
  units.units[0].id = "h000";
  put(ch, "map/war3mapUnits.doo.json", units);
  const cw3u = json(ch, "map/war3map.w3u.json");
  cw3u.custom = [{ base: "hfoo", id: "h005", mods: [{ field: "utra", type: "string", value: "h000,hfoo" }] }];
  put(ch, "map/war3map.w3u.json", cw3u);
  const gui = "map/triggers/Foo_Setup/Foo_Init.gui.json";
  writeFileSync(join(ch, gui), readFileSync(join(ch, gui), "utf8").replace(/\n  \]\n\}\s*$/, `,
    {"kind":2,"name":"CustomScriptCode","enabled":true,"params":[{"type":3,"value":"call CreateUnit(Player(0), 'h000', 0, 0, 0)"}],"children":[]}
  ]
}
`));
  writeFileSync(join(ch, "map/lib.j"), "function Lib takes nothing returns nothing\n    call CreateUnit(Player(0), 'h000', 0, 0, 0)\nendfunction\n");
  backend.serve(root);
  return root;
}

test("Change Object Id in a campaign project: its objects and its chapter maps follow, one undo step; Find Usages looks into the chapters", async () => {
  const root = campaignProject("campaign");
  const { w3, log } = await open(root);
  const before = hashes(root);
  const disk = (p: string) => readTextFile(w3.workspace, p).catch(() => null);
  // Find Usages in the campaign: the chapter's places, led by the chapter, opening its files.
  const found = await chapterUsages(w3, ["h000"], (id) => id);
  assert.deepEqual(found.unreadable, []);
  assert.deepEqual(found.usages[0].map((u) => [u.label, u.place]), [
    ["Ch1: Trigger Foo Init", { kind: "file", path: "maps/Ch1/map/triggers/triggers.json" }],
    ["Ch1: maps/Ch1/map/lib.j:2", { kind: "script", path: "maps/Ch1/map/lib.j", line: 2 }],
    ["Ch1: Unit: h005 (h005)", { kind: "file", path: "maps/Ch1/map/war3map.w3u.json" }],
    ["Ch1: Placed: h000 (h000)", { kind: "file", path: "maps/Ch1/map/war3mapUnits.doo.json" }]]);
  // A variable isn't the campaign's.
  await assert.rejects(planRename(w3, disk, { kind: "variable", name: "fooCount" }, "x", env), /campaign has no variables/);
  // The new id taken by a chapter's own object refuses.
  await assert.rejects(planRename(w3, disk, { kind: "object", id: "h000" }, "h005", env), /taken: the map's unit h005 in the chapter map Ch1 has it/);
  const plan = await planRename(w3, disk, { kind: "object", id: "h000" }, "h009", env);
  assert.deepEqual(plan.writes.map((w) => w.path).sort(), [
    "map/war3campaign.w3u.json", "maps/Ch1/map/lib.j", "maps/Ch1/map/triggers/Foo_Setup/Foo_Init.gui.json", "maps/Ch1/map/war3map.w3u.json", "maps/Ch1/map/war3mapUnits.doo.json"]);
  const id = await log.editRecord("Change Object Id h000 to h009", async (read) => {
    const now = await planRename(w3, read, { kind: "object", id: "h000" }, "h009", env);
    assert.equal(now.key, plan.key);
    return now.writes;
  });
  assert.notEqual(id, null);
  assert.deepEqual(json(root, "map/war3campaign.w3u.json").custom.map((o: { id: string }) => o.id), ["h009", "h002"]);
  assert.equal(json(root, "map/war3campaign.w3u.json").custom[1].mods[0].value, "h009");
  assert.equal(json(root, "maps/Ch1/map/war3mapUnits.doo.json").units[0].id, "h009");
  assert.equal(json(root, "maps/Ch1/map/war3map.w3u.json").custom[0].mods[0].value, "h009,hfoo");
  assert.match(readFileSync(join(root, "maps/Ch1/map/lib.j"), "utf8"), /'h009'/);
  assert.match(readFileSync(join(root, "maps/Ch1/map/triggers/Foo_Setup/Foo_Init.gui.json"), "utf8"), /CreateUnit\(Player\(0\), 'h009', 0, 0, 0\)/);
  assert.equal(await log.undo(id!), "Change Object Id h000 to h009");
  assert.deepEqual(hashes(root), before, "undo puts every file back byte for byte");
  // A chapter map kept packed can't be looked into: the rename goes on for the rest, names it, and never writes it.
  writeFileSync(join(root, "map/Ch2.w3x"), "not looked into");
  await w3.workspace.refresh();
  const packedBefore = hashes(root);
  const withPacked = await planRename(w3, disk, { kind: "object", id: "h000" }, "h009", env);
  assert.deepEqual(withPacked.unsearched, ["map/Ch2.w3x"]);
  assert.deepEqual(withPacked.writes.map((w) => w.path).sort(), plan.writes.map((w) => w.path).sort(), "the same files as without it");
  assert.notEqual(withPacked.key, plan.key, "the preview's key names what isn't searched");
  const packedId = await log.editRecord("Change Object Id h000 to h009", async (read) => (await planRename(w3, read, { kind: "object", id: "h000" }, "h009", env)).writes);
  assert.notEqual(packedId, null);
  const packedAfter = hashes(root);
  assert.equal(packedAfter.get("map/Ch2.w3x"), packedBefore.get("map/Ch2.w3x"), "the packed chapter keeps its bytes");
  assert.deepEqual([...packedAfter.keys()].filter((p) => packedAfter.get(p) !== packedBefore.get(p)).sort(), plan.writes.map((w) => w.path).sort(), "only the planned files changed");
  assert.equal(await log.undo(packedId!), "Change Object Id h000 to h009");
  assert.deepEqual(hashes(root), packedBefore);
  assert.deepEqual((await chapterUsages(w3, ["h000"], (x) => x)).unreadable, ["map/Ch2.w3x (a chapter map kept packed)"]);
});

test("Rename Variable fooCount → fooTotal: GUI index, custom text, script file; undo puts every file back", async () => {
  const root = project("variable");
  const { w3, log } = await open(root);
  const before = hashes(root);
  const disk = (p: string) => readTextFile(w3.workspace, p).catch(() => null);
  const plan = await planRename(w3, disk, { kind: "variable", name: "fooCount" }, "fooTotal", env);
  assert.deepEqual(plan.left.map((u) => [u.label, u.count]), [["map/lib.j:3", 1]]);
  const id = await log.editRecord("Rename Variable", async (read) => (await planRename(w3, read, { kind: "variable", name: "fooCount" }, "fooTotal", env)).writes);
  assert.notEqual(id, null);
  assert.match(readFileSync(join(root, "map/triggers/variables.json"), "utf8"), /"name":"fooTotal"/);
  assert.match(readFileSync(join(root, "map/triggers/Foo_Setup/Foo_Branch.gui.json"), "utf8"), /"index":\{"type":1,"value":"fooTotal"\}/);
  assert.match(readFileSync(join(root, "map/triggers/Foo_Setup/Foo_Script.j"), "utf8"), /set udg_fooTotal = FooHelper\(\)/);
  assert.match(readFileSync(join(root, "map/lib.j"), "utf8"), /set udg_fooTotal = 1 \/\/ udg_fooCount/);
  await log.undo(id!);
  assert.deepEqual(hashes(root), before);
});

/** An editor's unsaved state as the editors give it (LiveModel), over a value the test holds: `apply` is one step. */
function fakeLive(kind: LiveModel["kind"], paths: string[], start: unknown) {
  let state = structuredClone(start);
  const model: LiveModel = {
    kind, paths,
    read: () => structuredClone(state),
    apply: (next) => {
      const before = state, after = (state = structuredClone(next));
      return { undoable: () => state === after, undo: () => { if (state !== after) return false; state = before; return true; } };
    },
  };
  return { model, now: () => state as never };
}

test("Change Object Id with unsaved editors: their state is read and renamed instead of their files (also what only they hold), the other files written; undo puts every file back", async () => {
  const root = project("live");
  const { w3 } = await open(root);
  const before = hashes(root);
  const disk = (p: string) => readTextFile(w3.workspace, p).catch(() => null);
  // Unsaved in a text editor: map/lib.j with a function that only the editor has.
  const libDisk = readFileSync(join(root, "map/lib.j"), "utf8");
  const lib = fakeLive("text", ["map/lib.j"], `${libDisk}function Unsaved takes nothing returns nothing\r\n    call CreateUnit(Player(0), 'h001', 9, 9, 0)\r\nendfunction\r\n`);
  // Unsaved in the Object Editor: a new unit that trains h001.
  const w3u = json(root, "map/war3map.w3u.json");
  w3u.custom.push({ base: "hfoo", id: "h003", mods: [{ field: "utra", type: "string", value: "h001" }] });
  const objects = fakeLive("objects", ["map/war3map.w3u.json", "map/war3mapSkin.w3u.json"], { custom: w3u.custom, original: w3u.original });
  // Unsaved in the Trigger Editor: a custom script header that names h001.
  const layout = (await w3.workspace.readTriggers())!;
  const triggers = fakeLive("triggers", ["map/triggers"], { file: layout.file, custom: { ...layout.custom, header: `${layout.custom.header ?? ""}\nfunction UnsavedHeader takes nothing returns integer\n    return 'h001'\nendfunction\n` } });
  const live = new Map<string, LiveModel>([["map/lib.j", lib.model], ["map/war3map.w3u.json", objects.model], ["map/triggers", triggers.model]]);
  const subject = { kind: "object" as const, id: "h001" };

  const plan = await planRename(w3, disk, subject, "h009", env, live);
  assert.deepEqual(plan.live.map((u) => u.path).sort(), ["map/lib.j", "map/triggers", "map/war3map.w3u.json"]);
  assert.deepEqual(plan.writes.map((w) => w.path).sort(), ["map/war3map.w3i.json", "map/war3mapUnits.doo.json"], "the editors' files aren't written");
  // The places only the editors hold are found.
  assert.ok(plan.usages.some((u) => u.label === "Unit: h003 (h003)"), JSON.stringify(plan.usages.map((u) => u.label)));

  const unsaved = ["map/lib.j", "map/war3map.w3u.json", "map/triggers"];
  const log = new EditLog({
    read: (p) => readTextFile(w3.workspace, p).catch(() => null),
    write: async (p, text) => { if (text === null) rmSync(join(root, p)); else await writeTextFile(w3.workspace, p, text); await w3.workspace.refresh(); },
    unsaved: () => unsaved,
    checkpoint: async () => {},
    log: () => {},
  });
  const change = async (read: (p: string) => Promise<string | null>) => {
    const now = await planRename(w3, read, subject, "h009", env, live);
    assert.equal(now.key, plan.key);
    for (const u of now.live) assert.equal(JSON.stringify(u.model.read()), u.was);
    steps.push(...now.live.map((u) => u.model.apply(u.state, "rename")));
    return now.writes;
  };
  let steps: LiveStep[] = [];
  // Control: without saying which editors hold the change, the log refuses while they are unsaved.
  await assert.rejects(log.editRecord("rename", change), /unsaved changes in the editor/);
  for (const s of steps.reverse()) s.undo();
  steps = [];
  assert.deepEqual(hashes(root), before);
  // An edit that would write a held file is refused.
  await assert.rejects(log.editRecord("w3i", async () => [{ path: "map/lib.j", text: "x" }], undefined, undefined, { held: unsaved }), /map\/lib\.j has unsaved changes in the editor, which this would write over/);

  const id = await log.editRecord("rename", change, undefined, undefined, { held: unsaved });
  assert.notEqual(id, null);
  const after = hashes(root);
  assert.deepEqual([...after.keys()].filter((p) => after.get(p) !== before.get(p)).sort(), ["map/war3map.w3i.json", "map/war3mapUnits.doo.json"], "only the files no editor holds changed");
  // The editors hold the new id, also where only they had the old one.
  const text: string = lib.now();
  assert.equal(text, `${libDisk.replace("gg_unit_h001_0002", "gg_unit_h009_0002")}function Unsaved takes nothing returns nothing\r\n    call CreateUnit(Player(0), 'h009', 9, 9, 0)\r\nendfunction\r\n`);
  const objs: { custom: { id: string; mods: { value: unknown }[] }[] } = objects.now();
  assert.deepEqual(objs.custom.map((o) => o.id), ["h009", "h002", "h003"]);
  assert.equal(objs.custom[2].mods[0].value, "h009");
  assert.equal(objs.custom[1].mods[0].value, "h009,hfoo");
  const trig: { custom: { header: string; texts: (string | null)[] } } = triggers.now();
  assert.match(trig.custom.header, /return 'h009'/);
  // The GUI trigger's custom script line (a parameter in the trigger file).
  assert.ok(JSON.stringify(triggers.now()).includes("CreateUnit(Player(0), 'h009', 0, 0, 0) // 'h001'"));
  // Undo: the files back (the held editors don't refuse it), then the editors' steps.
  assert.equal(await log.undo(id!, { held: unsaved }), "rename");
  for (const s of steps.reverse()) assert.equal(s.undo(), true);
  assert.deepEqual(hashes(root), before, "undo puts every file back byte for byte");
  assert.match(lib.now() as string, /'h001', 9, 9/);
  assert.deepEqual((objects.now() as typeof objs).custom.map((o) => o.id), ["h001", "h002", "h003"]);
});

test("which unsaved editors a rename changes in place (takesLive): text files it reads as text, the Object Editor of an object file, the Trigger Editor", () => {
  const m = (kind: LiveModel["kind"], paths: string[]) => fakeLive(kind, paths, null).model;
  const text = (p: string) => takesLive(p, m("text", [p]));
  assert.deepEqual(["map/lib.j", "map/war3map.w3u.json", "maps/Ch1/map/war3map.j", "notes.md"].map(text), [true, true, true, true]);
  // The trigger files go through the backend's reader and writer; a script outside map/ is never changed.
  assert.deepEqual(["map/triggers/Foo_Setup/Foo_Init.gui.json", "map/war3map.wtg", "map/war3map.wct", "maps/Ch1/map/triggers/header.j", "scripts/ext.j"].map(text), [false, false, false, false, false]);
  assert.equal(takesLive("map/war3map.w3u.json", m("objects", ["map/war3map.w3u.json"])), true);
  assert.equal(takesLive("map/war3campaign.w3a.json", m("objects", ["map/war3campaign.w3a.json"])), true);
  assert.equal(takesLive("map/war3mapSkin.w3u.json", m("objects", ["map/war3mapSkin.w3u.json"])), false);
  assert.equal(takesLive("map/triggers", m("triggers", ["map/triggers"])), true);
  assert.equal(takesLive("map/war3map.wtg", m("triggers", ["map/war3map.wtg"])), true);
  assert.equal(takesLive("map/war3map.w3e", m("triggers", ["map/war3map.w3e"])), false);
  assert.equal(takesLive("map/war3map.w3e", null), false, "an editor without a state of its own is saved first");
  // A text editor on the Skin file an unsaved Object Editor holds too: saved first.
  const skin = m("text", ["map/war3mapSkin.w3u.json"]);
  assert.equal(takesLive("map/war3mapSkin.w3u.json", skin, [skin, m("objects", ["map/war3map.w3u.json", "map/war3mapSkin.w3u.json"])]), false);
});

test("refused: a taken, malformed or hero-cased id, a taken variable name; nothing is written", async () => {
  const root = project("refused");
  const { w3 } = await open(root);
  const before = hashes(root);
  const disk = (p: string) => readTextFile(w3.workspace, p).catch(() => null);
  const obj = (to: string) => planRename(w3, disk, { kind: "object", id: "h001" }, to, env);
  await assert.rejects(obj("h002"), /taken: the map's unit h002/);
  await assert.rejects(obj("hfoo"), /taken: it's the id of the game's Footman/);
  await assert.rejects(obj("h0"), /isn't an object id/);
  await assert.rejects(obj("H001"), /Only a hero's id/);
  await assert.rejects(obj("h001"), /its id already/);
  await assert.rejects(planRename(w3, disk, { kind: "variable", name: "fooCount" }, "FOOLIST", env), /There already is a variable fooList/);
  await assert.rejects(planRename(w3, disk, { kind: "variable", name: "fooCount" }, "2x", env), /isn't a variable name/);
  // A file kept raw that refers to it refuses the whole rename, naming the file.
  const units = readFileSync(join(root, "map/war3mapUnits.doo.json"), "utf8");
  await w3.backend.invoke("codec_write", { root, path: "map/war3mapUnits.doo", text: units });
  rmSync(join(root, "map/war3mapUnits.doo.json"));
  await w3.workspace.refresh();
  const rawBefore = hashes(root);
  await assert.rejects(obj("h009"), (e: unknown) => {
    assert.ok(e instanceof RenameBlocked);
    assert.match(e.message, /map\/war3mapUnits\.doo is kept raw in this project and refers to it/);
    // Exactly the file that blocks it, for the preview.
    assert.deepEqual(e.blockers.map((b) => b.path), ["map/war3mapUnits.doo"]);
    return true;
  });
  assert.deepEqual(hashes(root), rawBefore);
  writeFileSync(join(root, "map/war3mapUnits.doo.json"), units);
  rmSync(join(root, "map/war3mapUnits.doo"));
  await w3.workspace.refresh();
  assert.deepEqual(hashes(root), before);
});
