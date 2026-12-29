import assert from "node:assert/strict";
import { test } from "node:test";
import { parseW3e } from "../../lib/terrain/w3e";
import { w3eFromText } from "../../lib/terrain/w3etext";
import { makeFixture } from "./toolfixture";

test("headless terrain document powers non-WebGL MCP tools without calling liveEditor", async () => {
  const f = makeFixture();

  const info = await f.call("terrain_info") as { tilesInMap: string[]; tilesets: { id: string }[] };
  assert.deepEqual(info.tilesInMap, ["Ldrt", "Lgrs"]);
  assert.equal(info.tilesets[0]?.id, "L");

  const tiles = await f.call("list_ground_tiles") as { tiles: { id: string }[] };
  assert.ok(tiles.tiles.some((t) => t.id === "Lgrs"));

  const route = await f.call("check_path", { from: [0, 0], to: [256, 256] }) as { walkable: boolean };
  assert.equal(route.walkable, true);

  const sculpted = await f.call("sculpt_terrain", { mode: "raise", amount: 64, left: -256, bottom: -256, right: 256, top: 256 }) as { corners: number };
  assert.ok(sculpted.corners > 0);

  const painted = await f.call("paint_terrain", { tile: "Lgrs", left: -256, bottom: -256, right: 256, top: 256, edge: 0 }) as { corners: number };
  assert.ok(painted.corners > 0);

  const dryPlace = await f.call("place_objects", { kind: "doodads", objects: [{ id: "LD00", x: 0, y: 0 }], dryRun: true }) as { wouldPlace: number };
  assert.equal(dryPlace.wouldPlace, 1);

  const placed = await f.call("place_objects", { kind: "doodads", objects: [{ id: "LD00", x: 0, y: 0 }] }) as { placed: number };
  assert.equal(placed.placed, 1);
  const doo = JSON.parse(f.projectFiles.get("map/war3map.doo.json")!) as { doodads: { id: string }[] };
  assert.equal(doo.doodads.length, 1);
  assert.equal(doo.doodads[0].id, "LD00");

  const cleanup = await f.call("clean_up_tiles", { dryRun: true }) as { dryRun: boolean; unusedTiles: string[] };
  assert.equal(cleanup.dryRun, true);

  await f.call("rebuild_map", { parts: ["wpm", "minimap"] });
  assert.equal(f.derivedCalls, 1);
  assert.ok(f.rebuildSoonCalls >= 3);
  assert.equal(f.liveEditorCalls, 0);
});

test("headless terrain document allows reads and blocks edits when war3map.w3i is unreadable", async () => {
  const f = makeFixture("{not valid json");

  const info = await f.call("terrain_info") as { tilesInMap: string[] };
  assert.deepEqual(info.tilesInMap, ["Ldrt", "Lgrs"]);

  await assert.rejects(
    () => f.call("sculpt_terrain", { mode: "raise", amount: 32, left: -128, bottom: -128, right: 128, top: 128 }),
    /war3map\.w3i/,
  );
  await assert.rejects(
    () => f.call("place_objects", { kind: "doodads", objects: [{ id: "LD00", x: 0, y: 0 }] }),
    /war3map\.w3i/,
  );
  assert.equal(f.liveEditorCalls, 0);
});

test("new_map: an edit made while its question waits stops it, before a project is made or a tab closed", async () => {
  let unsaved: string[] = [];
  const typing = makeFixture(undefined, { unsaved: () => unsaved, confirm: async () => { unsaved = ["map/war3map.w3i.json"]; return true; } });
  await assert.rejects(typing.call("new_map", { name: "Next", folder: "/maps" }), /Not changed: map\/war3map\.w3i\.json has unsaved changes/);
  assert.deepEqual(typing.switched, []);
  // Control: nothing typed, the yes makes the map and closes the tabs.
  const quiet = makeFixture(undefined, { confirm: async () => true });
  await assert.rejects(quiet.call("new_map", { name: "Next", folder: "/maps" }), /far enough/);
  assert.deepEqual(quiet.switched, ["create", "closeAll", "open"]);
});

test("new_map: an edit or another project while the game's files are read or the project is made stops it", async () => {
  let unsaved: string[] = [];
  const typing = makeFixture(undefined, { unsaved: () => unsaved, confirm: async () => true, create: () => { unsaved = ["map/war3map.w3i.json"]; } });
  await assert.rejects(typing.call("new_map", { name: "Next", folder: "/maps" }), /unsaved changes.*Next.* was made already/);
  assert.deepEqual(typing.switched, ["create"], "no tab closed");
  let open = 1;
  const switching = makeFixture(undefined, { project: () => ({ root: "/proj", open }), confirm: async () => { open = 2; return true; } });
  await assert.rejects(switching.call("new_map", { name: "Next", folder: "/maps" }), /another project was opened/);
  assert.deepEqual(switching.switched, []);
});

