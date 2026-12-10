// The app smoke test's checks of the MCP server's tools.
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { cli, cpSync, FIXTURE, game, hash, heightKit, join, lit, mcpTool, mkdirSync, readFileSync, readMapFile, restoreWindow,
  rmSync, settled, spawnSync, until, work, writeFileSync, writeMapFile } from "../app-smoke.mjs";

/** The MCP panel's GUIDES list shows a guide another program put into the guides folder (outside the project: no file
 *  event tells) once the panel is shown again, and while it's showing, once the window gets the focus back. The guide
 *  files are written and removed here, in the smoke app's own settings folder. */
async function mcpGuides(page, found) {
  try {
  const fail = (what) => found.push(`MCP guides: ${what}`);
  const folder = (await page.evaluate(`w3.backend.invoke("app_paths")`)).user_guides;
  const topics = ["smoke dropped shown", "smoke dropped focus", "smoke dropped idle"];
  const files = topics.map((t) => join(folder, `${t}.md`));
  const listed = () => page.evaluate(`[...document.querySelectorAll(".ext-desc")].map((d) => d.textContent).filter((t) => / yours$/.test(t))`);
  const write = (file, topic) => { mkdirSync(folder, { recursive: true }); writeFileSync(file, `# ${topic}\n\nA guide written by another program.\n`); };
  const before = await page.evaluate(`w3Workbench.views.active`);
  try {
    await page.evaluate(`w3.views.show("mcp")`);
    // The section's title comes with all of its rows (the panel draws the listing in one go, the user's guides too).
    await until("the GUIDES section", () => page.evaluate(`[...document.querySelectorAll(".ext-section-title")].some((t) => t.textContent === "GUIDES")`), 10000);
    if ((await listed()).some((t) => t.startsWith("smoke dropped"))) fail(`listed before it was written (control): ${lit(await listed())}`);
    // Written while another view is shown, then the MCP panel shown again.
    await page.evaluate(`w3.views.show("explorer")`);
    write(files[0], topics[0]);
    const served = await mcpTool(page)("read_guide", {});
    if (!served.includes(topics[0])) fail(`read_guide doesn't list the dropped guide (control): ${served.slice(0, 300)}`);
    await page.evaluate(`w3.views.show("mcp")`);
    await until("the dropped guide in the panel", async () => (await listed()).includes(`${topics[0]}: yours`), 5000)
      .catch(async () => fail(`showing the panel again doesn't list the guide dropped into the folder: ${lit(await listed())}`));
    // Written while the panel is showing: listed when the window comes back.
    write(files[1], topics[1]);
    await page.evaluate(`window.dispatchEvent(new Event("focus"))`);
    await until("the second dropped guide in the panel", async () => (await listed()).includes(`${topics[1]}: yours`), 5000)
      .catch(async () => fail(`the window coming back doesn't list the guide dropped into the folder: ${lit(await listed())}`));
    // Written while the panel is showing and nothing else happens (no focus, no view switch): found by its own look.
    write(files[2], topics[2]);
    await until("the third dropped guide in the panel", async () => (await listed()).includes(`${topics[2]}: yours`), 12000)
      .catch(async () => fail(`a guide dropped into the folder while the panel stays shown isn't listed without any event: ${lit(await listed())}`));
  } finally {
    for (const f of files) rmSync(f, { force: true });
    await page.evaluate(`window.dispatchEvent(new Event("focus"))`).catch(() => {});
    if (before) await page.evaluate(`w3.views.show(${lit(before)})`).catch(() => {});
  }
  } finally {
    await restoreWindow(page);
  }
}

/** move_object on a start location moves the player's start in war3map.w3i too, in the same edit: one undo takes both
 *  back. (The terrain editor's own save does this for its moves; a tool's edit reloads the editor, so its save never did.) */
