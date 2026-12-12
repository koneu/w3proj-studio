// The app smoke test's checks of the workbench: problems, explorer, hot exit, trust, extensions, text editors, keys, palette, window, tabs and undo stacks.
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { basename, cli, contextMenuItem, copyFileSync, cpSync, dirname, editTriggerTree, existsSync, FIXTURE,
  fixtureTriggerData, game, Hands, hash, heightKit, join, LINUX, lit, mapHash, mkdirSync, plainGridView, problems,
  readdirSync, readDiskFile, readFileSync, readMapFile, readTriggerTree, renameSync, restoreTriggerTree,
  restoreWindow, retype, rmSync, run, scriptOnDisk, settled, sleep, smokeId, snapshot, soon, spawnSync, startApp,
  statSync, symlinkSync, tmpdir, triggersAsPacked, until, work, writeFileSync, writeTriggerTree } from "../app-smoke.mjs";
import { configDirOf } from "../appctl.mjs";
import { linkPage } from "../page-link.mjs";
import { webProcesses } from "../webdriver.mjs";

/** The Problems view's ignore, on a new map with three triggers nothing runs (two of the bonus campaigns' quest library's
 *  kind, one not): Ignore on a report takes it out of the list and writes .w3proj/problems-ignore.json; "Show ignored"
 *  brings it back with an Un-ignore button; the one-click quest library rule ignores the two library triggers and not the
 *  third; list_problems leaves them out and counts them; saved and opened again they are still ignored; Un-ignore reports
 *  one again and empties the file's entry. */
async function problemsIgnore(page, found) {
  try {
  const fail = (what) => found.push(`problems ignore: ${what}`);
  const k = await heightKit(page, "ProblemsIgnore");
  const FILE = join(k.root, ".w3proj", "problems-ignore.json");
  const trigger = (id, name) => ({ type: 8, name, description: "", isComment: 0, id, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 0,
    ecas: [{ kind: 2, name: "PauseGame", enabled: true, params: [{ type: 0, value: "ConvertBoolean" }], children: [] }] });
  const rowOf = (text) => `[...document.querySelectorAll(".problem-row")].find((r) => r.textContent.includes("has no events") && r.textContent.includes(${lit(text)}))`;
  const has = (text) => page.evaluate(`!!${rowOf(text)}`);
  const press = (text, cls) => page.evaluate(`(() => { const b = ${rowOf(text)}?.querySelector("button.${cls}"); if (!b) return false; b.click(); return true; })()`);
  const toolbar = (cls) => page.evaluate(`document.querySelector("button.${cls}")?.textContent ?? null`);
  const click = (cls) => page.evaluate(`(() => { const b = document.querySelector("button.${cls}"); if (!b) return false; b.click(); return true; })()`);
  const stored = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : null);
  const check = async () => { await page.evaluate(`w3.commands.execute("w3.problems.run")`); await settled(page); };
  const names = ["Quest Smoke Completed", "Quest Smoke Update1", "Orphan Smoke"];
  try {
    await writeTriggerTree(page, { reforged: true, version: 7, counts: [], unknown: 2, variables: [], items: names.map((n, i) => trigger(50331649 + i, n)) });
    await page.evaluate(`w3.views.show("problems")`);
    await check();
    for (const n of names) await until(`a report of ${n}`, () => has(n), 30000).catch(() => fail(`no "Triggers nothing runs" report for ${n}`));
    if (await has("Orphan Smoke") && await toolbar("problems-show-ignored")) fail("Show ignored is offered before anything is ignored");
    if (!(await toolbar("problems-ignore-library"))) fail("the quest library button isn't offered for Quest ... Completed / Update1");

    // Ignore one report.
    if (!(await press("Orphan Smoke", "problem-ignore"))) fail("a report has no Ignore button");
    await until("the report gone", async () => !(await has("Orphan Smoke")), 10000).catch(() => fail("Ignore left the report in the list"));
    await until("the ignore file", async () => !!stored(), 10000).catch(() => fail("Ignore wrote no .w3proj/problems-ignore.json"));
    if (JSON.stringify(stored()?.items) !== JSON.stringify([{ check: "triggerNoEvents", about: "Orphan Smoke" }])) fail(`the ignore file holds ${lit(stored())}`);
    if (!(await has("Quest Smoke Completed"))) fail("ignoring one report hid the others");
    if (!/Show ignored \(1\)/.test((await toolbar("problems-show-ignored")) ?? "")) fail(`the toggle says ${lit(await toolbar("problems-show-ignored"))}`);

    // Show ignored: it is back, marked, with Un-ignore.
    await click("problems-show-ignored");
    await until("the ignored report shown", () => has("Orphan Smoke"), 10000).catch(() => fail("Show ignored didn't list the ignored report"));
    if (!(await page.evaluate(`${rowOf("Orphan Smoke")}?.classList.contains("ignored")`))) fail("the shown ignored report isn't marked");
    if (!(await page.evaluate(`!!${rowOf("Orphan Smoke")}?.querySelector("button.problem-unignore")`))) fail("the shown ignored report has no Un-ignore");
    await click("problems-show-ignored");
    await until("the ignored report hidden again", async () => !(await has("Orphan Smoke")), 10000).catch(() => fail("Hide ignored left the report"));

    // The quest library in one click; the third trigger is not part of it.
    if (!(await click("problems-ignore-library"))) fail("no quest library button");
    await until("the library hidden", async () => !(await has("Quest Smoke Completed")) && !(await has("Quest Smoke Update1")), 10000).catch(() => fail("the quest library button left its reports"));
    if (!(await toolbar("problems-show-ignored"))?.includes("(3)")) fail(`the toggle says ${lit(await toolbar("problems-show-ignored"))} after the library rule`);
    if (JSON.stringify(stored()?.rules) !== JSON.stringify(["bonusQuestLibrary"])) fail(`the ignore file's rules: ${lit(stored())}`);

    // list_problems: none of the three, and a count.
    const listed = await k.tool("list_problems", {});
    const text = JSON.stringify(listed);
    if (names.some((n) => text.includes(`"${n}"`)) || !/3 reports are ignored/.test(text)) fail(`list_problems: ${text.slice(0, 500)}`);

    // What Build/pack asks for (runChecked) leaves them out too and counts them.
    const packed = await page.evaluate(`(async () => { const r = await (await w3.services.get("w3.problems")).runChecked(); return { ignored: r.ignored, left: r.problems.filter((p) => p.message.includes("has no events")).map((p) => p.about ?? p.location ?? "") }; })()`);
    if (packed.ignored !== 3 || names.some((n) => packed.left.includes(n))) fail(`the check before packing: ${lit(packed)}`);

    // Saved and opened again: still ignored.
    await k.save();
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(k.root)}); })()`);
    await settled(page);
    await page.evaluate(`w3.views.show("problems")`);
    await check();
    await until("the Problems view's other reports", () => page.evaluate(`!!document.querySelector(".problems-head")`), 30000).catch(() => fail("the Problems view shows nothing after reopening"));
    if ((await has("Orphan Smoke")) || (await has("Quest Smoke"))) fail("a reopened project reports its ignored triggers again");
    if (!/Show ignored \(3\)/.test((await toolbar("problems-show-ignored")) ?? "")) fail(`after reopening the toggle says ${lit(await toolbar("problems-show-ignored"))}`);

    // Un-ignore the first one (listed through Show ignored).
    await click("problems-show-ignored");
    await until("the ignored reports shown", () => has("Orphan Smoke"), 10000).catch(() => fail("Show ignored lists nothing after reopening"));
    if (!(await press("Orphan Smoke", "problem-unignore"))) fail("no Un-ignore button");
    await until("Orphan back in the file", async () => stored()?.items?.length === 0, 10000).catch(() => fail(`Un-ignore left ${lit(stored())}`));
    await click("problems-show-ignored");
    await until("Orphan listed", () => has("Orphan Smoke"), 10000).catch(() => fail("an un-ignored report isn't listed"));
    if (await has("Quest Smoke")) fail("un-ignoring one report brought the library back");

    // 'Disable this check for the project' in a folder without w3proj.toml makes the file ("format = 1", then [checks]
    // disable = [...]) and the check's group goes. Control: the folder had a manifest, which is removed first.
    const MANIFEST = join(k.root, "w3proj.toml");
    rmSync(MANIFEST, { force: true });
    if (existsSync(MANIFEST)) fail("the project's w3proj.toml couldn't be removed (control)");
    await click("problems-show-ignored"); // back to the plain list
    await check();
    await until("a report of Orphan Smoke before disabling", () => has("Orphan Smoke"), 30000).catch(() => fail("no report of Orphan Smoke before disabling (control)"));
    const groupHead = `(() => { const r = ${rowOf("Orphan Smoke")}; return r?.closest(".tree")?.previousElementSibling ?? null; })()`;
    const groupTitle = await page.evaluate(`(${groupHead})?.firstChild?.textContent?.replace(/^[▸▾]\\s*/, "") ?? null`);
    const pressed = await page.evaluate(`(() => { const b = ${groupHead}?.querySelector("button.problem-disable-check"); if (!b) return false; b.click(); return true; })()`);
    if (!pressed) fail(`the group of "has no events" (${lit(groupTitle)}) has no Disable this check button`);
    else {
      await until("w3proj.toml made", async () => existsSync(MANIFEST), 15000).catch(() => fail("Disable this check made no w3proj.toml in a folder without one"));
      await until("the check gone", async () => !(await has("Orphan Smoke")) && !(await page.evaluate(`[...document.querySelectorAll(".problems-head")].some((e) => e.firstChild?.textContent?.includes(${lit(groupTitle ?? "")}))`)), 30000)
        .catch(() => fail("the disabled check's reports or group are still listed"));
      const toml = existsSync(MANIFEST) ? readFileSync(MANIFEST, "utf8").replace(/\r\n/g, "\n") : "";
      if (!/^format = 1\n\n?\[checks\]\ndisable = \["triggerNoEvents"\]\n?$/.test(toml)) fail(`w3proj.toml reads ${lit(toml)}, not format = 1, then [checks] disable = ["triggerNoEvents"]`);
    }
  } finally {
    await page.evaluate(`w3.editors.closeAll()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The Problems list follows the project: once it has run, a trigger saved without events appears without pressing Run,
 *  and saving the tree without it clears it again; with problems.autoRun off nothing reruns (the check's run count, a
 *  User Timing measure, stays) and the list keeps what it had. */
async function problemsLive(page, found) {
  try {
  const fail = (what) => found.push(`problems live: ${what}`);
  await heightKit(page, "ProblemsLive");
  const trigger = (id, name) => ({ type: 8, name, description: "", isComment: 0, id, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 0,
    ecas: [{ kind: 2, name: "PauseGame", enabled: true, params: [{ type: 0, value: "ConvertBoolean" }], children: [] }] });
  const tree = (names) => ({ reforged: true, version: 7, counts: [], unknown: 2, variables: [], items: names.map((n, i) => trigger(50331649 + i, n)) });
  const has = () => page.evaluate(`[...document.querySelectorAll(".problem-row")].some((r) => r.textContent.includes("Live Smoke"))`);
  const runs = () => page.evaluate(`performance.getEntriesByName("problems:triggerNoEvents").length`);
  try {
    await writeTriggerTree(page, tree([]));
    await page.evaluate(`w3.views.show("problems")`);
    await page.evaluate(`w3.commands.execute("w3.problems.run")`);
    await settled(page);
    if (await has()) return fail("a report of Live Smoke before it exists");
    await writeTriggerTree(page, tree(["Live Smoke"]));
    await until("the report without pressing Run", has, 30000).catch(() => fail("a saved trigger without events isn't listed by itself"));
    await writeTriggerTree(page, tree([]));
    await until("the report gone without pressing Run", async () => !(await has()), 30000).catch(() => fail("the fixed and saved trigger is still listed"));
    await page.evaluate(`w3.settings.set("problems.autoRun", false)`);
    const before = await runs();
    await writeTriggerTree(page, tree(["Live Smoke"]));
    await sleep(6000);
    if ((await runs()) !== before) fail("with problems.autoRun off the checks ran again");
    if (await has()) fail("with problems.autoRun off the list changed by itself");
  } finally {
    await page.evaluate(`w3.settings.set("problems.autoRun", undefined)`);
    await page.evaluate(`w3.editors.closeAll()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** What the Object Editor, the Import Manager and the model viewer remember of their view when the tabs close (the tab's
 *  viewState, kept in the webview's storage) comes back when the project's tabs are restored: the lists' scroll
 *  places, and the model viewer's camera (stored one put in, as a last session would have left it). Needs the game
 *  (a model of its own to open). */
async function viewStateReopen(page, found) {
  try {
  const fail = (what) => found.push(`view state reopen: ${what}`);
  if (!game) { console.log("view state reopen: skipped, needs W3PROJ_GAME"); return; }
  const k = await heightKit(page, "ViewStateReopen");
  const tabOf = (p) => `w3Workbench.editors.tabs.find((t) => t.path === ${lit(p)})`;
  const storeKey = `(() => { const r = w3.workspace.project().root.replace(/[\\\\/]+$/, ""); return "w3.openEditors:" + (/^[A-Za-z]:/.test(r) ? r.toLowerCase() : r); })()`;
  const stored = (path) => page.evaluate(`JSON.parse(localStorage.getItem(${storeKey}) ?? "null")?.tabs?.find((t) => t.path === ${lit(path)})?.view ?? null`);
  // Many entries to scroll in: 70 original units for the Object Editor, 70 imported files for the Import Manager, a model.
  const bases = "hpea hfoo hrif hkni hmpr hsor hmtm hgyr hgry hspt hdhw hdrg hphx hcth hmil hbot hdes hbsh hwat hmtt opeo ogru ohun ocat otau ospw orai oshm okod ohun owyv odoc ogre oshm otbr uaco ugho ucry uobs ushd ufro ubsp unec uban uabo uske ugar uloc umtw ucrm udes ufrm ewsp earc esen edry ebal edoc ehip echm emtg efdr ewar edot nspd nskm nspp nzom nfro ngnw".split(" ");
  const w3u = "map/war3map.w3u.json", MODEL = "map/war3mapImported/waterfall.mdx";
  const units = { format: "w3proj.objects/1", version: 3, original: [...new Set(bases)].map((base) => ({ base, end: base, mods: [{ field: "uhpm", type: "int", value: 100 }] })), custom: [] };
  await page.evaluate(`(async () => {
    await w3.workspace.writeText(${lit(w3u)}, ${lit(JSON.stringify(units, null, 2))});
    const files = [];
    for (let i = 0; i < 70; i++) { const name = "note" + String(i).padStart(2, "0") + ".txt"; await w3.workspace.writeText("map/war3mapImported/" + name, "x" + i); files.push({ flags: 13, path: "war3mapImported\\\\" + name }); }
    await w3.workspace.writeText("map/war3map.imp.json", JSON.stringify({ format: "w3proj.imports/1", version: 1, files }, null, 2));
    const b = await w3Workbench.game.read("Doodads/Terrain/CliffDoodad/Waterfall/Waterfall.mdx"); await w3.workspace.writeBytes(${lit(MODEL)}, b);
    await w3.workspace.refresh();
  })()`);
  await settled(page);
  const impScroll = () => page.evaluate(`document.querySelector(".editor-pane:not([hidden]) .imp-main")?.scrollTop ?? -1`);
  const close = async () => { await page.evaluate(`w3.editors.closeAll()`); await settled(page); };
  const objScroll = () => page.evaluate(`document.querySelector(".editor-pane:not([hidden]) .obj-list")?.scrollTop ?? -1`);
  const scrollTo = (selector, top) => page.evaluate(`(() => { const e = document.querySelector(".editor-pane:not([hidden]) ${selector}"); e.scrollTop = ${top}; return e.scrollTop; })()`);

  // One tab at a time: a tab that isn't in front has its scroll reset by the browser, so only the front one is remembered.
  /** Opens a tab by `open` (page expression), scrolls `selector` there, closes everything, restores, and says where the
   *  scrolled thing is then. `path`: the tab's path (a command's tab: found by `providerId`). */
  const round = async (what, open, ready, selector, top) => {
    await page.evaluate(open);
    await until(`${what} ready`, () => page.evaluate(ready), 30000).catch(() => fail(`${what} didn't open (control)`));
    await settled(page);
    const at = await scrollTo(selector, top);
    if (at < 100) fail(`${what} scrolled to ${at}, not ${top} (control)`);
    const path = await page.evaluate(`w3.editors.activePath() ?? null`);
    await close();
    const kept = await stored(path);
    if (!(kept?.scroll > 100)) fail(`closing the tabs kept ${what}'s place as ${lit(kept)}`);
    await page.evaluate(`w3.editors.restore()`);
    await until(`${what} back`, () => page.evaluate(`w3.editors.activePath() === ${lit(path)} && !!document.querySelector(".editor-pane:not([hidden]) ${selector}")`), 30000)
      .catch(async () => fail(`${what} didn't come back: tabs ${lit(await page.evaluate(`w3Workbench.editors.tabs.map((t) => t.path)`))}, stored ${lit(await stored(path))}`));
    await until(`${what} scrolled back`, async () => Math.abs((await page.evaluate(`document.querySelector(".editor-pane:not([hidden]) ${selector}")?.scrollTop ?? -1`)) - at) <= 2, 15000)
      .catch(async () => fail(`${what} came back at ${await page.evaluate(`document.querySelector(".editor-pane:not([hidden]) ${selector}")?.scrollTop ?? -1`)}, not ${at}`));
    await close();
  };
  await round("the Object Editor's list", `w3.editors.open(${lit(w3u)})`, `document.querySelectorAll(".editor-pane:not([hidden]) .obj-list > *").length > 20`, ".obj-list", 400);
  await round("the Import Manager's list", `w3.commands.execute("w3.imports.open")`,
    `(document.querySelector(".editor-pane:not([hidden]) .imp-main")?.scrollHeight ?? 0) > (document.querySelector(".editor-pane:not([hidden]) .imp-main")?.clientHeight ?? 0) + 200`, ".imp-main", 300);

  // ---- A tab in the background when the tabs close: its list's place is the one it had when it went back ----
  await page.evaluate(`w3.editors.open(${lit(w3u)})`);
  await until("the object list", () => page.evaluate(`document.querySelectorAll(".editor-pane:not([hidden]) .obj-list > *").length > 20`), 30000);
  await settled(page);
  const bgAt = await scrollTo(".obj-list", 350);
  if (bgAt < 100) fail(`the Object Editor's list scrolled to ${bgAt} (control)`);
  await page.evaluate(`w3.commands.execute("w3.imports.open")`);
  await until("the Import Manager in front", () => page.evaluate(`!!document.querySelector(".editor-pane:not([hidden]) .imp-main")`), 30000);
  await settled(page);
  await close();
  const keptBg = await stored(w3u);
  if (!(keptBg?.scroll >= bgAt - 2 && keptBg?.scroll <= bgAt + 2)) fail(`the Object Editor's tab in the background kept its place as ${lit(keptBg)}, not ${bgAt}`);
  await page.evaluate(`w3.editors.restore()`);
  await until("the active tab back", () => page.evaluate(`!!document.querySelector(".editor-pane:not([hidden]) .imp-main")`), 30000).catch(() => fail("the Import Manager didn't come back in front"));
  await page.evaluate(`w3.editors.open(${lit(w3u)})`);
  await until("the background tab's list scrolled back", async () => Math.abs((await objScroll()) - bgAt) <= 2, 15000)
    .catch(async () => fail(`the Object Editor's list, a background tab at the close, came back at ${await objScroll()}, not ${bgAt}`));
  await close();

  // ---- The model viewer's camera: what the tab keeps on closing, and a stored one (as an earlier session left it) back ----
  await page.evaluate(`w3.editors.open(${lit(MODEL)}, "w3.modelViewer")`);
  await until("the model viewer", () => page.evaluate(`!!${tabOf(MODEL)}?.instance?.viewState`), 30000);
  await settled(page);
  await close();
  const keptModel = await stored(MODEL);
  if (!keptModel?.camera || typeof keptModel.camera.distance !== "number") fail(`closing the tabs kept the model viewer's camera as ${lit(keptModel)}`);
  const camera = { target: [11, -7, 50], distance: 777, yaw: 1.3, pitch: 0.4 };
  await page.evaluate(`(() => { const key = ${storeKey}, s = JSON.parse(localStorage.getItem(key)); s.tabs = s.tabs.map((t) => t.path === ${lit(MODEL)} ? { ...t, view: { camera: ${lit(camera)} } } : t); localStorage.setItem(key, JSON.stringify(s)); })()`);
  await page.evaluate(`w3.editors.restore()`);
  await until("the model viewer back", () => page.evaluate(`!!${tabOf(MODEL)}?.instance?.viewState`), 30000).catch(() => fail("the model viewer's tab didn't come back"));
  const modelBack = await page.evaluate(`${tabOf(MODEL)}?.instance?.viewState?.().camera ?? null`);
  const near = (a, b) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) < 0.01);
  if (!modelBack || !near([...modelBack.target, modelBack.distance, modelBack.yaw, modelBack.pitch], [...camera.target, camera.distance, camera.yaw, camera.pitch])) fail(`the model viewer's camera came back as ${lit(modelBack)}, not ${lit(camera)}`);
  await close();
  } finally {
    await restoreWindow(page).catch(() => {});
  }
}

/** The Problems view's "Melee checks" row (Auto / Always / Never) after a run: a click rewrites `melee` in w3proj.toml, and
 *  with "Never" the AI tool check_melee refuses, naming the setting; Auto and Always make it run again. */
async function problemsMeleeSetting(page, found) {
  try {
  const fail = (what) => found.push(`problems melee setting: ${what}`);
  const k = await heightKit(page, "MeleeSetting");
  const { hands, root } = k;
  const toml = () => (existsSync(join(root, "w3proj.toml")) ? readFileSync(join(root, "w3proj.toml"), "utf8") : "");
  const melee = () => /^melee\s*=\s*"(\w+)"/m.exec(toml())?.[1] ?? null;
  const row = () => page.evaluate(`[...document.querySelectorAll(".problems-melee button")].map((b) => b.textContent + (b.disabled ? "*" : ""))`);
  const refusal = async () => k.tool("check_melee", {}).then(() => null, (e) => e.message);
  await page.evaluate(`w3.views.show("problems")`);
  if ((await page.evaluate(`document.querySelector(".problems-melee")`)) !== null) fail("the Melee checks row is there before the checks ran");
  await page.evaluate(`w3.commands.execute("w3.problems.run")`);
  await until("the Melee checks row after a run", async () => (await row()).length === 3, 60000).catch(async () => fail(`no Melee checks row after a run: ${lit(await row())}`));
  if (lit(await row()) !== lit(["Auto (Melee flag)*", "Always", "Never"])) fail(`the row is ${lit(await row())}, not Auto chosen of Auto / Always / Never`);
  const choose = async (label, want) => {
    await hands.click(".problems-melee button", label);
    await until(`${want ?? "no melee line"} in w3proj.toml`, () => melee() === want, 15000).catch(() => fail(`${label} wrote ${lit(toml())}, not ${want === null ? "no melee line" : `melee = "${want}"`}`));
    await until(`${label} chosen in the row`, async () => (await row()).some((b) => b.startsWith(label) && b.endsWith("*")), 15000).catch(async () => fail(`after ${label} the row is ${lit(await row())}`));
  };
  // Control: with the setting off its way (Auto) the tool runs.
  const before = await refusal();
  if (before) fail(`check_melee under Auto refused: ${before}`);
  await choose("Never", "off");
  const off = await refusal();
  if (!off || !/melee/.test(off) || !/\[checks\] melee/.test(off)) fail(`check_melee under Never answered ${lit(off)}, not the refusal naming the setting`);
  await choose("Always", "on");
  const on = await refusal();
  if (on) fail(`check_melee under Always refused: ${on}`);
  await choose("Never", "off");
  await choose("Auto (Melee flag)", null); // the default: the line goes
  const auto = await refusal();
  if (auto) fail(`check_melee under Auto again refused: ${auto}`);
  await settled(page);
  } finally {
    await restoreWindow(page).catch(() => {});
  }
}

/** The minimap panel's three toggles: Show Neutral Buildings (a gold mine's icon), Show Creep Camp icons (a camp of two
 *  creeps) and View Game Minimap (the stored picture, which has no units: a footman's dot goes). Each changes the picture,
 *  and switched back it is the same picture again (the control); the commands switch the settings. Placed trees show on
 *  the panel and go with their undo. */
async function minimapPanelToggles(page, found) {
  const fail = (what) => found.push(`minimap panel toggles: ${what}`);
  const k = await heightKit(page, "MinimapToggles");
  try {
    await page.evaluate(`w3.settings.set("terrain.minimap.panel", true, "user")`);
    const panel = () => page.evaluate(`(() => { const c = [...document.querySelectorAll(".terrain-minimap-canvas")].filter((e) => e.offsetParent && !e.closest("[hidden]")).pop(); return c ? [...c.getContext("2d").getImageData(0, 0, c.width, c.height).data] : null; })()`);
    const apart = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 30) n++; return n; };
    const set = async (key, value) => { await page.evaluate(`w3.settings.set(${lit(key)}, ${lit(value)}, "user")`); await settled(page); await sleep(1800); await settled(page); };
    await k.tool("place_objects", { objects: [{ id: "ngol", x: 1024, y: 1024, player: 28 }, { id: "ngrk", x: -1024, y: -1024, player: 25 }, { id: "ngrk", x: -1000, y: -1000, player: 25 }], ignoreRoom: true });
    await k.save();
    // A footman: View Game Minimap leaves out the units.
    await k.tool("place_objects", { objects: [{ id: "hfoo", x: 0, y: 1500, player: 1 }], ignoreRoom: true });
    await settled(page);
    await sleep(1800);
    await settled(page);
    const base = await panel();
    if (!base) return fail("no minimap panel is shown");
    for (const [key, dflt, what, least] of [["terrain.minimap.showNeutralBuildings", true, "Show Neutral Buildings (the gold mine's icon)", 20], ["terrain.minimap.showCreepCamps", false, "Show Creep Camp icons (the camp's icon)", 20], ["terrain.minimap.gameMinimap", false, "View Game Minimap (the footman's dot)", 3]]) {
      if (await k.setting(key) !== dflt && await k.setting(key) !== undefined) fail(`${key} starts as ${await k.setting(key)}, not ${dflt}`);
      await set(key, !dflt);
      const changed = apart(base, await panel());
      if (changed < least) fail(`${what}: switched ${!dflt} the panel changed by ${changed} pixels, at least ${least} expected`);
      await set(key, dflt);
      const back = apart(base, await panel());
      if (back > 2) fail(`${what}: switched back the panel is ${back} pixels apart from before`);
    }
    // Placed trees show on it, undone they are gone (the colours kept from one picture to the next are the types', not the
    // map's), and the trees undone while the picture with them is being made never stay on it.
    const trees = { objects: [0, 1, 2, 3].map((i) => ({ id: "LTlt", x: -1600 + 128 * i, y: 1600 })), ignoreRoom: true };
    const rest = async () => { await settled(page); await sleep(1800); await settled(page); };
    await k.tool("place_objects", trees);
    await rest();
    const placed = apart(base, await panel());
    if (placed < 3) fail(`four trees placed changed the panel by ${placed} pixels, at least 3 expected`);
    // A tool's edit is taken back by undo_last_edit, the editor's own (below) by Undo.
    await k.tool("undo_last_edit");
    await rest();
    const undone = apart(base, await panel());
    if (undone > 2) fail(`the trees undone, the panel is ${undone} pixels apart from before`);
    await k.tool("place_objects", trees);
    await sleep(1210);
    await k.tool("undo_last_edit");
    await rest();
    const overtaken = apart(base, await panel());
    if (overtaken > 2) fail(`the trees undone while the panel was drawn: it is ${overtaken} pixels apart from before`);
    // Everything deleted in the editor, and Undo: at rest, and while the panel is drawn without them.
    await k.tool("place_objects", trees);
    await rest();
    const full = await panel();
    for (const [when, wait] of [["at rest", rest], ["while the panel was drawn", () => sleep(1210)]]) {
      await k.focusMap();
      await k.run("w3.terrain.selectAll");
      await k.run("w3.terrain.selection.delete");
      await wait();
      const gone = wait === rest ? apart(full, await panel()) : null;
      if (gone !== null && gone < 3) fail(`everything deleted changed the panel by ${gone} pixels, at least 3 expected`);
      await k.run("workbench.undo");
      await rest();
      const again = apart(full, await panel());
      if (again > 2) fail(`everything deleted and undone ${when}: the panel is ${again} pixels apart from before`);
    }
    // The command switches the setting.
    await k.run("w3.terrain.minimap.toggleGameMinimap");
    if (await k.setting("terrain.minimap.gameMinimap") !== true) fail("Minimap: Toggle View Game Minimap didn't switch the setting on");
    await k.run("w3.terrain.minimap.toggleGameMinimap");
  } finally {
    await page.evaluate(`(() => { for (const k of ["panel", "showNeutralBuildings", "showCreepCamps", "gameMinimap"]) w3.settings.set("terrain.minimap." + k, undefined, "user"); w3.editors.closeAll(); })()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The Explorer and Go to File show what is on disk: none of the virtual map/ files; terrain.json opens the terrain editor
 *  (its tab says Terrain); deleting map/terrain/ counts the terrain editor's unsaved changes; build/ is shown on request,
 *  its files where they are. */
async function explorerRealFiles(page, found) {
  const fail = (what) => found.push(`explorer real files: ${what}`);
  const k = await heightKit(page, "RealFiles");
  try {
    await k.save();
    await settled(page);
    const rows = () => page.evaluate(`[...document.querySelectorAll(".sidebar .tree-row")].map((r) => r.title.split(" — ")[0])`);
    const click = (path, ctrl = false) => page.evaluate(`(() => { const r = [...document.querySelectorAll(".sidebar .tree-row")].find((x) => x.title.split(" — ")[0] === ${lit(path)}); r?.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: ${ctrl} })); return !!r; })()`);
    if (!(await rows()).includes("map")) await page.evaluate(`document.querySelectorAll("button.activity")[0].click()`);
    await until("the Explorer", async () => (await rows()).includes("map/terrain"), 10000);
    await click("map/terrain");
    await until("map/terrain opened", async () => (await rows()).includes("map/terrain/terrain.json"), 10000);
    // Every row is something on disk.
    const shown = await rows();
    const missing = shown.filter((p) => !existsSync(join(k.root, p)));
    if (missing.length) fail(`listed but not on disk: ${lit(missing)}`);
    if (!shown.includes("map/war3map.w3i.json")) fail(`control: the map's own files are missing: ${lit(shown)}`);
    if (shown.some((p) => p === "build" || p.startsWith("build/"))) fail("build/ is shown without being asked for");
    // The app's own list still has the virtual ones: its editors read and save through them.
    if (!(await page.evaluate(`w3.workspace.files().some((f) => f.path === "map/war3map.w3e.txt" && f.virtual)`))) fail("the app's file list has no virtual terrain file");
    await page.evaluate(`w3.editors.closeAll()`);
    await click("map/terrain/terrain.json");
    await until("the terrain editor from terrain.json", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt" && !!document.querySelector(".terrain-tab")`), 30000);
    const label = await page.evaluate(`document.querySelector(".tab.active .tab-label")?.textContent ?? null`);
    if (label !== "Terrain") fail(`the terrain editor's tab says ${lit(label)}`);
    // Go to File: real files only.
    await page.evaluate(`(() => { window.__realPick = w3Workbench.quickInput.pick; window.__items = null; w3Workbench.quickInput.pick = async (items) => { window.__items = items.map((i) => i.value); return undefined; }; })()`);
    await page.evaluate(`w3.commands.execute("workbench.quickOpen")`);
    const items = (await page.evaluate(`window.__items`)) ?? [];
    const gone = items.filter((p) => !existsSync(join(k.root, p)));
    if (!items.includes("map/terrain/terrain.json") || gone.length) fail(`Go to File offers ${lit(gone)} that aren't on disk, of ${items.length}`);
    // Deleting the real terrain folder counts what the terrain editor hasn't saved, though its file isn't in the folder.
    await page.evaluate(`(() => { window.__realAsk = w3.window.askDelete; window.__asked = []; w3.window.askDelete = async (m) => { window.__asked.push(m); return false; }; w3Workbench.editors.tabs.find((t) => t.path === "map/war3map.w3e.txt").dirty = true; })()`);
    await click("map/terrain", true);
    await settled(page);
    await page.evaluate(`document.querySelector(".sidebar .tree").dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", code: "Delete", bubbles: true }))`);
    await until("the delete question", () => page.evaluate(`window.__asked.length > 0`), 10000).catch(() => {});
    const asked = await page.evaluate(`window.__asked[0] ?? null`);
    if (!/Unsaved changes in map\/war3map\.w3e\.txt/.test(asked ?? "")) fail(`deleting map/terrain with unsaved terrain edits asked ${lit(asked)}`);
    if (!existsSync(join(k.root, "map", "terrain", "terrain.json"))) fail("a cancelled delete removed the terrain");
    await page.evaluate(`w3Workbench.editors.tabs.find((t) => t.path === "map/war3map.w3e.txt").dirty = false; undefined`);
    // build/ on request, its files where they are.
    await page.evaluate(`w3.commands.execute("w3.explorer.toggleBuild")`);
    await until("build/ listed", async () => (await rows()).includes("build"), 10000).catch(() => fail("build/ didn't appear"));
    await click("build");
    await until("build/derived", async () => (await rows()).includes("build/derived"), 10000).catch(() => fail("no build/derived"));
    await click("build/derived");
    await until("the pathing file", async () => (await rows()).includes("build/derived/war3map.wpm"), 10000).catch(async () => fail(`build/derived shows ${lit((await rows()).filter((p) => p.startsWith("build")))}`));
    await page.evaluate(`w3.commands.execute("w3.explorer.toggleBuild")`);
    await until("build/ hidden again", async () => !(await rows()).includes("build"), 10000).catch(() => fail("build/ stayed"));
  } finally {
    await page.evaluate(`(() => { if (window.__realAsk) w3.window.askDelete = window.__realAsk; if (window.__realPick) w3Workbench.quickInput.pick = window.__realPick; delete window.__realAsk; delete window.__realPick; w3.settings.set("explorer.showBuild", undefined); w3.editors.closeAll(); })()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The Explorer's drag and drop: Ctrl+drag copies (name copy.ext on a clash), files dropped from the operating system
 *  are written into the folder (into map/ with an import entry), and moving an import inside map/ goes through the
 *  Import Manager's Change path: references follow on request, as one undo step. The OS drop is simulated: a "drop"
 *  event with a DataTransfer holding File objects, fired at the row (the webview gives no disk path either). */
async function explorerDrag(page, found) {
  const fail = (what) => found.push(`explorer drag: ${what}`);
  const k = await heightKit(page, "ExplorerDrag");
  try {
    const rows = () => page.evaluate(`[...document.querySelectorAll(".sidebar .tree-row")].map((r) => r.title.split(" — ")[0])`);
    const paths = () => page.evaluate(`w3.workspace.files().map((f) => f.path)`);
    const imports = async () => JSON.parse(await page.evaluate(`w3.workspace.readText("map/war3map.imp.json")`)).files.map((f) => f.path);
    await page.evaluate(`(async () => {
      await w3.workspace.writeText("map/war3mapImported/Ref.txt", "ref");
      await w3.workspace.writeText("map/war3map.imp.json", ${lit(JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [{ flags: 21, path: "war3mapImported\\Ref.txt" }] }))});
      await w3.workspace.writeText("map/User.txt", "uses war3mapImported\\\\Ref.txt here");
      await w3.workspace.writeText("docs/a.txt", "a");
      await w3.workspace.writeText("docs/keep.txt", "k");
      await w3.workspace.refresh();
    })()`);
    await settled(page);
    if (!(await rows()).includes("map")) await page.evaluate(`document.querySelectorAll("button.activity")[0].click()`);
    await until("docs listed", async () => (await rows()).includes("docs"), 10000);
    const row = (path) => `[...document.querySelectorAll(".sidebar .tree-row")].find((x) => x.title.split(" — ")[0] === ${lit(path)})`;
    await page.evaluate(`(() => { const r = ${row("docs")}; r?.dispatchEvent(new MouseEvent("click", { bubbles: true })); })()`);
    await until("docs/a.txt listed", async () => (await rows()).includes("docs/a.txt"), 10000);
    // Drags a row onto another, as the browser does: dragstart on the source, drop on the target (ctrl for a copy).
    const drag = (from, to, ctrl) => page.evaluate(`(() => {
      const dt = new DataTransfer(), src = ${row(from)}, dst = ${to ? row(to) : `document.querySelector(".sidebar .tree")`};
      if (!src || !dst) return false;
      src.dispatchEvent(new DragEvent("dragstart", { bubbles: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, ctrlKey: ${!!ctrl}, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, ctrlKey: ${!!ctrl}, dataTransfer: dt }));
      src.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: dt }));
      return true;
    })()`);
    await page.evaluate(`(() => { window.__errs = []; window.__warned = null; window.__warnAnswer = "Move"; window.__keptWarn = w3.window.showWarning; w3.window.showWarning = async (m) => { window.__warned = m; return window.__warnAnswer; }; window.__origErr = w3.window.showError; w3.window.showError = (m) => { window.__errs.push(m); }; })()`);
    // 1. Ctrl+drag copies; a second one finds the name taken.
    if (!(await drag("docs/a.txt", "map"))) return fail("no rows to drag");
    await until("moved", async () => (await paths()).includes("map/a.txt"), 10000).catch(() => fail("control: a plain drag didn't move docs/a.txt into map/"));
    await drag("map/a.txt", "docs", true);
    await until("copied", async () => (await paths()).includes("docs/a.txt"), 10000).catch(() => fail("Ctrl+drag didn't copy"));
    if (!(await paths()).includes("map/a.txt")) fail("Ctrl+drag moved instead of copying");
    await drag("map/a.txt", "docs", true);
    await until("a second copy", async () => (await paths()).includes("docs/a copy.txt"), 10000).catch(async () => fail(`a copy onto a taken name made ${lit((await paths()).filter((p) => p.startsWith("docs")))}, not docs/a copy.txt`));
    if ((await page.evaluate(`window.__errs`)).length) fail(`errors: ${lit(await page.evaluate(`window.__errs`))}`);
    // A copy into map/ is on the import list (a plain move isn't: it only changes where the file is).
    await drag("docs/keep.txt", "map", true);
    await until("copy in map", async () => (await paths()).includes("map/keep.txt"), 10000).catch(() => fail("Ctrl+drag into map/ didn't copy"));
    await until("its import entry", async () => (await imports()).some((p) => /keep\.txt$/i.test(p)), 10000).catch(async () => fail(`a file copied into map/ isn't on the import list: ${lit(await imports())}`));
    if ((await page.evaluate(`window.__errs`)).length) fail(`errors: ${lit(await page.evaluate(`window.__errs`))}`);
    // 2. A drop from the operating system.
    const osDrop = (target, names) => page.evaluate(`(() => {
      const dt = new DataTransfer();
      for (const n of ${lit(names)}) dt.items.add(new File([new TextEncoder().encode("from outside " + n)], n));
      const dst = ${target ? row(target) : `document.querySelector(".sidebar .tree")`};
      dst.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
      return true;
    })()`);
    await osDrop("docs", ["Outside.txt", "a.txt"]);
    await until("os files in docs", async () => (await paths()).includes("docs/Outside.txt"), 10000).catch(async () => fail(`a file dropped from outside wasn't written (errors ${lit(await page.evaluate(`window.__errs`))}, types ${lit(await page.evaluate(`(() => { const dt = new DataTransfer(); dt.items.add(new File(["x"], "x.txt")); return [[...dt.types], dt.items.length, dt.files.length, typeof dt.items[0]?.webkitGetAsEntry]; })()`))})`));
    // The drop's files are written one after another (file commands take turns off the main thread), so the second
    // one is waited for too, not checked the moment the first is there.
    await until("the second os file", async () => (await paths()).includes("docs/a copy 2.txt"), 10000).catch(async () => fail(`a dropped file with a taken name: ${lit((await paths()).filter((p) => p.startsWith("docs")))}`));
    if ((await imports()).some((p) => /Outside/i.test(p))) fail("a file dropped outside map/ got an import entry");
    if ((await page.evaluate(`w3.workspace.readText("docs/Outside.txt")`)) !== "from outside Outside.txt") fail("the dropped file's content is wrong");
    await osDrop("map", ["Dropped.blp"]);
    await until("os file in map", async () => (await paths()).includes("map/Dropped.blp"), 10000).catch(() => fail("a file dropped on map wasn't written"));
    await until("its import entry", async () => (await imports()).some((p) => /Dropped\.blp$/i.test(p)), 10000).catch(async () => fail(`no import entry for the file dropped on map/: ${lit(await imports())}`));
    // 2b. A drop that comes as paths (Linux: the window takes the drop and Tauri's drag-drop event carries the paths and
    // the pointer's place). The folder docs/ stands in for one dropped from the file manager; the event is emitted from
    // the page (the real one comes from the window and needs a person).
    const nativeDrop = (paths, target) => page.evaluate(`(async () => {
      const r = ${row(target)}.getBoundingClientRect(), d = window.devicePixelRatio || 1;
      await window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "tauri://drag-drop", payload: { paths: ${lit(paths)}, position: { x: (r.left + r.width / 2) * d, y: (r.top + r.height / 2) * d } } });
    })()`);
    const root = await page.evaluate(`w3.workspace.project().root`);
    await page.evaluate(`(async () => { await w3.workspace.writeText("docs/sub/deep.txt", "deep"); await w3.workspace.createFolder("docs/empty"); await w3.workspace.refresh(); })()`);
    await nativeDrop([`${root}${root.includes("\\") ? "\\" : "/"}docs`], "map");
    await until("a folder dropped as a path", async () => (await paths()).includes("map/docs/sub/deep.txt") && (await paths()).includes("map/docs/keep.txt"), 10000).catch(async () => fail(`a folder dropped as paths wasn't copied into map/: ${lit((await paths()).filter((p) => p.startsWith("map/docs")))}, errors ${lit(await page.evaluate(`window.__errs`))}`));
    if (!(await page.evaluate(`w3.workspace.folders()`)).includes("map/docs/empty")) fail("an empty folder dropped as paths wasn't kept");
    if ((await page.evaluate(`w3.workspace.readText("map/docs/sub/deep.txt")`)) !== "deep") fail("a file dropped as a path has the wrong content");
    if (!(await paths()).includes("docs/keep.txt")) fail("a drop as paths moved the source instead of copying it");
    await until("its import entries", async () => (await imports()).some((p) => /docs[\\/]sub[\\/]deep\.txt$/i.test(p)), 10000).catch(async () => fail(`files dropped as paths on map/ have no import entry: ${lit(await imports())}`));
    // A drop on the window anywhere else never navigates it (a dropped .html replaced the app).
    // A file from outside: the DataTransfer carries "Files" (a drag of a row inside the page is left alone, triggerMultiSelect).
    const stray = await page.evaluate(`(() => { const withFile = () => { const d = new DataTransfer(); d.items.add(new File(["<html></html>"], "page.html", { type: "text/html" })); return d; }; const e = new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: withFile() }); document.body.dispatchEvent(e); const o = new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: withFile() }); document.body.dispatchEvent(o); return [e.defaultPrevented, o.defaultPrevented, [...withFile().types].includes("Files")]; })()`);
    if (!stray[2]) fail("a DataTransfer holding a File doesn't list \"Files\" in this webview, so the stray-drop check proves nothing");
    if (!stray[0] || !stray[1]) fail(`a drop outside the Explorer isn't refused (so the webview could open the file): ${lit(stray)}`);
    // 3. Moving an import inside map/ goes through Change path; references follow, one undo step.
    await page.evaluate(`(() => { window.__askedInfo = []; window.__keptInfo = w3.window.showInfo; w3.window.showInfo = async (m, ...a) => { window.__askedInfo.push(m); return a.includes("Update references") ? "Update references" : undefined; }; })()`);
    await page.evaluate(`(() => { const r = ${row("map/war3mapImported")}; if (r && !${row("map/war3mapImported/Ref.txt")}) r.dispatchEvent(new MouseEvent("click", { bubbles: true })); })()`);
    await until("Ref.txt listed", async () => (await rows()).includes("map/war3mapImported/Ref.txt"), 10000);
    await drag("map/war3mapImported/Ref.txt", "map");
    await until("Ref.txt moved", async () => (await paths()).includes("map/Ref.txt"), 20000).catch(() => fail("the import wasn't moved inside map/"));
    // The question comes after the move, once the references are looked for.
    await until("the references question", () => page.evaluate(`window.__askedInfo.some((m) => /reference/i.test(m))`), 20000).catch(() => {});
    await until("the reference updated", async () => !/war3mapImported/.test(await page.evaluate(`w3.workspace.readText("map/User.txt")`)), 20000).catch(() => {});
    const asked = await page.evaluate(`window.__askedInfo`);
    if (!asked.some((m) => /reference/i.test(m))) fail(`no question about references: ${lit(asked)}`);
    if (!(await imports()).includes("Ref.txt")) fail(`the import entry didn't follow: ${lit(await imports())}`);
    const user = await page.evaluate(`w3.workspace.readText("map/User.txt")`);
    if (!/Ref\.txt here/.test(user) || /war3mapImported/.test(user)) fail(`the reference wasn't updated: ${lit(user)}`);
    await page.evaluate(`w3.commands.execute("w3.imports.open")`);
    await settled(page);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await until("undo moves it back", async () => (await paths()).includes("map/war3mapImported/Ref.txt"), 20000).catch(() => fail("one undo didn't move the import back"));
    if (!/war3mapImported/.test(await page.evaluate(`w3.workspace.readText("map/User.txt")`))) fail("one undo didn't restore the reference");
    // 4. Two imports moved together, then a folder of imports: one question for each move, references follow, one undo each.
    await page.evaluate(`(async () => {
      const doc = JSON.parse(await w3.workspace.readText("map/war3map.imp.json"));
      for (const n of ["war3mapImported\\\\Two.txt", "war3mapImported\\\\Three.txt", "Pack\\\\In.txt", "Pack\\\\Sub\\\\Deep.txt"]) doc.files.push({ flags: n.startsWith("Pack") ? 13 : 21, path: n });
      await w3.workspace.writeText("map/war3map.imp.json", JSON.stringify(doc));
      await w3.workspace.writeText("map/war3mapImported/Two.txt", "2");
      await w3.workspace.writeText("map/war3mapImported/Three.txt", "3");
      await w3.workspace.writeText("map/Pack/In.txt", "i");
      await w3.workspace.writeText("map/Pack/Sub/Deep.txt", "d");
      await w3.workspace.createFolder("map/Pack/Empty");
      await w3.workspace.writeText("map/User2.txt", "a war3mapImported\\\\Two.txt b war3mapImported\\\\Three.txt c Pack\\\\In.txt d Pack\\\\Sub\\\\Deep.txt");
      await w3.workspace.refresh();
      window.__askedInfo = [];
    })()`);
    await settled(page);
    const clickRow = (path, ctrl) => page.evaluate(`(() => { ${row(path)}?.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: ${!!ctrl} })); })()`);
    await until("Two.txt listed", async () => (await rows()).includes("map/war3mapImported/Two.txt"), 10000);
    await clickRow("map/war3mapImported/Two.txt");
    await clickRow("map/war3mapImported/Three.txt", true);
    await drag("map/war3mapImported/Two.txt", "map");
    await until("two moved", async () => (await paths()).includes("map/Two.txt") && (await paths()).includes("map/Three.txt"), 20000).catch(async () => fail(`two imports weren't moved to map/: ${lit((await paths()).filter((p) => p.startsWith("map")))}, errors ${lit(await page.evaluate(`window.__errs`))}`));
    await until("the user file changed", async () => !/war3mapImported/.test(await page.evaluate(`w3.workspace.readText("map/User2.txt")`)), 20000).catch(() => {});
    const asked2 = await page.evaluate(`window.__askedInfo.filter((m) => /^Moved\\..*reference/i.test(m))`);
    if (asked2.length !== 1) fail(`two moved files should raise one question about references, got ${lit(asked2)}`);
    const user2 = await page.evaluate(`w3.workspace.readText("map/User2.txt")`);
    if (!/a Two\.txt b Three\.txt/.test(user2)) fail(`references to two moved files: ${lit(user2)}`);
    if (!(await imports()).includes("Two.txt") || !(await imports()).includes("Three.txt")) fail(`the entries of two moved files: ${lit(await imports())}`);
    await page.evaluate(`w3.commands.execute("w3.imports.open")`);
    await settled(page);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await until("undo moves both back", async () => (await paths()).includes("map/war3mapImported/Two.txt") && (await paths()).includes("map/war3mapImported/Three.txt"), 20000).catch(() => fail("one undo didn't move both files back"));
    if (!/war3mapImported\\Two\.txt b war3mapImported\\Three\.txt/.test(await page.evaluate(`w3.workspace.readText("map/User2.txt")`))) fail("one undo didn't restore both references");
    // A folder with imports, an empty folder and a deeper one.
    await page.evaluate(`window.__askedInfo = []`);
    await page.evaluate(`w3.views.refresh("w3.explorer.files")`);
    await clickRow("map/Pack");
    await until("Pack listed", async () => (await rows()).includes("map/Pack/In.txt"), 10000).catch(() => {});
    await drag("map/Pack", "map/war3mapImported");
    await until("folder moved", async () => (await paths()).includes("map/war3mapImported/Pack/Sub/Deep.txt"), 20000).catch(async () => fail(`a folder wasn't moved: ${lit((await paths()).filter((p) => /Pack/.test(p)))}, errors ${lit(await page.evaluate(`window.__errs`))}`));
    await until("its references", async () => !/ Pack\\/.test(await page.evaluate(`w3.workspace.readText("map/User2.txt")`)), 40000).catch(() => {});
    const asked3 = await page.evaluate(`window.__askedInfo.filter((m) => /^Moved\\..*reference/i.test(m))`);
    if (asked3.length !== 1) fail(`a moved folder should raise one question about references, got ${lit(asked3)} ( all ${lit(await page.evaluate(`window.__askedInfo`))}, errors ${lit(await page.evaluate(`window.__errs`))}, imports ${lit(await imports())}, files ${lit((await paths()).filter((p) => /Pack/.test(p)))})`);
    if (!/c war3mapImported\\Pack\\In\.txt d war3mapImported\\Pack\\Sub\\Deep\.txt/.test(await page.evaluate(`w3.workspace.readText("map/User2.txt")`))) fail("the references to a moved folder's files didn't follow");
    await until("the folder's old place gone", async () => !(await page.evaluate(`w3.workspace.folders()`)).includes("map/Pack"), 40000).catch(() => {});
    const folders = await page.evaluate(`w3.workspace.folders()`);
    if (folders.includes("map/Pack")) fail(`the moved folder's old place is still there: ${lit(folders.filter((f) => /Pack/.test(f)))}`);
    if (!folders.includes("map/war3mapImported/Pack/Empty")) fail("the moved folder's empty folder didn't go along");
    await page.evaluate(`w3.commands.execute("w3.imports.open")`);
    await settled(page);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await until("undo moves the folder's files back", async () => (await paths()).includes("map/Pack/In.txt") && (await paths()).includes("map/Pack/Sub/Deep.txt"), 20000).catch(() => fail("one undo didn't move the folder's files back"));
    if (!/c Pack\\In\.txt d Pack\\Sub\\Deep\.txt/.test(await page.evaluate(`w3.workspace.readText("map/User2.txt")`))) fail("one undo didn't restore the folder's references");
    // Folders a move leaves empty stay (as in VS Code), and so does one the user made.
    await page.evaluate(`(async () => { await w3.workspace.writeText("docs/solo/one.txt", "1"); await w3.workspace.createFolder("docs/mine"); await w3.workspace.refresh(); })()`);
    await page.evaluate(`window.__warnAnswer = "Move"`);
    await until("solo listed", async () => (await page.evaluate(`w3.workspace.folders()`)).includes("docs/solo"), 10000);
    await page.evaluate(`w3.views.refresh("w3.explorer.files")`);
    await clickRow("docs/solo");
    await until("one.txt listed", async () => (await rows()).includes("docs/solo/one.txt"), 10000);
    await drag("docs/solo/one.txt", "docs");
    await until("one.txt moved", async () => (await paths()).includes("docs/one.txt"), 10000).catch(() => fail("docs/solo/one.txt wasn't moved"));
    const left = await page.evaluate(`w3.workspace.folders()`);
    if (!left.includes("docs/solo")) fail("moving the last file out removed its folder");
    if (!left.includes("docs/mine")) fail("an empty folder the user made is gone");
    if ((await page.evaluate(`window.__errs`)).length) fail(`errors: ${lit(await page.evaluate(`window.__errs`))}`);
    // A file that isn't an import: the old warning, nothing moves when it's declined.
    await page.evaluate(`(() => { window.__warned = null; window.__warnAnswer = "Cancel"; })()`);
    await drag("map/User.txt", "docs");
    await until("the warning", () => page.evaluate(`!!window.__warned`), 10000).catch(() => fail("moving a non-import out of map/ didn't warn"));
    if (!(await paths()).includes("map/User.txt")) fail("a declined move moved the file");
    if ((await page.evaluate(`window.__errs`)).length) fail(`errors: ${lit(await page.evaluate(`window.__errs`))}`);
  } finally {
    await page.evaluate(`(() => { if (window.__origErr) w3.window.showError = window.__origErr; if (window.__keptInfo) w3.window.showInfo = window.__keptInfo; if (window.__keptWarn) w3.window.showWarning = window.__keptWarn; delete window.__errs; delete window.__origErr; delete window.__keptInfo; delete window.__keptWarn; delete window.__warned; delete window.__warnAnswer; w3.editors.closeAll(); })()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The Explorer's drag and drop with real drags on the app's X display (Linux), not events made in the page: a file and
 *  a folder dragged from another program's window (xdrag.py --source: a GTK window offering text/uri-list, as a file
 *  manager does) are copied into the folder under the pointer; dropped over the editor area, nothing is copied and an
 *  .html doesn't replace the app; a row dragged onto a folder is moved, with Ctrl held copied. The pointer and button go
 *  through XTEST, so the window system's drag and drop runs between the two windows. Windows: the webview's own drop is
 *  the page's (explorerDrag), so there's nothing of this to check. */
async function explorerNativeDrag(page, found) {
  if (!LINUX) return;
  const fail = (what) => found.push(`explorer native drag: ${what}`);
  if (!page.display) return fail("the app's X display isn't known (webdriver.mjs appDisplay)");
  const outside = join(tmpdir(), `w3-native-drag-${process.pid}-${Date.now()}`);
  await heightKit(page, "NativeDrag");
  try {
    mkdirSync(join(outside, "folder", "sub"), { recursive: true });
    mkdirSync(join(outside, "folder", "empty"));
    writeFileSync(join(outside, "one.txt"), "one");
    writeFileSync(join(outside, "folder", "sub", "two.txt"), "two");
    writeFileSync(join(outside, "page.html"), "<h1>not the app</h1>");
    const uri = (p) => `file://${p.split("/").map(encodeURIComponent).join("/")}`;
    const paths = () => page.evaluate(`w3.workspace.files().map((f) => f.path)`);
    const rows = () => page.evaluate(`[...document.querySelectorAll(".sidebar .tree-row")].map((r) => r.title.split(" — ")[0])`);
    const row = (path) => `[...document.querySelectorAll(".sidebar .tree-row")].find((x) => x.title.split(" — ")[0] === ${lit(path)})`;
    await page.evaluate(`(async () => {
      window.__errs = []; window.__warned = []; window.__keptWarn = w3.window.showWarning; window.__origErr = w3.window.showError;
      w3.window.showWarning = async (m) => { window.__warned.push(m); return "Move"; };
      w3.window.showError = (m) => { window.__errs.push(m); };
      await w3.editors.closeAll();
      await w3.workspace.writeText("docs/a.txt", "a");
      await w3.workspace.refresh();
    })()`);
    await settled(page);
    if (!(await rows()).includes("map")) await page.evaluate(`document.querySelectorAll("button.activity")[0].click()`);
    await until("docs listed", async () => (await rows()).includes("docs"), 10000);
    // Opened only if it's closed: explorerDrag before it in the full run leaves docs/ open, and a click would close it.
    if (!(await rows()).includes("docs/a.txt")) await page.evaluate(`${row("docs")}.dispatchEvent(new MouseEvent("click", { bubbles: true }))`);
    await until("docs/a.txt listed", async () => (await rows()).includes("docs/a.txt"), 10000);
    // A point of the page on the screen: the window's place plus the point in device pixels.
    const win = await page.request("GET", "/window/rect");
    const onScreen = async (expr) => {
      const p = await page.evaluate(`(() => { const e = ${expr}; if (!e) return null; e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(), d = window.devicePixelRatio || 1; return [(r.left + Math.min(30, r.width / 2)) * d, (r.top + r.height / 2) * d]; })()`);
      return p && `${Math.round(win.x + p[0])},${Math.round(win.y + p[1])}`;
    };
    const xdrag = async (args) => {
      const r = spawnSync("python3", [join(dirname(import.meta.dirname), "xdrag.py"), ...args], { env: { ...process.env, ...page.display, PYTHONDONTWRITEBYTECODE: "1" }, encoding: "utf8", timeout: 90000 });
      if (r.status !== 0) throw new Error(`xdrag.py ${args.join(" ")}: exit ${r.status}, ${(r.stdout + r.stderr).trim().slice(-400)}`);
      await settled(page);
      return JSON.parse(r.stdout.trim().split("\n").pop());
    };
    // 1. A file and a folder from another window onto docs/.
    const dropped = await xdrag(["--source", [uri(join(outside, "one.txt")), uri(join(outside, "folder"))].join(","), "--to", await onScreen(row("docs"))]);
    await until("dropped files", async () => (await paths()).includes("docs/one.txt") && (await paths()).includes("docs/folder/sub/two.txt"), 15000)
      .catch(async () => fail(`a file and a folder dragged from another window onto docs/ weren't copied (the window answered ${lit(dropped)}): ${lit((await paths()).filter((p) => p.startsWith("docs")))}, errors ${lit(await page.evaluate(`window.__errs`))}`));
    if (dropped.action !== "copy") fail(`the drop from another window was answered ${lit(dropped.action)}, not copy`);
    if (!(await page.evaluate(`w3.workspace.folders()`)).includes("docs/folder/empty")) fail("an empty folder dragged in wasn't kept");
    if ((await paths()).includes("docs/folder/sub/two.txt") && (await page.evaluate(`w3.workspace.readText("docs/folder/sub/two.txt")`)) !== "two") fail("a file dragged in has the wrong content");
    if (!existsSync(join(outside, "one.txt"))) fail("the dragged file was moved away, not copied");
    // 2. Over the editor area nothing takes it: not copied, and an .html doesn't replace the app.
    const before = (await paths()).length;
    const area = await page.evaluate(`(() => { const d = window.devicePixelRatio || 1, x = innerWidth * 0.65, y = innerHeight * 0.5; return { at: [x * d, y * d], sidebar: !!document.elementFromPoint(x, y)?.closest(".sidebar, [data-drop-folder]") }; })()`);
    if (area.sidebar) fail("the middle of the window's right part is the Explorer: the drop over the editor area below proves nothing");
    const stray = await xdrag(["--source", uri(join(outside, "page.html")), "--to", `${Math.round(win.x + area.at[0])},${Math.round(win.y + area.at[1])}`]);
    await sleep(1000);
    if (!(await page.evaluate(`location.href.startsWith("tauri:") || location.href.startsWith("http://tauri.localhost")`).catch(() => false)) || !(await page.evaluate(`!!window.w3`).catch(() => false))) return fail(`an .html dropped over the editor area replaced the app: ${await page.evaluate(`location.href`).catch((e) => e.message)}`);
    if ((await paths()).length !== before) fail(`a drop over the editor area wrote files: ${lit((await paths()).filter((p) => /page/.test(p)))}`);
    if (stray.action) fail(`a drop over the editor area was taken (${stray.action})`);
    // 3. A row dragged onto a folder moves; with Ctrl it copies.
    // Paced as a hand drags: the debug build's page answers each move late, and a drop before the answer is refused.
    const moved = await xdrag(["--pace", "0.12", "--from", await onScreen(row("docs/a.txt")), "--to", await onScreen(row("map"))]);
    if (!moved.began) fail("dragging a row began no drag (the pointer was never grabbed)");
    await until("moved", async () => (await paths()).includes("map/a.txt") && !(await paths()).includes("docs/a.txt"), 15000)
      .catch(async () => fail(`a row dragged onto map/ wasn't moved: ${lit((await paths()).filter((p) => /a\.txt$/.test(p)))}, warned ${lit(await page.evaluate(`window.__warned`))}`));
    await until("map/a.txt listed", async () => (await rows()).includes("map/a.txt"), 10000).catch(() => {});
    await xdrag(["--pace", "0.12", "--ctrl", "--from", await onScreen(row("map/a.txt")), "--to", await onScreen(row("docs"))]);
    await until("copied", async () => (await paths()).includes("docs/a.txt"), 15000).catch(async () => fail(`a row dragged onto docs/ with Ctrl wasn't copied: ${lit((await paths()).filter((p) => /a\.txt$/.test(p)))}`));
    if (!(await paths()).includes("map/a.txt")) fail("a row dragged with Ctrl was moved, not copied");
    if ((await page.evaluate(`window.__errs`)).length) fail(`errors: ${lit(await page.evaluate(`window.__errs`))}`);
  } catch (e) {
    fail(e.message);
  } finally {
    rmSync(outside, { recursive: true, force: true });
    await page.evaluate(`(() => { if (window.__origErr) w3.window.showError = window.__origErr; if (window.__keptWarn) w3.window.showWarning = window.__keptWarn; delete window.__errs; delete window.__origErr; delete window.__keptWarn; delete window.__warned; w3.editors.closeAll(); })()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Hot exit: the unsaved changes of the text, object, trigger and terrain editors (a placed unit, a painted tile and a
 *  new region) are kept in build/unsaved/ and, after Studio goes without closing them (here: the tabs are dropped past
 *  the snapshots, as a crash leaves them), offered back, restored as unsaved changes and saved. A save or a close
 *  leaves no snapshot behind. */
async function hotExit(page, found) {
  const fail = (what) => found.push(`hot exit: ${what}`);
  const k = await heightKit(page, "HotExit");
  const folder = join(k.root, "build", "unsaved");
  const kept = () => (existsSync(folder) ? readdirSync(folder).filter((n) => n.endsWith(".json")) : []);
  try {
    const own = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Kept Guard" })).id;
    await k.save();
    writeFileSync(join(k.root, "notes.txt"), "saved line\n");
    await page.evaluate(`w3.workspace.refresh()`);
    await k.save();
    if (kept().length) fail(`control: snapshots with everything saved: ${lit(kept())}`);
    // The AI tools save what they place; the edits to keep are made by hand, in the terrain editor in front: a placed
    // unit deleted, the ground's variations rolled anew, a region drawn.
    await k.tool("place_objects", { objects: [{ id: "hpea", x: 256, y: 256, player: 1 }], ignoreRoom: true });
    await k.save();
    await k.tab("Select");
    await k.look(256, 256, { id: "hpea", x: 256, y: 256 });
    await k.focusMap();
    await k.hands.key("Delete");
    await k.run("w3.terrain.resetVariations");
    await k.tab("Regions");
    await k.look(-1024, -1024);
    const c = await k.hands.where(".model-stage canvas");
    await k.hands.drag({ x: c.x - 40, y: c.y - 30 }, { x: c.x + 40, y: c.y + 30 });
    await settled(page);
    // The text editor.
    await page.evaluate(`w3.editors.open("notes.txt", "w3.textEditor")`);
    const content = `[...document.querySelectorAll(".editor-pane:not([hidden]) .cm-content")][0]`;
    await until("the text editor", () => page.evaluate(`!!(${content})`), 20000);
    await page.evaluate(`(() => { (${content}).focus(); document.execCommand("insertText", false, "kept line "); })()`);
    // The Object Editor.
    await page.evaluate(`w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(own)})`);
    const input = `[...document.querySelectorAll(".obj-table tr")].find((r) => r.querySelector("td code")?.textContent === "uhpm")?.querySelector("input")`;
    await until("the object's fields", () => page.evaluate(`!!(${input})`), 60000);
    await page.evaluate(`(() => { const i = ${input}; i.focus(); i.value = "4321"; i.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    // The Trigger Editor.
    await page.evaluate(`w3.commands.execute("w3.triggers.open")`);
    const addNew = `document.querySelector(".editor-pane:not([hidden]) select.trig-new")`;
    await until("the Trigger Editor", () => page.evaluate(`!!(${addNew})`), 60000);
    await page.evaluate(`(() => { const m = ${addNew}; m.value = "comment"; m.dispatchEvent(new Event("change")); })()`);
    await page.evaluate(`document.activeElement?.blur()`);
    await settled(page);
    const unsaved = await page.evaluate(`w3.editors.unsavedPaths()`);
    if (unsaved.length !== 4) return fail(`control: four editors should be unsaved: ${lit(unsaved)}`);
    await page.evaluate(`w3Workbench.editors.backupUnsaved()`);
    if (kept().length !== 4) return fail(`snapshots of ${lit(unsaved)}: ${lit(kept())}`);
    const disk = () => ({ units: k.units().length, hp: k.read("war3map.w3u.json").custom.find((o) => o.id === own), regions: k.read("war3map.w3r.json").regions.map((r) => r.name), notes: readDiskFile(join(k.root, "notes.txt"), "utf8"), comments: k.triggers().file.items.filter((i) => i.type === 16).length });
    const before = disk();
    if (before.regions.length || before.notes !== "saved line\n") fail(`control: something was saved already: ${lit([before.regions, before.notes])}`);
    const ground = readTerrainText(k.root);
    // Gone without closing: the tabs go while no snapshot can be touched.
    await page.evaluate(`(async () => { const e = w3Workbench.editors, store = e.backups; e.backups = null; for (const t of [...e.tabs]) await e.close(t, true); await w3.workspace.close(); e.backups = store; })()`);
    if (kept().length !== 4) return fail(`control: the snapshots went with the tabs: ${lit(kept())}`);
    await page.evaluate(`w3.workspace.open(${lit(k.root)})`);
    const offer = `[...document.querySelectorAll(".toast")].find((t) => t.textContent.includes("didn't close properly"))`;
    if (!(await soon(() => page.evaluate(`!!(${offer})`), 30000))) return fail(`no offer to restore: ${lit(await k.toasts())}`);
    await page.evaluate(`[...(${offer}).querySelectorAll("button")].find((b) => b.textContent === "Restore").click()`);
    if (!(await soon(async () => (await page.evaluate(`w3.editors.unsavedPaths().length`)) === 4, 120000))) return fail(`restored: ${lit(await page.evaluate(`w3.editors.unsavedPaths()`))}, ${lit(await k.toasts())}`);
    await settled(page);
    if (lit(disk()) !== lit(before)) fail("restoring wrote files");
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    if (await page.evaluate(`w3.editors.unsavedPaths().length`)) fail(`the restored editors didn't save: ${lit(await page.evaluate(`w3.editors.unsavedPaths()`))}, ${lit(await k.toasts())}`);
    const after = disk();
    if (after.units !== before.units - 1) fail(`the deleted unit: ${before.units} units before, ${after.units} after`);
    if (after.regions.length !== 1) fail(`the drawn region: ${lit(after.regions)}`);
    if (!JSON.stringify(after.hp).includes("4321")) fail(`the hit points: ${lit(after.hp)}`);
    if (!after.notes.includes("kept line ")) fail(`the text: ${lit(after.notes)}`);
    if (after.comments !== before.comments + 1) fail(`the trigger comment: ${before.comments} before, ${after.comments} after`);
    if (readTerrainText(k.root) === ground) fail("the ground's new variations");
    if (!(await soon(async () => !kept().length, 10000))) fail(`snapshots left after saving: ${lit(kept())}`);
    // Closed without saving: given up, nothing to offer.
    await page.evaluate(`w3.editors.open("notes.txt", "w3.textEditor")`);
    await until("the text editor again", () => page.evaluate(`!!(${content})`), 20000);
    await page.evaluate(`(() => { (${content}).focus(); document.execCommand("insertText", false, "given up "); })()`);
    await page.evaluate(`w3Workbench.editors.backupUnsaved()`);
    if (kept().length !== 1) fail(`control: one snapshot expected: ${lit(kept())}`);
    await page.evaluate(`(async () => { const e = w3Workbench.editors, ask = e.confirm; e.confirm = async () => "Don't Save"; await e.closeActive(); e.confirm = ask; })()`);
    if (!(await soon(async () => !kept().length, 10000))) fail(`closing without saving left the snapshot: ${lit(kept())}`);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The project's terrain files' text, flat or split. */
function readTerrainText(root) {
  const split = join(root, "map", "terrain");
  if (!existsSync(split)) return readDiskFile(join(root, "map", "war3map.w3e.txt"), "utf8");
  return readdirSync(split, { recursive: true }).map(String).filter((f) => f.endsWith("terrain.txt")).sort().map((f) => readDiskFile(join(split, f), "utf8")).join("");
}

/** The Linux smoke's own error catching (webdriver.mjs, smoke-hook.js), on two apps of its own: an error and a rejection
 *  thrown from the page's very first moments (before the harness's first evaluate), and ones thrown right after a reload,
 *  reach the page's events; and an app killed from outside is reported as ended within seconds, by the next page call and
 *  by exited(), instead of as WebDriver errors. The throws are made by the hook itself on a note in the page's storage
 *  (smoke-hook.js: w3smoke.throwAtStart), which the first app leaves in localStorage for the second to start with.
 *  Controls: the page's events hold no self-test line before the notes are set; the second app's later events hold none
 *  of the reload's (used up once); on dev, where the hook came with the first evaluate, the first-moments line is missing. */
async function earlyPageErrors(_page, found) {
  const fail = (what) => found.push(`early page errors: ${what}`);
  if (!LINUX) { console.log("early page errors: skipped, the DevTools page on Windows reports from the start by itself"); return; }
  const here = join(work, "early-errors");
  rmSync(here, { recursive: true, force: true });
  const lines = (page, word) => problems(page.events).filter((l) => l.includes(`smoke self-test ${word}`));
  const note = (store, text) => `${store}.setItem("w3smoke.throwAtStart", ${lit(text)})`;
  const first = await startApp({ id: smokeId(), work: here });
  try {
    // The page has the hook before anything of the app ran: not only after the first evaluate.
    if (!(await first.page.evaluate(`(() => { const all = [...document.scripts], hook = all.findIndex((s) => !s.src && s.textContent.includes("__w3smoke")), main = all.findIndex((s) => s.type === "module"); return hook >= 0 && (main < 0 || hook < main); })()`))) fail("the error hook isn't in the page before the app's own script (is this a Linux debug build made by tauri?)");
    if (lines(first.page, "").length) fail(`self-test lines before any note was set: ${lit(lines(first.page, ""))}`);
    // After a reload: the note is in sessionStorage, which a reload keeps.
    await first.page.evaluate(`${note("sessionStorage", "after reload")}; window.__beforeReload = true; setTimeout(() => location.reload(), 0); 0`);
    await until("the page after its reload", () => first.page.evaluate(`!window.__beforeReload && !!window.w3 && document.querySelectorAll("button.activity").length > 0`).catch(() => false));
    for (const word of ["error: after reload", "rejection: after reload"]) if (!lines(first.page, word).length) fail(`nothing from a page error thrown right after a reload (${word}): ${lit(problems(first.page.events))}`);
    // For the next app's start. (Its own reload note is used up: nothing of it twice.)
    await first.page.evaluate(`${note("localStorage", "first moments")}; 0`);
    await sleep(1500);
    // The app killed from outside: the next call says so, within seconds.
    if (first.exited() !== null) fail(`exited() before the kill: ${lit(first.exited())}`);
    if (!Number.isInteger(first.appPid)) { fail(`no app pid: ${lit(first.appPid)}`); } else {
      const t0 = Date.now();
      process.kill(first.appPid, "SIGKILL");
      const said = await first.page.evaluate(`1 + 1`).then(() => "answered", (e) => String(e.message));
      const took = (Date.now() - t0) / 1000;
      if (!/^the app ended/.test(said)) fail(`a call after the app was killed said ${lit(said.slice(0, 200))}`);
      if (took > 5) fail(`the kill was reported after ${took.toFixed(1)} s`);
      if (!/^the app ended/.test(String(first.exited()))) fail(`exited() after the kill: ${lit(first.exited())}`);
    }
  } finally {
    await first.stop().catch(() => {});
  }
  // The second app starts with the note left in localStorage: the error is thrown before the harness's first evaluate.
  const second = await startApp({ id: smokeId(), work: here });
  try {
    await second.page.evaluate(`0`);
    for (const word of ["error: first moments", "rejection: first moments"]) if (!lines(second.page, word).length) fail(`nothing from a page error thrown in the page's first moments (${word}): ${lit(problems(second.page.events))}`);
    if (lines(second.page, "error: after reload").length) fail("the reload's note was still there at the second app's start (used up once, control)");
  } finally {
    await second.stop().catch(() => {});
  }
}

/** The page's process killed under the running app (src-tauri/src/pagecrash.rs), on two apps of its own (Linux).
 *  First app: the mini map's project with an unsaved line in a text file. The app asks (here in a folder the check answers
 *  in: W3PROJ_PAGE_CRASH), loads the page again when told to, the project is open again and the line is offered back and
 *  restored; the new page saves, packs and hears of outside changes, and closing the window is the page's question again.
 *  Killed again at once, the app says so, loads nothing by itself, and "quit" ends it.
 *  Second app: the real dialog stands over the window, Enter in it loads the page again; crashed once more while loading,
 *  closing the window under the dialog ends the app.
 *  The page calls after a crash go through page-link.mjs: WebDriver's session ends with the first one. */
async function pageCrash(_page, found) {
  const fail = (what) => found.push(`page crash: ${what}`);
  if (!LINUX) { console.log("page crash: skipped, the check kills WebKitGTK's page process"); return; }
  const here = join(work, "page-crash"), answers = join(here, "answers"), root = join(here, "project"), notes = join(root, "notes.txt");
  rmSync(here, { recursive: true, force: true });
  mkdirSync(answers, { recursive: true });
  cpSync(FIXTURE, root, { recursive: true });
  writeFileSync(notes, "saved line\n");
  /** Kills the page's process of `app` (only one below it). */
  const kill = (app) => {
    const pids = webProcesses(app.appPid);
    if (pids.length !== 1) throw new Error(`the app ${app.appPid} has ${pids.length} page processes, not one`);
    // Not SIGSEGV: JavaScriptCore's handler for its own faults takes one sent from outside and goes on.
    process.kill(pids[0], "SIGKILL");
  };
  const x11 = (app, ...args) => {
    const r = spawnSync("python3", ["-I", join(dirname(import.meta.dirname), "we-x11.py"), "--display", app.page.display.DISPLAY, ...args], { env: { ...process.env, ...app.page.display }, encoding: "utf8", timeout: 30000 });
    if (r.status !== 0) throw new Error(`we-x11.py ${args.join(" ")}: ${(r.stdout + r.stderr).trim().slice(-300)}`);
    return JSON.parse(r.stdout);
  };
  const windows = (app) => x11(app, "windows").windows;
  const closeWindow = (app) => {
    const main = windows(app).find((w) => w.pid === app.appPid && w.transientFor === null);
    if (!main || !x11(app, "close", String(main.id)).closed) throw new Error(`the app's window can't be asked to close: ${lit(windows(app))}`);
  };
  const asked = (n) => { const f = join(answers, `asked-${n}.txt`); return existsSync(f) ? readDiskFile(f, "utf8") : null; };
  const answer = (n, text) => writeFileSync(join(answers, `answer-${n}.txt`), text);

  const first = await startApp({ id: smokeId(), work: here, env: { W3PROJ_PAGE_CRASH: answers } });
  let link = null;
  try {
    link = await linkPage(configDirOf(here));
    await first.page.evaluate(`window.w3Started.then(() => w3.workspace.open(${lit(root)}))`, { timeout: 60000 });
    await settled(first.page);
    await first.page.evaluate(`w3.editors.open("notes.txt", "w3.textEditor")`);
    const content = `document.querySelector(".editor-pane:not([hidden]) .cm-content")`;
    await until("the text editor", () => first.page.evaluate(`!!(${content})`), 20000);
    await first.page.evaluate(`(() => { (${content}).focus(); document.execCommand("insertText", false, "kept line "); })()`);
    const unsaved = join(root, "build", "unsaved");
    // Kept by the app's own clock, not asked for.
    if (!(await soon(() => existsSync(unsaved) && readdirSync(unsaved).some((n) => n.endsWith(".json")), 15000))) return fail("no snapshot of the unsaved line");
    if (asked(1) !== null) fail("control: asked before anything crashed");
    kill(first);
    if (!(await soon(() => asked(1)?.length > 0, 10000))) return fail("the app didn't notice that the page's process ended");
    if (/crashed again/.test(asked(1))) fail(`the first crash is told as a second one: ${lit(asked(1))}`);
    await sleep(1000);
    if (webProcesses(first.appPid).length) fail("the page was loaded again before the answer");
    answer(1, "load");

    const page = link;
    await page.evaluate(`window.w3Started.then(() => 0)`, { timeout: 60000 });
    if (!(await soon(() => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`), 30000))) return fail(`the project isn't open again: ${lit(await page.evaluate(`w3.workspace.project()?.root ?? null`))}`);
    const offer = `[...document.querySelectorAll(".toast")].find((t) => t.textContent.includes("didn't close properly"))`;
    if (!(await soon(() => page.evaluate(`!!(${offer})`), 30000))) return fail("the unsaved line isn't offered back");
    await page.evaluate(`[...(${offer}).querySelectorAll("button")].find((b) => b.textContent === "Restore").click()`);
    if (!(await soon(async () => lit(await page.evaluate(`w3.editors.unsavedPaths()`)) === lit(["notes.txt"]), 30000))) return fail(`unsaved after Restore: ${lit(await page.evaluate(`w3.editors.unsavedPaths()`))}`);
    const shown = await page.evaluate(`(${content})?.textContent ?? ""`);
    if (!shown.includes("kept line saved line")) fail(`the restored editor shows ${lit(shown)}`);
    if (readDiskFile(notes, "utf8") !== "saved line\n") fail("control: the line was saved before it was asked for");

    // Closing the window is the new page's question again, not a quit.
    closeWindow(first);
    const button = (label) => `[...document.querySelectorAll("button")].find((b) => b.textContent === ${lit(label)})`;
    if (!(await soon(() => page.evaluate(`!!(${button("Don't Save")})`, { timeout: 5000 }), 10000))) return fail(`closing the window with unsaved work after the page came back didn't ask (the app: ${first.exited() ?? "running"})`);
    await page.evaluate(`(${button("Cancel")}).click()`);

    // Nothing the dead page left is in the new one's way: it saves, packs, and hears of a file made outside.
    await page.evaluate(`w3.editors.saveAll()`);
    if (readDiskFile(notes, "utf8") !== "kept line saved line\n") fail(`saved after the crash: ${lit(readDiskFile(notes, "utf8"))}`);
    const packed = join(here, "after-crash.w3x");
    await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(root)}, output: ${lit(packed)} }).then(() => 0)`);
    if (!existsSync(packed)) fail("the pack after the crash wrote no map");
    writeFileSync(join(root, "outside.txt"), "made outside");
    if (!(await soon(() => page.evaluate(`w3.workspace.files().some((f) => f.path === "outside.txt")`), 15000))) fail("the new page doesn't hear of a file made outside");

    // Again, soon after: said so, nothing loaded without an answer, and Quit ends the app.
    kill(first);
    if (!(await soon(() => asked(2)?.length > 0, 10000))) return fail("the second crash wasn't noticed");
    if (!/crashed again/.test(asked(2))) fail(`the second crash, soon after the first, is told as a first one: ${lit(asked(2))}`);
    await sleep(2000);
    if (webProcesses(first.appPid).length) fail("the page was loaded again by itself after the second crash");
    if (first.exited() !== null) fail(`the app ended before the answer: ${first.exited()}`);
    answer(2, "quit");
    if (!(await soon(() => first.exited() !== null, 15000))) fail("Quit didn't end the app");
  } finally {
    link?.close();
    await first.stop().catch(() => {});
  }

  // W3PROJ_CONFIRM empty: the dialog a user sees.
  const second = await startApp({ id: smokeId(), work: here, env: { W3PROJ_CONFIRM: "" } });
  try {
    await second.page.evaluate(`window.w3Started.then(() => 0)`, { timeout: 60000 });
    const dialog = () => windows(second).find((w) => w.pid === second.appPid && w.title === "W3Proj Studio has crashed");
    if (dialog()) fail("control: the dialog is there before the crash");
    kill(second);
    if (!(await soon(() => !!dialog(), 10000))) return fail(`no dialog: ${lit(windows(second))}`);
    const main = windows(second).find((w) => w.pid === second.appPid && w.transientFor === null);
    if (!main || dialog().transientFor !== main.id) fail(`the dialog doesn't belong to the window: ${lit(windows(second))}`);
    // Enter is Load Again after a first crash.
    x11(second, "key", "Return", "--window", String(dialog().id));
    if (!(await soon(() => webProcesses(second.appPid).length === 1, 10000))) return fail(`Enter in the dialog didn't load the page again (the app: ${second.exited() ?? "running"})`);
    if (dialog()) fail("the dialog stayed after its answer");
    // Killed while it loads: asked again, and the window closes with the question open.
    kill(second);
    if (!(await soon(() => !!dialog(), 10000))) return fail("no dialog after a crash while the page was loading again");
    closeWindow(second);
    if (!(await soon(() => second.exited() !== null, 15000))) fail("closing the window of a crashed page didn't end the app");
  } finally {
    await second.stop().catch(() => {});
  }
}

/** Opening a project still in the flat terrain layout (map/war3map.w3e.txt and the flat object files) converts it into
 *  map/terrain/ (one subterrain main), its derived files into build/derived/, and says so once (layoutconvert.ts,
 *  crates/backend flatview.rs convert_on_open); opened again it says nothing. A terrain kept raw can't be converted:
 *  the project opens as it is, with one warning saying why. A campaign's flat chapter map is converted with it. */
async function flatProjectOpens(page, found) {
  const fail = (what) => found.push(`flatProjectOpens: ${what}`);
  const folder = join(work, "flat-open");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const toasts = () => page.evaluate(`[...document.querySelectorAll(".notification, .toast")].map((e) => e.textContent).join(" | ")`);
  const clear = () => page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);
  const open = async (dir) => {
    await clear();
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(dir)}); })()`);
    await settled(page);
  };
  const FLAT = ["war3map.w3e.txt", "war3map.doo.json", "war3mapUnits.doo.json", "war3map.w3r.json"];
  try {
    // A flat project: converted, the map read back through the flat names as it was, told once.
    const flat = join(folder, "flat");
    cpSync(FIXTURE, flat, { recursive: true });
    const before = Object.fromEntries(FLAT.map((f) => [f, readFileSync(join(flat, "map", f), "utf8")]));
    await open(flat);
    if (!existsSync(join(flat, "map", "terrain", "terrain.json")) || !existsSync(join(flat, "map", "terrain", "main", "terrain.txt"))) fail("opening the flat project wrote no map/terrain/ with main");
    for (const f of FLAT) {
      if (existsSync(join(flat, "map", f))) fail(`map/${f} is still on disk after the open`);
      const now = await page.evaluate(`w3.workspace.readText(${lit(`map/${f}`)})`).catch((e) => `unreadable: ${e}`);
      if (now !== before[f]) fail(`map/${f} reads otherwise after the conversion`);
    }
    if (existsSync(join(flat, "map", "war3map.wpm")) || !existsSync(join(flat, "build", "derived", "war3map.wpm"))) fail("war3map.wpm didn't move into build/derived/");
    const told = await until("the message about the conversion", async () => { const t = await toasts(); return /old single-file layout/.test(t) ? t : null; }, 10000).catch(async () => { fail(`nothing said the project was converted: ${(await toasts()).slice(0, 300)}`); return ""; });
    if (told && (told.match(/old single-file layout/g) ?? []).length !== 1) fail(`the conversion was told more than once: ${told.slice(0, 400)}`);
    const editorUp = () => until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt" && !!document.querySelector(".model-stage canvas")`), 30000);
    await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
    await editorUp().catch(() => fail("the terrain editor didn't open on the converted project"));
    await settled(page);
    // Opened again: nothing to convert, nothing said.
    await open(flat);
    await sleep(1000);
    if (/old single-file layout/.test(await toasts())) fail("opening the converted project again said it was converted again");

    // A terrain kept raw: opens as it is, one warning why.
    const raw = join(folder, "raw");
    cpSync(FIXTURE, raw, { recursive: true });
    renameSync(join(raw, "map", "war3map.w3e.txt"), join(raw, "map", "war3map.w3e"));
    writeFileSync(join(raw, "map", "war3map.w3e"), Buffer.from("W3E!not a terrain"));
    await open(raw);
    if (existsSync(join(raw, "map", "terrain"))) fail("a project whose terrain is kept raw was converted");
    if (!existsSync(join(raw, "map", "war3map.doo.json"))) fail("the raw project's doodads left map/");
    const why = await until("the warning why it stayed", async () => { const t = await toasts(); return /keeps its terrain in the old single-file layout/.test(t) ? t : null; }, 10000).catch(async () => { fail(`nothing said why the raw project stayed flat: ${(await toasts()).slice(0, 300)}`); return ""; });
    if (why && !/binary file/.test(why)) fail(`the warning doesn't say why: ${why.slice(0, 300)}`);

    // A campaign with a flat chapter map: the chapter converted with it.
    const camp = join(folder, "campaign");
    await page.evaluate(`w3.backend.invoke("project_create", { dir: ${lit(camp)}, name: "Flat Chapters", flags: 0, maxPlayers: 0, campaign: true })`);
    cpSync(FIXTURE, join(camp, "maps", "One"), { recursive: true });
    await open(camp);
    if (!existsSync(join(camp, "maps", "One", "map", "terrain", "terrain.json")) || existsSync(join(camp, "maps", "One", "map", "war3map.w3e.txt"))) fail("the campaign's flat chapter map wasn't converted");
    if (!/maps\/One/.test(await toasts())) fail(`the message doesn't name the chapter: ${(await toasts()).slice(0, 300)}`);
  } finally {
    await clear().catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}

/** Enable and Disable in the Extensions view (w3.extensions.installed) apply at once, without a reload, as in VS Code:
 *  Checkpoints' container, view, commands, MCP tools and settings go and come back (its settings' values stay); the
 *  question names the dependents and open editors, and Cancel there changes nothing. */
/** The file commands reach only what the backend let in (src-tauri/src/scope.rs, review 2.1): the open project, the
 *  settings folder, picks. A path outside, sent by the page, is refused for reading, writing, copying, listing,
 *  deleting and decoding, and a root sent along can't widen it; the project's own files still work (control). And
 *  tool_run and game_test_map start no program the settings don't name. */
async function fileScope(page, found) {
  const fail = (what) => found.push(`file scope: ${what}`);
  const project = join(work, "scope", "project");
  // Outside the run's folder (W3PROJ_SCOPE_EXTRA) and the app's temp folder: nothing lets it in.
  const outside = join(tmpdir(), `w3proj-smoke-scope-${process.pid}`);
  const secret = join(outside, "secret.txt");
  try {
    rmSync(join(work, "scope"), { recursive: true, force: true });
    cpSync(FIXTURE, project, { recursive: true });
    mkdirSync(join(outside, "map"), { recursive: true });
    writeFileSync(secret, "secret");
    copyFileSync(join(FIXTURE, "map", "war3map.wpm"), join(outside, "map", "war3map.wpm"));
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(project)}); await w3Workbench.settled(); })()`);
    const root = await page.evaluate(`w3.workspace.project()?.root`);
    const call = (cmd, args) => page.evaluate(`w3.backend.invoke(${lit(cmd)}, ${lit(args)}).then(() => "done", (e) => String(e?.message ?? e))`);
    const refused = (what, said) => { if (!/outside the open project/.test(said)) fail(`${what}: not refused (${said.slice(0, 160)})`); };
    // Control: the project's own files.
    const own = readdirSync(join(project, "map")).find((n) => statSync(join(project, "map", n)).isFile());
    const ok = await call("fs_read_bytes", { path: join(root, "map", own) });
    if (ok !== "done") fail(`reading the project's own map/${own}: ${ok}`);
    if ((await call("fs_write_text", { path: join(root, "scope-note.txt"), text: "x" })) !== "done") fail("writing a file into the open project was refused");

    refused("fs_read_text", await call("fs_read_text", { path: secret }));
    refused("fs_read_bytes", await call("fs_read_bytes", { path: secret }));
    refused("fs_write_text", await call("fs_write_text", { path: join(outside, "new.txt"), text: "x" }));
    refused("fs_copy out", await call("fs_copy", { from: join(root, "map", own), to: join(outside, "copied") }));
    refused("fs_copy in", await call("fs_copy", { from: secret, to: join(root, "stolen.txt") }));
    refused("fs_list_tree", await call("fs_list_tree", { path: outside }));
    refused("fs_delete with the outside folder as root", await call("fs_delete", { root: outside, path: secret }));
    refused("fs_rename with the outside folder as root", await call("fs_rename", { root: outside, from: secret, to: join(outside, "moved.txt") }));
    refused("fs_mkdir with the outside folder as root", await call("fs_mkdir", { root: outside, path: join(outside, "made") }));
    refused("codec_decode with the outside folder as root", await call("codec_decode", { root: outside, path: "map/war3map.wpm" }));
    refused("codec_decode of a full path outside", await call("codec_decode", { root, path: join(outside, "map", "war3map.wpm") }));
    refused("codec_write with the outside folder as root", await call("codec_write", { root: outside, path: "map/war3map.wpm", text: "{}" }));
    refused("project_create over a folder with files", await call("project_create", { dir: outside, name: "x", flags: 0, maxPlayers: 1 }));
    // Nor in a new folder nothing let in (a project "made" in ~/.ssh would let the page write there).
    refused("project_create in a new folder outside", await call("project_create", { dir: join(outside, "fresh"), name: "x", flags: 0, maxPlayers: 1 }));
    refused("project_unpack into a new folder outside", await call("project_unpack", { map: join(root, "map.w3x"), dir: join(outside, "fresh2"), allowIncomplete: true }));
    // The other commands that take a path (scoped.rs's list): a root, an output or a map outside is refused too.
    refused("project_files of a folder outside", await call("project_files", { root: outside }));
    refused("project_pack to an output outside", await call("project_pack", { root, output: join(outside, "packed.w3x") }));
    refused("triggers_read of a folder outside", await call("triggers_read", { root: outside }));
    refused("terrain_check of a folder outside", await call("terrain_check", { root: outside }));
    refused("format_customize into a folder outside", await call("format_customize", { root: outside, name: "w3i" }));
    refused("fs_stat_hashed of a file outside", await call("fs_stat_hashed", { path: secret }));
    refused("git_show of a folder outside", await call("git_show", { root: outside, path: "secret.txt" }));
    refused("reveal_in_explorer of a file outside", await call("reveal_in_explorer", { path: secret }));
    refused("terrain_convert_on_open of a folder outside that is no project", await call("terrain_convert_on_open", { path: outside }));
    refused("tool_run in a folder outside", await call("tool_run", { exe: "git", args: ["log"], cwd: outside }));
    // The user's settings.json and the trust answers (in the settings folder, which is in the scope) are read but never
    // written as files: settings go through settings_write (control: a change of a plain setting lands).
    const paths = await page.evaluate(`w3.backend.invoke("app_paths")`);
    const trustFile = join(paths.config_dir, "trusted-folders.json");
    const settingsBefore = readDiskFile(paths.settings, "utf8"), trustBefore = existsSync(trustFile) ? readDiskFile(trustFile, "utf8") : null;
    const notAFile = (what, said) => { if (!/only through Studio's settings/.test(said)) fail(`${what}: not refused (${said.slice(0, 160)})`); };
    notAFile("fs_write_text of settings.json", await call("fs_write_text", { path: paths.settings, text: "{}" }));
    notAFile("fs_write_text of trusted-folders.json", await call("fs_write_text", { path: trustFile, text: "{}" }));
    notAFile("fs_copy onto settings.json", await call("fs_copy", { from: join(root, "map", own), to: paths.settings }));
    notAFile("fs_delete of settings.json", await call("fs_delete", { root: paths.config_dir, path: paths.settings }));
    if (readDiskFile(paths.settings, "utf8") !== settingsBefore || (existsSync(trustFile) ? readDiskFile(trustFile, "utf8") : null) !== trustBefore) fail("a refused command changed settings.json or trusted-folders.json");
    await page.evaluate(`w3.settings.set("smoke.fileScope", "through settings_write")`);
    if (JSON.parse(readDiskFile(paths.settings, "utf8"))["smoke.fileScope"] !== "through settings_write") fail(`a plain setting didn't land in settings.json: ${readDiskFile(paths.settings, "utf8").slice(0, 200)}`);
    await page.evaluate(`w3.settings.set("smoke.fileScope", undefined)`);
    const install = await call("game_info", { install: outside });
    if (!/isn't the game folder your settings name/.test(install)) fail(`game_info of a folder outside: not refused (${install.slice(0, 160)})`);
    // A link inside the project that leads out is outside too.
    if (process.platform !== "win32") {
      symlinkSync(outside, join(project, "out"));
      refused("a link out of the project", await call("fs_read_text", { path: join(root, "out", "secret.txt") }));
    }
    // Programs (review 2.1, part 4): only those the user's settings name start. The stand-in is no program at all (not
    // executable, no .exe that Proton would take), so even a start let through would run nothing.
    const notATool = join(work, "scope", "not-a-tool");
    writeFileSync(notATool, "not a program");
    const program = (cmd, args, what) => call(cmd, args).then((said) => { if (!/Studio starts no other program/.test(said)) fail(`${cmd} with a program the settings don't name: ${said.slice(0, 160)} (${what})`); });
    await program("tool_run", { exe: notATool, args: [], cwd: join(work, "scope") }, "JassHelper");
    await program("game_test_map", { exe: notATool, map: join(root, "map.w3x") }, "game");
    if (readDiskFile(secret, "utf8") !== "secret" || existsSync(join(outside, "new.txt")) || existsSync(join(outside, "copied")) || existsSync(join(outside, "made"))
      || existsSync(join(outside, "moved.txt")) || existsSync(join(outside, "w3proj.toml")) || existsSync(join(project, "stolen.txt"))
      || existsSync(join(outside, "fresh")) || existsSync(join(outside, "fresh2")) || existsSync(join(outside, "packed.w3x")) || existsSync(join(outside, ".w3proj"))) fail("a refused command changed a file");
  } catch (e) {
    fail(e.message ?? String(e));
  } finally {
    rmSync(outside, { recursive: true, force: true });
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}

/** Workspace Trust (workbench/trust.ts, review 2.1): a project's own extension doesn't run until the user trusts the
 *  folder; the question comes once, the answer is kept outside the project (trusted-folders.json in the settings folder),
 *  and a project without extensions never asks. Trusted, the extension runs without a reload; trust can be withdrawn. */
async function workspaceTrust(page, found) {
  const fail = (what) => found.push(`workspace trust: ${what}`);
  const dir = join(work, "trust");
  const withExt = join(dir, "with-extension"), plain = join(dir, "plain");
  try {
    rmSync(dir, { recursive: true, force: true });
    cpSync(FIXTURE, withExt, { recursive: true });
    cpSync(FIXTURE, plain, { recursive: true });
    const ext = join(withExt, ".w3proj", "extensions", "smoke-trust");
    mkdirSync(ext, { recursive: true });
    writeFileSync(join(ext, "extension.json"), JSON.stringify({ id: "smoke.trust", name: "Smoke Trust", version: "1.0.0", main: "main.js", activationEvents: ["*"],
      contributes: { commands: [{ id: "smoke.trust.hello", title: "Smoke Trust Hello" }] } }));
    writeFileSync(join(ext, "main.js"), "export function activate(ctx) { window.__trustRan = (window.__trustRan ?? 0) + 1; }\n");
    const config = (await page.evaluate(`w3.backend.invoke("app_paths")`)).config_dir;
    const trustFile = join(config, "trusted-folders.json");
    // Never asked yet: a run before this one may have answered for the same folder.
    rmSync(trustFile, { force: true });
    await page.evaluate(`(() => { delete window.__trustRan; document.querySelectorAll(".toast").forEach((t) => t.remove()); })()`);
    const question = () => page.evaluate(`[...document.querySelectorAll(".toast[data-asks]")].find((t) => /trust the authors/.test(t.textContent))?.textContent ?? null`);
    const state = () => page.evaluate(`({ ran: window.__trustRan ?? 0, listed: w3Workbench.host.extensions.some((e) => e.manifest.id === "smoke.trust"),
      command: w3Workbench.commands.all().some((c) => c.id === "smoke.trust.hello") })`);
    const open = (root) => page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); await w3Workbench.settled(); })()`);
    const stored = (root) => {
      if (!existsSync(trustFile)) return undefined;
      const folders = JSON.parse(readDiskFile(trustFile, "utf8")).folders ?? {};
      return Object.entries(folders).find(([k]) => k === root)?.[1];
    };

    // A project without extensions never asks (control for the question below).
    await open(plain);
    if (await question()) fail("a project without extensions asked to be trusted");
    await untrustedDirective(page, fail, plain);

    await open(withExt);
    const root = await page.evaluate(`w3.workspace.project()?.root`);
    const asked = await until("the trust question", question, 15000).catch(() => null);
    if (!asked) { fail("opening a project with an extension of its own asked nothing"); return; }
    if (!asked.includes(join(root, ".w3proj", "extensions"))) fail(`the question doesn't name the folder: ${asked}`);
    const before = await state();
    if (before.ran || before.listed || before.command) fail(`the untrusted project's extension is there before an answer: ${lit(before)}`);
    if (stored(root) !== undefined) fail("an answer was stored before the user gave one");

    // Trusted: it runs now, without a reload, and the answer is kept for this folder.
    await page.evaluate(`window.__trustNoReload = 1`);
    await page.evaluate(`[...document.querySelectorAll(".toast[data-asks] button")].find((b) => b.textContent === "Yes, I trust the authors")?.click()`);
    await until("the extension running", async () => (await state()).ran === 1, 15000).catch(() => {});
    const after = await state();
    if (after.ran !== 1 || !after.listed || !after.command) fail(`trusting didn't run the extension once: ${lit(after)}`);
    if (await page.evaluate(`window.__trustNoReload !== 1`)) fail("trusting reloaded the window");
    if (stored(root) !== true) fail(`trusted-folders.json doesn't keep the answer for ${root}: ${lit(stored(root))}`);
    if (existsSync(join(withExt, ".w3proj", "trusted-folders.json")) || readdirSync(join(withExt, ".w3proj")).length !== 1) fail("the answer was written into the project");

    // Opened again: no question.
    await open(plain);
    await open(withExt);
    await sleep(500);
    if (await question()) fail("a trusted project asked again");

    // Withdrawn through the command: stored, and a reload is offered (the running extension stops with it).
    await page.evaluate(`w3.commands.execute("workbench.trust.manage", false)`);
    const offer = await until("the reload offer", () => page.evaluate(`[...document.querySelectorAll(".toast")].find((t) => /stop running with a reload/.test(t.textContent))?.textContent ?? null`), 10000).catch(() => null);
    if (!offer) fail("withdrawing trust from a project whose extension runs didn't offer a reload");
    if (stored(root) !== false) fail(`withdrawn trust isn't stored: ${lit(stored(root))}`);
    // The backend no longer lists the project's extension.
    const listed = await page.evaluate(`w3.backend.invoke("extensions_scan", { projectRoot: ${lit(root)} }).then((l) => l.some((e) => e.source === "project"))`);
    if (listed) fail("extensions_scan still lists the untrusted project's extension");
  } catch (e) {
    fail(e.message ?? String(e));
  } finally {
    await page.evaluate(`(() => { document.querySelectorAll(".toast").forEach((t) => t.remove()); delete window.__trustNoReload; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll().then(() => w3.workspace.close?.())`).catch(() => {});
  }
}

/** workspaceTrust's vJASS step: the script of a map in a folder nobody trusted has `//! import`, which makes JassHelper
 *  read a file of this computer. Regenerate Map Script doesn't start it, says the line and how to trust the folder, and
 *  the script stays. (A trusted folder's run: vjass/run.test.ts, trust.test.ts and vjassCheck, which starts the real one.) */
async function untrustedDirective(page, fail, root) {
  if (!game) { console.log("workspace trust: the vJASS step is skipped (needs W3PROJ_GAME)"); return; }
  const header = join(root, "map", "triggers", "header.j"), script = join(root, "map", "war3map.j");
  const line = `//! import "${join(work, "trust", "not-there.j").replaceAll("\\", "/")}"`;
  writeFileSync(header, `${readFileSync(header, "utf8").trimEnd()}\r\nlibrary Smoke\r\nendlibrary\r\n${line}\r\n`);
  const before = readFileSync(script);
  await page.evaluate(`w3.workspace.refresh()`);
  await settled(page);
  const said = await page.evaluate(`w3.commands.execute("w3.script.regenerate", { yes: true }).then((r) => "made: " + JSON.stringify(r), (e) => String(e?.message ?? e))`);
  await settled(page);
  if (!said.includes("JassHelper wasn't started") || !said.includes(line) || !said.includes("Manage Workspace Trust")) fail(`a script with ${line} in an untrusted folder: ${said}`);
  if (!existsSync(script) || !readFileSync(script).equals(before)) fail("the refused compile changed war3map.j");
}

async function extensionsLive(page, found) {
  const fail = (what) => found.push(`extensions live: ${what}`);
  const ID = "w3.checkpoints";
  let k;
  try {
    k = await heightKit(page, "ExtensionsLive");
    // A reload would wipe this mark.
    await page.evaluate(`window.__extLiveMark = 1`);
    await page.evaluate(`w3.settings.set("checkpoints.keep", 7)`);
    const state = () => page.evaluate(`(() => {
      const e = w3Workbench.host.extensions.find((x) => x.manifest.id === ${lit(ID)});
      return {
        noReload: window.__extLiveMark === 1,
        disabled: e.disabled,
        active: e.active,
        container: [...document.querySelectorAll(".activitybar button.activity")].some((b) => b.title === "Checkpoints"),
        command: w3Workbench.commands.all().some((c) => c.id === "w3.checkpoints.create"),
        handler: w3Workbench.commands.registered("w3.checkpoints.create"),
        tool: w3.mcp.list().some((t) => t.name === "list_checkpoints"),
        setting: w3.settings.declared().some((s) => s.key === "checkpoints.keep"),
        keep: w3.settings.get("checkpoints.keep"),
        listed: w3.settings.get("extensions.disabled", []).includes(${lit(ID)}),
      };
    })()`);
    const callTool = () => page.evaluate(`w3.mcp.handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_checkpoints", arguments: {} } })).then((r) => JSON.parse(r).result)`);
    const sidebarTitle = () => page.evaluate(`document.querySelector(".sidebar .sidebar-title")?.textContent ?? ""`);
    const viewShown = () => page.evaluate(`[...document.querySelectorAll(".sidebar .view-title")].some((t) => t.textContent === "CHECKPOINTS")`);
    const gone = async (how) => {
      const s = await state();
      const left = Object.entries({ container: s.container, command: s.command, handler: s.handler, tool: s.tool, setting: s.setting, active: s.active }).filter(([, v]) => v).map(([n]) => n);
      if (!s.disabled || left.length) fail(`${how}: still there: ${left.join(", ") || "not disabled"} (${lit(s)})`);
      if (!s.noReload) fail(`${how}: the window reloaded`);
      if (!s.listed) fail(`${how}: extensions.disabled doesn't list it`);
      if (s.keep !== 7) fail(`${how}: the hidden setting's value is ${lit(s.keep)}, not the 7 set`);
      const r = await callTool();
      if (!r?.isError || !/no tool/i.test(r.content?.[0]?.text ?? "")) fail(`${how}: list_checkpoints still answers: ${lit(r).slice(0, 200)}`);
    };
    const back = async (how) => {
      await until(`${how}: active again`, async () => (await state()).active, 20000).catch(() => {});
      const s = await state();
      const missing = Object.entries({ container: s.container, command: s.command, handler: s.handler, tool: s.tool, setting: s.setting, active: s.active }).filter(([, v]) => !v).map(([n]) => n);
      if (s.disabled || missing.length) fail(`${how}: missing: ${missing.join(", ") || "still disabled"} (${lit(s)})`);
      if (!s.noReload) fail(`${how}: the window reloaded`);
      if (s.listed) fail(`${how}: extensions.disabled still lists it`);
      const r = await callTool();
      if (r?.isError) fail(`${how}: list_checkpoints answers with an error: ${lit(r).slice(0, 200)}`);
    };
    const button = (label) => page.evaluate(`(() => {
      const item = [...document.querySelectorAll(".ext-item")].find((i) => i.querySelector(".ext-id")?.textContent === ${lit(ID)});
      const b = [...(item?.querySelectorAll(".ext-actions button") ?? [])].find((x) => x.textContent === ${lit(label)});
      if (!b) return false;
      b.click();
      return true;
    })()`);

    // ---- 1. Disabled while its container shows: the side bar moves on ----
    await back("at the start");
    await page.evaluate(`w3.views.show("checkpoints")`);
    await until("the Checkpoints view", viewShown, 10000).catch(() => fail("the Checkpoints view doesn't show"));
    const r1 = await page.evaluate(`w3.extensions.setEnabled(${lit(ID)}, false)`);
    if (r1.result !== "done" || r1.changed.join() !== ID) fail(`disabling said ${lit(r1)}`);
    await gone("disabled by the API");
    if (await viewShown()) fail("the Checkpoints view is still in the side bar");
    if (/CHECKPOINTS/.test(await sidebarTitle())) fail(`the side bar still shows ${await sidebarTitle()}`);

    // ---- 2. The Extensions view's buttons, both ways ----
    await page.evaluate(`w3.views.show("extensions")`);
    await until("the Enable button", () => button("Enable"), 10000).catch(() => fail("the Extensions view has no Enable button for Checkpoints"));
    await back("enabled in the Extensions view");
    await page.evaluate(`w3.views.show("checkpoints")`);
    await until("the Checkpoints view back", viewShown, 10000).catch(() => fail("the Checkpoints view doesn't show after Enable"));
    await page.evaluate(`w3.views.show("extensions")`);
    await until("the Disable button", () => button("Disable"), 10000).catch(() => fail("the Extensions view has no Disable button for Checkpoints"));
    await until("disabled", async () => (await state()).disabled, 10000).catch(() => {});
    await gone("disabled in the Extensions view");
    const row = await page.evaluate(`[...document.querySelectorAll(".ext-item")].find((i) => i.querySelector(".ext-id")?.textContent === ${lit(ID)})?.textContent ?? ""`);
    if (/after reload/.test(row)) fail(`the row still says it applies after a reload: ${row}`);
    await until("the Enable button again", () => button("Enable"), 10000).catch(() => fail("no Enable button after Disable"));
    await back("enabled again");

    // ---- 3. The question: dependents named, Cancel changes nothing ----
    await page.evaluate(`(() => { const n = w3Workbench.notifications; n.__show ??= n.show; window.__asked = []; n.show = async (sev, m, actions) => { window.__asked.push(m); return window.__answer; }; })()`);
    await page.evaluate(`window.__answer = "Cancel"`);
    const r3 = await page.evaluate(`w3.extensions.setEnabled("w3.mapProject", false)`);
    const asked3 = await page.evaluate(`window.__asked`);
    if (r3.result !== "cancelled") fail(`Cancel on disabling Map Project gave ${lit(r3)}`);
    if (!asked3.some((m) => /Checkpoints/.test(m) && /disabled too/.test(m))) fail(`the question doesn't name Checkpoints as a dependent: ${lit(asked3)}`);
    if ((await page.evaluate(`w3Workbench.host.extensions.find((x) => x.manifest.id === "w3.mapProject").disabled`)) || (await state()).disabled) fail("Cancel disabled something");

    // ---- 4. Open editors: asked about, closed with it, the others stay ----
    await page.evaluate(`w3.editors.open("map/war3map.j", "w3.hexViewer")`);
    const hexOpen = () => page.evaluate(`w3Workbench.editors.tabs.some((t) => t.providerId === "w3.hexViewer")`);
    const terrainOpen = () => page.evaluate(`w3Workbench.editors.tabs.some((t) => t.providerId === "w3.terrainViewer")`);
    await until("the binary viewer", hexOpen, 10000).catch(() => fail("the binary viewer didn't open"));
    await page.evaluate(`window.__asked = []`);
    const r4 = await page.evaluate(`w3.extensions.setEnabled("w3.hexViewer", false)`);
    if (r4.result !== "cancelled" || !(await hexOpen())) fail(`Cancel with an open binary viewer gave ${lit(r4)}, tab ${(await hexOpen()) ? "open" : "closed"}`);
    if (!(await page.evaluate(`window.__asked`)).some((m) => /open editor/.test(m))) fail(`the question doesn't name the open editor: ${lit(await page.evaluate(`window.__asked`))}`);
    await page.evaluate(`window.__answer = "Disable"`);
    const r5 = await page.evaluate(`w3.extensions.setEnabled("w3.hexViewer", false)`);
    if (r5.result !== "done" || (await hexOpen())) fail(`Disable with an open binary viewer gave ${lit(r5)}, tab ${(await hexOpen()) ? "still open" : "closed"}`);
    if (!(await terrainOpen())) fail("the terrain editor closed with the binary viewer");
    const refused = await page.evaluate(`w3.editors.open("map/war3map.j", "w3.hexViewer").then(() => null, (e) => String(e))`);
    if (!refused) fail("the disabled binary viewer still opens a file");
    await page.evaluate(`w3.extensions.setEnabled("w3.hexViewer", true)`);
    const reopened = await page.evaluate(`w3.editors.open("map/war3map.j", "w3.hexViewer").then(() => null, (e) => String(e))`);
    if (reopened || !(await hexOpen())) fail(`the binary viewer enabled again doesn't open the file: ${reopened}`);
  } catch (e) {
    fail(e.message);
  } finally {
    await page.evaluate(`(() => { const n = w3Workbench.notifications; if (n.__show) { n.show = n.__show; delete n.__show; } })()`).catch(() => {});
    for (const id of [ID, "w3.hexViewer", "w3.mapProject"]) await page.evaluate(`w3Workbench.setExtensionEnabled(${lit(id)}, true, { ask: false })`).catch(() => {});
    await page.evaluate(`w3.settings.set("checkpoints.keep", undefined)`).catch(() => {});
    await restoreWindow(page);
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await k?.reset().catch(() => {});
  }
}

/** Tab and Shift+Tab in a CodeMirror editor (the plain-text one) indent and unindent the line, sent as real key events
 *  into the webview. CodeMirror names an event with w3c-keyname, which goes by keyCode for key "Unidentified" (WebKitGTK's
 *  Shift+Tab; libkeys.test.ts covers that headlessly): this is the real webview. The check compares the line's leading
 *  white space, not a particular indent unit. */
async function textEditorTabs(page, found) {
  const fail = (what) => found.push(`text editor Tab keys: ${what}`);
  const dir = join(work, "text-tabs");
  rmSync(dir, { recursive: true, force: true });
  cpSync(FIXTURE, dir, { recursive: true });
  const hands = new Hands(page);
  try {
    writeFileSync(join(dir, "notes.txt"), "alpha\nbeta\n");
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.workspace.open(${lit(dir)}).then(() => null, (e) => String(e?.message ?? e))`);
    await page.evaluate(`w3.workspace.filesReady().then(() => null, (e) => String(e))`);
    await page.evaluate(`w3.editors.open("notes.txt", "w3.textEditor")`);
    await until("the text editor", () => page.evaluate(`document.querySelector(".cm-content")?.textContent.includes("alpha") ?? false`), 20000);
    const lines = () => page.evaluate(`[...document.querySelectorAll(".cm-content .cm-line")].map((l) => l.textContent)`);
    await hands.click(".cm-content");
    await hands.key("Home", "Home", 36, 2); // Ctrl+Home: the start of the text
    const before = await lines();
    if (before[0] !== "alpha") return fail(`the text isn't as written (control): ${lit(before)}`);
    await hands.key("Tab", "Tab", 9);
    const indented = await lines();
    if (!/^\s+alpha$/.test(indented[0] ?? "") || indented[1] !== "beta") fail(`Tab left the lines as ${lit(indented)}, not the first one indented`);
    await hands.key("Tab", "Tab", 9, 8); // Shift+Tab
    const back = await lines();
    if (back[0] !== "alpha" || back[1] !== "beta") fail(`Shift+Tab left the lines as ${lit(back)}, not as before the Tab`);
    // Dirty edits stay out of the scratch file: the text is as it was, and it is closed unsaved.
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await page.evaluate(`w3.workspace.close()`).catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}

/** A CRLF file open in the text editor, written anew by another part of the app (another editor's save, an AI tool):
 *  the editor takes it in place, the change where it belongs, and nothing is logged as an error. CI 2026-12-06: the change
 *  was placed by the string's offsets, where a line break counts twice ("RangeError: Invalid change range 899 to 899 (in
 *  doc of length 829)" reloading war3map.wts), and the editor stayed on the old text. Unit test: text-editor/replace.test.ts. */
async function textEditorCrlfReload(page, found) {
  const fail = (what) => found.push(`text editor CRLF reload: ${what}`);
  const dir = join(work, "text-crlf");
  rmSync(dir, { recursive: true, force: true });
  cpSync(FIXTURE, dir, { recursive: true });
  const text = (third, end) => Array.from({ length: 40 }, (_, i) => `line ${i}${i === 3 ? third : ""}`).join("\r\n") + `\r\n${end}`;
  try {
    writeFileSync(join(dir, "notes.txt"), text("", ""));
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.workspace.open(${lit(dir)}).then(() => null, (e) => String(e?.message ?? e))`);
    await page.evaluate(`w3.workspace.filesReady().then(() => null, (e) => String(e))`);
    await page.evaluate(`w3.editors.open("notes.txt", "w3.textEditor")`);
    await until("the text editor", () => page.evaluate(`document.querySelector(".cm-content")?.textContent.includes("line 3") ?? false`), 20000);
    const lines = () => page.evaluate(`[...document.querySelectorAll(".cm-content .cm-line")].slice(0, 6).map((l) => l.textContent)`);
    if (JSON.stringify((await lines()).slice(3, 5)) !== JSON.stringify(["line 3", "line 4"])) return fail(`the text isn't as written (control): ${lit(await lines())}`);
    await page.evaluate(`(() => { window.__crlfErrors = []; window.__crlfKept = console.error; console.error = (...a) => { window.__crlfErrors.push(a.map(String).join(" ")); return window.__crlfKept.apply(console, a); }; })()`);
    // One change from line 3 to the end of the text: placed by the string's offsets it starts 3 places late and ends
    // past the document.
    await page.evaluate(`w3.workspace.writeText("notes.txt", ${lit(text(" changed", "added\r\n"))})`);
    await settled(page);
    const errors = await page.evaluate(`window.__crlfErrors`);
    if (errors.length) fail(`taking the change logged ${lit(errors)}`);
    const now = await lines();
    if (now[3] !== "line 3 changed" || now[4] !== "line 4") fail(`after the write the lines read ${lit(now.slice(2, 6))}, not "line 3 changed", "line 4"`);
    if (await page.evaluate(`w3.editors.isDirty("notes.txt")`)) fail("the editor is unsaved after taking the change");
  } finally {
    await page.evaluate(`if (window.__crlfKept) { console.error = window.__crlfKept; window.__crlfKept = null; }`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await page.evaluate(`w3.workspace.close()`).catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The text editor's JASS check is against the map's own Scripts\common.j where it ships one: a native only that file
 *  declares is unknown without it (control) and known with it. Unit tests: lib/jass/env.test.ts. */
async function textEditorOwnCommon(page, found) {
  const fail = (what) => found.push(`text editor own common.j: ${what}`);
  const dir = join(work, "text-own-common");
  rmSync(dir, { recursive: true, force: true });
  cpSync(FIXTURE, dir, { recursive: true });
  const rows = () => page.evaluate(`[...document.querySelectorAll(".cm-diag-row")].map((r) => r.textContent)`);
  const openAndRead = async (shows = "SmokeOwnNative") => {
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.editors.open("own.j", "w3.textEditor")`);
    await until("the text editor", () => page.evaluate(`document.querySelector(".cm-content")?.textContent.includes(${lit(shows)}) ?? false`), 20000);
    // The check runs after a pause: the rows are final once the list has settled for a moment.
    await new Promise((r) => setTimeout(r, 2500));
    return rows();
  };
  try {
    writeFileSync(join(dir, "own.j"), "function SmokeOwn takes nothing returns nothing\n    call SmokeOwnNative()\nendfunction\n");
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.workspace.open(${lit(dir)}).then(() => null, (e) => String(e?.message ?? e))`);
    await page.evaluate(`w3.workspace.filesReady().then(() => null, (e) => String(e))`);
    const without = await openAndRead();
    if (!without.some((r) => r.includes("Unknown function SmokeOwnNative"))) return fail(`without the map's own common.j the call isn't unknown (control): ${lit(without)}`);
    const common = await page.evaluate(`w3.game.readText("Scripts\\\\common.j")`);
    mkdirSync(join(dir, "map", "Scripts"), { recursive: true });
    writeFileSync(join(dir, "map", "Scripts", "common.j"), `${common}\r\nnative SmokeOwnNative takes nothing returns nothing\r\n`);
    await page.evaluate(`w3.workspace.refresh()`);
    await page.evaluate(`w3.workspace.filesReady().then(() => null, (e) => String(e))`);
    const withOwn = await openAndRead();
    if (withOwn.some((r) => r.includes("SmokeOwnNative"))) fail(`with the map's own common.j the call is still reported: ${lit(withOwn)}`);

    // The common.j's text as its open editor holds it (unsaved) counts: a native typed there and not saved is known to
    // the other file's check. Control: the same call is unknown while the text isn't typed.
    writeFileSync(join(dir, "own.j"), "function SmokeOwn takes nothing returns nothing\n    call SmokeOwnNative()\n    call SmokeUnsavedNative()\nendfunction\n");
    await page.evaluate(`w3.workspace.refresh()`);
    const untyped = await openAndRead();
    if (!untyped.some((r) => r.includes("Unknown function SmokeUnsavedNative")) || untyped.some((r) => r.includes("SmokeOwnNative"))) return fail(`before the text is typed, the rows say ${lit(untyped)} (control)`);
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.editors.open("map/Scripts/common.j", "w3.textEditor")`);
    await until("the common.j", () => page.evaluate(`w3.editors.activePath() === "map/Scripts/common.j" && !!document.querySelector(".cm-content")?.cmTile`), 20000);
    await page.evaluate(`(() => { const v = document.querySelector(".cm-content").cmTile.root.view; v.dispatch({ changes: { from: v.state.doc.length, insert: "native SmokeUnsavedNative takes nothing returns nothing\\r\\n" } }); })()`);
    if (!(await page.evaluate(`w3.editors.isDirty("map/Scripts/common.j")`))) return fail("the typed native left the common.j saved (control)");
    await page.evaluate(`w3.editors.open("own.j", "w3.textEditor")`);
    await until("own.j", () => page.evaluate(`[...document.querySelectorAll(".cm-content")].some((c) => c.textContent.includes("SmokeUnsavedNative()"))`), 20000);
    await new Promise((r) => setTimeout(r, 2500));
    const typed = await rows();
    if (typed.some((r) => r.includes("SmokeUnsavedNative") || r.includes("SmokeOwnNative"))) fail(`with the native typed in the open common.j (unsaved) the call is still reported: ${lit(typed)}`);
    await page.evaluate(`w3.editors.closeAll()`);

    // A chapter map without its own common.j has its campaign's: <campaign>/map/Scripts/common.j.
    const camp = join(work, "text-own-common-campaign");
    rmSync(camp, { recursive: true, force: true });
    const chapter = join(camp, "maps", "Chapter 1.w3x");
    cpSync(FIXTURE, chapter, { recursive: true });
    mkdirSync(join(camp, "map", "Scripts"), { recursive: true });
    writeFileSync(join(camp, "map", "war3campaign.w3f.json"), "{}");
    writeFileSync(join(chapter, "own.j"), "function SmokeOwn takes nothing returns nothing\n    call SmokeCampNative()\nendfunction\n");
    await page.evaluate(`w3.workspace.open(${lit(chapter)}).then(() => null, (e) => String(e?.message ?? e))`);
    await page.evaluate(`w3.workspace.filesReady().then(() => null, (e) => String(e))`);
    const noCamp = await openAndRead("SmokeCampNative");
    if (!noCamp.some((r) => r.includes("Unknown function SmokeCampNative"))) fail(`a chapter map whose campaign has no common.j: ${lit(noCamp)} (control)`);
    writeFileSync(join(camp, "map", "Scripts", "common.j"), `${common}\r\nnative SmokeCampNative takes nothing returns nothing\r\n`);
    const withCamp = await openAndRead("SmokeCampNative");
    if (withCamp.some((r) => r.includes("SmokeCampNative"))) fail(`with the campaign's common.j the call is still reported (Problems sees it): ${lit(withCamp)}`);
    rmSync(camp, { recursive: true, force: true });
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await page.evaluate(`w3.workspace.close()`).catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The workbench's own state (branch workbench-polish):
 *  1. A project's tabs come back with their editors where they were: the text editor's selection and first line in
 *     sight go into the webview's storage when the tabs close, and come back from there.
 *  2. The Trigger Editor's tree is as wide as its sash is dragged, remembered for the next Trigger Editor; a double
 *     click puts the default back.
 *  3. Another graphics mode opens the model viewer again (its tab, in place), not the text editor beside it. */
async function workbenchState(page, found) {
  try {
  const fail = (what) => found.push(`workbench state: ${what}`);
  const k = await heightKit(page, "WorkbenchState");
  const original = await k.setting("game.graphicsMode");
  const userMode = await page.evaluate(`w3.settings.inspect("game.graphicsMode").user ?? null`);
  const J = "map/war3map.j";
  const tabOf = (p) => `w3Workbench.editors.tabs.find((t) => t.path === ${lit(p)})`;
  const storeKey = `(() => { const r = w3.workspace.project().root.replace(/[\\\\/]+$/, ""); return "w3.openEditors:" + (/^[A-Za-z]:/.test(r) ? r.toLowerCase() : r); })()`;
  try {
    // ---- 1. The text editor's place, through the storage ----
    // The new project's tabs restored first: until then nothing is remembered (closing the tabs stores nothing).
    await settled(page);
    await page.evaluate(`w3.editors.open(${lit(J)})`);
    await until("the script's editor", () => page.evaluate(`!!${tabOf(J)}?.instance?.viewState`), 20000);
    const lines = await page.evaluate(`document.querySelectorAll(".editor-pane:not([hidden]) .cm-line").length`);
    if (lines < 5) return fail(`the script shows ${lines} lines`);
    await page.evaluate(`w3.editors.closeAll()`);
    const storedJ = `JSON.parse(localStorage.getItem(${storeKey}) ?? "null")?.tabs?.some((t) => t.path === ${lit(J)} && t.view && typeof t.view.anchor === "number")`;
    await soon(() => page.evaluate(storedJ), 5000);
    const stored = await page.evaluate(`JSON.parse(localStorage.getItem(${storeKey}) ?? "null")`);
    if (!stored?.tabs?.some((t) => t.path === J && t.view && typeof t.view.anchor === "number")) fail(`closing the tabs didn't keep the script's place: ${lit(stored)?.slice(0, 300)}`);
    // A place further down, as if the last session left it there.
    const at = { anchor: 40, head: 52, top: 30 };
    await page.evaluate(`(() => { const s = JSON.parse(localStorage.getItem(${storeKey})); s.tabs = s.tabs.map((t) => t.path === ${lit(J)} ? { ...t, view: ${lit(at)} } : t); s.active = ${lit(J)}; localStorage.setItem(${storeKey}, JSON.stringify(s)); })()`);
    await page.evaluate(`w3.editors.restore()`);
    await until("the script back", () => page.evaluate(`!!${tabOf(J)}?.instance?.viewState`), 20000);
    // The place set and scrolled to (the checks below say what's missing if it isn't).
    await soon(() => page.evaluate(`(() => { const v = ${tabOf(J)}.instance.viewState(); return v.anchor === ${at.anchor} && v.head === ${at.head} && (document.querySelector(".editor-pane:not([hidden]) .cm-scroller")?.scrollTop ?? 0) > 0; })()`), 10000);
    const back = await page.evaluate(`${tabOf(J)}.instance.viewState()`);
    if (back.anchor !== at.anchor || back.head !== at.head) fail(`the selection came back as ${lit(back)}, not ${lit(at)}`);
    const scrolled = await page.evaluate(`document.querySelector(".editor-pane:not([hidden]) .cm-scroller")?.scrollTop ?? -1`);
    if (!(scrolled > 0)) fail(`the script didn't scroll back to line ${at.top} (scrollTop ${scrolled})`);
    if ((await page.evaluate(`w3.editors.activePath()`)) !== J) fail("the remembered active tab isn't active");

    // ---- 1b. A tab closed before the project's restore has run stays closed ----
    // The project opens again (projectOpened: nothing stored until restore()); the user closes a tab meanwhile.
    const X = await page.evaluate(`w3.workspace.files().map((f) => f.path).find((p) => p !== ${lit(J)} && /\\.(wts|txt|lua|ini)$/i.test(p)) ?? null`);
    if (!X) fail("the new map has no second text file for the restore race");
    else {
      await page.evaluate(`w3.editors.open(${lit(X)})`);
      await until("the second file's editor", () => page.evaluate(`!!${tabOf(X)}?.instance`), 20000);
      const hasTab = `JSON.parse(localStorage.getItem(${storeKey}) ?? "null")?.tabs?.map((t) => t.path) ?? []`;
      if (!(await page.evaluate(hasTab)).includes(X)) fail("the second tab wasn't remembered before the race");
      await page.evaluate(`(async () => { w3Workbench.editors.projectOpened(); await w3Workbench.editors.closeWhere((p) => p === ${lit(X)}); })()`);
      // Still waiting for the restore: the stored tabs aren't overwritten by the half-state.
      if (!(await page.evaluate(hasTab)).includes(J)) fail("a close before the restore overwrote the stored tabs");
      await page.evaluate(`w3.editors.restore()`);
      await settled(page);
      const open = await page.evaluate(`w3Workbench.editors.tabs.map((t) => t.path)`);
      if (open.includes(X)) fail(`the tab closed before the restore came back: ${lit(open)}`);
      if (!open.includes(J)) fail(`the other tab didn't come back: ${lit(open)}`);
      const after = await page.evaluate(hasTab);
      if (after.includes(X) || !after.includes(J)) fail(`the stored tabs after the restore are ${lit(after)}`);
    }

    // ---- 2. The Trigger Editor's sash ----
    // The Trigger Editor's document: the trigger folders (a new map has them).
    const wtg = await page.evaluate(`w3.workspace.files().some((f) => f.path === "map/triggers/triggers.json") ? "map/triggers" : null`);
    if (!wtg) fail("the new map has no trigger folders");
    else {
      const width = `(document.querySelector(".editor-pane:not([hidden]) .trig-tree")?.getBoundingClientRect().width ?? -1)`;
      const sash = `document.querySelector(".editor-pane:not([hidden]) .trig-tree .sash")`;
      const openWtg = async () => {
        await page.evaluate(`w3.editors.open(${lit(wtg)})`);
        await until("the Trigger Editor's sash", () => page.evaluate(`!!${sash}`), 20000);
        await until("the Trigger Editor's tree laid out", async () => (await page.evaluate(width)) > 0, 10000);
        await settled(page);
      };
      await openWtg();
      await page.evaluate(`${sash}.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
      const before = await page.evaluate(width);
      await page.evaluate(`(() => {
        const s = ${sash}, r = s.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + 50;
        const ev = (type, cx) => s.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 7, button: 0, clientX: cx, clientY: y }));
        ev("pointerdown", x); ev("pointermove", x + 60); ev("pointermove", x + 150); ev("pointerup", x + 150);
      })()`);
      const dragged = await page.evaluate(width);
      if (Math.abs(dragged - before - 150) > 2) fail(`dragging the sash 150px made the tree ${before} → ${dragged} wide`);
      await page.evaluate(`w3.editors.closeAll()`);
      await openWtg();
      await soon(async () => Math.abs((await page.evaluate(width)) - dragged) <= 2, 5000);
      const again = await page.evaluate(width);
      if (Math.abs(again - dragged) > 2) fail(`the next Trigger Editor's tree is ${again} wide, not the ${dragged} it was dragged to`);
      await page.evaluate(`${sash}.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
      if (Math.abs((await page.evaluate(width)) - before) > 2) fail(`a double click didn't put the default width back (${await page.evaluate(width)}, default ${before})`);
    }

    // ---- 2b. The terrain camera, the side bar, the Import Manager's place: closed with the project, back on reopen ----
    {
      const T = "map/war3map.w3e.txt";
      const cam = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(${lit(T)})?.viewCommands?.state().camera ?? null)()`);
      const near = (a, b) => a && b && Math.abs(a.distance - b.distance) < 1 && Math.abs(a.yaw - b.yaw) < 1e-3 && Math.abs(a.pitch - b.pitch) < 1e-3 && a.target.every((n, i) => Math.abs(n - b.target[i]) < 1);
      const reopen = async (between) => {
        const root = await page.evaluate(`w3.workspace.project().root`);
        await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.close(); })()`);
        await between();
        // The open names the root before it tells anyone (its listing held here): a side bar change landing then (the
        // resize observer of between's width, late under load) mustn't be stored as the reopened project's.
        await page.evaluate(`(() => { w3Workbench.workspace.testListingHold = new Promise((r) => { window.__wbsRelease = r; }); window.__wbsOpen = w3.workspace.open(${lit(root)}).then(() => null, (e) => String(e)); })()`);
        try {
          await until("the project named while its listing is held", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`), 20000);
          await page.evaluate(`w3Workbench.views.onLayoutChange()`);
        } finally {
          await page.evaluate(`(() => { w3Workbench.workspace.testListingHold = null; window.__wbsRelease?.(); })()`);
        }
        const opened = await page.evaluate(`window.__wbsOpen`);
        await page.evaluate(`(() => { delete window.__wbsOpen; delete window.__wbsRelease; })()`);
        if (opened) throw new Error(`the project didn't open again: ${opened}`);
        await settled(page);
      };
      await page.evaluate(`w3.editors.open(${lit(T)})`);
      await until("the terrain camera", async () => !!(await cam()), 30000);
      await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(${lit(T)})?.look(1000, 500))()`);
      for (let i = 0; i < 4; i++) await page.evaluate(`w3.commands.execute("w3.terrain.camera.zoomIn")`);
      const moved = await cam();
      // The side bar: another container, 333 wide, its first view collapsed, scrolled.
      const side = await page.evaluate(`(() => { const v = w3Workbench.views; const c = v.containers.find((c) => c.id !== "explorer" && [...v.views.values()].some((x) => x.contribution.container === c.id)); return c?.id ?? null; })()`);
      if (!side) fail("no second view container to remember");
      else {
        // The width before, put back at the end with the spacer gone: later checks click by screen position.
        const widthBefore = await page.evaluate(`w3Workbench.views.sidebar.style.width`);
        await page.evaluate(`(async () => { const v = w3Workbench.views; await v.showContainer(${lit(side)}); v.sidebar.style.width = "333px";
          v.sidebar.querySelector(".view-header").click(); const spacer = document.createElement("div"); spacer.className = "smoke-spacer"; spacer.style.cssText = "height: 4000px; flex: none"; v.sidebar.append(spacer); v.sidebar.scrollTop = 500; })()`);
        const layoutKey = `"w3.layout:" + ${storeKey}.slice("w3.openEditors:".length)`;
        await soon(() => page.evaluate(`JSON.parse(localStorage.getItem(${layoutKey}) ?? "null")?.scroll?.[${lit(side)}] === 500`), 5000);
        const keptLayout = await page.evaluate(`JSON.parse(localStorage.getItem(${layoutKey}) ?? "null")`);
        if (keptLayout?.container !== side || keptLayout?.width !== 333 || !keptLayout?.collapsed?.length || keptLayout?.scroll?.[side] !== 500) fail(`the side bar stored ${lit(keptLayout)}`);
        await page.evaluate(`w3.commands.execute("w3.imports.open")`);
        await until("the Import Manager", () => page.evaluate(`w3Workbench.editors.tabs.some((t) => t.providerId === "w3.importManager" && typeof t.instance?.viewState?.().scroll === "number")`), 20000)
          .catch(() => fail("the Import Manager doesn't give its list's place as a view state"));
        await page.evaluate(`w3.editors.open(${lit(T)})`);
        await until("the terrain tab active", () => page.evaluate(`w3.editors.activePath() === ${lit(T)}`), 20000);
        // Another camera in the storage, as if the last session had left it there: it must win over this session's.
        const other = { target: [300, 200, 0], distance: 2600, yaw: 1.2, pitch: 0.9 };
        // The key as the open project has it: the project is closed when the camera is put in the storage.
        const key = await page.evaluate(storeKey);
        await reopen(async () => {
          await page.evaluate(`(() => { const s = JSON.parse(localStorage.getItem(${lit(key)})); s.tabs = s.tabs.map((t) => t.path === ${lit(T)} ? { ...t, view: { camera: ${lit(other)} } } : t); s.active = ${lit(T)}; localStorage.setItem(${lit(key)}, JSON.stringify(s)); })()`);
          // The side bar changed while no project is open: that isn't remembered, and the project's own comes back.
          await page.evaluate(`(async () => { const v = w3Workbench.views; await v.showContainer("explorer"); v.sidebar.style.width = "200px"; })()`);
        });
        await until("the terrain camera back", async () => !!(await cam()), 30000);
        const back = await cam();
        if (!near(back, { ...other, target: other.target })) fail(`the terrain camera came back as ${lit(back)}, not ${lit(other)}`);
        if (near(back, moved)) fail("the terrain camera is the one of the same session, not the stored one");
        const layout = await page.evaluate(`(() => { const v = w3Workbench.views; return { ...v.layout(), shown: !v.sidebar.hidden }; })()`);
        if (layout.container !== side) fail(`the side bar shows ${layout.container}, not ${side}`);
        if (layout.width !== 333) fail(`the side bar is ${layout.width} wide, not 333`);
        if (!layout.collapsed.length) fail("the collapsed view came back open");
        if (!layout.shown) fail("the side bar came back hidden");
        const wasOpen = await page.evaluate(`w3Workbench.editors.tabs.some((t) => t.path === ${lit(T)})`);
        if (!wasOpen) fail("the terrain tab didn't come back");
        await page.evaluate(`(() => { const v = w3Workbench.views; for (const x of v.views.values()) x.collapsed = false; })()`);
        await page.evaluate(`w3Workbench.views.showContainer("explorer", true)`);
        await page.evaluate(`(() => { const v = w3Workbench.views; v.sidebar.querySelectorAll(".smoke-spacer").forEach((e) => e.remove()); v.sidebar.scrollTop = 0; v.sidebar.style.width = ${lit(widthBefore)}; })()`);
        await settled(page);
      }
    }

    // ---- 3. Another graphics mode: the model viewer opens again, the text editor doesn't ----
    if (!game) return fail("the graphics mode part needs W3PROJ_GAME");
    await page.evaluate(`w3.settings.set("game.graphicsMode", "hd")`);
    const model = `game:${["Units", "Human", "Footman", "Footman.mdx"].join(String.fromCharCode(92))}`;
    await page.evaluate(`w3.editors.open(${lit(J)})`);
    await page.evaluate(`w3.editors.open(${lit(model)}, "w3.modelViewer")`);
    await until("the model viewer", () => page.evaluate(`!!${tabOf(model)}?.instance`), 30000);
    await page.evaluate(`(() => { window.__wsModel = ${tabOf(model)}.instance; window.__wsText = ${tabOf(J)}.instance; })()`);
    await page.evaluate(`w3.settings.set("game.graphicsMode", "sd")`);
    await until("the model viewer opened again", () => page.evaluate(`!!${tabOf(model)}?.instance && ${tabOf(model)}.instance !== window.__wsModel`), 30000)
      .catch(() => fail("switching to Classic didn't open the model viewer again"));
    if (!(await page.evaluate(`${tabOf(J)}?.instance === window.__wsText`))) fail("switching the graphics mode opened the text editor again too");
    if ((await page.evaluate(`w3.editors.activePath()`)) !== model) fail("the model viewer isn't the active tab after the reopen");
  } finally {
    await page.evaluate(`window.__wsModel = window.__wsText = null`);
    await page.evaluate(`w3.settings.set("game.graphicsMode", ${userMode === null ? "undefined" : lit(userMode)})`);
    await page.evaluate(`w3.editors.closeAll()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** A sync from a map under real editors with unsaved changes (map-project syncunsaved.ts, editors.replaceFiles), a placed
 *  unit in the terrain editor and a name typed in Map Properties. Cancel at the question leaves the disk and both tabs
 *  alone; agreed, both are discarded. The same edits made while the files are being replaced stay in their tabs: the
 *  terrain editor's save then asks, though the sync changed war3mapUnits.doo and not the tab's own file. */
async function syncUnsaved(page, found) {
  const fail = (what) => found.push(`sync unsaved: ${what}`);
  const TERRAIN = "map/war3map.w3e.txt", W3I = "map/war3map.w3i.json";
  try {
    const k = await heightKit(page, "SyncUnsaved");
    const place = (id, x) => k.tool("place_objects", { objects: [{ id, x, y: 0, player: 1 }], ignoreRoom: true });
    /** A unit placed in the terrain editor by hand: unsaved, where the tool saves. */
    const placeUnsaved = async (id, x) => {
      await page.evaluate(`(async () => { const s = await w3.services.get("w3.terrain"); window.__suGroup = s.registerToolGroup({ id: "smoke-su", title: "smoke-su", order: 999, create: (ed) => { window.__suEd = ed; return { toolbar: document.createElement("div") }; } }); })()`);
      await until("the terrain editor handle", () => page.evaluate(`!!window.__suEd`), 20000);
      const error = await page.evaluate(`(() => {
        const ed = window.__suEd, e = ed.objects.create("w3u", ${lit(id)}, { x: ${x}, y: 0, player: 0, angle: 0 });
        if (typeof e === "string") return e;
        ed.objects.insert([e]);
        ed.pushEdit({ undo: () => ed.objects.remove([e]), redo: () => ed.objects.insert([e]), terrain: false, objects: true });
        return null;
      })()`);
      await page.evaluate(`(() => { window.__suGroup.dispose(); delete window.__suGroup; delete window.__suEd; })()`);
      if (error) throw new Error(`placing ${id}: ${error}`);
    };
    const ids = () => k.units().map((u) => u.id).filter((id) => id !== "sloc").sort().join(" ");
    const name = `[...document.querySelectorAll(".map-info label.form-row")].find((x) => x.querySelector(".form-label")?.textContent === "Name")?.querySelector("input, textarea")`;
    const type = (text) => page.evaluate(`(() => { const e = ${name}; e.value = ${lit(text)}; e.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    const unsaved = async () => (await page.evaluate(`w3.editors.unsavedPaths()`)).sort().join(" ");
    const both = [TERRAIN, W3I].sort().join(" ");
    const shown = async () => { await page.evaluate(`w3.editors.open(${lit(W3I)})`); await until("the name box", () => page.evaluate(`!!(${name})`), 20000); return page.evaluate(`(${name}).value`); };
    await place("hfoo", 256);
    await k.save();
    const built = join(work, "sync-unsaved.w3x");
    await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(k.root)}, output: ${lit(built)} })`);
    // The map differs from the project in a unit.
    await place("hpea", 512);
    await k.save();
    const oldName = await shown();
    await settled(page);
    await page.evaluate(`(() => {
      const S = window.__su = { asked: [], told: [], answer: "Cancel", over: [], overAnswer: "Cancel", confirm: w3Workbench.editors.confirm };
      const ask = w3.window.showWarning;
      w3.window.showWarning = async (m, ...a) => { if (/^Unsaved changes in|^Saved meanwhile/.test(m)) { S.asked.push(m); return S.answer; } if (/^Edited while the sync ran/.test(m)) { S.told.push(m); return undefined; } return ask(m, ...a); };
      w3Workbench.editors.confirm = async (m) => { S.over.push(m); return S.overAnswer; };
    })()`);
    const su = (what) => page.evaluate(`window.__su.${what}`);
    const sync = async () => { const e = await page.evaluate(`w3.commands.execute("w3.project.syncFromMap", ${lit(built)}).then(() => null, (e) => String(e))`, { timeout: 60000 }); await settled(page); if (e) fail(`the sync failed: ${e}`); };
    const files = () => JSON.stringify([...snapshot(join(k.root, "map"))]);

    // ---- Cancel ----
    await placeUnsaved("hkni", 768);
    await shown();
    await type("Typed Before");
    if (await unsaved() !== both) return fail(`unsaved before the sync: ${await unsaved()} (control)`);
    const before = files();
    await sync();
    const asked = await su("asked.splice(0)");
    if (asked.length !== 1 || !asked[0].includes(TERRAIN) || !asked[0].includes(W3I)) fail(`the question before the sync: ${lit(asked)}`);
    if (files() !== before) fail("Cancel changed files of the map");
    if (await unsaved() !== both) fail(`after Cancel the unsaved tabs are ${await unsaved()}`);
    if (await shown() !== "Typed Before") fail("Cancel lost the name typed");

    // ---- agreed: both are discarded ----
    await page.evaluate(`void (window.__su.answer = "Sync and Discard Changes")`);
    await sync();
    if ((await su("asked.splice(0)")).length !== 1) fail("the sync agreed to didn't ask once");
    if (ids() !== "hfoo") fail(`the synced units are ${ids()}, not the map's hfoo`);
    if (await unsaved()) fail(`after an agreed sync still unsaved: ${await unsaved()}`);
    if (await shown() !== oldName) fail(`after an agreed sync Map Properties shows ${lit(await shown())}`);

    // ---- edited while the files are replaced ----
    await page.evaluate(`w3.editors.open(${lit(TERRAIN)})`);
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === ${lit(TERRAIN)} && !!document.querySelector(".model-stage canvas")`), 30000);
    await settled(page);
    await place("hpea", 512);
    await k.save();
    if (ids() !== "hfoo hpea") return fail(`the units saved before the last sync are ${ids()} (control)`);
    const ground = readMapFile(join(k.root, TERRAIN), "utf8");
    await shown();
    // The files are written when the progress's task is done; the sync goes on when the edits are made.
    await page.evaluate(`(() => { const run = w3.window.withProgress; w3.window.withProgress = async (t, f) => { const r = await run(t, f); if (/^Syncing/.test(t)) { window.__su.written = true; await new Promise((go) => { window.__su.go = go; }); } return r; }; })()`);
    await page.evaluate(`void (window.__su.sync = w3.commands.execute("w3.project.syncFromMap", ${lit(built)}).then(() => null, (e) => String(e)))`);
    await until("the files replaced", () => page.evaluate(`!!window.__su.go`), 60000);
    await type("Typed During");
    await placeUnsaved("hkni", 768);
    await page.evaluate(`window.__su.go()`);
    const error = await page.evaluate(`window.__su.sync`, { timeout: 60000 });
    if (error) fail(`the sync failed: ${error}`);
    await settled(page);
    if ((await su("asked")).length) fail(`a sync with nothing unsaved at its start asked ${lit(await su("asked"))}`);
    if (await unsaved() !== both) fail(`edited during the sync, the unsaved tabs are ${await unsaved() || "none"}`);
    const told = await su("told");
    if (told.length !== 1 || !told[0].includes(TERRAIN) || !told[0].includes(W3I)) fail(`what the sync said about the edited tabs: ${lit(told)}`);
    if (await shown() !== "Typed During") fail("the name typed during the sync is gone");
    if (ids() !== "hfoo") fail(`the units on disk after the sync are ${ids()}, not the map's`);
    if (readMapFile(join(k.root, TERRAIN), "utf8") !== ground) fail("the sync changed the terrain editor's own file (the check needs it unchanged)");
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    if ((await su("over.splice(0)")).length !== 2) fail("saving the two tabs didn't ask for each");
    if (ids() !== "hfoo" || await unsaved() !== both) fail(`Cancel at the save: units ${ids()}, unsaved ${await unsaved()}`);
    await page.evaluate(`void (window.__su.overAnswer = "Overwrite")`);
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    if (ids() !== "hfoo hkni hpea") fail(`Overwrite at the save wrote the units ${ids()}`);
    if (await unsaved()) fail(`after Overwrite still unsaved: ${await unsaved()}`);
  } catch (e) {
    fail(e.message ?? String(e));
  } finally {
    await page.evaluate(`(() => { const S = window.__su; if (!S) return; S.go?.(); w3Workbench.editors.confirm = S.confirm; delete window.__su; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** What a sync from a map (Sync Project from .w3x, a World Editor save) must not cost (sync-safety), through the command:
 *  1. Files of the project the map doesn't have are removed only after the user said so: Cancel writes nothing.
 *  2. The user's comments and own keys in w3proj.toml stay, byte for byte when nothing Studio owns changed.
 *  3. On Linux a file with a `\` in its name (left by an older version) is never deleted by the sync, isn't among what
 *     the question says goes, and the stray question is asked after the sync. */
async function syncSafety(page, found) {
  try {
  const fail = (what) => found.push(`sync safety: ${what}`);
  const { root } = await heightKit(page, "SyncSafety");
  const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  const manifestPath = join(root, "w3proj.toml");
  const manifest = `# mine: kept by every sync\n${read(manifestPath)}\n# ours\n[ci]\nupload = true\n`;
  writeFileSync(manifestPath, manifest);
  const built = join(work, "sync-safety.w3x");
  await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(root)}, output: ${lit(built)} })`);
  const added = join(root, "map", "Imports", "added.txt");
  mkdirSync(dirname(added), { recursive: true });
  writeFileSync(added, "added in Studio");
  const BS = String.fromCharCode(92);
  const unix = process.platform !== "win32";
  const stray = join(root, "map", ["Scripts", "old.lua"].join(BS));
  if (unix) writeFileSync(stray, "an older version's");
  await page.evaluate(`w3.workspace.refresh()`);
  await page.evaluate(`(() => { window.__warned = []; window.__answer = undefined; window.__syncSafetyWarn = w3.window.showWarning; w3.window.showWarning = async (m, ...a) => { window.__warned.push(m); return window.__answer; }; })()`);
  const warned = () => page.evaluate(`window.__warned.splice(0)`);
  const sync = () => page.evaluate(`w3.commands.execute("w3.project.syncFromMap", ${lit(built)}).then(() => null, (e) => String(e))`);
  try {
    // ---- 1. Cancel: nothing written ----
    await page.evaluate(`window.__answer = "Cancel"`);
    let err = await sync();
    if (err) fail(`the sync failed: ${err}`);
    let said = await warned();
    const question = said.find((m) => m.includes("removes"));
    if (!question) fail(`a sync that removes a file asked ${lit(said)}`);
    else if (!question.includes("removes 1 file") || !question.includes("map/Imports/added.txt")) fail(`the question before removing: ${question}`);
    if (read(added) !== "added in Studio") fail("Cancel removed the added file");
    if (read(manifestPath) !== manifest) fail("Cancel changed w3proj.toml");
    // ---- 2. Remove and sync: the added file goes; the manifest and the stray stay ----
    await page.evaluate(`window.__answer = "Remove and sync"`);
    // An open tab comes back after the sync rewrote the files (the sync closes them all first).
    await page.evaluate(`w3.editors.open("map/war3map.j")`);
    await until("the script's tab before the sync", () => page.evaluate(`w3.editors.activePath() === "map/war3map.j"`), 20000);
    await settled(page);
    err = await sync();
    if (err) fail(`the sync failed: ${err}`);
    await soon(async () => (await page.evaluate(`w3.editors.activePath()`)) === "map/war3map.j", 20000);
    if ((await page.evaluate(`w3.editors.activePath()`)) !== "map/war3map.j") fail(`after the sync the active tab is ${await page.evaluate(`w3.editors.activePath()`)}, not the script open before it`);
    if (existsSync(added)) fail("the sync the user agreed to didn't remove the added file");
    // The sync records the map file it read (`[[replay.maps]]`, appended); the rest is the user's, untouched.
    const [kept, recorded] = read(manifestPath).split(/\n\[\[replay\.maps\]\]\n/);
    if (kept.trimEnd() !== manifest.trimEnd()) fail(`the sync changed w3proj.toml: ${lit(read(manifestPath))}`);
    if (!/^from = "import"$/m.test(recorded ?? "")) fail(`the sync recorded no map file in w3proj.toml: ${lit(read(manifestPath))}`);
    if (unix) {
      if (read(stray) !== "an older version's") fail("the sync deleted a file with a backslash in its name");
      await until("the stray question after the sync", async () => (await page.evaluate(`window.__warned.some((m) => m.includes("left by an older version on Linux"))`)), 20000)
        .catch(() => fail("no stray question after a sync that kept a stray"));
      said = await warned();
      if (!said.some((m) => m.includes("Scripts/old.lua"))) fail(`the stray question doesn't say where the file belongs: ${lit(said)}`);
    }
    // Control: a sync with nothing to remove asks nothing.
    await warned();
    await page.evaluate(`window.__answer = "Cancel"`);
    if (unix) rmSync(stray);
    err = await sync();
    if (err) fail(`the sync failed: ${err}`);
    said = await warned();
    if (said.length) fail(`a sync with nothing to remove asked ${lit(said)}`);
  } finally {
    await page.evaluate(`(() => { if (window.__syncSafetyWarn) w3.window.showWarning = window.__syncSafetyWarn; window.__syncSafetyWarn = null; })()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** Files the app reads and then writes again, and paths it must never take for others:
 *  1. A settings.json that is there but isn't JSON (a comment, a trailing comma) is said and never written over; a change
 *     lasts for the session. Once it reads again, changes are written as before. The same for .w3proj/settings.json.
 *  2. On Linux a project file with a `\` in its name (an older version's stray) isn't listed, and never as the path its
 *     name looks like.
 *  3. On Linux two projects whose folders differ only in case are two entries of the recent list. */
async function configSafety(page, found) {
  try {
  const fail = (what) => found.push(`config safety: ${what}`);
  const k = await heightKit(page, "ConfigSafety");
  const { root } = k;
  const BS = String.fromCharCode(92);
  const userFile = await page.evaluate(`w3Workbench.settings.settingsPath()`);
  const had = existsSync(userFile) ? readFileSync(userFile, "utf8") : null;
  const projectFile = join(root, ".w3proj", "settings.json");
  const strayFile = join(root, "map", `sub${BS}x.txt`);
  // Another folder only where names keep their case (Linux): on Windows it's the project's own folder.
  const twin = join(dirname(root), basename(root).toLowerCase());
  let twinMade = false;
  const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);
  const openProject = async (p) => {
    await page.evaluate(`w3.commands.execute("w3.project.open", ${lit(p)})`);
    await until(`the project ${p}`, () => page.evaluate(`w3.workspace.project()?.root === ${lit(p)}`), 20000);
    await settled(page);
  };
  try {
    // ---- 0. A project value its declaration doesn't allow is listed in the Problems view, at the file ----
    mkdirSync(dirname(projectFile), { recursive: true });
    const projectHad = read(projectFile);
    // Set by hand as a user would in the app: the project's settings file edited and saved (it is read again then).
    await page.evaluate(`w3.settings.set("terrain.lighting.hour", 40, "project")`);
    await until("the project's settings read again", () => page.evaluate(`w3.settings.inspect("terrain.lighting.hour").project === 40`), 20000).catch(() => {});
    const run = await page.evaluate(`w3.services.get("w3.problems").then((s) => s.run()).then((list) => list.filter((p) => p.message.includes("terrain.lighting.hour")).map((p) => p.location + " " + p.message))`).catch((e) => [`failed: ${e.message}`]);
    if (run.length !== 1 || !/^\.w3proj\/settings\.json terrain\.lighting\.hour must be at most 23, not 40\. It is used as written\.$/.test(run[0])) fail(`a project hour of 40 is in the Problems view as ${lit(run)}`);
    await page.evaluate(`w3.settings.set("terrain.lighting.hour", undefined, "project")`);
    await until("the project's settings back", () => page.evaluate(`w3.settings.inspect("terrain.lighting.hour").project !== 40`), 20000).catch(() => fail("the project's settings didn't go back"));

    // ---- 1a. The user's settings.json with a comment and a trailing comma ----
    const broken = `{\n  // a comment\n  "smoke.configSafety": "theirs",\n}\n`;
    writeFileSync(userFile, broken);
    await k.clearToasts();
    await page.evaluate(`w3Workbench.settings.load(${lit(userFile)})`);
    if (!/is there, but it isn't valid JSON/.test(await k.toasts())) fail(`reading a settings.json that isn't JSON said ${lit(await k.toasts())}`);
    await page.evaluate(`w3.settings.set("smoke.configSafety", "mine")`);
    if (read(userFile) !== broken) fail(`a change wrote over the settings.json it couldn't read: ${lit(read(userFile))}`);
    if ((await k.setting("smoke.configSafety")) !== "mine") fail("the change didn't hold for the session");
    if (!/changed for this session only/.test(await k.toasts())) fail(`a change to an unreadable settings.json said ${lit(await k.toasts())}`);
    // Control: readable again (as a save in the text editor loads it), a change is written.
    writeFileSync(userFile, had ?? "{}\n");
    await page.evaluate(`w3Workbench.settings.load(${lit(userFile)})`);
    await page.evaluate(`w3.settings.set("smoke.configSafety", "written")`);
    if (JSON.parse(read(userFile) ?? "{}")["smoke.configSafety"] !== "written") fail(`a readable settings.json wasn't written: ${lit(read(userFile))}`);
    await page.evaluate(`w3.settings.set("smoke.configSafety", undefined)`);

    // ---- 1b. The project's settings file, said when the project opens ----
    const theirs = `{ "terrain.fog": tru }\n`;
    mkdirSync(dirname(projectFile), { recursive: true });
    writeFileSync(projectFile, theirs);
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.commands.execute("w3.project.close")`);
    await k.clearToasts();
    await openProject(root);
    await soon(async () => /settings\.json .*is there, but it isn't valid JSON/.test(await k.toasts()), 10000);
    if (!/settings\.json .*is there, but it isn't valid JSON/.test(await k.toasts())) fail(`opening a project with a broken .w3proj/settings.json said ${lit(await k.toasts())}`);
    await page.evaluate(`w3.settings.set("smoke.configSafety", "mine", "project")`);
    if (read(projectFile) !== theirs) fail(`a project setting wrote over the .w3proj/settings.json it couldn't read: ${lit(read(projectFile))}`);
    rmSync(projectFile, { force: true });
    await page.evaluate(`w3Workbench.settings.loadProject(${lit(root)})`);

    if (process.platform === "win32") return;
    // ---- 2. A name with a `\` isn't listed as a path ----
    writeFileSync(strayFile, "stray");
    await page.evaluate(`w3.workspace.refresh()`);
    const listed = await page.evaluate(`w3.workspace.files().map((f) => f.path).filter((p) => p.includes("x.txt"))`);
    if (listed.length) fail(`a file named sub${BS}x.txt is listed as ${lit(listed)}`);
    const folders = await page.evaluate(`w3.workspace.folders().filter((p) => p.includes("sub"))`);
    if (folders.length) fail(`a file named sub${BS}x.txt made the folders ${lit(folders)}`);
    rmSync(strayFile, { force: true });

    // ---- 3. Two projects whose folders differ only in case ----
    rmSync(twin, { recursive: true, force: true });
    cpSync(root, twin, { recursive: true });
    twinMade = true;
    await openProject(twin);
    await openProject(root);
    await page.evaluate(`w3Workbench.workspace.recentsTidied()`);
    const recent = await k.setting("recentProjects");
    if (!recent?.includes(root) || !recent.includes(twin)) fail(`after opening ${basename(twin)} and ${basename(root)} the recent list is ${lit(recent)}`);

    // ---- 4. File > Open Recent: the other projects, newest first; one that's gone can leave the list ----
    const gone = `${root}-gone`;
    await page.evaluate(`w3.settings.set("recentProjects", ${lit([root, twin, gone])})`);
    const offered = async () => {
      await page.evaluate(`void w3.commands.execute("w3.project.openRecent")`);
      return until("the recent projects", () => page.evaluate(`(() => { if (document.querySelector(".quick-input")?.hidden !== false) return null; const l = [...document.querySelectorAll(".quick-input-item")].map((e) => e.textContent); return l.length ? l : null; })()`), 10000);
    };
    const rows = await offered();
    if (rows.length !== 3 || !rows[0].includes(twin) || !rows[1].includes(gone) || !rows[2].includes("Clear Recently Opened")) fail(`Open Recent offers ${lit(rows)}`);
    await k.hands.click(".quick-input-item .label", basename(twin));
    if (!(await soon(async () => (await page.evaluate(`w3.workspace.project()?.root`)) === twin, 15000))) fail(`choosing ${basename(twin)} in Open Recent left ${await page.evaluate(`w3.workspace.project()?.root`)} open (${await k.toasts()})`);
    await page.evaluate(`w3Workbench.workspace.recentsTidied()`);
    await k.clearToasts();
    await offered();
    await k.hands.click(".quick-input-item .label", basename(gone));
    if (!(await soon(async () => (await k.toasts()).includes("couldn't be opened"), 15000))) fail(`opening a project that's gone said ${lit(await k.toasts())}`);
    await k.hands.click(".toast button", "Remove from Recent");
    if (!(await soon(async () => !(await k.setting("recentProjects")).includes(gone), 10000))) fail(`the gone project stays in the recent list: ${lit(await k.setting("recentProjects"))}`);
    await k.clearToasts();
    await openProject(root);
  } finally {
    rmSync(strayFile, { force: true });
    // Only the twin this check made: on Windows the name in lower case is the open project itself (deleting it was EBUSY).
    if (twinMade && twin !== root) rmSync(twin, { recursive: true, force: true });
    // The user's file as it was (the smoke test's own settings folder).
    if (had === null) rmSync(userFile, { force: true }); else writeFileSync(userFile, had);
    await page.evaluate(`w3Workbench.settings.load(${lit(userFile)})`).catch(() => {});
  }
  } finally {
    await restoreWindow(page);
  }
}

/** Chords the webview can't name reach their command: on Linux WebKitGTK gives Ctrl+Alt with the number pad's + - * /
 *  key "Unidentified" (and Shift+Tab with any modifiers, and Ctrl+Alt+F1…F12; lib/keys.ts lists what was found), and
 *  the workbench's key bindings read the physical key then. Ctrl+Alt+Numpad + matched nothing before keyOf read the
 *  number pad's operators; Ctrl+Shift+Tab and Ctrl+Alt+F5 are there so no Unidentified chord the list names goes
 *  unchecked. A command for each is put in for the check and taken out after; on Windows all of them come named. */
async function keyChords(page, found) {
  try {
  const fail = (what) => found.push(`key chords: ${what}`);
  const hands = new Hands(page);
  const chords = [["Ctrl+Alt+NumpadAdd", "ctrl+alt++"], ["Ctrl+Alt+NumpadSubtract", "ctrl+alt+-"], ["Ctrl+Shift+Tab", "ctrl+shift+tab"], ["Ctrl+Alt+F5", "ctrl+alt+f5"]];
  await page.evaluate(`(() => {
    window.__smokeChords = [];
    window.__smokeChordOff = ${lit(chords)}.map(([, binding], i) => {
      const id = "smoke.keyChord" + i;
      w3Workbench.commands.contribute("smoke", { id, title: "Smoke chord " + binding, keybinding: binding, hidden: true });
      const off = w3Workbench.commands.register(id, () => { window.__smokeChords.push(binding); });
      return () => { off.dispose(); w3Workbench.commands.contributed.delete(id); };
    });
    // What the webview gave, for the message: the last key that isn't a modifier.
    const seen = (e) => { if (!/^(Control|Shift|Alt|Meta)/.test(e.code)) window.__smokeKey = { key: e.key, code: e.code }; };
    window.addEventListener("keydown", seen, true);
    window.__smokeChordOff.push(() => window.removeEventListener("keydown", seen, true));
  })()`);
  try {
    for (const [chord, binding] of chords) {
      await page.evaluate(`(() => { window.__smokeChords = []; window.__smokeKey = null; document.activeElement?.blur?.(); })()`);
      await hands.chord(chord);
      // The command runs a moment after the key (the workbench starts it without waiting for it).
      if (!(await soon(async () => (await page.evaluate(`window.__smokeChords`)).includes(binding), 5000))) fail(`${chord} didn't run the command bound to ${binding} (the webview gave ${lit(await page.evaluate(`window.__smokeKey`))})`);
    }
  } finally {
    await page.evaluate(`(() => { for (const off of window.__smokeChordOff ?? []) off(); window.__smokeChordOff = null; })()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** Keyboard Shortcuts (builtin/keybindings-editor, lib/keybindings.ts), the World Editor's Configure Controls: Ctrl+K
 *  Ctrl+S opens the editor; H, bound to two commands in the terrain view, shows as a conflict; the terrain view's G (Grid
 *  Display) rebound there by pressing J works in the map at once, G does nothing any more, the grid box's tooltip names
 *  J, and keybindings.json says so; Reset puts G back; keybindings.json edited outside the app applies when the window
 *  comes back. The file (in the smoke app's own settings folder) is put back as it was. */
async function keybindings(page, found) {
  try {
  const fail = (what) => found.push(`keybindings: ${what}`);
  const k = await heightKit(page, "Keybindings");
  const TXT = "map/war3map.w3e.txt";
  const state = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(${lit(TXT)})?.viewCommands?.state() ?? null)()`);
  const grid = async () => (await state())?.grid;
  /** A key in the map, then the app at rest (what the key does done, drawn). */
  const press = async (chord) => { await k.focusMap(); await k.hands.chord(chord); await settled(page); };
  const file = await page.evaluate(`w3Workbench.keybindings.filePath()`);
  if (!file) return fail("the app doesn't know where keybindings.json goes");
  const original = existsSync(file) ? readFileSync(file, "utf8") : null;
  const writeFile = (text) => page.evaluate(`w3.backend.invoke("fs_write_text", { path: ${lit(file)}, text: ${lit(text)} }).then(() => w3Workbench.keybindings.load())`);
  const rules = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8") || "[]") : []);
  const openShortcuts = async (query) => {
    await page.evaluate(`w3.commands.execute("w3.keybindings.open", ${lit(query)})`);
    await until(`the rows for ${query}`, () => page.evaluate(`document.querySelectorAll(".kb-row[data-command]").length > 0`), 10000);
  };
  // The rows' buttons are where earlier checks' toasts are (bottom right): Hands.click closes those that only tell
  // something, and fails naming anything else on top (cdp.mjs reach).
  const clickRow = (selector) => k.hands.click(selector);
  const backToMap = async () => {
    await page.evaluate(`w3.editors.open(${lit(TXT)})`);
    await until("the terrain editor in front", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)}`), 10000);
    await settled(page);
  };
  try {
    await writeFile("[]\n");
    await until("the terrain view's state", async () => (await state()) !== null, 20000);
    // The command palette greys out Reset Texture Variations (and its terrain siblings) unless a terrain editor is in front.
    const paletteRow = async () => {
      await page.evaluate(`void w3.commands.execute("workbench.commandPalette")`);
      await until("the palette", () => page.evaluate(`!document.querySelector(".quick-input")?.hidden && document.querySelectorAll(".quick-input-item").length > 0`), 10000);
      await page.evaluate(`(() => { const i = document.querySelector(".quick-input-box"); i.value = "Reset Texture Variations"; i.dispatchEvent(new Event("input")); })()`);
      const row = await page.evaluate(`(() => { const e = [...document.querySelectorAll(".quick-input-item")].find((x) => x.textContent.includes("Reset Texture Variations")); return e ? { disabled: e.classList.contains("disabled"), text: e.textContent } : null; })()`);
      await page.evaluate(`document.querySelector(".quick-input-box").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      return row;
    };
    const inFront = await paletteRow();
    if (!inFront || inFront.disabled) fail(`Reset Texture Variations is greyed out with the terrain editor in front: ${lit(inFront)}`);
    await page.evaluate(`w3.commands.execute("w3.mapInfo.open")`);
    await until("another editor in front", () => page.evaluate(`w3.editors.activePath() !== ${lit(TXT)}`), 10000);
    const away = await paletteRow();
    if (!away?.disabled || !/terrain editor/.test(away.text)) fail(`Reset Texture Variations isn't greyed out with the reason without a terrain editor: ${lit(away)}`);
    await backToMap();
    await k.tab("Select");
    await plainGridView(page);
    // G as the World Editor's: no grid, then the large one.
    const g0 = await grid();
    await press("G");
    const g1 = await grid();
    if (g0 !== "none" || g1 !== "large") fail(`G before it was rebound: ${g0} → ${g1}`);
    // Ctrl+Shift+B in the map is the World Editor's Enforce Camera Bounds (verification round 3, 2026-11-13); Pack
    // Release keeps it outside the terrain view.
    const bounds = () => page.evaluate(`w3.settings.get("terrain.enforceCameraBounds") !== false`);
    const b0 = await bounds();
    await press("Ctrl+Shift+B");
    const b1 = await bounds();
    await press("Ctrl+Shift+B");
    const b2 = await bounds();
    if (!b0 || b1 || !b2) fail(`Ctrl+Shift+B in the terrain view didn't switch Enforce Camera Bounds off and on: ${b0} → ${b1} → ${b2}`);
    for (const layer of ["user", "project"]) await page.evaluate(`w3.settings.set("terrain.enforceCameraBounds", undefined, ${lit(layer)})`);

    // Ctrl+K Ctrl+S, from the map.
    await press("Ctrl+K");
    await k.hands.chord("Ctrl+S");
    await until("Keyboard Shortcuts by Ctrl+K Ctrl+S", () => page.evaluate(`w3.editors.activePath() === "w3:keybindings"`), 10000)
      .catch(async () => fail(`Ctrl+K Ctrl+S didn't open Keyboard Shortcuts (in front: ${lit(await page.evaluate(`w3.editors.activePath()`))})`));
    // H is the terrain view's Blight and its Mirror: both rows say so.
    await openShortcuts("@key:h");
    const h = await page.evaluate(`[...document.querySelectorAll(".kb-row[data-command]")].map((r) => [r.dataset.command, r.querySelector(".kb-conflict")?.textContent ?? ""])`);
    if (!h.some(([c, t]) => c === "w3.terrain.toggleBlight" && /2 commands/.test(t)) || !h.some(([c]) => c === "w3.terrain.selection.mirrorX")) fail(`H's conflict isn't shown: ${lit(h)}`);
    // The column headers stand over their columns: every row's cells have the header cells' x and width (once the
    // last column was each row's own "auto", the header's empty one made the others wider than the rows').
    const columns = await page.evaluate(`(() => {
      const cells = (r) => [...r.children].map((c) => { const b = c.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.width)]; });
      const head = document.querySelector(".kb-row.kb-head");
      return { head: head ? cells(head) : null, rows: [...document.querySelectorAll(".kb-row[data-command]")].map((r) => [r.dataset.command, cells(r)]) };
    })()`);
    const off = columns.head && columns.rows.find(([, c]) => c.length !== columns.head.length || c.some(([x, w], i) => Math.abs(x - columns.head[i][0]) > 1 || Math.abs(w - columns.head[i][1]) > 1));
    if (!columns.head || columns.head.length !== 5 || columns.head.slice(0, 4).some(([, w]) => w <= 0)) fail(`the Keyboard Shortcuts header's cells: ${lit(columns.head)}`);
    else if (off) fail(`the column headers [x, width] ${lit(columns.head)} don't line up with ${off[0]}'s cells ${lit(off[1])}`);
    // Scrolled down the whole list, the sticky column headers stand just below the sticky title and search,
    // not over them (both stuck at the top cut the title in half).
    await openShortcuts("");
    const stuck = await page.evaluate(`(async () => {
      const head = document.querySelector(".kb-row.kb-head"), top = document.querySelector(".kb .settings-top");
      if (!head || !top) return { missing: true };
      let scroller = head.parentElement;
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
      if (!scroller) return { noScroll: true };
      scroller.scrollTop = Math.min(600, scroller.scrollHeight - scroller.clientHeight);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const h = head.getBoundingClientRect(), t = top.getBoundingClientRect(), s = scroller.getBoundingClientRect();
      const title = top.querySelector("h1").getBoundingClientRect();
      const r = (b) => [Math.round(b.top), Math.round(b.bottom)];
      const scrolled = scroller.scrollTop;
      scroller.scrollTop = 0;
      return { scrolled, head: r(h), top: r(t), title: r(title), scroller: r(s) };
    })()`);
    if (stuck.missing || stuck.noScroll) fail(`can't scroll the Keyboard Shortcuts list: ${lit(stuck)}`);
    else if (stuck.scrolled < 100) fail(`the Keyboard Shortcuts list scrolled only ${stuck.scrolled}px`);
    else if (stuck.top[0] > stuck.scroller[0] + 1) fail(`the title and search didn't stay at the top when scrolled: ${lit(stuck)}`);
    else if (stuck.head[0] < stuck.top[1] - 1 || stuck.head[0] > stuck.top[1] + 2) fail(`scrolled, the column headers ${lit(stuck.head)} aren't just below the title and search ${lit(stuck.top)} (title ${lit(stuck.title)})`);

    // Grid Display: Change, J, Enter.
    await openShortcuts("@command:w3.terrain.cycleGrid");
    const row = `.kb-row[data-command="w3.terrain.cycleGrid"]`;
    if ((await page.evaluate(`document.querySelector(${lit(row)})?.dataset.key`)) !== "g") fail("Grid Display isn't listed with G");
    await clickRow(`${row} .kb-change`);
    await until("the key field", () => page.evaluate(`document.activeElement?.classList.contains("kb-record")`), 5000).catch(() => fail("Change didn't open a field to press the key into"));
    await k.hands.chord("J");
    const shown = await page.evaluate(`document.querySelector(".kb-record")?.value`);
    if (shown !== "J") fail(`the key field shows ${lit(shown)} after J`);
    await k.hands.chord("Enter");
    const wanted = [{ key: "g", command: "-w3.terrain.cycleGrid", when: "terrainFocus" }, { key: "j", command: "w3.terrain.cycleGrid", when: "terrainFocus" }];
    await until("keybindings.json", () => JSON.stringify(rules()) === JSON.stringify(wanted), 5000)
      .catch(() => fail(`keybindings.json after J: ${lit(rules())}`));
    // The list is drawn again after the file is read back: waited for, not read right after the write.
    await until("the row with J", () => page.evaluate(`document.querySelector(${lit(row)})?.dataset.key === "j"`), 5000).catch(() => fail("the row doesn't show J"));

    // In the map: J goes round the grids, G does nothing; the tooltip names J.
    await backToMap();
    await press("J");
    const g2 = await grid();
    await press("G");
    const g3 = await grid();
    if (g2 !== "medium" || g3 !== "medium") fail(`after rebinding, J: large → ${g2}, then G: → ${g3}`);
    const tip = await page.evaluate(`document.querySelector('select[data-key-command="w3.terrain.cycleGrid"]')?.title ?? ""`);
    if (!tip.endsWith("(J)")) fail(`the grid box's tooltip: ${lit(tip)}`);

    // Reset: G again, J nothing; keybindings.json says nothing of the command.
    await openShortcuts("@command:w3.terrain.cycleGrid");
    await clickRow(`${row} .kb-reset`);
    await until("the reset in keybindings.json", () => rules().length === 0, 5000).catch(() => fail(`keybindings.json after Reset: ${lit(rules())}`));
    await backToMap();
    await press("G");
    const g4 = await grid();
    await press("J");
    const g5 = await grid();
    if (g4 !== "small" || g5 !== "small") fail(`after Reset, G: medium → ${g4}, then J: → ${g5}`);

    // Edited by hand in another program: applies when the window comes back.
    await page.evaluate(`w3.backend.invoke("fs_write_text", { path: ${lit(file)}, text: ${lit(JSON.stringify([{ key: "g", command: "-w3.terrain.cycleGrid", when: "terrainFocus" }]))} })`);
    await page.evaluate(`window.dispatchEvent(new Event("focus"))`);
    await until("the hand edit read", () => page.evaluate(`w3Workbench.keybindings.userRules().length === 1`), 5000).catch(() => fail("keybindings.json edited outside wasn't read when the window came back"));
    await press("G");
    if ((await grid()) !== "small") fail("G still goes round after keybindings.json took it away");

    // Undo, Escape and the wheel are bindings too: Ctrl+U undoes in place of Ctrl+Z, Q cancels in place of Escape, Wheel
    // Up goes round the grids in place of zooming in (Wheel Down still zooms out).
    await writeFile(JSON.stringify([
      { key: "ctrl+z", command: "-workbench.undo" }, { key: "ctrl+u", command: "workbench.undo", when: "undoKeys" },
      { key: "escape", command: "-w3.terrain.cancel" }, { key: "q", command: "w3.terrain.cancel", when: "terrainFocus" },
      { key: "wheelup", command: "-w3.terrain.camera.zoomIn" }, { key: "wheelup", command: "w3.terrain.cycleGrid", when: "terrainFocus" },
    ]));
    await k.tool("place_objects", { objects: [{ id: "LTlt", x: 0, y: 0 }], ignoreRoom: true });
    await k.save();
    const trees = () => k.doodads().filter((d) => d.id === "LTlt").length;
    const selected = () => page.evaluate(`document.querySelectorAll(".terrain-sel-triple input").length > 0`);
    await k.look(0, 0, { id: "LTlt", x: 0, y: 0 });
    await press("Escape");
    if (!(await selected())) fail("Escape still cancels after keybindings.json took it away");
    await press("Q");
    if (await selected()) fail("Q (bound to Cancel) didn't clear the selection");
    await k.look(0, 0, { id: "LTlt", x: 0, y: 0 });
    await press("Delete");
    await k.save();
    const deleted = trees();
    await press("Ctrl+Z");
    await k.save();
    const afterZ = trees();
    await press("Ctrl+U");
    await k.save();
    const afterU = trees();
    if (deleted !== 0 || afterZ !== 0 || afterU !== 1) fail(`trees after Delete, Ctrl+Z (taken away), Ctrl+U (Undo): ${deleted}, ${afterZ}, ${afterU}`);
    const view = await k.hands.where(".model-stage canvas");
    const before = await state();
    await k.hands.wheel(view.x, view.y, -120);
    await settled(page);
    const up = await state();
    // A second notch the same way goes round once more: the wheel a check turned before isn't taken off this one
    // (webdriver.mjs gives each turn a wheel of its own; with one, Wheel Up after viewModes' Wheel Up reached nothing).
    await k.hands.wheel(view.x, view.y, -120);
    await settled(page);
    const up2 = await state();
    await k.hands.wheel(view.x, view.y, 120);
    await settled(page);
    const down = await state();
    if (up.grid === before.grid || up.camera.distance !== before.camera.distance) fail(`Wheel Up bound to Grid Display: grid ${before.grid} → ${up.grid}, distance ${before.camera.distance} → ${up.camera.distance}`);
    if (up2.grid === up.grid || up2.camera.distance !== up.camera.distance) fail(`a second Wheel Up: grid ${up.grid} → ${up2.grid}, distance ${up.camera.distance} → ${up2.camera.distance}`);
    if (!(down.camera.distance > up.camera.distance)) fail(`Wheel Down didn't zoom out: ${up.camera.distance} → ${down.camera.distance}`);

    // The Import Manager's Ctrl+A is the command w3.imports.selectAll (bound under importManager): rebound to Ctrl+J, Ctrl+A
    // no longer selects and Ctrl+J does. The list is made for this and taken away after.
    {
      const IMP = "map/war3map.imp.json";
      const had = await page.evaluate(`w3.workspace.files().some((f) => f.path.toLowerCase() === ${lit(IMP)})`);
      if (had) fail("the project already has an import list, so the Import Manager step is left out");
      else {
        try {
          await writeFile("[]\n");
          await page.evaluate(`w3.editors.closeAll()`);
          await page.evaluate(`w3.workspace.writeText(${lit(IMP)}, ${lit(JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [{ flags: 21, path: "war3mapImported\\KeysA.txt" }, { flags: 21, path: "war3mapImported\\KeysB.txt" }] }))}).then(() => w3.workspace.refresh())`);
          const open = async () => {
            await page.evaluate(`w3.editors.close(${lit(IMP)})`);
            await page.evaluate(`void w3.commands.execute("w3.imports.open")`);
            await until("the Import Manager's rows", () => page.evaluate(`document.querySelectorAll(".imp-editor:not([hidden]) tr.imp-row").length === 2`), 20000);
          };
          const active = () => page.evaluate(`document.querySelectorAll(".imp-editor:not([hidden]) tr.imp-row.active").length`);
          const impKey = async (chord) => { await page.evaluate(`document.querySelector(".imp-editor:not([hidden])")?.focus()`); await k.hands.chord(chord); await settled(page); };
          await open();
          if ((await active()) !== 0) fail("the Import Manager starts with rows selected (control)");
          await impKey("Ctrl+A");
          if ((await active()) !== 2) fail(`Ctrl+A in the Import Manager selected ${await active()} of 2 rows`);
          await writeFile(JSON.stringify([
            { key: "ctrl+a", command: "-w3.imports.selectAll" }, { key: "ctrl+j", command: "w3.imports.selectAll", when: "importManager && !inputFocus" },
          ]));
          await open();
          await impKey("Ctrl+A");
          if ((await active()) !== 0) fail("Ctrl+A still selects all after keybindings.json took it away from Select All");
          await impKey("Ctrl+J");
          if ((await active()) !== 2) fail(`Ctrl+J (bound to Select All) selected ${await active()} of 2 rows`);
        } catch (e) {
          fail(`the Import Manager keys: ${e.message}`);
        } finally {
          await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
          await page.evaluate(`w3.workspace.delete(${lit(IMP)}).then(() => w3.workspace.refresh())`).catch((e) => fail(`taking the made import list away: ${e.message}`));
        }
      }
    }

    // The shared click (cdp.mjs Hands.reach): a toast that only tells something over the target is closed and the click
    // lands; one that asks something makes the click fail, naming it. A button of the test's own, under the toasts.
    await k.clearToasts();
    await page.evaluate(`(() => { const b = document.createElement("button"); b.id = "smoke-under-toast"; b.textContent = "under"; b.onclick = () => { window.__smokeUnder = (window.__smokeUnder ?? 0) + 1; }; b.style.position = "fixed"; document.querySelector(".notifications").before(b); })()`);
    // The button goes under the middle of the toast's text.
    const underToast = (text) => page.evaluate(`(() => {
      const t = [...document.querySelectorAll(".toast")].find((e) => e.textContent.includes(${lit(text)}));
      const b = document.getElementById("smoke-under-toast");
      if (!t || !b) return false;
      const r = t.querySelector(".toast-body").getBoundingClientRect();
      Object.assign(b.style, { left: (r.left + r.width / 2 - b.offsetWidth / 2) + "px", top: (r.top + r.height / 2 - b.offsetHeight / 2) + "px" });
      return true;
    })()`);
    try {
      await page.evaluate(`void w3Workbench.notifications.show("info", "Smoke: a note over the button", ["Reveal"])`);
      if (!(await soon(() => underToast("Smoke: a note"), 5000))) fail("the note to click under didn't show");
      await k.hands.click("#smoke-under-toast").catch((e) => fail(`a click under a note: ${e.message}`));
      if ((await page.evaluate(`window.__smokeUnder ?? 0`)) !== 1) fail("the click under a note didn't reach the button");
      if (await page.evaluate(`[...document.querySelectorAll(".toast")].some((e) => e.textContent.includes("Smoke: a note"))`)) fail("the note over the button wasn't closed");
      // Straight to the toasts, so a check that stubs w3.window.showWarning and fails to put it back can't hide the question.
      await page.evaluate(`void w3Workbench.notifications.show("warning", "Smoke: a question over the button", ["Smoke yes", "Smoke no"])`);
      if (!(await soon(() => underToast("Smoke: a question"), 5000))) fail("the question to click under didn't show");
      const refused = await k.hands.click("#smoke-under-toast").then(() => null, (e) => e.message);
      if (!refused || !/covered/.test(refused) || !refused.includes("Smoke: a question")) fail(`a click under a question: ${refused ?? "it went through"}`);
      if ((await page.evaluate(`window.__smokeUnder ?? 0`)) !== 1) fail("the click under a question reached the button");
    } finally {
      await page.evaluate(`(() => { document.getElementById("smoke-under-toast")?.remove(); [...document.querySelectorAll(".toast")].forEach((t) => t.querySelector(".toast-actions button")?.click()); })()`);
    }
  } finally {
    // The file as it was: absent when it was absent.
    await (original === null ? Promise.resolve().then(() => rmSync(file, { force: true })).then(() => page.evaluate(`w3Workbench.keybindings.load()`)) : writeFile(original)).catch((e) => fail(`putting keybindings.json back: ${e.message}`));
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The command palette (Ctrl+Shift+P) and quick picks by mouse, as VS Code's: the entry under the pointer is
 *  highlighted, the wheel scrolls the list, a click picks the entry. The user found it unusable with the mouse
 *  (2026-11-10, Linux). The mouse goes in as WebDriver's pointer on Linux, so WebKitGTK's own events come out. */
async function paletteMouse(page, found) {
  try {
  const fail = (what) => found.push(`palette mouse: ${what}`);
  const hands = new Hands(page);
  const shown = `!document.querySelector(".quick-input").hidden`;
  const items = `[...document.querySelectorAll(".quick-input-item")]`;
  const activeIndex = `${items}.findIndex((e) => e.classList.contains("active"))`;
  // Over a terrain view, as the user had it: its canvas takes the mouse and the keys.
  await heightKit(page, "Palette");
  await hands.click(".model-stage canvas");
  await hands.chord("Ctrl+Shift+P");
  await until("the command palette", () => page.evaluate(shown), 5000).catch(() => fail("Ctrl+Shift+P didn't show the palette"));
  try {
    if (!(await page.evaluate(shown))) return;
    const count = await page.evaluate(`${items}.length`);
    if (count < 20) return fail(`only ${count} commands in the palette`);
    // The pointer over the fourth entry: it is the highlighted one (Enter takes it).
    const at = await page.evaluate(`(() => { const r = ${items}[3].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await hands.mouse("mouseMoved", at.x, at.y);
    await until("the entry under the pointer highlighted", async () => (await page.evaluate(activeIndex)) === 3, 3000)
      .catch(async () => fail(`with the pointer over the fourth entry, entry ${await page.evaluate(activeIndex)} is highlighted`));
    // The wheel over the list scrolls it.
    const list = await page.evaluate(`(() => { const l = document.querySelector(".quick-input-list"), r = l.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, room: l.scrollHeight - l.clientHeight }; })()`);
    if (list.room <= 0) fail("the palette's list doesn't scroll (everything fits)");
    else {
      await hands.wheel(list.x, list.y, 300);
      await until("the list scrolled", async () => (await page.evaluate(`document.querySelector(".quick-input-list").scrollTop`)) > 0, 3000)
        .catch(() => fail("the mouse wheel over the palette's list didn't scroll it"));
      if (!(await page.evaluate(shown))) fail("the wheel closed the palette");
    }
    // Escape still closes it, with the pointer over it.
    await hands.chord("Escape");
    await until("the palette closed", async () => !(await page.evaluate(shown)), 3000).catch(() => fail("Escape didn't close the palette"));
  } finally {
    if (await page.evaluate(shown)) await hands.chord("Escape");
  }

  // A click picks the entry clicked (here a quick pick of its own, whose answer can be read).
  await page.evaluate(`(() => { window.__smokePick = "waiting"; w3.window.quickPick(Array.from({ length: 40 }, (_, i) => ({ label: "Smoke entry " + i, value: i })), { placeholder: "smoke" }).then((p) => { window.__smokePick = p ? p.value : null; }); })()`);
  await until("the quick pick", () => page.evaluate(shown), 5000);
  await hands.click(".quick-input-item", "Smoke entry 5");
  await until("the clicked entry picked", async () => (await page.evaluate(`window.__smokePick`)) !== "waiting", 3000).catch(() => {});
  const picked = await page.evaluate(`window.__smokePick`);
  if (picked !== 5) fail(`clicking "Smoke entry 5" gave ${lit(picked)}`);
  if (await page.evaluate(shown)) { fail("the quick pick stayed open after the click"); await hands.chord("Escape"); }

  // Opened by the mouse alone, from the title bar's search box: the keys are in the palette's input then, to type
  // and to go up and down (WebKitGTK focuses a clicked button after its handlers ran).
  await hands.click(".titlebar-search");
  await until("the palette from the title bar", () => page.evaluate(shown), 5000).catch(() => fail("the title bar's search box didn't show the palette"));
  // Time for a late focus change that must not come (WebKitGTK focuses a clicked button after its handlers ran): the
  // keys have to stay in the palette's input, not merely get there.
  await sleep(300);
  if (!(await page.evaluate(`document.activeElement === document.querySelector(".quick-input-box")`))) {
    fail(`opened from the title bar, the keys are in ${await page.evaluate(`document.activeElement?.className || document.activeElement?.tagName`)}, not the palette's input`);
  }
  await hands.chord("ArrowDown");
  if ((await page.evaluate(activeIndex)) !== 1) fail(`ArrowDown in the palette opened from the title bar highlighted entry ${await page.evaluate(activeIndex)}`);
  await hands.chord("Escape");
  await until("the palette closed", async () => !(await page.evaluate(shown)), 3000).catch(() => fail("Escape didn't close the palette opened from the title bar"));
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** Tabs that change while an editor is opened or closed (the user, a restore, a tool): the editor
 *  service keeps one tab per file, closes the right one, and an editor whose tab went while it
 *  loaded is disposed. Through the real EditorService, its waits held open from outside. */
async function editorTabRaces(page, found, root) {
  try {
  const fail = (what) => found.push(`editor tabs: ${what}`);
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
  await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
  const r = await page.evaluate(`(async () => {
    const ed = w3Workbench.editors, wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const files = w3.workspace.files().map((f) => f.path).filter((p) => p.startsWith("map/"));
    // A file two editors can show.
    const path = files.find((p) => ed.candidates(p).length >= 2);
    if (!path) return { error: "no file with two editors" };
    const [one, other] = ed.candidates(path).map((c) => c.id);
    const tabsOf = (p) => ed.tabs.filter((t) => t.path === p);
    const out = {};
    const memory = ed.memory, activate = ed.activate, confirm = ed.confirm;
    try {
      // 1. Opened with one editor while the restore brings the file back in the other, with
      //    unsaved changes, and closing that is cancelled: no second tab.
      await w3.editors.closeAll();
      ed.memory = { load: () => ({ tabs: [{ path, editor: other }], active: path }), store: (s) => memory?.store(s) };
      ed.activate = async (e) => { await wait(400); return activate.call(ed, e); };
      ed.confirm = async () => undefined;
      const opening = ed.open(path, one);
      await wait(100);
      await ed.restore();
      tabsOf(path)[0].dirty = true;
      await opening.catch(() => {});
      out.cancelled = tabsOf(path).map((t) => t.providerId);
      ed.activate = activate;
      ed.confirm = confirm;
      for (const t of tabsOf(path)) t.dirty = false;
      await w3.editors.closeAll();

      // 2. A close asking about unsaved changes, while the tab is closed by something else: the
      //    other tabs stay.
      const second = files.find((p) => p !== path && ed.candidates(p).length);
      await ed.open(path, one);
      await ed.open(second);
      const tab = tabsOf(path)[0];
      tab.dirty = true;
      let answer;
      ed.confirm = () => new Promise((r) => { answer = r; });
      const asking = ed.close(tab);
      await wait(50);
      await ed.close(tab, true);
      answer("Don't Save");
      await asking;
      ed.confirm = confirm;
      out.afterDoubleClose = ed.tabs.map((t) => t.path);
      out.second = second;
      await w3.editors.closeAll();

      // 3. An editor whose tab is closed while it loads is disposed when it arrives.
      const provider = ed.providers.get(one);
      let disposed = 0;
      ed.providers.set(one, { ...provider, resolve: async (el, doc) => {
        await wait(400);
        const inst = await provider.resolve(el, doc);
        const d = inst.dispose;
        inst.dispose = () => { disposed++; d?.call(inst); };
        return inst;
      } });
      try {
        const loading = ed.open(path, one);
        await wait(100);
        await ed.close(tabsOf(path)[0], true);
        await loading;
      } finally { ed.providers.set(one, provider); }
      out.disposed = disposed;
    } finally { ed.memory = memory; ed.activate = activate; ed.confirm = confirm; }
    await w3.editors.closeAll();
    return { path, one, other, ...out };
  })()`);
  if (r.error) return fail(r.error);
  if (r.cancelled.length !== 1) fail(`${r.path} opened in ${r.one} while it came back in ${r.other} (closing it cancelled): ${r.cancelled.length} tabs (${r.cancelled.join(", ")})`);
  if (!r.afterDoubleClose.includes(r.second)) fail(`closing ${r.path} twice at once closed ${r.second} too (left: ${r.afterDoubleClose.join(", ") || "nothing"})`);
  if (r.disposed !== 1) fail(`an editor whose tab closed while it loaded was disposed ${r.disposed} times`);
  } finally {
    await restoreWindow(page);
  }
}

/** The Replace dialogs (doodads with Swap Both, units with Selected Only, tiles), each one undo step; regions: bounds as
 *  numbers, several selected with Shift+click edited at once; Map Properties: a text with a } anywhere (a } line, a " }"
 *  line, a } at a line's end) is marked as typed and refused by the save, the loading texts greyed on the default screen. */
async function shouldHaves(page, found) {
  try {
  const fail = (what) => found.push(`should-haves: ${what}`);
  const k = await heightKit(page, "ShouldHaves");
  const TXT = "map/war3map.w3e.txt";
  await k.tool("place_objects", { objects: [{ id: "LTlt", x: -512, y: 512 }, { id: "LTlt", x: -256, y: 512 }, { id: "ATtr", x: 0, y: 512 }], ignoreRoom: true });
  await k.tool("place_objects", { objects: [{ id: "hfoo", x: 0, y: -512, player: 1 }, { id: "hfoo", x: 384, y: -512, player: 1 }, { id: "hkni", x: 768, y: -512, player: 1 }], ignoreRoom: true });
  await k.save();
  const count = (list) => list.reduce((m, o) => ({ ...m, [o.id]: (m[o.id] ?? 0) + 1 }), {});
  /** Opens a Replace dialog by its command, picks old and new (and the boxes), presses Replace. */
  const replace = async (command, from, to, boxes = []) => {
    await page.evaluate(`void (window.__replace = w3.commands.execute(${lit(command)}))`);
    await until(`the ${command} dialog`, () => page.evaluate(`!!document.querySelector(".replace-dialog")`), 20000);
    const missing = await page.evaluate(`(() => {
      const d = document.querySelector(".replace-dialog"), set = (sel, v) => { const s = d.querySelector(sel); if (![...s.options].some((o) => o.value === v)) return sel + " has no " + v; s.value = v; return null; };
      const why = set(".replace-from", ${lit(from)}) ?? set(".replace-to", ${lit(to)});
      if (why) return why;
      for (const b of ${lit(boxes)}) d.querySelector(b).checked = true;
      d.querySelector(".newmap-buttons button.primary").click();
      return null;
    })()`);
    if (missing) { fail(`${command}: ${missing}`); await page.evaluate(`document.querySelector(".replace-overlay")?.remove()`); return; }
    // The command done: it replaced what the dialog asked for.
    const err = await page.evaluate(`window.__replace.then(() => null, (e) => String(e))`);
    if (err) fail(`${command}: ${err}`);
    await k.save();
  };
  /** One undo, then saved (k.save waits for the app at rest first). */
  const undo = async () => { await page.evaluate(`w3.commands.execute("workbench.undo")`); await k.save(); };

  // Doodads, Swap Both: the trees trade types; one undo puts all of it back.
  const trees = JSON.stringify(count(k.doodads()));
  await replace("w3.terrain.replaceDoodads", "LTlt", "ATtr", [".replace-swap"]);
  const swapped = count(k.doodads());
  if (swapped.LTlt !== 1 || swapped.ATtr !== 2) fail(`Replace Doodads with Swap Both gave ${lit(swapped)}, not 1 LTlt and 2 ATtr`);
  await undo();
  if (JSON.stringify(count(k.doodads())) !== trees) fail(`one undo of Replace Doodads left ${lit(count(k.doodads()))}, not ${trees}`);

  // Units, Selected Units Only: only the selected footman becomes a knight.
  await k.tab("Select");
  await k.look(0, -512, { id: "hfoo", x: 0, y: -512 });
  await replace("w3.terrain.replaceUnits", "hfoo", "hkni", [".replace-selected"]);
  const units = count(k.units().filter((u) => u.id !== "sloc"));
  if (units.hfoo !== 1 || units.hkni !== 2) fail(`Replace Units, Selected Units Only, gave ${lit(units)}, not 1 hfoo and 2 hkni`);

  // Tiles: the ground changes, one undo takes it back.
  const ground = hash(join(k.root, "map", "war3map.w3e.txt"));
  const tiles = await page.evaluate(`(async () => { void w3.commands.execute("w3.terrain.replaceTiles");
    // The dialog is up once it has its From options (up to 10 s on a busy machine).
    for (let i = 0; i < 100 && !document.querySelector(".replace-dialog .replace-from option"); i++) await new Promise((r) => setTimeout(r, 100));
    const d = document.querySelector(".replace-dialog"); const v = d ? [...d.querySelectorAll(".replace-from option")].map((o) => [o.value, o.textContent.includes(" · ")]) : []; document.querySelector(".replace-overlay")?.remove(); return v; })()`);
  // From a tile the ground has (its count shows), to another.
  const used = tiles.find(([, n]) => n)?.[0], other = tiles.find(([id]) => id !== used)?.[0];
  if (!used || !other) fail(`Replace Tiles offers ${lit(tiles)}`);
  else {
    await replace("w3.terrain.replaceTiles", used, other);
    if (hash(join(k.root, "map", "war3map.w3e.txt")) === ground) fail(`Replace Tiles ${used} → ${other} changed nothing on disk`);
    await undo();
    if (hash(join(k.root, "map", "war3map.w3e.txt")) !== ground) fail("one undo of Replace Tiles didn't put the ground back");
  }
  if (await page.evaluate(`w3.editors.isDirty(${lit(TXT)})`)) fail("the terrain is unsaved after saving");

  // Regions: Left typed as a number (off the grid: it lands on the nearest 32 line, as the World Editor puts it); then two
  // selected with Shift+click take one sound in one undo step.
  await k.tool("add_region", { name: "First", left: -1024, bottom: -1024, right: -512, top: -512 });
  await k.tool("add_region", { name: "Second", left: 512, bottom: 512, right: 1024, top: 1024 });
  await settled(page);
  await k.tab("Regions");
  const regions = () => k.read("war3map.w3r.json").regions;
  const first = regions().find((r) => r.name === "First");
  await page.evaluate(`(() => { const s = document.querySelector('select[title="Go to a region"]'); s.value = ${lit(String(first.index))}; s.dispatchEvent(new Event("change")); })()`);
  await soon(() => page.evaluate(`!!document.querySelector(".terrain-region-left")`), 10000);
  const typed = await page.evaluate(`(() => { const i = document.querySelector(".terrain-region-left"); if (!i) return false; i.value = "-1100"; i.dispatchEvent(new Event("change")); return true; })()`);
  if (!typed) fail("a selected region shows no Left box");
  const refused = await page.evaluate(`(() => { const i = document.querySelector(".terrain-region-right"); if (!i) return null; i.value = "-2000"; i.dispatchEvent(new Event("change")); return i.classList.contains("invalid"); })()`);
  if (refused !== true) fail(`a Right left of Left wasn't refused (${refused})`);
  await k.save();
  const moved = regions().find((r) => r.name === "First");
  if (moved?.left !== -1088 || moved?.right !== -512) fail(`after typing Left the region is ${lit(moved && [moved.left, moved.right])}, not [-1088, -512]`);
  await k.look(768, 768);
  const c = await k.hands.where(".model-stage canvas");
  await k.hands.mouse("mouseMoved", c.x, c.y, 0, 8);
  await k.hands.click(".model-stage canvas", null, 8);
  await soon(() => page.evaluate(`document.querySelector(".terrain-region-count")?.textContent === "2 regions"`), 5000);
  const both = await page.evaluate(`document.querySelector(".terrain-region-count")?.textContent ?? null`);
  if (both !== "2 regions") fail(`Shift+click on a second region shows "${both}", not "2 regions"`);
  else {
    await page.evaluate(`(() => { const i = document.querySelector(".terrain-region-sound"); i.value = "gg_snd_Smoke"; i.dispatchEvent(new Event("change")); })()`);
    await k.save();
    const sounds = regions().map((r) => r.sound);
    if (sounds.join() !== "gg_snd_Smoke,gg_snd_Smoke") fail(`the sound for both regions gave ${lit(sounds)}`);
    await undo();
    if (regions().some((r) => r.sound)) fail(`one undo left the sounds ${lit(regions().map((r) => r.sound))}`);
  }

  // Map Properties: a description kept in war3map.wts, typed with a line that is just "}".
  await page.evaluate(`w3.editors.closeAll()`);
  const wtsPath = join(k.root, "map", "war3map.wts");
  const info = k.read("war3map.w3i.json");
  info.description = "TRIGSTR_900";
  // A loading title of two lines: shown in a box that keeps its line break.
  info.loadingScreen.title = "TRIGSTR_901";
  await page.evaluate(`(async () => {
    await w3.workspace.writeText("map/war3map.w3i.json", ${lit(JSON.stringify(info, null, 2))});
    await w3.workspace.writeText("map/war3map.wts", (await w3.workspace.readText("map/war3map.wts")) + "STRING 900\\r\\n{\\r\\nOld words\\r\\n}\\r\\n\\r\\nSTRING 901\\r\\n{\\r\\nTwo\\r\\nlines\\r\\n}\\r\\n");
  })()`);
  const typeDescription = (text) => page.evaluate(`(async () => {
    await w3.commands.execute("w3.mapInfo.open", "description");
    await new Promise((r) => setTimeout(r, 500));
    const t = [...document.querySelectorAll(".map-info textarea")].find((x) => x.value.startsWith("Old words") || x.value.startsWith("Line one"));
    if (!t) return false;
    t.value = ${lit(text)};
    t.dispatchEvent(new Event("input"));
    return true;
  })()`);
  const W3I = "map/war3map.w3i.json";
  // The game ends the text at any "}" (map 24: " }" at the end of the name went), and nothing keeps one: the field
  // says so as it is typed, the save refuses it with the reason and writes nothing, the editor stays unsaved.
  await page.evaluate(`(() => { w3.window.confirm = async () => { throw new Error("asked"); }; })()`);
  for (const typed of ["Line one\n}\nLine three", "Line one\n }\nLine three", "Line one }\nLine three"]) {
    if (!(await typeDescription(typed))) { fail("the description isn't a text of war3map.wts in Map Properties"); break; }
    const marked = await page.evaluate(`(() => { const c = [...document.querySelectorAll(".map-info .map-info-cut")].find((x) => !x.hidden); return c ? c.textContent : null; })()`);
    if (!/first "\}"/.test(marked ?? "")) fail(`typing ${lit(typed)} into the description shows ${lit(marked)}, not why it can't be saved`);
    const before = readFileSync(wtsPath, "utf8");
    const refusedSave = await page.evaluate(`w3.editors.saveAll().then(() => null, (e) => String(e))`);
    if (!/a "\}"/.test(refusedSave ?? "")) fail(`saving ${lit(typed)} gave ${lit(refusedSave)}`);
    if (readFileSync(wtsPath, "utf8") !== before) fail(`war3map.wts changed though ${lit(typed)} was refused`);
    if (!(await page.evaluate(`w3.editors.isDirty(${lit(W3I)})`))) fail("Map Properties isn't unsaved after a refused save");
  }
  // Without the "}" it saves, whole.
  await typeDescription("Line one\n{\nLine three");
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  const saved = readFileSync(wtsPath, "utf8");
  if (!saved.includes("Line one\r\n{\r\nLine three\r\n}")) fail(`war3map.wts holds ${lit(saved.slice(saved.indexOf("STRING 900"), saved.indexOf("STRING 900") + 60))}`);
  if (await page.evaluate(`w3.editors.isDirty(${lit(W3I)})`)) fail("Map Properties is unsaved after its save");
  // Loading Screen: on the default screen (no campaign screen, no model) the World Editor greys the three texts, and
  // the game shows none of them: greyed here too, with why; a model typed brings them back at once.
  if (k.read("war3map.w3i.json").loadingScreen.number < 0) {
    const loading = () => page.evaluate(`(() => ({ off: [...document.querySelectorAll(".map-info .map-info-loading-text")].map((x) => x.disabled),
      note: !document.querySelector(".map-info .map-info-loading-unused")?.hidden }))()`);
    await page.evaluate(`w3.commands.execute("w3.mapInfo.open", "loading")`);
    await sleep(400);
    const title = await page.evaluate(`(() => { const t = document.querySelector(".map-info .map-info-loading-text"); return t ? [t.tagName, t.value] : null; })()`);
    if (JSON.stringify(title) !== JSON.stringify(["TEXTAREA", "Two\nlines"])) fail(`a loading title of two lines is shown as ${lit(title)}, not in a box that keeps its line break`);
    const off = await loading();
    if (off.off.join() !== "true,true,true" || !off.note) fail(`the loading texts on the default screen are ${lit(off)}, not greyed with a note`);
    const typedModel = await page.evaluate(`(() => { const m = [...document.querySelectorAll(".map-info label.form-row")].find((r) => r.querySelector(".form-label")?.textContent === "Custom model")?.querySelector("input");
      if (!m) return false; m.value = "war3mapImported\\\\Screen.mdx"; m.dispatchEvent(new Event("input")); return true; })()`);
    if (!typedModel) fail("Map Properties > Loading Screen has no Custom model box");
    else {
      const on = await loading();
      if (on.off.join() !== "false,false,false" || on.note) fail(`with a model typed the loading texts are ${lit(on)}`);
      await page.evaluate(`w3.commands.execute("workbench.undo")`);
    }
  } else fail(`the map's loading screen number is ${k.read("war3map.w3i.json").loadingScreen.number}, not the default (-1): the greyed-texts check didn't run`);
  await page.evaluate(`w3.editors.closeAll()`);

  // edit_text_file (MCP) on war3map.wts: a "}" inside a text, a " }" line too, is refused with the reason; a "{" is fine.
  for (const cut of ["Line three\r\n}\r\nLine five", "Line three\r\n }\r\nLine five"]) {
    const mcpCut = await k.tool("edit_text_file", { path: "map/war3map.wts", find: "Line three", replace: cut }).then(() => null, (e) => e.message);
    if (!/outside every string/.test(mcpCut ?? "") || readFileSync(wtsPath, "utf8") !== saved) fail(`edit_text_file with ${lit(cut)} gave ${lit(mcpCut)}`);
  }
  await k.tool("edit_text_file", { path: "map/war3map.wts", find: "Line three", replace: "Line three\r\n{\r\nLine five" })
    .catch((e) => fail(`edit_text_file with a "{" line was refused: ${e.message}`));

  // war3map.wts by hand: text typed after a string's end (where a "}" line puts the rest of a text) is asked about.
  await page.evaluate(`w3.editors.open("map/war3map.wts", "w3.textEditor")`);
  await until("the text editor", () => page.evaluate(`!!document.querySelector(".cm-content")`), 20000);
  await k.hands.click(".cm-content");
  await k.hands.key("End", "End", 35, 2);
  await k.hands.type("stray words");
  const WTS = "map/war3map.wts", plain = readFileSync(wtsPath, "utf8");
  await page.evaluate(`(() => { w3.window.confirm = async () => false; })()`);
  const strayNo = await page.evaluate(`w3.editors.saveAll().then(() => null, (e) => String(e))`);
  if (!/Text outside every string/.test(strayNo ?? "") || readFileSync(wtsPath, "utf8") !== plain) fail(`a hand-typed line outside every string, answered no, gave ${lit(strayNo)}${readFileSync(wtsPath, "utf8") !== plain ? " and changed the file" : ""}`);
  if (!(await page.evaluate(`w3.editors.isDirty(${lit(WTS)})`))) fail("the string table isn't unsaved after a refused save");
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await page.evaluate(`w3.editors.saveAll()`);
  if (!readFileSync(wtsPath, "utf8").includes("stray words")) fail("Save Anyway didn't save the string table");
  await page.evaluate(`w3.editors.closeAll()`);

  // Map Properties ▸ Players: ally priorities (player 1 gives player 2 high) and the HUD skin.
  const two = k.read("war3map.w3i.json");
  two.players.push({ ...two.players[0], id: 1, name: "Second", start: [512, 512] });
  await page.evaluate(`w3.workspace.writeText("map/war3map.w3i.json", ${lit(JSON.stringify(two, null, 2))})`);
  const picked = await page.evaluate(`(async () => {
    await w3.commands.execute("w3.mapInfo.open", "players");
    await new Promise((r) => setTimeout(r, 500));
    const choose = (s, v) => { if (!s) return false; s.value = v; s.dispatchEvent(new Event("change")); return true; };
    const ally = document.querySelector(".map-priorities-ally tbody tr:first-child td:nth-child(3) select");
    const skin = [...document.querySelectorAll(".map-info select")].find((s) => [...s.options].some((o) => o.textContent === "Selected Race"));
    return { ally: choose(ally, "high"), skin: choose(skin, "2"), hasSkin: ${lit(two.players[0].hudSkin !== undefined)} };
  })()`);
  if (!picked.ally) fail("Map Properties shows no ally priority for player 2 in player 1's row");
  if (picked.hasSkin && !picked.skin) fail("Map Properties shows no HUD Skin for a map that has them");
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  const after = k.read("war3map.w3i.json").players;
  if (after[0].allyHigh !== 2 || after[0].allyLow !== 0) fail(`player 1's ally priorities are low ${after[0].allyLow}, high ${after[0].allyHigh}, not high for player 2`);
  if (picked.hasSkin && after[0].hudSkin !== 2) fail(`player 1's HUD skin is ${after[0].hudSkin}, not 2 (Orc)`);
  await page.evaluate(`w3.editors.closeAll()`);
  await k.reset();
  } finally {
    await restoreWindow(page);
  }
}

/** An editor doesn't save over what was saved after it read the file. Round 4 lost a trigger that way: an AI tool created
 *  it right after the project opened, while the Trigger Editor of the last session was coming back, and the editor's next
 *  save deleted it. 1. A tool's save while the editor loads: it opens again once it's there. 2. The triggers' texts
 *  (map/triggers/) saved by a tool while it's open: it opens again. 3. Its files changed on disk without the app
 *  hearing of it: saving asks, Cancel writes nothing. 4. A tab that couldn't open (its file wasn't there yet, a tab of
 *  the last session) opens once the file is written (the AI Editor's New), and Add To Map works. */
async function staleEditors(page, found) {
  try {
  const fail = (what) => found.push(`stale editors: ${what}`);
  const k = await heightKit(page, "StaleEditors");
  const WTG = "map/triggers";
  // The trigger folders on disk, as the app reads them: the tree as JSON, the texts as one.
  const wtgText = () => JSON.stringify(k.triggers().file);
  const wct = () => { const c = k.triggers().custom; return [c.header ?? "", ...c.texts.map((t) => t ?? "")].join("\n"); };
  /** The file of the item named `name` on disk (a project path), from the backend's read. */
  const fileOf = (name) => { const t = k.triggers(); return t.files[t.file.items.findIndex((i) => i.name === name)]; };
  const rows = () => page.evaluate(`(() => {
    document.querySelectorAll(".trig-row .trig-caret").forEach((c) => { if (c.textContent === "▸") c.click(); });
    return [...document.querySelectorAll(".trig-row")].map((r) => r.textContent.trim());
  })()`);
  /** Renames a trigger in the Trigger Editor (an edit, not saved). */
  const rename = (from, to) => page.evaluate(`(async () => {
    document.querySelectorAll(".trig-row .trig-caret").forEach((c) => { if (c.textContent === "▸") c.click(); });
    const row = [...document.querySelectorAll(".trig-row")].find((r) => r.textContent.trim() === ${lit(from)});
    if (!row) return "no trigger ${from} in the tree";
    row.click();
    await new Promise((r) => setTimeout(r, 300));
    const input = document.querySelector(".trig-name");
    input.value = ${lit(to)};
    input.dispatchEvent(new Event("change"));
    await new Promise((r) => setTimeout(r, 300));
    return w3.editors.isDirty(${lit(WTG)}) ? null : "renaming ${from} left nothing unsaved";
  })()`);
  await page.evaluate(`(() => {
    const ed = w3Workbench.editors;
    window.__stale = { memory: ed.memory, resolveTab: ed.resolveTab, confirm: ed.confirm, warn: w3.window.showWarning, save: w3.window.pickSaveFile };
    w3.window.showWarning = async () => "Only GUI triggers";
  })()`);
  try {
    await page.evaluate(`w3.editors.closeAll()`);
    // ---- 1. The Trigger Editor comes back with the project and arrives late; a tool creates a trigger after it read ----
    await page.evaluate(`(() => {
      const ed = w3Workbench.editors, kept = window.__stale;
      window.__read = false;
      window.__gate = new Promise((r) => { window.__open = r; });
      ed.memory = { load: () => ({ tabs: [{ path: ${lit(WTG)}, editor: "w3.triggerEditor" }], active: ${lit(WTG)} }), store: () => {} };
      ed.resolveTab = function (tab, p) {
        return kept.resolveTab.call(ed, tab, { ...p, resolve: async (el, doc) => {
          const made = await p.resolve(el, doc);
          // The first time only: it has read the files and isn't there yet.
          if (!window.__read) { window.__read = true; await window.__gate; }
          return made;
        } });
      };
      void ed.restore();
    })()`);
    await until("the Trigger Editor read the files", () => page.evaluate(`window.__read`), 30000);
    await k.tool("create_script_trigger", { name: "Late Probe", script: "// late probe one\n" });
    await page.evaluate(`window.__open()`);
    // The editor there, opened again over the tool's save (the check below says if the trigger never shows).
    await soon(async () => (await rows()).includes("Late Probe"), 20000);
    await settled(page);
    if (!(await rows()).includes("Late Probe")) fail(`a trigger a tool created while the Trigger Editor loaded isn't in its tree: ${(await rows()).join(" | ")}`);
    const firstName = (await rows()).find((r) => r === "Melee Initialization") ?? null;
    if (!firstName) fail(`the new map has no Melee Initialization: ${(await rows()).join(" | ")}`);
    else {
      const r = await rename(firstName, "Melee Start");
      if (r) fail(r);
      await k.save();
      if (!/"Late Probe"/.test(wtgText()) || !/late probe one/.test(wct())) fail("the Trigger Editor's save deleted the trigger a tool created while it loaded");
    }

    // ---- 2. The texts saved by a tool while the editor is open and saved: it doesn't put back the old ones -------------
    // After each tool's save the open editor opens again (the reload is part of settled()).
    await k.tool("create_script_trigger", { name: "Text Probe", script: "// text probe one\n" });
    await settled(page);
    await soon(async () => (await rows()).includes("Text Probe"), 20000);
    await k.tool("set_trigger_script", { name: "Text Probe", script: "// text probe two\n" });
    await settled(page);
    await soon(async () => (await rows()).includes("Melee Start"), 20000);
    const r2 = await rename("Melee Start", "Melee Begin");
    if (r2) fail(r2);
    await k.save();
    if (!/text probe two/.test(wct())) fail("the Trigger Editor's save put back the script a tool had changed while it was open");

    // ---- 3. Its files changed on disk, unheard of (no focus change): the save keeps the change of an item the editor
    // didn't change and asks nothing; an item both changed is asked about, Cancel writes nothing, Overwrite saves -------
    const r3 = await rename("Melee Begin", "Melee Opening");
    if (r3) fail(r3);
    const probeFile = join(k.root, ...(fileOf("Text Probe") ?? "map/triggers/none").split("/"));
    const probeBefore = existsSync(probeFile) ? readFileSync(probeFile, "utf8") : "";
    if (!probeBefore.includes('"name":"Text Probe"')) fail(`no Text Probe file to change on disk: ${probeFile}`);
    writeFileSync(probeFile, probeBefore.replace('"name":"Text Probe"', '"name":"Changed On Disk"'));
    await page.evaluate(`(() => { window.__asked = []; window.__answer = false; w3.window.confirm = async (m) => { window.__asked.push(m); return window.__answer; }; w3Workbench.editors.confirm = async (m) => { window.__asked.push(m); return "Cancel"; }; })()`);
    await page.evaluate(`w3.editors.saveAll()`);
    let asked = await page.evaluate(`window.__asked.splice(0)`);
    if (asked.length) fail(`saving with another item changed on disk asked ${lit(asked)}`);
    if (!/"Changed On Disk"/.test(wtgText()) || /"Text Probe"/.test(wtgText()) || !/"Melee Opening"/.test(wtgText())) fail("the save wrote over the change on disk of an item the editor hadn't changed, or didn't save its own");
    if (await page.evaluate(`w3.editors.isDirty(${lit(WTG)})`)) fail("the save that took the change on disk in left the Trigger Editor unsaved");
    // Both changed the same trigger: asked; Cancel writes nothing and leaves the editor unsaved.
    const r4 = await rename("Melee Opening", "Melee Again");
    if (r4) fail(r4);
    const meleeFile = join(k.root, ...(fileOf("Melee Opening") ?? "map/triggers/none").split("/"));
    const meleeOnDisk = readFileSync(meleeFile, "utf8").replace('"name": "Melee Opening"', '"name": "Melee Elsewhere"');
    writeFileSync(meleeFile, meleeOnDisk);
    await page.evaluate(`w3.editors.saveAll()`);
    asked = await page.evaluate(`window.__asked.splice(0)`);
    if (asked.length !== 1 || !/changed on disk too/.test(asked[0])) fail(`saving over a trigger changed on disk too asked ${lit(asked)}`);
    if (readFileSync(meleeFile, "utf8") !== meleeOnDisk) fail("Cancel on the question still wrote over the trigger changed on disk");
    if (!(await page.evaluate(`w3.editors.isDirty(${lit(WTG)})`))) fail("after Cancel the Trigger Editor isn't unsaved any more");
    await page.evaluate(`window.__answer = true`);
    await page.evaluate(`w3.editors.saveAll()`);
    asked = await page.evaluate(`window.__asked.splice(0)`);
    if (asked.length !== 1 || !/"Melee Again"/.test(wtgText()) || /"Melee Elsewhere"/.test(wtgText())) fail(`Overwrite didn't save (asked ${asked.length} times)`);
    // Control: a save with nothing changed on disk doesn't ask.
    const r5 = await rename("Melee Again", "Melee Once More");
    if (r5) fail(r5);
    await page.evaluate(`w3.editors.saveAll()`);
    asked = await page.evaluate(`window.__asked.splice(0)`);
    if (asked.length || !/"Melee Once More"/.test(wtgText())) fail(`a save with nothing changed on disk asked ${lit(asked)}`);
    await page.evaluate(`(() => { const ed = w3Workbench.editors, kept = window.__stale; ed.confirm = kept.confirm; w3.window.confirm = window.__w3WindowOrig.confirm; delete ed.resolveTab; })()`);
    await page.evaluate(`w3.editors.closeAll()`);

    // ---- 4. A tab of the last session whose file isn't there yet, then the AI Editor's New writes it -------------------
    const dir = join(work, "stale-ai");
    mkdirSync(dir, { recursive: true });
    const wai = join(dir, "Stale Raider.wai").replace(/\\/g, "/");
    rmSync(wai, { force: true });
    await page.evaluate(`(() => { w3Workbench.editors.memory = { load: () => ({ tabs: [{ path: ${lit(wai)}, editor: "w3.aiEditor" }], active: ${lit(wai)} }), store: () => {} }; void w3Workbench.editors.restore(); })()`);
    const tabText = `(w3Workbench.editors.tabs.find((t) => t.path === ${lit(wai)})?.el.innerText ?? "")`;
    await until("the missing AI file's tab", () => page.evaluate(`${tabText}.includes("Could not open")`), 20000).catch(() => fail("the tab of a missing AI file didn't say it couldn't open it (the check needs that)"));
    await page.evaluate(`(async () => { w3.window.pickSaveFile = async () => ${lit(wai)}; await w3.commands.execute("w3.ai.new"); })()`);
    await until("the tab to stop saying it couldn't open", () => page.evaluate(`!${tabText}.includes("Could not open")`), 10000).catch(() => fail("after New AI wrote the file its tab still says it couldn't open it"));
    // The text above goes as soon as the tab starts reloading; the AI Editor registers its view only once it has loaded.
    await until("the AI Editor to finish loading the new file", () => page.evaluate(`(() => { const t = w3Workbench.editors.tabs.find((t) => t.path === ${lit(wai)}); return !!t?.instance && !t.loading && !t.failed; })()`), 30000).catch(() => fail("the AI Editor never finished loading the file New AI wrote"));
    const addErr = await k.run("w3.ai.addToMap");
    if (addErr) fail(`Add To Map after New AI: ${addErr}`);
  } finally {
    await page.evaluate(`(() => { const ed = w3Workbench.editors, kept = window.__stale; if (!kept) return;
      ed.memory = kept.memory; delete ed.resolveTab; ed.confirm = kept.confirm; w3.window.showWarning = kept.warn; w3.window.pickSaveFile = kept.save; window.__open?.(); })()`);
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } finally {
    await restoreWindow(page);
  }
}

async function editorExtras(page, found) {
  try {
  const fail = (what) => found.push(`editor extras: ${what}`);
  const k = await heightKit(page, "Extras");
  const dir = join(work, "extras");
  mkdirSync(dir, { recursive: true });
  const run = (id, ...args) => page.evaluate(`w3.commands.execute(${lit(id)}, ...${lit(args)}).then((r) => ({ r }), (e) => ({ e: String(e) }))`);
  const menu = (selector, text, item) => contextMenuItem(page, selector, text, item);
  const step = async (what, f) => { const why = await f(); if (why) fail(`${what}: ${why}`); };
  // The answers a user gives, and the clipboard and the speaker, recorded.
  await page.evaluate(`(() => {
    window.__extrasKept = { pick: w3.window.pickFile, save: w3.window.pickSaveFile, input: w3.window.inputBox, ask: w3.window.askDelete, warn: w3.window.showWarning, confirm: w3.window.confirm, error: w3.window.showError, play: HTMLMediaElement.prototype.play };
    window.__clip = []; window.__played = []; window.__errors = [];
    w3.window.showError = (m, ...rest) => { window.__errors.push(String(m)); return window.__extrasKept.error(m, ...rest); };
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (t) => { window.__clip.push(t); } } });
    HTMLMediaElement.prototype.play = function () { window.__played.push(this.src); return Promise.resolve(); };
    w3.window.askDelete = async () => true;
    w3.window.confirm = async () => true;
  })()`);
  const answer = (name, value) => page.evaluate(`w3.window.${name} = async () => ${lit(value)}`);
  const clip = () => page.evaluate(`window.__clip.splice(0)`);
  /** What a menu item put on the clipboard: waited for (the menu runs it without waiting), then taken. */
  const copied = async () => { await soon(() => page.evaluate(`window.__clip.length > 0`), 5000); return clip(); };
  try {
    // ---- Trigger Editor: Copy As Text / Copy As Script ------------------------------------------------------------------
    await k.tool("create_script_trigger", { name: "Copy Me", script: "" });
    // An event that registers in InitTrig_ (so the whole trigger's script has more than its action line's).
    const copyEcas = [{ kind: 0, name: "TriggerRegisterTimerEventSingle", enabled: true, params: [{ type: 3, value: "2.00" }], children: [] }, { kind: 2, name: "DoNothing", enabled: true, params: [], children: [] }];
    await editTriggerTree(page, `const t = file.items.find((i) => i.name === "Copy Me"); t.isCustom = false; t.ecas = ${lit(copyEcas)}`);
    await run("w3.triggers.reveal", "Copy Me");
    if (!(await until("the trigger's lines", () => page.evaluate(`document.querySelectorAll(".trig-eca").length === 2`), 20000).then(() => true, () => { fail("the trigger editor doesn't show Copy Me's two lines"); return false; }))) return;
    const lines = await page.evaluate(`[...document.querySelectorAll(".trig-eca > span")].map((s) => s.textContent)`);
    const wanted = `Copy Me\n    Events\n        ${lines[0]}\n    Conditions\n    Actions\n        ${lines[1]}\n`;
    await step("Copy As Text of the trigger", () => menu(".trig-row", "Copy Me", "Copy As Text"));
    const asText = await copied();
    if (asText.length !== 1 || asText[0] !== wanted) fail(`Copy As Text put ${lit(asText)} on the clipboard, not ${lit(wanted)}`);
    await step("Copy As Script of the trigger", () => menu(".trig-row", "Copy Me", "Copy As Script"));
    const [script] = await copied();
    if (!/function Trig_Copy_Me_Actions takes nothing returns nothing\n/.test(script ?? "") || !/function InitTrig_Copy_Me takes nothing returns nothing/.test(script ?? "")
      || !/TriggerRegisterTimerEventSingle\( gg_trg_Copy_Me, 2\.00 \)/.test(script ?? "") || /\r/.test(script ?? "")) fail(`Copy As Script put ${lit((script ?? "").slice(0, 400))}`);
    // The action line alone, from its own menu.
    await step("Copy As Text of a line", () => menu(".trig-eca", lines[1], "Copy As Text"));
    const [line] = await copied();
    if (line !== `${lines[1]}\n`) fail(`Copy As Text of the action line gave ${lit(line)}, not ${lit(`${lines[1]}\n`)}`);
    await step("Copy As Script of a line", () => menu(".trig-eca", lines[1], "Copy As Script"));
    const [lineScript] = await copied();
    // The action alone: no event registered.
    if (!lineScript || !/call DoNothing\(/.test(lineScript) || /TriggerRegisterTimerEventSingle/.test(lineScript)) fail(`Copy As Script of the action line gave ${lit((lineScript ?? "").slice(0, 300))}`);
    // The palette's command: the trigger, and what the menu gave.
    const cmd = await run("w3.triggers.copyAsText", { lines: false });
    if (cmd.r !== wanted) fail(`w3.triggers.copyAsText gave ${lit(cmd)}`);
    // A section heading clicked in the trigger's body: its heading and its lines, as the World Editor's Copy As Text
    // (we-drive 2026-11-17: "Actions" and its lines one level in; empty "Conditions" alone).
    const click = (selector, text) => page.evaluate(`(() => { const e = [...document.querySelectorAll(${lit(selector)})].find((x) => x.textContent.trim() === ${lit(text)}); if (!e) return false; e.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); e.click(); return true; })()`);
    if (!(await click(".trig-section", "Events"))) fail("the trigger body has no Events heading");
    const events = await run("w3.triggers.copyAsText");
    if (events.r !== `Events\n    ${lines[0]}\n`) fail(`Copy As Text of the Events heading gave ${lit(events)}`);
    if (!(await click(".trig-section", "Conditions"))) fail("the trigger body has no Conditions heading");
    const conditions = await run("w3.triggers.copyAsText");
    if (conditions.r !== "Conditions\n") fail(`Copy As Text of the empty Conditions heading gave ${lit(conditions)}`);
    await clip();
    if (await page.evaluate(`w3.editors.isDirty("map/triggers")`)) fail("copying made the trigger file unsaved");
    await page.evaluate(`w3.editors.closeAll()`);

    // ---- Object Editor: Allow negative real values -------------------------------------------------------------------
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Smoke Om" })).id;
    const w3u = () => k.read("war3map.w3u.json").custom.find((o) => o.id === unit);
    // The name is in war3mapSkin.w3u, where the World Editor keeps it; a value there wins over war3map.w3u's.
    const skinU = () => { try { return k.read("war3mapSkin.w3u.json").custom.find((o) => o.id === unit); } catch { return undefined; } };
    const modIn = (o, field) => (o?.mods ?? o?.sets?.[0]?.mods ?? []).find((m) => m.field === field)?.value;
    const modOf = (field) => modIn(skinU(), field) ?? modIn(w3u(), field);
    const refused = await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "ucol", value: -5 }] }).then(() => null, (e) => e.message);
    if (!/Allow negative real values/.test(refused ?? "")) fail(`set_object_fields with collision -5 gave ${lit(refused)}`);
    await page.evaluate(`w3.settings.set("objectEditor.allowNegativeReals", true)`);
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "ucol", value: -5 }] }).catch((e) => fail(`with the setting on, collision -5 was refused: ${e.message}`));
    if (modOf("ucol") !== -5) fail(`with the setting on, the unit's collision is ${lit(modOf("ucol"))}`);
    // Typed in the Object Editor: refused without the setting, taken with it.
    await page.evaluate(`w3.settings.set("objectEditor.allowNegativeReals", undefined)`);
    await run("w3.objectEditor.open", "w3u", unit);
    await until("the unit's fields", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell").length > 20`), 30000).catch(() => fail("the Object Editor shows no fields"));
    await page.evaluate(`(() => { const s = document.querySelector("input.obj-field-search"); s.value = "uhpr"; s.dispatchEvent(new Event("input")); return new Promise((r) => setTimeout(r, 300)); })()`);
    await until("the field uhpr", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell input:not(.color-tools-picker)").length === 1`), 5000).catch(() => fail("the field filter doesn't find uhpr alone"));
    const typeRegen = (v) => page.evaluate(`(() => { const i = document.querySelector(".obj-table .obj-value-cell input:not(.color-tools-picker)"); i.value = ${lit(v)}; i.dispatchEvent(new Event("change")); return document.querySelector(".obj-table .obj-value-cell input:not(.color-tools-picker)")?.classList.contains("invalid") ?? null; })()`);
    // Without the setting a typed -2 becomes 0, as the World Editor's Modify Selected Field makes it (we-misc-2).
    if ((await typeRegen("-2")) !== false) fail("typing -2 into an unreal field was refused instead of made 0 without the setting");
    await k.save();
    if ((modOf("uhpr") ?? 0) !== 0) fail(`a typed -2 without the setting reached the file as ${modOf("uhpr")}, not 0`);
    await page.evaluate(`w3.settings.set("objectEditor.allowNegativeReals", true)`);
    if ((await typeRegen("-2")) !== false) fail("typing -2 into an unreal field was refused with the setting on");
    await k.save();
    if (modOf("uhpr") !== -2) fail(`with the setting on, typed regeneration is ${lit(modOf("uhpr"))}`);
    await page.evaluate(`w3.settings.set("objectEditor.allowNegativeReals", undefined)`);
    await page.evaluate(`w3.editors.closeAll()`);

    // ---- Import Manager: Replace File --------------------------------------------------------------------------------
    const IMP = "war3mapImported\\smoke.txt", FILE = "map/war3mapImported/smoke.txt";
    const onDisk = join(k.root, "map", "war3mapImported", "smoke.txt"), impFile = join(k.root, "map", "war3map.imp.json");
    const replacement = join(dir, "replacement.txt");
    writeFileSync(replacement, "new words\n");
    await page.evaluate(`(async () => {
      await w3.workspace.writeText(${lit(FILE)}, "old words\\n");
      await w3.workspace.writeText("map/war3map.imp.json", ${lit(JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [{ flags: 21, path: IMP }] }))});
      await w3.workspace.refresh();
    })()`);
    const impBefore = readFileSync(impFile, "utf8");
    await page.evaluate(`w3.editors.open(${lit(FILE)})`);
    await until("the text editor", () => page.evaluate(`document.querySelector(".cm-content")?.textContent.includes("old words") ?? false`), 20000).catch(() => fail("the imported text doesn't open in the text editor"));
    await run("w3.imports.open");
    await until("the import list", () => page.evaluate(`!!document.querySelector("tr.imp-row")`), 20000);
    await page.evaluate(`[...document.querySelectorAll("tr.imp-row")].find((r) => r.textContent.includes("smoke.txt"))?.click()`);
    await answer("pickFile", replacement);
    const clicked = await page.evaluate(`(() => { const b = document.querySelector(".imp-replace"); if (!b) return false; b.click(); return true; })()`);
    if (!clicked) fail("the Import Manager shows no Replace button for a selected file");
    await until("the new content", () => readFileSync(onDisk, "utf8") === "new words\n", 10000).catch(() => fail(`after Replace File the file holds ${existsSync(onDisk) ? lit(readFileSync(onDisk, "utf8")) : "nothing (it's gone)"}`));
    if (readFileSync(impFile, "utf8") !== impBefore) fail("Replace File changed the import list");
    // The copy goes once the file holds the new content (replace.ts removes it last): given a moment, not checked in
    // the same instant the content showed.
    await until("the copy to go", () => !existsSync(`${onDisk}.replacing`), 5000).catch(() => fail("Replace File left its copy beside the file"));
    await page.evaluate(`w3.editors.open(${lit(FILE)})`);
    await until("the text editor with the new content", () => page.evaluate(`document.querySelector(".cm-content")?.textContent.includes("new words") ?? false`), 10000)
      .catch(() => fail("the open text editor of the file doesn't show the replaced content"));
    // Closed before undo and redo: closing a tab while the workbench reopens it for a write elsewhere throws in fileSaved.
    await page.evaluate(`w3.editors.close(${lit(FILE)})`);
    await run("w3.imports.open");
    await until("the Import Manager", () => page.evaluate(`[...document.querySelectorAll("tr.imp-row")].some((r) => r.offsetParent !== null)`), 20000).catch(() => fail("the Import Manager didn't open again"));
    // Ctrl+Z and Ctrl+Y in the Import Manager (its Replace button says Ctrl+Z takes it back), keys through the window.
    const impHands = new Hands(page);
    const impKey = async (key, code, vk, modifiers) => {
      await page.evaluate(`document.querySelector(".imp-editor:not([hidden])")?.focus()`);
      await impHands.key(key, code, vk, modifiers);
    };
    const holds = (text) => readFileSync(onDisk, "utf8") === text;
    /** `act`, then the file holds `text` and no error was shown. A step that comes while the last one is still being
     *  written (its file already there, its answer not yet) waits for it. */
    const impStep = async (act, text) => {
      await page.evaluate(`window.__errors.length = 0`);
      await act();
      await soon(() => holds(text), 10000);
      const errors = await page.evaluate(`window.__errors.slice()`);
      if (errors.length) fail(`undo or redo of Replace File showed ${lit(errors)}`);
      return holds(text);
    };
    if (!(await impStep(() => impKey("z", "KeyZ", 90, 2), "old words\n"))) fail(`Ctrl+Z in the Import Manager after Replace File left ${lit(readFileSync(onDisk, "utf8"))}`);
    if (!(await impStep(() => impKey("y", "KeyY", 89, 2), "new words\n"))) fail("Ctrl+Y in the Import Manager didn't bring the new content back");
    // The title bar's undo and redo do the same.
    if (!(await impStep(() => page.evaluate(`w3.commands.execute("workbench.undo")`), "old words\n"))) fail(`one undo of Replace File left ${lit(readFileSync(onDisk, "utf8"))}`);
    if (!(await impStep(() => page.evaluate(`w3.commands.execute("workbench.redo")`), "new words\n"))) fail("redo of Replace File didn't bring the new content back");
    // Undo and redo pressed at once: the redo waits for the undo's file move (not refused, not lost), then runs. The
    // end (the new words) differs from the undo's, so it is reached only once both ran in order.
    // The file holds the new words before and after, so "holds the new words" is true before the undo even ran (reading
    // then, under load, caught the undo half way): wait for the file to have been written afresh (changed) as well.
    const changedBefore = statSync(onDisk).ctimeMs;
    const bothRan = async () => {
      await page.evaluate(`(() => { for (const c of ["workbench.undo", "workbench.redo"]) void w3.commands.execute(c); })()`);
      return soon(() => statSync(onDisk).ctimeMs !== changedBefore && holds("new words\n") && !existsSync(`${onDisk}.replacing`), 15000);
    };
    if (!(await impStep(async () => { if (!(await bothRan())) fail("undo and redo pressed at once: the file wasn't written afresh with the new words in time"); }, "new words\n"))) {
      fail(`undo and redo pressed at once left ${lit(readFileSync(onDisk, "utf8"))}, not the new words`);
    }
    // Then one undo: the history has the one step in its place (none done twice or skipped).
    if (!(await impStep(() => page.evaluate(`w3.commands.execute("workbench.undo")`), "old words\n"))) fail("after the queued steps, undo didn't bring the old content back");
    // Replace File on the same import again and again (a second one once didn't take effect, with no message: round 2,
    // 2026-11-11): each takes, from files of the same size and of others, each only once the last one is done.
    // "Replaced <path>." comes once the replace's undo step is in the history and the queue is free: the file holding the
    // new content is not that yet (the next Replace pressed in between is refused as "still being written").
    await page.evaluate(`(() => { window.__replacedInfos = 0; window.__replKept = w3.window.showInfo; w3.window.showInfo = (m, ...a) => { if (/^Replaced /.test(m)) window.__replacedInfos++; return window.__replKept.call(w3.window, m, ...a); }; })()`);
    for (let i = 1; i <= 10; i++) {
      const text = i % 2 ? `run ${i} words\n` : `run ${i}\n${"x".repeat(i * 7)}\n`;
      const src = join(dir, `replacement-${i}.txt`);
      writeFileSync(src, text);
      await page.evaluate(`window.__errors.length = 0`);
      await page.evaluate(`[...document.querySelectorAll("tr.imp-row")].find((r) => r.textContent.includes("smoke.txt"))?.click()`);
      await answer("pickFile", src);
      const pressed = await page.evaluate(`(() => { const b = document.querySelector(".imp-replace"); if (!b) return false; b.click(); return true; })()`);
      if (!pressed) { fail(`replace ${i} of 10: no Replace button for the selected file`); break; }
      const took = await soon(async () => holds(text) && !existsSync(`${onDisk}.replacing`) && (await page.evaluate(`window.__replacedInfos`)) === i, 10000);
      const errors = await page.evaluate(`window.__errors.slice()`);
      if (!took || errors.length) {
        fail(`replace ${i} of 10 in a row left ${lit(readFileSync(onDisk, "utf8"))}${errors.length ? `, showed ${lit(errors)}` : ""}`);
        break;
      }
      if (readFileSync(impFile, "utf8") !== impBefore) { fail(`replace ${i} of 10 changed the import list`); break; }
    }
    await page.evaluate(`(() => { if (window.__replKept) w3.window.showInfo = window.__replKept; })()`);
    // One undo takes back the last of them only.
    if (!(await impStep(() => page.evaluate(`w3.commands.execute("workbench.undo")`), `run 9 words\n`))) fail(`undo after 10 replaces left ${lit(readFileSync(onDisk, "utf8"))}, not the 9th`);
    // Remove and delete file, then Ctrl+Z / Ctrl+Y: the file and the entry (flags) come back and go again.
    {
      const bytesNow = readFileSync(onDisk), listNow = () => JSON.parse(readFileSync(impFile, "utf8")).files;
      const listBefore = listNow();
      await page.evaluate(`window.__rmKept = w3.window.showWarning; w3.window.showWarning = async (m, ...a) => a.find((x) => /delete file/i.test(x)) ?? "Cancel"`);
      try {
        await page.evaluate(`window.__errors.length = 0`);
        await page.evaluate(`[...document.querySelectorAll("tr.imp-row")].find((r) => r.textContent.includes("smoke.txt"))?.click()`);
        const rm = await page.evaluate(`(() => { const b = document.querySelector(".imp-detail .imp-remove"); if (!b) return false; b.click(); return true; })()`);
        if (!rm) fail("no Remove button for the selected file");
        else if (!(await soon(() => !existsSync(onDisk) && listNow().length === 0, 10000))) fail("Remove and delete file left the file or the entry");
        else {
          const back = async (act, what, present) => {
            await act();
            const ok = await soon(() => existsSync(onDisk) === present && listNow().length === (present ? listBefore.length : 0), 10000);
            if (!ok) fail(`${what}: the file is ${existsSync(onDisk) ? "there" : "gone"}, the list holds ${lit(listNow())}`);
            else if (present && (!readFileSync(onDisk).equals(bytesNow) || JSON.stringify(listNow()) !== JSON.stringify(listBefore))) fail(`${what}: the file or the entry isn't as it was`);
          };
          await back(() => impKey("z", "KeyZ", 90, 2), "Ctrl+Z after Remove and delete file", true);
          await back(() => impKey("y", "KeyY", 89, 2), "Ctrl+Y after that", false);
          await back(() => page.evaluate(`w3.commands.execute("workbench.undo")`), "the title bar's undo after Remove", true);
          const errors = await page.evaluate(`window.__errors.slice()`);
          if (errors.length) fail(`undo or redo of Remove showed ${lit(errors)}`);
        }
      } finally {
        await page.evaluate(`w3.window.showWarning = window.__rmKept`);
      }
    }
    // ---- Object Manager: an import row's Change Import Path… and Remove Import (through the Import Manager) ------------------
    {
      const NEW = "war3mapImported\\smoke2.txt", newDisk = join(k.root, "map", "war3mapImported", "smoke2.txt");
      const listNow = () => JSON.parse(readFileSync(impFile, "utf8")).files.map((f) => f.path);
      await page.evaluate(`window.__omImpKept = { info: w3.window.showInfo, warn: w3.window.showWarning }; w3.window.showInfo = async (m, ...a) => a.includes("Update references") ? "Update references" : "Keep them";
        w3.window.showWarning = async (m, ...a) => a.find((x) => /delete file/i.test(x)) ?? "Cancel"`);
      // A script naming the import: Change Import Path updates it, its undo and redo move it back and forth.
      const refDisk = join(k.root, "map", "omref.j"), refOld = 'call Foo("war3mapImported\\\\smoke.txt")\n';
      writeFileSync(refDisk, refOld);
      await page.evaluate(`w3.workspace.refresh()`);
      const menuItem = async (label, item) => {
        await page.evaluate(`(async () => {
          await w3.views.show("objectManager");
          const s = document.querySelector(".om-search");
          if (s) { s.value = "smoke"; s.dispatchEvent(new Event("input")); }
        })()`);
        const shown = await soon(() => page.evaluate(`[...document.querySelectorAll(".om-row")].some((r) => r.querySelector(".tree-label")?.textContent === ${lit(label)})`), 10000);
        if (!shown) return `the Object Manager has no row ${label}`;
        await page.evaluate(`[...document.querySelectorAll(".om-row")].find((r) => r.querySelector(".tree-label")?.textContent === ${lit(label)}).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 80 }))`);
        const clicked = await soon(() => page.evaluate(`(() => { const e = [...document.querySelectorAll(".context-menu-item")].find((x) => x.textContent === ${lit(item)}); if (!e) return false; e.click(); return true; })()`), 5000);
        return clicked ? null : `the import row's menu offers ${lit(await page.evaluate(`[...document.querySelectorAll(".context-menu-item")].map((e) => e.textContent)`))}, not ${item}`;
      };
      try {
        await page.evaluate(`window.__errors.length = 0`);
        await answer("inputBox", NEW);
        let why = await menuItem(IMP, "Change Import Path…");
        if (why) fail(why);
        else if (!(await soon(() => existsSync(newDisk) && !existsSync(onDisk) && listNow().join() === NEW, 10000))) fail(`Change Import Path: the file is ${existsSync(newDisk) ? "moved" : "not moved"}, the list holds ${lit(listNow())}`);
        else {
          await settled(page);
          if (!(await soon(() => page.evaluate(`[...document.querySelectorAll(".om-row")].some((r) => r.querySelector(".tree-label")?.textContent === ${lit(NEW)})`), 10000))) fail("the Object Manager doesn't show the new import path");
          if (readFileSync(refDisk, "utf8") === refOld) fail("Change Import Path didn't update the reference in a script");
          const undoRename = async (dir) => {
            await page.evaluate(`w3.commands.execute("workbench.${dir}")`);
            return soon(() => (dir === "undo" ? existsSync(onDisk) && !existsSync(newDisk) && listNow().join() === IMP && readFileSync(refDisk, "utf8") === refOld
              : existsSync(newDisk) && !existsSync(onDisk) && listNow().join() === NEW && readFileSync(refDisk, "utf8") !== refOld), 10000);
          };
          if (!(await undoRename("undo"))) fail(`undo of Change Import Path: file ${existsSync(onDisk) ? "back" : "not back"}, list ${lit(listNow())}, reference ${lit(readFileSync(refDisk, "utf8"))}`);
          else if (!(await undoRename("redo"))) fail(`redo of Change Import Path: file ${existsSync(newDisk) ? "moved" : "not moved"}, list ${lit(listNow())}`);
          await settled(page);
          why = await menuItem(NEW, "Remove Import");
          if (why) fail(why);
          else if (!(await soon(() => !existsSync(newDisk) && listNow().length === 0, 10000))) fail(`Remove Import left the file (${existsSync(newDisk)}) or the list ${lit(listNow())}`);
          else {
            // The Import Manager's undo takes it back, as after its own Remove.
            await settled(page);
            await page.evaluate(`w3.commands.execute("workbench.undo")`);
            if (!(await soon(() => existsSync(newDisk) && listNow().join() === NEW, 10000))) fail(`undo after Remove Import left the file ${existsSync(newDisk) ? "there" : "gone"}, the list ${lit(listNow())}`);
          }
        }
        const errors = await page.evaluate(`window.__errors.slice()`);
        if (errors.length) fail(`an import's menu in the Object Manager showed ${lit(errors)}`);
      } finally {
        await page.evaluate(`(() => { const k = window.__omImpKept; if (k) { w3.window.showInfo = k.info; w3.window.showWarning = k.warn; } })()`);
        rmSync(refDisk, { force: true });
        await page.evaluate(`w3.workspace.refresh()`);
      }
    }
    await page.evaluate(`w3.editors.closeAll()`);

    // ---- Object Manager: Map Summary, Rename / Delete Object, Play Sound -------------------------------------------------
    const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.from([40, 0, 0, 0]), Buffer.from("WAVEfmt "), Buffer.from([16, 0, 0, 0, 1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x40, 0x1f, 0, 0, 1, 0, 8, 0]), Buffer.from("data"), Buffer.from([4, 0, 0, 0, 128, 130, 128, 126])]);
    writeFileSync(join(k.root, "map", "war3mapImported", "boom.wav"), wav);
    const sound = {
      name: "gg_snd_boom", file: "war3mapImported\\boom.wav", eaxEffect: "DefaultEAXON", flags: 16, fadeInRate: 10, fadeOutRate: 10, volume: 127, pitch: 1, pitchVariance: 0, priority: 8,
      channel: 0, minDistance: 0, maxDistance: 10000, distanceCutoff: 3000, coneInside: 0, coneOutside: 0, coneOutsideVolume: 0, coneOrientation: [0, 0, 0],
      variableName: "gg_snd_boom", assetLabel: "", assetFile: "", dialogueTextKey: -1, dialogueText: "", speakerNameKey: -1, speakerName: "", unknown1: 0,
      speakerUnitType: "", facialAnimationLabel: "", facialAnimationGroupLabel: "", facialAnimationSetFile: "", unknown2: 1,
    };
    await page.evaluate(`(async () => { await w3.workspace.writeText("map/war3map.w3s.json", ${lit(JSON.stringify({ format: "w3proj.sounds/1", version: 3, sounds: [sound] }))}); await w3.workspace.refresh(); })()`);
    await page.evaluate(`w3.views.show("objectManager")`);
    const summary = await run("w3.objectManager.summary");
    const rows = new Map(summary.r ?? []);
    const triggers = k.triggers().file.items.filter((i) => "ecas" in i && i.type !== 16 && !i.isComment).length;
    if (rows.get("Custom Units") !== "1" || rows.get("Triggers") !== String(triggers) || rows.get("Sounds") !== "1") fail(`the Map Summary says ${lit(summary)}`);
    await page.evaluate(`document.querySelector(".om-summary-button")?.click()`);
    const shownRows = await page.evaluate(`document.querySelectorAll(".om-summary tr").length`);
    if (shownRows !== rows.size) fail(`the Map Summary button shows ${shownRows} rows, not ${rows.size}`);
    /** Filters the Object Manager to `text` and waits for a row having it. */
    const omFind = async (text) => {
      await page.evaluate(`(() => { const s = document.querySelector(".om-search"); s.value = ${lit(text)}; s.dispatchEvent(new Event("input")); })()`);
      return until(`the Object Manager row ${text}`, () => page.evaluate(`[...document.querySelectorAll(".om-row")].some((r) => r.textContent.includes(${lit(text)}))`), 10000).then(() => true, () => false);
    };
    const omRefresh = async () => { await run("w3.objectManager.refresh"); await settled(page); };
    // A custom object: renamed by the Object Editor, one undo step there.
    await answer("inputBox", "Smoke Renamed");
    if (!(await omFind(`${unit} ←`))) fail(`the Object Manager has no row for ${unit}`);
    else {
      await step("Rename Object (custom unit)", () => menu(".om-row", `${unit} ←`, "Rename Object"));
      if (!(await soon(() => page.evaluate(`w3.editors.isDirty("map/war3map.w3u.json")`)))) fail("Rename Object left the Object Editor without the change");
      await k.save();
      if (modOf("unam") !== "Smoke Renamed") fail(`after Rename Object the unit's name is ${lit(modOf("unam"))}`);
      await page.evaluate(`w3.commands.execute("workbench.undo")`);
      await k.save();
      if (modOf("unam") !== "Smoke Om") fail(`one undo of Rename Object left the name ${lit(modOf("unam"))}`);
      await page.evaluate(`w3.views.show("objectManager")`);
      await omRefresh();
      await omFind(`${unit} ←`);
      await step("Delete Object (custom unit)", () => menu(".om-row", `${unit} ←`, "Delete Object"));
      await k.save();
      if (w3u()) fail("Delete Object left the custom unit in the object data");
    }
    // A trigger: renamed and deleted by the Trigger Editor.
    await page.evaluate(`w3.views.show("objectManager")`);
    await omRefresh();
    await answer("inputBox", "Copied Me");
    if (!(await omFind("Copy Me"))) fail("the Object Manager has no row for the trigger Copy Me");
    else {
      await step("Rename Object (trigger)", () => menu(".om-row", "Copy Me", "Rename Object"));
      await k.save();
      const names = () => k.triggers().file.items.map((i) => i.name);
      if (!names().includes("Copied Me") || names().includes("Copy Me")) fail(`after Rename Object the triggers are ${lit(names())}`);
      await page.evaluate(`w3.views.show("objectManager")`);
      await omRefresh();
      await omFind("Copied Me");
      await step("Delete Object (trigger)", () => menu(".om-row", "Copied Me", "Delete Object"));
      await k.save();
      if (names().includes("Copied Me")) fail("Delete Object left the trigger");
    }
    // A sound: played without opening anything, renamed by the Sound Editor.
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.views.show("objectManager")`);
    await omRefresh();
    if (!(await omFind("boom"))) fail("the Object Manager has no row for the sound");
    else {
      await step("Play Sound", () => menu(".om-row", "boom", "Play Sound"));
      await until("the sound to play", () => page.evaluate(`window.__played.length > 0`), 5000).catch(() => fail("Play Sound played nothing"));
      if (await page.evaluate(`w3.editors.activePath()`)) fail(`Play Sound opened ${await page.evaluate(`w3.editors.activePath()`)}`);
      await answer("inputBox", "smoke_boom");
      await step("Rename Object (sound)", () => menu(".om-row", "boom", "Rename Object"));
      await k.save();
      const s = k.read("war3map.w3s.json").sounds;
      if (s.length !== 1 || s[0].name !== "gg_snd_smoke_boom") fail(`after Rename Object the sounds are ${lit(s.map((x) => x.name))}`);
    }
    await page.evaluate(`w3.editors.closeAll()`);
    // A region: renamed and deleted in the terrain editor's Regions tab (one undo step there); the group's menu.
    await k.tool("add_region", { name: "Om Region", left: 0, bottom: 0, right: 256, top: 256 });
    const regionNames = () => (k.read("war3map.w3r.json").regions ?? []).map((r) => r.name);
    await page.evaluate(`w3.views.show("objectManager")`);
    await omRefresh();
    await answer("inputBox", "Om Renamed");
    if (!(await omFind("Om Region"))) fail("the Object Manager has no row for the region");
    else {
      await step("Rename Object (region)", () => menu(".om-row", "Om Region", "Rename Object"));
      await until("the terrain editor", () => page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`), 20000).catch(() => fail("Rename Object of a region left the terrain editor without the change"));
      await k.save();
      if (!regionNames().includes("Om Renamed") || regionNames().includes("Om Region")) fail(`after Rename Object the regions are ${lit(regionNames())}`);
      await page.evaluate(`w3.commands.execute("workbench.undo")`);
      await k.save();
      if (!regionNames().includes("Om Region") || regionNames().includes("Om Renamed")) fail(`one undo of Rename Object (region) left ${lit(regionNames())}`);
      await page.evaluate(`w3.views.show("objectManager")`);
      await omRefresh();
      // Edit Object Properties selects the region in the Regions tab (its name box shows it), not only centres the view.
      await omFind("Om Region");
      await step("Edit Object Properties (region)", () => menu(".om-row", "Om Region", "Edit Object Properties"));
      await until("the region selected in the Regions tab", () => page.evaluate(`document.querySelector("input.terrain-region-name")?.value === "Om Region"`), 10000).catch(() => fail("Edit Object Properties on a region didn't select it in the Regions tab"));
      await page.evaluate(`w3.views.show("objectManager")`);
      await omFind("Om Region");
      await step("Delete Object (region)", () => menu(".om-row", "Om Region", "Delete Object"));
      // The rows follow the terrain editor (the delete is unsaved there), also through undo and redo.
      const omHas = (text) => page.evaluate(`[...document.querySelectorAll(".om-row")].some((r) => r.textContent.includes(${lit(text)}))`);
      await page.evaluate(`w3.views.show("objectManager")`);
      await until("the deleted region's row to go", async () => !(await omHas("Om Region")), 10000).catch(() => fail("after Delete Object (region) the Object Manager still lists the region"));
      await page.evaluate(`w3.commands.execute("workbench.undo")`);
      await until("the region's row back", () => omHas("Om Region"), 10000).catch(() => fail("after undoing Delete Object (region) the Object Manager doesn't list the region"));
      await page.evaluate(`w3.commands.execute("workbench.redo")`);
      await until("the region's row gone again", async () => !(await omHas("Om Region")), 10000).catch(() => fail("after redoing Delete Object (region) the Object Manager still lists the region"));
      await k.save();
      if (regionNames().includes("Om Region")) fail(`Delete Object left the region: ${lit(regionNames())}`);
    }
    // A group row: Expand or Collapse, and the editor of its entries (here the Regions tab).
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.views.show("objectManager")`);
    await omRefresh();
    if (!(await omFind("Regions ("))) fail("the Object Manager has no Regions group");
    else {
      await step("Open Regions Tab (group)", () => menu(".om-row", "Regions (", "Open Regions Tab"));
      await until("the Regions tab", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt" && document.querySelector(".terrain-tab.on")?.textContent === "Regions"`), 20000)
        .catch(() => fail("Open Regions Tab didn't bring the terrain editor's Regions tab to the front"));
      // The sounds' group (one sound) while filtered: only its editor (filtering opens the groups, so no Expand or Collapse).
      await page.evaluate(`w3.views.show("objectManager")`);
      await omFind("Sounds and music (");
      await page.evaluate(`[...document.querySelectorAll(".om-row")].find((e) => e.textContent.includes("Sounds and music ("))?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 80 }))`);
      await soon(() => page.evaluate(`document.querySelectorAll(".context-menu-item").length > 0`), 5000);
      const groupMenu = await page.evaluate(`[...document.querySelectorAll(".context-menu-item")].map((e) => e.textContent)`);
      await page.evaluate(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      if (JSON.stringify(groupMenu) !== JSON.stringify(["Open Sound Editor"])) fail(`the filtered sounds group's menu: ${lit(groupMenu)}`);
    }
    await page.evaluate(`w3.editors.closeAll()`);

    // ---- Campaign Editor: export, replace and remove a chapter's map -------------------------------------------------------
    const one = join(dir, "One.w3x"), two = join(dir, "Two.w3x");
    cpSync(join(work, "by-cli.w3x"), one);
    await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(k.root)}, output: ${lit(two)} })`);
    await until("the second map", () => existsSync(two), 20000);
    const camp = join(work, "campaign-maps");
    rmSync(camp, { recursive: true, force: true });
    await page.evaluate(`w3.backend.invoke("project_create", { dir: ${lit(camp)}, name: "Smoke Maps", flags: 0, maxPlayers: 0, campaign: true })`);
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(camp)}); })()`);
    await until("the campaign", () => page.evaluate(`w3.workspace.project()?.root === ${lit(camp)}`), 20000);
    const campInfo = { format: "w3proj.campaign/1", version: 3, campaignVersion: 1, editorVersion: 6116, name: "Smoke Maps", difficulty: "Normal", author: "Me", description: "",
      flags: 1, background: 0, backgroundPath: "", minimapPath: "", ambientSound: 0, ambientSoundPath: "", fogStyle: 0, fogStartZ: 0, fogEndZ: 0, fogDensity: 0, fogColor: [0, 0, 0, 0], race: 0,
      unknown3: [0, 0, 0, 0, 0, 0, 1], chapters: [], mapOrder: [] };
    await page.evaluate(`(async () => {
      const root = w3.workspace.project().root, path = "map/war3campaign.w3f.json";
      await w3.workspace.writeText(path, await w3.backend.invoke("codec_canonicalize", { root, path, text: ${lit(JSON.stringify(campInfo))} }));
      await w3.workspace.refresh();
    })()`);
    const w3f = () => JSON.parse(readFileSync(join(camp, "map", "war3campaign.w3f.json"), "utf8"));
    const chapterInfo = join(camp, "maps", "One.w3x", "map", "war3map.w3i.json");
    await answer("pickFile", one);
    const added = await run("w3.campaign.addMap");
    if (added.e) fail(`Add map: ${added.e}`);
    await until("the chapter project", () => existsSync(chapterInfo), 30000).catch(() => fail("Add map didn't unpack One.w3x under maps/"));
    /** Saves until the campaign file says what `ok` wants (the editor's change can land after a first save on a busy
     *  machine): waited for, not a fixed pause. */
    const savedCampaign = (what, ok, timeout = 10000) => until(what, async () => {
      await page.evaluate(`w3.editors.saveAll()`);
      try { return ok(w3f()); } catch { return false; }
    }, timeout).then(() => true, () => false);
    if (!(await savedCampaign("one button saved", (f) => f.chapters.length === 1))) fail(`after Add map the campaign has ${w3f().chapters.length} buttons`);
    // Export: the chapter's project packed as it is, as the CLI packs it with --keep-objects.
    const exported = join(dir, "exported.w3x"), byCli = join(dir, "by-cli-chapter.w3x");
    await answer("pickSaveFile", exported);
    const ex = await run("w3.campaign.exportMap", "One.w3x");
    if (ex.e) fail(`Export map: ${ex.e}`);
    const packedByCli = spawnSync(cli, ["pack", join(camp, "maps", "One.w3x"), "--keep-objects", ...fixtureTriggerData(join(camp, "maps", "One.w3x")), "-o", byCli], { encoding: "utf8" });
    if (packedByCli.status !== 0) fail(`the CLI can't pack the chapter: ${packedByCli.stderr}`);
    else if (!existsSync(exported) || hash(exported) !== hash(byCli)) fail("the exported chapter map isn't the CLI's pack of it");
    // Replace: the second map in its place; one undo puts the first back, redo the second.
    const infoBefore = readFileSync(chapterInfo, "utf8"), twoWidth = k.read("war3map.w3i.json").playableWidth;
    // A file of the chapter's project the second map doesn't have: asked about first, as a sync asks; Cancel changes
    // nothing, Replace moves it out with the old map (undo brings it back).
    const lacking = join(camp, "maps", "One.w3x", "map", "smoke-added.txt");
    writeFileSync(lacking, "mine");
    const replaceAnswer = (a) => page.evaluate(`(() => { window.__replaceAsked = []; w3.window.showWarning = async (m, ...actions) => {
      if (!/project: /.test(m) || !actions.includes("Replace")) return undefined;
      window.__replaceAsked.push(m); return ${lit(a)}; }; })()`);
    await answer("pickFile", two);
    await replaceAnswer("Cancel");
    const kept = await run("w3.campaign.replaceMap", "One.w3x");
    const askedFirst = await page.evaluate(`window.__replaceAsked`);
    if (kept.e) fail(`Replace map, cancelled: ${kept.e}`);
    if (askedFirst.length !== 1 || !askedFirst[0].includes("maps/One.w3x/map/smoke-added.txt")) fail(`Replace map didn't ask about the file the new map lacks: ${lit(askedFirst)}`);
    if (readFileSync(chapterInfo, "utf8") !== infoBefore || !existsSync(lacking)) fail("Replace map, cancelled, changed the chapter");
    await answer("pickFile", two);
    await replaceAnswer("Replace");
    const rep = await run("w3.campaign.replaceMap", "One.w3x");
    if (rep.e) fail(`Replace map: ${rep.e}`);
    if (existsSync(lacking)) fail("after Replace map the file the new map lacks is still in the chapter");
    const width = () => (existsSync(chapterInfo) ? JSON.parse(readFileSync(chapterInfo, "utf8")).playableWidth : null);
    if (width() !== twoWidth || readFileSync(chapterInfo, "utf8") === infoBefore) fail(`after Replace map the chapter's playable width is ${width()}, not the second map's ${twoWidth}`);
    if (readdirSync(join(camp, "maps")).join() !== "One.w3x") fail(`after Replace map maps/ holds ${readdirSync(join(camp, "maps")).join(", ")}`);
    // The undo is over when the editor's step is, not when the files are back: the editor takes no redo while its files
    // still move (a redo then is dropped), and the step ends after the last move's answer. The campaign was saved
    // before Replace, so the end of the undo is the editor clean again; of the redo, changed again.
    const campaignDirty = () => page.evaluate(`w3.editors.isDirty("map/war3campaign.w3f.json")`);
    if (!(await campaignDirty())) fail("Replace map didn't leave the campaign changed (one undo step)");
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await until("the first map back", async () => existsSync(chapterInfo) && readFileSync(chapterInfo, "utf8") === infoBefore && !(await campaignDirty()), 10000)
      .catch(async () => fail(`one undo of Replace map didn't put the first map back (${existsSync(chapterInfo) && readFileSync(chapterInfo, "utf8") === infoBefore ? "the files are back" : "the files aren't back"}, the campaign ${await campaignDirty() ? "is" : "isn't"} changed)`));
    if (!existsSync(lacking) || readFileSync(lacking, "utf8") !== "mine") fail("undo of Replace map didn't bring back the file the new map lacks");
    await page.evaluate(`w3.commands.execute("workbench.redo")`);
    await until("the second map again", async () => width() === twoWidth && (await campaignDirty()), 10000).catch(() => fail("redo of Replace map didn't bring the second map back"));
    // Undo pressed twice at once: the second (Add map's step, no files) waits for the first's file moves instead of
    // being dropped. The end (the first map, no button, the campaign changed against its save) is neither the start
    // nor the state after one undo. Redo twice at once then brings the button and the second map back, in order.
    const campRows = () => page.evaluate(`document.querySelectorAll(".camp-editor:not([hidden]) tr.camp-row").length`);
    await page.evaluate(`window.__errors.length = 0`);
    await page.evaluate(`(() => { for (const c of ["workbench.undo", "workbench.undo"]) void w3.commands.execute(c); })()`);
    await until("both undos done", async () => existsSync(chapterInfo) && readFileSync(chapterInfo, "utf8") === infoBefore && (await campRows()) === 0 && (await campaignDirty()), 10000)
      .catch(async () => fail(`undo pressed twice at once during Replace map's file moves left the chapter's playable width ${width()}, ${await campRows()} buttons, the campaign ${await campaignDirty() ? "changed" : "as saved"}`));
    await page.evaluate(`(() => { for (const c of ["workbench.redo", "workbench.redo"]) void w3.commands.execute(c); })()`);
    await until("both redos done", async () => width() === twoWidth && (await campRows()) === 1 && (await campaignDirty()), 10000)
      .catch(async () => fail(`redo pressed twice at once left the chapter's playable width ${width()} (the second map's is ${twoWidth}), ${await campRows()} buttons`));
    const campErrors = await page.evaluate(`window.__errors.slice()`);
    if (campErrors.length) fail(`undo and redo of Replace map pressed at once showed ${lit(campErrors)}`);
    // Remove Button, answered "and map": both go in one step; undo brings both back.
    await page.evaluate(`w3.window.showWarning = async (m) => (/Remove the map from the campaign too/.test(m) ? "Remove button and map" : undefined)`);
    // The redos above are done as far as the screen shows, their file moves may not be: a Remove pressed meanwhile is
    // refused ("still being done", nothing changed), so it is pressed again every few seconds until the button is gone.
    let lastPress = 0;
    await until("the button to go", async () => {
      if (!(await page.evaluate(`!!document.querySelector(".camp-editor:not([hidden]) tr.camp-row")`))) return true;
      if (Date.now() - lastPress < 4000) return false;
      lastPress = Date.now();
      await page.evaluate(`document.querySelector("tr.camp-row")?.click()`);
      await soon(() => page.evaluate(`!!document.querySelector("tr.camp-row.active") && document.querySelector(".camp-remove-button")?.disabled === false`), 5000);
      await page.evaluate(`document.querySelector(".camp-remove-button")?.click()`);
      return false;
    }, 60000).catch(() => fail("Remove button, answered with the map, left the button"));
    await until("the map to go", () => !existsSync(join(camp, "maps", "One.w3x")), 10000).catch(() => fail("Remove button, answered with the map, left maps/One.w3x"));
    if (!(await savedCampaign("no button and no map saved", (f) => !f.chapters.length && !f.mapOrder.length))) fail(`after Remove button and map the campaign has ${lit([w3f().chapters, w3f().mapOrder])}`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await until("the map back", () => existsSync(chapterInfo), 10000).catch(() => fail("one undo of Remove button and map didn't bring the map back"));
    if (!(await savedCampaign("the button and the map back", (f) => f.chapters.length === 1 && f.mapOrder.length === 1))) fail(`after the undo the campaign has ${w3f().chapters.length} buttons and ${w3f().mapOrder.length} maps in order`);
    // Remove map while a button opens it: asked, the map goes, the button stays; undo brings it back.
    const rm = await run("w3.campaign.removeMap", "One.w3x");
    if (rm.e) fail(`Remove map: ${rm.e}`);
    if (existsSync(join(camp, "maps", "One.w3x"))) fail("Remove map left maps/One.w3x");
    if (!(await savedCampaign("the button without its map saved", (f) => f.chapters.length === 1 && f.mapOrder.length === 0))) fail(`after Remove map the campaign has ${w3f().chapters.length} buttons and ${w3f().mapOrder.length} maps in order`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await until("the map back again", () => existsSync(chapterInfo), 10000).catch(() => fail("one undo of Remove map didn't bring the map back"));
    if (!(await savedCampaign("the map back in order", (f) => f.chapters.length === 1 && f.mapOrder.length === 1))) fail(`after undoing Remove map the campaign has ${w3f().chapters.length} buttons and ${w3f().mapOrder.length} maps in order`);
    // The campaign builds, with its chapter.
    const w3n = join(dir, "campaign-maps.w3n");
    const packed = spawnSync(cli, ["pack", camp, ...fixtureTriggerData(camp), "-o", w3n], { encoding: "utf8" });
    if (packed.status !== 0) fail(`the campaign doesn't pack: ${packed.stderr}`);
    else if (!spawnSync(cli, ["ls", w3n], { encoding: "utf8" }).stdout.includes("One.w3x")) fail("the packed campaign has no One.w3x");
    // build/campaign-maps: kept while Ctrl+Z can bring a map back (also after a save), gone once the editor is closed and
    // opened again; a folder an earlier session left goes then too. Control: a file elsewhere in build/ stays.
    {
      const hold = join(camp, "build", "campaign-maps"), stale = join(hold, "1-1", "Stale.w3m"), other = join(camp, "build", "keep.txt");
      mkdirSync(join(hold, "1-1"), { recursive: true });
      writeFileSync(stale, "old");
      writeFileSync(other, "mine");
      const held = () => (existsSync(hold) ? readdirSync(hold) : []).filter((n) => n !== "1-1");
      const rm2 = await run("w3.campaign.removeMap", "One.w3x");
      if (rm2.e) fail(`Remove map (hold): ${rm2.e}`);
      else if (!held().length) fail("Remove map left nothing in build/campaign-maps to undo from");
      await savedCampaign("the map removed, saved", (f) => f.mapOrder.length === 0);
      await settled(page);
      if (!held().length) fail("a save let go of the removed map while Ctrl+Z can still bring it back");
      await page.evaluate(`w3.editors.closeAll()`);
      await run("w3.campaign.open");
      if (!(await until("build/campaign-maps cleaned", () => existsSync(hold) ? readdirSync(hold).length === 0 && !existsSync(stale) : true, 15000).then(() => true, () => false))) fail(`reopening the campaign left ${lit(existsSync(hold) ? readdirSync(hold) : [])} in build/campaign-maps`);
      if (!existsSync(other)) fail("cleaning build/campaign-maps removed another file of build/");
    }
  } finally {
    await page.evaluate(`(() => { const k = window.__extrasKept; if (!k) return; w3.window.pickFile = k.pick; w3.window.pickSaveFile = k.save; w3.window.inputBox = k.input; w3.window.askDelete = k.ask;
      w3.window.showWarning = k.warn; w3.window.confirm = k.confirm; w3.window.showError = k.error; HTMLMediaElement.prototype.play = k.play; delete navigator.clipboard; })()`).catch(() => {});
    await page.evaluate(`w3.settings.set("objectEditor.allowNegativeReals", undefined)`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The World Editor's smaller items, through the app's own commands, keys and menus: a map saved as a folder imported
 *  as a project; Reset Standard Objects to Defaults in the Object Editor (asked, one undo step); the Trigger Editor's
 *  toolbar inside its column; Category is Comment (checked in the menu while on; the trigger stays in war3map.j, as the
 *  World Editor's save keeps it), Reset Triggers (asked, one undo step) and Adjust Map String IDs (refused in a person's
 *  words while the triggers are unsaved; war3map.wts and the references, one undo); Select Next / Previous in List
 *  (Ctrl+Tab, Ctrl+Shift+Tab) and Move Down in List on the Regions tab; the minimap panel (a click moves the camera, the view's outline is drawn); Calculate Shadows (a second
 *  run changes nothing). */
async function niceToHaves(page, found) {
  try {
  const fail = (what) => found.push(`nice-to-haves: ${what}`);
  const dir = join(work, "nice");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const run = (id, ...args) => page.evaluate(`w3.commands.execute(${lit(id)}, ...${lit(args)}).then((r) => ({ r }), (e) => ({ e: String(e) }))`);
  await page.evaluate(`(() => {
    window.__niceKept = { confirm: w3.window.confirm, folder: w3.window.pickFolder, input: w3.window.inputBox };
    window.__asked = [];
    w3.window.confirm = async (m) => { window.__asked.push(m); return true; };
  })()`);
  const asked = () => page.evaluate(`window.__asked.splice(0)`);
  try {
    // ---- Import Map Folder: the fixture's map, its files loose in a folder, becomes the fixture's project -----------------
    const packed = join(dir, "mini.w3x"), folder = join(dir, "Mini Folder.w3x");
    if (spawnSync(cli, ["pack", FIXTURE, "--keep-objects", ...fixtureTriggerData(FIXTURE), "-o", packed]).status !== 0) throw new Error("the CLI can't pack the fixture");
    const names = spawnSync(cli, ["ls", packed], { encoding: "utf8" }).stdout.split(/\r?\n/).slice(1).filter((l) => l && !l.startsWith("file data")).map((l) => l.trim().split(/\s+/)[3]);
    for (const name of names) {
      const file = join(folder, ...name.split("\\"));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, spawnSync(cli, ["cat", packed, name]).stdout);
    }
    await page.evaluate(`(() => { w3.window.pickFolder = async () => ${lit(dir)}; w3.window.inputBox = async () => "from-folder"; })()`);
    const imported = await run("w3.project.importMapFolder", folder);
    if (imported.e) fail(`Import Map Folder: ${imported.e}`);
    await until("the folder's project", () => page.evaluate(`w3.workspace.project()?.root?.endsWith("from-folder") ?? false`), 20000).catch(() => fail("Import Map Folder didn't open the project"));
    // The triggers compare by what they pack to: the folder's project keeps them as an import does (or raw).
    const fromFolder = triggersAsPacked(join(dir, "from-folder"));
    const fixtureFiles = triggersAsPacked(FIXTURE);
    // The import writes the split terrain layout: its flat and derived files compare as the app reads them.
    for (const [f, h] of fixtureFiles) {
      const got = fromFolder.get(f) ?? mapHash(join(dir, "from-folder", "map", f));
      if (got !== h) fail(`the folder's project has ${f} ${got !== undefined ? "different" : "missing"}`);
    }
    await page.evaluate(`(() => { const k = window.__niceKept; w3.window.pickFolder = k.folder; w3.window.inputBox = k.input; })()`);

    const k = await heightKit(page, "Nice");
    // heightKit answers questions itself: here they're recorded too.
    await page.evaluate(`w3.window.confirm = async (m) => { window.__asked.push(m); return true; }`);
    // ---- Object Editor: Reset Standard Units to Defaults ---------------------------------------------------------------------
    // A changed footman and a custom knight-to-be: the reset takes the first, the second stays.
    const w3uText = JSON.stringify({ format: "w3proj.objects/1", version: 3,
      original: [{ base: "hfoo", end: "hfoo", mods: [{ field: "ua1p", type: "string", value: "ground,enemies" }] }],
      custom: [{ base: "hfoo", id: "h000", end: "h000", mods: [{ field: "unam", type: "string", value: "Nice Footman" }] }] }, null, 2);
    await page.evaluate(`(async () => { await w3.workspace.writeText("map/war3map.w3u.json", ${lit(w3uText)}); await w3.workspace.refresh(); })()`);
    const reset = await run("w3.objectEditor.resetAllStandard", "w3u");
    if (reset.e || reset.r !== true) fail(`Reset Standard Units: ${reset.e ?? JSON.stringify(reset.r)}`);
    if (!(await asked()).some((m) => /reset all standard units to the default settings/.test(m))) fail("Reset Standard Units didn't ask first");
    if (!(await page.evaluate(`w3.editors.isDirty("map/war3map.w3u.json")`))) fail("after Reset Standard Units the Object Editor isn't unsaved");
    await k.save();
    let units = k.read("war3map.w3u.json");
    if (units.original.length !== 0 || units.custom.length !== JSON.parse(w3uText).custom.length) fail(`after Reset Standard Units the file has ${units.original.length} standard and ${units.custom.length} custom objects`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await k.save();
    units = k.read("war3map.w3u.json");
    if (units.original.length !== 1 || units.original[0].base !== "hfoo") fail(`one undo of Reset Standard Units left ${lit(units.original)}`);
    await page.evaluate(`w3.editors.closeAll()`);

    // ---- Trigger Editor: Category is Comment, Reset Triggers --------------------------------------------------------------
    await k.tool("create_script_trigger", { name: "Nice Extra", script: "" });
    await run("w3.triggers.open");
    await until("the trigger tree", () => page.evaluate(`document.querySelectorAll(".trig-row.trig-cat").length > 0`), 20000);
    // The left column's toolbar (New…, ↑, ↓, Delete, ⋯) stays inside the column, and at its narrowest (180 px, the sash's
    // minimum) takes two lines at most.
    const toolbarAt = (width) => page.evaluate(`(async () => {
      const treeEl = document.querySelector(".trig-tree"); if (!treeEl) return "no tree";
      if (${width}) treeEl.parentElement.style.setProperty("--trig-tree-width", "${width}px");
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const tree = treeEl.getBoundingClientRect(), items = [...document.querySelectorAll(".trig-toolbar > *")];
      return { width: Math.round(tree.width), spill: items.filter((b) => b.getBoundingClientRect().right > tree.right + 0.5).map((b) => b.textContent),
        lines: new Set(items.map((b) => Math.round(b.getBoundingClientRect().top))).size, items: items.length };
    })()`);
    const spill = await toolbarAt(0);
    if (spill === "no tree" || spill.spill.length) fail(`the Trigger Editor's toolbar runs out of its column: ${lit(spill)}`);
    const narrow = await toolbarAt(180);
    if (narrow === "no tree" || narrow.width !== 180 || narrow.items < 5) fail(`the trigger tree at 180 px: ${lit(narrow)} (control)`);
    else {
      if (narrow.spill.length) fail(`at 180 px the Trigger Editor's toolbar runs out of its column: ${lit(narrow.spill)}`);
      if (narrow.lines > 2) fail(`at 180 px the Trigger Editor's toolbar takes ${narrow.lines} lines`);
    }
    await page.evaluate(`document.querySelector(".trig-tree")?.parentElement.style.removeProperty("--trig-tree-width")`);
    // Its ⋯ has Export… and Import….
    await page.evaluate(`document.querySelector(".trig-toolbar .trig-more")?.click()`);
    const more = await page.evaluate(`[...document.querySelectorAll(".context-menu-item")].map((e) => e.textContent)`);
    if (!more.includes("Export…") || !more.includes("Import…")) fail(`the trigger toolbar's ⋯ offers ${lit(more)}`);
    await page.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await until("the ⋯ menu closed", () => page.evaluate(`!document.querySelector(".context-menu")`), 5000).catch(() => fail("Escape didn't close the trigger toolbar's ⋯ menu"));
    const menued = await page.evaluate(`(() => { const r = [...document.querySelectorAll(".trig-row.trig-cat")].find((e) => e.textContent.includes("Initialization"));
      if (!r) return false; r.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 80 })); return true; })()`);
    if (!menued) fail("no Initialization category in the trigger tree");
    /** The Category is Comment entry of the open menu: whether it says on (aria-checked) and draws the check mark. */
    const commentEntry = () => page.evaluate(`(() => { const e = [...document.querySelectorAll(".context-menu-item")].find((x) => x.textContent.startsWith("Category is Comment"));
      if (!e) return null;
      // Where each row's label begins: the same in every row, the on/off entry's whether on or off.
      const starts = [...document.querySelectorAll(".context-menu-item")].map((x) => { const r = document.createRange(); r.selectNodeContents(x.firstChild); return Math.round(r.getBoundingClientRect().left); });
      return { checked: e.getAttribute("aria-checked"), mark: getComputedStyle(e, "::before").content, aligned: new Set(starts).size === 1 }; })()`);
    await until("the Category is Comment item", () => page.evaluate(`[...document.querySelectorAll(".context-menu-item")].some((e) => e.textContent.startsWith("Category is Comment"))`), 5000)
      .then(async () => {
        const off = await commentEntry();
        if (off?.checked !== "false" || /✓/.test(off?.mark ?? "") || !off.aligned) fail(`Category is Comment on an ordinary category shows ${lit(off)}`);
        await page.evaluate(`[...document.querySelectorAll(".context-menu-item")].find((e) => e.textContent.startsWith("Category is Comment")).click()`);
      }, () => fail("the category's menu has no Category is Comment"));
    await soon(() => page.evaluate(`!!document.querySelector(".trig-row.trig-cat-comment")`), 5000);
    if (!(await page.evaluate(`!!document.querySelector(".trig-row.trig-cat-comment")`))) fail("the comment category isn't shown as one");
    // Its menu again: the entry is checked now.
    await page.evaluate(`(() => { const r = [...document.querySelectorAll(".trig-row.trig-cat")].find((e) => e.textContent.includes("Initialization"));
      r?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 80, clientY: 80 })); })()`);
    await soon(async () => (await commentEntry()) !== null, 5000);
    const on = await commentEntry();
    if (on?.checked !== "true" || !/✓/.test(on?.mark ?? "") || !on.aligned) fail(`Category is Comment on a comment category shows ${lit(on)}`);
    await page.evaluate(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    // Unsaved triggers: Adjust Map String IDs refuses in words for the person; an AI tool hears to ask the user.
    const refusedForPerson = await run("w3.triggers.adjustStringIds", [[1, 10]]);
    if (!/unsaved changes/.test(refusedForPerson.e ?? "") || /Ask the user/.test(refusedForPerson.e ?? "")) fail(`Adjust Map String IDs with unsaved triggers: ${lit(refusedForPerson)}`);
    const refusedForAi = await k.tool("create_script_trigger", { name: "Nice Refused", script: "" }).then(() => null, (e) => e.message);
    if (!/Ask the user to save or discard/.test(refusedForAi ?? "")) fail(`an AI tool with unsaved triggers was told ${lit(refusedForAi)}`);
    await k.save();
    await page.evaluate(`w3.commands.execute("w3.script.settle")`).catch(() => {});
    const cat = k.triggers().file.items.find((i) => i.type === 4 && i.name === "Initialization");
    if (cat?.isComment !== 1) fail(`Category is Comment saved ${lit(cat)}`);
    if (!/InitTrig_Melee_Initialization/.test(readFileSync(scriptOnDisk(k.root), "utf8"))) fail("a trigger in a comment category left war3map.j (the World Editor keeps it)");
    /** The caret of the tree's Initialization category: "▸" closed, "▾" open. */
    const initCaret = () => page.evaluate(`[...document.querySelectorAll(".trig-tree-rows .trig-label")].find((e) => e.textContent === "Initialization")?.parentElement.querySelector(".trig-caret")?.textContent ?? null`);
    const toggleInit = () => page.evaluate(`[...document.querySelectorAll(".trig-tree-rows .trig-label")].find((e) => e.textContent === "Initialization")?.parentElement.querySelector(".trig-caret")?.click()`);
    const initExpanded = () => k.triggers().file.items.find((i) => i.type === 4 && i.name === "Initialization")?.expanded;
    const wtgDirty = () => page.evaluate(`w3.editors.isDirty("map/triggers")`);
    // Opening or closing a category is saved (the World Editor's `expanded`): unsaved, but not an undo step of its own.
    if (await initCaret() !== "▸" || initExpanded() !== 0) fail(`a new map's Initialization shows ${await initCaret()}, saved ${initExpanded()} (collapsed)`);
    await toggleInit();
    if (await initCaret() !== "▾") fail(`a click on the caret left Initialization ${await initCaret()}`);
    if (!(await wtgDirty())) fail("opening a category left the Trigger Editor saved (it's kept in the file)");
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await soon(() => page.evaluate(`!document.querySelector(".trig-row.trig-cat-comment")`), 5000);
    if (await page.evaluate(`!!document.querySelector(".trig-row.trig-cat-comment")`)) fail("undo after opening a category took that instead of Category is Comment");
    if (await initCaret() !== "▾") fail(`undo of Category is Comment closed the category opened after it (${await initCaret()})`);
    await page.evaluate(`w3.commands.execute("workbench.redo")`);
    await k.save();
    if (initExpanded() !== 1 || k.triggers().file.items.find((i) => i.type === 4 && i.name === "Initialization")?.isComment !== 1) fail(`opened Initialization saved ${lit(k.triggers().file.items.find((i) => i.type === 4 && i.name === "Initialization"))}`);
    if (await wtgDirty()) fail("the Trigger Editor is unsaved after saving an opened category");
    // Collapse, save, reopen: still collapsed.
    await toggleInit();
    await k.save();
    if (initExpanded() !== 0) fail(`collapsed Initialization saved expanded ${initExpanded()}`);
    await page.evaluate(`w3.editors.closeAll()`);
    await run("w3.triggers.open");
    await until("the trigger tree after reopening", () => page.evaluate(`document.querySelectorAll(".trig-row.trig-cat").length > 0`), 20000);
    if (await initCaret() !== "▸") fail(`collapsed, saved and reopened, Initialization shows ${await initCaret()}`);
    const before = k.triggers().file;
    // A new map's Initialization is saved collapsed (the control); Reset Triggers saves it expanded, and the tree follows.
    if (await initCaret() !== "▸") fail(`a new map's Initialization shows ${await initCaret()} (saved collapsed)`);
    const resetT = await run("w3.triggers.reset");
    if (resetT.e || resetT.r !== true) fail(`Reset Triggers: ${resetT.e ?? JSON.stringify(resetT.r)}`);
    if (!(await asked()).some((m) => /Clear all triggers and reset to default/.test(m))) fail("Reset Triggers didn't ask first");
    if (await initCaret() !== "▾") fail(`after Reset Triggers Initialization shows ${await initCaret()} (the reset saves it expanded)`);
    await k.save();
    const after = k.triggers().file;
    if (after.items.find((i) => i.type === 4 && i.name === "Initialization")?.expanded !== 1) fail("Reset Triggers didn't save Initialization expanded");
    const names2 = (f) => f.items.filter((i) => i.type === 8 || i.type === 32).map((i) => i.name);
    if (JSON.stringify(names2(after)) !== JSON.stringify(["Melee Initialization"])) fail(`after Reset Triggers: ${names2(after).join(", ")}`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    // The tree follows the file put back, and forth.
    if (await initCaret() !== "▸") fail(`undo of Reset Triggers shows Initialization ${await initCaret()} (it was collapsed)`);
    await page.evaluate(`w3.commands.execute("workbench.redo")`);
    if (await initCaret() !== "▾") fail(`redo of Reset Triggers shows Initialization ${await initCaret()}`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await k.save();
    if (JSON.stringify(names2(k.triggers().file)) !== JSON.stringify(names2(before))) fail(`one undo of Reset Triggers gave ${names2(k.triggers().file).join(", ")}`);
    if (initExpanded() !== 0) fail(`undone Reset Triggers saved Initialization expanded ${initExpanded()}`);
    // Reset again, save and reopen: the saved expanded Initialization opens expanded.
    await run("w3.triggers.reset");
    await k.save();
    await page.evaluate(`w3.editors.closeAll()`);
    await run("w3.triggers.open");
    await until("the trigger tree after reopening", () => page.evaluate(`document.querySelectorAll(".trig-row.trig-cat").length > 0`), 20000);
    if (await initCaret() !== "▾") fail(`reopened after Reset Triggers, Initialization shows ${await initCaret()}`);
    // Ctrl+S right after typing (within the code editor's pause before it commits, and in a text box that commits when
    // it loses the focus): the save has the text and leaves the tab saved. It used to save without it and stay unsaved.
    const savedHeader = () => k.triggers().custom.header ?? "";
    await k.hands.click(".trig-row.trig-map");
    await until("the map header's code editor", () => page.evaluate(`!!document.querySelector(".trig-code .cm-content")`), 10000)
      .then(async () => {
        await k.hands.click(".trig-code .cm-content");
        await k.hands.chord("Ctrl+End");
        await k.hands.type("// nice typed header");
        await k.hands.chord("Ctrl+S");
        await until("the typed header saved", () => savedHeader().includes("// nice typed header"), 5000)
          .catch(() => fail("Ctrl+S right after typing in the map header saved without the typed text"));
        // The code editor's pause before it commits ended now (settled() flushes the editors): a late commit that
        // marked the tab unsaved again would show.
        await settled(page);
        if (await wtgDirty()) fail("Ctrl+S right after typing in the map header left the Trigger Editor unsaved");
      }, () => fail("the map header shows no code editor"));
    await k.hands.click(".trig-row.trig-gui", "Melee Initialization");
    await until("the trigger's comment box", () => page.evaluate(`!!document.querySelector(".trig-desc-edit")`), 10000)
      .then(async () => {
        await k.hands.click(".trig-desc-edit");
        await k.hands.chord("Ctrl+End");
        await k.hands.type(" nice typed comment");
        await k.hands.chord("Ctrl+S");
        await until("the typed comment saved", () => k.triggers().file.items.some((i) => i.name === "Melee Initialization" && i.description?.endsWith(" nice typed comment")), 5000)
          .catch(() => fail("Ctrl+S right after typing a trigger's comment saved without the typed text"));
        await settled(page);
        if (await wtgDirty()) fail("Ctrl+S right after typing a trigger's comment left the Trigger Editor unsaved");
      }, () => fail("Melee Initialization shows no comment box"));
    // Only a folded category unsaved: Adjust Map String IDs (and so every action that refuses on unsaved changes) saves it
    // first and goes on; with a real edit besides, it refuses as before.
    await settled(page);
    const triggerFilesNow = () => JSON.stringify([...snapshot(join(k.root, "map", "triggers"))]);
    const foldedBefore = initExpanded();
    await toggleInit();
    if (!(await wtgDirty())) fail("folding a category left the Trigger Editor saved (control)");
    await page.evaluate(`w3.commands.execute("w3.script.settle")`).catch(() => {});
    const foldAdjust = await run("w3.triggers.adjustStringIds", [[1, 10]]);
    if (foldAdjust.e || foldAdjust.r !== 1) fail(`Adjust Map String IDs with only a folded category unsaved: ${foldAdjust.e ?? JSON.stringify(foldAdjust.r)}`);
    if (initExpanded() === foldedBefore) fail("Adjust Map String IDs didn't save the folded category first");
    if (await wtgDirty()) fail("after Adjust Map String IDs the folded category is still unsaved");
    // Byte-identical to saving by hand: the same fold, put back and forth and saved by hand.
    const foldBytes = triggerFilesNow();
    await toggleInit();
    await toggleInit();
    await k.save();
    if (triggerFilesNow() !== foldBytes) fail("the fold saved before Adjust differs from the same fold saved by hand");
    await page.evaluate(`w3.commands.execute("w3.mcp.undo")`);
    await settled(page);
    // A real edit besides the fold: it refuses, and the fold stays unsaved.
    await toggleInit();
    const editT = await run("w3.triggers.reset");
    if (editT.e) fail(`Reset Triggers (edit besides the fold): ${editT.e}`);
    const refusedBoth = await run("w3.triggers.adjustStringIds", [[1, 10]]);
    if (!/unsaved changes/.test(refusedBoth.e ?? "")) fail(`Adjust Map String IDs with an edit and a fold unsaved: ${lit(refusedBoth)}`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await k.save();
    await page.evaluate(`w3.editors.closeAll()`);

    // ---- Adjust Map String IDs: string 1 becomes 10, its references follow; undo puts every file back ---------------------
    await page.evaluate(`w3.commands.execute("w3.script.settle")`).catch(() => {});
    const mapDir = join(k.root, "map"), files0 = snapshot(mapDir);
    const adjusted = await run("w3.triggers.adjustStringIds", [[1, 10]]);
    if (adjusted.e || adjusted.r !== 1) fail(`Adjust Map String IDs: ${adjusted.e ?? JSON.stringify(adjusted.r)}`);
    const wts = readFileSync(join(mapDir, "war3map.wts"), "utf8"), w3iText = readFileSync(join(mapDir, "war3map.w3i.json"), "utf8");
    if (!/STRING 10\r?\n/.test(wts) || /STRING 1\r?\n/.test(wts)) fail(`after Adjust the string table is ${lit(wts.slice(0, 120))}`);
    if (!w3iText.includes("TRIGSTR_010") || w3iText.includes("TRIGSTR_001")) fail("after Adjust war3map.w3i still names TRIGSTR_001");
    await page.evaluate(`w3.commands.execute("w3.mcp.undo")`);
    await settled(page);
    const files1 = snapshot(mapDir);
    for (const [f, h] of files0) if (files1.get(f) !== h) fail(`the undo of Adjust Map String IDs left ${f} changed`);
    // Ctrl+Z takes it back as well, as the newest action, from inside an editor (EditorService.offerUndo): here the
    // Trigger Editor, whose own history starts after it. A key, not a command.
    const again = await run("w3.triggers.adjustStringIds", [[1, 10]]);
    if (again.e || again.r !== 1) fail(`Adjust Map String IDs again: ${again.e ?? JSON.stringify(again.r)}`);
    await page.evaluate(`w3.commands.execute("w3.triggers.open")`);
    await until("the trigger tree after Adjust", () => page.evaluate(`!!document.querySelector(".editor-pane:not([hidden]) .trig-tree-rows .trig-label")`), 20000)
      .catch(() => fail("the Trigger Editor didn't open after Adjust Map String IDs"));
    await settled(page);
    if (snapshot(mapDir).get("war3map.wts") === files0.get("war3map.wts")) fail("the second Adjust left war3map.wts as it was (control)");
    await k.hands.click(".editor-pane:not([hidden]) .trig-tree-rows");
    await k.hands.chord("Ctrl+Z");
    const restored = () => { const now = snapshot(mapDir); return [...files0].every(([f, h]) => now.get(f) === h); };
    await until("Ctrl+Z took Adjust Map String IDs back", async () => restored(), 15000)
      .catch(() => fail(`Ctrl+Z in the Trigger Editor didn't take Adjust Map String IDs back: ${[...files0].filter(([f, h]) => snapshot(mapDir).get(f) !== h).map(([f]) => f).join(", ")}`));
    await settled(page);
    // Once: the next Ctrl+Z is the editor's own again (nothing in it), the files stay.
    await k.hands.chord("Ctrl+Z");
    await settled(page);
    if (!restored()) fail("a second Ctrl+Z after taking Adjust back changed the map's files");
    await page.evaluate(`w3.editors.closeAll()`);

    // ---- Adjust Map String IDs and the languages' tables (_Locales): they follow, their own numbers aren't given away ---
    // A German table (LF, no BOM) with string 1 and a German-only 40, a French one (CRLF) with none of the moved numbers.
    // 1 onto 40 is refused, nothing written; 1 onto 41 renumbers war3map.wts and the German table (its header's digits
    // only), leaves the French one byte for byte, and one undo puts all of it back. An Italian table is one file whose
    // name escapes the archive name's `/` (map/_Locales%2FitIT.w3mod%2Fwar3map.wts, as Blizzard's maps unpack theirs):
    // its own 42 isn't given away either, and its 1 follows to 41 as the German one does.
    const itFile = join(mapDir, "_Locales%2FitIT.w3mod%2Fwar3map.wts");
    if (existsSync(join(mapDir, "_Locales")) || existsSync(itFile)) fail("the map has languages' tables of its own: the _Locales step would change them (control)");
    else {
      const deFile = join(mapDir, "_Locales", "deDE.w3mod", "war3map.wts"), frFile = join(mapDir, "_Locales", "frFR.w3mod", "war3map.wts");
      const de = "STRING 1\n{\nDeutsch eins\n}\n\nSTRING 40\n{\nnur deutsch\n}\n", fr = "STRING 2\r\n{\r\nFrançais deux\r\n}\r\n";
      const it = "STRING 1\r\n{\r\nItaliano uno\r\n}\r\n\r\nSTRING 42\r\n{\r\nsolo italiano\r\n}\r\n";
      try {
        if (!/STRING 0*1\r?\n/.test(readFileSync(join(mapDir, "war3map.wts"), "utf8"))) fail("war3map.wts has no string 1 for the languages' step (control)");
        for (const [f, t] of [[deFile, de], [frFile, fr], [itFile, it]]) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, t); }
        await page.evaluate(`w3.workspace.refresh()`);
        await settled(page);
        // A language's raw map file that refers to a string (the game reads it in place of the map's) can't be renumbered:
        // refused, naming it, nothing written.
        const rawInfo = join(mapDir, "_Locales", "deDE.w3mod", "war3map.w3i");
        writeFileSync(rawInfo, Buffer.from("\x1c\0\0\0TRIGSTR_001\0", "latin1"));
        await page.evaluate(`w3.workspace.refresh()`);
        await settled(page);
        const withRaw = snapshot(mapDir);
        const onRaw = await run("w3.triggers.adjustStringIds", [[1, 41]]);
        if (!/_Locales\/deDE\.w3mod\/war3map\.w3i is kept raw and refers to strings/.test(onRaw.e ?? "")) fail(`Adjust with a language's raw war3map.w3i naming string 1: ${lit(onRaw)}`);
        for (const [f, h] of snapshot(mapDir)) if (withRaw.get(f) !== h) fail(`the refused Adjust (a language's raw file) changed ${f}`);
        rmSync(rawInfo);
        await page.evaluate(`w3.workspace.refresh()`);
        await settled(page);
        const held = snapshot(mapDir);
        const onGerman = await run("w3.triggers.adjustStringIds", [[1, 40]]);
        if (!/String 40 is in map\/_Locales\/deDE\.w3mod\/war3map\.wts but not in war3map\.wts/.test(onGerman.e ?? "")) fail(`Adjust onto a German-only number: ${lit(onGerman)}`);
        for (const [f, h] of snapshot(mapDir)) if (held.get(f) !== h) fail(`the refused Adjust onto a German-only number changed ${f}`);
        const onItalian = await run("w3.triggers.adjustStringIds", [[1, 42]]);
        if (!/String 42 is in map\/_Locales%2FitIT\.w3mod%2Fwar3map\.wts but not in war3map\.wts/.test(onItalian.e ?? "")) fail(`Adjust onto a number only the escaped Italian table has: ${lit(onItalian)}`);
        for (const [f, h] of snapshot(mapDir)) if (held.get(f) !== h) fail(`the refused Adjust onto an Italian-only number changed ${f}`);
        const moved = await run("w3.triggers.adjustStringIds", [[1, 41]]);
        if (moved.e || moved.r !== 1) fail(`Adjust Map String IDs with languages' tables: ${moved.e ?? JSON.stringify(moved.r)}`);
        await settled(page);
        const main = readFileSync(join(mapDir, "war3map.wts"), "utf8");
        if (!/STRING 0*41\r?\n/.test(main) || /STRING 0*1\r?\n/.test(main)) fail("Adjust didn't move war3map.wts's string 1 to 41 (control)");
        if (readFileSync(deFile, "utf8") !== de.replace("STRING 1\n", "STRING 41\n")) fail(`the German table after Adjust: ${lit(readFileSync(deFile, "utf8"))}`);
        if (readFileSync(itFile, "utf8") !== it.replace("STRING 1\r\n", "STRING 41\r\n")) fail(`the escaped Italian table after Adjust: ${lit(readFileSync(itFile, "utf8"))}`);
        if (readFileSync(frFile, "utf8") !== fr) fail("Adjust changed the French table, which has none of the moved numbers");
        await page.evaluate(`w3.commands.execute("w3.mcp.undo")`);
        await settled(page);
        for (const [f, h] of snapshot(mapDir)) if (held.get(f) !== h) fail(`the undo of Adjust with languages' tables left ${f} changed`);
      } finally {
        rmSync(join(mapDir, "_Locales"), { recursive: true, force: true });
        rmSync(itFile, { force: true });
        await page.evaluate(`w3.workspace.refresh()`);
        await settled(page);
      }
    }

    // ---- Adjust Map String IDs with the Object Editor as the other editor of war3map.wts ------------------------------------
    // A unit's name is string 7. Adjust refuses while the Object Editor holds an unsaved name; with it saved, the string
    // moves to 20 with its reference, the Object Editor opens again on 20, and its next save writes there: no string lost,
    // none left behind, no reference dangling. A number a drop recorded (.w3proj/pruned-strings.json) isn't given away.
    {
      const wtsFile = join(mapDir, "war3map.wts"), recordFile = join(k.root, ".w3proj", "pruned-strings.json");
      const unitFiles = ["war3map.w3u.json", "war3mapSkin.w3u.json"];
      const keep = { wts: readFileSync(wtsFile, "utf8"), units: unitFiles.map((f) => (existsSync(join(mapDir, f)) ? readFileSync(join(mapDir, f), "utf8") : null)) };
      const strings = () => { const t = readFileSync(wtsFile, "utf8"); return new Map([...t.matchAll(/STRING (\d+)\r?\n\{\r?\n([^}]*?)\r?\n\}/g)].map((m) => [Number(m[1]), m[2]])); };
      const before = strings();
      const eol = keep.wts.includes("\r\n") ? "\r\n" : "\n";
      await page.evaluate(`w3.workspace.writeText("map/war3map.wts", ${lit(`${keep.wts.replace(/(\r?\n)*$/, "")}${eol}${eol}STRING 7${eol}{${eol}Nice Unit${eol}}${eol}`)})`);
      const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
      await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "unam", value: "TRIGSTR_007" }] });
      // The name is a Skin field: in a new map it is kept in war3mapSkin.w3u.
      const unam = () => ["war3map.w3u.json", "war3mapSkin.w3u.json"].map((f) => { try { return k.read(f).custom.find((o) => o.id === unit)?.mods?.find((m) => m.field === "unam")?.value; } catch { return undefined; } }).find((v) => v !== undefined);
      if (unam() !== "TRIGSTR_007" || strings().get(7) !== "Nice Unit") fail(`the unit's name isn't string 7 (control): ${unam()}, ${lit(strings().get(7))}`);
      const objects = "map/war3map.w3u.json", objectsDirty = () => page.evaluate(`w3.editors.isDirty(${lit(objects)})`);
      const nameInput = ".obj-table .obj-value-cell input:not(.color-tools-picker)";
      /** The Object Editor on the unit, its fields filtered to the name; the name's text. */
      const showName = async () => {
        await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
        await until("the unit's fields", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell").length > 20`), 30000);
        await retype(k.hands, "input.obj-field-search", "unam");
        await until("the name field", () => page.evaluate(`document.querySelectorAll(${lit(nameInput)}).length === 1`), 5000);
        return page.evaluate(`document.querySelector(${lit(nameInput)}).value`);
      };
      try {
        if ((await showName()) !== "Nice Unit") fail(`the Object Editor shows the name as ${lit(await page.evaluate(`document.querySelector(${lit(nameInput)})?.value`))}`);
        await retype(k.hands, nameInput, "Saved Name");
        await k.save();
        if (strings().get(7) !== "Saved Name") fail(`the Object Editor saved string 7 as ${lit(strings().get(7))}`);
        // The Trigger Editor, the second editor of war3map.wts, shows the string in a GUI action's text parameter. The Object
        // Editor saves another text for it: the Trigger Editor shows that without reopening, stays saved and keeps its selection.
        {
          const keptTree = await readTriggerTree(page);
          const triggerFilesNow = () => JSON.stringify([...snapshot(join(mapDir, "triggers"))]);
          const triggerFilesBefore = triggerFilesNow();
          const trigName = "Nice Text";
          try {
            await k.tool("create_script_trigger", { name: trigName, script: "" });
            const ecas = [{ kind: 2, name: "DisplayTextToPlayer", enabled: true, children: [], params: [{ type: 0, value: "PlayerNA" },
              { type: 3, value: "0" }, { type: 3, value: "0" }, { type: 3, value: "TRIGSTR_007" }] }];
            await editTriggerTree(page, `const t = file.items.find((i) => i.name === ${lit(trigName)}); t.isCustom = false; t.ecas = ${lit(ecas)}`);
            await page.evaluate(`w3.workspace.refresh()`);
            await run("w3.triggers.open");
            await until("the trigger's row", () => page.evaluate(`[...document.querySelectorAll(".trig-tree-rows .trig-label")].some((e) => e.textContent.trim() === ${lit(trigName)})`), 20000);
            await k.hands.click(".trig-tree-rows .trig-label", trigName);
            await until("the trigger", () => page.evaluate(`document.querySelector("input.trig-name")?.value === ${lit(trigName)}`), 5000);
            const shown = () => page.evaluate(`document.querySelector(".trig-detail, .trig-editor")?.textContent ?? ""`);
            if (!(await soon(async () => (await shown()).includes("Saved Name"), 5000))) fail("the Trigger Editor doesn't show string 7 in the action (control)");
            else {
              const tab = (p) => `w3.editors.isDirty(${lit(p)})`;
              // The Object Editor's tab still has its field filter: back on it, the name is the one field.
              await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
              await until("the name field", () => page.evaluate(`document.querySelectorAll(${lit(nameInput)}).length === 1`), 10000);
              await retype(k.hands, nameInput, "Seen Elsewhere");
              await k.save();
              if (strings().get(7) !== "Seen Elsewhere") fail(`the Object Editor saved string 7 as ${lit(strings().get(7))} (control)`);
              if (!(await soon(async () => (await shown()).includes("Seen Elsewhere"), 8000))) fail("the Trigger Editor still shows the old text of string 7 after another editor saved it");
              if (await page.evaluate(tab("map/triggers"))) fail("the Trigger Editor is unsaved after it showed a changed string");
              if (await page.evaluate(`document.querySelector("input.trig-name")?.value`) !== trigName) fail("the Trigger Editor lost its selection when a string changed");
              if (triggerFilesNow() === triggerFilesBefore) fail("(control) the trigger files weren't changed by the test");
            }
          } finally {
            await page.evaluate(`w3.editors.closeAll()`);
            await restoreTriggerTree(page, keptTree);
            await page.evaluate(`w3.workspace.writeText("map/war3map.wts", ${lit(keep.wts)})`);
            await page.evaluate(`w3.workspace.refresh()`);
          }
          await page.evaluate(`w3.workspace.writeText("map/war3map.wts", ${lit(`${keep.wts.replace(/(\r?\n)*$/, "")}${eol}${eol}STRING 7${eol}{${eol}Saved Name${eol}}${eol}`)})`);
          await page.evaluate(`w3.workspace.refresh()`);
          await settled(page);
          if ((await showName()) !== "Saved Name") fail("after the Trigger Editor step the Object Editor doesn't show the name again");
        }
        // Unsaved in the Object Editor: refused, nothing written.
        await retype(k.hands, nameInput, "Unsaved Name");
        if (!(await objectsDirty())) fail("a typed name left the Object Editor saved (control)");
        const wtsHeld = readFileSync(wtsFile, "utf8");
        const refusedObjects = await run("w3.triggers.adjustStringIds", [[7, 20]]);
        if (!/unsaved changes/.test(refusedObjects.e ?? "") || !/war3map\.w3u/.test(refusedObjects.e ?? "")) fail(`Adjust Map String IDs with an unsaved name in the Object Editor: ${lit(refusedObjects)}`);
        if (readFileSync(wtsFile, "utf8") !== wtsHeld) fail("the refused Adjust changed war3map.wts");
        await page.evaluate(`w3.commands.execute("workbench.undo")`);
        await settled(page);
        if (await objectsDirty()) fail("undoing the typed name left the Object Editor unsaved");
        // Saved: Adjust moves the string; the Object Editor follows.
        const moved = await run("w3.triggers.adjustStringIds", [[7, 20]]);
        if (moved.e || moved.r !== 1) fail(`Adjust Map String IDs with the Object Editor open and saved: ${moved.e ?? JSON.stringify(moved.r)}`);
        await settled(page);
        const after = strings();
        if (after.has(7) || after.get(20) !== "Saved Name" || unam() !== "TRIGSTR_020") fail(`after Adjust: string 7 ${lit(after.get(7))}, 20 ${lit(after.get(20))}, the unit's name ${unam()}`);
        for (const [n, v] of before) if (after.get(n) !== v) fail(`Adjust with the Object Editor open changed string ${n}: ${lit(after.get(n))}`);
        if ((await showName()) !== "Saved Name") fail("after Adjust the Object Editor doesn't show the name of string 20");
        await retype(k.hands, nameInput, "After Adjust");
        await k.save();
        const last = strings();
        if (last.has(7) || last.get(20) !== "After Adjust" || unam() !== "TRIGSTR_020") fail(`the Object Editor's save after Adjust: string 7 ${lit(last.get(7))}, 20 ${lit(last.get(20))}, the unit's name ${unam()}`);
        for (const [n, v] of before) if (last.get(n) !== v) fail(`the Object Editor's save after Adjust changed string ${n}: ${lit(last.get(n))}`);
        if (await objectsDirty()) fail("the Object Editor's save after Adjust left it unsaved");
        // A recorded drop keeps its number: Adjust refuses to give it to string 20, and the renumbering of all steps over it.
        mkdirSync(dirname(recordFile), { recursive: true });
        writeFileSync(recordFile, JSON.stringify({ format: "w3proj.prunedStrings/1", strings: { 30: "Dropped" } }));
        const wtsKept = readFileSync(wtsFile, "utf8");
        const onRecorded = await run("w3.triggers.adjustStringIds", [[20, 30]]);
        if (!/dropped as unused/.test(onRecorded.e ?? "")) fail(`Adjust onto a recorded drop's number: ${lit(onRecorded)}`);
        if (readFileSync(wtsFile, "utf8") !== wtsKept || unam() !== "TRIGSTR_020") fail("the refused Adjust onto a recorded number changed a file");
        writeFileSync(recordFile, "{ not json");
        const unreadable = await run("w3.triggers.adjustStringIds", [[20, 21]]);
        if (!/pruned-strings\.json/.test(unreadable.e ?? "") || readFileSync(wtsFile, "utf8") !== wtsKept) fail(`Adjust with an unreadable record of drops: ${lit(unreadable)}`);
      } finally {
        rmSync(recordFile, { force: true });
        await page.evaluate(`w3.editors.closeAll()`);
        await page.evaluate(`w3.workspace.writeText("map/war3map.wts", ${lit(keep.wts)})`);
        for (const [i, f] of unitFiles.entries()) {
          const text = keep.units[i], path = JSON.stringify(`map/${f}`);
          if (text !== null) await page.evaluate(`w3.workspace.writeText(${path}, ${lit(text)})`);
          else if (existsSync(join(mapDir, f))) await page.evaluate(`w3.workspace.delete(${path})`);
        }
        await page.evaluate(`w3.workspace.refresh()`);
        await settled(page);
      }
    }

    // ---- Adjust Map String IDs and an editor whose file it doesn't change: its undo history -------------------------------
    // The map header names string 7, then is saved without it. Adjust moves 7 to 20; the custom script file has no
    // reference to change. An undo in the Trigger Editor afterwards must not bring back TRIGSTR_007, a number no string
    // has now (or another string's, after a renumbering of all).
    {
      const wtsFile = join(mapDir, "war3map.wts");
      const keep = { wts: readFileSync(wtsFile, "utf8"), tree: await readTriggerTree(page) };
      const eol = keep.wts.includes("\r\n") ? "\r\n" : "\n";
      // The custom scripts as saved: the header and every text (map/triggers/).
      const header = () => { const c = k.triggers()?.custom; return c ? [c.header ?? "", ...c.texts.map((t) => t ?? "")].join("\n") : ""; };
      const hasString = (n) => new RegExp(`STRING ${n}\\r?\\n`).test(readFileSync(wtsFile, "utf8"));
      try {
        await page.evaluate(`w3.workspace.writeText("map/war3map.wts", ${lit(`${keep.wts.replace(/(\r?\n)*$/, "")}${eol}${eol}STRING 7${eol}{${eol}Header Text${eol}}${eol}`)})`);
        await run("w3.triggers.open");
        await until("the trigger tree", () => page.evaluate(`document.querySelectorAll(".trig-row.trig-map").length > 0`), 20000);
        await k.hands.click(".trig-row.trig-map");
        await until("the map header's code editor", () => page.evaluate(`!!document.querySelector(".trig-code .cm-content")`), 10000);
        /** Replaces the map header with `text` by typing, and saves. */
        const typeHeader = async (text) => {
          await k.hands.click(".trig-code .cm-content");
          await k.hands.chord("Ctrl+A");
          await k.hands.type(text);
          await k.hands.chord("Ctrl+S");
          await until(`the header ${text} saved`, () => header().includes(text), 5000);
          await settled(page);
        };
        await typeHeader("// header TRIGSTR_007");
        await typeHeader("// header plain");
        if (header().includes("TRIGSTR_007")) fail("the header saved without the reference still has it (control)");
        await page.evaluate(`w3.commands.execute("w3.script.settle")`).catch(() => {});
        const headerBefore = header();
        const moved = await run("w3.triggers.adjustStringIds", [[7, 20]]);
        if (moved.e || moved.r !== 1) fail(`Adjust Map String IDs with the Trigger Editor open: ${moved.e ?? JSON.stringify(moved.r)}`);
        await settled(page);
        if (hasString(7) || !hasString(20)) fail("Adjust didn't move string 7 to 20 (control)");
        if (header() !== headerBefore) fail("Adjust changed the custom scripts, which name no moved string (control)");
        await page.evaluate(`w3.commands.execute("workbench.undo")`);
        await settled(page);
        if (await page.evaluate(`w3.editors.isDirty("map/triggers")`)) await k.save();
        if (header().includes("TRIGSTR_007")) fail("an undo in the Trigger Editor after Adjust Map String IDs brought back TRIGSTR_007, a string that moved to 20");
      } catch (e) {
        fail(`Adjust with the Trigger Editor's undo history: ${e?.message ?? e}`);
      } finally {
        await page.evaluate(`w3.editors.closeAll()`);
        await page.evaluate(`w3.workspace.writeText("map/war3map.wts", ${lit(keep.wts)})`);
        await restoreTriggerTree(page, keep.tree);
        await page.evaluate(`w3.workspace.refresh()`);
        await page.evaluate(`w3.commands.execute("w3.script.settle")`).catch(() => {});
        await settled(page);
      }
    }

    // ---- Regions tab: Select Next in List (Ctrl+Tab), Move Down in List (Ctrl+Page Down) -------------------------------
    const regions = k.read("war3map.w3r.json");
    const box = (name, index, x) => ({ left: x, bottom: 0, right: x + 256, top: 256, name, index, weather: "0x00000000", sound: "", color: { red: 255, green: 60, blue: 60, alpha: 255 }, ...(regions.version >= 7 ? { trailer: [0, 0] } : {}) });
    regions.regions = [box("First", 0, -512), box("Second", 1, 0), box("Third", 2, 512)];
    await page.evaluate(`w3.workspace.writeText("map/war3map.w3r.json", ${lit(JSON.stringify(regions))})`);
    await run("w3.terrain.open");
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    // k.tab waits for the tab and the app at rest; each key below is followed by the app at rest (the key done, drawn).
    await k.tab("Regions");
    const CTRL = 2;
    const regionName = () => page.evaluate(`document.querySelector(".terrain-region-name")?.value ?? null`);
    await k.focusMap();
    await k.hands.key("Tab", "Tab", 9, CTRL);
    await settled(page);
    if ((await regionName()) !== "First") fail(`Ctrl+Tab with nothing selected selected ${await regionName()}`);
    const next = await run("w3.terrain.selectNextInList");
    if (next.e || (await regionName()) !== "Second") fail(`Select Next in List: ${next.e ?? await regionName()}`);
    // Ctrl+Shift+Tab: WebKitGTK gives Shift+Tab as key "Unidentified", code "Tab".
    await k.focusMap();
    await k.hands.key("Tab", "Tab", 9, CTRL | 8);
    await settled(page);
    if ((await regionName()) !== "First") fail(`Ctrl+Shift+Tab after Second selected ${await regionName()}`);
    await k.focusMap();
    await k.hands.key("Tab", "Tab", 9, CTRL);
    await settled(page);
    if ((await regionName()) !== "Second") fail(`Ctrl+Tab after First selected ${await regionName()}`);
    await k.focusMap();
    await k.hands.key("PageDown", "PageDown", 34, CTRL);
    await k.save();
    const order = k.read("war3map.w3r.json").regions.map((r) => r.name).join(",");
    if (order !== "First,Third,Second") fail(`Move Down in List (Ctrl+Page Down) saved the order ${order}`);
    const last = await run("w3.terrain.moveDownInList");
    if (last.e) fail(`Move Down in List at the end: ${last.e}`);
    await k.tab("Select");

    // ---- The minimap panel: on, a picture, the view's outline; a click moves the camera there -----------------------------
    const state = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state() ?? null)()`);
    // A new view shows the minimap (the World Editor's default): off first, so the command turns it on.
    await page.evaluate(`w3.settings.set("terrain.minimap.panel", false, "user")`);
    await soon(async () => !(await state()).minimap.shown, 5000);
    await run("w3.terrain.toggleMinimap");
    await until("the minimap's picture", async () => (await state())?.minimap?.picture === true, 30000).catch(() => {});
    let s = await state();
    if (!s?.minimap?.shown || !s.minimap.picture || s.minimap.outline.length !== 4) fail(`the minimap panel: ${lit(s?.minimap)}`);
    if (!(await page.evaluate(`!!document.querySelector(".terrain-minimap:not([hidden]) canvas")`))) fail("the minimap panel isn't in the view");
    const target0 = s.camera.target;
    const spot = await k.hands.where(".terrain-minimap canvas");
    await k.hands.mouse("mouseMoved", spot.x - spot.width * 0.3, spot.y - spot.height * 0.3);
    await k.hands.mouse("mousePressed", spot.x - spot.width * 0.3, spot.y - spot.height * 0.3, 1);
    await k.hands.mouse("mouseReleased", spot.x - spot.width * 0.3, spot.y - spot.height * 0.3, 0);
    // Up and to the left on the minimap: north-west of where the camera was.
    const northWest = (t) => t[0] < target0[0] - 200 && t[1] > target0[1] + 200;
    await soon(async () => northWest((await state()).camera.target), 5000);
    s = await state();
    if (!northWest(s.camera.target)) fail(`a click on the minimap moved the camera from ${target0} to ${s.camera.target}`);
    await run("w3.terrain.toggleMinimap");
    await soon(async () => !(await state()).minimap.shown, 5000);
    if ((await state()).minimap.shown) fail("Toggle Minimap Panel didn't hide it again");
    await page.evaluate(`w3.settings.set("terrain.minimap.panel", undefined, "user")`);

    // ---- Calculate Shadows: the whole shadow map; a second run finds nothing to change ------------------------------------
    await k.tool("place_objects", { objects: [{ id: "LTlt", x: 640, y: 640 }, { id: "LTlt", x: 768, y: 640 }], ignoreRoom: true });
    await page.evaluate(`w3.commands.execute("w3.terrain.settle")`);
    // A shadow map dark everywhere, as if made elsewhere: the whole of it is made again (and a checkpoint first).
    const cells = readMapFile(join(mapDir, "war3map.shd")).length;
    await page.evaluate(`w3.workspace.writeBytes("map/war3map.shd", new Uint8Array(${cells}).fill(255))`);
    const first = await run("w3.terrain.calculateShadows");
    if (first.e || !(first.r > 0)) fail(`Calculate Shadows: ${first.e ?? JSON.stringify(first.r)} cells changed`);
    const shd = hash(join(mapDir, "war3map.shd"));
    const second = await run("w3.terrain.calculateShadows");
    if (second.e || second.r !== 0 || hash(join(mapDir, "war3map.shd")) !== shd) fail(`Calculate Shadows again: ${second.e ?? JSON.stringify(second.r)}`);
    if (await page.evaluate(`w3.editors.unsavedPaths().length > 0`)) fail(`unsaved after Calculate Shadows: ${await page.evaluate(`w3.editors.unsavedPaths().join(", ")`)}`);
    await k.verify(fail);
  } finally {
    await page.evaluate(`(() => { const k = window.__niceKept; if (!k) return; w3.window.confirm = k.confirm; w3.window.pickFolder = k.folder; w3.window.inputBox = k.input; })()`).catch(() => {});
    await page.evaluate(`w3.settings.set("terrain.minimap.panel", undefined, "user")`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The frameless window resizes from every edge and corner (as VS Code's does): eight zones, each with its resize cursor,
 *  thin enough not to cover the activity bar, and a press on one asks the window system for a resize drag in its
 *  direction. The real drag is the window system's and can't be seen here. */
async function windowResizeEdges(page, found) {
  const fail = (what) => found.push(`window resize edges: ${what}`);
  const dirs = { North: "ns-resize", South: "ns-resize", East: "ew-resize", West: "ew-resize", NorthEast: "nesw-resize", SouthWest: "nesw-resize", NorthWest: "nwse-resize", SouthEast: "nwse-resize" };
  try {
    const zones = JSON.parse(await page.evaluate(`JSON.stringify([...document.querySelectorAll(".window-edge")].map((e) => { const r = e.getBoundingClientRect(); return { d: e.dataset.resize, cursor: getComputedStyle(e).cursor, w: r.width, h: r.height, x: r.left + r.width / 2, y: r.top + r.height / 2 }; }))`));
    if (zones.length !== 8) return fail(`${zones.length} zones, not 8`);
    for (const z of zones) {
      if (dirs[z.d] !== z.cursor) fail(`${z.d} has the cursor ${z.cursor}, not ${dirs[z.d]}`);
      if (Math.min(z.w, z.h) > 8 || Math.max(z.w, z.h) < 4) fail(`${z.d} is ${z.w}x${z.h}`);
      const hit = await page.evaluate(`document.elementFromPoint(${z.x}, ${z.y})?.dataset?.resize`);
      if (hit !== z.d) fail(`at ${z.d}'s middle the element hit is ${hit}`);
    }
    const bar = JSON.parse(await page.evaluate(`JSON.stringify((() => { const r = document.querySelector(".activitybar, .activity-bar")?.getBoundingClientRect(); return r ? { l: r.left, w: r.width } : null; })())`));
    if (bar && zones.find((z) => z.d === "West").w > 6) fail("the west zone is wider than 6px and covers the activity bar");
    // Control: the middle of the window is no zone.
    if (await page.evaluate(`!!document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.dataset?.resize`)) fail("the middle of the window is a resize zone (control)");
    await page.evaluate(`(() => { window.__resizeCalls = []; window.__w3ResizeProbe = (d) => window.__resizeCalls.push(d); })()`);
    for (const d of Object.keys(dirs)) {
      await page.evaluate(`document.querySelector('.window-edge[data-resize="${d}"]').dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }))`);
    }
    await page.evaluate(`document.querySelector('.window-edge[data-resize="East"]').dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 2 }))`);
    const calls = await page.evaluate(`window.__resizeCalls`);
    if (JSON.stringify(calls) !== JSON.stringify(Object.keys(dirs))) fail(`the presses asked for ${lit(calls)}, not ${lit(Object.keys(dirs))} (a right press must ask for none)`);
  } finally {
    await page.evaluate(`delete window.__w3ResizeProbe`).catch(() => {});
  }
}

/** A start location of a real map (cliff.w3m), clicked in the terrain view, Delete, Ctrl+Z: the start is back with the same
 *  position, player and preview, and the saved files are as before. Twice: with its model loaded, and as a stray (the model
 *  file in the project is not a model, so the start has no model to draw). */
/** The undo histories of the Object Editor and the Trigger Editor, as the user meets them (characterization: their
 *  stacks moved onto lib/undo with the same behaviour). Object Editor: one step per change, a change that changes nothing
 *  is none, a new change drops the redo steps, 200 states kept (the oldest go), unsaved judged by content against what
 *  was saved (undoing back to it, or typing the saved value again, is saved). Trigger Editor: one step per change, no
 *  limit, unsaved judged by the step the save was at (the same content reached by another step is unsaved). */
async function editorUndoStacks(page, found) {
  const fail = (what) => found.push(`editor undo stacks: ${what}`);
  try {
    const k = await heightKit(page, "UndoStacks");
    const W3U = "map/war3map.w3u.json";
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.workspace.writeText(${lit(W3U)}, JSON.stringify({ format: "w3proj.objects/1", version: 3, original: [], custom: [{ id: "h000", base: "hfoo", mods: [{ field: "unam", type: "string", value: "Orig" }] }] }))`);
    await page.evaluate(`w3.workspace.refresh()`);
    const dirty = (path) => page.evaluate(`w3.editors.isDirty(${lit(path)})`);
    // ---- Object Editor ----
    const name = () => page.evaluate(`(async () => (await w3.services.get("w3.objects")).liveObjects().get("w3u")?.names.get("h000") ?? null)()`);
    const rename = (to) => page.evaluate(`w3.commands.execute("w3.objectEditor.objectAction", "w3u", "h000", "rename", ${lit(to)}).then(() => null, (e) => String(e))`);
    // Undo and Redo as the Edit menu and the command palette run them (workbench.undo / workbench.redo).
    const steps = (what, n) => page.evaluate(`(async () => { for (let i = 0; i < ${n}; i++) await w3.commands.execute("workbench.${what}"); })()`);
    await page.evaluate(`w3.editors.open(${lit(W3U)})`);
    // Renaming needs the game data: retried until the editor has it.
    await until("the Object Editor with its game data", async () => (await rename("A")) === null, 60000);
    await settled(page);
    if (await name() !== "A") return fail(`the rename gave ${lit(await name())} (control)`);
    await rename("B");
    await rename("B"); // changes nothing: no step
    await steps("undo", 1);
    if (await name() !== "A") fail(`Object Editor: one undo after A, B and B again gave ${lit(await name())} (a change that changes nothing was a step)`);
    await steps("undo", 1);
    if (await name() !== "Orig") fail(`Object Editor: two undos gave ${lit(await name())}`);
    if (await dirty(W3U)) fail("Object Editor: undone back to the file's content, the tab is unsaved");
    await steps("undo", 3);
    if (await name() !== "Orig") fail(`Object Editor: undo past the first state gave ${lit(await name())}`);
    await steps("redo", 5);
    if (await name() !== "B") fail(`Object Editor: redoing all gave ${lit(await name())}`);
    if (!(await dirty(W3U))) fail("Object Editor: after redo the tab isn't unsaved");
    await k.save();
    if (await dirty(W3U)) fail("Object Editor: unsaved after the save");
    await rename("C");
    if (!(await dirty(W3U))) fail("Object Editor: a rename after the save isn't unsaved");
    await rename("B");
    if (await dirty(W3U)) fail("Object Editor: renamed back to the saved name (a new step), the tab is unsaved (unsaved is by content)");
    await steps("undo", 1);
    if (await name() !== "C" || !(await dirty(W3U))) fail(`Object Editor: undo of the rename back gave ${lit(await name())}, unsaved ${await dirty(W3U)}`);
    await rename("D");
    await steps("redo", 1);
    if (await name() !== "D") fail(`Object Editor: a new change kept a redo step (${lit(await name())})`);
    // 205 more states: 200 kept, the oldest reachable one is the sixth of them.
    // In one page call: a round trip each would be most of the time.
    const renamed = await page.evaluate(`(async () => { for (let i = 0; i < 205; i++) { try { await w3.commands.execute("w3.objectEditor.objectAction", "w3u", "h000", "rename", "n" + i); } catch (e) { return String(e); } } return null; })()`);
    if (renamed) return fail(`205 renames: ${renamed} (control)`);
    // 205 undos: 200 reachable, five more that have nothing to undo.
    await steps("undo", 205);
    if (await name() !== "n5") fail(`Object Editor: undoing all after 205 renames gave ${lit(await name())}, not n5 (200 states kept)`);
    await steps("redo", 205);
    if (await name() !== "n204") fail(`Object Editor: redoing all gave ${lit(await name())}`);
    await k.save();
    await page.evaluate(`w3.editors.closeAll()`);

    // ---- Trigger Editor ----
    const TRIG = "map/triggers";
    const enabled = () => page.evaluate(`(async () => (await w3.services.get("w3.triggers")).liveTriggers()?.items.find((i) => i.name === "Melee Initialization")?.enabled ?? null)()`);
    const toggle = () => k.run("w3.triggers.toggleTriggerEnabled");
    const trigSteps = steps;
    const tdirty = () => page.evaluate(`w3.editors.unsavedPaths().some((p) => p.toLowerCase().startsWith("map/triggers") || p.toLowerCase().endsWith(".wtg"))`);
    if (await k.run("w3.triggers.reveal", "Melee Initialization")) return fail("the new map has no Melee Initialization trigger (control)");
    await until("the Trigger Editor", () => page.evaluate(`(async () => (await w3.services.get("w3.triggers")).liveTriggers() !== null)()`), 30000);
    await settled(page);
    const on = await enabled();
    if (on !== true) return fail(`Melee Initialization is enabled ${lit(on)} (control)`);
    const err = await toggle();
    if (err) return fail(`Toggle Trigger Enabled: ${err}`);
    await toggle();
    if (await enabled() !== true) fail("Trigger Editor: two toggles didn't give the trigger back enabled (control)");
    if (!(await tdirty())) fail("Trigger Editor: two toggles back to the file's content left the tab saved (unsaved is by step, not content)");
    await trigSteps("undo", 1);
    if (await enabled() !== false) fail("Trigger Editor: one undo of two toggles didn't give it disabled");
    await trigSteps("undo", 3);
    if (await enabled() !== true || await tdirty()) fail(`Trigger Editor: undoing all gave enabled ${await enabled()}, unsaved ${await tdirty()}`);
    await trigSteps("redo", 1);
    if (await enabled() !== false || !(await tdirty())) fail(`Trigger Editor: one redo gave enabled ${await enabled()}, unsaved ${await tdirty()}`);
    await k.save();
    if (await tdirty()) fail("Trigger Editor: unsaved after the save");
    await trigSteps("undo", 1);
    if (!(await tdirty())) fail("Trigger Editor: an undo past the save isn't unsaved");
    await trigSteps("redo", 1);
    if (await tdirty()) fail("Trigger Editor: redone back to the saved step, the tab is unsaved");
    // Undo, then the same change as a new step: the same content as saved, but another step.
    await trigSteps("undo", 1);
    await toggle();
    if (await enabled() !== false) fail("Trigger Editor: the toggle after the undo didn't disable it (control)");
    if (!(await tdirty())) fail("Trigger Editor: the saved content reached by a new step left the tab saved (unsaved is by step)");
    await trigSteps("redo", 1);
    if (await enabled() !== false) fail("Trigger Editor: a new change kept a redo step");
    await k.save();
    // 201 steps from the saved one: 199 kept (snapshots.ts TRIGGER_UNDO_LIMIT), so undoing all reaches the state after
    // the second toggle: disabled as saved, but unsaved (the saved step is gone). No limit would reach the saved step,
    // 200 the state after the first toggle (enabled).
    const toggled = await page.evaluate(`(async () => { for (let i = 0; i < 201; i++) { try { await w3.commands.execute("w3.triggers.toggleTriggerEnabled"); } catch (e) { return String(e); } } return null; })()`);
    if (toggled) return fail(`201 toggles: ${toggled} (control)`);
    await trigSteps("undo", 201);
    if (await enabled() !== false || !(await tdirty())) fail(`Trigger Editor: 201 undos after 201 toggles gave enabled ${await enabled()}, unsaved ${await tdirty()} (199 steps kept: disabled and unsaved)`);
    await trigSteps("redo", 201);
    if (await enabled() !== true || !(await tdirty())) fail(`Trigger Editor: redoing 201 toggles gave enabled ${await enabled()}, unsaved ${await tdirty()}`);
    await k.save();
    await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

export { configSafety, earlyPageErrors, editorExtras, editorTabRaces, editorUndoStacks, explorerDrag, explorerNativeDrag,
  explorerRealFiles, extensionsLive, fileScope, flatProjectOpens, hotExit, keybindings, keyChords,
  minimapPanelToggles, niceToHaves, pageCrash, paletteMouse, problemsIgnore, problemsLive, problemsMeleeSetting, shouldHaves, viewStateReopen, staleEditors,
  syncSafety, syncUnsaved, textEditorCrlfReload, textEditorOwnCommon, textEditorTabs, windowResizeEdges, workbenchState, workspaceTrust };