type PlacedRow = { id: string; position: number[] };
const doodadsOf = (f: { projectFiles: Map<string, string> }) => (JSON.parse(f.projectFiles.get("map/war3map.doo.json")!) as { doodads: PlacedRow[] }).doodads;
/** How many pairs of 4 x 4 trees cover the same ground. */
const overlaps = (list: PlacedRow[]) => list.reduce((n, a, i) => n + list.slice(i + 1).filter((b) => Math.abs(a.position[0] - b.position[0]) < 128 && Math.abs(a.position[1] - b.position[1]) < 128).length, 0);

test("object tools started together don't place onto each other", async () => {
  const at = { id: "LTlt", x: 512, y: 512 }, box = { left: -512, bottom: -512, right: 512, top: 512 };
  const calls: [string, Record<string, unknown>][] = [
    ["place_objects", { objects: [at] }],
    ["scatter_objects", { ids: ["LTlt"], ...box, shape: "box", density: 1 }],
    ["fill_rows", { id: "LTlt", ...box, spacingX: 128, spacingY: 128 }],
    ["fill_forest", { ids: ["LTlt"], avoid: [{ left: 1200, bottom: 1200, right: 1500, top: 1500 }], ways: 0 }],
  ];
  for (const [name, args] of calls) {
    const f = makeFixture(undefined, { queued: true });
    const both = await Promise.allSettled([f.call(name, { ...args, seed: 1 }), f.call(name, { ...args, seed: 2 })]);
    assert.equal(both[0].status, "fulfilled", `${name}: ${String((both[0] as PromiseRejectedResult).reason)}`);
    const list = doodadsOf(f);
    assert.ok(list.length > 0, name);
    assert.equal(overlaps(list), 0, `${name}: of ${list.length}`);
  }
  // Control: the count sees two trees on one spot.
  const f = makeFixture(undefined, { queued: true });
  await Promise.all([1, 2].map(() => f.call("place_objects", { objects: [at], ignoreRoom: true })));
  assert.equal(overlaps(doodadsOf(f)), 1);
});

test("an object moved while the ground under its new place is raised stands on the new ground", async () => {
  let writing: (() => void) | null = null, hold: Promise<void> | null = null;
  const f = makeFixture(undefined, { queued: true, beforeWrite: async () => { writing?.(); await hold; } });
  await f.call("place_objects", { objects: [{ id: "LD00", x: -1024, y: -1024 }] });
  const before = doodadsOf(f)[0].position[2];
  // The move starts while the raised ground is about to be written, and gets as far as it can before it is.
  let release = () => {};
  hold = new Promise((r) => { release = r; });
  const started = new Promise<void>((r) => { writing = r; });
  const raising = f.call("sculpt_terrain", { mode: "raise", amount: 64, left: -256, bottom: -256, right: 256, top: 256, shape: "box" });
  await started;
  const moving = f.call("move_object", { kind: "doodads", index: 0, id: "LD00", x: 0, y: 0 });
  await new Promise((r) => setTimeout(r, 50));
  release();
  await Promise.all([raising, moving]);
  const [moved] = doodadsOf(f);
  assert.deepEqual(moved.position.slice(0, 2), [0, 0]);
  assert.ok(moved.position[2] > before + 32, `z ${moved.position[2]}, was ${before}`);
});

test("a tool whose project is switched while it reads writes nothing into the one open now", async () => {
  let open = 1;
  const f = makeFixture(undefined, { queued: true, project: () => ({ root: "/proj", open }) });
  const was = new Map(f.projectFiles);
  const calls: [string, Record<string, unknown>][] = [
    ["place_objects", { objects: [{ id: "LTlt", x: 512, y: 512 }] }],
    ["scatter_objects", { ids: ["LTlt"], left: -512, bottom: -512, right: 512, top: 512 }],
    ["paint_terrain", { tile: "Lgrs", left: -256, bottom: -256, right: 256, top: 256, edge: 0 }],
    ["reserve_area", { name: "base", left: 0, bottom: 0, right: 512, top: 512, mirror: true }],
  ];
  for (const [name, args] of calls) {
    const running = f.call(name, args);
    open++;
    await assert.rejects(running, /another project was opened/, name);
    assert.deepEqual(f.projectFiles, was, name);
  }
  // Control: without a switch each is written.
  for (const [name, args] of calls) await f.call(name, args);
  assert.notDeepEqual(f.projectFiles, was);
});