async function mcpStartMove(page, found) {
  try {
  const fail = (what) => found.push(`start location moved by a tool: ${what}`);
  const tool = mcpTool(page);
  const folder = join(work, "start-move");
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await tool("new_map", { name: "StartMove", width: 64, height: 64, folder });
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
  const root = await page.evaluate(`w3.workspace.project()?.root`);
  const read = (name) => JSON.parse(readMapFile(join(root, "map", name), "utf8"));
  const sloc = () => { const units = read("war3mapUnits.doo.json").units; const i = units.findIndex((u) => u.id === "sloc" && u.player === 0); return { i, at: units[i]?.position.slice(0, 2) }; };
  const start = () => read("war3map.w3i.json").players.find((p) => p.id === 0)?.start;
  await page.evaluate(`w3.settings.set("script.generateOnSave", false)`);
  try {
    const was = sloc(), startWas = start();
    if (was.i < 0 || JSON.stringify(startWas) !== JSON.stringify(was.at)) { fail(`a new map's player 1 doesn't start at its start location (control): ${lit({ was, startWas })}`); return; }
    const to = [was.at[0] + 512, was.at[1] - 256];
    const edits = JSON.parse(await tool("list_edits")).length;
    await tool("move_object", { kind: "units", index: was.i, id: "sloc", x: to[0], y: to[1] });
    if (JSON.stringify(sloc().at) !== JSON.stringify(to)) fail(`the start location isn't at ${to} after the move (control): ${lit(sloc())}`);
    if (JSON.stringify(start()) !== JSON.stringify(to)) fail(`war3map.w3i still has player 1's start at ${lit(start())}, the start location is at ${to}`);
    const list = JSON.parse(await tool("list_edits"));
    if (list.length !== edits + 1) fail(`the move made ${list.length - edits} edits, not one`);
    const files = list.at(-1)?.files ?? [];
    if (!files.includes("map/war3map.w3i.json") || !files.includes("map/war3mapUnits.doo.json")) fail(`the move's edit has ${files.join(", ")}, not the units and war3map.w3i`);
    await tool("undo_last_edit");
    if (JSON.stringify(sloc().at) !== JSON.stringify(was.at) || JSON.stringify(start()) !== JSON.stringify(startWas)) fail(`one undo left the start location at ${sloc().at} and war3map.w3i's start at ${start()}, not both at ${was.at}`);
  } finally {
    await page.evaluate(`w3.settings.set("script.generateOnSave", undefined)`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The AI tools under Enforce Camera Bounds and Enforce Water Height Limits (toollimits.ts). Camera bounds: place_objects,
 *  scatter_objects and move_object work past them with the switch on and off alike (they hold no object); water:
 *  set_water on ground raised so high that the surface would pass the limit of the stored level is refused whole. */
async function mcpLimits(page, found) {
  try {
  const fail = (what) => found.push(`mcp limits: ${what}`);
  const k = await heightKit(page, "McpLimits");
  const refusal = (name, args) => k.tool(name, args).then(() => null, (e) => e.message);
  try {
    const [, , br] = k.read("war3map.w3i.json").cameraBounds;
    const inside = { id: "LTlt", x: br - 256, y: 0 }, outside = { id: "LTlt", x: br + 384, y: 0 };
    const at = (x, y) => k.doodads().findIndex((d) => d.position[0] === x && d.position[1] === y);
    // The camera bounds hold no object, the switch on (its default) or off: the same calls give the same result.
    if ((await k.setting("terrain.enforceCameraBounds")) === false) fail("Enforce Camera Bounds isn't on by default");
    const beyond = { ids: ["LTlt"], left: br + 128, bottom: -512, right: br + 768, top: 512, shape: "box", seed: 7 };
    for (const on of [true, false]) {
      const word = `with Enforce Camera Bounds ${on ? "on" : "off"}`;
      await page.evaluate(`w3.settings.set("terrain.enforceCameraBounds", ${on})`);
      const dy = on ? 0 : 640;
      const out = { ...outside, y: dy };
      const two = JSON.parse(await k.tool("place_objects", { objects: [{ ...inside, y: dy }, out], ignoreRoom: true }));
      await settled(page);
      if (two.placed !== 2 || two.skipped) fail(`place_objects across the camera bounds ${word}: ${lit(two)}`);
      if (at(inside.x, dy) < 0 || at(out.x, dy) < 0) fail(`place_objects didn't place both sides of the camera bounds ${word}`);
      const spread = JSON.parse(await k.tool("scatter_objects", { ...beyond, seed: on ? 7 : 8 }));
      await settled(page);
      if (!(spread.placed > 0) || spread.spotsOutsideCameraBounds !== undefined || /camera bounds/i.test(JSON.stringify(spread))) fail(`scatter_objects past the camera bounds ${word}: ${lit(spread)}`);
      const ty = on ? 256 : 896;
      const move = await refusal("move_object", { kind: "doodads", index: at(inside.x, dy), id: "LTlt", x: out.x, y: ty });
      await settled(page);
      if (move || at(out.x, ty) < 0) fail(`move_object past the camera bounds ${word}: ${move ?? "not there"}`);
    }
    // Water: four raises of 1000 make a mound whose top is past where the stored level of a surface at its height ends.
    for (let i = 0; i < 4; i++) {
      const raise = await refusal("sculpt_terrain", { mode: "raise", amount: 1000, left: -2304, bottom: 256, right: -256, top: 2304, shape: "box" });
      if (raise) return fail(`raising the ground: ${raise}`);
    }
    await settled(page);
    const w3e = join(k.root, "map", "war3map.w3e.txt"), raised = hash(w3e);
    const mound = { mode: "deep", left: -1536, bottom: 1024, right: -1024, top: 1536, shape: "box" };
    await page.evaluate(`w3.settings.set("terrain.enforceWaterLimits", true)`);
    const low = await refusal("set_water", { mode: "deep", left: -1536, bottom: -1536, right: -1024, top: -1024, shape: "box" });
    await settled(page);
    const lowHash = hash(w3e);
    if (low || lowHash === raised) fail(`deep water on low ground with Enforce Water Height Limits on (control): ${low ?? "nothing changed"}`);
    const high = await refusal("set_water", mound);
    await settled(page);
    if (!/Not done: the water at \d+ corners? would go past .*Turn off Enforce Water Height Limits/.test(high ?? "") || hash(w3e) !== lowHash) fail(`deep water on the mound with Enforce Water Height Limits on: ${high ?? "drawn"}`);
    await page.evaluate(`w3.settings.set("terrain.enforceWaterLimits", false)`);
    const drawn = await refusal("set_water", mound);
    await settled(page);
    if (drawn || hash(w3e) === lowHash) fail(`the same water with Enforce Water Height Limits off: ${drawn ?? "nothing changed"}`);
    // Ground exactly at -2048 is stored as water level 0, which fits: the editor writes it with the switch on. One
    // quarter unit lower would pass the limit and is refused (the control).
    await page.evaluate(`w3.settings.set("terrain.enforceWaterLimits", true)`);
    const pit = { left: 640, bottom: -1536, right: 1152, top: -1024, shape: "box" };
    for (const amount of [1000, 1000, 48]) {
      const dug = await refusal("sculpt_terrain", { mode: "lower", amount, ...pit });
      if (dug) return fail(`lowering the ground to -2048: ${dug}`);
    }
    await settled(page);
    const pitHash = hash(w3e);
    const exact = await refusal("set_water", { mode: "deep", ...pit });
    await settled(page);
    if (exact || hash(w3e) === pitHash) fail(`deep water on ground at -2048 with Enforce Water Height Limits on: ${exact ?? "nothing changed"}`);
    const sink = { left: 1536, bottom: -1536, right: 2048, top: -1024, shape: "box" };
    for (const amount of [1000, 1000, 49]) {
      const dug = await refusal("sculpt_terrain", { mode: "lower", amount, ...sink });
      if (dug) return fail(`lowering the ground below -2048: ${dug}`);
    }
    await settled(page);
    const below = await refusal("set_water", { mode: "shallow", ...sink });
    if (!/Not done: the water at \d+ corners? would go past/.test(below ?? "")) fail(`water on ground below -2048 with Enforce Water Height Limits on: ${below ?? "drawn"}`);
    // Refused values (docs/testing/refused-values.md): ground past the stored word, a tool setting out of range, a place off the map, a
    // variation the type hasn't got. Each is refused with the files as they were; the controls in range go through.
    await settled(page);
    const files = () => [hash(w3e), JSON.stringify(k.doodads())].join();
    const before = files();
    const tree = k.doodads().findIndex((d) => d.id === "LTlt");
    const refusedAll = [
      ["flatten past the ground word", "sculpt_terrain", { mode: "flatten", amount: 7000, left: -512, bottom: -512, right: 512, top: 512, shape: "box" }, /Not done: the ground at \d+ corners? would go past the lowest or highest ground height/],
      ["edge 1.5", "paint_terrain", { tile: "Ldrt", edge: 1.5, left: -512, bottom: -512, right: 512, top: 512 }, /edge must be a number from 0 to 1/],
      ["density 2", "scatter_objects", { ids: ["LTlt"], density: 2, left: -512, bottom: -512, right: 512, top: 512 }, /density must be a number from 0\.05 to 1/],
      ["variation 99", "place_objects", { objects: [{ id: "LTlt", x: 0, y: 0, variation: 99 }], ignoreRoom: true }, /objects\[0\]: variation goes from 0 to \d+/],
      ["scale -1", "place_objects", { objects: [{ id: "LTlt", x: 0, y: 0, scale: -1 }], ignoreRoom: true }, /objects\[0\]: scale must be a number from 0 up/],
      ["move off the map", "move_object", { kind: "doodads", index: tree, id: "LTlt", x: 1e6, y: 0 }, /Not moved: x 1000000 is off the map/],
    ];
    for (const [what, name, args, wanted] of refusedAll) {
      const why = await refusal(name, args);
      await settled(page);
      if (!wanted.test(why ?? "") || files() !== before) fail(`${what} (${name}): ${why ?? "done"}${files() !== before ? ", and the files changed" : ""}`);
    }
    const offMap = JSON.parse(await k.tool("place_objects", { objects: [{ id: "LTlt", x: 1e6, y: 0 }, { id: "LTlt", x: 64, y: 64, variation: 0 }], ignoreRoom: true }));
    await settled(page);
    if (offMap.placed !== 1 || !/off the map/.test(offMap.skippedByReason?.[0]?.reason ?? "")) fail(`place_objects off the map with ignoreRoom (control: one in range): ${lit(offMap)}`);
  } finally {
    await k.reset();
  }
  } finally {
    await restoreWindow(page);
  }
}

/** An AI edit under way when the user opens another project writes nothing into it (mcp-server/edits.ts EditIO.opening):
 *  edit_text_file's read of its file is held, the other project opened, the read let go. The edit is refused, both
 *  projects' files are as they were, and the new project's edit list is empty. The control: the same held edit with no
 *  switch lands. */
async function mcpEditSwitch(page, found) {
  const fail = (what) => found.push(`mcp edit switch: ${what}`);
  const tool = mcpTool(page);
  const folder = join(work, "mcp-switch");
  rmSync(folder, { recursive: true, force: true }); // a killed run left it, and new_map refuses an existing folder
  mkdirSync(folder, { recursive: true });
  try {
    await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
    const roots = [];
    for (const name of ["SwitchOne", "SwitchTwo"]) {
      await tool("new_map", { name, width: 32, height: 32, folder });
      await until(`${name} open`, () => page.evaluate(`(() => { const root = w3.workspace.project()?.root; return !!root && !${lit(roots)}.includes(root) && w3.editors.activePath() === "map/war3map.w3e.txt"; })()`), 20000);
      await settled(page);
      roots.push(await page.evaluate(`w3.workspace.project()?.root`));
    }
    const note = (i) => join(roots[i], "map", "notes.txt");
    const notes = () => [0, 1].map((i) => readFileSync(note(i), "utf8"));
    for (const i of [0, 1]) writeFileSync(note(i), `project ${i + 1}: alpha, one\n`);
    const open = (root) => page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
    await open(roots[0]);
    await settled(page);
    // The edit's read of notes.txt waits until the check lets it go.
    await page.evaluate(`(() => {
      const space = w3Workbench.workspace, read = (space.__readText ??= space.readText);
      const g = window.__readGate = { held: 0, hold: null, release: null };
      space.readText = async function (p) {
        if (String(p).split(String.fromCharCode(92)).join("/") === "map/notes.txt" && g.hold) { g.held++; await g.hold; }
        return read.call(this, p);
      };
    })()`);
    const hold = () => page.evaluate(`(() => { const g = window.__readGate; g.held = 0; g.hold = new Promise((r) => { g.release = r; }); })()`);
    const release = () => page.evaluate(`(() => { const g = window.__readGate; g.release?.(); g.hold = null; })()`);
    const held = () => until("the edit's read held", () => page.evaluate(`window.__readGate.held > 0`), 10000);
    /** edit_text_file started, not waited for: `answer` gives its reply text, and whether it was refused. */
    const start = async (find, replace) => {
      const message = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "edit_text_file", arguments: { path: "map/notes.txt", find, replace } } });
      await page.evaluate(`void (window.__switchEdit = w3.mcp.handle(${lit(message)}))`);
      return async () => {
        const reply = JSON.parse(await page.evaluate(`window.__switchEdit`));
        return { text: reply.result?.content?.[0]?.text ?? reply.error?.message ?? "", refused: !!(reply.error || reply.result?.isError) };
      };
    };

    // Control: held and let go with no switch, the edit lands.
    await hold();
    const control = await start("alpha", "beta");
    await held();
    await release();
    const landed = await control();
    await settled(page);
    if (landed.refused || notes()[0] !== "project 1: beta, one\n") fail(`the held edit with no switch (control): ${landed.text}, notes.txt says ${lit(notes()[0])}`);

    // Held, the other project opened, let go: refused, nothing written into either.
    await hold();
    const switched = await start("one", "three");
    await held();
    await open(roots[1]);
    await release();
    const answer = await switched();
    await settled(page);
    if (!answer.refused || !/another project was opened while it was under way, so nothing was written into the project open now/.test(answer.text)) fail(`the edit across the switch wasn't refused: ${answer.text}`);
    const [one, two] = notes();
    if (two !== "project 2: alpha, one\n") fail(`the edit started in the first project wrote into the second: ${lit(two)}`);
    if (one !== "project 1: beta, one\n") fail(`the refused edit changed its own project: ${lit(one)}`);
    const listed = JSON.parse(await tool("list_edits"));
    if (listed.length) fail(`the new project's edit list has ${lit(listed)}`);
    const undo = await tool("undo_last_edit");
    if (undo !== "There's no AI edit to undo.") fail(`undo_last_edit in the new project: ${undo}`);
    if (notes()[1] !== "project 2: alpha, one\n") fail("undo_last_edit in the new project changed its notes.txt");
  } catch (e) {
    fail(e.message);
  } finally {
    await page.evaluate(`(() => { const space = w3Workbench.workspace; window.__readGate?.release?.(); if (space.__readText) { space.readText = space.__readText; delete space.__readText; } delete window.__readGate; })()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** An AI tool's edit of the doodads right after a map opens works on the doodads as Snap and Fix Doodads on Load put
 *  them (bugs: replace_objects edited the file on disk, so it went by the stored places, and the save after it wrote
 *  the stored places back). On a copy of the mini map with a barrel stored at 40, 40 (snapped to 32, 32) and the mini
 *  map's LOtr at -64, 32 (snapped to -32, 64, scale 0.8, 0.8, 1.2, flag 3): replace_objects in an area round 32, 32
 *  only (not 40, 40) turns the barrel into a hay cart; the file it writes, the save after an edit, and the same after
 *  undo_last_edit keep LOtr snapped and fixed. */
async function mcpReplaceSnap(page, found) {
  const fail = (what) => found.push(`mcp replace after snap: ${what}`);
  const TXT = "map/war3map.w3e.txt";
  const dir = join(work, "mcp-replace-snap");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const root = join(dir, "map");
  cpSync(FIXTURE, root, { recursive: true });
  const file = join(root, "map", "war3map.doo.json");
  const doo = JSON.parse(readFileSync(file, "utf8"));
  doo.doodads.push({ ...doo.doodads[0], id: "LTbr", skinId: "LTbr", variation: 0, position: [1000, 1000, 0], angle: 4.712389, flags: 2, life: 255, editorId: 50, scale: [1, 1, 1] });
  writeFileSync(file, JSON.stringify(doo, null, 2));
  const f = Math.fround;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const onDisk = () => JSON.parse(readFileSync(file, "utf8")).doodads;
  const pose = (d) => d && [d.position[0], d.position[1], ...d.scale.map(f), d.flags];
  const SNAPPED_LOTR = [-32, 64, f(0.8), f(0.8), f(1.2), 3];
  const live = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).placedObjects()?.doodads ?? null)()`);
  const tool = mcpTool(page);
  const saveAfterEdit = async () => {
    await page.evaluate(`(async () => {
      const s = await w3.services.get("w3.terrain");
      window.__mrsGroup?.dispose();
      window.__mrsGroup = s.registerToolGroup({ id: "smoke-mrs", title: "smoke-mrs", order: 998, create: (ed) => { window.__mrsEd = ed; return { toolbar: document.createElement("div") }; } });
    })()`);
    await until("the editor's handle", () => page.evaluate(`!!window.__mrsEd`), 20000);
    await page.evaluate(`window.__mrsEd.pushEdit({ undo() {}, redo() {}, terrain: false, objects: false })`);
    await settled(page);
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    await page.evaluate(`window.__mrsGroup?.dispose(); window.__mrsGroup = null; window.__mrsEd = null;`);
  };
  await page.evaluate(`w3.settings.set("script.generateOnSave", false)`);
  await page.evaluate(`(() => { window.__mrsInfos = []; window.__mrsKept = w3.window.showInfo; w3.window.showInfo = (m, ...a) => { window.__mrsInfos.push(String(m)); return window.__mrsKept.call(w3.window, m, ...a); }; })()`);
  try {
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
    await page.evaluate(`w3.editors.open(${lit(TXT)})`);
    await until("the doodads loaded", async () => (await live()) !== null, 30000);
    await settled(page);
    const shown = await live();
    // Controls: the open snapped both, and the file still has the stored places.
    if (!same(pose(shown.find((d) => d.id === "LTbr"))?.slice(0, 2), [992, 992])) return fail(`the barrel stored at 1000, 1000 isn't shown at 992, 992 (control): ${lit(pose(shown.find((d) => d.id === "LTbr")))}`);
    if (!same(pose(shown.find((d) => d.id === "LOtr")), SNAPPED_LOTR)) return fail(`LOtr isn't shown snapped and fixed (control): ${lit(pose(shown.find((d) => d.id === "LOtr")))}`);
    if (!same(pose(onDisk().find((d) => d.id === "LOtr"))?.slice(0, 2), [-64, 32])) return fail("the open wrote the doodad file (control)");

    const gridMsgs = () => page.evaluate(`window.__mrsInfos.filter((m) => /on (its|their) grid/.test(m)).length`);
    // Control: opening the map said it.
    if ((await gridMsgs()) < 1) return fail("opening the map didn't say the doodads were put on their grid (control)");
    await page.evaluate(`window.__mrsInfos.length = 0`);
    const check = (when) => {
      const list = onDisk();
      if (!list.some((d) => d.id === "LOch") || list.some((d) => d.id === "LTbr")) fail(`${when}: the barrel isn't a hay cart in the file (${list.map((d) => d.id)})`);
      const lotr = pose(list.find((d) => d.id === "LOtr"));
      if (!same(lotr, SNAPPED_LOTR)) fail(`${when}: LOtr is written as ${lit(lotr)}, not snapped and fixed ${lit(SNAPPED_LOTR)}`);
    };
    await tool("replace_objects", { swaps: { LTbr: "LOch" } });
    await settled(page);
    check("the file replace_objects wrote");
    const written = readFileSync(file, "utf8");
    await saveAfterEdit();
    // The editor holds what the tool wrote: the save writes the same, so the tool's undo stays possible.
    if (readFileSync(file, "utf8") !== written) fail("the save after replace_objects wrote war3map.doo.json otherwise than the tool did");
    check("the save after replace_objects");

    await tool("undo_last_edit");
    await settled(page);
    // The message says it's when a map opens: the read-back of the undo applies the rules silently.
    if ((await gridMsgs()) > 0) fail("undo_last_edit brought back the 'on their grid' message");
    await saveAfterEdit();
    const back = onDisk();
    if (!back.some((d) => d.id === "LTbr")) fail(`undo_last_edit didn't bring the barrel back (${back.map((d) => d.id)})`);
    const lotr = pose(back.find((d) => d.id === "LOtr"));
    if (!same(lotr, SNAPPED_LOTR)) fail(`the save after undo_last_edit wrote LOtr as ${lit(lotr)}, not snapped and fixed`);
    const barrel = pose(back.find((d) => d.id === "LTbr"));
    if (!same(barrel?.slice(0, 2), [992, 992])) fail(`the save after undo_last_edit wrote the barrel at ${lit(barrel)}, not on its grid at 992, 992`);

    // A reload of the saved (now snapped) map says nothing about a grid either.
    await page.evaluate(`w3.editors.closeAll()`);
    await settled(page);
    await page.evaluate(`window.__mrsInfos.length = 0`);
    await page.evaluate(`w3.editors.open(${lit(TXT)})`);
    await until("the doodads loaded again", async () => (await live()) !== null, 30000);
    await settled(page);
    if (!(await live()).some((d) => d.id === "LTbr")) fail("the reloaded map has no barrel (control)");
    if ((await gridMsgs()) > 0) fail("reloading the saved map brought the 'on their grid' message");

    // Opened again from the stored places: only the snapped barrel (992, 992) is in this area, not the stored one (1000, 1000).
    await page.evaluate(`w3.editors.closeAll()`);
    await writeMapFile(page, file, JSON.stringify(doo, null, 2));
    await settled(page);
    await page.evaluate(`w3.editors.open(${lit(TXT)})`);
    await until("the doodads loaded", async () => (await live()) !== null, 30000);
    await settled(page);
    // The terrain editor opens again as the tool starts, as when the watcher reports the doodad file written above a
    // second late (CI, 2026-12-06): the tool's Snap and Fix Doodads on Load go through the editor that comes back.
    await page.evaluate(`void w3Workbench.editors.reopenClean(${lit(TXT)})`);
    const reply = await tool("replace_objects", { swaps: { LTbr: "LOch" }, left: 980, bottom: 980, right: 1004, top: 1004 }).catch((e) => e.message);
    if (!/changed/.test(reply)) fail(`replace_objects in an area round the snapped barrel (992, 992) gave ${reply}`);
    await settled(page);
    check("the file replace_objects in an area wrote");
  } finally {
    await page.evaluate(`w3.settings.set("script.generateOnSave", undefined)`).catch(() => {});
    await page.evaluate(`if (window.__mrsKept) { w3.window.showInfo = window.__mrsKept; window.__mrsKept = null; }`).catch(() => {});
    await page.evaluate(`window.__mrsGroup?.dispose(); window.__mrsGroup = null; window.__mrsEd = null;`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}

/** Replace Doodads through its dialog with Swap Both: a barrel (LTbr) and the hay cart (LOch) trade types and trade back; each
 *  takes the new type's life (the file shows it), and two undos bring the hay cart back as it was (a doodad, life 255). */
async function replaceUndoLife(page, found) {
  const fail = (what) => found.push(`replace undo life: ${what}`);
  const k = await heightKit(page, "ReplaceUndoLife");
  try {
    await k.tool("place_objects", { objects: [{ id: "LOch", x: 512, y: 512 }, { id: "LTbr", x: -512, y: 512 }], ignoreRoom: true });
    await k.save();
    const carts = () => k.doodads().filter((d) => d.id === "LOch");
    const lives = () => JSON.stringify(k.doodads().map((d) => [d.id, d.life]).sort());
    const start = lives(), whole = JSON.stringify(k.doodads());
    const cart = carts()[0];
    if (carts().length !== 1 || cart?.life !== 255) return fail(`the placed hay cart isn't one doodad of life 255 (control): ${start}`);
    const replace = async (from, to) => {
      await page.evaluate(`void (window.__replace = w3.commands.execute("w3.terrain.replaceDoodads"))`);
      await until("the Replace Doodads dialog", () => page.evaluate(`!!document.querySelector(".replace-dialog")`), 20000);
      const missing = await page.evaluate(`(() => {
        const d = document.querySelector(".replace-dialog"), set = (sel, v) => { const s = d.querySelector(sel); if (![...s.options].some((o) => o.value === v)) return sel + " has no " + v; s.value = v; return null; };
        const why = set(".replace-from", ${lit(from)}) ?? set(".replace-to", ${lit(to)});
        if (why) return why;
        d.querySelector(".replace-swap").checked = true;
        d.querySelector(".newmap-buttons button.primary").click();
        return null;
      })()`);
      if (missing) { await page.evaluate(`document.querySelector(".replace-overlay")?.remove()`); throw new Error(missing); }
      const err = await page.evaluate(`window.__replace.then(() => null, (e) => String(e))`);
      if (err) throw new Error(err);
      await k.save();
    };
    // Swap Both (the dialog's old/new lists hold only placed types): the barrel becomes the hay cart and the cart a barrel, then back.
    await replace("LTbr", "LOch");
    const swapped = JSON.stringify(k.doodads().map((d) => [d.id, d.life, d.position[0]]));
    if (JSON.stringify(k.doodads()) === whole) return fail(`the barrel and the hay cart didn't trade types: ${swapped}`);
    await replace("LTbr", "LOch");
    if (lives() !== start) return fail(`trading back gave ${lives()}, not ${start} (control)`);
    const undo = async () => { await page.evaluate(`w3.commands.execute("workbench.undo")`); await k.save(); };
    await undo();
    await undo();
    if (lives() !== start) fail(`two undos left ${lives()}, not ${start}`);
    if (JSON.stringify(k.doodads()) !== whole) fail(`two undos left the doodads as ${lit(k.doodads())}, not as placed ${whole}`);
    const back = carts()[0];
    if (carts().length !== 1 || back?.life !== 255) fail(`the hay cart didn't return as a doodad of life 255: ${lit(back)}`);
  } finally {
    await page.evaluate(`document.querySelector(".replace-overlay")?.remove(); w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** replace_objects on units keeps the World Editor's Replace Units rule (tests/we-compare/replace-units-overlap.json): a
 *  footman becomes a farm only where the farm's footprint covers no other object. On a copy of the mini map with no
 *  doodads, a footman at 0, 0 with a peasant 70 west of it and another footman at 320, 128 alone: {hfoo: hhou} changes
 *  one (the lone footman, on its grid), the file keeps the first as a footman and the peasant, and the same swap
 *  again (only the refused footman is left) says nothing was replaced and leaves the file alone. */
async function mcpReplaceUnitsRoom(page, found) {
  const fail = (what) => found.push(`mcp replace units room: ${what}`);
  const dir = join(work, "mcp-replace-units-room");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const root = join(dir, "map");
  cpSync(FIXTURE, root, { recursive: true });
  const base = join(root, "map");
  writeFileSync(join(base, "war3map.doo.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(base, "war3map.doo.json"), "utf8")), doodads: [] }, null, 2));
  const unitsFile = join(base, "war3mapUnits.doo.json");
  const units = JSON.parse(readFileSync(unitsFile, "utf8"));
  const [footman] = units.units;
  const at = (id, x, y, n) => ({ ...footman, id, skinId: id, position: [x, y, 0], editorId: n });
  units.units = [footman, at("hpea", -70, 0, 2), at("hfoo", 320, 128, 3)];
  writeFileSync(unitsFile, JSON.stringify(units, null, 2));
  const onDisk = () => JSON.parse(readFileSync(unitsFile, "utf8")).units.map((u) => [u.id, u.position[0], u.position[1]]);
  const tool = mcpTool(page);
  await page.evaluate(`w3.settings.set("script.generateOnSave", false)`);
  try {
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
    await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
    await until("the units loaded", () => page.evaluate(`(async () => ((await w3.services.get("w3.terrain")).placedObjects()?.units?.length ?? 0) > 0)()`), 30000);
    await settled(page);
    const reply = await tool("replace_objects", { kind: "units", swaps: { hfoo: "hhou" } });
    if (!/"changed": 1\b/.test(reply)) fail(`replace_objects hfoo to hhou gave ${reply}, not one changed`);
    await settled(page);
    const after = onDisk();
    if (after.filter((u) => u[0] === "hhou").length !== 1 || !after.some((u) => u[0] === "hfoo" && u[1] === 0 && u[2] === 0)) fail(`the footman beside a peasant should stay and the lone one become a farm: ${lit(after)}`);
    const farm = after.find((u) => u[0] === "hhou");
    if (farm && (farm[1] % 64 !== 0 || farm[2] % 64 !== 0)) fail(`the farm isn't on the building grid: ${lit(farm)}`);
    // Only the refused footman is left: an error, no change on disk.
    const again = await tool("replace_objects", { kind: "units", swaps: { hfoo: "hhou" } }).catch((e) => String(e.message ?? e));
    if (!/Nothing was replaced/.test(again)) fail(`a replace where every footman is refused gave ${again}`);
    if (JSON.stringify(onDisk()) !== JSON.stringify(after)) fail("the refused replace changed the file");
  } finally {
    await page.evaluate(`w3.settings.set("script.generateOnSave", undefined)`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}

/** set_player and explain_open_ground called live on a new map: set_player changes player 1's race and Fixed Start Location
 *  in war3map.w3i in one edit that undo_last_edit takes back whole (a refused call changes nothing); explain_open_ground
 *  gives the whole map's cells by kind and a 2 x 2 split whose parts add up to it. */
async function mcpPlayerAndOpenGround(page, found) {
  try {
  const fail = (what) => found.push(`MCP set_player and explain_open_ground: ${what}`);
  const k = await heightKit(page, "PlayerOpenGround");
  const w3i = () => k.read("war3map.w3i.json");
  const player1 = () => w3i().players.find((p) => p.id === 0);
  const was = JSON.stringify(w3i());
  const wasPlayer = player1();
  const edits = JSON.parse(await k.tool("list_edits")).length;
  const bad = await k.tool("set_player", { player: 1, race: "elf" }).then(() => null, (e) => e.message);
  if (!bad || !/race must be one of/.test(bad) || JSON.stringify(w3i()) !== was) fail(`set_player with an unknown race answered ${lit(bad)} (and must change nothing)`);
  const said = await k.tool("set_player", { player: 1, race: "orc", fixedStart: wasPlayer.fixedStart !== 1 ? true : false });
  if (!/player 1's race is orc/.test(said)) fail(`set_player answered ${lit(said)}`);
  const list = JSON.parse(await k.tool("list_edits"));
  if (list.length !== edits + 1 || lit(list.at(-1).files) !== lit(["map/war3map.w3i.json"])) fail(`set_player made ${lit(list.slice(edits))}, not one edit of war3map.w3i`);
  // The map script's follow-up (the Melee flag) mustn't have rewritten the file after the edit, or the undo is refused.
  await settled(page);
  const undone = await k.tool("undo_last_edit").catch((e) => e.message);
  if (!/^Undone: Set player 1/.test(undone)) fail(`undo_last_edit after set_player answered ${lit(undone)}`);
  if (JSON.stringify(w3i()) !== was) fail("undo_last_edit after set_player didn't put war3map.w3i back as it was");

  const all = JSON.parse(await k.tool("explain_open_ground", { rows: 2, columns: 2 }));
  const kinds = ["open", "cliffs", "water", "ground", "destructables", "doodads", "border"];
  const sum = (o) => kinds.reduce((n, kind) => n + (o.counts[kind] ?? 0), 0);
  if (!(all.cells > 0) || sum(all) !== all.cells) fail(`explain_open_ground's counts add to ${sum(all)} of ${all.cells} cells`);
  if (!(all.counts.open > 0)) fail(`a new map has no open ground by explain_open_ground: ${lit(all.counts)}`);
  if (all.parts?.length !== 4 || all.parts.reduce((n, p) => n + p.cells, 0) !== all.cells || all.parts.some((p) => sum(p) !== p.cells)) fail(`the 2 x 2 parts don't add up to the whole: ${lit(all.parts?.map((p) => p.cells))} of ${all.cells}`);
  await k.save();
  } finally {
    await restoreWindow(page);
  }
}

/** fill_forest with mix "clumps" puts the tree types in groups (read back from war3map.doo.json: the share of trees whose
 *  nearest neighbour is of the same type is clearly above that of the per-tree mix, same seed and ground); place_objects
 *  with overlap "allow" places a chain of rocks the default refuses in part, and answers with a count and a few examples
 *  per reason. The map is saved, `w3proj check` finds no new problem, and the doodad file is read again. */
async function mcpForestChain(page, found) {
  try {
  const fail = (what) => found.push(`MCP forest clumps and doodad chains: ${what}`);
  const k = await heightKit(page, "ForestChain");
  const json = (text) => JSON.parse(text);
  const trees = () => k.doodads().filter((d) => d.id === "LTlt" || d.id === "LTbr");
  /** The share of trees whose nearest other tree (within 192) is of the same type. */
  const share = (list) => {
    let same = 0, counted = 0;
    for (const a of list) {
      let best = 192 * 192 + 1, near = null;
      for (const b of list) {
        if (a === b) continue;
        const d = (a.position[0] - b.position[0]) ** 2 + (a.position[1] - b.position[1]) ** 2;
        if (d < best) { best = d; near = b; }
      }
      if (near) { counted++; if (near.id === a.id) same++; }
    }
    return counted ? same / counted : 0;
  };
  const refused = (name, args) => k.tool(name, args).then(() => null, (e) => e.message);
  await k.tool("reserve_area", { name: "yard", left: -1000, bottom: -300, right: 1000, top: 300 });
  const mix = { ids: ["LTlt", "LTlt", "LTlt", "LTbr"], ways: 0, seed: 11, targetCount: 700 };
  const perTree = json(await k.tool("fill_forest", mix, { timeout: 300000 }));
  const perTreeShare = share(trees());
  await k.tool("undo_last_edit");
  if (trees().length !== 0) fail(`undo_last_edit after the per-tree forest left ${trees().length} trees`);
  const clumped = json(await k.tool("fill_forest", { ...mix, mix: "clumps", clumpSize: 768 }, { timeout: 300000 }));
  const planted = trees(), clumpShare = share(planted);
  const byType = { LTlt: planted.filter((d) => d.id === "LTlt").length, LTbr: planted.filter((d) => d.id === "LTbr").length };
  if (clumped.planted !== planted.length || lit(clumped.byType) !== lit(Object.fromEntries(Object.entries(byType).filter(([, n]) => n > 0)))) fail(`fill_forest's counts ${lit({ planted: clumped.planted, byType: clumped.byType })} don't match the file: ${lit(byType)}`);
  if (!(byType.LTbr > 0) || !(clumped.clumps >= 3)) fail(`clumps gave ${lit(byType)} in ${clumped.clumps} clumps`);
  if (!(clumpShare > perTreeShare + 0.15)) fail(`the types' clustering is ${clumpShare.toFixed(2)} with clumps against ${perTreeShare.toFixed(2)} per tree (control): not clearly above`);
  if (Math.abs(clumped.clustering - clumpShare) > 0.05 || Math.abs(perTree.clustering - perTreeShare) > 0.05) fail(`the answers' clustering (${perTree.clustering}, ${clumped.clustering}) differs from the file's (${perTreeShare.toFixed(3)}, ${clumpShare.toFixed(3)})`);
  const bad = await refused("fill_forest", { ...mix, mix: "blobs" });
  if (!bad || !/mix must be/.test(bad)) fail(`fill_forest with an unknown mix answered ${lit(bad)}`);
  await k.tool("undo_last_edit");

  // A chain of rocks, 96 apart (a rock's footprint is 128 wide): the default skips part of it, overlap allow places it all.
  const chain = Array.from({ length: 10 }, (_, i) => ({ id: "LRrk", x: -432 + i * 96, y: -1500, facing: 0 }));
  const rocks = () => k.doodads().filter((d) => d.id === "LRrk");
  const plain = json(await k.tool("place_objects", { objects: chain, seed: 3 }));
  if (!(plain.placed >= 1 && plain.placed < 10) || plain.skipped !== 10 - plain.placed || !Array.isArray(plain.skippedByReason) || plain.skippedByReason.length > 2
    || plain.skippedByReason.some((g) => g.at.length > 3) || plain.skippedByReason.reduce((n, g) => n + g.count, 0) !== plain.skipped) fail(`the default chain answered ${lit(plain)}`);
  await k.tool("undo_last_edit");
  if (rocks().length !== 0) fail(`undo_last_edit after the default chain left ${rocks().length} rocks`);
  const allowed = json(await k.tool("place_objects", { objects: chain, overlap: "allow", seed: 3 }));
  if (allowed.placed !== 10 || allowed.skipped !== 0 || rocks().length !== 10) fail(`overlap allow answered ${lit(allowed)}; the file has ${rocks().length} rocks`);
  // Not over a tree: a tree is no doodad (control), and nothing off the map.
  await k.tool("place_objects", { objects: [{ id: "LTlt", x: 0, y: 1500 }], ignoreRoom: true });
  const guarded = await refused("place_objects", { objects: [{ id: "LRrk", x: 0, y: 1500 }, { id: "LRrk", x: 1e6, y: 0 }], overlap: "allow" });
  if (!guarded || !/LTlt stands there/.test(guarded) || !/off the map/.test(guarded)) fail(`overlap allow over a tree and off the map answered ${lit(guarded)}`);
  await k.save();
  const saved = rocks();
  if (saved.length !== 10 || !saved.every((d) => Math.abs(d.position[1] + 1500) < 64)) fail(`the saved doodad file has ${saved.length} rocks: ${lit(saved.map((d) => d.position))}`);
  const env = { ...process.env, ...(game ? { W3PROJ_GAME: game } : {}) };
  const checked = spawnSync(cli, ["check", k.root, "--json", "--only=problems"], { encoding: "utf8", env, timeout: 300000 });
  if (checked.status !== 0) fail(`w3proj check on the saved map: status ${checked.status} ${`${checked.stdout}${checked.stderr}`.slice(-400)}`);
  } finally {
    await restoreWindow(page);
  }
}

export { mcpEditSwitch, mcpForestChain, mcpGuides, mcpLimits, mcpPlayerAndOpenGround, mcpReplaceSnap, mcpReplaceUnitsRoom, mcpStartMove, replaceUndoLife };
