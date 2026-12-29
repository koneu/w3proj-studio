// The app smoke test's checks of models and drawing: graphics modes, draw calls, lost GL contexts, model viewer textures.
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { cli, countFrames, cpSync, existsSync, FIXTURE, fixtureTriggerData, framesDrawn, game, Hands, join, lit,
  mcpTool, mkdirSync, pixelsApart, readFileSync, readMapFile, restoreWindow, rmSync, run, settled, settledMapPicture,
  SHOWN_CANVAS, sleep, soon, spawnSync, until, work, writeFileSync } from "../app-smoke.mjs";

/** The Problems view's "Graphics modes" fixes on made-up maps (the mini map plus Reforged-only
 *  doodads), the way a user clicks them: the message names the model Classic is made from, the
 *  conversion writes models whose every texture is in the map, nothing else is reported for them,
 *  and the packed map verifies against the game. Also: error toasts carry a Copy button, and the
 *  found problems of one project don't show in the next. Needs the game (W3PROJ_GAME). */
async function graphicsModes(page, found) {
  try {
  const fail = (what) => found.push(`graphics modes: ${what}`);
  if (!game) { fail("needs W3PROJ_GAME"); return; }
  const dir = join(work, "graphics-modes");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const json = (p) => JSON.parse(readMapFile(p, "utf8"));
  const put = (p, o) => writeFileSync(p, JSON.stringify(o, null, 2));
  const openProject = async (root) => {
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
  };
  await page.evaluate(`(async () => { const h = w3Workbench.host; await Promise.all(h.extensions.filter((e) => !e.disabled).map((e) => h.activate(e))); })()`);
  // The doodads: a bridge (two variations), a tall pillar (nine) and a tower, all with Reforged models only; and the
  // Exterior Wall, whose Classic model (RuinsWall0\RuinsWall0.mdx) no folder has while its HD art (file:hd,
  // RuinTomb\…\ExteriorWall) is in both Reforged sets: Convert takes that.
  const TYPES = ["LCcb", "LCpt", "LCct", "EW00"];
  // A wall end cap: two variations, of which Classic stores the one file without a number (CityWallEndcap.mdx). That
  // file is shown, so no mode misses a model. The bridge and the pillar are the same in HD (CapitalBridge.mdx,
  // PillarTall.mdx): an HD map reports neither.
  const PLAIN = "YSw5";
  // The Detonator's model is in the DE set alone: the type an HD-only map reports.
  const DE_ONLY = "YOdt";
  const SPLIT_UNITS = ["ngrk", "nogm"];
  const make = (name, modes, more = []) => {
    const root = join(dir, name);
    cpSync(FIXTURE, root, { recursive: true });
    const doo = json(join(root, "map", "war3map.doo.json"));
    [...TYPES, PLAIN, ...more].forEach((id, i) => doo.doodads.push({ ...doo.doodads[0], id, skinId: id, variation: 0, position: [256 + i * 128, 256, 0] }));
    put(join(root, "map", "war3map.doo.json"), doo);
    // Units whose Classic model isn't their HD one (UnitSkin.txt file:sd and file:hd: the mud golem's HD MudGolem,
    // Classic RockGolem; the Ogre Mauler's OgreMauler, Ogre): every mode has its own, so none may be reported.
    const units = json(join(root, "map", "war3mapUnits.doo.json"));
    SPLIT_UNITS.forEach((id, i) => units.units.push({ ...units.units[0], id, skinId: id, player: 24, editorId: 100 + i, position: [256 + i * 128, -256, 0] }));
    put(join(root, "map", "war3mapUnits.doo.json"), units);
    const w3i = json(join(root, "map", "war3map.w3i.json"));
    w3i.supportedModes = modes;
    put(join(root, "map", "war3map.w3i.json"), w3i);
    return root;
  };
  const verify = (root, label) => {
    const map = join(dir, `${label}.w3x`);
    const packed = spawnSync(cli, ["pack", root, ...fixtureTriggerData(root), "-o",map], { encoding: "utf8" });
    const r = packed.status === 0 ? spawnSync(cli, ["verify", map, "--game", game], { encoding: "utf8" }) : packed;
    const text = (r.stdout ?? "") + (r.stderr ?? "");
    if (r.status !== 0 || !/1 ok(?! \(1 incomplete)/.test(text)) fail(`${label}: verify: ${text.trim().slice(-400)}`);
    // Without the map's own path, which may hold the words (a worktree named missing-…).
    else if (/missing|not found/i.test(text.split(map).join(""))) fail(`${label}: verify reports missing files: ${text.trim().slice(-400)}`);
  };
  const check = () => page.evaluate(`(async () => {
    const svc = await w3.services.get("w3.problems");
    await svc.run();
    // The mini map's script, and its triggers made of made-up functions, have problems of their own, and it has no
    // import list for its readme.txt; this is about the objects.
    return svc.problems().filter((p) => !/^war3map\.(j|lua)/.test(p.location ?? "") && p.reveal?.command !== "w3.triggers.reveal" && !/isn't in the import list|has no import list/.test(p.message)).map((p) => ({ severity: p.severity, message: p.message, location: p.location ?? "", fixes: (p.fixes ?? []).map((f) => f.label) }));
  })()`);
  const fix = (match, label) => page.evaluate(`(async () => {
    const svc = await w3.services.get("w3.problems");
    const p = svc.problems().find((q) => q.message.includes(${lit(match)}) && (q.fixes ?? []).some((f) => f.label.startsWith(${lit(label)})));
    if (!p) return "no problem " + ${lit(match)} + " with a fix " + ${lit(label)};
    await p.fixes.find((f) => f.label.startsWith(${lit(label)})).run();
    return null;
  })().catch((e) => String(e && e.message || e))`);

  // ---- Classic only: convert every type ----------------------------------------------------
  const classic = make("classic", 1);
  await openProject(classic);
  let list = await check();
  const missing = list.filter((p) => /no model in Classic/.test(p.message));
  if (missing.length !== TYPES.length) fail(`Classic only: ${missing.length} of ${TYPES.length} types reported: ${list.map((p) => p.message).join(" | ").slice(0, 300)}`);
  if (list.some((p) => p.message.includes(`(${PLAIN})`))) fail(`Classic only: ${PLAIN} is reported, whose file without a number Classic has: ${list.find((p) => p.message.includes(`(${PLAIN})`)).message}`);
  for (const p of missing) {
    if (!/Classic can be made from the (DE|HD) model /.test(p.message)) fail(`the message doesn't say which model it converts from: ${p.message}`);
    if (!p.fixes.some((f) => /^Convert/.test(f))) fail(`no convert fix: ${p.message}`);
    if (p.fixes.some((f) => /^Use a Classic model/.test(f))) fail("the old \"Use a Classic model\" label is still there");
    if (!p.fixes.some((f) => /^Replace with a Classic game model/.test(f))) fail(`no "Replace with a Classic game model" fix: ${p.fixes.join(", ")}`);
    // A Classic-only map has no Reforged mode to pick a Reforged model for.
    if (p.fixes.some((f) => /^Replace with a Reforged game model/.test(f))) fail(`a Classic-only map offers "Replace with a Reforged game model": ${p.message}`);
  }
  const wall = missing.find((p) => p.message.includes("(EW00)"));
  if (wall && !/made from the (DE|HD) model Doodads.RuinTomb.Structures.ExteriorWall.ExteriorWall\.mdx/.test(wall.message)) fail(`the Exterior Wall isn't converted from its HD art: ${wall.message}`);
  // All at once, as a user clicking the buttons one after the other while the first still works:
  // they have to queue, or the import list and the object data lose entries.
  const errs = await Promise.all(TYPES.map((id) => fix(`(${id})`, "Convert")));
  TYPES.forEach((id, i) => { if (errs[i]) fail(`converting ${id}: ${errs[i]}`); });
  const objectData = async (root) => json(join(root, "map", "war3map.w3d.json"));
  const imports = json(join(classic, "map", "war3map.imp.json")).files.map((f) => f.path.toLowerCase());
  const w3d = await objectData(classic);
  for (const id of TYPES) {
    if (!w3d.original.some((o) => o.base === id && o.mods.some((m) => m.field === "dfil" && /^war3mapImported.Classic/.test(m.value)))) fail(`${id}'s model is not in the object data after converting all at once`);
  }
  // The exact files each conversion lists: its folder, its first variation, and a texture.
  for (const [folder, first] of [["CapitalBridge", "CapitalBridge0"], ["PillarTall", "PillarTall0"], ["CapitalTower", "CapitalTower"], ["ExteriorWall", "ExteriorWall"]]) {
    const want = ["war3mapImported", "Classic", folder, first + ".mdx"].join(String.fromCharCode(92)).toLowerCase();
    if (!imports.includes(want)) fail(`${want} is missing from the import list after converting all at once`);
    const prefix = ["war3mapImported", "Classic", folder, ""].join(String.fromCharCode(92)).toLowerCase();
    if (!imports.some((p) => p.startsWith(prefix) && p.endsWith(".blp"))) fail(`no texture of ${folder} is in the import list`);
  }
  list = await check();
  if (list.length) fail(`after converting, still reported: ${list.map((p) => p.message).join(" | ").slice(0, 600)}`);
  const imported = await page.evaluate(`w3.workspace.files().map((f) => f.path).filter((p) => /\\.mdx$/i.test(p))`);
  if (imported.length < 3) fail(`only ${imported.length} converted models in the map`);
  verify(classic, "classic");

  // ---- HD only: import the Reforged model ------------------------------------------------
  const hd = make("hd", 2, [DE_ONLY]);
  await openProject(hd);
  list = await check();
  const gaps = list.filter((p) => /no model in Reforged \(HD\)/.test(p.message));
  if (!gaps.some((p) => p.message.includes(`(${DE_ONLY})`))) fail(`HD only: ${DE_ONLY} isn't reported without a Reforged model: ${list.map((p) => p.message).join(" | ").slice(0, 300)}`);
  const shown = gaps.filter((p) => ["LCcb", "LCpt"].some((id) => p.message.includes(`(${id})`)));
  if (shown.length) fail(`HD only: reported, though HD has the file without a number: ${shown.map((p) => p.message).join(" | ").slice(0, 300)}`);
  for (const p of gaps) {
    const id = /\((\w{4})\)/.exec(p.message)?.[1];
    const err = await fix(`(${id})`, "Import");
    if (err) fail(`importing ${id}: ${err}`);
  }
  list = await check();
  if (list.length) fail(`after importing, still reported: ${list.map((p) => p.message).join(" | ").slice(0, 600)}`);
  verify(hd, "hd");

  // ---- The picker: a model of another graphics mode is converted, for the one type only --------
  /** Opens the picker from the fix of the type `id`, chooses the model whose path has all `words`
   *  in the set `mode`, and answers with what the fix said. */
  const pickFor = async (id, mode, words) => {
    await page.evaluate(`(async () => {
      const svc = await w3.services.get("w3.problems");
      const p = svc.problems().find((q) => q.message.includes("(${id})"));
      window.__picked = p.fixes.find((f) => f.label.startsWith("Replace with a Classic game model")).run().then(() => "done", (e) => String(e && e.message || e));
    })()`);
    await until("the picker", () => page.evaluate(`!!document.querySelector(".model-pick")`));
    const modes = await page.evaluate(`[...document.querySelectorAll(".model-pick select.model-pick-mode option")].map((o) => o.value)`);
    if (modes.join() !== "classic,de,hd") fail(`the picker offers the modes ${modes.join()}`);
    await page.evaluate(`(() => { const s = document.querySelector(".model-pick select.model-pick-mode"); s.value = "${mode}"; s.dispatchEvent(new Event("change")); })()`);
    await page.evaluate(`(() => { const i = document.querySelector(".model-pick input.model-pick-search"); i.value = "${words}"; i.dispatchEvent(new Event("input")); })()`);
    if (!(await page.evaluate(`document.querySelectorAll(".model-pick .model-pick-row").length`))) fail(`the ${mode} list of the picker has nothing for ${words}`);
    await page.evaluate(`[...document.querySelectorAll(".model-pick button")].find((b) => /Use this model/.test(b.textContent)).click()`);
    return page.evaluate(`window.__picked`);
  };
  const pick = make("pick", 1);
  // A user's own import in the folder the first conversion would take, which must stay as it is.
  const mine = join(pick, "map", "war3mapImported", "Classic", "GrassBridgeExtraLarge45");
  mkdirSync(mine, { recursive: true });
  writeFileSync(join(mine, "GrassBridgeExtraLarge45.mdx"), "my own model");
  await openProject(pick);
  await check();
  const w3dBefore = existsSync(join(pick, "map", "war3map.w3d.json")) ? readFileSync(join(pick, "map", "war3map.w3d.json"), "utf8") : null;
  let picked = await pickFor("LCct", "de", "citybridgeextralarge45 grassbridge");
  if (picked !== "done") fail(`choosing a DE model failed: ${picked}`);
  let after1 = await objectData(pick);
  // The mini map's own doodad data (another type) stays as it was.
  const othersOf = (doc) => JSON.stringify((doc?.original ?? []).filter((o) => o.base !== "LCct"));
  const othersBefore = othersOf(w3dBefore ? JSON.parse(w3dBefore) : null);
  if (w3dBefore && othersBefore === "[]") fail("the mini map's war3map.w3d.json changes no other type (control)");
  if (othersOf(after1) !== othersBefore) fail(`the picker opened from LCct changed other types: ${after1.original.map((o) => o.base).join()} (before: ${othersBefore})`);
  if (!after1.original.some((o) => o.base === "LCct")) fail("the picker opened from LCct did not change LCct");
  list = await check();
  if (list.some((p) => p.message.includes("(LCct)"))) fail("after choosing a DE model, the type is still reported");
  if (!list.some((p) => p.message.includes("(LCcb)"))) fail("a type the picker was not opened for lost its problem");
  if (readFileSync(join(mine, "GrassBridgeExtraLarge45.mdx"), "utf8") !== "my own model") fail("a conversion overwrote the user's own import");
  // The same file name from another folder gets another folder.
  picked = await pickFor("LCcb", "de", "overgrownbridgeextralarge45 grassbridge");
  if (picked !== "done") fail(`choosing the second DE model failed: ${picked}`);
  after1 = await objectData(pick);
  const dfil = (base) => after1.original.find((o) => o.base === base)?.mods.find((m) => m.field === "dfil")?.value;
  if (!dfil("LCct") || !dfil("LCcb") || dfil("LCct") === dfil("LCcb")) fail(`two models with one file name share a folder: ${dfil("LCct")} / ${dfil("LCcb")}`);
  const classicFiles = await page.evaluate(`w3.workspace.files().map((f) => f.path.toLowerCase()).filter((p) => p.includes("classic/grassbridgeextralarge45"))`);
  if (classicFiles.length < 3) fail(`the conversions left ${classicFiles.length} files in their folders`);

  // ---- Classic and HD: another Reforged model, used as it is, for a type Classic has no model for ----
  const both = make("both", 3);
  await openProject(both);
  list = await check();
  const wallBoth = list.find((p) => p.message.includes("(EW00)"));
  if (!wallBoth) fail(`Classic and HD: the Exterior Wall isn't reported: ${list.map((p) => p.message).join(" | ").slice(0, 300)}`);
  else {
    if (!wallBoth.fixes.some((f) => /^Convert/.test(f))) fail(`Classic and HD: no convert fix for the Exterior Wall: ${wallBoth.fixes.join(", ")}`);
    if (!wallBoth.fixes.includes("Replace with a Reforged game model…")) fail(`Classic and HD: no "Replace with a Reforged game model…" for the Exterior Wall: ${wallBoth.fixes.join(", ")}`);
    await page.evaluate(`(async () => {
      const svc = await w3.services.get("w3.problems");
      const p = svc.problems().find((q) => q.message.includes("(EW00)"));
      window.__picked = p.fixes.find((f) => f.label === "Replace with a Reforged game model…").run().then(() => "done", (e) => String(e && e.message || e));
    })()`);
    await until("the Reforged picker", () => page.evaluate(`!!document.querySelector(".model-pick")`));
    await page.evaluate(`(() => { const i = document.querySelector(".model-pick input.model-pick-search"); i.value = "exteriortower ruintomb"; i.dispatchEvent(new Event("input")); })()`);
    const rows = await page.evaluate(`[...document.querySelectorAll(".model-pick .model-pick-row")].map((r) => r.title)`);
    if (!rows.length) fail("the Reforged picker lists no ExteriorTower");
    if (rows.some((r) => /^war3mapImported/i.test(r))) fail(`the Reforged picker lists the map's files: ${rows.join()}`);
    await page.evaluate(`[...document.querySelectorAll(".model-pick button")].find((b) => /Use this model/.test(b.textContent)).click()`);
    const done = await page.evaluate(`window.__picked`);
    if (done !== "done") fail(`choosing a Reforged model failed: ${done}`);
    const value = (await objectData(both)).original.find((o) => o.base === "EW00")?.mods.find((m) => m.field === "dfil")?.value ?? "";
    if (!/^Doodads.RuinTomb.Structures.ExteriorTower.ExteriorTower(\.mdl)?$/i.test(value)) fail(`the Reforged model wasn't written as it is: ${value}`);
    list = await check();
    const after = list.find((p) => p.message.includes("(EW00)"));
    // Classic still can't load it; HD can.
    if (!after || !/no model in Classic graphics/.test(after.message) || /Reforged \(HD\)/.test(after.message)) fail(`after the Reforged model: ${after?.message ?? "not reported"}`);
  }

  // ---- A fix does not write into another project opened since the check ------------------------
  const away = make("away", 1);
  await openProject(away);
  await check();
  await page.evaluate(`(async () => {
    const svc = await w3.services.get("w3.problems");
    window.__old = svc.problems().find((q) => q.message.includes("(LCcb)")).fixes.find((f) => f.label.startsWith("Convert"));
  })()`);
  await openProject(hd);
  const refused = await page.evaluate(`window.__old.run().then(() => null, (e) => String(e && e.message || e))`);
  if (!refused || !/Another project/.test(refused)) fail(`a fix from another project ran in this one (${refused})`);
  if (await page.evaluate(`w3.workspace.files().some((f) => f.path.toLowerCase().includes("classic/capitalbridge"))`)) fail("a fix from another project wrote into this one");

  // ---- An editor that can't open a file offers to copy the message --------------------------
  mkdirSync(join(hd, "map", "war3mapImported"), { recursive: true });
  writeFileSync(join(hd, "map", "war3mapImported", "broken.mdx"), "not a model");
  await openProject(hd);
  await page.evaluate(`w3.editors.open("map/war3mapImported/broken.mdx", "w3.modelViewer").catch(() => {})`);
  const errView = await until("the editor's error", () => page.evaluate(`!!document.querySelector(".editor-error button.copy-error")`)).catch(() => false);
  if (!errView) fail("an editor's error view has no Copy button");
  await page.evaluate(`w3.editors.closeAll()`);

  // ---- Another project drops the first one's problems ---------------------------------------
  await openProject(make("stale", 1));
  await check();
  const before = await page.evaluate(`w3.services.get("w3.problems").then((s) => s.problems().length)`);
  await openProject(hd);
  await settled(page);
  const after = await page.evaluate(`w3.services.get("w3.problems").then((s) => s.problems().length)`);
  if (before === 0) fail("the project to leave had no problems, so staleness isn't tested");
  if (after !== 0) fail(`the previous project's ${after} problems show in the next (${before} before)`);

  // ---- Error toasts can be copied ---------------------------------------------------------
  await page.evaluate(`void w3.window.showError("Smoke error to copy")`);
  const copy = await until("the toast", () => page.evaluate(`!!document.querySelector(".toast.error button.copy-error")`)).catch(() => false);
  if (!copy) fail("an error toast has no Copy button");
  } finally {
    await restoreWindow(page);
  }
}

/** Drawing many objects costs no more draw calls than drawing a few: the copies of a model are drawn
 *  together, one call per layer (and player colour where it shows), and what's out of view isn't drawn.
 *  Counted on the terrain canvas's WebGL calls of one frame, not timed, so it isn't flaky. Needs the game. */
async function drawCalls(page, found) {
  try {
  const fail = (what) => found.push(`draw calls: ${what}`);
  if (!game) { fail("needs W3PROJ_GAME"); return; }
  const base = {
    doo: JSON.parse(readFileSync(join(FIXTURE, "map", "war3map.doo.json"), "utf8")),
    units: JSON.parse(readFileSync(join(FIXTURE, "map", "war3mapUnits.doo.json"), "utf8")),
  };
  const footman = base.units.units.find((u) => u.id === "hfoo");
  /** A copy of the fixture with `n` trees and `n` footmen (players 0 to 5 in turn) more, on and around the small map. */
  const write = (root, n) => {
    rmSync(root, { recursive: true, force: true });
    cpSync(FIXTURE, root, { recursive: true });
    const doo = structuredClone(base.doo), units = structuredClone(base.units);
    for (let i = 0; i < n; i++) {
      const x = -128 + (i % 8) * 64, y = -64 + Math.floor(i / 8) * 48;
      doo.doodads.push({ ...doo.doodads[0], id: "LTlt", skinId: "LTlt", variation: i % 3, position: [x, y, 0], editorId: 1000 + i });
      units.units.push({ ...footman, position: [x + 32, y + 24, 0], player: i % 6, editorId: 2000 + i });
    }
    writeFileSync(join(root, "map", "war3map.doo.json"), JSON.stringify(doo, null, 2));
    writeFileSync(join(root, "map", "war3mapUnits.doo.json"), JSON.stringify(units, null, 2));
  };
  const tool = mcpTool(page);
  /** Opens a copy with `n` more of each in the terrain, and waits until every model and texture is in. */
  const open = async (n) => {
    const root = join(work, `draw-calls-${n}`);
    write(root, n);
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
    await tool("terrain_screenshot", { maxSize: 64 });
  };
  // Counts the calls of each frame drawn on the terrain canvas; a frame starts with its clear.
  await page.evaluate(`(() => {
    if (window.__drawCount) return;
    const P = WebGL2RenderingContext.prototype, c = window.__drawCount = { frames: 0, current: null, last: null };
    const origs = window.__drawCountOrig = {};
    for (const n of ["clear", "drawElements", "drawElementsInstanced", "uniformMatrix4fv"]) origs[n] = P[n];
    const ours = (gl) => !!gl.canvas.closest?.(".model-stage");
    const wrap = (name, count) => { const f = P[name]; P[name] = function (...a) { if (ours(this) && c.current) count(c.current, a); return f.apply(this, a); }; };
    const clear = P.clear;
    P.clear = function (m) { if (ours(this)) { c.last = c.current; c.current = { elements: 0, instanced: 0, instances: 0, worldUploads: 0 }; c.frames++; } return clear.call(this, m); };
    wrap("drawElements", (f) => { f.elements++; });
    wrap("drawElementsInstanced", (f, a) => { f.elements++; f.instanced++; f.instances += a[4]; });
    wrap("uniformMatrix4fv", (f) => { f.worldUploads++; });
  })()`);
  /** The counts of one whole frame, drawn with the camera looking at (x, y). */
  const frame = async (x, y) => {
    const path = await page.evaluate(`w3.editors.activePath()`);
    const look = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(${lit(path)})?.look(${x}, ${y}))()`);
    // Counted once the camera has moved: a frame begun before that (an animation's) would be the old view.
    await look();
    const before = await page.evaluate(`window.__drawCount.frames`);
    // Each look asks for a frame. Both begin after the move; once the second has begun, the first is complete.
    for (const n of [1, 2]) {
      await look();
      await until("a frame", () => page.evaluate(`window.__drawCount.frames >= ${before + n}`), 20000);
    }
    return page.evaluate(`window.__drawCount.last`);
  };
  const few = 6, many = 30;
  await open(few);
  const a = await frame(128, 64);
  await open(many);
  const b = await frame(128, 64);
  // Far off the map, where nothing stands.
  const away = await frame(40000, 40000);
  await page.evaluate(`w3.editors.closeAll()`);
  if (process.argv.includes("--verbose")) console.log(`  draw calls: ${lit({ few: a, many: b, away })}`);
  const placed = 2 * (many - few);
  // The control: the added trees and footmen were drawn, so the count below is about drawing them.
  if (b.instances - a.instances < placed) return fail(`${placed} objects more drew ${b.instances - a.instances} more instances (${a.instances}, then ${b.instances}): they weren't drawn as instances`);
  if (b.elements !== a.elements) fail(`${placed} objects more took ${b.elements - a.elements} more draw calls (${a.elements}, then ${b.elements})`);
  if (b.worldUploads !== a.worldUploads) fail(`${placed} objects more uploaded ${b.worldUploads - a.worldUploads} more matrices (${a.worldUploads}, then ${b.worldUploads})`);
  if (away.instances >= b.instances / 4) fail(`looking away from the objects still drew ${away.instances} of ${b.instances} instances`);
  } finally {
    // The counting wrappers on WebGL2RenderingContext.prototype come off again.
    await page.evaluate(`(() => { const o = window.__drawCountOrig; if (o) for (const n of Object.keys(o)) WebGL2RenderingContext.prototype[n] = o[n]; delete window.__drawCountOrig; delete window.__drawCount; })()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** A lost WebGL context (a GPU reset, a driver hiccup), made with WEBGL_lose_context. The terrain viewer stops drawing,
 *  says so, keeps the unsaved edit, saves it while lost, and opens again only once nothing is unsaved; the model viewer
 *  draws again once the context is given back. (The terrain view made again on a restored context: glContextRestore.) */
async function contextLoss(page, found) {
  try {
  // The mini map's script isn't one Studio wrote, so a terrain edit saved here asks about it: "Keep it" for this check only.
  await page.evaluate(`(() => { const ask = w3.window.notify; window.__clKept = ask; w3.window.notify = (s, m, a, o) => (/isn't the script Studio wrote last/.test(m) ? Promise.resolve("Keep it") : ask(s, m, a, o)); })()`);
  try {
    await contextLossChecks(page, found);
  } finally {
    await page.evaluate(`if (window.__clKept) { w3.window.notify = window.__clKept; delete window.__clKept; }`).catch(() => {});
    // A throw between loseContext and restoreContext leaves the canvas lost: bring it back, then close the editors.
    await page.evaluate(`(() => { try { const c = window.__lostCanvas; if (c?.getContext("webgl2")?.isContextLost()) window.__loseExt?.restoreContext(); } catch {} })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } finally {
    await restoreWindow(page);
  }
}

async function contextLossChecks(page, found) {
  const fail = (what) => found.push(`context loss: ${what}`);
  const root = join(work, "context-loss");
  rmSync(root, { recursive: true, force: true });
  cpSync(FIXTURE, root, { recursive: true });
  const ground = "map/war3map.w3e.txt";
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
  await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
  await countFrames(page);
  const canvasNow = SHOWN_CANVAS;
  const frames = () => page.evaluate(`(() => { const c = ${canvasNow}; return c ? window.__glFrames.get(c) ?? 0 : -1; })()`);
  const lostShown = () => page.evaluate(`(() => { const c = ${canvasNow}; const m = c?.parentElement.querySelector(".gl-lost"); return !!m && !m.hidden; })()`);
  /** Loses or restores the shown canvas's context; the canvas is kept as __lostCanvas. */
  const glCall = async (what) => {
    const r = await page.evaluate(`(() => {
      const c = ${canvasNow};
      if (!c) return "no canvas";
      window.__lostCanvas = c;
      const gl = c.getContext("webgl2");
      if (!gl) return "no WebGL2 context on the canvas";
      const ext = window.__loseExt = gl.getExtension("WEBGL_lose_context") ?? window.__loseExt;
      if (!ext) return "no WEBGL_lose_context";
      ext.${what}();
      return null;
    })()`);
    if (r) throw new Error(`${what}: ${r}`);
  };
  /** Two animation frames of the page (a second at most each, where the browser holds frames back): a frame asked
   *  for before has been drawn, or not drawn, by then. */
  const framesPassed = () => page.evaluate(`(async () => { for (let i = 0; i < 2; i++) await new Promise((done) => { const t = setTimeout(done, 1000); requestAnimationFrame(() => { clearTimeout(t); done(); }); }); })()`);
  const clickReopen = () => page.evaluate(`(() => { const c = ${canvasNow}; const b = [...(c?.parentElement.querySelectorAll(".gl-lost button") ?? [])].find((x) => /Reopen/.test(x.textContent)); b?.click(); return !!b; })()`);
  const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(ground)})`);
  const look = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(${lit(ground)})?.look(0, 0))()`);

  // The terrain viewer.
  await page.evaluate(`w3.editors.open(${lit(ground)})`);
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === ${lit(ground)} && !!(${canvasNow})`), 20000);
  await until("a frame of the terrain (control: the view draws)", async () => (await frames()) > 0, 20000);
  // The terrain as the editor holds it (unsaved edits included): every corner's height, and the tiles' shares.
  const tool = mcpTool(page);
  const held = () => tool("terrain_info", { heights: true });
  const unpainted = await held();
  // An unsaved edit, painted by mouse (the MCP tools save what they change).
  const hands = new Hands(page);
  await page.evaluate(`[...document.querySelectorAll("button, .tab, [role=tab]")].find((b) => b.textContent.trim() === "Terrain")?.click()`);
  await until("the Terrain tab", () => page.evaluate(`document.querySelector(".terrain-tab.on")?.textContent.trim() === "Terrain"`), 10000);
  await until("the terrain view's size", () => page.evaluate(`(${canvasNow})?.clientWidth > 200`), 10000);
  await settled(page);
  const at = await page.evaluate(`(() => { const r = (${canvasNow}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await hands.drag({ x: at.x - 80, y: at.y }, { x: at.x + 80, y: at.y }).catch((e) => { throw new Error(`painting at ${lit(at)}: ${e.message}`); });
  await settled(page);
  if (!(await dirty())) return fail("painting left the terrain without unsaved changes (control)");
  const beforeLoss = await held();
  // The control: the snapshot sees a paint, so "unchanged while lost" below can fail.
  if (beforeLoss === unpainted) return fail("the terrain snapshot didn't change with the paint (control)");
  // The control for the Ctrl+Z below: on a live view, the same key does take the paint back (then Ctrl+Y puts it back).
  await page.evaluate(`(${canvasNow}).focus()`);
  await hands.key("z", "KeyZ", 90, 2);
  if (!(await soon(async () => (await held()) !== beforeLoss, 5000))) fail("Ctrl+Z on the live terrain view didn't take the paint back (control for the lost view's Ctrl+Z)");
  await hands.key("y", "KeyY", 89, 2);
  if (!(await soon(async () => (await held()) === beforeLoss, 5000))) fail("Ctrl+Y on the live terrain view didn't bring the paint back (control)");
  await glCall("loseContext");
  await until("the message about the lost view", lostShown, 5000).catch(() => fail("no message over the terrain view after its WebGL context was lost"));
  // A frame asked for before the loss has had its turn: what is counted from here on is drawing on the lost context.
  await framesPassed();
  const stopped = await frames();
  await look();
  // Time for frames that must not be drawn: nothing to wait for.
  await sleep(600);
  if ((await frames()) !== stopped) fail("the terrain view still draws on a lost context");
  // Nothing edits the terrain while its view is lost: painting over it, Ctrl+Z, a command, an MCP tool.
  await hands.drag({ x: at.x, y: at.y - 60 }, { x: at.x, y: at.y + 60 }).catch(() => {});
  await page.evaluate(`(${canvasNow}).focus()`);
  await hands.key("z", "KeyZ", 90, 2);
  // Time for an undo that must not happen: nothing to wait for.
  await sleep(300);
  if (!(await dirty())) fail("Ctrl+Z on a lost terrain view took the unsaved edit back");
  if ((await held()) !== beforeLoss) fail("painting or Ctrl+Z edited the terrain while its view was lost");
  const command = await page.evaluate(`w3.commands.execute("w3.terrain.resetVariations").then(() => null, (e) => e.message)`);
  if (!/3D view stopped/.test(command ?? "")) fail(`Reset Variations on a lost terrain view wasn't refused: ${command}`);
  const sculpt = await tool("sculpt_terrain", { mode: "raise", amount: 100, left: -128, bottom: -64, right: 384, top: 192, shape: "box" }).then(() => null, (e) => e.message);
  if (!/3D view stopped/.test(sculpt ?? "")) fail(`sculpt_terrain on a lost terrain view wasn't refused: ${sculpt}`);
  if ((await held()) !== beforeLoss) fail("a command edited the terrain while its view was lost");
  if (!(await clickReopen())) fail("the message over the lost terrain view has no Reopen button");
  // Time for a reopen that must not happen: nothing to wait for.
  await sleep(800);
  const same = await page.evaluate(`window.__lostCanvas.isConnected`);
  if (!same || !(await dirty())) fail("Reopen with unsaved edits opened the terrain editor again: the edits are gone");
  // A context that doesn't come back (the restored view is glContextRestore's): saved while lost, then Reopen.
  await page.evaluate(`w3.editors.saveAll()`);
  if (await dirty()) fail("saving while the view was lost left the terrain unsaved");
  const saved = readMapFile(join(root, "map", "war3map.w3e.txt"), "utf8");
  if (saved === readFileSync(join(FIXTURE, "map", "war3map.w3e.txt"), "utf8")) fail("the edit made before the loss isn't in the saved terrain");
  await clickReopen();
  await until("the terrain editor to open again", () => page.evaluate(`!window.__lostCanvas.isConnected && w3.editors.activePath() === ${lit(ground)} && !!(${canvasNow})`), 20000)
    .catch(() => fail("Reopen with nothing unsaved didn't open the terrain editor again"));
  await until("a frame of the reopened terrain", async () => (await frames()) > 0, 20000).catch(() => fail("the reopened terrain view doesn't draw"));
  if (await lostShown()) fail("the reopened terrain view still shows the message");
  await page.evaluate(`w3.editors.closeAll()`);

  // The model viewer, on a model of the game.
  if (!game) return fail("the model viewer's part needs W3PROJ_GAME");
  const model = `game:${["Units", "Human", "Footman", "Footman.mdx"].join(String.fromCharCode(92))}`;
  await page.evaluate(`w3.editors.open(${lit(model)}, "w3.modelViewer")`);
  await until("the model viewer", () => page.evaluate(`!!(${canvasNow})`), 20000);
  await until("a frame of the model (control)", async () => (await frames()) > 0, 20000);
  await glCall("loseContext");
  await until("the message about the lost model view", lostShown, 5000).catch(() => fail("no message over the model view after its WebGL context was lost"));
  await framesPassed();
  const modelStopped = await frames();
  // Time for frames that must not be drawn: nothing to wait for.
  await sleep(500);
  if ((await frames()) !== modelStopped) fail("the model view still draws on a lost context");
  await glCall("restoreContext");
  await until("the model view to come back", async () => !(await lostShown()), 5000).catch(() => fail("the model view's message stayed after the context came back"));
  const back = await frames();
  await until("frames of the restored model", async () => (await frames()) > back + 2, 5000).catch(() => fail("the model view doesn't draw again after the context came back"));
  // What the restored view draws comes from a renderer made again: its programs are of the new context.
  const err = await page.evaluate(`(() => { const gl = window.__lostCanvas.getContext("webgl2"); return gl.isContextLost() ? "lost" : gl.getError(); })()`);
  if (err !== 0) fail(`the restored model view gives GL error ${err}`);
  await page.evaluate(`w3.editors.closeAll()`);
}

/** A lost WebGL context given back (WEBGL_lose_context): the terrain view is made again in place from what it holds
 *  (renderer.ts contextRestored, then the models through a new loader). Afterwards it draws the same picture as before
 *  the loss (the ground pathing layer, the selected footman's ring, the camera, every model), nothing is unsaved, and
 *  a terrain edit works, draws and undoes. Fails without it: the message over the view stays and nothing is drawn. */
async function glContextRestore(page, found) {
  const fail = (what) => found.push(`WebGL context restored: ${what}`);
  const ground = "map/war3map.w3e.txt";
  let layerOn = false;
  try {
    const root = join(work, "gl-restore");
    rmSync(root, { recursive: true, force: true });
    cpSync(FIXTURE, root, { recursive: true });
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
    await countFrames(page);
    const frames = () => framesDrawn(page);
    const lostShown = () => page.evaluate(`(() => { const c = ${SHOWN_CANVAS}; const m = c?.parentElement.querySelector(".gl-lost"); return !!m && !m.hidden; })()`);
    const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(ground)})`);
    const glCall = async (what) => {
      const r = await page.evaluate(`(() => {
        const c = ${SHOWN_CANVAS};
        if (!c) return "no canvas";
        window.__lostCanvas = c;
        const ext = window.__loseExt = c.getContext("webgl2")?.getExtension("WEBGL_lose_context") ?? window.__loseExt;
        if (!ext) return "no WEBGL_lose_context";
        ext.${what}();
        return null;
      })()`);
      if (r) throw new Error(`${what}: ${r}`);
    };
    await page.evaluate(`w3.editors.open(${lit(ground)})`);
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === ${lit(ground)} && !!(${SHOWN_CANVAS})`), 20000);
    await until("a frame of the terrain (control: the view draws)", async () => (await frames()) > 0, 20000);
    // The editor's handle, through a tool group of the smoke's own (made for the open editor at once).
    await page.evaluate(`(async () => { const s = await w3.services.get("w3.terrain"); window.__glGroup = s.registerToolGroup({ id: "smoke-gl", title: "SmokeGl", order: 996, create: (ed) => { window.__glEd = ed; return { toolbar: document.createElement("div") }; } }); })()`);
    if (!(await page.evaluate(`!!window.__glEd`))) return fail("no handle of the terrain editor (control)");
    await settled(page);
    // A terrain edit: painted by mouse in the Terrain tab with the camera the view opened with, unsaved, drawn, and
    // undone. Once on the live view (the control), once after the restore.
    const hands = new Hands(page);
    const cameraOpened = await page.evaluate(`JSON.stringify(window.__glEd.view())`);
    const paintAndUndo = async (when) => {
      await page.evaluate(`window.__glEd.setView(${cameraOpened})`);
      await page.evaluate(`[...document.querySelectorAll("button, .tab, [role=tab]")].find((b) => b.textContent.trim() === "Terrain")?.click()`);
      await until("the Terrain tab", () => page.evaluate(`document.querySelector(".terrain-tab.on")?.textContent.trim() === "Terrain"`), 10000);
      const plain = await settledMapPicture(page);
      const at = await page.evaluate(`(() => { const r = (${SHOWN_CANVAS}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      await hands.drag({ x: at.x - 80, y: at.y }, { x: at.x + 80, y: at.y });
      await settled(page);
      if (!(await dirty())) return fail(`painting ${when} left the terrain without unsaved changes`);
      const painted = await settledMapPicture(page);
      if ((await pixelsApart(page, plain, painted)) < 200) fail(`painting ${when} didn't change the picture`);
      await page.evaluate(`(${SHOWN_CANVAS}).focus()`);
      await hands.key("z", "KeyZ", 90, 2);
      if (!(await soon(async () => !(await dirty()), 5000))) fail(`Ctrl+Z ${when} didn't take the paint back`);
    };
    // The footman selected (its ring is in the pictures below; the paints are made with it selected too).
    await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(${lit(ground)})?.look(0, 0, { id: "hfoo", x: 0, y: 0 }))()`);
    const failedBefore = found.length;
    await paintAndUndo("on the live view (control)");
    if (found.length > failedBefore) return;
    // The same moment of the animations in both pictures; the ground pathing layer on (the renderer's view layer), the
    // camera turned away from where the view opened.
    await page.evaluate(`window.__glEd.holdAnimation(0)`);
    await page.evaluate(`w3.commands.execute("w3.terrain.toggleGroundPathing")`);
    layerOn = true;
    await page.evaluate(`window.__glEd.setView({ yaw: -1.2, pitch: 0.9, distance: 1400 })`);
    const stats = () => page.evaluate(`JSON.stringify(window.__glEd.renderStats())`);
    const camera = () => page.evaluate(`JSON.stringify(window.__glEd.view())`);
    const before = await settledMapPicture(page);
    const [statsBefore, cameraBefore] = [await stats(), await camera()];
    if (!JSON.parse(statsBefore).groups.units?.instances) return fail(`no units drawn before the loss (control): ${statsBefore}`);
    const plainBefore = await pixelsApart(page, before, before);
    if (plainBefore !== 0) return fail(`a picture compared with itself is ${plainBefore} pixels apart (control)`);

    await glCall("loseContext");
    await until("the message over the lost view (control)", lostShown, 5000);
    await glCall("restoreContext");
    if (!(await soon(async () => !(await lostShown()), 10000))) return fail("the message over the view stayed after the context came back: the view wasn't made again");
    const back = await frames();
    if (!(await soon(async () => (await frames()) > back, 10000))) fail("the view doesn't draw again after the context came back");
    const after = await settledMapPicture(page);
    const size = await page.evaluate(`(() => { const c = ${SHOWN_CANVAS}; return c.clientWidth * c.clientHeight; })()`);
    const apart = await pixelsApart(page, before, after);
    // A few edge pixels of the models may round differently; anything missing (a texture, a model group, the layer, the
    // ring) is thousands.
    if (apart > size / 500) fail(`the view after the restore is ${apart} of ${size} pixels apart from before the loss`);
    if ((await stats()) !== statsBefore) fail(`what the view draws changed: ${statsBefore} before the loss, ${await stats()} after`);
    if ((await camera()) !== cameraBefore) fail(`the camera moved: ${cameraBefore} before the loss, ${await camera()} after`);
    if (await dirty()) fail("the map has unsaved changes after the restore");
    const err = await page.evaluate(`(() => { const gl = window.__lostCanvas.getContext("webgl2"); return gl.isContextLost() ? "lost" : gl.getError(); })()`);
    if (err !== 0) fail(`the restored terrain view gives GL error ${err}`);

    // A terrain edit after the restore, as the control's.
    await page.evaluate(`w3.commands.execute("w3.terrain.toggleGroundPathing")`);
    layerOn = false;
    await page.evaluate(`window.__glEd.holdAnimation(null)`);
    await paintAndUndo("after the restore");
  } finally {
    await page.evaluate(`(() => { try { const c = window.__lostCanvas; if (c?.getContext("webgl2")?.isContextLost()) window.__loseExt?.restoreContext(); } catch {} })()`).catch(() => {});
    if (layerOn) await page.evaluate(`w3.commands.execute("w3.terrain.toggleGroundPathing")`).catch(() => {});
    await page.evaluate(`window.__glEd?.holdAnimation(null); window.__glGroup?.dispose(); window.__glGroup = window.__glEd = window.__lostCanvas = window.__loseExt = null;`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The placed models' textures at the size the view shows them (lib/model/texturestream.ts), HD: the whole map from far
 *  takes small versions, from near the larger ones come, and terrain.textureMegabytes reaches the open view. Fails when
 *  every texture is loaded whole at once, and when the larger ones never come. */
async function textureSizes(page, found) {
  const fail = (what) => found.push(`texture sizes: ${what}`);
  if (!game) { fail("needs W3PROJ_GAME"); return; }
  const ground = "map/war3map.w3e.txt", keys = ["game.graphicsMode", "terrain.textureMegabytes"], original = {};
  for (const k of keys) original[k] = (await page.evaluate(`w3.settings.inspect(${lit(k)}).user`)) ?? undefined;
  try {
    const root = join(work, "texture-sizes");
    rmSync(root, { recursive: true, force: true });
    cpSync(FIXTURE, root, { recursive: true });
    await page.evaluate(`w3.settings.set("game.graphicsMode", "hd")`);
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
    await page.evaluate(`w3.editors.open(${lit(ground)})`);
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === ${lit(ground)} && !!(${SHOWN_CANVAS})`), 20000);
    await page.evaluate(`(async () => { const s = await w3.services.get("w3.terrain"); window.__texGroup = s.registerToolGroup({ id: "smoke-tex", title: "SmokeTex", order: 995, create: (ed) => { window.__texEd = ed; return { toolbar: document.createElement("div") }; } }); })()`);
    if (!(await page.evaluate(`!!window.__texEd`))) return fail("no handle of the terrain editor (control)");
    const use = () => page.evaluate(`window.__texEd.textureMemory()`);
    const look = async (distance) => { await page.evaluate(`(() => { window.__texEd.lookAt(0, 0); window.__texEd.setView({ distance: ${distance} }); })()`); await settled(page); return use(); };
    const far = await look(20000);
    if (!far.textures || !far.small) return fail(`no textures of placed models (control): ${lit(far)}`);
    const near = await look(250);
    if (process.argv.includes("--verbose")) console.log(`  texture sizes: ${lit({ far, near })}`);
    if (near.loads <= far.loads || near.large <= far.large || near.bytes <= far.bytes) fail(`from near no larger version came: ${lit({ far, near })}`);
    if (near.loading || near.lowered || near.failed) fail(`the view at rest isn't sharp: ${lit(near)}`);
    await page.evaluate(`w3.settings.set("terrain.textureMegabytes", 200)`);
    if (!(await soon(async () => (await use()).limit === 200 * 1024 * 1024, 5000))) fail(`terrain.textureMegabytes didn't reach the open view: ${lit(await use())}`);
    const err = await page.evaluate(`(${SHOWN_CANVAS}).getContext("webgl2").getError()`);
    if (err !== 0) fail(`GL error ${err}`);
  } finally {
    await page.evaluate(`window.__texGroup?.dispose(); window.__texGroup = window.__texEd = null;`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    for (const k of keys) await page.evaluate(`w3.settings.set(${lit(k)}, ${lit(original[k])})`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Calculate Shadows reads a banner's alpha texture (named .tif by Reforged, stored as .dds) as the .dds first: the game has no .tif,
 *  so a .tif asked for first is a read that only fails (backendMisses). Fails with the order as before (a .tif first); a banner is used as it has an alpha-tested .tif texture and bakes a shadow (trees and flowers do not). */
async function shadowTextureOrder(page, found) {
  const fail = (what) => found.push(`shadow texture order: ${what}`);
  if (!game) { fail("needs W3PROJ_GAME"); return; }
  // What the user layer holds (undefined when unset), so the restore leaves an unset setting unset.
  const original = (await page.evaluate(`w3.settings.inspect("game.graphicsMode").user`)) ?? undefined;
  try {
    const root = join(work, "shadow-texture-order");
    rmSync(root, { recursive: true, force: true });
    cpSync(FIXTURE, root, { recursive: true });
    const doo = JSON.parse(readMapFile(join(root, "map", "war3map.doo.json"), "utf8"));
    ["LOh1"].forEach((id, i) => doo.doodads.push({ ...doo.doodads[0], id, skinId: id, variation: 0, position: [256 + i * 128, 256, 0], editorId: 900 + i }));
    writeFileSync(join(root, "map", "war3map.doo.json"), JSON.stringify(doo, null, 2));
    await page.evaluate(`w3.settings.set("game.graphicsMode", "hd")`);
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
    await page.evaluate(`w3Workbench.game.reload()`);
    // An earlier step may have kept the banner's mesh (the cache is for the session): this calculation must read it again.
    await page.evaluate(`w3.commands.execute("w3.terrain.clearShadowCache")`);
    // game.reload() above emptied backendMisses: what is in it afterwards is this calculation's.
    const readsBefore = await page.evaluate(`w3Workbench.game.backendReads`);
    const cmd = await page.evaluate(`w3.commands.execute("w3.terrain.calculateShadows").then(() => null, (e) => String(e))`, { timeout: 180000 });
    if (cmd) { fail(`Calculate Shadows: ${cmd}`); return; }
    const misses = await page.evaluate(`w3Workbench.game.backendMisses.slice()`);
    const tifs = misses.filter((m) => /\.tif$/i.test(m));
    if (tifs.length) fail(`${tifs.length} .tif names asked for before their .dds: ${tifs.slice(0, 3).join(", ")}`);
    // The control: the banner's alpha texture was read (as .dds), or the check proves nothing.
    if ((await page.evaluate(`w3Workbench.game.backendReads`)) === readsBefore) fail("Calculate Shadows read nothing from the game (control)");
  } finally {
    await page.evaluate(`w3.settings.set("game.graphicsMode", ${lit(original)})`);
    await page.evaluate(`w3.editors.closeAll()`);
  }
}

/** The model viewer on a game model loads its textures: every texture with a path ends as a found one (green dot), not a missing one.
 *  Reforged (HD) names the textures as .tif, the game stores them as .dds, so a loader that doesn't map the names finds none. */
async function modelViewerTextures(page, found) {
  const fail = (what) => found.push(`model viewer textures: ${what}`);
  if (!game) { fail("needs W3PROJ_GAME"); return; }
  // What the user layer holds (undefined when unset), so the restore leaves an unset setting unset.
  const original = (await page.evaluate(`w3.settings.inspect("game.graphicsMode").user`)) ?? undefined;
  try {
    await page.evaluate(`w3.settings.set("game.graphicsMode", "hd")`);
    const model = `game:${["Units", "Human", "Footman", "Footman.mdx"].join(String.fromCharCode(92))}`;
    await page.evaluate(`w3.editors.open(${lit(model)}, "w3.modelViewer")`);
    const dots = (c) => page.evaluate(`document.querySelectorAll(".model-list .model-dot${c}").length`);
    await until("the model viewer's texture list", async () => (await dots("")) > 0 && (await dots(".pending")) === 0, 30000)
      .catch(() => fail("the textures didn't finish loading"));
    const ok = await dots(".ok"), missing = await dots(".missing");
    if (ok === 0) fail("no texture of the model loaded");
    if (missing > 0) {
      const names = await page.evaluate(`[...document.querySelectorAll(".model-list .model-dot.missing")].map((d) => d.parentElement.title)`);
      fail(`${missing} textures not found: ${names.join(" | ")}`);
    }
  } finally {
    await page.evaluate(`w3.settings.set("game.graphicsMode", ${lit(original)})`);
    await page.evaluate(`w3.editors.closeAll()`);
  }
}

/** Every game read the page makes from now on is logged as [path, 1 = found | 0 = not found] in window.__texLog (the
 *  wrapper sits over the game's read cache: a file read by an earlier step is logged too). */
async function watchGameReads(page) {
  await page.evaluate(`(() => {
    const g = w3Workbench.game;
    delete g.read;
    const orig = g.read;
    window.__texLog = [];
    g.read = function (p, ...a) {
      const r = orig.call(this, p, ...a);
      r.then(() => window.__texLog.push([p, 1]), () => window.__texLog.push([p, 0]));
      return r;
    };
  })()`);
}
const unwatchGameReads = (page) => page.evaluate(`delete w3Workbench.game.read`);
const foundReads = (page, re) => page.evaluate(`window.__texLog.filter(([p, ok]) => ok && ${re}.test(p)).map(([p]) => p)`);

/** A model's textures in the terrain view (HD names them .tif, the game has .dds): the footman placed in the map has its
 *  Footman .dds textures read and found. */
async function terrainModelTexture(page, found) {
  const fail = (what) => found.push(`terrain model texture: ${what}`);
  if (!game) { fail("needs W3PROJ_GAME"); return; }
  // What the user layer holds (undefined when unset), so the restore leaves an unset setting unset.
  const original = (await page.evaluate(`w3.settings.inspect("game.graphicsMode").user`)) ?? undefined;
  const dir = join(work, "terrain-model-texture");
  rmSync(dir, { recursive: true, force: true });
  cpSync(FIXTURE, dir, { recursive: true });
  try {
    await page.evaluate(`w3.settings.set("game.graphicsMode", "hd")`);
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(dir)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`));
    await page.evaluate(`w3Workbench.game.reload()`);
    await watchGameReads(page);
    await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt" && !!document.querySelector(".model-stage canvas")`), 30000);
    await settled(page);
    await until("a footman texture", async () => (await foundReads(page, "/footman.*\\.dds$/i")).length > 0, 30000)
      .catch(() => fail("no Footman texture was loaded as .dds"));
    const tifs = await page.evaluate(`window.__texLog.filter(([p, ok]) => ok && /\\.tif$/i.test(p)).length`);
    if (tifs) fail(`${tifs} .tif names were found in the game (it stores none)`);
  } finally {
    await unwatchGameReads(page);
    await page.evaluate(`w3.settings.set("game.graphicsMode", ${lit(original)})`);
    await page.evaluate(`w3.editors.closeAll()`);
  }
}

/** The model viewer reads a model's textures in the open map's tileset (some are the tileset's own, `_Tilesets/<letter>.w3mod`):
 *  the Waterfall's WaterFallBig texture in a project of tileset A is read with "A" and is not the file read for no tileset. The control:
 *  the same project with tileset L (which has no own copy) reads it with "L". */
async function modelViewerTileset(page, found) {
  const fail = (what) => found.push(`model viewer tileset: ${what}`);
  if (!game) { fail("needs W3PROJ_GAME"); return; }
  const original = (await page.evaluate(`w3.settings.inspect("game.graphicsMode").user`)) ?? undefined;
  const model = "map/war3mapImported/waterfall.mdx", water = "ReplaceableTextures/Water/War3_WaterFallBig_Diff_0000.dds";
  const run = async (letter) => {
    const dir = join(work, `model-viewer-tileset-${letter}`);
    rmSync(dir, { recursive: true, force: true });
    cpSync(FIXTURE, dir, { recursive: true });
    const w3e = join(dir, "map", "war3map.w3e.txt");
    writeFileSync(w3e, readMapFile(w3e, "utf8").replace(/^tileset \w/m, `tileset ${letter}`));
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(dir)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`));
    await page.evaluate(`w3Workbench.game.reload()`);
    await page.evaluate(`(async () => { const b = await w3Workbench.game.read("Doodads/Terrain/CliffDoodad/Waterfall/Waterfall.mdx"); await w3.workspace.writeBytes(${lit(model)}, b); await w3.workspace.refresh(); })()`);
    await page.evaluate(`(() => {
      const g = w3Workbench.game;
      delete g.read;
      const orig = g.read;
      window.__tsLog = [];
      g.read = function (p, ts, ...a) {
        const r = orig.call(this, p, ts, ...a);
        r.then(() => window.__tsLog.push([p, ts ?? null, 1]), () => window.__tsLog.push([p, ts ?? null, 0]));
        return r;
      };
    })()`);
    await page.evaluate(`w3.editors.open(${lit(model)}, "w3.modelViewer")`);
    const dots = (c) => page.evaluate(`document.querySelectorAll(".model-list .model-dot${c}").length`);
    await until("the model viewer's texture list", async () => (await dots("")) > 0 && (await dots(".pending")) === 0, 30000)
      .catch(() => fail(`tileset ${letter}: the textures didn't finish loading`));
    const all = await page.evaluate(`window.__tsLog.filter(([p]) => /waterfallbig_diff_0000/i.test(p))`);
    if (process.env.W3_DEBUG_TS) console.log(letter, JSON.stringify(all), await page.evaluate(`document.querySelector(".model-list")?.innerText`));
    return page.evaluate(`window.__tsLog.filter(([p, , ok]) => ok && /waterfallbig_diff_0000/i.test(p)).map(([p, ts]) => ts)`);
  };
  try {
    await page.evaluate(`w3.settings.set("game.graphicsMode", "hd")`);
    const a = await run("A");
    if (!a.length || a.some((t) => t !== "A")) fail(`tileset A: the WaterFallBig texture was read with ${JSON.stringify(a)}, not "A"`);
    // The tileset's file is another file than the one read for no tileset (or none is stored for no tileset).
    const differs = await page.evaluate(`(async () => {
      const g = w3Workbench.game, path = ${lit(water)};
      const own = await g.read(path, "A"), plain = await g.read(path).catch(() => null);
      return !plain || own.length !== plain.length || own.some((v, i) => v !== plain[i]);
    })()`);
    if (!differs) fail("the WaterFallBig texture of tileset A is the same file as the one read for no tileset: the step proves nothing");
    const l = await run("L");
    if (!l.length || l.some((t) => t !== "L")) fail(`control, tileset L: the WaterFallBig texture was read with ${JSON.stringify(l)}, not "L"`);
  } finally {
    await page.evaluate(`delete w3Workbench.game.read`);
    await page.evaluate(`w3.settings.set("game.graphicsMode", ${lit(original)})`);
    await page.evaluate(`w3.editors.closeAll()`);
  }
}

/** Convert to a Classic model refuses a model that fails the Classic check (classiccheck.ts, run page-side in the built
 *  app): the game's model is served without its geosets, nothing is written. The control: served as it is, the same
 *  conversion goes through. */
async function classicRefusal(page, found) {
  const fail = (what) => found.push(`classic refusal: ${what}`);
  if (!game) { fail("needs W3PROJ_GAME"); return; }
  const dir = join(work, "classic-refusal");
  rmSync(dir, { recursive: true, force: true });
  cpSync(FIXTURE, dir, { recursive: true });
  const json = (p) => JSON.parse(readMapFile(p, "utf8"));
  const put = (p, o) => writeFileSync(p, JSON.stringify(o, null, 2));
  const doo = json(join(dir, "map", "war3map.doo.json"));
  doo.doodads.push({ ...doo.doodads[0], id: "LCcb", skinId: "LCcb", variation: 0, position: [256, 256, 0] });
  put(join(dir, "map", "war3map.doo.json"), doo);
  const w3i = json(join(dir, "map", "war3map.w3i.json"));
  w3i.supportedModes = 1;
  put(join(dir, "map", "war3map.w3i.json"), w3i);
  const fix = () => page.evaluate(`(async () => {
    const svc = await w3.services.get("w3.problems");
    await svc.run();
    const p = svc.problems().find((q) => q.message.includes("(LCcb)") && (q.fixes ?? []).some((f) => f.label.startsWith("Convert")));
    if (!p) return "no problem (LCcb) with a Convert fix";
    await p.fixes.find((f) => f.label.startsWith("Convert")).run();
    return null;
  })().catch((e) => String(e && e.message || e))`);
  const mdxFiles = () => page.evaluate(`w3.workspace.files().map((f) => f.path).filter((p) => /\\.mdx$/i.test(p))`);
  try {
    await page.evaluate(`(async () => { const h = w3Workbench.host; await Promise.all(h.extensions.filter((e) => !e.disabled).map((e) => h.activate(e))); })()`);
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(dir)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`));
    // Models come without their GEOS chunk (MDX: "MDLX", then chunks of a 4-letter tag, a u32 size, the data).
    await page.evaluate(`(() => {
      const g = w3Workbench.game;
      delete g.read;
      const orig = g.read;
      window.__stripped = 0;
      g.read = async function (p, ...a) {
        const bytes = await orig.call(this, p, ...a);
        if (!/\\.mdx$/i.test(p)) return bytes;
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), out = [bytes.subarray(0, 4)];
        for (let at = 4; at + 8 <= bytes.length; ) {
          const size = dv.getUint32(at + 4, true), end = at + 8 + size;
          if (String.fromCharCode(...bytes.subarray(at, at + 4)) === "GEOS") window.__stripped++;
          else out.push(bytes.subarray(at, end));
          at = end;
        }
        return Uint8Array.from(out.flatMap((c) => [...c]));
      };
    })()`);
    const refused = await fix();
    if (!refused) fail("a model without a geoset was converted");
    else if (!/unusable for Classic graphics|nothing to draw/.test(refused)) fail(`refused for another reason: ${refused}`);
    if (!(await page.evaluate(`window.__stripped`))) fail("no model was served stripped (control)");
    const written = (await mdxFiles()).filter((p) => /Classic/i.test(p));
    if (written.length) fail(`a refused conversion left ${written.join(", ")}`);
    // The control: the same conversion with the model as the game has it.
    await page.evaluate(`delete w3Workbench.game.read`);
    const err = await fix();
    if (err) fail(`the conversion with the game's own model failed: ${err}`);
    else if (!(await mdxFiles()).some((p) => /Classic/i.test(p))) fail("the control conversion wrote no model");
  } finally {
    await page.evaluate(`delete w3Workbench.game.read`);
    await page.evaluate(`w3.editors.closeAll()`);
  }
}

export { classicRefusal, contextLoss, drawCalls, glContextRestore, graphicsModes, modelViewerTextures,
  modelViewerTileset, shadowTextureOrder, terrainModelTexture, textureSizes };