test("a file that says where there is room, there but unreadable, stops the placing tools before anything is written", async () => {
  const tree = { objects: [{ id: "LTlt", x: 512, y: 512 }] };
  const calls: [string, Record<string, unknown>][] = [
    ["place_objects", tree],
    ["scatter_objects", { ids: ["LTlt"], left: -512, bottom: -512, right: 512, top: 512 }],
    ["fill_forest", { ids: ["LTlt"], avoid: [{ left: 1200, bottom: 1200, right: 1500, top: 1500 }], ways: 0 }],
    ["check_path", { from: [0, 0], to: [256, 256] }],
  ];
  for (const name of ["war3map.doo", "war3mapUnits.doo", "war3map.w3d", "war3map.w3b", "war3map.w3u"]) {
    for (const [tool, args] of calls) {
      const f = makeFixture();
      f.projectFiles.set(`map/${name}.json`, "{ half");
      const was = new Map(f.projectFiles);
      await assert.rejects(f.call(tool, args), new RegExp(`${name.replace(".", "\\.")} can't be read`), `${tool}, ${name}`);
      assert.deepEqual(f.projectFiles, was, `${tool}, ${name}`);
    }
  }
  // A map without these files has nothing there: the tools work (the doodads' own file is what they write).
  for (const [tool, args] of calls) {
    const f = makeFixture();
    f.projectFiles.delete("map/war3mapUnits.doo.json");
    await f.call(tool, args);
  }
  // A ground tool needs no unit data.
  const ground = makeFixture();
  ground.projectFiles.set("map/war3map.w3u.json", "{ half");
  await ground.call("paint_terrain", { tile: "Lgrs", left: -256, bottom: -256, right: 256, top: 256, edge: 0 });
});

