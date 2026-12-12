// The app smoke test's checks of the import manager and the reloads of imported art.
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { chmodSync, cli, dirname, existsSync, game, gamePath, heightKit, installArgs, join, lit, mainCheckout,
  mapPicture, mkdirSync, pixelsApart, readdirSync, readFileSync, readMapFile, repo, restoreWindow, rmSync, settled, soon,
  spawnSync, statSync, until, work, writeFileSync } from "../app-smoke.mjs";

/** Another graphics mode opens the terrain editor again with that mode's art, camera kept: the Ogre Mauler (nogm), whose
 *  HD model is OgreMauler and Classic one Ogre, is drawn with each in turn. In the 3.0 art (DE) the Ogre Lord (nogl),
 *  whose skin entry names only an HD and a Classic model, has one (it had none: LastRefuge, the user, 2026-11-10). An
 *  editor with unsaved edits stays as it is and offers to save first; Save and Reopen does both. */
async function artModeReload(page, found) {
  try {
  const fail = (what) => found.push(`art mode reload: ${what}`);
  const k = await heightKit(page, "ArtMode");
  const original = await k.setting("game.graphicsMode");
  const setMode = (m) => page.evaluate(`w3.settings.set("game.graphicsMode", ${lit(m)})`);
  await page.evaluate(`(async () => {
    const s = await w3.services.get("w3.terrain");
    window.__artGroup?.dispose();
    window.__artEds = [];
    window.__artGroup = s.registerToolGroup({ id: "smoke-art", title: "smoke-art", order: 998, create: (ed) => { window.__artEds.push(ed); return { toolbar: document.createElement("div") }; } });
  })()`);
  const editors = () => page.evaluate(`window.__artEds.length`);
  const drawn = (id) => page.evaluate(`window.__artEds.at(-1)?.drawnUnits().find((u) => u.id === ${lit(id)})?.model ?? null`);
  const waitModel = async (what, id, re, ms = 30000) => until(what, async () => re.test((await drawn(id)) ?? ""), ms)
    .catch(async () => fail(`${what}: ${id} is drawn with ${await drawn(id)}`));
  try {
    const openedBefore = await editors();
    await setMode("hd");
    // Opened again after the mode change (when it was another): the group's editor is the newest one.
    if ((original ?? "hd") !== "hd") await until("the editor opened again in HD", async () => (await editors()) > openedBefore, 30000);
    await settled(page);
    await k.tool("place_objects", { objects: [{ id: "nogm", x: 0, y: 0, player: 1 }, { id: "nogl", x: 384, y: 0, player: 1 }], ignoreRoom: true });
    await k.save();
    await waitModel("HD's Ogre Mauler", "nogm", /OgreMauler\\OgreMauler\.mdx$/i);
    const view = `window.__artEds.at(-1)?.view()`;
    await page.evaluate(`window.__artEds.at(-1).setView({ target: [256, 128, 0], distance: 1800 })`);
    const before = await page.evaluate(view);
    const opened = await editors();
    await setMode("sd");
    await waitModel("after switching to SD, the Classic Ogre", "nogm", /\\Ogre\\Ogre\.mdx$/i);
    if ((await editors()) === opened) fail("switching to SD didn't open the terrain editor again");
    const after = await page.evaluate(view);
    if (Math.abs(after.target[0] - before.target[0]) > 1 || Math.abs(after.distance - before.distance) > 1) fail(`the camera moved with the reopen: ${lit(before)} → ${lit(after)}`);
    if ((await page.evaluate(`w3.editors.activePath()`)) !== "map/war3map.w3e.txt") fail("the terrain editor isn't the active tab after the reopen");
    // The reopen for DE waited for, as SD's above: an edit made before it lands on the editor it then replaces (seen in a
    // full run on Windows: "the editor with unsaved edits was opened again").
    const beforeDe = await editors();
    await setMode("de");
    await until("the terrain editor opened again for DE", async () => (await editors()) !== beforeDe, 20000)
      .catch(() => fail("switching to DE didn't open the terrain editor again"));
    await waitModel("DE's Ogre Lord", "nogl", /OgreLord\\OgreLord\.mdx$/i);

    // Unsaved edits: the editor stays, and says so.
    await k.clearToasts();
    const raised = await page.evaluate(`(() => {
      const ed = window.__artEds.at(-1), t = ed.terrain, i = Math.round(-t.offsetY / 128) * t.width + Math.round(-t.offsetX / 128), was = t.corners[i].height;
      t.corners[i].height = was + 64;
      return ed.commitTerrain({ corners: [i], undo: () => { t.corners[i].height = was; }, redo: () => { t.corners[i].height = was + 64; } });
    })()`);
    if (!raised) return fail("the raise was refused");
    const kept = await editors();
    await setMode("hd");
    const button = `[...document.querySelectorAll(".notifications button")].find((b) => b.textContent === "Save and Reopen")`;
    await until("the offer to save first", () => page.evaluate(`!!${button}`), 10000)
      .catch(async () => fail(`no "Save and Reopen" after switching with unsaved edits: ${await k.toasts()}`));
    if ((await editors()) !== kept) fail("the editor with unsaved edits was opened again (its edits gone)");
    if (!(await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`))) fail("the unsaved edits are gone after the mode change");
    if (/OgreMauler/i.test((await drawn("nogm")) ?? "")) fail("the editor with unsaved edits changed its art");
    await page.evaluate(`${button}?.click()`);
    await waitModel("after Save and Reopen, HD's Ogre Mauler", "nogm", /OgreMauler\\OgreMauler\.mdx$/i);
    if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("still unsaved after Save and Reopen");
  } finally {
    await page.evaluate(`window.__artGroup?.dispose(); window.__artGroup = null; window.__artEds = null;`);
    await setMode(original);
  }
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** An imported model overwritten on disk by another program (the window comes back, the app sees the file changed): the
 *  terrain view draws the new model, live. A focus with nothing changed leaves the drawing as it was (control). */
async function importArtReload(page, found) {
  try {
  const fail = (what) => found.push(`import art reload: ${what}`);
  const k = await heightKit(page, "ImportArtReload");
  const MODEL = "map/war3mapimported/artreload.mdx";
  const file = join(k.root, "map", "war3mapimported", "artreload.mdx");
  const readGame = (p) => page.evaluate(`w3.game.read(${lit(p)}).then((b) => { let t = ""; for (let i = 0; i < b.length; i += 8192) t += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(t); })`).then((b64) => Buffer.from(b64, "base64"));
  const footman = await readGame("Units\\Human\\Footman\\Footman.mdx"), other = await readGame("Units\\Human\\Peasant\\Peasant.mdx");
  mkdirSync(dirname(file), { recursive: true });
  await page.evaluate(`window.__artReloadGroup?.dispose()`);
  try {
    await page.evaluate(`w3.workspace.writeBytes(${lit(MODEL)}, Uint8Array.from(atob(${lit(footman.toString("base64"))}), (c) => c.charCodeAt(0)))`);
    const id = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Art Reload" })).id;
    await k.tool("set_object_fields", { kind: "units", id, changes: [{ field: "umdl", value: "war3mapImported\\ArtReload.mdl" }] });
    await k.tool("place_objects", { objects: [{ id, x: 0, y: 0, player: 1 }], ignoreRoom: true });
    await k.save();
    await page.evaluate(`(async () => {
      const s = await w3.services.get("w3.terrain");
      window.__artReloadGroup = s.registerToolGroup({ id: "smoke-art-reload", title: "smoke-art-reload", order: 998, create: (ed) => { window.__artReloadEd = ed; return { toolbar: document.createElement("div") }; } });
    })()`);
    const radius = () => page.evaluate(`window.__artReloadEd?.drawnUnits().find((u) => u.id === ${lit(id)})?.radius ?? null`);
    if (!(await soon(async () => (await radius()) !== null, 30000))) return fail("the unit with the imported model isn't drawn");
    const was = await radius();
    const focus = async () => { await page.evaluate(`window.dispatchEvent(new Event("focus"))`); await settled(page); };
    await focus();
    await new Promise((r) => setTimeout(r, 1500));
    if ((await radius()) !== was) fail("a focus with no file changed changed the drawing (control)");
    // Another program overwrites the model (a later time, so the change shows).
    await new Promise((r) => setTimeout(r, 1100));
    writeFileSync(file, other);
    await focus();
    if (!(await soon(async () => { const r = await radius(); return r !== null && Math.abs(r - was) > 0.01; }, 20000))) fail(`the view still draws the old model after the file was overwritten outside (radius ${await radius()}, was ${was})`);
    // The same with an unsaved terrain edit: the art follows, the edit and its undo stay.
    const now = await radius();
    const height = () => page.evaluate(`(() => { const t = window.__artReloadEd.terrain, i = Math.round(-t.offsetY / 128) * t.width + Math.round(-t.offsetX / 128); return t.corners[i].height; })()`);
    const h0 = await height();
    const raised = await page.evaluate(`(() => {
      const ed = window.__artReloadEd, t = ed.terrain, i = Math.round(-t.offsetY / 128) * t.width + Math.round(-t.offsetX / 128), was = t.corners[i].height;
      t.corners[i].height = was + 64;
      return ed.commitTerrain({ corners: [i], undo: () => { t.corners[i].height = was; }, redo: () => { t.corners[i].height = was + 64; } });
    })()`);
    if (!raised) return fail("the raise was refused");
    await settled(page);
    if (!(await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`))) return fail("the raise left the tab clean (control)");
    await new Promise((r) => setTimeout(r, 1100));
    writeFileSync(file, footman);
    await focus();
    if (!(await soon(async () => { const r = await radius(); return r !== null && Math.abs(r - now) > 0.01; }, 20000))) fail(`a terrain tab with unsaved edits still draws the old model after the overwrite (radius ${await radius()}, was ${now})`);
    if (!(await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`))) fail("the unsaved edit is gone after the art reload");
    if ((await height()) !== h0 + 64) fail("the unsaved edit was undone or replaced by the art reload");
    await page.evaluate(`w3.commands.execute("workbench.undo")`); await settled(page);
    if ((await height()) !== h0) fail("undo after the art reload didn't take the edit back");
  } finally {
    await page.evaluate(`window.__artReloadGroup?.dispose(); window.__artReloadGroup = null; window.__artReloadEd = null;`);
  }
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** Change path in the Import Manager on an imported model that is open in a tab: the tab follows to the new path (path,
 *  title, the model read again from there), and undo takes it back. */
async function importPathTab(page, found) {
  try {
  const fail = (what) => found.push(`import path tab: ${what}`);
  const k = await heightKit(page, "ImportPathTab");
  const OLD = "war3mapImported\\PathTabA.mdx", NEW = "Moved\\PathTabB.mdx";
  const oldFile = "map/war3mapImported/PathTabA.mdx", newFile = "map/Moved/PathTabB.mdx";
  const footman = await page.evaluate(`w3.game.read("Units\\\\Human\\\\Footman\\\\Footman.mdx").then((b) => { let t = ""; for (let i = 0; i < b.length; i += 8192) t += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(t); })`);
  await page.evaluate(`(async () => {
    await w3.workspace.writeBytes(${lit(oldFile)}, Uint8Array.from(atob(${lit(footman)}), (c) => c.charCodeAt(0)));
    await w3.workspace.writeText("map/war3map.imp.json", ${lit(JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [{ flags: 21, path: OLD }] }))});
    await w3.workspace.refresh();
    await w3.editors.open(${lit(oldFile)});
  })()`);
  const tabs = () => page.evaluate(`w3.editors.openPaths().filter((p) => /PathTab/i.test(p))`);
  const labels = () => page.evaluate(`[...document.querySelectorAll(".tab-label")].map((l) => l.textContent).filter((t) => /PathTab/i.test(t))`);
  if (!(await soon(async () => (await tabs()).includes(oldFile), 20000))) return fail("the imported model doesn't open in a tab");
  // The command is there once the Import Manager has been opened.
  await page.evaluate(`w3.commands.execute("w3.imports.open")`);
  await settled(page);
  const r = await page.evaluate(`w3.commands.execute("w3.imports.renamePath", ${lit(OLD)}, ${lit(NEW)}).then(() => null, (e) => String(e))`);
  if (r) return fail(`Change path failed: ${r}`);
  if (!(await soon(async () => (await tabs()).join() === newFile, 20000))) return fail(`after Change path the model tabs are ${lit(await tabs())}, not ${newFile}`);
  if (!(await labels()).every((t) => /PathTabB/i.test(t)) || !(await labels()).length) fail(`the tab title after Change path is ${lit(await labels())}`);
  if (await page.evaluate(`w3.editors.activePath()`) !== newFile) fail("the model at the new path isn't the active tab");
  // Undo, from the Import Manager.
  await page.evaluate(`w3.commands.execute("w3.imports.open")`);
  await settled(page);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  if (!(await soon(async () => (await tabs()).join() === oldFile, 20000))) fail(`after undo the model tabs are ${lit(await tabs())}, not ${oldFile}`);
  else if (!(await labels()).every((t) => /PathTabA/i.test(t))) fail(`the tab title after undo is ${lit(await labels())}`);
  await page.evaluate(`w3.editors.closeAll()`);
  await k.save();
  } finally {
    await restoreWindow(page);
  }
}

/** Change path on an imported model moves the textures it names in its old folder that nothing else uses, when asked
 *  ("Move textures"): the files, the list entries and the model's own texture names follow, a texture a second model
 *  names stays, and one undo takes it all back. The model is MDL text (the Import Manager reads its texture list). */
async function importTextureMove(page, found) {
  try {
  const fail = (what) => found.push(`import texture move: ${what}`);
  const k = await heightKit(page, "ImportTextureMove");
  const dir = "map/war3mapImported/", moved = "map/war3mapImported/Moved/";
  const mdl = (...tex) => `Version {\n\tFormatVersion 1000,\n}\nModel "M" {\n\tNumGeosets 0,\n}\nTextures ${tex.length} {\n${tex.map((t) => `\tBitmap { Image "${t}", }\n`).join("")}}\n`;
  const entries = ["TmHero.mdl", "TmOther.mdl", "TmOwn.dds", "TmShared.dds"].map((n) => ({ flags: 21, path: `war3mapImported\\${n}` }));
  await page.evaluate(`(async () => {
    await w3.workspace.writeText(${lit(dir + "TmHero.mdl")}, ${lit(mdl("war3mapImported\\TmOwn.dds", "war3mapImported\\TmShared.dds"))});
    await w3.workspace.writeText(${lit(dir + "TmOther.mdl")}, ${lit(mdl("war3mapImported\\TmShared.dds"))});
    await w3.workspace.writeText(${lit(dir + "TmOwn.dds")}, "own");
    await w3.workspace.writeText(${lit(dir + "TmShared.dds")}, "shared");
    await w3.workspace.writeText("map/war3map.imp.json", ${lit(JSON.stringify({ format: "w3proj.imports/1", version: 1, files: entries }))});
    await w3.workspace.refresh();
    window.__tmKept = w3.window.showInfo; window.__tmAsked = [];
    w3.window.showInfo = async (m, ...actions) => { window.__tmAsked.push(m); return actions.includes("Move textures") ? "Move textures" : actions.includes("Update references") ? "Update references" : undefined; };
  })()`);
  const listed = () => { try { return k.read("war3map.imp.json").files.map((f) => f.path).sort(); } catch { return null; } };
  const has = (p) => existsSync(join(k.root, ...p.split("/")));
  try {
    await page.evaluate(`w3.commands.execute("w3.imports.open")`);
    await settled(page);
    const r = await page.evaluate(`w3.commands.execute("w3.imports.renamePath", "war3mapImported\\\\TmHero.mdl", "war3mapImported\\\\Moved\\\\TmHero.mdl").then(() => null, (e) => String(e))`);
    if (r) return fail(`Change path failed: ${r}`);
    if (!(await soon(() => has(moved + "TmOwn.dds") && !has(dir + "TmOwn.dds"), 20000))) return fail(`the texture only this model names didn't follow it (asked ${lit(await page.evaluate("window.__tmAsked"))})`);
    if (!has(dir + "TmShared.dds") || has(moved + "TmShared.dds")) fail("a texture a second model names moved with the first");
    const want = ["war3mapImported\\Moved\\TmHero.mdl", "war3mapImported\\Moved\\TmOwn.dds", "war3mapImported\\TmOther.mdl", "war3mapImported\\TmShared.dds"].sort();
    if (!(await soon(() => JSON.stringify(listed()) === JSON.stringify(want), 10000))) fail(`the list holds ${lit(listed())}, not ${lit(want)}`);
    const text = await page.evaluate(`w3.workspace.readText(${lit(moved + "TmHero.mdl")})`);
    if (!text.includes("war3mapImported\\Moved\\TmOwn.dds") || !text.includes("war3mapImported\\TmShared.dds") || text.includes("war3mapImported\\TmOwn.dds")) fail(`the moved model's texture names: ${lit(text)}`);
    const asked = await page.evaluate("window.__tmAsked");
    if (asked.length !== 2 || !/1 texture .*TmOwn\.dds/.test(asked[0])) fail(`the questions were ${lit(asked)}`);
    // One undo takes the model and its texture back, with the model's text as it was.
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    if (!(await soon(() => has(dir + "TmOwn.dds") && has(dir + "TmHero.mdl") && !has(moved + "TmOwn.dds") && !has(moved + "TmHero.mdl"), 20000))) return fail("undo left the files moved");
    // The list is written after the files move back: waited for too.
    await soon(() => JSON.stringify(listed()) === JSON.stringify(entries.map((e) => e.path).sort()), 20000);
    if (JSON.stringify(listed()) !== JSON.stringify(entries.map((e) => e.path).sort())) fail(`undo left the list ${lit(listed())}`);
    if ((await page.evaluate(`w3.workspace.readText(${lit(dir + "TmHero.mdl")})`)) !== mdl("war3mapImported\\TmOwn.dds", "war3mapImported\\TmShared.dds")) fail("undo didn't give the model its texture names back");
  } finally {
    await page.evaluate(`(() => { if (window.__tmKept) w3.window.showInfo = window.__tmKept; })()`);
    await page.evaluate(`w3.editors.closeAll()`);
  }
  await k.save();
  } finally {
    await restoreWindow(page);
  }
}

