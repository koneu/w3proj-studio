// The app smoke test's checks of terrain editing: tiles, heights, cliffs, water, areas, pathing, resizing, subterrains and the terrain layout.
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { cli, closeTerrainSettings, cpSync, dirname, existsSync, FIXTURE, fixtureTriggerData, game, gameName,
  gamePath, Hands, hash, heightKit, heightRowsOf, join, lit, mainCheckout, mapHash, mcpTool, mkdirSync, openTerrainSettings,
  part, readdirSync, readDiskFile, readFileSync, readMapFile, repo, restoreWindow, retype, rmSync, run, settled, sleep,
  snapshot, soon, spawnSync, statSync, unfold, until, walk, work, writeFileSync, writeMapFile } from "../app-smoke.mjs";

/** Lets a project file's writes be held by the test: `hold` stops them where they begin, `release` lets them
 *  go. `state` says how many ran and how many were running at once, and whether the file's editor has
 *  unsaved changes. The writes are the workspace's, which every editor and tool saves through. */
async function gateWrites(page, path) {
  const key = lit(path);
  await page.evaluate(`(() => {
    const path = ${key}, gates = (window.__gates ??= {});
    const g = gates[path] = { hold: null, release: null, inflight: 0, max: 0, writes: 0 };
    // Text and bytes: string tables are written as bytes (lib/formats/wts writeWts).
    const space = w3Workbench.workspace;
    for (const [name, saved] of [["writeText", "__write"], ["writeBytes", "__writeBytes"]]) {
      const write = (space[saved] ??= space[name]);
      space[name] = async function (p, data) {
        const g = gates[String(p).split(String.fromCharCode(92)).join("/")];
        if (!g) return write.call(this, p, data);
        g.writes++; g.max = Math.max(g.max, ++g.inflight);
        try {
          if (g.hold) await g.hold;
          return await write.call(this, p, data);
        } finally { g.inflight--; }
      };
    }
  })()`);
  return {
    state: () => page.evaluate(`({ ...window.__gates[${key}], dirty: w3.editors.isDirty(${key}) })`),
    hold: () => page.evaluate(`(() => { const g = window.__gates[${key}]; g.hold = new Promise((r) => { g.release = r; }); })()`),
    release: () => page.evaluate(`(() => { const g = window.__gates[${key}]; g.release?.(); g.hold = null; })()`),
  };
}

/** The terrain editor's wiring around its saves and reloads, which no unit test can reach: tools that
 *  follow each other at once, footprints read again, and saves that run one at a time. */
async function terrainWiring(page, found) {
  try {
  const fail = (what) => found.push(`terrain wiring: ${what}`);
  const tool = mcpTool(page);
  const folder = join(work, "wiring");
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await tool("new_map", { name: "Wiring", width: 64, height: 64, folder });
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
  const root = await page.evaluate(`w3.workspace.project()?.root`);
  const json = async (name, args) => JSON.parse(await tool(name, args));
  const place = (id, x, y) => json("place_objects", { objects: [{ id, x, y, player: 1 }] });

  // A type made by create_object is placeable by the very next call, with no wait in between: the
  // editor waits for the reload that the save of the object data sets off.
  const made = (await json("create_object", { kind: "units", base: "hfoo" })).id;
  const first = await json("place_objects", { objects: [{ id: made, x: 0, y: 0, player: 1 }], ignoreRoom: true }).catch((e) => ({ error: e.message }));
  if (first.placed !== 1 || first.skipped) fail(`a unit made by create_object, placed at once: ${lit(first)}`);
  // The dummy preset against the game's own tables: every field of it is a unit field there, and the unit is placeable.
  const dummy = await json("create_object", { kind: "units", base: "hfoo", preset: "dummy" }).catch((e) => ({ error: e.message }));
  if (dummy.set?.length !== 16) fail(`create_object's dummy preset set ${dummy.set?.length ?? 0} of its 16 fields: ${lit(dummy)}`);
  const dummyPlaced = dummy.id && await json("place_objects", { objects: [{ id: dummy.id, x: 256, y: 0, player: 1 }], ignoreRoom: true }).catch((e) => ({ error: e.message }));
  if (dummy.id && dummyPlaced?.placed !== 1) fail(`the dummy unit couldn't be placed: ${lit(dummyPlaced)}`);

  // A footprint changed in the object data is seen with the editor still open. A big building stands
  // in the way of a second one; once its footprint is made small, the second fits.
  const hall = (await json("create_object", { kind: "units", base: "hbar" })).id;
  const one = await place(hall, 1000, 1000).catch((e) => ({ error: e.message }));
  if (one.placed !== 1) fail(`the first building: ${lit(one)}`);
  const blocked = await place(hall, 1100, 1000).then(() => null, (e) => e.message);
  if (!/stands there/.test(blocked ?? "")) fail(`a building next to a big one wasn't refused (control): ${blocked}`);
  await tool("set_object_fields", { kind: "units", id: hall, changes: [{ field: "upat", value: "PathTextures\\2x2Default.tga" }] });
  const small = await place(hall, 1100, 1000).catch((e) => ({ error: e.message }));
  if (small.placed !== 1) fail(`the footprint change wasn't seen without reopening: ${lit(small)}`);

  // Saves of the ground. The write of the file is held, to make an edit and another save while it runs.
  const hands = new Hands(page);
  const ground = join(root, "map", "war3map.w3e.txt");
  const gate = await gateWrites(page, "map/war3map.w3e.txt");
  const state = gate.state;
  const hold = gate.hold, release = gate.release;
  await page.evaluate(`[...document.querySelectorAll("button, .tab, [role=tab]")].find((b) => b.textContent.trim() === "Terrain")?.click()`);
  await until("the ground tiles", () => page.evaluate(`document.querySelectorAll(".terrain-tex-thumb").length > 1`), 10000);
  // A new map is the tileset's first tile (Dirt): paint the second, so the stroke changes the ground.
  await page.evaluate(`document.querySelectorAll(".terrain-tex-thumb")[1]?.click()`);
  await until("the second tile chosen", () => page.evaluate(`!!document.querySelectorAll(".terrain-tex-thumb")[1]?.classList.contains("on")`), 5000);
  const canvas = await hands.where(".terrain-view canvas, canvas");
  let row = 0;
  /** A stroke, then the app at rest; while a write is held only the view (settled() would wait for the write). */
  const paint = async (writeHeld = false) => {
    row += 1;
    await hands.drag({ x: canvas.x - 60, y: canvas.y - 120 + row * 40 }, { x: canvas.x + 60, y: canvas.y - 120 + row * 40 });
    if (writeHeld) await page.evaluate(`w3.commands.execute("w3.terrain.settleViews")`);
    else await settled(page);
  };
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  const base = hash(ground);
  await paint();
  if (!(await state()).dirty) { fail("painting didn't mark the ground as changed"); return; }

  try {
    // A: an edit made while the save writes stays unsaved, and is saved by the next one.
    await hold();
    await page.evaluate(`void (window.__save = w3.editors.saveAll())`);
    await until("the write", async () => (await state()).inflight === 1, 5000);
    await paint(true);
    await release();
    await page.evaluate(`window.__save`);
    await settled(page);
    const afterFirst = hash(ground);
    if (afterFirst === base) fail("the save wrote nothing");
    if (!(await state()).dirty) fail("an edit made during a save was marked as saved");
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    if ((await state()).dirty) fail("the next save left the ground marked as changed");
    if (hash(ground) === afterFirst) fail("an edit made during a save was lost: the next save wrote the same file");

    // B: saves run one at a time, even asked for while one runs.
    await paint();
    const writesBefore = (await state()).writes;
    await hold();
    await page.evaluate(`void (window.__save = w3.editors.saveAll())`);
    await until("the write", async () => (await state()).inflight === 1, 5000);
    await paint(true);
    await page.evaluate(`void (window.__save2 = w3.editors.saveAll())`);
    // Time for a second write that must not start: nothing to wait for.
    await sleep(500);
    const during = await state();
    if (during.writes - writesBefore !== 1 || during.inflight !== 1) fail(`a second save started while the first wrote: ${during.writes - writesBefore} writes, ${during.inflight} in flight`);
    await release();
    await page.evaluate(`Promise.all([window.__save, window.__save2])`);
    await settled(page);
    const end = await state();
    if (end.max > 1) fail(`${end.max} writes of the ground ran at once`);
    if (end.writes - writesBefore !== 2) fail(`${end.writes - writesBefore} writes for two saves`);
    if (end.dirty) fail("the ground is marked as changed after two saves");
    if (hash(ground) === afterFirst) fail("the second save didn't write the edit made during the first");

  } finally {
    await release();
  }

  // The Object Editor's strings: a name kept in war3map.wts is saved there, and one typed while the
  // file is written stays unsaved.
  await tool("set_object_fields", { kind: "units", id: made, changes: [{ field: "unam", value: "TRIGSTR_001" }] });
  await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(made)})`);
  await until("the object's fields", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell").length > 20`), 30000);
  await hands.click("input.obj-field-search");
  await hands.type("unam");
  await hands.page.evaluate(`new Promise((r) => setTimeout(r, 300))`); // the filter acts 150 ms after the last key
  await until("the name field", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell input:not(.color-tools-picker)").length === 1`), 5000);
  const strings = join(root, "map", "war3map.wts");
  const wts = gateWrites(page, "map/war3map.wts"), objects = "map/war3map.w3u.json";
  const gated = await wts;
  const dirtyObjects = () => page.evaluate(`w3.editors.isDirty(${lit(objects)})`);
  await retype(hands, ".obj-table .obj-value-cell input:not(.color-tools-picker)", "First Name");
  if (!(await dirtyObjects())) fail("changing a map string didn't mark the object file as changed");
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  if (!readFileSync(strings, "utf8").includes("First Name")) fail("a changed map string wasn't saved into war3map.wts");
  if (await dirtyObjects()) fail("the object file is still marked as changed after saving");
  try {
    await retype(hands, ".obj-table .obj-value-cell input:not(.color-tools-picker)", "Second Name");
    await gated.hold();
    await page.evaluate(`void (window.__save = w3.editors.saveAll())`);
    await until("the write of the strings", async () => (await gated.state()).inflight === 1, 5000);
    await retype(hands, ".obj-table .obj-value-cell input:not(.color-tools-picker)", "Third Name");
    await gated.release();
    await page.evaluate(`window.__save`);
    await settled(page);
    if (!(await dirtyObjects())) fail("a string typed while war3map.wts was written was marked as saved");
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    if (await dirtyObjects()) fail("the next save left the object file marked as changed");
    const text = readFileSync(strings, "utf8");
    if (!text.includes("Third Name") || text.includes("Second Name")) fail("a string typed during a save was lost");
  } finally {
    await gated.release();
  }
  } finally {
    await restoreWindow(page);
  }
}

/** Part of water pathing (its project, the terrain tab closed): remove_objects, which needs no editor, writes what the
 *  terrain view's save writes, the same with the tab closed as open (placedsave.ts settlePlacedEdit). Stored with no
 *  editor open: a lamp post (YOlp) without lights of its own and a footman off the ground. Removing another doodad and
 *  another unit gives the lamp its model's lights and the footman its ground, in the same files either way. */
async function placedEditsOpenOrClosed(page, tool, fail) {
  const read = (p) => page.evaluate(`w3.workspace.readText(${lit(p)})`);
  const write = (p, text) => page.evaluate(`w3.workspace.writeText(${lit(p)}, ${lit(text)})`);
  const tab = () => page.evaluate(`w3.editors.activePath()`);
  const DOO = "map/war3map.doo.json", UNITS = "map/war3mapUnits.doo.json";
  // Variation 0: its model (LanternPost0.mdx) has a light in SD and HD, variation 1's has none.
  await tool("place_objects", { objects: [{ id: "YOlp", x: 512, y: 512, variation: 0 }, { id: "LPwb", x: 1024, y: -1024 }], ignoreRoom: true });
  await tool("place_objects", { objects: [{ id: "hfoo", x: 256, y: 256, player: 1 }, { id: "hfoo", x: -256, y: -256, player: 1 }], ignoreRoom: true });
  await page.evaluate(`w3.editors.closeAll()`);
  await settled(page);
  const lamp = (doc) => doc.doodads.find((d) => d.id === "YOlp");
  const footman = (doc) => doc.units.find((u) => u.id === "hfoo" && Math.round(u.position[0]) === 256);
  const doo = JSON.parse(await read(DOO)), units = JSON.parse(await read(UNITS));
  if (!lamp(doo)) return fail("the placed lamp post isn't in war3map.doo");
  if (!lamp(doo).extras?.length) fail(`a lamp post placed with the tab open has no lights of its model (extras ${JSON.stringify(lamp(doo).extras)})`);
  lamp(doo).extras = [];
  const ground = footman(units)?.position[2];
  if (ground === undefined) return fail("the placed footman isn't in war3mapUnits.doo");
  footman(units).position[2] = ground + 300;
  await write(DOO, JSON.stringify(doo));
  await write(UNITS, JSON.stringify(units));
  await settled(page);
  const stored = [await read(DOO), await read(UNITS)];
  const removeBoth = async () => {
    await tool("remove_objects", { kind: "doodads", left: 900, bottom: -1150, right: 1150, top: -900 });
    await tool("remove_objects", { kind: "units", left: -400, bottom: -400, right: -100, top: -100 });
    return [JSON.parse(await read(DOO)), JSON.parse(await read(UNITS))];
  };
  const [closedDoo, closedUnits] = await removeBoth();
  if (await tab()) fail(`remove_objects opened ${await tab()}`);
  await tool("undo_last_edit");
  await tool("undo_last_edit");
  if (await read(DOO) !== stored[0] || await read(UNITS) !== stored[1]) return fail("undo_last_edit didn't put the placement files back");
  await page.evaluate(`w3.commands.execute("w3.terrain.open")`);
  await until("the terrain editor", () => page.evaluate(`!!w3.editors.activePath()`), 20000);
  await settled(page);
  const [openDoo, openUnits] = await removeBoth();
  await page.evaluate(`w3.editors.closeAll()`);
  await settled(page);
  for (const [how, d, u] of [["closed", closedDoo, closedUnits], ["open", openDoo, openUnits]]) {
    if (!lamp(d)?.extras?.length) fail(`remove_objects with the tab ${how} left the lamp post without its model's lights, as the terrain view's save gives them`);
    if (Math.abs((footman(u)?.position[2] ?? NaN) - ground) > 0.01) fail(`remove_objects with the tab ${how} left the footman at ${footman(u)?.position[2]}, not on the ground at ${ground} (Units on the Ground on Save)`);
    if (d.version !== 13 || u.version !== 13) fail(`remove_objects with the tab ${how} wrote versions ${d.version} and ${u.version}, not 13`);
  }
  if (JSON.stringify(openUnits) !== JSON.stringify(closedUnits)) fail("remove_objects wrote another war3mapUnits.doo with the tab open than closed");
  if (JSON.stringify(lamp(openDoo)?.extras) !== JSON.stringify(lamp(closedDoo)?.extras)) fail(`the lamp post's lights differ with the tab open (${JSON.stringify(lamp(openDoo)?.extras)}) and closed (${JSON.stringify(lamp(closedDoo)?.extras)})`);
}

/** Water set by the tool reaches the pathing map: units walk through the shallow rim of a lake, not
 *  across its deep middle. War3map.wpm is rewritten by the app a moment after the edit, and has to be
 *  right when the project is saved and packed straight after. */
async function waterPathing(page, found) {
  try {
  const fail = (what) => found.push(`water pathing: ${what}`);
  const tool = mcpTool(page);
  const folder = join(work, "water");
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await tool("new_map", { name: "Water", width: 64, height: 64, folder });
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
  const root = await page.evaluate(`w3.workspace.project()?.root`);
  const wpmFile = join(root, "map", "war3map.wpm");
  // Cell (x, y) of the pathing map holds the world point (x * 32 + offset); the map's middle is the cell 128.
  const cell = (b, x, y) => b[16 + (128 + y) * b.readUInt32LE(8) + 128 + x];
  const before = readFileSync(wpmFile);
  if (cell(before, 0, 0) & 0x02) fail("the new map's middle can't be walked (control)");
  await tool("set_water", { mode: "lake", left: -768, bottom: -768, right: 768, top: 768 });
  // Packing straight after the tool call: saving the project has to bring the pathing map up to date.
  await tool("save_project");
  const out = join(work, "water.w3x");
  await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(root)}, output: ${lit(out)} })`);
  const inMap = spawnSync(cli, ["cat", out, "war3map.wpm"], { maxBuffer: 1 << 26 });
  if (inMap.status !== 0) { fail("the CLI can't read war3map.wpm from the packed map"); return; }
  const wpm = inMap.stdout;
  if (!(cell(wpm, 0, 0) & 0x02)) fail("the deep middle of a lake can be walked in the packed map's pathing (cell flags " + cell(wpm, 0, 0).toString(16) + ")");
  // Along the row through the middle: unwalkable water in a stretch, and walkable wet cells at its ends.
  const row = []; for (let x = -30; x <= 30; x++) row.push(cell(wpm, x, 0));
  if (!row.some((v) => !(v & 0x40) && !(v & 0x02))) fail("the lake has no shallow rim that can be walked");
  if (!row.some((v) => v & 0x02)) fail("the lake has no deep part");

  // The same with the terrain tab closed straight after the edits (before the rebuild's few seconds are up): a
  // doodad that blocks, and a second lake; the pathing map has both in the pack.
  const packed = async (name) => {
    await tool("save_project");
    const file = join(work, name);
    await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(root)}, output: ${lit(file)} })`);
    const r = spawnSync(cli, ["cat", file, "war3map.wpm"], { maxBuffer: 1 << 26 });
    return r.status === 0 ? r.stdout : null;
  };
  await tool("place_objects", { objects: [{ id: "LPwb", x: 1536, y: 1536 }], ignoreRoom: true });
  await tool("set_water", { mode: "lake", left: -2560, bottom: -2560, right: -1536, top: -1536 });
  await page.evaluate(`w3.editors.closeAll()`);
  const closed = await packed("water-closed.w3x");
  if (!closed) { fail("the CLI can't read war3map.wpm after the tab was closed"); return; }
  if (!(cell(closed, -64, -64) & 0x02)) fail("a lake made just before the terrain tab was closed isn't in the packed pathing map");
  let tree = false;
  for (let y = 46; y <= 50; y++) for (let x = 46; x <= 50; x++) if (cell(closed, x, y) & 0x02) tree = true;
  if (!tree) fail("a doodad placed just before the terrain tab was closed doesn't block in the packed pathing map");
  // Neither that save nor the rebuild after an edit made with the tab closed opens it again: the files are
  // written without it. remove_objects works on the files, so it needs no editor itself.
  const tab = () => page.evaluate(`w3.editors.activePath()`);
  if (await tab()) fail(`saving with the terrain tab closed opened ${await tab()}`);
  await tool("remove_objects", { kind: "doodads", left: 1400, bottom: 1400, right: 1700, top: 1700 });
  let freed = false;
  await until("the rebuild after the edit", () => {
    const b = readFileSync(wpmFile);
    let blocked = false;
    for (let y = 46; y <= 50; y++) for (let x = 46; x <= 50; x++) if (cell(b, x, y) & 0x02) blocked = true;
    freed = !blocked;
    return freed;
  }, 20000).catch(() => {});
  if (!freed) fail("the pathing map wasn't rebuilt after a doodad was removed with the terrain tab closed");
  if (await tab()) fail(`the rebuild after an edit with the terrain tab closed opened ${await tab()}`);
  await placedEditsOpenOrClosed(page, tool, fail);

  // A commit straight after a tool's edit takes the rebuilt pathing map with it: nothing of the project is left uncommitted.
  const git = (...args) => spawnSync("git", ["-c", "user.name=Smoke", "-c", "user.email=smoke@example.invalid", ...args], { cwd: root, encoding: "utf8", env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(root) } });
  if (git("init", "-q").status !== 0) return fail("git init failed in the project folder");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  await page.evaluate(`(() => { w3.window.inputBox = async () => "lake"; })()`);
  await tool("save_project");
  await page.evaluate(`w3.commands.execute("w3.scm.refresh").catch(() => {})`);
  await tool("set_water", { mode: "lake", left: 1536, bottom: -2560, right: 2560, top: -1536 });
  const err = await page.evaluate(`w3.commands.execute("w3.scm.commit").then(() => null, (e) => String(e))`);
  if (err) fail(`commit: ${err}`);
  const left = git("status", "--porcelain").stdout.trim();
  if (left) fail(`a commit straight after a tool's edit left changes uncommitted: ${left.split(/[\r\n]+/).slice(0, 4).join(" | ")}`);
  // The split layout keeps the pathing map in build/derived/, out of git: the commit has the water's terrain, and the
  // rebuilt pathing map is in the store (the derived files' record follows the commit's terrain).
  const stat = git("show", "--stat", "--format=", "HEAD").stdout;
  if (!stat.includes("terrain/main/terrain.txt")) fail(`the commit straight after a tool's edit has no terrain: ${stat.trim().slice(0, 200)}`);
  if (stat.includes("war3map.wpm")) fail("the commit has a pathing map: the split layout keeps it out of git");

  // An external `w3proj pack` (the CLI, with the app only saving) after an edit and its save: the pathing map in the pack is
  // the project's, and it is not the one from before the edit (verify round 3, package 2).
  await settled(page);
  const wpmBefore = readFileSync(wpmFile);
  await tool("place_objects", { objects: [{ id: "LPwb", x: -1536, y: 1536 }], ignoreRoom: true });
  await tool("set_water", { mode: "lake", left: -2560, bottom: 1536, right: -1536, top: 2560 });
  await tool("save_project");
  await settled(page);
  const external = join(work, "water-external.w3x");
  const packedBy = spawnSync(cli, ["pack", root, ...fixtureTriggerData(root), "-o",external], { encoding: "utf8" });
  if (packedBy.status !== 0) return fail(`w3proj pack: ${(packedBy.stdout + packedBy.stderr).slice(-200)}`);
  const catted = spawnSync(cli, ["cat", external, "war3map.wpm"], { maxBuffer: 1 << 26 });
  if (catted.status !== 0) return fail("the CLI can't read war3map.wpm from the externally packed map");
  if (!catted.stdout.equals(readFileSync(wpmFile))) fail("the pathing map in an external `w3proj pack` isn't the project's after the edit and its save");
  if (catted.stdout.equals(wpmBefore)) fail("the external pack's pathing map is the one from before the edit (control)");
  if (!(cell(catted.stdout, -64, 64) & 0x02)) fail("the lake made before the external pack isn't blocked in its pathing map");
  } finally {
    await restoreWindow(page);
  }
}

/** Tile templates in Edit Tileset / Terrain Settings (Template, Use its tiles): another tileset's tiles make the w3e's
 *  list custom, and the tileset's own tiles again clear the flag, as the World Editor writes it. The terrain viewer has
 *  no Tiles… or Cliffs… any more; its Paint tool's tiles follow the list set in the tab, and Undo there is the terrain
 *  editor's. */
async function tileTemplate(page, found) {
  try {
  const fail = (what) => found.push(`tile template: ${what}`);
  const tool = mcpTool(page);
  const folder = join(work, "template");
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await tool("new_map", { name: "Template", width: 64, height: 64, folder });
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
  const root = await page.evaluate(`w3.workspace.project()?.root`);
  const header = (key) => new RegExp(`^${key} (\\S+)`, "m").exec(readMapFile(join(root, "map", "war3map.w3e.txt"), "utf8"))?.[1];
  const own = header("tileset");
  if (header("custom-tilesets") !== "0") fail(`a new map's tile list is custom (control): ${header("custom-tilesets")}`);
  await page.evaluate(`[...document.querySelectorAll("button, .tab, [role=tab]")].find((b) => b.textContent.trim() === "Terrain")?.click()`);
  // The palette is set up in the Terrain Settings tab: the terrain viewer's Paint tool has no Tiles… of its own.
  if (await page.evaluate(`[...document.querySelectorAll("button")].some((b) => b.textContent === "Tiles…" || b.textContent === "Cliffs…")`)) fail("the terrain viewer still has Tiles… or Cliffs…");
  await openTerrainSettings(page);
  const template = `document.querySelectorAll(".terrain-settings .terrain-tilemgr-row")[1]?.querySelector("select")`;
  await until("the tile templates", () => page.evaluate(`(${template})?.options.length > 1`), 20000);
  const use = async (id) => {
    const ok = await page.evaluate(`(() => {
      const s = ${template};
      if (![...s.options].some((o) => o.value === ${lit(id)})) return false;
      s.value = ${lit(id)};
      [...document.querySelectorAll(".terrain-tilemgr button")].find((b) => b.textContent === "Use its tiles").click();
      return true;
    })()`);
    if (!ok) throw new Error(`no template ${id}`);
    await settled(page);
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
  };
  const other = own === "A" ? "B" : "A";
  const ground = () => /^ground (.*)$/m.exec(readMapFile(join(root, "map", "war3map.w3e.txt"), "utf8"))?.[1].trim().split(" ") ?? [];
  const ownTiles = ground();
  await use(other);
  if (header("custom-tilesets") !== "1") fail(`another tileset's tiles didn't make the list custom (control): ${header("custom-tilesets")}`);
  const otherTiles = ground();
  if (lit(otherTiles) === lit(ownTiles)) fail(`${other}'s template left the map's list as it was: ${otherTiles.join(" ")}`);
  // The terrain viewer's Paint tool picks from the palette the settings set: its thumbnails are the new list's tiles.
  const picker = () => page.evaluate(`[...document.querySelectorAll(".terrain-tex-thumb img")].map((i) => i.alt)`);
  await until("the picker on the template's tiles", async () => lit(await picker()) === lit(otherTiles), 10000)
    .catch(async () => fail(`the Paint tool's tiles are ${lit(await picker())}, the map's list ${lit(otherTiles)}`));
  await use(own);
  if (header("custom-tilesets") !== "0") fail(`the tileset's own tiles again left the custom tiles flag at ${header("custom-tilesets")}`);
  if (header("tileset") !== own) fail(`a template changed the tileset to ${header("tileset")}`);
  // Undo in the settings tab is the terrain editor's: the other tileset's tiles come back.
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await settled(page);
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  if (lit(ground()) !== lit(otherTiles)) fail(`Undo in the Terrain Settings tab didn't bring ${other}'s tiles back: ${ground().join(" ")}`);
  } finally {
    await page.evaluate(`w3.editors.close("w3:terrain-settings")`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Terrain Settings' w3e version and default corner (settings.ts; the terrain editor's setW3eVersion, setDefaultCorner).
 *  On a copy of the mini map (version 11) whose north row is made alike and split with a subterrain over the two rows
 *  south of it (`w3proj terrain split --rect`), so those 5 corners lie in no subterrain and are the default corner:
 *  Set with another ground tile and height sets them (one undo step: Undo, saved, gives the old default back, Redo the
 *  new), and the save writes it into terrain.json's defaultCorner; a value out of range, and water bits the save's
 *  map-edge marks would undo, are refused with no step and nothing unsaved. Version 11 to 12 is saved as w3eVersion 12 and the file's version, kept on reopening, and 12 back to
 *  11 gives the same terrain as before. A new map (one subterrain over everything) says why its default corner fills
 *  nothing, with no Set. */
async function terrainSettingsEdit(page, found) {
  const fail = (what) => found.push(`terrain settings edit: ${what}`);
  const TXT = "map/war3map.w3e.txt";
  const root = join(work, "settings-edit");
  rmSync(root, { recursive: true, force: true });
  cpSync(FIXTURE, root, { recursive: true });
  const w3eFile = join(root, "map", "war3map.w3e.txt");
  // The north row of every grid alike (height 0, tile 0, variation 1; its water bits and flags are 0 already, and the
  // save's map-edge marks never mark the top row). The mini map's camera bounds put every other corner past the
  // playable map, which the save marks.
  const text = readDiskFile(w3eFile, "utf8")
    .replace("[height]\n0*4 -12\n", "[height]\n0*5\n")
    .replace("[texture]\n12012\n", "[texture]\n00000\n")
    .replace("[variation]\nins16\n", "[variation]\n11111\n");
  writeFileSync(w3eFile, text);
  const split = spawnSync(cli, ["terrain", "split", root, "--rect", "south:0,0,5,2"], { encoding: "utf8" });
  if (split.status !== 0) { fail(`w3proj terrain split: ${split.stderr}`); return; }
  const layout = () => JSON.parse(readDiskFile(join(root, "map", "terrain", "terrain.json"), "utf8"));
  const terrainText = () => readMapFile(w3eFile, "utf8");
  const dc0 = layout().defaultCorner;
  if (lit([dc0.texture, dc0.variation, dc0.height]) !== lit([0, 1, 0])) fail(`the split's default corner is ${lit(dc0)} (control)`);
  const reopen = async () => {
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); await w3.editors.open(${lit(TXT)}); })()`);
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)} && !!document.querySelector(".terrain-tab")`), 30000);
    await settled(page);
    await openTerrainSettings(page);
    await until("the default corner's Set", () => page.evaluate(`!!document.querySelector("[data-settings=set-default-corner]")`), 20000);
  };
  const field = (key) => `document.querySelector('[data-corner-field="${key}"]')`;
  const setCorner = (values) => page.evaluate(`(() => {
    for (const [k, v] of Object.entries(${lit(values)})) document.querySelector('[data-corner-field="' + k + '"]').value = String(v);
    document.querySelector("[data-settings=set-default-corner]").click();
  })()`);
  const save = async () => { await settled(page); await page.evaluate(`w3.editors.saveAll()`); await settled(page); };
  const run = (id) => page.evaluate(`w3.commands.execute(${lit(id)})`);
  const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(TXT)})`);
  const toasts = () => page.evaluate(`[...document.querySelectorAll(".notification, .toast")].map((e) => e.textContent).join(" | ")`);
  // The north row's tiles in the assembled terrain.
  const northTiles = () => /\[texture\]\n(\S+)\n/.exec(terrainText())?.[1];
  try {
    await reopen();
    // Refused: a cliff level past 15. No undo step, nothing unsaved.
    await setCorner({ layer: 16 });
    await settled(page);
    if (await dirty()) fail("a refused default corner (cliff level 16) marked the terrain as changed");
    await until("the refusal", async () => /Cliff level must be a whole number from 0 to 15/.test(await toasts()), 10000).catch(async () => fail(`cliff level 16 wasn't refused with its reason: ${(await toasts()).slice(0, 300)}`));
    await page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);
    await until("the tab drawn again", () => page.evaluate(`${field("layer")}?.value === "2"`), 10000).catch(() => {});
    // Refused: water bit 1 on the top row, which the save's map-edge marks clear.
    await setCorner({ waterBits: 1 });
    await settled(page);
    if (await dirty()) fail("water bits the save would clear marked the terrain as changed");
    await until("the refusal", async () => /the save gives these corners water bits 0/.test(await toasts()), 10000).catch(async () => fail(`water bit 1 on the top row wasn't refused with its reason: ${(await toasts()).slice(0, 300)}`));
    await page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);
    await until("the tab drawn again", () => page.evaluate(`${field("waterBits")}?.value === "0"`), 10000).catch(() => {});
    // Set: tile 2, height 40 (10 world units).
    await setCorner({ texture: 2, height: 40 });
    await until("the change shown", () => page.evaluate(`!!document.querySelector("[data-corner-unsaved]")`), 10000)
      .catch(async () => fail(`Set left no unsaved default corner (dirty ${await dirty()})`));
    if (!(await dirty())) fail("Set didn't mark the terrain as changed");
    await save();
    let dc = layout().defaultCorner;
    if (lit([dc.texture, dc.height, dc.variation]) !== lit([2, 40, 1])) fail(`the save wrote the default corner ${lit(dc)}, not tile 2 at height 40`);
    if (northTiles() !== "22222") fail(`the north row's tiles are ${northTiles()} after the save, not 2`);
    if (await dirty()) fail("the terrain is still changed after the save");
    // Undo in the tab (the terrain editor's), saved: the old default; Redo: the new one again.
    await run("workbench.undo");
    await save();
    dc = layout().defaultCorner;
    if (lit([dc.texture, dc.height]) !== lit([0, 0])) fail(`Undo saved the default corner ${lit(dc)}, not the split's`);
    await run("workbench.redo");
    await save();
    dc = layout().defaultCorner;
    if (lit([dc.texture, dc.height]) !== lit([2, 40])) fail(`Redo saved the default corner ${lit(dc)}`);

    // The version: 11 to 12, saved.
    const before = terrainText();
    if (!before.startsWith("W3E version 11\n")) fail(`the mini map's terrain isn't version 11 (control): ${before.slice(0, 20)}`);
    await page.evaluate(`(() => { const s = document.querySelector("[data-settings=w3e-version]"); s.value = "12"; s.dispatchEvent(new Event("change")); })()`);
    await until("version 12 unsaved", () => dirty(), 10000).catch(() => fail("version 12 didn't mark the terrain as changed"));
    await save();
    if (layout().w3eVersion !== 12) fail(`terrain.json's w3eVersion is ${layout().w3eVersion} after saving version 12`);
    if (terrainText() !== before.replace("W3E version 11", "W3E version 12")) fail("version 12 changed more than the version line of the terrain");
    // Reopened: 12 and the default corner as saved.
    await reopen();
    const shown = await page.evaluate(`({ version: document.querySelector("[data-settings=w3e-version]")?.value, texture: ${field("texture")}?.value, height: ${field("height")}?.value })`);
    if (lit(shown) !== lit({ version: "12", texture: "2", height: "40" })) fail(`reopened, the tab shows ${lit(shown)}`);
    // Back to 11: the terrain as before.
    await page.evaluate(`(() => { const s = document.querySelector("[data-settings=w3e-version]"); s.value = "11"; s.dispatchEvent(new Event("change")); })()`);
    await until("version 11 unsaved", () => dirty(), 10000).catch(() => fail("version 11 didn't mark the terrain as changed"));
    await save();
    if (terrainText() !== before) fail("11 to 12 to 11 didn't give the terrain back as it was");
    if (layout().w3eVersion !== 11) fail(`terrain.json's w3eVersion is ${layout().w3eVersion} after saving version 11`);

    // A new map: one subterrain over everything, so the default corner fills nothing: said, no Set.
    const folder = join(work, "settings-edit-new");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
    await mcpTool(page)("new_map", { name: "SettingsEdit", width: 32, height: 32, folder });
    await until("the new map's terrain editor", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)}`), 20000);
    await openTerrainSettings(page);
    await until("the default corner", () => page.evaluate(`!!document.querySelector("[data-settings=default-corner]")`), 20000)
      .catch(() => fail("a new map's Terrain Settings has no default corner"));
    const said = await page.evaluate(`({ refused: document.querySelector("[data-corner-refused]")?.textContent ?? null, set: !!document.querySelector("[data-settings=set-default-corner]") })`);
    if (!/fills none/.test(said.refused ?? "") || said.set) fail(`a new map's default corner says ${lit(said)}`);
  } finally {
    await page.evaluate(`w3.editors.close("w3:terrain-settings")`).catch(() => {});
    await restoreWindow(page);
  }
}

/** A new map for a terrain check, with its terrain editor open on the Terrain tab, and a tool group of the check's own that
 *  counts the terrain editors made: an edit taken in place keeps the one there. */
async function terrainMap(page, name) {
  const tool = mcpTool(page);
  const folder = join(work, name);
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await page.evaluate(`(async () => {
    const s = await w3.services.get("w3.terrain");
    window.__countEditors?.dispose();
    window.__editorsMade = 0;
    window.__countEditors = s.registerToolGroup({ id: "smoke-count", title: "Smoke", order: 999, create: (ed) => { window.__editorsMade++; window.__smokeEd = ed; return { toolbar: document.createElement("div") }; } });
  })()`);
  await tool("new_map", { name, width: 64, height: 64, folder });
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt" && !!window.__smokeEd && !!document.querySelector(".model-stage canvas")`), 30000);
  const root = await page.evaluate(`w3.workspace.project()?.root`);
  const w3e = join(root, "map", "war3map.w3e.txt");
  const kit = {
    tool, root, w3e,
    ground: () => /^ground (.*)$/m.exec(readFileSync(w3e, "utf8"))?.[1].trim().split(" ") ?? [],
    made: () => page.evaluate(`window.__editorsMade`),
    /** The side list's heading, which follows the editor's tile list. */
    heading: () => page.evaluate(`[...document.querySelectorAll(".model-side h4")].find((e) => e.textContent.startsWith("Ground textures"))?.textContent ?? ""`),
    /** The app at rest first (a click may still be landing), then saved, then at rest again. */
    save: async () => { await settled(page); await page.evaluate(`w3.editors.saveAll()`); await settled(page); },
    undo: async () => { await page.evaluate(`w3.commands.execute("workbench.undo")`); await settled(page); },
    tab: async (label) => {
      await page.evaluate(`[...document.querySelectorAll(".terrain-tab")].find((b) => b.textContent.trim() === ${lit(label)})?.click()`);
      await until(`the ${label} tab`, () => page.evaluate(`document.querySelector(".terrain-tab.on")?.textContent.trim() === ${lit(label)}`), 5000);
      await settled(page);
    },
    done: () => page.evaluate(`window.__countEditors?.dispose(); window.__countEditors = null;`),
  };
  // The cliff types are read: what uses a tile is known (the Terrain Settings tab waits for it).
  await until("the game's cliff types", () => page.evaluate(`typeof window.__smokeEd.groundTileUse !== "function" || !!window.__smokeEd.groundTileUse()`), 30000);
  return kit;
}

/** An AI tool's edit that adds a ground tile is taken by the open terrain editor in place, as its other edits are; a map
 *  size change makes the editor again in its tab, with the camera and the selected object as they were. */
