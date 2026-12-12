// The app smoke test's checks of campaigns and their chapters.
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { basename, chmodSync, cli, cpSync, dirname, existsSync, FIXTURE, fixtureTriggerData, game, gamePath, Hands, hash,
  heightKit, join, lit, mainCheckout, mcpTool, mkdirSync, readdirSync, readFileSync, readMapFile, repo,
  resetViewSettings, resolve, restoreWindow, rmSync, run, settled, sleep, snapshot, soon, spawnSync, typeInto, until,
  walk, work, writeFileSync } from "../app-smoke.mjs";

/** A campaign whose chapter can't be read (not on Windows, where the permissions differ; not as root):
 *  1. Opening the campaign works: the other chapter is listed, the open rejects nothing.
 *  2. The workspace names the unreadable chapter folders (a whole chapter, and the map folder of another), and a warning
 *     says so once.
 *  3. The Problems view has an entry naming the chapter, its path and the system's reason.
 *  4. The files of the readable chapter open as before (control), and a chapter whose w3proj.toml can't be read still
 *     lets the campaign open. */
async function unreadableChapter(page, found) {
  if (process.platform === "win32") return;
  const fail = (what) => found.push(`unreadable chapter: ${what}`);
  const dir = join(work, "unreadable-chapter");
  rmSync(dir, { recursive: true, force: true });
  const camp = join(dir, "camp");
  const put = (p, text) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
  const locks = [];
  try {
    for (const name of ["Chapter 1.w3x", "Chapter 2.w3x", "Chapter 3.w3x", "Chapter 4.w3x"]) cpSync(FIXTURE, join(camp, "maps", name), { recursive: true });
    put(join(camp, "w3proj.toml"), readFileSync(join(FIXTURE, "w3proj.toml"), "utf8"));
    put(join(camp, "map", "war3campaign.w3f.json"), "{}");
    const lock = (p) => { chmodSync(p, 0o000); locks.push(p); };
    lock(join(camp, "maps", "Chapter 2.w3x"));
    lock(join(camp, "maps", "Chapter 3.w3x", "map"));
    lock(join(camp, "maps", "Chapter 4.w3x", "w3proj.toml"));
    let seesThrough = false;
    try { readdirSync(join(camp, "maps", "Chapter 2.w3x")); seesThrough = true; } catch { /* locked, as wanted */ }
    if (seesThrough) { console.log("  unreadable chapter: skipped (the permissions don't lock anything, as root)"); return; }
    await page.evaluate(`(() => { window.__chWarned = []; window.__chWarn = w3Workbench.notifications.show; w3Workbench.notifications.show = async (sev, m) => { window.__chWarned.push(m); }; })()`);
    await page.evaluate(`w3.editors.closeAll()`);
    const opened = await page.evaluate(`w3.workspace.open(${lit(camp)}).then(() => null, (e) => String(e?.message ?? e))`);
    if (opened) return fail(`opening the campaign failed: ${opened}`);
    await page.evaluate(`w3.workspace.filesReady().then(() => null, (e) => String(e))`);
    const files = await page.evaluate(`w3.workspace.files().map((f) => f.path)`);
    if (!files.includes("maps/Chapter 1.w3x/map/war3map.w3i.json")) fail(`the readable chapter's files aren't listed: ${files.length} files`);
    const bad = await page.evaluate(`w3.workspace.unreadable()`);
    const paths = bad.map((u) => u.path).sort();
    if (JSON.stringify(paths) !== JSON.stringify(["maps/Chapter 2.w3x", "maps/Chapter 3.w3x/map"])) fail(`unreadable folders: ${lit(bad)}`);
    if (bad.some((u) => !u.error)) fail(`an unreadable folder without a reason: ${lit(bad)}`);
    await soon(async () => (await page.evaluate(`window.__chWarned.length`)) > 0, 5000).catch(() => {});
    // The readable flat chapter is converted on the open and said so (flatProjectOpens); that message aside, one warning.
    const all = await page.evaluate(`window.__chWarned`);
    const warned = all.filter((m) => !/old single-file layout/.test(m));
    if (warned.length !== 1 || !warned[0].includes("Chapter 2.w3x")) fail(`the warning: ${lit(warned)}`);
    if (!all.some((m) => /The terrain of maps\/Chapter 1\.w3x was in the old single-file layout/.test(m)) || all.some((m) => /Chapter [234]\.w3x (keeps|was)/.test(m))) fail(`the conversion's message: ${lit(all)}`);
    const list = await page.evaluate(`w3.services.get("w3.problems").then((s) => s.run()).then((p) => p.map((x) => x.message), (e) => ["failed: " + e])`).catch(() => null);
    if (list === null) fail("the Problems check couldn't be run");
    else if (!list.some((m) => m.includes('chapter "Chapter 2.w3x"') && /can't be read/.test(m))) fail(`no Problems entry names the chapter: ${lit(list).slice(0, 400)}`);
    // The campaign's files stay usable: the folder list holds the readable chapter too.
    const folders = await page.evaluate(`w3.workspace.folders()`);
    if (!folders.includes("maps/Chapter 1.w3x/map")) fail(`folders: ${lit(folders)}`);
  } finally {
    for (const p of locks) { try { chmodSync(p, 0o755); } catch { /* gone */ } }
    await page.evaluate(`(() => { if (window.__chWarn) w3Workbench.notifications.show = window.__chWarn; window.__chWarn = null; w3.editors.closeAll(); w3.workspace.close(); })()`).catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A campaign chapter whose war3map.w3i is cut off (version 25; The Chosen Ones 1.0's Chapter 3, 325 bytes, kept raw by
 *  the unpack), taken out of the .w3n and opened as a project of its own:
 *  1. Its terrain editor opens read-only and says why up front: a line where the tool tabs would be, naming war3map.w3i.
 *  2. The tools that edit refuse with that message (objects, tileset, ground), and nothing is written; a save neither.
 *  3. A tool that only reads works (terrain_info).
 *  4. The same chapter inside a campaign project is no way round it: its terrain opens in its own project
 *     (chapterterrain.ts; inside the campaign it would read and write the campaign's files).
 *  Skipped without the .w3n (W3PROJ_CORPUS, else smoketest_maps of the main checkout). */
async function truncatedChapter(page, found) {
  const fail = (what) => found.push(`truncated chapter: ${what}`);
  const w3n = join(process.env.W3PROJ_CORPUS ?? join(mainCheckout(repo), "smoketest_maps"), "campaign", "The Chosen Ones 1.0", "The Chosen Ones 1.0.w3n");
  if (!existsSync(w3n)) { console.log(`truncated chapter: skipped, ${w3n} isn't there`); return; }
  const dir = join(work, "truncated-chapter");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const chapterMap = join(dir, "Chapter 3.w3x"), project = join(dir, "chapter"), map = join(project, "map");
  const cat = spawnSync(cli, ["cat", w3n, "Chapter 3 - The Chones Ones Campaign.w3x"], { maxBuffer: 1 << 26 });
  if (cat.status !== 0) return fail(`taking the chapter out of the .w3n: ${String(cat.stderr).trim()}`);
  writeFileSync(chapterMap, cat.stdout);
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.backend.invoke("project_unpack", { map: ${lit(chapterMap)}, dir: ${lit(project)}, allowIncomplete: false, install: ${lit(game ?? gamePath(repo))} }); })()`);
  if (!existsSync(join(map, "war3map.w3i")) || existsSync(join(map, "war3map.w3i.json"))) return fail("the chapter's war3map.w3i isn't kept raw (control: the codec can't read it)");
  const TXT = "map/war3map.w3e.txt";
  const pane = (sel) => `document.querySelector(".editor-pane:not([hidden]) ${sel}")`;
  const drawn = (what) => until(what, () => page.evaluate(`!!${pane(".model-stage canvas")}`), 60000);
  await page.evaluate(`(() => { window.__tcKept = { confirm: w3.window.confirm }; w3.window.confirm = async () => true; })()`);
  try {
    // ---- 1. Read-only, said up front ----
    await page.evaluate(`w3.workspace.open(${lit(project)})`);
    await until("the chapter project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(project)}`), 20000);
    await page.evaluate(`w3.editors.open(${lit(TXT)})`);
    await drawn("the chapter's terrain editor");
    await settled(page);
    const note = await page.evaluate(`${pane(".terrain-locked")}?.textContent ?? null`);
    if (!note || !/read-only/.test(note) || !/war3map\.w3i can't be read/.test(note)) fail(`no read-only line up front: ${lit(note)}`);
    if (await page.evaluate(`!!${pane(".terrain-tab")}`)) fail("the read-only terrain has its tool tabs");
    // ---- 2. Edits refused, nothing written ----
    const before = snapshot(map);
    const tool = mcpTool(page);
    const tileset = JSON.parse(await tool("terrain_info")).tileset;
    if (typeof tileset !== "string") fail(`terrain_info gave no tileset: ${lit(tileset)}`);
    for (const [name, args] of [
      ["place_objects", { objects: [{ id: "LTlt", x: 0, y: 0 }], ignoreRoom: true }],
      ["set_tileset", { tileset: tileset === "A" ? "L" : "A" }],
      ["sculpt_terrain", { mode: "raise", amount: 96, left: -512, bottom: -512, right: 512, top: 512 }],
    ]) {
      const err = await tool(name, args).then(() => null, (e) => String(e.message ?? e));
      if (!err || !/read-only/.test(err) || !/war3map\.w3i can't be read/.test(err)) fail(`${name} wasn't refused as read-only: ${lit(err)}`);
    }
    await settled(page);
    if (await page.evaluate(`w3.editors.isDirty(${lit(TXT)})`)) fail("the refused edits left the terrain unsaved");
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    const after = snapshot(map);
    const moved = [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k) !== after.get(k));
    if (moved.length) fail(`the read-only chapter's files changed: ${moved.join(", ")}`);
    // ---- 4. Inside its campaign the chapter's terrain isn't a way round the lock: it opens in its own project ----
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.close(); })()`);
    const camp = join(dir, "camp");
    cpSync(project, join(camp, "maps", "Chapter 3.w3x"), { recursive: true });
    writeFileSync(join(camp, "w3proj.toml"), readFileSync(join(FIXTURE, "w3proj.toml"), "utf8"));
    mkdirSync(join(camp, "map"), { recursive: true });
    writeFileSync(join(camp, "map", "war3campaign.w3f.json"), "{}");
    await page.evaluate(`w3.workspace.open(${lit(camp)})`);
    await until("the campaign", () => page.evaluate(`w3.workspace.project()?.root === ${lit(camp)}`), 20000);
    await page.evaluate(`w3.workspace.filesReady().then(() => null, () => null)`);
    await page.evaluate(`w3.editors.open(${lit(`maps/Chapter 3.w3x/${TXT}`)}, "w3.terrainViewer")`);
    const campNote = await until("the chapter's view in its campaign", () => page.evaluate(`${pane(".terrain-nested")}?.textContent ?? null`), 30000).catch(() => null);
    if (!campNote || !/Chapter 3\.w3x/.test(campNote)) fail("the chapter's terrain inside its campaign doesn't say it opens in its own project (chapterterrain.ts)");
    if (await page.evaluate(`!!${pane(".terrain-tab")}`)) fail("the chapter's terrain inside its campaign has the tool tabs of an editor");
  } finally {
    await page.evaluate(`(() => { const k = window.__tcKept; if (k) w3.window.confirm = k.confirm; delete window.__tcKept; })()`).catch(() => {});
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.close(); })()`).catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A chapter's terrain opened from its campaign project (a campaign made here: the mini map as maps/Chapter 1.w3x):
 *  1. It doesn't open as a terrain editor of the campaign, which reads the campaign's map/ (no doodads, no units) and
 *     whose save wrote the campaign's war3map.wpm, .shd and war3mapMap.blp: the view says why and offers the chapter's
 *     project; nothing of the campaign changes, a save neither.
 *  2. Its button opens the chapter's project with its terrain: the doodads and units of the chapter's files are there.
 *  3. An edit saved there lands in the chapter's terrain files; the campaign's map/ stays as it was. */
async function chapterTerrainInCampaign(page, found) {
  const fail = (what) => found.push(`chapter terrain in campaign: ${what}`);
  const dir = join(work, "chapter-terrain-campaign");
  rmSync(dir, { recursive: true, force: true });
  const camp = join(dir, "camp"), chapter = join(camp, "maps", "Chapter 1.w3x");
  cpSync(FIXTURE, chapter, { recursive: true });
  writeFileSync(join(camp, "w3proj.toml"), readFileSync(join(FIXTURE, "w3proj.toml"), "utf8"));
  mkdirSync(join(camp, "map"), { recursive: true });
  writeFileSync(join(camp, "map", "war3campaign.w3f.json"), "{}");
  // Control: the chapter has objects to show.
  const want = {
    doodads: JSON.parse(readFileSync(join(FIXTURE, "map", "war3map.doo.json"), "utf8")).doodads.length,
    units: JSON.parse(readFileSync(join(FIXTURE, "map", "war3mapUnits.doo.json"), "utf8")).units.length,
  };
  if (!want.doodads || !want.units) return fail(`the mini map has no doodads or units to show: ${lit(want)}`);
  const pane = (sel) => `document.querySelector(".editor-pane:not([hidden]) ${sel}")`;
  await page.evaluate(`(() => { window.__ctKept = { confirm: w3.window.confirm }; w3.window.confirm = async () => true; })()`);
  try {
    // ---- 1. Inside the campaign: said why, nothing written ----
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(camp)}); })()`);
    await until("the campaign", () => page.evaluate(`w3.workspace.project()?.root === ${lit(camp)}`), 20000);
    await page.evaluate(`w3.workspace.filesReady().then(() => null, () => null)`);
    await settled(page);
    const campBefore = snapshot(join(camp, "map"));
    await page.evaluate(`w3.editors.open("maps/Chapter 1.w3x/map/war3map.w3e.txt", "w3.terrainViewer")`);
    const said = await until("the chapter's view in the campaign", () => page.evaluate(`${pane(".terrain-nested")}?.textContent ?? (${pane(".model-stage canvas")} ? "(a terrain editor)" : null)`), 60000)
      .catch(() => null);
    if (!said || !/Chapter 1\.w3x/.test(said) || !/project of its own/.test(said)) fail(`the chapter's terrain in its campaign doesn't say it opens in its own project: ${lit(said)}`);
    if (await page.evaluate(`!!${pane(".model-stage canvas")}`)) fail("the chapter's terrain opened as a terrain editor of the campaign");
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    const campMid = snapshot(join(camp, "map"));
    const movedMid = [...new Set([...campBefore.keys(), ...campMid.keys()])].filter((k) => campBefore.get(k) !== campMid.get(k));
    if (movedMid.length) fail(`the campaign's map/ changed: ${movedMid.join(", ")}`);
    // ---- 2. Its button: the chapter's project, with its doodads and units ----
    await page.evaluate(`${pane(".terrain-nested-open")}?.click()`);
    await until("the chapter's project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(chapter)}`), 30000)
      .catch(() => fail("the button didn't open the chapter's project"));
    await until("the chapter's terrain editor", () => page.evaluate(`!!${pane(".model-stage canvas")}`), 60000)
      .catch(() => fail("the chapter's project opened without its terrain"));
    await settled(page);
    const got = await page.evaluate(`(async () => { const o = (await w3.services.get("w3.terrain")).placedObjects(); return o && { doodads: o.doodads?.length ?? 0, units: o.units?.length ?? 0 }; })()`);
    if (!got || got.doodads !== want.doodads || got.units !== want.units) fail(`the chapter's terrain shows ${lit(got)}, its files hold ${lit(want)}`);
    // ---- 3. An edit saved there: the chapter's files, not the campaign's ----
    const chapterBefore = snapshot(join(chapter, "map"));
    const tool = mcpTool(page);
    await tool("sculpt_terrain", { mode: "raise", amount: 96, left: -512, bottom: -512, right: 512, top: 512 }).catch((e) => fail(`the edit: ${e.message ?? e}`));
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    const chapterAfter = snapshot(join(chapter, "map"));
    const terrainMoved = [...new Set([...chapterBefore.keys(), ...chapterAfter.keys()])].filter((k) => /^terrain\/.*terrain\.txt$|^war3map\.w3e/i.test(k) && chapterBefore.get(k) !== chapterAfter.get(k));
    if (!terrainMoved.length) fail("the saved edit isn't in the chapter's terrain files");
    const campAfter = snapshot(join(camp, "map"));
    const moved = [...new Set([...campBefore.keys(), ...campAfter.keys()])].filter((k) => campBefore.get(k) !== campAfter.get(k));
    if (moved.length) fail(`saving the chapter changed the campaign's map/: ${moved.join(", ")}`);
  } finally {
    await page.evaluate(`(() => { const k = window.__ctKept; if (k) w3.window.confirm = k.confirm; delete window.__ctKept; })()`).catch(() => {});
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.close(); })()`).catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The placer's per-placement look (a chosen variation, random rotation, asymmetric random scale) and random objects
 *  (an item by level and class, a unit from a random group) by the toolbar and the Random… dialog; they round-trip
 *  through the codec and come out in the packed script. Cycle Random Groups; the campaign's Gameplay Constants and
 *  Game Interface, with its own string table, from the commands and from the Campaign Editor. */
async function placerAndCampaign(page, found) {
  try {
  const fail = (what) => found.push(`placer and campaign: ${what}`);
  // Before the map opens: the toolbar's open groups (viewCommands unfolds some) make it taller and move the view's middle.
  await resetViewSettings(page);
  const k = await heightKit(page, "Placer");
  const settings = ["terrain.placement.randomVariation", "terrain.placement.randomRotation", "terrain.placement.randomScale", "terrain.placement.autoCycleRandomGroups"];
  const doodads = () => k.doodads().filter((d) => d.id === "ARrk");
  const set = (sel, value) => page.evaluate(`(() => { const s = document.querySelector(${lit(sel)}); if (!s || s.closest("[hidden]")) return false;
    if (s.type === "checkbox") s.checked = ${lit(value)}; else s.value = ${lit(value)}; s.dispatchEvent(new Event("change")); return true; })()`);
  /** A click in the middle of the view over (x, y) (k.look waits until it's drawn there), then the app at rest. */
  const click = async (x, y) => { await k.look(x, y); await k.clickMiddle(); await settled(page); };
  try {
    // Settings an earlier check may have left (game view draws other things, the placer's choices are settings): the defaults.
    await page.evaluate(`Promise.all(${lit([...settings, "terrain.placement.scatter", "terrain.placement.preview3d"])}.map((key) => w3.settings.set(key, undefined)))`);
    // The defaults are random (rotation, symmetric scale), as a fresh World Editor's; the checks below place plain first.
    await page.evaluate(`Promise.all([w3.settings.set("terrain.placement.randomRotation", false), w3.settings.set("terrain.placement.randomScale", "off")])`);
    // Opening the Objects tab with nothing chosen shows its toolbar: the object browser didn't open over it by itself.
    // Control: Place… opens the browser (so the time waited would have shown one).
    const browser = `!!document.querySelector(".picker-overlay")`;
    const place = async (within) => {
      await k.hands.click(".terrain-group-tools button", "Place…");
      await until("the object browser from Place…", () => page.evaluate(browser), within)
        .catch(() => fail(`Place… didn't open the object browser within ${within / 1000} s (control)`));
      await page.evaluate(`document.querySelector("input.picker-search")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      await until("the object browser closed", () => page.evaluate(`!(${browser})`), 5000);
    };
    // The first time, with the object data still loading; any browser the tab opened is put away first.
    await k.tab("Objects");
    await page.evaluate(`document.querySelectorAll(".picker-overlay").forEach((e) => e.remove())`);
    await place(30000);
    // Back to the tab, nothing chosen yet. Something that must not happen: a pause as long as Place… is given below.
    const other = await page.evaluate(`[...document.querySelectorAll(".terrain-tab")].map((b) => b.textContent.trim()).find((t) => t !== "Objects")`);
    await k.tab(other);
    await k.tab("Objects");
    await sleep(1500);
    if (await page.evaluate(browser)) fail("opening the Objects tab opened the object browser over its toolbar");
    await page.evaluate(`document.querySelectorAll(".picker-overlay").forEach((e) => e.remove())`);
    await place(1500);
    // A rock (ten variations, scale 0.8–1.2, any facing), chosen in the Objects tab from one placed by a tool.
    await k.tool("place_objects", { objects: [{ id: "ARrk", x: -768, y: -768 }], ignoreRoom: true });
    await k.save();
    await k.look(-768, -768, { id: "ARrk", x: -768, y: -768 });
    await k.run("w3.terrain.selectInPalette");
    await soon(() => page.evaluate(`/Placing .*ARrk/.test(document.querySelector(".terrain-place-hint")?.textContent ?? "")`), 5000);
    const hint = await page.evaluate(`document.querySelector(".terrain-place-hint")?.textContent`);
    if (!/Placing .*ARrk/.test(hint ?? "")) return fail(`the Objects tab says "${hint}" after Select In Tool Palette`);
    // Without anything random: the first variation, facing 270, unscaled (as before).
    await click(0, 0);
    await k.save();
    const plain = doodads().find((d) => Math.abs(d.position[0]) < 64 && Math.abs(d.position[1]) < 64);
    if (!plain) return fail(`a click placed no rock (${doodads().length} rocks; ${await k.toasts()})`);
    if (plain.variation !== 0 || Math.abs(plain.angle - 4.712389) > 1e-4 || plain.scale.some((s) => s !== 1)) fail(`a plain placement is ${lit([plain.variation, plain.angle, plain.scale])}`);
    // Variation 4 (shown as 4, stored as 3), random rotation, asymmetric scale.
    const boxes = [await set(".terrain-place-variation", "3"), await set(".terrain-place-rotation input", true), await set(".terrain-place-scale", "asymmetric")];
    if (boxes.some((b) => !b)) return fail(`the placer's Variation, Random rotation and Random scale controls: ${lit(boxes)}`);
    // The choices taken (they're settings; the check below says if they aren't).
    await soon(async () => (await k.setting("terrain.placement.randomRotation")) === true && (await k.setting("terrain.placement.randomScale")) === "asymmetric", 5000);
    // The setting changed from outside (the API) with the editor open: the select follows (control: it showed the old value).
    await page.evaluate(`w3.settings.set("terrain.placement.randomScale", "z")`);
    await soon(() => page.evaluate(`document.querySelector(".terrain-place-scale")?.value === "z"`), 5000);
    const followed = await page.evaluate(`document.querySelector(".terrain-place-scale")?.value`);
    if (followed !== "z") fail(`the Random scale select shows "${followed}" after the setting was changed to "z" through the API`);
    await page.evaluate(`w3.settings.set("terrain.placement.randomScale", "asymmetric")`);
    await soon(() => page.evaluate(`document.querySelector(".terrain-place-scale")?.value === "asymmetric"`), 5000);
    await settled(page);
    await click(512, 0);
    await k.save();
    const rolled = doodads().find((d) => Math.abs(d.position[0] - 512) < 64 && Math.abs(d.position[1]) < 64);
    if (!rolled) fail("the second click placed no rock");
    else {
      if (rolled.variation !== 3) fail(`the chosen variation 4 placed variation ${rolled.variation + 1}`);
      if (Math.abs(rolled.angle - 4.712389) < 1e-4) fail("Random rotation placed a rock facing 270");
      const [x, y, z] = rolled.scale;
      if (![x, y, z].every((s) => s >= 0.8 - 1e-6 && s <= 1.2 + 1e-6) || (x === y && y === z)) fail(`asymmetric random scale placed ${lit(rolled.scale)}`);
    }
    if (await k.setting("terrain.placement.randomRotation") !== true || await k.setting("terrain.placement.randomScale") !== "asymmetric") fail("the placer's choices aren't kept as settings");
    // One undo takes the last placement back, and only that.
    const before = doodads().length;
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await k.save();
    if (doodads().length !== before - 1) fail(`one undo left ${doodads().length} of ${before} rocks`);

    // Recent: the rock just placed heads the list; with another thing chosen, taking it there places rocks again.
    const recent = () => page.evaluate(`[...document.querySelectorAll(".terrain-place-recent option")].map((o) => o.textContent)`);
    const listed = await recent();
    if (listed[0] !== "Recent…" || !/\(ARrk\)$/.test(listed[1] ?? "") || listed.length !== 2) fail(`the Recent list after placing rocks: ${lit(listed)}`);
    await k.hands.click(".terrain-group-tools button", "Start location");
    await page.evaluate(`(() => { const s = document.querySelector(".terrain-place-recent"); s.value = "0"; s.dispatchEvent(new Event("change")); })()`);
    if (!(await soon(() => page.evaluate(`/Placing .*ARrk/.test(document.querySelector(".terrain-place-hint")?.textContent ?? "")`), 5000))) fail("choosing the rock in Recent didn't take it up again");
    // Scatter stays as set (a setting).
    await page.evaluate(`[...document.querySelectorAll(".terrain-place-opt")].find((l) => l.textContent.trim() === "Scatter").querySelector("input").click()`);
    if (!(await soon(async () => (await k.setting("terrain.placement.scatter")) === true, 5000))) fail("Scatter isn't kept as a setting");
    await page.evaluate(`[...document.querySelectorAll(".terrain-place-opt")].find((l) => l.textContent.trim() === "Scatter").querySelector("input").click()`);
    await soon(async () => (await k.setting("terrain.placement.scatter")) === false, 5000);
    // The forest brush: Scatter's packed circle of size 3 places trees as the World Editor's multiple placement does
    // (15, in rows of 1, 4, 5, 4, 1; lib/terrain/forest), a second click adds none, and one undo takes them all.
    const trees = () => k.doodads().filter((d) => d.id === "LTlt");
    await k.tool("place_objects", { objects: [{ id: "LTlt", x: -1408, y: 896 }], ignoreRoom: true });
    await k.save();
    await k.look(-1408, 896, { id: "LTlt", x: -1408, y: 896 });
    await k.run("w3.terrain.selectInPalette");
    await soon(() => page.evaluate(`/Placing .*LTlt/.test(document.querySelector(".terrain-place-hint")?.textContent ?? "")`), 5000);
    const alone = trees().length;
    await page.evaluate(`[...document.querySelectorAll(".terrain-place-opt")].find((l) => l.textContent.trim() === "Scatter").querySelector("input").click()`);
    // The packed size is a slider over the World Editor's sizes 2, 3, 5 and 8 (its second stop: 3), as the other brushes'.
    if (!(await set(".terrain-place-pattern", "circle")) || !(await set(".terrain-place-forest", "1"))) fail("Scatter shows no Pattern and packed Size");
    const sizeShown = await page.evaluate(`(() => { const i = document.querySelector(".terrain-place-forest"); return [i?.type, document.querySelector(".terrain-place-forest-value")?.textContent]; })()`);
    if (lit(sizeShown) !== lit(["range", "3"]) || (await k.setting("terrain.placement.forestSize")) !== 3) fail(`the packed Size slider's second stop shows ${lit(sizeShown)}, setting ${await k.setting("terrain.placement.forestSize")}, not a range at 3`);
    await settled(page);
    // The brush's preview: with the pointer over the spot, every tree a click would place is drawn see-through, and the
    // click places exactly those; over the forest it then shows none (nothing more fits there).
    await page.evaluate(`(async () => {
      const s = await w3.services.get("w3.terrain");
      window.__ppEd = null;
      window.__ppGroup?.dispose();
      window.__ppGroup = s.registerToolGroup({ id: "smoke-previews", title: "smoke-previews", order: 998, create: (ed) => { window.__ppEd = ed; return { toolbar: document.createElement("div") }; } });
    })()`);
    const previews = () => page.evaluate(`(window.__ppEd?.drawnPreviews() ?? []).map((p) => p.x + "," + p.y).sort()`);
    const hover = async (x, y) => { await k.look(x, y); const c = await k.hands.where(".model-stage canvas"); await k.hands.mouse("mouseMoved", c.x + 1, c.y); await k.hands.mouse("mouseMoved", c.x, c.y); };
    await hover(-640, 768);
    if (!(await soon(async () => (await previews()).length === 15, 8000))) fail(`the packed brush previews ${(await previews()).length} trees over free ground, not 15`);
    const brushShowed = await previews();
    await click(-640, 768);
    await k.save();
    const forest = trees().filter((d) => Math.abs(d.position[0] + 640) < 400 && Math.abs(d.position[1] - 768) < 400);
    if (lit(forest.map((d) => d.position[0] + "," + d.position[1]).sort()) !== lit(brushShowed)) fail(`the packed brush placed trees at ${lit(forest.map((d) => d.position[0] + "," + d.position[1]).sort())}, its preview showed ${lit(brushShowed)}`);
    await hover(-640, 768);
    if (!(await soon(async () => (await previews()).length === 0, 8000))) fail(`over the forest just placed the brush still previews ${(await previews()).length} trees`);
    const middle = (i) => (Math.min(...forest.map((d) => d.position[i])) + Math.max(...forest.map((d) => d.position[i]))) / 2;
    const rows = [...new Set(forest.map((d) => d.position[1]))].sort((a, b) => b - a)
      .map((y) => [y - middle(1), forest.filter((d) => d.position[1] === y).map((d) => d.position[0] - middle(0)).sort((a, b) => a - b)]);
    const wanted = [[256, [0]], [128, [-192, -64, 64, 192]], [0, [-256, -128, 0, 128, 256]], [-128, [-192, -64, 64, 192]], [-256, [0]]];
    if (lit(rows) !== lit(wanted) || middle(0) % 64 || middle(1) % 64) fail(`a packed circle of size 3 placed ${forest.length} trees as ${lit(rows)} round ${middle(0)},${middle(1)} (${await k.toasts()})`);
    await click(-640, 768);
    await k.save();
    if (trees().length !== alone + 15) fail(`filling the same spot again left ${trees().length - alone} trees, not 15`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await k.save();
    if (trees().length !== alone) fail(`one undo after the packed brush left ${trees().length - alone} of its trees`);
    // One drag fills its path: more than one stamp's 15, no two trees on top of each other, still one undo step.
    await k.look(-640, 768);
    const from = await k.hands.where(".model-stage canvas");
    await k.hands.drag({ x: from.x - 150, y: from.y }, { x: from.x + 150, y: from.y }, 20);
    await settled(page);
    await sleep(1500);
    await k.save();
    const path = trees().filter((d) => d.position[0] !== -1408 || d.position[1] !== 896);
    const stacked = path.some((a, i) => path.slice(i + 1).some((b) => Math.abs(a.position[0] - b.position[0]) < 128 && Math.abs(a.position[1] - b.position[1]) < 128));
    console.log(`  the packed brush's drag placed ${path.length} trees`);
    if (path.length < 25 || stacked) fail(`a drag of the packed brush placed ${path.length} trees${stacked ? ", some on top of each other" : ""}`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await k.save();
    if (trees().length !== alone) fail(`one undo after the packed brush's drag left ${trees().length - alone} of its trees`);
    // A doodad without a pathing texture (Flowers): the packed circle is spaced by the model's width, not the tree's
    // 128, stands where the pointer is (no 64 grid), and a second click on the spot places all 15 again (World Editor).
    const flowers = () => k.doodads().filter((d) => d.id === "ZPfw");
    await k.tool("place_objects", { objects: [{ id: "ZPfw", x: -1408, y: 512 }], ignoreRoom: true });
    await k.save();
    await k.look(-1408, 512, { id: "ZPfw", x: -1408, y: 512 });
    await k.run("w3.terrain.selectInPalette");
    if (!(await soon(() => page.evaluate(`/Placing .*ZPfw/.test(document.querySelector(".terrain-place-hint")?.textContent ?? "")`), 5000))) fail("Select in palette didn't take up the flowers");
    else {
      await sleep(1500); // the model's size is read once the type is taken up
      await click(-600, 300);
      await k.save();
      const bed = flowers().filter((d) => Math.hypot(d.position[0] + 600, d.position[1] - 300) < 600);
      const ys = [...new Set(bed.map((d) => Math.round(d.position[1] * 100) / 100))].sort((a, b) => b - a);
      const step = ys.length === 5 ? (ys[0] - ys[4]) / 4 : 0;
      console.log(`  the packed brush placed ${bed.length} flowers, rows ${step.toFixed(2)} apart`);
      if (bed.length !== 15 || !(step > 20 && step < 127) || bed.every((d) => d.position[0] % 64 === 0 && d.position[1] % 64 === 0)) fail(`a packed circle of size 3 placed ${bed.length} flowers in ${ys.length} rows ${step.toFixed(2)} apart (${await k.toasts()})`);
      await click(-600, 300);
      await k.save();
      const twice = flowers().filter((d) => Math.hypot(d.position[0] + 600, d.position[1] - 300) < 600).length;
      if (twice !== 30) fail(`a second click on the flowers left ${twice} of them, not 30 (the pattern again, on top)`);
      await page.evaluate(`w3.commands.execute("workbench.undo")`);
      await page.evaluate(`w3.commands.execute("workbench.undo")`);
      await k.save();
      if (flowers().length !== 1) fail(`two undos after the flowers left ${flowers().length - 1} of them`);
    }
    // The loose pattern's preview: some objects under the brush, the same ones while the pointer rests.
    await set(".terrain-place-pattern", "random");
    await hover(-600, 300);
    if (!(await soon(async () => (await previews()).length > 1, 8000))) fail(`the loose brush previews ${(await previews()).length} objects over free ground`);
    await page.evaluate(`[...document.querySelectorAll(".terrain-place-opt")].find((l) => l.textContent.trim() === "Scatter").querySelector("input").click()`);
    await soon(async () => (await k.setting("terrain.placement.scatter")) === false, 5000);
    // Without Scatter: the one object a click places.
    await hover(-600, 300);
    if (!(await soon(async () => (await previews()).length === 1, 8000))) fail(`one at a time, the placer previews ${(await previews()).length} objects`);
    // Pick: the next click on a placed object takes its type (the tree's) and places nothing; Pick is then off again.
    const hintIs = (re) => soon(() => page.evaluate(`${re}.test(document.querySelector(".terrain-place-hint")?.textContent ?? "")`), 5000);
    const doodadsBefore = k.doodads().length;
    await k.hands.click(".terrain-group-tools button", "Pick");
    if (!(await hintIs("/^Pick:/"))) fail("the Pick button doesn't start picking");
    await hover(-600, 300);
    await sleep(300); // nothing is to appear: the previews stay away while picking
    if ((await previews()).length) fail(`while picking, ${(await previews()).length} previews are drawn`);
    await click(-1408, 896);
    if (!(await hintIs("/Placing .*LTlt/"))) fail(`Pick on the tree left the hint at ${lit(await page.evaluate(`document.querySelector(".terrain-place-hint")?.textContent`))}`);
    if (await page.evaluate(`document.querySelector(".terrain-place-pick")?.classList.contains("active")`)) fail("Pick stays on after it took an object");
    await k.save();
    if (k.doodads().length !== doodadsBefore) fail(`the picking click changed the doodads from ${doodadsBefore} to ${k.doodads().length}`);
    // Escape ends a pick that took nothing, and what was placed before stays chosen.
    await k.hands.click(".terrain-group-tools button", "Pick");
    await hintIs("/^Pick:/");
    await k.focusMap();
    await k.hands.key("Escape", "Escape", 27);
    if (!(await hintIs("/Placing .*LTlt/"))) fail("Escape didn't end Pick with the tree still chosen");
    await page.evaluate(`(() => { window.__ppGroup?.dispose(); window.__ppGroup = null; window.__ppEd = null; })()`);
    await k.clearToasts();
    // Place… names a doodad's tilesets, finds by them, and opens again on the tab and search it was left with.
    const openPlace = async () => {
      await k.hands.click(".terrain-group-tools button", "Place…");
      await until("the object browser", () => page.evaluate(`!!document.querySelector(".picker-overlay input.picker-search")`), 20000);
    };
    const closePlace = async () => {
      await page.evaluate(`document.querySelector("input.picker-search")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      await until("the object browser closed", () => page.evaluate(`!document.querySelector(".picker-overlay")`), 5000);
    };
    // The 3D preview is off by default; on, it shows the highlighted object's model and follows the highlight.
    await openPlace();
    if (await page.evaluate(`!!document.querySelector(".picker-preview")`)) fail("Place… has a 3D preview with the setting off");
    await closePlace();
    await page.evaluate(`w3.settings.set("terrain.placement.preview3d", true)`);
    await openPlace();
    const previewed = () => page.evaluate(`(() => { const e = document.querySelector(".picker-preview .obj-preview"); return e?.dataset.state ? JSON.parse(e.dataset.state) : null; })()`);
    // Followed through the search, which sets the highlight whatever the list's order or where the pointer rests (rows
    // beside each other can share one model): the Footman's, then the Peasant's.
    const find = (text) => page.evaluate(`(() => { const i = document.querySelector("input.picker-search"); i.value = ${lit(text)}; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await page.evaluate(`[...document.querySelectorAll(".picker-tabs button")][0].click()`);
    await until("the units tab", () => page.evaluate(`!!document.querySelector(".picker-overlay input.picker-search") && [...document.querySelectorAll(".picker-tabs button")][0].classList.contains("on")`), 20000);
    for (const [word, model] of [["hfoo footman", /Footman/i], ["hpea peasant", /Peasant/i]]) {
      await find(word);
      if (!(await soon(async () => { const st = await previewed(); return !!st?.path && st.ready && model.test(st.path); }, 30000))) fail(`the 3D preview of "${word}": ${lit(await previewed())}`);
    }
    await find("");
    await closePlace();
    await page.evaluate(`w3.settings.set("terrain.placement.preview3d", false)`);
    await openPlace();
    await page.evaluate(`[...document.querySelectorAll(".picker-tabs button")].at(-1).click()`);
    await until("the doodads", () => page.evaluate(`!!document.querySelector(".picker-overlay input.picker-search") && [...document.querySelectorAll(".picker-tabs button")].at(-1).classList.contains("on")`), 20000);
    await page.evaluate(`(() => { const i = document.querySelector("input.picker-search"); i.value = "archway ashenvale"; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    const names = await page.evaluate(`[...document.querySelectorAll(".picker-rows .picker-name")].map((e) => e.textContent)`);
    if (!names.length || !names.every((n) => n.includes(" · ")) || !names.some((n) => /Archway · .*Ashenvale/.test(n))) fail(`the doodads found for "archway ashenvale": ${lit(names.slice(0, 6))}`);
    await closePlace();
    await openPlace();
    const reopened = await page.evaluate(`({ query: document.querySelector("input.picker-search").value, tab: [...document.querySelectorAll(".picker-tabs button")].findIndex((b) => b.classList.contains("on")) })`);
    if (reopened.query !== "archway ashenvale" || reopened.tab !== 3) fail(`Place… reopened with ${lit(reopened)}, not the doodads' tab and the search`);
    await page.evaluate(`(() => { const i = document.querySelector("input.picker-search"); i.value = ""; i.dispatchEvent(new Event("input", { bubbles: true })); [...document.querySelectorAll(".picker-tabs button")][0].click(); })()`);
    await until("the units again", () => page.evaluate(`[...document.querySelectorAll(".picker-tabs button")][0]?.classList.contains("on") === true`), 20000);
    await closePlace();
    // The rock again for what follows.
    await page.evaluate(`(() => { const s = document.querySelector(".terrain-place-recent"); s.value = "0"; s.dispatchEvent(new Event("change")); })()`);
    await soon(() => page.evaluate(`/Placing .*ARrk/.test(document.querySelector(".terrain-place-hint")?.textContent ?? "")`), 5000);

    // Random objects: a group with a unit and an item position in Map Properties' random groups.
    const info = k.read("war3map.w3i.json");
    info.unitTables = [{ number: 7, name: "Smoke Group", positions: [0, 2], lines: [{ chance: 60, ids: ["hfoo", "ratc"] }, { chance: 40, ids: ["hkni", "ckng"] }] }];
    await page.evaluate(`w3.workspace.writeText("map/war3map.w3i.json", ${lit(JSON.stringify(info, null, 2))})`);
    const random = async (choose) => {
      await page.evaluate(`document.querySelector(".terrain-place-random").click()`);
      await until("the Random dialog", () => page.evaluate(`!!document.querySelector(".random-dialog")`), 10000);
      const why = await page.evaluate(`(() => { const d = document.querySelector(".random-dialog"), set = (sel, v) => { const s = d.querySelector(sel); if (s.type === "radio") s.checked = true; else s.value = v; s.dispatchEvent(new Event("change")); };
        ${choose}; d.querySelector(".newmap-buttons button.primary").click(); return document.querySelector(".random-dialog") ? "the dialog stayed open" : null; })()`);
      if (why) { await page.evaluate(`document.querySelector(".random-overlay")?.remove()`); throw new Error(why); }
      await settled(page);
    };
    // Auto Cycle Random Groups (default on) is off here: the checks below count the manual cycles from the question mark.
    if (await k.setting("terrain.placement.autoCycleRandomGroups") !== undefined && await k.setting("terrain.placement.autoCycleRandomGroups") !== true) fail("Auto Cycle Random Groups isn't on by default");
    await page.evaluate(`w3.settings.set("terrain.placement.autoCycleRandomGroups", false)`);
    await random(`set(".random-what", "item"); set(".random-by-level"); set(".random-level", "3"); set(".random-class", "1")`);
    await click(-512, 512);
    await random(`set(".random-what", "unit"); set(".random-by-group"); set(".random-group", "7"); set(".random-position", "0")`);
    await click(512, 512);
    await k.save();
    const units = k.units();
    const item = units.find((u) => u.id === "iDNR"), unit = units.find((u) => u.id === "uDNR");
    if (!item || item.randomType !== 0 || item.randomLevel !== "030000" || item.randomClass !== 1 || item.player !== 27) fail(`the random item: ${lit(item && [item.randomType, item.randomLevel, item.randomClass, item.player])}`);
    if (!unit || unit.randomType !== 1 || unit.randomGroup !== 7 || unit.randomPosition !== 0 || "randomLevel" in unit) fail(`the random unit: ${lit(unit && [unit.randomType, unit.randomGroup, unit.randomPosition, unit.randomLevel])}`);
    // They have a model (the question mark), not an unknown id.
    const warns = await page.evaluate(`[...document.querySelectorAll(".model-warn")].map((e) => e.textContent).join(" | ")`);
    if (/[ui]DNR/.test(warns)) fail(`the random objects are reported: ${warns}`);
    // The dialog's Own table (Use Custom Table): types from the object browser with their chances, placed as a random
    // unit with its own table (what Unit Properties' Random Unit tab makes afterwards). Empty, it is refused (control).
    {
      await page.evaluate(`document.querySelector(".terrain-place-random").click()`);
      await until("the Random dialog", () => page.evaluate(`!!document.querySelector(".random-dialog")`), 10000);
      const dlg = (js) => page.evaluate(`(() => { const d = document.querySelector(".random-dialog"); ${js} })()`);
      await dlg(`d.querySelector(".random-what").value = "unit"; d.querySelector(".random-what").dispatchEvent(new Event("change")); const r = d.querySelector(".random-by-table"); r.checked = true; r.dispatchEvent(new Event("change"));`);
      await dlg(`d.querySelector(".newmap-buttons button.primary").click();`);
      if (!(await page.evaluate(`!!document.querySelector(".random-dialog") && /at least one/.test(document.querySelector(".random-dialog .newmap-error")?.textContent ?? "")`))) fail("an empty own table was not refused in the Random dialog");
      const addType = async (id) => {
        await dlg(`d.querySelector(".random-add").click();`);
        await until("the object browser for the table", () => page.evaluate(`document.querySelectorAll(".picker-rows > *").length > 5`), 20000);
        // The browser opens under the dialog's overlay for a real click: typed and chosen through the page.
        await page.evaluate(`(() => { const e = document.querySelector("input.picker-search"); e.value = ${lit(id)}; e.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        const row = `[...document.querySelectorAll(".picker-rows > .picker-row")].find((r) => r.querySelector("code")?.textContent === ${lit(id)})`;
        await until(`${id} in the browser`, () => page.evaluate(`!!${row}`), 10000);
        await page.evaluate(`${row}.click()`);
        await until("the table's line", () => page.evaluate(`!document.querySelector(".picker-overlay:not(.random-overlay)") && document.querySelectorAll(".random-dialog .random-chance").length > 0`), 10000);
      };
      try {
        await addType("hfoo");
        await dlg(`const c = d.querySelector(".random-chance"); c.value = "60"; c.dispatchEvent(new Event("change"));`);
        await addType("hkni");
        const shown = await page.evaluate(`[...document.querySelectorAll(".random-dialog .random-chance")].map((e) => e.value)`);
        if (lit(shown) !== lit(["60", "40"])) fail(`the own table's chances are ${lit(shown)}, not 60 and 40 (the second takes what's left)`);
        await dlg(`d.querySelector(".newmap-buttons button.primary").click();`);
        await settled(page);
        await click(256, -512);
        await k.save();
        const own = k.units().find((u) => u.id === "uDNR" && u.randomType === 2);
        if (!own || lit(own.randomUnits.map((u) => [u.id, u.chance])) !== lit([["hfoo", 60], ["hkni", 40]])) fail(`the random unit with its own table: ${lit(own && [own.randomType, own.randomUnits])}`);
        await page.evaluate(`w3.commands.execute("workbench.undo")`);
        await settled(page);
        await k.save();
      } catch (e) {
        fail(`own table in the Random dialog: ${e.message}`);
        await page.evaluate(`document.querySelectorAll(".picker-overlay").forEach((e) => e.remove())`);
      }
    }
    // Cycle Random Groups: the group's lines, then the question mark again. The map opened on a random line (Auto Cycle
    // is on by default): go round to the question mark first.
    const normalise = async () => {
      for (let i = 0; i < 6 && await page.evaluate(`document.querySelector("canvas.model-canvas")?.dataset.randomLine`) !== "0"; i++) {
        await k.run("w3.terrain.cycleRandomGroupsNext");
        await settled(page);
      }
      await k.clearToasts();
    };
    await normalise();
    for (const want of ["line 1", "line 2", "question mark"]) {
      const err = await k.run("w3.terrain.cycleRandomGroupsNext");
      if (err) { fail(`Cycle Random Groups: ${err}`); break; }
      await soon(async () => (await k.toasts()).includes(want), 5000);
      if (!(await k.toasts()).includes(want)) { fail(`Cycle Random Groups says "${await k.toasts()}", not ${want}`); break; }
      await k.clearToasts();
      // The World Editor draws its "?" above every cycled line, a plain footman's too (we-drive 2026-11-29): group 7's
      // line 1 is hfoo, and the mark is over the unit placed at 512, 512. Back at the question mark it is one model alone.
      if (want === "line 1" || want === "question mark") {
        const at512 = () => page.evaluate(`(async () => ((await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state().unitModels ?? []).filter((m) => Math.abs(m.x - 512) < 1 && Math.abs(m.y - 512) < 1))()`);
        if (want === "line 1") await soon(async () => (await at512()).length === 2, 15000);
        else await soon(async () => (await at512()).length === 1, 15000);
        const at = await at512(), body = at.find((m) => m.picked), mark = at.find((m) => !m.picked);
        if (want === "line 1" && (!body || /RandomObject/i.test(body.model) || !mark || !/RandomObject/i.test(mark.model) || mark.z <= body.z)) fail(`a plain line (hfoo) of group 7 has no question mark above it: ${lit(at)}`);
        if (want === "question mark" && at.length !== 1) fail(`at the question mark, group 7's unit is ${at.length} models, not the one: ${lit(at)}`);
      }
    }
    if ((await page.evaluate(`w3.editors.unsavedPaths()`)).length) fail(`Cycle Random Groups left unsaved editors: ${await page.evaluate(`w3.editors.unsavedPaths()`)}`);
    // A group position that holds a random object's own id (YYU3 a random level 3 creep, YYB/ a building, YiI2 a
    // permanent item of level 2): the selection panel names it as the World Editor does while cycling (and the question
    // mark before), here for a unit and a building (the item's name is in randomplace.test.ts).
    {
      const special = k.read("war3map.w3i.json");
      special.unitTables = [...(special.unitTables ?? []), { number: 8, name: "Smoke Special", positions: [0, 1, 2], lines: [{ chance: 100, ids: ["YYU3", "YYB/", "YiI2"] }] }];
      await page.evaluate(`w3.workspace.writeText("map/war3map.w3i.json", ${lit(JSON.stringify(special, null, 2))})`);
      const panelLine = () => page.evaluate(`document.querySelector(".terrain-sel-cycle span:last-child")?.textContent ?? null`);
      const spots = [["unit", 0, -512, -512, "Random Level 3 Neutral Hostile Unit"], ["building", 1, -256, -512, "Random Neutral Passive Building"]];
      for (const [what, position, x, y] of spots) {
        await random(`set(".random-what", ${lit(what)}); set(".random-by-group"); set(".random-group", "8"); set(".random-position", ${lit(String(position))})`);
        await click(x, y);
      }
      await k.save();
      const placedSpecial = k.units().filter((u) => u.randomType === 1 && u.randomGroup === 8);
      if (placedSpecial.length !== spots.length) return fail(`group 8's objects placed: ${lit(placedSpecial.map((u) => [u.id, u.position]))}`);
      await k.tab("Select");
      await normalise();
      for (const [what, , x, y, label] of spots) {
        await k.look(x, y, { id: `${what[0]}DNR`, x, y });
        if (await panelLine() !== "the question mark") fail(`the ${what} from group 8 says "${await panelLine()}" before cycling, not the question mark`);
        await k.run("w3.terrain.cycleRandomGroupsNext");
        await soon(async () => await panelLine() === label, 5000);
        if (await panelLine() !== label) fail(`the ${what} from group 8 says "${await panelLine()}" while cycling, not ${label}`);
        // The concrete model of the pool (a creep, a neutral building) with the question mark above it, not the question mark alone.
        const modelsAt = () => page.evaluate(`(async () => ((await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state().unitModels ?? []).filter((m) => Math.abs(m.x - ${x}) < 1 && Math.abs(m.y - ${y}) < 1))()`);
        await soon(async () => (await modelsAt()).some((m) => m.picked && !/RandomObject/i.test(m.model)), 15000);
        const at = await modelsAt(), body = at.find((m) => m.picked), mark = at.find((m) => !m.picked);
        if (!body || /RandomObject/i.test(body.model)) fail(`the ${what} from group 8 is drawn as ${lit(body?.model)} while cycling, not a model of its pool`);
        else if (!mark || !/RandomObject/i.test(mark.model) || mark.z <= body.z) fail(`the ${what} from group 8 has no question mark above its model: ${lit(at)}`);
        await k.run("w3.terrain.cycleRandomGroupsNext");
        await k.run("w3.terrain.cycleRandomGroupsNext");
        await soon(async () => await panelLine() === "the question mark", 5000);
        if (await panelLine() !== "the question mark") fail(`the ${what} from group 8 says "${await panelLine()}" back at the question mark`);
      }
      // One undo step per placement; the group 7 unit placed before stays.
      for (let i = 0; i < spots.length; i++) { await page.evaluate(`w3.commands.execute("workbench.undo")`); await settled(page); }
      await k.tab("Objects");
      await normalise();
    }
    // Auto Cycle Random Groups is the editor's timer (every 3 s a random line, no input, placing has no part in
    // it): on, the drawn line (data-random-line) changes by itself; off, it stays (the control).
    const lineNow = () => page.evaluate(`document.querySelector("canvas.model-canvas")?.dataset.randomLine ?? null`);
    await page.evaluate(`w3.settings.set("terrain.placement.autoCycleRandomGroups", false)`);
    await random(`set(".random-what", "unit"); set(".random-by-group"); set(".random-group", "7"); set(".random-position", "0")`);
    await click(-512, -512);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await settled(page);
    const held = await lineNow();
    await sleep(12000);
    if (await lineNow() !== held) fail(`with Auto Cycle Random Groups off the drawn line changed from ${held} to ${await lineNow()}`);
    // --break-autocycle leaves it off here, so this check alone has to fail.
    await page.evaluate(`w3.settings.set("terrain.placement.autoCycleRandomGroups", ${!process.argv.includes("--break-autocycle")})`);
    const started = Date.now();
    await soon(async () => await lineNow() !== held, 40000);
    const now = await lineNow();
    if (now === held) fail(`with Auto Cycle Random Groups on the drawn line stayed ${held} for 40 s, without any placement`);
    else if (!/^[12]$/.test(now ?? "")) fail(`the timer put the line at ${now}, not one of the group's 2 lines`);
    else if (Date.now() - started < 1500) fail(`the line changed after ${Date.now() - started} ms, before the 3 s the timer waits`);
    await page.evaluate(`w3.settings.set("terrain.placement.autoCycleRandomGroups", false)`);
    // A random item by level is no group object: the question mark stays out of it (nothing in the map changed).
    await random(`set(".random-what", "item"); set(".random-by-level"); set(".random-level", "3"); set(".random-class", "1")`);
    await click(-512, -512);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await settled(page);
    await normalise();
    await k.save();
    // Through the codec and into the packed script.
    await k.verify(fail);
    const output = await page.evaluate(`w3.workspace.project().default_output`);
    const map = resolve(k.root, output);
    rmSync(map, { force: true });
    await page.evaluate(`void w3.commands.execute("w3.project.pack")`);
    await until("the build", () => existsSync(map), 30000).catch(() => fail("no build"));
    if (existsSync(map)) {
      // The pack done (the file is there before it is whole): the command says so once it is (and then waits on
      // that word's Reveal button, so its promise isn't waited for).
      await soon(async () => /Packed \d+ files/.test(await k.toasts()), 30000);
      const script = spawnSync(cli, ["cat", map, "war3map.j"], { maxBuffer: 1 << 28 }).stdout.toString("latin1");
      for (const line of ["set itemID = ChooseRandomItemExWithFilter( ITEM_TYPE_PERMANENT, 3, EQUIPMENT_TYPE_ANY, ITEMTAG_TYPE_ANY )", "set unitID = gg_rg_000[0]", "BlzCreateItemWithSkin( itemID,"]) {
        if (!script.includes(line)) fail(`the packed script has no "${line}"`);
      }
      if (/'[ui]DNR'/.test(script)) fail("the packed script creates a random object by its placeholder id");
    }
  } finally {
    for (const key of settings) await page.evaluate(`w3.settings.set(${lit(key)}, undefined)`);
    await page.evaluate(`w3.editors.closeAll()`);
  }

  // ---- the campaign's Gameplay Constants and Game Interface ---------------------------------
  const camp = join(work, "campaign-settings");
  rmSync(camp, { recursive: true, force: true });
  await page.evaluate(`w3.backend.invoke("project_create", { dir: ${lit(camp)}, name: "Smoke Campaign", flags: 0, maxPlayers: 0, campaign: true })`);
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(camp)}); })()`);
  await until("the campaign", () => page.evaluate(`w3.workspace.project()?.root === ${lit(camp)}`), 20000);
  const campInfo = { format: "w3proj.campaign/1", version: 3, campaignVersion: 1, editorVersion: 6116, name: "TRIGSTR_001", difficulty: "TRIGSTR_002", author: "TRIGSTR_003", description: "TRIGSTR_004",
    flags: 1, background: 0, backgroundPath: "", minimapPath: "", ambientSound: 0, ambientSoundPath: "", fogStyle: 0, fogStartZ: 0, fogEndZ: 0, fogDensity: 0, fogColor: [0, 0, 0, 0], race: 0,
    unknown3: [0, 0, 0, 0, 0, 0, 1], chapters: [], mapOrder: [] };
  const strings = "STRING 1\r\n{\r\nSmoke Campaign\r\n}\r\n\r\nSTRING 2\r\n{\r\nNormal\r\n}\r\n\r\nSTRING 3\r\n{\r\nMe\r\n}\r\n\r\nSTRING 4\r\n{\r\nWords\r\n}\r\n\r\nSTRING 9\r\n{\r\nCampaign Gold Text\r\n}\r\n";
  await page.evaluate(`(async () => {
    const root = w3.workspace.project().root, path = "map/war3campaign.w3f.json";
    await w3.workspace.writeText(path, await w3.backend.invoke("codec_canonicalize", { root, path, text: ${lit(JSON.stringify(campInfo))} }));
    await w3.workspace.writeText("map/war3campaign.wts", ${lit(strings)});
    await w3.workspace.writeText("map/war3campaignSkin.txt", "[FrameDef]\\r\\nGOLD=TRIGSTR_009\\r\\n");
    await w3.workspace.refresh();
  })()`);
  const skinBefore = readFileSync(join(camp, "map", "war3campaignSkin.txt"));
  // Gameplay Constants from the Campaign Editor's button: the campaign's file, its title says so.
  await page.evaluate(`w3.commands.execute("w3.campaign.open", "general")`);
  await until("the Campaign Editor", () => page.evaluate(`!!document.querySelector(".camp-gameplay")`), 20000).catch(() => fail("the Campaign Editor has no Gameplay Constants button"));
  await page.evaluate(`document.querySelector(".camp-gameplay")?.click()`);
  await until("the campaign's Gameplay Constants", () => page.evaluate(`w3.editors.activePath() === "map/war3campaignMisc.txt" && !!document.querySelector(".gs-row")`), 30000)
    .catch(async () => fail(`the button opened ${await page.evaluate(`w3.editors.activePath()`)}`));
  const title = await page.evaluate(`document.querySelector(".gs-toolbar strong")?.textContent`);
  if (title !== "Campaign Gameplay Constants") fail(`the editor is titled "${title}"`);
  // A value changed and saved goes into the campaign's file, nothing into a map's.
  const typed = await page.evaluate(`(() => { const row = [...document.querySelectorAll(".gs-row")].find((r) => /MaxHeroLevel/.test(r.title)); const i = row?.querySelector("input"); if (!i) return false; i.value = "12"; i.dispatchEvent(new Event("change")); return true; })()`);
  if (!typed) fail("the campaign's Gameplay Constants have no Hero Maximum Level");
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  const misc = existsSync(join(camp, "map", "war3campaignMisc.txt")) ? readFileSync(join(camp, "map", "war3campaignMisc.txt"), "utf8") : "";
  if (!/MaxHeroLevel=12/.test(misc)) fail(`war3campaignMisc.txt holds ${lit(misc)}`);
  if (existsSync(join(camp, "map", "war3mapMisc.txt"))) fail("the campaign got a war3mapMisc.txt");
  // Game Interface by its command: the text comes from war3campaign.wts; opened and closed unchanged, the file stays as it was.
  await page.evaluate(`w3.commands.execute("w3.gameInterface.open")`);
  await until("the campaign's Game Interface", () => page.evaluate(`w3.editors.activePath() === "map/war3campaignSkin.txt" && !!document.querySelector(".gs-row")`), 30000)
    .catch(async () => fail(`Game Interface opened ${await page.evaluate(`w3.editors.activePath()`)}`));
  const shown = await page.evaluate(`[...document.querySelectorAll(".gs-row.set input")].map((i) => i.value)`);
  if (!shown.includes("Campaign Gold Text")) fail(`the campaign's Game Interface shows ${lit(shown)}, not the text in war3campaign.wts`);
  await page.evaluate(`w3.editors.closeAll()`);
  // A write on closing would be a save or a workspace write, both of which settled() waits for.
  await settled(page);
  if (!readFileSync(join(camp, "map", "war3campaignSkin.txt")).equals(skinBefore)) fail("opening the campaign's Game Interface changed war3campaignSkin.txt");
  // Packed, the campaign keeps both files byte for byte.
  const w3n = join(work, "campaign-settings.w3n");
  const packed = spawnSync(cli, ["pack", camp, ...fixtureTriggerData(camp), "-o", w3n], { encoding: "utf8" });
  if (packed.status !== 0) fail(`the campaign doesn't pack: ${packed.stderr}`);
  else {
    for (const [file, want] of [["war3campaignMisc.txt", misc], ["war3campaignSkin.txt", skinBefore.toString("utf8")]]) {
      const got = spawnSync(cli, ["cat", w3n, file], { encoding: "utf8" }).stdout;
      if (got !== want) fail(`the packed campaign's ${file} is ${lit(got)}`);
    }
  }
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** The Campaign Editor's Background and Ambient Sound are named presets from the game: picking one stores its number
 *  (the file as the World Editor keeps it), saved and reopened it shows the same preset; -1 is "Custom file". */
async function campaignPresets(page, found) {
  try {
  const fail = (what) => found.push(`campaign presets: ${what}`);
  const camp = join(work, "campaign-presets");
  rmSync(camp, { recursive: true, force: true });
  await page.evaluate(`w3.backend.invoke("project_create", { dir: ${lit(camp)}, name: "Preset Campaign", flags: 0, maxPlayers: 0, campaign: true })`);
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(camp)}); })()`);
  await until("the campaign", () => page.evaluate(`w3.workspace.project()?.root === ${lit(camp)}`), 20000);
  const w3f = "map/war3campaign.w3f.json";
  const stored = () => JSON.parse(readFileSync(join(camp, "map", "war3campaign.w3f.json"), "utf8"));
  const campInfo = { format: "w3proj.campaign/1", version: 3, campaignVersion: 1, editorVersion: 6116, name: "Preset Campaign", difficulty: "Normal", author: "", description: "",
    flags: 1, background: 2, backgroundPath: "", minimapPath: "", ambientSound: 3, ambientSoundPath: "", fogStyle: 0, fogStartZ: 0, fogEndZ: 0, fogDensity: 0, fogColor: [0, 0, 0, 0], race: 0,
    unknown3: [0, 0, 0, 0, 0, 0, 1], chapters: [], mapOrder: [] };
  const writeInfo = (info) => page.evaluate(`(async () => {
    const root = w3.workspace.project().root, path = ${lit(w3f)};
    await w3.workspace.writeText(path, await w3.backend.invoke("codec_canonicalize", { root, path, text: ${lit(JSON.stringify(info))} }));
    await w3.workspace.refresh();
  })()`);
  const select = (label) => `[...document.querySelectorAll(".camp-editor label.form-row")].find((l) => l.querySelector(".form-label")?.textContent === ${lit(label)})?.querySelector("select")`;
  const open = async () => {
    await page.evaluate(`w3.commands.execute("w3.campaign.open", "screen")`);
    await until("the preset dropdowns", () => page.evaluate(`!!(${select("Background")}) && !!(${select("Sound")})`), 20000);
  };
  try {
    await writeInfo(campInfo);
    await open().catch(() => fail("the Background and Sound fields are not dropdowns"));
    const texts = (label) => page.evaluate(`[...(${select(label)}?.options ?? [])].map((o) => o.textContent)`);
    const shown = (label) => page.evaluate(`(() => { const s = ${select(label)}; return s?.options[s.selectedIndex]?.textContent; })()`);
    const bg = await texts("Background");
    if (bg[0] !== "Custom file" || bg.length < 3) fail(`Background offers ${lit(bg)}`);
    if (await shown("Background") !== bg[3]) fail(`background 2 shows ${await shown("Background")}, the third preset is ${bg[3]}`);
    // Pick another preset in both, save, reopen.
    const pick = (label, index) => page.evaluate(`(() => { const s = ${select(label)}; s.selectedIndex = ${index}; s.dispatchEvent(new Event("change", { bubbles: true })); return s.options[${index}].textContent; })()`);
    const bgName = await pick("Background", 2);
    const soundName = await pick("Sound", 0);
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    const info = stored();
    if (info.background !== 1) fail(`the second preset stored background ${info.background}, not 1`);
    if (info.ambientSound !== -1) fail(`Custom file stored sound ${info.ambientSound}, not -1`);
    await page.evaluate(`w3.editors.closeAll()`);
    await open();
    if (await shown("Background") !== bgName) fail(`reopened, the background shows ${await shown("Background")}, not ${bgName}`);
    if (await shown("Sound") !== soundName) fail(`reopened, the sound shows ${await shown("Sound")}, not ${soundName}`);
    if (await page.evaluate(`w3.editors.isDirty(${lit(w3f)})`)) fail("the reopened campaign is unsaved");
    // A number that is no preset stays and is shown as such.
    await page.evaluate(`w3.editors.closeAll()`);
    await writeInfo({ ...stored(), background: 77 });
    await open();
    if (await shown("Background") !== "Preset 77") fail(`background 77 shows ${await shown("Background")}`);
    // The campaign picture: the game's five named pictures; the stored value is the file; a file of the campaign's own is "Custom file".
    const pics = await texts("Campaign picture");
    if (pics[0] !== "Custom file" || pics.length !== 6 || pics[1] !== "Human" || pics[5] !== "Orc Campaign") fail(`Campaign picture offers ${lit(pics)}`);
    if (await shown("Campaign picture") !== "Custom file") fail(`an empty picture shows ${await shown("Campaign picture")}`);
    await pick("Campaign picture", 2);
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    if (stored().minimapPath !== "UI\\Widgets\\Glues\\Minimap-CustomCampaign-Orc") fail(`the Orc picture stored ${lit(stored().minimapPath)}`);
    await page.evaluate(`w3.editors.closeAll()`);
    await writeInfo({ ...stored(), minimapPath: "ui/widgets/glues/minimap-campaign-orc.blp" });
    await open();
    if (await shown("Campaign picture") !== "Orc Campaign") fail(`a preset in other case and extension shows ${await shown("Campaign picture")}`);
    if (await page.evaluate(`w3.editors.isDirty(${lit(w3f)})`)) fail("showing the picture made the campaign unsaved");
    await page.evaluate(`w3.editors.closeAll()`);
    await writeInfo({ ...stored(), minimapPath: "Custom\\mine.blp" });
    await open();
    if (await shown("Campaign picture") !== "Custom file") fail(`a custom picture shows ${await shown("Campaign picture")}`);
    await pick("Campaign picture", 1);
    await pick("Campaign picture", 0);
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    if (stored().minimapPath !== "") fail(`Custom file after a preset stored ${lit(stored().minimapPath)}`);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** A campaign's pack drops unused strings as the World Editor's campaign save does (map-project prunestrings.ts):
 *  war3campaign.wts keeps what the campaign's files and its chapter maps' files refer to, a chapter's war3map.wts what
 *  its own files do, each drop recorded in its own record. A reference an undo brings back to a dropped string shows the
 *  recorded text in the Object Editor at once (lib/formats/prunedstrings prunedTextsOf), not TRIGSTR_050. */
async function campaignStrings(page, found) {
  try {
  const fail = (what) => found.push(`campaign strings: ${what}`);
  const camp = join(work, "campaign-strings");
  rmSync(camp, { recursive: true, force: true });
  await page.evaluate(`w3.backend.invoke("project_create", { dir: ${lit(camp)}, name: "String Campaign", flags: 0, maxPlayers: 0, campaign: true })`);
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(camp)}); })()`);
  await until("the campaign", () => page.evaluate(`w3.workspace.project()?.root === ${lit(camp)}`), 20000);
  const block = (n, text) => `STRING ${n}\r\n{\r\n${text}\r\n}\r\n\r\n`;
  const campInfo = { format: "w3proj.campaign/1", version: 3, campaignVersion: 1, editorVersion: 6116, name: "TRIGSTR_001", difficulty: "Normal", author: "", description: "",
    flags: 1, background: 0, backgroundPath: "", minimapPath: "", ambientSound: 0, ambientSoundPath: "", fogStyle: 0, fogStartZ: 0, fogEndZ: 0, fogDensity: 0, fogColor: [0, 0, 0, 0], race: 0,
    unknown3: [0, 0, 0, 0, 0, 0, 1], chapters: [], mapOrder: [] };
  const CAMP_WTS = "map/war3campaign.wts", CH_WTS = "maps/One.w3x/map/war3map.wts";
  try {
    // 1 the campaign's name, 50 nothing, 51 only chapter One's Game Interface; the chapter's own 7 nothing, 51 itself.
    await page.evaluate(`(async () => {
      const root = w3.workspace.project().root, path = "map/war3campaign.w3f.json";
      await w3.workspace.writeText(path, await w3.backend.invoke("codec_canonicalize", { root, path, text: ${lit(JSON.stringify(campInfo))} }));
      await w3.workspace.writeText(${lit(CAMP_WTS)}, ${lit(block(1, "String Campaign") + block(50, "Campaign orphan") + block(51, "Chapter's campaign text"))});
      await w3.workspace.writeText("maps/One.w3x/map/war3mapSkin.txt", "[FrameDef]\\r\\nGOLD=TRIGSTR_051\\r\\n");
      await w3.workspace.writeText(${lit(CH_WTS)}, ${lit(block(7, "Chapter orphan") + block(51, "Chapter text"))});
      await w3.workspace.refresh();
    })()`);
    const table = (path) => readFileSync(join(camp, ...path.split("/")), "utf8");
    const nums = (path) => [...table(path).matchAll(/STRING (\d+)/g)].map((m) => Number(m[1]));
    const recorded = (dir) => { const f = join(camp, ...dir, ".w3proj", "pruned-strings.json"); return existsSync(f) ? Object.keys(JSON.parse(readFileSync(f, "utf8")).strings).map(Number) : null; };
    // The pack's preparation (what w3.project.pack does before it builds); a campaign without a script may refuse the
    // build after it, which doesn't matter here.
    const said = await page.evaluate(`w3.commands.execute("w3.project.preparePack").then(() => null, (e) => String(e))`);
    await settled(page);
    const project = await page.evaluate(`(w3Workbench.output.channels.get("Project") ?? []).slice(-6).join(" | ")`);
    if (JSON.stringify(nums(CAMP_WTS)) !== "[1,51]") fail(`war3campaign.wts after the pack holds ${lit(nums(CAMP_WTS))}, not 1 and 51 (51 only chapter One refers to); the pack said ${lit(said)}, Project: ${project}`);
    if (JSON.stringify(nums(CH_WTS)) !== "[51]") fail(`chapter One's war3map.wts after the pack holds ${lit(nums(CH_WTS))}, not 51`);
    if (JSON.stringify(recorded([])) !== "[50]") fail(`the campaign's record of drops holds ${lit(recorded([]))}`);
    if (JSON.stringify(recorded(["maps", "One.w3x"])) !== "[7]") fail(`chapter One's record of drops holds ${lit(recorded(["maps", "One.w3x"]))}`);
    // An undo brings back a campaign unit named by the dropped 50 (and, the control, one named by 60, never recorded).
    const w3u = { format: "w3proj.objects/1", version: 3, original: [], custom: ["h000:TRIGSTR_050", "h001:TRIGSTR_060"].map((s) => {
      const [id, value] = s.split(":");
      return { base: "hfoo", id, end: id, mods: [{ field: "unam", type: "string", value }] };
    }) };
    await page.evaluate(`(async () => { await w3.workspace.writeText("map/war3campaign.w3u.json", ${lit(JSON.stringify(w3u, null, 2))}); await w3.workspace.refresh(); })()`);
    await page.evaluate(`w3.editors.open("map/war3campaign.w3u.json")`);
    const ed = `[...document.querySelectorAll(".object-editor")].find((d) => d.offsetParent !== null)`;
    const rowText = (id) => page.evaluate(`[...(${ed}?.querySelectorAll(".obj-item") ?? [])].find((x) => x.querySelector("code")?.textContent === ${lit(id)})?.querySelector("span")?.textContent ?? null`);
    await until("the campaign units' rows", async () => (await rowText("h001")) !== null, 30000).catch(() => fail("the Object Editor shows no campaign units"));
    if ((await rowText("h001")) !== "TRIGSTR_060") fail(`a reference to a string never recorded shows ${lit(await rowText("h001"))} (control)`);
    if ((await rowText("h000")) !== "Campaign orphan") fail(`the unit named by the dropped string 50 shows ${lit(await rowText("h000"))}, not its recorded text`);
    // The next pack puts 50 back in the table, under its number.
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.commands.execute("w3.project.preparePack").catch(() => {})`);
    await settled(page);
    if (!table(CAMP_WTS).includes(block(50, "Campaign orphan"))) fail(`the next pack didn't restore string 50: ${lit(nums(CAMP_WTS))}`);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** A chapter map's campaign objects (war3campaign.w3u in the campaign project two folders up) outside the terrain view:
 *  the generated war3map.j has the colour only the campaign gives a unit; the chapter's Object Editor lists the campaign's
 *  objects with their names from war3campaign.wts, shows one with the campaign's values (Delete leaves the files alone; an
 *  edit of a field makes the chapter's override of it: same id and base, only the changed fields, as the World Editor
 *  does; setting fields back drops them and the empty override; war3campaign.w3u stays), and the
 *  object browser of other modules (triggers) has it with a "campaign" badge; "Edit in the Campaign…" opens the campaign
 *  project's Object Editor at it, where a rename goes into war3campaign.wts on save; a campaign colour changed meanwhile
 *  reaches the chapter's script when the chapter opens again. W3_SMOKE_CHAPTER ("campaign|maps/Chapter.w3x") also
 *  checks a real chapter's generated script for its campaign units' SetUnitColor lines against the script it has. */
async function chapterObjects(page, found) {
  try {
  const fail = (what) => found.push(`chapter objects: ${what}`);
  const dir = join(work, "chapter-objects");
  rmSync(dir, { recursive: true, force: true });
  const json = (p) => JSON.parse(readMapFile(p, "utf8"));
  const put = (p, o) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, typeof o === "string" ? o : JSON.stringify(o, null, 2)); };
  const openProject = async (root) => {
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
  };
  const run = (id, ...args) => page.evaluate(`w3.commands.execute(${[id, ...args].map((a) => JSON.stringify(a)).join(", ")}).then(() => null, (e) => String(e))`);
  await page.evaluate(`(() => { w3.window.confirm = async () => true; w3.window.askDelete = async () => true; })()`);
  await page.evaluate(`(async () => { const h = w3Workbench.host; await Promise.all(h.extensions.filter((e) => !e.disabled).map((e) => h.activate(e))); })()`);

  const camp = join(dir, "camp");
  const chapter = join(camp, "maps", "Chapter 1.w3x");
  cpSync(FIXTURE, chapter, { recursive: true });
  // The script is Studio's from the start (none there): saves and openings make it again.
  rmSync(join(chapter, "map", "war3map.j"), { force: true });
  put(join(camp, "w3proj.toml"), readFileSync(join(FIXTURE, "w3proj.toml"), "utf8"));
  put(join(camp, "map", "war3campaign.w3f.json"), {});
  const units = (colour) => ({ format: "w3proj.objects/1", version: 3, original: [], custom: [{ base: "hfoo", id: "c001", mods: [{ field: "unam", type: "string", value: "TRIGSTR_001" }, { field: "utco", type: "int", value: colour }] }] });
  put(join(camp, "map", "war3campaign.w3u.json"), units(24));
  put(join(camp, "map", "war3campaign.wts"), "STRING 1\r\n{\r\nCampaign Grunt\r\n}\r\n\r\n");
  const placed = json(join(chapter, "map", "war3mapUnits.doo.json"));
  placed.units.push({ ...placed.units[0], id: "c001", skinId: "c001", editorId: 7, position: [256, 256, 0] });
  put(join(chapter, "map", "war3mapUnits.doo.json"), placed);
  const script = () => (existsSync(join(chapter, "map", "war3map.j")) ? readFileSync(join(chapter, "map", "war3map.j"), "utf8") : "");
  const colourOf = (text, id) => new RegExp(`'${id}'[^\\n]*\\n\\s*call SetUnitColor\\( \\w+, ConvertPlayerColor\\((\\d+)\\) \\)`).exec(text)?.[1];
  try {
    await openProject(chapter);
    // ---- the map script ----
    const err = await run("w3.script.generate", { quiet: true });
    if (err) return fail(`Generate Map Script: ${err}`);
    if (colourOf(script(), "c001") !== "24") fail(`the chapter's script colours the campaign's c001 ${colourOf(script(), "c001") ?? "not at all"}, not 24`);

    // ---- the object browser (triggers' pickers, names) ----
    const name = await page.evaluate(`w3.services.get("w3.objects").then((s) => s.name("c001", ["w3u"]))`);
    if (name !== "Campaign Grunt") fail(`the object service names c001 ${lit(name)}`);
    await page.evaluate(`(() => { window.__pick = w3.services.get("w3.objects").then((s) => s.pick(document.body, { title: "Unit", kinds: ["w3u"] })); return null; })()`);
    await until("the object browser", () => page.evaluate(`!!document.querySelector(".picker-campaign")`), 20000)
      .catch(() => fail("the object browser has no campaign object"));
    await page.evaluate(`(() => { const e = [...document.querySelectorAll(".picker-campaign")].map((b) => b.parentElement).find((r) => r?.textContent.includes("c001")); e?.click(); })()`);
    const picked = await Promise.race([page.evaluate(`window.__pick.then((p) => p && p.id)`), sleep(5000).then(() => "timeout")])
      // On a failure the overlay is still open over the later steps: a mouse down on the overlay itself closes it (picker.ts).
      .finally(() => page.evaluate(`(() => { document.querySelector(".picker-overlay")?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); delete window.__pick; })()`).catch(() => {}));
    if (picked !== "c001") fail(`choosing the campaign object in the browser gave ${lit(picked)}`);

    // ---- the MCP object tools in the chapter: the campaign's objects listed, changed only in the campaign ----
    {
      const tool = mcpTool(page);
      const campaignBefore = readFileSync(join(camp, "map", "war3campaign.w3u.json"), "utf8");
      const listed = JSON.parse(await tool("list_objects", { kind: "units" }).catch((e) => JSON.stringify({ error: e.message })));
      if (!listed.items?.some((o) => o.id === "c001" && o.campaign && o.name === "Campaign Grunt")) fail(`list_objects in the chapter: ${lit(listed)}`);
      const refused = await tool("set_object_fields", { kind: "units", id: "c001", changes: [{ field: "uhpm", value: 1 }] }).then(() => null, (e) => e.message);
      if (!/campaign project/.test(refused ?? "")) fail(`set_object_fields on the campaign's c001 in the chapter: ${refused ?? "not refused"}`);
      // A chapter object a custom script trigger names: delete_object says so.
      const made = JSON.parse(await tool("create_object", { kind: "units", base: "hfoo" })).id;
      if (made === "c001") fail("create_object in the chapter took the campaign's id");
      await tool("create_script_trigger", { name: "Uses It", script: `function Trig_Uses_It_Actions takes nothing returns nothing\n  call CreateUnit( Player(0), '${made}', 0, 0, 0 )\nendfunction\n` });
      const said = await tool("delete_object", { kind: "units", id: made }).catch((e) => e.message);
      if (!/is used 1 time.*Uses It/.test(said)) fail(`delete_object of an object a script names said: ${said}`);
      if (readFileSync(join(camp, "map", "war3campaign.w3u.json"), "utf8") !== campaignBefore) fail("the MCP tools in the chapter changed war3campaign.w3u");
      for (let i = 0; i < 3; i++) await tool("undo_last_edit").catch((e) => fail(`undo_last_edit (${i + 1} of 3) in the chapter: ${e.message}`));
      const left = JSON.parse(await tool("list_objects", { kind: "units" }).catch(() => JSON.stringify({ error: "list_objects failed" })));
      if (left.error || left.items?.some((o) => o.id === made)) fail(`after the three undos the chapter still lists the object made for the test: ${lit(left.error ?? made)}`);
    }

    // ---- the campaign's Gameplay Constants under the chapter's object facts: a hero level past the game's 10 ----
    {
      const tool = mcpTool(page);
      const hero = () => tool("place_objects", { objects: [{ id: "Hpal", x: 128, y: 64, player: 1, properties: { level: 20 } }], ignoreRoom: true }).then((r) => ({ r }), (e) => ({ error: e.message }));
      await page.evaluate(`w3.editors.closeAll()`);
      await settled(page);
      const without = await hero();
      if (!without.error || !/level/i.test(without.error)) { fail(`a level 20 hero with no campaign constants (game maximum 10) wasn't refused for its level: ${lit(without)}`); if (!without.error) await tool("undo_last_edit").catch(() => {}); }
      put(join(camp, "map", "war3campaignMisc.txt"), "[Misc]\r\nMaxHeroLevel=30\r\n");
      await page.evaluate(`w3.editors.closeAll()`);
      const withIt = await hero();
      if (withIt.error) fail(`with the campaign's MaxHeroLevel=30 a level 20 hero was refused: ${withIt.error}`);
      else await tool("undo_last_edit").catch((e) => fail(`undo of the level 20 hero: ${e.message}`));
      rmSync(join(camp, "map", "war3campaignMisc.txt"), { force: true });
    }

    // ---- the chapter's Object Editor ----
    const before = readFileSync(join(camp, "map", "war3campaign.w3u.json"), "utf8");
    const openErr = await run("w3.objectEditor.open", "w3u", "c001");
    if (openErr) return fail(`opening the Object Editor at c001: ${openErr}`);
    await until("the campaign object", () => page.evaluate(`!!document.querySelector(".obj-edit-in-campaign")`), 30000)
      .catch(async () => fail(`the chapter's Object Editor doesn't show c001 as the campaign's (status: ${lit(await page.evaluate(`document.querySelector(".obj-status")?.textContent`))})`));
    const view = await page.evaluate(`(() => ({
      listed: [...document.querySelectorAll(".obj-item.obj-campaign")].map((e) => e.textContent),
      heading: document.querySelector(".obj-detail h2")?.textContent,
      inputs: document.querySelectorAll(".obj-detail .obj-table input, .obj-detail .obj-table select").length,
      colour: [...document.querySelectorAll(".obj-detail tr")].find((r) => r.querySelector("td code")?.textContent === "utco")?.querySelector("input,select")?.value,
      groups: [...document.querySelectorAll(".obj-list .obj-group > span:first-child")].map((e) => e.textContent.replace(/ \\(\\d+\\)$/, "")),
    }))()`);
    // After the standard objects and before the map's own, as the World Editor's "Campaign Units" after the standard
    // races and before "Custom Units".
    if (view.groups.join(", ") !== "Modified standard, Campaign, Custom, Standard") fail(`the chapter's Object Editor lists its groups as ${lit(view.groups)}`);
    if (!view.listed.some((t) => t.includes("c001") && t.includes("Campaign Grunt"))) fail(`the campaign group lists ${lit(view.listed)}`);
    if (view.heading !== "Campaign Grunt") fail(`the campaign object is headed ${lit(view.heading)}`);
    if (!view.inputs) fail("the campaign object has no fields to edit in the chapter");
    if (view.colour !== "24") fail(`the campaign object's team colour shows ${lit(view.colour)}, not the campaign's 24`);
    // Delete with the campaign object shown: nothing is removed, nothing changes.
    if (!(await page.evaluate(`!!document.querySelector(".obj-list")`))) fail("the Object Editor has no .obj-list to send Delete to (the check below would pass for nothing)");
    await page.evaluate(`document.querySelector(".obj-list")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }))`);
    // Delete must change nothing: time for a change that must not happen, nothing to wait for.
    await sleep(300);
    if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3u.json")`)) fail("Delete on a campaign object changed the chapter's unit data");
    await page.evaluate(`w3.editors.saveAll()`);
    if (readFileSync(join(camp, "map", "war3campaign.w3u.json"), "utf8") !== before) fail("the chapter's Object Editor changed war3campaign.w3u");
    // The control for the Delete above: the same key on a normal chapter object removes it, so that "nothing was
    // removed" means the campaign object is protected, not that the key reaches nothing.
    {
      const tool = mcpTool(page);
      const normal = JSON.parse(await tool("create_object", { kind: "units", base: "hfoo" })).id;
      const row = `[...document.querySelectorAll(".obj-item")].find((e) => e.querySelector("code")?.textContent === ${lit(normal)})`;
      const listsIt = () => page.evaluate(`!!${row}`);
      const ctlErr = await run("w3.objectEditor.open", "w3u", normal);
      if (ctlErr) fail(`opening the Object Editor at the chapter's own ${normal}: ${ctlErr}`);
      else if (!(await soon(() => page.evaluate(`[...document.querySelectorAll(".obj-item.selected")].some((e) => e.textContent.includes(${lit(normal)}))`), 20000))) fail(`the chapter's own ${normal} isn't selected in the Object Editor (control)`);
      else {
        // A click on its row selects it (the open command only shows it), as a user does before pressing Delete.
        await page.evaluate(`${row}?.click()`);
        await page.evaluate(`document.querySelector(".obj-list")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }))`);
        if (!(await soon(async () => !(await listsIt()), 10000))) fail(`Delete on the chapter's own ${normal} removed nothing (control: the Delete check above would pass for nothing)`);
      }
      // Back to the campaign object, which the next step edits.
      await run("w3.objectEditor.open", "w3u", "c001");
      await until("the campaign object again", () => page.evaluate(`!!document.querySelector(".obj-edit-in-campaign")`), 30000)
        .catch(() => fail("the Object Editor didn't return to the campaign's c001 after the control"));
      await page.evaluate(`w3.editors.saveAll()`);
    }

    // ---- Edit in the Campaign ----
    await page.evaluate(`document.querySelector(".obj-edit-in-campaign").click()`);
    await until("the campaign project", () => page.evaluate(`w3.workspace.project()?.root.replaceAll("\\\\", "/").toLowerCase() === ${lit(camp.replaceAll("\\", "/").toLowerCase())}`), 30000)
      .catch(() => fail("Edit in the Campaign didn't open the campaign project"));
    await until("the campaign's Object Editor", () => page.evaluate(`w3.editors.activePath() === "map/war3campaign.w3u.json" && [...document.querySelectorAll(".obj-item.selected")].some((e) => e.textContent.includes("c001"))`), 30000)
      .catch(async () => fail(`the campaign's Object Editor isn't open at c001 (active: ${await page.evaluate("w3.editors.activePath()")})`));
    const renamed = await run("w3.objectEditor.objectAction", "w3u", "c001", "rename", "Campaign Warrior");
    if (renamed) fail(`renaming in the campaign's Object Editor: ${renamed}`);
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    const wts = readFileSync(join(camp, "map", "war3campaign.wts"), "utf8");
    if (!wts.includes("Campaign Warrior")) fail(`the rename isn't in war3campaign.wts: ${lit(wts.slice(0, 120))}`);
    if (existsSync(join(camp, "map", "war3map.wts"))) fail("the campaign's Object Editor wrote a war3map.wts");
    if (json(join(camp, "map", "war3campaign.w3u.json")).custom[0]?.mods?.find((m) => m.field === "unam")?.value !== "TRIGSTR_001") fail("the rename changed the name's string reference");

    // ---- the MCP object tools in the campaign project: war3campaign.*, as its Object Editor ----
    {
      const tool = mcpTool(page);
      const made = await tool("create_object", { kind: "units", base: "hfoo" }).then((t) => JSON.parse(t).id, (e) => fail(`create_object in the campaign: ${e.message}`));
      if (made && !json(join(camp, "map", "war3campaign.w3u.json")).custom.some((o) => o.id === made)) fail(`create_object in the campaign project didn't add ${made} to war3campaign.w3u`);
      if (existsSync(join(camp, "map", "war3map.w3u.json"))) fail("create_object in the campaign project wrote a war3map.w3u");
      const listed = JSON.parse(await tool("list_objects", { kind: "units" }));
      if (!listed.items?.some((o) => o.id === "c001" && !o.campaign)) fail(`list_objects in the campaign project: ${lit(listed)}`);
      if (made) await tool("undo_last_edit").catch((e) => fail(`undo of create_object in the campaign: ${e.message}`));
    }

    // ---- the campaign changed meanwhile: the chapter's script follows when it opens ----
    await page.evaluate(`w3.workspace.writeText("map/war3campaign.w3u.json", ${lit(JSON.stringify(units(3)))})`);
    await openProject(chapter);
    await until("the chapter's script made again", () => colourOf(script(), "c001") === "3", 30000)
      .catch(() => fail(`after the campaign changed, the chapter's script colours c001 ${colourOf(script(), "c001") ?? "not at all"}, not 3`));

    // ---- a campaign object edited in the chapter: the first edit makes the chapter's override of it (the World Editor's:
    // same id and base, only the changed fields, measured in docs/testing/saved-data-rules.md); the campaign's file stays ----
    {
      const campaignFile = readFileSync(join(camp, "map", "war3campaign.w3u.json"), "utf8");
      const chapterUnits = join(chapter, "map", "war3map.w3u.json");
      const openErr2 = await run("w3.objectEditor.open", "w3u", "c001");
      if (openErr2) return fail(`opening the Object Editor at c001 (override): ${openErr2}`);
      const input = (field) => `[...document.querySelectorAll(".obj-detail tr")].find((r) => r.querySelector("td code")?.textContent === ${lit(field)})?.querySelector("input,select")`;
      await until("the campaign object's fields", () => page.evaluate(`!!(${input("uhpm")}) && !!document.querySelector(".obj-edit-in-campaign")`), 30000)
        .catch(() => fail("the campaign object's fields aren't editable in the chapter"));
      {
        if (await page.evaluate(`!!document.querySelector(".obj-copy-to-map")`)) fail("the old Edit a Copy in This Map button is still there");
        // Looking changed nothing.
        if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3u.json")`)) fail("showing the campaign object made the chapter's unit data dirty");
        const set = (field, value) => page.evaluate(`(() => { const i = ${input(field)}; i.focus(); i.value = ${lit(String(value))}; i.dispatchEvent(new Event("change", { bubbles: true })); })()`);
        const value = (field) => page.evaluate(`(${input(field)})?.value`);
        const hp0 = await value("uhpm"), mv0 = await value("umvs"), colour0 = await value("utco");
        if (colour0 !== "3") fail(`the campaign object's colour shows ${lit(colour0)} before the edit, not the campaign's 3`);
        const stored = () => (existsSync(chapterUnits) ? json(chapterUnits).custom.find((o) => o.id === "c001") : undefined);
        const fields = (o) => (o?.sets ? o.sets.flatMap((x) => x.mods) : o?.mods ?? []).map((m) => `${m.field}=${m.value}`).sort().join(",");
        await set("uhpm", 777);
        await page.evaluate(`w3.editors.saveAll()`);
        await settled(page);
        let mine = stored();
        if (mine?.base !== "hfoo" || fields(mine) !== "uhpm=777") fail(`the first edit of c001 in the chapter saved ${lit(mine)}, not an override of hfoo with only uhpm`);
        if ((await value("utco")) !== "3") fail(`after the edit the other fields don't read as the campaign's: colour ${lit(await value("utco"))}`);
        if (!(await page.evaluate(`[...document.querySelectorAll(".obj-item.obj-overrides")].some((e) => e.textContent.includes("c001"))`))) fail("the chapter's override of c001 isn't marked in the list");
        if (await page.evaluate(`[...document.querySelectorAll(".obj-item.obj-campaign")].some((e) => e.textContent.includes("c001"))`)) fail("c001 is still listed as the campaign's alone after the override");
        // A later edit of another field adds it; the first stays.
        await set("umvs", 333);
        await page.evaluate(`w3.editors.saveAll()`);
        await settled(page);
        mine = stored();
        if (fields(mine) !== "uhpm=777,umvs=333") fail(`a second edit made the override ${lit(fields(mine))}`);
        // Back to the campaign's / the game's values: the fields go, and with the last one the override.
        await set("uhpm", hp0);
        await page.evaluate(`w3.editors.saveAll()`);
        await settled(page);
        mine = stored();
        if (fields(mine) !== "umvs=333") fail(`after setting hit points back, the override is ${lit(fields(mine))}`);
        await set("umvs", mv0);
        await page.evaluate(`w3.editors.saveAll()`);
        await settled(page);
        if (stored()) fail(`with no field left the override is still saved: ${lit(stored())}`);
        if (!(await page.evaluate(`[...document.querySelectorAll(".obj-item.obj-campaign")].some((e) => e.textContent.includes("c001"))`))) fail("without its override c001 isn't listed as the campaign's again");
      }
      if (readFileSync(join(camp, "map", "war3campaign.w3u.json"), "utf8") !== campaignFile) fail("editing the campaign object in the chapter changed war3campaign.w3u");
    }

    // ---- Change Object Id in the campaign with a chapter map kept packed: the rename goes through for the campaign and
    // its unpacked chapter, says plainly that the packed one wasn't searched, and leaves its bytes; undo puts all back. ----
    {
      await page.evaluate(`w3.editors.closeAll()`);
      const packed = join(camp, "map", "Chapter 2.w3x");
      writeFileSync(packed, Buffer.from("made-up packed chapter, never looked into"));
      await openProject(camp);
      await page.evaluate(`(async () => { await w3.workspace.filesReady(); window.__ccKept = w3.window.showWarning; window.__ccAsked = []; w3.window.showWarning = async (m, ...a) => { window.__ccAsked.push(m); return a.includes("Change") ? "Change" : undefined; }; })()`);
      const files = () => new Map(walk(camp).filter((p) => !/[\\/](build|\.w3proj)[\\/]/.test(p)).map((p) => [p, hash(p)]));
      const before = files();
      try {
        const r = await page.evaluate(`w3.commands.execute("w3.usages.changeObjectId", "c001", "c009").then((r) => ({ r }), (e) => ({ e: String(e?.message ?? e) }))`);
        await settled(page);
        const said = await page.evaluate(`window.__ccAsked.splice(0)`);
        if (r.e || !r.r?.references) fail(`Change Object Id with a packed chapter: ${lit(r)}`);
        if (lit(r.r?.unsearched) !== lit(["map/Chapter 2.w3x"])) fail(`the packed chapter isn't named as not searched: ${lit(r.r?.unsearched)}`);
        if (said.length !== 1 || !/Not searched and not changed: map\/Chapter 2\.w3x \(a chapter map kept packed/.test(said[0])) fail(`the question doesn't say the packed chapter wasn't searched: ${lit(said)}`);
        const placedNow = JSON.parse(readFileSync(join(chapter, "map", "war3mapUnits.doo.json"), "utf8")).units.map((u) => u.id);
        if (!placedNow.includes("c009") || placedNow.includes("c001")) fail(`the unpacked chapter's placed units: ${lit(placedNow)}`);
        if (!JSON.parse(readFileSync(join(camp, "map", "war3campaign.w3u.json"), "utf8")).custom.some((o) => o.id === "c009")) fail("the campaign's own object didn't get the new id");
        const after = files();
        if (after.get(packed) !== before.get(packed)) fail("the packed chapter's bytes changed");
        await page.evaluate(`w3.commands.execute("w3.mcp.undo")`);
        await settled(page);
        const back = files();
        const differ = [...new Set([...before.keys(), ...back.keys()])].filter((p) => before.get(p) !== back.get(p));
        if (differ.length) fail(`after undoing the campaign rename these files differ: ${lit(differ)}`);
      } finally {
        await page.evaluate(`(() => { if (window.__ccKept) w3.window.showWarning = window.__ccKept; })()`).catch(() => {});
        rmSync(packed, { force: true });
      }
    }
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }

  // ---- a real chapter: its campaign units' colours as its own (the World Editor's) script has them ----
  if (process.env.W3_SMOKE_CHAPTER) {
    const [campSrc, chapterRel] = process.env.W3_SMOKE_CHAPTER.split("|");
    const real = join(dir, "real-camp");
    mkdirSync(join(real, "map"), { recursive: true });
    for (const f of readdirSync(join(campSrc, "map")).filter((n) => /^war3campaign/i.test(n))) cpSync(join(campSrc, "map", f), join(real, "map", f));
    cpSync(join(campSrc, chapterRel), join(real, chapterRel), { recursive: true });
    const realChapter = join(real, chapterRel);
    const theirs = readFileSync(join(realChapter, "map", "war3map.j"), "utf8");
    rmSync(join(realChapter, "map", "war3map.j"));
    await openProject(realChapter);
    const err = await run("w3.script.generate", { quiet: true });
    const ours = existsSync(join(realChapter, "map", "war3map.j")) ? readFileSync(join(realChapter, "map", "war3map.j"), "utf8") : "";
    // Each placed unit's type and colour: a SetUnitColor up to the next unit created belongs to the unit created last
    // (where among its lines it comes isn't compared here).
    const colours = (t) => {
      const out = [];
      let type = null;
      for (const line of t.split(/\r?\n/)) {
        const made = /^\s*set \w+ ?= ?BlzCreateUnitWithSkin\( ?p, ?'(\w{4})'/.exec(line);
        if (made) { type = made[1]; continue; }
        if (/^endfunction/.test(line)) type = null;
        const c = /^\s*call SetUnitColor\( ?\w+, ?ConvertPlayerColor\((\d+)\) ?\)/.exec(line);
        if (c && type) out.push(`${type}=${c[1]}`);
      }
      return out.sort();
    };
    const a = colours(theirs), b = colours(ours);
    const less = (x, y) => { const rest = [...y]; return x.filter((v) => { const i = rest.indexOf(v); if (i < 0) return true; rest.splice(i, 1); return false; }); };
    const missing = less(a, b), extra = less(b, a);
    console.log(`real chapter: ${a.length} SetUnitColor lines in its script, ${b.length} in Studio's, ${missing.length} missing, ${extra.length} extra`);
    if (err) fail(`real chapter: ${err}`);
    else if (missing.length || extra.length) fail(`real chapter's SetUnitColor lines differ: missing ${missing.slice(0, 5).join(", ")}; extra ${extra.slice(0, 5).join(", ")}`);
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The Campaign Editor refuses numbers a .w3f can't hold (app/src/builtin/campaign-editor/numbers.ts): Fog style typed as 1.5 or
 *  3000000000 and a density of 1e39 are refused with why, the box shows the value kept, the campaign isn't changed; 2 is taken
 *  (control, one change). */
async function campaignNumbersRefused(page, found) {
  try {
  const fail = (what) => found.push(`Campaign Editor numbers: ${what}`);
  const k = await heightKit(page, "CampRefuse");
  const camp = join(work, "campaign-refuse");
  rmSync(camp, { recursive: true, force: true });
  try {
    await page.evaluate(`w3.backend.invoke("project_create", { dir: ${lit(camp)}, name: "Refuse Campaign", flags: 0, maxPlayers: 0, campaign: true })`);
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(camp)}); })()`);
    await until("the campaign", () => page.evaluate(`w3.workspace.project()?.root === ${lit(camp)}`), 20000);
    const campInfo = { format: "w3proj.campaign/1", version: 3, campaignVersion: 1, editorVersion: 6116, name: "Refuse Campaign", difficulty: "Normal", author: "", description: "",
      flags: 1, background: 2, backgroundPath: "", minimapPath: "", ambientSound: 3, ambientSoundPath: "", fogStyle: 0, fogStartZ: 0, fogEndZ: 0, fogDensity: 0, fogColor: [0, 0, 0, 0], race: 0,
      unknown3: [0, 0, 0, 0, 0, 0, 1], chapters: [], mapOrder: [] };
    await page.evaluate(`(async () => {
      const root = w3.workspace.project().root, path = "map/war3campaign.w3f.json";
      await w3.workspace.writeText(path, await w3.backend.invoke("codec_canonicalize", { root, path, text: ${lit(JSON.stringify(campInfo))} }));
      await w3.workspace.refresh();
    })()`);
    await page.evaluate(`w3.commands.execute("w3.campaign.open", "screen")`);
    const box = (label) => `[...document.querySelectorAll(".camp-editor label.form-row")].find((l) => l.querySelector(".form-label")?.textContent === ${lit(label)})?.querySelector("input.form-num")`;
    await until("the Fog style box", () => page.evaluate(`!!(${box("Fog style")}) && !!(${box("Density")})`), 20000);
    const w3f = "map/war3campaign.w3f.json";
    const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(w3f)})`);
    const dirtyWas = await dirty();
    for (const [label, bad, want] of [["Fog style", "1.5", /Fog style must be a whole number/], ["Fog style", "3000000000", /Fog style must be a whole number/], ["Density", "1e39", /Fog density must be a number from -3\.4e38 to 3\.4e38/]]) {
      const field = box(label);
      const was = await page.evaluate(`${field}.value`);
      await k.clearToasts();
      await typeInto(page, field, bad);
      await settled(page);
      const said = await k.toasts();
      if (!want.test(said)) fail(`${label} typed as ${bad} said "${said}"`);
      if (await page.evaluate(`${field}.value`) !== was) fail(`${label} typed as ${bad} shows ${await page.evaluate(`${field}.value`)}, not the kept ${was}`);
      if (await dirty() !== dirtyWas) fail(`${label} typed as ${bad} changed the campaign`);
    }
    await typeInto(page, box("Fog style"), "2");
    await settled(page);
    if (await page.evaluate(`${box("Fog style")}.value`) !== "2" || !(await dirty())) fail("2 wasn't taken (control)");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } catch (e) { found.push(`Campaign Editor numbers: ${e.message}`); } finally { await restoreWindow(page); }
}