/** The Import Manager sorts by a column (click again reverses) and filters by mode and type, with the count out of all,
 *  without touching the saved list; PNG and JPEG imports open in the Texture Viewer with their size. */
async function importSortImages(page, found) {
  try {
  const fail = (what) => found.push(`import sort and images: ${what}`);
  const k = await heightKit(page, "ImportSortImages");
  const files = { png: "map/war3mapImported/Pic.png", jpg: "map/war3mapImported/Photo.jpg", big: "map/war3mapImported/Big.txt", small: "map/war3mapImported/Small.txt", hd: "map/_HD.w3mod/war3mapImported/Small.txt" };
  const entries = ["war3mapImported\\Pic.png", "war3mapImported\\Photo.jpg", "war3mapImported\\Big.txt", "war3mapImported\\Small.txt", "_HD.w3mod\\war3mapImported\\Small.txt"].map((path) => ({ flags: 21, path }));
  const listText = JSON.stringify({ format: "w3proj.imports/1", version: 1, files: entries });
  await page.evaluate(`(async () => {
    const make = async (type) => {
      const c = document.createElement("canvas"); c.width = 4; c.height = 3;
      const g = c.getContext("2d"); g.fillStyle = "#c33"; g.fillRect(0, 0, 4, 3);
      return new Uint8Array(await (await new Promise((r) => c.toBlob(r, type))).arrayBuffer());
    };
    await w3.workspace.writeBytes(${lit(files.png)}, await make("image/png"));
    await w3.workspace.writeBytes(${lit(files.jpg)}, await make("image/jpeg"));
    await w3.workspace.writeText(${lit(files.big)}, "x".repeat(100000));
    await w3.workspace.writeText(${lit(files.small)}, "y".repeat(10));
    await w3.workspace.writeText(${lit(files.hd)}, "z".repeat(20));
    await w3.workspace.writeText("map/war3map.imp.json", ${lit(listText)});
    await w3.workspace.refresh();
  })()`);
  // PNG and JPEG open in the Texture Viewer with their format and size.
  for (const [f, fmt] of [[files.png, "PNG"], [files.jpg, "JPEG"]]) {
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.editors.open(${lit(f)})`);
    const bar = () => page.evaluate(`document.querySelector(".tex-toolbar")?.textContent ?? ""`);
    if (!(await soon(async () => (await bar()).includes(fmt), 20000))) { fail(`${f} doesn't open in the Texture Viewer (toolbar "${await bar()}")`); continue; }
    if (!/4×3 · 1 mip · /.test(await bar())) fail(`${f}: the toolbar shows "${await bar()}", not its size`);
    if (!(await page.evaluate(`document.querySelector(".tex-canvas")?.width === 4`))) fail(`${f}: the canvas isn't the image`);
  }
  await page.evaluate(`w3.commands.execute("w3.imports.open")`);
  await settled(page);
  const rows = () => page.evaluate(`[...document.querySelectorAll(".imp-row .imp-path")].map((t) => t.firstChild.textContent.trim())`);
  if (!(await soon(async () => (await rows()).length === 4, 20000))) return fail(`the list shows ${lit(await rows())}, not 4 rows`);
  const listOnDisk = () => k.read("war3map.imp.json");
  const before = JSON.stringify(await listOnDisk());
  const click = (n) => page.evaluate(`document.querySelectorAll(".imp-sort")[${n}].click()`);
  const names = async () => (await rows()).map((r) => r.split("\\").pop());
  await click(2);
  let got = (await names()).join();
  if ((await names())[3] !== "Big.txt") fail(`sorted by size: ${got}`);
  await click(2);
  if ((await names())[0] !== "Big.txt") fail(`size sorted again doesn't reverse: ${(await names()).join()}`);
  await click(0);
  if ((await names()).join() !== ["Big.txt", "Photo.jpg", "Pic.png", "Small.txt"].join()) fail(`sorted by path: ${(await names()).join()}`);
  await click(1);
  if (!/\.txt$/.test((await names())[3]) || !/\.(png|jpg)$/.test((await names())[0])) fail(`sorted by type: ${(await names()).join()}`);
  const choose = (cls, v) => page.evaluate(`(() => { const s = document.querySelector(${lit(cls)}); s.value = ${lit(v)}; s.dispatchEvent(new Event("change")); })()`);
  await page.evaluate(`window.__impRow = [...document.querySelectorAll(".imp-row")].find((r) => /Big\\.txt/.test(r.textContent))`);
  await choose(".imp-filter-mode", "reforged");
  if ((await names()).join() !== "Small.txt") fail(`the HD filter shows ${(await names()).join()}`);
  const count = () => page.evaluate(`document.querySelector(".imp-count")?.textContent ?? ""`);
  if (!/^2 of 5 imported · .* of /.test(await count())) fail(`the count line is "${await count()}"`);
  await choose(".imp-filter-mode", "");
  // A row the filter hid was kept: widening the filter puts the same row back, it isn't built again.
  if (!(await page.evaluate(`document.contains(window.__impRow) && [...document.querySelectorAll(".imp-row")].includes(window.__impRow)`))) fail("widening the filter built the hidden row again");
  // A key in the search box redraws the rows only: the box stays the same element (it keeps the focus and the IME).
  await page.evaluate(`window.__impSearch = document.querySelector(".imp-search")`);
  await page.evaluate(`(() => { const s = document.querySelector(".imp-search"); s.value = "small"; s.dispatchEvent(new Event("input")); return new Promise((r) => setTimeout(r, 400)); })()`);
  if ((await rows()).length !== 1) fail(`the search "small" shows ${(await rows()).length} rows`);
  if (!(await page.evaluate(`document.querySelector(".imp-search") === window.__impSearch`))) fail("a key in the search box replaced the box");
  await page.evaluate(`(() => { const s = document.querySelector(".imp-search"); s.value = ""; s.dispatchEvent(new Event("input")); return new Promise((r) => setTimeout(r, 400)); })()`);
  if ((await rows()).length !== 4) fail("clearing the search doesn't show all rows");
  await choose(".imp-filter-type", "Image");
  if ((await rows()).length !== 2 || !/^2 of 5 /.test(await count())) fail(`the Image filter shows ${(await rows()).length} rows, count "${await count()}"`);
  await choose(".imp-filter-type", "");
  if (/ of /.test(await count())) fail(`without a filter the count line is "${await count()}"`);
  if (JSON.stringify(await listOnDisk()) !== before) fail("sorting and filtering changed the saved list");
  await page.evaluate(`w3.editors.closeAll()`);
  await k.save();
  if (JSON.stringify(await listOnDisk()) !== before) fail("the list on disk changed after a save");
  } finally {
    await restoreWindow(page);
  }
}