async function tilesInPlace(page, found) {
  try {
  const fail = (what) => found.push(`terrain in place: ${what}`);
  const k = await terrainMap(page, "InPlace");
  try {
    const before = k.ground(), made = await k.made();
    const tile = ["Lgrs", "Agrs", "Bdrt", "Ndrt", "Ydrt"].find((t) => !before.includes(t));
    await k.tool("paint_terrain", { tile, left: -512, bottom: -512, right: 512, top: 512 });
    await until("the painted tile on disk", () => k.ground().includes(tile), 10000).catch(() => fail(`${tile} didn't join the map's list (control): ${k.ground().join(" ")}`));
    const want = `Ground textures (${k.ground().length})`;
    await until("the editor's tile list", async () => (await k.heading()) === want, 10000).catch(async () => fail(`the editor shows "${await k.heading()}", the map has ${want}`));
    if ((await k.made()) !== made) fail("a new ground tile from an AI tool opened the terrain editor again instead of taking it in place");
    const live = await page.evaluate(`window.__smokeEd.terrain.groundTiles.join(" ")`);
    if (live !== k.ground().join(" ")) fail(`the editor's tile list is ${live}, the map's ${k.ground().join(" ")}`);
    if (!(await page.evaluate(`!window.__smokeEd.host.isConnected ? false : true`))) fail("the editor taken in place isn't on screen");

    // Another size: the editor is made again (in its tab). The selected unit and the camera stay.
    await k.tool("place_objects", { objects: [{ id: "hfoo", x: 256, y: 256, player: 1 }], ignoreRoom: true });
    await k.tool("save_project");
    await page.evaluate(`w3.commands.execute("w3.terrain.showPoint", 256, 256, { id: "hfoo" })`);
    const selName = () => page.evaluate(`document.querySelector(".terrain-sel-name")?.textContent ?? null`);
    // The side panel names the selected object (the Footman, in the install's language).
    const footman = await gameName(page, "hfoo");
    await until("the unit selected", async () => (await selName()) === footman, 10000).catch(async () => fail(`the unit wasn't selected (control): ${await selName()}`));
    await page.evaluate(`window.__smokeEd.setView({ target: [300, 200, 0], yaw: 1.1, pitch: 0.9, distance: 2345 })`);
    const view = await page.evaluate(`window.__smokeEd.view()`);
    const madeBefore = await k.made();
    await k.tool("resize_map", { right: 32 });
    await until("the editor on the new size", () => page.evaluate(`window.__editorsMade > ${madeBefore} && !!document.querySelector(".model-stage canvas")`), 30000)
      .catch(() => fail("the resize didn't open the editor again (control)"));
    await until("the unit selected again", async () => (await selName()) === footman, 15000).catch(async () => fail(`after the resize the selection is ${await selName()}, not the unit`));
    const after = await page.evaluate(`window.__smokeEd.view()`);
    const near = (a, b) => Math.abs(a - b) < 1e-3;
    if (!near(after.target[0], view.target[0]) || !near(after.target[1], view.target[1]) || !near(after.yaw, view.yaw) || !near(after.pitch, view.pitch) || !near(after.distance, view.distance)) {
      fail(`the camera moved with the resize: ${lit(view)} became ${lit(after)}`);
    }
  } finally {
    await k.done();
  }
  } finally {
    await restoreWindow(page);
  }
}

/** A file written by something else while Studio keeps the focus (git, another editor, an AI tool writing files) is seen at
 *  once by the live watcher on the project folder (src-tauri/src/watcher.rs): the open terrain view takes a placed doodad
 *  added to war3map.doo.json in place. No focus event is sent: the focus check isn't what notices it. */
async function liveWatch(page, found) {
  try {
  const fail = (what) => found.push(`live watch: ${what}`);
  const k = await terrainMap(page, "LiveWatch");
  try {
    await k.tool("place_objects", { objects: [{ id: "LTlt", x: 0, y: 0 }], ignoreRoom: true });
    await k.save();
    const count = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).placedObjects()?.doodads?.length ?? -1)()`);
    const before = await count();
    if (before < 1) { fail(`the view holds ${before} doodads after the placement (control)`); return; }
    const file = join(k.root, "map", "war3map.doo.json");
    const doc = JSON.parse(readFileSync(file, "utf8"));
    // One number for the entry, in both fields where it has both (editorId; trailer[0] in version 13): no other doodad has it.
    const numberOf = (d) => (Array.isArray(d.trailer) && d.trailer.length > 1 ? d.trailer[0] : d.editorId);
    const top = Math.max(...doc.doodads.map(numberOf)) + 1;
    const extra = { ...structuredClone(doc.doodads[0]), position: [512, 512, doc.doodads[0].position[2]] };
    if (Array.isArray(extra.trailer) && extra.trailer.length > 1) extra.trailer[0] = top;
    if (extra.editorId > 0) extra.editorId = top;
    doc.doodads.push(extra);
    const made = await k.made();
    await writeMapFile(page, file, JSON.stringify(doc, null, 2));
    await until("the doodad from outside in the view", async () => (await count()) === before + 1, 15000)
      .catch(async () => fail(`the view holds ${await count()} doodads after another program added one, not ${before + 1}`));
    if ((await k.made()) !== made) fail("the change from outside opened the terrain editor again instead of taking it in place");
    // Control: a write inside build/ is not the map's (the watcher leaves it out), so nothing is reported for it.
    mkdirSync(join(k.root, "build"), { recursive: true });
    const seen = await page.evaluate(`(async () => { let n = 0; const un = await w3.backend.listen("w3://project-changed", () => n++); await w3.backend.invoke("fs_write_text", { path: ${lit(join(k.root, "build", "x.txt"))}, text: "x" }).catch(() => {}); await new Promise((r) => setTimeout(r, 2500)); un.dispose(); return n; })()`).catch(() => -1);
    if (seen > 0) fail(`a write below build/ was reported as a change (${seen})`);
  } finally {
    await k.done();
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The Terrain Settings tab's ground tiles: Remove unused takes out the tiles no corner or cliff uses, Clean up removes a used one too with the tile chosen
 *  in its place, and Remove Unused Tiles on Save does it on save (off unless chosen). One undo step each. */
async function tileCleanup(page, found) {
  try {
  const fail = (what) => found.push(`tile cleanup: ${what}`);
  const k = await terrainMap(page, "Cleanup");
  try {
    const tile = ["Lgrs", "Agrs", "Bdrt", "Ndrt"].find((t) => !k.ground().includes(t));
    await k.tool("paint_terrain", { tile, left: -512, bottom: -512, right: 512, top: 512 });
    await until("the painted tile", async () => k.ground().includes(tile) && (await k.heading()) === `Ground textures (${k.ground().length})`, 10000);
    const full = k.ground();
    const use = await page.evaluate(`window.__smokeEd.groundTileUse()`);
    const used = full.filter((_, i) => use.ground[i] + use.cliffs[i] > 0);
    if (used.length < 2 || used.length === full.length) { fail(`a new map should use some of its tiles, not all (control): ${full.join(" ")}, used ${used.join(" ")}`); return; }
    // Saving with the setting off (the default) keeps them.
    await page.evaluate(`window.__smokeEd.terrainChanged()`);
    if (!(await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`))) fail("the terrain wasn't left unsaved for the save (control)");
    await k.save();
    if (k.ground().join(" ") !== full.join(" ")) fail(`saving with Remove Unused Tiles on Save off changed the list: ${k.ground().join(" ")}`);

    await k.tab("Terrain");
    await openTerrainSettings(page);
    const button = (text) => `[...document.querySelectorAll(".terrain-tilemgr button")].find((b) => b.textContent.startsWith(${lit(text)}))`;
    await until("Remove unused", () => page.evaluate(`!!${button("Remove unused")} && !${button("Remove unused")}.disabled`), 10000);
    const label = await page.evaluate(`${button("Remove unused")}.textContent`);
    if (label !== `Remove unused (${full.length - used.length})`) fail(`the button says "${label}" for ${full.length - used.length} unused tiles`);
    await page.evaluate(`${button("Remove unused")}.click()`);
    await k.save();
    if (k.ground().join(" ") !== used.join(" ")) fail(`Remove unused left ${k.ground().join(" ")}, the map uses ${used.join(" ")}`);
    await k.undo();
    await k.save();
    if (k.ground().join(" ") !== full.join(" ")) fail(`one undo didn't bring the unused tiles back: ${k.ground().join(" ")}`);

    // Clean up: the unused ones come ticked; the painted tile is ticked too, and goes to another used tile.
    await until("Clean up", () => page.evaluate(`!!${button("Clean up")}`), 5000);
    await page.evaluate(`${button("Clean up")}.click()`);
    await until("the ticks", () => page.evaluate(`document.querySelectorAll(".terrain-tilemgr-row input[type=checkbox]").length === ${full.length}`), 5000);
    const into = used.find((t) => t !== tile);
    await page.evaluate(`(() => {
      const row = [...document.querySelectorAll(".terrain-tilemgr-row")].find((r) => r.querySelector(".terrain-tilemgr-name")?.textContent.endsWith("(${tile})"));
      const box = row.querySelector("input[type=checkbox]");
      box.checked = true;
      box.dispatchEvent(new Event("change"));
    })()`);
    await until("its replacement", () => page.evaluate(`!!document.querySelector(".terrain-tilemgr-replace")`), 5000);
    await page.evaluate(`(() => {
      const sel = document.querySelector(".terrain-tilemgr-replace");
      sel.value = String(${full.indexOf(into)});
      sel.dispatchEvent(new Event("change"));
    })()`);
    const removeLabel = await page.evaluate(`[...document.querySelectorAll(".terrain-tilemgr button")].find((b) => /^Remove \\d+ tiles?$/.test(b.textContent))?.textContent`);
    if (removeLabel !== `Remove ${full.length - used.length + 1} tiles`) fail(`the cleanup's button says "${removeLabel}"`);
    const painted = await page.evaluate(`window.__smokeEd.groundTileUsage()[${full.indexOf(tile)}]`);
    const intoBefore = await page.evaluate(`window.__smokeEd.groundTileUsage()[${full.indexOf(into)}]`);
    await page.evaluate(`[...document.querySelectorAll(".terrain-tilemgr button")].find((b) => /^Remove \\d+ tiles?$/.test(b.textContent)).click()`);
    await k.save();
    const kept = used.filter((t) => t !== tile);
    if (k.ground().join(" ") !== kept.join(" ")) fail(`Clean up left ${k.ground().join(" ")}, wanted ${kept.join(" ")}`);
    const intoAfter = await page.evaluate(`window.__smokeEd.groundTileUsage()[window.__smokeEd.terrain.groundTiles.indexOf(${lit(into)})]`);
    if (intoAfter !== intoBefore + painted) fail(`${into} has ${intoAfter} corners after taking ${tile}'s ${painted} (it had ${intoBefore})`);

    // Undo, then Remove Unused Tiles on Save: the save takes them out, and one undo puts them back.
    await k.undo();
    await page.evaluate(`w3.settings.set("terrain.removeUnusedTilesOnSave", true)`);
    try {
      await k.save();
      if (k.ground().join(" ") !== used.join(" ")) fail(`with Remove Unused Tiles on Save the save left ${k.ground().join(" ")}, the map uses ${used.join(" ")}`);
    } finally {
      await page.evaluate(`w3.settings.set("terrain.removeUnusedTilesOnSave", false)`);
    }
    await k.undo();
    await k.save();
    if (k.ground().join(" ") !== full.join(" ")) fail(`one undo after the save didn't bring the unused tiles back: ${k.ground().join(" ")}`);

    // The command does the same.
    const err = await page.evaluate(`w3.commands.execute("w3.terrain.removeUnusedTiles").then(() => null, (e) => String(e))`);
    if (err) fail(`Remove Unused Ground Tiles: ${err}`);
    await k.save();
    if (k.ground().join(" ") !== used.join(" ")) fail(`the command left ${k.ground().join(" ")}`);

    // The AI tool clean_up_tiles: a dry run says what goes and changes nothing; the edit does it; undo_last_edit takes it
    // back. The tile list is full again first (the command undone and saved).
    await k.undo();
    await k.save();
    if (k.ground().join(" ") !== full.join(" ")) { fail(`undoing the command didn't bring the tiles back (control): ${k.ground().join(" ")}`); return; }
    const cliffLine = () => /^cliffs(.*)$/m.exec(readFileSync(k.w3e, "utf8"))?.[1].trim().split(" ").filter(Boolean) ?? [];
    const fileBefore = readFileSync(k.w3e, "utf8"), cliffsBefore = cliffLine();
    const dry = JSON.parse(await k.tool("clean_up_tiles", { dryRun: true }));
    if (readFileSync(k.w3e, "utf8") !== fileBefore) fail("clean_up_tiles with dryRun changed war3map.w3e.txt");
    const unused = full.filter((t) => !used.includes(t));
    if (lit(dry?.removedTiles) !== lit(unused) || lit(dry?.groundTiles) !== lit(used)) fail(`clean_up_tiles dryRun: ${lit(dry)}, the unused tiles are ${unused.join(" ")}`);
    const done = JSON.parse(await k.tool("clean_up_tiles", {}));
    await until("the cleaned-up list on disk", () => k.ground().join(" ") === used.join(" "), 10000).catch(() => fail(`clean_up_tiles left ${k.ground().join(" ")}, the map uses ${used.join(" ")}`));
    if (lit(done?.removedTiles) !== lit(dry?.removedTiles) || lit(done?.removedCliffTypes) !== lit(dry?.removedCliffTypes)) fail(`clean_up_tiles did ${lit(done)}, its dry run said ${lit(dry)}`);
    if (lit(cliffLine()) !== lit(done?.cliffTypes) || lit(done?.cliffTypes) !== lit(dry?.cliffTypes)) fail(`the cliff list is ${cliffLine().join(" ")} on disk, the tool says ${lit(done?.cliffTypes)}, its dry run ${lit(dry?.cliffTypes)}`);
    // The removed tiles' cliff types go with them (applyTileList), then those nothing uses: none is left, all were there.
    if (!(done?.removedCliffTypes ?? []).every((c) => cliffsBefore.includes(c) && !cliffLine().includes(c))) fail(`the cliff list went from ${cliffsBefore.join(" ")} to ${cliffLine().join(" ")}, removing ${lit(done?.removedCliffTypes)}`);
    await until("the editor's list", async () => (await page.evaluate(`window.__smokeEd.terrain.groundTiles.join(" ")`)) === used.join(" "), 10000)
      .catch(async () => fail(`the terrain editor shows ${await page.evaluate(`window.__smokeEd.terrain.groundTiles.join(" ")`)} after clean_up_tiles`));
    const again = JSON.parse(await k.tool("clean_up_tiles", { dryRun: true }));
    if (again?.removedTiles?.length || again?.removedCliffTypes?.length) fail(`a second clean-up would still remove ${lit(again)}`);
    await k.tool("undo_last_edit");
    await until("the undone clean-up", () => readFileSync(k.w3e, "utf8") === fileBefore, 10000).catch(() => fail(`undo_last_edit didn't put war3map.w3e.txt back: ground ${k.ground().join(" ")}, cliffs ${cliffLine().join(" ")}`));
  } finally {
    await page.evaluate(`w3.editors.close("w3:terrain-settings")`).catch(() => {});
    await k.done();
  }
  } finally {
    await restoreWindow(page);
  }
}

/** Preserve Copied Object Height: a doodad with a fixed height, 64 over the ground (four Ctrl+PageUp), copied and pasted
 *  twice at the same kind of spot, first with the setting on and then off. The two pastes differ only by the setting,
 *  which is what shows it made the difference. The toolbar box and the command are the same setting. */
async function heightsPreserve(page, found) {
  let k;
  try {
  const fail = (what) => found.push(`height tools (preserve): ${what}`);
  k = await heightKit(page, "Preserve");
  await k.tool("place_objects", { objects: [{ id: "LTlt", x: 0, y: 0 }, { id: "LTlt", x: 256, y: 0 }], ignoreRoom: true });
  await k.save();
  const ground = k.doodads()[0].position[2];
  await k.tab("Select");
  await k.look(256, 0, { id: "LTlt", x: 256, y: 0 });
  await k.focusMap();
  for (let i = 0; i < 4; i++) await k.hands.key("PageUp", "PageUp", 33, 2);
  await k.save();
  const fixedOne = k.doodads().find((d) => d.position[0] === 256);
  if (fixedOne.position[2] !== ground + 64 || !(fixedOne.flags & k.FIXED)) return fail(`the fixed doodad to copy: ${lit([fixedOne.position, fixedOne.flags])}`);
  const known = new Set(k.doodads().map((d) => JSON.stringify(d.position)));
  const fresh = () => k.doodads().filter((d) => !known.has(JSON.stringify(d.position)));
  await k.hands.key("c", "KeyC", 67, 2);

  // Off by default, as in the World Editor; the toggle command switches it on and the toolbar box follows.
  if ((await k.setting("terrain.preserveCopiedHeight")) === true || (await k.box("Keep pasted height")) !== false) fail("Preserve Copied Object Height is on by default");
  await k.run("w3.terrain.togglePreserveCopiedHeight");
  if ((await k.setting("terrain.preserveCopiedHeight")) !== true || (await k.box("Keep pasted height")) !== true) fail("the toggle command didn't switch Preserve Copied Object Height on, or the toolbar box didn't follow");
  await k.look(-1024, 0);
  await k.focusMap();
  await k.hands.key("v", "KeyV", 86, 2);
  await k.clickMiddle();
  await k.save();
  const kept = fresh();
  if (kept.length !== 1 || kept[0].position[2] !== ground + 64 || !(kept[0].flags & k.FIXED)) fail(`a pasted fixed doodad with Preserve Copied Object Height on: ${lit(kept.map((d) => [d.position, d.flags]))}`);

  await k.run("w3.terrain.togglePreserveCopiedHeight");
  if ((await k.setting("terrain.preserveCopiedHeight")) !== false || (await k.box("Keep pasted height")) !== false) fail("the toggle command didn't switch Preserve Copied Object Height off, or the toolbar box didn't follow");
  await k.look(-1024, 512);
  await k.clickMiddle();
  await k.save();
  const loose = fresh().filter((d) => JSON.stringify(d.position) !== JSON.stringify(kept[0]?.position));
  if (loose.length !== 1 || loose[0].position[2] !== ground || (loose[0].flags & k.FIXED)) fail(`a pasted fixed doodad with Preserve Copied Object Height off: ${lit(loose.map((d) => [d.position, d.flags]))}`);

  // The toolbar box switches it on again, and gives the keys back to the map.
  await unfold(page, "Behaviour");
  await k.hands.click(".model-toggle", "Keep pasted height");
  if ((await k.setting("terrain.preserveCopiedHeight")) !== true) fail("the toolbar box didn't switch Preserve Copied Object Height on");
  if (!(await page.evaluate(`document.activeElement === document.querySelector(".model-stage canvas")`))) fail("the Preserve Copied Object Height box kept the keyboard");
  await k.hands.key("Escape", "Escape", 27);

  // On, a doodad without a height of its own is pasted with one: fixed, at the height it was copied at (the World
  // Editor saved a plain rock pasted so with flags 6 and its old height, we-drive 2026-11-12).
  const pastedBefore = new Set([...kept, ...loose].map((d) => JSON.stringify(d.position)));
  await k.look(0, 0, { id: "LTlt", x: 0, y: 0 });
  await k.focusMap();
  await k.hands.key("c", "KeyC", 67, 2);
  await k.look(-1024, -512);
  await k.focusMap();
  await k.hands.key("v", "KeyV", 86, 2);
  await k.clickMiddle();
  await k.save();
  await k.hands.key("Escape", "Escape", 27);
  const plain = fresh().filter((d) => !pastedBefore.has(JSON.stringify(d.position)));
  if (plain.length !== 1 || plain[0].position[2] !== ground || !(plain[0].flags & k.FIXED)) fail(`a pasted plain doodad with Preserve Copied Object Height on: ${lit(plain.map((d) => [d.position, d.flags]))}`);

  // A project that keeps its own value (.w3proj/settings.json) wins over the user's: the switch has to change that one.
  await page.evaluate(`w3.settings.set("terrain.preserveCopiedHeight", true, "project")`);
  await k.run("w3.terrain.togglePreserveCopiedHeight");
  if ((await k.setting("terrain.preserveCopiedHeight")) !== false || (await k.box("Keep pasted height")) !== false) fail("the toggle command did nothing while the project keeps its own Preserve Copied Object Height");
  await unfold(page, "Behaviour");
  await k.hands.click(".model-toggle", "Keep pasted height");
  if ((await k.setting("terrain.preserveCopiedHeight")) !== true) fail("the toolbar box did nothing while the project keeps its own Preserve Copied Object Height");
  await k.verify(fail);
  } finally {
    await k?.reset().catch(() => {});
    await restoreWindow(page);
  }
}

/** A copy made while the pathing sizes aren't read (a change of the doodad data empties them, and a type that looks the
 *  same isn't read again) counts its doodads as free and lands them at the pointer, not on the 64 grid: copied and
 *  pasted at an off-grid spot, the doodad must land as one copied after its size was read. */
async function pasteWaitsForSizes(page, found) {
  let k;
  try {
  const fail = (what) => found.push(`paste waits for sizes: ${what}`);
  k = await heightKit(page, "PasteSizes");
  await k.tool("place_objects", { objects: [{ id: "LTbr", x: 0, y: 0 }], ignoreRoom: true });
  await k.save();
  const home = k.doodads()[0].position;
  const known = new Set(k.doodads().map((d) => JSON.stringify(d.position)));
  const fresh = () => k.doodads().filter((d) => !known.has(JSON.stringify(d.position)));
  const pasteOnce = async (dx) => {
    await k.look(home[0], home[1], { id: "LTbr", x: home[0], y: home[1] });
    await k.focusMap();
    await k.hands.key("c", "KeyC", 67, 2);
    await k.look(-1000 + 17 + dx, 21);
    await k.focusMap();
    await k.hands.key("v", "KeyV", 86, 2);
    await k.clickMiddle();
    await k.hands.key("Escape", "Escape", 27);
    await k.save();
    const got = fresh();
    for (const d of got) known.add(JSON.stringify(d.position));
    return got;
  };
  // Sizes read: the paste's landing as the World Editor has it.
  const normal = await pasteOnce(0);
  if (normal.length !== 1) return fail(`the paste with the size read: ${lit(normal.map((d) => d.position))}`);
  // A change of the doodad data, with a type that looks the same: the sizes are emptied and not read again by itself.
  await k.tool("create_object", { kind: "destructables", base: "LTbr" });
  await settled(page);
  // A fixed wait on purpose: the check is that the sizes are NOT read again by themselves, so there is no state to wait for.
  await new Promise((r) => setTimeout(r, 1500));
  await settled(page);
  const early = await pasteOnce(640);
  if (early.length !== 1 || early[0].position[0] !== normal[0].position[0] + 640 || early[0].position[1] !== normal[0].position[1]) fail(`a paste copied before the size was read landed at ${lit(early.map((d) => d.position))}, not at x ${normal[0].position[0] + 640}, y ${normal[0].position[1]}`);
  } finally {
    await k?.reset().catch(() => {});
    await restoreWindow(page);
  }
}

/** Prefabs by hand: an asymmetric piece (a rock patch on the west, a raised corner in the north-east, a tree and a
 *  footman off the centre) made with the tools, dragged out as an area in the Select tab, saved by Save Selection as
 *  Prefab…, then placed by Place Prefab… (picked from its list) twice: once as saved and once after Shift+R (a quarter
 *  turn counterclockwise), each click one undo step. Judged on the saved map: the corners (level, height, tile) and the
 *  objects (types, places from the centre, the footman's facing) at both places as at the original, the turned one
 *  turned; one undo takes the second placement back alone; the map read again by a new editor holds the same, saves
 *  unchanged, and packs to a map the CLI's verify passes. */