/** The Campaign Editor's number field keeps focus (and what was typed) after Ctrl+S, which saves the campaign file. A new
 *  campaign project stands in for a .w3n: the editor opens a campaign by its project. */
async function campaignFieldFocus(page, found) {
  const fail = (what) => found.push(`campaign number field focus: ${what}`);
  const num = ".camp-editor input.form-num";
  const state = () => page.evaluate(`(() => { const a = document.activeElement; return { num: !!a?.matches?.(".camp-editor input.form-num"), value: a?.value ?? null, dirty: w3.editors.isDirty("map/war3campaign.w3f.json") }; })()`);
  // Types a digit (7; the imported campaign has the first pass's 7 in it already, so 8 there) into the first number field, Ctrl+S, and checks focus, the typed value and a clean tab.
  const typeAndSave = async (label, digit = "7") => {
    const hands = new Hands(page);
    await until("a number field", () => page.evaluate(`!!document.querySelector(${lit(num)})`), 20000);
    await settled(page);
    await hands.click(num);
    await hands.key("a", "KeyA", 65, 2);
    await hands.type(digit);
    const typed = await state();
    if (!typed.num || typed.value !== digit) return fail(`${label}: typing into the number field: ${lit(typed)} (control)`);
    if (!typed.dirty) fail(`${label}: the campaign isn't marked as changed while a number is typed`);
    await hands.key("s", "KeyS", 83, 2);
    await settled(page);
    await sleep(500);
    const after = await state();
    if (!after.num) fail(`${label}: the number field lost focus after Ctrl+S (focus is on ${await page.evaluate(`document.activeElement?.tagName + "." + document.activeElement?.className`)})`);
    else if (after.value !== digit) fail(`${label}: the number field shows ${lit(after.value)} after Ctrl+S, not what was typed`);
    if (after.dirty) fail(`${label}: the campaign is still marked as changed after Ctrl+S`);
  };
  try {
    const camp = join(work, "campaign-focus");
    rmSync(camp, { recursive: true, force: true });
    await page.evaluate(`w3.backend.invoke("project_create", { dir: ${lit(camp)}, name: "Focus Campaign", flags: 0, maxPlayers: 0, campaign: true })`);
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(camp)}); })()`);
    await until("the campaign", () => page.evaluate(`w3.workspace.project()?.root === ${lit(camp)}`), 20000);
    const campInfo = { format: "w3proj.campaign/1", version: 3, campaignVersion: 1, editorVersion: 6116, name: "Focus Campaign", difficulty: "Normal", author: "", description: "",
      flags: 1, background: 2, backgroundPath: "", minimapPath: "", ambientSound: 3, ambientSoundPath: "", fogStyle: 0, fogStartZ: 0, fogEndZ: 0, fogDensity: 0, fogColor: [0, 0, 0, 0], race: 0,
      unknown3: [0, 0, 0, 0, 0, 0, 1], chapters: [], mapOrder: [] };
    await page.evaluate(`(async () => {
      const root = w3.workspace.project().root, path = "map/war3campaign.w3f.json";
      await w3.workspace.writeText(path, await w3.backend.invoke("codec_canonicalize", { root, path, text: ${lit(JSON.stringify(campInfo))} }));
      await w3.workspace.refresh();
    })()`);
    await page.evaluate(`w3.commands.execute("w3.campaign.open", "screen")`);
    await typeAndSave("new campaign");
    await page.evaluate(`w3.editors.closeAll()`);
    await settled(page);

    // Second pass: a .w3n opened the way the app opens it (Welcome's "Import Map or Campaign…": w3.project.importMap with
    // the file), not unpacked first, and with a chapter in it. Made small: this campaign's one chapter is the mini map,
    // packed by the CLI. A real campaign (smoketest_maps) is the same file format but its import took 50 s to 3 minutes
    // beside the gate's other steps and timed out twice in one gate: it is the third pass, only with
    // W3_SMOKE_REAL_CAMPAIGN=1.
    const one = join(work, "campaign-focus-chapters", "One.w3x"), small = join(work, "campaign-focus-small.w3n");
    mkdirSync(dirname(one), { recursive: true });
    // A copy: a pack writes the derived files into the project it packs, and the fixture stays as committed.
    const mini = join(work, "campaign-focus-chapters", "mini");
    rmSync(mini, { recursive: true, force: true });
    cpSync(FIXTURE, mini, { recursive: true });
    const chapter = spawnSync(cli, ["pack", mini, ...fixtureTriggerData(mini), "-o", one], { encoding: "utf8" });
    if (chapter.status !== 0) return fail(`the chapter map doesn't pack: ${(chapter.stdout + chapter.stderr).slice(-300)}`);
    const space = await smallCampaign(page, camp, one);
    if (space) return fail(space);
    const packedSmall = spawnSync(cli, ["pack", camp, ...fixtureTriggerData(camp), "-o", small], { encoding: "utf8" });
    if (packedSmall.status !== 0) return fail(`the campaign with a chapter doesn't pack: ${(packedSmall.stdout + packedSmall.stderr).slice(-300)}`);
    const importedSmall = await importCampaign(page, small, "campaign-focus-small");
    if (importedSmall) return fail(importedSmall);
    await page.evaluate(`w3.commands.execute("w3.campaign.open", "screen")`);
    await typeAndSave("imported .w3n with a chapter", "8");
    await page.evaluate(`w3.editors.closeAll()`);
    await settled(page);
    if (process.env.W3_SMOKE_REAL_CAMPAIGN !== "1") return;

    // Third pass: a real .w3n (smoketest_maps).
    const w3n = join(process.env.W3PROJ_CORPUS ?? join(mainCheckout(repo), "smoketest_maps"), "campaign", "Curse of the Forsaken Classic v4.0.1.w3n");
    if (!existsSync(w3n)) { console.log(`campaign number field focus: real campaign skipped, ${w3n} isn't there`); return; }
    const importedReal = await importCampaign(page, w3n, "campaign-focus-real");
    if (importedReal) return fail(importedReal);
    await page.evaluate(`w3.commands.execute("w3.campaign.open", "screen")`);
    await typeAndSave("real .w3n");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** campaignFieldFocus: the open campaign project `camp` gets the map file `one` as its chapter (the Campaign Editor's Add
 *  map, its file picker answered), saved. Null, or what went wrong. */