/** The Import Manager's list writes, one at a time: two "Add to list" clicks whose writes would overlap (the list's
 *  canonicalize held back, the later one let through first) end with the file holding both entries in click order, and
 *  the tab stays dirty after the first write lands while the second entry isn't written yet. */
async function importWriteOrder(page, found) {
  try {
  const fail = (what) => found.push(`import write order: ${what}`);
  const k = await heightKit(page, "ImportWriteOrder");
  const IMP = "map/war3map.imp.json", A = "war3mapImported\\OrderA.txt", B = "war3mapImported\\OrderB.txt";
  const listed = () => { try { return k.read("war3map.imp.json").files.map((f) => f.path); } catch { return null; } };
  const held = () => page.evaluate(`window.__ordHeld.length`);
  const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(IMP)})`);
  /** Lets the newest held write through: a first write slower than the one after it. */
  const releaseNewest = () => page.evaluate(`window.__ordHeld.pop()?.()`);
  await page.evaluate(`(async () => {
    await w3.workspace.writeText("map/war3mapImported/OrderA.txt", "a");
    await w3.workspace.writeText("map/war3mapImported/OrderB.txt", "b");
    await w3.workspace.writeText(${lit(IMP)}, ${lit(JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [] }))});
    await w3.workspace.refresh();
  })()`);
  try {
    await page.evaluate(`w3.commands.execute("w3.imports.open")`);
    const buttons = `[...document.querySelectorAll(".imp-editor:not([hidden]) .imp-unlisted-row")].filter((r) => /Order[AB]\\.txt/.test(r.textContent))`;
    if (!(await soon(() => page.evaluate(`${buttons}.length === 2`), 20000))) return fail("the Import Manager doesn't show the two files as unlisted");
    await settled(page);
    // The list's canonicalize (the step before its write) waits until let through.
    await page.evaluate(`(() => {
      window.__ordKept = w3.backend.invoke;
      window.__ordHeld = [];
      w3.backend.invoke = (cmd, args) => cmd === "codec_canonicalize" && /war3map\\.imp\\.json$/i.test(args?.path ?? "")
        ? new Promise((res, rej) => window.__ordHeld.push(() => window.__ordKept(cmd, args).then(res, rej)))
        : window.__ordKept(cmd, args);
    })()`);
    const add = (name) => page.evaluate(`(() => { const b = ${buttons}.find((r) => r.textContent.includes(${lit(name)}))?.querySelector("button"); if (!b) return false; b.click(); return true; })()`);
    if (!(await add("OrderA.txt"))) return fail("no Add to list button for OrderA.txt");
    // The first write has taken its list (only A) and is on its way when B is added.
    if (!(await soon(async () => (await held()) >= 1, 10000))) return fail("no list write started");
    if (!(await add("OrderB.txt"))) return fail("no Add to list button for OrderB.txt");
    // A second write that would overlap has time to start.
    await new Promise((r) => setTimeout(r, 500));
    if (!(await dirty())) fail("the tab isn't dirty while the list is being written");
    await releaseNewest();
    if (!(await soon(async () => (listed()?.length ?? 0) >= 1, 10000))) return fail(`no write landed: the list holds ${lit(listed())}`);
    await settled(page);
    if (JSON.stringify(listed()) === JSON.stringify([A]) && !(await dirty())) fail("the tab is clean while the second entry isn't written yet");
    else if (JSON.stringify(listed()) !== JSON.stringify([A])) fail(`the first write to land holds ${lit(listed())}, not only ${A} (the writes overlapped)`);
    // The rest, newest first.
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline && (JSON.stringify(listed()) !== JSON.stringify([A, B]) || (await held()) || (await dirty()))) {
      await releaseNewest();
      await new Promise((r) => setTimeout(r, 200));
    }
    await settled(page);
    if (JSON.stringify(listed()) !== JSON.stringify([A, B])) fail(`the list holds ${lit(listed())}, not ${lit([A, B])}`);
    if (await dirty()) fail("the tab is still dirty after the last write landed");
  } finally {
    await page.evaluate(`(() => { if (window.__ordKept) w3.backend.invoke = window.__ordKept; for (const f of window.__ordHeld ?? []) f(); window.__ordHeld = []; window.__ordKept = null; })()`).catch(() => {});
    await settled(page);
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The Import Manager's "Clean up import list" on smoketest_maps' TurtleRock v2.0, whose war3map.imp holds 66 entries
 *  without a name while the archive holds 48 imported files: previewed (Show the changes, then Clean up), the list then
 *  names the 48 files and the manager shows them, one undo takes it back to the 66 blank entries, redo cleans up again;
 *  the packed map holds every file of the original and lists the 48. Skipped without the map. */
async function importListCleanup(page, found) {
  const fail = (what) => found.push(`import list cleanup: ${what}`);
  const map = join(process.env.W3PROJ_CORPUS ?? join(mainCheckout(repo), "smoketest_maps"), "12_w3c_251104_0950_TurtleRock_v2.0.w3x");
  if (!existsSync(map)) { console.log(`import list cleanup: skipped, ${map} isn't there`); return; }
  const dir = join(work, "import-cleanup", "project");
  rmSync(join(work, "import-cleanup"), { recursive: true, force: true });
  mkdirSync(dirname(dir), { recursive: true });
  const IMP = "map/war3map.imp.json";
  const list = () => JSON.parse(readFileSync(join(dir, "map", "war3map.imp.json"), "utf8")).files;
  const blank = (files) => files.length === 66 && files.every((e) => e.path === "" && e.flags === 0);
  const names = (w3x) => spawnSync(cli, ["ls", w3x], { encoding: "utf8" }).stdout.split("\n").slice(1).map((l) => l.trim().split(/\s+/)).filter((c) => c.length === 4).map((c) => c[3]);
  // "Show the changes" opens the Output panel: closed again at the end if it was closed (left open, it took two thirds
  // of the terrain view's height from verify3Steps, whose drag then missed the tree).
  const panelWasHidden = await page.evaluate(`w3Workbench.output.root.hidden`).catch(() => true);
  try {
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.backend.invoke("project_unpack", { map: ${lit(map)}, dir: ${lit(dir)}, allowIncomplete: false, install: ${lit(game ?? gamePath(repo))} }); })()`);
    if (!blank(list())) return fail(`the unpacked list isn't TurtleRock's 66 blank entries (control): ${lit(list().slice(0, 3))}`);
    await page.evaluate(`w3.workspace.open(${lit(dir)})`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`));
    await settled(page);
    // The preview: shown in full first (Output), then accepted.
    await page.evaluate(`(() => {
      window.__cleanAsked = [];
      w3.window.showWarning = async (m, ...actions) => { window.__cleanAsked.push({ m, actions }); return window.__cleanAsked.length === 1 ? "Show the changes" : "Clean up"; };
    })()`);
    const r = await page.evaluate(`w3.commands.execute("w3.imports.cleanUp").then((v) => v, (e) => "error: " + String(e))`);
    if (r !== true) return fail(`the command answered ${lit(r)}`);
    const asked = await page.evaluate(`window.__cleanAsked`);
    if (asked.length !== 2 || asked[0].actions.join() !== "Clean up,Show the changes,Cancel" || !/^Clean up the import list: remove 66 entries without a name; add 48 files of the map that aren't listed \(/.test(asked[0].m)) {
      fail(`the preview: ${lit(asked).slice(0, 400)}`);
    }
    const output = await page.evaluate(`(w3Workbench.output.channels.get("Import Manager") ?? []).join("\\n")`);
    if (!output.includes("+ _teen.w3mod\\ReplaceableTextures\\CommandButtons\\BTNClaw+15.dds") || (output.match(/ {2}- \(entry \d+, no name\)$/gm) ?? []).length !== 66) {
      fail(`Show the changes wrote: ${output.slice(0, 300)}`);
    }
    const cleaned = list();
    const paths = cleaned.map((e) => e.path);
    if (cleaned.length !== 48 || cleaned.some((e) => !e.path || e.flags !== 21)) fail(`after the clean-up the list holds ${cleaned.length} entries: ${lit(cleaned.slice(0, 4))}`);
    for (const want of ["_teen.w3mod\\ReplaceableTextures\\CommandButtons\\BTNClaw+15.dds", "ReplaceableTextures\\CommandButtons\\BTNClaw+4.dds", "loot-indicator\\ui\\ui.toc", "UI\\MiniMap\\MiniMap-Shop.mdx"]) {
      if (!paths.includes(want)) fail(`${want} isn't in the cleaned list`);
    }
    if (paths.some((p) => /^war3map/i.test(p))) fail(`the map's own files were listed: ${paths.filter((p) => /^war3map/i.test(p))}`);
    if (await page.evaluate(`w3.editors.isDirty(${lit(IMP)})`)) fail("the list is dirty after the clean-up wrote it");
    // The manager shows the files as rows now, none as unlisted.
    const shown = () => page.evaluate(`[...document.querySelectorAll(".imp-editor:not([hidden]) tr.imp-row")].length`);
    if (!(await soon(async () => (await shown()) === 48, 10000))) fail(`the Import Manager shows ${await shown()} rows, not 48`);
    if (await page.evaluate(`[...document.querySelectorAll(".imp-editor h3")].some((h) => /aren't listed/.test(h.textContent))`)) fail("the Import Manager still lists files as not in the list");
    // One undo step: one undo gives TurtleRock's list back, redo the clean-up.
    await page.evaluate(`w3.commands.execute("w3.imports.open")`);
    await settled(page);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    if (!(await soon(async () => blank(list()), 10000))) fail(`after one undo the list holds ${lit(list().slice(0, 3))}… (${list().length})`);
    await page.evaluate(`w3.commands.execute("workbench.redo")`);
    if (!(await soon(async () => JSON.stringify(list()) === JSON.stringify(cleaned), 10000))) fail(`redo didn't clean up again: ${list().length} entries`);
    // Nothing left to do: the second run says so and changes nothing.
    await page.evaluate(`window.__cleanAsked = []`);
    if ((await page.evaluate(`w3.commands.execute("w3.imports.cleanUp")`)) !== false || (await page.evaluate(`window.__cleanAsked.length`))) fail("a second clean-up asked or changed something");
    // The packed map: every file of the original, and the list of 48.
    await page.evaluate(`w3.editors.closeAll()`);
    const packed = join(work, "import-cleanup", "TurtleRockCleaned.w3x");
    await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(dir)}, output: ${lit(packed)} })`);
    await until("the pack", () => existsSync(packed), 30000);
    const before = names(map), after = new Set(names(packed).map((n) => n.toLowerCase()));
    if (before.length < 69) fail(`the original map lists ${before.length} files (control)`);
    const lost = before.filter((n) => !after.has(n.toLowerCase()));
    if (lost.length) fail(`the packed map lost ${lost.length} files: ${lost.slice(0, 5).join(", ")}`);
    const back = join(work, "import-cleanup", "back");
    const un = spawnSync(cli, ["unpack", packed, back], { encoding: "utf8" });
    if (un.status !== 0) fail(`unpacking the packed map: ${(un.stdout + un.stderr).slice(-300)}`);
    else {
      const again = JSON.parse(readFileSync(join(back, "map", "war3map.imp.json"), "utf8")).files;
      if (JSON.stringify(again) !== JSON.stringify(cleaned)) fail(`the packed map's list: ${again.length} entries, ${lit(again.slice(0, 2))}`);
    }
    // An entry of an art set the map lacks but the real game has (stored as War3.w3mod:_HD.w3mod:Units/…) stays; one
    // the game hasn't either goes.
    const hd = "_HD.w3mod\\Units\\Human\\Footman\\Footman.mdx", none = "_HD.w3mod\\Units\\Human\\Footman\\NoSuchFootman.mdx";
    await page.evaluate(`(async () => { const t = await w3.workspace.readText(${lit(IMP)}); const d = JSON.parse(t);
      d.files.push({ flags: 13, path: ${lit(hd)} }, { flags: 13, path: ${lit(none)} });
      await w3.workspace.writeText(${lit(IMP)}, JSON.stringify(d, null, 2)); await w3.workspace.refresh(); })()`);
    await page.evaluate(`window.__cleanAsked = [{}]`);
    const hdRun = await page.evaluate(`w3.commands.execute("w3.imports.cleanUp").then((v) => v, (e) => "error: " + String(e))`);
    const hdList = list().map((e) => e.path);
    if (hdRun !== true || !hdList.includes(hd) || hdList.includes(none) || hdList.length !== 49) {
      fail(`the _HD entry the game provides: the clean-up answered ${lit(hdRun)}, the list holds ${hdList.length} entries, ${lit(hdList.filter((p) => /footman/i.test(p)))}`);
    }
  } finally {
    await restoreWindow(page);
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    if (panelWasHidden) await page.evaluate(`w3Workbench.output.toggle(false)`).catch(() => {});
  }
}