async function prefabs(page, found) {
  let k;
  const fail = (what) => found.push(`prefabs: ${what}`);
  try {
  k = await heightKit(page, "Prefabs");
  const { hands } = k;
  const NAME = "Smoke Piece";
  // The editor's handle (a hidden tool group: its create gets every terrain editor that opens), for the terrain and
  // where a ground point is on the screen.
  await page.evaluate(`(async () => {
    const s = await w3.services.get("w3.terrain");
    window.__prefabGroup?.dispose();
    window.__prefabGroup = s.registerToolGroup({ id: "smoke-prefabs", title: "smoke-prefabs", hidden: true, create: (ed) => { window.__prefabEd = ed; return { toolbar: document.createElement("div") }; } });
  })()`);
  await until("the editor's handle", () => page.evaluate(`!!window.__prefabEd`), 20000);
  const { offX, offY } = await page.evaluate(`({ offX: window.__prefabEd.terrain.offsetX, offY: window.__prefabEd.terrain.offsetY })`);
  const wx = (tx) => offX + tx * 128, wy = (ty) => offY + ty * 128;
  /** Corners of the editor's terrain over a block: level, height and tile name per corner, rows from the south. */
  const cells = (x0, y0, w, h) => page.evaluate(`(() => {
    const t = window.__prefabEd.terrain, out = [];
    for (let y = 0; y < ${h}; y++) for (let x = 0; x < ${w}; x++) {
      const c = t.corners[(${y0} + y) * t.width + ${x0} + x];
      out.push([c.layer, c.rawHeight, t.groundTiles[c.texture]]);
    }
    return out;
  })()`);
  const onScreen = async (x, y) => {
    const p = await page.evaluate(`(() => {
      const ed = window.__prefabEd, t = ed.terrain;
      const fx = (${x} - t.offsetX) / 128, fy = (${y} - t.offsetY) / 128, i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
      const h = (a, b) => t.corners[(j + b) * t.width + i + a].height;
      return ed.project([${x}, ${y}, (h(0, 0) * (1 - u) + h(1, 0) * u) * (1 - v) + (h(0, 1) * (1 - u) + h(1, 1) * u) * v]);
    })()`);
    if (!p) throw new Error(`${x}, ${y} isn't on the screen`);
    return { x: p[0], y: p[1] };
  };
  const clickAt = async (x, y) => {
    await k.look(x, y);
    const c = await onScreen(x, y);
    await hands.mouse("mouseMoved", c.x + 3, c.y + 3);
    await hands.mouse("mouseMoved", c.x, c.y);
    await hands.mouse("mousePressed", c.x, c.y, 1);
    await hands.mouse("mouseReleased", c.x, c.y, 0);
    await settled(page);
  };

  // The piece: tiles 16–19 × 16–18 (corners 16–20 × 16–19), its centre at corner (18, 17.5).
  const W = 5, H = 4, SX = 16, SY = 16;
  await k.tool("paint_terrain", { tile: "Lrok", shape: "box", left: wx(16), bottom: wy(16), right: wx(17), top: wy(19), edge: 0 });
  await k.tool("set_cliff_level", { level: 3, shape: "box", left: wx(18), bottom: wy(18), right: wx(19), top: wy(18) + 64 });
  await k.tool("place_objects", { objects: [{ id: "LTlt", x: wx(17) + 64, y: wy(18) + 64 }], ignoreRoom: true });
  await k.tool("place_objects", { objects: [{ id: "hfoo", x: wx(19) + 40, y: wy(16) + 72, player: 1, angle: 30 }], ignoreRoom: true });
  await k.save();
  const source = await cells(SX, SY, W, H);
  if (new Set(source.map((c) => c[0])).size < 2 || new Set(source.map((c) => c[2])).size < 2) return fail(`the piece isn't asymmetric enough to judge (control): ${lit(source)}`);
  const centre = [wx(18), wy(17) + 64];
  const inBlock = (p, x0, y0, w, h) => p[0] >= wx(x0) && p[0] <= wx(x0 + w - 1) && p[1] >= wy(y0) && p[1] <= wy(y0 + h - 1);
  const placed = (x0, y0, w, h) => [...k.doodads().map((d) => ({ ...d, list: "doodads" })), ...k.units().map((u) => ({ ...u, list: "units" }))].filter((o) => o.id !== "sloc" && inBlock(o.position, x0, y0, w, h));
  const original = placed(SX, SY, W, H);
  if (original.length !== 2) return fail(`the piece holds ${original.length} objects, not the tree and the footman (control)`);
  const rel = (objs, c, turn = (x, y) => [x, y]) => objs.map((o) => [o.id, ...turn(o.position[0] - c[0], o.position[1] - c[1])].join(" ")).sort();

  // Selected as an area by a drag in the Select tab's Area mode, then saved as a prefab.
  await k.tab("Select");
  await hands.click(".chip", "Area");
  await k.look(...centre);
  const from = await onScreen(wx(16) + 64, wy(16) + 64), to = await onScreen(wx(19) + 64, wy(18) + 64);
  await hands.drag(from, to);
  await until("the area", () => page.evaluate(`/4 × 3 tiles/.test(document.querySelector(".terrain-selection")?.textContent ?? "")`), 8000)
    .catch(async () => fail(`the drag didn't select the 4 × 3 tiles: ${lit(await page.evaluate(`document.querySelector(".terrain-selection")?.textContent`))}`));
  const saved = await page.evaluate(`w3.commands.execute("w3.terrain.saveSelectionAsPrefab", ${lit(NAME)}).then((p) => p, (e) => "ERROR " + String(e))`);
  if (saved !== `prefabs/${NAME}.prefab.json`) return fail(`Save Selection as Prefab answered ${lit(saved)}`);
  const file = join(k.root, "prefabs", `${NAME}.prefab.json`);
  const text = readFileSync(file, "utf8"), doc = JSON.parse(text);
  if (doc.format !== "w3proj.prefab" || doc.version !== 1 || doc.ground?.width !== W || doc.ground?.height !== H || doc.corners?.length !== W * H || doc.objects?.length !== 2) {
    fail(`the prefab file: ${lit({ format: doc.format, version: doc.version, ground: doc.ground, corners: doc.corners?.length, objects: doc.objects?.length })}`);
  }
  if (/"editorId"|"position"/.test(text)) fail("the prefab file holds creation numbers or absolute positions");
  // Saved again under the same name without leave: refused, the file as it was.
  const again = await page.evaluate(`w3.commands.execute("w3.terrain.saveSelectionAsPrefab", ${lit(NAME)}).then(() => null, (e) => String(e))`);
  if (!/exists/.test(again ?? "") || readFileSync(file, "utf8") !== text) fail(`saving over the prefab without leave: ${lit(again)}`);
  // A malformed prefab next to it is refused with a message and changes nothing.
  writeFileSync(join(k.root, "prefabs", "Broken.prefab.json"), '{"format":"w3proj.prefab","version":1,"objects":[],"ground":{"at":[0,0],"width":999,"height":2},"corners":[]}');
  await page.evaluate(`w3.workspace.refresh()`);
  const hashBefore = hash(join(k.root, "map", "war3map.w3e.txt"));
  const broken = await page.evaluate(`w3.commands.execute("w3.terrain.placePrefab", "Broken").then(() => null, (e) => String(e))`);
  if (!/Broken.*can't be placed/.test(broken ?? "")) fail(`placing a malformed prefab: ${lit(broken)}`);
  if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("the refused prefab left an edit");

  // Placed from the list: as saved at corner (36, 16), then Shift+R and at corner (36, 36). The centre lands on whole
  // tiles from the pointer: the ground's corner (0, 0) is 256 west and 192 south of it, turned 192 west and 256 south.
  await page.evaluate(`(() => { window.__prefabQuick = w3.window.quickPick; w3.window.quickPick = async (items) => { window.__prefabListed = items.map((i) => i.label); return items.find((i) => i.label === ${lit(NAME)}); }; })()`);
  const placing = await page.evaluate(`w3.commands.execute("w3.terrain.placePrefab").then((n) => n, (e) => "ERROR " + String(e))`);
  await page.evaluate(`(() => { w3.window.quickPick = window.__prefabQuick; delete window.__prefabQuick; })()`);
  const listedNames = await page.evaluate(`window.__prefabListed`);
  if (placing !== NAME || lit(listedNames) !== lit(["Broken", NAME])) return fail(`Place Prefab… answered ${lit(placing)}, listing ${lit(listedNames)}`);
  const A = [36, 16], B = [36, 36];
  const beforeB = await cells(B[0], B[1], H, W);
  await clickAt(wx(A[0]) + 256, wy(A[1]) + 192);
  await k.focusMap();
  await hands.key("R", "KeyR", 82, 8);
  await clickAt(wx(B[0]) + 192, wy(B[1]) + 256);
  await k.focusMap();
  await hands.key("Escape", "Escape", 27);
  await k.save();
  const w3e = join(k.root, "map", "war3map.w3e.txt");
  if (hash(w3e) === hashBefore) return fail("the two placements changed nothing in the saved terrain");
  const placedHash = hash(w3e);
  /** The source's corner (x, y) as turned counterclockwise: (H - 1 - y, x) of a block H wide and W high. */
  const turnedCells = () => { const out = new Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[x * H + (H - 1 - y)] = source[y * W + x]; return out; };
  const judge = async (when) => {
    const a = await cells(A[0], A[1], W, H), b = await cells(B[0], B[1], H, W);
    if (lit(a) !== lit(source)) fail(`${when}: the placement at ${A} has the corners ${lit(a)}, the original ${lit(source)}`);
    if (lit(b) !== lit(turnedCells())) fail(`${when}: the turned placement at ${B} has the corners ${lit(b)}, the original turned ${lit(turnedCells())}`);
    const objA = placed(A[0], A[1], W, H), objB = placed(B[0], B[1], H, W);
    const cA = [wx(A[0]) + 256, wy(A[1]) + 192], cB = [wx(B[0]) + 192, wy(B[1]) + 256];
    if (lit(rel(objA, cA)) !== lit(rel(original, centre))) fail(`${when}: the objects at ${A} are ${lit(rel(objA, cA))}, the original's ${lit(rel(original, centre))}`);
    if (lit(rel(objB, cB)) !== lit(rel(original, centre, (x, y) => [0 - y, x]))) fail(`${when}: the turned objects at ${B} are ${lit(rel(objB, cB))}, the original's turned ${lit(rel(original, centre, (x, y) => [0 - y, x]))}`);
    const facing = (objs) => objs.find((o) => o.id === "hfoo")?.angle;
    const turned = ((facing(original) + Math.PI / 2) % (Math.PI * 2));
    if (Math.abs(facing(objA) - facing(original)) > 1e-4 || Math.abs(facing(objB) - turned) > 1e-4) fail(`${when}: the footmen face ${facing(objA)} and ${facing(objB)}, the original ${facing(original)} (turned ${turned})`);
    // A v13 doodad's number is its trailer's first word (editorId unset); doodads and units number apart.
    const numbers = [...original, ...objA, ...objB].map((o) => `${o.list} ${o.editorId !== 0xffffffff ? o.editorId : o.trailer?.[0]}`);
    if (new Set(numbers).size !== numbers.length) fail(`${when}: creation numbers shared: ${lit(numbers)}`);
  };
  await judge("saved");

  // One undo takes the turned placement back, ground and objects, and leaves the first.
  await k.run("workbench.undo");
  await k.save();
  if (lit(await cells(B[0], B[1], H, W)) !== lit(beforeB) || placed(B[0], B[1], H, W).length) fail("one undo didn't take the turned placement back whole");
  if (lit(await cells(A[0], A[1], W, H)) !== lit(source) || placed(A[0], A[1], W, H).length !== 2) fail("one undo took more than the last placement");
  await k.run("workbench.redo");
  await k.save();
  if (hash(w3e) !== placedHash) fail("redo didn't give the saved terrain of both placements back");

  // Read again by a new editor: the same, and saved again unchanged.
  await page.evaluate(`w3.editors.closeAll()`);
  await page.evaluate(`window.__prefabEd = null`);
  await page.evaluate(`w3.commands.execute("w3.terrain.open")`);
  await until("the terrain editor, opened again", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt" && !!window.__prefabEd`), 20000);
  await settled(page);
  await judge("read again");
  const files = ["war3map.w3e.txt", "war3map.doo.json", "war3mapUnits.doo.json"].map((f) => join(k.root, "map", f));
  const hashes = files.map((f) => hash(f));
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  if (lit(files.map((f) => hash(f))) !== lit(hashes)) fail("the map read again didn't save unchanged");
  await k.verify(fail);
  } finally {
    await page.evaluate(`window.__prefabGroup?.dispose(); window.__prefabGroup = null; window.__prefabEd = null;`).catch(() => {});
    await k?.reset().catch(() => {});
    await restoreWindow(page);
  }
}

/** Three things of verification round 3 that were proved by hand:"Don't care about undo" (the setting and what an AI
 *  client reads of it), Reset Fixed Object Heights on a drag (flags 2 and 6, one undo), and the running day/night cycle
 *  (the hour moves with time, waits while the view is hidden, goes back to the stored hour when switched off). The
 *  cycle's clock is performance.now, which the page gets an offset on: a jump of it instead of twenty seconds' wait. */
async function verify3Steps(page, found) {
  const fail = (what) => found.push(`verify 3 steps: ${what}`);
  let k;
  try {
  k = await heightKit(page, "Verify3");
  const { hands } = k;
  // ---- mcp.ignoreUndoSteps: begin_edit's description and project_info follow it, and it goes back -----------------------
  const rpc = async (method, params) => JSON.parse(await page.evaluate(`w3.mcp.handle(${lit(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }))})`));
  const beginEdit = async () => (await rpc("tools/list", {})).result?.tools?.find((t) => t.name === "begin_edit")?.description ?? "";
  const info = async () => JSON.parse(JSON.parse(await page.evaluate(`w3.mcp.handle(${lit(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "project_info", arguments: {} } }))})`)).result?.content?.[0]?.text ?? "{}");
  const plain = await beginEdit();
  if (!plain || /doesn't need undo/.test(plain) || (await info()).undo) fail(`undo steps are ignored by default: ${plain.slice(-80)}`);
  try {
    await page.evaluate(`w3.settings.set("mcp.ignoreUndoSteps", true)`);
    const noted = await beginEdit();
    if (!/doesn't need undo steps/.test(noted) || noted === plain) fail(`begin_edit's description doesn't say the user doesn't need undo steps: ${noted.slice(-120)}`);
    if (!/undo steps/.test((await info()).undo ?? "")) fail("project_info has no undo hint with Don't care about undo on");
  } finally {
    await page.evaluate(`w3.settings.set("mcp.ignoreUndoSteps", undefined)`);
  }
  if ((await beginEdit()) !== plain || (await info()).undo) fail("begin_edit's description or project_info kept the undo note after the setting went back");

  // ---- Reset Fixed Object Heights on a drag ---------------------------------------------------------------------------
  await k.tool("place_objects", { objects: [{ id: "LTlt", x: 0, y: 0 }], ignoreRoom: true });
  await k.save();
  await k.tab("Select");
  await k.look(0, 0, { id: "LTlt", x: 0, y: 0 });
  await k.focusMap();
  const ground = k.doodads()[0].position[2];
  const fixUp = async () => {
    await k.focusMap();
    for (let i = 0; i < 4; i++) await hands.key("PageUp", "PageUp", 33, 2);
    await k.save();
  };
  const tree = () => k.doodads()[0];
  // The editor's handle, through a tool group of the smoke's own (made for the open editor at once).
  await page.evaluate(`(async () => { const s = await w3.services.get("w3.terrain"); window.__dragGroup = s.registerToolGroup({ id: "smoke-drag", title: "SmokeDrag", order: 997, create: (ed) => { window.__dragEd = ed; return { toolbar: document.createElement("div") }; } }); })()`);
  if (!(await page.evaluate(`!!window.__dragEd`))) return fail("no handle of the terrain editor (control)");
  const dragTree = async () => {
    // The view on the tree first, then a drag a few steps long from the tree's projected point (as mineStartGrid does), so it
    // holds in a small view too: the tree's middle is about 100 over its own height.
    const [x, y] = tree().position;
    await k.look(x, y, { id: "LTlt", x, y });
    const p = await page.evaluate(`(() => { return window.__dragEd.project([${x}, ${y}, ${tree().position[2]} + 100]); })()`);
    if (!p) return fail("the tree isn't in the view (control)");
    await hands.drag({ x: p[0], y: p[1] }, { x: p[0] + 20, y: p[1] });
    await k.save();
  };
  await fixUp();
  if (tree().position[2] !== ground + 64 || !(tree().flags & k.FIXED)) return fail(`the tree with a height of its own (control): ${lit([tree().position, tree().flags])}`);
  if ((await k.setting("terrain.resetFixedHeights")) === false) fail("Reset Fixed Object Heights isn't on by default");
  const x0 = tree().position[0];
  await dragTree();
  if (tree().position[0] === x0) {
    // The view's size goes with it: a small one (a panel left open below it) draws the tree too small for the grab.
    const c = await hands.where(".model-stage canvas");
    fail(`the drag didn't move the tree (control; the view is ${Math.round(c.width)}×${Math.round(c.height)})`);
  }
  else if (tree().position[2] !== ground || (tree().flags & k.FIXED)) fail(`a drag with Reset Fixed Object Heights on left the tree at ${lit([tree().position[2], tree().flags])}; it should be on the ground without a height of its own`);
  await fixUp();
  await page.evaluate(`w3.settings.set("terrain.resetFixedHeights", false)`);
  const beforeDrag = JSON.stringify(tree());
  await dragTree();
  if (JSON.stringify(tree()) === beforeDrag) fail("the drag with Reset Fixed Object Heights off didn't move the tree (control)");
  else if (tree().position[2] !== ground + 64 || !(tree().flags & k.FIXED)) fail(`a drag with Reset Fixed Object Heights off changed the height: ${lit([tree().position[2], tree().flags])}`);
  await k.run("workbench.undo");
  await k.save();
  if (JSON.stringify(tree()) !== beforeDrag) fail(`one undo of the drag didn't give the tree back: ${lit(tree())} vs ${beforeDrag}`);
  await k.reset();
  await page.evaluate(`window.__dragGroup?.dispose(); window.__dragGroup = window.__dragEd = null;`).catch(() => {});

  // ---- The running day/night cycle ----------------------------------------------------------------------------------------
  const hourBox = `[...document.querySelectorAll("select")].find((s) => s.options.length === 24 && s.options[0].textContent === "0:00")`;
  const shown = () => page.evaluate(`(() => { const s = ${hourBox}; return s ? { hour: Number(s.value), disabled: s.disabled } : null; })()`);
  const jump = (ms) => page.evaluate(`(window.__smokeClock = (window.__smokeClock ?? 0) + ${ms})`);
  await page.evaluate(`(() => {
    if (window.__smokeNow) return;
    window.__smokeNow = performance.now.bind(performance);
    performance.now = () => window.__smokeNow() + (window.__smokeClock ?? 0);
  })()`);
  try {
    await k.tab("Select");
    await page.evaluate(`w3.settings.set("terrain.lighting.enabled", true); w3.settings.set("terrain.lighting.hour", 6)`);
    await soon(async () => (await shown())?.hour === 6, 5000);
    await page.evaluate(`w3.settings.set("terrain.lighting.dayNightCycle", true)`);
    await soon(async () => (await shown())?.disabled === true, 5000);
    if ((await shown())?.disabled !== true) fail("the hour select isn't disabled while the cycle runs");
    // A tick at the new clock first, so the step is measured from it.
    await sleepTicks(page);
    await jump(21000);
    if (!(await soon(async () => (await shown())?.hour === 7, 10000))) fail(`21 s into the cycle the hour is ${lit(await shown())}, not 7`);
    // Another tab in front hides the view: time that passes meanwhile doesn't count.
    await page.evaluate(`w3.editors.open("map/war3map.w3i.json")`);
    await until("the Map Info tab in front", async () => (await page.evaluate(`w3.editors.activePath()`)) === "map/war3map.w3i.json", 20000);
    await sleepTicks(page);
    await jump(60000);
    await sleepTicks(page);
    await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
    await until("the terrain tab in front", async () => (await page.evaluate(`w3.editors.activePath()`)) === "map/war3map.w3e.txt", 20000);
    await sleepTicks(page);
    const back = (await shown())?.hour;
    if (back !== 7) fail(`after 60 s with another tab in front the hour is ${back}, not the 7 it paused at`);
    // Off: the stored hour comes back, the select takes input again.
    await page.evaluate(`w3.settings.set("terrain.lighting.dayNightCycle", false)`);
    if (!(await soon(async () => { const s = await shown(); return s?.hour === 6 && s.disabled === false; }, 5000))) fail(`with the cycle off the select is ${lit(await shown())}, not hour 6 enabled`);
  } finally {
    await page.evaluate(`(() => { if (window.__smokeNow) { performance.now = window.__smokeNow; window.__smokeNow = null; window.__smokeClock = 0; } })()`);
    for (const key of ["terrain.lighting.dayNightCycle", "terrain.lighting.hour", "terrain.lighting.enabled"]) await page.evaluate(`w3.settings.set(${lit(key)}, undefined)`);
  }
  await k.save();
  await k.verify(fail);
  } finally {
    await k?.reset().catch(() => {});
    await restoreWindow(page);
  }
}

/** The cycle steps twice a second: two ticks' time, in which the view has seen the clock it has now. */
const sleepTicks = (page) => sleep(1100);

/** Set Uniform Doodad Heights and Reset Fixed Object Heights, by command on a selection made with Ctrl+A: the height is
 *  asked for (a word that isn't a number changes nothing), the doodads take it and hold it, a unit in the selection is
 *  left alone, and each is one undo step. A reset with nothing fixed makes no change at all. Then the World Editor's
 *  key Y (the mean height, no dialog), a start location's nudge (64), and a unit stored 500 over the ground saved on it
 *  (setting Units on the Ground on Save; off, it stays). */
async function heightsUniform(page, found) {
  let k;
  try {
  const fail = (what) => found.push(`height tools (uniform): ${what}`);
  k = await heightKit(page, "Uniform");
  await k.tool("place_objects", { objects: [{ id: "LTlt", x: 0, y: 0 }, { id: "LTlt", x: 256, y: 0 }, { id: "LTlt", x: 0, y: 512 }], ignoreRoom: true });
  await k.tool("place_objects", { objects: [{ id: "hfoo", x: 512, y: 0, player: 1 }], ignoreRoom: true });
  await k.save();
  const start = k.doodads(), footman = k.units().find((u) => u.id === "hfoo");
  if (start.length !== 3 || !footman) return fail(`the map has ${start.length} doodads and ${footman ? "a" : "no"} footman`);
  const ground = start[0].position[2];
  if (start.some((d) => d.flags & k.FIXED)) fail("a doodad is placed with a fixed height");
  await k.tab("Select");
  // One doodad 64 higher (four PageUp), so the selection's mean isn't any one doodad's height.
  await k.look(256, 0, { id: "LTlt", x: 256, y: 0 });
  await k.focusMap();
  for (let i = 0; i < 4; i++) await k.hands.key("PageUp", "PageUp", 33, 2);
  await k.save();
  if (k.doodads().find((d) => d.position[0] === 256)?.position[2] !== ground + 64) return fail(`the raised doodad (control): ${lit(k.doodads().map((d) => d.position))}`);
  const hash0 = k.docHash();
  await k.focusMap();
  await k.hands.key("a", "KeyA", 65, 2);
  await settled(page);

  await page.evaluate(`(() => { window.__typed = "abc"; w3.window.inputBox = async () => window.__typed; })()`);
  await k.run("w3.terrain.setUniformDoodadHeights");
  await k.save();
  if (k.docHash() !== hash0) fail("a height that isn't a number changed the doodads");
  // The start value taken as it is: every doodad at the selection's mean height, as the World Editor sets them.
  await page.evaluate(`w3.window.inputBox = async (o) => o.value`);
  await k.run("w3.terrain.setUniformDoodadHeights");
  await k.save();
  const mean = ground + 64 / 3;
  if (k.doodads().some((d) => Math.abs(d.position[2] - mean) > 0.01 || !(d.flags & k.FIXED))) fail(`the start height isn't the mean ${mean}: ${k.doodads().map((d) => `${d.position[2]}/${d.flags}`).join(" ")}`);
  await k.run("workbench.undo");
  await k.save();
  if (k.docHash() !== hash0) fail("one undo didn't take the mean height back");
  await page.evaluate(`(() => { window.__typed = "150"; w3.window.inputBox = async () => window.__typed; })()`);
  const err = await k.run("w3.terrain.setUniformDoodadHeights");
  if (err) fail(`Set Uniform Doodad Heights: ${err}`);
  await k.save();
  const uniform = k.doodads();
  if (uniform.some((d) => d.position[2] !== 150 || !(d.flags & k.FIXED))) fail(`uniform heights: ${uniform.map((d) => `${d.position[2]}/${d.flags}`).join(" ")}`);
  if (k.units().find((u) => u.id === "hfoo").position[2] !== footman.position[2]) fail("Set Uniform Doodad Heights moved a unit");
  await k.run("workbench.undo");
  await k.save();
  if (k.docHash() !== hash0) fail("one undo didn't take Set Uniform Doodad Heights back");
  await k.run("workbench.redo");
  await k.save();
  if (k.doodads().some((d) => d.position[2] !== 150)) fail("redo didn't set the uniform heights again");

  const none = await k.run("w3.terrain.resetFixedObjectHeights");
  if (none) fail(`Reset Fixed Object Heights: ${none}`);
  await k.save();
  if (k.doodads().some((d, i) => d.position[2] !== ground || (d.flags & k.FIXED) || d.position[0] !== start[i].position[0])) fail(`reset heights: ${k.doodads().map((d) => `${d.position[2]}/${d.flags}`).join(" ")}`);
  await k.run("w3.terrain.resetFixedObjectHeights");
  if (await page.evaluate(`w3.editors.isDirty("map/war3map.doo.json") || w3.editors.unsavedPaths().length > 0`)) fail("a reset with nothing fixed made a change");
  await k.run("workbench.undo");
  await k.save();
  if (k.doodads().some((d) => d.position[2] !== 150 || !(d.flags & k.FIXED))) fail("one undo didn't take Reset Fixed Object Heights back");
  await k.run("workbench.redo");
  await k.save();

  // Moving a doodad with a height of its own, with Reset Fixed Object Heights on (the World Editor's default: the doodad
  // lands on the ground and loses the flag) and off (Ctrl+Shift+H: it keeps both), as we-drive showed on 2026-11-12.
  if ((await k.setting("terrain.resetFixedHeights")) === false) fail("Reset Fixed Object Heights isn't on by default");
  if ((await k.box("Reset fixed heights")) !== true) fail("the Reset fixed heights box isn't on by default");
  await k.run("w3.terrain.setUniformDoodadHeights");
  await k.save();
  const held = k.doodads();
  if (held.some((d) => d.position[2] !== 150 || !(d.flags & k.FIXED))) return fail(`the fixed doodads to move (control): ${held.map((d) => `${d.position[2]}/${d.flags}`).join(" ")}`);
  const nudge = async () => { await k.focusMap(); await k.hands.key("6", "Numpad6", 102); await k.save(); };
  await nudge();
  const landed = k.doodads();
  if (landed.some((d, i) => d.position[0] === held[i].position[0] || d.position[2] !== ground || (d.flags & k.FIXED))) fail(`nudged with Reset Fixed Object Heights on: ${landed.map((d) => `${d.position[0]},${d.position[2]}/${d.flags}`).join(" ")}`);
  await k.run("workbench.undo");
  await k.save();
  if (k.doodads().some((d, i) => d.position[0] !== held[i].position[0] || d.position[2] !== 150 || !(d.flags & k.FIXED))) fail("one undo didn't put the nudged doodads back with their heights and flags");
  await k.focusMap();
  await k.hands.key("H", "KeyH", 72, 10);
  await settled(page);
  if ((await k.setting("terrain.resetFixedHeights")) !== false || (await k.box("Reset fixed heights")) !== false) fail(`Ctrl+Shift+H didn't switch Reset Fixed Object Heights off, or the box didn't follow: setting ${await k.setting("terrain.resetFixedHeights")}, box ${await k.box("Reset fixed heights")}`);
  await nudge();
  const kept = k.doodads();
  if (kept.some((d, i) => d.position[0] === held[i].position[0] || d.position[2] !== 150 || !(d.flags & k.FIXED))) fail(`nudged with Reset Fixed Object Heights off: ${kept.map((d) => `${d.position[0]},${d.position[2]}/${d.flags}`).join(" ")}`);
  await k.run("w3.terrain.toggleResetFixedHeights");
  if ((await k.setting("terrain.resetFixedHeights")) === false || (await k.box("Reset fixed heights")) !== true) fail("the toggle command didn't switch Reset Fixed Object Heights on again");
  await k.save();

  // Y, the World Editor's key for Set Uniform Doodad Heights: the selection's mean height, nothing asked (verification
  // round 3, 2026-11-13: doodads at 150 and 400 went to 275, flags 6).
  const one = k.doodads()[0].position;
  await k.look(one[0], one[1], { id: "LTlt", x: one[0], y: one[1] });
  await k.focusMap();
  for (let i = 0; i < 4; i++) await k.hands.key("PageUp", "PageUp", 33, 2);
  await k.save();
  const beforeY = k.doodads().map((d) => d.position[2]), hashY = k.docHash();
  const meanY = beforeY.reduce((a, b) => a + b, 0) / beforeY.length;
  if (new Set(beforeY).size < 2) fail(`the doodads for Y don't differ in height (control): ${beforeY.join(" ")}`);
  await page.evaluate(`(() => { window.__asked = 0; w3.window.inputBox = async () => { window.__asked++; return undefined; }; })()`);
  await k.focusMap();
  await k.hands.key("a", "KeyA", 65, 2);
  await settled(page);
  await k.focusMap();
  await k.hands.key("y", "KeyY", 89);
  await k.save();
  if (await page.evaluate(`window.__asked`)) fail("Y asked for a height");
  if (k.doodads().some((d) => Math.abs(d.position[2] - meanY) > 0.01 || !(d.flags & k.FIXED))) fail(`Y didn't put the doodads at their mean ${meanY}: ${k.doodads().map((d) => `${d.position[2]}/${d.flags}`).join(" ")}`);
  await k.run("workbench.undo");
  await k.save();
  if (k.docHash() !== hashY) fail("one undo didn't take Y back");

  // A start location nudges a whole 64, as the World Editor's (verification round 3: three presses moved it 192).
  await k.hands.key("Escape", "Escape", 27);
  const sloc = k.units().find((u) => u.id === "sloc");
  if (!sloc) fail("the new map has no start location");
  else {
    await k.look(sloc.position[0], sloc.position[1], { id: "sloc", x: sloc.position[0], y: sloc.position[1] });
    await k.focusMap();
    await k.hands.key("6", "Numpad6", 102);
    await k.save();
    const nudged = k.units().find((u) => u.id === "sloc").position;
    if (nudged[0] !== sloc.position[0] + 64 || nudged[1] !== sloc.position[1]) fail(`one nudge moved the start location from ${sloc.position.slice(0, 2)} to ${nudged.slice(0, 2)}, not 64 east`);
    await k.run("workbench.undo");
    await k.save();
  }

  // Units on the Ground on Save: the World Editor's save writes every unit at the ground, whatever height the file had
  // (verification round 3: a footman stored at 500 over flat ground came out at 0). Off, the stored height stays.
  const unitsGround = async (on) => {
    await page.evaluate(`w3.settings.set("terrain.units.groundOnSave", ${on ? "undefined" : "false"})`);
    const data = k.read("war3mapUnits.doo.json"), foot = data.units.find((u) => u.id === "hfoo");
    const ground = footman.position[2];
    foot.position[2] = ground + 500;
    await page.evaluate(`w3.workspace.writeText("map/war3mapUnits.doo.json", ${lit(JSON.stringify(data, null, 2))})`);
    const reloaded = `(async () => (await w3.services.get("w3.terrain")).placedObjects()?.units?.some((u) => u.id === "hfoo" && u.position[2] === ${ground + 500}) ?? false)()`;
    await until("the footman stored at 500 read in", () => page.evaluate(reloaded), 20000);
    await settled(page);
    // An edit, so the save runs: one doodad up.
    const d = k.doodads()[0].position;
    await k.look(d[0], d[1], { id: "LTlt", x: d[0], y: d[1] });
    await k.focusMap();
    await k.hands.key("PageUp", "PageUp", 33, 2);
    await k.save();
    return k.units().find((u) => u.id === "hfoo").position[2] - ground;
  };
  const offBy = await unitsGround(false);
  if (offBy !== 500) fail(`with Units on the Ground on Save off, the footman stored 500 over the ground was saved ${offBy} over it (control)`);
  const onBy = await unitsGround(true);
  if (Math.abs(onBy) > 0.01) fail(`with Units on the Ground on Save on (the default), the footman stored 500 over the ground was saved ${onBy} over it`);
  await k.verify(fail);
  } finally {
    await k?.reset().catch(() => {});
    await restoreWindow(page);
  }
}

/** The map-shaping tools an AI builds camps and forests with (MCP): make_pocket plants a horseshoe of trees round a
 *  clearing, open toward its mouth, and its twin with mirror; fill_rows answers with what it skipped grouped by reason;
 *  scatter_objects refuses types that block pathing with nonBlocking and keeps to the ground asked for. */
async function mapShapeTools(page, found) {
  const fail = (what) => found.push(`map shape tools: ${what}`);
  try {
    const k = await heightKit(page, "MapShape");
    const json = (r) => (typeof r === "string" ? JSON.parse(r) : r);
    const refused = (name, args) => k.tool(name, args).then(() => null, (e) => e.message);
    const trees = () => k.doodads().filter((d) => d.id === "LTlt");
    // A pocket at 1024, 1024 with its mouth to the south, and its twin round the map's middle.
    const made = json(await k.tool("make_pocket", { id: "LTlt", x: 1024, y: 1024, direction: 270, mirror: true }));
    await k.save();
    const near = (cx, cy) => trees().filter((d) => Math.hypot(d.position[0] - cx, d.position[1] - cy) < 900);
    const pocket = near(1024, 1024), twin = near(-1024, -1024);
    if (!(made.placed >= 30) || made.mouth?.direction !== 270 || made.mouth?.opening !== 384 || made.rings !== 2) fail(`make_pocket answered ${lit({ placed: made.placed, mouth: made.mouth, rings: made.rings })}`);
    if (pocket.length < 15 || pocket.length !== twin.length) fail(`the pocket has ${pocket.length} trees, its twin ${twin.length}`);
    if (pocket.some((d) => Math.hypot(d.position[0] - 1024, d.position[1] - 1024) < 448 - 64)) fail("trees stand in the pocket's clearing");
    if (pocket.some((d) => d.position[1] < 1024 && Math.abs(d.position[0] - 1024) < 128)) fail("trees stand in the pocket's mouth (south)");
    if (!pocket.some((d) => d.position[1] > 1024 + 448 && Math.abs(d.position[0] - 1024) < 128)) fail("the pocket's back (north) is open");
    if (twin.some((d) => d.position[1] > -1024 && Math.abs(d.position[0] + 1024) < 128)) fail("trees stand in the twin's mouth (north)");
    if (typeof made.skipped !== "number" || !Array.isArray(made.skippedByReason)) fail(`make_pocket's skips aren't counted and grouped: ${lit({ skipped: made.skipped, by: made.skippedByReason })}`);
    const noTree = await refused("make_pocket", { id: "ZPfw", x: 0, y: 2500 });
    if (!noTree || !/has no pathing footprint, so it walls nothing in/.test(noTree)) fail(`a pocket of flowers wasn't refused: ${lit(noTree)}`);
    // Rows over the pocket: the trees in the way are one line with a count, not a line each.
    const rows = json(await k.tool("fill_rows", { id: "LTlt", left: 256, bottom: 1400, right: 1792, top: 1800, spacingX: 128, spacingY: 128 }));
    const group = rows.skippedByReason?.[0];
    if (typeof rows.skipped !== "number" || !(rows.skipped > 3) || !group || !(group.count > 3) || typeof group.reason !== "string" || !(group.at?.length >= 1 && group.at.length <= 3)) fail(`fill_rows over standing trees answered ${lit({ placed: rows.placed, skipped: rows.skipped, by: rows.skippedByReason })}`);
    if (rows.skippedByReason.reduce((n, g) => n + g.count, 0) !== rows.skipped) fail("fill_rows' groups don't add up to what it skipped");
    // Decoration only: a tree is refused by name, flowers are taken; water is asked for where there is none.
    const walled = await refused("scatter_objects", { ids: ["ZPfw", "LTlt"], nonBlocking: true, left: -2000, bottom: 1500, right: -1000, top: 2500 });
    if (!walled || !/Nothing was scattered: LTlt blocks pathing/.test(walled)) fail(`nonBlocking with a tree among the ids: ${lit(walled)}`);
    const bed = json(await k.tool("scatter_objects", { ids: ["ZPfw"], nonBlocking: true, ground: "land", left: -2000, bottom: 1500, right: -1000, top: 2500, limit: 12, seed: 3 }));
    if (!(bed.placed > 0) || bed.spotsOnOtherGround !== 0) fail(`flowers on land answered ${lit(bed)}`);
    const dry = await refused("scatter_objects", { ids: ["ZPfw"], ground: "water", left: -2000, bottom: 1500, right: -1000, top: 2500, limit: 12 });
    if (!dry || !/no free water there/.test(dry)) fail(`water plants on dry land: ${lit(dry)}`);
    // A band along a line, and a polygon: flowers only inside them.
    const flowersNow = () => k.doodads().filter((d) => d.id === "ZPfw");
    const had = (await k.save(), flowersNow().length);
    const band = json(await k.tool("scatter_objects", { ids: ["ZPfw"], points: [[-2000, -1500], [-1000, -1500], [-1000, -2500]], width: 200, density: 1, seed: 4 }));
    await k.save();
    const along = flowersNow().slice(had);
    const off = along.filter((d) => { const [x, y] = d.position; return !((Math.abs(y + 1500) <= 132 && x >= -2132 && x <= -868) || (Math.abs(x + 1000) <= 132 && y <= -1368 && y >= -2632)); });
    if (!(band.placed > 5) || along.length !== band.placed || off.length) fail(`scatter_objects along a line placed ${band.placed}, ${off.length} of them off the band (${lit(off.slice(0, 3).map((d) => d.position))})`);
    const tri = json(await k.tool("scatter_objects", { ids: ["ZPfw"], points: [[1500, 1500], [2500, 1500], [1500, 2500]], density: 1, seed: 4 }));
    await k.save();
    const inTri = flowersNow().slice(had + along.length);
    if (!(tri.placed > 5) || inTri.some((d) => d.position[0] + d.position[1] > 4000 + 64 || d.position[0] < 1500 - 32 || d.position[1] < 1500 - 32)) fail(`scatter_objects in a triangle placed ${tri.placed}, some outside it`);
    const twoPoints = await refused("scatter_objects", { ids: ["ZPfw"], points: [[0, 0], [100, 100]] });
    if (!twoPoints || !/at least three, or a width/.test(twoPoints)) fail(`a polygon of two points: ${lit(twoPoints)}`);
    const odd = await refused("scatter_objects", { ids: ["ZPfw"], ground: "swamp", left: -2000, bottom: 1500, right: -1000, top: 2500 });
    if (!odd || !/ground must be land, shore or water/.test(odd)) fail(`ground swamp: ${lit(odd)}`);
    // The tileset's creeps with their levels, weakest first: what camps are put together from.
    const creeps = json(await k.tool("list_objects", { kind: "units", scope: "game", creeps: true, tileset: "map", limit: 400 }));
    const levels = (creeps.items ?? creeps.objects ?? creeps.list ?? creeps).map?.((o) => o.creepLevel) ?? [];
    if (levels.length < 10 || levels.some((n) => !(n > 0)) || levels.some((n, i) => i && n < levels[i - 1])) fail(`list_objects with creeps gave ${levels.length} with levels ${lit(levels.slice(0, 12))} (${lit(Object.keys(creeps))})`);
    // find_spots: with starts and nothing else on a flat map, the pockets just built are what it finds, not open ground.
    await k.tool("place_objects", { kind: "units", objects: [{ id: "sloc", x: -3000, y: 3000, player: 1 }, { id: "sloc", x: 3000, y: -3000, player: 2 }], ignoreRoom: true });
    const spots = json(await k.tool("find_spots", { kind: "camp", count: 6 }));
    if (!Array.isArray(spots.spots) || spots.spots.some((x) => x.sheltered < 0.41) || (spots.openPlaces ?? []).some((x) => x.exposed !== true) || (spots.spots.length < 6 && typeof spots.note !== "string")) fail(`find_spots answered ${lit({ spots: spots.spots?.map((x) => x.sheltered), open: spots.openPlaces?.length, note: spots.note })}`);
    await k.save();

    // A terrain tool with mirror: the plateau and its twin in one edit, one undo.
    const levelsAt = async (left, bottom) => json(await k.tool("terrain_info", { left, bottom, right: left + 384, top: bottom + 384 })).cliffLevels;
    await k.tool("set_cliff_level", { level: 4, left: 2432, bottom: 512, right: 2816, top: 896, shape: "box", mirror: true });
    const raised = [await levelsAt(2432, 512), await levelsAt(-2816, -896)];
    if (lit(raised) !== lit([[4], [4]])) fail(`set_cliff_level with mirror left the levels ${lit(raised)} at the place and its twin, not 4 at both`);
    await k.tool("undo_last_edit");
    const lowered = [await levelsAt(2432, 512), await levelsAt(-2816, -896)];
    if (lowered.some((l) => l.includes(4))) fail(`one undo after a mirrored set_cliff_level left ${lit(lowered)}`);
    // set_ramp on a 45-degree cliff: a staircase of one-level steps (high where column + row >= 7), then a click at its
    // low step 3,3 builds the Ramp tool's 3x3 block round it (9 of the 81 corners, 11%) in one edit; one undo takes it.
    const stairX = 1280, stairY = 1792, stairArea = { left: stairX - 20, bottom: stairY - 20, right: stairX + 8 * 128 + 20, top: stairY + 8 * 128 + 20 };
    const rampShare = async () => json(await k.tool("terrain_info", stairArea)).percent.ramps;
    for (let i = 0; i <= 8; i++) await k.tool("set_cliff_level", { level: 3, left: stairX + i * 128 - 10, right: stairX + i * 128 + 10, bottom: stairY + Math.max(0, 7 - i) * 128 - 10, top: stairY + 9 * 128, shape: "box" });
    if (await rampShare() !== 0) fail(`the staircase has ramps before any is built: ${await rampShare()}%`);
    const away = await refused("set_ramp", { at: [stairX + 40, stairY + 40], width: 2 });
    if (away === null) fail("set_ramp on the staircase's low ground, away from its cliff, built something");
    await k.tool("set_ramp", { at: [stairX + 3 * 128 + 25, stairY + 3 * 128 + 25] });
    const diag = await rampShare();
    if (diag < 8 || diag > 14) fail(`set_ramp at a diagonal cliff's low step made ${diag}% ramp corners, not the 3x3 block (11%)`);
    await k.tool("undo_last_edit");
    if (await rampShare() !== 0) fail(`one undo after set_ramp on a diagonal cliff left ${await rampShare()}% ramp corners`);
    for (let i = 0; i <= 8; i++) await k.tool("undo_last_edit");
    // fill_forest: with nothing reserved it refuses; with the two bases reserved, forest takes the rest and a way
    // stays free between them, the same on both halves.
    const nothing = await refused("fill_forest", { ids: ["LTlt"] });
    if (!nothing || !/Nothing is reserved/.test(nothing)) fail(`fill_forest with nothing reserved: ${lit(nothing)}`);
    await k.tool("reserve_area", { name: "west base", left: -3500, bottom: 2500, right: -2500, top: 3500 });
    await k.tool("reserve_area", { name: "east base", left: 2500, bottom: -3500, right: 3500, top: -2500 });
    const before = trees().length;
    const trial = json(await k.tool("fill_forest", { ids: ["LTlt"], mirror: true, dryRun: true }));
    if (!(trial.wouldPlant > 300) || trial.ways?.length !== 1 || trial.ways[0].from !== "west base" || trial.ways[0].to !== "east base" || trees().length !== before) fail(`fill_forest's trial run answered ${lit(trial)}`);
    const flowers = await refused("fill_forest", { ids: ["ZPfw"] });
    if (!flowers || !/has no pathing footprint/.test(flowers)) fail(`a forest of flowers wasn't refused: ${lit(flowers)}`);
    const forest = json(await k.tool("fill_forest", { ids: ["LTlt"], mirror: true }, { timeout: 300000 }));
    await k.save();
    const grown = trees();
    if (forest.planted !== trial.wouldPlant || grown.length !== before + forest.planted) fail(`fill_forest planted ${forest.planted} (the trial run said ${trial.wouldPlant}); the map has ${grown.length - before} more trees`);
    if (grown.some((d) => Math.abs(d.position[0] + 3000) < 436 && Math.abs(d.position[1] - 3000) < 436)) fail("trees stand in the reserved west base");
    const walk = json(await k.tool("check_path", { from: [-3000, 3000], to: [3000, -3000] }));
    if (!walk.walkable || !(walk.narrowest?.width >= 384)) fail(`after the forest the way between the bases is ${lit({ walkable: walk.walkable, narrowest: walk.narrowest, problem: walk.problem })}`);
    const key = (d) => `${Math.round(d.position[0])},${Math.round(d.position[1])}`, planted = new Set(grown.map(key));
    // A tree whose twin would stand past the playable map (its border is wider in the north) has none, by design.
    const north = Math.max(...grown.map((d) => d.position[1])), east = Math.max(...grown.map((d) => d.position[0]));
    const lone = grown.filter((d) => -d.position[1] <= north && -d.position[0] <= east && !planted.has(`${Math.round(-d.position[0])},${Math.round(-d.position[1])}`)).length;
    if (lone > grown.length * 0.02) fail(`${lone} of ${grown.length} trees have no twin after a mirrored fill`);
    // The melee check now finds a map that isn't open field.
    const report = json(await k.tool("check_melee", {}, { timeout: 300000 }));
    if (!(report.measures?.openGround < 30) || report.findings.some((x) => x.rule === "open ground" && /mostly open field/.test(x.message))) fail(`after the forest check_melee measures ${report.measures?.openGround}% open ground`);
    // The map as numbers (three starts here: no comparison, which is for two-player maps).
    if (!(report.features?.openGround >= 0) || !(report.features?.walkable > 0) || typeof report.features?.treesPlayable !== "number") fail(`check_melee's features: ${lit(report.features)}`);
    if (typeof report.measures?.treesPlayable !== "number" || !Array.isArray(report.measures?.campRings)) fail(`check_melee's measures lack the playable trees or the camps' rings: ${lit(Object.keys(report.measures ?? {}))}`);

    // melee_motif: what camp pockets, naturals and shop clearings measure, as spans; numbers only.
    const motifs = json(await k.tool("melee_motif"));
    for (const kind of ["camp pocket", "natural", "shop clearing"]) {
      const m = motifs[kind], spans = ["ringClosed", "waysIn", "widestGap", "roomAtMiddle"];
      if (!(m?.places >= 20) || spans.some((key) => !(m[key]?.low <= m[key]?.usual && m[key]?.usual <= m[key]?.high))) fail(`melee_motif's ${kind}: ${lit(m)}`);
    }
    const pocketOnly = json(await k.tool("melee_motif", { kind: "camp pocket" }));
    if (!pocketOnly["camp pocket"] || pocketOnly.natural || typeof pocketOnly.measures?.widestGap !== "string") fail(`melee_motif of one kind answered ${lit(Object.keys(pocketOnly))}`);
    const noKind = await refused("melee_motif", { kind: "castle" });
    if (!noKind || !/kind must be one of: camp pocket, natural, shop clearing/.test(noKind)) fail(`melee_motif of a castle: ${lit(noKind)}`);

    // map_layout: a picture and what it shows.
    const layout = JSON.parse(await page.evaluate(`w3.mcp.handle(${lit(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "map_layout", arguments: { maxSize: 512 } } }))})`, { timeout: 300000 }));
    const [image, words] = layout.result?.content ?? [];
    const png = image?.type === "image" && image.mimeType === "image/png" ? Buffer.from(image.data, "base64") : null;
    if (!png || png.toString("latin1", 1, 4) !== "PNG" || png.readUInt32BE(16) < 256 || png.readUInt32BE(16) > 512) fail(`map_layout's picture: ${lit({ type: image?.type, bytes: png?.length, width: png?.readUInt32BE(16), error: layout.error?.message ?? layout.result?.content?.[0]?.text })}`);
    if (png) writeFileSync(join(work, "map-layout.png"), png); // to look at after a run
    if (!/The whole map as a plan, north up/.test(words?.text ?? "") || !/\d+ starts, /.test(words.text) || !/dark green: trees/.test(words.text)) fail(`map_layout's words: ${lit(words?.text)}`);
  } catch (e) { fail(e.message); } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** The reading tools an AI copies a region's style with (MCP): describe_style names the terraces, the rock painted on the
 *  slopes, a chain of alternating doodads with its spacing and a clumped accent tree in one short answer; map_info names
 *  where the mirror tools turn the map and warns when the playable area's middle is elsewhere; list_objects with compact
 *  keeps a creep's level; find_pockets says which narrow pockets it leaves out (the gaps between trees); new_map's
 *  `centred` makes the playable area's middle the map's middle. */
async function mcpDescribeStyle(page, found) {
  const fail = (what) => found.push(`describe_style: ${what}`);
  try {
    const k = await heightKit(page, "DescribeStyle");
    const json = (r) => (typeof r === "string" ? JSON.parse(r) : r);
    // Two terraces (256 and 512) with hard steps, rock painted on the steps only.
    await k.tool("sculpt_terrain", { mode: "flatten", amount: 256, hardEdge: true, shape: "box", left: -1400, bottom: -1400, right: 1400, top: 1400 });
    await k.tool("sculpt_terrain", { mode: "flatten", amount: 512, hardEdge: true, shape: "box", left: -600, bottom: -600, right: 600, top: 600 });
    const paint = (tile, r) => k.tool("paint_terrain", { tile, shape: "box", edge: 0, left: -r, bottom: -r, right: r, top: r });
    await paint("Lrok", 1500); await paint("Ldrt", 1200); await paint("Lrok", 700); await paint("Ldrt", 450);
    // A chain of one type alternating with two others, 130 apart; random trees with a clumped minority type.
    const chain = Array.from({ length: 12 }, (_, i) => ({ id: i % 2 ? (i % 4 === 1 ? "LPwb" : "ZPfw") : "LTbr", x: -1200 + i * 130, y: -1460 }));
    await k.tool("place_objects", { kind: "doodads", objects: chain, ignoreRoom: true });
    const trees = json(await k.tool("list_objects", { kind: "destructables", scope: "game", trees: true, compact: true, limit: 60 })).items?.map((l) => l.split(" ")[0]) ?? [];
    // Summer has one tree type of its own (LTlt): the accent is another tileset's, which a map may place all the same.
    const main = "LTlt", accent = trees.find((id) => id !== main);
    if (!trees.includes(main) || !accent) fail(`no two trees from list_objects: ${lit(trees.slice(0, 8))}`);
    await k.tool("scatter_objects", { ids: [main], left: -1450, bottom: -1000, right: 1450, top: 1450, density: 0.2, seed: 5 });
    const clumps = [[-1000, 1000], [-1000, 300], [-300, 1100]].flatMap(([x, y]) => Array.from({ length: 6 }, (_, i) => ({ id: accent, x: x + (i % 3) * 70, y: y + Math.floor(i / 3) * 70 })));
    await k.tool("place_objects", { kind: "doodads", objects: clumps, ignoreRoom: true });
    await k.save();

    const raw = await k.tool("describe_style", { left: -1536, bottom: -1536, right: 1536, top: 1536 });
    const style = json(raw);
    const size = typeof raw === "string" ? raw.length : JSON.stringify(raw).length;
    if (size > 5000) fail(`describe_style's answer is ${size} bytes`);
    if (!/Lrok lies on the slopes/.test(style.tiles?.finding ?? "")) fail(`the rock on the slopes: ${lit(style.tiles)}`);
    if (!/^Height slopes make the relief/.test(style.ground?.relief ?? "")) fail(`the relief: ${lit(style.ground?.relief)}`);
    if (!Array.isArray(style.ground?.terraces) || style.ground.terraces.length !== 3) fail(`terraces: ${lit(style.ground?.terraces)}`);
    const link = (style.doodads?.chains ?? [])[0];
    if (!link || !/^LTbr alternating with /.test(link.what) || link.spacing < 120 || link.spacing > 140 || link.objects < 10) fail(`the chain: ${lit(style.doodads?.chains)}`);
    if (style.trees?.accent?.id !== accent || style.trees.accent.pattern !== "clumped") fail(`the accent tree ${accent}: ${lit(style.trees?.accent)}`);

    // A flat region says there is nothing to copy, instead of inventing a pattern.
    const flat = json(await k.tool("describe_style", { left: 2000, bottom: 2000, right: 3000, top: 3000 }));
    if (flat.tiles?.finding !== "No tile prefers steep ground." || flat.doodads?.chains !== "no clear chain" || flat.ground?.terraces !== "no clear terraces") fail(`a flat region: ${lit(flat)}`);

    // map_info: the new map's margins put the playable middle 256 south of where the mirror tools turn.
    const info = json(await k.tool("map_info"));
    if (lit(info.mirror?.mirrorsAround) !== "[0,0]" || lit(info.mirror?.playableCentre) !== "[0,-256]" || !/not the point the mirror tools turn around/.test(info.mirror?.warning ?? "")) fail(`map_info's mirror centre: ${lit(info.mirror)}`);
    // mirrorCentre "playable" on these default margins (the two centres differ): sculpt and place, every changed corner and
    // object has its twin inside the playable area, and a twin that would fall outside is skipped and counted.
    const area = info.playable, sx = area.left + area.right, sy = area.bottom + area.top;
    const corners = async () => {
      const h = json(await k.tool("terrain_info", { left: area.left, bottom: area.bottom, right: area.right, top: area.top, heights: true })).heights;
      const out = new Map();
      heightRowsOf(h).forEach((row, r) => row.forEach((v, c) => out.set(`${Math.round(h.left + c * h.cellSize)},${Math.round(h.top - r * h.cellSize)}`, v)));
      return out;
    };
    const before = await corners();
    const hill = await k.tool("sculpt_terrain", { mode: "raise", amount: 100, shape: "ellipse", left: area.left + 512, bottom: area.bottom + 384, right: area.left + 1280, top: area.bottom + 1024, mirror: true, mirrorCentre: "playable" });
    const raisedHill = json(hill);
    const after = await corners();
    let moved = 0;
    for (const [key, was] of before) {
      const [x, y] = key.split(",").map(Number), gain = after.get(key) - was, twin = after.get(`${sx - x},${sy - y}`) - before.get(`${sx - x},${sy - y}`);
      if (gain !== twin) { fail(`sculpt with mirrorCentre playable: corner ${key} rose ${gain}, its twin ${twin}`); break; }
      if (gain > 0) moved++;
    }
    if (moved < 4 || raisedHill.mirrorCentre !== "playable") fail(`sculpt with mirrorCentre playable moved ${moved} corners: ${lit(raisedHill)}`);
    // A hill over the playable area's west edge: its border corners have no twin inside, so they are counted.
    const edge = json(await k.tool("sculpt_terrain", { mode: "raise", amount: 50, shape: "box", left: area.left - 256, bottom: area.bottom + 2048, right: area.left + 512, top: area.bottom + 2560, mirror: true, mirrorCentre: "playable" }));
    if (!(edge.twinCornersSkipped > 0)) fail(`a hill over the playable edge didn't count its skipped twin corners: ${lit(edge)}`);
    const refusedCentre = await k.tool("sculpt_terrain", { mode: "raise", left: 0, bottom: 0, right: 256, top: 256, mirrorCentre: "playable" }).then(() => null, (e) => e.message);
    if (!/goes with mirror: true/.test(refusedCentre ?? "")) fail(`mirrorCentre without mirror: ${lit(refusedCentre)}`);
    const knownAt = async () => new Set(json(await k.tool("list_placed", { kind: "doodads", id: "LTbr", all: true })).items.map((p) => `${p.position[0]},${p.position[1]}`));
    const placedBefore = await knownAt();
    // Two inside (one on a half unit) and one in the border whose twin would lie outside the playable area.
    const spots = [[area.left + 700, area.bottom + 500], [area.left + 1333.5, area.top - 777.25], [area.left - 100, area.bottom + 800]];
    const put = json(await k.tool("place_objects", { kind: "doodads", objects: spots.map(([x, y]) => ({ id: "LTbr", x, y })), ignoreRoom: true, mirror: true, mirrorCentre: "playable" }));
    const placedNow = [...await knownAt()].filter((p) => !placedBefore.has(p));
    // A doodad snaps to its grid, so the twins are those of the spots it landed on: every new one has its twin, two pairs in all.
    const nearBy = (x, y, r) => placedNow.some((p) => { const [px, py] = p.split(",").map(Number); return Math.abs(px - x) < r && Math.abs(py - y) < r; });
    if (placedNow.length !== 4 || !placedNow.every((p) => { const [px, py] = p.split(",").map(Number); return nearBy(sx - px, sy - py, 1); })) fail(`place_objects with mirrorCentre playable: not two pairs of twins (the sums ${sx}, ${sy}): ${lit(placedNow)}`);
    for (const [x, y] of spots.slice(0, 2)) if (!nearBy(x, y, 40) || !nearBy(sx - x, sy - y, 40)) fail(`place_objects with mirrorCentre playable: ${x}, ${y} or its twin missing in ${lit(placedNow)}`);
    if (nearBy(spots[2][0], spots[2][1], 150) || nearBy(sx - spots[2][0], sy - spots[2][1], 150) || put.skipped !== 1 || !/outside the playable area/.test(lit(put.skippedByReason))) fail(`the object whose twin lies outside was not skipped as one: ${lit(put)}`);
    await k.save();
    const centred = json(await k.tool("new_map", { name: "DescribeCentred", folder: join(dirname(k.root), "centred"), width: 64, height: 64, centred: true, dryRun: true }));
    if (centred.centred !== true || centred.playableWidth !== 52 || centred.playableHeight !== 52) fail(`new_map centred: ${lit(centred)}`);

    // list_objects, compact: a creep keeps its level, before the note on its model when it has one ("L3 [model only in DE, HD]").
    const creeps = json(await k.tool("list_objects", { kind: "units", scope: "game", creeps: true, tileset: "map", compact: true, limit: 20 })).items ?? [];
    const noLevel = creeps.filter((l) => !/ L\d+(?: \[[^\]]+\])?$/.test(l));
    if (creeps.length < 5 || noLevel.length) fail(`compact creeps: ${creeps.length} listed, without a level: ${lit(noLevel.slice(0, 4))}`);

    // find_pockets: the filter is stated, and what it leaves out is counted.
    const all = json(await k.tool("find_pockets", { minWidth: 0 }));
    const pockets = json(await k.tool("find_pockets", {}));
    if ("leftOutNarrow" in all) fail("find_pockets with minWidth 0 reports a filter");
    if (pockets.minWidth !== 128 || typeof pockets.leftOutNarrow !== "number" || pockets.pockets.length + pockets.leftOutNarrow !== all.pockets.length) fail(`find_pockets: ${lit({ minWidth: pockets.minWidth, out: pockets.leftOutNarrow, kept: pockets.pockets.length, all: all.pockets.length })}`);
    await k.verify(fail);
  } catch (e) { fail(e.message); } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** The Select tab's Area panel, Level +1 and Level −1: a block dragged out on a new map moves by a cliff level, as the
 *  World Editor's Adjust Cliff Levels moves the whole map: only the block's layers change (the ground over them, the
 *  water and everything else as it was), each press one undo step, +1 then −1 gives the file back byte for byte, and
 *  Level +1 is off once the block is at level 14. */
async function areaLevels(page, found) {
  try {
    await areaLevelsSteps(page, found);
  } finally {
    await restoreWindow(page);
  }
}
/** Replacing ground under the w3e's custom tilesets flag 0 with a file list other than the tileset's own (2 of its
 *  6 tiles, from its second: slot 0 is drawn as its first). The Area panel names the area's tile as drawn and replaces it
 *  with one past the file's list; Replace Cliff Type counts the cliffs of a type whose tile the file's list lacks; and a
 *  Replace that changes nothing adds no tile: the panel's Replace from a stale panel (its tile no longer in the area)
 *  and Replace Tiles of a tile no corner shows with one of another tileset. */
async function areaReplaceCt0(page, found) {
  try {
    await areaReplaceCt0Steps(page, found);
  } finally {
    await restoreWindow(page);
  }
}
async function areaReplaceCt0Steps(page, found) {
  const fail = (what) => found.push(`area replace (custom tilesets 0): ${what}`);
  const k = await heightKit(page, "AreaReplaceCt0");
  await k.save();
  const TXT = "map/war3map.w3e.txt", file = join(k.root, "map", "war3map.w3e.txt");
  const text = () => readFileSync(file, "utf8");
  const headLine = (name) => new RegExp(`^${name} (.*)$`, "m").exec(text())?.[1] ?? null;
  const own = (headLine("ground") ?? "").split(" ").filter(Boolean);
  if (headLine("custom-tilesets") !== "0" || own.length < 6 || !/^\[texture\] all 0$/m.test(text())) {
    return fail(`a new map has the tileset's own list, the flag 0 and every corner on slot 0 (control): ${headLine("custom-tilesets")}, ${own.join(" ")}`);
  }
  // The file's list: 2 of the own tiles from the second on; the flag stays 0, so slot 0 is drawn as own[0].
  await page.evaluate(`w3.editors.closeAll()`);
  await writeMapFile(page, file, text().replace(/^ground .*$/m, `ground ${own.slice(1, 3).join(" ")}`));
  // An outside write: the file list takes it now. Else the watcher reports it a second later (watcher.rs), after the
  // editor opened on it, and the editor opens again under the drag below (its tab bar and the Area mode gone).
  await page.evaluate(`w3.workspace.refresh()`);
  await page.evaluate(`w3.editors.open(${lit(TXT)})`);
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)}`), 20000);
  const listed = () => page.evaluate(`Number(/^Ground textures \\((\\d+)\\)/.exec([...document.querySelectorAll("h4")].map((e) => e.textContent).find((t) => t.startsWith("Ground textures")) ?? "")?.[1] ?? -1)`);
  await until("the file's 2 tiles listed", async () => (await listed()) === 2, 20000).catch(async () => fail(`the side panel lists ${await listed()} ground tiles, not the file's 2 (control)`));
  const replacer = `(await w3.services.get("w3.terrain")).editors.get(${lit(TXT)})?.replaceTypes`;

  // An area block a cliff level up: its cliffs are of the map's first cliff type (Lordaeron's dirt, Ldrt's), a tile the
  // file's ground list hasn't got. Replace Cliff Type counts them by cliff type, not through the ground list.
  await k.tab("Select");
  await k.hands.click(".chip", "Area");
  await k.look(0, 0);
  const c = await k.hands.where(".model-stage canvas");
  await k.hands.drag({ x: c.x - 40, y: c.y - 30 }, { x: c.x + 40, y: c.y + 30 });
  const groundRow = `[...document.querySelectorAll(".terrain-selection .terrain-sel-area")].find((d) => d.querySelector(".terrain-sel-sub")?.textContent === "Ground tile")`;
  await until("the area panel", () => page.evaluate(`!!${groundRow}`), 8000).catch(() => fail("no Ground tile row in the area panel after the drag"));
  const levelUp = `[...document.querySelectorAll(".terrain-selection button")].find((b) => b.textContent === "Level +1")`;
  await page.evaluate(`${levelUp}.click()`);
  await settled(page);
  const cliffCounts = await page.evaluate(`(async () => (await ${replacer}.choices("cliffs")).from.map((f) => f.id + "=" + f.count))()`);
  const firstCliff = cliffCounts[0] ?? "";
  if (!firstCliff.startsWith(`${own[0]}=`) || !(Number(firstCliff.split("=")[1]) > 0)) fail(`Replace Cliff Type counts no cliffs of ${own[0]}'s type for a raised block: ${cliffCounts.join(", ")}`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await k.save();

  // The panel names the area's tile as drawn (own[0]) and replaces it with own[4], past the file's 2 (the list grows
  // with the own tiles up to it): one undo step.
  await until("the panel again", () => page.evaluate(`!!${groundRow}`), 8000).catch(() => fail("no Ground tile row after the undo"));
  const fromOptions = await page.evaluate(`[...${groundRow}.querySelectorAll("select")[0].options].map((o) => o.value)`);
  if (JSON.stringify(fromOptions) !== JSON.stringify([own[0]])) fail(`the area's tile is offered as ${lit(fromOptions)}, not as drawn (${own[0]})`);
  const before = text();
  const pick = (from, to) => `(() => { const r = ${groundRow}, [f, t] = r.querySelectorAll("select"); f.value = ${lit(from)}; t.value = ${lit(to)}; return f.value === ${lit(from)} && t.value === ${lit(to)}; })()`;
  if (!(await page.evaluate(pick(own[0], own[4])))) return fail(`the panel can't choose ${own[0]} → ${own[4]}`);
  await page.evaluate(`[...${groundRow}.querySelectorAll("button")].find((b) => b.textContent === "Replace").click()`);
  await k.save();
  const tex = /^\[texture\]\n((?:[^[\n][^\n]*\n?)*)/m.exec(text())?.[1] ?? "";
  const digits = new Set([...tex.replace(/\s/g, "")]);
  if (headLine("custom-tilesets") !== "0" || headLine("ground") !== own.join(" ")) fail(`after the panel's Replace the file says custom-tilesets ${headLine("custom-tilesets")}, ground ${headLine("ground")} (the own list whole, flag 0)`);
  if (digits.size !== 2 || !digits.has("0") || !digits.has("4")) fail(`after replacing ${own[0]} with ${own[4]} in the area the corners' slots are ${[...digits].join(",") || text().match(/^\[texture\].*$/m)?.[0]} (want 0 outside, 4 inside)`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await k.save();
  if (!/^\[texture\] all 0$/m.test(text())) fail("one undo of the panel's Replace didn't put every corner back on slot 0");
  if (text().replace(/^ground .*$/m, "") !== before.replace(/^ground .*$/m, "")) fail("one undo of the panel's Replace left more than the ground list changed");
  // The tiles it added go with the undo: the side list has the file's 2 again (open point: the added tiles stayed).
  await until("the file's 2 tiles listed again", async () => (await listed()) === 2, 8000).catch(async () => fail(`one undo of the panel's Replace left ${await listed()} ground tiles listed, not the file's 2`));
  await page.evaluate(`w3.commands.execute("workbench.redo")`);
  await k.save();
  if (headLine("ground") !== own.join(" ") || !new Set([...(/^\[texture\]\n((?:[^[\n][^\n]*\n?)*)/m.exec(text())?.[1] ?? "").replace(/\s/g, "")]).has("4")) fail(`redo of the panel's Replace: ground ${headLine("ground")} (want the own list whole, corners on 4)`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await k.save();

  // A stale panel (its tile replaced on the whole map meanwhile): its Replace finds nothing and adds no tile.
  await until("the panel again", () => page.evaluate(`!!${groundRow}`), 8000).catch(() => fail("no Ground tile row after the second undo"));
  const n0 = await listed();
  const stale = await page.evaluate(`(async () => {
    const r = ${groundRow}, [f, t] = r.querySelectorAll("select"), go = [...r.querySelectorAll("button")].find((b) => b.textContent === "Replace");
    const whole = await w3.commands.execute("w3.terrain.replaceTiles", { from: ${lit(own[0])}, to: ${lit(own[1])} }).then((n) => n, (e) => String(e));
    f.value = ${lit(own[0])}; t.value = ${lit(own[5])};
    if (f.value !== ${lit(own[0])} || t.value !== ${lit(own[5])}) return "the stale panel can't choose its tiles";
    go.click();
    return whole;
  })()`);
  await settled(page);
  if (typeof stale !== "number" || stale <= 0) fail(`the whole-map Replace Tiles before the stale panel's: ${stale}`);
  if ((await listed()) !== n0) fail(`a stale panel's Replace that changed nothing grew the ground list from ${n0} to ${await listed()}`);

  // Replace Tiles of a tile no slot is drawn as (own[5], past the list of 5; offered, the own list whole) with another
  // tileset's: nothing, and no tile added (nor the flag set).
  const n1 = await listed();
  if (n1 >= 6) fail(`the list has ${n1} tiles before Replace Tiles of ${own[5]}: it is drawn already (control)`);
  const none = await k.run("w3.terrain.replaceTiles", { from: own[5], to: "Wsnw" });
  await settled(page);
  if (none) fail(`Replace Tiles ${own[5]} → Wsnw: ${none}`);
  if ((await listed()) !== n1) fail(`Replace Tiles of a tile no corner shows grew the ground list from ${n1} to ${await listed()}`);
  await k.save();
  if (headLine("custom-tilesets") !== "0" || /\bWsnw\b/.test(headLine("ground") ?? "")) fail(`Replace Tiles that replaced nothing left custom-tilesets ${headLine("custom-tilesets")}, ground ${headLine("ground")}`);
  await page.evaluate(`w3.editors.closeAll()`);
}
/** In Objects mode a drag with A held is a box select of objects, as the World Editor's (we-drive, verify round 3,
 *  2026-11-13: a box over two trees with A held selected both, Delete removed both); Studio's A once did an area of
 *  ground there, and Delete then removed nothing. Leaves the Select tab in Objects mode, the trees gone and saved. */
async function holdABox(page, k, fail) {
  const trees = [[2048, 1536], [2304, 1536]];
  await k.tool("place_objects", { objects: trees.map(([x, y]) => ({ id: "LTlt", x, y })), ignoreRoom: true });
  await k.save();
  const standing = () => k.doodads().filter((d) => trees.some(([x, y]) => d.position[0] === x && d.position[1] === y)).length;
  if (standing() !== 2) return fail(`the two trees for the A box aren't in the file (control): ${lit(k.doodads().map((d) => d.position))}`);
  await page.evaluate(`(async () => { const s = await w3.services.get("w3.terrain"); window.__aBoxGroup = s.registerToolGroup({ id: "smoke-abox", title: "SmokeABox", order: 998, create: (ed) => { window.__aBoxEd = ed; return { toolbar: document.createElement("div") }; } }); })()`);
  try {
    await k.look(2176, 1536);
    const ground = await page.evaluate(`window.__aBoxEd?.view().target[2] ?? null`);
    const corner = async (x, y) => page.evaluate(`window.__aBoxEd.project([${x}, ${y}, ${ground}])`);
    const a = await corner(1856, 1792), b = await corner(2496, 1280);
    if (ground === null || !a || !b) return fail(`the box's corners aren't in the view (control): ${lit([ground, a, b])}`);
    const A = { key: "a", code: "KeyA", windowsVirtualKeyCode: 65 };
    await k.focusMap();
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", ...A });
    try {
      await k.hands.drag({ x: a[0], y: a[1] }, { x: b[0], y: b[1] });
    } finally {
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...A });
    }
    await settled(page);
    const area = await page.evaluate(`[...document.querySelectorAll(".terrain-selection button")].some((e) => e.textContent === "Level +1")`);
    if (area) fail("a drag with A held selected an area of ground (its Level +1 panel shows), not the objects in the box");
    await k.focusMap();
    await k.hands.key("Delete", "Delete", 46);
    await k.save();
    if (standing() !== 0) fail(`after a drag with A held over two trees and Delete, ${standing()} of them stand (the World Editor removes both)`);
  } finally {
    await page.evaluate(`window.__aBoxGroup?.dispose(); window.__aBoxGroup = window.__aBoxEd = null;`);
  }
}
async function areaLevelsSteps(page, found) {
  const fail = (what) => found.push(`area levels: ${what}`);
  const k = await heightKit(page, "AreaLevels");
  await k.save();
  const file = join(k.root, "map", "war3map.w3e.txt");
  const text = () => readFileSync(file, "utf8");
  /** The file without its [layer] and [water] sections, which are all a level change may touch (the water word moves
   *  512 per level with its corner, as in the World Editor). */
  const rest = () => text().replace(/^\[layer\][^\n]*\n(?:[^[\n][^\n]*\n)*/m, "").replace(/^\[water\][^\n]*\n(?:[^[\n][^\n]*\n)*/m, "");
  const layerSection = () => /^\[layer\][^\n]*\n(?:[^[\n][^\n]*\n)*/m.exec(text())?.[0] ?? "";
  const waterSection = () => /^\[water\][^\n]*\n(?:[^[\n][^\n]*\n)*/m.exec(text())?.[0] ?? "";
  const original = text(), originalRest = rest(), originalWater = waterSection();
  if (!layerSection()) return fail(`no [layer] section to read (control): ${original.slice(0, 200)}`);
  if (!originalWater) return fail(`no [water] section to read (control): ${original.slice(0, 200)}`);
  await k.tab("Select");
  await holdABox(page, k, fail);
  await k.hands.click(".chip", "Area");
  await k.look(0, 0);
  const c = await k.hands.where(".model-stage canvas");
  await k.hands.drag({ x: c.x - 40, y: c.y - 30 }, { x: c.x + 40, y: c.y + 30 });
  const level = (by) => `[...document.querySelectorAll(".terrain-selection button")].find((b) => b.textContent === ${lit(by > 0 ? "Level +1" : "Level −1")})`;
  await until("the area panel", () => page.evaluate(`!!${level(1)}`), 8000).catch(() => fail("no area panel with Level +1 after the drag"));
  const press = async (by) => { await page.evaluate(`${level(by)}.click()`); await k.save(); };
  const disabled = (by) => page.evaluate(`${level(by)}?.disabled`);
  if (await disabled(-1) !== false) fail("Level −1 is off on level 2 ground");

  // +1: the block's layers only; the rest of the map stays on level 2.
  await press(1);
  const up = text();
  if (up === original) return fail("Level +1 changed nothing");
  if (rest() !== originalRest) fail("Level +1 changed more than the [layer] and [water] sections");
  if (/^\[layer\] all /m.test(up)) fail(`Level +1 moved the whole map, not the block: ${layerSection().slice(0, 80)}`);
  // The block's water words one level (512) up, the rest as they were.
  const waterValues = (s) => { const all = /^\[water\] all (\S+)/.exec(s); return all ? null : s.split("\n").slice(1).join(" ").trim().split(/\s+/); };
  const was = /^\[water\] all (-?\d+)/.exec(originalWater)?.[1], nowWater = waterValues(waterSection());
  if (was === undefined || !nowWater) fail(`the water words: ${originalWater.slice(0, 40)} → ${waterSection().slice(0, 80)} (one value before, the block's 512 higher after)`);
  else {
    const vals = new Set(nowWater.flatMap((v) => { const m = /^(-?\d+)(?:\*\d+)?$/.exec(v); return m ? [Number(m[1])] : [Number.NaN]; }));
    if (vals.size !== 2 || !vals.has(Number(was)) || !vals.has(Number(was) + 512)) fail(`the water words after Level +1: ${[...vals].join(", ")} (want ${was} and ${Number(was) + 512})`);
  }
  // One undo gives the file back; redo the step, then −1 gives it back too.
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await k.save();
  if (text() !== original) fail("one undo of Level +1 didn't give the file back byte for byte");
  await page.evaluate(`w3.commands.execute("workbench.redo")`);
  await k.save();
  if (text() !== up) fail("redo of Level +1 didn't give its file again");
  await until("Level −1 on", async () => (await disabled(-1)) === false, 5000).catch(() => fail("Level −1 is off after +1"));
  await press(-1);
  if (text() !== original) fail("Level −1 after +1 didn't give the file back byte for byte");

  // The top: the whole map up by 10 (to 12), then the block twice to 14, where Level +1 is off.
  const err = await k.run("w3.terrain.adjustCliffLevels", 10);
  if (err) return fail(`Adjust Cliff Levels +10: ${err}`);
  await k.save();
  if (!/^\[layer\] all c$/m.test(text())) fail(`the whole map at level 12 (control): ${layerSection().slice(0, 80)}`);
  await until("the panel again", () => page.evaluate(`${level(1)}?.disabled === false`), 5000).catch(() => fail("Level +1 is off at level 12"));
  await press(1);
  await until("Level +1 on", async () => (await disabled(1)) === false, 5000).catch(() => fail("Level +1 is off at level 13"));
  await press(1);
  await until("Level +1 off", async () => (await disabled(1)) === true, 5000).catch(() => fail("Level +1 is still on with the block at level 14"));
  for (let i = 0; i < 3; i++) await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await k.save();
  if (text() !== original) fail("three undos didn't give the file back");
  await k.focusMap();
  await k.hands.key("Escape", "Escape", 27);
}

/** Adjust Cliff Levels and Reset Height Field on the whole map, by their commands: each one undo step, what stands on the
 *  ground follows it, a doodad with a height of its own stays (as in the World Editor), a shift past level 0 stops every
 *  corner there (as the World Editor does), and undoing gives every file back byte for byte. */
async function wholeMapGround(page, found) {
  try {
  const fail = (what) => found.push(`whole-map ground: ${what}`);
  const k = await heightKit(page, "WholeGround");
  const TXT = "map/war3map.w3e.txt";
  await k.tool("place_objects", { objects: [{ id: "LTlt", x: 0, y: 0 }, { id: "LTlt", x: 512, y: 512 }], ignoreRoom: true });
  await k.tool("place_objects", { objects: [{ id: "hfoo", x: 256, y: 0, player: 1 }], ignoreRoom: true });
  await k.tool("sculpt_terrain", { mode: "raise", amount: 96, left: -512, bottom: -512, right: 512, top: 512 });
  await k.save();
  if (k.doodads().length !== 2) return fail(`the trees weren't placed: ${k.doodads().length}`);
  // The second tree given a height of its own (Set Uniform Doodad Heights on it alone).
  await k.tab("Select");
  await k.look(512, 512, { id: "LTlt", x: 512, y: 512 });
  const set =await k.run("w3.terrain.setUniformDoodadHeights", 700);
  if (set) return fail(`Set Uniform Doodad Heights: ${set}`);
  await k.save();
  if (k.doodads().find((d) => d.position[0] === 512)?.position[2] !== 700) return fail(`the fixed tree (control): ${lit(k.doodads().map((d) => d.position))}`);
  const files = ["war3map.w3e.txt", "war3map.doo.json", "war3mapUnits.doo.json"];
  const contents = () => files.map((f) => readMapFile(join(k.root, "map", f), "utf8"));
  const kept = contents();
  /** The files that aren't as they were at the start, and where they first differ. */
  const changedFiles = () => contents().flatMap((c, i) => {
    if (c === kept[i]) return [];
    let at = 0;
    while (at < c.length && c[at] === kept[i][at]) at++;
    return [`${files[i]} at ${at}: "${kept[i].slice(Math.max(0, at - 30), at + 30)}" → "${c.slice(Math.max(0, at - 30), at + 30)}"`];
  });
  const hashes = () => changedFiles().join(" | ");
  const original = "";
  const text = () => readMapFile(join(k.root, "map", "war3map.w3e.txt"), "utf8");
  const section = (name) => { const m = new RegExp(`^\\[${name}\\][^\\n]*\\n([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`, "m").exec(text()); return m ? m[0] : ""; };
  // A grid of one value is written "[layer] all 2".
  const levels = () => { const s = section("layer"), all = /^\[layer\] all (\S)/.exec(s); return all ? [all[1]] : [...s.replace(/^\[layer\][^\n]*\n?/, "").replace(/\s/g, "")]; };
  const before = { levels: levels(), tree: k.doodads().find((d) => d.position[0] === 0).position[2], foot: k.units().find((u) => u.id === "hfoo").position[2] };
  if (!section("height").includes("[height]") || /\[height\] all 0/.test(section("height"))) fail(`the raised ground isn't in the terrain (control): ${section("height").slice(0, 80)}`);
  const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ+/";
  const lv = (ch) => DIGITS.indexOf(ch);
  if (!before.levels.length || before.levels.some((c) => lv(c) < 0)) return fail(`the cliff levels can't be read (control): ${section("layer").slice(0, 80)}`);

  // Up by one: every level one higher, the tree and the footman 128 higher, the fixed tree where it was.
  let err = await k.run("w3.terrain.adjustCliffLevels", 1);
  if (err) fail(`Adjust Cliff Levels: ${err}`);
  await k.save();
  const up = levels();
  if (up.length !== before.levels.length || up.some((c, i) => lv(c) !== lv(before.levels[i]) + 1)) fail(`levels after +1: ${up.slice(0, 8).join("")}… (before ${before.levels.slice(0, 8).join("")}…)`);
  const tree = k.doodads().find((d) => d.position[0] === 0).position[2], foot = k.units().find((u) => u.id === "hfoo").position[2];
  if (Math.abs(tree - (before.tree + 128)) > 0.01) fail(`the tree went from ${before.tree} to ${tree}, not 128 up`);
  if (Math.abs(foot - (before.foot + 128)) > 0.01) fail(`the footman went from ${before.foot} to ${foot}, not 128 up`);
  if (k.doodads().find((d) => d.position[0] === 512).position[2] !== 700) fail("the tree with a height of its own moved");
  // One undo takes it all back, byte for byte.
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await k.save();
  if (hashes() !== original) fail(`one undo of Adjust Cliff Levels didn't give the files back as they were: ${hashes()}`);

  // Past the dialog's +10: refused with a word why, nothing changed (the World Editor cuts it to +10; decided 2026-11-17).
  await k.clearToasts();
  err = await k.run("w3.terrain.adjustCliffLevels", 12);
  if (err) fail(`Adjust Cliff Levels +12 threw: ${err}`);
  await settled(page);
  if (!/Not done: Adjust Cliff Levels raises by at most \+10 \(asked \+12/.test(await k.toasts())) fail(`Adjust Cliff Levels +12 wasn't refused with a word why: "${await k.toasts()}"`);
  if (await page.evaluate(`w3.editors.isDirty(${lit(TXT)}) || w3.editors.unsavedPaths().length > 0`)) fail("the refused +12 left unsaved changes");
  await k.save();
  if (hashes() !== original) fail(`the refused +12 changed the files: ${hashes()}`);

  // Past the bottom: every corner stops at level 0, as in the World Editor; one undo gives the files back. Then a
  // further shift down has nothing to move: a message, nothing to save.
  err = await k.run("w3.terrain.adjustCliffLevels", -20);
  if (err) fail(`a shift past level 0 threw: ${err}`);
  await k.save();
  if (levels().some((c) => lv(c) !== 0)) fail(`levels after -20: ${levels().slice(0, 8).join("")}…, not all 0`);
  await k.clearToasts();
  err = await k.run("w3.terrain.adjustCliffLevels", -1);
  if (err) fail(`a shift with nothing to move threw: ${err}`);
  await settled(page);
  if (!/level 0 already/.test(await k.toasts())) fail(`a shift down from level 0 didn't say so: "${await k.toasts()}"`);
  if (await page.evaluate(`w3.editors.isDirty(${lit(TXT)}) || w3.editors.unsavedPaths().length > 0`)) fail("a shift with nothing to move left unsaved changes");
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await k.save();
  if (hashes() !== original) fail(`one undo of the shift to level 0 didn't give the files back as they were: ${hashes()}`);

  // Reset Height Field: flat over the levels, the tree back on the (now flat) ground, then undone.
  err = await k.run("w3.terrain.resetHeightField", { random: false });
  if (err) fail(`Reset Height Field: ${err}`);
  await k.save();
  if (!/^\[height\] all 0$/m.test(text())) fail(`after Reset Height Field the heights are ${section("height").slice(0, 80)}`);
  const flatTree = k.doodads().find((d) => d.position[0] === 0).position[2];
  if (Math.abs(flatTree - (lv(before.levels[0]) - 2) * 128) > 0.01) fail(`after the reset the tree stands at ${flatTree}`);
  if (k.doodads().find((d) => d.position[0] === 512).position[2] !== 700) fail("the reset moved the tree with a height of its own");
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await k.save();
  if (hashes() !== original) fail(`one undo of Reset Height Field didn't give the files back as they were: ${hashes()}`);

  // Random, at the dialog's settings: noise on the ground as it is (not flat, not as it was), the levels as they were,
  // the tree on the new ground; one undo gives the files back.
  const heightsBefore = section("height");
  err = await k.run("w3.terrain.resetHeightField", { random: true });
  if (err) fail(`Reset Height Field with Random: ${err}`);
  await k.save();
  if (/^\[height\] all 0$/m.test(text()) || section("height") === heightsBefore) fail(`Random left the heights as ${section("height").slice(0, 80)}`);
  if (levels().join("") !== before.levels.join("")) fail(`Random changed the cliff levels: ${levels().slice(0, 8).join("")}…`);
  if (k.doodads().find((d) => d.position[0] === 512).position[2] !== 700) fail("Random moved the tree with a height of its own");
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await k.save();
  if (hashes() !== original) fail(`one undo of Reset Height Field with Random didn't give the files back as they were: ${hashes()}`);
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** The Pathing Editor's "Import differences from war3map.wpm": a wpm edited outside the app (bytes changed in a scratch
 *  map) becomes overrides, one undo step; a second import changes nothing; the wpm itself isn't written by it. */
async function pathingImport(page, found) {
  try {
  const fail = (what) => found.push(`pathing import: ${what}`);
  const k = await heightKit(page, "PathingImport");
  // The split layout keeps it in build/derived/ (read by its map/ name), where another program's edit goes too.
  const wpmFile = join(k.root, "build", "derived", "war3map.wpm");
  const overridden = () => page.evaluate(`[...document.querySelectorAll(".pathing-bar .muted")].map((e) => e.textContent).join("")`);
  // The import reads war3map.wpm and derives the pathing before it answers (an info, a warning or an error): waited for,
  // as settled() can come first (seen on Windows: the count read "0 cells", then "Imported 2 cells" came).
  const importNow = async () => {
    await page.evaluate(`(() => {
      window.__importAnswered = false;
      window.__importOrig = {};
      for (const name of ["showInfo", "showWarning", "showError"]) {
        const f = w3.window[name];
        window.__importOrig[name] = f;
        w3.window[name] = (...a) => { window.__importAnswered = true; return f(...a); };
      }
    })()`);
    try {
      await page.evaluate(`[...document.querySelectorAll(".pathing-bar button")].find((b) => b.textContent === "Import differences from war3map.wpm").click()`);
      await until("the import's answer", () => page.evaluate(`window.__importAnswered`), 20000);
    } finally {
      await page.evaluate(`Object.assign(w3.window, window.__importOrig ?? {})`);
    }
    await settled(page);
  };
  await k.save();
  await k.tab("Pathing");
  await until("the pathing overlay", async () => /cells overridden/.test(await overridden()), 20000);
  const bytes = readFileSync(wpmFile);
  const cellAt = (x, y) => 16 + (128 + y) * bytes.readUInt32LE(8) + 128 + x;
  // Control: nothing differs before the edit.
  await importNow();
  if (!/^0 cells/.test(await overridden())) fail(`importing an unedited wpm made overrides (${await overridden()})`);
  const a = cellAt(0, 0), b = cellAt(3, 0);
  if (bytes[a] & 0x0a || bytes[b] & 0x08) fail("the new map's middle cells are blocked already (control)");
  const edited = Buffer.from(bytes);
  edited[a] |= 0x0a;
  edited[b] |= 0x08;
  writeFileSync(wpmFile, edited);
  await importNow();
  if (!/^2 cells/.test(await overridden())) fail(`two edited cells became ${await overridden()}`);
  await importNow();
  if (!/^2 cells/.test(await overridden())) fail(`a second import changed the count to ${await overridden()}`);
  if (!readFileSync(wpmFile).equals(edited)) fail("the import wrote war3map.wpm");
  if (!(await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`))) fail("the import left the editor clean");
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await settled(page);
  if (!/^0 cells/.test(await overridden())) fail(`one undo left ${await overridden()}`);
  await page.evaluate(`w3.commands.execute("workbench.redo")`);
  await settled(page);
  await k.save();
  // The Pathing tool's file as the app reads it (split: assembled from the subterrains' pathing.txt).
  const file = JSON.parse(await page.evaluate(`w3.workspace.readText(".w3proj/pathing.json")`));
  const got = JSON.stringify(file.cells.sort((p, q) => p[0] - q[0]));
  if (got !== JSON.stringify([[128, 128, 0x0a, 0], [131, 128, 0x08, 0]])) fail(`pathing.json holds ${got}`);
  // Another size: refused with a message, no overrides.
  const small = Buffer.from(edited);
  small.writeUInt32LE(128, 8);
  writeFileSync(wpmFile, small);
  await page.evaluate(`(() => { window.__said = []; window.__pathWarn = w3.window.showWarning; w3.window.showWarning = async (m) => { window.__said.push(m); }; })()`);
  try {
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await settled(page);
    await importNow();
    const said = await page.evaluate(`window.__said`);
    if (!said.some((m) => /256×256/.test(m) && /128×256/.test(m))) fail(`a wpm of another size said ${lit(said)}`);
    if (!/^0 cells/.test(await overridden())) fail(`a wpm of another size made overrides (${await overridden()})`);
  } finally {
    await page.evaluate(`w3.window.showWarning = window.__pathWarn`);
  }
  // Leave the map saved, as found: the undo above made the editor dirty again, and the later checks of a full run
  // refuse to change a map with unsaved changes.
  writeFileSync(wpmFile, edited);
  await page.evaluate(`w3.commands.execute("workbench.redo")`);
  await settled(page);
  await k.save();
  if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("the check left the terrain editor with unsaved changes");
  } finally {
    await restoreWindow(page);
  }
}

/** The Pathing brush's Square shape, through the real tool: one stroke with Square at size 3 makes the 5 × 5 cells around
 *  the click (a Round brush of that size leaves out the corners), and the saved overrides hold exactly those. */
async function pathingSquare(page, found) {
  try {
  const fail = (what) => found.push(`pathing square: ${what}`);
  const k = await heightKit(page, "PathingSquare");
  await k.save();
  await k.tab("Pathing");
  const overridden = () => page.evaluate(`[...document.querySelectorAll(".pathing-bar .muted")].map((e) => e.textContent).join("")`);
  await until("the pathing overlay", async () => /cells overridden/.test(await overridden()), 20000);
  // At 800 px (the window's minimum) with the sidebar open the bar wraps: every control lies inside it. The page's root is
  // narrowed to that (the window itself can't be resized from here); a sidebar of another width is made up for.
  try {
    const out = await page.evaluate(`(async () => {
      const side = [...document.querySelectorAll(".sidebar")].find((e) => e.offsetParent !== null)?.getBoundingClientRect().width ?? 0;
      document.getElementById("app").style.width = (800 - 280 + side) + "px";
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const bar = document.querySelector(".pathing-bar");
      // The bar's own edge and the toolbar row's around it: the controls have to be inside both.
      const outer = bar.parentElement.getBoundingClientRect(), own = bar.getBoundingClientRect();
      const box = { right: Math.min(own.right, outer.right) };
      const controls = [...bar.querySelectorAll("button, input, select, label")];
      return { side, n: controls.length, barRight: Math.round(box.right), app: Math.round(document.getElementById("app").getBoundingClientRect().right),
        out: controls.filter((e) => e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().right > box.right + 1)
          .map((e) => (e.textContent.trim() || e.title || e.tagName).slice(0, 40) + " " + Math.round(e.getBoundingClientRect().right - box.right)) };
    })()`);
    if (out.side < 100 || out.n < 8) fail(`no sidebar (${out.side} px) or too few controls (${out.n}) to check (control)`);
    if (out.out.length) fail(`at 800 px with the sidebar open these stick out of the bar (right edge ${out.barRight}): ${out.out.join(", ")}`);
  } finally {
    await page.evaluate(`document.getElementById("app").style.width = ""`).catch(() => {});
  }
  await page.evaluate(`(() => {
    const bar = document.querySelector(".pathing-bar");
    const size = bar.querySelector("input[type=range]");
    size.value = "3";
    size.dispatchEvent(new Event("input", { bubbles: true }));
    const shape = bar.querySelector("select");
    shape.value = "square";
    shape.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  // The choice stays when another tab is used and the Pathing tab comes back.
  await k.tab("Regions");
  await k.tab("Pathing");
  const kept = await page.evaluate(`document.querySelector(".pathing-bar select")?.value`);
  if (kept !== "square") fail(`the shape after a tab switch is ${kept}`);
  await until("the overlay again", async () => /cells overridden/.test(await overridden()), 20000);
  await k.clickMiddle();
  await until("the stroke's cells", async () => /^25 cells/.test(await overridden()), 10000)
    .catch(async (e) => { throw new Error(`${e.message} (${await overridden()})`); });
  await k.save();
  // The Pathing tool's file as the app reads it (a split terrain keeps the overrides in its subterrains' pathing.txt).
  const cells = JSON.parse(await page.evaluate(`w3.workspace.readText(".w3proj/pathing.json")`)).cells;
  const xs = cells.map((c) => c[0]), ys = cells.map((c) => c[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  if (cells.length !== 25 || x1 - x0 !== 4 || y1 - y0 !== 4) fail(`${cells.length} cells in ${x1 - x0 + 1} × ${y1 - y0 + 1}`);
  if (new Set(cells.map((c) => c[1] * 4096 + c[0])).size !== 25) fail("cells repeat");
  if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("the check left the terrain editor with unsaved changes");
  } finally {
    await restoreWindow(page);
  }
}

/** Map Size and Camera Bounds can be taken back: a resize larger through the MCP tool, one smaller through the Map Size tab,
 *  each undone with Ctrl+Z in the reopened editor (and the command), then redone, with every file of the map byte for byte
 *  what it was before the resize / after it. A shrink names what it cuts off and makes a checkpoint. */
async function resizeUndo(page, found) {
  try {
  // Every warning is answered "Apply" for this check only: the later checks of a full run get the real questions.
  await page.evaluate(`(() => { window.__resizeKept = { warn: w3.window.showWarning, confirm: w3.window.confirm }; w3.window.confirm = async () => true; window.__warned = []; w3.window.showWarning = async (m) => { window.__warned.push(m); return "Apply"; }; })()`);
  try {
    await resizeUndoChecks(page, found);
  } finally {
    await page.evaluate(`(() => { const k = window.__resizeKept; if (k) { w3.window.showWarning = k.warn; w3.window.confirm = k.confirm; } delete window.__resizeKept; })()`).catch(() => {});
  }
  } finally {
    await restoreWindow(page);
  }
}

async function resizeUndoChecks(page, found) {
  const fail = (what) => found.push(`resize undo: ${what}`);
  const tool = mcpTool(page), hands = new Hands(page);
  const folder = join(work, "resize-undo");
  mkdirSync(folder, { recursive: true });
  await tool("new_map", { name: "ResizeUndo", width: 64, height: 64, folder });
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
  const root = await page.evaluate(`w3.workspace.project()?.root`);
  const state = () => {
    const files = mapSnapshot(root);
    const pathing = join(root, ".w3proj", "pathing.json");
    return new Map([...files, ...(existsSync(pathing) ? [[".w3proj/pathing.json", hash(pathing)]] : [])]);
  };
  const differ = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k));
  const size = () => { const w3e = readMapFile(join(root, "map", "war3map.w3e.txt"), "utf8"); return w3e.length; };
  /** The editor on the file is made again and drawn. The one seen last is marked: a stage without the mark is the
   *  editor made since (each resize, undo and redo makes it again in its tab). Its tab's pane is marked too: each one
   *  must be made in the same tab, not in a tab closed and opened again. `front`: the tab in front afterwards (the Map
   *  Size tab stays in front after its Apply); the terrain editor is brought forward after that for the keys. */
  const markEditor = () => page.evaluate(`(() => { const s = document.querySelector(".model-stage"); if (s) { s.dataset.smokeSeen = "1"; s.closest(".editor-pane").dataset.smokePane = "1"; } })()`);
  const editorUp = async (front = "map/war3map.w3e.txt") => {
    await until("the editor to be made again", () => page.evaluate(`(() => { const s = document.querySelector(".model-stage"); return w3.editors.activePath() === ${lit(front)} && !!s && !s.dataset.smokeSeen && !!s.querySelector("canvas") && !!document.querySelector(".terrain-tab"); })()`), 30000);
    if (!(await page.evaluate(`document.querySelector(".model-stage").closest(".editor-pane").dataset.smokePane === "1"`))) fail("the terrain editor's tab was closed and opened again (its pane lost the mark), not made again in place");
    if (front !== "map/war3map.w3e.txt") await page.evaluate(`w3.editors.open("map/war3map.w3e.txt", "w3.terrainViewer")`);
    await settled(page);
    await markEditor();
  };
  const settledState = async () => { await settled(page); return state(); };
  /** Waits until the files are what `want` is (an undo is asynchronous), then lets them settle and checks again. */
  const reaches = async (want, label) => {
    let last = [];
    try { await until(label, async () => (last = differ(state(), want)).length === 0, 30000); } catch { fail(`${label}: differs in ${last.join(", ")}`); return false; }
    await editorUp();
    last = differ(await settledState(), want);
    if (last.length) { fail(`${label}: changed again after the editor opened: ${last.join(", ")}`); return false; }
    return true;
  };
  const ctrl = async (key, code, vk, shift) => {
    await page.evaluate(`document.querySelector(".model-stage canvas").focus()`);
    await hands.key(key, code, vk, 2 | (shift ? 8 : 0));
  };
  const doodadIds = () => JSON.parse(readMapFile(join(root, "map", "war3map.doo.json"), "utf8")).doodads.map((d) => d.id);

  // Something in the strip that a shrink from the left will cut off: outside the camera bounds, so with Enforce Camera Bounds off.
  await page.evaluate(`w3.settings.set("terrain.enforceCameraBounds", false)`);
  await tool("place_objects", { objects: [{ id: "LPwb", x: -3900, y: 0 }], ignoreRoom: true })
    .finally(() => page.evaluate(`w3.settings.set("terrain.enforceCameraBounds", undefined)`));
  await tool("save_project");
  await until("the map's editor drawn", () => page.evaluate(`!!document.querySelector(".model-stage canvas")`), 30000);
  await settled(page);
  await markEditor();
  if (!doodadIds().includes("LPwb")) { fail("the doodad wasn't placed (control)"); return; }
  const base = await settledState();
  const baseSize = size();

  // Larger, by the tool; undone by Ctrl+Z.
  await tool("resize_map", { right: 32, top: 32 });
  await editorUp();
  const grown = await settledState();
  if (size() <= baseSize || !differ(base, grown).includes("war3map.w3e.txt")) { fail("the resize changed nothing (control)"); return; }
  // A new map has no camera zoom (0, 0, 0); Map Size gives it the World Editor's 1250 for each.
  const zoom = JSON.parse(readFileSync(join(root, "map", "war3map.w3i.json"), "utf8")).cameraZoom;
  if (JSON.stringify(zoom) !== JSON.stringify({ default: 1250, max: 1250, min: 1250 })) fail(`the camera zoom after Map Size: ${lit(zoom)}`);
  await ctrl("z", "KeyZ", 90, false);
  if (await reaches(base, "undo of the larger map by Ctrl+Z")) {
    await ctrl("z", "KeyZ", 90, true);
    await reaches(grown, "redo of the larger map by Ctrl+Shift+Z");
  }
  // The same by the commands, and Ctrl+Z with nothing left to undo does nothing.
  const run = (id) => page.evaluate(`w3.commands.execute(${lit(id)}).then(() => null, (e) => String(e))`);
  const err = await run("w3.terrainMapSize.undo");
  if (err) fail(`Undo Resize: ${err}`);
  if (await reaches(base, "undo of the larger map by the command")) {
    await ctrl("z", "KeyZ", 90, false);
    // Time for a change that must not come: nothing to wait for.
    await sleep(1500);
    const still = differ(state(), base);
    if (still.length) fail(`Ctrl+Z with no resize to undo changed ${still.join(", ")}`);
    const again = await run("w3.terrainMapSize.redo");
    if (again) fail(`Redo Resize: ${again}`);
    await reaches(grown, "redo of the larger map by the command");
  }

  // Smaller, by the Map Size tab: it names what is cut off, and the shrink is undone.
  await page.evaluate(`window.__warned.length = 0`);
  await run("w3.terrainMapSize.edit");
  await until("the Map Size tab", () => page.evaluate(`document.querySelectorAll(".mapsize-num").length > 1`), 10000);
  // Typed sides that aren't whole numbers, or a border below 0, are refused with why and Apply stays off (they were
  // rounded and clamped): sidesProblem. Set back to 0, Apply has nothing to do again.
  const typeSide = (n, v) => page.evaluate(`(() => { const i = document.querySelectorAll(".mapsize-num")[${n}]; i.value = ${lit(v)}; i.dispatchEvent(new Event("input", { bubbles: true }));
    return { problem: document.querySelector(".mapsize-problem")?.textContent ?? null, apply: !document.querySelector(".mapsize-buttons button.primary").disabled }; })()`);
  for (const [n, v, said] of [[0, "4.5", "Tiles to add or remove are whole numbers."], [4, "-4", "Borders are whole numbers of tiles, 0 or more."], [4, "1.5", "Borders are whole numbers of tiles, 0 or more."]]) {
    const got = await typeSide(n, v);
    if (got.problem !== said || got.apply) fail(`Map Size field ${n} typed as ${v}: ${lit(got)}`);
    if (n < 4) await typeSide(n, "0");
  }
  await hands.click(".mapsize-buttons button", "Reset");
  await settled(page);
  if (differ(state(), grown).length) fail(`the refused Map Size values changed ${differ(state(), grown).join(", ")}`);
  await page.evaluate(`(() => { const i = document.querySelectorAll(".mapsize-num")[0]; i.value = "-32"; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await settled(page);
  await hands.click(".mapsize-buttons button.primary");
  await until("the question", () => page.evaluate(`window.__warned.length > 0`), 10000).catch(() => fail("the Map Size tab asked nothing"));
  const question = await page.evaluate(`window.__warned[0] ?? ""`);
  if (!/Shrink the map\? This removes 3072 tiles of terrain .* and 1 object /.test(question)) fail(`the shrink asked "${question}"`);
  if (!/checkpoint/.test(question) || !/Ctrl\+Z/.test(question)) fail(`the shrink question doesn't say how it is taken back: "${question}"`);
  await editorUp("w3:terrain-mapsize");
  const shrunk = await settledState();
  if (doodadIds().includes("LPwb")) fail("the shrink didn't remove the doodad outside (control)");
  if (!differ(grown, shrunk).includes("war3map.doo.json")) fail("the shrink didn't change the doodads (control)");
  const checkpoints = existsSync(join(root, "build", "checkpoints")) ? readdirSync(join(root, "build", "checkpoints")) : [];
  if (!checkpoints.length) fail("the shrink made no checkpoint");
  await ctrl("z", "KeyZ", 90, false);
  if (await reaches(grown, "undo of the shrink by Ctrl+Z")) {
    if (!doodadIds().includes("LPwb")) fail("the doodad cut off by the shrink isn't back after the undo");
    await ctrl("z", "KeyZ", 90, true);
    await reaches(shrunk, "redo of the shrink by Ctrl+Shift+Z");
  }
  // An edit by a tool and a resize straight after it: the rebuild of pathing, shadows and minimap still due is done first
  // (not on the new files), the undo that follows is not met by a question about files changed since, and nothing is written
  // to the old terrain afterwards (the three grids all have the size of the terrain).
  // (Through the Map Size tab, which makes no checkpoint for a larger map: a checkpoint settles the rebuild too.)
  await run("w3.terrainMapSize.edit");
  await until("the Map Size tab", () => page.evaluate(`document.querySelectorAll(".mapsize-num").length > 1`), 10000);
  await page.evaluate(`(() => { const i = document.querySelectorAll(".mapsize-num")[1]; i.value = "32"; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  await settled(page);
  await tool("place_objects", { objects: [{ id: "LPwb", x: 1500, y: 1500 }], ignoreRoom: true });
  // The rebuild is due three seconds after the edit: Apply is pressed when it is about to start.
  await sleep(2700);
  // The tool's edit brought the terrain editor forward: the Map Size tab is shown again (its typed side stays).
  await run("w3.terrainMapSize.edit");
  await until("the Map Size tab shown", () => page.evaluate(`!!document.querySelector(".mapsize-buttons button.primary")?.offsetParent`), 10000);
  await hands.click(".mapsize-buttons button.primary");
  await editorUp("w3:terrain-mapsize");
  const raced = await settledState();
  await page.evaluate(`window.__warned.length = 0`);
  await ctrl("z", "KeyZ", 90, false);
  await until("the undo after the edit", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 30000);
  await editorUp();
  const undone = await settledState();
  if ((await page.evaluate(`window.__warned.length`)) > 0) fail(`the undo straight after an edit and a resize asked: ${await page.evaluate(`window.__warned[0]`)}`);
  if (!differ(raced, undone).includes("war3map.w3e.txt")) fail("the undo after the edit and the resize changed nothing (control)");
  // Longer than the delay of the rebuild: a late one would write over the restored files.
  await sleep(5000);
  const late = differ(undone, state());
  if (late.length) fail(`files changed after the undo, by a rebuild still due from before: ${late.join(", ")}`);
  const grid = () => {
    const w3e = readMapFile(join(root, "map", "war3map.w3e.txt"), "utf8");
    const [, w, h] = /corners ([0-9]+) ([0-9]+)/.exec(w3e) ?? [];
    const wpm = readMapFile(join(root, "map", "war3map.wpm"));
    const shd = readMapFile(join(root, "map", "war3map.shd"));
    return { tiles: [Number(w) - 1, Number(h) - 1], wpm: [wpm.readUInt32LE(8), wpm.readUInt32LE(12)], shd: shd.length };
  };
  const g = grid();
  if (g.wpm[0] !== g.tiles[0] * 4 || g.wpm[1] !== g.tiles[1] * 4) fail(`the pathing map is ${g.wpm.join(" x ")} cells for a terrain of ${g.tiles.join(" x ")} tiles`);
  if (g.shd !== g.tiles[0] * 4 * g.tiles[1] * 4) fail(`the shadow map has ${g.shd} cells for a terrain of ${g.tiles.join(" x ")} tiles`);
  if (!doodadIds().includes("LPwb")) fail("the doodad placed before the resize is gone after the undo");
  // What is due after the undo changes nothing: the files were already what the rebuild makes.
  await page.evaluate(`w3.commands.execute("w3.terrain.settle")`);
  const after = differ(undone, state());
  if (after.length) fail(`the files weren't up to date after the undo: ${after.join(", ")} changed when the rebuild ran`);
  const kit = { root };
  const map = join(folder, "ResizeUndo.w3x");
  await page.evaluate(`w3.editors.saveAll()`);
  await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(kit.root)}, output: ${lit(map)} })`);
  await until("the pack", () => existsSync(map), 20000);
  const verify = spawnSync(cli, ["verify", "-q", map, ...(game ? ["--game", game] : [])], { encoding: "utf8" });
  if (verify.status !== 0 || !/1 ok(?! \(1 incomplete)/.test(verify.stdout)) fail(`verify: ${(verify.stdout + verify.stderr).trim().slice(-300)}`);
  await page.evaluate(`w3.editors.closeAll()`);
}

/** Map Size writes war3map.doo in the World Editor's version 13, as every save of the terrain view does (bug: the resize
 *  saved a version-8 file as 8, the next normal save upgraded it): a new map whose doodads file is made version 8 (one
 *  doodad, creation number 7) is grown by resize_map; the file is version 13 with the number in trailer[0], Undo Resize
 *  puts the version-8 bytes back and Redo Resize the version-13 ones. */
async function resizeDooV13(page, found) {
  const fail = (what) => found.push(`resize doo v13: ${what}`);
  await page.evaluate(`(() => { window.__dooV13Kept = { warn: w3.window.showWarning, confirm: w3.window.confirm }; w3.window.confirm = async () => true; w3.window.showWarning = async () => "Apply"; })()`);
  try {
    const tool = mcpTool(page);
    const TXT = "map/war3map.w3e.txt";
    const folder = join(work, "resize-doo-v13");
    mkdirSync(folder, { recursive: true });
    await tool("new_map", { name: "ResizeDooV13", width: 64, height: 64, folder });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)}`), 20000);
    await until("the map's editor drawn", () => page.evaluate(`!!document.querySelector(".model-stage canvas") && !!document.querySelector(".terrain-tab")`), 30000);
    await tool("save_project");
    await settled(page);
    const root = await page.evaluate(`w3.workspace.project()?.root`);
    const file = join(root, "map", "war3map.doo.json");
    await page.evaluate(`w3.editors.closeAll()`);
    await settled(page);
    // A version-8 doodads file, as a map saved before Reforged's 3.0 fields has it (the mini map's layout).
    const doo = JSON.parse(readFileSync(file, "utf8"));
    Object.assign(doo, { version: 8, skinIds: true, doodads: [{ id: "LTbr", variation: 0, position: [256, 256, 0], angle: 0, scale: [1, 1, 1], skinId: "LTbr", flags: 2, life: 100, itemTable: -1, itemSets: [], editorId: 7 }] });
    await writeMapFile(page, file, JSON.stringify(doo, null, 2));
    const v8 = readFileSync(file);
    await page.evaluate(`w3.workspace.refresh()`);
    await page.evaluate(`w3.editors.open(${lit(TXT)}, "w3.terrainViewer")`);
    await until("the editor on the version-8 file", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)} && !!document.querySelector(".model-stage canvas") && !!document.querySelector(".terrain-tab")`), 30000);
    await settled(page);
    if (!readFileSync(file).equals(v8)) { fail("opening the editor changed war3map.doo.json (control)"); return; }
    const read = () => JSON.parse(readMapFile(file, "utf8"));

    await tool("resize_map", { right: 32 });
    await until("the resized doodads file", () => !readFileSync(file).equals(v8), 30000).catch(() => {});
    await settled(page);
    const after = read();
    const d = after.doodads?.[0];
    if (after.version !== 13 || "skinIds" in after) fail(`after the resize the doodads file is version ${after.version} (skinIds ${after.skinIds}), not 13`);
    if (after.doodads?.length !== 1 || d?.id !== "LTbr" || JSON.stringify(d.trailer) !== "[7,0,0]" || d.editorId !== 0xffffffff || d.preFlags !== 0xffffffff || !Array.isArray(d.extras)) fail(`the resized doodad: ${lit(d).slice(0, 300)}`);
    const v13 = readFileSync(file);

    const run = (id) => page.evaluate(`w3.commands.execute(${lit(id)}).then(() => null, (e) => String(e))`);
    const err = await run("w3.terrainMapSize.undo");
    if (err) fail(`Undo Resize: ${err}`);
    await until("the undo", () => readFileSync(file).equals(v8), 30000).catch(() => fail(`Undo Resize left the doodads file version ${read().version}, not the version-8 bytes`));
    await until("the editor again", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)} && !!document.querySelector(".model-stage canvas")`), 30000);
    await settled(page);
    if (!readFileSync(file).equals(v8)) fail("the doodads file changed again after the undo");
    const again = await run("w3.terrainMapSize.redo");
    if (again) fail(`Redo Resize: ${again}`);
    await until("the redo", () => readFileSync(file).equals(v13), 30000).catch(() => fail(`Redo Resize left the doodads file version ${read().version}, not the resize's bytes`));
    await until("the editor again", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)} && !!document.querySelector(".model-stage canvas")`), 30000);
    await settled(page);
  } finally {
    await page.evaluate(`(() => { const k = window.__dooV13Kept; if (k) { w3.window.showWarning = k.warn; w3.window.confirm = k.confirm; } delete window.__dooV13Kept; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}

/** Undo Resize straight after a resize asks nothing (bug: "1 file has changed since (map/war3map.doo.json)" on
 *  30_Pathing_Walk): a map whose doodads file has a destructable the script creates (it drops items, so the script takes
 *  its GAME_PLACED flag off while opening sets it in memory) and a lamp without the light block its model has. The
 *  script's flags after the resize land on the file the resize wrote before its files are kept, and the reopened editor
 *  doesn't save its doodads just because the flags it was handed are the file's already: opening (and the script's flags
 *  handed to it) writes nothing. An edit after the resize is still asked about (control). */
async function resizeUndoQuiet(page, found) {
  const fail = (what) => found.push(`resize undo quiet: ${what}`);
  await page.evaluate(`(() => { window.__quietKept = { warn: w3.window.showWarning, confirm: w3.window.confirm }; window.__quietAsked = []; w3.window.confirm = async () => true; w3.window.showWarning = async (m) => { if (/^(Undo|Redo) the map resize/.test(m)) { window.__quietAsked.push(m); return "Cancel"; } return "Apply"; }; })()`);
  try {
    const tool = mcpTool(page);
    const TXT = "map/war3map.w3e.txt";
    const folder = join(work, "resize-undo-quiet");
    mkdirSync(folder, { recursive: true });
    await tool("new_map", { name: "ResizeUndoQuiet", width: 64, height: 64, folder });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)}`), 20000);
    await until("the map's editor drawn", () => page.evaluate(`!!document.querySelector(".model-stage canvas") && !!document.querySelector(".terrain-tab")`), 30000);
    await tool("save_project");
    await settled(page);
    const root = await page.evaluate(`w3.workspace.project()?.root`);
    const file = join(root, "map", "war3map.doo.json");
    await page.evaluate(`w3.editors.closeAll()`);
    await settled(page);
    const doo = JSON.parse(readFileSync(file, "utf8"));
    const placed = (id, x, y, n, more) => ({ id, variation: 0, position: [x, y, 0], angle: 0, scale: [1, 1, 1], skinId: id, flags: 0, life: 100, itemTable: -1, itemSets: [], editorId: 0xffffffff, preFlags: 0xffffffff, extras: [], trailer: [n, 0, 0], ...more });
    // The lamp post has a light in SD and in HD (saved-data-rules.md "Doodads' lights from their models").
    doo.doodads = [placed("LOlp", 256, 256, 0, { flags: 2 }), placed("LTbx", 512, 512, 1, { itemSets: [[{ id: "ratf", chance: 100 }]] })];
    await writeMapFile(page, file, JSON.stringify(doo, null, 2));
    await page.evaluate(`w3.workspace.refresh()`);
    // The script of the map as it is now (it creates the barrel), as a map saved by the World Editor has it; with no
    // editor open the file is already what it says (flags 0).
    await page.evaluate(`w3.commands.execute("w3.script.generate", { quiet: true })`);
    await settled(page);
    const before = readFileSync(file);
    const lights = () => JSON.parse(readFileSync(file, "utf8")).doodads.map((d) => `${d.id} flags ${d.flags} lights ${d.extras?.length ?? "-"}`).join(", ");
    const kept = lights();
    if (kept !== "LOlp flags 2 lights 0, LTbx flags 0 lights 0") fail(`the doodads file as the script left it, before any editor: ${kept}`);
    await page.evaluate(`w3.editors.open(${lit(TXT)}, "w3.terrainViewer")`);
    await until("the editor on the doodads", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)} && !!document.querySelector(".model-stage canvas") && !!document.querySelector(".terrain-tab")`), 30000);
    await settled(page);
    // Opening gives the barrel GAME_PLACED in memory and the lamp its light (Fix Doodads on Load, the lights the next save
    // writes), and the script's flags take the barrel's off again: the file's own, so nothing is saved.
    await page.evaluate(`w3.commands.execute("w3.script.generate", { quiet: true })`);
    await sleep(3000);
    await settled(page);
    if (!readFileSync(file).equals(before)) fail(`opening the editor wrote war3map.doo.json (a load must not write the map): ${kept} became ${lights()}`);

    await tool("resize_map", { right: 32 });
    await settled(page);
    // The script and the flags it gives are made after the resize: given time to land.
    await sleep(3000);
    await settled(page);
    const w3e = () => readFileSync(join(root, "map", "war3map.w3e.txt"), "utf8").match(/corners ([0-9]+) ([0-9]+)/)?.slice(1).join(" x ");
    if (w3e() !== "97 x 65") { fail(`the resize didn't grow the map (control): ${w3e()} corners`); return; }
    const run = (id) => page.evaluate(`w3.commands.execute(${lit(id)}).then(() => null, (e) => String(e))`);
    const err = await run("w3.terrainMapSize.undo");
    if (err) fail(`Undo Resize: ${err}`);
    const asked = await page.evaluate(`window.__quietAsked.splice(0)`);
    if (asked.length) fail(`Undo Resize straight after the resize asked: ${asked[0]}`);
    else await until("the undo", () => readFileSync(file).equals(before), 30000).catch(() => fail("Undo Resize didn't put war3map.doo.json back"));
    await until("the editor again", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)} && !!document.querySelector(".model-stage canvas")`), 30000);
    await settled(page);
    const again = await run("w3.terrainMapSize.redo");
    if (again) fail(`Redo Resize: ${again}`);
    if ((await page.evaluate(`window.__quietAsked.splice(0)`)).length) fail("Redo Resize straight after the undo asked");
    await until("the editor again", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)} && !!document.querySelector(".model-stage canvas")`), 30000);
    await settled(page);
    // Control: a real edit after the resize is asked about, and No leaves it.
    await tool("place_objects", { objects: [{ id: "LPwb", x: 1024, y: 1024 }], ignoreRoom: true });
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    const edited = readFileSync(file);
    await run("w3.terrainMapSize.undo");
    const control = await page.evaluate(`window.__quietAsked.splice(0)`);
    if (!control.some((m) => m.includes("war3map.doo.json"))) fail(`an edit after the resize wasn't asked about by Undo Resize (control): ${lit(control)}`);
    await settled(page);
    if (!readFileSync(file).equals(edited)) fail("Cancel on the question still changed war3map.doo.json (control)");
  } finally {
    await page.evaluate(`(() => { const k = window.__quietKept; if (k) { w3.window.showWarning = k.warn; w3.window.confirm = k.confirm; } delete window.__quietKept; delete window.__quietAsked; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}

/** Map Size at its limits, through the real apply path (resize_map): a 64 × 64 map grown to 480 × 480 and cut to 32 × 32 has
 *  that size in the terrain, shadows, pathing, camera bounds and playable area, saved and reopened it is the same, and it
 *  packs; 481, 31, 484, 28 (past a limit or off the step of 4) and an edge past ±32256 are refused with every file as it was. */
async function resizeLimits(page, found) {
  try {
  const fail = (what) => found.push(`resize limits: ${what}`);
  await page.evaluate(`(() => { window.__limitsKept = { warn: w3.window.showWarning, confirm: w3.window.confirm }; w3.window.confirm = async () => true; w3.window.showWarning = async () => "Apply"; })()`);
  try {
  const tool = mcpTool(page);
  const folder = join(work, "resize-limits");
  mkdirSync(folder, { recursive: true });
  await tool("new_map", { name: "ResizeLimits", width: 64, height: 64, folder });
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
  const root = await page.evaluate(`w3.workspace.project()?.root`);
  const state = () => snapshot(join(root, "map"));
  const differ = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k));
  const editorUp = async () => {
    await until("the editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt" && !!document.querySelector(".model-stage canvas") && !!document.querySelector(".terrain-tab")`), 30000);
    await settled(page);
  };
  const read = (f) => readMapFile(join(root, "map", f));
  /** The files of the map say `size` tiles each way, with the border `border` (left, right, bottom, top). */
  const sizes = (size, border, label) => {
    const [, w, h] = /corners ([0-9]+) ([0-9]+)/.exec(read("war3map.w3e.txt").toString("utf8")) ?? [];
    if (Number(w) !== size + 1 || Number(h) !== size + 1) fail(`${label}: the terrain has ${Number(w) - 1} × ${Number(h) - 1} tiles, not ${size}`);
    const wpm = read("war3map.wpm");
    if (wpm.readUInt32LE(8) !== size * 4 || wpm.readUInt32LE(12) !== size * 4) fail(`${label}: the pathing map is ${wpm.readUInt32LE(8)} x ${wpm.readUInt32LE(12)}, not ${size * 4}`);
    if (read("war3map.shd").length !== size * size * 16) fail(`${label}: the shadow map has ${read("war3map.shd").length} cells, not ${size * size * 16}`);
    const i = JSON.parse(read("war3map.w3i.json").toString("utf8"));
    const pw = size - border[0] - border[1], ph = size - border[2] - border[3];
    if (i.playableWidth !== pw || i.playableHeight !== ph) fail(`${label}: the playable area is ${i.playableWidth} × ${i.playableHeight}, not ${pw} × ${ph}`);
    const [l, b, r, t] = i.cameraBounds;
    if (r - l !== (pw - 8) * 128 || t - b !== (ph - 4) * 128) fail(`${label}: the camera bounds span ${r - l} × ${t - b}, not ${(pw - 8) * 128} × ${(ph - 4) * 128}`);
    if (JSON.stringify(i.cameraComplements) !== JSON.stringify(border)) fail(`${label}: the border is ${lit(i.cameraComplements)}`);
    if (!Array.isArray(JSON.parse(read("war3map.doo.json").toString("utf8")).doodads)) fail(`${label}: the doodad file has no list`);
  };
  const border = () => JSON.parse(read("war3map.w3i.json").toString("utf8")).cameraComplements;
  const refused = async (change, label) => {
    const before = state();
    const err = await tool("resize_map", change).then(() => null, (e) => String(e.message ?? e));
    if (!err) fail(`${label} wasn't refused`);
    else if (!/must be|multiple|changes nothing|past ±32256/.test(err)) fail(`${label} was refused with "${err}"`);
    await settled(page);
    const moved = differ(before, state());
    if (moved.length) fail(`${label} was refused but changed ${moved.join(", ")}`);
  };
  const reopened = async (label) => {
    await tool("save_project");
    await settled(page);
    const saved = state();
    await page.evaluate(`w3.editors.closeAll()`);
    await settled(page);
    await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
    await editorUp();
    const moved = differ(saved, state());
    if (moved.length) fail(`${label}: reopening the map changed ${moved.join(", ")}`);
  };

  // Both sides, so the size, not the coordinate limit, is what refuses them.
  await refused({ left: 209, right: 208 }, "481 tiles");
  // Past the coordinate limit (±32256): refused, not cut to it as the World Editor does (resize.ts coordProblem).
  await refused({ right: 224 }, "growth past ±32256");
  await refused({ left: 210, right: 210 }, "484 tiles");
  await refused({ top: -33 }, "31 tiles");
  await refused({ top: -36 }, "28 tiles");
  await refused({ left: 210, right: 210, bottom: -36 }, "a 484 × 28 map");

  const grown = await tool("resize_map", { left: 208, right: 208, bottom: 208, top: 208 });
  const g = typeof grown === "string" ? JSON.parse(grown) : grown;
  await editorUp();
  if (g.width !== 480 || g.height !== 480) fail(`resize_map answered ${g.width} × ${g.height} for 480`);
  sizes(480, border(), "480 × 480");
  await reopened("480 × 480");
  sizes(480, border(), "480 × 480 reopened");
  const map = join(folder, "ResizeLimits.w3x");
  await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(root)}, output: ${lit(map)} })`);
  await until("the pack", () => existsSync(map), 60000);
  const verify = spawnSync(cli, ["verify", "-q", map, ...(game ? ["--game", game] : [])], { encoding: "utf8" });
  if (verify.status !== 0 || !/1 ok(?! \(1 incomplete)/.test(verify.stdout)) fail(`verify of the 480 map: ${(verify.stdout + verify.stderr).trim().slice(-300)}`);
  await refused({ left: 2, right: 2 }, "484 tiles from 480");
  await refused({ left: 1 }, "481 tiles from 480");

  await tool("resize_map", { left: -224, right: -224, bottom: -224, top: -224, border: [0, 0, 0, 0] });
  await editorUp();
  sizes(32, [0, 0, 0, 0], "32 × 32");
  await reopened("32 × 32");
  sizes(32, [0, 0, 0, 0], "32 × 32 reopened");
  await refused({ right: -4 }, "28 tiles from 32");
  await refused({ top: -1 }, "31 tiles from 32");
  } finally {
    await page.evaluate(`(() => { const k = window.__limitsKept; if (k) { w3.window.showWarning = k.warn; w3.window.confirm = k.confirm; } delete window.__limitsKept; })()`).catch(() => {});
  }
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** Map Size with saves whose shadow update is refused (the doodad's model can't be read: war3map.shd is left as it is):
 *  the terrain, war3map.shd and war3map.wpm say the same size after the save the resize makes first, after the resize,
 *  and after a refused save straight after it. */
async function resizeRefusedShadows(page, found) {
  const fail = (what) => found.push(`resize refused shadows: ${what}`);
  await page.evaluate(`(() => { window.__refusedKept = { warn: w3.window.showWarning, confirm: w3.window.confirm }; window.__refusedWarned = []; w3.window.confirm = async () => true; w3.window.showWarning = async (m) => { window.__refusedWarned.push(String(m)); return "Apply"; }; })()`);
  try {
    const tool = mcpTool(page);
    const folder = join(work, "resize-refused-shadows");
    mkdirSync(folder, { recursive: true });
    await tool("new_map", { name: "ResizeRefusedShadows", width: 64, height: 64, folder });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    const root = await page.evaluate(`w3.workspace.project()?.root`);
    const read = (f) => readMapFile(join(root, "map", f));
    const editorUp = async () => {
      await until("the editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt" && !!document.querySelector(".model-stage canvas") && !!document.querySelector(".terrain-tab")`), 30000);
      await settled(page);
    };
    /** The terrain, shadow map and pathing map all say `w` × `h` tiles. */
    const sizes = (w, h, label) => {
      const [, cw, ch] = /corners ([0-9]+) ([0-9]+)/.exec(read("war3map.w3e.txt").toString("utf8")) ?? [];
      if (Number(cw) !== w + 1 || Number(ch) !== h + 1) fail(`${label}: the terrain has ${Number(cw) - 1} × ${Number(ch) - 1} tiles, not ${w} × ${h}`);
      const shd = read("war3map.shd").length;
      if (shd !== w * h * 16) fail(`${label}: the shadow map has ${shd} cells, not ${w * h * 16} (${w} × ${h} tiles)`);
      const wpm = read("war3map.wpm");
      if (wpm.readUInt32LE(8) !== w * 4 || wpm.readUInt32LE(12) !== h * 4) fail(`${label}: the pathing map is ${wpm.readUInt32LE(8)} × ${wpm.readUInt32LE(12)}, not ${w * 4} × ${h * 4}`);
    };
    const takeWarnings = () => page.evaluate(`window.__refusedWarned.splice(0)`);
    const refusedShadows = async (label) => {
      const said = await takeWarnings();
      if (!said.some((m) => /war3map\.shd.*left as it is/.test(m))) fail(`${label}: the shadow update wasn't refused (control): ${lit(said)}`);
    };
    const save = async () => { await settled(page); await page.evaluate(`w3.editors.saveAll()`); await settled(page); };
    const raise = (left) => tool("sculpt_terrain", { mode: "raise", amount: 256, left, bottom: -256, right: left + 256, top: 256 });

    // A doodad that bakes a shadow (rib bones, shadow=1 in its skin), with a model that isn't there: every save's shadow
    // update is refused.
    const id = JSON.parse(await tool("create_object", { kind: "doodads", base: "LOrb" })).id;
    await tool("set_object_fields", { kind: "doodads", id, changes: [{ field: "dfil", value: "NoSuchShadowModel.mdl" }] });
    await tool("place_objects", { objects: [{ id, x: 0, y: 0 }] });
    await raise(-1024);
    await save();
    await refusedShadows("the first save");
    sizes(64, 64, "before the resize");

    // An unsaved edit: the resize saves it first (refused again), then grows the map.
    await raise(-512);
    await takeWarnings();
    await tool("resize_map", { right: 32 });
    await editorUp();
    await refusedShadows("the save the resize makes first");
    sizes(96, 64, "after the resize");

    // The save straight after the resize, refused too.
    await raise(512);
    await save();
    await refusedShadows("the save after the resize");
    sizes(96, 64, "after the refused save after the resize");
  } finally {
    await page.evaluate(`(() => { const k = window.__refusedKept; if (k) { w3.window.showWarning = k.warn; w3.window.confirm = k.confirm; } delete window.__refusedKept; delete window.__refusedWarned; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}

/** Map Size with a file it must rewrite there but unreadable (a folder in place of war3map.shd, a war3map.w3r the codec
 *  can't decode): refused, by the MCP tool and with a message from the Map Size tab, and every file of the map as it was.
 *  An unreadable file taken for absent was left at the old size in the resized map. With the files fixed it resizes (control). */
// A map info (war3map.w3i) that is there but can't be read refuses a tileset change before anything is written.
async function tilesetUnreadable(page, found) {
  const fail = (what) => found.push(`tileset unreadable: ${what}`);
  await page.evaluate(`(() => { window.__tsKept = { confirm: w3.window.confirm }; w3.window.confirm = async () => true; })()`);
  try {
    const tool = mcpTool(page);
    const folder = join(work, "tileset-unreadable");
    mkdirSync(folder, { recursive: true });
    await tool("new_map", { name: "TilesetUnreadable", width: 64, height: 64, folder });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    await until("the map's editor drawn", () => page.evaluate(`!!document.querySelector(".model-stage canvas") && !!document.querySelector(".terrain-tab")`), 30000);
    await tool("save_project");
    await settled(page);
    const root = await page.evaluate(`w3.workspace.project()?.root`);
    const map = join(root, "map");
    const w3iPath = join(map, "war3map.w3i.json");
    if (!existsSync(w3iPath)) return fail("the new map has no war3map.w3i.json (control)");
    const good = readFileSync(w3iPath);
    const tilesetNow = async () => JSON.parse(await tool("terrain_info")).tileset;
    const current = await tilesetNow();
    if (typeof current !== "string") return fail(`terrain_info gave no tileset (control): ${current}`);
    const other = ["L", "A"].find((t) => t !== current) ?? "A";
    // Kept raw, with bytes the codec can't decode (the checkpoint taken before a change doesn't read it).
    const rawPath = join(map, "war3map.w3i");
    rmSync(w3iPath);
    writeFileSync(rawPath, Buffer.from("not a map info"));
    await page.evaluate(`w3.workspace.refresh()`);
    const bad = snapshot(map);
    const err = await tool("set_tileset", { tileset: other }).then(() => null, (e) => String(e.message ?? e));
    if (!err || !/war3map\.w3i can't be read/.test(err)) fail(`the tileset change by the tool wasn't refused as unreadable: ${err}`);
    await settled(page);
    const inEditor = await tilesetNow();
    if (inEditor !== current) fail(`the refused change left the editor's tileset at ${inEditor}, not ${current}`);
    const after = snapshot(map);
    const moved = [...new Set([...bad.keys(), ...after.keys()])].filter((k) => bad.get(k) !== after.get(k));
    if (moved.length) fail(`the refused tileset change changed ${moved.join(", ")}`);
    // Control: with the file readable again the same change goes through.
    if (!readFileSync(rawPath).equals(Buffer.from("not a map info"))) fail("the unreadable war3map.w3i was changed");
    rmSync(rawPath);
    writeFileSync(w3iPath, good);
    await page.evaluate(`w3.workspace.refresh()`);
    await tool("set_tileset", { tileset: other }).catch((e) => fail(`the change with a readable file failed: ${e.message ?? e}`));
    await settled(page);
    if (!new RegExp(`"tileset": ?"${other}"`).test(readFileSync(w3iPath, "utf8"))) fail("the control change didn't reach war3map.w3i");
  } finally {
    await page.evaluate(`(() => { const k = window.__tsKept; if (k) w3.window.confirm = k.confirm; delete window.__tsKept; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}

async function resizeUnreadable(page, found) {
  const fail = (what) => found.push(`resize unreadable: ${what}`);
  await page.evaluate(`(() => { window.__unreadKept = { warn: w3.window.showWarning, confirm: w3.window.confirm }; w3.window.confirm = async () => true; w3.window.showWarning = async () => "Apply"; })()`);
  try {
    const tool = mcpTool(page), hands = new Hands(page);
    const run = (id) => page.evaluate(`w3.commands.execute(${lit(id)}).then(() => null, (e) => String(e))`);
    const folder = join(work, "resize-unreadable");
    mkdirSync(folder, { recursive: true });
    await tool("new_map", { name: "ResizeUnreadable", width: 64, height: 64, folder });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    await until("the map's editor drawn", () => page.evaluate(`!!document.querySelector(".model-stage canvas") && !!document.querySelector(".terrain-tab")`), 30000);
    await tool("save_project");
    await settled(page);
    const root = await page.evaluate(`w3.workspace.project()?.root`);
    const map = join(root, "map");
    // A folder counts as one entry: its name with a slash (snapshot walks into it and would see nothing for an empty one).
    const state = () => new Map([...snapshot(map), ...readdirSync(map).filter((n) => statSync(join(map, n)).isDirectory()).map((n) => [`${n}/`, "folder"])]);
    const differ = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k));
    const toasts = () => page.evaluate(`[...document.querySelectorAll(".notification, .toast")].map((e) => e.textContent).join(" | ")`);
    const refused = async (pattern, label) => {
      const before = state();
      const err = await tool("resize_map", { right: 32 }).then(() => null, (e) => String(e.message ?? e));
      if (!err) fail(`${label}: the resize by the tool wasn't refused`);
      // (A regions file that isn't JSON stops the checkpoint before the resize: "Nothing changed: the checkpoint failed".)
      else if (!pattern.test(err) || !/Nothing (was )?changed/.test(err)) fail(`${label}: the resize was refused with "${err}"`);
      await settled(page);
      const moved = differ(before, state());
      if (moved.length) fail(`${label}: the refused resize changed ${moved.join(", ")}`);
      // The same by the Map Size tab: its message says why.
      await page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);
      await run("w3.terrainMapSize.edit");
      await until("the Map Size tab", () => page.evaluate(`document.querySelectorAll(".mapsize-num").length > 1`), 10000);
      await page.evaluate(`(() => { const i = document.querySelectorAll(".mapsize-num")[1]; i.value = "32"; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
      await settled(page);
      await hands.click(".mapsize-buttons button.primary");
      await until(`${label}: the Map Size tab's message`, async () => pattern.test(await toasts()), 15000).catch(async () => fail(`${label}: the Map Size tab said "${(await toasts()).slice(0, 300)}"`));
      await settled(page);
      const tabMoved = differ(before, state());
      if (tabMoved.length) fail(`${label}: the resize refused by the Map Size tab changed ${tabMoved.join(", ")}`);
      // The Map Size tab is the active one now; the terrain editor stays open behind it.
      if (!["map/war3map.w3e.txt", "w3:terrain-mapsize"].includes(await page.evaluate(`w3.editors.activePath()`)) || !(await page.evaluate(`!!document.querySelector(".terrain-tab")`))) fail(`${label}: the terrain editor isn't open after the refusal`);
    };

    // war3map.shd: a folder in its place (unreadable on every system; not a file the project lists).
    // The split layout keeps it in build/derived/ (read by its map/ name).
    const shdPath = join(dirname(map), "build", "derived", "war3map.shd");
    const shd = readFileSync(shdPath);
    rmSync(shdPath);
    mkdirSync(shdPath);
    await refused(/war3map\.shd can't be read/, "a folder for war3map.shd");
    if (!statSync(shdPath).isDirectory()) fail("the folder in place of war3map.shd is gone after the refusal");
    rmSync(shdPath, { recursive: true });
    writeFileSync(shdPath, shd);

    // The regions (in the split layout map/terrain/main/regions.json, read as war3map.w3r.json) not JSON.
    const w3rJson = join(map, "terrain", "main", "regions.json");
    const regions = existsSync(w3rJson) ? readDiskFile(w3rJson) : null;
    if (!regions) fail("the new map has no map/terrain/main/regions.json (control)");
    else {
      writeFileSync(w3rJson, Buffer.from("not a region file"));
      await page.evaluate(`w3.workspace.refresh()`);
      await refused(/war3map\.w3r|regions\.json/, "an undecodable regions file");
      writeFileSync(w3rJson, regions);
      await page.evaluate(`w3.workspace.refresh()`);
    }

    // war3map.w3c, which the resize rewrites since it removes the cameras outside the new camera bounds: the same.
    const w3cJson = join(map, "war3map.w3c.json"), w3c = join(map, "war3map.w3c");
    const cameras = existsSync(w3cJson) ? readFileSync(w3cJson) : null;
    if (!cameras) fail("the new map has no war3map.w3c.json (control)");
    else {
      rmSync(w3cJson);
      writeFileSync(w3c, Buffer.from("not a camera file"));
      await page.evaluate(`w3.workspace.refresh()`);
      await refused(/war3map\.w3c can't be read/, "an undecodable war3map.w3c");
      rmSync(w3c);
      writeFileSync(w3cJson, cameras);
      await page.evaluate(`w3.workspace.refresh()`);
    }

    // The doodads' data and the pathing overrides, which the resized pathing and shadows are made from.
    const w3d = join(map, "war3map.w3d"), overrides = join(map, "terrain", "main", "pathing.txt");
    if (existsSync(w3d) || existsSync(`${w3d}.json`) || existsSync(overrides)) fail("the new map has doodad data or pathing overrides already (control)");
    const broken = async (path, text, then) => {
      writeFileSync(path, text);
      await page.evaluate(`w3.workspace.refresh()`);
      await then();
      if (!existsSync(path) || readFileSync(path, "utf8") !== text) fail(`the broken ${path} was changed`);
      rmSync(path);
      await page.evaluate(`w3.workspace.refresh()`);
    };
    await broken(w3d, "not doodad data", () => refused(/war3map\.w3d can't be read/, "an undecodable war3map.w3d"));
    await broken(overrides, "garbage\n", () => refused(/pathing\.(json|txt)/, "a broken pathing.txt"));

    // A terrain save with the doodads' data broken: the ground is saved, pathing and shadows stay, and that is said.
    const derivedFiles = () => ["war3map.wpm", "war3map.shd"].map((n) => readMapFile(join(map, n)).toString("base64")).join();
    const ground = () => readMapFile(join(map, "war3map.w3e.txt")).toString("utf8");
    const dirty = () => page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`);
    // Cliff +1 by mouse, `dx` pixels beside the middle (an AI tool's edit is in the files at once).
    const edit = async (dx) => {
      await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
      await settled(page);
      await page.evaluate(`[...document.querySelectorAll(".terrain-tab")].find((b) => b.textContent.trim() === "Terrain")?.click()`);
      await settled(page);
      await page.evaluate(`document.querySelector('button.tool-button[title^="+1:"]').click()`);
      const c = await hands.where(".model-stage canvas");
      await hands.mouse("mouseMoved", c.x + dx, c.y);
      await hands.mouse("mousePressed", c.x + dx, c.y, 1);
      await hands.mouse("mouseReleased", c.x + dx, c.y);
      await until("the stroke", dirty, 10000).catch(() => fail("the edit left nothing to save (control)"));
      await settled(page);
      await page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);
    };
    // By its key: what a refused save says is part of it.
    const save = async () => { await page.evaluate(`document.querySelector(".model-stage canvas").focus()`); await hands.key("s", "KeyS", 83, 2); await settled(page); };
    await edit(-150);
    await broken(w3d, "not doodad data", async () => {
      const derivedWas = derivedFiles(), groundWas = ground();
      await save();
      await until("the save's word on war3map.w3d", async () => /war3map\.w3d can't be read/.test(await toasts()), 15000).catch(async () => fail(`a save with a broken war3map.w3d said "${(await toasts()).slice(0, 300)}"`));
      if (ground() === groundWas || (await dirty())) fail("a save with a broken war3map.w3d didn't save the ground");
      if (derivedFiles() !== derivedWas) fail("a save with a broken war3map.w3d wrote pathing or shadows without it");
    });
    // With the map info broken nothing is saved, and the edit stays unsaved; readable again, all of it is.
    await edit(150);
    const w3iPath = join(map, "war3map.w3i.json"), info = readFileSync(w3iPath), derivedWas = derivedFiles(), groundWas = ground();
    rmSync(w3iPath);
    await broken(join(map, "war3map.w3i"), "not a map info", async () => {
      await save();
      await until("the save's word on war3map.w3i", async () => /Not saved: .*war3map\.w3i/.test(await toasts()), 15000).catch(async () => fail(`a save with a broken war3map.w3i said "${(await toasts()).slice(0, 300)}"`));
      if (ground() !== groundWas || derivedFiles() !== derivedWas) fail("a save with a broken war3map.w3i wrote files");
      if (!(await dirty())) fail("a save refused for a broken war3map.w3i left the edit marked as saved");
    });
    writeFileSync(w3iPath, info);
    await page.evaluate(`w3.workspace.refresh()`);
    await save();
    if (ground() === groundWas || derivedFiles() === derivedWas || (await dirty())) fail("the save with readable files didn't write the ground and its pathing (control)");

    // Control: the same resize with the files readable again goes through, the shadow map with the new size.
    await tool("resize_map", { right: 32 }).catch((e) => fail(`the resize with readable files failed: ${e.message ?? e}`));
    await until("the editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt" && !!document.querySelector(".model-stage canvas") && !!document.querySelector(".terrain-tab")`), 30000);
    await settled(page);
    if (readFileSync(shdPath).length !== 96 * 64 * 16) fail(`the control resize left the shadow map at ${readFileSync(shdPath).length} cells, not ${96 * 64 * 16}`);
  } finally {
    await page.evaluate(`(() => { const k = window.__unreadKept; if (k) { w3.window.showWarning = k.warn; w3.window.confirm = k.confirm; } delete window.__unreadKept; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}

/** A new map's terrain is split into subterrains (map/terrain/, one subterrain main) and opens, edits, saves and reloads
 *  as a flat one: the terrain editor works on map/war3map.w3e.txt, which the backend assembles from the subterrains and
 *  slices back into them (crates/backend flatview.rs). Resize Subterrain refuses a layout it can't keep and says why
 *  (nothing written); New and Rename Subterrain cut main into a 2×2 grid; a paint in the north-east writes only that
 *  subterrain's terrain.txt. Merge Subterrains and Split Terrain into Subterrains aren't in the palette any more. */
async function subterrains(page, found) {
  const fail = (what) => found.push(`subterrains: ${what}`);
  // The AI tool's new map asks first: answered yes.
  await page.evaluate(`(() => { window.__subKept = w3.window.confirm; w3.window.confirm = async () => true; })()`);
  try {
    const tool = mcpTool(page);
    const folder = join(work, "subterrains");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    await tool("new_map", { name: "Subterrains", width: 64, height: 64, folder });
    const editorUp = () => until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt" && !!document.querySelector(".model-stage canvas") && !!document.querySelector(".terrain-tab")`), 30000);
    await editorUp();
    await tool("save_project");
    await settled(page);
    const root = await page.evaluate(`w3.workspace.project()?.root`);
    const map = join(root, "map");
    // What a save writes besides the terrain (pathing, shadows, minimap, script) isn't the point here.
    const derived = /^(war3map\.(wpm|shd|mmp|mmp\.json|j|lua)|war3mapMap\.blp)$/;
    const differ = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k) && !derived.test(k)).sort();
    const run = (id, arg) => page.evaluate(`w3.commands.execute(${lit(id)}, ${lit(arg)}).then(() => null, (e) => String(e?.message ?? e))`);
    const toasts = () => page.evaluate(`[...document.querySelectorAll(".notification, .toast")].map((e) => e.textContent).join(" | ")`);

    // A new map has the split layout already: one subterrain main over the canvas.
    {
      const made = JSON.parse(readFileSync(join(map, "terrain", "terrain.json"), "utf8"));
      if (lit(made.subterrains.map((s) => [s.name, s.x, s.y, s.w, s.h])) !== lit([["main", 0, 0, 65, 65]])) fail(`the new map's subterrains are ${lit(made.subterrains)}, not main over the 65×65 corners`);
    }
    // A resize that leaves corners outside every rectangle that aren't all alike (the border): refused, said, nothing written.
    let before = snapshot(map);
    const refused = await run("w3.terrainLayout.resizeSubterrain", { name: "main", rect: "0,0,10,10", quiet: true });
    if (!refused || !/would be lost/.test(refused) || !/Nothing was changed/.test(refused)) fail(`the resize leaving the border out was refused with ${lit(refused)}`);
    await until("the refusal's message", async () => /would be lost/.test(await toasts()), 10000).catch(async () => fail(`no message said why the resize was refused: ${(await toasts()).slice(0, 300)}`));
    if (differ(before, snapshot(map)).length) fail(`the refused resize changed ${differ(before, snapshot(map)).join(", ")}`);
    // The error message stays until closed: it would lie over the views of the checks after this one.
    await page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);

    // Cut into 2×2 by the Subterrains commands (as `w3proj terrain split`'s 2x2 grid: sw, se, nw, ne): each new one takes
    // a whole side of the one it lies in; main, left in the south-west, becomes sw.
    for (const [id, arg] of [
      ["w3.terrainLayout.newSubterrain", { name: "se", rect: "32,0,33,65" }],
      ["w3.terrainLayout.newSubterrain", { name: "ne", rect: "32,32,33,33" }],
      ["w3.terrainLayout.newSubterrain", { name: "nw", rect: "0,32,32,33" }],
      ["w3.terrainLayout.renameSubterrain", { name: "main", to: "sw" }],
    ]) {
      const said = await run(id, { ...arg, quiet: true });
      if (said) fail(`${id} ${lit(arg)} failed: ${said}`);
      await settled(page);
    }
    {
      const grid = JSON.parse(readFileSync(join(map, "terrain", "terrain.json"), "utf8")).subterrains.map((s) => [s.name, s.x, s.y, s.w, s.h]).sort();
      const want = [["ne", 32, 32, 33, 33], ["nw", 0, 32, 32, 33], ["se", 32, 0, 33, 32], ["sw", 0, 0, 32, 32]];
      if (lit(grid) !== lit(want)) fail(`the cut gave ${lit(grid)}, not ${lit(want)}`);
    }
    // The editor the commands opened again is at rest with its minimap panel drawn (the reload showed it black). The
    // panel as a new view has it (a check before may have left it off: plainGridView).
    await page.evaluate(`w3.settings.set("terrain.minimap.panel", undefined, "user")`);
    await editorUp().catch(() => fail("the terrain editor isn't open again after the cut"));
    await settled(page);
    {
      const lit_ = await page.evaluate(`(() => { const c = document.querySelector(".terrain-minimap-canvas"); if (!c || c.closest("[hidden]")) return -1;
        const d = c.getContext("2d").getImageData(10, 10, c.width - 20, c.height - 20).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 30) n++; return n; })()`);
      if (lit_ === -1) fail(`after the cut there is no shown minimap panel to check (terrain.minimap.panel ${lit(await page.evaluate(`w3.settings.get("terrain.minimap.panel")`))}, active ${await page.evaluate(`w3.editors.activePath()`)}, panels ${await page.evaluate(`document.querySelectorAll(".terrain-minimap-canvas").length`)})`);
      else if (lit_ < 100) fail(`after the split's reload and settled() the minimap panel is black (${lit_} lit pixels)`);
    }
    for (const f of ["terrain/terrain.json", "terrain/ne/terrain.txt", "terrain/sw/units.json", "terrain/nw/doodads.json", "terrain/se/regions.json"]) {
      if (!existsSync(join(map, f))) fail(`the split wrote no map/${f}`);
    }
    for (const f of ["war3map.w3e.txt", "war3map.doo.json", "war3mapUnits.doo.json", "war3map.w3r.json"]) if (existsSync(join(map, f))) fail(`map/${f} is still on disk after the split`);

    // The split project opened again: the terrain editor, a paint in the north-east subterrain, saved.
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); await w3.editors.open("map/war3map.w3e.txt"); })()`);
    await editorUp();
    await settled(page);
    const layout = JSON.parse(readFileSync(join(map, "terrain", "terrain.json"), "utf8"));
    const ne = layout.subterrains.find((s) => s.name === "ne");
    const at = (c, i) => layout.offset[i] + 128 * c;
    // A unit placed in the south-west and one in the north-east subterrain (the AI tool, as the palette would): numbered
    // from each one's idRange (lib/terrain/creationids.ts), saved into each one's units.json.
    {
      const sw = layout.subterrains.find((s) => s.name === "sw");
      const centre = (s) => ({ x: at(s.x + Math.floor(s.w / 2), 0), y: at(s.y + Math.floor(s.h / 2), 1) });
      const unitsOf = (s) => JSON.parse(readFileSync(join(map, "terrain", s.folder, "units.json"), "utf8")).units.map((u) => u.editorId);
      const had = { sw: unitsOf(sw), ne: unitsOf(ne) };
      for (const s of [sw, ne]) await tool("place_objects", { objects: [{ id: "hfoo", ...centre(s), player: 1 }], ignoreRoom: true });
      await tool("save_project");
      await settled(page);
      for (const s of [sw, ne]) {
        const added = unitsOf(s).filter((n) => !had[s.name].includes(n));
        const [lo, hi] = s.idRange;
        if (added.length !== 1 || !(added[0] >= lo && added[0] <= hi)) fail(`the unit placed in ${s.name} got ${lit(added)}, not one number from its idRange ${lo}–${hi}`);
      }
      if (existsSync(join(map, "war3mapUnits.doo.json"))) fail("the units' save wrote a flat map/war3mapUnits.doo.json next to the subterrains");
      const checked = await page.evaluate(`w3.commands.execute("w3.terrainLayout.checkIds", { quiet: true }).then((r) => ({ errors: r.errors, numbers: r.numbers }), (e) => String(e?.message ?? e))`);
      if (typeof checked === "string" || checked.errors || checked.numbers < 2) fail(`Check Terrain IDs after placing gave ${lit(checked)}`);
    }
    // A tile the map has already: terrain.json (the palette) stays as it is.
    const tile = layout.ground[layout.ground.length > 1 ? 1 : 0];
    before = snapshot(map);
    const assembledBefore = await page.evaluate(`w3.workspace.readText("map/war3map.w3e.txt")`);
    await tool("paint_terrain", { tile, left: at(ne.x + 4, 0), bottom: at(ne.y + 4, 1), right: at(ne.x + 12, 0), top: at(ne.y + 12, 1) });
    await tool("save_project");
    await settled(page);
    const written = differ(before, snapshot(map));
    if (lit(written) !== lit(["terrain/ne/terrain.txt"])) fail(`the paint in the north-east saved ${written.join(", ") || "nothing"}, not map/terrain/ne/terrain.txt alone`);
    if (existsSync(join(map, "war3map.w3e.txt"))) fail("the save wrote a flat map/war3map.w3e.txt next to the subterrains");
    // What the merge below must give back (the stage-4 paints change it again).
    let assembled = await page.evaluate(`w3.workspace.readText("map/war3map.w3e.txt")`);
    if (assembled === assembledBefore) fail("the assembled terrain didn't change with the paint");
    if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("the terrain editor is still unsaved after the save");

    // Reloaded: the editor opens on what was saved, with nothing changed by the reload.
    before = snapshot(map);
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); await w3.editors.open("map/war3map.w3e.txt"); })()`);
    await editorUp();
    await settled(page);
    if (await page.evaluate(`w3.workspace.readText("map/war3map.w3e.txt")`) !== assembled) fail("after the reload the terrain isn't the one saved");
    if (differ(before, snapshot(map)).length) fail(`the reload changed ${differ(before, snapshot(map)).join(", ")}`);
    if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("the reloaded terrain editor has unsaved changes it didn't make");

    // Stage 3: pathing painted in the split project with the Pathing brush in the middle of the map (where the four
    // subterrains meet) goes into the subterrains' pathing.txt, not .w3proj/pathing.json; the save's derived files go
    // into build/derived/ (git-ignored), none into map/; the project packs, by the app and by `w3proj pack` without a
    // flag, with the painted cell blocked in the map's pathing.
    {
      const store = join(root, "build", "derived");
      const hands = new Hands(page);
      await page.evaluate(`[...document.querySelectorAll(".terrain-tab")].find((b) => b.textContent === "Pathing").click()`);
      await until("the Pathing tab", () => page.evaluate(`document.querySelector(".terrain-tab.on")?.textContent === "Pathing"`), 5000);
      const overridden = () => page.evaluate(`[...document.querySelectorAll(".pathing-bar .muted")].map((e) => e.textContent).join("")`);
      await until("the pathing overlay", async () => /cells overridden/.test(await overridden()), 20000);
      await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get("map/war3map.w3e.txt")?.look(0, 0))()`);
      await settled(page);
      const c = await hands.where(".model-stage canvas");
      await hands.mouse("mouseMoved", c.x, c.y);
      await hands.click(".model-stage canvas");
      await until("the stroke's cells", async () => /^[1-9]\d* cells/.test(await overridden()), 10000).catch(async () => fail(`the stroke made no overrides (${await overridden()})`));
      const shown = Number((await overridden()).match(/^(\d+)/)?.[1] ?? 0);
      await page.evaluate(`w3.editors.saveAll()`);
      await settled(page);
      if (existsSync(join(root, ".w3proj", "pathing.json"))) fail("the Pathing save wrote .w3proj/pathing.json in a split project");
      const owners = layout.subterrains.filter((s) => existsSync(join(map, "terrain", s.folder, "pathing.txt"))).map((s) => s.name);
      if (owners.length < 2) fail(`a stroke over the seams wrote pathing.txt in ${lit(owners)}, not in the subterrains it touched`);
      const assembledPathing = await page.evaluate(`w3.workspace.readText(".w3proj/pathing.json").then((t) => JSON.parse(t).cells.length, (e) => String(e))`);
      if (assembledPathing !== shown) fail(`the subterrains' pathing.txt read back as ${lit(assembledPathing)} overrides, the tool showed ${shown}`);
      for (const f of ["war3map.wpm", "war3map.shd", "war3mapMap.blp"]) {
        if (!existsSync(join(store, f))) fail(`the save left no build/derived/${f}`);
        if (existsSync(join(map, f))) fail(`the save wrote map/${f} in a split project`);
      }
      if (!/^build\/$/m.test(readFileSync(join(root, ".gitignore"), "utf8"))) fail(".gitignore doesn't ignore build/derived/");
      if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("the terrain editor is unsaved after the Pathing save");
      const cell = (b, x, y) => b[16 + (128 + y) * b.readUInt32LE(8) + 128 + x];
      const appMap = join(folder, "subterrains-app.w3x");
      const packed = await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(root)}, output: ${lit(appMap)} }).then(() => null, (e) => String(e?.message ?? e))`);
      if (packed) fail(`the app's pack of the split project failed: ${packed}`);
      const cliMap = join(folder, "subterrains-cli.w3x");
      const cliPack = spawnSync(cli, ["pack", root, ...fixtureTriggerData(root), "-o",cliMap, "--keep-script"], { encoding: "utf8" });
      if (cliPack.status !== 0) fail(`\`w3proj pack\` of the split project after the app's save refused: ${(cliPack.stdout + cliPack.stderr).trim().slice(-400)}`);
      for (const out of [appMap, cliMap].filter((m) => existsSync(m))) {
        const wpm = spawnSync(cli, ["cat", out, "war3map.wpm"], { maxBuffer: 1 << 26 });
        if (wpm.status !== 0) { fail(`no war3map.wpm in ${out}`); continue; }
        if (!wpm.stdout.equals(readFileSync(join(store, "war3map.wpm")))) fail(`the war3map.wpm in ${out} isn't build/derived/war3map.wpm`);
        if (!(cell(wpm.stdout, 0, 0) & 0x02)) fail(`the painted middle cell can be walked in ${out} (flags ${cell(wpm.stdout, 0, 0).toString(16)})`);
      }
      await page.evaluate(`[...document.querySelectorAll(".terrain-tab")].find((b) => b.textContent === "Select")?.click()`);
      await settled(page);
    }

    // Stage 4: Open Subterrains… with only the north-east open. The editor reopens partial; a paint in the north-east is
    // saved into its terrain.txt alone; the other subterrains' files keep their bytes and times; the derived files'
    // record says subterrains were closed, so `w3proj pack` and the app's Pack refuse saying so. Opened whole again, the
    // editor makes the derived files again and the project packs.
    {
      const others = layout.subterrains.filter((s) => s.name !== "ne");
      const folderState = (s) => readdirSync(join(map, "terrain", s.folder)).sort().map((f) => `${f}:${statSync(join(map, "terrain", s.folder, f)).mtimeMs}:${readFileSync(join(map, "terrain", s.folder, f), "latin1")}`).join("|");
      // The terrain editor's handle (as a tool group gets it), for a save of the editor itself.
      await page.evaluate(`(async () => { const s = await w3.services.get("w3.terrain"); window.__subGroup = s.registerToolGroup({ id: "smoke-sub", title: "smoke-sub", order: 999, create: (ed) => { window.__subEd = ed; return { toolbar: document.createElement("div") }; } }); })()`);
      // A footman in nw beside ne's west edge: in the read-only strip once only ne is open (stage 5 below).
      const haloAt = { x: at(ne.x - 1, 0) + 40, y: at(ne.y + 8, 1) };
      await tool("place_objects", { objects: [{ id: "hfoo", ...haloAt, player: 1 }], ignoreRoom: true });
      await tool("save_project");
      await settled(page);
      // The minimap panel of a partial open: the closed subterrains as the stored minimap has them (not the editor's
      // default-filled ground), the open one from the editor, so an edit there shows. sw painted with another tile and
      // saved first (the minimap is made again), the panel's colour in the middle of sw and of ne read (the median of
      // 7×7 pixels: the view's outline crosses some).
      await page.evaluate(`w3.settings.set("terrain.minimap.panel", undefined, "user")`);
      // The shown panel (another terrain editor's, in a tab behind, isn't laid out).
      const panelAt = (fx, fy) => page.evaluate(`(() => { const c = [...document.querySelectorAll(".terrain-minimap-canvas")].filter((e) => e.offsetParent && !e.closest("[hidden]")).pop(); if (!c) return null;
        const d = c.getContext("2d").getImageData(Math.round(c.width * ${fx}) - 3, Math.round(c.height * ${fy}) - 3, 7, 7).data, ch = [[], [], []];
        for (let i = 0; i < d.length; i += 4) for (let k = 0; k < 3; k++) ch[k].push(d[i + k]);
        return ch.map((v) => v.sort((a, b) => a - b)[24]); })()`);
      const apart = (a, b) => (a && b ? Math.max(...a.map((v, i) => Math.abs(v - b[i]))) : Infinity);
      const swPanel = () => panelAt(0.25, 0.75), nePanel = () => panelAt(0.75, 0.25);
      const swGround = await until("the minimap panel", swPanel, 20000).catch(() => null);
      const swRect = layout.subterrains.find((s) => s.name === "sw");
      // Grass, which the map's list has: another colour than the dirt the new map is made of.
      const grass = layout.ground.find((t) => /grs$/i.test(t)) ?? layout.ground[layout.ground.length - 1];
      await tool("paint_terrain", { tile: grass, left: at(swRect.x + 6, 0), bottom: at(swRect.y + 6, 1), right: at(swRect.x + 26, 0), top: at(swRect.y + 26, 1) });
      await tool("save_project");
      await settled(page);
      // Whole, the panel follows the AI tool's paint (it kept the old picture until the editor opened again).
      let swSaved = null;
      await until("the panel's sw painted", async () => { swSaved = await swPanel(); return apart(swSaved, swGround) > 30; }, 20000)
        .catch(() => fail(`painting sw with every subterrain open left the minimap panel's sw at ${lit(swSaved)} (before ${lit(swGround)})`));
      const neSaved = await nePanel();
      const opened = await run("w3.terrainLayout.openSubterrains", { names: ["ne"] });
      if (opened) fail(`Open Subterrains (ne) failed: ${opened}`);
      await editorUp();
      await settled(page);
      {
        // sw closed: as the stored minimap has it, grass, not the editor's default-filled ground (the dirt it had).
        let sw = null;
        await until("the partial panel's sw as stored", async () => { sw = await swPanel(); return apart(sw, swGround) > 30; }, 20000).catch(() => {});
        const neWas = await nePanel();
        // An edit in the open ne, saved as every edit here is: the panel's ne changes; sw stays.
        await tool("paint_terrain", { tile: grass, left: at(ne.x + 6, 0), bottom: at(ne.y + 6, 1), right: at(ne.x + 26, 0), top: at(ne.y + 26, 1) });
        await tool("save_project");
        await settled(page);
        let neNow = null;
        await until("the partial panel's ne after the edit", async () => { neNow = await nePanel(); return apart(neNow, neWas) > 30; }, 20000).catch(() => {});
        const swAfter = await swPanel();
        const seen = `sw: ${lit(swGround)} at first, ${lit(swSaved)} painted and saved, ${lit(sw)} with only ne open, ${lit(swAfter)} after the edit in ne; ne: ${lit(neSaved)}, ${lit(neWas)}, ${lit(neNow)}`;
        console.log(`  minimap panel colours: ${seen}`);
        if (apart(sw, swGround) <= 30) fail(`with only ne open the minimap panel shows the closed sw as the editor's default-filled ground, not as the stored minimap has it (${seen})`);
        if (apart(neNow, neWas) <= 30) fail(`a paint in the open ne didn't change the minimap panel there (${seen})`);
        if (apart(swAfter, sw) > 20) fail(`the edit in ne changed the panel's closed sw (${seen})`);
      }
      const badge = await page.evaluate(`document.querySelector(".terrain-partial-badge:not([hidden])")?.textContent ?? null`);
      if (!/1 of 4 subterrains open/.test(badge ?? "")) fail(`the partial terrain editor's badge says ${lit(badge)}`);
      const closedLabels = await page.evaluate(`[...document.querySelectorAll(".terrain-label.subterrain-closed")].map((e) => e.textContent).sort()`);
      if (lit(closedLabels) !== lit(["nw (closed)", "se (closed)", "sw (closed)"])) fail(`the closed subterrains' names over the map: ${lit(closedLabels)}`);
      // The palettes are the whole map's: with ne alone open the Terrain Settings tab only adds to them (↑ ↓ ✕ off,
      // saying why), and the editor refuses a reorder outright, changing nothing.
      {
        await openTerrainSettings(page);
        const locked = await page.evaluate(`document.querySelector(".terrain-settings-locked")?.textContent ?? null`);
        if (!/can only be added to/.test(locked ?? "")) fail(`the Terrain Settings tab of a partial open says ${lit(locked)}`);
        const off = await page.evaluate(`document.querySelectorAll('.terrain-settings button[title^="Only some subterrains"]:disabled').length`);
        if (!off) fail("the Terrain Settings tab of a partial open offers ↑ ↓ ✕");
        const tiles = await page.evaluate(`window.__subEd.terrain.groundTiles.join(" ")`);
        const refused = await page.evaluate(`(() => { try { window.__subEd.moveGroundTile(0, 1); return null; } catch (e) { return String(e.message ?? e); } })()`);
        if (!/Only some subterrains are open/.test(refused ?? "")) fail(`a reorder in a partial open gave ${lit(refused)}`);
        if ((await page.evaluate(`window.__subEd.terrain.groundTiles.join(" ")`)) !== tiles || (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`))) fail("the refused reorder changed the tile list or left the terrain unsaved");
        await closeTerrainSettings(page);
      }
      // Stage 5: Toggle Subterrain Overlay (the palette command; the toolbar box is the same switch): every subterrain's
      // outline, closed ones too, and the open one's name besides the closed ones' labels; off again, none.
      {
        const overlay = () => page.evaluate(`(async () => { const s = (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state(); return { on: s?.subterrains, rings: s?.rings?.subterrains ?? 0, names: [...document.querySelectorAll(".terrain-label.subterrain-name")].map((e) => e.textContent).sort(), box: [...document.querySelectorAll("label.model-toggle")].some((l) => l.textContent.trim() === "Subterrains") }; })()`);
        const toggled = await run("w3.terrain.toggleSubterrains");
        if (toggled) fail(`Toggle Subterrain Overlay failed: ${toggled}`);
        const on = await overlay();
        if (!on.on || on.rings !== 4 || lit(on.names) !== lit(["ne"]) || !on.box) fail(`the subterrain overlay with only ne open: ${lit(on)}`);
        await run("w3.terrain.toggleSubterrains");
        const off = await overlay();
        if (off.on || off.rings !== 0 || off.names.length) fail(`the subterrain overlay turned off: ${lit(off)}`);
        // Read-only objects aren't selected: Select All takes ne's footman, not the one in the strip; placing into a
        // closed subterrain is refused at once, not at the save.
        const picked = await page.evaluate(`(async () => {
          try {
            await w3.commands.execute("w3.terrain.selectAll");
            const s = (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands.state();
            return s.selection.map((p) => [p.id, Math.round(p.position[0]), Math.round(p.position[1])]);
          } catch (e) { return [["error", String(e?.message ?? e)]]; }
        })()`);
        const inStrip = picked.filter(([, x, y]) => Math.abs(x - haloAt.x) < 2 && Math.abs(y - haloAt.y) < 2);
        if (!picked.some(([id]) => id === "hfoo") || inStrip.length) fail(`Select All with only ne open took ${lit(picked)} (the strip's footman at ${haloAt.x},${haloAt.y} must not be among them, ne's must)`);
        const placedClosed = await page.evaluate(`(() => { const r = window.__subEd.objects.create("w3u", "hfoo", { x: ${at(ne.x - 16, 0)}, y: ${at(ne.y - 16, 1)}, player: 0, angle: 0 }); return typeof r === "string" ? r : "placed"; })()`);
        if (!/isn't in an open subterrain/.test(placedClosed)) fail(`placing a footman in the closed sw gave ${lit(placedClosed)}`);
        // Stage 6: the AI tools and the paste refuse a spot outside the open subterrains up front, saying so, with
        // nothing changed (before, the backend's write refused them after the tool's work, and a paste stood in the
        // editor unsaved until its save was refused). Controls: the same tools into ne work.
        const swSpot = { x: at(ne.x - 16, 0), y: at(ne.y - 16, 1) };
        const neSpot = { x: at(ne.x + 20, 0), y: at(ne.y + 20, 1) };
        const editableIn = (s, p) => p[0] >= at(s.x, 0) && p[0] < at(s.x + s.w, 0) && p[1] >= at(s.y, 1) && p[1] < at(s.y + s.h, 1);
        const refusedBy = (name, args) => tool(name, args).then(() => null, (e) => String(e.message));
        const unitsFile = () => readFileSync(join(map, "terrain", ne.folder, "units.json"), "utf8");
        const neUnits = unitsFile();
        for (const [what, spot] of [["the closed sw", swSpot], ["the read-only strip", haloAt]]) {
          const r = await refusedBy("place_objects", { objects: [{ id: "hfoo", ...spot, player: 1 }], ignoreRoom: true });
          if (!r || !/Nothing was placed: objects\[0\] at .*isn't in an open subterrain/.test(r)) fail(`place_objects into ${what}: ${lit(r)}`);
        }
        const scattered = await refusedBy("scatter_objects", { ids: ["LTlt"], left: swSpot.x, bottom: swSpot.y, right: neSpot.x, top: neSpot.y, limit: 3 });
        if (!scattered || !/Nothing was scattered: .*isn't in an open subterrain/.test(scattered)) fail(`scatter_objects over sw and ne: ${lit(scattered)}`);
        const region = await refusedBy("add_region", { name: "In sw", left: swSpot.x, bottom: swSpot.y, right: neSpot.x, top: neSpot.y });
        if (!region || !/Not added: its south-west corner at .*isn't in an open subterrain/.test(region)) fail(`add_region with its corner in sw: ${lit(region)}`);
        const placedNe = JSON.parse(await tool("list_placed", { kind: "units", id: "hfoo", all: true })).items.find((p) => editableIn(ne, p.position));
        const moved = placedNe ? await refusedBy("move_object", { kind: "units", index: placedNe.index, id: "hfoo", ...swSpot }) : "no footman in ne";
        if (!moved || !/Nothing was changed: hfoo at .*isn't in an open subterrain/.test(moved)) fail(`move_object of ne's footman into sw: ${lit(moved)}`);
        await tool("save_project");
        await settled(page);
        if (unitsFile() !== neUnits) fail("a refused AI tool changed ne's units.json");
        // The control: placing in ne works.
        const okNe = await refusedBy("place_objects", { objects: [{ id: "hfoo", ...neSpot, player: 1 }], ignoreRoom: true });
        if (okNe) fail(`place_objects into ne (the control) was refused: ${okNe}`);
        await tool("save_project");
        await settled(page);
        // The paste: ne's objects copied (Select All took them), pasted with the view over sw: refused at the click.
        await page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);
        const hands = new Hands(page);
        await page.evaluate(`w3.commands.execute("w3.terrain.selectAll")`);
        await page.evaluate(`document.querySelector(".model-stage canvas").focus()`);
        await hands.key("c", "KeyC", 67, 2);
        await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get("map/war3map.w3e.txt")?.look(${swSpot.x}, ${swSpot.y}))()`);
        await settled(page);
        await page.evaluate(`document.querySelector(".model-stage canvas").focus()`);
        await hands.key("v", "KeyV", 86, 2);
        const c = await hands.where(".model-stage canvas");
        await hands.mouse("mouseMoved", c.x, c.y);
        await hands.click(".model-stage canvas");
        await until("the paste's refusal", async () => /Not pasted: .*isn't in an open subterrain/.test(await toasts()), 10000)
          .catch(async () => fail(`a paste over the closed sw said ${lit((await toasts()).slice(0, 300))}`));
        await hands.key("Escape", "Escape", 27);
        await settled(page);
        if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("the refused paste over sw left an edit in the terrain editor");
        await page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);
      }
      const before = others.map(folderState);
      await tool("paint_terrain", { tile, left: at(ne.x + 6, 0), bottom: at(ne.y + 6, 1), right: at(ne.x + 14, 0), top: at(ne.y + 14, 1) });
      await tool("save_project");
      await settled(page);
      if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("the partial terrain editor is unsaved after the save");
      const changed = others.filter((s, i) => folderState(s) !== before[i]).map((s) => s.name);
      if (changed.length) fail(`a save with only ne open changed the closed subterrains' files: ${changed.join(", ")}`);
      // A paint over the seam (the read-only strip and the closed area beyond): saved, and still only ne's file changes.
      await tool("paint_terrain", { tile, left: at(ne.x - 6, 0), bottom: at(ne.y + 2, 1), right: at(ne.x + 3, 0), top: at(ne.y + 5, 1) });
      await tool("save_project");
      await settled(page);
      const seamChanged = others.filter((s, i) => folderState(s) !== before[i]).map((s) => s.name);
      if (seamChanged.length) fail(`a paint over the seam with only ne open changed ${seamChanged.join(", ")}`);
      if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("the paint over the seam left the editor unsaved (its save was refused?)");
      // The editor's own save (it marks the map's edge from the w3i first): saved, the closed subterrains untouched.
      const editorSave = await page.evaluate(`(async () => {
        if (!window.__subEd) return "no terrain editor handle";
        window.__subEd.pushEdit({ undo() {}, redo() {}, terrain: true, objects: false });
        return w3.editors.saveAll().then(() => null, (e) => String(e?.message ?? e));
      })()`);
      await settled(page);
      if (editorSave) fail(`the partial terrain editor's save failed: ${editorSave}`);
      if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("the partial terrain editor is unsaved after its own save");
      const editorSaveChanged = others.filter((s, i) => folderState(s) !== before[i]).map((s) => s.name);
      if (editorSaveChanged.length) fail(`the partial terrain editor's save changed ${editorSaveChanged.join(", ")}`);
      const partialRecord = JSON.parse(readFileSync(join(root, "build", "derived-from.json"), "utf8"));
      if (partialRecord.files?.["?closed-subterrains"] !== "3") fail(`the derived files' record after the partial save: ${lit(partialRecord.files?.["?closed-subterrains"])}`);
      const cliRefused = spawnSync(cli, ["pack", root, ...fixtureTriggerData(root), "-o",join(folder, "subterrains-partial.w3x"), "--keep-script"], { encoding: "utf8" });
      if (cliRefused.status === 0 || !/3 subterrains were closed/.test(cliRefused.stdout + cliRefused.stderr)) fail(`\`w3proj pack\` after a partial save: exit ${cliRefused.status}, ${(cliRefused.stdout + cliRefused.stderr).trim().slice(-300)}`);
      const appRefused = await run("w3.project.pack");
      if (!appRefused || !/3 of the 4 subterrains are closed/.test(appRefused)) fail(`the app's Pack with subterrains closed: ${lit(appRefused)}`);
      await page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);
      if (!/^build\/$/m.test(readFileSync(join(root, ".gitignore"), "utf8"))) fail(".gitignore doesn't ignore build/open-subterrains.json");
      // All open again: the editor reopens whole and makes the derived files again; then `w3proj pack` takes them.
      const all = await run("w3.terrainLayout.openSubterrains", { all: true });
      if (all) fail(`Open Subterrains (all) failed: ${all}`);
      if (existsSync(join(root, "build", "open-subterrains.json"))) fail("opening all left build/open-subterrains.json");
      await editorUp();
      await settled(page);
      await page.evaluate(`w3.commands.execute("w3.terrain.settle")`);
      await settled(page);
      const fresh = JSON.parse(readFileSync(join(root, "build", "derived-from.json"), "utf8"));
      if (fresh.files?.["?closed-subterrains"] !== undefined) fail("opened whole, the editor didn't make the derived files again (the record still counts closed subterrains)");
      const cliPack = spawnSync(cli, ["pack", root, ...fixtureTriggerData(root), "-o",join(folder, "subterrains-whole.w3x"), "--keep-script"], { encoding: "utf8" });
      if (cliPack.status !== 0) fail(`\`w3proj pack\` after opening all again refused: ${(cliPack.stdout + cliPack.stderr).trim().slice(-400)}`);
      if (await page.evaluate(`!!document.querySelector(".terrain-partial-badge:not([hidden])")`)) fail("the whole terrain editor still shows the partial badge");
      assembled = await page.evaluate(`w3.workspace.readText("map/war3map.w3e.txt")`);
    }

    // Stage 5: Check Terrain Seams through its MCP tool, and `w3proj terrain seams`: the paints over the seams were the
    // brushes', so there are no issues; both read the four subterrains.
    {
      const seams = JSON.parse(await tool("check_terrain_seams"));
      if (seams.errors !== 0 || seams.warnings !== 0 || seams.seams?.length !== 6) fail(`check_terrain_seams after the paints: ${lit({ errors: seams.errors, warnings: seams.warnings, seams: seams.seams, first: seams.issues?.[0] })}`);
      const cliSeams = spawnSync(cli, ["terrain", "seams", root], { encoding: "utf8" });
      if (cliSeams.status !== 0 || !/no seam issues: 6 seams/.test(cliSeams.stdout)) fail(`\`w3proj terrain seams\`: exit ${cliSeams.status}, ${(cliSeams.stdout + cliSeams.stderr).trim().slice(-300)}`);
    }

    // Stage 5: the Subterrains view shows each subterrain's overview picture and its counts (units, doodads, regions),
    // cached in build/overview/ and made again only for the subterrain whose files changed; the Problems check lists a
    // doodad stored off its grid in a neighbour's halo (a planted barrel in nw beside ne), not one far from any seam.
    {
      const rows = () => page.evaluate(`[...document.querySelectorAll(".subterrain-row")].map((r) => ({ name: r.querySelector(".tree-label")?.textContent, counts: r.querySelector(".subterrain-counts")?.textContent ?? "", lit: (() => { const c = r.querySelector("canvas.subterrain-overview"); if (!c || c.hidden) return -1; const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 30) n++; return n; })() }))`);
      const fileCount = (s, f, key) => { try { return JSON.parse(readFileSync(join(map, "terrain", s.folder, f), "utf8"))[key].length; } catch { return 0; } };
      const want = (s) => ` · ${fileCount(s, "units.json", "units")} units, ${fileCount(s, "doodads.json", "doodads")} doodads, ${fileCount(s, "regions.json", "regions")} regions`;
      const current = JSON.parse(readFileSync(join(map, "terrain", "terrain.json"), "utf8")).subterrains;
      const cacheOf = (s) => join(root, "build", "overview", `${s.folder}.json`);
      await page.evaluate(`w3.views.show("terrain")`);
      const shownAll = async () => (await rows()).length === current.length && (await rows()).every((r) => r.counts && r.lit !== -1);
      await until("the overviews in the Subterrains view", shownAll, 30000).catch(async () => fail(`the Subterrains view shows no pictures and counts: ${lit(await rows())}`));
      for (const r of await rows()) {
        const s = current.find((c) => c.name === r.name);
        if (!s) { fail(`the view lists ${lit(r.name)}, not one of ${lit(current.map((c) => c.name))}`); continue; }
        if (r.counts !== want(s)) fail(`${r.name}'s counts read ${lit(r.counts)}, the files hold ${lit(want(s))}`);
        if (r.lit < 1) fail(`${r.name}'s overview picture is black (${r.lit} lit pixels)`);
        if (!existsSync(cacheOf(s))) fail(`no build/overview/${s.folder}.json was written`);
      }
      if (!/^build\/$/m.test(readFileSync(join(root, ".gitignore"), "utf8"))) fail(".gitignore doesn't ignore build/ (the overview cache lives there)");
      const sw = current.find((c) => c.name === "sw"), neSub = current.find((c) => c.name === "ne");
      const cacheBefore = { sw: readFileSync(cacheOf(sw), "utf8"), ne: readFileSync(cacheOf(neSub), "utf8") };
      // (The key may follow a touched terrain.json; what the picture and the counts hold is what is compared.)
      const withoutKey = (t) => { const { key, ...rest } = JSON.parse(t); return lit(rest); };

      // The halo check, and the overview of files that change. Planted straight into the subterrains' files and taken out again: the barrel LTbr has a 2×2
      // pathing texture, so its grid is 64n + 32. One in nw beside ne's edge (in ne's halo) and, as the control, one in sw
      // far from any seam, both at 10 past a grid line.
      const nwSub = current.find((c) => c.name === "nw");
      const nwFile = join(map, "terrain", nwSub.folder, "doodads.json"), swFile = join(map, "terrain", sw.folder, "doodads.json");
      const kept = { nw: readFileSync(nwFile, "utf8"), sw: readFileSync(swFile, "utf8") };
      // In the file's version: a version-13 doodad keeps its number in trailer[0] (editorId unset), with the 3.0 fields.
      // One without (as before) made the subterrain's file unreadable: every read of the map's doodads was refused while
      // it was planted, and the terrain editor's reload of it was left as an uncaught error in the page.
      // (A subterrain's file has no header: the version is the map's.)
      const dooVersion = await page.evaluate(`w3.workspace.readText("map/war3map.doo.json").then((t) => JSON.parse(t).version)`);
      const plant = (file, text, x, y, editorId) => {
        const doc = JSON.parse(text);
        const numbered = dooVersion >= 13
          ? { preFlags: 0xffffffff, itemTable: -1, itemSets: [], editorId: 0xffffffff, trailer: [editorId, 0, 0], extras: [] }
          : { editorId };
        doc.doodads.push({ id: "LTbr", skinId: "LTbr", variation: 0, position: [x, y, 0], angle: 0, scale: [1, 1, 1], flags: 3, life: 100, ...numbered });
        writeFileSync(file, JSON.stringify(doc, null, 2));
      };
      const plantedNw = nwSub.idRange[1] - 5, plantedSw = sw.idRange[1] - 5;
      try {
        plant(nwFile, kept.nw, at(neSub.x - 1, 0) + 10, at(neSub.y + 8, 1) + 10, plantedNw);
        plant(swFile, kept.sw, at(sw.x + 2, 0) + 10, at(sw.y + 2, 1) + 10, plantedSw);
        await page.evaluate(`w3.workspace.refresh()`);
        const plantedRead = await page.evaluate(`w3.workspace.readText("map/war3map.doo.json").then((t) => JSON.parse(t).doodads.length, (e) => String(e?.message ?? e))`);
        if (typeof plantedRead === "string") fail(`with the barrels planted the map's doodads can't be read: ${plantedRead}`);
        // The planted barrel is a doodad more in sw: its counts and its cache are made again, ne's cache keeps its picture and counts.
        await page.evaluate(`w3.views.refresh("w3.terrainLayout.subterrains")`);
        await until("sw's counts after the planted doodad", async () => (await rows()).find((r) => r.name === "sw")?.counts === want(sw), 30000)
          .catch(async () => fail(`with a doodad planted in sw the view reads ${lit((await rows()).find((r) => r.name === "sw")?.counts)}, the files hold ${lit(want(sw))}`));
        if (readFileSync(cacheOf(sw), "utf8") === cacheBefore.sw) fail("sw's overview cache wasn't made again after its files changed");
        if (withoutKey(readFileSync(cacheOf(neSub), "utf8")) !== withoutKey(cacheBefore.ne)) fail("ne's overview changed though ne's files didn't");
        const listed = await page.evaluate(`w3.services.get("w3.problems").then((s) => s.run()).then((list) => list.filter((p) => /snaps to/.test(p.message)).map((p) => ({ message: p.message, location: p.location, fixes: (p.fixes ?? []).map((f) => f.label) })), (e) => String(e?.message ?? e))`);
        if (typeof listed === "string") fail(`the Problems run failed: ${listed}`);
        else {
          const hit = listed.filter((p) => p.message.includes(`#${plantedNw} of subterrain "nw"`));
          if (hit.length !== 1) fail(`the barrel in nw's halo of ne gave ${hit.length} reports: ${lit(listed)}`);
          else {
            if (!/stored at \(-?[\d.]+, -?[\d.]+\) but snaps to \(-?[\d.]+, -?[\d.]+\)/.test(hit[0].message) || !/"ne"/.test(hit[0].message)) fail(`the halo report lacks the places or the neighbour: ${hit[0].message}`);
            if (!hit[0].location?.startsWith(`map/terrain/${nwSub.folder}/doodads.json[`)) fail(`the halo report's location is ${lit(hit[0].location)}`);
            if (lit(hit[0].fixes) !== lit(["Snap Doodads"])) fail(`with every subterrain open the halo report's fixes are ${lit(hit[0].fixes)}`);
          }
          if (listed.some((p) => p.message.includes(`#${plantedSw} of subterrain "sw"`))) fail(`the barrel in sw far from a seam is reported: ${lit(listed)}`);
        }
      } finally {
        writeFileSync(nwFile, kept.nw);
        writeFileSync(swFile, kept.sw);
        await page.evaluate(`w3.workspace.refresh()`).catch(() => {});
        await settled(page);
        await page.evaluate(`w3.views.refresh("w3.terrainLayout.subterrains")`).catch(() => {});
        // The view is put away again: the stages after this one don't look at it.
        await page.evaluate(`w3.views.show("explorer")`).catch(() => {});
      }
    }

    // Stage 5: Rename, Join, Resize and New Subterrain by their commands. The map stays the same (the flat files read the
    // same, `w3proj pack` gives the same map), the folders follow the names, the editor reopens on it unsaved-free; a
    // resize that would drop corners is refused with nothing written.
    {
      const FLATS = ["map/war3map.w3e.txt", "map/war3map.doo.json", "map/war3mapUnits.doo.json", "map/war3map.w3r.json"];
      const flatNow = () => page.evaluate(`Promise.all(${lit(FLATS)}.map((p) => w3.workspace.readText(p)))`);
      const folders = () => readdirSync(join(map, "terrain"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
      const packTo = (name) => { const out = join(folder, name); const r = spawnSync(cli, ["pack", root, ...fixtureTriggerData(root), "-o",out, "--keep-script"], { encoding: "utf8" }); return r.status === 0 ? readFileSync(out) : `exit ${r.status}: ${(r.stdout + r.stderr).trim().slice(-300)}`; };
      const flatBefore = await flatNow();
      const packedBefore = packTo("subterrains-before-relayout.w3x");
      if (typeof packedBefore === "string") fail(`\`w3proj pack\` before the subterrain changes: ${packedBefore}`);
      const steps = [
        ["w3.terrainLayout.renameSubterrain", { name: "ne", to: "north_east", quiet: true }, ["north_east", "nw", "se", "sw"]],
        ["w3.terrainLayout.joinSubterrains", { names: ["sw", "se"], to: "south", quiet: true }, ["north_east", "nw", "south"]],
        ["w3.terrainLayout.resizeSubterrain", { name: "nw", rect: "0,32,40,33", quiet: true }, ["north_east", "nw", "south"]],
        ["w3.terrainLayout.newSubterrain", { name: "east", rect: "60,32,5,33", quiet: true }, ["east", "north_east", "nw", "south"]],
      ];
      for (const [id, arg, want] of steps) {
        const r = await run(id, arg);
        if (r) { fail(`${id} ${lit(arg)} failed: ${r}`); break; }
        await editorUp();
        await settled(page);
        if (lit(folders()) !== lit(want)) fail(`after ${id}: map/terrain/ holds ${lit(folders())}, not ${lit(want)}`);
        if (lit(await flatNow()) !== lit(flatBefore)) fail(`after ${id} the flat files read otherwise: the map changed`);
        if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail(`after ${id} the terrain editor has unsaved changes`);
      }
      const nw = JSON.parse(readFileSync(join(map, "terrain", "terrain.json"), "utf8")).subterrains.find((s) => s.name === "nw");
      if (nw?.w !== 40) fail(`the resized nw is ${lit(nw)}`);
      const before = snapshot(map);
      const refused = await run("w3.terrainLayout.resizeSubterrain", { name: "east", rect: "62,32,3,20", quiet: true });
      if (!refused || !/would be lost/.test(refused) || !/Nothing was changed/.test(refused)) fail(`a resize leaving corners out was refused with ${lit(refused)}`);
      if (differ(before, snapshot(map)).length) fail(`the refused resize changed ${differ(before, snapshot(map)).join(", ")}`);
      await page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);
      const packedAfter = packTo("subterrains-after-relayout.w3x");
      if (typeof packedAfter === "string") fail(`\`w3proj pack\` after the subterrain changes: ${packedAfter}`);
      else if (Buffer.isBuffer(packedBefore) && !packedAfter.equals(packedBefore)) fail("the project packs another map after the subterrain changes");
    }

    // Stage 6: Map Size on the split terrain (resize_map, the real apply path): grown by 32 tiles east and north, the
    // canvas grows, the subterrains on those edges grow with it, the others keep their rectangles, folders and ranges;
    // the project packs; Undo Resize puts every file back as it was. (Before, the save refused the new size.)
    {
      const layoutNow = () => JSON.parse(readFileSync(join(map, "terrain", "terrain.json"), "utf8"));
      // The old terrain editor stays open while the resize writes the new files, and the Map Script extension may have it
      // take the destructables' flags then (a script run started by those writes; in the user's report the map stayed at
      // its size because that editor saved its old terrain over the new one). Here it is asked to, at a fixed point in
      // the middle of the writes (the w3i's, after the terrain's): a tree to flip the flag of, and the flags' command.
      await tool("place_objects", { objects: [{ id: "LTlt", x: layout.offset[0] + 128 * 8, y: layout.offset[1] + 128 * 8 }], ignoreRoom: true });
      await tool("save_project");
      await settled(page);
      await page.evaluate(`(() => {
        const ws = w3.workspace, write = ws.writeText.bind(ws), root = w3.workspace.project().root;
        window.__subFollow = { asked: false, held: null, restore: () => { ws.writeText = write; } };
        ws.writeText = async (p, text) => {
          const r = await write(p, text);
          if (p === "map/war3map.w3i.json" && !window.__subFollow.asked) {
            window.__subFollow.asked = true;
            const flip = (list) => list.length ? [{ index: 0, flags: (list[0].flags ?? 0) ^ 1 }] : [];
            window.__subFollow.held = await w3.commands.execute("w3.terrain.followDestructableFlags", flip, root).catch((e) => String(e?.message ?? e));
          }
          return r;
        };
      })()`);
      const was = layoutNow();
      const before = snapshot(map);
      // The new ground's variations are rolled (Math.random): seeded the same for this resize and the one with
      // subterrains closed below, from the moment the resize reads the string table (just before it makes the terrain).
      const seeded = () => page.evaluate(`(() => {
        const ws = w3.workspace, read = ws.readBytes.bind(ws), random = Math.random;
        let seed = 1;
        Math.random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
        // The table is read as bytes (lib/formats/wts readWts: lossless text).
        ws.readBytes = (p, ...rest) => { if (p === "map/war3map.wts") seed = 1; return read(p, ...rest); };
        window.__subSeed = { restore: () => { ws.readBytes = read; Math.random = random; } };
      })()`);
      const unseeded = () => page.evaluate(`window.__subSeed?.restore()`);
      await seeded();
      const grown = await tool("resize_map", { right: 32, top: 32 }).then(() => null, (e) => String(e.message ?? e)).finally(() => page.evaluate(`(() => { window.__subFollow?.restore(); window.__subSeed?.restore(); })()`));
      const follow = await page.evaluate(`({ asked: window.__subFollow?.asked, held: window.__subFollow?.held })`);
      if (!follow.asked) fail("the resize wrote no war3map.w3i.json, so the old editor was never asked for the flags (control)");
      else if (follow.held !== false) fail(`the terrain editor being resized took the destructables' flags in the middle of the resize: ${lit(follow.held)} (its save writes the old terrain)`);
      if (grown) fail(`resize_map on the split terrain: ${grown}`);
      else {
        await editorUp();
        await settled(page);
        const now = layoutNow();
        if (lit(now.corners) !== lit([was.corners[0] + 32, was.corners[1] + 32])) fail(`the grown canvas is ${lit(now.corners)}, was ${lit(was.corners)}`);
        const want = was.subterrains.map((s) => ({ ...s, w: s.x + s.w === was.corners[0] ? s.w + 32 : s.w, h: s.y + s.h === was.corners[1] ? s.h + 32 : s.h }));
        if (lit(now.subterrains) !== lit(want)) fail(`the subterrains after the growth: ${lit(now.subterrains)}, not ${lit(want)}`);
        const r = spawnSync(cli, ["pack", root, ...fixtureTriggerData(root), "-o",join(folder, "subterrains-grown.w3x"), "--keep-script"], { encoding: "utf8" });
        if (r.status !== 0) fail(`\`w3proj pack\` after the growth: ${(r.stdout + r.stderr).trim().slice(-400)}`);
        const grownAll = snapshot(map);
        const undone = await run("w3.terrainMapSize.undo");
        if (undone) fail(`Undo Resize failed: ${undone}`);
        await editorUp();
        await settled(page);
        const changed = differ(before, snapshot(map));
        if (changed.length) fail(`Undo Resize of the split terrain left ${changed.join(", ")} changed`);

        // The same resize with only nw open (bug: refused, "open them all first"): every subterrain is opened for it and
        // nw alone again afterwards; the map's files are those of the resize with all open. An AI edit landing among the
        // resize's writes is refused, saying why, not lost. Undo Resize, also with nw alone open, puts every file back.
        const choice = () => (existsSync(join(root, "build", "open-subterrains.json")) ? JSON.parse(readFileSync(join(root, "build", "open-subterrains.json"), "utf8")).open : "all");
        const partialNow = () => page.evaluate(`!!document.querySelector(".terrain-partial-badge:not([hidden])")`);
        const opened = await run("w3.terrainLayout.openSubterrains", { names: ["nw"] });
        if (opened) fail(`Open Subterrains (nw) failed: ${opened}`);
        await editorUp();
        await settled(page);
        if (!(await partialNow())) fail("with only nw open the terrain editor isn't partial (control)");
        await page.evaluate(`(() => {
          const ws = w3.workspace, write = ws.writeText.bind(ws);
          window.__subMidEdit = { said: null, restore: () => { ws.writeText = write; } };
          ws.writeText = async (p, text) => {
            const r = await write(p, text);
            if (p === "map/war3map.w3i.json" && window.__subMidEdit.said === null) {
              window.__subMidEdit.said = "";
              const edits = await w3.services.get("w3.mcpEdits");
              window.__subMidEdit.said = await edits.edit("Mid-resize", async () => [{ path: "map/war3map.w3r.json", text: '{"regions": []}' }]).then(() => "written", (e) => String(e?.message ?? e));
            }
            return r;
          };
        })()`);
        await seeded();
        const grownPartial = await tool("resize_map", { right: 32, top: 32 }).then(() => null, (e) => String(e.message ?? e)).finally(() => page.evaluate(`(() => { window.__subMidEdit?.restore(); window.__subSeed?.restore(); })()`));
        await unseeded();
        const midEdit = await page.evaluate(`window.__subMidEdit?.said`);
        if (grownPartial) fail(`resize_map with only nw open: ${grownPartial}`);
        else {
          await editorUp();
          await settled(page);
          if (midEdit === null || midEdit === undefined) fail("the resize with nw open wrote no war3map.w3i.json, so no AI edit was tried in the middle (control)");
          else if (!/being resized/.test(midEdit)) fail(`an AI edit in the middle of the resize said ${lit(midEdit)}, not that the map is being resized`);
          const vsAll = differ(grownAll, snapshot(map));
          if (vsAll.length) fail(`the resize with only nw open left other files than the one with all open: ${vsAll.join(", ")}`);
          if (lit(choice()) !== lit(["nw"])) fail(`after the resize the open subterrains are ${lit(choice())}, not nw again`);
          if (!(await partialNow())) fail("after the resize the terrain editor isn't partial again");
          const undonePartial = await run("w3.terrainMapSize.undo");
          if (undonePartial) fail(`Undo Resize with only nw open failed: ${undonePartial}`);
          await editorUp();
          await settled(page);
          const left = differ(before, snapshot(map));
          if (left.length) fail(`Undo Resize with only nw open left ${left.join(", ")} changed`);
          if (lit(choice()) !== lit(["nw"])) fail(`after Undo Resize the open subterrains are ${lit(choice())}, not nw again`);
        }
        const all = await run("w3.terrainLayout.openSubterrains", { all: true });
        if (all) fail(`Open Subterrains (all) after the partial resize failed: ${all}`);
        await editorUp();
        await settled(page);
      }
      await page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);
    }

    // Stage 7: a kind the map had no file of when it was split (the regions, taken out of the layout as a map without a
    // war3map.w3r splits): the first region (add_region) goes into the subterrain holding its minimum corner, numbered
    // from its range, never beside the layout as map/war3map.w3r.json; the project packs with it, the placed-object files
    // byte for byte the ones of the same project merged flat (`w3proj terrain merge`); the AI undo takes the kind out.
    {
      const layoutPath = join(map, "terrain", "terrain.json");
      const text = readFileSync(layoutPath, "utf8");
      const lay = JSON.parse(text);
      const regionsOf = (s) => join(map, "terrain", s.folder, "regions.json");
      const had = lay.subterrains.flatMap((s) => (existsSync(regionsOf(s)) ? JSON.parse(readFileSync(regionsOf(s), "utf8")).regions : []));
      const without = text.replace(/,\n {4}"regions": \{[^}]*\}/, "");
      if (had.length || without === text || !lay.objects?.regions) fail(`the project's regions can't be taken out for the check (${had.length} regions, objects ${lit(lay.objects)})`);
      else {
        writeFileSync(layoutPath, without);
        for (const s of lay.subterrains) rmSync(regionsOf(s));
        await page.evaluate(`w3.workspace.refresh()`);
        await settled(page);
        const absent = await page.evaluate(`w3.workspace.readText("map/war3map.w3r.json").then(() => false, () => true)`);
        if (!absent) fail("with the regions out of the layout map/war3map.w3r.json still reads (control)");
        const ne = lay.subterrains.find((s) => s.name === "north_east");
        const left = lay.offset[0] + 128 * (ne.x + 2), bottom = lay.offset[1] + 128 * (ne.y + 2);
        const added = await tool("add_region", { name: "First", left, bottom, right: left + 256, top: bottom + 256 }).then(() => null, (e) => String(e.message ?? e));
        if (added) fail(`add_region in the split project without regions: ${added}`);
        await settled(page);
        if (existsSync(join(map, "war3map.w3r.json"))) fail("the first region was saved beside the subterrains as map/war3map.w3r.json");
        const after = JSON.parse(readFileSync(layoutPath, "utf8"));
        if (!after.objects?.regions) fail(`terrain.json's objects after the first region: ${lit(after.objects)}`);
        const missing = after.subterrains.filter((s) => !existsSync(regionsOf(s))).map((s) => s.name);
        if (missing.length) fail(`after the first region these subterrains have no regions.json: ${lit(missing)}`);
        const neRegions = existsSync(regionsOf(ne)) ? JSON.parse(readFileSync(regionsOf(ne), "utf8")).regions : [];
        const ranges = Array.isArray(ne.idRange[0]) ? ne.idRange : [ne.idRange];
        if (neRegions.length !== 1 || neRegions[0].name !== "First" || !ranges.some(([lo, hi]) => neRegions[0].index >= lo && neRegions[0].index <= hi)) fail(`north_east's regions.json holds ${lit(neRegions)}, not the region First numbered from ${lit(ranges)}`);
        // Packed (derived files as they are: the pathing and minimap aren't the point), and the same project merged flat.
        const flags = ["--keep-script", "--allow-terrain-only-derived", "--allow-stale-script"];
        const splitMap = join(folder, "subterrains-first-region.w3x"), flatCopy = join(folder, "subterrains-first-region-flat"), flatMap = join(folder, "subterrains-first-region-flat.w3x");
        rmSync(flatCopy, { recursive: true, force: true });
        cpSync(root, flatCopy, { recursive: true });
        const merged = spawnSync(cli, ["terrain", "merge", flatCopy], { encoding: "utf8" });
        if (merged.status !== 0) fail(`\`w3proj terrain merge\` of a copy: ${(merged.stdout + merged.stderr).trim().slice(-300)}`);
        else if (!existsSync(join(flatCopy, "map", "war3map.w3r.json"))) fail("the merged copy has no map/war3map.w3r.json");
        // The flat copy keeps its derived files in map/, taken as they are with --force-stale.
        for (const [proj, out, more] of [[root, splitMap, []], [flatCopy, flatMap, ["--force-stale"]]]) {
          const r = spawnSync(cli, ["pack", proj, ...fixtureTriggerData(proj), "-o", out, ...flags, ...more], { encoding: "utf8" });
          if (r.status !== 0) fail(`\`w3proj pack\` of ${proj} after the first region: ${(r.stdout + r.stderr).trim().slice(-300)}`);
        }
        if (existsSync(splitMap) && existsSync(flatMap)) {
          for (const f of ["war3map.w3r", "war3map.doo", "war3mapUnits.doo"]) {
            const [a, b] = [splitMap, flatMap].map((m) => spawnSync(cli, ["cat", m, f], { maxBuffer: 1 << 26 }));
            if (a.status !== 0 || !a.stdout.length) fail(`no ${f} in the split project's map`);
            else if (!a.stdout.equals(b.stdout)) fail(`the split project's ${f} isn't the flat project's`);
          }
        }
        // The AI undo of the add (the edit made the file, so its undo deletes it): the regions leave the subterrains.
        const undone = await tool("undo_last_edit").then(() => null, (e) => String(e.message ?? e));
        if (undone) fail(`undo_last_edit of the first region: ${undone}`);
        await settled(page);
        const back = JSON.parse(readFileSync(layoutPath, "utf8"));
        if (back.objects?.regions || after.subterrains.some((s) => existsSync(regionsOf(s))) || existsSync(join(map, "war3map.w3r.json"))) fail(`after the undo the regions are still there (objects ${lit(back.objects)})`);
      }
    }

    // Stage 8: a Git merge of two branches that each added a range block leaves two subterrains' idRanges overlapping
    // and a creation number on two units (made here by hand, as the merge writes it). The Problems view lists the
    // overlap with a Re-assign fix (crates/w3proj terrain_ids.rs ranges_plan): the later subterrain's block moves above
    // every range, its peasant gets the number there and the custom script header's gg_unit_ name of it follows, the
    // earlier one's footman and its name stay; Check Terrain IDs is clean and the entry is gone. It was one edit: Undo
    // Last AI Edit puts every file back, and Re-assign Overlapping ID Ranges… by its command does it again.
    {
      await page.evaluate(`w3.editors.closeAll()`);
      await settled(page);
      const layoutPath = join(map, "terrain", "terrain.json");
      const lay = JSON.parse(readFileSync(layoutPath, "utf8"));
      const rangesOf = (s) => (Array.isArray(s.idRange[0]) ? s.idRange : [s.idRange]);
      const top = Math.max(...lay.subterrains.flatMap((s) => rangesOf(s).map((r) => r[1])));
      const block = Math.floor(top / 10000) * 10000 + 10000;
      const [a, b] = lay.subterrains;
      const unitsPath = (s) => join(map, "terrain", s.folder, "units.json");
      // A unit as the files hold it, without the place in the flat list some keep (`order`).
      const template = lay.subterrains.flatMap((s) => JSON.parse(readFileSync(unitsPath(s), "utf8")).units).map(({ order: _order, ...u }) => u)[0];
      const header = ["header.j", "header.lua"].map((f) => join(map, "triggers", f)).find((f) => existsSync(f)) ?? join(map, "triggers", "header.j");
      const comment = header.endsWith(".lua") ? "--" : "//";
      if (!template) fail("the project has no placed unit to copy for the overlap stage");
      else {
        const centre = (s) => [lay.offset[0] + 128 * (s.x + s.w / 2), lay.offset[1] + 128 * (s.y + s.h / 2), 0];
        const place = (s, id) => {
          const doc = JSON.parse(readFileSync(unitsPath(s), "utf8"));
          doc.units.push({ ...template, id, skinId: id, position: centre(s), editorId: block, waygate: -1 });
          writeFileSync(unitsPath(s), JSON.stringify(doc, null, 2) + "\n");
        };
        place(a, "hfoo");
        place(b, "hpea");
        for (const s of [a, b]) s.idRange = [...rangesOf(s), [block, block + 9999]];
        writeFileSync(layoutPath, JSON.stringify(lay, null, 2) + "\n");
        const headerWas = existsSync(header) ? readFileSync(header, "utf8") : "";
        writeFileSync(header, `${headerWas}${comment} gg_unit_hfoo_${block} gg_unit_hpea_${block}\n`);
        await page.evaluate(`w3.workspace.refresh()`);
        await settled(page);
        const merged = snapshot(map);
        const listed = await page.evaluate(`w3.services.get("w3.problems").then((s) => s.run()).then((list) => list.filter((p) => /idRanges of subterrains/.test(p.message)).map((p) => ({ message: p.message, location: p.location, fixes: (p.fixes ?? []).map((f) => f.label) })), (e) => String(e?.message ?? e))`);
        if (!Array.isArray(listed) || listed.length !== 1 || ![`"${a.name}" and "${b.name}"`, `"${b.name}" and "${a.name}"`].some((pair) => listed[0].message.includes(pair)) || lit(listed[0].fixes) !== lit(["Re-assign"]) || listed[0].location !== "map/terrain/terrain.json") fail(`the Problems view lists the overlap as ${lit(listed)}`);
        const fixed = await page.evaluate(`(async () => { const s = await w3.services.get("w3.problems"); const p = s.problems().find((q) => /idRanges of subterrains/.test(q.message)); if (!p) return "no entry"; await p.fixes[0].run(); return null; })().catch((e) => String(e?.message ?? e))`);
        await settled(page);
        const after = () => {
          const l = JSON.parse(readFileSync(layoutPath, "utf8"));
          const byName = (n) => l.subterrains.find((s) => s.name === n);
          const numbers = (s, id) => JSON.parse(readFileSync(unitsPath(s), "utf8")).units.filter((u) => u.id === id && u.editorId >= block).map((u) => u.editorId);
          return { a: rangesOf(byName(a.name)), b: rangesOf(byName(b.name)), foot: numbers(a, "hfoo"), peasant: numbers(b, "hpea"), header: readFileSync(header, "utf8").split("\n").filter((x) => x.includes("gg_unit_")).join("|") };
        };
        const want = (fresh) => lit({ a: [...rangesOf(a)], b: [...rangesOf(b).slice(0, -1), [fresh, fresh + 9999]], foot: [block], peasant: [fresh], header: `${comment} gg_unit_hfoo_${block} gg_unit_hpea_${fresh}` });
        if (fixed) fail(`the Problems view's Re-assign fix failed: ${fixed}`);
        else if (lit(after()) !== want(block + 10000)) fail(`after Re-assign: ${lit(after())}, not ${want(block + 10000)}`);
        const checked = await page.evaluate(`w3.commands.execute("w3.terrainLayout.checkIds", { quiet: true }).then((r) => ({ errors: r.errors, overlaps: r.overlaps.length, duplicates: r.duplicates.length }), (e) => String(e?.message ?? e))`);
        if (lit(checked) !== lit({ errors: false, overlaps: 0, duplicates: 0 })) fail(`Check Terrain IDs after Re-assign: ${lit(checked)}`);
        const left = await page.evaluate(`w3.services.get("w3.problems").then((s) => s.run()).then((list) => list.filter((p) => /idRanges|Creation number/.test(p.message)).map((p) => p.message))`);
        if (left.length) fail(`after Re-assign the Problems view still lists ${lit(left)}`);
        const undone = await tool("undo_last_edit").then(() => null, (e) => String(e.message ?? e));
        await settled(page);
        if (undone) fail(`Undo Last AI Edit of Re-assign: ${undone}`);
        else if (differ(merged, snapshot(map)).length) fail(`Undo Last AI Edit of Re-assign left ${differ(merged, snapshot(map)).join(", ")} changed`);
        const again = await run("w3.terrainLayout.fixRanges", { apply: true, quiet: true });
        await settled(page);
        if (again) fail(`Re-assign Overlapping ID Ranges… by its command: ${again}`);
        else if (lit(after()) !== want(block + 10000)) fail(`after the command: ${lit(after())}, not ${want(block + 10000)}`);
      }
    }

    // Merge Subterrains is gone from the app (the split layout is the only one): no command by that name.
    if (await page.evaluate(`w3Workbench.commands.all().some((c) => c.id === "w3.terrainLayout.merge" || c.id === "w3.terrainLayout.split")`)) fail("the palette still has Merge Subterrains or Split Terrain into Subterrains");
    if (await page.evaluate(`w3.workspace.readText("map/war3map.w3e.txt")`) !== assembled) fail("the terrain read at the end isn't the one the subterrains held");
  } finally {
    await page.evaluate(`(() => { if (window.__subKept) w3.window.confirm = window.__subKept; delete window.__subKept; })()`).catch(() => {});
    await page.evaluate(`(() => { window.__subGroup?.dispose(); delete window.__subGroup; delete window.__subEd; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}

/** Edit Terrain Layout (terrain-layout/editor.ts), by the mouse: a new map's one subterrain main cut into 2×2 by
 *  Columns + and Rows +, applied as drawn; then a subterrain drawn along the west
 *  side, its east side dragged two corners further, renamed, previewed (what moves), applied as one change (folders and
 *  terrain.json as drawn), and Undo takes the whole change back (every file of map/terrain/ as before). The editor's
 *  pictures go to target/app-smoke/terrain-layout-*.png. */
async function terrainLayoutEditor(page, found) {
  const fail = (what) => found.push(`terrainLayoutEditor: ${what}`);
  await page.evaluate(`(() => { window.__tleKept = { confirm: w3.window.confirm, inputBox: w3.window.inputBox }; w3.window.confirm = async () => true; })()`);
  try {
    const tool = mcpTool(page), hands = new Hands(page);
    const folder = join(work, "terrain-layout");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    await tool("new_map", { name: "Layout", width: 32, height: 32, folder });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 30000);
    await tool("save_project");
    await settled(page);
    const root = await page.evaluate(`w3.workspace.project()?.root`);
    const map = join(root, "map");
    const editor = async () => JSON.parse(await tool("get_subterrains")).editor;
    const shot = async (name) => {
      const s = await page.send("Page.captureScreenshot", { format: "png" }).catch(() => null);
      if (s) writeFileSync(join(work, `terrain-layout-${name}.png`), Buffer.from(s.data, "base64"));
    };
    // Corner (x, y) on the page, by the editor's own view (get_subterrains editor.view).
    const at = (v, x, y) => ({ x: v.left + v.width / 2 + (x - v.cx) * v.scale, y: v.top + v.height / 2 - (y - v.cy) * v.scale });

    // The terrain side view's entry opens the tab (the command it runs).
    await page.evaluate(`w3.commands.execute("w3.terrainLayout.edit")`);
    await until("the Terrain Layout tab", () => page.evaluate(`w3.editors.activePath() === "w3:terrain-layout" && !!document.querySelector(".layout-stage canvas") && !!document.querySelector('button[data-layout="cols+"]')`), 20000);
    // A new map is split already: one subterrain main over the canvas (no flat mode, no Split Terrain).
    let e = await until("the new map's layout in the editor", async () => { const s = await editor(); return s?.mode === "split" && s.view.width > 0 ? s : null; }, 20000);
    const layoutOf = () => JSON.parse(readFileSync(join(map, "terrain", "terrain.json"), "utf8"));
    const [W, H] = layoutOf().corners;
    if (lit(e.draft.map((d) => [d.name, d.x, d.y, d.w, d.h])) !== lit([["main", 0, 0, W, H]])) fail(`the new map's draft is ${lit(e.draft)}, not main over the canvas`);
    // Cut into 2 × 2 by Columns + and Rows + (each a cut through the widest column or row), applied as one change.
    await hands.click('button[data-layout="cols+"]');
    await hands.click('button[data-layout="rows+"]');
    e = await until("a 2×2 draft", async () => { const s = await editor(); return s?.draft.length === 4 ? s : null; }, 10000);
    await until("the cut's preview", async () => !!(await editor())?.preview, 20000).catch(async () => fail(`no preview of the cut: ${lit((await editor())?.refusal)}`));
    await shot("split-grid");
    await hands.click('button[data-layout="apply"]');
    await until("four subterrains on disk", () => layoutOf().subterrains.length === 4, 30000).catch(() => fail(`Apply left terrain.json with ${lit(layoutOf().subterrains.map((s) => s.name))}`));
    await settled(page);
    const x = Math.floor(W / 2), row = Math.floor(H / 2);
    const cell = (cx, cy) => layoutOf().subterrains.find((s) => s.x === cx && s.y === cy);
    const [swName, seName, nwName, neName] = [cell(0, 0), cell(x, 0), cell(0, row), cell(x, row)].map((s) => s?.name);
    const want = [[swName, 0, 0, x, row], [seName, x, 0, W - x, row], [nwName, 0, row, x, H - row], [neName, x, row, W - x, H - row]];
    const sorted = (list) => [...list].sort((a, b) => a[2] - b[2] || a[1] - b[1]);
    if (swName !== "main" || lit(sorted(layoutOf().subterrains.map((s) => [s.name, s.x, s.y, s.w, s.h]))) !== lit(want)) fail(`the cut as drawn: ${lit(layoutOf().subterrains.map((s) => [s.name, s.x, s.y, s.w, s.h]))}, wanted ${lit(want)}`);

    // Draw a subterrain along the west side (corners 0–3, the whole height of the south-west one).
    e = await until("the cut layout in the editor", async () => { const s = await editor(); return s?.mode === "split" && s.draft.length === 4 && !s.pending ? s : null; }, 20000);
    await hands.click('button[data-layout="draw"]');
    await hands.drag(at(e.view, 0.5, 0.5), at(e.view, 3.5, row - 0.5));
    e = await until("the drawn subterrain", async () => { const s = await editor(); return s?.draft.some((d) => d.name === "new") ? s : null; }, 10000).catch(async () => { fail(`drawing gave the draft ${lit((await editor())?.draft)}`); return null; });
    if (!e) return;
    const drawn = e.draft.find((d) => d.name === "new");
    if (lit([drawn.x, drawn.y, drawn.w, drawn.h, drawn.from]) !== lit([0, 0, 4, row, []])) fail(`the drawn subterrain is ${lit(drawn)}`);
    // Resized: its east side dragged from corner line 4 to 6 (Select, it is selected after drawing).
    await hands.click('button[data-layout="select"]');
    await hands.drag(at(e.view, 4, row / 2), at(e.view, 6, row / 2));
    e = await until("the resize", async () => { const s = await editor(); return s?.draft.find((d) => d.name === "new")?.w === 6 ? s : null; }, 10000).catch(async () => { fail(`dragging the east side gave ${lit((await editor())?.draft.find((d) => d.name === "new"))}`); return editor(); });
    const sw = e.draft.find((d) => d.name === swName);
    if (lit([sw?.x, sw?.w]) !== lit([6, x - 6])) fail(`${swName} after the resize: ${lit(sw)}`);
    // Renamed (the question answered).
    await page.evaluate(`(() => { w3.window.inputBox = async () => "west_strip"; })()`);
    await hands.click('button[data-layout="rename"]');
    e = await until("the rename", async () => { const s = await editor(); return s?.draft.some((d) => d.name === "west_strip") ? s : null; }, 10000).catch(async () => { fail(`the rename left ${lit((await editor())?.draft.map((d) => d.name))}`); return editor(); });
    e = await until("the preview", async () => { const s = await editor(); return s?.preview ? s : null; }, 20000).catch(async () => { fail(`no preview: ${lit((await editor())?.refusal)}`); return editor(); });
    if (!e.changes.some((c) => /^New: west_strip, 6×\d+ at 0,0/.test(c))) fail(`the draft's changes say ${lit(e.changes)}`);
    if (!e.preview?.written.includes("map/terrain/west_strip/terrain.txt")) fail(`the preview doesn't write west_strip's terrain: ${lit(e.preview?.written)}`);
    await shot("draft");
    // Applied as one change; Undo takes it back.
    const terrainDir = join(map, "terrain");
    const before = snapshot(terrainDir);
    await hands.click('button[data-layout="apply"]');
    await until("west_strip on disk", () => existsSync(join(terrainDir, "west_strip", "terrain.txt")), 30000).catch(() => fail("Apply wrote no map/terrain/west_strip/terrain.txt"));
    await settled(page);
    const subs = sorted(layoutOf().subterrains.map((s) => [s.name, s.x, s.y, s.w, s.h]));
    if (lit(subs) !== lit(sorted([[swName, 6, 0, x - 6, row], [seName, x, 0, W - x, row], [nwName, 0, row, x, H - row], [neName, x, row, W - x, H - row], ["west_strip", 0, 0, 6, row]]))) fail(`terrain.json after Apply: ${lit(subs)}`);
    e = await until("the editor on the applied layout", async () => { const s = await editor(); return s && !s.pending && s.canUndo ? s : null; }, 20000).catch(async () => { fail(`after Apply the editor says ${lit(await editor())}`); return null; });
    await shot("applied");
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await until("the change taken back", () => !existsSync(join(terrainDir, "west_strip")), 30000).catch(() => fail("Undo left map/terrain/west_strip/"));
    await settled(page);
    const back = snapshot(terrainDir);
    const differ = [...new Set([...before.keys(), ...back.keys()])].filter((k) => before.get(k) !== back.get(k));
    if (differ.length) fail(`after Undo these map/terrain/ files differ from before Apply: ${differ.join(", ")}`);
    e = await until("the editor after Undo", async () => { const s = await editor(); return s?.draft.length === 4 && s.canRedo ? s : null; }, 20000).catch(async () => { fail(`after Undo the editor says ${lit((await editor())?.draft)}`); return null; });

    // A draft isn't lost without a word: no save writes it, and closing the tab, closing every editor (a project switch,
    // quitting) asks first.
    const holds = () => page.evaluate(`w3Workbench.editors.holdsDrafts()`);
    if (await holds()) fail("without a draft the editors say they hold one (control)");
    await hands.click('button[data-layout="cols+"]');
    await until("a new draft", async () => !!(await editor())?.pending, 10000);
    if (!(await holds())) fail("a drawn draft isn't told to the quit guard");
    await page.evaluate(`(() => { window.__tleAsk = w3Workbench.editors.confirm; window.__tleAsked = []; window.__tleAnswer = "Cancel"; w3Workbench.editors.confirm = async (m, ...a) => { window.__tleAsked.push([m, a]); return window.__tleAnswer; }; })()`);
    const asked = () => page.evaluate(`window.__tleAsked.splice(0)`);
    const open = () => page.evaluate(`w3.editors.openPaths().includes("w3:terrain-layout")`);
    const onDisk = snapshot(terrainDir);
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    if ((await asked()).length || !(await editor())?.pending || [...snapshot(terrainDir)].join() !== [...onDisk].join()) fail("Save All asked about, wrote or dropped the layout draft");
    if ((await page.evaluate(`w3Workbench.editors.closeAllAsking()`)) !== false || !(await open())) fail("Cancel didn't keep the editors when closing them all");
    const q = await asked();
    if (q.length !== 1 || !/layout draft isn't applied/.test(q[0][0]) || lit(q[0][1]) !== lit(["Discard", "Cancel"])) fail(`closing them all asked ${lit(q)}`);
    await page.evaluate(`w3Workbench.editors.closeActive()`);
    if (!(await open()) || (await asked()).length !== 1 || !(await editor())?.pending) fail("Cancel didn't keep the tab and its draft");
    await page.evaluate(`window.__tleAnswer = "Discard"; undefined`);
    await page.evaluate(`w3Workbench.editors.closeActive()`);
    if ((await open()) || (await asked()).length !== 1 || (await holds())) fail("Discard didn't close the tab");
  } finally {
    await page.evaluate(`(() => { if (window.__tleKept) Object.assign(w3.window, window.__tleKept); delete window.__tleKept; if (window.__tleAsk) w3Workbench.editors.confirm = window.__tleAsk; delete window.__tleAsk; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}

/** The shadow update a save makes says how many doodads it left out when only some models can't be read ("N doodads left
 *  out, their models couldn't be read"; none at all unreadable is the refusal resizeRefusedShadows checks). The control:
 *  the same save without the doodad whose model isn't there says nothing of the kind, and the stored file is written. */
async function shadowLeftOut(page, found) {
  const fail = (what) => found.push(`shadow left out: ${what}`);
  await page.evaluate(`(() => { window.__leftKept = { warn: w3.window.showWarning, confirm: w3.window.confirm }; window.__leftWarned = []; w3.window.confirm = async () => true; w3.window.showWarning = async (m) => { window.__leftWarned.push(String(m)); return "Apply"; }; })()`);
  try {
    const tool = mcpTool(page);
    const folder = join(work, "shadow-left-out");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    await tool("new_map", { name: "ShadowLeftOut", width: 64, height: 64, folder });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    const save = async () => { await settled(page); await page.evaluate(`w3.editors.saveAll()`); await settled(page); };
    const warned = () => page.evaluate(`window.__leftWarned.splice(0)`);
    // Two doodads that bake a shadow, one with a model that is there.
    const good = JSON.parse(await tool("create_object", { kind: "doodads", base: "LOrb" })).id;
    const bad = JSON.parse(await tool("create_object", { kind: "doodads", base: "LOrb" })).id;
    await tool("place_objects", { objects: [{ id: good, x: -256, y: 0 }] });
    await tool("sculpt_terrain", { mode: "raise", amount: 256, left: -1024, bottom: -256, right: -768, top: 256 });
    await save();
    const control = (await warned()).filter((m) => /left out|left as it is/.test(m));
    if (control.length) return fail(`the save without an unreadable model warned: ${lit(control)}`);
    await tool("set_object_fields", { kind: "doodads", id: bad, changes: [{ field: "dfil", value: "NoSuchShadowModel.mdl" }] });
    await tool("place_objects", { objects: [{ id: bad, x: 256, y: 0 }, { id: bad, x: 512, y: 0 }] });
    await tool("sculpt_terrain", { mode: "raise", amount: 256, left: 768, bottom: -256, right: 1024, top: 256 });
    await save();
    const said = await warned();
    if (!said.some((m) => /2 doodads left out, their models couldn't be read/.test(m))) fail(`no "2 doodads left out" warning: ${lit(said)}`);
    if (said.some((m) => /left as it is/.test(m))) fail(`the update was refused, not partial (the good model couldn't be read?): ${lit(said)}`);
  } finally {
    await page.evaluate(`(() => { const k = window.__leftKept; if (k) { w3.window.showWarning = k.warn; w3.window.confirm = k.confirm; } delete window.__leftKept; delete window.__leftWarned; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}
/** A project's map/ files by path (snapshot), with the flat terrain, object and derived files as the app reads them in
 *  the split layout (map/terrain/ and build/derived/ hold them). */
const mapSnapshot = (root) => {
  const files = snapshot(join(root, "map"));
  for (const name of ["war3map.w3e.txt", "war3map.doo.json", "war3mapUnits.doo.json", "war3map.w3r.json", "war3map.wpm", "war3map.shd", "war3mapMap.blp", "war3map.mmp.json"]) {
    if (!files.has(name)) { const h = mapHash(join(root, "map", name)); if (h !== undefined) files.set(name, h); }
  }
  return files;
};

/** The sections of a w3e text as arrays of one value per corner (a section is `[name] all v`, or `[name]` and rows: a
 *  value per character, per space-separated word for height, "v*n" repeating one). */
function w3eSections(text) {
  const head = text.split("\n[")[0], out = { head: head.split("\n").filter((l) => /^(ground|cliffs|custom-tilesets) /.test(l)), cw: 0, ch: 0 };
  const size = /^corners (\d+) (\d+)/m.exec(head);
  out.cw = Number(size[1]); out.ch = Number(size[2]);
  const n = out.cw * out.ch;
  for (const part of text.split("\n[").slice(1)) {
    const name = part.slice(0, part.indexOf("]"));
    const body = part.slice(part.indexOf("]") + 1);
    const all = /^ all (\S+)/.exec(body);
    if (all) { out[name] = Array(n).fill(all[1]); continue; }
    const rows = body.trim().split("\n");
    out[name] = rows.flatMap((r) => (name === "height" ? r.trim().split(/\s+/).flatMap((v) => { const [x, k] = v.split("*"); return Array(Number(k ?? 1)).fill(x); }) : [...r]));
  }
  return out;
}

/** TurtleRock v2.0's w3e has the cliff list CLdi CLgr CLno CFdi CFgr CWsn … while the tileset's own would run without
 *  CLno, and its ground list differs from it too: cliff numbers follow the file's own cliff list (CLno's slot stays),
 *  never the ground list or the game's order. A Cliff Increase and a Decrease by mouse with another cliff type
 *  chosen each, Ctrl+S, the saved war3map.w3e.txt read: every corner whose cliff type changed names the chosen cliff
 *  in the file's own list (CFgr is 4 there, CWsn after CLno 5), the corners the stroke changed are within one brush
 *  of the click, and the rest is as before. Skipped without the map (W3PROJ_CORPUS, else smoketest_maps). */
async function turtleCliffSave(page, found) {
  const fail = (what) => found.push(`TurtleRock cliff save: ${what}`);
  const map = join(process.env.W3PROJ_CORPUS ?? join(mainCheckout(repo), "smoketest_maps"), "12_w3c_251104_0950_TurtleRock_v2.0.w3x");
  if (!existsSync(map)) { console.log(`TurtleRock cliff save: skipped, ${map} isn't there`); return; }
  const hands = new Hands(page);
  try {
    const base = join(work, "turtle-cliff");
    rmSync(base, { recursive: true, force: true });
    mkdirSync(base, { recursive: true });
    const copy = join(base, "TurtleRock.w3x"), dir = join(base, "project");
    cpSync(map, copy);
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.backend.invoke("project_unpack", { map: ${lit(copy)}, dir: ${lit(dir)}, allowIncomplete: false, install: ${lit(game ?? gamePath(repo))} }); })()`);
    const ground = join(dir, "map", "war3map.w3e.txt");
    const TXT = "map/war3map.w3e.txt";
    const read = () => w3eSections(readMapFile(ground, "utf8"));
    const first = read();
    // Entries 15 (CYdi) and 16 (CYsq) aren't offered: a corner's cliff type is 0 to 14, 15 is reserved and 16 doesn't fit.
    const OPTIONS = "-1=Match the ground, 0=Dirt cliff (CLdi), 1=Grass cliff (CLgr), 3=Dirt cliff (CFdi), 4=Grass cliff (CFgr), 5=Snow cliff (CWsn), 6=Grass cliff (CWgr), 7=Desert cliff (CBde), 8=Grass cliff (CBgr), 9=Dirt cliff (CNdi), 10=Snow cliff (CNsn), 11=Grass cliff (CAgr), 12=Dirt cliff (CAdi), 13=Grass cliff (CCgr), 14=Dirt cliff (CCdi)";
    const LIST = ["CLdi", "CLgr", "CLno", "CFdi", "CFgr", "CWsn"];
    if (!first.head.includes(`cliffs ${LIST.join(" ")} CWgr CBde CBgr CNdi CNsn CAgr CAdi CCgr CCdi CYdi CYsq`) || first.head.some((l) => l === "custom-tilesets 1")) {
      return fail(`the map's cliff list isn't the one the check knows (control): ${first.head.join(" | ")}`);
    }
    await page.evaluate(`w3.workspace.open(${lit(dir)})`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`));
    await page.evaluate(`w3.editors.open(${lit(TXT)})`);
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)}`), 60000);
    let quietSince = 0;
    await until("the terrain editor's files", async () => {
      const busy = await page.evaluate(`w3Workbench.game.readsPending > 0 || [...document.querySelectorAll("span.muted")].some((e) => !e.hidden && e.textContent === "Working…")`);
      if (busy) { quietSince = 0; return false; }
      quietSince ||= Date.now();
      return Date.now() - quietSince > 1000;
    }, 120000);
    await page.evaluate(`[...document.querySelectorAll("button, .tab, [role=tab]")].find((b) => b.textContent.trim() === "Terrain")?.click()`);
    await until("the tools", () => page.evaluate(`!!document.querySelector('button.tool-button[title^="+1:"]')`), 20000);
    const canvas = await hands.where(".terrain-view canvas, canvas");
    const hash0 = hash(ground);
    // Ctrl+S in the tab, then at rest.
    const save = async () => {
      await settled(page);
      await hands.key("s", "KeyS", 83, 2);
      await until("the file saved", () => page.evaluate(`!w3.editors.isDirty(${lit(TXT)})`), 30000);
      await settled(page);
    };
    /** Chooses the cliff type whose option has the cliff list's number `n`, and says what the option is called. */
    const choose = async (n, tool) => {
      await page.evaluate(`document.querySelector('button.tool-button[title^=${lit(tool)}]').click()`);
      const label = await page.evaluate(`(() => {
        const s = [...document.querySelectorAll("label.terrain-tool-opt")].find((l) => l.textContent.startsWith("Cliff type"))?.querySelector("select");
        const o = s && [...s.options].find((o) => o.value === ${lit(String(n))});
        if (!o) return null;
        s.value = o.value; s.dispatchEvent(new Event("change", { bubbles: true }));
        return [...s.options].map((o) => o.value + "=" + o.textContent).join(", ");
      })()`);
      if (label === null) fail(`the cliff type choice has no number ${n} (the file's own list: ${LIST[n]})`);
      // The choice's numbers are the file's own list's, CLno's 2 left out and nothing after it moved.
      else if (label !== OPTIONS) fail(`the cliff type choice is "${label}", not the file's own list: "${OPTIONS}"`);
      return label === null ? null : label.split(", ").find((o) => o.startsWith(`${n}=`));
    };
    const press = async (title, at) => {
      await hands.mouse("mouseMoved", at.x, at.y);
      await hands.mouse("mousePressed", at.x, at.y, 1);
      await hands.mouse("mouseReleased", at.x, at.y);
      await until("the stroke to mark the file changed", () => page.evaluate(`w3.editors.isDirty(${lit(TXT)})`), 10000).catch(() => fail(`${title} by mouse at ${at.x},${at.y} left the file unchanged`));
      await save();
    };
    /** What changed from `before` to now, checked: the corners whose layer or cliff type changed, all of them within a
     *  brush of each other, the ones that now stand on a cliff of the chosen type, and no section changed elsewhere. */
    const check = (what, before, n, tile, added) => {
      const now = read(), w = now.cw;
      // The save adds the new cliff's ground tile (`added`) after the map's own six ground tiles, as the World Editor's
      // does for a cliff type drawn whose ground tile the list lacks (we-compare cliff-ground-*: those added go in the
      // order their cliffs are met from the south); nothing else in these lines changes.
      const tiles = (h) => h.find((l) => l.startsWith("ground "))?.split(" ").slice(1) ?? [];
      const rest = (h) => h.filter((l) => !l.startsWith("ground ")).join("|");
      const was = tiles(before.head), is = tiles(now.head), own = tiles(first.head);
      const want = new Set([...was, added]);
      if (rest(now.head) !== rest(before.head) || is.length !== want.size || !is.every((t) => want.has(t)) || is.slice(0, own.length).join() !== own.join()) {
        return fail(`${what}: the ground, cliff or custom-tilesets lines aren't the ones before with ${added} added after the map's own tiles: ${now.head.join(" | ")}`);
      }
      const moved = [];
      for (let i = 0; i < w * now.ch; i++) {
        if (now["cliff-texture"][i] !== before["cliff-texture"][i] || now.layer[i] !== before.layer[i]) moved.push(i);
      }
      if (!moved.length) return fail(`${what}: no corner changed (control)`);
      const xs = moved.map((i) => i % w), ys = moved.map((i) => Math.floor(i / w));
      if (Math.max(...xs) - Math.min(...xs) > 12 || Math.max(...ys) - Math.min(...ys) > 12) return fail(`${what}: the changed corners span ${Math.max(...xs) - Math.min(...xs)} by ${Math.max(...ys) - Math.min(...ys)} corners, more than a brush`);
      const layerMoved = moved.filter((i) => now.layer[i] !== before.layer[i]);
      if (!layerMoved.length) return fail(`${what}: no corner changed its level (control)`);
      for (const i of moved) {
        const type = parseInt(now["cliff-texture"][i], 36);
        if (type !== n && now["cliff-texture"][i] !== before["cliff-texture"][i]) return fail(`${what}: corner ${i % w},${Math.floor(i / w)} got cliff type ${type}, which in the file's own list is ${LIST[type] ?? type}, not ${LIST[n]} (${tile})`);
      }
      // The corners the stroke moved hold the chosen type.
      const typed = layerMoved.filter((i) => parseInt(now["cliff-texture"][i], 36) === n).length;
      if (typed === 0) return fail(`${what}: none of the ${layerMoved.length} corners with a new level has cliff type ${n} (${LIST[n]}, ${tile}); first ones: ${layerMoved.slice(0, 4).map((i) => now["cliff-texture"][i]).join(",")}`);
      const movedSet = new Set(moved);
      for (const name of Object.keys(now)) {
        if (!Array.isArray(now[name]) || name === "layer" || name === "cliff-texture" || name === "head") continue;
        let off = 0;
        for (let i = 0; i < now[name].length; i++) if (now[name][i] !== before[name][i] && !movedSet.has(i)) off++;
        // Height, the cliff variation and the water's flags follow the stroke's own corners and their neighbours (a
        // cliff tile's four corners): a brush of the size away, none far off.
        if (off && !["height", "cliff-variation", "water", "water-bits", "flags", "texture", "variation"].includes(name)) return fail(`${what}: ${off} corners' ${name} changed away from the changed corners`);
        if (off) {
          const far = [];
          for (let i = 0; i < now[name].length; i++) {
            if (now[name][i] === before[name][i]) continue;
            if (!moved.some((m) => Math.abs((m % w) - (i % w)) <= 12 && Math.abs(Math.floor(m / w) - Math.floor(i / w)) <= 12)) far.push(i);
          }
          if (far.length) return fail(`${what}: ${far.length} corners' ${name} changed far from the changed corners`);
        }
      }
      return now;
    };
    // Increase: CFgr, the 4 of the file's list (the tileset's own list has no CLno, the game's tile list is another order).
    const labelUp = await choose(4, "+1:");
    await press("+1:", { x: canvas.x - 120, y: canvas.y - 40 });
    // check gives the sections read, or fail's number on a failure.
    const afterUp = check("Increase with CFgr", first, 4, labelUp ?? "Fall Grass cliff", "Fgrs");
    if (typeof afterUp !== "object") return;
    // Decrease: CWsn, the 5 after CLno's slot, somewhere else.
    const labelDown = await choose(5, "−1:");
    await press("−1:", { x: canvas.x + 120, y: canvas.y + 60 });
    const afterDown = check("Decrease with CWsn", afterUp, 5, labelDown ?? "Winter Snow cliff", "Wsnw");
    if (typeof afterDown !== "object") return;
    // Everything undone, saved: the file as it came.
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await save();
    if (hash(ground) !== hash0) fail("two undos and a save didn't give the file back as it came");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    // The map's Lua script isn't one its triggers make: the save leaves it and asks, and the answer here is none.
    await page.evaluate(`document.querySelectorAll(".toast[data-asks] .toast-close").forEach((b) => b.click())`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The map's cliff types (the Terrain Settings tab's list, the cliff tools' Cliff type box): on a new map (CLdi CLgr) CAdi is added from the game's
 *  list, a Cliff +1 by mouse with it chosen writes number 2 on the corners, removing it while in use asks for another
 *  entry and its corners get that one's number, one undo brings list and corners back, and a removal refused (in use,
 *  no replacement) leaves no change and no undo step. Read from the saved war3map.w3e.txt each time. */
async function cliffTypeList(page, found) {
  const fail = (what) => found.push(`cliff type list: ${what}`);
  const k = await terrainMap(page, "CliffList");
  const hands = new Hands(page);
  try {
    const read = () => w3eSections(readMapFile(k.w3e, "utf8"));
    const cliffsLine = () => read().head.find((l) => l.startsWith("cliffs ")) ?? "";
    const typed = (n) => read()["cliff-texture"].filter((v) => parseInt(v, 36) === n).length;
    if (cliffsLine() !== "cliffs CLdi CLgr") return fail(`a new Lordaeron map's cliff list should be CLdi CLgr (control): ${cliffsLine()}`);
    await k.tab("Terrain");
    await page.evaluate(`document.querySelector('button.tool-button[title^="+1:"]').click()`);
    // The cliff list is set up in the Terrain Settings tab; the cliff tools keep their Cliff type box.
    await openTerrainSettings(page);
    const addSel = `[...document.querySelectorAll(".terrain-cliffmgr select")].find((s) => s.options[0]?.textContent.startsWith("Add cliff type"))`;
    await until("the cliff list", () => page.evaluate(`!!${addSel}`), 20000);
    const addLabel = await page.evaluate(`${addSel}.options[0].textContent`);
    if (addLabel !== "Add cliff type… (2/15)") fail(`the add box says "${addLabel}"`);
    await page.evaluate(`(() => { const s = ${addSel}; s.value = "CAdi"; s.dispatchEvent(new Event("change")); })()`);
    await k.save();
    if (cliffsLine() !== "cliffs CLdi CLgr CAdi") return fail(`after adding CAdi the saved list is "${cliffsLine()}"`);
    await closeTerrainSettings(page);
    // The cliff type box offers it as number 2.
    const cliffSel = `[...document.querySelectorAll("label.terrain-tool-opt")].find((l) => l.textContent.startsWith("Cliff type"))?.querySelector("select")`;
    await until("CAdi in the cliff type box", () => page.evaluate(`!!${cliffSel} && [...${cliffSel}.options].some((o) => o.value === "2" && o.textContent.endsWith("(CAdi)"))`), 10000)
      .catch(async () => fail(`the cliff type box has no 2 = CAdi: ${await page.evaluate(`[...(${cliffSel}?.options ?? [])].map((o) => o.value + "=" + o.textContent).join(", ")`)}`));
    await page.evaluate(`(() => { const s = ${cliffSel}; s.value = "2"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    if (typed(2) !== 0) return fail("corners hold 2 before any cliff is made (control)");
    const canvas = await hands.where(".terrain-view canvas, canvas");
    await hands.mouse("mouseMoved", canvas.x, canvas.y);
    await hands.mouse("mousePressed", canvas.x, canvas.y, 1);
    await hands.mouse("mouseReleased", canvas.x, canvas.y);
    await until("the stroke", () => page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`), 10000).catch(() => fail("Cliff +1 by mouse left the terrain unchanged"));
    await k.save();
    const onTwo = typed(2);
    if (!onTwo) return fail(`Cliff +1 with CAdi chosen wrote no corner with number 2: ${[...new Set(read()["cliff-texture"])].join(",")}`);
    const withCliff = readFileSync(k.w3e, "utf8");

    // Refused: CAdi is in use, with no replacement given. Nothing changes, no undo step.
    const err = await page.evaluate(`(() => { try { window.__smokeEd.removeCliffType(2); return null; } catch (e) { return String(e.message ?? e); } })()`);
    if (!err || !/CAdi is in use/.test(err)) fail(`removing CAdi in use without a replacement wasn't refused: ${err}`);
    if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("the refused removal left the terrain unsaved");

    // Removed by hand: the ✕ asks which entry its corners get; CLgr (1).
    await openTerrainSettings(page);
    await until("CAdi's row", () => page.evaluate(`[...document.querySelectorAll(".terrain-cliffmgr .terrain-tilemgr-row")].some((r) => r.textContent.includes("(CAdi)"))`), 20000);
    await page.evaluate(`[...document.querySelectorAll(".terrain-cliffmgr .terrain-tilemgr-row")].find((r) => r.textContent.includes("(CAdi)")).querySelector("button").click()`);
    await until("the removal's question", () => page.evaluate(`!!document.querySelector(".terrain-cliffmgr-replace")`), 5000);
    await page.evaluate(`(() => { const s = document.querySelector(".terrain-cliffmgr-replace"); s.value = "1"; s.dispatchEvent(new Event("change")); })()`);
    const onOne = typed(1);
    await page.evaluate(`[...document.querySelectorAll(".terrain-cliffmgr .removing button")].find((b) => b.textContent === "Remove").click()`);
    await k.save();
    if (cliffsLine() !== "cliffs CLdi CLgr") fail(`after removing CAdi the list is "${cliffsLine()}"`);
    if (typed(2) !== 0 || typed(1) !== onOne + onTwo) fail(`CAdi's ${onTwo} corners didn't go to CLgr: ${typed(2)} on 2, ${typed(1)} on 1 (was ${onOne})`);
    // The choice followed its entry out: the box no longer offers 2.
    if (await page.evaluate(`[...${cliffSel}.options].some((o) => o.value === "2")`)) fail("the cliff type box still offers 2 after CAdi went");

    // One undo: list and corners as before the removal.
    await k.undo();
    await k.save();
    if (readFileSync(k.w3e, "utf8") !== withCliff) fail(`one undo didn't bring CAdi and its corners back: ${cliffsLine()}, ${typed(2)} corners on 2`);
  } finally {
    await page.evaluate(`w3.editors.close("w3:terrain-settings")`).catch(() => {});
    await k.done();
    await restoreWindow(page);
  }
}