async function smallCampaign(page, camp, one) {
  const chapterInfo = join(camp, "maps", "One.w3x", "map", "war3map.w3i.json");
  await page.evaluate(`(() => { window.__cfKept = { pick: w3.window.pickFile }; w3.window.pickFile = async () => ${lit(one)}; })()`);
  try {
    const added = await page.evaluate(`w3.commands.execute("w3.campaign.addMap").then(() => null, (e) => String(e?.message ?? e))`);
    if (added) return `Add map: ${added}`;
  } finally {
    await page.evaluate(`w3.window.pickFile = window.__cfKept.pick`);
  }
  try {
    await until("the chapter project", () => existsSync(chapterInfo), 30000);
  } catch {
    return "Add map didn't unpack One.w3x under maps/";
  }
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  return null;
}

/** campaignFieldFocus: imports the .w3n the way Welcome's "Import Map or Campaign…" does (its folder and name questions
 *  answered) into `work`/`name`, and waits for that project to be open. Null, or what went wrong. */
async function importCampaign(page, w3n, name) {
  const dir = join(work, name);
  rmSync(dir, { recursive: true, force: true });
  await page.evaluate(`w3.editors.closeAll()`);
  await page.evaluate(`(() => { window.__cfKept = { folder: w3.window.pickFolder, input: w3.window.inputBox }; w3.window.pickFolder = async () => ${lit(work)}; w3.window.inputBox = async () => ${lit(name)}; })()`);
  try {
    // A real campaign's import: about 50 s beside the gate's other steps, and past the usual 60 s once (2026-11-28).
    const imported = await page.evaluate(`w3.commands.execute("w3.project.importMap", ${lit(w3n)}).then(() => null, (e) => String(e))`, { timeout: 180000 });
    if (imported) return `importing ${basename(w3n)}: ${imported}`;
  } finally {
    await page.evaluate(`(() => { const k = window.__cfKept; w3.window.pickFolder = k.folder; w3.window.inputBox = k.input; })()`);
  }
  try {
    await until(`the imported ${basename(w3n)}`, () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`), 120000);
  } catch (e) {
    return e.message;
  }
  return null;
}

export { campaignFieldFocus, campaignNumbersRefused, campaignPresets, campaignStrings, chapterObjects,
  chapterTerrainInCampaign, placerAndCampaign, truncatedChapter, unreadableChapter };