/** A ground texture the map imports (map/<the tile's own path>) is drawn from the import, and another program overwriting
 *  it shows in the open view at the next focus, as the placed models do. */
async function groundTextureReload(page, found) {
  try {
  const fail = (what) => found.push(`ground texture reload: ${what}`);
  const k = await heightKit(page, "GroundTexReload");
  const readGame = (p) => page.evaluate(`w3.game.read(${lit(p)}).then((b) => { let t = ""; for (let i = 0; i < b.length; i += 8192) t += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(t); })`).then((b64) => Buffer.from(b64, "base64"));
  try {
    // The first tile's texture path is on its row in the side list (the title, once loaded).
    const loaded = () => page.evaluate(`[...document.querySelectorAll(".model-row")].map((r) => r.title).find((t) => /\\.blp$/i.test(t)) ?? null`);
    if (!(await soon(async () => (await loaded()) !== null, 30000))) return fail("the ground texture list never loaded");
    const tile = (await loaded()).replace(/_Diffuse(\.blp)$/i, "$1");
    const list = await page.evaluate(`w3.game.list()`);
    const find = (re) => list.find((p) => re.test(p));
    const aName = find(/TerrainArt[\\/][^\\/]*[\\/]Dalaran_BlackMarble\.(blp|dds)$/i), bName = find(/TerrainArt[\\/][^\\/]*[\\/]Lords_Dirt\.(blp|dds)$/i);
    if (!aName || !bName) return fail(`no two other ground textures in the game data (${aName}, ${bName})`);
    const [a, b] = [await readGame(aName), await readGame(bName)];
    if (a.equals(b)) return fail("the two textures are the same file (control)");
    const file = join(k.root, "map", ...tile.split("\\"));
    mkdirSync(dirname(file), { recursive: true });
    const focus = async () => { await page.evaluate(`window.dispatchEvent(new Event("focus"))`); await settled(page); };
    const plain = await mapPicture(page);
    writeFileSync(file, a);
    await focus();
    const apart = (x) => mapPicture(page).then((y) => pixelsApart(page, x, y));
    if (!(await soon(async () => (await apart(plain)) > 2000, 20000))) return fail("a ground texture imported under map/ isn't drawn");
    const withA = await mapPicture(page);
    // The picture's own noise (the same scene drawn again), which a change has to exceed.
    await new Promise((r) => setTimeout(r, 1500));
    const noise = await pixelsApart(page, withA, await mapPicture(page));
    writeFileSync(file, b);
    await focus();
    if (!(await soon(async () => (await apart(withA)) > 2000, 20000))) fail("the view still draws the old ground texture after the file was overwritten outside");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The blight texture and the water frames of the tileset are read through the same import path as the ground textures:
 *  a map importing them, and another program overwriting the files, shows in the open view at the next focus (they're read
 *  again, as the ground textures are). Judged by the reads the view makes, as a blighted or watered spot may not be in view. */
async function importedBlightWaterReload(page, found) {
  try {
  const fail = (what) => found.push(`imported blight and water reload: ${what}`);
  const k = await heightKit(page, "BlightWaterReload");
  try {
    const w3e = readMapFile(join(k.root, "map", "war3map.w3e.txt"), "utf8");
    const tileset = (/tileset\W+([A-Za-z])/i.exec(w3e) ?? [])[1];
    if (!tileset) return fail(`no tileset in the terrain file: ${w3e.slice(0, 120)}`);
    const ini = await page.evaluate(`w3.game.readText(${lit("UI\\WorldEditData.txt")})`);
    const sets = ini.slice(ini.indexOf("[TileSets]"));
    const blight = sets.split(/\r?\n/).map((l) => l.split("=")).find((x) => x[0].trim().toLowerCase() === tileset.toLowerCase())?.[1]?.split(",")[1]?.trim();
    const paths = { blight: blight ? blight + ".blp" : null };
    if (!paths.blight) return fail(`no blight or water row for tileset ${tileset}: ${lit(paths)}`);
    // The water frames' texture file, as the view reads it (Water.slk's texFile column, then <file>00.blp).
    const slk = spawnSync(cli, ["game", ...installArgs, "slk", "TerrainArt/Water.slk", tileset + "Sha", "--col", "waterID,texFile,numTex"], { encoding: "utf8" });
    const row = slk.stdout.trim().split(/\r?\n/)[1]?.split("\t");
    if (!row?.[1] || !(Number(row[2]) > 1)) return fail(`no water frames for tileset ${tileset}: ${slk.stdout}${slk.stderr}`);
    const water = row[1];
    // Every frame of the water animation, as the view reads them (<file>00.blp .. <file>NN.blp).
    const frames = Array.from({ length: Number(row[2]) }, (_, i) => `${water}${String(i).padStart(2, "0")}.blp`);
    const targets = [paths.blight, ...frames];
    const read = (p) => page.evaluate(`w3.game.read(${lit(p)}).then((b) => { let t = ""; for (let i = 0; i < b.length; i += 8192) t += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(t); })`).then((b64) => Buffer.from(b64, "base64"));
    const list = await page.evaluate(`w3.game.list()`);
    const other = list.find((p) => /TerrainArt[\\/][^\\/]*[\\/]Dalaran_BlackMarble\.(blp|dds)$/i.test(p));
    if (!other) return fail("no texture to overwrite with");
    const [a, b] = [await read(other), await read(paths.blight)];
    if (a.equals(b)) return fail("the texture to write is the blight texture itself (control)");
    // A lake in view, so the picture can say whether the water frames were read again.
    await k.tool("set_water", { mode: "lake", left: -768, bottom: -768, right: 768, top: 768 });
    await k.look(0, 0);
    await page.evaluate(`(() => { const read = w3.workspace.readBytes.bind(w3.workspace); window.__reads = []; w3.workspace.readBytes = (p, ...r) => { window.__reads.push(String(p).split(String.fromCharCode(92)).join("/").toLowerCase()); return read(p, ...r); }; })()`);
    for (const t of targets) { const f = join(k.root, "map", ...t.split("\\")); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, a); }
    const focus = async () => { await page.evaluate(`window.dispatchEvent(new Event("focus"))`); await settled(page); };
    await focus();
    const reads = () => page.evaluate(`window.__reads.splice(0)`);
    // The first save of the files: the reads that follow include the ones the view makes of them.
    const names = targets.map((t) => t.replace(/\\/g, "/").toLowerCase());
    // Every frame holds the same texture, so the animation can't change the picture between the two.
    const firstSeen = new Set();
    await soon(async () => { for (const r of await reads()) for (const n of names) if (r.endsWith(n)) firstSeen.add(n); return firstSeen.size === names.length; }, 15000);
    const withA = await mapPicture(page);
    // The picture's own noise (the same scene drawn again), which a change has to exceed.
    await new Promise((r) => setTimeout(r, 1500));
    const noise = await pixelsApart(page, withA, await mapPicture(page));
    for (const t of targets) writeFileSync(join(k.root, "map", ...t.split("\\")), b);
    await focus();
    // The reload follows the focus after its debounce: collect the reads until every file was read again.
    const seen = new Set();
    await soon(async () => { for (const r of await reads()) for (const n of names) if (r.endsWith(n)) seen.add(n); return seen.size === names.length; }, 15000);
    for (const n of names) if (!seen.has(n)) fail(`${n} wasn't read again after it was overwritten outside`);
    // The picture follows: the lake is drawn from the other texture now.
    const apart = async () => pixelsApart(page, withA, await mapPicture(page));
    if (!(await soon(async () => (await apart()) > noise * 2 + 500, 15000))) fail(`the lake looks the same after all its water frames were overwritten outside (${await apart()} pixels apart, noise ${noise})`);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** Files of the map folder outside the import list (branch import-warnings): a unit type's model imported under another
 *  case than its object data names it is drawn (on Linux the file's name on disk counts: lib/imports.ts readImported);
 *  without an import list the Problems view has one warning for both files; with one, it warns of each: the model
 *  ("used by" the type) and a game model replaced by an unlisted file, and its fixes
 *  list the one and delete the other; removing an entry in the Import Manager asks whether its file goes too ("Remove
 *  from list" keeps it, "Remove and delete file" doesn't). An imported model and an imported .mdl (text) one show a
 *  preview. Needs the game (W3PROJ_GAME). */
/** A small MDL text model (a team-coloured quad on one bone, turning in its Stand) for the Import Manager's preview. */
const SMOKE_MDL = [
  "// MDL text for app-smoke", "Version {", "\tFormatVersion 800,", "}", 'Model "SmokeText" {', "\tBoundsRadius 60,", "}",
  "Sequences 1 {", '\tAnim "Stand" {', "\t\tInterval { 0, 2000 },", "\t}", "}",
  "Textures 1 {", "\tBitmap {", '\t\tImage "",', "\t\tReplaceableId 1,", "\t}", "}",
  "Materials 1 {", "\tMaterial {", "\t\tLayer {", "\t\t\tFilterMode None,", "\t\t\tTwoSided,", "\t\t\tstatic TextureID 0,", "\t\t}", "\t}", "}",
  "Geoset {",
  "\tVertices 4 {", "\t\t{ -50, 0, 0 },", "\t\t{ 50, 0, 0 },", "\t\t{ -50, 0, 100 },", "\t\t{ 50, 0, 100 },", "\t}",
  "\tNormals 4 {", "\t\t{ 0, -1, 0 },", "\t\t{ 0, -1, 0 },", "\t\t{ 0, -1, 0 },", "\t\t{ 0, -1, 0 },", "\t}",
  "\tTVertices 4 {", "\t\t{ 0, 1 },", "\t\t{ 1, 1 },", "\t\t{ 0, 0 },", "\t\t{ 1, 0 },", "\t}",
  "\tVertexGroup {", "\t\t0,", "\t\t0,", "\t\t0,", "\t\t0,", "\t}",
  "\tFaces 1 6 {", "\t\tTriangles {", "\t\t\t{ 0, 1, 2, 2, 1, 3 },", "\t\t}", "\t}",
  "\tGroups 1 1 {", "\t\tMatrices { 0 },", "\t}",
  "\tMinimumExtent { -50, 0, 0 },", "\tMaximumExtent { 50, 0, 100 },", "\tBoundsRadius 60,", "\tMaterialID 0,", "\tSelectionGroup 0,", "}",
  'Bone "Root" {', "\tObjectId 0,", "\tGeosetId 0,", "\tGeosetAnimId None,",
  "\tRotation 2 {", "\t\tLinear,", "\t\t0: { 0, 0, 0, 1 },", "\t\t2000: { 0, 0, 1, 0 },", "\t}", "}",
  "PivotPoints 1 {", "\t{ 0, 0, 0 },", "}",
].join("\r\n") + "\r\n";

// Its waits are a minute: it is the first check of the gate's third smoke part, which starts while the gate's other
// steps (Rust tests, two more apps) load the PC; it took 258 s there against 38 s alone, and 10 s waits ran out.
async function importWarnings(page, found) {
  try {
  const fail = (what) => found.push(`import warnings: ${what}`);
  const k = await heightKit(page, "ImportWarnings");
  const MODEL = "map/war3mapimported/smokecase.mdx", HALL = "map/Buildings/Human/TownHall/TownHall.mdx";
  const onDisk = (p) => existsSync(join(k.root, ...p.split("/")));
  const listed = () => { try { return k.read("war3map.imp.json").files.map((f) => f.path); } catch { return []; } };
  await page.evaluate(`(() => {
    window.__impKept = { ask: w3.window.askDelete, warn: w3.window.showWarning };
    window.__impWarned = []; window.__impAnswer = "Cancel";
    w3.window.askDelete = async () => true;
    w3.window.showWarning = async (m, ...actions) => { window.__impWarned.push({ m, actions }); return window.__impWarnPick?.(actions) ?? window.__impAnswer; };
    window.__impGroup?.dispose();
  })()`);
  try {
    // The footman's model as an import in lower case; the object data names it in mixed case, as the game finds it.
    await page.evaluate(`(async () => {
      const b = await w3.game.read("Units\\\\Human\\\\Footman\\\\Footman.mdx");
      await w3.workspace.writeBytes(${lit(MODEL)}, b);
      await w3.workspace.writeBytes(${lit(HALL)}, b);
    })()`);
    const id = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Smoke Case" })).id;
    await k.tool("set_object_fields", { kind: "units", id, changes: [{ field: "umdl", value: "war3mapImported\\SmokeCase.mdl" }] });
    await k.tool("place_objects", { objects: [{ id, x: 0, y: 0, player: 1 }], ignoreRoom: true });
    await k.save();
    await page.evaluate(`(async () => {
      const s = await w3.services.get("w3.terrain");
      window.__impGroup = s.registerToolGroup({ id: "smoke-imp", title: "smoke-imp", order: 998, create: (ed) => { window.__impEd = ed; return { toolbar: document.createElement("div") }; } });
    })()`);
    const drawn = () => page.evaluate(`window.__impEd?.drawnUnits().find((u) => u.id === ${lit(id)}) ?? null`);
    // The placeholder cube (a model that didn't load) has no model path.
    if (!(await soon(async () => /SmokeCase/i.test((await drawn())?.model ?? ""), 30000))) fail(`the unit whose model is imported in another case isn't drawn with it: ${lit(await drawn())}`);

    // ---- The Problems view ----------------------------------------------------------------------------------------
    await page.evaluate(`w3.views.show("problems")`);
    await page.evaluate(`w3.commands.execute("w3.problems.run")`);
    const row = (text) => `[...document.querySelectorAll(".problem-row")].find((r) => r.textContent.includes(${lit(text)}))`;
    const rowText = (text) => page.evaluate(`${row(text)}?.textContent ?? null`);
    // A new map has no import list: one warning for both files, not one per file.
    await until("the no-list warning", () => page.evaluate(`!!${row("This map has no import list")}`), 30000).catch(() => {});
    const whole = await rowText("This map has no import list");
    if (!whole || !whole.includes("2 files are packed anyway (1 of them replace game files)") || !/Add all to import list/.test(whole) || !/Show the files/.test(whole)) {
      fail(`without an import list: ${whole ?? await page.evaluate(`[...document.querySelectorAll(".problem-row")].map((r) => r.textContent).join(" | ").slice(0, 400)`)}`);
    }
    if (await page.evaluate(`!!${row("isn't in the import list")}`)) fail("without an import list, files are warned of one by one");
    // With a list (empty), each file missing from it is.
    await page.evaluate(`(async () => { await w3.workspace.writeText("map/war3map.imp.json", JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [] })); await w3.workspace.refresh(); })()`);
    await page.evaluate(`w3.commands.execute("w3.problems.run")`);
    await until("the Problems view's rows", () => page.evaluate(`!!${row("war3mapimported\\smokecase.mdx")}`), 30000).catch(() => {});
    const model = await rowText("war3mapimported\\smokecase.mdx");
    if (!model) fail(`the Problems view doesn't warn of the unlisted model: ${await page.evaluate(`[...document.querySelectorAll(".problem-row")].map((r) => r.textContent).join(" | ").slice(0, 400)`)}`);
    else {
      if (!/isn't in the import list, but is packed into the map anyway/.test(model) || !model.includes(`(${id})`)) fail(`the model's warning: ${model}`);
      if (!/Add to import list/.test(model) || !/Delete file/.test(model)) fail(`the model's warning has no fixes: ${model}`);
    }
    const hall = await rowText("Buildings\\Human\\TownHall\\TownHall.mdx isn't");
    if (!hall || !hall.includes("replaces the game's Buildings\\Human\\TownHall\\TownHall.mdx")) fail(`the replaced game model's warning: ${hall}`);
    const fix = (text, label) => page.evaluate(`(() => { const b = [...(${row(text)}?.querySelectorAll("button.problem-fix") ?? [])].find((x) => x.textContent === ${lit(label)}); if (!b) return false; b.click(); return true; })()`);
    if (!(await fix("war3mapimported\\smokecase.mdx", "Add to import list"))) fail("no Add to import list button");
    else if (!(await soon(() => listed().some((p) => p.toLowerCase() === "war3mapimported\\smokecase.mdx"), 60000))) fail(`Add to import list: the list holds ${lit(listed())}`);
    if (!(await fix("Buildings\\Human\\TownHall\\TownHall.mdx isn't", "Delete file"))) fail("no Delete file button");
    else if (!(await soon(() => !onDisk(HALL), 60000))) fail("Delete file left the file");
    // The checks run again after a fix.
    if (!(await soon(() => page.evaluate(`!${row("war3mapimported\\smokecase.mdx")} && !${row("Buildings\\Human\\TownHall\\TownHall.mdx isn't")}`), 20000))) {
      fail("the listed model or the deleted file is still warned of");
    }

    // ---- The Import Manager's Remove asks about the file -------------------------------------------------------------
    const remove = async (answer, name = "smokecase") => {
      await page.evaluate(`window.__impWarned.length = 0; window.__impAnswer = ${lit(answer)}`);
      await page.evaluate(`w3.commands.execute("w3.imports.open")`);
      const entry = `[...document.querySelectorAll("tr.imp-row")].find((r) => r.textContent.toLowerCase().includes(${lit(name.toLowerCase())}))`;
      if (!(await soon(() => page.evaluate(`!!${entry}`), 20000))) return "the Import Manager doesn't show the entry";
      await page.evaluate(`${entry}.click()`);
      const clicked = await page.evaluate(`(() => { const b = [...document.querySelectorAll(".imp-detail .imp-actions button")].find((x) => x.textContent === "Remove" || x.textContent === "Remove…"); if (!b) return false; b.click(); return true; })()`);
      if (!clicked) return "no Remove button";
      // A row with several versions asks which go first; the file question follows.
      const want = (await page.evaluate(`document.querySelector(".imp-detail .imp-remove")?.textContent`)) === "Remove…" ? 2 : 1;
      if (!(await soon(() => page.evaluate(`window.__impWarned.length >= ${want}`), 60000))) return "Remove asked nothing about the file";
      const asked = (await page.evaluate(`window.__impWarned[${want - 1}]`));
      if (asked.actions.join() !== "Remove from list,Remove and delete file,Cancel") return `Remove offered ${lit(asked)}`;
      await settled(page);
      return null;
    };
    // Selecting an imported model shows a rendered preview (one canvas, no message); another selection drops it.
    await page.evaluate(`w3.commands.execute("w3.imports.open")`);
    const entryRow = `[...document.querySelectorAll("tr.imp-row")].find((r) => /smokecase/i.test(r.textContent))`;
    if (!(await soon(() => page.evaluate(`!!${entryRow}`), 20000))) fail("the Import Manager doesn't show the model before its preview step");
    else {
      await page.evaluate(`${entryRow}.click()`);
      const box = `document.querySelector(".imp-detail .imp-preview .obj-preview")`;
      if (!(await soon(() => page.evaluate(`!!${box}?.querySelector("canvas")`), 60000))) fail("selecting an imported model shows no preview canvas");
      else if (!(await soon(() => page.evaluate(`${box}.querySelector(".obj-preview-note")?.textContent === ""`), 20000))) {
        fail(`the model preview says: ${await page.evaluate(`${box}?.textContent`)}`);
      }
      await page.evaluate(`${entryRow}.click()`);
      await page.evaluate(`${entryRow}.click()`);
      if ((await page.evaluate(`document.querySelectorAll(".imp-detail canvas").length`)) > 1) fail("a second selection of the model left two canvases");
    }
    // An imported MDL (text) model is previewed too, from its own text (branch mdl-text-reader); then removed with its file.
    const TEXT_MODEL = "map/war3mapImported/SmokeText.mdl";
    await page.evaluate(`w3.workspace.writeText(${lit(TEXT_MODEL)}, ${lit(SMOKE_MDL)})`);
    await page.evaluate(`w3.commands.execute("w3.imports.add", ["war3mapImported\\\\SmokeText.mdl"])`);
    await settled(page);
    await page.evaluate(`w3.commands.execute("w3.imports.open")`);
    const textRow = `[...document.querySelectorAll("tr.imp-row")].find((r) => /smoketext\\.mdl/i.test(r.textContent))`;
    if (!(await soon(() => page.evaluate(`!!${textRow}`), 20000))) fail(`the Import Manager doesn't show the imported .mdl: the list holds ${lit(listed())}`);
    else {
      await page.evaluate(`${textRow}.click()`);
      const box = `document.querySelector(".imp-detail .imp-preview .obj-preview")`;
      if (!(await soon(() => page.evaluate(`!!${box}?.querySelector("canvas")`), 60000))) fail(`selecting an imported .mdl shows no preview canvas: ${await page.evaluate(`document.querySelector(".imp-detail")?.textContent?.slice(0, 300)`)}`);
      else if (!(await soon(() => page.evaluate(`${box}.querySelector(".obj-preview-note")?.textContent === ""`), 20000))) {
        fail(`the .mdl preview says: ${await page.evaluate(`${box}?.textContent`)}`);
      }
      const gone = await remove("Remove and delete file", "smoketext");
      if (gone) fail(`the .mdl: ${gone}`);
      else if (!(await soon(() => !onDisk(TEXT_MODEL) && !listed().some((p) => /smoketext/i.test(p)), 60000))) fail("Remove and delete file left the .mdl or its entry");
    }
    let why = await remove("Remove from list");
    if (why) fail(why);
    else {
      if (listed().some((p) => /smokecase/i.test(p))) fail("Remove from list left the entry");
      if (!onDisk(MODEL)) fail("Remove from list deleted the file");
    }
    await page.evaluate(`w3.commands.execute("w3.imports.add", ["war3mapImported\\\\SmokeCase.mdx"])`);
    await settled(page);
    why = await remove("Remove and delete file");
    if (why) fail(why);
    else if (!(await soon(() => !onDisk(MODEL) && !listed().some((p) => /smokecase/i.test(p)), 60000))) fail(`Remove and delete file left ${onDisk(MODEL) ? "the file" : "the entry"}`);

    // ---- A model per graphics mode (branch import-graphics-mode): imported "Reforged only" it goes below _HD.w3mod\,
    // "Add Classic Version…" stores the Classic one at the plain path, the list shows the two as one row with both
    // badges, the packed map holds both paths, and Remove asks once and takes both. -------------------------------------
    await graphicsModeVersions(page, k, fail, { onDisk, listed, remove });
  } finally {
    await page.evaluate(`(() => { const k = window.__impKept; if (k) { w3.window.askDelete = k.ask; w3.window.showWarning = k.warn; } window.__impGroup?.dispose(); })()`);
    await page.evaluate(`w3.editors.closeAll()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The Import Manager's versions per graphics mode, on importWarnings' map: the footman's model imported for Reforged
 *  only (the toolbar's Use in), the knight's added as its Classic version; one row with Classic and Reforged badges and
 *  the right flags (13 for the Reforged entry, as Blizzard's campaigns list them), both paths packed with their own
 *  bytes, and Remove of the row asking once and deleting both. Leaves the map saved, no question open. */
async function graphicsModeVersions(page, k, fail, { onDisk, listed, remove }) {
  const HD = "_HD.w3mod\\war3mapImported\\PairHero.mdx", SD = "war3mapImported\\PairHero.mdx";
  const src = (mode) => join(k.root, "smoke-src", mode, "PairHero.mdx");
  const DE = "_DE.w3mod\\war3mapImported\\PairHero.mdx";
  const entry = (path) => { try { return k.read("war3map.imp.json").files.find((f) => f.path === path) ?? null; } catch { return null; } };
  await page.evaluate(`(async () => {
    window.__impKept2 = { files: w3.window.pickFiles, file: w3.window.pickFile, info: w3.window.showInfo };
    window.__impInfo = [];
    w3.window.showInfo = async (m, ...actions) => { window.__impInfo.push({ m, actions }); return undefined; };
    w3.window.pickFiles = async () => [${lit(src("Reforged"))}];
    w3.window.pickFile = async () => ${lit(src("Classic"))};
    // Two models told apart by their bytes: the knight for Reforged, the footman for Classic.
    await w3.workspace.writeBytes("smoke-src/Reforged/PairHero.mdx", await w3.game.read("Units\\\\Human\\\\Knight\\\\Knight.mdx"));
    await w3.workspace.writeBytes("smoke-src/Classic/PairHero.mdx", await w3.game.read("Units\\\\Human\\\\Footman\\\\Footman.mdx"));
    // A third, for the 3.0 version.
    await w3.workspace.writeBytes("smoke-src/DE/PairHero.mdx", await w3.game.read("Units\\\\Human\\\\Rifleman\\\\Rifleman.mdx"));
  })()`);
  const row = `[...document.querySelectorAll("tr.imp-row")].filter((r) => r.textContent.includes("PairHero"))`;
  const badges = () => page.evaluate(`${row}.map((r) => [...r.querySelectorAll(".imp-badge")].map((b) => b.textContent).join("+"))`);
  /** The row's badges once they read `want`, or what was last seen after ~10 s. */
  const badgesAre = async (want) => {
    let last = [];
    await soon(async () => { last = await badges(); return last.join() === want; }, 10000);
    return { ok: last.join() === want, last };
  };
  try {
    await page.evaluate(`w3.commands.execute("w3.imports.open")`);
    const use = await soon(() => page.evaluate(`(() => { const s = document.querySelector(".imp-use-in"); if (!s) return false;
      s.value = "reforged"; s.dispatchEvent(new Event("change", { bubbles: true })); return document.querySelector(".imp-use-in").value === "reforged"; })()`), 20000);
    if (!use) { fail("the Import Manager has no Use in choice"); return; }
    await page.evaluate(`[...document.querySelectorAll(".imp-toolbar button")].find((b) => b.textContent === "Import files…").click()`);
    if (!(await soon(() => !!entry(HD) && onDisk("map/_HD.w3mod/war3mapImported/PairHero.mdx"), 20000))) {
      fail(`Import files… with Use in: Reforged only: the list holds ${lit(listed())}`);
      return;
    }
    if (entry(HD).flags !== 13) fail(`the Reforged entry's flags: ${entry(HD).flags}`);
    if (listed().some((p) => p === SD) || onDisk("map/war3mapImported/PairHero.mdx")) fail("Reforged only also wrote the plain path");
    await settled(page);
    { const b = await badgesAre("Reforged"); if (!b.ok) fail(`a Reforged-only import's row shows ${lit(b.last)}`); }

    // Add Classic Version…: the selected row's plain path.
    await page.evaluate(`${row}[0]?.click()`);
    const add = await page.evaluate(`(() => { const b = document.querySelector(".imp-detail .imp-add-version"); if (!b) return null; const t = b.textContent; b.click(); return t; })()`);
    if (add !== "Add Classic Version…") { fail(`the Reforged-only row's detail offers ${lit(add)}, not Add Classic Version…`); return; }
    if (!(await soon(() => !!entry(SD) && onDisk("map/war3mapImported/PairHero.mdx"), 20000))) { fail(`Add Classic Version…: the list holds ${lit(listed())}`); return; }
    if (entry(SD).flags !== 21) fail(`the Classic entry's flags: ${entry(SD).flags}`);
    await settled(page);
    { const b = await badgesAre("Classic+Reforged"); if (!b.ok) fail(`the pair is shown as ${lit(b.last)} (one row with both badges wanted)`); }
    // The note comes once the add has ended, which the list entry and file don't tell of.
    if (!(await soon(() => page.evaluate(`window.__impInfo.some((i) => i.m.includes("Added the Classic version"))`), 40000))) fail(`no note of the added version: ${lit(await page.evaluate(`window.__impInfo`))}`);

    // Move the Reforged version to 3.0: its file goes below _DE.w3mod and the entry gets the World Editor's flags for
    // that (13 -> 29); Classic, which the row has, isn't offered. Undo puts both back.
    const hdFile = "map/_HD.w3mod/war3mapImported/PairHero.mdx", deMoved = "map/_DE.w3mod/war3mapImported/PairHero.mdx";
    await page.evaluate(`${row}[0]?.click()`);
    const offered = await page.evaluate(`[...document.querySelectorAll('.imp-detail select.imp-mode[data-side="reforged"] option')].map((o) => o.value + (o.disabled ? " off" : ""))`);
    if (offered.join() !== "classic off,reforged,de") fail(`the Reforged version's mode choices: ${lit(offered)}`);
    await page.evaluate(`(() => { const s = document.querySelector('.imp-detail select.imp-mode[data-side="reforged"]'); s.value = "de"; s.dispatchEvent(new Event("change")); })()`);
    if (!(await soon(() => !!entry(DE) && !entry(HD) && onDisk(deMoved) && !onDisk(hdFile), 20000))) fail(`moving the Reforged version to 3.0: the list holds ${lit(listed().filter((p) => /pairhero/i.test(p)))}`);
    else if (entry(DE).flags !== 29) fail(`the moved entry's flags: ${entry(DE).flags}, the World Editor writes 29`);
    await settled(page);
    { const b = await badgesAre("Classic+3.0"); if (!b.ok) fail(`after the move the row shows ${lit(b.last)}`); }
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    if (!(await soon(() => !!entry(HD) && !entry(DE) && onDisk(hdFile) && !onDisk(deMoved), 20000))) fail(`undo of the move: the list holds ${lit(listed().filter((p) => /pairhero/i.test(p)))}`);
    else if (entry(HD).flags !== 13) fail(`undo of the move left flags ${entry(HD).flags}`);
    await settled(page);
    { const b = await badgesAre("Classic+Reforged"); if (!b.ok) fail(`after the undo the row shows ${lit(b.last)}`); }

    // Add 3.0 Version…: the pair's row offers just that one, stored below _DE.w3mod with the flags of a Reforged entry.
    await page.evaluate(`w3.window.pickFile = async () => ${lit(src("DE"))}`);
    await page.evaluate(`${row}[0]?.click()`);
    const addDe = await page.evaluate(`(() => { const bs = [...document.querySelectorAll(".imp-detail .imp-add-version")]; const t = bs.map((b) => b.textContent); bs[0]?.click(); return t; })()`);
    if (addDe.join() !== "Add 3.0 Version…") { fail(`the pair's detail offers ${lit(addDe)}, not Add 3.0 Version…`); return; }
    if (!(await soon(() => !!entry(DE) && onDisk("map/_DE.w3mod/war3mapImported/PairHero.mdx"), 20000))) { fail(`Add 3.0 Version…: the list holds ${lit(listed())}`); return; }
    if (entry(DE).flags !== 13) fail(`the 3.0 entry's flags: ${entry(DE).flags}`);
    await settled(page);
    { const b = await badgesAre("Classic+Reforged+3.0"); if (!b.ok) fail(`the three versions are shown as ${lit(b.last)} (one row with three badges wanted)`); }

    // Packed, the map holds the paths, each with its own bytes.
    await k.save();
    await k.verify(fail);
    const map = join(work, "heights", "ImportWarnings", "ImportWarnings.w3x");
    const listing = spawnSync(cli, ["ls", map], { encoding: "utf8" }).stdout;
    const packed = (p) => spawnSync(cli, ["cat", map, p], { maxBuffer: 256 * 1024 * 1024 }).stdout;
    for (const [p, file] of [[HD, src("Reforged")], [SD, src("Classic")], [DE, src("DE")]]) {
      const bytes = listing.includes(p) ? packed(p) : null;
      if (!bytes) fail(`the packed map has no ${p}`);
      else if (!bytes.equals(readFileSync(file))) fail(`the packed ${p} isn't the file imported for it (${bytes.length} bytes, ${readFileSync(file).length} imported)`);
    }

    // Remove 3.0 alone (its own button): the other two stay as one row.
    await page.evaluate(`window.__impWarned.length = 0; window.__impAnswer = "Remove and delete file"; window.__impWarnPick = undefined`);
    await page.evaluate(`${row}[0]?.click()`);
    // The detail's buttons wrap inside the pane instead of running past its edge.
    const outside = await page.evaluate(`(() => { const d = document.querySelector(".imp-detail"); if (!d) return "no detail"; const r = d.getBoundingClientRect();
      const bad = [...d.querySelectorAll(".imp-actions button")].filter((b) => b.getBoundingClientRect().right > r.right + 1).map((b) => b.textContent);
      return (d.scrollWidth > d.clientWidth + 1 ? "the detail scrolls sideways; " : "") + bad.join(", "); })()`);
    if (outside) fail(`the import detail's buttons run past its edge: ${outside}`);
    if (!(await page.evaluate(`(() => { const b = document.querySelector(".imp-detail .imp-remove-de"); if (!b) return false; b.click(); return true; })()`))) fail("a row with three versions has no Remove 3.0 button");
    else {
      if (!(await soon(() => !entry(DE), 10000))) fail(`Remove 3.0 left ${lit(listed().filter((p) => /pairhero/i.test(p)))}`);
      else {
        if (!entry(HD) || !entry(SD)) fail("Remove 3.0 took the other versions along");
        if (!(await soon(() => !onDisk("map/_DE.w3mod/war3mapImported/PairHero.mdx"), 10000))) fail("Remove and delete file left the 3.0 file");
        if (!onDisk("map/_HD.w3mod/war3mapImported/PairHero.mdx") || !onDisk("map/war3mapImported/PairHero.mdx")) fail("Remove 3.0 deleted the other versions' files");
        await settled(page);
        { const b = await badgesAre("Classic+Reforged"); if (!b.ok) fail(`after Remove 3.0 the row shows ${lit(b.last)}`); }
        // Undo brings the 3.0 version back (entry with its flags, file with its bytes); redo takes it away again.
        const deFile = "map/_DE.w3mod/war3mapImported/PairHero.mdx";
        const undo = async (cmd, want) => {
          await page.evaluate(`w3.commands.execute(${lit(cmd)})`);
          return soon(async () => !!entry(DE) === want && onDisk(deFile) === want, 10000);
        };
        if (!(await undo("workbench.undo", true))) fail(`undo of Remove 3.0 left the list ${lit(listed().filter((p) => /pairhero/i.test(p)))}, the file ${onDisk(deFile) ? "there" : "gone"}`);
        else {
          if (entry(DE).flags !== 13) fail(`undo of Remove 3.0 restored the entry with flags ${entry(DE).flags}`);
          if (!readFileSync(join(k.root, ...deFile.split("/"))).equals(readFileSync(src("DE")))) fail("undo of Remove 3.0 wrote other bytes than the file had");
          await settled(page);
          { const b = await badgesAre("Classic+Reforged+3.0"); if (!b.ok) fail(`after undoing Remove 3.0 the row shows ${lit(b.last)}`); }
          if (!(await undo("workbench.redo", false))) fail("redo of Remove 3.0 didn't remove it again");
          else if (!entry(HD) || !entry(SD)) fail("redo of Remove 3.0 took the other versions along");
          await settled(page);
        }
      }
    }
    // Remove on the remaining pair asks which versions go (Remove both); then the file question.
    await page.evaluate(`window.__impWarnPick = (a) => a.find((x) => x === "Remove all" || x === "Remove both")`);
    const why = await remove("Remove and delete file", "PairHero");
    if (why) fail(`removing the pair: ${why}`);
    else {
      const asked = await page.evaluate(`window.__impWarned.map((w) => w.m)`);
      if (asked.length !== 2 || !/has Classic and Reforged versions/.test(asked[0]) || !/its Classic and Reforged versions/.test(asked[1])) fail(`Remove on the pair asked ${lit(asked)}`);
      if (!(await soon(() => !entry(HD) && !entry(SD) && !entry(DE) && !onDisk("map/_DE.w3mod/war3mapImported/PairHero.mdx") && !onDisk("map/_HD.w3mod/war3mapImported/PairHero.mdx") && !onDisk("map/war3mapImported/PairHero.mdx"), 10000))) {
        fail(`Remove and delete file on the pair left ${lit(listed().filter((p) => /pairhero/i.test(p)))}`);
      }
    }
  } finally {
    await page.evaluate(`(async () => { const k = window.__impKept2; if (k) { w3.window.pickFiles = k.files; w3.window.pickFile = k.file; w3.window.showInfo = k.info; }
      for (const m of ["Reforged", "Classic", "DE"]) await w3.workspace.delete("smoke-src/" + m + "/PairHero.mdx").catch(() => {}); })()`);
  }
}

/** The Import Manager's list when its file can't be written (read-only; not on Windows, not as root): the tab stays dirty;
 *  once the file is writable, Ctrl+S writes the list and the tab is clean (listwrite.ts is otherwise unit-tested only). */
async function importListWriteFail(page, found) {
  if (process.platform === "win32" || process.getuid?.() === 0) return;
  const fail = (what) => found.push(`import list write failure: ${what}`);
  let list = null;
  try {
    const k = await heightKit(page, "ImportListFail");
    const { hands } = k;
    const IMP = "map/war3map.imp.json", A = "war3mapImported\\FailA.txt";
    list = join(k.root, "map", "war3map.imp.json");
    const listed = () => { try { return k.read("war3map.imp.json").files.map((f) => f.path); } catch { return null; } };
    const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(IMP)})`);
    await page.evaluate(`(async () => {
      await w3.workspace.writeText("map/war3mapImported/FailA.txt", "a");
      await w3.workspace.writeText(${lit(IMP)}, ${lit(JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [] }))});
      await w3.workspace.refresh();
    })()`);
    await page.evaluate(`w3.commands.execute("w3.imports.open")`);
    const row = `[...document.querySelectorAll(".imp-editor:not([hidden]) .imp-unlisted-row")].find((r) => /FailA\\.txt/.test(r.textContent))`;
    if (!(await soon(() => page.evaluate(`!!${row}`), 20000))) return fail("the Import Manager doesn't show the file as unlisted");
    await settled(page);
    chmodSync(list, 0o444);
    try { writeFileSync(list, readFileSync(list)); return fail("the list file can still be written after chmod (control)"); } catch { /* locked, as wanted */ }
    await k.clearToasts();
    await page.evaluate(`${row}.querySelector("button").click()`);
    if (!(await soon(() => k.toasts().then((t) => t.length > 0), 10000))) fail("a failed list write showed no error");
    await settled(page);
    if (JSON.stringify(listed()) !== "[]") fail(`the read-only list changed: ${lit(listed())}`);
    if (!(await dirty())) fail("the tab is clean although the list wasn't written");
    chmodSync(list, 0o644);
    await hands.key("s", "KeyS", 83, 2);
    if (!(await soon(async () => JSON.stringify(listed()) === JSON.stringify([A]), 10000))) fail(`Ctrl+S after the file became writable left the list at ${lit(listed())}`);
    await settled(page);
    if (await dirty()) fail("the tab is still dirty after the list was written");
  } finally {
    if (list) { try { chmodSync(list, 0o644); } catch { /* gone */ } }
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Map: Size Report opens a tab with the packed map's files: each import's packed size and share, an "unused" badge on
 *  the import nothing names (a unit's model field names the other), the archive's overhead and the total, which is the
 *  size of the file `project_pack` writes. */
async function sizeReport(page, found) {
  const fail = (what) => found.push(`size report: ${what}`);
  try {
    const k = await heightKit(page, "SizeReport");
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "umdl", value: "war3mapImported\\sizeused.mdl" }] });
    await k.save();
    const imported = join(k.root, "map", "war3mapImported");
    mkdirSync(imported, { recursive: true });
    writeFileSync(join(imported, "sizeused.mdl"), "made-up model text ".repeat(400));
    writeFileSync(join(imported, "sizeunused.blp"), "made-up texture bytes ".repeat(600));
    const IMP = "map/war3map.imp.json";
    const added = [{ flags: 13, path: "war3mapImported\\sizeused.mdl" }, { flags: 13, path: "war3mapImported\\sizeunused.blp" }];
    await page.evaluate(`(async () => { await w3.workspace.refresh(); await w3.workspace.filesReady();
      let d = { format: "w3proj.imports/1", version: 1, files: [] };
      try { d = JSON.parse(await w3.workspace.readText(${lit(IMP)})); } catch {}
      d.files.push(...${lit(added)});
      await w3.workspace.writeText(${lit(IMP)}, JSON.stringify(d, null, 2)); await w3.workspace.refresh(); })()`);
    await page.evaluate(`void w3.commands.execute("w3.sizeReport.open")`);
    await until("the size report rows", () => page.evaluate(`document.querySelectorAll(".size-file").length > 3 && !!document.querySelector(".size-total")`), 60000);
    const rows = await page.evaluate(`[...document.querySelectorAll(".size-file")].map((r) => ({ name: r.querySelector(".size-c0").textContent, unused: !!r.querySelector(".size-badge"), packed: r.querySelector(".size-c1").textContent }))`);
    const row = (n) => rows.find((r) => r.name.toLowerCase().endsWith(n));
    if (!row("sizeunused.blp")?.unused) fail(`the import nothing names isn't badged unused: ${lit(row("sizeunused.blp"))}`);
    if (!row("sizeused.mdl") || row("sizeused.mdl").unused) fail(`the import a unit's model field names: ${lit(row("sizeused.mdl"))}`);
    if (rows.some((r) => /^war3map\./i.test(r.name) && r.unused)) fail("a map file of the map is badged unused");
    const title = await page.evaluate(`document.querySelector(".size-total").title`);
    const total = Number(/^(\d+) bytes/.exec(title)?.[1]);
    const map = join(k.root, "..", "SizeReport.w3x");
    await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(k.root)}, output: ${lit(map)} })`);
    await until("the pack", () => existsSync(map), 30000);
    if (total !== statSync(map).size) fail(`the total says ${total} bytes, the packed map is ${statSync(map).size}`);
    const head = await page.evaluate(`[...document.querySelectorAll(".size-row.size-head, .size-overhead")].map((r) => r.textContent)`);
    if (head.length !== 2) fail(`the header and the overhead rows: ${lit(head)}`);
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** Map: Release (w3.project.release) runs the map check, the size report and the pack in a row. A clean project is packed
 *  (the command resolves with the map and its size, a notification says where; the file is there); one with an
 *  error-level problem is refused with it named, a notification with a Show Problems button, and no map file written. */
async function releaseCommand(page, found) {
  const fail = (what) => found.push(`release: ${what}`);
  const toast = () => page.evaluate(`[...document.querySelectorAll(".toast")].map((t) => ({ text: t.querySelector(".toast-body")?.textContent ?? "", buttons: [...t.querySelectorAll("button:not(.toast-close)")].map((b) => b.textContent) }))`);
  try {
    const k = await heightKit(page, "ReleaseCmd");
    await k.save();
    const target = join(k.root, "build");
    const maps = () => (existsSync(target) ? readdirSync(target).filter((n) => /\.w3[xm]$/i.test(n)) : []);
    // A stray file the import list doesn't name: a warning, which the release shows and counts without stopping.
    const imported = join(k.root, "map", "war3mapImported");
    mkdirSync(imported, { recursive: true });
    writeFileSync(join(imported, "releasestray.txt"), "made-up import ".repeat(20));
    await page.evaluate(`w3.workspace.refresh().then(() => w3.workspace.filesReady())`);
    const before = maps();
    const ok = JSON.parse(await page.evaluate(`w3.commands.execute("w3.project.release").then((r) => JSON.stringify(r), (e) => JSON.stringify({ threw: String(e) }))`));
    if (ok.threw) return fail(`the clean project's release threw: ${ok.threw}`);
    if (ok.refused || !ok.output || !existsSync(ok.output)) return fail(`a clean project wasn't packed: ${lit(ok)}`);
    if (statSync(ok.output).size !== ok.bytes) fail(`the size said (${ok.bytes}) isn't the map's (${statSync(ok.output).size})`);
    if (!(ok.unusedImports >= 1)) fail(`the unused import wasn't counted: ${lit(ok)}`);
    await until("the notification of the release", async () => (await toast()).some((t) => t.text.includes(ok.output)), 15000).catch(() => fail("no notification says where the map is"));
    if (maps().length <= before.length && !before.includes(ok.output.split(/[\\/]/).pop())) fail("no map file appeared in build/");
    await page.evaluate(`document.querySelectorAll(".toast-close").forEach((b) => b.click())`);

    // An error-level problem: the stray file's check turned to "error" by the project's [checks.severity].
    const toml = join(k.root, "w3proj.toml");
    writeFileSync(toml, `${readFileSync(toml, "utf8")}\n[checks.severity]\nunlistedImports = "error"\n`);
    await page.evaluate(`w3.workspace.refresh().then(() => w3.workspace.filesReady())`);
    rmSync(ok.output, { force: true });
    const refused = JSON.parse(await page.evaluate(`w3.commands.execute("w3.project.release").then((r) => JSON.stringify(r), (e) => JSON.stringify({ threw: String(e) }))`));
    if (refused.threw) return fail(`the refused release threw: ${refused.threw}`);
    if (!refused.refused || !(refused.errors >= 1) || !/unlistedImports/.test(refused.first ?? "")) return fail(`an error-level problem wasn't a refusal naming it: ${lit(refused)}`);
    if (existsSync(ok.output)) fail("a refused release wrote the map");
    if (maps().some((n) => !before.includes(n))) fail(`a refused release left a map in build/: ${lit(maps())}`);
    await until("the refusal's notification", async () => (await toast()).some((t) => /Release stopped/.test(t.text) && t.text.includes("unlistedImports") && t.buttons.includes("Show Problems")), 15000).catch(async () => fail(`no notification names the problem with a Show Problems button: ${lit(await toast())}`));
  } finally { await page.evaluate(`document.querySelectorAll(".toast-close").forEach((b) => b.click())`).catch(() => {}); await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

export { artModeReload, groundTextureReload, importArtReload, importedBlightWaterReload, importListCleanup,
  importListWriteFail, importPathTab, importSortImages, importTextureMove, importWarnings, importWriteOrder, releaseCommand, sizeReport };