/** An Ashenvale map's cliffs: the list is CAgr CAdi, and a dirt plateau and a grass plateau (cliffTile Adrt, Agrs) put both
 *  cliff types (0 and 1) on corners of the saved war3map.w3e. */
async function ashenvaleCliffs(page, found) {
  const fail = (what) => found.push(`Ashenvale cliffs: ${what}`);
  await page.evaluate(`(() => { window.__ashKept = { confirm: w3.window.confirm }; w3.window.confirm = async () => true; })()`);
  try {
    const tool = mcpTool(page);
    const folder = join(work, "ashenvale-cliffs");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    await tool("new_map", { name: "AshCliffs", width: 64, height: 64, tileset: "A", folder });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt" && !!document.querySelector(".model-stage canvas")`), 30000);
    await tool("set_cliff_level", { level: 3, left: -1400, right: -600, bottom: -400, top: 400, shape: "ellipse", cliffTile: "Adrt" });
    await tool("set_cliff_level", { level: 3, left: 600, right: 1400, bottom: -400, top: 400, shape: "ellipse", cliffTile: "Agrs" });
    await tool("save_project");
    await settled(page);
    const root = await page.evaluate(`w3.workspace.project()?.root`);
    const w3e = w3eSections(readMapFile(join(root, "map", "war3map.w3e.txt"), "utf8"));
    const list = w3e.head.find((l) => l.startsWith("cliffs ")) ?? "";
    if (list !== "cliffs CAgr CAdi") fail(`an Ashenvale map's cliff list is ${lit(list)}, not CAgr CAdi`);
    const used = (n) => w3e["cliff-texture"].filter((v) => parseInt(v, 36) === n).length;
    if (used(0) < 5 || used(1) < 5) fail(`corners with cliff type 0 (CAgr): ${used(0)}, type 1 (CAdi): ${used(1)}; each plateau should use its own`);
    // The view still makes a picture of it.
    await tool("terrain_screenshot", { maxSize: 64 }).catch((e) => fail(`terrain_screenshot: ${e.message}`));
  } finally {
    await page.evaluate(`(() => { if (window.__ashKept) w3.window.confirm = window.__ashKept.confirm; window.__ashKept = null; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The painter's Water tools on water without a cliff: a pit lowered by the height tools (sculpt_terrain lower), the Fill
 *  tool picked in the Water section, its area shown on hover and the terrain left as it was, a click filling the pit
 *  (water corners, no cliff level moved), the pathing map showing water (deep in the middle), undo and redo as one step,
 *  then saved: war3map.wpm on disk has the water, and the terrain opened again keeps the corners' water. */
async function waterTools(page, found) {
  const fail = (what) => found.push(`water tools: ${what}`);
  let k;
  try {
    rmSync(join(work, "WaterTools"), { recursive: true, force: true });
    k = await terrainMap(page, "WaterTools");
    const hands = new Hands(page);
    await k.tool("sculpt_terrain", { mode: "lower", amount: 150, left: -640, bottom: -640, right: 640, top: 640 });
    await k.save();
    const wet = () => page.evaluate(`window.__smokeEd.terrain.corners.filter((c) => c.hasWater).length`);
    const layers = () => page.evaluate(`window.__smokeEd.terrain.corners.map((c) => c.layer).join("")`);
    if (await wet()) return fail(`the new map has ${await wet()} water corners before the fill (control)`);
    const layersBefore = await layers();
    await k.tab("Terrain");
    await page.evaluate(`[...document.querySelectorAll(".painter-section")].find((s) => s.querySelector(".painter-section-title")?.textContent === "Water")
      ?.querySelectorAll(".tool-button").forEach((b) => { if (b.querySelector(".tool-label")?.textContent === "Fill") b.click(); })`);
    const picked = await page.evaluate(`[...document.querySelectorAll(".tool-button.active .tool-label")].map((e) => e.textContent).join()`);
    if (picked !== "Fill") return fail(`the Water section's Fill button isn't the active tool: ${lit(picked)}`);
    await page.evaluate(`(() => { const i = [...document.querySelectorAll(".painter-water-num")].find((e) => e.title.startsWith("How deep")); i.value = "100"; i.dispatchEvent(new Event("change")); })()`);
    await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get("map/war3map.w3e.txt")?.look(0, 0))()`);
    await settled(page);
    const c = await hands.where(".model-stage canvas");
    await hands.mouse("mouseMoved", c.x, c.y);
    const info = () => page.evaluate(`document.querySelector(".painter-water-info")?.textContent ?? ""`);
    await until("Fill's area shown before the click", async () => /^\d+ corners to /.test(await info()), 10000).catch(async () => fail(`Fill's area wasn't shown on hover: ${lit(await info())}`));
    const shown = Number(/^(\d+)/.exec(await info())?.[1] ?? NaN);
    if (await wet()) fail("showing Fill's area changed the terrain");
    await hands.click(".model-stage canvas");
    await settled(page);
    const n = await wet();
    if (n < 9) return fail(`Fill on the lowered pit made ${n} water corners`);
    if (n !== shown) fail(`Fill made ${n} water corners, its preview said ${shown}`);
    if (await layers() !== layersBefore) fail("Fill moved a cliff level");
    const under = await page.evaluate(`window.__smokeEd.terrain.corners.every((c) => !c.hasWater || c.water > c.height)`);
    if (!under) fail("Fill flagged a corner whose ground is above its surface");
    // The middle cell of the pathing map (64 × 64 tiles: cell 128, 128 is world 0, 0): water, too deep to walk.
    const middle = () => page.evaluate(`window.__smokeEd.pathing().then((p) => p.cells[(p.height / 2) * p.width + p.width / 2])`);
    const cellNow = await middle();
    if (cellNow & 0x40) fail(`the pathing map shows no water in the filled pit (cell ${cellNow.toString(16)})`);
    if (!(cellNow & 0x02)) fail(`the pit's middle, 100 deep, can be walked (cell ${cellNow.toString(16)})`);
    await k.undo();
    if (await wet()) fail(`undo left ${await wet()} water corners`);
    if (!((await middle()) & 0x40)) fail("after undo the pathing map still shows water");
    await page.evaluate(`w3.commands.execute("workbench.redo")`);
    await settled(page);
    if (await wet() !== n) fail(`redo gave ${await wet()} water corners, not ${n}`);
    await k.save();
    if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("the terrain is still marked as changed after the save");
    const wpm = readFileSync(join(k.root, "map", "war3map.wpm"));
    const saved = wpm[16 + 128 * wpm.readUInt32LE(8) + 128];
    if (saved & 0x40 || !(saved & 0x02)) fail(`the saved war3map.wpm's middle cell is ${saved?.toString(16)}: not deep water`);
    // Opened again: the corners keep their water.
    await page.evaluate(`window.__smokeEd = null; w3.editors.closeAll()`);
    await settled(page);
    await page.evaluate(`w3.commands.execute("w3.terrain.open")`);
    await until("the terrain editor again", () => page.evaluate(`!!window.__smokeEd && !!document.querySelector(".model-stage canvas")`), 30000);
    await settled(page);
    if (await wet() !== n) fail(`the terrain opened again has ${await wet()} water corners, ${n} were saved`);
  } finally {
    await k?.done().catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

export { areaLevels, areaReplaceCt0, ashenvaleCliffs, cliffTypeList, heightsPreserve, heightsUniform, liveWatch, mapShapeTools, mcpDescribeStyle,
  pasteWaitsForSizes, pathingImport, prefabs, pathingSquare, resizeDooV13, resizeLimits, resizeRefusedShadows, resizeUndo,
  resizeUndoQuiet, resizeUnreadable, shadowLeftOut, subterrains, terrainLayoutEditor, terrainSettingsEdit,
  terrainWiring, tileCleanup, tilesetUnreadable, tilesInPlace, tileTemplate, turtleCliffSave, verify3Steps,
  waterPathing, waterTools, wholeMapGround };