test("reserved areas that can't be read aren't none: nothing is placed, reserved or released, and the file stays", async () => {
  const RESERVED = ".w3proj/reserved-areas.json", area = { left: 256, bottom: 256, right: 768, top: 768 };
  const calls: [string, Record<string, unknown>][] = [
    ["list_reserved_areas", {}],
    ["reserve_area", { name: "new", ...area }],
    ["release_area", { name: "base" }],
    ["place_objects", { objects: [{ id: "LTlt", x: 512, y: 512 }] }],
    ["scatter_objects", { ids: ["LTlt"], ...area }],
    ["fill_rows", { id: "LTlt", ...area, spacingX: 128, spacingY: 128 }],
  ];
  for (const text of ["[{ half", "{}", "[{\"name\":\"base\"}]", "[null]"]) {
    for (const [tool, args] of calls) {
      const f = makeFixture();
      f.projectFiles.set(RESERVED, text);
      const was = new Map(f.projectFiles);
      await assert.rejects(f.call(tool, args), /reserved-areas\.json can't be read/, `${tool}, ${text}`);
      assert.deepEqual(f.projectFiles, was);
    }
  }
  // Control: no file is none reserved, and what is reserved is read back.
  const f = makeFixture();
  assert.deepEqual(await f.call("list_reserved_areas"), []);
  await f.call("reserve_area", { name: "base", ...area });
  await f.call("reserve_area", { name: "road", points: [[0, 0], [512, 0]], width: 256 });
  assert.deepEqual((await f.call("list_reserved_areas") as { name: string }[]).map((r) => r.name), ["base", "road"]);
  await assert.rejects(f.call("place_objects", { objects: [{ id: "LTlt", x: 512, y: 512 }] }), /reserved area/);
});

/** A terrain editor for set_tileset and resize_map that keeps what they asked of it. */
function fakeEditor(f: () => ReturnType<typeof makeFixture>) {
  const done: string[] = [];
  let removals = 0;
  const handle = {
    get terrain() { return f().terrain; },
    setTileset: () => { done.push("setTileset"); },
    replaceGroundTiles: () => { done.push("tiles"); },
    setMapTileset: async () => { done.push("mapTileset"); },
    resizeRemovals: async () => removals,
    resizeMap: async () => { done.push("resize"); return { removed: removals }; },
  };
  return { done, set removals(n: number) { removals = n; }, editor: { handle, locked: null } };
}

test("set_tileset and resize_map look again after the question and the checkpoint", async () => {
  const run = async (tool: string, args: Record<string, unknown>, during: (s: { type(): void; switchProject(): void; editTerrain(): void; more(): void }) => void) => {
    let unsaved: string[] = [], open = 1;
    const e = fakeEditor(() => f);
    const f: ReturnType<typeof makeFixture> = makeFixture(undefined, {
      unsaved: () => unsaved, project: () => ({ root: "/proj", open }), liveEditor: async () => e.editor, confirm: async () => true,
      checkpoint: () => during({
        type: () => { unsaved = ["map/war3map.w3i.json"]; }, switchProject: () => { open = 2; }, more: () => { e.removals = 3; },
        editTerrain: () => { f.terrain.groundTiles.reverse(); f.terrain.offsetX -= 128; },
      }),
    });
    const error = await f.call(tool, args).then(() => null, (x: Error) => x.message);
    return { error, done: e.done };
  };
  for (const [tool, args, made] of [["set_tileset", { tileset: "L" }, ["setTileset", "tiles", "mapTileset"]], ["resize_map", { right: 32 }, ["resize"]]] as const) {
    const typed = await run(tool, args, (s) => s.type());
    assert.match(typed.error ?? "", /unsaved changes/, tool);
    assert.deepEqual(typed.done, [], tool);
    const switched = await run(tool, args, (s) => s.switchProject());
    assert.match(switched.error ?? "", /another project was opened/, tool);
    assert.deepEqual(switched.done, [], tool);
    const edited = await run(tool, args, (s) => s.editTerrain());
    assert.match(edited.error ?? "", /changed meanwhile/, tool);
    assert.deepEqual(edited.done, [], tool);
    // Control: nothing happened meanwhile.
    const quiet = await run(tool, args, () => {});
    assert.equal(quiet.error, null, tool);
    assert.deepEqual(quiet.done, made, tool);
  }
  const more = await run("resize_map", { right: 32 }, (s) => s.more());
  assert.match(more.error ?? "", /changed meanwhile/, "more objects would go than were asked about");
  assert.deepEqual(more.done, []);
});

// app-smoke mcpReplaceSnap (CI, 2026-12-06): the terrain editor opened again (an outside change reported late) while an
// object tool applied Snap and Fix Doodads on Load through it; its session had ended, the rules did nothing, and the
// tool wrote the doodads as stored. The rules go through the editor that is there once it's done.
test("an object tool's open rules go through the terrain editor that replaced one closing under them", async () => {
  type Entry = { id: string; position: number[] };
  const ruled: string[] = [];
  let current: unknown = null;
  const editor = (name: string, rules: (list: Entry[]) => Promise<void>) => ({
    root: "/proj", ready: async () => {},
    handle: { objects: {
      openRules: async (list: Entry[]) => { ruled.push(name); await rules(list); },
      doodadLights: async () => () => null,
    } },
  });
  const second = editor("second", async (list) => { for (const e of list) e.position = [64, 64, 0]; });
  // The first one closes while it works (its session ends: nothing done) and the second comes a moment later.
  const first = editor("first", async () => { current = null; setTimeout(() => { current = second; }, 30); });
  current = first;
  const f = makeFixture(undefined, { ownEditor: () => current, openPaths: () => ["map/war3map.w3e.txt"] });
  f.projectFiles.set("map/war3map.doo.json", JSON.stringify({ version: 8, subversion: 11, skinIds: true, specials: [],
    doodads: [{ id: "LD00", skinId: "LD00", variation: 0, position: [10, 10, 0], angle: 0, scale: [1, 1, 1], flags: 2, life: 100, editorId: 0 }] }));
  await f.call("place_objects", { kind: "doodads", objects: [{ id: "LD00", x: 512, y: 512 }] });
  const doo = JSON.parse(f.projectFiles.get("map/war3map.doo.json")!) as { doodads: Entry[] };
  assert.deepEqual(doo.doodads[0].position.slice(0, 2), [64, 64], `the stored doodad as the second editor's rules put it (rules by ${ruled.join(", ")})`);
  assert.deepEqual(ruled.slice(0, 2), ["first", "second"]);
});

test("place_objects overlap allow places a chain of doodads the default skips in part, and answers with a summary", async () => {
  const chain = (n: number) => Array.from({ length: n }, (_, i) => ({ id: "LD01", x: -512 + i * 96, y: 0, facing: 0 }));
  const skip = makeFixture();
  const refused = await skip.call("place_objects", { kind: "doodads", objects: chain(8) }) as { placed: number; skipped: number; skippedByReason: { reason: string; count: number; at: number[][] }[] };
  assert.ok(refused.placed < 8 && refused.skipped === 8 - refused.placed, JSON.stringify(refused));
  assert.ok(refused.skippedByReason.length <= 2 && refused.skippedByReason.every((g) => g.at.length <= 3));
  assert.equal(refused.skippedByReason.reduce((n, g) => n + g.count, 0), refused.skipped);
  // overlap "skip" spelled out is the default.
  const spelled = makeFixture();
  assert.equal(((await spelled.call("place_objects", { kind: "doodads", objects: chain(8), overlap: "skip" })) as { placed: number }).placed, refused.placed);
  const allow = makeFixture();
  const dry = await allow.call("place_objects", { kind: "doodads", objects: chain(8), overlap: "allow", dryRun: true }) as { wouldPlace: number; skipped: number };
  assert.deepEqual([dry.wouldPlace, dry.skipped], [8, 0]);
  const placed = await allow.call("place_objects", { kind: "doodads", objects: chain(8), overlap: "allow" }) as { placed: number; skipped: number };
  assert.deepEqual([placed.placed, placed.skipped], [8, 0]);
  assert.equal(doodadsOf(allow).length, 8);
  // Control: allow is for doodads over doodads only. A tree (destructable) stands in the way as before, a place off the map is refused.
  await allow.call("place_objects", { objects: [{ id: "LTlt", x: 1024, y: 1024 }] });
  const over = { kind: "doodads", overlap: "allow", objects: [{ id: "LD01", x: 1024, y: 1024 }, { id: "LD01", x: 99999, y: 0 }] };
  await assert.rejects(allow.call("place_objects", over), /LTlt stands there.*off the map/);
  // Control: with one free spot among them the call places that one and summarises the other two.
  const some = await allow.call("place_objects", { ...over, objects: [...over.objects, { id: "LD01", x: 0, y: 800 }] }) as { placed: number; skipped: number };
  assert.deepEqual([some.placed, some.skipped], [1, 2]);
  await assert.rejects(allow.call("place_objects", { kind: "doodads", overlap: "some", objects: chain(1) }), /overlap must be/);
});

test("fill_forest mix clumps puts the types in groups, the same for a seed, with the counts", async () => {
  const f = makeFixture();
  const args = { ids: ["LTlt", "LTlt", "LTlt", "LTl2"], avoid: [{ left: 1500, bottom: 1500, right: 1800, top: 1800 }], ways: 0, seed: 7, dryRun: true };
  type Answer = { wouldPlant: number; byType: Record<string, number>; clustering: number; clumps?: number; mix?: string };
  const mixed = await f.call("fill_forest", args) as Answer;
  const clumped = await f.call("fill_forest", { ...args, mix: "clumps", clumpSize: 512 }) as Answer;
  assert.equal(mixed.clumps, undefined);
  assert.ok(clumped.clumps! > 5 && clumped.mix === "clumps", JSON.stringify(clumped));
  assert.equal(Object.values(clumped.byType).reduce((a, b) => a + b, 0), clumped.wouldPlant);
  assert.ok(clumped.wouldPlant === mixed.wouldPlant && clumped.byType.LTl2 > 0, JSON.stringify(clumped));
  assert.ok(clumped.clustering > mixed.clustering + 0.15, `${clumped.clustering} vs ${mixed.clustering}`);
  assert.deepEqual(await f.call("fill_forest", { ...args, mix: "clumps", clumpSize: 512 }), clumped);
  await assert.rejects(f.call("fill_forest", { ...args, clumpSize: 512 }), /clumpSize is for/);
  await assert.rejects(f.call("fill_forest", { ...args, mix: "blobs" }), /mix must be/);
});

type Fixture = ReturnType<typeof makeFixture>;
/** The fixture's ground as last written. */
const groundOf = (f: Fixture) => parseW3e(w3eFromText(f.projectFiles.get("map/war3map.w3e.txt")!));
/** The corner at a world place, and its ground tile. */
const cornerOf = (f: Fixture, x: number, y: number) => {
  const t = groundOf(f), c = t.corners[Math.round((y - t.offsetY) / 128) * t.width + Math.round((x - t.offsetX) / 128)];
  return { ...c, tile: t.groundTiles[c.texture] };
};
const boxAt = (x: number, y: number, r = 128) => ({ left: x - r, bottom: y - r, right: x + r, top: y + r });

test("paint_terrain areas: many patches in one edit, each with its own tile, the call's values for what one leaves out", async () => {
  const f = makeFixture();
  const done = await f.call("paint_terrain", { tile: "Lgrs", shape: "box", edge: 0, areas: [boxAt(-1024, 0), boxAt(1024, 0), { ...boxAt(1024, 0, 64), tile: "Ldrt" }] }) as { corners: number };
  assert.equal(cornerOf(f, -1024, 0).tile, "Lgrs");
  assert.equal(cornerOf(f, 1152, 0).tile, "Lgrs");
  assert.equal(cornerOf(f, 1024, 0).tile, "Ldrt", "the later entry paints over the earlier one");
  assert.equal(cornerOf(f, 0, 0).tile, "Ldrt");
  assert.equal(done.corners, 18);
  // One area still works as it did, and gives the same ground.
  const one = makeFixture();
  await one.call("paint_terrain", { tile: "Lgrs", shape: "box", edge: 0, ...boxAt(-1024, 0) });
  assert.equal(cornerOf(one, -1024, 0).tile, "Lgrs");
});

test("areas: a wrong entry is named and nothing is changed", async () => {
  const f = makeFixture(), before = f.projectFiles.get("map/war3map.w3e.txt");
  const good = { ...boxAt(0, 0), tile: "Lgrs" };
  await assert.rejects(f.call("paint_terrain", { areas: [good, { ...good, tile: "Nope" }] }), /^Error: areas\[1\]: "Nope" isn't one of the game's ground tiles/);
  await assert.rejects(f.call("paint_terrain", { areas: [good, { left: 0 }] }), /areas\[1\]: /);
  await assert.rejects(f.call("paint_terrain", { areas: [good, { ...good, level: 3 }] }), /areas\[1\] doesn't take level\. It takes: .*tile/);
  await assert.rejects(f.call("paint_terrain", { areas: [good], ...boxAt(0, 0) }), /Give areas, or one area \(left, bottom, right, top\), not both/);
  await assert.rejects(f.call("paint_terrain", { areas: [] }), /areas must list 1 to 1000 areas/);
  await assert.rejects(f.call("set_cliff_level", { areas: [{ ...boxAt(0, 0), level: 3, by: 1 }] }), /areas\[0\]: Give level, or by/);
  await assert.rejects(f.call("set_water", { areas: [{ ...boxAt(0, 0) }] }), /areas\[0\]: /);
  // One that only fails while the ground is changed: the entry before it isn't kept.
  await assert.rejects(f.call("set_cliff_level", { shape: "box", areas: [{ ...boxAt(0, 0), level: 3 }, { left: 90000, bottom: 90000, right: 90128, top: 90128, level: 3 }] }), /areas\[1\]: /);
  assert.equal(f.projectFiles.get("map/war3map.w3e.txt"), before);
  assert.equal(cornerOf(f, 0, 0).layer, 2);
});

test("set_cliff_level and set_water areas, with mirror: every entry and its twin", async () => {
  const f = makeFixture();
  await f.call("set_cliff_level", { mirror: true, shape: "box", areas: [{ ...boxAt(1024, 1024), level: 3 }, { ...boxAt(1024, -1024), level: 1 }] });
  assert.deepEqual([[1024, 1024], [-1024, -1024], [1024, -1024], [-1024, 1024], [0, 0]].map(([x, y]) => cornerOf(f, x, y).layer), [3, 3, 1, 1, 2]);
  const g = makeFixture();
  const done = await g.call("set_water", { mode: "ford", mirror: true, areas: [boxAt(1024, 0, 384), { points: [[0, -1024], [0, -512]], width: 384 }] }) as { surface: unknown };
  for (const [x, y] of [[1024, 0], [-1024, 0], [0, -768], [0, 768]]) assert.equal(cornerOf(g, x, y).hasWater, true, `${x}, ${y}`);
  assert.equal(cornerOf(g, 0, 0).hasWater, false);
  assert.ok(typeof done.surface === "number" || Array.isArray(done.surface), JSON.stringify(done));
});

test("areas with mirrorCentre playable turn round the playable middle", async () => {
  // Playable 24 x 24 of 32 x 32 tiles, off the map's middle: 2 tiles free on the left and below, 6 on the right and above.
  const w3i = JSON.stringify({ editorVersion: 6090, tileset: "L", playableWidth: 24, playableHeight: 24, cameraBounds: [0, 0, 0, 0, 0, 0, 0, 0], cameraComplements: [2, 6, 2, 6] });
  const f = makeFixture(w3i);
  await f.call("paint_terrain", { tile: "Lgrs", shape: "box", edge: 0, mirror: true, mirrorCentre: "playable", areas: [boxAt(0, 0, 64)] });
  // The playable middle is 2 tiles left of and below the map's.
  assert.equal(cornerOf(f, 0, 0).tile, "Lgrs");
  assert.equal(cornerOf(f, -512, -512).tile, "Lgrs");
});

test("set_ground_grid: tiles and cliff levels from rows, north first, with the twin", async () => {
  const f = makeFixture();
  const done = await f.call("set_ground_grid", { rows: ["g. ", "xg"], legend: { g: "Lgrs", x: "Ldrt" }, left: 512, top: 1024 }) as { places: number; corners: number };
  assert.equal(done.places, 3);
  assert.equal(done.corners, 2, "dirt on dirt changes nothing");
  assert.deepEqual([[512, 1024], [640, 1024], [512, 896], [640, 896]].map(([x, y]) => cornerOf(f, x, y).tile), ["Lgrs", "Ldrt", "Ldrt", "Lgrs"]);
  // A coarse plan of levels, mirrored: 2 x 2 corners a character.
  const g = makeFixture();
  await g.call("set_ground_grid", { rows: ["33", "31"], legend: { 3: 3, 1: 1 }, left: 512, top: 1024, cellSize: 256, mirror: true });
  for (const [x, y, level] of [[512, 1024, 3], [896, 896, 3], [640, 640, 3], [768, 768, 1], [896, 640, 1]]) {
    assert.equal(cornerOf(g, x, y).layer, level, `${x}, ${y}`);
    assert.equal(cornerOf(g, -x, -y).layer, level, `twin of ${x}, ${y}`);
  }
  assert.equal(cornerOf(g, 0, 0).layer, 2);
});

test("set_ground_grid says what is wrong with a grid, and changes nothing", async () => {
  const f = makeFixture(), before = f.projectFiles.get("map/war3map.w3e.txt");
  const ok = { rows: ["g"], legend: { g: "Lgrs" }, left: 0, top: 0 };
  const wrong: [Record<string, unknown>, RegExp][] = [
    [{ rows: ["gq"] }, /rows\[0\] has "q" \(character 2\), which legend doesn't name/], [{ rows: [] }, /rows must be/], [{ rows: ["..."] }, /names no ground/],
    [{ left: 5 }, /multiples of 128/], [{ cellSize: 100 }, /cellSize/], [{ legend: { gg: "Lgrs" } }, /one character/], [{ legend: { g: 16 } }, /cliff level from 0 to 15/],
    [{ legend: { g: "Nope" } }, /Nope/], [{ left: 90112 }, /no ground in the map/], [{ cliffTile: "Lgrs" }, /goes with cliff levels/],
  ];
  for (const [args, says] of wrong) await assert.rejects(f.call("set_ground_grid", { ...ok, ...args }), says, JSON.stringify(args));
  assert.equal(f.projectFiles.get("map/war3map.w3e.txt"), before);
});

test("set_water tells the surface, and warns where the bank lies below it", async () => {
  const f = makeFixture();
  // A flat map at 0 with water spread at 23, the feedback's case: the dry ground beside it is lower.
  await f.call("sculpt_terrain", { mode: "lower", amount: 80, ...boxAt(0, 0, 384) });
  const low = await f.call("set_water", { mode: "spread", shape: "box", surface: 23, ...boxAt(0, 0, 256) }) as { surface: number; lowBank?: { corners: number; mostBelow: number; at: number[][]; note: string } };
  assert.equal(low.surface, 23);
  assert.ok(low.lowBank && low.lowBank.corners > 0, JSON.stringify(low));
  assert.match(low.lowBank.note, /Raise the bank above the surface/);
  // The same with the bank raised first: nothing to warn of.
  const g = makeFixture();
  await g.call("sculpt_terrain", { mode: "flatten", hardEdge: true, amount: 60, shape: "box", ...boxAt(0, 0, 896) });
  await g.call("sculpt_terrain", { mode: "flatten", hardEdge: true, amount: -60, shape: "box", ...boxAt(0, 0, 256) });
  const good = await g.call("set_water", { mode: "spread", shape: "box", surface: 23, ...boxAt(0, 0, 640) }) as { surface: number; lowBank?: unknown };
  assert.equal(good.surface, 23);
  assert.equal(good.lowBank, undefined, JSON.stringify(good));
});

test("sculpt_terrain noise symmetric: a place and its twin get the same height; without it they differ", async () => {
  const heights = async (args: Record<string, unknown>) => {
    const f = makeFixture();
    await f.call("sculpt_terrain", { mode: "noise", seed: 7, amount: 60, ...args });
    const t = groundOf(f), n = t.corners.length;
    return { off: t.corners.reduce((most, c, i) => Math.max(most, Math.abs(c.height - t.corners[n - 1 - i].height)), 0), moved: t.corners.filter((c) => c.height !== 0).length };
  };
  const whole = await heights({ symmetric: true });
  assert.ok(whole.moved > 100);
  assert.ok(whole.off < 0.3, `${whole.off}`);
  // An area: its twin place gets the same without mirror being given.
  const part = await heights({ symmetric: true, ...boxAt(1024, 512, 640) });
  assert.ok(part.moved > 40);
  assert.ok(part.off < 0.3, `${part.off}`);
  // Control: without it the halves differ.
  assert.ok((await heights({})).off > 5);
  await assert.rejects(makeFixture().call("sculpt_terrain", { mode: "raise", symmetric: true }), /symmetric is for roughen and noise/);
});

test("terrain_info heights: one line of text per row, or a summary", async () => {
  const f = makeFixture();
  await f.call("set_cliff_level", { shape: "box", level: 3, ...boxAt(1024, 1024) });
  const rows = await f.call("terrain_info", { heights: true, ...boxAt(1024, 1024, 256) }) as { heights: { rows: string[] } };
  assert.equal(rows.heights.rows.length, 5);
  assert.match(rows.heights.rows[2], /^0 128 128 128 0$/);
  const sum = await f.call("terrain_info", { heights: "summary" }) as { heights: { all: { lowest: number; highest: number }; byCliffLevel: { level: number; corners: number; median: number }[] } };
  assert.deepEqual([sum.heights.all.lowest, sum.heights.all.highest], [0, 128]);
  assert.deepEqual(sum.heights.byCliffLevel.map((l) => [l.level, l.median]), [[2, 0], [3, 128]]);
  assert.equal(sum.heights.byCliffLevel[1].corners, 9);
  await assert.rejects(f.call("terrain_info", { heights: "short" }), /heights must be/);
});

test("place_objects gives the list numbers of what it skipped, and names what a footprint reaches", async () => {
  const f = makeFixture();
  await f.call("place_objects", { objects: [{ id: "LTlt", x: 512, y: 512 }] });
  // 64 beside the tree: the place itself is free, the footprint reaches the tree.
  const done = await f.call("place_objects", { objects: [{ id: "LTlt", x: -512, y: 0 }, { id: "LTl2", x: 576, y: 512 }, { id: "LTl2", x: 448, y: 512 }] }) as { placed: number; skippedByReason: { reason: string; count: number; indexes: string }[] };
  assert.equal(done.placed, 1);
  const all = done.skippedByReason.map((s) => s.indexes).join(", ");
  assert.deepEqual(all.split(/, ?/).map(Number).sort(), [1, 2], JSON.stringify(done));
  assert.match(done.skippedByReason[0].reason, /LTlt/);
});

test("check_melee narrowPaths lists narrow walkable places, only when asked", async () => {
  const f = makeFixture();
  // Two walls of trees, 192 units apart: room for a small unit only.
  const objects = Array.from({ length: 12 }, (_, i) => [0, 320].map((x) => ({ id: "LTlt", x, y: i * 128 - 704 }))).flat();
  await f.call("place_objects", { kind: "doodads", objects, overlap: "allow" });
  const listed = await f.call("check_melee", { narrowPaths: true }) as { narrowPaths: string[] };
  assert.ok(listed.narrowPaths.length > 0);
  const [, x, y] = /^(-?\d+), (-?\d+) \(\d+ cells\)$/.exec(listed.narrowPaths[0])!.map(Number);
  assert.ok(x >= 64 && x <= 256 && y >= -768 && y <= 768, listed.narrowPaths[0]);
  assert.ok(!("narrowPaths" in (await f.call("check_melee", {}) as object)));
  await assert.rejects(f.call("check_melee", { narrowPaths: "yes" }), /narrowPaths must be true or false/);
});

test("place_objects names the types it placed that have no model, and places them all the same", async () => {
  const asked: unknown[] = [];
  const f = makeFixture(undefined, { problems: { invisibleModels: async (key, list) => {
    asked.push([key, list.map((o) => [o.id, o.position[0], o.position[1]])]);
    return list.some((o) => o.id === "LD00") ? ["Test (LD00): no model in Classic graphics"] : [];
  } } });
  const objects = [{ id: "LD00", x: 512, y: 256 }, { id: "LTlt", x: 0, y: 512 }, { id: "LTlt", x: 0, y: 512 }];
  const dry = await f.call("place_objects", { kind: "doodads", objects, mirror: true, dryRun: true }) as { invisibleModels?: string[] };
  const done = await f.call("place_objects", { kind: "doodads", objects, mirror: true }) as { placed: number; invisibleModels?: string[] };
  assert.equal(done.placed, 4);
  assert.deepEqual([dry.invisibleModels, done.invisibleModels], [["Test (LD00): no model in Classic graphics"], ["Test (LD00): no model in Classic graphics"]]);
  // Asked only about what stands there now: each with its twin, without the one that was skipped.
  const stood = ["doodads", [["LD00", 512, 256], ["LD00", -512, -256], ["LTlt", 0, 512], ["LTlt", 0, -512]]];
  assert.deepEqual(asked, [stood, stood]);
  assert.ok(!("invisibleModels" in (await f.call("place_objects", { kind: "doodads", objects: [{ id: "LTlt", x: 1024, y: 0 }] }) as object)));
  // A check that fails takes nothing from the placing.
  const broken = makeFixture(undefined, { problems: { invisibleModels: async () => { throw new Error("no game files"); } } });
  const still = await broken.call("place_objects", { kind: "doodads", objects: [objects[0]] }) as { placed: number };
  assert.equal(still.placed, 1);
  assert.ok(!("invisibleModels" in still));
});

test("place_objects mirror: on a symmetric map a twin is never the only one without room, wherever the object is asked for", async () => {
  const f = makeFixture();
  const trees = Array.from({ length: 16 }, (_, i) => [{ id: "LTlt", x: i * 128 - 960, y: 640 }, { id: "LTlt", x: 960 - i * 128, y: -640 }]).flat();
  assert.equal((await f.call("place_objects", { kind: "doodads", objects: trees }) as { placed: number }).placed, trees.length);
  // Steps of 32: half of them lie half way between two places of the 64 grid.
  const reasons: string[] = [];
  let fit = 0;
  for (let x = -96; x <= 96; x += 32) for (let y = 448; y <= 832; y += 32) {
    const r = await f.call("place_objects", { kind: "doodads", objects: [{ id: "LD01", x, y, facing: 0 }], mirror: true, dryRun: true }) as { wouldPlace: number; skippedByReason: { reason: string }[] };
    fit += r.wouldPlace / 2;
    reasons.push(...r.skippedByReason.map((s) => s.reason));
  }
  assert.ok(fit > 0 && reasons.length > 0, `${fit} fit, ${reasons.length} skipped`);
  assert.deepEqual(reasons.filter((r) => r.startsWith("its twin")), []);
});
