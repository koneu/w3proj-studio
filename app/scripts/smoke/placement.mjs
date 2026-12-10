// The app smoke test's checks of placed objects: units, doodads, start locations, flying heights, shading and placement rules.
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { cli, cpSync, dirname, existsSync, FIXTURE, game, gamePath, Hands, hash, heightKit, join, lit, mainCheckout,
  mapPicture, mcpTool, meanColour, mkdirSync, pixelsApart, readFileSync, readMapFile, repo, resolve, restoreWindow,
  retype, rmSync, run, settled, settledMapPicture, sleep, soon, spawnSync, typeInto, until, work, writeFileSync } from "../app-smoke.mjs";

/** place_objects on a new map: a dry run refuses the overlaps among its own objects that the real run refuses,
 *  and the placing itself takes the Melee flag off (not the map script's regeneration a moment after a save,
 *  which is off here, as it is with script.generateOnSave unset or a project closed right after). A placed tavern sets
 *  flag 0x4000, and the units file gets subversion 11 in the same edit, as the terrain view's save writes it. */
async function placeObjects(page, found) {
  try {
  const fail = (what) => found.push(`place objects: ${what}`);
  const tool = mcpTool(page);
  const folder = join(work, "placing");
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await tool("new_map", { name: "Placing", width: 64, height: 64, folder });
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
  const root = await page.evaluate(`w3.workspace.project()?.root`);
  const flags = () => JSON.parse(readFileSync(join(root, "map", "war3map.w3i.json"), "utf8")).flags;
  await page.evaluate(`w3.settings.set("script.generateOnSave", false)`);
  try {
    const two = { objects: [{ id: "hbar", x: 1024, y: 1024, player: 1 }, { id: "hbar", x: 1024, y: 1024, player: 1 }] };
    const dry = JSON.parse(await tool("place_objects", { ...two, dryRun: true }));
    if (dry.wouldPlace !== 1 || dry.skipped !== 1) fail(`a dry run of two barracks on one spot: ${lit(dry)}`);
    // The dry run's own marks stay out of the editor's map of what's taken.
    const again = JSON.parse(await tool("place_objects", { objects: [two.objects[0]], dryRun: true }));
    if (again.wouldPlace !== 1) fail(`a dry run left its objects in the way: ${lit(again)}`);
    if (!(flags() & 4)) fail("a new map isn't a melee map (control)");
    const real = JSON.parse(await tool("place_objects", two));
    if (real.placed !== 1 || JSON.stringify(real.skippedByReason) !== JSON.stringify(dry.skippedByReason)) fail(`the real run refused other things than its dry run: ${lit(real)} vs ${lit(dry)}`);
    if (flags() & 4) fail("a map with a player's unit placed is still a melee map");
    // One undo step takes the unit and the flag back.
    await tool("undo_last_edit");
    if (!(flags() & 4)) fail("undoing the placing didn't make it a melee map again");
    // A tavern (version 1) sets flag 0x4000 in the placing's edit, and the units file takes the layout the terrain
    // view's save gives it under that flag (tftflag.ts savedUnitsLayout): subversion 11, also after a save. Without
    // the flag (the barracks above) it stayed 9.
    const units = () => JSON.parse(readMapFile(join(root, "map", "war3mapUnits.doo.json"), "utf8"));
    if (units().subversion !== 9 || flags() & 0x4000) fail(`a new map's units aren't subversion 9 without flag 0x4000 (control): ${units().subversion}, flags ${flags()}`);
    await tool("place_objects", { objects: [{ id: "ntav", x: -1024, y: -1024, player: 28 }], ignoreRoom: true });
    if (!(flags() & 0x4000)) fail(`placing a tavern didn't set flag 0x4000 (control): flags ${flags()}`);
    if (units().subversion !== 11) fail(`place_objects under flag 0x4000 wrote the units as subversion ${units().subversion}, not 11 as the terrain view's save`);
    if (units().units.some((u) => u.itemTable !== -1 || u.strength !== 0)) fail(`the units under subversion 11 lack the item table -1 and hero attributes 0: ${lit(units().units[0])}`);
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    if (units().subversion !== 11) fail(`saving the map after the placing wrote the units as subversion ${units().subversion}`);
    await tool("undo_last_edit");
    if (units().subversion !== 9 || flags() & 0x4000) fail(`one undo didn't take the tavern, the flag and the layout back: subversion ${units().subversion}, flags ${flags()}`);
  } finally {
    await page.evaluate(`w3.settings.set("script.generateOnSave", undefined)`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The Melee flag follows edits that aren't place_objects, with script.generateOnSave off (lib/terrain/meleesave):
 *  a neutral unit given to Player 1 by hand in the terrain view's selection, then saved, takes it off in the save
 *  itself (its message says so); on a second map a tool moving the start location into a lake takes it off in the
 *  same edit (the file says so before the map script's run after the save could). Both maps pack and verify. */
async function meleeByHand(page, found) {
  try {
  const fail = (what) => found.push(`melee by hand: ${what}`);
  await page.evaluate(`w3.settings.set("script.generateOnSave", false)`);
  try {
    const k = await heightKit(page, "MeleeHand");
    const flags = () => k.read("war3map.w3i.json").flags;
    await k.tool("place_objects", { objects: [{ id: "hfoo", x: 512, y: 512, player: 25 }], ignoreRoom: true });
    await k.save();
    if (!(flags() & 4)) { fail(`a new map with a neutral footman isn't a melee map (control): flags ${flags()}`); return; }
    await k.tab("Select");
    await k.look(512, 512, { id: "hfoo", x: 512, y: 512 });
    await k.clearToasts();
    const owner = `[...document.querySelectorAll(".terrain-selection .terrain-sel-row")].find((r) => r.textContent.startsWith("Owner"))?.querySelector("select")`;
    if (!(await page.evaluate(`!!${owner}`))) { fail("the selection has no Owner box"); return; }
    await page.evaluate(`(() => { const s = ${owner}; s.value = "0"; s.dispatchEvent(new Event("change")); })()`);
    await k.save();
    const footman = k.units().find((u) => u.id === "hfoo");
    if ((footman?.player & 0xffff) !== 0) fail(`the footman belongs to ${footman?.player} after the owner change (control)`);
    if (flags() & 4) fail("a map whose unit was given to Player 1 by hand and saved is still a melee map");
    if (!/no longer a melee map/.test(await k.toasts())) fail(`the save didn't say the map is no longer a melee map: ${await k.toasts()}`);
    await k.verify(fail);

    const w = await heightKit(page, "MeleeWater");
    const wFlags = () => w.read("war3map.w3i.json").flags;
    await w.tool("set_water", { mode: "lake", left: -2560, bottom: -2560, right: -1536, top: -1536 });
    if (!(wFlags() & 4)) { fail(`a new map with a lake away from its start isn't a melee map (control): flags ${wFlags()}`); return; }
    const i = w.units().findIndex((u) => u.id === "sloc");
    await w.tool("move_object", { kind: "units", index: i, id: "sloc", x: -2048, y: -2048 });
    // Read at once: the map script's run after the save comes a moment later.
    if (wFlags() & 4) fail("a start location moved into a lake by a tool left a melee map");
    await w.save();
    await w.verify(fail);
  } finally {
    await page.evaluate(`w3.settings.set("script.generateOnSave", undefined)`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** Object data saved while the terrain editor opens (a tool writing then) reaches it: the first load of the placed
 *  objects is held after it read the units file, a new unit type is made meanwhile, and the editor knows it afterwards. */
async function objectsWhileOpening(page, found) {
  try {
  const fail = (what) => found.push(`objects while opening: ${what}`);
  const tool = mcpTool(page);
  const folder = join(work, "opening");
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await tool("new_map", { name: "Opening", width: 64, height: 64, folder });
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
  await page.evaluate(`w3.editors.closeAll()`);
  // The new map's script work (made, or adopted when the project opened) reads the units file too: still running, its
  // read would be the one held, and create_object, which first waits for the script due from earlier saves, would wait
  // for it forever. At rest, the next reader of the units file is the terrain editor opening.
  await settled(page);
  // The next read of the units file returns what it read only once released.
  await page.evaluate(`(() => {
    const space = w3Workbench.workspace, read = (space.__read ??= space.readText);
    const g = window.__heldRead = { reads: 0 };
    g.hold = new Promise((r) => { g.release = r; });
    space.readText = async function (p) {
      const text = await read.call(this, p);
      if (g.reads === 0 && String(p).split(String.fromCharCode(92)).join("/") === "map/war3mapUnits.doo.json") { g.reads++; await g.hold; }
      return text;
    };
  })()`);
  try {
    await page.evaluate(`void w3.commands.execute("w3.terrain.open")`);
    await until("the editor's first load", () => page.evaluate(`window.__heldRead.reads === 1`), 20000);
    // The held read is the editor's only if the script isn't the one waiting on it (create_object would wait forever).
    const script = await page.evaluate(`Promise.race([w3.commands.execute("w3.script.settle").then(() => true), new Promise((r) => setTimeout(() => r(false), 20000))])`);
    if (!script) { fail("the map script still waits after 20 s: the read held is its own, not the terrain editor's"); return; }
    const made = JSON.parse(await tool("create_object", { kind: "units", base: "hfoo" })).id;
    await page.evaluate(`window.__heldRead.release()`);
    const r = await tool("place_objects", { objects: [{ id: made, x: 0, y: 0, player: 1 }], ignoreRoom: true }).then(JSON.parse, (e) => ({ error: e.message }));
    if (r.placed !== 1) fail(`a unit type made while the terrain editor opened is unknown to it: ${lit(r)}`);
  } finally {
    await page.evaluate(`(() => { window.__heldRead?.release(); const s = w3Workbench.workspace; if (s.__read) s.readText = s.__read; })()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** Floating doodads (Doodads.slk floats 1; lily pads, LPfp) stand on the water where there is water, not on its bed,
 *  however they get there (objheights.ts doodadGround): placed by an AI tool, placed from the palette by a click,
 *  pasted, and put back by Reset Fixed Object Heights. A tree placed beside them stays on the bed (control). The lake
 *  (set_water) is cut into flat ground 0: its surface is 8 under that, its middle about 100 deeper. */
async function floatingDoodads(page, found) {
  const fail = (what) => found.push(`floating doodads: ${what}`);
  try {
    const k = await heightKit(page, "Floating");
    const SURFACE = -8;
    const onWater = (d) => Math.abs(d.position[2] - SURFACE) < 0.5;
    const show = (list) => JSON.stringify(list.map((d) => [d.id, d.position, d.flags]));
    await k.tool("set_water", { mode: "lake", left: -768, bottom: -768, right: 768, top: 768 });
    await k.tool("place_objects", { objects: [{ id: "LPfp", x: 0, y: 0 }, { id: "LTlt", x: -256, y: -256 }], ignoreRoom: true });
    await k.save();
    const pad = k.doodads().find((d) => d.id === "LPfp"), tree = k.doodads().find((d) => d.id === "LTlt");
    if (!pad || !tree) return fail(`the placed doodads: ${show(k.doodads())}`);
    if (!(tree.position[2] < SURFACE - 50)) return fail(`the tree in the lake isn't on its bed (control): ${show([tree])}`);
    if (!onWater(pad)) fail(`a lily pad placed by place_objects: ${show([pad])}, the water is at ${SURFACE}`);
    const home = pad.position;
    const known = new Set(k.doodads().map((d) => JSON.stringify(d.position)));
    const fresh = () => { const got = k.doodads().filter((d) => !known.has(JSON.stringify(d.position))); for (const d of got) known.add(JSON.stringify(d.position)); return got; };

    // Placed from the palette by a click (Select In Tool Palette takes the selected lily pad's type).
    await k.tab("Select");
    await k.look(home[0], home[1], { id: "LPfp", x: home[0], y: home[1] });
    await k.run("w3.terrain.selectInPalette");
    if (!(await soon(() => page.evaluate(`/Placing/.test(document.querySelector(".terrain-place-hint")?.textContent ?? "")`), 5000))) return fail(`the Objects tab says "${await page.evaluate(`document.querySelector(".terrain-place-hint")?.textContent`)}" after Select In Tool Palette`);
    await k.look(256, -256);
    await k.hands.click(".model-stage canvas");
    await k.save();
    const placed = fresh();
    if (placed.length !== 1 || placed[0].id !== "LPfp" || !onWater(placed[0])) fail(`a lily pad placed by a click: ${show(placed)}, the water is at ${SURFACE}`);

    // Copied and pasted (Preserve Copied Object Height off, the default: the copy takes the ground where it lands).
    await k.tab("Select");
    await k.look(home[0], home[1], { id: "LPfp", x: home[0], y: home[1] });
    await k.focusMap();
    await k.hands.key("c", "KeyC", 67, 2);
    await k.look(-256, 256);
    await k.focusMap();
    await k.hands.key("v", "KeyV", 86, 2);
    await k.clickMiddle();
    await k.hands.key("Escape", "Escape", 27);
    await k.save();
    const pasted = fresh();
    if (pasted.length !== 1 || !onWater(pasted[0])) fail(`a lily pad pasted: ${show(pasted)}, the water is at ${SURFACE}`);

    // Given a height of its own (four PageUp: 64 up, flag 4), then Reset Fixed Object Heights on it.
    const before = k.doodads().find((d) => d.id === "LPfp" && d.position[0] === home[0] && d.position[1] === home[1]);
    await k.look(home[0], home[1], { id: "LPfp", x: home[0], y: home[1] });
    await k.focusMap();
    for (let i = 0; i < 4; i++) await k.hands.key("PageUp", "PageUp", 33, 2);
    await k.save();
    const raised = k.doodads().find((d) => d.id === "LPfp" && d.position[0] === home[0] && d.position[1] === home[1]);
    if (!before || !raised || Math.abs(raised.position[2] - (before.position[2] + 64)) > 0.5 || !(raised.flags & k.FIXED)) return fail(`the raised lily pad (control): ${show(raised ? [raised] : k.doodads())}`);
    const why = await k.run("w3.terrain.resetFixedObjectHeights");
    if (why) return fail(`Reset Fixed Object Heights: ${why}`);
    await k.save();
    const reset = k.doodads().find((d) => d.id === "LPfp" && d.position[0] === home[0] && d.position[1] === home[1]);
    if (!reset || !onWater(reset) || (reset.flags & k.FIXED)) fail(`a lily pad after Reset Fixed Object Heights: ${show(reset ? [reset] : [])}, the water is at ${SURFACE}`);
    await k.reset();
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The ground's foliage (View > Foliage, branch feat/foliage; foliage.ts): a new 32x32 map of Lordaeron grass (Lgrs) in
 *  HD gets the game's grass models from Environment\Foliage\Foliage.txt, as many as its densities give at the level of
 *  terrain.foliage.density (Low by default), drawn as instances from one buffer per model; High twice as many; Ctrl+F's
 *  command hides them and draws none; a painted rock tile (Lrok, no foliage) takes its clumps away; Classic loads none. */
async function foliage(page, found) {
  const fail = (what) => found.push(`foliage: ${what}`);
  if (!game) return fail("needs W3PROJ_GAME");
  const userMode = await page.evaluate(`w3.settings.inspect("game.graphicsMode").user ?? null`);
  const userLevel = await page.evaluate(`w3.settings.inspect("terrain.foliage.density").user ?? null`);
  try {
    await page.evaluate(`w3.settings.set("game.graphicsMode", "hd")`);
    await page.evaluate(`w3.settings.set("terrain.foliage.density", undefined, "user")`);
    const tool = mcpTool(page);
    const folder = join(work, "foliage");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
    await tool("new_map", { name: "Foliage", width: 32, height: 32, folder, baseTile: "Lgrs" });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    const state = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state()?.foliageDrawn ?? null)()`);
    const run = (id) => page.evaluate(`w3.commands.execute(${lit(id)}).then(() => null, (e) => String(e))`);
    const planted = async (what, ok) => {
      let last = null;
      await until(what, async () => { await settled(page); last = await state(); return !!last && ok(last); }, 60000)
        .catch(() => fail(`${what}: ${lit(last)}`));
      return last;
    };
    // Lgrs: 7, 7, 7, 0.5 and 0.8, 0.16 clumps per tile per unit at High (FOLIAGE_PER_TILE), 1024 tiles.
    const high = 22.3 * 0.16 * 32 * 32;
    const low = await planted("Low's foliage", (s) => s.level === "low" && s.clumps > 0);
    if (!low) return;
    if (low.models !== 5) fail(`Lgrs's five models were drawn as ${low.models} batches`);
    if (Math.abs(low.clumps - high / 2) > high * 0.08) fail(`Low planted ${low.clumps} clumps, about ${Math.round(high / 2)} wanted`);
    if (!low.shown || low.drawn.instances <= 0 || low.drawn.batches !== low.models) fail(`the view drew ${lit(low.drawn)} of Low's foliage`);
    // The World Editor sways the grass at High only (foliage.ts foliageWind): Low and Medium stand still.
    if (low.swaying !== 0) fail(`${low.swaying} of Low's models sway (the editor's Low stands still)`);
    // Medium: 0.75 of High's clumps, in between (FOLIAGE_LEVELS), also in what is drawn.
    await page.evaluate(`w3.settings.set("terrain.foliage.density", "medium", "user")`);
    const mid = await planted("Medium's foliage", (s) => s.level === "medium");
    if (mid && (mid.clumps <= low.clumps || Math.abs(mid.clumps / (high * 0.75) - 1) > 0.08 || mid.drawn.instances <= low.drawn.instances)) fail(`Medium planted ${mid.clumps} clumps (${mid.drawn.instances} drawn), Low ${low.clumps} (${low.drawn.instances}): not in between, about ${Math.round(high * 0.75)} wanted`);
    await page.evaluate(`w3.settings.set("terrain.foliage.density", "high", "user")`);
    const more = await planted("High's foliage", (s) => s.level === "high");
    if (mid && more && more.drawn.instances <= mid.drawn.instances) fail(`High draws ${more.drawn.instances} instances, Medium ${mid.drawn.instances}`);
    if (more && Math.abs(more.clumps / low.clumps - 2) > 0.2) fail(`High planted ${more.clumps} clumps, Low ${low.clumps}: not twice as many`);
    if (mid && mid.swaying !== 0) fail(`${mid.swaying} of Medium's models sway (the editor's Medium stands still)`);
    if (more && more.swaying !== more.models) fail(`${more?.swaying} of High's ${more?.models} models sway, all of Lgrs's have a WindStrength`);
    console.log(`  foliage: Low ${low.clumps} clumps (${low.drawn.instances} in view), High ${more?.clumps} (${more?.drawn.instances} in view); ${Math.round(high)} wanted at High`);
    // View > Foliage off: none drawn (the control: some were drawn above).
    const err = await run("w3.terrain.toggleFoliage");
    if (err) fail(`w3.terrain.toggleFoliage: ${err}`);
    await planted("the foliage hidden", (s) => !s.shown && s.drawn.instances === 0);
    await run("w3.terrain.toggleFoliage");
    await planted("the foliage shown again", (s) => s.shown && s.drawn.instances > 0);
    // Ctrl+F (View > Foliage's key) hides and shows them too, from the map view.
    await page.evaluate(`document.querySelector(".model-stage canvas").focus()`);
    await new Hands(page).chord("Ctrl+F");
    await planted("the foliage hidden by Ctrl+F", (s) => !s.shown && s.drawn.instances === 0);
    await new Hands(page).chord("Ctrl+F");
    await planted("the foliage shown again by Ctrl+F", (s) => s.shown && s.drawn.instances > 0);
    // Rock (Lrok has no foliage) over the west half: about half the clumps go once the ground is planned again, and
    // the edit's undo brings them back where they were.
    const all = more?.clumps ?? 0;
    await tool("paint_terrain", { tile: "Lrok", shape: "box", left: -2048, bottom: -2048, right: 0, top: 2048, edge: 0 });
    const rock = await planted("the foliage after the rock", (s) => s.clumps < all * 0.75);
    if (rock && Math.abs(rock.clumps / all - 0.5) > 0.1) fail(`rock over half the map left ${rock.clumps} of ${all} clumps`);
    await tool("undo_last_edit", {});
    const back = await planted("the foliage after the undo", (s) => s.clumps >= all * 0.95);
    if (back && back.clumps !== all) fail(`the undo brought back ${back.clumps} clumps, ${all} before the rock`);
    // A Raise stroke (no cliff changes) over the middle: the clumps there stand on the raised ground after it.
    const heights = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath()).viewCommands.state().foliageDrawn.heights())()`);
    const flat = await heights();
    if (flat.off > 0.1) fail(`before the Raise stroke a clump stands ${flat.off} off its ground`);
    await page.evaluate(`[...document.querySelectorAll(".terrain-tab")].find((b) => b.textContent === "Terrain")?.click()`);
    await settled(page);
    await page.evaluate(`(async () => {
      [...document.querySelectorAll(".terrain-group-tools button, .terrain-tool-row button, button")].find((b) => b.textContent.trim() === "Raise" && b.offsetParent).click();
      const c = document.querySelector(".model-stage canvas"), r = c.getBoundingClientRect();
      const send = (type, k) => c.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === "mouseup" ? 0 : 1, clientX: r.left + r.width * (0.4 + 0.2 * k), clientY: r.top + r.height / 2 }));
      send("mousemove", 0); send("mousedown", 0);
      for (let i = 0; i <= 40; i++) { send("mousemove", (i % 20) / 20); await new Promise((done) => setTimeout(done, 25)); }
      send("mouseup", 1);
    })()`);
    let raised = null;
    await until("the foliage on the raised ground", async () => { await settled(page); raised = await heights(); return raised.top > flat.top + 5 && raised.off <= 0.1; }, 20000)
      .catch(() => fail(`after a Raise stroke the highest clump is at ${raised?.top} (${flat.top} before), one stands ${raised?.off} off its ground`));
    // Its undo puts them back down (and leaves nothing unsaved: the switch to Classic below opens the view again).
    await run("workbench.undo");
    await until("the foliage after the stroke's undo", async () => { await settled(page); raised = await heights(); return Math.abs(raised.top - flat.top) < 0.1 && raised.off <= 0.1; }, 20000)
      .catch(() => fail(`after the Raise stroke's undo the highest clump is at ${raised?.top} (${flat.top} before it), one stands ${raised?.off} off its ground`));
    await page.evaluate(`w3.settings.set("game.graphicsMode", "sd")`);
    await until("the terrain view opened again in Classic", async () => { await settled(page); const s = await state(); return !!s && s.models === 0 && s.level === null; }, 60000)
      .catch(async () => fail(`Classic still has foliage: ${lit(await state())}`));
  } finally {
    await page.evaluate(`w3.settings.set("game.graphicsMode", ${userMode === null ? "undefined" : lit(userMode)})`).catch(() => {});
    await page.evaluate(`w3.settings.set("terrain.foliage.density", ${userLevel === null ? "undefined" : lit(userLevel)}, "user")`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** A Reforged model's PopcornFX effects (its CORN emitters' baked .pkb files; lib/model/popcorn, branch feat/popcorn-fable):
 *  the model viewer runs and draws the fire of HD's Lordaeron torch and names its emitter; a torch placed on a new HD map
 *  burns in the terrain view; in Classic nothing of it is run or drawn (the control). */
async function popcornFx(page, found) {
  const fail = (what) => found.push(`PopcornFX: ${what}`);
  if (!game) return fail("needs W3PROJ_GAME");
  const userMode = await page.evaluate(`w3.settings.inspect("game.graphicsMode").user ?? null`);
  try {
    await page.evaluate(`w3.settings.set("game.graphicsMode", "hd")`);
    const model = "game:War3.w3mod:_HD.w3mod:Doodads/LordaeronSummer/Props/TorchHuman/TorchHuman0.mdx";
    await page.evaluate(`w3.editors.open(${lit(model)}, "w3.modelViewer")`);
    const alive = () => page.evaluate(`Number(document.querySelector(".model-canvas")?.dataset.particles ?? 0)`);
    // Fire, embers, smoke and glow with their four emitter particles: a dozen and more within seconds.
    await until("the torch's fire in the model viewer", async () => (await alive()) >= 12, 30000)
      .catch(async () => fail(`the model viewer has ${await alive()} particles of HD's torch`));
    const facts = await page.evaluate(`document.querySelector(".model-facts")?.textContent ?? ""`);
    if (!/1 PopcornFX emitter(?! \(not drawn\))/.test(facts)) fail(`the torch's facts don't name its emitter as drawn: ${facts}`);
    await page.evaluate(`w3.editors.closeAll()`);

    const tool = mcpTool(page);
    const folder = join(work, "popcorn");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
    await tool("new_map", { name: "Popcorn", width: 32, height: 32, folder, baseTile: "Lgrs" });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    const state = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state()?.popcornDrawn ?? null)()`);
    let last = await state();
    if (!last || last.instances !== 0) fail(`an empty map draws PopcornFX effects: ${lit(last)}`);
    await tool("place_objects", { objects: [{ id: "LOth", x: 0, y: 0 }], ignoreRoom: true });
    await until("the torch burning in the terrain view", async () => { await settled(page); last = await state(); return !!last && last.instances === 1 && last.quads >= 8; }, 60000)
      .catch(() => fail(`a torch (LOth) on an HD map: ${lit(last)} drawn`));
    console.log(`  PopcornFX: the torch's effect draws ${last?.quads} quads in the terrain view`);
    await page.evaluate(`w3.settings.set("game.graphicsMode", "sd")`);
    await until("the terrain view in Classic", async () => { await settled(page); last = await state(); return !!last && last.instances === 0 && last.quads === 0; }, 60000)
      .catch(() => fail(`Classic still runs PopcornFX effects: ${lit(last)}`));
  } finally {
    await page.evaluate(`w3.settings.set("game.graphicsMode", ${userMode === null ? "undefined" : lit(userMode)})`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Unit Properties in the Selection panel (propspanel.ts), typed and chosen in the hidden window: a hero's hit points,
 *  level, a skill, its attributes and an item picked into its inventory; a gold mine's gold; a waygate's destination and
 *  colour; a destructable's life; drops for everything at once after Ctrl+A. Showing the panel changes nothing, values
 *  not edited keep their defaults (-1), a refused value leaves no change and no undo step, each edit is one undo step,
 *  and the packed map verifies. The unit file gets the layout with hero attributes and item tables (subversion 11, as
 *  the World Editor saves an 8/11 map), the map an item table and a region. */
/** A doodad's Roll, Pitch and light in the Selection panel (Doodad Properties): typed in degrees and the Lights tab's
 *  units, drawn tilted, saved as only those u32s of war3map.doo (the rest of the file as it was), one undo step each. A
 *  town hall (Sample Points 4) on a slope is drawn at the height the save writes for it. */
async function doodadTilt(page, found) {
  const fail = (what) => found.push(`doodad tilt: ${what}`);
  const k = await heightKit(page, "DoodadTilt");
  try {
    const TXT = "map/war3map.w3e.txt";
    await k.tool("place_objects", { objects: [{ id: "LOlp", x: 0, y: 0 }], ignoreRoom: true });
    // A slope under the town hall: its sample points stand at different heights.
    await k.tool("sculpt_terrain", { mode: "raise", amount: 128, left: 512, bottom: 384, right: 768, top: 896 });
    await k.tool("place_objects", { objects: [{ id: "htow", x: 640, y: 640, player: 1 }], ignoreRoom: true });
    await k.save();
    const lamp = () => k.doodads().find((d) => d.id === "LOlp");
    let first = lamp();
    if (!first || !Array.isArray(first.trailer) || first.trailer.length !== 3) return fail(`the lamp post has no v13 trailer: ${lit(first)}`);
    if (!Array.isArray(first.extras) || first.extras.length < 1) {
      // The art in use may give the model no light (the save gives it its model's, dooversion.ts): the campaign's lamp
      // post light, written into the file, and the terrain editor opened on it again.
      const doc = k.read("war3map.doo.json");
      doc.doodads.find((d) => d.id === "LOlp").extras = [[0, 0, 0xffff883b, 0, 0, 0, 973279855, 0, 925353388]];
      await page.evaluate(`w3.editors.closeAll()`);
      await page.evaluate(`w3.workspace.writeText("map/war3map.doo.json", ${lit(JSON.stringify(doc, null, 2))})`);
      await page.evaluate(`w3.commands.execute("w3.terrain.open")`);
      await until("the terrain editor again", async () => (await page.evaluate(`w3.editors.activePath()`)) === TXT, 20000);
      first = lamp();
    }
    await page.evaluate(`(async () => {
      const s = await w3.services.get("w3.terrain");
      window.__tiltGroup?.dispose();
      window.__tiltGroup = s.registerToolGroup({ id: "smoke-tilt", title: "smoke-tilt", order: 998, create: (ed) => { window.__tiltEd = ed; return { toolbar: document.createElement("div") }; } });
    })()`);
    const drawn = (group, id) => page.evaluate(`window.__tiltEd?.drawnUnits(${lit(group)}).find((u) => u.id === ${lit(id)}) ?? null`);
    // The town hall drawn where the save put it (unitGround), not at the point under it.
    await until("the town hall drawn", async () => !!(await drawn("units", "htow")), 30000).catch((e) => fail(e.message));
    const hall = await drawn("units", "htow"), savedHall = k.units().find((u) => u.id === "htow");
    if (!hall || !savedHall || Math.abs(hall.z - savedHall.position[2]) > 0.01) fail(`the town hall is drawn at ${hall?.z}, saved at ${savedHall?.position[2]}`);
    // Untilted: the lamp's model stands upright (its z axis straight up).
    const upright = await drawn("doodads", "LOlp");
    if (!upright || Math.abs(upright.world[2]) > 1e-6 || Math.abs(upright.world[6]) > 1e-6) fail(`the untilted lamp post is drawn leaning: ${lit(upright?.world)}`);

    await k.tab("Select");
    const at = (prop) => `.terrain-props [data-prop="${prop}"]`;
    const panel = () => until("the lamp post's Roll", () => page.evaluate(`!!document.querySelector(${lit(at("roll"))})`), 20000);
    const redrawn = async () => { await settled(page); await panel(); };
    // Where the placement put it (a 2×2 doodad snaps onto its grid).
    const [lx, ly] = first.position;
    await k.look(lx, ly, { id: "LOlp", x: lx, y: ly });
    await panel().catch(() => fail("the lamp post's properties have no Roll"));
    const docBefore = k.read("war3map.doo.json");
    await retype(k.hands, at("roll"), "15");
    await redrawn();
    await retype(k.hands, at("pitch"), "30");
    await redrawn();
    await retype(k.hands, at("light-0-quadratic"), "3");
    await redrawn();
    if (!(await page.evaluate(`w3.editors.isDirty(${lit(TXT)})`))) fail("Roll, Pitch and the light left the terrain unsaved-free");
    // Drawn tilted: the model's front (+x) dips by the pitch, its z axis leans.
    await until("the lamp post drawn tilted", async () => Math.abs((await drawn("doodads", "LOlp"))?.world[2] ?? 0) > 0.1, 20000)
      .catch(async () => fail(`the lamp post isn't drawn tilted: ${lit((await drawn("doodads", "LOlp"))?.world)}`));
    await k.save();
    const docAfter = k.read("war3map.doo.json");
    const f32 = (x) => { const v = new DataView(new ArrayBuffer(4)); v.setFloat32(0, x, true); return v.getUint32(0, true); };
    const i = docBefore.doodads.findIndex((d) => d.id === "LOlp");
    const want = structuredClone(docBefore);
    want.doodads[i].trailer = [docBefore.doodads[i].trailer[0], f32(15 * Math.PI / 180), f32(30 * Math.PI / 180)];
    want.doodads[i].extras[0][6] = 966609233;
    if (JSON.stringify(docAfter) !== JSON.stringify(want)) {
      fail(`the save changed more or less than Roll, Pitch and Quadratic: trailer ${lit(docAfter.doodads[i]?.trailer)}, light ${lit(docAfter.doodads[i]?.extras?.[0])}`);
    }
    // One undo step each: three Ctrl+Z in the editor put the file's values back.
    await k.focusMap();
    for (let n = 0; n < 3; n++) { await k.hands.chord("Ctrl+Z"); await settled(page); }
    await k.save();
    const undone = k.read("war3map.doo.json");
    if (JSON.stringify(undone) !== JSON.stringify(docBefore)) fail(`three undos left ${lit({ trailer: undone.doodads[i]?.trailer, light: undone.doodads[i]?.extras?.[0] })}`);
    const back = await drawn("doodads", "LOlp");
    if (!back || Math.abs(back.world[2]) > 1e-6) fail(`after the undos the lamp post is still drawn tilted: ${lit(back?.world)}`);
  } catch (e) {
    fail(e.message);
  } finally {
    await page.evaluate(`window.__tiltGroup?.dispose(); window.__tiltGroup = null; window.__tiltEd = null;`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** A doodad an AI tool placed bakes its shadow into war3map.shd, and undo_last_edit takes the shadow out again: the
 *  shadow map is as before the edit. Before, the undo's rebuild started from the doodads as before the edit, which is
 *  what the file holds after the undo, so it saw no change and the shadow stayed. */
async function doodadUndoShadows(page, found) {
  const fail = (what) => found.push(`doodad undo shadows: ${what}`);
  const k = await heightKit(page, "DoodadUndoShadow");
  try {
    await k.save();
    await settled(page);
    const shd = join(k.root, "map", "war3map.shd");
    const was = hash(shd), count = k.doodads().length;
    // Rib bones bake a shadow (shadow=1 in its skin).
    await k.tool("place_objects", { objects: [{ id: "LOrb", x: 0, y: 0 }] });
    if (k.doodads().length !== count + 1) return fail(`place_objects left ${k.doodads().length} doodads, ${count} before (control)`);
    if (!(await soon(async () => hash(shd) !== was, 60000))) return fail("the placed doodad's shadow didn't reach war3map.shd (control)");
    await settled(page);
    await k.tool("undo_last_edit");
    if (k.doodads().length !== count) return fail(`undo_last_edit left ${k.doodads().length} doodads, ${count} before the edit`);
    if (!(await soon(async () => hash(shd) === was, 60000))) fail("war3map.shd keeps the undone doodad's shadow");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Units are drawn by their type, as the World Editor draws them: a gryphon at its flying height (UnitData moveHeight
 *  240) over the ground, a footman on it, whatever height the placement file holds; ground raised under the gryphon
 *  takes it along at once. Drawing them so writes nothing: saving after only looking leaves the units file as it was.
 *  In HD a naga swimming in a lake goes into the water's depth picture of the models (it shows through), a gryphon
 *  over the lake doesn't. */
async function flyingHeights(page, found) {
  try {
  const fail = (what) => found.push(`flying heights: ${what}`);
  const k = await heightKit(page, "Flying");
  await k.tool("place_objects", { objects: [{ id: "hgry", x: 0, y: 0, player: 1 }, { id: "hfoo", x: 512, y: 0, player: 1 }], ignoreRoom: true });
  await k.save();
  // The footman stored far above the ground, as another tool might write it: drawn on the ground all the same.
  const units = k.read("war3mapUnits.doo.json");
  const foot = units.units.find((u) => u.id === "hfoo"), gry = units.units.find((u) => u.id === "hgry");
  if (!foot || !gry) return fail(`placed: ${units.units.map((u) => u.id).join(", ")}`);
  const ground = gry.position[2];
  foot.position[2] = ground + 600;
  await page.evaluate(`w3.workspace.writeText("map/war3mapUnits.doo.json", ${lit(JSON.stringify(units, null, 2))})`);
  await page.evaluate(`(async () => {
    const s = await w3.services.get("w3.terrain");
    window.__flyGroup?.dispose();
    window.__flyGroup = s.registerToolGroup({ id: "smoke-fly", title: "smoke-fly", order: 998, create: (ed) => { window.__flyEd = ed; return { toolbar: document.createElement("div") }; } });
  })()`);
  const drawn = (id) => page.evaluate(`window.__flyEd?.drawnUnits().find((u) => u.id === ${lit(id)}) ?? null`);
  try {
    const reloaded = `(async () => (await w3.services.get("w3.terrain")).placedObjects()?.units?.some((u) => u.id === "hfoo" && u.position[2] === ${ground + 600}) ?? false)()`;
    await until("the gryphon and the footman drawn", async () => (await page.evaluate(reloaded)) && (await drawn("hgry")) && (await drawn("hfoo")), 20000)
      .catch(async (e) => { throw new Error(`${e.message}: ${lit([await drawn("hgry"), await drawn("hfoo")])}`); });
    // Drawn after the reload: the view at rest.
    await settled(page);
    const f = await drawn("hfoo"), g = await drawn("hgry");
    if (Math.abs(f.z - ground) > 1) fail(`the footman stored at ${ground + 600} is drawn at ${f.z}, not on the ground ${ground}`);
    if (Math.abs(g.z - (ground + 240)) > 1) fail(`the gryphon (stored at ${gry.position[2]}) is drawn at ${g.z}, not at its flying height 240 over the ground ${ground}`);
    const before = hash(join(k.root, "map", "war3mapUnits.doo.json"));
    await k.save();
    if (hash(join(k.root, "map", "war3mapUnits.doo.json")) !== before) fail("saving after only looking changed the units file");
    // The ground under the gryphon raised by 128 (the corners round (0, 0)), as a finished stroke: it flies along.
    const raised = await page.evaluate(`(() => {
      const ed = window.__flyEd, t = ed.terrain, cx = Math.round((0 - t.offsetX) / 128), cy = Math.round((0 - t.offsetY) / 128);
      const corners = [];
      for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) corners.push(y * t.width + x);
      const was = corners.map((i) => t.corners[i].height);
      const set = (d) => corners.forEach((i, n) => { t.corners[i].height = was[n] + d; });
      set(128);
      return ed.commitTerrain({ corners, undo: () => set(0), redo: () => set(128) });
    })()`);
    if (!raised) return fail("the raise was refused");
    const after = await drawn("hgry");
    if (Math.abs(after.z - (ground + 128 + 240)) > 1) fail(`with the ground raised by 128 the gryphon is drawn at ${after.z}, not ${ground + 128 + 240}`);
    // HD water shows what's under its surface by the water in front of it: a naga swimming in a lake goes into the
    // water's depth picture of the models, the gryphon flying over the lake doesn't; nor does a start location in the
    // lake, whose ring the World Editor shows under the water (inWaterDepth); with the water hidden there's none.
    if ((await page.evaluate(`w3.settings.get("game.graphicsMode")`)) !== "sd") {
      // (The tool doesn't change a terrain with unsaved edits: the raise above.)
      await k.save();
      await k.tool("set_water", { mode: "lake", left: 1024, bottom: -1024, right: 2048, top: 1024 });
      await k.tool("place_objects", { objects: [{ id: "nmyr", x: 1536, y: 0, player: 1 }, { id: "hgry", x: 1536, y: 256, player: 1 }, { id: "sloc", x: 1536, y: -192, player: 1 }], ignoreRoom: true });
      const depth = () => page.evaluate(`window.__flyEd?.waterDepth?.() ?? null`);
      await k.look(1536, 0);
      await until("the naga and the start location drawn", async () => !!(await drawn("nmyr")) && !!(await drawn("sloc")), 20000)
        .catch(() => fail("the naga or the start location in the lake isn't drawn"));
      await until("the naga in the water's depth picture", async () => (await depth())?.models === 1, 20000)
        .catch(async () => fail(`looking at a naga, a gryphon over a lake and a start location in it, the water's depth picture is ${lit(await depth())}, not one model`));
      await new Promise((r) => setTimeout(r, 500));
      if ((await depth())?.models !== 1) fail(`the water's depth picture came to ${lit(await depth())}: the start location went in (its ring would lie on the water)`);
      // The naga is mirrored in the water too (drawWaterMirror), as the World Editor mirrors a footman standing in a lake.
      if ((await depth())?.mirrored !== 1) fail(`the water's mirror holds ${lit(await depth())?.mirrored} models, not the naga alone`);
      const water = `[...document.querySelectorAll(".model-toggle")].find((l) => l.textContent.trim() === "Water")?.querySelector("input")`;
      if (await page.evaluate(`${water}?.checked`) !== true) fail("the Water box isn't there, or not on");
      else {
        await page.evaluate(`${water}.click()`);
        await until("no depth picture or mirror with the water hidden", async () => (await depth())?.drawn === false && (await depth())?.mirrored === 0, 20000)
          .catch(async () => fail(`with the water hidden, the water's depth picture is ${lit(await depth())}`));
        await page.evaluate(`${water}.click()`);
      }
    } else console.log("  fly heights: graphicsMode is sd, the HD water depth section is skipped");
  } finally {
    await page.evaluate(`window.__flyGroup?.dispose(); window.__flyGroup = null; window.__flyEd = null;`);
  }
  await k.save();
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** Info Display tints a unit placed with the target acquisition "camp" (-2) navy (viewmodes.ts CAMP_TINT; we-drive, SD,
 *  tests/fixtures/we-specs/make-info-tint.mjs; creeps of the game's own maps stand that way): its picture seen from
 *  above is blue where a footman's isn't, and the same creep with Info Display off is no more blue than the footman. */
async function campTint(page, found) {
  try {
  const fail = (what) => found.push(`camp tint: ${what}`);
  const k = await heightKit(page, "CampTint");
  await k.tool("place_objects", { objects: [{ id: "nftt", x: 0, y: 0, player: 25 }, { id: "hfoo", x: 1536, y: 0, player: 1 }], ignoreRoom: true });
  await k.save();
  // Placed units stand with the type's own acquisition (-1): the troll gets "camp" (-2) as a creep of a map made by the editor has.
  const file = k.read("war3mapUnits.doo.json");
  const troll0 = file.units.find((u) => u.id === "nftt"), foot0 = file.units.find((u) => u.id === "hfoo");
  if (!troll0 || !foot0 || foot0.targetAcquisition === -2) return fail(`the placed units: ${lit(file.units.map((u) => [u.id, u.targetAcquisition]))}`);
  troll0.targetAcquisition = -2;
  await page.evaluate(`w3.workspace.writeText("map/war3mapUnits.doo.json", ${lit(JSON.stringify(file, null, 2))})`);
  await page.evaluate(`(async () => {
    const s = await w3.services.get("w3.terrain");
    window.__campGroup?.dispose();
    window.__campGroup = s.registerToolGroup({ id: "smoke-camp", title: "smoke-camp", order: 998, create: (ed) => { window.__campEd = ed; return { toolbar: document.createElement("div") }; } });
  })()`);
  try {
    await until("the editor", () => page.evaluate(`!!window.__campEd`), 20000);
    const toggle = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands.toggleLayer("info"))()`);
    const shown = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands.state().shown.info)()`);
    const blue = async (x, y) => {
      await page.evaluate(`window.__campEd.setView({ target: [${x}, ${y}, 0], yaw: -Math.PI / 2, pitch: Math.PI / 2 - 0.001, distance: 260 })`);
      const c = await meanColour(page, await settledMapPicture(page), [0.45, 0.45, 0.55, 0.55]);
      return c[2] - Math.max(c[0], c[1]);
    };
    const setting = (v) => page.evaluate(`w3.settings.set("terrain.infoDisplay.campTint", ${v}, "user")`);
    await setting(undefined);
    if (!(await shown())) await toggle();
    // Default: the setting is off, Info Display on tints nothing.
    const dflt = { troll: await blue(0, 0), foot: await blue(1536, 0) };
    await setting(true);
    const on = { troll: await blue(0, 0), foot: await blue(1536, 0) };
    await setting(false);
    const again = await blue(0, 0);
    await toggle();
    const off = { troll: await blue(0, 0), foot: await blue(1536, 0) };
    if (Math.abs(dflt.troll - off.troll) > 10) fail(`the tint is drawn with the setting off (default): ${lit(dflt)}, Info Display off ${lit(off)}`);
    if (Math.abs(again - off.troll) > 10) fail(`the tint stays after the setting is turned off again: ${again}, Info Display off ${lit(off)}`);
    if (!(on.troll > off.troll + 25 && on.troll > on.foot + 25)) fail(`with Info Display the troll isn't navy: blue minus red/green on ${lit(on)}, off ${lit(off)}`);
    if (Math.abs(on.foot - off.foot) > 10) fail(`Info Display changed the footman's colour: ${lit(on)} against ${lit(off)}`);
  } finally {
    await page.evaluate(`w3.settings.set("terrain.infoDisplay.campTint", undefined, "user"); window.__campGroup?.dispose(); window.__campGroup = null; window.__campEd = null;`);
  }
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** The doodad file's special doodads (cliff and cave models placed by tile) are drawn in the terrain view, on their
 *  tiles, and only drawn: an id with no model is left out, the map isn't marked as changed, and saving after only
 *  looking leaves the doodad file as it was. */
async function specialDoodads(page, found) {
  try {
  const fail = (what) => found.push(`special doodads: ${what}`);
  const k = await heightKit(page, "Specials");
  await k.save();
  const doo = k.read("war3map.doo.json");
  doo.specials = [{ id: "YCl2", z: 0, x: 3, y: 2 }, { id: "YCg1", z: 0, x: 10, y: 12 }, { id: "ZZZZ", z: 0, x: 5, y: 5 }];
  await page.evaluate(`w3.workspace.writeText("map/war3map.doo.json", ${lit(JSON.stringify(doo, null, 2))})`);
  await page.evaluate(`(async () => {
    const s = await w3.services.get("w3.terrain");
    window.__spGroup?.dispose();
    window.__spGroup = s.registerToolGroup({ id: "smoke-special", title: "smoke-special", order: 998, create: (ed) => { window.__spEd = ed; return { toolbar: document.createElement("div") }; } });
  })()`);
  const drawn = () => page.evaluate(`window.__spEd?.drawnSpecials() ?? []`);
  try {
    await until("the two specials with a model drawn", async () => (await drawn()).length === 2, 30000)
      .catch(async (e) => { throw new Error(`${e.message}: ${lit(await drawn())}`); });
    await settled(page);
    const list = await drawn(), offset = await page.evaluate(`[window.__spEd.terrain.offsetX, window.__spEd.terrain.offsetY]`);
    for (const [id, tx, ty] of [["YCl2", 3, 2], ["YCg1", 10, 12]]) {
      const d = list.find((s) => s.id === id);
      if (!d) { fail(`${id} isn't drawn: ${lit(list)}`); continue; }
      const x0 = offset[0] + tx * 128, y0 = offset[1] + ty * 128;
      if (!(d.x > x0 && d.x < x0 + 1024 && d.y > y0 && d.y < y0 + 1024)) fail(`${id} is drawn at ${d.x}, ${d.y}, not on its tile (${x0}, ${y0})`);
      if (!/\.mdx$/i.test(d.model)) fail(`${id} is drawn with the model "${d.model}"`);
    }
    if (list.some((s) => s.id === "ZZZZ")) fail("an id without a model is drawn");
    await groundUnderSpecial(page, list.find((s) => s.id === "YCg1"), fail);
    if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt") || w3.editors.isDirty("map/war3map.doo.json")`)) fail("showing the specials marked the map as changed");
    const before = hash(join(k.root, "map", "war3map.doo.json"));
    await k.save();
    if (hash(join(k.root, "map", "war3map.doo.json")) !== before) fail("saving after only looking changed the doodad file");
    await borderShadeOfModels(page, k, doo, offset, fail);
  } finally {
    await page.evaluate(`window.__spGroup?.dispose(); window.__spGroup = null; window.__spEd = null;`);
  }
  await k.save();
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** Units of one type stand out of step in the terrain view (animvariety): twelve footmen and peasants placed, the view's
 *  state gives the Stand each plays (variant) and its start moment (phase): not all alike within a type. */
async function unitAnimVariety(page, found) {
  try {
  const fail = (what) => found.push(`unit animation variety: ${what}`);
  const k = await heightKit(page, "AnimVariety");
  const objects = [];
  for (let i = 0; i < 6; i++) objects.push({ id: "hfoo", x: -600 + i * 200, y: 200 }, { id: "hpea", x: -600 + i * 200, y: -200 });
  await k.tool("place_objects", { kind: "units", objects, ignoreRoom: true });
  await settled(page);
  const models = () => page.evaluate(`(async () => ((await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state().unitModels ?? []).filter((m) => Math.abs(m.y) === 200))()`);
  await until("the twelve units drawn", async () => (await models()).length === 12, 30000).catch(async () => fail(`${(await models()).length} of 12 units are in the view`));
  const list = await models();
  for (const [what, y] of [["footmen", 200], ["peasants", -200]]) {
    const of = list.filter((m) => m.y === y);
    const slots = new Set(of.map((m) => `${m.variant}/${m.phase}`));
    if (of.length !== 6) fail(`${of.length} ${what} in the view, not 6 (control)`);
    else if (slots.size < 2) fail(`all ${what} play the same Stand at the same moment: ${lit([...slots])}`);
    // Control for the numbers: they are what the view says, which are numbers.
    if (of.some((m) => typeof m.variant !== "number" || typeof m.phase !== "number")) fail(`${what}' state has no variant or phase: ${lit(of[0])}`);
  }
  await k.save();
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** set_cliff_level takes the special doodads that no longer fit their cliff out of war3map.doo in the same step (as a cliff
 *  brush does; the World Editor takes made-up ones on flat ground out too): the tool says how many, the file loses them, an
 *  id nothing is known about stays, and Undo Last AI Edit brings them back. */
async function cliffLevelSpecials(page, found) {
  try {
  const fail = (what) => found.push(`cliff level specials: ${what}`);
  const k = await heightKit(page, "CliffSpecials");
  await k.save();
  const doo = k.read("war3map.doo.json");
  const specials = [{ id: "YCl2", z: 0, x: 3, y: 2 }, { id: "ZZZZ", z: 0, x: 5, y: 5 }];
  doo.specials = specials;
  await page.evaluate(`w3.workspace.writeText("map/war3map.doo.json", ${lit(JSON.stringify(doo, null, 2))})`);
  await k.save();
  const ids = () => (k.read("war3map.doo.json").specials ?? []).map((s) => s.id);
  if (lit(ids()) !== lit(["YCl2", "ZZZZ"])) return fail(`the specials written are ${lit(ids())} (control)`);
  const said = JSON.parse(await k.tool("set_cliff_level", { level: 3, left: 0, right: 384, bottom: 0, top: 384, shape: "box" }));
  await settled(page);
  if (said.specialsRemoved !== 1) fail(`set_cliff_level answered ${lit(said)}, specialsRemoved 1 expected`);
  if (lit(ids()) !== lit(["ZZZZ"])) fail(`after set_cliff_level the specials are ${lit(ids())}: the one without a model stays, the cliff doodad that fits no cliff goes`);
  // An AI edit is taken back by Undo Last AI Edit (the tool undo_last_edit), not by the editor's own undo stack.
  await page.evaluate(`w3.commands.execute("w3.mcp.undo")`);
  await until("Undo Last AI Edit to bring the special back", () => lit(ids()) === lit(["YCl2", "ZZZZ"]), 15000)
    .catch(() => fail(`after Undo Last AI Edit the specials are ${lit(ids())}, not both again`));
  await settled(page);
  await k.save();
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** A special doodad on flat ground leaves its tiles without ground, as the World Editor does (cliffs.ts planCliffs,
 *  we-specials-5): seen from above with the cliffs hidden (the specials go with them), the middle of its footprint shows
 *  what is behind the ground (the black background of a map without fog), a spot three tiles east of it the ground.
 *  With the doodads hidden the special stays drawn, as the World Editor's View > Doodads off keeps it (branch
 *  we-compare-8): no hole. */
async function groundUnderSpecial(page, special, fail) {
  if (!special) return;
  const ed = "window.__spEd", box = [0.45, 0.45, 0.55, 0.55];
  const toggle = (layer) => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands.toggleLayer(${lit(layer)}))()`);
  const at = async (x, y) => {
    await page.evaluate(`${ed}.setView({ target: [${x}, ${y}, 0], yaw: -Math.PI / 2, pitch: Math.PI / 2 - 0.001, distance: 500 })`);
    return meanColour(page, await settledMapPicture(page), box);
  };
  const sum = (c) => c[0] + c[1] + c[2];
  await toggle("doodads");
  try {
    const kept = await at(special.x, special.y), ground = await at(special.x + 384, special.y);
    if (!(sum(kept) >= 0.35 * sum(ground))) fail(`with the doodads hidden a special leaves a hole: its footprint's middle ${lit(kept.map(Math.round))}, ground beside it ${lit(ground.map(Math.round))}`);
  } finally {
    await toggle("doodads");
  }
  await toggle("cliffs");
  try {
    const hole = await at(special.x, special.y), ground = await at(special.x + 384, special.y);
    if (!(sum(ground) > 60 && sum(hole) < 0.35 * sum(ground))) {
      fail(`the ground under a special on flat ground is drawn: its footprint's middle ${lit(hole.map(Math.round))}, ground beside it ${lit(ground.map(Math.round))}`);
    }
  } finally {
    await toggle("cliffs");
  }
}

/** The border's shade over the models past the playable map (renderer.ts edgeMode, as the World Editor's): a
 *  special doodad there darkens as the ground under it, a footman goes black, and the same two inside the playable map
 *  don't change. Each is looked at from above, with the Boundary switch on, off, and off with its group hidden (which
 *  pixels are the model's); the ratio of the model's pixels with and without the shade is set against the ground's. */
async function borderShadeOfModels(page, k, doo, offset, fail) {
  const ed = "window.__spEd";
  const tile = (n) => n * 128;
  // The new map's playable part starts 6 tiles in from the west (newmap.ts MARGINS).
  const edgeX = offset[0] + tile(6);
  doo.specials = [{ id: "YCl2", z: 0, x: 1, y: 24 }, { id: "YCl2", z: 0, x: 20, y: 24 }];
  await page.evaluate(`w3.workspace.writeText("map/war3map.doo.json", ${lit(JSON.stringify(doo, null, 2))})`);
  await page.evaluate(`w3.settings.set("terrain.enforceCameraBounds", false)`);
  const feet = [[offset[0] + tile(3), offset[1] + tile(40)], [offset[0] + tile(20), offset[1] + tile(40)]];
  await k.tool("place_objects", { objects: feet.map(([x, y]) => ({ id: "hfoo", x, y, player: 1 })), ignoreRoom: true });
  const animate = await k.setting("terrain.animate");
  await page.evaluate(`w3.settings.set("terrain.animate", false)`);
  const toggle = (layer) => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands.toggleLayer(${lit(layer)}))()`);
  const boundary = (on) => page.evaluate(`w3.settings.set("terrain.boundary", ${on})`);
  try {
    let specials = [];
    await until("the two specials across the edge drawn", async () => {
      specials = await page.evaluate(`${ed}?.drawnSpecials() ?? []`);
      return specials.length === 2 && specials.some((s) => s.x < edgeX) && specials.some((s) => s.x > edgeX);
    }, 30000).catch(() => { throw new Error(`the specials across the edge aren't drawn: ${lit(specials)}`); });
    await until("both footmen drawn", async () => (await page.evaluate(`${ed}.drawnUnits().filter((u) => u.id === "hfoo").length`)) === 2, 30000);
    const looks = [
      ...specials.map((s) => ({ what: `the special at ${Math.round(s.x)}`, x: s.x, y: s.y, z: s.z, group: "cliffs", past: s.x < edgeX, black: false, distance: 1100 })),
      ...feet.map(([x, y]) => ({ what: `the footman at ${x}`, x, y, z: 0, group: "units", past: x < edgeX, black: true, distance: 600 })),
    ];
    for (const l of looks) {
      await page.evaluate(`${ed}.setView({ target: [${l.x}, ${l.y}, ${l.z}], yaw: -Math.PI / 2, pitch: Math.PI / 2 - 0.001, distance: ${l.distance} })`);
      await boundary(true);
      const shaded = await settledMapPicture(page);
      await boundary(false);
      const plain = await settledMapPicture(page);
      await toggle(l.group);
      const without = await settledMapPicture(page);
      await toggle(l.group);
      const r = await shadeRatios(page, shaded, plain, without);
      if (r.pixels < 200) { fail(`${l.what}: only ${r.pixels} of its pixels found`); continue; }
      const got = `the model keeps ${r.model.toFixed(3)} of its colour under the shade, the ground ${r.ground.toFixed(3)} (${r.pixels} pixels)`;      if (!l.past) { if (r.model < 0.95) fail(`${l.what}, inside the playable map, changed with the border's shade: ${got}`); continue; }
      if (!(r.ground < 0.3)) fail(`${l.what}: the ground past the edge isn't shaded: ${got}`);
      if (l.black ? r.model > 0.06 : Math.abs(r.model - r.ground) > 0.06) fail(`${l.what}, past the playable map, isn't ${l.black ? "black" : "shaded as the ground"}: ${got}`);
    }
    await borderFromInfo(page, k, offset, boundary, fail, toggle);
  } finally {
    await boundary(true);
    await page.evaluate(`w3.settings.set("terrain.animate", ${lit(animate)})`);
    await k.reset();
  }
}

/** The border's shade goes by the w3i's camera complements, not the terrain's map-edge marks, as the World Editor's
 *  (w3e.ts playableEdgeTiles): with the w3i's west margin widened from 6 to 10 tiles and saved (the terrain and its
 *  marks left alone), the ground 8 tiles in darkens; with the margin back it is lit again. From above, the Boundary
 *  switch on against off over bare ground. */
async function borderFromInfo(page, k, offset, boundary, fail, toggle) {
  const ed = "window.__spEd", path = "map/war3map.w3i.json";
  const original = await page.evaluate(`w3.workspace.readText(${lit(path)})`);
  const info = JSON.parse(original);
  if (info.cameraComplements?.[0] !== 6) { fail(`border from the w3i: the new map's west margin is ${lit(info.cameraComplements)}, not 6`); return; }
  const writeInfo = (text) => page.evaluate(`w3.workspace.writeText(${lit(path)}, ${lit(text)})`);
  // Tile 8 of the west, between the old margin and the new one, away from the specials and footmen (rows 24 and 40).
  const x = offset[0] + 8 * 128 + 64, y = offset[1] + 32 * 128 + 64;
  const box = [0.4, 0.4, 0.6, 0.6];
  const keeps = async () => {
    await page.evaluate(`${ed}.setView({ target: [${x}, ${y}, 0], yaw: -Math.PI / 2, pitch: Math.PI / 2 - 0.001, distance: 600 })`);
    await boundary(true);
    const on = await meanColour(page, await settledMapPicture(page), box);
    await boundary(false);
    const off = await meanColour(page, await settledMapPicture(page), box);
    await boundary(true);
    return (on[0] + on[1] + on[2]) / Math.max(1, off[0] + off[1] + off[2]);
  };
  try {
    const before = await keeps();
    if (before < 0.95) fail(`border from the w3i: tile 8, inside the playable map, is shaded (keeps ${before.toFixed(3)} of its colour)`);
    const marks = await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`);
    await writeInfo(`${JSON.stringify({ ...info, cameraComplements: [10, ...info.cameraComplements.slice(1)] }, null, 2)}\n`);
    let wide = 1;
    await until("tile 8 shaded once the w3i's west margin is 10", async () => (wide = await keeps()) < 0.3, 20000)
      .catch(() => fail(`border from the w3i: with the w3i's west margin at 10, tile 8 keeps ${wide.toFixed(3)} of its colour, not shaded as the editor's`));
    if (!marks && await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("border from the w3i: reading the w3i's margins marked the terrain as changed");
    // A layer drawn before the w3i's margin moved follows it: the same picture as the layer made fresh. The ground
    // pathing, naval and region layers share the border refresh.
    for (const layer of ["pathing", "naval", "regions"]) {
      await writeInfo(original);
      await until(`tile 8 lit again before the ${layer} layer`, async () => (await keeps()) > 0.95, 20000);
      await toggle(layer);
      const drawn = await settledMapPicture(page);
      await writeInfo(`${JSON.stringify({ ...info, cameraComplements: [10, ...info.cameraComplements.slice(1)] }, null, 2)}\n`);
      // (The shade ratio isn't read with a layer on: the layer lies over it.)
      await until(`the ${layer} picture changed with the margin`, async () => (await pixelsApart(page, drawn, await mapPicture(page))) > 150, 20000);
      const stale = await settledMapPicture(page);
      await toggle(layer);
      await toggle(layer);
      const fresh = await settledMapPicture(page);
      const apart = await pixelsApart(page, stale, fresh);
      if (apart > 150) fail(`border from the w3i: the ${layer} layer drawn before the margin moved differs from a fresh one in ${apart} pixels`);
      await toggle(layer);
    }
  } finally {
    await writeInfo(original);
  }
  let back = 0;
  await until("tile 8 lit again with the margin back", async () => (back = await keeps()) > 0.95, 20000)
    .catch(() => fail(`border from the w3i: with the w3i's margin back at 6, tile 8 keeps ${back.toFixed(3)} of its colour`));
}

/** Under the border's shade (pictures with the Boundary switch on and off, and off without the model's group): the
 *  median share of its brightness a model's pixel keeps (pixels the group changes, not those it only darkens: its
 *  shadow), and the ground's (pixels it leaves alone). */
function shadeRatios(page, shaded, plain, without) {
  return page.evaluate(`(async () => {
    const pixels = async (data) => {
      const i = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = "data:image/png;base64," + data; });
      const c = document.createElement("canvas"); c.width = i.width; c.height = i.height;
      const g = c.getContext("2d"); g.drawImage(i, 0, 0);
      return g.getImageData(0, 0, i.width, i.height).data;
    };
    const [a, b, c] = await Promise.all([${lit(shaded)}, ${lit(plain)}, ${lit(without)}].map(pixels));
    const w = (await new Promise((ok) => { const i = new Image(); i.onload = () => ok(i.width); i.src = "data:image/png;base64," + ${lit(plain)}; }));
    const lum = (p, k) => 0.299 * p[k] + 0.587 * p[k + 1] + 0.114 * p[k + 2];
    const model = [], box = [Infinity, Infinity, -Infinity, -Infinity];
    const diff = (k) => Math.abs(b[k] - c[k]) + Math.abs(b[k + 1] - c[k + 1]) + Math.abs(b[k + 2] - c[k + 2]);
    for (let k = 0; k < b.length; k += 4) {
      const darker = b[k] <= c[k] + 4 && b[k + 1] <= c[k + 1] + 4 && b[k + 2] <= c[k + 2] + 4;
      if (diff(k) <= 60 || darker || lum(b, k) <= 25) continue;
      model.push(lum(a, k) / lum(b, k));
      const x = (k / 4) % w, y = Math.floor(k / 4 / w);
      box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
    }
    // The ground round the model (its box and 24 pixels more), which the group leaves alone: not the view's far parts,
    // which can lie inside the playable map or off the terrain.
    const ground = [];
    for (let y = Math.max(0, box[1] - 24); y <= box[3] + 24 && y < b.length / 4 / w; y++) {
      for (let x = Math.max(0, box[0] - 24); x <= box[2] + 24 && x < w; x++) {
        const k = (y * w + x) * 4;
        if (diff(k) < 10 && lum(b, k) > 25) ground.push(lum(a, k) / lum(b, k));
      }
    }
    const median = (list) => (list.sort((x, y) => x - y), list.length ? list[list.length >> 1] : NaN);
    return { pixels: model.length, model: median(model), ground: median(ground) };
  })()`);
}

/** The see-through town hall at a start location follows it (move by MCP, undo) and shows whatever the map's Melee
 *  flag, as in the World Editor: with the flag taken off, after a player's unit is placed, after the save and in an
 *  editor opened afterwards. */
async function startPreviewFollow(page, found) {
  try {
  const fail = (what) => found.push(`start preview: ${what}`);
  const k = await heightKit(page, "StartPreview");
  await page.evaluate(`(async () => {
    const s = await w3.services.get("w3.terrain");
    window.__spEd2 = null;
    window.__spGroup2?.dispose();
    window.__spGroup2 = s.registerToolGroup({ id: "smoke-startprev", title: "smoke-startprev", order: 998, create: (ed) => { window.__spEd2 = ed; return { toolbar: document.createElement("div") }; } });
  })()`);
  const drawn = () => page.evaluate(`window.__spEd2?.drawnStartBuildings() ?? []`);
  const setMelee = async (on) => {
    const info = k.read("war3map.w3i.json");
    info.flags = on ? (info.flags | 4) : (info.flags & ~4);
    await page.evaluate(`w3.workspace.writeText("map/war3map.w3i.json", ${lit(JSON.stringify(info, null, 2))})`);
  };
  try {
    await k.save();
    await setMelee(true);
    const starts = () => k.units().filter((u) => u.id === "sloc");
    const i = k.units().findIndex((u) => u.id === "sloc" && u.player === 0);
    await until("a preview at a start location of a melee map", async () => (await drawn()).length > 0, 30000)
      .catch(async (e) => { throw new Error(`${e.message}: ${lit(await drawn())}`); });
    const near = async (x, y) => (await drawn()).some((d) => Math.abs(d.x - x) < 1 && Math.abs(d.y - y) < 1);
    const was = starts()[0].position;
    if (!(await near(was[0], was[1]))) fail(`no preview at the start location ${was.slice(0, 2)}: ${lit(await drawn())}`);
    const to = [was[0] + 512, was[1] + 256];
    await k.tool("move_object", { kind: "units", index: i, id: "sloc", x: to[0], y: to[1] });
    await until("the preview at the moved start", () => near(to[0], to[1]), 10000).catch(async () => fail(`the preview didn't follow the start to ${to}: ${lit(await drawn())}`));
    if (await near(was[0], was[1])) fail("a preview stayed at the old place");
    await k.tool("undo_last_edit");
    await until("the preview back after undo", () => near(was[0], was[1]), 10000).catch(async () => fail(`undo didn't move the preview back to ${was.slice(0, 2)}: ${lit(await drawn())}, start now ${lit(await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).placedObjects()?.units?.filter((u) => u.id === "sloc").map((u) => u.position))()`))}`));
    // A tree, then a pathing blocker in the town hall's square: the preview goes, as where the World Editor's melee save
    // calls the start invalid (judged on the game's pathing textures, after the edit); undo brings it back
    // (make-start-preview.mjs ground: a tree 192 away and YTpb 192 away hid it, a tree 384 away didn't).
    for (const [id, dx] of [["LTlt", 192], ["YTpb", 192], ["LTlt", 384]]) {
      await k.tool("place_objects", { objects: [{ id, x: was[0] + dx, y: was[1] }], ignoreRoom: true });
      if (dx < 300) {
        // The first judgement reads the game's tables and pathing textures, behind the models still loading: cold, slow.
        await until(`no preview with ${id} ${dx} from the start`, async () => !(await near(was[0], was[1])), 30000)
          .catch(async () => fail(`${id} ${dx} east of the start left the preview: ${lit(await drawn())}`));
      } else {
        await settled(page);
        await sleep(1500);
        if (!(await near(was[0], was[1]))) fail(`${id} ${dx} east of the start (outside its square) hid the preview`);
      }
      await k.tool("undo_last_edit");
      await until(`the preview back after undoing ${id}`, () => near(was[0], was[1]), 10000)
        .catch(async () => fail(`undoing ${id} ${dx} from the start didn't bring the preview back: ${lit(await drawn())}`));
    }
    // The Melee flag doesn't matter, as in the World Editor (we-drive 2026-11-13: fresh opens of maps with it off drew the
    // town hall; a pasted player's footman left it drawn; the user's decision the same day). Taken off as Scenario
    // Properties does: still drawn for the next 4 s. (The open editor's reading of the file isn't proven here; the reopen
    // below is the step that fails under a flag rule.)
    await setMelee(false);
    await settled(page);
    for (const end = Date.now() + 4000; Date.now() < end; await sleep(200)) {
      if ((await drawn()).length === 0) { fail("the Melee flag taken off in war3map.w3i hid the previews"); break; }
    }
    // A player's unit placed: the map isn't melee by its rules; still drawn, also after the save and in an editor opened
    // afterwards. The editor's units hold the footman before the check.
    const footmen = () => page.evaluate(`window.__spEd2?.drawnUnits().filter((u) => u.id === "hfoo").length ?? 0`);
    await k.tool("place_objects", { objects: [{ id: "hfoo", x: was[0] + 1024, y: was[1] + 1024, player: 1 }], ignoreRoom: true });
    await until("the footman drawn", async () => (await footmen()) === 1, 10000).catch(() => fail("the placed footman isn't drawn (control)"));
    await settled(page);
    if ((await drawn()).length === 0) fail("placing a player's unit hid the previews");
    await k.save();
    if ((k.read("war3map.w3i.json").flags & 4) !== 0) fail("the saved map is melee (control: the flag was taken off)");
    if ((await drawn()).length === 0) fail("the save hid the previews in the open editor");
    await page.evaluate(`w3.editors.closeAll(); window.__spEd2 = null;`);
    await page.evaluate(`w3.commands.execute("w3.terrain.open")`);
    await until("the terrain editor, opened again", async () => (await page.evaluate(`w3.editors.activePath()`)) === "map/war3map.w3e.txt" && await page.evaluate(`!!window.__spEd2`), 20000);
    await until("the footman in the reopened editor", async () => (await footmen()) === 1, 20000).catch(() => fail("the reopened editor draws no footman (control)"));
    await until("previews in the editor opened on the non-melee map", () => near(was[0], was[1]), 20000)
      .catch(async () => fail(`an editor opened on the saved map without its Melee flag draws no preview at the start: ${lit(await drawn())}`));
  } finally {
    await page.evaluate(`window.__spGroup2?.dispose(); window.__spGroup2 = null; window.__spEd2 = null;`);
  }
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** Snap Doodads on Load (terrain.doodads.snapOnLoad, doodadgrid.ts): opening a map in the terrain editor puts its
 *  doodads on their grids as the World Editor does, without marking the map as changed or writing anything; the next
 *  save writes them so. With the setting off nothing moves and the save keeps the stored places. On copies of the mini
 *  map with a barrel (2×2) off its grid, a hay cart (4×2) at 10°, mushrooms (no pathing texture) off any grid; the
 *  mini map's own LOtr (4×2 at 0°, at -64, 32) goes to -32, 64 and its tree ATtr (4×4, on its grid) stays there, turned from 1.5 rad to its fixed 270°.
 *  Fix Doodads on Load (terrain.doodads.fixOnLoad, doodadrules.ts) the same way: the barrel (1.1 to 1.5) stored at
 *  scale 1 gets 1.1, LOtr (0.8 to 1.2) at 0.75, 0.75, 1.25 gets 0.8, 0.8, 1.2, every doodad outside the mini map's
 *  playable area (x 0 to 128, y 64) gets flag 3, a flower bed (LOfl) inside it stored with flag 1 gets 2, the hay
 *  cart on its edge keeps 2. The facing: a tree LTlt (fixedRot 270) at 30° turns to 270° (not with the map's object
 *  data unreadable), wheel ruts LOrb at -90° to 270°; an LTex whose range the map's w3b turns round (1.5 to 1.1) at
 *  scale 2 gets 1.5. Heights: a ZPsh stored at 50 without flag 4 goes to its ground (-3), a ZWsw with flag 4 keeps 50.
 *  Opened a second time after the save, nothing changes: no note, the save writes the same file. A copy opened with no
 *  terrain view and packed: the pack writes the same doodads and facings as that save (openrules.ts), opening wrote
 *  nothing, a second pack changes nothing. Both off: scales, flags, heights and facings stay as stored, opened and
 *  saved, and packed without the terrain view. */
async function doodadSnapOnLoad(page, found) {
  const fail = (what) => found.push(`doodad snap on load: ${what}`);
  const KEY = "terrain.doodads.snapOnLoad", FIX = "terrain.doodads.fixOnLoad", TXT = "map/war3map.w3e.txt";
  const dir = join(work, "doodad-snap");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const ten = Math.fround((10 * Math.PI) / 180);
  const make = (name) => {
    const root = join(dir, name);
    cpSync(FIXTURE, root, { recursive: true });
    const file = join(root, "map", "war3map.doo.json");
    const doo = JSON.parse(readFileSync(file, "utf8"));
    const add = (id, position, angle, editorId, flags = 2) => doo.doodads.push({ ...doo.doodads[0], id, skinId: id, variation: 0, position, angle, flags, life: 255, editorId, scale: [1, 1, 1] });
    add("LTbr", [40, 40, 0], 4.712389, 50);
    add("LOch", [32, 64, 0], ten, 51);
    add("APms", [13.5, 7.25, 0], 0.5, 52);
    add("LOfl", [96, 64, 0], 0.5, 53, 1);
    // The facing (verification round 3 package 6): a tree (fixedRot 270) at 30° turns to 270, wheel ruts (no texture)
    // at -90° to 270; both on their grid. An LTex whose range the map turns round (1.5 to 1.1) at scale 2 gets 1.5.
    add("LTlt", [-128, -128, 0], f32((30 * Math.PI) / 180), 54);
    add("LOrb", [-200, -200, 0], f32(-Math.PI / 2), 55);
    add("LTex", [-96, -96, 0], 4.712389, 56);
    doo.doodads.at(-1).scale = [2, 2, 2];
    // Heights (doodadedit.ts restAsOpened): a plant ZPsh stored at 50 without flag 4 on the corner whose ground is -3
    // goes there; seaweed ZWsw at 50 with flag 4 keeps it (its scale 1 goes to its least, 1.5).
    add("ZPsh", [128, 64, 50], 0, 57);
    add("ZWsw", [0, 64, 50], 0, 58, 6);
    writeFileSync(file, JSON.stringify(doo, null, 2));
    // Units the World Editor reads the facing of (doodadgrid.ts openedUnitAngle): a footman at the whole number 2 (2°),
    // a knight at -0.5 (into 0..360); the mini map's own footman at 4.5 stays.
    const unitsFile = join(root, "map", "war3mapUnits.doo.json");
    const units = JSON.parse(readFileSync(unitsFile, "utf8"));
    units.units.push({ ...units.units[0], id: "hkni", skinId: "hkni", angle: -0.5, position: [64, 0, 0], editorId: 90 });
    units.units.push({ ...units.units[0], id: "hrif", skinId: "hrif", angle: 2, position: [-64, 0, 0], editorId: 91 });
    writeFileSync(unitsFile, JSON.stringify(units, null, 2));
    writeFileSync(join(root, "map", "war3map.w3b.json"), JSON.stringify({ format: "w3proj.objects/1", version: 3, original: [
      { base: "LTex", end: "LTex", mods: [{ field: "bmis", type: "unreal", value: 1.5 }, { field: "bmas", type: "unreal", value: 1.1 }] }], custom: [] }, null, 2));
    // The mini map has no shadows and no minimap image, and a split project without them is never packed (the game
    // crashes on such a map): stand-ins, which the packs here don't look at.
    writeFileSync(join(root, "map", "war3map.shd"), "shadows");
    writeFileSync(join(root, "map", "war3mapMap.blp"), "minimap");
    // Split as the open would convert it (`w3proj terrain split`, the same code): what is held against the files
    // afterwards is the split layout's text, not this hand-written JSON's.
    const split = spawnSync(cli, ["terrain", "split", root], { encoding: "utf8" });
    if (split.status !== 0) throw new Error(`w3proj terrain split ${root}: ${split.stderr}`);
    return root;
  };
  const f32 = Math.fround;
  const TURNED = f32((3 * Math.PI) / 2);
  const xyAngle = (list) => Object.fromEntries((list ?? []).map((d) => [d.id, [d.position[0], d.position[1], d.angle]]));
  const scaleFlags = (list) => Object.fromEntries((list ?? []).map((d) => [d.id, [...d.scale.map((v) => Math.fround(v)), d.flags]]));
  const f = Math.fround;
  /** Fix Doodads on Load's scales and flags (single precision, as stored). */
  // The hay cart at 32, 64 is on the playable area's edge (y 64): inside, flag 2 stays.
  const FIXED = { LTbr: [f(1.1), f(1.1), f(1.1), 3], LOtr: [f(0.8), f(0.8), f(1.2), 3], LOch: [1, 1, 1, 2], APms: [1, 1, 1, 3], ATtr: [1, 1, 1, 3], LOfl: [1, 1, 1, 2],
    LTlt: [1, 1, 1, 3], LOrb: [1, 1, 1, 3], LTex: [f(1.5), f(1.5), f(1.5), 3], ZPsh: [1, 1, 1, 2], ZWsw: [1.5, 1.5, 1.5, 6] };
  const heights = (list) => Object.fromEntries((list ?? []).filter((d) => ["ZPsh", "ZWsw"].includes(d.id)).map((d) => [d.id, Math.fround(d.position[2])]));
  const RESTED = { ZPsh: -3, ZWsw: 50 };
  const scaleFlagsOnDisk = (root) => scaleFlags(JSON.parse(readMapFile(join(root, "map", "war3map.doo.json"), "utf8")).doodads);
  const live = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).placedObjects()?.doodads ?? null)()`);
  /** The units' facings by id, single precision: as the editor holds them, and as the file has them. */
  // The test's three: the save adds a start location to the mini map (it has none).
  const facings = (list) => Object.fromEntries((list ?? []).filter((u) => ["hfoo", "hkni", "hrif"].includes(u.id)).map((u) => [u.id, Math.fround(u.angle)]));
  const liveFacings = async () => facings(await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).placedObjects()?.units ?? null)()`));
  const facingsOnDisk = (root) => facings(JSON.parse(readMapFile(join(root, "map", "war3mapUnits.doo.json"), "utf8")).units);
  /** What the World Editor reads the units' facings as (a whole number as degrees, into 0..360). */
  const OPENED = { hfoo: f(4.5), hkni: f(5.7831855), hrif: f(0.034906585) };
  const onDisk = (root) => xyAngle(JSON.parse(readMapFile(join(root, "map", "war3map.doo.json"), "utf8")).doodads);
  // Every note shown since the last open, collected as it appears: under load a toast can be gone before a slow check reads.
  const toasts = () => page.evaluate(`[...(window.__snapNotes ?? [])].join(" | ")`);
  const noteSeen = (re, ms = 20000) => until("", async () => re.test(await toasts()), ms).then(() => true, () => false);
  const open = async (root) => {
    await page.evaluate(`(async () => {
      await w3.editors.closeAll();
      document.querySelectorAll(".notification, .toast").forEach((e) => e.remove());
      window.__snapNotes = new Set();
      window.__snapObs?.disconnect();
      const grab = () => document.querySelectorAll(".notification, .toast").forEach((e) => { if (e.textContent) window.__snapNotes.add(e.textContent); });
      window.__snapObs = new MutationObserver(grab);
      window.__snapObs.observe(document.body, { childList: true, subtree: true, characterData: true });
      await w3.workspace.open(${lit(root)});
    })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
    await page.evaluate(`w3.editors.open(${lit(TXT)})`);
    await until("the doodads loaded", async () => (await live()) !== null, 30000);
  };
  /** Opens the project and no editor at all (no terrain view). */
  const openNoView = async (root) => {
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
    await settled(page);
  };
  /** Pack Map as its command does it, without the problems' question (the test's doodads stand off the map): what a pack
   *  does to the project first (w3.project.preparePack), then the backend's pack. */
  const packNoView = async (root) => {
    const built = resolve(root, await page.evaluate(`w3.workspace.project().default_output`));
    rmSync(built, { force: true });
    await page.evaluate(`(async () => { await w3.commands.execute("w3.project.preparePack"); await w3.backend.invoke("project_pack", { root: ${lit(root)}, output: null }); })()`);
    if (!existsSync(built)) fail(`packing wrote no map for ${root}`);
    await settled(page);
  };
  /** An edit that changes nothing, so the save runs: what it writes of the doodads is the snap's. */
  const saveAfterEdit = async () => {
    await page.evaluate(`(async () => {
      const s = await w3.services.get("w3.terrain");
      window.__snapGroup?.dispose();
      window.__snapGroup = s.registerToolGroup({ id: "smoke-snap", title: "smoke-snap", order: 998, create: (ed) => { window.__snapEd = ed; return { toolbar: document.createElement("div") }; } });
    })()`);
    await until("the editor's handle", () => page.evaluate(`!!window.__snapEd`), 20000);
    await page.evaluate(`window.__snapEd.pushEdit({ undo() {}, redo() {}, terrain: false, objects: false })`);
    await settled(page);
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    await page.evaluate(`window.__snapGroup?.dispose(); window.__snapGroup = null; window.__snapEd = null;`);
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // The mini map's script isn't Studio's: a save would ask about it.
  await page.evaluate(`w3.settings.set("script.generateOnSave", false)`);
  try {
    // ---- on (the default) ----
    const on = make("on");
    const stored = onDisk(on), before = hash(join(on, "map", "war3map.doo.json"));
    if (!same(stored.LOtr?.slice(0, 2), [-64, 32])) fail(`the mini map's LOtr isn't at -64, 32 any more (control): ${lit(stored.LOtr)}`);
    await open(on);
    await until("the barrel on its grid", async () => same(xyAngle(await live()).LTbr?.slice(0, 2), [32, 32]), 30000)
      .catch(async () => fail(`the barrel stored at 40, 40 is at ${lit(xyAngle(await live()).LTbr)}, not 32, 32`));
    await settled(page);
    const snapped = xyAngle(await live());
    if (!same(snapped.LOtr?.slice(0, 2), [-32, 64])) fail(`LOtr (4×2 at 0°) is at ${lit(snapped.LOtr)}, not -32, 64`);
    if (!same(snapped.LOch, [32, 64, 0])) fail(`the hay cart at 10° is at ${lit(snapped.LOch)}, not 32, 64 turned to 0`);
    if (!same(snapped.APms, stored.APms)) fail(`the mushrooms (no pathing texture) moved: ${lit(snapped.APms)}`);
    // The mini map's tree (fixedRot 270) stands on its grid at 1.5 rad: it only turns.
    if (!same(snapped.ATtr, [...stored.ATtr.slice(0, 2), TURNED])) fail(`the tree on its grid (fixedRot 270, at 1.5 rad) is at ${lit(snapped.ATtr)}, not turned to 270°`);
    if (!same(snapped.LTlt, [-128, -128, TURNED])) fail(`the tree LTlt (fixedRot 270) stored at 30° is at ${lit(snapped.LTlt)}, not turned to 270°`);
    if (!same(snapped.LOrb, [-200, -200, TURNED])) fail(`the wheel ruts stored at -90° are at ${lit(snapped.LOrb)}, not at 270°`);
    if (await page.evaluate(`w3.editors.isDirty(${lit(TXT)}) || w3.editors.unsavedPaths().length > 0`)) fail("the snap marked the map as changed");
    const storedFacings = facingsOnDisk(on);
    if (storedFacings.hrif !== 2 || storedFacings.hkni !== -0.5) fail(`the stored unit facings aren't the test's (control): ${lit(storedFacings)}`);
    if (!same(await liveFacings(), OPENED)) fail(`the units face ${lit(await liveFacings())} after the open, not the World Editor's ${lit(OPENED)}`);
    if (hash(join(on, "map", "war3map.doo.json")) !== before) fail("opening wrote the doodad file");
    if (await noteSeen(/a note nobody writes/, 300)) fail("the note check saw a note that was never written (control)");
    if (!await noteSeen(/Put 6 doodads on their grid/)) fail(`no note of the 6 doodads put on their grid: ${(await toasts()).slice(0, 300)}`);
    const storedFixes = scaleFlagsOnDisk(on);
    if (!same(storedFixes.LOtr, [f(0.75), f(0.75), f(1.25), 2]) || storedFixes.LOfl?.[3] !== 1) fail(`the stored scales and flags aren't the test's (control): ${lit(storedFixes)}`);
    const fixedLive = scaleFlags(await live());
    for (const [id, want] of Object.entries(FIXED)) if (!same(fixedLive[id], want)) fail(`fix on load: ${id} has scale and flags ${lit(fixedLive[id])}, not ${lit(want)}`);
    // The 8 of scale and flags, ZPsh's height, ZWsw's scale, and the hay cart's height (turned on the spot, it stays at
    // 0 over ground of -0.75).
    if (!await noteSeen(/Set the scale, flags, life or height of 11 doodads/)) fail(`no note of the 11 doodads given the World Editor's scale, flags and height: ${(await toasts()).slice(0, 400)}`);
    const storedHeights = heights(JSON.parse(readMapFile(join(on, "map", "war3map.doo.json"), "utf8")).doodads);
    if (!same(storedHeights, { ZPsh: 50, ZWsw: 50 })) fail(`the stored heights aren't the test's (control): ${lit(storedHeights)}`);
    if (!same(heights(await live()), RESTED)) fail(`fix on load: the heights are ${lit(heights(await live()))}, not ${lit(RESTED)} (ZPsh on its ground, ZWsw's own)`);
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    if (hash(join(on, "map", "war3map.doo.json")) !== before) fail("saving with nothing changed wrote the doodad file");
    await saveAfterEdit();
    const written = onDisk(on);
    // Angles as the file stores them (single precision): the JSON writes 4.712389 for the 4.71238899230957 held.
    const asStored = (p) => p && [p[0], p[1], f(p[2])];
    for (const id of ["LTbr", "LOtr", "LOch", "LTlt", "LOrb", "ATtr"]) if (!same(asStored(written[id]), asStored(snapped[id]))) fail(`the save after an edit wrote ${id} at ${lit(written[id])}, not where it was put ${lit(snapped[id])}`);
    for (const id of ["APms"]) if (!same(written[id], stored[id])) fail(`the save moved ${id} to ${lit(written[id])}`);
    const writtenFixes = scaleFlagsOnDisk(on);
    for (const [id, want] of Object.entries(FIXED)) if (!same(writtenFixes[id], want)) fail(`the save after an edit wrote ${id} with scale and flags ${lit(writtenFixes[id])}, not ${lit(want)}`);
    if (!same(facingsOnDisk(on), OPENED)) fail(`the save after an edit wrote the units facing ${lit(facingsOnDisk(on))}, not ${lit(OPENED)}`);
    if (!same(heights(JSON.parse(readMapFile(join(on, "map", "war3map.doo.json"), "utf8")).doodads), RESTED)) fail("the save after an edit didn't write the heights the open gave");

    // ---- on, opened a second time: what the first open's save wrote is what the rules give, so nothing changes ----
    const savedOnce = readMapFile(join(on, "map", "war3map.doo.json"), "utf8");
    await open(on);
    await settled(page);
    await sleep(1500);
    if (/on their grid|on its grid|Set the scale, flags/.test(await toasts())) fail(`the second open changed doodads again: ${(await toasts()).slice(0, 400)}`);
    const again = JSON.parse(savedOnce).doodads, liveAgain = await live();
    // As the file stores them (single precision).
    const pick = (d) => [d.id, d.position.map(f), f(d.angle), d.scale.map(f), d.flags, d.life];
    if (!same((liveAgain ?? []).map(pick), again.map(pick))) fail("the second open holds other doodads than the first open's save wrote");
    await saveAfterEdit();
    if (readMapFile(join(on, "map", "war3map.doo.json"), "utf8") !== savedOnce) fail("the save after the second open wrote other doodads than the first");

    // ---- on, the map's doodad data unreadable: a type's range may be the map's, so scales stay; flags are fixed ----
    const broken = make("broken");
    writeFileSync(join(broken, "map", "war3map.w3d.json"), "{ not json");
    await open(broken);
    await until("the barrel on its grid", async () => same(xyAngle(await live()).LTbr?.slice(0, 2), [32, 32]), 30000).catch((e) => fail(`with the map's doodad data unreadable: ${e.message}`));
    await settled(page);
    const brokenLive = scaleFlags(await live()), brokenStored = scaleFlagsOnDisk(broken);
    for (const id of ["LTbr", "LOtr"]) if (!same(brokenLive[id]?.slice(0, 3), brokenStored[id].slice(0, 3))) fail(`with the map's doodad data unreadable ${id}'s scale became ${lit(brokenLive[id])}, not the map's ${lit(brokenStored[id])}`);
    for (const id of ["LTbr", "LOtr", "LOfl"]) if (brokenLive[id]?.[3] !== FIXED[id][3]) fail(`with the map's doodad data unreadable ${id}'s flags are ${brokenLive[id]?.[3]}, not ${FIXED[id][3]}`);
    // The map's own data may change a fixed rotation too: the tree keeps its 30°; other angles still come into 0..360.
    const brokenAt = xyAngle(await live());
    if (brokenAt.LTlt?.[2] !== onDisk(broken).LTlt[2]) fail(`with the map's object data unreadable the tree LTlt turned to ${brokenAt.LTlt?.[2]}`);
    if (brokenAt.LOrb?.[2] !== TURNED) fail(`with the map's object data unreadable the wheel ruts at -90° are at ${brokenAt.LOrb?.[2]}, not 270°`);

    // ---- on, the terrain view never opened: packing applies the rules to the files (openrules.ts), as the World
    // Editor's open and save would; the doodads and facings come out as the terrain view's save after an edit wrote them ----
    const noView = make("noview");
    const noViewBefore = hash(join(noView, "map", "war3map.doo.json"));
    await openNoView(noView);
    if ((await live()) !== null) fail("the project without the terrain view has a terrain editor open (control)");
    if (hash(join(noView, "map", "war3map.doo.json")) !== noViewBefore) fail("opening the project without the terrain view wrote the doodad file");
    if (await page.evaluate(`w3.editors.unsavedPaths().length > 0`)) fail("opening the project without the terrain view marked something as changed");
    await packNoView(noView);
    if ((await live()) !== null) fail("packing opened a terrain editor");
    const packed = JSON.parse(readMapFile(join(noView, "map", "war3map.doo.json"), "utf8")).doodads;
    const firstSave = JSON.parse(savedOnce).doodads;
    if (!same(packed.map(pick), firstSave.map(pick))) {
      const differ = packed.filter((d, i) => !same(pick(d), firstSave[i] && pick(firstSave[i]))).map((d) => `${d.id} ${lit(pick(d))}`);
      fail(`packing without the terrain view wrote other doodads than the terrain view's save: ${differ.join("; ").slice(0, 500)}`);
    }
    if (!same(facingsOnDisk(noView), OPENED)) fail(`packing without the terrain view left the units facing ${lit(facingsOnDisk(noView))}, not the World Editor's ${lit(OPENED)}`);
    // A second pack changes nothing more.
    const packedOnce = readMapFile(join(noView, "map", "war3map.doo.json"), "utf8");
    await packNoView(noView);
    if (readMapFile(join(noView, "map", "war3map.doo.json"), "utf8") !== packedOnce) fail("a second pack without the terrain view changed the doodads again");

    // ---- off ----
    await page.evaluate(`w3.settings.set(${lit(KEY)}, false); w3.settings.set(${lit(FIX)}, false)`);
    const off = make("off");
    const kept = onDisk(off), keptFixes = scaleFlagsOnDisk(off);
    await open(off);
    await settled(page);
    await sleep(1500);
    const shown = xyAngle(await live());
    for (const id of ["LTbr", "LOtr", "LOch", "APms", "ATtr", "LTlt", "LOrb"]) if (!same(shown[id], kept[id])) fail(`with the setting off ${id} is at ${lit(shown[id])}, not where the map has it ${lit(kept[id])}`);
    if (await page.evaluate(`w3.editors.unsavedPaths().length > 0`)) fail("with the setting off the map is marked as changed");
    if (/on their grid/.test(await toasts())) fail(`with the setting off it still says it put doodads on their grid: ${(await toasts()).slice(0, 300)}`);
    if (/scale or flags/.test(await toasts())) fail(`with Fix Doodads on Load off it still says it set scales or flags: ${(await toasts()).slice(0, 300)}`);
    if (!same(await liveFacings(), facingsOnDisk(off))) fail(`with the setting off the units face ${lit(await liveFacings())}, not as stored ${lit(facingsOnDisk(off))}`);
    const shownFixes = scaleFlags(await live());
    for (const id of Object.keys(FIXED)) if (!same(shownFixes[id], keptFixes[id])) fail(`with Fix Doodads on Load off ${id} has scale and flags ${lit(shownFixes[id])}, not the map's ${lit(keptFixes[id])}`);
    if (!same(heights(await live()), { ZPsh: 50, ZWsw: 50 })) fail(`with Fix Doodads on Load off the heights are ${lit(heights(await live()))}, not the map's 50`);
    await saveAfterEdit();
    const after = onDisk(off);
    for (const id of ["LTbr", "LOtr", "LOch"]) if (!same(after[id]?.slice(0, 2), kept[id].slice(0, 2)) || Math.fround(after[id][2]) !== Math.fround(kept[id][2])) fail(`with the setting off the save wrote ${id} at ${lit(after[id])}, not ${lit(kept[id])}`);
    const afterFixes = scaleFlagsOnDisk(off);
    for (const id of Object.keys(FIXED)) if (!same(afterFixes[id], keptFixes[id])) fail(`with Fix Doodads on Load off the save wrote ${id} with scale and flags ${lit(afterFixes[id])}, not the map's ${lit(keptFixes[id])}`);
    if (!same(facingsOnDisk(off), facingsOnDisk(make("off-control")))) fail(`with the setting off the save wrote the units facing ${lit(facingsOnDisk(off))}, not as stored`);
    // Off, packed without the terrain view: the placement files stay as stored.
    const offNoView = make("off-noview");
    const offDoo = hash(join(offNoView, "map", "war3map.doo.json")), offUnits = hash(join(offNoView, "map", "war3mapUnits.doo.json"));
    await openNoView(offNoView);
    await packNoView(offNoView);
    if (hash(join(offNoView, "map", "war3map.doo.json")) !== offDoo) fail("with both settings off packing without the terrain view wrote the doodad file");
    if (hash(join(offNoView, "map", "war3mapUnits.doo.json")) !== offUnits) fail("with both settings off packing without the terrain view wrote the units file");
  } finally {
    await page.evaluate(`w3.settings.set(${lit(KEY)}, undefined); w3.settings.set(${lit(FIX)}, undefined); w3.settings.set("script.generateOnSave", undefined)`).catch(() => {});
    await page.evaluate(`window.__snapGroup?.dispose(); window.__snapGroup = null; window.__snapEd = null;`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}

/** The World Editor's doodad rules while editing (doodadedit.ts), under the same settings as on load (Snap Doodads on
 *  Load, Fix Doodads on Load), on a new map, both on and then both off: a barrel (2×2 texture, 1.1 to 1.5) placed by
 *  place_objects at 40, 40 with scale 3 lands at 32, 32 with 1.5 (off: as asked), a hay cart (4×2) at 500, 300 facing
 *  10° at 480, 320 facing 0; Number pad 6 nudges the barrel a grid step (96; off: 48); a Position X typed 40 further
 *  goes to the grid point next to it; a Scale X typed 1.25 gives all three axes 1.25 (a destructable's x for all;
 *  off: only x), then 2 gives 1.5, and one undo takes that back to 1.25; move_object to 100, 100 with scale 0.5 lands
 *  at 96, 96 with 1.1; wheel ruts placed facing -90° face 270° (off: -90°). Each edit is checked in the saved file. */
async function doodadRulesEdit(page, found) {
  const fail = (what) => found.push(`doodad rules on edit: ${what}`);
  const KEY = "terrain.doodads.snapOnLoad", FIX = "terrain.doodads.fixOnLoad";
  const f = Math.fround;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const xy = (d) => [d?.position[0], d?.position[1]];
  const sc = (d) => d?.scale.map(f);
  try {
    for (const on of [true, false]) {
      const say = (what) => fail(`${on ? "on" : "off"}: ${what}`);
      await page.evaluate(`w3.settings.set(${lit(KEY)}, ${on ? "undefined" : "false"}); w3.settings.set(${lit(FIX)}, ${on ? "undefined" : "false"})`);
      const k = await heightKit(page, on ? "RulesOn" : "RulesOff");
      const find = (id) => k.doodads().find((d) => d.id === id);
      await k.tool("place_objects", { objects: [{ id: "LTbr", x: 40, y: 40, scale: 3 }, { id: "LOch", x: 500, y: 300, facing: 10 }, { id: "LOrb", x: 900, y: 900, facing: -90 }], ignoreRoom: true });
      await k.save();
      const barrel = find("LTbr"), cart = find("LOch"), ruts = find("LOrb");
      // The facing comes into 0..360 as the World Editor saves it (doodadgrid.ts): wheel ruts at -90° face 270°.
      if (f(ruts?.angle) !== (on ? f((3 * Math.PI) / 2) : f(-Math.PI / 2))) say(`the wheel ruts placed facing -90° face ${ruts?.angle}`);
      if (!same(xy(barrel), on ? [32, 32] : [40, 40]) || !same(sc(barrel), on ? [1.5, 1.5, 1.5] : [3, 3, 3])) say(`the placed barrel is at ${lit(xy(barrel))} with scale ${lit(barrel?.scale)}`);
      if (!same(xy(cart), on ? [480, 320] : [500, 300]) || f(cart?.angle) !== (on ? 0 : f((10 * Math.PI) / 180))) say(`the placed hay cart is at ${lit(xy(cart))} facing ${cart?.angle}`);
      if (!barrel) return;

      // Number pad 6: a grid step of 64 (on), a nudge of 8 (off).
      await k.tab("Select");
      await k.look(barrel.position[0], barrel.position[1], { id: "LTbr", x: barrel.position[0], y: barrel.position[1] });
      await k.focusMap();
      await k.hands.key("6", "Numpad6", 102);
      await k.save();
      const nudged = find("LTbr");
      if (!same(xy(nudged), on ? [96, 32] : [48, 40])) say(`Number pad 6 put the barrel at ${lit(xy(nudged))}`);

      /** Types a value into the selection's number box `i` (0 to 2 the position, 3 the facing... as the panel lists them). */
      const typeInto = async (selector, i, value) => {
        await k.look(find("LTbr").position[0], find("LTbr").position[1], { id: "LTbr", x: find("LTbr").position[0], y: find("LTbr").position[1] });
        const done = await page.evaluate(`(() => { const e = document.querySelectorAll(${lit(selector)})[${i}]; if (!e) return false; e.value = ${lit(String(value))}; e.dispatchEvent(new Event("change")); return true; })()`);
        if (!done) say(`no box ${selector} ${i} in the selection`);
        await k.save();
      };
      const POS = ".terrain-selection .terrain-sel-triple input";
      await typeInto(POS, 0, nudged.position[0] + 40);
      const typed = find("LTbr");
      if (!same(xy(typed), on ? [160, 32] : [88, 40])) say(`Position X typed ${nudged.position[0] + 40} put the barrel at ${lit(xy(typed))}`);
      // The scale triple follows the position's in the panel.
      await typeInto(POS, 3, 1.25);
      if (!same(sc(find("LTbr")), on ? [1.25, 1.25, 1.25] : [1.25, 3, 3])) say(`Scale X typed 1.25 gave ${lit(find("LTbr")?.scale)}`);
      await typeInto(POS, 3, 2);
      if (!same(sc(find("LTbr")), on ? [1.5, 1.5, 1.5] : [2, 3, 3])) say(`Scale X typed 2 gave ${lit(find("LTbr")?.scale)}`);
      await k.focusMap();
      await k.run("workbench.undo");
      await k.save();
      if (!same(sc(find("LTbr")), on ? [1.25, 1.25, 1.25] : [1.25, 3, 3])) say(`one undo after Scale X typed 2 left ${lit(find("LTbr")?.scale)}`);

      const index = k.doodads().findIndex((d) => d.id === "LTbr");
      await k.tool("move_object", { kind: "doodads", index, id: "LTbr", x: 100, y: 100, scale: 0.5 });
      await k.save();
      const moved = find("LTbr");
      if (!same(xy(moved), on ? [96, 96] : [100, 100]) || !same(sc(moved), on ? [f(1.1), f(1.1), f(1.1)] : [0.5, 0.5, 0.5])) say(`move_object to 100, 100 with scale 0.5 put the barrel at ${lit(xy(moved))} with scale ${lit(moved?.scale)}`);
      // Replace (the Replace Doodads command, then replace_objects): the barrel (2×2 texture) becomes a hay cart (4×2)
      // and stands on the cart's grid (x on 32 + 64n, y on 64n; off: where it was), facing and scale ruled, in the same
      // undo step; undo puts the barrel back as it stood.
      const pose = (d) => [d?.position[0], d?.position[1], d?.scale.map(f), d?.angle];
      const at = k.doodads().findIndex((d) => d.id === "LTbr");
      const standing = pose(find("LTbr"));
      // The hay cart's 4×2 cells: turned a quarter, its 2 cells run along x.
      const cartGrid = (d) => { const quarter = Math.abs(Math.sin(d.angle)) > 0.5; return (d.position[0] - (quarter ? 0 : 32)) % 64 === 0 && (d.position[1] - (quarter ? 32 : 0)) % 64 === 0; };
      for (const how of ["command", "tool"]) {
        const swap = async () => {
          if (how === "command") { const e = await k.run("w3.terrain.replaceDoodads", { from: "LTbr", to: "LOch" }); if (e) say(`Replace Doodads: ${e}`); }
          else await k.tool("replace_objects", { swaps: { LTbr: "LOch" } });
          await k.save();
        };
        await swap();
        const swapped = k.doodads()[at];
        if (swapped?.id !== "LOch") { say(`${how}: the barrel didn't become a hay cart (${swapped?.id})`); break; }
        if (on && !cartGrid(swapped)) say(`${how}: the replaced barrel is at ${lit(xy(swapped))}, off the hay cart's grid`);
        if (!on && !same(xy(swapped), xy({ position: standing }))) say(`${how}: with the rules off the replaced barrel moved to ${lit(xy(swapped))}`);
        if (how === "command") { await k.focusMap(); await k.run("workbench.undo"); } else await k.tool("undo_last_edit");
        await k.save();
        const back = k.doodads()[at];
        if (back?.id !== "LTbr" || !same(pose(back), standing)) say(`${how}: undo after the replace left ${back?.id} at ${lit(pose(back))}, not LTbr at ${lit(standing)}`);
      }
      // Replace twice (barrel to hay cart, then back; the life follows each kind) and undo twice: the saved entry is
      // the one it started as, life included.
      {
        const start = JSON.stringify(k.doodads()[at]);
        if (!k.doodads()[at]?.life) say(`the barrel has no life to compare (control): ${start}`);
        for (const [from, to] of [["LTbr", "LOch"], ["LOch", "LTbr"]]) { const e = await k.run("w3.terrain.replaceDoodads", { from, to }); if (e) say(`Replace Doodads ${from} to ${to}: ${e}`); }
        await k.save();
        if (k.doodads()[at]?.id !== "LTbr") say(`two replaces didn't end on a barrel (control): ${k.doodads()[at]?.id}`);
        await k.focusMap();
        await k.run("workbench.undo");
        await k.save();
        if (k.doodads()[at]?.id !== "LOch") say(`one undo of two replaces left ${k.doodads()[at]?.id}, not LOch`);
        await k.run("workbench.undo");
        await k.save();
        const now = JSON.stringify(k.doodads()[at]);
        if (now !== start) say(`two replaces and two undos changed the saved entry: ${start} became ${now}`);
      }
      await k.verify(say);
      await page.evaluate(`w3.editors.closeAll()`);
    }
  } finally {
    await page.evaluate(`w3.settings.set(${lit(KEY)}, undefined); w3.settings.set(${lit(FIX)}, undefined)`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    // heightKit answers the confirmations itself.
    await restoreWindow(page);
  }
}

/** A gold mine and a start location stand on their building grid, the 64 grid, as the World Editor puts them
 *  (tests/we-compare/mine-start-grid.json; placement.ts unitGridCells): placed and moved by the tools, nudged by the
 *  number pad, dragged, and typed into the Position box, on a new 64×64 map. Before, a start location went where it
 *  was dragged, typed or moved by a tool, and move_object put a gold mine anywhere. */
async function mineStartGrid(page, found) {
  const fail = (what) => found.push(`mine and start grid: ${what}`);
  const xy = (u) => [u?.position[0], u?.position[1]];
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  /** onBuildingGrid of placement.ts, written out: what the editor saved (64n for 4 and 16 cells). */
  const grid = (v, cells) => Math.round((v - cells * 16) / 64) * 64 + cells * 16;
  try {
    const k = await heightKit(page, "MineStart");
    const start = () => k.units().find((u) => u.id === "sloc" && u.player === 0);
    const mine = () => k.units().find((u) => u.id === "ngol");
    const s0 = xy(start());
    if (s0[0] % 64 !== 0 || s0[1] % 64 !== 0) return fail(`a new map's start location isn't on the 64 grid (control): ${s0}`);

    // The tools: a mine placed at 1000, 300 by its 16×16 texture at 1024, 320; moves to off-grid spots land on the grid.
    await k.tool("place_objects", { kind: "units", objects: [{ id: "ngol", x: 1000, y: 300, player: 28 }], ignoreRoom: true });
    await k.save();
    if (!same(xy(mine()), [1024, 320])) fail(`place_objects put the gold mine asked at 1000, 300 at ${xy(mine())}, not 1024, 320`);
    const index = (id) => k.units().findIndex((u) => u.id === id && (id !== "sloc" || u.player === 0));
    await k.tool("move_object", { kind: "units", index: index("ngol"), id: "ngol", x: 1500, y: 700 });
    await k.tool("move_object", { kind: "units", index: index("sloc"), id: "sloc", x: s0[0] + 141, y: s0[1] + 35 });
    await k.save();
    if (!same(xy(mine()), [1472, 704])) fail(`move_object put the gold mine asked at 1500, 700 at ${xy(mine())}, not 1472, 704`);
    if (!same(xy(start()), [s0[0] + 128, s0[1] + 64])) fail(`move_object put the start location asked at ${s0[0] + 141}, ${s0[1] + 35} at ${xy(start())}, not ${s0[0] + 128}, ${s0[1] + 64}`);

    // replace_objects: a footman standing free at -1000, -300 becomes a gold mine and goes onto its grid (-1024, -320).
    await k.tool("place_objects", { kind: "units", objects: [{ id: "hfoo", x: -1000, y: -300, player: 1 }], ignoreRoom: true });
    await k.save();
    const foot = k.units().find((u) => u.id === "hfoo");
    if (!same(xy(foot), [-1000, -300])) fail(`a footman isn't free at -1000, -300 (control): ${xy(foot)}`);
    await k.tool("replace_objects", { kind: "units", swaps: { hfoo: "ngol" } });
    await k.save();
    const swapped = k.units().filter((u) => u.id === "ngol" && u.position[0] < 0);
    if (swapped.length !== 1 || !same(xy(swapped[0]), [-1024, -320])) fail(`replace_objects turned a footman at -1000, -300 into a gold mine at ${swapped.map(xy)}, not -1024, -320`);

    await k.tab("Select");
    // The editor's handle, through a tool group of the smoke's own (made for the open editor at once).
    await page.evaluate(`(async () => { const s = await w3.services.get("w3.terrain"); window.__gridGroup = s.registerToolGroup({ id: "smoke-grid", title: "SmokeGrid", order: 998, create: (ed) => { window.__gridEd = ed; return { toolbar: document.createElement("div") }; } }); })()`);
    if (!(await page.evaluate(`!!window.__gridEd`))) return fail("no handle of the terrain editor (control)");
    for (const [id, get, cells, lift] of [["sloc", start, 4, 16], ["ngol", mine, 16, 60]]) {
      const name = id === "sloc" ? "start location" : "gold mine";
      const lookAt = async () => { const [x, y] = xy(get()); await k.look(x, y, { id, x, y }); };
      // Number pad 6: a whole 64.
      const a = xy(get());
      await lookAt();
      await k.focusMap();
      await k.hands.key("6", "Numpad6", 102);
      await k.save();
      if (!same(xy(get()), [a[0] + 64, a[1]])) fail(`Number pad 6 took the ${name} from ${a} to ${xy(get())}, not 64 to the right`);
      // Typed: Position X 40 more goes to the grid's next point.
      const b = xy(get());
      await lookAt();
      const typed = await page.evaluate(`(() => { const e = document.querySelector(".terrain-selection .terrain-sel-triple input"); if (!e) return false; e.value = ${lit(String(b[0] + 40))}; e.dispatchEvent(new Event("change")); return true; })()`);
      if (!typed) fail(`no Position box for the selected ${name}`);
      await k.save();
      if (!same(xy(get()), [grid(b[0] + 40, cells), b[1]])) fail(`Position X typed ${b[0] + 40} put the ${name} at ${xy(get())}, not ${grid(b[0] + 40, cells)}, ${b[1]}`);
      // Dragged: somewhere else, on the grid.
      const c = xy(get());
      await lookAt();
      // On the model: its point `lift` over the ground, through the editor's own projection.
      const p = await page.evaluate(`(() => { const s = ${lit([...c, 0])}; const g = window.__gridEd.view().target[2]; return window.__gridEd.project([s[0], s[1], g + ${lift}]); })()`);
      if (!p) { fail(`the ${name} isn't in the view (control)`); continue; }
      await k.hands.drag({ x: p[0], y: p[1] }, { x: p[0] + 97, y: p[1] + 43 });
      await k.save();
      const d = xy(get());
      if (same(d, c)) fail(`the drag didn't move the ${name} from ${c} (control)`);
      else if (d[0] !== grid(d[0], cells) || d[1] !== grid(d[1], cells)) fail(`the drag put the ${name} at ${d}, off its grid`);
    }

    // At the edge: a start location nudged right stops 64 inside the whole map, past the playable part, as in the
    // World Editor (4032 on a map whose edge is 4096). Moved there with Enforce Camera Bounds off.
    const head = readMapFile(join(k.root, "map", "war3map.w3e.txt"), "utf8");
    const right = Number(/^offset (\S+)/m.exec(head)?.[1]) + (Number(/^corners (\d+)/m.exec(head)?.[1]) - 1) * 128;
    const playableRight = right - k.read("war3map.w3i.json").cameraComplements[1] * 128;
    if (!Number.isFinite(right) || !(playableRight < right - 192)) return fail(`the map's edge ${right} and playable edge ${playableRight} (control)`);
    await page.evaluate(`w3.settings.set("terrain.enforceCameraBounds", false)`);
    const y = xy(start())[1];
    await k.tool("move_object", { kind: "units", index: index("sloc"), id: "sloc", x: right - 200, y });
    await k.save();
    if (!same(xy(start()), [right - 192, y])) fail(`move_object put the start location asked at ${right - 200}, ${y} at ${xy(start())}, not ${right - 192}`);
    await k.look(right - 192, y, { id: "sloc", x: right - 192, y });
    await k.focusMap();
    for (let i = 0; i < 4; i++) await k.hands.key("6", "Numpad6", 102);
    await k.save();
    if (!same(xy(start()), [right - 64, y])) fail(`four nudges right from ${right - 192} left the start location at ${xy(start())}, not ${right - 64} (the World Editor's stop: 64 inside the map's edge ${right})`);
    await k.reset();
    await k.verify(fail);
    await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await page.evaluate(`window.__gridGroup?.dispose(); window.__gridGroup = window.__gridEd = null;`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

async function playerStarts(page, found, root) {
  try {
  const fail = (what) => found.push(`player starts: ${what}`);
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
  await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
  const units = "map/war3mapUnits.doo.json";
  const before = await page.evaluate(`w3.workspace.readText(${lit(units)})`);
  /** Player 1's Start X and Y cells: their text, and whether they hold an input. */
  const cells = () => page.evaluate(`(() => {
    const row = [...document.querySelectorAll(".map-info .form-table tbody tr")].find((r) => r.cells[0]?.textContent === "1");
    const heads = [...(row?.closest("table")?.querySelectorAll("thead th") ?? [])].map((th) => th.textContent);
    return row ? ["Start X", "Start Y"].map((h) => heads.indexOf(h)).map((i) => ({ input: !!row.cells[i].querySelector("input"), text: row.cells[i].querySelector("input")?.value ?? row.cells[i].textContent })) : null;
  })()`);
  const players = `[...document.querySelectorAll(".map-info .form-nav-item")].find((b) => b.textContent === "Players")?.click()`;
  try {
    await page.evaluate(`w3.editors.open("map/war3map.w3i.json")`);
    await until("Map Properties", () => page.evaluate(`!!document.querySelector(".map-info .form-nav")`), 20000);
    await page.evaluate(players);
    await until("the players", async () => (await cells()) !== null, 5000);
    const free = await cells();
    if (!free.every((c) => c.input)) fail(`without a start location, Start X/Y can't be typed (control): ${lit(free)}`);
    // Player 1's start location, as the terrain editor places it.
    const doc = JSON.parse(before);
    // A creation number of its own: the split layout refuses one found twice.
    doc.units.push({ ...doc.units[0], id: "sloc", player: 0, position: [128, -256, 0], angle: 4.712389, editorId: Math.max(...doc.units.map((u) => u.editorId)) + 1 });
    await page.evaluate(`(async () => w3.workspace.writeText(${lit(units)}, ${lit(JSON.stringify(doc))}))()`);
    await until("the start location to be read", async () => {
      await page.evaluate(players);
      const now = await cells();
      return now !== null && now[0].text === "128";
    }, 10000).catch(() => {});
    const followed = await cells();
    if (followed?.some((c) => c.input) || followed?.[0].text !== "128" || followed?.[1].text !== "-256") fail(`with a start location, Start X/Y are still typed, or don't show it: ${lit(followed)}`);

    // The player's "fixed start" field holds flags: Fixed start is bit 0, Race selectable bit 1, which follows the race.
    const cell = (head) => `(() => {
      const row = [...document.querySelectorAll(".map-info .form-table tbody tr")].find((r) => r.cells[0]?.textContent === "1");
      const heads = [...row.closest("table").querySelectorAll("thead th")].map((th) => th.textContent);
      return row.cells[heads.indexOf(${lit(head)})];
    })()`;
    const boxes = () => page.evaluate(`[${cell("Fixed start")}, ${cell("Race selectable")}].map((c) => c.querySelector("input").checked)`);
    const race = (value) => page.evaluate(`(() => { const s = ${cell("Race")}.querySelector("select"); s.value = ${lit(value)}; s.dispatchEvent(new Event("change")); })()`);
    const infoBefore = await page.evaluate(`w3.workspace.readText("map/war3map.w3i.json")`);
    try {
      if (JSON.stringify(await boxes()) !== "[false,false]") fail(`the mini map's player 1 has Fixed start or Race selectable on (control): ${lit(await boxes())}`);
      await page.evaluate(`${cell("Fixed start")}.querySelector("input").click()`);
      await race("0");
      await until("Race selectable to follow race Selectable", async () => JSON.stringify(await boxes()) === "[true,true]", 3000)
        .catch(async () => fail(`race Selectable with Fixed start on: boxes ${lit(await boxes())}, not both on`));
      await race("2");
      await until("Race selectable to follow race Orc", async () => JSON.stringify(await boxes()) === "[true,false]", 3000)
        .catch(async () => fail(`race Orc after Selectable: boxes ${lit(await boxes())}, not Fixed start alone`));
      await page.evaluate(`w3.editors.saveAll()`);
      const saved = JSON.parse(await page.evaluate(`w3.workspace.readText("map/war3map.w3i.json")`)).players.find((p) => p.id === 0);
      if (saved?.fixedStart !== 1 || saved?.race !== 2) fail(`saved player 1: race ${saved?.race}, fixed start field ${saved?.fixedStart}, not 2 and 1`);
    } finally {
      await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.writeText("map/war3map.w3i.json", ${lit(infoBefore)}); })()`);
    }
  } finally {
    // Putting the files back is a save of script inputs: the map-script extension runs 0.8 s later, in whichever check
    // is then running, and asks about the script Studio didn't write last. Settle it here, answering "Keep it".
    await page.evaluate(`(async () => {
      const ask = w3.window.notify;
      w3.window.notify = (s, m, a, o) => (/isn't the script Studio wrote last/.test(m) ? Promise.resolve("Keep it") : ask(s, m, a, o));
      try {
        await w3.workspace.writeText(${lit(units)}, ${lit(before)});
        await w3.editors.closeAll();
        await w3.commands.execute("w3.script.settle");
      } finally { w3.window.notify = ask; }
    })()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

async function startDeleteUndo(page, found) {
  try {
  const map = join(process.env.W3PROJ_CORPUS ?? join(mainCheckout(repo), "smoketest_maps"), "cliff.w3m");
  if (!existsSync(map)) { console.log(`start delete and undo: skipped, ${map} isn't there`); return; }
  for (const stray of [false, true]) await startDeleteUndoRound(page, map, stray, found);
  } finally {
    await restoreWindow(page);
  }
}

async function startDeleteUndoRound(page, map, stray, found) {
  const fail = (what) => found.push(`start delete and undo${stray ? " (stray)" : ""}: ${what}`);
  const hands = new Hands(page);
  const dir = join(work, "start-delete", stray ? "stray" : "loaded");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dirname(dir), { recursive: true });
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.backend.invoke("project_unpack", { map: ${lit(map)}, dir: ${lit(dir)}, allowIncomplete: false, install: ${lit(game ?? gamePath(repo))} }); })()`);
  if (stray) {
    // The start location's model is the project's own file, which isn't a model.
    const at = join(dir, "map", "Objects", "StartLocation");
    mkdirSync(at, { recursive: true });
    for (const f of ["StartLocation.mdl", "StartLocation.mdx"]) writeFileSync(join(at, f), "not a model");
  }
  const file = (f) => join(dir, "map", f);
  const units = () => JSON.parse(readMapFile(file("war3mapUnits.doo.json"), "utf8")).units;
  const info = () => JSON.parse(readFileSync(file("war3map.w3i.json"), "utf8"));
  const unitsBefore = units(), infoBefore = info();
  const start = unitsBefore.find((u) => u.id === "sloc");
  if (!start) return fail("the real map has no start location (control)");
  const TXT = "map/war3map.w3e.txt";
  await page.evaluate(`w3.workspace.open(${lit(dir)})`);
  await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`));
  await page.evaluate(`w3.settings.set("script.generateOnSave", false)`);
  try {
    await page.evaluate(`(async () => {
      const s = await w3.services.get("w3.terrain");
      window.__sdEd = null;
      window.__sdGroup?.dispose();
      window.__sdGroup = s.registerToolGroup({ id: "smoke-startdel", title: "smoke-startdel", order: 998, create: (ed) => { window.__sdEd = ed; return { toolbar: document.createElement("div") }; } });
    })()`);
    await page.evaluate(`w3.editors.open(${lit(TXT)})`);
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)} && !!window.__sdEd`), 60000);
    let quietSince = 0;
    await until("the terrain editor's files", async () => {
      const busy = await page.evaluate(`w3Workbench.game.readsPending > 0 || [...document.querySelectorAll("span.muted")].some((e) => !e.hidden && e.textContent === "Working…")`);
      if (busy) { quietSince = 0; return false; }
      quietSince ||= Date.now();
      return Date.now() - quietSince > 1000;
    }, 120000);
    const live = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).placedObjects()?.units?.filter((u) => u.id === "sloc").map((u) => ({ player: u.player, position: u.position, angle: u.angle })) ?? null)()`);
    const drawn = () => page.evaluate(`window.__sdEd.drawnUnits().filter((u) => u.id === "sloc").length`);
    const previews = () => page.evaluate(`window.__sdEd.drawnStartBuildings()`);
    const was = await live(), previewsWas = await previews();
    if (JSON.stringify(was) !== JSON.stringify([{ player: start.player, position: start.position, angle: start.angle }])) return fail(`the editor's start locations: ${lit(was)} (control)`);
    const modelDrawn = await drawn();
    if (stray && modelDrawn !== 0) return fail(`the start location has a model drawn although its file isn't one (control: ${modelDrawn})`);
    if (!stray && modelDrawn !== 1) return fail(`the start location's model isn't drawn (control: ${modelDrawn})`);
    // Click it where it stands.
    await page.evaluate(`window.__sdEd.lookAt(${start.position[0]}, ${start.position[1]})`);
    await settled(page);
    const view = await page.evaluate(`window.__sdEd.view()`);
    const at = await page.evaluate(`window.__sdEd.project([${start.position[0]}, ${start.position[1]}, ${view.target[2]}])`);
    if (!at) return fail("the start location doesn't project into the view (control)");
    await page.evaluate(`[...document.querySelectorAll(".terrain-tab")].find((b) => b.textContent === "Select")?.click()`);
    await hands.mouse("mouseMoved", at[0], at[1]);
    await hands.mouse("mousePressed", at[0], at[1], 1);
    await hands.mouse("mouseReleased", at[0], at[1]);
    await settled(page);
    const selected = () => page.evaluate(`document.querySelector(".terrain-sel-name")?.textContent ?? null`);
    if ((await selected()) !== "Start location") return fail(`a click on the start location selected ${lit(await selected())}`);
    const key = async (k, code, vk, mods = 0) => { await page.evaluate(`document.querySelector(".model-stage canvas").focus()`); await hands.key(k, code, vk, mods); await settled(page); };
    await key("Delete", "Delete", 46);
    if ((await live())?.length !== 0) return fail(`Delete left ${lit(await live())} (control)`);
    await key("z", "KeyZ", 90, 2);
    const back = await live();
    if (JSON.stringify(back) !== JSON.stringify(was)) fail(`after Ctrl+Z the start locations are ${lit(back)}, were ${lit(was)}`);
    await until("the start location drawn again", async () => (await drawn()) === modelDrawn, 10000).catch(async () => fail(`after Ctrl+Z ${await drawn()} start locations are drawn, were ${modelDrawn}`));
    await until("the start's preview back", async () => JSON.stringify(await previews()) === JSON.stringify(previewsWas), 10000).catch(async () => fail(`after Ctrl+Z the start previews are ${lit(await previews())}, were ${lit(previewsWas)}`));
    await settled(page);
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    if (JSON.stringify(units()) !== JSON.stringify(unitsBefore)) fail(`war3mapUnits.doo.json differs after Delete, Ctrl+Z and save: ${lit(units().filter((u) => u.id === "sloc"))} (was ${lit(unitsBefore.filter((u) => u.id === "sloc"))})`);
    if (JSON.stringify(info().players) !== JSON.stringify(infoBefore.players)) fail(`war3map.w3i's players differ after Delete, Ctrl+Z and save: ${lit(info().players.map((p) => p.start))} (was ${lit(infoBefore.players.map((p) => p.start))})`);
  } finally {
    await page.evaluate(`window.__sdGroup?.dispose(); window.__sdGroup = window.__sdEd = null; w3.settings.set("script.generateOnSave", undefined); w3.editors.closeAll()`).catch(() => {});
  }
}

export { campTint, cliffLevelSpecials, unitAnimVariety, doodadRulesEdit, doodadSnapOnLoad, doodadTilt, doodadUndoShadows, floatingDoodads, flyingHeights,
  foliage, meleeByHand, mineStartGrid, objectsWhileOpening, placeObjects, playerStarts, popcornFx, specialDoodads,
  startDeleteUndo, startPreviewFollow };
