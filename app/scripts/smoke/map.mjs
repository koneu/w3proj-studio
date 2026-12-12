// The app smoke test's checks of map files: new maps, saving and packing, the CLI, code pages, map properties and players, derived files, data safety.
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { app, basename, chmodSync, cli, colorButtonStaysOpen, cpSync, dirname, existsSync, FIXTURE,
  fixtureTriggerData, game, gamePath, Hands, hash, heightKit, inflateSync, installArgs, join, lit, mainCheckout,
  mapFileExists, mapFileThere, mcpTool, mkdirSync, NEW_MAP_DERIVED, NEW_MAP_FILES, NEW_MAP_FLAT, NEW_MAPS, part,
  readdirSync, readDiskFile, readFileSync, readMapFile, readMapJson, readTriggerTree, relative, renameSync, repo,
  resolve, restoreWindow, retype, rmSync, run, setScriptMode, settled, sleep, snapshot, soon, spawnSync, statSync,
  truncateSync, typeInto, until, walk, work, writeFileSync, writeMapFile, writeTriggerTree } from "../app-smoke.mjs";

/** Creates maps as a user would, through the app, and holds what comes out against the tools. */
async function newMaps(page, found) {
  try {
  const folder = join(work, "new");
  mkdirSync(folder, { recursive: true });
  const tool = mcpTool(page);
  // Stands for the user pressing Create map.
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await page.evaluate(`(async () => { const h = w3Workbench.host; await Promise.all(h.extensions.filter((e) => !e.disabled).map((e) => h.activate(e))); })()`);

  const scripts = [];
  for (const { args, size } of NEW_MAPS) {
    const fail = (what) => found.push(`new map "${args.name}": ${what}`);
    try {
      // A run started again after a webview crash finds the first try's folder: new_map refuses an existing one.
      rmSync(join(folder, args.name), { recursive: true, force: true });
      await tool("new_map", { ...args, folder });
      const root = await page.evaluate(`w3.workspace.project()?.root`);
      const names = new Set(walk(join(root, "map")).map((p) => relative(join(root, "map"), p).replaceAll("\\", "/")));
      const scriptFile = args.script === "lua" ? "war3map.lua" : "war3map.j";
      for (const n of NEW_MAP_FILES) if (!names.has(n)) fail(`no ${n}`);
      for (const n of NEW_MAP_FLAT) if (names.has(n)) fail(`map/${n} is on disk: a new map's terrain is in map/terrain/ only`);
      for (const n of NEW_MAP_DERIVED) if (names.has(n) || !existsSync(join(root, "build", "derived", n))) fail(`its ${n} isn't in build/derived/ alone (in map/: ${names.has(n)})`);
      // A new map's script is generated (trigger-folders spec, section 5): in build/derived/, out of git, recorded.
      const mode = JSON.parse(readFileSync(join(root, "map", "triggers", "triggers.json"), "utf8")).script;
      if (mode !== "generated") fail(`map/triggers/triggers.json says "script": ${lit(mode)}, not "generated"`);
      if (names.has(scriptFile) || !existsSync(join(root, "build", "derived", scriptFile))) fail(`its ${scriptFile} isn't in build/derived/ alone (in map/: ${names.has(scriptFile)})`);
      if (!/^build\/$/m.test(readFileSync(join(root, ".gitignore"), "utf8"))) fail(".gitignore doesn't ignore build/derived/");
      // The agent file (w3proj::agent_file): in the root, for a map project with the split terrain layout, never in map/.
      const agents = existsSync(join(root, "AGENTS.md")) ? readFileSync(join(root, "AGENTS.md"), "utf8") : "";
      if (!agents.includes("terrain/terrain.json") || !agents.includes("w3proj rebuild")) fail(`no AGENTS.md for the split layout in the project root (${agents.length} bytes)`);
      if (names.has("AGENTS.md")) fail("AGENTS.md is in map/");
      await page.evaluate(`w3.commands.execute("w3.script.settle")`);
      const state = await page.evaluate(`w3.backend.invoke("script_state", { root: ${lit(root)} })`);
      if (state?.freshness !== "fresh") fail(`the generated script doesn't follow its sources after New Map: ${lit(state)}`);
      // The derived files' record follows the map as made: `w3proj pack` takes the new map without a flag.
      const asMade = spawnSync(cli, ["pack", root, "-o", join(folder, `as-made-${scripts.length}.w3x`)], { encoding: "utf8" });
      if (asMade.status !== 0) fail(`\`w3proj pack\` refused the new map as made: ${(asMade.stdout + asMade.stderr).trim().slice(-300)}`);
      const active = await page.evaluate(`w3.editors.activePath()`);
      if (active !== "map/war3map.w3e.txt") fail(`the terrain editor didn't open (active: ${active})`);
      // The World Editor's "Initial Tile: <tileset> - Dirt": the tileset's first ground tile, unless one is chosen.
      const ground = readMapFile(join(root, "map", "war3map.w3e.txt"), "utf8");
      const base = args.baseTile ? (/^ground (.*)$/m.exec(ground)?.[1].split(" ") ?? []).indexOf(args.baseTile).toString(36) : "0";
      if (!new RegExp(`^\\[texture\\] all ${base}$`, "m").test(ground)) fail(`the ground isn't all tile ${base}: ${/^ground .*$/m.exec(ground)?.[0]}, ${/^\[texture\].*$/m.exec(ground)?.[0]}`);

      // The first doodad and the first unit: the files start empty.
      await tool("place_objects", { objects: [{ id: "LTlt", x: 0, y: 0 }, { id: "CPct", x: 512, y: 512 }], ignoreRoom: true });
      await tool("place_objects", { objects: [{ id: "hfoo", x: 256, y: 0, player: 1 }], ignoreRoom: true });
      await tool("place_objects", { objects: [{ id: "ratf", x: -256, y: 0, player: 1 }], ignoreRoom: true });
      await tool("save_project");

      // Build, as the button does, right after the save: the map has to have what was just saved.
      // Not awaited: the command waits for its toast's buttons.
      const output = await page.evaluate(`w3.workspace.project().default_output`);
      const map = resolve(root, output);
      // The build is done when it says so ("Packed … files → <map>"): the file can be there before it is whole.
      const packedToast = `[...document.querySelectorAll(".notification, .toast")].some((e) => e.textContent.includes("Packed ") && e.textContent.includes(${lit(basename(map))}))`;
      await page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);
      // Its own end is waited for, done or refused (the command rejects then): a busy PC took over 20 s for it, and
      // the check went on to the next map with this build still running.
      await page.evaluate(`(() => { window.__newMapPack = null; void w3.commands.execute("w3.project.pack").catch((e) => { window.__newMapPack = String(e?.message ?? e); }); })()`);
      try {
        await until("the build", async () => (existsSync(map) && (await page.evaluate(packedToast))) || !!(await page.evaluate(`window.__newMapPack`)), 240000);
        const refused = await page.evaluate(`window.__newMapPack`);
        if (refused) throw new Error(`the build was refused: ${refused}`);
      } catch (e) {
        if (/the build was refused/.test(e.message)) throw e;
        throw new Error(`no map at ${map}: ${await page.evaluate(`[...document.querySelectorAll(".notification, .toast, .notifications *")].map((e) => e.textContent).join(" | ").slice(0, 300)`)}`);
      }
      await settled(page);
      const verify = spawnSync(cli, ["verify", "-q", map, ...(game ? ["--game", game] : [])], { encoding: "utf8" });
      if (verify.status !== 0 || !/1 ok(?! \(1 incomplete)/.test(verify.stdout)) fail(`verify: ${(verify.stdout + verify.stderr).trim().slice(-300)}`);

      const cat = (name) => spawnSync(cli, ["cat", map, name], { maxBuffer: 1 << 28 });
      const script = cat(scriptFile);
      if (script.status !== 0) fail(`no ${scriptFile} in the map`);
      const file = join(folder, `${scripts.length}-${scriptFile}`);
      writeFileSync(file, script.stdout);
      scripts.push(file);
      // The script knows the unit, and the map the doodad.
      if (!script.stdout.includes(args.script === "lua" ? 'FourCC("hfoo")' : "'hfoo'")) fail("the unit isn't in the script");
      // What the World Editor's files have: see lib/terrain/owner and terrain-viewer/placement.
      const onDisk = (name) => JSON.parse(readMapFile(join(root, "map", name), "utf8"));
      if (onDisk("war3map.w3i.json").flags & 4) fail("a map with a player's unit is still a melee map");
      if (!script.stdout.includes("MAP_PLACEMENT_USE_MAP_SETTINGS")) fail("the script isn't using the map's settings for placement");
      const lifeOf = (id) => onDisk("war3map.doo.json").doodads.find((d) => d.id === id)?.life;
      if (lifeOf("CPct") !== 255 || lifeOf("LTlt") !== 100) fail(`doodad life: CPct ${lifeOf("CPct")}, LTlt ${lifeOf("LTlt")}`);
      const item = onDisk("war3mapUnits.doo.json").units.find((u) => u.id === "ratf");
      if (item?.player !== 27) fail(`the item belongs to ${item?.player}`);
      const doo = JSON.parse(readMapFile(join(root, "map", "war3map.doo.json"), "utf8"));
      if (doo.doodads.length !== 2 || doo.doodads[0].id !== "LTlt") fail(`${doo.doodads.length} doodads`);
      // Pathing covers the map: four cells per tile.
      const wpm = cat("war3map.wpm").stdout;
      const dims = [wpm.readUInt32LE(8), wpm.readUInt32LE(12)];
      if (dims[0] !== size[0] * 4 || dims[1] !== size[1] * 4) fail(`pathing is ${dims.join(" × ")}`);

      // It reads back as a project and comes out the same.
      const back = join(folder, `back-${scripts.length}`), again = join(folder, `again-${scripts.length}.w3x`);
      const unpack = spawnSync(cli, ["unpack", map, back, ...(game ? ["--game", game] : [])], { encoding: "utf8" });
      const repack = spawnSync(cli, ["pack", back, ...fixtureTriggerData(back), "-o", again], { encoding: "utf8" });
      if (unpack.status !== 0 || repack.status !== 0) fail(`round trip: ${unpack.stderr}${repack.stderr}`);
      else if (hash(map) !== hash(again)) fail("pack, unpack and pack changed the map");

      // Opening it again, as after a restart.
      await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); await w3.editors.open("map/war3map.w3e.txt"); })()`);
      await settled(page);
      const again2 = await page.evaluate(`w3.editors.activePath()`);
      if (again2 !== "map/war3map.w3e.txt") fail("it doesn't open again");
    } catch (e) {
      fail(e.message);
    }
  }

  // The scripts, against the game's own API.
  const common = join(folder, "common.j"), blizzard = join(folder, "Blizzard.j");
  for (const [path, file] of [["War3.w3mod:Scripts/common.j", common], ["War3.w3mod:Scripts/Blizzard.j", blizzard]]) {
    const r = spawnSync(cli, ["game", ...installArgs, "cat", path], { maxBuffer: 1 << 28 });
    if (r.status !== 0) throw new Error(`can't read ${path}`);
    writeFileSync(file, r.stdout);
  }
  const check = spawnSync(process.execPath, ["--no-warnings", "--import", new URL("../script-check/tsregister.mjs", import.meta.url).href,
    join(app, "scripts", "script-check", "check-scripts.mts"), join(app, "src", "lib"), common, blizzard, ...scripts], { encoding: "utf8" });
  if (check.status !== 0 || !check.stdout.includes(`${NEW_MAPS.length} scripts checked`)) found.push(`generated scripts: ${(check.stderr + check.stdout).trim().slice(0, 500)}`);
  return scripts.length;
  } finally {
    await restoreWindow(page);
  }
}

/** The colour tools under Map Properties' name: a colour button wraps the selection in the tags, "Remove color" takes
 *  them off, the preview shows the colour, and the workbench undo takes the edit back. */
async function mapInfoColorTools(page, found) {
  try {
  const fail = (what) => found.push(`Map Properties colour tools: ${what}`);
  const k = await heightKit(page, "MapInfoColors");
  const field = `(() => { const l = [...document.querySelectorAll(".map-info label.form-row")].find((x) => x.querySelector(".form-label")?.textContent === "Name"); return l?.querySelector("input, textarea"); })()`;
  const root = `${field}.closest(".color-tools")`;
  const nameNow = () => page.evaluate(`${field}?.value ?? null`);
  await page.evaluate(`w3.commands.execute("w3.mapInfo.open", "description")`);
  await until("Map Properties' name box", async () => (await nameNow()) !== null, 20000);
  if (!(await page.evaluate(`!!${root}`))) return fail("the name box has no colour tools");
  const before = await nameNow();
  await page.evaluate(`(() => { const e = ${field}; e.focus(); e.value = "Hello world"; e.dispatchEvent(new Event("input", { bubbles: true })); e.setSelectionRange(6, 11); e.dispatchEvent(new Event("select")); })()`);
  await page.evaluate(`${root}.querySelector('.color-tools-swatch[title^="Player 1:"]').click()`);
  const colored = await nameNow();
  if (colored !== "Hello |cffFF0303world|r") return fail(`wrapping gave ${lit(colored)}`);
  const shown = await page.evaluate(`(() => { const p = ${root}.querySelector(".color-tools-preview"); return { hidden: p.hidden, color: p.querySelector("span:last-child")?.style.color, text: p.textContent }; })()`);
  if (shown.hidden || shown.text !== "Hello world" || shown.color !== "rgb(255, 3, 3)") return fail(`preview ${lit(shown)}`);
  // The toolbar and the preview are not wider than the text field, also in a narrow window (#app at 900 px).
  for (const width of ["", "900px"]) try {
    await page.evaluate(`document.getElementById("app").style.width = ${lit(width)}`);
    await page.evaluate(`${field}.focus()`);
    await page.evaluate(`new Promise((r) => { const t = setTimeout(r, 1000); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r(); })); })`);
    const w = await page.evaluate(`(() => { const f = ${field}, r = f.closest(".color-tools"), b = (e) => e.getBoundingClientRect().width, bar = r.querySelector(".color-tools-bar"), pv = r.querySelector(".color-tools-preview");
      return { field: b(f), bar: b(bar), barShown: getComputedStyle(bar).display !== "none", preview: pv.hidden ? 0 : b(pv), scroll: r.scrollWidth - r.clientWidth }; })()`);
    if (!w.barShown) fail("the colour toolbar isn't shown while the name box has focus");
    else if (w.bar > w.field + 0.5 || w.preview > w.field + 0.5 || w.scroll > 0) fail(`the colour tools are wider than the name box (window ${width || "full"}): ${lit(w)}`);
  } finally { await page.evaluate(`document.getElementById("app").style.width = ""`); }
  await page.evaluate(`(() => { const e = ${field}; e.setSelectionRange(18, 19); e.dispatchEvent(new Event("select")); })()`);
  await page.evaluate(`[...${root}.querySelectorAll("button")].find((b) => b.textContent === "Remove color").click()`);
  const removed = await nameNow();
  if (removed !== "Hello |cffFF0303wo|rr|cffFF0303ld|r") return fail(`removing gave ${lit(removed)}`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  if (!(await soon(async () => (await nameNow()) === colored))) fail(`undo after removing: ${await nameNow()}`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  if (!(await soon(async () => (await nameNow()) !== colored))) fail("undo of the colour did nothing");
  // The line break button writes the form the field stores: |n in a string table text, a real break in a direct one.
  const desc = `(() => { const l = [...document.querySelectorAll(".map-info label.form-row")].find((x) => x.querySelector(".form-label")?.textContent === "Description"); return l?.querySelector("textarea"); })()`;
  const brk = await page.evaluate(`(() => { const e = ${desc}; if (!e) return null; const b = e.closest(".color-tools").querySelector('button[title^="Insert"]');
    const viaTable = !!e.closest(".form-stack"); const was = e.value; e.focus(); e.setSelectionRange(0, 0); e.dispatchEvent(new Event("select")); b.click();
    return { viaTable, label: b.textContent, was, now: e.value }; })()`);
  if (!brk) fail("the description box is missing");
  else if (brk.label !== "Line break" || brk.now !== (brk.viaTable ? "|n" : "\n") + brk.was) fail(`line break gave ${lit(brk)}`);
  // The Color… button with the mouse: the picker stays open and its colour lands.
  await page.evaluate(`(() => { const e = ${field}; e.value = "Hello world"; e.dispatchEvent(new Event("input", { bubbles: true })); e.dataset.smokeColor = "name"; })()`);
  const picked = await colorButtonStaysOpen(page, k.hands, `[data-smoke-color="name"]`, fail);
  if (picked !== null && picked !== "|cff12AB34Hello|r world") fail(`the picked colour gave ${lit(picked)}`);
  // The preview draws an untagged text in the colour of the game's frame: the loading screen's title gold and its text
  // white, the map name white (lib/text/colorcontext.ts; UI/FrameDef/Glue/Loading.fdf).
  await page.evaluate(`w3.commands.execute("w3.mapInfo.open", "loading")`);
  await until("the loading screen texts", () => page.evaluate(`document.querySelectorAll(".map-info .map-info-loading-text").length >= 3`), 10000);
  for (const [i, want] of [[0, "rgb(252, 211, 18)"], [1, "rgb(252, 211, 18)"], [2, "rgb(255, 255, 255)"]]) {
    const got = await page.evaluate(`(() => { const e = document.querySelectorAll(".map-info .map-info-loading-text")[${i}]; e.value = "Text|nmore"; e.dispatchEvent(new Event("input", { bubbles: true })); return e.closest(".color-tools").querySelector(".color-tools-preview span")?.style.color ?? null; })()`);
    if (got !== want) fail(`loading screen text ${i} draws untagged text in ${lit(got)}, not ${want}`);
  }
  void before;
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** codec_write, codec_canonicalize, objects_canonicalize and project_create run off the main thread, one at a time in the
 *  order they come (lib.rs `IN_ORDER`): while a big canonical text is made, a main-thread command (audio_muted; fs_stat
 *  was one until it moved to `IN_ORDER` too) answers at once (on the main thread it waited for the text: 1902 of
 *  1979 ms), and of two raw writes of one file (straight to
 *  Tauri, past the page's write queue), a slow one and a quick one, the one asked for last is what the disk keeps.
 *  Not checked: which of two answers the page gets first. A big answer takes long to reach it, so a small one asked for
 *  later can come first, on the main thread too (measured on dev: 1902 against 1979 ms). Controls: the big text takes
 *  long enough to tell (else the timing proves nothing), and the two writes' bytes differ. */
const IN_ORDER_DOODADS = 20000;
async function inOrderOffMain(page, found) {
  const fail = (what) => found.push(`in order off main: ${what}`);
  const root = join(work, "in-order-off-main");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "map"), { recursive: true });
  const fixture = JSON.parse(readDiskFile(join(FIXTURE, "map", "war3map.doo.json"), "utf8"));
  const r = await page.evaluate(`(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke, now = () => performance.now();
    const fixture = ${lit(fixture)};
    const doodads = (n) => JSON.stringify({ ...fixture, doodads: Array.from({ length: n }, (_, i) => ({ ...fixture.doodads[0], editorId: i })) });
    const root = ${lit(root)}, path = "map/war3map.doo.json";
    const bigText = doodads(${IN_ORDER_DOODADS});
    const t0 = now();
    const big = invoke("codec_canonicalize", { root, path, text: bigText }).then(() => now());
    const stat = invoke("audio_muted").then(() => now());
    const [bigAt, statAt] = await Promise.all([big, stat]);
    const first = invoke("codec_write", { root, path: "map/war3map.doo", text: bigText });
    const last = invoke("codec_write", { root, path: "map/war3map.doo", text: doodads(2) });
    const [a, b] = await Promise.all([first, last]);
    return { big: bigAt - t0, stat: statAt - t0, firstSize: a.size, lastSize: b.size };
  })()`);
  if (r.big < 300) return fail(`the big canonical text took ${Math.round(r.big)} ms: too quick to tell (control)`);
  if (r.stat >= r.big / 2) fail(`audio_muted answered at ${Math.round(r.stat)} ms, the big canonical text at ${Math.round(r.big)} ms: the main thread was held`);
  if (r.firstSize === r.lastSize) fail(`both writes are ${r.firstSize} bytes: their order can't be told (control)`);
  const disk = statSync(join(root, "map", "war3map.doo")).size;
  if (disk !== r.lastSize) fail(`the disk has ${disk} bytes, the write asked for last ${r.lastSize}, the first ${r.firstSize}`);
  console.log(`in order off main: big canonical text ${Math.round(r.big)} ms, audio_muted ${Math.round(r.stat)} ms`);
  rmSync(root, { recursive: true, force: true });
}

/** The file commands run off the main thread too (lib.rs `IN_ORDER`): while fs_stat_hashed hashes a big file, or
 *  project_files walks a big tree, a command that stays on the main thread (audio_muted) answers at once; on the main
 *  thread it waited for them. And they keep the order they come in, as on the main thread: a raw write that isn't waited
 *  for, then fs_stat_hashed and fs_read_text of the same file, see the written bytes; of a big write and a small one of
 *  one file, the disk keeps the one asked for last. Controls: the hash takes long enough to tell, the writes differ. */
const OFF_MAIN_HASHED_MB = 128;
async function fileCommandsOffMain(page, found) {
  const fail = (what) => found.push(`file commands off main: ${what}`);
  const root = join(work, "file-commands-off-main");
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "map"), { recursive: true });
  const big = join(root, "big.bin");
  // Sparse: nothing on the disk, all of it read and hashed.
  writeFileSync(big, "");
  truncateSync(big, OFF_MAIN_HASHED_MB * 1024 * 1024);
  for (let d = 0; d < 200; d++) {
    const dir = join(root, "map", `d${d}`);
    mkdirSync(dir);
    for (let f = 0; f < 50; f++) writeFileSync(join(dir, `f${f}.txt`), "x");
  }
  const r = await page.evaluate(`(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke, now = () => performance.now();
    const probe = async (cmd, args) => {
      const t0 = now();
      const heavy = invoke(cmd, args).then(() => now() - t0);
      const quick = invoke("audio_muted").then(() => now() - t0);
      const [h, q] = await Promise.all([heavy, quick]);
      return { heavy: h, quick: q };
    };
    const hashed = await probe("fs_stat_hashed", { path: ${lit(big)} });
    const files = await probe("project_files", { root: ${lit(root)} });
    // In order: the write isn't waited for before the reads are asked for.
    const file = ${lit(join(root, "map", "order.txt"))};
    const wrote = invoke("fs_write_text", { path: file, text: "written first" });
    // fs_read_text answers with the text's UTF-8 bytes (an ArrayBuffer: w3.backend.invoke decodes it, this raw call doesn't).
    const [stamp, raw] = await Promise.all([invoke("fs_stat_hashed", { path: file }), invoke("fs_read_text", { path: file }), wrote]);
    const text = raw instanceof ArrayBuffer || ArrayBuffer.isView(raw) ? new TextDecoder().decode(raw) : raw;
    const longText = "y".repeat(20000000);
    const first = invoke("fs_write_text", { path: file, text: longText });
    const last = invoke("fs_write_text", { path: file, text: "small" });
    const [a, b] = await Promise.all([first, last]);
    return { hashed, files, statSize: stamp?.size ?? null, text, firstSize: a.size, lastSize: b.size };
  })()`);
  const ms = (x) => Math.round(x);
  if (r.hashed.heavy < 300) fail(`hashing ${OFF_MAIN_HASHED_MB} MB took ${ms(r.hashed.heavy)} ms: too quick to tell (control)`);
  else if (r.hashed.quick >= r.hashed.heavy / 2) fail(`audio_muted answered at ${ms(r.hashed.quick)} ms, fs_stat_hashed at ${ms(r.hashed.heavy)} ms: the main thread was held`);
  // The walk is quick on a fast disk: held to the rule only when it takes long enough to tell.
  if (r.files.heavy >= 300 && r.files.quick >= r.files.heavy / 2) fail(`audio_muted answered at ${ms(r.files.quick)} ms, project_files at ${ms(r.files.heavy)} ms: the main thread was held`);
  if (r.text !== "written first" || r.statSize !== "written first".length) fail(`after a write not waited for, fs_read_text read ${lit(r.text)} and fs_stat_hashed saw ${r.statSize} bytes`);
  if (r.firstSize === r.lastSize) fail(`both writes are ${r.firstSize} bytes: their order can't be told (control)`);
  const disk = statSync(join(root, "map", "order.txt")).size;
  if (disk !== r.lastSize) fail(`the disk has ${disk} bytes, the write asked for last ${r.lastSize}, the first ${r.firstSize}`);
  console.log(`file commands off main: fs_stat_hashed ${ms(r.hashed.heavy)} ms (audio_muted ${ms(r.hashed.quick)} ms), project_files ${ms(r.files.heavy)} ms (audio_muted ${ms(r.files.quick)} ms)`);
  rmSync(root, { recursive: true, force: true });
}

/** A war3map.wts in an old map's code page (not UTF-8: GBK and CP949 bytes here, as Chinese and Korean maps have): the
 *  Object Editor shows its strings as lossless text (lib/formats/lossless.ts) instead of their TRIGSTR keys, and an edit of
 *  one writes that string's bytes and keeps every other byte of the file (lib/formats/wts.ts readWts, writeWts). */
async function codePageStrings(page, found) {
  const fail = (what) => found.push(`code page string table: ${what}`);
  try {
    const k = await heightKit(page, "CodePageWts");
    const wtsFile = join(k.root, "map", "war3map.wts");
    const enc = (s) => [...Buffer.from(s, "utf8")];
    const gbk = [0xd6, 0xd0, 0xce, 0xc4], cp949 = [0xc7, 0xd1, 0xb1, 0xb9];
    const head = [...readFileSync(wtsFile)];
    const block = (n, text) => [...enc(`STRING ${n}\r\n{\r\n`), ...text, ...enc("\r\n}\r\n\r\n")];
    const bytes = [...head, ...block(7, gbk), ...block(8, [...enc("Ork "), ...cp949])];
    await page.evaluate(`w3.workspace.writeBytes("map/war3map.wts", new Uint8Array(${lit(bytes)}))`);
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "unam", value: "TRIGSTR_007" }, { field: "utip", value: "TRIGSTR_008" }] });
    const cell = ".obj-table .obj-value-cell", input = `${cell} input:not(.color-tools-picker)`;
    const show = async (code) => {
      await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
      await until("the unit's fields", () => page.evaluate(`!!document.querySelector("input.obj-field-search") && document.querySelectorAll(${lit(cell)}).length >= 1`), 30000);
      await retype(k.hands, "input.obj-field-search", code);
      await until(`the ${code} field`, () => page.evaluate(`document.querySelectorAll(${lit(input)}).length === 1`), 5000);
    };
    const value = () => page.evaluate(`document.querySelector(${lit(input)})?.value ?? null`);
    // Each byte that isn't UTF-8 as U+10FF00 + byte (the key, TRIGSTR_007, is what an unreadable table shows).
    const lossless = (b) => b.map((x) => String.fromCodePoint(0x10ff00 + x)).join("");
    await show("unam");
    if ((await value()) !== lossless(gbk)) fail(`the name shows ${lit(await value())}, not string 7's text`);
    await show("utip");
    // CP949's D1 B1 in the middle happens to be UTF-8 (U+0471), and is read as such: the bytes come back all the same.
    if ((await value()) !== `Ork ${lossless([0xc7])}ѱ${lossless([0xb9])}`) fail(`the tooltip shows ${lit(await value())}, not string 8's text`);
    await show("unam");
    await retype(k.hands, input, "Typed name");
    await k.save();
    const want = [...head, ...block(7, enc("Typed name")), ...block(8, [...enc("Ork "), ...cp949])];
    const got = [...readFileSync(wtsFile)];
    if (got.length !== want.length || got.some((b, i) => b !== want[i])) fail(`after the edit of string 7 war3map.wts holds ${lit(Buffer.from(got.slice(head.length)).toString("latin1"))}`);
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** A war3map.j and a war3map.wts in an old map's code page (GBK bytes, not UTF-8) open in the text editor as lossless
 *  text (lib/formats/wts readTextFile), also at a Problems entry's offset (w3.text.revealAt); a save without a change
 *  writes the same bytes, an edit keeps every byte it didn't touch, and the source-control diff shows the string table
 *  as text. A binary file is still refused. */
async function codePageTextEditor(page, found) {
  const fail = (what) => found.push(`code page text editor: ${what}`);
  const dir = join(work, "code-page-text");
  rmSync(dir, { recursive: true, force: true });
  cpSync(FIXTURE, dir, { recursive: true });
  const hands = new Hands(page);
  const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
  const lossless = (b) => [...b].map((x) => String.fromCodePoint(0x10ff00 + x)).join("");
  const scriptFile = join(dir, "map", "war3map.j"), wtsFile = join(dir, "map", "war3map.wts");
  const orig = readFileSync(scriptFile);
  const eol = orig.includes("\r\n") ? "\r\n" : "\n";
  const script = Buffer.concat([orig, Buffer.from("// "), gbk, Buffer.from(`${eol}// smoke marker${eol}`)]);
  const wts = Buffer.concat([Buffer.from("STRING 1\r\n{\r\n"), gbk, Buffer.from("\r\n}\r\n")]);
  const same = (file, want, what) => {
    const got = readFileSync(file);
    if (!got.equals(want)) fail(`${what}: ${basename(file)} holds ${lit(got.subarray(-40).toString("latin1"))} at its end, not ${lit(want.subarray(-40).toString("latin1"))}`);
  };
  const lines = () => page.evaluate(`[...document.querySelectorAll(".cm-content .cm-line")].map((l) => l.textContent)`);
  const cursor = () => page.evaluate(`document.querySelector('.statusbar-item[data-id="w3.textEditor.cursor"]')?.textContent ?? ""`);
  const typeAtEnd = async (text) => {
    await hands.click(".cm-content");
    await hands.key("End", "End", 35, 2); // Ctrl+End
    await hands.type(text);
  };
  try {
    writeFileSync(scriptFile, script);
    writeFileSync(wtsFile, wts);
    writeFileSync(join(dir, "blob.txt"), Buffer.from([0x80, 0x00, 0xd6, 0xd0, 0xff]));
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(dir) };
    const git = (...args) => spawnSync("git", ["-c", "user.name=Smoke", "-c", "user.email=smoke@example.invalid", "-c", "core.autocrlf=false", ...args], { cwd: dir, encoding: "utf8", env });
    if (git("init", "-q").status !== 0 || git("add", "-A").status !== 0 || git("commit", "-q", "-m", "start").status !== 0) return fail("the scratch repository wasn't made");
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.workspace.open(${lit(dir)}).then(() => null, (e) => String(e?.message ?? e))`);
    await page.evaluate(`w3.workspace.filesReady().then(() => null, (e) => String(e))`);

    // The script, at a Problems entry's offset (lines counted with "\n" breaks, as checks.ts gives them).
    const before = orig.toString("utf8").replace(/\r\n/g, "\n");
    const markerLine = before.split("\n").length + 1;
    const at = before.length + `// ${lossless(gbk)}\n`.length + 3;
    await page.evaluate(`void w3.commands.execute("w3.text.revealAt", "map/war3map.j", ${at})`);
    if (!(await soon(async () => (await lines()).length > 0 && /^Ln /.test(await cursor()), 20000))) return fail(`war3map.j didn't open in the text editor (the editor shows ${lit((await page.evaluate(`document.querySelector(".editor-area")?.textContent ?? ""`)).slice(0, 200))})`);
    if (!(await soon(async () => (await cursor()).startsWith(`Ln ${markerLine},`), 5000))) fail(`the Problems offset opened war3map.j at ${lit(await cursor())}, not line ${markerLine}`);
    if (!(await cursor()).includes("code page")) fail(`the status bar says ${lit(await cursor())}, not that the file holds code page bytes`);
    if (!(await lines()).includes(`// ${lossless(gbk)}`)) fail("the script's code page line isn't shown as its lossless text");
    await page.evaluate(`w3.commands.execute("workbench.save")`);
    await settled(page);
    same(scriptFile, script, "a save of war3map.j without a change");
    await typeAtEnd("// typed");
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    same(scriptFile, Buffer.concat([script, Buffer.from("// typed")]), "an edit of war3map.j");
    await page.evaluate(`w3.editors.closeAll()`);

    // The string table.
    await page.evaluate(`void w3.editors.open("map/war3map.wts", "w3.textEditor")`);
    if (!(await soon(async () => (await lines()).includes(lossless(gbk)), 20000))) return fail(`war3map.wts shows ${lit(await lines())}, not its string as lossless text`);
    await page.evaluate(`w3.commands.execute("workbench.save")`);
    await settled(page);
    same(wtsFile, wts, "a save of war3map.wts without a change");
    await typeAtEnd("// typed");
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    same(wtsFile, Buffer.concat([wts, Buffer.from("// typed")]), "an edit of war3map.wts");
    await page.evaluate(`w3.editors.closeAll()`);

    // The diff against the last commit: text on both sides, one change.
    await page.evaluate(`void w3.editors.open("w3:diff:map/war3map.wts")`);
    const head = () => page.evaluate(`document.querySelector(".diff-pane")?.textContent ?? ""`);
    if (!(await soon(async () => /change|Binary file/.test(await head()), 20000))) fail(`the diff of war3map.wts shows ${lit((await head()).slice(0, 200))}`);
    else if (!/\b1 change\b/.test(await head())) fail(`the diff of war3map.wts shows ${lit((await head()).slice(0, 200))}, not one change in text`);
    await page.evaluate(`w3.editors.closeAll()`);

    // A binary file (not a string table or map script): refused (control).
    await page.evaluate(`void w3.editors.open("blob.txt", "w3.textEditor")`);
    if (!(await soon(() => page.evaluate(`document.querySelector(".editor-area")?.textContent.includes("This file is not UTF-8 text.") ?? false`), 20000))) fail("a binary .txt file isn't refused as not UTF-8");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await page.evaluate(`w3.workspace.close()`).catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Change Map Text Encoding (builtin/text-encoding, lib/formats/codepage.ts) on a map with GBK texts: the map's name in
 *  war3map.wts, a unit's name in its object data, a trigger's comment. Without a choice they show as before (private-use
 *  characters); with GBK chosen from the command, Map Properties, the Object Editor, the Trigger Editor and the string
 *  table in the text editor show them readable, the status bar says GBK and the project setting holds it. A character GBK
 *  can't write is refused with a word and changes nothing; edited texts are written as GBK bytes, every other byte of the
 *  string table stays, and the packed map holds the GBK bytes of the edited and the untouched texts. UTF-8 again: as before. */
async function codePageChoice(page, found) {
  const fail = (what) => found.push(`map text encoding: ${what}`);
  try {
    const k = await heightKit(page, "CodePageChoice");
    const wtsFile = join(k.root, "map", "war3map.wts");
    const raw = (bytes) => bytes.map((b) => String.fromCodePoint(0x10ff00 + b)).join("");
    // GBK: 中文地图 and a byte GBK can't read (FF); 步兵; 测试; 新名字. The last three hold no UTF-8 sequence, so their
    // lossless text is one private-use character per byte (raw); 中文地图's C4 B5 is one (U+0135).
    const MAP_NAME = [0xd6, 0xd0, 0xce, 0xc4, 0xb5, 0xd8, 0xcd, 0xbc, 0xff], UNIT = [0xb2, 0xbd, 0xb1, 0xf8], COMMENT = [0xb2, 0xe2, 0xca, 0xd4];
    const TYPED_NAME = [0xd0, 0xc2, 0xc3, 0xfb, 0xd7, 0xd6];
    // The map's name: a string of war3map.wts (string 900) holding the GBK bytes, as an old map has it.
    const NUM = 900;
    const before = existsSync(wtsFile) ? readFileSync(wtsFile) : Buffer.from("﻿");
    const block = Buffer.concat([Buffer.from(`\r\nSTRING ${NUM}\r\n{\r\n`), Buffer.from(MAP_NAME), Buffer.from("\r\n}\r\n")]);
    const wts = Buffer.concat([before, block]), textAt = before.length + block.indexOf("{\r\n") + 3;
    await page.evaluate(`w3.workspace.writeBytes("map/war3map.wts", new Uint8Array(${lit([...wts])}))`);
    const info = await page.evaluate(`w3.workspace.readText("map/war3map.w3i.json")`);
    await page.evaluate(`w3.workspace.writeText("map/war3map.w3i.json", ${lit(JSON.stringify({ ...JSON.parse(info), name: `TRIGSTR_${NUM}` }, null, 2) + "\n")})`);
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "unam", value: raw(UNIT) }] });
    // A name is a Skin field: in war3mapSkin.w3u when the map has one.
    const unitName = () => ["war3map.w3u.json", "war3mapSkin.w3u.json"].map((n) => { try { return k.read(n).custom.find((o) => o.id === unit)?.mods?.find((m) => m.field === "unam")?.value; } catch { return undefined; } }).find((v) => v !== undefined);
    await page.evaluate(`(async () => {
      const t = await w3.workspace.readTriggers();
      const item = t?.file.items.find((i) => i.name === "Melee Initialization");
      if (!item) throw new Error("no trigger Melee Initialization in map/triggers/");
      item.description = ${lit(raw(COMMENT))};
      for (const c of t.file.items) if (c.type === 4) c.expanded = 1;
      await w3.workspace.writeTriggers({ file: t.file, custom: t.custom, stored: t.stored });
    })()`);
    await settled(page);
    await page.evaluate(`w3.editors.closeAll()`);

    const nameBox = `(() => { const l = [...document.querySelectorAll(".map-info label.form-row")].find((x) => x.querySelector(".form-label")?.textContent === "Name"); return l?.querySelector("input, textarea"); })()`;
    const nameNow = () => page.evaluate(`${nameBox}?.value ?? null`);
    const openName = async () => {
      await page.evaluate(`w3.editors.closeAll()`);
      await page.evaluate(`w3.commands.execute("w3.mapInfo.open", "description")`);
      await until("Map Properties' name box", async () => (await nameNow()) !== null, 20000);
    };
    const status = () => page.evaluate(`document.querySelector('.statusbar-item[data-id="w3.textEncoding.status"]')?.textContent ?? ""`);
    // No choice: as before (the control).
    await openName();
    if ((await nameNow()) === "中文地图" + raw([0xff]) || !(await nameNow()).includes(raw([0xd6]))) fail(`with no choice the name shows ${lit(await nameNow())}, not its bytes as before`);
    if ((await status()) !== "Texts: UTF-8") fail(`with no choice the status bar says ${lit(await status())}`);

    // GBK, by the command.
    const chosen = await k.run("w3.textEncoding.change", "gbk");
    if (chosen) return fail(`Change Map Text Encoding: ${chosen}`);
    const settingsFile = join(k.root, ".w3proj", "settings.json");
    const setting = existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, "utf8"))["map.textEncoding"] : undefined;
    if (setting !== "gbk") fail(`the project's settings hold ${lit(setting)}, not gbk`);
    if (!(await soon(async () => (await status()) === "Texts: GBK"))) fail(`with GBK chosen the status bar says ${lit(await status())}`);
    // The open Map Properties opened again with it.
    if (!(await soon(async () => (await nameNow()) === "中文地图" + raw([0xff]), 20000))) fail(`with GBK the open Map Properties shows the name ${lit(await nameNow())}`);

    // A character GBK can't write: refused, said, nothing changed.
    await page.evaluate(`(() => { const e = ${nameBox}; e.focus(); e.value = "한국"; e.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    const said = await page.evaluate(`${nameBox}.closest(".form-control").querySelector(".map-info-cut")?.textContent ?? ""`);
    if (!/can't be written in GBK/.test(said)) fail(`Hangul typed in GBK says ${lit(said)}, not that GBK can't write it`);
    if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3i.json")`)) fail("the refused text left Map Properties unsaved");
    // A text GBK has: taken, saved as its GBK bytes; the table before it stays (the map's other plain texts become
    // strings after it, as the World Editor's Map Properties does: map-info/textedit.ts).
    await page.evaluate(`(() => { const e = ${nameBox}; e.value = "新名字"; e.dispatchEvent(new Event("input", { bubbles: true })); e.blur(); })()`);
    await k.save();
    const saved = readFileSync(wtsFile);
    const want = Buffer.concat([wts.subarray(0, textAt), Buffer.from(TYPED_NAME), Buffer.from("\r\n}")]);
    if (!saved.subarray(0, want.length).equals(want)) fail(`after the edit war3map.wts holds ${lit(saved.subarray(Math.max(0, textAt - 40), textAt + 40).toString("latin1"))} around the name, not its GBK bytes in an otherwise unchanged table`);

    // The Object Editor: the unit's name readable; nothing edited, nothing changes.
    const cell = ".obj-table .obj-value-cell", input = `${cell} input:not(.color-tools-picker)`;
    await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
    await until("the unit's fields", () => page.evaluate(`!!document.querySelector("input.obj-field-search") && document.querySelectorAll(${lit(cell)}).length >= 1`), 30000);
    await retype(k.hands, "input.obj-field-search", "unam");
    await until("the unam field", () => page.evaluate(`document.querySelectorAll(${lit(input)}).length === 1`), 5000);
    const unitShown = await page.evaluate(`document.querySelector(${lit(input)})?.value ?? null`);
    if (unitShown !== "步兵") fail(`with GBK the Object Editor shows the unit's name ${lit(unitShown)}`);
    const listed = await page.evaluate(`[...document.querySelectorAll(".obj-list *")].some((e) => e.children.length === 0 && e.textContent.includes("步兵"))`);
    if (!listed) fail("with GBK the object list doesn't show the unit's name readable");
    await k.save();
    if (unitName() !== raw(UNIT)) fail(`the untouched unit name is stored as ${lit(unitName())}`);

    // The Trigger Editor: the comment readable; an edit is written in GBK.
    await page.evaluate(`w3.editors.closeAll()`);
    await k.run("w3.triggers.open");
    await until("the trigger tree", () => page.evaluate(`[...document.querySelectorAll(".trig-row.trig-gui")].some((r) => r.textContent.trim() === "Melee Initialization")`), 20000);
    await k.hands.click(".trig-row.trig-gui", "Melee Initialization");
    await until("the trigger's comment box", () => page.evaluate(`!!document.querySelector(".trig-desc-edit")`), 10000);
    const comment = await page.evaluate(`document.querySelector(".trig-desc-edit").value`);
    if (comment !== "测试") fail(`with GBK the trigger's comment shows ${lit(comment)}`);
    await page.evaluate(`(() => { const e = document.querySelector(".trig-desc-edit"); e.value = "测试 ok"; e.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await k.save();
    const savedComment = k.triggers().file.items.find((i) => i.name === "Melee Initialization")?.description;
    if (savedComment !== raw(COMMENT) + " ok") fail(`the edited comment is stored as ${lit(savedComment)}`);

    // The string table in the text editor: readable, the status bar names the encoding.
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`void w3.editors.open("map/war3map.wts", "w3.textEditor")`);
    const lines = () => page.evaluate(`[...document.querySelectorAll(".cm-content .cm-line")].map((l) => l.textContent)`);
    if (!(await soon(async () => (await lines()).includes("新名字"), 20000))) fail(`war3map.wts in the text editor shows ${lit((await lines()).slice(0, 12))}`);
    const cursor = await page.evaluate(`document.querySelector('.statusbar-item[data-id="w3.textEditor.cursor"]')?.textContent ?? ""`);
    if (!cursor.includes("GBK")) fail(`the text editor's status says ${lit(cursor)}, not GBK`);
    await page.evaluate(`w3.editors.closeAll()`);

    // Packed: the edited and the untouched texts as their GBK bytes.
    const built = resolve(k.root, await page.evaluate(`w3.workspace.project().default_output`));
    rmSync(built, { force: true });
    await page.evaluate(`void w3.commands.execute("w3.project.pack")`);
    await until("the build", () => existsSync(built), 60000).catch(() => fail("Pack Map wrote no map"));
    await settled(page);
    if (existsSync(built)) {
      const cat = (name) => spawnSync(cli, ["cat", built, name], { maxBuffer: 1 << 28 }).stdout ?? Buffer.alloc(0);
      if (!cat("war3map.wts").includes(Buffer.from(TYPED_NAME))) fail("the packed war3map.wts lacks the edited name's GBK bytes");
      if (!Buffer.concat([cat("war3map.w3u"), cat("war3mapSkin.w3u")]).includes(Buffer.from(UNIT))) fail("the packed war3map.w3u and war3mapSkin.w3u lack the unit name's GBK bytes");
      if (!cat("war3map.wtg").includes(Buffer.from([...COMMENT, ...Buffer.from(" ok")]))) fail("the packed war3map.wtg lacks the edited comment's GBK bytes");
    }

    // UTF-8 again: as before.
    const back = await k.run("w3.textEncoding.change", "utf-8");
    if (back) fail(`Change Map Text Encoding back: ${back}`);
    await openName();
    if ((await nameNow()) !== raw(TYPED_NAME)) fail(`UTF-8 again, the name shows ${lit(await nameNow())}, not its bytes`);
    if ((await status()) !== "Texts: UTF-8") fail(`UTF-8 again, the status bar says ${lit(await status())}`);
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** The map text encoding in the Sound Editor, the Source Control diff and the Campaign Editor (lib/formats/codepage.ts):
 *  with GBK chosen a dialogue's speaker name and text, both sides of a string table's diff and a campaign's texts show
 *  readable; a character GBK can't write is refused with a word and changes nothing; an edited text is written as GBK
 *  bytes and every other byte of the string table stays. */
async function codePageOtherEditors(page, found) {
  const fail = (what) => found.push(`map text encoding, other editors: ${what}`);
  const camp = join(work, "code-page-campaign");
  try {
    const k = await heightKit(page, "CodePageOthers");
    const raw = (bytes) => bytes.map((b) => String.fromCodePoint(0x10ff00 + b)).join("");
    // GBK: 步兵, 测试, 中文 (each byte pair no UTF-8 sequence: one private-use character per byte as lossless text).
    const UNIT = [0xb2, 0xbd, 0xb1, 0xf8], TEXT = [0xb2, 0xe2, 0xca, 0xd4], NAME = [0xd6, 0xd0, 0xce, 0xc4];
    const block = (n, bytes) => Buffer.concat([Buffer.from(`STRING ${n}\r\n{\r\n`), Buffer.from(bytes), Buffer.from("\r\n}\r\n\r\n")]);
    const status = () => page.evaluate(`document.querySelector('.statusbar-item[data-id="w3.textEncoding.status"]')?.textContent ?? ""`);
    const chooseGbk = async () => {
      const said = await k.run("w3.textEncoding.change", "gbk");
      if (said) throw new Error(`Change Map Text Encoding: ${said}`);
      await until("the status bar on GBK", async () => (await status()) === "Texts: GBK", 10000);
    };

    // ---- the Sound Editor: a dialogue sound whose speaker name and text are GBK strings of war3map.wts.
    const w3s = "map/war3map.w3s.json", wtsFile = join(k.root, "map", "war3map.wts");
    const before = existsSync(wtsFile) ? readFileSync(wtsFile) : Buffer.from("﻿");
    const wts = Buffer.concat([before, Buffer.from("\r\n"), block(901, UNIT), block(902, TEXT)]);
    const sound = {
      name: "gg_snd_Spoken", file: "Sound\\Interface\\GoodJob.wav", eaxEffect: "DefaultEAXON", flags: 0, fadeInRate: 10, fadeOutRate: 10, volume: 127, pitch: 1, pitchVariance: 0, priority: 8,
      channel: 0, minDistance: 0, maxDistance: 10000, distanceCutoff: 3000, coneInside: 0, coneOutside: 0, coneOutsideVolume: 0, coneOrientation: [0, 0, 0],
      variableName: "gg_snd_Spoken", assetLabel: "", assetFile: "", dialogueTextKey: 902, dialogueText: "", speakerNameKey: 901, speakerName: "", unknown1: 0,
      speakerUnitType: "hfoo", facialAnimationLabel: "", facialAnimationGroupLabel: "", facialAnimationSetFile: "", unknown2: 1,
    };
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`(async () => {
      await w3.workspace.writeBytes("map/war3map.wts", new Uint8Array(${lit([...wts])}));
      await w3.workspace.writeText(${lit(w3s)}, ${lit(JSON.stringify({ format: "w3proj.sounds/1", version: 3, sounds: [sound] }))});
      await w3.workspace.refresh();
    })()`);
    await settled(page);
    // A repository with the files as they are now, for the diff below.
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(k.root) };
    const git = (...args) => spawnSync("git", ["-c", "user.name=Smoke", "-c", "user.email=smoke@example.invalid", "-c", "core.autocrlf=false", ...args], { cwd: k.root, encoding: "utf8", env });
    const repo = git("init", "-q").status === 0 && git("add", "-A").status === 0 && git("commit", "-q", "-m", "start").status === 0;
    if (!repo) fail("the scratch repository wasn't made");
    const fields = () => page.evaluate(`[document.querySelector("input.snd-speaker-name")?.value ?? null, document.querySelector("textarea.snd-dialogue-text")?.value ?? null]`);
    const openSound = async () => {
      await page.evaluate(`w3.editors.closeAll()`);
      await page.evaluate(`w3.editors.open(${lit(w3s)})`);
      await until("the sound list", () => page.evaluate(`document.querySelectorAll("tr.snd-row").length === 1`), 20000);
      await k.hands.click("tr.snd-row:nth-child(1)");
      await until("the dialogue fields", () => page.evaluate(`!!document.querySelector("textarea.snd-dialogue-text")`), 10000);
    };
    const typeText = (value) => page.evaluate(`(() => { const t = document.querySelector("textarea.snd-dialogue-text"); t.value = ${lit(value)}; t.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    // No choice: the bytes as before (the control).
    await openSound();
    if ((await fields()).join("|") !== `${raw(UNIT)}|${raw(TEXT)}`) fail(`with no choice the Sound Editor shows ${lit(await fields())}, not the texts' bytes`);
    await chooseGbk();
    await openSound();
    if ((await fields()).join("|") !== "步兵|测试") fail(`with GBK the Sound Editor shows ${lit(await fields())}, not 步兵 and 测试`);
    // A character GBK can't write: refused, said, nothing changed.
    await k.clearToasts();
    await typeText("한국");
    await settled(page);
    if (!/can't be written in GBK/.test(await k.toasts())) fail(`Hangul typed as a dialogue text says ${lit(await k.toasts())}, not that GBK can't write it`);
    if (await page.evaluate(`w3.editors.isDirty(${lit(w3s)})`)) fail("the refused dialogue text left the Sound Editor unsaved");
    await k.clearToasts();
    // Nothing edited, saved: the string table as it was.
    await k.save();
    if (!readFileSync(wtsFile).equals(wts)) fail("a save of the Sound Editor without a change changed war3map.wts");
    // An edit: written as GBK bytes, every other byte stays.
    await typeText("测试 ok");
    await k.save();
    const want = Buffer.concat([before, Buffer.from("\r\n"), block(901, UNIT), block(902, [...TEXT, ...Buffer.from(" ok")])]);
    const saved = readFileSync(wtsFile);
    if (!saved.equals(want)) fail(`after the dialogue edit war3map.wts ends ${lit(saved.subarray(-60).toString("latin1"))}, not with the text's GBK bytes in an otherwise unchanged table`);

    // ---- the diff of the string table: both sides readable, one change.
    if (repo) {
      await page.evaluate(`w3.editors.closeAll()`);
      await page.evaluate(`void w3.editors.open("w3:diff:map/war3map.wts")`);
      const diffLines = () => page.evaluate(`[...document.querySelectorAll(".diff-pane .cm-line")].map((l) => l.textContent)`);
      const has = async (...texts) => { const l = await diffLines(); return texts.every((t) => l.includes(t)); };
      // The unchanged string 901 is folded away; the changed one shows on both sides.
      if (!(await soon(() => has("测试", "测试 ok"), 20000))) fail(`with GBK the diff of war3map.wts shows ${lit((await diffLines()).slice(-14))}, not its texts readable`);
      const head = await page.evaluate(`document.querySelector(".diff-pane .diff-head")?.textContent ?? ""`);
      if (!/\b1 change\b/.test(head)) fail(`the diff of war3map.wts says ${lit(head)}, not one change`);
    }
    await page.evaluate(`w3.editors.closeAll()`);
    const back = await k.run("w3.textEncoding.change", "utf-8");
    if (back) fail(`Change Map Text Encoding back: ${back}`);

    // ---- the Campaign Editor: the name in the campaign's string table, the author in the campaign file itself.
    rmSync(camp, { recursive: true, force: true });
    await page.evaluate(`w3.backend.invoke("project_create", { dir: ${lit(camp)}, name: "Code Page Campaign", flags: 0, maxPlayers: 0, campaign: true })`);
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(camp)}); })()`);
    await until("the campaign", () => page.evaluate(`w3.workspace.project()?.root === ${lit(camp)}`), 20000);
    const campFile = join(camp, "map", "war3campaign.w3f.json"), campWtsFile = join(camp, "map", "war3campaign.wts");
    const campWts = block(1, NAME);
    const campInfo = { format: "w3proj.campaign/1", version: 3, campaignVersion: 1, editorVersion: 6116, name: "TRIGSTR_001", difficulty: "Normal", author: raw(UNIT), description: "",
      flags: 1, background: 2, backgroundPath: "", minimapPath: "", ambientSound: 3, ambientSoundPath: "", fogStyle: 0, fogStartZ: 0, fogEndZ: 0, fogDensity: 0, fogColor: [0, 0, 0, 0], race: 0,
      unknown3: [0, 0, 0, 0, 0, 0, 1], chapters: [], mapOrder: [] };
    await page.evaluate(`(async () => {
      const root = w3.workspace.project().root, path = "map/war3campaign.w3f.json";
      await w3.workspace.writeText(path, await w3.backend.invoke("codec_canonicalize", { root, path, text: ${lit(JSON.stringify(campInfo))} }));
      await w3.workspace.writeBytes("map/war3campaign.wts", new Uint8Array(${lit([...campWts])}));
      await w3.workspace.refresh();
    })()`);
    await chooseGbk();
    const campBox = (label) => `[...document.querySelectorAll(".camp-editor label.form-row")].find((l) => l.querySelector(".form-label")?.textContent === ${lit(label)})?.querySelector("input.form-input, textarea.form-input")`;
    const campValue = (label) => page.evaluate(`${campBox(label)}?.value ?? null`);
    const campType = (label, value) => page.evaluate(`(() => { const e = ${campBox(label)}; e.focus(); e.value = ${lit(value)}; e.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.commands.execute("w3.campaign.open", "general")`);
    await until("the Campaign Editor", async () => (await campValue("Name")) !== null, 20000);
    if ((await campValue("Name")) !== "中文" || (await campValue("Author")) !== "步兵") fail(`with GBK the Campaign Editor shows the name ${lit(await campValue("Name"))} and the author ${lit(await campValue("Author"))}, not 中文 and 步兵`);
    await campType("Author", "한국");
    const refused = await page.evaluate(`${campBox("Author")}.closest(".form-control").querySelector(".camp-refused")?.textContent ?? ""`);
    if (!/can't be written in GBK/.test(refused)) fail(`Hangul typed as the campaign's author says ${lit(refused)}, not that GBK can't write it`);
    if (await page.evaluate(`w3.editors.isDirty("map/war3campaign.w3f.json")`)) fail("the refused author left the Campaign Editor unsaved");
    await campType("Author", "步兵 ok");
    await k.save();
    const author = JSON.parse(readFileSync(campFile, "utf8")).author;
    if (author !== raw(UNIT) + " ok") fail(`the edited author is stored as ${lit(author)}, not its GBK bytes`);
    if (!readFileSync(campWtsFile).equals(campWts)) fail("a save of the Campaign Editor without a change to the name changed war3campaign.wts");
  } catch (e) { fail(e.message); } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await page.evaluate(`w3.workspace.close()`).catch(() => {});
    rmSync(camp, { recursive: true, force: true });
    await restoreWindow(page);
  }
}

/** Map Properties keeps its undo history when the terrain editor saves (the terrain file is one it watches, for its tileset
 *  hint): an edit made and saved, then a sculpt saved in the terrain editor, still undoes. */
async function mapInfoUndoKept(page, found) {
  try {
  const fail = (what) => found.push(`Map Properties undo: ${what}`);
  const k = await heightKit(page, "MapInfoUndo");
  const W3I = "map/war3map.w3i.json";
  const field = `(() => { const l = [...document.querySelectorAll(".map-info label.form-row")].find((x) => x.querySelector(".form-label")?.textContent === "Name"); return l?.querySelector("input, textarea"); })()`;
  const nameNow = () => page.evaluate(`${field}?.value ?? null`);
  const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(W3I)})`);
  await page.evaluate(`w3.commands.execute("w3.mapInfo.open", "description")`);
  await until("Map Properties' name box", async () => (await nameNow()) !== null, 20000);
  const before = await nameNow();
  await page.evaluate(`(() => { const e = ${field}; e.value = "Undo Kept"; e.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  if (!(await dirty())) return fail("editing the name didn't mark Map Properties changed (control)");
  await k.save();
  if (await dirty() || (await nameNow()) !== "Undo Kept") return fail(`after its save: ${await dirty() ? "still changed" : `name ${await nameNow()}`}`);
  // The terrain editor saves a sculpt: the terrain file it writes is one Map Properties shows.
  await k.tool("sculpt_terrain", { mode: "raise", amount: 96, left: -512, bottom: -512, right: 512, top: 512 });
  await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
  await k.save();
  await page.evaluate(`w3.editors.open(${lit(W3I)})`);
  await until("Map Properties in front", async () => (await nameNow()) !== null, 20000);
  if ((await nameNow()) !== "Undo Kept") return fail(`the edit was lost by the terrain save: name ${await nameNow()}`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  if (!(await soon(async () => (await nameNow()) === before && (await dirty())))) fail(`undo after the terrain save did nothing: name ${await nameNow()}, changed ${await dirty()} (the History was thrown away)`);
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** Setting pack.attributes (off by default): Pack Release .w3x writes no (attributes) and the archive `w3proj pack` writes
 *  for the project; on, the archive `w3proj pack --attributes` writes, byte for byte, with its (attributes). */
async function packAttributes(page, found) {
  try {
  const fail = (what) => found.push(`pack attributes: ${what}`);
  const k = await heightKit(page, "PackAttributes");
  await k.tool("place_objects", { objects: [{ id: "LTlt", x: 0, y: 0 }], ignoreRoom: true });
  await k.tool("place_objects", { objects: [{ id: "hfoo", x: 256, y: 0, player: 1 }], ignoreRoom: true });
  await k.save();
  const built = resolve(k.root, await page.evaluate(`w3.workspace.project().default_output`));
  /** Pack Release .w3x, as the user runs it; the map it wrote. */
  const appPack = async () => {
    rmSync(built, { force: true });
    await page.evaluate(`void w3.commands.execute("w3.project.pack")`);
    await until("the build", () => existsSync(built), 60000);
    await settled(page);
    return readFileSync(built);
  };
  /** The CLI on the same project as the app left it: the strings the app pruned already, its script as it is. */
  const cliPack = (name, extra) => {
    const out = join(work, name);
    const r = spawnSync(cli, ["pack", k.root, "-o", out, "--keep-unused-strings", "--keep-script", "--game", "none", ...extra], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`w3proj pack ${extra.join(" ")}: ${(r.stdout + r.stderr).slice(-300)}`);
    return readFileSync(out);
  };
  const attributesOf = (map) => {
    const r = spawnSync(cli, ["cat", map, "(attributes)"], { maxBuffer: 1 << 26 });
    return r.status === 0 ? r.stdout : null;
  };
  if ((await k.setting("pack.attributes")) !== false) fail(`pack.attributes isn't off by default: ${lit(await k.setting("pack.attributes"))}`);
  const off = await appPack();
  if (!off.equals(cliPack("pack-attributes-cli-off.w3x", []))) fail("with the setting off, the app's pack isn't the archive `w3proj pack` writes");
  if (attributesOf(built)) fail("with the setting off, the app's pack has an (attributes)");

  await page.evaluate(`w3.settings.set("pack.attributes", true)`);
  const on = await appPack();
  const cliOn = cliPack("pack-attributes-cli-on.w3x", ["--attributes"]);
  if (on.equals(off)) fail("with the setting on, the app's pack is the one without (control)");
  if (!on.equals(cliOn)) fail(`with the setting on, the app's pack (${on.length} bytes) isn't the archive \`w3proj pack --attributes\` writes (${cliOn.length} bytes)`);
  const own = attributesOf(built), theirs = attributesOf(join(work, "pack-attributes-cli-on.w3x"));
  if (!own) fail("with the setting on, the app's pack has no (attributes)");
  else if (!theirs || !own.equals(theirs)) fail("the app's (attributes) isn't the CLI's");
  const verify = spawnSync(cli, ["verify", "-q", built, "--game", "none"], { encoding: "utf8" });
  if (verify.status !== 0) fail(`the app's pack with (attributes) doesn't verify: ${(verify.stdout + verify.stderr).slice(-300)}`);
  } finally {
    await page.evaluate(`w3.settings.set("pack.attributes", undefined)`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Setting pack.listLocaleTables (off by default): with a German string table (`_Locales/deDE.w3mod/war3map.wts`) the
 *  import list doesn't name, Pack Release .w3x packs the list as the project has it; on, the packed war3map.imp names
 *  the table (flags 21) and the map is the archive `w3proj pack --list-locale-tables` writes, byte for byte; the project's
 *  own import list is left as it was either way. */
async function packLocaleTables(page, found) {
  try {
  const fail = (what) => found.push(`pack locale tables: ${what}`);
  const k = await heightKit(page, "PackLocaleTables");
  const table = join(k.root, "map", "_Locales", "deDE.w3mod", "war3map.wts");
  mkdirSync(dirname(table), { recursive: true });
  writeFileSync(table, "STRING 1\r\n{\r\nDeutsch\r\n}\r\n");
  await page.evaluate(`w3.workspace.refresh()`);
  await k.save();
  const impFile = join(k.root, "map", "war3map.imp.json");
  const impBefore = existsSync(impFile) ? readFileSync(impFile) : null;
  const built = resolve(k.root, await page.evaluate(`w3.workspace.project().default_output`));
  const appPack = async () => {
    rmSync(built, { force: true });
    await page.evaluate(`void w3.commands.execute("w3.project.pack")`);
    await until("the build", () => existsSync(built), 60000);
    await settled(page);
    return readFileSync(built);
  };
  const cliPack = (name, extra) => {
    const out = join(work, name);
    const r = spawnSync(cli, ["pack", k.root, "-o", out, "--keep-unused-strings", "--keep-script", "--game", "none", ...extra], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`w3proj pack ${extra.join(" ")}: ${(r.stdout + r.stderr).slice(-300)}`);
    return readFileSync(out);
  };
  const impOf = (map) => {
    const r = spawnSync(cli, ["cat", map, "war3map.imp"], { maxBuffer: 1 << 26 });
    return r.status === 0 ? r.stdout.toString("latin1") : "";
  };
  const TABLE = "_Locales\\deDE.w3mod\\war3map.wts";
  if ((await k.setting("pack.listLocaleTables")) !== false) fail(`pack.listLocaleTables isn't off by default: ${lit(await k.setting("pack.listLocaleTables"))}`);
  const off = await appPack();
  if (impOf(built).includes(TABLE)) fail("with the setting off, the packed import list names the German table");
  if (!off.equals(cliPack("pack-locale-cli-off.w3x", []))) fail("with the setting off, the app's pack isn't the archive `w3proj pack` writes");

  await page.evaluate(`w3.settings.set("pack.listLocaleTables", true)`);
  const on = await appPack();
  const imp = impOf(built);
  if (!imp.includes(`\x15${TABLE}\0`)) fail(`with the setting on, the packed import list doesn't name the German table with flags 21: ${lit(imp)}`);
  if (!on.equals(cliPack("pack-locale-cli-on.w3x", ["--list-locale-tables"]))) fail("with the setting on, the app's pack isn't the archive `w3proj pack --list-locale-tables` writes");
  const impAfter = existsSync(impFile) ? readFileSync(impFile) : null;
  if (String(impAfter) !== String(impBefore)) fail("packing with the setting on changed the project's own import list");
  const verify = spawnSync(cli, ["verify", "-q", built, "--game", "none"], { encoding: "utf8" });
  if (verify.status !== 0) fail(`the app's pack with the table listed doesn't verify: ${(verify.stdout + verify.stderr).slice(-300)}`);
  } finally {
    await page.evaluate(`w3.settings.set("pack.listLocaleTables", undefined)`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** What must not cost a user's files (data-safety-2), in the real app and on the real disk:
 *  1. The Pathing Editor never writes over pathing overrides it couldn't read (a subterrain's pathing.txt), unless the
 *     user chose to start anew, and then a backup of them is kept (under a name no earlier backup has).
 *  2. fs_exists answers a path in a folder it may not look into with an error, not "not there" (not on Windows).
 *  3. On Linux two project files that differ only in case are two files: a write to one is neither the other's entry nor
 *     hides the other's outside change, and opening the project says they can't both go into the map archive.
 *  4. On Linux files an older version left with a `\` in their name (next to the project) are found when it opens, left
 *     alone when the user says so, and otherwise moved where they belong (a copy of what is there is deleted, a file that
 *     differs from what is there stays). Checkpoints go to build/checkpoints/recovered, where the next checkpoint's
 *     pruning counts them with the others. */
async function dataSafety(page, found) {
  try {
  const fail = (what) => found.push(`data safety: ${what}`);
  const k = await heightKit(page, "DataSafety");
  const { hands, root } = k;
  const pathing = join(root, ".w3proj", "pathing.json"), bak = join(root, "build", "pathing.json.bak");
  const txt = join(root, "map", "terrain", "main", "pathing.txt");
  const read = (p) => (existsSync(p) ? readDiskFile(p, "utf8") : null);
  const editorUp = () => until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt" && !!document.querySelector(".model-stage canvas") && !!document.querySelector(".terrain-tab")`), 30000);
  /** The terrain editor opened again: the Pathing Editor reads its file when the editor is made. Both callers leave a
   *  pathing.txt it has to say something about: that word is waited for (the check after it says if it's missing). */
  const reopen = async () => {
    const heard = await page.evaluate(`window.__warned.length`);
    await page.evaluate(`w3.editors.closeAll()`);
    await settled(page);
    await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
    await editorUp();
    await settled(page);
    await k.tab("Pathing");
    await soon(async () => (await page.evaluate(`window.__warned.length`)) > heard, 20000);
    await settled(page);
  };
  const warned = () => page.evaluate(`window.__warned.splice(0)`);
  const answer = (a) => page.evaluate(`window.__answer = ${lit(a)}`);
  /** A drag across the middle of the map with the Pathing tab's brush, then a save (which waits for the app at rest
   *  first: the stroke landed). */
  const stroke = async () => {
    const c = await hands.where(".model-stage canvas");
    await hands.drag({ x: c.x - 60, y: c.y }, { x: c.x + 60, y: c.y });
    await k.save();
  };
  const dirty = () => page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`);
  await page.evaluate(`(() => { window.__warned = []; window.__answer = undefined; window.__dataSafetyWarn = w3.window.showWarning; w3.window.showWarning = async (m, ...a) => { window.__warned.push(m); return window.__answer; }; })()`);
  const locked = join(work, "data-safety-locked");
  try {
    // A project's overrides are in its subterrains' pathing.txt (the app reads and writes them as .w3proj/pathing.json).
    // What fails of part 1 is reported, and parts 2 to 4 still run.
    let said;
    try {
    const overrides = () => page.evaluate(`w3.workspace.readText(".w3proj/pathing.json").then((t) => JSON.parse(t), (e) => String(e))`);
    // ---- 1a. A pathing.txt that can't be read: said on opening, painting asks, Cancel writes nothing and leaves no undo step ----
    mkdirSync(dirname(txt), { recursive: true });
    const broken = "0 0 0a 02\ngarbage\n";
    writeFileSync(txt, broken);
    await reopen();
    said = await warned();
    if (!said.some((m) => m.includes("pathing.json is there, but it can't be read") && m.includes("pathing.txt line 2"))) fail(`opening with a broken pathing.txt said ${lit(said)}`);
    const notice = await page.evaluate(`document.querySelector(".pathing-notice")?.textContent ?? null`);
    if (!/can't be read: painting is off/.test(notice ?? "")) fail(`the Pathing tab doesn't say painting is off: ${lit(notice)}`);
    await answer("Cancel");
    await stroke();
    said = await warned();
    if (!said.some((m) => m.includes("Start a new file") || m.includes("start a new overrides file"))) fail(`painting over a broken pathing.txt asked ${lit(said)}`);
    if (read(txt) !== broken) fail("a stroke after Cancel wrote over the broken pathing.txt");
    if (await dirty()) fail("a refused stroke left the terrain editor with unsaved changes");
    // ---- 1b. Choosing a new file: the next stroke paints, the save keeps the old file's text in pathing.json.bak ----
    await answer("Start a new file");
    await stroke();
    if (read(txt) !== broken) fail("the stroke that asked painted too");
    await stroke();
    const fresh = await overrides();
    if (!fresh || fresh.width !== 256 || !(fresh.cells?.length > 0)) fail(`after choosing a new file the save wrote ${lit(fresh)?.slice(0, 120)} (pathing.txt: ${lit(read(txt))?.slice(0, 80)})`);
    if (read(txt)?.includes("garbage")) fail("the new pathing.txt still holds the broken line");
    const kept = (text) => `# map/terrain/main/pathing.txt\n${text}`;
    if (read(bak) !== kept(broken)) fail(`the broken pathing.txt wasn't kept in pathing.json.bak (${lit(read(bak))})`);
    if (existsSync(pathing)) fail("the save wrote .w3proj/pathing.json in a split project");
    // ---- 1c. Broken once more: Cancel writes nothing; a new file backs it up under a name not yet taken ----
    const brokenAgain = "nothing of this is a cell\n";
    writeFileSync(txt, brokenAgain);
    await reopen();
    said = await warned();
    if (!said.some((m) => m.includes("pathing.txt line 1"))) fail(`opening with the second broken pathing.txt said ${lit(said)}`);
    await answer("Cancel");
    await stroke();
    if (!(await warned()).some((m) => m.includes("Start a new file") || m.includes("start a new overrides file"))) fail("painting over the second broken pathing.txt asked nothing");
    if (read(txt) !== brokenAgain) fail("a stroke after Cancel wrote over the second broken pathing.txt");
    await answer("Start a new file");
    await stroke();
    await stroke();
    const replaced = await overrides();
    if (replaced?.width !== 256 || !(replaced.cells?.length > 0)) fail(`the second new file is ${lit(replaced)?.slice(0, 120)}`);
    if (read(`${bak}2`) !== kept(brokenAgain)) fail(`the second broken pathing.txt wasn't kept in pathing.json.bak2 (${lit(read(`${bak}2`))})`);
    if (read(bak) !== kept(broken)) fail("the second backup wrote over the first");
    } catch (e) {
      fail(`part 1 (pathing overrides): ${e.message ?? e}`);
    }
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    rmSync(txt, { force: true });

    if (process.platform === "win32") return;
    // ---- 2. A file in a folder that can't be looked into: an error, not "not there" ----
    mkdirSync(locked, { recursive: true });
    writeFileSync(join(locked, "war3campaign.w3f"), "c");
    chmodSync(locked, 0o000);
    let lookable = true;
    try { readdirSync(locked); } catch { lookable = false; }
    if (lookable) console.log("  data safety: part 2 skipped (a mode-0 folder can still be looked into, as root)");
    if (!lookable) {
      const r = await page.evaluate(`w3.backend.invoke("fs_exists", { path: ${lit(join(locked, "war3campaign.w3f"))} }).then((v) => ({ v }), (e) => ({ e: String(e) }))`);
      if (!/can't be checked/.test(r.e ?? "")) fail(`fs_exists in a folder that can't be looked into answered ${lit(r)}`);
    }
    chmodSync(locked, 0o755);
    const r = await page.evaluate(`w3.backend.invoke("fs_exists", { path: ${lit(join(locked, "war3campaign.w3f"))} })`);
    if (r !== true) fail(`fs_exists of a file that is there answered ${r} (control)`);

    // ---- 3. Two files that differ only in case ----
    writeFileSync(join(root, "map", "Notes.txt"), "theirs");
    writeFileSync(join(root, "map", "notes.txt"), "x");
    await page.evaluate(`w3.workspace.refresh()`);
    await page.evaluate(`w3.workspace.writeText("map/notes.txt", "mine, longer")`);
    if (read(join(root, "map", "Notes.txt")) !== "theirs") fail("a write to map/notes.txt changed map/Notes.txt");
    const sizes = await page.evaluate(`Object.fromEntries(w3.workspace.files().filter((f) => /^map\\/notes\\.txt$/i.test(f.path)).map((f) => [f.path, f.size]))`);
    if (sizes["map/Notes.txt"] !== 6 || sizes["map/notes.txt"] !== 12) fail(`the file list after writing one of two names that differ in case: ${lit(sizes)}`);
    writeFileSync(join(root, "map", "Notes.txt"), "theirs, changed");
    const changed = await page.evaluate(`w3Workbench.workspace.externalChanges().then((s) => [...s])`);
    if (JSON.stringify(changed) !== JSON.stringify(["map/Notes.txt"])) fail(`an outside change to map/Notes.txt next to our map/notes.txt was reported as ${lit(changed)}`);

    // ---- 4. Stray files of an older version next to the project ----
    const BS = String.fromCharCode(92);
    const name = basename(root), parent = dirname(root);
    const stray = (file) => join(parent, [name, "build", "checkpoints", file].join(BS));
    const checkpoints = join(root, "build", "checkpoints");
    // Stray checkpoints go to build/checkpoints/recovered, where the number kept counts them with the others.
    const recovered = join(checkpoints, "recovered");
    const oldCheckpoint = `${name} 2020-01-01 10-00-00.w3x`;
    mkdirSync(recovered, { recursive: true });
    writeFileSync(join(recovered, "copy.w3x"), "same");
    writeFileSync(join(recovered, "clash.w3x"), "them");
    writeFileSync(stray(oldCheckpoint), "stray");
    writeFileSync(stray("copy.w3x"), "same");
    writeFileSync(stray("clash.w3x"), "mine");
    const strays = () => readdirSync(parent).filter((f) => f.includes(BS)).sort();
    const openAgain = async () => {
      await page.evaluate(`w3.commands.execute("w3.project.close")`);
      await until("the project closed", () => page.evaluate(`w3.workspace.project() == null`), 20000);
      await settled(page);
      await page.evaluate(`w3.commands.execute("w3.project.open", ${lit(root)})`);
      await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`), 20000);
    };
    await answer("Leave them");
    await openAgain();
    await until("the question about stray files", async () => (await page.evaluate(`window.__warned.length`)) >= 2, 20000).catch(() => {});
    said = await warned();
    if (!said.some((m) => m.includes("map/Notes.txt") && m.includes("map/notes.txt") && m.includes("differ only in case"))) fail(`opening a project with map/Notes.txt and map/notes.txt said ${lit(said)}`);
    const question = said.find((m) => m.includes("left by an older version on Linux"));
    if (!question) fail(`opening a project with stray files said ${lit(said)}`);
    else if (!/3 files/.test(question) || !/1 file can be moved/.test(question) || !/1 file is a copy/.test(question) || !/1 file can't be moved/.test(question)) fail(`the question about stray files: ${question}`);
    else if (!/Checkpoints go to build\/checkpoints\/recovered, where they count toward the number kept/.test(question)) fail(`the question doesn't say where checkpoints go: ${question}`);
    // "Leave them" must not move anything: time for a move that must not happen, nothing to wait for.
    await sleep(500);
    if (strays().length !== 3) fail(`"Leave them" changed the stray files: ${strays().join(", ")}`);
    await answer("Move and delete copies");
    await openAgain();
    await until("the stray file moved", () => existsSync(join(recovered, oldCheckpoint)), 20000).catch(() => fail("the stray checkpoint wasn't moved into build/checkpoints/recovered"));
    // The rest of the move done: only the stray that differs from what is there is left.
    await soon(() => strays().length === 1, 20000);
    await settled(page);
    if (read(join(recovered, oldCheckpoint)) !== "stray") fail("the moved checkpoint differs");
    if (existsSync(join(checkpoints, oldCheckpoint))) fail("the stray checkpoint went among the checkpoints that are pruned");
    if (read(join(recovered, "copy.w3x")) !== "same" || read(join(recovered, "clash.w3x")) !== "them") fail("a file where a stray belonged was changed");
    if (JSON.stringify(strays()) !== JSON.stringify([[name, "build", "checkpoints", "clash.w3x"].join(BS)])) fail(`after moving, the stray files left are ${lit(strays())}`);
    if (read(stray("clash.w3x")) !== "mine") fail("the stray that differs from what is there was changed");
    // The next checkpoint with one kept: an old one in build/checkpoints goes (control), and the recovered one, older than it.
    const oldKept = `${name} 2020-01-02 10-00-00.w3x`;
    writeFileSync(join(checkpoints, oldKept), "old");
    // Packing refuses two names that differ only in case (section 3).
    rmSync(join(root, "map", "notes.txt"), { force: true });
    await page.evaluate(`w3.workspace.refresh()`);
    const keep = await page.evaluate(`w3.settings.inspect("checkpoints.keep").user ?? null`);
    try {
      await page.evaluate(`w3.settings.set("checkpoints.keep", 1)`);
      await page.evaluate(`w3.commands.execute("w3.checkpoints.create", { quiet: true })`);
    } finally {
      await page.evaluate(`w3.settings.set("checkpoints.keep", ${keep === null ? "undefined" : JSON.stringify(keep)})`);
    }
    if (existsSync(join(checkpoints, oldKept))) fail("with checkpoints.keep = 1 the old checkpoint wasn't pruned (control)");
    // Recovered checkpoints count toward the number kept like the others: the 2020 one is the oldest, so it goes too.
    if (existsSync(join(recovered, oldCheckpoint))) fail("with checkpoints.keep = 1 the recovered checkpoint wasn't pruned with the others");
  } finally {
    if (existsSync(locked)) { chmodSync(locked, 0o755); rmSync(locked, { recursive: true, force: true }); }
    await page.evaluate(`(() => { if (window.__dataSafetyWarn) w3.window.showWarning = window.__dataSafetyWarn; window.__dataSafetyWarn = null; })()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** A save that has to sync the players into war3map.w3i (an object was placed) while that file is there but can't be
 *  read is refused as a whole: the message says so, no file of the map changes, the edit stays unsaved. With the file
 *  readable again the same save goes through (control). editdoc.test.ts covers mapDocProblem; this is the save. */
async function playerSyncRefused(page, found) {
  const fail = (what) => found.push(`player sync refused: ${what}`);
  const k = await heightKit(page, "PlayerSyncRefused");
  try {
    await page.evaluate(`w3.settings.set("script.generateOnSave", false)`);
    await k.save();
    const map = join(k.root, "map");
    const w3iPath = join(map, "war3map.w3i.json"), rawPath = join(map, "war3map.w3i");
    if (!existsSync(w3iPath)) return fail("the new map has no war3map.w3i.json (control)");
    const good = readFileSync(w3iPath);
    const sloc = k.units().find((u) => u.id === "sloc");
    if (!sloc) return fail("the new map has no start location (control)");
    const unitsBefore = readMapFile(join(map, "war3mapUnits.doo.json"), "utf8");
    // A start location nudged by hand (a tool's placement is written at once, without this save): 64 east, unsaved.
    await k.look(sloc.position[0], sloc.position[1], { id: "sloc", x: sloc.position[0], y: sloc.position[1] });
    await k.focusMap();
    await k.hands.key("6", "Numpad6", 102);
    if (!(await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`))) return fail("the nudged start location left the terrain editor saved (control)");
    rmSync(w3iPath);
    writeFileSync(rawPath, Buffer.from("not a map info"));
    const bad = snapshot(map);
    await settled(page);
    const err = await page.evaluate(`w3.editors.saveAll().then(() => null, (e) => String(e?.message ?? e))`);
    await settled(page);
    const toasts = await k.toasts();
    if (!/Not saved: .*war3map\.w3i can't be read/.test(`${err} ${toasts}`)) fail(`the save wasn't refused over war3map.w3i: ${lit(err)} / ${lit(toasts.slice(0, 200))}`);
    const after = snapshot(map);
    const moved = [...new Set([...bad.keys(), ...after.keys()])].filter((f) => bad.get(f) !== after.get(f));
    if (moved.length) fail(`the refused save changed ${moved.join(", ")}`);
    if (!readFileSync(rawPath).equals(Buffer.from("not a map info"))) fail("the unreadable war3map.w3i was changed");
    if (readMapFile(join(map, "war3mapUnits.doo.json"), "utf8") !== unitsBefore) fail("the refused save wrote the moved start location");
    if (!(await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`))) fail("the terrain editor isn't unsaved after a refused save");
    // Control: readable again, the same save goes through and moves the start.
    rmSync(rawPath);
    writeFileSync(w3iPath, good);
    await page.evaluate(`w3.workspace.refresh()`);
    await k.save();
    const moved2 = k.units().find((u) => u.id === "sloc")?.position[0];
    if (moved2 !== sloc.position[0] + 64) fail(`with war3map.w3i readable again the save left the start at x ${moved2}, not ${sloc.position[0] + 64}`);
  } finally {
    await page.evaluate(`w3.settings.set("script.generateOnSave", undefined)`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Map Properties' water, zoom and fog boxes with real keys (map-info/numbers.ts typing rules): the water and zoom boxes
 *  drop "-" and "." as they are typed, the fog boxes keep them; and an edit that breaks a pair (zoom maximum below the
 *  default, water maximum below the minimum, fog End below Start) shows the neighbouring box moved at once. */
async function mapNumberTyping(page, found) {
  try {
  const fail = (what) => found.push(`map number typing: ${what}`);
  const k = await heightKit(page, "NumberTyping");
  const { hands } = k;
  const w3i = "map/war3map.w3i.json";
  await page.evaluate(`w3.editors.closeAll()`);
  await page.evaluate(`w3.editors.open(${lit(w3i)})`);
  await until("Map Properties", () => page.evaluate(`!!document.querySelector(".map-info .form-nav")`), 20000);
  const section = async (label) => {
    await page.evaluate(`[...document.querySelectorAll(".map-info .form-nav-item")].find((b) => b.textContent === ${lit(label)})?.click()`);
    await settled(page);
  };
  const box = (key) => `document.querySelector(".map-info input[data-field=${key}]")`;
  const shown = (key) => page.evaluate(`${box(key)}?.value ?? null`);
  /** Types `text` over the box's value (the keys, not a script's value): what the box shows then, before it is left. */
  const typeIn = async (key, text) => {
    await until(`the ${key} box`, () => page.evaluate(`!!${box(key)}`), 10000).catch(() => fail(`Map Properties has no ${key} box`));
    if (!(await page.evaluate(`!!${box(key)}`))) return null;
    await page.evaluate(`${box(key)}.dataset.smoke = "num"`);
    await hands.click("[data-smoke=num]");
    await hands.chord("Ctrl+A");
    for (const ch of text) await hands.type(ch); // one key at a time: the box filters after each
    const typed = await shown(key);
    await hands.chord("Tab");
    await settled(page);
    await page.evaluate(`document.querySelectorAll("[data-smoke=num]").forEach((e) => delete e.dataset.smoke)`);
    return typed;
  };
  const expect = async (key, text, whileTyped, left) => {
    const typed = await typeIn(key, text);
    if (typed === null) return;
    if (typed !== whileTyped) fail(`${text} typed into ${key} shows ${lit(typed)}, the World Editor's box ${lit(whileTyped)}`);
    if ((await shown(key)) !== left) fail(`${key} typed ${text} and left shows ${lit(await shown(key))}, not ${lit(left)}`);
  };
  const neighbour = async (key, want, why) => {
    if ((await shown(key)) !== want) fail(`${why}: the ${key} box shows ${lit(await shown(key))}, not ${lit(want)}`);
  };
  // Zoom: digits only, "-2.000" is 2000; the default is pulled down under a maximum typed below it.
  await section("Options");
  await expect("zoomMax", "3000", "3000", "3000"); // a new map's zoom is 0 in all three: a default needs a maximum above it
  await expect("zoomDefault", "2800", "2800", "2800");
  await expect("zoomMax", "-2.000", "2000", "2000");
  await neighbour("zoomDefault", "2000", "a zoom maximum typed below the default");
  // Letters only: the box is empty, that is 0 and the range's lowest (1250), and the pair follows; no "change" comes from
  // the webview when the last key was dropped by the box's filter, so leaving the box has to take it.
  await expect("zoomMax", "abc", "", "1250");
  await neighbour("zoomDefault", "1250", "a zoom maximum typed as letters");
  // Water: "-5.5" is 55; the minimum is pushed down to a maximum typed below it.
  await section("Environment");
  await expect("waterMinOpacity", "-5.5", "55", "55");
  await expect("waterMaxOpacity", "40", "40", "40");
  await neighbour("waterMinOpacity", "40", "a water maximum typed below the minimum");
  // Fog: the box keeps "-5.5" while typing (the value, left, is pulled to 0); End below Start moves Start.
  await expect("terrainFogLinearStart", "-5.5", "-5.5", "0");
  await expect("terrainFogLinearStart", "9000", "9000", "9000");
  await expect("terrainFogLinearEnd", "100", "100", "100");
  await neighbour("terrainFogLinearStart", "100", "a fog End typed below Start");
  await expect("fogStart", "50.25", "50.25", "50.25");
  await expect("fogEnd", "10", "10", "10");
  await neighbour("fogStart", "10", "a fog End Z typed below Start Z");
  // The typed values are the map's: saved, and the file holds them.
  await k.save();
  const info = k.read("war3map.w3i.json");
  if (info.cameraZoom?.max !== 1250 || info.cameraZoom?.default !== 1250) fail(`the saved camera zoom is ${lit(info.cameraZoom)}`);
  if (info.terrainFog && (info.terrainFog.linearStart !== 100 || info.terrainFog.linearEnd !== 100)) fail(`the saved terrain fog is ${lit(info.terrainFog)}`);
  if (await page.evaluate(`w3.editors.isDirty(${lit(w3i)})`)) fail("Map Properties is unsaved after the save");
  } finally {
    await restoreWindow(page).catch(() => {});
  }
}

/** Ctrl+S with the cursor still in a field of an editor that takes a field's text when the field is left (its `change`
 *  event): the save has the typed text and leaves the tab saved. A key doesn't leave the field, so the save used to go
 *  without the text, and the tab stayed saved too until the field was left. The Object Editor (a value cell), Map
 *  Properties (a number field), Gameplay Constants and the Sound Editor (the workbench's step before a save, EditorService.commitField). */
async function typedFieldSave(page, found) {
  try {
  const fail = (what) => found.push(`typed field save: ${what}`);
  // The buffs' game data is held back from the start (the Object Manager loads every kind as a project opens) until
  // released below, so that "+ New" comes while it loads. A run that loaded it before can't hold it.
  await page.evaluate(`(() => {
    const g = w3Workbench.game, read = (g.__read ??= g.readText);
    const held = window.__heldBuffs = { reads: 0 };
    held.hold = new Promise((r) => { held.release = r; setTimeout(r, 120000); });
    g.readText = async function (p, ...rest) { if (/AbilityBuff/i.test(String(p))) { held.reads++; await held.hold; } return read.call(this, p, ...rest); };
  })()`);
  const k = await heightKit(page, "TypedField").catch(async (e) => {
    await page.evaluate(`(() => { window.__heldBuffs?.release(); const g = w3Workbench.game; if (g.__read) g.readText = g.__read; })()`);
    throw e;
  });
  const { hands, root } = k;
  const dirty = (path) => page.evaluate(`w3.editors.isDirty(${lit(path)})`);
  const mark = (expr) => page.evaluate(`(() => { const e = ${expr}; if (e) e.dataset.smoke = "typed"; return !!e; })()`);
  /** Types over the text of the field `expr` finds (once the editor has stopped drawing it again), then Ctrl+S at once.
   *  `unsaved`: the tab of that file must count as unsaved before the save (what was typed is a change). */
  const typeAndSave = async (what, expr, text, unsaved) => {
    // The field found, then the app at rest with no game file still being read (what an editor draws its fields again
    // for), and the field found then the one marked before: the editor has stopped drawing it again.
    await until(what, async () => {
      if (!(await mark(expr))) return false;
      await settled(page);
      return page.evaluate(`w3Workbench.game.readsPending === 0 && (${expr})?.dataset.smoke === "typed"`);
    }, 20000);
    // A toast of an earlier check can cover the field (seen on Windows: "Packed 17 files …" over the Object Editor's cell).
    await k.clearToasts();
    await hands.click("[data-smoke=typed]");
    await hands.chord("Ctrl+A");
    await hands.type(text);
    // Control: still in the field and not committed yet, as Ctrl+S finds it.
    const before = await page.evaluate(`document.activeElement?.dataset.smoke === "typed"`);
    if (!before) fail(`the field didn't have the focus when ${text} was typed (control)`);
    if (unsaved && !(await dirty(unsaved))) fail(`with ${text} typed into ${what} and not committed yet, the tab says it has no unsaved changes`);
    await hands.chord("Ctrl+S");
  };
  try {
    // ---- The Object Editor right after opening: "+ New" waits for the game data and shows the browser (it asked for
    // a bare id while the data was loading) ----
    const w3h = "map/war3map.w3h.json";
    await page.evaluate(`w3.editors.closeAll()`);
    if (!existsSync(join(root, w3h))) await page.evaluate(`w3.workspace.writeText(${lit(w3h)}, JSON.stringify({ format: "w3proj.objects/1", version: 3, original: [], custom: [] }))`);
    await page.evaluate(`(() => { window.__typedBox = { kept: w3.window.inputBox, asked: [] }; w3.window.inputBox = async (o) => { window.__typedBox.asked.push(o?.prompt ?? ""); return undefined; }; })()`);
    try {
      await page.evaluate(`w3.editors.open(${lit(w3h)})`);
      await until("the buff list", () => page.evaluate(`!!document.querySelector("input.obj-search")`), 30000);
      // The click comes at once (a script's click, not the slower WebDriver one), while the data still loads.
      const loading = await page.evaluate(`(() => {
        const loading = document.querySelector(".obj-status")?.textContent === "Loading game data…";
        [...document.querySelectorAll(".obj-toolbar-buttons button")].find((b) => b.textContent === "+ New").click();
        return loading;
      })()`);
      // Time for a question that must not come while the data is held back: nothing to wait for.
      await sleep(800);
      const asked = await page.evaluate(`window.__typedBox.asked`);
      if (asked.length) fail(`"+ New" right after opening the Object Editor, with the game data still loading, asked ${lit(asked)} instead of showing the object browser`);
      await page.evaluate(`window.__heldBuffs.release()`);
      await until("the object browser", () => page.evaluate(`document.querySelectorAll(".picker-rows > *").length > 5`), 30000)
        .catch(() => fail(`"+ New" right after opening the Object Editor didn't show the object browser once the game data was there`));
      if (!loading) console.log("  typed field save: the buffs' game data was there already (an earlier check loaded it), so \"+ New\" right after opening proved nothing this run");
      await page.evaluate(`document.querySelector("input.picker-search")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    } finally {
      await page.evaluate(`(() => {
        if (window.__typedBox) w3.window.inputBox = window.__typedBox.kept; delete window.__typedBox;
        window.__heldBuffs?.release(); const g = w3Workbench.game; if (g.__read) g.readText = g.__read;
      })()`);
    }

    // ---- The Object Editor: the Footman's hit points ----
    const w3u = "map/war3map.w3u.json";
    const meleeStart = JSON.parse(readFileSync(join(root, "map/war3map.w3i.json"), "utf8")).flags & 4;
    await page.evaluate(`w3.editors.closeAll()`);
    if (!mapFileThere(root, "war3map.w3u.json")) await page.evaluate(`w3.workspace.writeText(${lit(w3u)}, JSON.stringify({ format: "w3proj.objects/1", version: 3, original: [], custom: [] }))`);
    await page.evaluate(`w3.editors.open(${lit(w3u)})`);
    await until("the object list", () => page.evaluate(`!!document.querySelector("input.obj-search")`), 30000);
    await hands.click(".obj-toolbar-buttons button", "Edit standard…");
    await until("the picker", () => page.evaluate(`document.querySelectorAll(".picker-rows > *").length > 20`), 20000);
    await hands.click("input.picker-search");
    await hands.type("hfoo");
    // The list filtered with the Footman on the row Enter picks.
    await soon(() => page.evaluate(`document.querySelector(".picker-rows > .picker-row.active code")?.textContent === "hfoo"`), 5000);
    await hands.key("Enter", "Enter", 13);
    await until("its fields", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell").length > 20`), 15000);
    await hands.click("input.obj-field-search");
    await hands.type("uhpm");
    await hands.page.evaluate(`new Promise((r) => setTimeout(r, 300))`); // the filter acts 150 ms after the last key
    await until("the field", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell input:not(.color-tools-picker)").length === 1`), 5000);
    await typeAndSave("the Footman's hit points", `document.querySelector(".obj-table .obj-value-cell input:not(.color-tools-picker)")`, "555");
    const hp = () => readMapJson(root, "war3map.w3u.json").original.find((o) => o.base === "hfoo")?.mods.find((m) => m.field === "uhpm")?.value;
    await until("the typed hit points saved", () => hp() === 555, 5000).catch(() => fail(`Ctrl+S right after typing 555 hit points saved ${lit(hp())}`));
    await settled(page);
    if (await dirty(w3u)) fail("Ctrl+S right after typing in the Object Editor left it unsaved");

    // ---- Map Properties: the fog's Start Z, a number field ----
    const w3i = "map/war3map.w3i.json";
    await page.evaluate(`w3.editors.closeAll()`);
    // A camera zoom of 0 (a new map's) is saved as 1250 in each field, as the World Editor's save with Force camera
    // zoom unticked (map-info/save.ts); set so here if the map's isn't.
    const w3iNow = JSON.parse(readFileSync(join(root, w3i), "utf8"));
    const zoomZero = w3iNow.cameraZoom ? Object.fromEntries(Object.keys(w3iNow.cameraZoom).map((key) => [key, 0])) : null;
    if (zoomZero && JSON.stringify(w3iNow.cameraZoom) !== JSON.stringify(zoomZero)) {
      await page.evaluate(`w3.workspace.writeText(${lit(w3i)}, ${lit(JSON.stringify({ ...w3iNow, cameraZoom: zoomZero }, null, 2))})`);
    }
    await page.evaluate(`w3.editors.open(${lit(w3i)})`);
    await until("Map Properties", () => page.evaluate(`!!document.querySelector(".map-info .form-nav")`), 20000);
    await page.evaluate(`[...document.querySelectorAll(".map-info .form-nav-item")].find((b) => b.textContent === "Environment")?.click()`);
    const startZ = `[...document.querySelectorAll(".map-info label.form-row")].find((l) => l.querySelector(".form-label")?.textContent === "Start Z")?.querySelector("input")`;
    await typeAndSave("the fog's Start Z", startZ, "1234");
    const fog = () => JSON.parse(readFileSync(join(root, w3i), "utf8")).fog?.start;
    await until("the typed Start Z saved", () => fog() === 1234, 5000).catch(() => fail(`Ctrl+S right after typing 1234 as Start Z saved ${lit(fog())}`));
    await settled(page);
    if (await dirty(w3i)) fail("Ctrl+S right after typing in Map Properties left it unsaved");
    if (!zoomZero) fail("the smoke map's war3map.w3i has no camera zoom (a new map's is version 39)");
    else {
      const zoomSaved = JSON.parse(readFileSync(join(root, w3i), "utf8")).cameraZoom;
      const want = Object.fromEntries(Object.keys(zoomZero).map((key) => [key, 1250]));
      if (JSON.stringify(zoomSaved) !== JSON.stringify(want)) fail(`Map Properties saved a camera zoom of 0 as ${lit(zoomSaved)}, the World Editor writes ${lit(want)}`);
    }
    // A value war3map.w3i can't hold is refused with why, the box shows the value kept, and it is no edit
    // (map-info/numbers.ts): the water tint's alpha past a byte (it was cut to 255). The fog boxes refuse nothing (below).
    for (const [what, expr, typed, said] of [
      ["the water tint's alpha", `document.querySelector(".map-info input[data-field=waterTintAlpha]")`, "256", "Water tint alpha must be a whole number from 0 to 255"],
    ]) {
      await k.clearToasts();
      const shown = await page.evaluate(`(() => { const i = ${expr}; if (!i) return null; const was = i.value; i.value = ${lit(typed)}; i.dispatchEvent(new Event("change", { bubbles: true })); return [was, i.value]; })()`);
      await settled(page);
      const toasts = await k.toasts();
      if (!shown || shown[0] !== shown[1] || !toasts.includes(said)) fail(`${what} typed as ${typed} in Map Properties: box ${lit(shown)}, said "${toasts}"`);
      if (await dirty(w3i)) fail(`${what} typed as ${typed} left Map Properties unsaved`);
    }
    if (fog() !== 1234) fail(`the refused Start Z changed the saved file: ${lit(fog())}`);
    // Some fields pull a typed value into range as the World Editor does (map-info/numbers.ts INFO_CLAMPS); the box shows
    // the value kept. Which of these fields the open map's file has depends on its layout; at least one must be there.
    // Typed as the box takes it (its input filter: digits only in zoom and water, letters dropped in the fog boxes,
    // docs/testing/numeric-limits-measured.md), then left. The fog boxes say nothing: "1e3" is 13, "+7.5" is 0.
    let clamped = 0;
    await k.clearToasts();
    for (const [key, typed, want] of [["zoomMax", "99999", "3000"], ["terrainFogMaxOpacity", "12.5", "1"], ["terrainFogLinearStart", "-5", "0"], ["terrainFogHeightStart", "-200000", "-100000"], ["waterMinOpacity", "-5", "5"], ["waterMinOpacity", "99999", "100"],
      ["fogDensity", "1e3", "13"], ["terrainFogLinearEnd", "+7.5", "0"], ["terrainFogMaxOpacity", "0.123", "0.12"]]) {
      const shown = await page.evaluate(`(() => { const i = document.querySelector(".map-info input[data-field=${key}]"); if (!i) return null; i.value = ${lit(typed)}; i.dispatchEvent(new Event("input", { bubbles: true })); i.dispatchEvent(new Event("change", { bubbles: true })); return i.value; })()`);
      if (shown === null) continue;
      clamped++;
      if (shown !== want) fail(`${key} typed as ${typed} in Map Properties shows ${lit(shown)}, the World Editor keeps ${want}`);
    }
    await settled(page);
    if (!clamped) fail("no clamped Map Properties field (zoom, terrain fog, water) in the smoke map's war3map.w3i");
    const fogToasts = await k.toasts();
    if (fogToasts) fail(`typing into Map Properties' fog, zoom and water boxes said "${fogToasts}" (the World Editor's boxes take any text)`);
    // The fog style list holds the World Editor's six (fog.style 0 to 5); Height is picked here and saved below.
    const styles = await page.evaluate(`(() => { const s = [...document.querySelectorAll(".map-info label.form-row")].find((l) => l.querySelector(".form-label")?.textContent === "Style")?.querySelector("select"); if (!s) return null; const o = [...s.options].map((x) => x.value + "=" + x.textContent); s.value = "3"; s.dispatchEvent(new Event("change", { bubbles: true })); return o; })()`);
    const wantStyles = ["0=Linear", "1=Exponential 1", "2=Exponential 2", "3=Height", "4=New Exponential 1", "5=New Exponential 2"];
    if (JSON.stringify(styles) !== JSON.stringify(wantStyles)) fail(`Map Properties' fog styles: ${lit(styles)}, the World Editor's: ${lit(wantStyles)}`);
    // Draw Fog Over Sky, the terrain fog's sixth word (w3i.json drawOverSky), is a checkbox: ticked and saved, the file
    // holds 1 there and Height Start (the first word) stays as typed above.
    const overSky = await page.evaluate(`(() => { const b = document.querySelector(".map-info input[data-field=terrainFogDrawOverSky]"); if (!b) return null; b.dataset.smoke = "sky"; return b.checked; })()`);
    if (overSky === null) fail("no Draw fog over sky checkbox in Map Properties (a new map's war3map.w3i is version 39)");
    else {
      await k.clearToasts();
      await hands.click("[data-smoke=sky]");
      await hands.chord("Ctrl+S");
      const tf = () => JSON.parse(readFileSync(join(root, w3i), "utf8")).terrainFog;
      await until("Draw Fog Over Sky saved", () => tf()?.drawOverSky === (overSky ? 0 : 1), 5000)
        .catch(() => fail(`Draw fog over sky ticked (was ${overSky}) and saved: terrain fog ${lit(tf())}`));
      if (tf()?.heightStart !== -100000) fail(`Height Start after the checkbox: ${lit(tf())}`);
      const fogSaved = JSON.parse(readFileSync(join(root, w3i), "utf8")).fog;
      if (fogSaved?.style !== 3 || fogSaved?.density !== 13) fail(`fog style Height and Density typed 1e3, saved: ${lit(fogSaved)} (want style 3, density 13)`);
      await settled(page);
    }
    // Closing the tab right after typing asks to save what was typed (it closed without asking, dropping it).
    await until("the fog's Start Z again", () => mark(startZ), 5000);
    await hands.click("[data-smoke=typed]");
    await hands.chord("Ctrl+A");
    await hands.type("999");
    await page.evaluate(`(() => { const ed = w3Workbench.editors; window.__closeAsked = []; window.__closeConfirm = ed.confirm; ed.confirm = async (m) => { window.__closeAsked.push(m); return "Don't Save"; }; })()`);
    try {
      await page.evaluate(`w3Workbench.editors.closeActive()`);
      // A write "Don't Save" must not make would be tracked work: the app at rest has it done.
      await settled(page);
      const asked = await page.evaluate(`window.__closeAsked`);
      if (!asked.some((m) => /Save changes/.test(m))) fail(`closing Map Properties right after typing didn't ask to save: ${lit(asked)}`);
      if (fog() !== 1234) fail(`"Don't Save" on closing still wrote Start Z ${lit(fog())}`);
    } finally {
      await page.evaluate(`(() => { if (window.__closeConfirm) w3Workbench.editors.confirm = window.__closeConfirm; delete window.__closeConfirm; })()`);
    }

    // ---- Gameplay Constants: Max Unit Speed ----
    // A value set takes the Melee flag off, as the World Editor's save does ("Custom gameplay constants have been specified").
    const meleeFlag = () => k.read("war3map.w3i.json").flags & 4;
    // The Footman's hit points above are custom unit data, which the World Editor's save takes the Melee flag off for
    // ("Custom unit data has been specified"); Map Properties' save did (lib/terrain/meleesave.ts customDataState).
    // (Control: the map was a melee map to begin with, or the wait below proves nothing.)
    if (!meleeStart) fail("the map wasn't a melee map before the Footman's hit points were typed (control)");
    await until("the Melee flag off for the custom unit data", () => meleeFlag() === 0, 10000)
      .catch(() => fail("a melee map with custom unit data saved (the Footman's hit points) is still a melee map"));
    // For the gameplay constants' own proof the unit data goes and the flag comes back, by file: then they are the
    // only reason left to take it off.
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.workspace.writeText(${lit(w3u)}, JSON.stringify({ format: "w3proj.objects/1", version: 3, original: [], custom: [] }))`);
    const melee = k.read("war3map.w3i.json");
    melee.flags |= 4;
    await page.evaluate(`w3.workspace.writeText(${lit(w3i)}, ${lit(JSON.stringify(melee, null, 2))})`);
    await page.evaluate(`w3.commands.execute("w3.script.settle")`).catch(() => {});
    await settled(page);
    const meleeBefore = meleeFlag();
    if (!meleeBefore) fail("the map isn't a melee map before its gameplay constants change (control)");
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.commands.execute("w3.gameplayConstants.open")`);
    const speed = `[...document.querySelectorAll(".gs-row")].find((r) => r.title.startsWith("Misc › MaxUnitSpeed "))?.querySelector("input.gs-input")`;
    await until("Max Unit Speed", () => mark(speed), 20000);
    const miscPath = await page.evaluate(`w3.editors.activePath()`);
    await typeAndSave("Max Unit Speed", speed, "432");
    const misc = () => readFileSync(join(root, ...miscPath.split("/")), "utf8");
    await until("the typed speed saved", () => /^MaxUnitSpeed=432\r?$/m.test(misc()), 5000).catch(() => fail(`Ctrl+S right after typing 432 as Max Unit Speed saved ${lit(misc().slice(0, 200))}`));
    await settled(page);
    if (await dirty(miscPath)) fail("Ctrl+S right after typing in Gameplay Constants left it unsaved");
    if (meleeBefore) {
      await until("the Melee flag off", () => meleeFlag() === 0, 10000).catch(() => fail("a map with custom gameplay constants saved is still a melee map"));
    }
    // Undo after the save takes the typed value back and leaves the tab unsaved; redo brings the saved state back,
    // clean again (game-settings/index.ts on lib/undo StateStack).
    const speedShown = () => page.evaluate(`(${speed})?.value ?? null`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await until("the undone speed", async () => (await speedShown()) !== "432", 5000).catch(async () => fail(`Undo after the save still shows Max Unit Speed ${lit(await speedShown())}`));
    if (!(await dirty(miscPath))) fail("Undo after saving Gameplay Constants left the tab without unsaved changes");
    await page.evaluate(`w3.commands.execute("workbench.redo")`);
    await until("the redone speed", async () => (await speedShown()) === "432", 5000).catch(async () => fail(`Redo after the undo shows Max Unit Speed ${lit(await speedShown())}, not 432`));
    if (await dirty(miscPath)) fail("Redo back to the saved Gameplay Constants left the tab unsaved");

    // A number list is rows: add, type, reorder, save; the file keeps the World Editor's text (game-settings/numlist.ts).
    const upkeep = `[...document.querySelectorAll(".gs-row")].find((r) => r.title.startsWith("Misc › UpkeepUsage "))`;
    const upkeepOnDisk = () => (/^UpkeepUsage=(.*?)\r?$/m.exec(misc()) ?? [])[1];
    await until("the Upkeep rows", () => mark(`${upkeep}?.querySelector(".gs-numlist > button")`), 20000);
    await hands.click("[data-smoke=typed]");
    await typeAndSave("the first upkeep number", `${upkeep}?.querySelector(".gs-numrow input")`, "200", miscPath);
    await until("one upkeep number saved", () => upkeepOnDisk() === "200", 5000).catch(() => fail(`one upkeep number saved as ${lit(upkeepOnDisk())}, not 200`));
    await settled(page);
    await until("the Upkeep add button", () => mark(`${upkeep}?.querySelector(".gs-numlist > button")`), 20000);
    await hands.click("[data-smoke=typed]");
    await typeAndSave("the second upkeep number", `[...${upkeep}.querySelectorAll(".gs-numrow input")][1]`, "250", miscPath);
    await until("two upkeep numbers saved", () => upkeepOnDisk() === "200,250", 5000).catch(() => fail(`two upkeep numbers saved as ${lit(upkeepOnDisk())}, not 200,250`));
    await settled(page);
    await until("the second row's up button", () => mark(`[...${upkeep}.querySelectorAll(".gs-numrow")][1]?.querySelector("button[title='Move up']")`), 20000);
    await hands.click("[data-smoke=typed]");
    await settled(page);
    await hands.chord("Ctrl+S");
    await until("the reordered list saved", () => upkeepOnDisk() === "250,200", 5000).catch(() => fail(`the reordered upkeep list saved as ${lit(upkeepOnDisk())}, not 250,200`));
    // A number over the field's range (300) isn't stored: the file keeps the last valid list.
    await typeAndSave("an upkeep number over 300", `${upkeep}?.querySelector(".gs-numrow input")`, "999");
    await settled(page);
    if (upkeepOnDisk() !== "250,200") fail(`999 as an upkeep number (the range ends at 300) saved ${lit(upkeepOnDisk())}`);
    if (!(await page.evaluate(`!!(${upkeep})?.querySelector(".gs-numrow input.invalid")`))) fail("999 as an upkeep number isn't marked as invalid");

    // ---- The Sound Editor: a sound's volume ----
    const w3s = "map/war3map.w3s.json";
    await page.evaluate(`w3.editors.closeAll()`);
    const bell = {
      name: "gg_snd_Typed_Bell", file: "Sound\\Interface\\GoodJob.wav", eaxEffect: "DefaultEAXON", flags: 0, fadeInRate: 10, fadeOutRate: 10, volume: 127, pitch: 1, pitchVariance: 0, priority: 8,
      channel: 0, minDistance: 0, maxDistance: 10000, distanceCutoff: 3000, coneInside: 0, coneOutside: 0, coneOutsideVolume: 0, coneOrientation: [0, 0, 0],
      variableName: "gg_snd_Typed_Bell", assetLabel: "", assetFile: "", dialogueTextKey: -1, dialogueText: "", speakerNameKey: -1, speakerName: "", unknown1: 0,
      speakerUnitType: "", facialAnimationLabel: "", facialAnimationGroupLabel: "", facialAnimationSetFile: "", unknown2: 1,
    };
    await page.evaluate(`(async () => { await w3.workspace.writeText(${lit(w3s)}, ${lit(JSON.stringify({ format: "w3proj.sounds/1", version: 3, sounds: [bell] }))}); await w3.workspace.refresh(); })()`);
    await page.evaluate(`w3.editors.open(${lit(w3s)})`);
    await until("the sound list", () => page.evaluate(`!!document.querySelector("tr.snd-row")`), 20000);
    await hands.click("tr.snd-row");
    await typeAndSave("the sound's volume", `document.querySelector(".snd-num")`, "77");
    const volume = () => JSON.parse(readFileSync(join(root, w3s), "utf8")).sounds[0]?.volume;
    await until("the typed volume saved", () => volume() === 77, 5000).catch(() => fail(`Ctrl+S right after typing 77 as the volume saved ${lit(volume())}`));
    await settled(page);
    if (await dirty(w3s)) fail("Ctrl+S right after typing in the Sound Editor left it unsaved");

    // ---- The Trigger Editor: a trigger's name and a variable's name ----
    // Its flush leaves names out (a rename can ask about custom script), so the text typed there was neither saved nor
    // counted as unsaved. The save commits it now, waiting for the rename's question (answered a moment later here).
    // The Trigger Editor's document is the trigger folders (map/triggers), read through the app.
    const wtgPath = "map/triggers";
    const wtgFile = async () => (await readTriggerTree(page)).file;
    const header = async () => (await readTriggerTree(page)).custom.header ?? "";
    const triggerFiles = () => JSON.stringify([...snapshot(join(root, "map", "triggers"))]);
    await page.evaluate(`w3.editors.closeAll()`);
    await k.tool("create_script_trigger", { name: "Typed Trigger", script: "" });
    await k.tool("set_script_header", { script: "// gg_trg_Typed_Trigger\n" });
    await k.tool("add_trigger_variable", { name: "TypedVar", type: "integer" });
    await page.evaluate(`(() => {
      window.__typedWarn = { kept: w3.window.showWarning, asked: [] };
      w3.window.showWarning = async (m, ...buttons) => {
        window.__typedWarn.asked.push(m);
        await new Promise((r) => setTimeout(r, 400));
        return buttons.includes("Rename in script too") ? "Rename in script too" : undefined;
      };
    })()`);
    try {
      await page.evaluate(`w3.commands.execute("w3.triggers.reveal", "Typed Trigger")`);
      await typeAndSave("the trigger's name", `(() => { const e = document.querySelector("input.trig-name"); return e?.value === "Typed Trigger" ? e : null; })()`, "Saved Trigger", wtgPath);
      await until("the typed trigger name saved", async () => (await wtgFile()).items.some((i) => i.name === "Saved Trigger"), 8000)
        .catch(async () => fail(`Ctrl+S right after typing a trigger's name saved the names ${lit((await wtgFile()).items.map((i) => i.name))}`));
      await settled(page);
      const asked = await page.evaluate(`window.__typedWarn.asked`);
      if (!asked.some((m) => /gg_trg_Typed_Trigger.* in custom script/.test(m))) fail(`the save's rename didn't ask about the name in custom script: ${lit(asked)}`);
      if (!(await header()).includes("gg_trg_Saved_Trigger")) fail("the save's rename, answered \"Rename in script too\", didn't rename the trigger in the map script header");
      if (await dirty(wtgPath)) fail("Ctrl+S right after typing a trigger's name left the Trigger Editor unsaved");

      await page.evaluate(`w3.commands.execute("w3.triggers.variables")`);
      await typeAndSave("the variable's name", `[...document.querySelectorAll("input.trig-var-name")].find((e) => e.value === "TypedVar")`, "SavedVar", wtgPath);
      await until("the typed variable name saved", async () => (await wtgFile()).variables.some((v) => v.name === "SavedVar"), 8000)
        .catch(async () => fail(`Ctrl+S right after typing a variable's name saved the variables ${lit((await wtgFile()).variables.map((v) => v.name))}`));
      await settled(page);
      if (await dirty(wtgPath)) fail("Ctrl+S right after typing a variable's name left the Trigger Editor unsaved");
      // An initial value that isn't a number is refused with why, the box shows the value kept, no edit (literals.ts; a number past 32 bits is wrapped and clamped as the World Editor does, literals.test.ts);
      // the same for add_trigger_variable's size and initial value.
      const wtgBefore = triggerFiles();
      await k.clearToasts();
      const shown = await page.evaluate(`(() => { const row = [...document.querySelectorAll("input.trig-var-name")].find((e) => e.value === "SavedVar")?.closest("tr");
        const i = row?.querySelector("input.trig-var-value"); if (!i) return null; const was = i.value; i.value = "1-2"; i.dispatchEvent(new Event("change", { bubbles: true })); return [was, i.value]; })()`);
      await settled(page);
      const said = await k.toasts();
      if (!shown || shown[0] !== shown[1] || !said.includes("Initial value of SavedVar: Enter a whole number, like 12 or -3.")) fail(`SavedVar's initial value typed as 1-2: box ${lit(shown)}, said "${said}"`);
      if (await dirty(wtgPath)) fail("the refused initial value left the Trigger Editor unsaved");
      for (const args of [{ size: 0, array: true }, { size: 32769, array: true }, { initialValue: "2147483648" }]) {
        const r = await k.tool("add_trigger_variable", { name: "RefusedVar", type: "integer", ...args }).then(() => "added", (e) => e.message);
        if (!/size must be a whole number from 1 to 32768|initialValue: An integer is from/.test(r)) fail(`add_trigger_variable ${lit(args)} wasn't refused with why: ${r}`);
      }
      await k.save();
      if (triggerFiles() !== wtgBefore) fail("the refused initial values changed the trigger files");
    } finally {
      await page.evaluate(`(() => { if (window.__typedWarn) w3.window.showWarning = window.__typedWarn.kept; delete window.__typedWarn; })()`);
    }

    // ---- The AI Editor: a number field keeps the focus after Ctrl+S ----
    // The editor draws its fields again on a change: the focus went to the editor's pane.
    const wai = join(root, "..", "Typed Raider.wai");
    rmSync(wai, { force: true });
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`(async () => { window.__typedSave = w3.window.pickSaveFile; w3.window.pickSaveFile = async () => ${lit(wai)}; await w3.commands.execute("w3.ai.new"); })()`);
    try {
      const aiNum = `[...document.querySelectorAll("input.ai-num")].filter((e) => !e.disabled)`;
      // The Attacking tab: Initial Delay and Repeat Waves.
      await until("the AI Editor", () => page.evaluate(`(() => { const b = [...document.querySelectorAll(".ai-tabs button")].find((x) => x.textContent === "Attacking"); b?.click(); return !!b; })()`), 20000);
      await until("the AI Editor's number fields", () => page.evaluate(`${aiNum}.length > 0`), 20000);
      const index = 0, old = await page.evaluate(`${aiNum}[0].value`);
      const typed = old === "13" ? "14" : "13";
      const aiPath = await page.evaluate(`w3.editors.activePath()`);
      // Unsaved while typing, before the field commits (it marked the tab only on its change).
      await typeAndSave("an AI number field", `${aiNum}[${index}]`, typed, aiPath);
      await until("the AI saved", async () => !(await dirty(aiPath)), 5000).catch(() => fail("Ctrl+S right after typing an AI number left the AI Editor unsaved"));
      // The fields drawn again after the save, where the focus goes back to.
      await settled(page);
      const focus = await page.evaluate(`(() => { const a = document.activeElement; const list = ${aiNum}; return { at: list.indexOf(a), value: a?.value ?? null, tag: a?.tagName ?? null, cls: a?.className ?? null }; })()`);
      if (focus.at !== index || focus.value !== typed) fail(`after Ctrl+S in an AI number field the focus is on ${lit(focus)}, not the field (number ${index}, ${typed})`);
      // An AI text field (the AI's name, General tab) too.
      await page.evaluate(`[...document.querySelectorAll(".ai-tabs button")].find((x) => x.textContent === "General")?.click()`);
      await typeAndSave("the AI's name", `document.querySelector("input.ai-text")`, "Typed Name", aiPath);
      await until("the AI saved", async () => !(await dirty(aiPath)), 5000).catch(() => fail("Ctrl+S right after typing the AI's name left the AI Editor unsaved"));
    } finally {
      await page.evaluate(`(() => { if (window.__typedSave) w3.window.pickSaveFile = window.__typedSave; delete window.__typedSave; })()`);
    }

    // ---- The Campaign Editor: a number field (Screen's fog style) marks the tab unsaved while typing ----
    const camp = join(work, "typed-campaign");
    rmSync(camp, { recursive: true, force: true });
    await page.evaluate(`w3.backend.invoke("project_create", { dir: ${lit(camp)}, name: "Typed Campaign", flags: 0, maxPlayers: 0, campaign: true })`);
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(camp)}); })()`);
    await until("the campaign", () => page.evaluate(`w3.workspace.project()?.root === ${lit(camp)}`), 20000);
    const w3f = "map/war3campaign.w3f.json";
    const campInfo = { format: "w3proj.campaign/1", version: 3, campaignVersion: 1, editorVersion: 6116, name: "Typed Campaign", difficulty: "Normal", author: "", description: "",
      flags: 1, background: 0, backgroundPath: "", minimapPath: "", ambientSound: 0, ambientSoundPath: "", fogStyle: 0, fogStartZ: 0, fogEndZ: 0, fogDensity: 0, fogColor: [0, 0, 0, 0], race: 0,
      unknown3: [0, 0, 0, 0, 0, 0, 1], chapters: [], mapOrder: [] };
    await page.evaluate(`(async () => {
      const root = w3.workspace.project().root, path = ${lit(w3f)};
      await w3.workspace.writeText(path, await w3.backend.invoke("codec_canonicalize", { root, path, text: ${lit(JSON.stringify(campInfo))} }));
      await w3.workspace.refresh();
    })()`);
    await page.evaluate(`w3.commands.execute("w3.campaign.open", "screen")`);
    const fogStyle = `[...document.querySelectorAll(".camp-editor label.form-row")].find((l) => l.querySelector(".form-label")?.textContent === "Fog style")?.querySelector("input")`;
    await until("the Campaign Editor's fog style", () => page.evaluate(`!!(${fogStyle})`), 20000);
    const campPath = await page.evaluate(`w3.editors.activePath()`);
    if (campPath !== w3f) fail(`w3.campaign.open opened ${campPath}`);
    const style = () => JSON.parse(readFileSync(join(camp, "map", "war3campaign.w3f.json"), "utf8")).fogStyle;
    const newStyle = style() === 1 ? 2 : 1;
    await typeAndSave("the campaign's fog style", fogStyle, String(newStyle), w3f);
    await until("the typed fog style saved", () => style() === newStyle, 5000).catch(() => fail(`Ctrl+S right after typing ${newStyle} as the campaign's fog style saved ${lit(style())}`));
    await settled(page);
    if (await dirty(w3f)) fail("Ctrl+S right after typing in the Campaign Editor left it unsaved");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** A second value typed while a slow save is still writing the first: the tab stays unsaved, the field keeps the second
 *  value, closing asks to save, and the next save writes it. Gameplay Constants, Map Properties and the AI Editor marked
 *  the tab clean when the slow save ended (the typed value was lost on closing). */
async function editDuringSave(page, found) {
  const fail = (what) => found.push(`edit during save: ${what}`);
  try {
  const k = await heightKit(page, "EditDuringSave");
  const { hands, root } = k;
  const dirty = (path) => page.evaluate(`w3.editors.isDirty(${lit(path)})`);
  const mark = (expr) => page.evaluate(`(() => { const e = ${expr}; if (e) e.dataset.smoke = "typed"; return !!e; })()`);
  const typeInto = async (expr, text) => {
    await mark(expr);
    await hands.click("[data-smoke=typed]");
    await hands.chord("Ctrl+A");
    await hands.type(text);
  };
  // Every write of an editor's document takes 2.5 s (the way the tester held a save open).
  await page.evaluate(`(() => { const S = window.__slowSave = { on: false, started: 0, done: 0 }; const io = w3Workbench.editors.io;
    for (const m of ["writeText", "writeBytes"]) { const o = (S["orig_" + m] = io[m]); io[m] = function (...a) {
      if (!S.on) return o.apply(this, a);
      S.started++; return new Promise((r) => setTimeout(r, 2500)).then(() => o.apply(this, a)).finally(() => { S.done++; }); }; } })()`);
  const check = async (what, field, first, second, onDisk, path) => {
    await until(what, () => mark(field), 20000);
    await settled(page);
    await typeInto(field, first);
    await page.evaluate(`Object.assign(window.__slowSave, { on: true, started: 0, done: 0 })`);
    await hands.chord("Ctrl+S");
    await until(`${what}: the save held open`, () => page.evaluate(`window.__slowSave.started > 0`), 10000);
    await typeInto(field, second);
    await hands.key("Tab", "Tab", 9);
    await until(`${what}: the slow save ended`, () => page.evaluate(`window.__slowSave.done >= window.__slowSave.started`), 20000);
    await page.evaluate(`window.__slowSave.on = false`);
    await settled(page);
    const shown = await page.evaluate(`(${field})?.value`);
    if (shown !== second) fail(`${what}: the field shows ${shown}, not ${second} (control)`);
    if (onDisk && onDisk() !== first) fail(`${what}: the slow save wrote ${lit(onDisk())}, not ${first} (control)`);
    if (!(await dirty(path))) fail(`${what}: the tab says saved after the slow save though ${second} was typed meanwhile`);
    // Closing asks (and Cancel keeps the tab).
    await page.evaluate(`(() => { const ed = w3Workbench.editors; window.__slowAsked = []; window.__slowConfirm = ed.confirm; ed.confirm = async (m) => { window.__slowAsked.push(m); return "Cancel"; }; })()`);
    try {
      await page.evaluate(`w3Workbench.editors.closeActive()`);
      await settled(page);
      const asked = await page.evaluate(`window.__slowAsked`);
      if (!asked.some((m) => /Save changes/.test(m))) fail(`${what}: closing the tab didn't ask to save: ${lit(asked)}`);
    } finally {
      await page.evaluate(`(() => { w3Workbench.editors.confirm = window.__slowConfirm; delete window.__slowConfirm; })()`);
    }
    // The next save writes the second value.
    await hands.chord("Ctrl+S");
    await until(`${what}: the second save`, async () => !(await dirty(path)), 10000).catch(() => fail(`${what}: the second Ctrl+S left the tab unsaved`));
    await settled(page);
    if (onDisk && onDisk() !== second) fail(`${what}: the second save wrote ${lit(onDisk())}, not ${second}`);
  };
  try {
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.commands.execute("w3.gameplayConstants.open")`);
    const speed = `[...document.querySelectorAll(".gs-row")].find((r) => r.title.startsWith("Misc › MaxUnitSpeed "))?.querySelector("input.gs-input")`;
    await until("Max Unit Speed", () => mark(speed), 20000);
    const miscPath = await page.evaluate(`w3.editors.activePath()`);
    const speedOnDisk = () => (/^MaxUnitSpeed=(\d+)/m.exec(readFileSync(join(root, ...miscPath.split("/")), "utf8")) ?? [])[1];
    await check("Gameplay Constants", speed, "432", "433", speedOnDisk, miscPath);

    await page.evaluate(`w3.editors.closeAll()`);
    const w3i = "map/war3map.w3i.json";
    await page.evaluate(`w3.editors.open(${lit(w3i)})`);
    await until("Map Properties", () => page.evaluate(`!!document.querySelector(".map-info .form-nav")`), 20000);
    await page.evaluate(`[...document.querySelectorAll(".map-info .form-nav-item")].find((b) => b.textContent === "Environment")?.click()`);
    const startZ = `[...document.querySelectorAll(".map-info label.form-row")].find((l) => l.querySelector(".form-label")?.textContent === "Start Z")?.querySelector("input")`;
    await check("Map Properties", startZ, "1234", "1235", () => String(JSON.parse(readFileSync(join(root, w3i), "utf8")).fog?.start), w3i);

    await page.evaluate(`w3.editors.closeAll()`);
    const wai = join(root, "..", "Slow Raider.wai");
    rmSync(wai, { force: true });
    await page.evaluate(`(async () => { window.__slowPick = w3.window.pickSaveFile; w3.window.pickSaveFile = async () => ${lit(wai)}; await w3.commands.execute("w3.ai.new"); })()`);
    try {
      await until("the AI Editor", () => page.evaluate(`(() => { const b = [...document.querySelectorAll(".ai-tabs button")].find((x) => x.textContent === "General"); b?.click(); return !!b; })()`), 20000);
      const aiPath = await page.evaluate(`w3.editors.activePath()`);
      await check("AI Editor", `document.querySelector("input.ai-text")`, "Slow One", "Slow Two", null, aiPath);
    } finally {
      await page.evaluate(`(() => { if (window.__slowPick) w3.window.pickSaveFile = window.__slowPick; delete window.__slowPick; })()`);
    }

    // The Lighting Editor: the map's own copy of a game lighting model (Customize… in the Lighting view).
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`(() => { window.__slowQuick = w3.window.quickPick; w3.window.quickPick = async (items) => items[0]; w3.commands.execute("w3.lighting.show"); })()`);
    try {
      await until("the Lighting view's Customize button", () => page.evaluate(`(() => { const b = [...document.querySelectorAll(".lighting-section button")].find((x) => x.textContent === "Customize…"); b?.click(); return !!b; })()`), 20000);
      await until("the light's form in the side bar", () => page.evaluate(`!!document.querySelector(".lighting-session input.lighting-num")`), 30000);
      await page.evaluate(`(async () => { const b = [...document.querySelectorAll(".lighting-session button")].find((x) => x.textContent === "Done"); b.click(); await new Promise((r) => setTimeout(r, 500)); await w3.editors.open(w3.workspace.files().map((f) => f.path).find((p) => /^map\\/[0-9a-f-]{36}\\.mdl$/i.test(p)), "w3.lightingEditor"); })()`);
      await until("the Lighting Editor", () => page.evaluate(`!!document.querySelector(".lighting-editor.form-body input.lighting-num")`), 30000);
      const lightPath = await page.evaluate(`w3.editors.activePath()`);
      await check("Lighting Editor", `document.querySelector("input.lighting-num")`, "0.31", "0.32", null, lightPath);
    } finally {
      await page.evaluate(`(() => { if (window.__slowQuick) w3.window.quickPick = window.__slowQuick; delete window.__slowQuick; })()`);
    }

    // The Campaign Editor (a campaign project of its own, so last).
    await page.evaluate(`w3.editors.closeAll()`);
    const camp = join(work, "slow-campaign");
    rmSync(camp, { recursive: true, force: true });
    await page.evaluate(`w3.backend.invoke("project_create", { dir: ${lit(camp)}, name: "Slow Campaign", flags: 0, maxPlayers: 0, campaign: true })`);
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(camp)}); })()`);
    await until("the campaign", () => page.evaluate(`w3.workspace.project()?.root === ${lit(camp)}`), 20000);
    const w3f = "map/war3campaign.w3f.json";
    const campInfo = { format: "w3proj.campaign/1", version: 3, campaignVersion: 1, editorVersion: 6116, name: "Slow Campaign", difficulty: "Normal", author: "", description: "",
      flags: 1, background: 0, backgroundPath: "", minimapPath: "", ambientSound: 0, ambientSoundPath: "", fogStyle: 0, fogStartZ: 0, fogEndZ: 0, fogDensity: 0, fogColor: [0, 0, 0, 0], race: 0,
      unknown3: [0, 0, 0, 0, 0, 0, 1], chapters: [], mapOrder: [] };
    await page.evaluate(`(async () => {
      const root = w3.workspace.project().root, path = ${lit(w3f)};
      await w3.workspace.writeText(path, await w3.backend.invoke("codec_canonicalize", { root, path, text: ${lit(JSON.stringify(campInfo))} }));
      await w3.workspace.refresh();
    })()`);
    await page.evaluate(`w3.commands.execute("w3.campaign.open", "screen")`);
    const fogStyle = `[...document.querySelectorAll(".camp-editor label.form-row")].find((l) => l.querySelector(".form-label")?.textContent === "Fog style")?.querySelector("input")`;
    await check("Campaign Editor", fogStyle, "1", "2", () => String(JSON.parse(readFileSync(join(camp, "map", "war3campaign.w3f.json"), "utf8")).fogStyle), w3f);
  } finally {
    await page.evaluate(`(() => { const S = window.__slowSave, io = w3Workbench.editors.io; if (S) for (const m of ["writeText", "writeBytes"]) if (S["orig_" + m]) io[m] = S["orig_" + m]; delete window.__slowSave; })()`);
    await page.evaluate(`w3.editors.closeAll()`);
    await restoreWindow(page);
  }
  } catch (e) { fail(e.message); }
}

/** Delete Invalid Objects changes war3map.doo without a terrain editor: pathing, shadows and the minimap follow at once
 *  and are recorded as following it (w3proj::derived). On a scratch copy of the mini map with two rocks of a custom
 *  type (solid doodads with a pathing texture; trees, destructables, aren't in the pathing map), made unknown by
 *  taking the type out of the object data: `w3proj pack` takes the result without --force-stale, the packed pathing is
 *  what a rebuild makes (and lacks the rocks), the map verifies, and restoring the checkpoint
 *  made before (the way back) packs again without --force-stale, with the pathing from before. */
async function derivedAfterDeletes(page, found) {
  try {
  const fail = (what) => found.push(`derived after deletes: ${what}`);
  const tool = mcpTool(page);
  const dir = join(work, "derived-after-deletes");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  let root = "";
  const dooFile = () => join(root, "map", "war3map.doo.json"), w3dFile = () => join(root, "map", "war3map.w3d.json");
  const wpmFile = () => join(root, "map", "war3map.wpm"), record = () => join(root, "build", "derived-from.json");
  const pack = (label) => {
    const map = join(dir, `${label}.w3x`);
    const r = spawnSync(cli, ["pack", root, ...fixtureTriggerData(root), "-o",map], { encoding: "utf8" });
    if (r.status !== 0) { fail(`${label}: w3proj pack refused: ${((r.stdout ?? "") + (r.stderr ?? "")).trim().slice(-400)}`); return null; }
    return map;
  };
  const wpmOf = (map) => {
    const r = spawnSync(cli, ["cat", map, "war3map.wpm"]);
    return r.status === 0 ? r.stdout : null;
  };
  const same = (a, b) => !!a && !!b && Buffer.compare(a, b) === 0;
  const ids = () => JSON.parse(readFileSync(dooFile(), "utf8")).doodads.map((d) => d.id);
  await page.evaluate(`(() => { window.__derivedKept = w3.window.confirm; window.__derivedAsked = []; w3.window.confirm = async (m) => { window.__derivedAsked.push(m); return true; }; })()`);
  try {
    // A map big enough to have pathing inside its bounds (the mini map is all boundary).
    await tool("new_map", { name: "DerivedAfterDeletes", width: 64, height: 64, folder: dir });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    await settled(page);
    root = await page.evaluate(`w3.workspace.project()?.root`);
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`(async () => { const h = w3Workbench.host; await Promise.all(h.extensions.filter((e) => !e.disabled).map((e) => h.activate(e))); })()`);
    // Two rocks of a custom type (AOks, an 8x8 pathing texture).
    writeFileSync(w3dFile(), JSON.stringify({ format: "w3proj.objects/1", version: 3, original: [], custom: [{ base: "AOks", id: "D000", mods: [] }] }, null, 2));
    await page.evaluate(`w3.workspace.refresh()`);
    await tool("place_objects", { kind: "doodads", objects: [{ id: "D000", x: 0, y: 0 }, { id: "D000", x: 512, y: 256 }], ignoreRoom: true });
    if (ids().filter((id) => id === "D000").length !== 2) { fail(`place_objects placed ${ids().join()}`); return; }
    // The starting point: derived files made with the rocks, and recorded.
    await tool("rebuild_map");
    await settled(page);
    if (!existsSync(record())) { fail("rebuild_map left no record of what the derived files follow"); return; }
    const wpmBefore = readFileSync(wpmFile());
    await page.evaluate(`w3.editors.closeAll()`);
    // The type is gone (an edit outside the app, not a source of the derived files): its rocks are invalid now.
    rmSync(w3dFile());
    await page.evaluate(`w3.workspace.refresh()`);
    const err = await page.evaluate(`w3.commands.execute("w3.problems.deleteInvalid").then(() => null, (e) => String(e))`);
    if (err) { fail(`Delete Invalid Objects: ${err}`); return; }
    const question = (await page.evaluate(`window.__derivedAsked`)).find((m) => m.startsWith("Delete ")) ?? "";
    if (!/D000 ×2/.test(question)) fail(`Delete Invalid Objects asked ${lit(question)}`);
    if (ids().includes("D000")) { fail(`the invalid rocks are still placed: ${ids().join()}`); return; }
    const opened = await page.evaluate(`w3.editors.activePath()`);
    if (opened) fail(`Delete Invalid Objects opened ${opened}`);
    const packed = pack("after-delete");
    if (!packed) return;
    const v = spawnSync(cli, ["verify", "-q", packed, ...(game ? ["--game", game] : [])], { encoding: "utf8" });
    if (v.status !== 0 || !/1 ok(?! \(1 incomplete)/.test(v.stdout ?? "")) fail(`verify after the delete: ${((v.stdout ?? "") + (v.stderr ?? "")).trim().slice(-300)}`);
    const wpmPacked = wpmOf(packed);
    if (!wpmPacked) { fail("the packed map has no war3map.wpm"); return; }
    if (same(wpmPacked, wpmBefore)) fail(`the packed pathing still has the deleted rocks (${await page.evaluate(`[...document.querySelectorAll(".notification, .toast")].map((e) => e.textContent).join(" | ")`)})`);
    // A rebuild now makes the same pathing.
    await tool("rebuild_map");
    await settled(page);
    if (!same(readFileSync(wpmFile()), wpmPacked)) fail("the packed pathing differs from what a rebuild makes");
    // The way back: the checkpoint made before the delete, restored, packs as it is, with the pathing from before.
    const newest = JSON.parse(await tool("list_checkpoints"))[0]?.name;
    if (!newest) { fail("Delete Invalid Objects made no checkpoint"); return; }
    await page.evaluate(`w3.editors.closeAll()`);
    await tool("restore_checkpoint", { name: newest });
    await settled(page);
    if (!ids().includes("D000")) fail(`restoring the checkpoint didn't bring the rocks back: ${ids().join()}`);
    const restored = pack("restored");
    if (restored && !same(wpmOf(restored), wpmBefore)) fail("the restored map's pathing isn't the one from before the delete");
  } finally {
    await page.evaluate(`(async () => { if (window.__derivedKept) w3.window.confirm = window.__derivedKept; delete window.__derivedKept; delete window.__derivedAsked; await w3.editors.closeAll(); })()`).catch(() => {});
  }
  } finally {
    await restoreWindow(page);
  }
}

/** A terrain editor's save while a rebuild of the derived files runs (w3.terrain.rebuildFromFiles, as after Delete
 *  Invalid Objects): the save's pathing, shadows and minimap wait for the rebuild, in the rebuilds' turn, rather than
 *  being written at the same time. Every read and write of war3map.wpm, .shd and war3mapMap.blp is held 1.5 s (the
 *  rebuild's first pathing write 5 s, so it would land after the save's); no two writes may be in flight at once, and the
 *  files afterwards are what a clean rebuild of the saved files makes. Controls: the save changed the pathing (barrels
 *  replaced with hay carts), and both the rebuild and the save wrote it. */
async function derivedSaveQueue(page, found) {
  const fail = (what) => found.push(`derived save queue: ${what}`);
  const k = await heightKit(page, "DerivedSaveQueue");
  const file = (name) => readMapFile(join(k.root, "map", name));
  const same = (a, b) => Buffer.compare(a, b) === 0;
  const DERIVED = ["map/war3map.wpm", "map/war3map.shd", "map/war3mapMap.blp"];
  try {
    await k.tool("place_objects", { kind: "doodads", objects: [-512, -256, 0, 256, 512].map((x) => ({ id: "LTbr", x, y: 0 })), ignoreRoom: true });
    await k.save();
    await k.tool("rebuild_map");
    await settled(page);
    const wpmStart = file("war3map.wpm");
    // The edit in the editor, unsaved: the barrels (2×2 pathing) become hay carts (4×2).
    const e = await k.run("w3.terrain.replaceDoodads", { from: "LTbr", to: "LOch" });
    if (e) return fail(`Replace Doodads: ${e}`);
    await settled(page);
    if (!(await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`))) return fail("the replace left the terrain editor saved (control)");
    await page.evaluate(`(() => {
      const ws = w3Workbench.workspace, S = window.__derivedQueue = { inFlight: 0, most: 0, log: [], wpmWrites: 0 };
      const paths = ${lit(DERIVED)};
      for (const m of ["readBytes", "writeBytes"]) {
        const o = (S["orig_" + m] = ws[m]);
        ws[m] = function (p, ...rest) {
          if (!paths.includes(String(p).toLowerCase())) return o.call(this, p, ...rest);
          const write = m === "writeBytes", first = write && p.toLowerCase() === "map/war3map.wpm" && S.wpmWrites++ === 0;
          // Only writes count: the view reads the shadow map again after each write of it.
          if (write) { S.inFlight++; S.most = Math.max(S.most, S.inFlight); }
          S.log.push(m + " " + p + " start");
          return new Promise((r) => setTimeout(r, first ? 5000 : 1500)).then(() => o.call(this, p, ...rest))
            .finally(() => { if (write) S.inFlight--; S.log.push(m + " " + p + " end"); });
        };
      }
    })()`);
    try {
      // The rebuild from the saved files (the barrels) first, then the save at once (the hay carts).
      const err = await page.evaluate(`(async () => {
        const rebuild = w3.commands.execute("w3.terrain.rebuildFromFiles");
        const save = w3.editors.saveAll();
        const r = await Promise.allSettled([rebuild, save]);
        return r.filter((x) => x.status === "rejected").map((x) => String(x.reason)).join("; ") || null;
      })()`, { timeout: 120000 });
      if (err) fail(`the rebuild or the save failed: ${err}`);
      await settled(page);
      const S = await page.evaluate(`(() => { const S = window.__derivedQueue; return { most: S.most, log: S.log, wpmWrites: S.wpmWrites }; })()`);
      if (S.wpmWrites < 2) fail(`the pathing was written ${S.wpmWrites} times, not by both the rebuild and the save (control): ${S.log.join(", ")}`);
      if (S.most > 1) fail(`the save wrote the derived files while the rebuild did: ${S.most} writes at once (${S.log.join(", ")})`);
    } finally {
      await page.evaluate(`(() => { const S = window.__derivedQueue, ws = w3Workbench.workspace; if (S) for (const m of ["readBytes", "writeBytes"]) if (S["orig_" + m]) ws[m] = S["orig_" + m]; delete window.__derivedQueue; })()`);
    }
    if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("the terrain editor is still unsaved after the save");
    if (k.doodads().length !== 5 || !k.doodads().every((d) => d.id === "LOch")) fail(`the save didn't write the hay carts: ${k.doodads().map((d) => d.id).join()}`);
    const saved = { wpm: file("war3map.wpm"), blp: file("war3mapMap.blp") };
    if (same(saved.wpm, wpmStart)) fail("the pathing after the save is the barrels' (the rebuild's, written last)");
    // A clean rebuild of the saved files: the same bytes.
    await page.evaluate(`w3.commands.execute("w3.terrain.rebuildFromFiles")`);
    await settled(page);
    if (same(file("war3map.wpm"), wpmStart)) fail("a clean rebuild makes the barrels' pathing (control)");
    if (!same(file("war3map.wpm"), saved.wpm)) fail("the pathing after the save and the rebuild differs from a clean rebuild's");
    if (!same(file("war3mapMap.blp"), saved.blp)) fail("the minimap after the save and the rebuild differs from a clean rebuild's");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** A save that waits behind a running rebuild makes its derived files from what it took when it started: a Pathing
 *  stroke painted during the wait isn't in the save's war3map.wpm (it equals a clean rebuild of the saved files), and
 *  the next save has it. The rebuild is held at its pathing write until the stroke is in. Controls: the save wrote the
 *  pathing after the hold, and the stroke changes the pathing. */
async function derivedSaveTaken(page, found) {
  const fail = (what) => found.push(`derived save taken: ${what}`);
  const k = await heightKit(page, "DerivedSaveTaken");
  const wpm = () => readMapFile(join(k.root, "map", "war3map.wpm"));
  const same = (a, b) => Buffer.compare(a, b) === 0;
  try {
    await k.tool("place_objects", { kind: "doodads", objects: [-512, 0, 512].map((x) => ({ id: "LTbr", x, y: 0 })), ignoreRoom: true });
    await k.save();
    // An unsaved edit, so that the save below has the terrain editor to save.
    const e = await k.run("w3.terrain.replaceDoodads", { from: "LTbr", to: "LOch" });
    if (e) return fail(`Replace Doodads: ${e}`);
    await k.tab("Pathing");
    const overridden = () => page.evaluate(`[...document.querySelectorAll(".pathing-bar .muted")].map((e) => e.textContent).join("")`);
    await until("the pathing overlay", async () => /cells overridden/.test(await overridden()), 20000);
    // Away from the doodads: the stroke blocks open ground.
    await k.look(0, -600);
    await page.evaluate(`(() => {
      const ws = w3Workbench.workspace, S = window.__derivedTaken = { writes: 0, held: false };
      const o = (S.orig = ws.writeBytes);
      ws.writeBytes = function (p, ...rest) {
        if (String(p).toLowerCase() !== "map/war3map.wpm") return o.call(this, p, ...rest);
        S.writes++;
        if (S.writes > 1) return o.call(this, p, ...rest);
        S.held = true;
        // Held until the check lets it go (a minute at most, so a failed check doesn't hang the app).
        return new Promise((r) => { S.release = r; setTimeout(r, 60000); }).then(() => o.call(this, p, ...rest));
      };
    })()`);
    try {
      await page.evaluate(`(() => { const S = window.__derivedTaken; S.rebuild = w3.commands.execute("w3.terrain.rebuildFromFiles").then(() => null, (e) => String(e)); })()`);
      await until("the rebuild held at its pathing write", () => page.evaluate(`window.__derivedTaken.held`), 30000);
      await page.evaluate(`(() => { const S = window.__derivedTaken; S.save = w3.editors.saveAll().then(() => null, (e) => String(e)); })()`);
      // The save's files written: it waits for the rebuild now, with its derived files still to make.
      await until("the save's files written", async () => !(await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)), 30000);
      await sleep(300);
      await k.clickMiddle();
      await until("the stroke's cells", async () => /^[1-9]\d* cells/.test(await overridden()), 10000)
        .catch(async () => fail(`the stroke made no overrides (${await overridden()})`));
      if ((await page.evaluate(`window.__derivedTaken.writes`)) > 1) fail("the save wrote the pathing before the held rebuild ended (control)");
      await page.evaluate(`window.__derivedTaken.release()`);
      const err = await page.evaluate(`(async () => { const S = window.__derivedTaken; return [await S.rebuild, await S.save].filter(Boolean).join("; ") || null; })()`, { timeout: 120000 });
      if (err) fail(`the rebuild or the save failed: ${err}`);
      await settled(page);
      if ((await page.evaluate(`window.__derivedTaken.writes`)) < 2) fail("the save didn't write the pathing after the rebuild (control)");
    } finally {
      await page.evaluate(`(() => { const S = window.__derivedTaken; S?.release?.(); if (S?.orig) w3Workbench.workspace.writeBytes = S.orig; delete window.__derivedTaken; })()`);
    }
    const saved = wpm();
    await page.evaluate(`w3.commands.execute("w3.terrain.rebuildFromFiles")`);
    await settled(page);
    if (!same(wpm(), saved)) fail("the save's pathing has the stroke painted while it waited behind the rebuild (a clean rebuild of the saved files differs)");
    // The next save has the stroke.
    await k.save();
    if (same(wpm(), saved)) fail("the next save's pathing doesn't have the stroke");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** `w3proj rebuild` (crates/cli/src/rebuild.rs running src/headless in Node) writes what the app writes. Two copies of
 *  one new map get the same edit made outside the app (a rock and a footman moved in the placement files); then the
 *  app makes the derived files from the saved files (w3.terrain.rebuildFromFiles, Calculate Shadows, Generate Map
 *  Script) in one and the CLI in the other: pathing, shadows, the minimap and its icons, the script and both records
 *  must be the same bytes. Controls: the edit changed the pathing and the script (equal isn't both doing nothing),
 *  `w3proj pack` refuses the CLI's copy before its rebuild (stale) and takes it after. */
async function rebuildCli(page, found) {
  const fail = (what) => found.push(`rebuild cli: ${what}`);
  const tool = mcpTool(page);
  const dir = join(work, "rebuild-cli");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  // new_map asks the user first: the check says yes.
  await page.evaluate(`(() => { window.__rebuildKept = w3.window.confirm; w3.window.confirm = async () => true; })()`);
  try {
    await tool("new_map", { name: "RebuildCli", width: 64, height: 64, folder: dir });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    await settled(page);
    const root = await page.evaluate(`w3.workspace.project()?.root`);
    await tool("place_objects", { objects: [{ id: "AOks", x: -512, y: 256 }, { id: "LTlt", x: 512, y: 0 }], ignoreRoom: true });
    await tool("place_objects", { objects: [{ id: "hfoo", x: 256, y: -256, player: 1 }], ignoreRoom: true });
    await tool("rebuild_map");
    await settled(page);
    await page.evaluate(`w3.editors.closeAll()`);
    // A new map's script is generated: in build/derived/, never in map/.
    if (existsSync(join(root, "map", "war3map.j"))) fail("the new map has a tracked map/war3map.j; its script should be generated (build/derived/)");
    const SCRIPT = "build/derived/war3map.j";
    const FILES = ["map/war3map.wpm", "map/war3map.shd", "map/war3mapMap.blp", "map/war3map.mmp.json", SCRIPT, "map/war3map.w3i.json", "build/derived-from.json", "build/generated-script"];
    const read = (r, f) => (mapFileExists(join(r, f)) ? readMapFile(join(r, f)) : null);
    const before = Object.fromEntries(FILES.map((f) => [f, read(root, f)]));
    // The edit outside the app (as an AI editing the text files would): the rock and the footman move.
    const move = async (file, list, id, dx) => {
      const doc = JSON.parse(readMapFile(join(root, "map", file), "utf8"));
      const o = doc[list].find((e) => e.id === id);
      if (!o) throw new Error(`no ${id} in ${file}`);
      o.position[0] += dx;
      await writeMapFile(page, join(root, "map", file), `${JSON.stringify(doc, null, 2)}\n`);
    };
    await move("war3map.doo.json", "doodads", "AOks", 384);
    await move("war3mapUnits.doo.json", "units", "hfoo", -512);
    const copy = join(dir, "cli-copy");
    cpSync(root, copy, { recursive: true });
    // The app's copy, from its saved files: the MCP tool rebuild_map with the parts `w3proj rebuild` makes.
    await page.evaluate(`w3.workspace.refresh()`);
    try {
      await tool("rebuild_map", { parts: ["wpm", "shd", "minimap", "script"] }, { timeout: 180000 });
    } catch (e) { fail(`the app's rebuild_map: ${e.message ?? e}`); return; }
    // Control: a part it doesn't know is refused, nothing is made.
    const refused = await tool("rebuild_map", { parts: ["wpm", "nope"] }).then(() => null, (e) => String(e.message ?? e));
    if (!refused || !/parts must be/.test(refused)) fail(`rebuild_map took an unknown part: ${refused}`);
    await settled(page);
    // The CLI's copy: stale for pack until rebuilt.
    const env = { ...process.env, ...(game ? { W3PROJ_GAME: game } : {}) };
    const pack = (label) => spawnSync(cli, ["pack", copy, ...fixtureTriggerData(copy), "-o",join(dir, `${label}.w3x`)], { encoding: "utf8" });
    const stale = pack("before");
    if (stale.status === 0 || !/war3map\.doo\.json|terrain\/main\/doodads\.json/.test(stale.stderr ?? "")) fail(`w3proj pack took the copy before its rebuild: ${(stale.stdout + stale.stderr).trim().slice(-300)}`);
    const r = spawnSync(cli, ["rebuild", copy], { encoding: "utf8", env, timeout: 300000 });
    const said = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
    if (r.status !== 0) { fail(`w3proj rebuild failed (${r.status}): ${said.slice(-600)}`); return; }
    for (const part of ["war3map.wpm", "war3map.shd", "war3mapMap.blp", "war3map.j"]) {
      if (!new RegExp(`^(written|unchanged) .*${part.replace(".", "\\.")}`, "m").test(said)) fail(`w3proj rebuild didn't report ${part} made: ${said.slice(0, 600)}`);
    }
    const packed = pack("after");
    if (packed.status !== 0) fail(`w3proj pack refused the rebuilt copy: ${(packed.stdout + packed.stderr).trim().slice(-300)}`);
    for (const f of FILES) {
      const a = read(root, f), b = read(copy, f);
      if (!a || !b) fail(`${f}: ${!a ? "the app" : "the CLI"} left none`);
      else if (Buffer.compare(a, b) !== 0) fail(`${f} differs: the app wrote ${a.length} bytes, w3proj rebuild ${b.length}`);
    }
    for (const f of ["map/war3map.wpm", SCRIPT]) {
      const now = read(root, f);
      if (before[f] && now && Buffer.compare(before[f], now) === 0) fail(`${f} didn't change with the edit: the comparison proves nothing`);
    }
  } finally {
    await page.evaluate(`(async () => { if (window.__rebuildKept) w3.window.confirm = window.__rebuildKept; delete window.__rebuildKept; await w3.editors.closeAll(); })()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** `w3proj check` answers what the app answers for the same saved project: a new melee map with a second start, a mine
 *  with creeps, a row of trees across the way check_path is asked about, two triggers nothing runs and one of them in
 *  .w3proj/problems-ignore.json. list_problems (and its ignored count), check_melee and check_path in the app against
 *  the CLI's --json report; the CLI wrote nothing. */
async function cliCheck(page, found) {
  const fail = (what) => found.push(`cli check: ${what}`);
  const tool = mcpTool(page);
  const dir = join(work, "cli-check");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  let unwatched = false;
  await page.evaluate(`(() => { window.__cliCheckKept = w3.window.confirm; w3.window.confirm = async () => true; })()`);
  try {
    await tool("new_map", { name: "CliCheck", width: 64, height: 64, folder: dir });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    await settled(page);
    const root = await page.evaluate(`w3.workspace.project()?.root`);
    await tool("place_objects", { objects: [{ id: "sloc", x: 2048, y: 2048, player: 2 }, { id: "ngol", x: -2048, y: 2048, player: 28 }, { id: "ngno", x: -1700, y: 1800, player: 25 }, { id: "ngno", x: -1800, y: 1700, player: 25 }], ignoreRoom: true });
    await tool("place_line", { kind: "doodads", id: "LTlt", from: [-1024, -1024], to: [1024, -1024], ignoreRoom: true });
    const trigger = (id, name) => ({ type: 8, name, description: "", isComment: 0, id, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 0,
      ecas: [{ kind: 2, name: "PauseGame", enabled: true, params: [{ type: 0, value: "ConvertBoolean" }], children: [] }] });
    await writeTriggerTree(page, { reforged: true, version: 7, counts: [], unknown: 2, variables: [], items: [trigger(50331649, "Kept Smoke"), trigger(50331650, "Ignored Smoke")] });
    await page.evaluate(`(async () => {
      await w3.workspace.writeText(".w3proj/problems-ignore.json", ${lit(JSON.stringify({ version: 1, rules: [], items: [{ check: "triggerNoEvents", about: "Ignored Smoke" }] }))});
      await w3.workspace.refresh(); })()`);
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    const path = { from: [0, -1600], to: [0, -400] };
    const app = {
      problems: JSON.parse(await tool("list_problems", {})),
      melee: JSON.parse(await tool("check_melee", {}, { timeout: 120000 })),
      path: JSON.parse(await tool("check_path", path)),
    };
    const files = () => Object.fromEntries(readdirSync(join(root, "map")).filter((f) => statSync(join(root, "map", f)).isFile()).map((f) => [f, hash(join(root, "map", f))]));
    const before = files();
    const env = { ...process.env, ...(game ? { W3PROJ_GAME: game } : {}) };
    const r = spawnSync(cli, ["check", root, "--json", "--only=problems,melee,path", "--path", "0,-1600:0,-400"], { encoding: "utf8", env, timeout: 300000 });
    let ours;
    try { ours = JSON.parse(r.stdout); } catch { fail(`w3proj check gave no JSON (${r.status}): ${`${r.stdout}${r.stderr}`.slice(-600)}`); return; }
    if (JSON.stringify(files()) !== JSON.stringify(before)) fail("w3proj check changed the project's files");
    // The Problems checks: the same reports (a failed check as list_problems words it), the same ignored count.
    const key = (p) => JSON.stringify([p.severity, p.message, p.location ?? null]);
    const appRows = app.problems.filter((p) => p.ignored === undefined).map(key).sort();
    const cliRows = ours.problems.flatMap((g) => [...(g.error ? [{ severity: "error", message: `The check failed: ${g.error}`, location: g.title }] : []), ...g.problems]).map(key).sort();
    if (JSON.stringify(appRows) !== JSON.stringify(cliRows)) fail(`problems differ: the app ${lit(appRows).slice(0, 600)}, the CLI ${lit(cliRows).slice(0, 600)}`);
    const appIgnored = app.problems.find((p) => p.ignored !== undefined)?.ignored ?? 0;
    if (appIgnored !== 1 || ours.ignored !== 1) fail(`ignored: the app ${appIgnored}, the CLI ${ours.ignored} (1 expected)`);
    if (!appRows.some((k) => k.includes("Kept Smoke"))) fail("no report of the trigger nothing runs: the comparison proves little (control)");
    // check_melee and check_path: the MCP tools' answers, the same to the byte.
    if (JSON.stringify(app.melee) !== JSON.stringify(ours.melee)) fail(`check_melee differs: the app ${lit(app.melee.findings).slice(0, 500)}, the CLI ${lit(ours.melee?.findings).slice(0, 500)}`);
    if (JSON.stringify(app.path) !== JSON.stringify(ours.path)) fail(`check_path differs: the app ${lit(app.path)}, the CLI ${lit(ours.path)}`);
    // The trees are in the way: the way squeezes between them (open ground is 1000s wide; 256 since a unit needs a free square of 2 cells).
    if (!app.path.walkable || app.path.standingNearby?.id !== "LTlt" || !(app.path.narrowest?.width < 300)) fail(`check_path didn't meet the trees (control): ${lit(app.path).slice(0, 300)}`);
    if (!app.melee.findings?.length) fail("check_melee found nothing to compare (control)");
    // The melee override: this map has the Melee flag, so by default it runs; --melee off skips it, and the manifest's off does too (--only=melee still asks).
    const melee = (...args) => { const o = spawnSync(cli, ["check", root, "--json", ...args], { encoding: "utf8", env, timeout: 300000 }); try { return JSON.parse(o.stdout).sections.find((x) => x.section === "melee"); } catch { return { err: `${o.stdout}${o.stderr}`.slice(-300) }; } };
    // The map's own edits (a placed start location, creeps) left its Melee flag off; set it in the saved w3i the CLI reads.
    // The app's live watcher is off for this: it would take the write as an outside change, make the script again and
    // take the flag off as the World Editor's rules do (map-script's melee rules), which is not what is asked here.
    const w3i = join(root, "map", "war3map.w3i.json"), info = JSON.parse(readFileSync(w3i, "utf8"));
    if (melee()?.ran !== false) fail("melee flag off, auto: expected it skipped (control)");
    await page.evaluate(`window.__TAURI_INTERNALS__.invoke("project_unwatch")`);
    unwatched = true;
    writeFileSync(w3i, JSON.stringify({ ...info, flags: info.flags | 4 }, null, 2));
    if (melee()?.ran !== true) fail(`melee flag on, auto: expected it to run: ${lit(melee())}`);
    if (melee("--melee", "off")?.ran !== false) fail("--melee off didn't skip check_melee");
    writeFileSync(join(root, "w3proj.toml"), `${existsSync(join(root, "w3proj.toml")) ? readFileSync(join(root, "w3proj.toml"), "utf8") : "format = 1\n"}\n[checks]\nmelee = "off"\n`);
    if (melee()?.ran !== false) fail("[checks] melee = off didn't skip check_melee");
    if (melee("--only=melee")?.ran !== true) fail("--only=melee didn't run it over the manifest's off");
  } finally {
    if (unwatched) await page.evaluate(`window.__TAURI_INTERNALS__.invoke("project_watch", { root: w3.workspace.project().root })`).catch(() => {});
    await page.evaluate(`(async () => { if (window.__cliCheckKept) w3.window.confirm = window.__cliCheckKept; delete window.__cliCheckKept; await w3.editors.closeAll(); })()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Delete Invalid Objects, Export Minimap, .w3o export and import, and the Sound Editor's export and
 *  replace, run through the app on scratch copies of the mini map; every project they change is
 *  packed by the CLI and verified. The system's dialogs can't be reached, so their answers are put in
 *  by hand. */
async function moduleFunctions(page, found) {
  try {
  // The check answers the system's dialogs and quick picks itself: the later checks of a full run get the real ones.
  await page.evaluate(`window.__modKept = { pickSaveFile: w3.window.pickSaveFile, pickFile: w3.window.pickFile, confirm: w3.window.confirm, quickPick: w3.window.quickPick }`);
  try {
    await moduleFunctionsChecks(page, found);
  } finally {
    await page.evaluate(`(() => { const k = window.__modKept; if (k) Object.assign(w3.window, k); delete window.__modKept; })()`).catch(() => {});
  }
  } finally {
    await restoreWindow(page);
  }
}

async function moduleFunctionsChecks(page, found) {
  const fail = (what) => found.push(`module functions: ${what}`);
  const dir = join(work, "module-functions");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const verify = (root, label) => {
    const map = join(dir, `${label}.w3x`);
    const packed = spawnSync(cli, ["pack", root, ...fixtureTriggerData(root), "-o",map], { encoding: "utf8" });
    const r = packed.status === 0 ? spawnSync(cli, ["verify", "-q", map, ...(game ? ["--game", game] : [])], { encoding: "utf8" }) : packed;
    if (r.status !== 0 || !/1 ok(?! \(1 incomplete)/.test(r.stdout ?? "")) fail(`${label}: verify: ${((r.stdout ?? "") + (r.stderr ?? "")).trim().slice(-300)}`);
  };
  const json = (p) => JSON.parse(readMapFile(p, "utf8"));
  const put = (p, o) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(o, null, 2)); };
  const openProject = async (root) => {
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
  };
  // The system's dialogs: the next answers, and the questions asked.
  await page.evaluate(`(() => {
    window.__d = { save: null, file: null, asked: [] };
    w3.window.pickSaveFile = async () => window.__d.save;
    w3.window.pickFile = async () => window.__d.file;
    w3.window.confirm = async (m) => { window.__d.asked.push(m); return true; };
  })()`);
  const answer = (o) => page.evaluate(`Object.assign(window.__d, ${lit(o)}, { asked: [] })`);
  const asked = () => page.evaluate(`window.__d.asked`);
  const run = (id) => page.evaluate(`w3.commands.execute(${lit(id)}).then(() => null, (e) => String(e))`);
  const tool = async (name) => {
    const message = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } });
    const reply = JSON.parse(await page.evaluate(`w3.mcp.handle(${lit(message)})`));
    if (reply.error || reply.result?.isError) throw new Error(`${name}: ${reply.result?.content?.[0]?.text ?? reply.error?.message}`);
  };
  // The extensions are activated on demand; the commands need them.
  await page.evaluate(`(async () => { const h = w3Workbench.host; await Promise.all(h.extensions.filter((e) => !e.disabled).map((e) => h.activate(e))); })()`);

  // ---- Delete Invalid Objects ---------------------------------------------------------------
  const a = join(dir, "invalid");
  cpSync(FIXTURE, a, { recursive: true });
  {
    const units = json(join(a, "map", "war3mapUnits.doo.json"));
    const doodads = json(join(a, "map", "war3map.doo.json"));
    const hfoo = units.units[0];
    // Each copy a creation number of its own, as the editor gives them: one number twice is a broken map (verify's
    // split check refuses it).
    const next = Math.max(...units.units.map((u) => u.editorId)) + 1;
    units.units.push({ ...hfoo, id: "zzzz", skinId: "zzzz", editorId: next }, { ...hfoo, id: "sloc", skinId: "sloc", editorId: next + 1 }, { ...hfoo, id: "zzzz", skinId: "zzzz", editorId: next + 2 });
    doodads.doodads.push({ ...doodads.doodads[0], id: "QQQQ", skinId: "QQQQ" });
    put(join(a, "map", "war3mapUnits.doo.json"), units);
    put(join(a, "map", "war3map.doo.json"), doodads);
    const before = doodads.doodads.length - 1;
    await openProject(a);
    await answer({});
    const err = await run("w3.problems.deleteInvalid");
    if (err) fail(`Delete Invalid Objects: ${err}`);
    const question = (await asked())[0] ?? "";
    if (!/Delete 3 placed objects of 2 unknown types \((zzzz ×2, QQQQ ×1|QQQQ ×1, zzzz ×2)\)/.test(question)) fail(`Delete Invalid Objects asked "${question}"`);
    const after = json(join(a, "map", "war3mapUnits.doo.json")).units.map((u) => u.id);
    if (after.join() !== "hfoo,sloc") fail(`placed units after: ${after.join()}`);
    const left = json(join(a, "map", "war3map.doo.json")).doodads;
    if (left.length !== before || left.some((d) => d.id === "QQQQ")) fail(`placed doodads after: ${left.map((d) => d.id).join()}`);
    const checkpoints = existsSync(join(a, "build", "checkpoints")) ? readdirSync(join(a, "build", "checkpoints")) : [];
    if (!checkpoints.length) fail("Delete Invalid Objects made no checkpoint");
    // The same again finds nothing and asks nothing.
    await answer({});
    await run("w3.problems.deleteInvalid");
    if ((await asked()).length) fail("Delete Invalid Objects asked with nothing to delete");
    verify(a, "invalid");
  }

  // ---- Delete Invalid Objects in a chapter of a campaign ----------------------------------------
  // The chapter's objects come from the campaign project two folders up: none of its placed
  // objects may count as invalid. W3_SMOKE_CHAPTER (a folder holding the campaign's `map` and the
  // chapter, as "campaign|maps/Chapter.w3x") runs the same on a real campaign.
  {
    const camp = join(dir, "camp");
    const chapter = join(camp, "maps", "Chapter 1.w3x");
    cpSync(FIXTURE, chapter, { recursive: true });
    put(join(camp, "map", "war3campaign.w3f.json"), {});
    put(join(camp, "map", "war3campaign.w3u.json"), { format: "w3proj.objects/1", version: 3, original: [], custom: [{ base: "hfoo", id: "c001", mods: [{ field: "unam", type: "string", value: "Campaign Footman" }] }] });
    put(join(camp, "map", "war3campaignSkin.w3u.json"), { format: "w3proj.objects/1", version: 3, original: [], custom: [{ base: "hfoo", id: "c002", mods: [] }] });
    const units = json(join(chapter, "map", "war3mapUnits.doo.json"));
    units.units.push({ ...units.units[0], id: "c001", skinId: "c001" }, { ...units.units[0], id: "c002", skinId: "c002" });
    put(join(chapter, "map", "war3mapUnits.doo.json"), units);
    await openProject(chapter);
    await answer({});
    const before = readMapFile(join(chapter, "map", "war3mapUnits.doo.json"), "utf8");
    const err = await run("w3.problems.deleteInvalid");
    if (err) fail(`Delete Invalid Objects in a chapter: ${err}`);
    if ((await asked()).length) fail(`Delete Invalid Objects in a chapter offered: ${(await asked())[0]}`);
    if (readMapFile(join(chapter, "map", "war3mapUnits.doo.json"), "utf8") !== before) fail("Delete Invalid Objects changed a chapter's valid objects");
    if (existsSync(join(chapter, "build", "checkpoints"))) fail(`Delete Invalid Objects made a checkpoint with nothing to delete: ${readdirSync(join(chapter, "build", "checkpoints")).join(", ")}`);
  }
  if (process.env.W3_SMOKE_CHAPTER) {
    const [campSrc, chapterRel] = process.env.W3_SMOKE_CHAPTER.split("|");
    const camp = join(dir, "real-camp");
    mkdirSync(join(camp, "maps"), { recursive: true });
    cpSync(join(campSrc, "map"), join(camp, "map"), { recursive: true });
    cpSync(join(campSrc, chapterRel), join(camp, chapterRel), { recursive: true });
    const chapter = join(camp, chapterRel);
    const unitsFile = join(chapter, "map", "war3mapUnits.doo.json");
    const doodadsFile = join(chapter, "map", "war3map.doo.json");
    const placed = (existsSync(unitsFile) ? json(unitsFile).units.length : 0) + (existsSync(doodadsFile) ? json(doodadsFile).doodads.length : 0);
    await openProject(chapter);
    await answer({});
    const err = await run("w3.problems.deleteInvalid");
    if (err) fail(`real chapter: ${err}`);
    console.log(`real chapter: ${placed} placed objects, question asked: ${lit((await asked())[0] ?? null)}`);
    if ((await asked()).length) fail(`the real chapter offered to delete: ${(await asked())[0]}`);
  }

  // ---- Export Minimap -----------------------------------------------------------------------
  const b = join(dir, "minimap");
  cpSync(FIXTURE, b, { recursive: true });
  // One Neutral Hostile Green Dragon (level 10): a middle camp, an orange icon under Include Creep Camp Icons.
  {
    const file = join(b, "map", "war3mapUnits.doo.json"), doc = json(file);
    doc.units.push({ ...doc.units[0], id: "nadr", skinId: "nadr", position: [0, 0, 0], player: 24, editorId: 99, hp: -1, mana: -1, level: 1 });
    put(file, doc);
  }
  {
    await openProject(b);
    try { await tool("rebuild_map"); } catch (e) { fail(`rebuild_map: ${e.message}`); }
    await until("the minimap", () => mapFileExists(join(b, "map", "war3mapMap.blp")), 20000).catch(() => fail("no war3mapMap.blp to export"));
    const out = join(dir, "minimap-out.png");
    await answer({ save: out });
    /** The PNG's size and its pixels' colours (one IDAT chunk, as lib/image/png writes it). */
    const picture = (file) => {
      const png = readFileSync(file);
      if (png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") return null;
      const size = png.readUInt32BE(16), raw = inflateSync(png.subarray(41, png.length - 12));
      return { size, height: png.readUInt32BE(20), at: (x, y) => raw.readUIntBE(y * (1 + size * 4) + 1 + x * 4, 3), raw };
    };
    // The dialog, by its controls: 512 pixels, the pathing map too, the whole map (the mini map's playable area is a line,
    // and the dialog starts with units and icons off, as the World Editor's).
    await page.evaluate(`(() => { window.__export = w3.commands.execute("w3.terrain.exportMinimap").then(() => null, (e) => String(e)); return null; })()`);
    await until("the Export Minimap dialog", () => page.evaluate(`!!document.querySelector(".minimap-export-dialog")`), 20000).catch(() => fail("Export Minimap shows no dialog"));
    // It starts as the World Editor's: terrain, water, doodads and the playable area only.
    const startsOn = await page.evaluate(`[...document.querySelectorAll(".minimap-export-dialog [data-option]")].filter((b) => b.checked).map((b) => b.dataset.option).join()`);
    if (startsOn !== "terrain,water,doodads,playableOnly") fail(`Export Minimap starts with ${lit(startsOn)} on`);
    await page.evaluate(`(() => { const d = document.querySelector(".minimap-export-dialog"); if (!d) return;
      const s = d.querySelector(".minimap-size"); s.value = "512"; s.dispatchEvent(new Event("change"));
      d.querySelector("[data-option=pathing]").checked = true; d.querySelector("[data-option=playableOnly]").checked = false;
      d.querySelector(".newmap-buttons button.primary").click(); })()`);
    const err = await page.evaluate(`window.__export`);
    if (err) fail(`Export Minimap: ${err}`);
    else if (!existsSync(out)) fail("Export Minimap wrote no file");
    else {
      const p = picture(out);
      if (!p) fail("the minimap file isn't a PNG");
      else if (p.size !== 512 || p.height !== 512) fail(`the minimap is ${p.size}x${p.height}, not the chosen 512`);
      else {
        // The pixels are the map's: not one flat colour.
        const colours = new Set();
        for (let y = 0; y < 512; y += 2) for (let x = 0; x < 512; x += 8) colours.add(p.at(x, y));
        if (colours.size < 4) fail(`the exported minimap has ${colours.size} colours`);
      }
    }
    // From the terrain editor as it is: a tile replaced and not saved shows; the saved ground stays. The whole map: the
    // mini map's playable area is a line.
    const given = { size: 64, doodads: false, units: false, icons: false, smooth: false, playableOnly: false };
    const exportWith = async (o, file) => { await answer({ save: file }); return page.evaluate(`w3.commands.execute("w3.terrain.exportMinimap", ${lit(o)}).then(() => null, (e) => String(e))`); };
    // Include Creep Camp Icons: the dragon's camp in the middle colour (orange, the game's MiscData), only when asked.
    {
      const orange = (file) => { const p = picture(file); let n = 0; for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) { const c = p.at(x, y); const r = c >> 16, g = (c >> 8) & 255, bl = c & 255; if (r > 120 && g > 50 && g < 110 && bl < 20 && r - g > 50) n++; } return n; };
      const plain = join(dir, "minimap-nocamps.png"), camps = join(dir, "minimap-camps.png"), small = { size: 128, doodads: false, units: false, icons: false, smooth: false, playableOnly: false };
      const why = (await exportWith({ ...small, camps: false }, plain)) ?? (await exportWith({ ...small, camps: true }, camps));
      if (why) fail(`Export Minimap with camp icons: ${why}`);
      else if (orange(camps) < 4 || orange(plain) !== 0) fail(`the camp icon: ${orange(camps)} orange pixels with the option, ${orange(plain)} without`);
    }
    const first = join(dir, "minimap-a.png"), second = join(dir, "minimap-b.png");
    const ground = readMapFile(join(b, "map", "war3map.w3e.txt"));
    const why = (await exportWith(given, first)) ?? (await page.evaluate(`w3.commands.execute("w3.terrain.replaceTiles", { from: "Lgrs", to: "Lrok" }).then(() => null, (e) => String(e))`)) ?? (await exportWith(given, second));
    if (why) fail(`Export Minimap of an unsaved edit: ${why}`);
    else {
      if (picture(first).raw.equals(picture(second).raw)) fail("the exported minimap doesn't show the unsaved tile change");
      if (!readMapFile(join(b, "map", "war3map.w3e.txt")).equals(ground)) fail("exporting the minimap saved the terrain");
      if (!(await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`))) fail("the replaced tiles aren't unsaved");
      await page.evaluate(`w3.commands.execute("workbench.undo")`);
      await settled(page);
    }
    // Regions as the Region Editor has them: the mini map's one region deleted there and not saved leaves the picture.
    const withRegions = { ...given, terrain: false, water: false, regions: true };
    const r1 = join(dir, "minimap-r1.png"), r2 = join(dir, "minimap-r2.png");
    const savedRegions = readMapFile(join(b, "map", "war3map.w3r.json"));
    const whyR = (await exportWith(withRegions, r1)) ?? (await page.evaluate(`w3.commands.execute("w3.terrain.groupItemAction", "regions", "Middle", "delete").then(() => null, (e) => String(e))`)) ?? (await exportWith(withRegions, r2));
    if (whyR) fail(`Export Minimap of an unsaved region edit: ${whyR}`);
    else {
      if (picture(r1).raw.equals(picture(r2).raw)) fail("the exported minimap still shows the region deleted (unsaved) in the Region Editor");
      if (!readMapFile(join(b, "map", "war3map.w3r.json")).equals(savedRegions)) fail("exporting the minimap saved the regions");
      await page.evaluate(`w3.commands.execute("workbench.undo")`);
      await settled(page);
    }
    await page.evaluate(`w3.editors.closeAll()`);
    verify(b, "minimap");
  }

  // ---- .w3o: export all, import, export one -------------------------------------------------
  const c = join(dir, "objects");
  cpSync(FIXTURE, c, { recursive: true });
  put(join(c, "map", "war3map.w3u.json"), {
    format: "w3proj.objects/1", version: 3,
    original: [{ base: "hpea", mods: [{ field: "uhpm", type: "int", value: 99 }] }, { base: "hkni", mods: [] }],
    custom: [{ base: "hfoo", id: "h000", mods: [{ field: "unam", type: "string", value: "Smoke Footman" }] }],
  });
  put(join(c, "map", "war3map.w3q.json"), { format: "w3proj.objects/1", version: 3, original: [], custom: [{ base: "Rhme", id: "R000", mods: [{ field: "gnam", type: "string", level: 1, data: 0, value: "Smoke Upgrade" }] }] });
  {
    await openProject(c);
    const out = join(dir, "all-object-data");
    await answer({ save: out });
    const err = await run("w3.objects.exportAll");
    if (err) fail(`Export All Object Data: ${err}`);
    const file = `${out}.w3o`;
    if (!existsSync(file)) fail("Export All Object Data wrote no .w3o");
    else {
      const bin = readFileSync(file);
      // Version 1, units present first; both kinds' texts are in it.
      if (bin.readUInt32LE(0) !== 1 || bin.readUInt32LE(4) !== 1 || !bin.includes(Buffer.from("Smoke Footman")) || !bin.includes(Buffer.from("Smoke Upgrade"))) fail(`the .w3o starts ${bin.subarray(0, 12).toString("hex")}`);
      // Into a copy that has none of it: the file brings everything back.
      const d = join(dir, "objects-in");
      cpSync(FIXTURE, d, { recursive: true });
      await openProject(d);
      await answer({ file });
      const e2 = await run("w3.objects.importAll");
      if (e2) fail(`Import Object Data: ${e2}`);
      else {
        const u = json(join(d, "map", "war3map.w3u.json"));
        // The copy keeps the mini map's own change to the Footman, and gains the file's.
        const peasant = u.original.find((o) => o.base === "hpea");
        if (u.custom.map((o) => o.id).join() !== "h000" || !peasant || !u.original.some((o) => o.base === "hfoo")) fail(`imported units: ${lit(u).slice(0, 200)}`);
        else if (u.custom[0].mods[0].value !== "Smoke Footman" || peasant.mods[0].value !== 99) fail("imported unit values differ");
        const q = json(join(d, "map", "war3map.w3q.json"));
        if (q.custom[0]?.id !== "R000" || q.custom[0].mods[0].level !== 1) fail(`imported upgrades: ${lit(q).slice(0, 200)}`);
        if (!(await asked())[0]?.includes("2 units")) fail(`Import asked "${(await asked())[0]}"`);
        if (!existsSync(join(d, "build", "checkpoints"))) fail("Import made no checkpoint");
      }
      verify(d, "objects-in");
    }

    // One object, from the Object Editor list's menu, as the user would.
    await openProject(c);
    const one = join(dir, "one-object.w3o");
    await answer({ save: one });
    await page.evaluate(`w3.editors.open("map/war3map.w3u.json")`);
    await until("the object list", () => page.evaluate(`[...document.querySelectorAll(".obj-item")].some((e) => e.textContent.includes("Smoke Footman"))`), 30000);
    await page.evaluate(`[...document.querySelectorAll(".obj-item")].find((e) => e.textContent.includes("Smoke Footman")).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }))`);
    await until("the menu", () => page.evaluate(`[...document.querySelectorAll(".context-menu-item")].some((e) => e.textContent.startsWith("Export Object"))`), 5000);
    await page.evaluate(`[...document.querySelectorAll(".context-menu-item")].find((e) => e.textContent.startsWith("Export Object")).click()`);
    await until("the file", () => existsSync(one), 10000).catch(() => fail("Export Object wrote no file"));
    if (existsSync(one)) {
      const bin = readFileSync(one);
      if (bin.readUInt32LE(0) !== 1 || bin.readUInt32LE(4) !== 1 || !bin.includes(Buffer.from("Smoke Footman")) || bin.includes(Buffer.from("hpea"))) fail("Export Object: the file isn't one object of units");
    }
    await page.evaluate(`w3.editors.closeAll()`);
    verify(c, "objects");
  }

  // ---- Sound Editor: export and replace -----------------------------------------------------
  const s = join(dir, "sounds");
  cpSync(FIXTURE, s, { recursive: true });
  {
    const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.from([40, 0, 0, 0]), Buffer.from("WAVEfmt "), Buffer.from([16, 0, 0, 0, 1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x40, 0x1f, 0, 0, 1, 0, 8, 0]), Buffer.from("data"), Buffer.from([4, 0, 0, 0, 128, 130, 128, 126])]);
    mkdirSync(join(s, "map", "war3mapImported"), { recursive: true });
    writeFileSync(join(s, "map", "war3mapImported", "boom.wav"), wav);
    put(join(s, "map", "war3map.imp.json"), { format: "w3proj.imports/1", version: 1, files: [{ flags: 21, path: "war3mapImported\\boom.wav" }, { flags: 5, path: "readme.txt" }] });
    put(join(s, "map", "war3map.w3s.json"), {
      format: "w3proj.sounds/1", version: 3,
      sounds: [{
        name: "gg_snd_boom", file: "war3mapImported\\boom.wav", eaxEffect: "DefaultEAXON", flags: 16, fadeInRate: 10, fadeOutRate: 10, volume: 127, pitch: 1, pitchVariance: 0, priority: 8,
        channel: 0, minDistance: 0, maxDistance: 10000, distanceCutoff: 3000, coneInside: 0, coneOutside: 0, coneOutsideVolume: 0, coneOrientation: [0, 0, 0],
        variableName: "gg_snd_boom", assetLabel: "", assetFile: "", dialogueTextKey: -1, dialogueText: "", speakerNameKey: -1, speakerName: "", unknown1: 0,
        speakerUnitType: "", facialAnimationLabel: "", facialAnimationGroupLabel: "", facialAnimationSetFile: "", unknown2: 1,
      }],
    });
    await openProject(s);
    verify(s, "sounds-before");
    await page.evaluate(`void w3.commands.execute("w3.sounds.open")`);
    await until("the sound list", () => page.evaluate(`!!document.querySelector("tr.snd-row")`), 20000);
    await page.evaluate(`document.querySelector("tr.snd-row").click()`);
    const out = join(dir, "boom-out.wav");
    await answer({ save: out });
    const err = await run("w3.sounds.export");
    if (err) fail(`Export Sound: ${err}`);
    else if (!existsSync(out) || !readFileSync(out).equals(wav)) fail("the exported sound isn't the map's file");

    const mp3 = join(dir, "replacement.mp3");
    const mp3Bytes = Buffer.concat([Buffer.from("ID3"), Buffer.from([3, 0, 0, 0, 0, 0, 0]), Buffer.alloc(64, 0x55)]);
    writeFileSync(mp3, mp3Bytes);
    await answer({ file: mp3 });
    const e2 = await run("w3.sounds.replace");
    if (e2) fail(`Replace Internal Sound: ${e2}`);
    else {
      // As the World Editor's: the file keeps its name (boom.wav holding the mp3's bytes), the list stays.
      const now = join(s, "map", "war3mapImported", "boom.wav");
      if (!existsSync(now) || !readFileSync(now).equals(mp3Bytes)) fail("the replacement isn't in the map under the sound's file name");
      if (existsSync(join(s, "map", "war3mapImported", "boom.mp3"))) fail("the replacement was put under the new file's extension");
      const imp = json(join(s, "map", "war3map.imp.json")).files.map((f) => f.path);
      if (imp.join() !== "war3mapImported\\boom.wav,readme.txt") fail(`the import list: ${imp.join()}`);
      if (!existsSync(join(s, "build", "checkpoints"))) fail("Replace Internal Sound made no checkpoint");
      if (json(join(s, "map", "war3map.w3s.json")).sounds[0].file !== "war3mapImported\\boom.wav") fail("the sound entry changed");
    }
    await page.evaluate(`w3.editors.closeAll()`);
    verify(s, "sounds-after");
  }

  // ---- Sound Editor: Remove Unused Sounds and Find Usages -----------------------------------
  // Three sounds: one named by a region's ambient sound, one only in the map script's text, one by nothing.
  const u = join(dir, "unused-sounds");
  cpSync(FIXTURE, u, { recursive: true });
  {
    const sound = (name) => ({
      name, file: "Sound\\Interface\\GoodJob.wav", eaxEffect: "DefaultEAXON", flags: 0, fadeInRate: 10, fadeOutRate: 10, volume: 127, pitch: 1, pitchVariance: 0, priority: 8,
      channel: 0, minDistance: 0, maxDistance: 10000, distanceCutoff: 3000, coneInside: 0, coneOutside: 0, coneOutsideVolume: 0, coneOrientation: [0, 0, 0],
      variableName: name, assetLabel: "", assetFile: "", dialogueTextKey: -1, dialogueText: "", speakerNameKey: -1, speakerName: "", unknown1: 0,
      speakerUnitType: "", facialAnimationLabel: "", facialAnimationGroupLabel: "", facialAnimationSetFile: "", unknown2: 1,
    });
    put(join(u, "map", "war3map.w3s.json"), { format: "w3proj.sounds/1", version: 3, sounds: [sound("gg_snd_ambient"), sound("gg_snd_scripted"), sound("gg_snd_loose")] });
    const regions = json(join(u, "map", "war3map.w3r.json"));
    regions.regions[0].sound = "gg_snd_ambient";
    put(join(u, "map", "war3map.w3r.json"), regions);
    const script = join(u, "map", "war3map.j");
    writeFileSync(script, `${readFileSync(script, "utf8")}\nfunction SmokeHonk takes nothing returns nothing\n    call StartSound( gg_snd_scripted )\nendfunction\n`);
    // The custom header and a GUI trigger's Custom Script action name it too.
    const header = join(u, "map", "triggers", "header.j");
    writeFileSync(header, `${readFileSync(header, "utf8")}// gg_snd_scripted\n`);
    const initGui = join(u, "map", "triggers", "Foo_Setup", "Foo_Init.gui.json");
    const headerLine = readFileSync(header, "utf8").split("\n").length - 1;
    const gui = json(initGui), guiBefore = json(initGui);
    gui.ecas.push({ kind: 2, name: "CustomScriptCode", enabled: true, params: [{ type: 3, value: "call Foo()\ncall StartSound(gg_snd_scripted)" }], children: [] });
    put(initGui, gui);
    await openProject(u);
    const names = () => page.evaluate(`(async () => { const s = await w3.services.get("w3.sounds"); return (s.liveSounds() ?? []).map((x) => x.name).join(); })()`);
    const stored = () => json(join(u, "map", "war3map.w3s.json")).sounds.map((x) => x.name).join();
    await page.evaluate(`void w3.commands.execute("w3.sounds.open")`);
    await until("the sound list", () => page.evaluate(`document.querySelectorAll("tr.snd-row").length === 3`), 20000);
    // Cancelled: nothing changes and nothing is left open.
    await page.evaluate(`window.__d.cancel = true; w3.window.confirm = async (m) => { window.__d.asked.push(m); return !window.__d.cancel; }`);
    await answer({});
    const err = await run("w3.sounds.removeUnused");
    if (err) fail(`Remove Unused Sounds: ${err}`);
    const question = (await asked())[0] ?? "";
    if (!/Remove 1 unused sound \(loose\)\?/.test(question)) fail(`Remove Unused Sounds asked "${question}"`);
    if ((await names()) !== "gg_snd_ambient,gg_snd_scripted,gg_snd_loose") fail(`a cancelled Remove Unused Sounds left ${await names()}`);
    if (await page.evaluate(`w3.editors.unsavedPaths().length`)) fail("a cancelled Remove Unused Sounds left an unsaved editor");
    // Answered yes: the unused one goes, as an unsaved step; saved, the file has the other two.
    await page.evaluate(`window.__d.cancel = false`);
    await answer({});
    const err2 = await run("w3.sounds.removeUnused");
    if (err2) fail(`Remove Unused Sounds (yes): ${err2}`);
    if ((await names()) !== "gg_snd_ambient,gg_snd_scripted") fail(`Remove Unused Sounds left ${await names()}`);
    await page.evaluate(`w3.editors.saveAll()`);
    await until("the sounds saved", () => stored() === "gg_snd_ambient,gg_snd_scripted", 10000).catch(() => fail(`the saved sounds: ${stored()}`));
    await settled(page);
    if (await page.evaluate(`w3.editors.unsavedPaths().length`)) fail("Remove Unused Sounds then save left an editor unsaved");
    if (!existsSync(join(u, "build", "checkpoints"))) fail("Remove Unused Sounds made no checkpoint");
    // Nothing unused now: no question.
    await answer({});
    await run("w3.sounds.removeUnused");
    if ((await asked()).length) fail("Remove Unused Sounds asked with nothing unused");
    // Find Usages for a script-only sound names the script line, the Custom Script line, and the header's line.
    await page.evaluate(`(() => { const q = w3.window.quickPick; window.__d.picked = null; window.__d.want = ""; w3.window.quickPick = async (items, o) => { window.__d.picked = { items: items.map((i) => i.label), placeholder: o?.placeholder }; return items.find((i) => i.label.startsWith(window.__d.want)); }; })()`);
    const usages = async (want) => {
      await page.evaluate(`window.__d.want = ${lit(want)}`);
      const n = await page.evaluate(`w3.commands.execute("w3.sounds.findUsages", "gg_snd_scripted").then((n) => n, (e) => String(e))`);
      return [n, await page.evaluate(`window.__d.picked?.items ?? null`)];
    };
    const [found3, labels] = await usages("trigger Foo Init");
    if (found3 !== 3 || labels?.join("|") !== `trigger Foo Init, Custom Script, line 2|Custom script header, line ${headerLine}|map/war3map.j, line ${/line (\d+)$/.exec(labels?.[2] ?? "")?.[1]}`) fail(`Find Usages of a script-only sound: ${lit(found3)} ${lit(labels)}`);
    if (!(await soon(() => page.evaluate(`w3.editors.activePath() === "map/triggers"`), 20000))) fail(`a Custom Script use opened ${await page.evaluate(`w3.editors.activePath()`)}, not the trigger editor`);
    await usages("Custom script header");
    if (!(await soon(() => page.evaluate(`w3.editors.activePath() === "map/triggers/header.j"`), 20000))) fail(`the header's use opened ${await page.evaluate(`w3.editors.activePath()`)}`);
    else if (!(await soon(async () => (await page.evaluate(`document.querySelector('.statusbar-item[data-id="w3.textEditor.cursor"]')?.textContent ?? ""`)).startsWith(`Ln ${headerLine},`), 10000))) fail("the header's use opened at another line than its own");
    // The hand-written function in the script makes the save ask about regenerating it: not what is tested here.
    await page.evaluate(`document.querySelectorAll(".toast[data-asks]").forEach((t) => t.querySelector(".toast-close")?.click())`);
    await page.evaluate(`w3.editors.closeAll()`);
    // The made-up TriggerData the fixture packs with has no Custom Script action: back to the fixture's trigger.
    put(initGui, guiBefore);
    verify(u, "unused-sounds");
  }

  // ---- Sound Editor: Move Sound Variable Up/Down and Sort (one undo step each); Export Script --------------------
  const o = join(dir, "sound-order");
  cpSync(FIXTURE, o, { recursive: true });
  {
    const sound = (name) => ({
      name, file: "Sound\\Interface\\GoodJob.wav", eaxEffect: "DefaultEAXON", flags: 0, fadeInRate: 10, fadeOutRate: 10, volume: 127, pitch: 1, pitchVariance: 0, priority: 8,
      channel: 0, minDistance: 0, maxDistance: 10000, distanceCutoff: 3000, coneInside: 0, coneOutside: 0, coneOutsideVolume: 0, coneOrientation: [0, 0, 0],
      variableName: name, assetLabel: "", assetFile: "", dialogueTextKey: -1, dialogueText: "", speakerNameKey: -1, speakerName: "", unknown1: 0,
      speakerUnitType: "", facialAnimationLabel: "", facialAnimationGroupLabel: "", facialAnimationSetFile: "", unknown2: 1,
    });
    put(join(o, "map", "war3map.w3s.json"), { format: "w3proj.sounds/1", version: 3, sounds: ["gg_snd_Delta", "gg_snd_alpha", "gg_snd_Charlie"].map(sound) });
    await openProject(o);
    const shown = () => page.evaluate(`[...document.querySelectorAll("tr.snd-row")].map((r) => r.firstChild.textContent).join()`);
    const stored = () => json(join(o, "map", "war3map.w3s.json")).sounds.map((x) => x.name.replace(/^gg_snd_/, "")).join();
    const undo = async () => { await page.evaluate(`w3.commands.execute("workbench.undo")`); await settled(page); };
    await page.evaluate(`void w3.commands.execute("w3.sounds.open")`);
    await until("the sound list", () => page.evaluate(`document.querySelectorAll("tr.snd-row").length === 3`), 20000);
    await page.evaluate(`document.querySelectorAll("tr.snd-row")[1].click()`);
    await page.evaluate(`w3.commands.execute("w3.sounds.moveUp")`);
    if ((await shown()) !== "alpha,Delta,Charlie") fail(`Move Sound Variable Up showed ${await shown()}`);
    await page.evaluate(`w3.commands.execute("w3.sounds.sort")`);
    if ((await shown()) !== "alpha,Charlie,Delta") fail(`Sort Sound Variables showed ${await shown()}`);
    await undo();
    if ((await shown()) !== "alpha,Delta,Charlie") fail(`one undo of Sort left ${await shown()}`);
    await undo();
    if ((await shown()) !== "Delta,alpha,Charlie") fail(`one undo of Move Up left ${await shown()}`);
    if (await page.evaluate(`w3.editors.unsavedPaths().length`)) fail("undoing the order changes left the Sound Editor unsaved");
    await page.evaluate(`w3.commands.execute("w3.sounds.moveDown")`);
    await page.evaluate(`w3.editors.saveAll()`);
    await until("the sounds saved", () => stored() === "Delta,Charlie,alpha", 10000).catch(() => fail(`the saved order: ${stored()}`));
    await settled(page);
    if (await page.evaluate(`w3.editors.unsavedPaths().length`)) fail("Move Down then save left the Sound Editor unsaved");
    // Export Script: the project's war3map.j, byte for byte, to the chosen file.
    const out = join(dir, "exported-script.j");
    await answer({ save: out });
    const eerr = await run("w3.script.export");
    if (eerr) fail(`Export Script: ${eerr}`);
    else if (!existsSync(out) || !readFileSync(out).equals(readFileSync(join(o, "map", "war3map.j")))) fail("the exported script isn't the project's war3map.j");
    await page.evaluate(`w3.editors.closeAll()`);
    verify(o, "sound-order");
  }

  // ---- Sound Editor: a dialogue's speaker name and text (strings of war3map.wts) ------------------
  // A sound with a speaker but no keys: typed, it gets speaker name n and text n + 1 after the table's highest string;
  // saved, the strings are in war3map.wts and the keys in the sound; opened again, the fields show the same. An edit of
  // the text then changes only its string.
  const setField = (sel, value) => page.evaluate(`(() => { const e = document.querySelector(${lit(sel)}); e.value = ${lit(value)}; e.dispatchEvent(new Event("change")); })()`);
  const dialogueFields = () => page.evaluate(`[document.querySelector("input.snd-speaker-name")?.value ?? null, document.querySelector("textarea.snd-dialogue-text")?.value ?? null]`);
  const unsaved = () => page.evaluate(`w3.editors.unsavedPaths().length`);
  /** Opens the Sound Editor at the sound `name`, with its dialogue fields. */
  const openDialogue = async (name) => {
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`void w3.commands.execute("w3.sounds.open")`);
    await until("the sound list", () => page.evaluate(`!!document.querySelector("tr.snd-row")`), 20000);
    await page.evaluate(`[...document.querySelectorAll("tr.snd-row")].find((r) => r.firstChild.textContent === ${lit(name.replace(/^gg_snd_/, ""))})?.click()`);
    await until("the dialogue fields", () => page.evaluate(`!!document.querySelector("textarea.snd-dialogue-text")`), 10000);
  };
  const saveAndSettle = async (what) => {
    await page.evaluate(`w3.editors.saveAll()`);
    await until(what, async () => (await unsaved()) === 0, 15000).catch(() => fail(`${what}: still unsaved`));
    await settled(page);
  };
  const dl = join(dir, "dialogue");
  cpSync(FIXTURE, dl, { recursive: true });
  {
    const wtsFile = join(dl, "map", "war3map.wts"), w3sFile = join(dl, "map", "war3map.w3s.json");
    const wtsBefore = readFileSync(wtsFile, "utf8");
    // The map script refers to a string the table lacks, 40 above its highest: the new keys go after that one.
    const top = Math.max(...[...wtsBefore.matchAll(/^STRING (\d+)/gm)].map((m) => Number(m[1])), 0) + 40;
    const scriptFile = join(dl, "map", "war3map.j");
    writeFileSync(scriptFile, `${readFileSync(scriptFile, "utf8")}\n// TRIGSTR_${String(top).padStart(3, "0")}\n`);
    // A German table (CRLF) whose own string is 10 past that: the new keys go after it, and the new strings go into it.
    // A French one (LF) gets them too, in its line ends. (lib/formats/localewts)
    const deFile = join(dl, "map", "_Locales", "deDE.w3mod", "war3map.wts"), frFile = join(dl, "map", "_Locales", "frFR.w3mod", "war3map.wts");
    const deBefore = `STRING ${top + 10}\r\n{\r\nnur deutsch\r\n}\r\n`, frBefore = "STRING 1\n{\nfrançais\n}\n\n";
    for (const [f, t] of [[deFile, deBefore], [frFile, frBefore]]) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, t); }
    const k1 = top + 11, k2 = top + 12;
    put(w3sFile, {
      format: "w3proj.sounds/1", version: 3,
      sounds: [{
        name: "gg_snd_Jaina01", file: "Sound\\Dialogue\\Jaina01.flac", eaxEffect: "HeroAcksEAX", flags: 0, fadeInRate: 10, fadeOutRate: 10, volume: 127, pitch: 1, pitchVariance: 0, priority: 8,
        channel: 0, minDistance: 0, maxDistance: 10000, distanceCutoff: 3000, coneInside: 0, coneOutside: 0, coneOutsideVolume: 0, coneOrientation: [0, 0, 0],
        variableName: "gg_snd_Jaina01", assetLabel: "", assetFile: "", dialogueTextKey: -1, dialogueText: "Old legacy text", speakerNameKey: -1, speakerName: "", unknown1: 0,
        speakerUnitType: "Hjai", facialAnimationLabel: "", facialAnimationGroupLabel: "", facialAnimationSetFile: "", unknown2: 0,
      }],
    });
    await openProject(dl);
    await openDialogue("gg_snd_Jaina01");
    const empty = await dialogueFields();
    if (empty.join("|") !== "|Old legacy text") fail(`a dialogue sound without keys shows ${lit(empty)}, not the w3s file's own text`);
    await setField("input.snd-speaker-name", "Jaina Proudmoore");
    await setField("textarea.snd-dialogue-text", "We must hurry.\nThe dead are coming.");
    await until("the dialogue text unsaved", async () => (await unsaved()) > 0, 10000).catch(() => fail("typing a dialogue text left the Sound Editor without unsaved changes"));
    await saveAndSettle("the dialogue texts saved");
    const keys = () => { const x = json(w3sFile).sounds[0]; return [x.speakerNameKey, x.dialogueTextKey]; };
    if (keys().join() !== `${k1},${k2}`) fail(`the new dialogue keys: ${keys().join()}, not ${k1},${k2} (past the German table's ${top + 10})`);
    const wtsAfter = readFileSync(wtsFile, "utf8");
    const block = (n, text) => `STRING ${n}\n{\n${text}\n}\n`;
    if (!wtsAfter.startsWith(wtsBefore)) fail("war3map.wts's old strings didn't stay as they were");
    if (!wtsAfter.includes(block(k1, "Jaina Proudmoore")) || !wtsAfter.includes(block(k2, "We must hurry.\nThe dead are coming."))) fail(`the dialogue strings in war3map.wts: ${lit(wtsAfter.slice(wtsBefore.length))}`);
    const added = (eol) => `STRING ${k1}${eol}{${eol}Jaina Proudmoore${eol}}${eol}${eol}STRING ${k2}${eol}{${eol}We must hurry.${eol}The dead are coming.${eol}}${eol}${eol}`;
    const deAfter = readFileSync(deFile, "utf8"), frAfter = readFileSync(frFile, "utf8");
    if (deAfter !== `${deBefore}\r\n${added("\r\n")}`) fail(`the German table after the dialogue's save: ${lit(deAfter)}`);
    if (frAfter !== `${frBefore}${added("\n")}`) fail(`the French table after the dialogue's save: ${lit(frAfter)}`);
    await openDialogue("gg_snd_Jaina01");
    const shown = await dialogueFields();
    if (shown.join("|") !== "Jaina Proudmoore|We must hurry.\nThe dead are coming.") fail(`opened again, the dialogue fields show ${lit(shown)}`);
    // The text changed: only its string changes, the keys stay.
    await setField("textarea.snd-dialogue-text", "Hurry!");
    await saveAndSettle("the changed dialogue text saved");
    const wtsThen = readFileSync(wtsFile, "utf8");
    if (wtsThen !== wtsAfter.replace(block(k2, "We must hurry.\nThe dead are coming."), block(k2, "Hurry!"))) fail(`the changed text's war3map.wts: ${lit(wtsThen.slice(wtsBefore.length))}`);
    if (keys().join() !== `${k1},${k2}`) fail(`editing the text changed the keys to ${keys().join()}`);
    // The languages' copies are theirs to translate: a later change leaves them.
    if (readFileSync(deFile, "utf8") !== deAfter || readFileSync(frFile, "utf8") !== frAfter) fail("changing the dialogue text changed a language's table");
    await openDialogue("gg_snd_Jaina01");
    const again = await dialogueFields();
    if (again.join("|") !== "Jaina Proudmoore|Hurry!") fail(`opened again after the change, the dialogue fields show ${lit(again)}`);
    // The script line added above makes the save ask about writing the map script anew: not what is tested here.
    await page.evaluate(`document.querySelectorAll(".toast[data-asks]").forEach((t) => t.querySelector(".toast-close")?.click())`);
    await page.evaluate(`w3.editors.closeAll()`);
    verify(dl, "dialogue");
  }

  // A plain sound (no speaker, no keys) is given a dialogue with "Add dialogue": the section opens without a change,
  // its speaker field is reachable in a 900 px window, typed text is unsaved and Undo takes it back byte for byte.
  const pl = join(dir, "dialogue-add");
  cpSync(FIXTURE, pl, { recursive: true });
  {
    const wtsFile = join(pl, "map", "war3map.wts"), w3sFile = join(pl, "map", "war3map.w3s.json");
    put(w3sFile, {
      format: "w3proj.sounds/1", version: 3,
      sounds: [{
        name: "gg_snd_Plain01", file: "Sound\\Interface\\Plain01.wav", eaxEffect: "DefaultEAXON", flags: 0, fadeInRate: 10, fadeOutRate: 10, volume: 127, pitch: 1, pitchVariance: 0, priority: 8,
        channel: 0, minDistance: 0, maxDistance: 10000, distanceCutoff: 3000, coneInside: 0, coneOutside: 0, coneOutsideVolume: 0, coneOrientation: [0, 0, 0],
        variableName: "gg_snd_Plain01", assetLabel: "", assetFile: "", dialogueTextKey: -1, dialogueText: "", speakerNameKey: -1, speakerName: "", unknown1: 0,
        speakerUnitType: "", facialAnimationLabel: "", facialAnimationGroupLabel: "", facialAnimationSetFile: "", unknown2: 0,
      }],
    });
    const wtsBefore = readFileSync(wtsFile), w3sBefore = readFileSync(w3sFile);
    await openProject(pl);
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`void w3.commands.execute("w3.sounds.open")`);
    await until("the sound list", () => page.evaluate(`!!document.querySelector("tr.snd-row")`), 20000);
    await page.evaluate(`[...document.querySelectorAll("tr.snd-row")].find((r) => r.firstChild.textContent === "Plain01")?.click()`);
    await until("the Add dialogue button", () => page.evaluate(`!!document.querySelector("button.snd-add-dialogue")`), 10000);
    if (await page.evaluate(`!!document.querySelector("input.snd-speaker-name")`)) fail("a plain sound shows dialogue fields before Add dialogue (control)");
    await page.evaluate(`document.querySelector("button.snd-add-dialogue").click()`);
    await until("the dialogue fields", () => page.evaluate(`!!document.querySelector("input.snd-speaker-name")`), 10000);
    if ((await unsaved()) !== 0) fail("Add dialogue alone left the Sound Editor with unsaved changes");
    // 900 px high: the page's root is set to that height (the window can't be resized from here), then put back.
    const reach = await page.evaluate(`(async () => {
      const app = document.getElementById("app"), was = app.style.height;
      try {
        app.style.height = "900px";
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const detail = document.querySelector(".snd-detail"), right = document.querySelector(".snd-right"), input = document.querySelector("input.snd-speaker-name");
        const box = (e) => e.getBoundingClientRect();
        const scrollable = detail.scrollHeight > detail.clientHeight + 1;
        input.scrollIntoView({ block: "nearest" });
        await new Promise((r) => requestAnimationFrame(r));
        const i = box(input), d = box(detail);
        return { inside: i.top >= d.top - 1 && i.bottom <= d.bottom + 1, detailInRight: d.bottom <= box(right).bottom + 1, scrollable, appHeight: Math.round(box(app).height) };
      } finally { app.style.height = was; }
    })()`);
    if (reach.appHeight !== 900) fail(`the page root is ${reach.appHeight} px high, not 900 (control)`);
    else if (!reach.inside || !reach.detailInRight) fail(`at 900 px the speaker field isn't fully reachable: ${lit(reach)}`);
    await setField("input.snd-speaker-name", "Uther");
    await until("the typed speaker unsaved", async () => (await unsaved()) > 0, 10000).catch(() => fail("typing a speaker name left nothing unsaved"));
    await until("the undo", async () => { await page.evaluate(`void w3.commands.execute("workbench.undo")`); return (await unsaved()) === 0; }, 10000).catch(() => fail("Undo didn't take the new dialogue back"));
    if ((await page.evaluate(`document.querySelector("input.snd-speaker-name")?.value ?? ""`)) !== "") fail("after Undo the speaker field still shows a text");
    if (!readFileSync(wtsFile).equals(wtsBefore) || !readFileSync(w3sFile).equals(w3sBefore)) fail("the files changed although the new dialogue was undone");
    await saveAndSettle("the undone dialogue saved");
    if (!readFileSync(wtsFile).equals(wtsBefore) || !readFileSync(w3sFile).equals(w3sBefore)) fail("saving after Undo changed war3map.wts or the sounds file");
    await setField("input.snd-speaker-name", "Uther");
    await setField("textarea.snd-dialogue-text", "For the Light.");
    await saveAndSettle("the added dialogue saved");
    const x = json(w3sFile).sounds[0];
    if (!(x.speakerNameKey >= 0) || x.dialogueTextKey !== x.speakerNameKey + 1) fail(`the added dialogue's keys: ${x.speakerNameKey},${x.dialogueTextKey}`);
    if (!readFileSync(wtsFile, "utf8").includes(`STRING ${x.dialogueTextKey}\n{\nFor the Light.\n}\n`)) fail("the added dialogue's text isn't in war3map.wts");
    await page.evaluate(`document.querySelectorAll(".toast[data-asks]").forEach((t) => t.querySelector(".toast-close")?.click())`);
    await page.evaluate(`w3.editors.closeAll()`);
    verify(pl, "dialogue-add");
  }

  // A campaign map's dialogue sounds (NightElfX04Interlude: twelve, one with a text but no speaker name): a text typed
  // and typed back, saved, gives the map's war3map.w3s and war3map.wts byte for byte.
  if (game) {
    const real = join(dir, "dialogue-real"), src = join(dir, "NightElfX04Interlude.w3x");
    const got = spawnSync(cli, ["game", "cat", "War3.w3mod:Campaign/Classic/TFT/NightElfX04Interlude.w3x"], { maxBuffer: 1 << 28, env: { ...process.env, W3PROJ_GAME: game } });
    if (got.status !== 0 || !got.stdout?.length) fail(`the campaign map couldn't be read from the game: ${String(got.stderr).slice(-200)}`);
    else {
      writeFileSync(src, got.stdout);
      await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.backend.invoke("project_unpack", { map: ${lit(src)}, dir: ${lit(real)}, allowIncomplete: false, install: ${lit(game)} }); })()`);
      const spoken = json(join(real, "map", "war3map.w3s.json")).sounds.filter((x) => x.speakerNameKey >= 0 && x.dialogueTextKey >= 0);
      if (spoken.length < 10) fail(`the campaign map has ${spoken.length} sounds with both dialogue keys (control: 11)`);
      else {
        const s0 = spoken[0];
        const wtsText = readFileSync(join(real, "map", "war3map.wts"), "utf8");
        await openProject(real);
        await openDialogue(s0.name);
        const [speaker, text] = await dialogueFields();
        if (!speaker || !text || !wtsText.includes(speaker)) fail(`${s0.name}'s dialogue fields show ${lit([speaker, text])}`);
        await setField("textarea.snd-dialogue-text", `${text} (typed)`);
        await setField("textarea.snd-dialogue-text", text);
        if (!(await unsaved())) fail("a text typed and typed back left nothing for the save to do (control: the save runs)");
        await saveAndSettle("the campaign map's sounds saved");
        // The map script the save may want to write anew asks; not what is tested here.
        await page.evaluate(`document.querySelectorAll(".toast[data-asks]").forEach((t) => t.querySelector(".toast-close")?.click())`);
        await page.evaluate(`w3.editors.closeAll()`);
        const packed = join(dir, "dialogue-real.w3x");
        const p = spawnSync(cli, ["pack", real, ...fixtureTriggerData(real), "-o", packed], { encoding: "utf8" });
        if (p.status !== 0) fail(`the campaign map's project didn't pack: ${(p.stdout + p.stderr).slice(-300)}`);
        else {
          for (const f of ["war3map.w3s", "war3map.wts"]) {
            const a = spawnSync(cli, ["cat", src, f], { maxBuffer: 1 << 26 }).stdout, b = spawnSync(cli, ["cat", packed, f], { maxBuffer: 1 << 26 }).stdout;
            if (!a?.length || !b || !a.equals(b)) fail(`${f} of the campaign map isn't byte for byte the same after a save without changes (${a?.length} → ${b?.length} bytes)`);
          }
        }
      }
    }
  }
}

/** Map Properties ▸ Players: Start X and Y can be typed for a player without a start location, and only
 *  shown for one with it, which the terrain editor's save writes there (players follow start locations). */
/** A real map saved after a terrain edit: the save rewrites war3map.j and war3map.w3i from the map's files, and they may
 *  differ from the map's own only where the World Editor's own save differs. smoketest_maps/cliff.w3m saved by World
 *  Editor 7003 (we-drive: open, Ctrl+S, 2026-11-09) changed one line of war3map.j, the start location written from the
 *  start-location object (-1280, 1472) instead of the w3i's (-1306.0195, 1475.8408), and the w3i's start the same way.
 *  It kept SetDayNightModels with the map's own two lighting models (war3map.w3l) and MAP_PLACEMENT_USE_MAP_SETTINGS
 *  (a one-player melee map). Skipped without the map (W3PROJ_CORPUS, else smoketest_maps of the main checkout). */
/** The second round: a two-player copy of cliff.w3m (player 2 and its start location at 1280, -1472 added to the
 *  w3i and the units, masks 0), saved by World Editor 7003 (we-drive, 2026-11-09). Its save worked out the ally
 *  priorities (each player the other's High: allyHigh 2 and 1, InitAllyPriorities in the script), wrote hit points and
 *  mana -1 for both start locations, and changed war3map.j by these lines only (the rest of the file as the map's own). */
const TWO_PLAYERS_ADDED = [
  "    // Player 1", "    call SetPlayerStartLocation( Player(1), 1 )", "    call SetPlayerColor( Player(1), ConvertPlayerColor(1) )",
  "    call SetPlayerRacePreference( Player(1), RACE_PREF_HUMAN )", "    call SetPlayerRaceSkin( Player(1), RACE_PREF_RANDOM )",
  "    call SetPlayerRaceSelectable( Player(1), true )", "    call SetPlayerController( Player(1), MAP_CONTROL_USER )",
  "    call SetPlayerTeam( Player(1), 0 )",
  "function InitAllyPriorities takes nothing returns nothing", "    call SetStartLocPrioCount( 0, 1 )",
  "    call SetStartLocPrio( 0, 0, 1, MAP_LOC_PRIO_HIGH )", "    call SetStartLocPrioCount( 1, 1 )",
  "    call SetStartLocPrio( 1, 0, 0, MAP_LOC_PRIO_HIGH )",
  "    call SetPlayers( 2 )", "    call SetTeams( 2 )", "    call SetGamePlacement( MAP_PLACEMENT_TEAMS_TOGETHER )", "",
  "    call DefineStartLocation( 0, -1280.0, 1472.0 )", "    call DefineStartLocation( 1, 1280.0, -1472.0 )", "",
  "    call SetPlayerSlotAvailable( Player(1), MAP_CONTROL_USER )", "    call InitAllyPriorities(  )", "endfunction", "", "",
];
const TWO_PLAYERS_REMOVED = [
  "    call SetPlayers( 1 )", "    call SetTeams( 1 )", "    call SetGamePlacement( MAP_PLACEMENT_USE_MAP_SETTINGS )",
  "    call DefineStartLocation( 0, -1306.0, 1475.8 )",
];

/** Map Properties › Players of the two-player map after the save: without Modify ally priorities the choices show what
 *  the save works out (player 1's for player 2 High) and are greyed; turned on, they can be chosen and start from
 *  those, and the save keeps a changed one (Low) with the flag. */
async function mapPropertiesPrioritiesUi(page, fail, file) {
  const W3I = "map/war3map.w3i.json";
  const cells = () => page.evaluate(`[...document.querySelectorAll(".map-info table.map-priorities-ally select")].map((s) => ({ value: s.value, disabled: s.disabled }))`);
  await page.evaluate(`w3.editors.open(${lit(W3I)})`);
  await until("Map Properties", () => page.evaluate(`!!document.querySelector(".map-info .form-nav")`), 20000);
  await page.evaluate(`[...document.querySelectorAll(".map-info .form-nav-item")].find((b) => b.textContent === "Players")?.click()`);
  await until("the ally priorities", async () => (await cells()).length === 2, 10000).catch(() => fail("the ally priorities didn't appear"));
  const shown = await cells();
  if (JSON.stringify(shown) !== JSON.stringify([{ value: "high", disabled: true }, { value: "high", disabled: true }])) return fail(`Map Properties shows the worked-out priorities as ${lit(shown)}, not High and greyed`);
  const modify = `[...document.querySelectorAll(".map-info label.form-check")].find((l) => l.textContent.includes("Modify ally"))?.querySelector("input")`;
  await page.evaluate(`(() => { const b = ${modify}; b.checked = true; b.dispatchEvent(new Event("change")); })()`);
  await until("the choices to open", async () => (await cells()).every((c) => !c.disabled), 5000).catch(() => fail("Modify didn't open the priority choices"));
  const open = await cells();
  if (JSON.stringify(open) !== JSON.stringify([{ value: "high", disabled: false }, { value: "high", disabled: false }])) return fail(`with Modify on the priorities are ${lit(open)}`);
  await page.evaluate(`(() => { const s = document.querySelector(".map-info table.map-priorities-ally select"); s.value = "low"; s.dispatchEvent(new Event("change")); })()`);
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  const saved = JSON.parse(readFileSync(file("war3map.w3i.json"), "utf8"));
  if (!(saved.flags & 2) || saved.players[0].allyLow !== 2 || saved.players[0].allyHigh !== 0 || saved.players[1].allyHigh !== 1) {
    fail(`Map Properties saved Modify and a Low as ${lit([saved.flags & 2, saved.players.map((p) => [p.allyLow, p.allyHigh])])}`);
  }
}

/** Lines of `a` that `b` doesn't have, counted (a multiset difference). */
function linesNotIn(a, b) {
  const left = new Map();
  for (const l of b) left.set(l, (left.get(l) ?? 0) + 1);
  return a.filter((l) => { const n = left.get(l) ?? 0; if (n) { left.set(l, n - 1); return false; } return true; });
}

async function realMapSave(page, found) {
  try {
  const map = join(process.env.W3PROJ_CORPUS ?? join(mainCheckout(repo), "smoketest_maps"), "cliff.w3m");
  if (!existsSync(map)) { console.log(`real map save: skipped, ${map} isn't there`); return; }
  await realMapSaveRound(page, found, map, "cliff", null);
  } finally {
    await restoreWindow(page);
  }
}

/** The save of the two-player version of the same map (the start locations, the script's lines, the ally priorities),
 *  then Map Properties › Players (mapPropertiesPrioritiesUi): the second round of the real map save, a check of its own. */
async function mapPropertiesPriorities(page, found) {
  try {
  const map = join(process.env.W3PROJ_CORPUS ?? join(mainCheckout(repo), "smoketest_maps"), "cliff.w3m");
  if (!existsSync(map)) { console.log(`map properties priorities: skipped, ${map} isn't there`); return; }
  await realMapSaveRound(page, found, map, "cliff-two", async (dir) => {
    // Player 2 and its start location, as the World Editor's reference save had them.
    const at = [1280, -1472];
    const infoFile = join(dir, "map", "war3map.w3i.json"), unitsFile = join(dir, "map", "war3mapUnits.doo.json");
    const i = JSON.parse(readFileSync(infoFile, "utf8")), u = JSON.parse(readFileSync(unitsFile, "utf8"));
    i.players.push({ ...i.players[0], id: 1, start: at, allyLow: 0, allyHigh: 0, enemyLow: 0, enemyHigh: 0 });
    u.units.push({ ...u.units[0], player: 1, position: [...at, 0], editorId: 1 });
    writeFileSync(infoFile, JSON.stringify(i, null, 2));
    await writeMapFile(page, unitsFile, JSON.stringify(u, null, 2));
  });
  } finally {
    await restoreWindow(page);
  }
}

/** One round of realMapSave: `prepare` changes the unpacked project before it's opened (null: the map as it is). */
async function realMapSaveRound(page, found, map, name, prepare) {
  const two = prepare !== null;
  const fail = (what) => found.push(`real map save${two ? " (two players)" : ""}: ${what}`);
  const dir = join(work, "real-map", name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dirname(dir), { recursive: true });
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.backend.invoke("project_unpack", { map: ${lit(map)}, dir: ${lit(dir)}, allowIncomplete: false, install: ${lit(game ?? gamePath(repo))} }); })()`);
  const file = (f) => join(dir, "map", f);
  await prepare?.(dir);
  const script = readFileSync(file("war3map.j"), "utf8"), info = JSON.parse(readFileSync(file("war3map.w3i.json"), "utf8"));
  const terrain = readMapFile(file("war3map.w3e.txt"), "utf8");
  // The control: the start locations as the World Editor's save found them, at 0 hit points and mana, the masks empty.
  const startsBefore = JSON.parse(readMapFile(file("war3mapUnits.doo.json"), "utf8")).units.filter((u) => u.id === "sloc");
  if (startsBefore.length !== (two ? 2 : 1) || startsBefore.some((u) => u.hp !== 0 || u.mana !== 0)) return fail(`the map's start locations aren't as the World Editor's save found them (control): ${lit(startsBefore.map((u) => [u.player, u.hp, u.mana]))}`);
  if (info.players.some((p) => p.allyLow || p.allyHigh)) return fail("the map has ally priorities before the save (control)");
  const TXT = "map/war3map.w3e.txt";
  await page.evaluate(`w3.workspace.open(${lit(dir)})`);
  await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`));
  try {
    await page.evaluate(`w3.editors.open(${lit(TXT)})`);
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)}`), 60000);
    // The game's files read and the view's layers done (as app-drive's --settle): the placed objects are there, and the
    // command moves the start location with the ground.
    let quietSince = 0;
    await until("the terrain editor's files", async () => {
      const busy = await page.evaluate(`w3Workbench.game.readsPending > 0 || [...document.querySelectorAll("span.muted")].some((e) => !e.hidden && e.textContent === "Working…")`);
      if (busy) { quietSince = 0; return false; }
      quietSince ||= Date.now();
      return Date.now() - quietSince > 1000;
    }, 120000);
    const units = readMapFile(file("war3mapUnits.doo.json"), "utf8");
    const err = await page.evaluate(`w3.commands.execute("w3.terrain.adjustCliffLevels", 1).then(() => null, (e) => String(e))`);
    if (err) return fail(`Adjust Cliff Levels: ${err}`);
    // The second player was added to the project before it opened, so its script isn't what its data makes and the save
    // keeps it, asking: answered with Replace, as the World Editor's save writes the script anew.
    // (Lines of the Map Script output before this save: an earlier check's "replaced on request" doesn't count.)
    const logBefore = await page.evaluate(`(w3Workbench.output.channels.get("Map Script") ?? []).length`);
    if (two) await page.evaluate(`(() => { const ask = w3.window.notify; window.__rmsWarn = ask; w3.window.notify = (s, m, a, o) => (/isn't the script Studio wrote last/.test(m) ? Promise.resolve("Replace the script") : ask(s, m, a, o)); })()`);
    await page.evaluate(`w3.editors.saveAll()`);
    if (readMapFile(file("war3map.w3e.txt"), "utf8") === terrain) return fail("the terrain edit wasn't saved (control)");
    if (readMapFile(file("war3mapUnits.doo.json"), "utf8") === units) return fail("the start location didn't go up with the ground (control)");
    // The save then writes the w3i's start from the start-location object, and that save the script.
    const scriptLog = () => page.evaluate(`(w3Workbench.output.channels.get("Map Script") ?? []).join("\\n")`);
    await until("the map script after the save", async () => /war3map\.j (written|up to date|not written)/.test(await scriptLog()), 30000).catch(() => {});
    const newLog = () => page.evaluate(`(w3Workbench.output.channels.get("Map Script") ?? []).slice(${logBefore}).join("\\n")`);
    if (two) await until("the script replaced", async () => /replaced on request: war3map\.j written/.test(await newLog()), 60000).catch(() => fail("the kept script wasn't replaced on request"));
    await page.evaluate(`w3.commands.execute("w3.script.settle")`);
    const log = () => page.evaluate(`(w3Workbench.output.channels.get("Map Script") ?? []).slice(-3).join(" | ")`);
    const before = script.split("\r\n"), after = readFileSync(file("war3map.j"), "utf8").split("\r\n");
    if (!two) {
      // war3map.j: the same lines but the start location, which must be the World Editor's.
      const want = "    call DefineStartLocation( 0, -1280.0, 1472.0 )";
      const differs = [];
      for (let i = 0; i < Math.max(before.length, after.length); i++) if (before[i] !== after[i]) differs.push(`${i + 1}: ${lit(before[i])} → ${lit(after[i])}`);
      if (!after.includes(want)) fail(`war3map.j wasn't written with the start location as the World Editor writes it (${want.trim()}): ${differs.slice(0, 4).join(" | ") || "unchanged"}; Map Script: ${await log()}`);
      const unexpected = differs.filter((d) => !d.endsWith(JSON.stringify(want)));
      if (unexpected.length) fail(`war3map.j differs from the map's own where the World Editor's save doesn't: ${unexpected.slice(0, 4).join(" | ")}`);
    } else {
      // war3map.j: the lines the World Editor's save added and took away, and no others.
      const added = linesNotIn(after, before), removed = linesNotIn(before, after);
      const missing = linesNotIn(TWO_PLAYERS_ADDED, added), extra = linesNotIn(added, TWO_PLAYERS_ADDED);
      const kept = linesNotIn(TWO_PLAYERS_REMOVED, removed), lost = linesNotIn(removed, TWO_PLAYERS_REMOVED);
      if (missing.length || kept.length) fail(`war3map.j lacks what the World Editor's save writes: ${lit([...missing, ...kept.map((l) => `(still) ${l}`)].slice(0, 6))}; Map Script: ${await log()}`);
      if (extra.length || lost.length) fail(`war3map.j differs from the map's own where the World Editor's save doesn't: ${lit([...extra, ...lost.map((l) => `(gone) ${l}`)].slice(0, 6))}`);
    }
    // war3map.w3i: only the start, from the start-location object, and with two players the ally priorities.
    const nowInfo = JSON.parse(readFileSync(file("war3map.w3i.json"), "utf8"));
    if (JSON.stringify(nowInfo.players[0].start) !== JSON.stringify([-1280, 1472])) fail(`the w3i's start location is ${lit(nowInfo.players[0].start)}, the World Editor writes [-1280, 1472]`);
    const masks = nowInfo.players.map((p) => [p.allyLow, p.allyHigh, p.enemyLow, p.enemyHigh]);
    const wantMasks = two ? [[0, 2, 0, 0], [0, 1, 0, 0]] : [[0, 0, 0, 0]];
    if (JSON.stringify(masks) !== JSON.stringify(wantMasks)) fail(`the w3i's ally priorities are ${lit(masks)}, the World Editor's save has ${lit(wantMasks)}`);
    nowInfo.players[0].start = info.players[0].start;
    nowInfo.players.forEach((p, k) => { p.allyHigh = info.players[k]?.allyHigh; });
    if (JSON.stringify(nowInfo) !== JSON.stringify(info)) fail("war3map.w3i changed beyond the start location and the ally priorities");
    // war3mapUnits.doo: the start locations' hit points and mana -1, as the World Editor saves 0.
    const startsAfter = JSON.parse(readMapFile(file("war3mapUnits.doo.json"), "utf8")).units.filter((u) => u.id === "sloc");
    if (startsAfter.some((u) => u.hp !== -1 || u.mana !== -1)) fail(`the start locations' hit points and mana are ${lit(startsAfter.map((u) => [u.hp, u.mana]))}, the World Editor saves -1`);
    if (two) await mapPropertiesPrioritiesUi(page, fail, file);
  } finally {
    await page.evaluate(`if (window.__rmsWarn) { w3.window.notify = window.__rmsWarn; delete window.__rmsWarn; }`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}

/** Map Properties and Game Interface save a text of the string table while war3map.wts can't be read, then while it is
 *  gone: each save fails, says which file and why, writes nothing and leaves the tab unsaved. With the file back, and a
 *  string added to it meanwhile, the next save writes the text and keeps that string. Control: a map without a
 *  war3map.wts saves. */
async function stringsUnreadable(page, found) {
  const fail = (what) => found.push(`strings unreadable: ${what}`);
  const dir = join(work, "strings-unreadable"), map = join(dir, "map"), wts = join(map, "war3map.wts"), skin = join(map, "war3mapSkin.txt");
  const W3I = "map/war3map.w3i.json", SKIN = "map/war3mapSkin.txt";
  const nameField = `[...document.querySelectorAll(".map-info label.form-row")].find((x) => x.querySelector(".form-label")?.textContent === "Name")?.querySelector("input, textarea")`;
  const goldField = `document.querySelector(".gs-row.set input")`;
  const dirty = (path) => page.evaluate(`w3.editors.isDirty(${lit(path)})`);
  const type = (field, text) => page.evaluate(`(() => { const e = ${field}; e.value = ${lit(text)}; for (const t of ["input", "change"]) e.dispatchEvent(new Event(t, { bubbles: true })); })()`);
  const save = async () => {
    await settled(page);
    const error = await page.evaluate(`w3.editors.saveAll().then(() => null, (e) => String(e?.message ?? e))`);
    await settled(page);
    return error;
  };
  // There and unreadable: no right to read it, or (Windows has no such mode) a folder in its place.
  const win = process.platform === "win32";
  const block = () => { if (win) { rmSync(wts); mkdirSync(wts); } else chmodSync(wts, 0); };
  const unblock = (text) => { if (existsSync(wts)) { if (!win) chmodSync(wts, 0o644); rmSync(wts, { recursive: true }); } writeFileSync(wts, text); };
  const open = async (command, args, field, shown) => {
    await page.evaluate(`w3.commands.execute(${lit(command)}, ...${lit(args)})`);
    await until(command, async () => (await page.evaluate(`(${field})?.value ?? null`)) === shown, 30000);
    await settled(page);
  };
  rmSync(dir, { recursive: true, force: true });
  cpSync(FIXTURE, dir, { recursive: true });
  writeFileSync(wts, readFileSync(wts, "utf8") + "\nSTRING 9\n{\nGold Text\n}\n");
  writeFileSync(skin, "[FrameDef]\r\nGOLD=TRIGSTR_009\r\n");
  try {
    // A save asks about the mini map's script, which Studio didn't write: left as it is.
    await page.evaluate(`(() => { const ask = w3.window.notify; w3.window.notify = (s, m, a, o) => (/isn't the script Studio wrote last/.test(m) ? Promise.resolve(undefined) : ask(s, m, a, o)); })()`);
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(dir)}); await w3.workspace.filesReady(); })()`);
    const check = async (what, path, field, text) => {
      const before = readFileSync(wts, "utf8"), own = join(dir, ...path.split("/")), ownBefore = readFileSync(own);
      const extra = join(map, "war3mapExtra.txt"), extraBefore = readFileSync(extra);
      const refused = async (how, says) => {
        const error = await save();
        if (!error || !says.test(error) || !error.includes("war3map.wts")) fail(`${what}, war3map.wts ${how}: the save said ${lit(error)}`);
        if (!readFileSync(own).equals(ownBefore)) fail(`${what}, war3map.wts ${how}: ${path} was written`);
        if (!readFileSync(extra).equals(extraBefore)) fail(`${what}, war3map.wts ${how}: war3mapExtra.txt was written`);
        if (!(await dirty(path))) fail(`${what}, war3map.wts ${how}: the tab says saved`);
        const shown = await page.evaluate(`(${field})?.value ?? null`);
        if (shown !== text) fail(`${what}, war3map.wts ${how}: the field shows ${lit(shown)}, not the text typed`);
      };
      await type(field, text);
      if (!(await dirty(path))) return fail(`${what}: typing didn't mark it changed (control)`);
      block();
      await refused("unreadable", /can't be read/);
      if (win) rmSync(wts, { recursive: true });
      else {
        chmodSync(wts, 0o644);
        if (readFileSync(wts, "utf8") !== before) fail(`${what}: the unreadable war3map.wts was written over`);
        rmSync(wts);
      }
      await refused("gone", /gone now/);
      if (existsSync(wts)) fail(`${what}: the save made a war3map.wts again from the strings it had read`);
      const added = `\nSTRING ${path === W3I ? 101 : 102}\n{\nAdded meanwhile ${what}\n}\n`;
      unblock(before + added);
      const error = await save();
      if (error || (await dirty(path))) fail(`${what}: with war3map.wts back the save said ${lit(error)}, unsaved: ${await dirty(path)}`);
      const after = readFileSync(wts, "utf8");
      if (!after.includes(text) || !after.includes(`Added meanwhile ${what}`)) fail(`${what}: with war3map.wts back the save left ${lit(after)}`);
      await page.evaluate(`w3.editors.closeAll()`);
    };
    await open("w3.mapInfo.open", ["description"], nameField, "Mini Map");
    await check("Map Properties", W3I, nameField, "Typed Name");
    await open("w3.gameInterface.open", [], goldField, "Gold Text");
    await check("Game Interface", SKIN, goldField, "Typed Gold");

    // Control: a map that has no string table when the editor opens it.
    rmSync(wts);
    const info = JSON.parse(readFileSync(join(dir, W3I), "utf8"));
    info.name = "Plain Name";
    writeFileSync(join(dir, W3I), JSON.stringify(info, null, 2) + "\n");
    await page.evaluate(`w3.workspace.refresh()`);
    await open("w3.mapInfo.open", ["description"], nameField, "Plain Name");
    await type(nameField, "Other Name");
    const error = await save();
    if (error || (await dirty(W3I))) fail(`a map without war3map.wts: the save said ${lit(error)}`);
    if (JSON.parse(readFileSync(join(dir, W3I), "utf8")).name !== "Other Name") fail("a map without war3map.wts: the name wasn't saved");
    if (existsSync(wts)) fail("a map without war3map.wts got one");
  } finally {
    if (!win && existsSync(wts)) chmodSync(wts, 0o644);
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Move Texts run right after a project opens, while its file list is still read (the listing held back here): the
 *  command waits for the whole list, so a string only war3map.j refers to stays (openpoints bugs.md, movetexts-
 *  triggers: the trigger file wasn't listed yet). Without the wait the list is empty and every string goes. */
async function stringsBeforeListing(page, found) {
  const fail = (what) => found.push(`strings before the file list: ${what}`);
  const dir = join(work, "strings-before-listing"), wtsFile = join(dir, "map", "war3map.wts"), script = join(dir, "map", "war3map.j");
  rmSync(dir, { recursive: true, force: true });
  cpSync(FIXTURE, dir, { recursive: true });
  writeFileSync(wtsFile, readFileSync(wtsFile, "utf8") + "\nSTRING 7\n{\nOnly the script\n}\n");
  writeFileSync(script, readFileSync(script, "utf8") + "// TRIGSTR_007\n");
  const wtsBefore = readFileSync(wtsFile, "utf8");
  // The listing is held in the workspace (testListingHold): the backend's invoke can't be wrapped from the page.
  await page.evaluate(`(async () => {
    await w3.editors.closeAll();
    w3.workspace.close();
    w3Workbench.workspace.testListingHold = new Promise((r) => { window.__sblRelease = r; });
  })()`);
  try {
    await page.evaluate(`void w3.workspace.open(${lit(dir)}).catch(() => {})`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`), 20000);
    // The control: the project is open and its list isn't read yet.
    const listed = await page.evaluate(`w3.workspace.files().length`);
    if (listed) return fail(`the project's files were listed (${listed}) though the listing was held (control)`);
    await page.evaluate(`(() => { window.__sblDone = false; window.__sblRun = w3.commands.execute("w3.strings.moveToTable").then((r) => ({ r }), (e) => ({ e: String(e) })).finally(() => { window.__sblDone = true; }); })()`);
    await sleep(1500);
    if (await page.evaluate(`window.__sblDone`)) fail("Move Texts didn't wait for the file list");
    await page.evaluate(`window.__sblRelease()`);
    const moved = await page.evaluate(`window.__sblRun`);
    await settled(page);
    if (moved.e) fail(`the command: ${moved.e}`);
    else if (moved.r?.dropped !== 0 || moved.r?.moved !== 0) fail(`the command dropped ${moved.r?.dropped} and moved ${moved.r?.moved} strings, nothing was due: ${lit(moved.r)}`);
    if (!readFileSync(script, "utf8").includes("// TRIGSTR_007")) fail("war3map.j lost its reference to string 7 (control)");
    const wtsAfter = readFileSync(wtsFile, "utf8");
    if (wtsAfter !== wtsBefore) fail(`war3map.wts changed: ${lit(wtsAfter.slice(-80))}`);
    await createsBeforeListing(page, fail, dir);
  } finally {
    await page.evaluate(`(() => {
      w3Workbench.workspace.testListingHold = null;
      window.__sblRelease?.();
      for (const k of ["__sblRelease", "__sblRun", "__sblDone", "__sblGs", "__sblImp"]) delete window[k];
    })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}

async function tabsBeforeListing(page, found) {
  const fail = (what) => found.push(`tabs before the file list: ${what}`);
  const dir = join(work, "tabs-before-listing");
  rmSync(dir, { recursive: true, force: true });
  cpSync(FIXTURE, dir, { recursive: true });
  // The Trigger Editor's document is the trigger folders.
  const kept = ["map/war3map.w3i.json", "map/war3map.wts", "map/war3map.j"], closed = "map/triggers", gone = "map/gone.txt";
  for (const p of [...kept, closed]) if (!existsSync(join(dir, ...p.split("/")))) return fail(`the mini map has no ${p} (the check needs it)`);
  const remembered = { tabs: [...kept, closed, gone].map((path) => ({ path, editor: path === closed ? "w3.triggerEditor" : "w3.textEditor" })), active: kept[1] };
  const storeKey = `(() => { const r = ${lit(dir)}.replace(/[\\\\/]+$/, ""); return "w3.openEditors:" + (/^[A-Za-z]:/.test(r) ? r.toLowerCase() : r); })()`;
  const stored = async () => JSON.parse(await page.evaluate(`localStorage.getItem(${storeKey}) ?? "null"`));
  const open = () => page.evaluate(`w3Workbench.editors.tabs.map((t) => t.path)`);
  await page.evaluate(`(async () => {
    await w3.editors.closeAll();
    w3.workspace.close();
    localStorage.setItem(${storeKey}, ${lit(JSON.stringify(remembered))});
    await w3.editors.open("w3:welcome");
    w3Workbench.workspace.testListingHold = new Promise((r) => { window.__tblRelease = r; });
  })()`);
  try {
    await page.evaluate(`void w3.workspace.open(${lit(dir)}).catch(() => {})`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`), 20000);
    const listed = await page.evaluate(`w3.workspace.files().length`);
    if (listed) return fail(`the project's files were listed (${listed}) though the listing was held (control)`);
    // As the workbench's start does when the project is open before its listeners are: its tabs are restored now.
    await page.evaluate(`w3Workbench.workspace.onDidChange.fire()`);
    // A tab opened and closed right away, and the welcome page closed (map-project does once the project is open).
    await page.evaluate(`void w3.editors.open(${lit(closed)}, "w3.triggerEditor").catch(() => {})`);
    await until("the tab opened while the list is read", async () => (await open()).includes(closed), 10000);
    await page.evaluate(`w3.editors.close(${lit(closed)})`);
    await page.evaluate(`w3.editors.close("w3:welcome")`);
    await sleep(1000);
    const meanwhile = await stored();
    if (JSON.stringify(meanwhile) !== JSON.stringify(remembered)) fail(`while the list was read the remembered tabs became ${lit(meanwhile)}`);
    const early = await open();
    if (early.some((p) => kept.includes(p))) fail(`tabs came back before the list was read: ${lit(early)}`);
    await page.evaluate(`window.__tblRelease()`);
    await page.evaluate(`w3.workspace.filesReady()`);
    await settled(page);
    const back = await open();
    for (const p of kept) if (!back.includes(p)) fail(`the remembered tab ${p} didn't come back: ${lit(back)}`);
    if (back.includes(closed)) fail(`the tab closed while the list was read came back: ${lit(back)}`);
    if (back.includes(gone)) fail(`the tab of a file that is gone came back: ${lit(back)}`);
    if ((await page.evaluate(`w3.editors.activePath()`)) !== remembered.active) fail(`the active tab is ${await page.evaluate(`w3.editors.activePath()`)}, not ${remembered.active}`);
    const after = (await stored())?.tabs?.map((t) => t.path) ?? [];
    if (JSON.stringify(after) !== JSON.stringify(kept)) fail(`the remembered tabs after the restore are ${lit(after)}, not ${lit(kept)}`);
  } finally {
    await page.evaluate(`(() => {
      w3Workbench.workspace.testListingHold = null;
      window.__tblRelease?.();
      delete window.__tblRelease;
    })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
}

/** Commands and editors that create a file the list doesn't have (or start it empty), run while the first list after an
 *  open is still read: Gameplay Constants writes an empty war3mapMisc.txt for a map without one, and the Import Manager
 *  starts an empty list for a map without war3map.imp.json. Both wait for the whole list, so the map's own files stay
 *  (openpoints bugs.md, files-ready-create). Without the waits the misc file is emptied and the editor shows no entry. */
async function createsBeforeListing(page, fail, dir) {
  const misc = join(dir, "map", "war3mapMisc.txt"), imp = join(dir, "map", "war3map.imp.json");
  const miscText = "[Misc]\r\nGoldMineMaxGold=12345\r\n";
  writeFileSync(misc, miscText);
  writeFileSync(imp, JSON.stringify({ format: "w3proj.imports/1", version: 1, files: [{ flags: 21, path: "war3mapImported\\readme.txt" }] }, null, 2) + "\n");
  const impBefore = readFileSync(imp, "utf8");
  await page.evaluate(`(async () => {
    await w3.editors.closeAll();
    w3.workspace.close();
    w3Workbench.workspace.testListingHold = new Promise((r) => { window.__sblRelease = r; });
  })()`);
  await page.evaluate(`void w3.workspace.open(${lit(dir)}).catch(() => {})`);
  await until("the project again", () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`), 20000);
  const listed = await page.evaluate(`w3.workspace.files().length`);
  if (listed) return fail(`creates: the project's files were listed (${listed}) though the listing was held (control)`);
  const started = (name, call) => `window.${name} = { done: false }; window.${name}.run = ${call}.then((r) => ({ r }), (e) => ({ e: String(e) })).finally(() => { window.${name}.done = true; });`;
  await page.evaluate(`(() => {
    ${started("__sblGs", `w3.commands.execute("w3.gameplayConstants.open")`)}
    ${started("__sblImp", `w3.editors.open("map/war3map.imp.json", "w3.importManager")`)}
  })()`);
  await sleep(1500);
  if (readFileSync(misc, "utf8") !== miscText) fail(`Gameplay Constants wrote war3mapMisc.txt before the file list was read: ${lit(readFileSync(misc, "utf8"))}`);
  if (await page.evaluate(`window.__sblImp.done`)) fail("the Import Manager opened before the file list was read");
  await page.evaluate(`window.__sblRelease()`);
  const gs = await page.evaluate(`window.__sblGs.run`), opened = await page.evaluate(`window.__sblImp.run`);
  await settled(page);
  if (gs.e) fail(`Gameplay Constants: ${gs.e}`);
  if (opened.e) fail(`the Import Manager: ${opened.e}`);
  if (readFileSync(misc, "utf8") !== miscText) fail(`war3mapMisc.txt changed: ${lit(readFileSync(misc, "utf8"))}`);
  if (readFileSync(imp, "utf8") !== impBefore) fail(`war3map.imp.json changed: ${lit(readFileSync(imp, "utf8"))}`);
  const row = `[...document.querySelectorAll("tr.imp-row")].some((r) => /readme/i.test(r.textContent))`;
  if (!(await soon(() => page.evaluate(row), 10000))) fail("the Import Manager opened right after the open shows no entry: it took the map's list for a new one");
}

/** Move Texts to String Table on a copy of cliff.w3m given literal texts, as the World Editor test had it (we-drive,
 *  2026-11-10): opened and saved without the command, the map packs as before; the command writes the World Editor's
 *  war3map.wts, byte for byte, and the references, and adds the new strings to the map's German table; reopened, the texts are there; a second run changes nothing; undo
 *  puts every file back. */
async function moveTextsToTable(page, found) {
  try {
  const fail = (what) => found.push(`move texts to string table: ${what}`);
  const map = join(process.env.W3PROJ_CORPUS ?? join(mainCheckout(repo), "smoketest_maps"), "cliff.w3m");
  if (!existsSync(map)) { console.log(`move texts to string table: skipped, ${map} isn't there`); return; }
  const dir = join(work, "move-texts"), mapDir = join(dir, "map"), file = (f) => join(mapDir, f);
  const run = (id, ...args) => page.evaluate(`w3.commands.execute(${lit(id)}, ...${lit(args)}).then((r) => ({ r }), (e) => ({ e: String(e) }))`);
  const pack = async (name) => {
    const out = join(work, `move-texts-${name}.w3x`);
    rmSync(out, { force: true });
    await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(dir)}, output: ${lit(out)} })`);
    return hash(out);
  };
  rmSync(dir, { recursive: true, force: true });
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.backend.invoke("project_unpack", { map: ${lit(map)}, dir: ${lit(dir)}, allowIncomplete: false, install: ${lit(game ?? gamePath(repo))} }); })()`);
  // The literal texts: the players' and forces' names, and object data with fields that move and fields that don't.
  const info = JSON.parse(readFileSync(file("war3map.w3i.json"), "utf8"));
  const wtsBefore = readFileSync(file("war3map.wts"), "utf8");
  if (info.players[0].name !== "TRIGSTR_001" || !/STRING 2\r\n\{\r\nForce 1\r\n\}/.test(wtsBefore)) return fail(`cliff.w3m isn't as the test knows it (control): ${info.players[0].name}, ${lit(wtsBefore.slice(0, 60))}`);
  info.players[0].name = "Lit Player";
  info.forces[0].name = "Lit Force";
  // With the custom object data below the map isn't a melee map: the World Editor's save takes the flag off for it
  // (lib/terrain/meleesave.ts customDataState), so a melee flag left on would change w3i on the first save.
  info.flags &= ~4;
  writeFileSync(file("war3map.w3i.json"), JSON.stringify(info, null, 2));
  const str = (field, value, level) => ({ field, type: "string", ...(level === undefined ? {} : { level, data: 0 }), value });
  writeFileSync(file("war3map.w3u.json"), JSON.stringify({ format: "w3proj.objects/1", version: 2,
    original: [{ base: "hpea", end: "hpea", mods: [str("unam", "Lit Peasant")] }],
    custom: [{ base: "hfoo", id: "h000", end: "h000", mods: [str("unam", "Lit Unit"), str("utip", "Lit Tip"), str("utub", "Lit Ubertip"), str("upro", "Lit Proper1,Lit Proper2"), str("uhot", "F"), str("umdl", "units\\human\\Footman\\Footman"), str("ua1p", "ground,enemies")] }],
  }, null, 2));
  writeFileSync(file("war3map.w3a.json"), JSON.stringify({ format: "w3proj.objects/1", version: 2, original: [],
    custom: [{ base: "AHhb", id: "A000", end: "A000", mods: [str("anam", "Lit Ability", 0), str("atp1", "Lit AbTip1", 1), str("aub1", "Lit AbUber1", 1), str("ansf", "Lit Suffix", 0), str("atar", "air,ground", 1)] }],
  }, null, 2));
  // A German string table (as the game's melee maps carry them: CRLF, no BOM): the new strings go into it too, its own
  // stay byte for byte (lib/formats/movetexts, "the languages' tables").
  const DE = "map/_Locales/deDE.w3mod/war3map.wts";
  const deBefore = "STRING 1\r\n{\r\nSpieler 1\r\n}\r\n\r\nSTRING 2\r\n{\r\nStreitmacht 1\r\n}\r\n\r\n";
  mkdirSync(join(mapDir, "_Locales", "deDE.w3mod"), { recursive: true });
  writeFileSync(join(dir, DE), deBefore);
  const packed0 = await pack("before");
  await page.evaluate(`w3.workspace.open(${lit(dir)})`);
  await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`));
  try {
    // Opened in its editors and saved, without the command: the map packs as it did.
    for (const f of ["map/war3map.w3i.json", "map/war3map.w3u.json", "map/war3map.w3a.json", "map/war3map.wts"]) await page.evaluate(`w3.editors.open(${lit(f)})`).catch((e) => fail(`${f} didn't open: ${e.message}`));
    await settled(page);
    await page.evaluate(`w3.editors.saveAll()`);
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.commands.execute("w3.script.settle")`).catch(() => {});
    await settled(page);
    if ((await pack("saved")) !== packed0) fail("opening and saving the map without the command changed what it packs to");
    // The script made from the map's data, as the World Editor's save makes it (the World Editor's script, kept
    // otherwise, still names string 2: "// Force: TRIGSTR_002", which would keep the string).
    const logBefore = await page.evaluate(`(w3Workbench.output.channels.get("Map Script") ?? []).length`);
    await page.evaluate(`(() => { const ask = w3.window.notify; window.__mttWarn = ask; w3.window.notify = (s, m, a, o) => (/isn't the script Studio wrote last/.test(m) ? Promise.resolve("Replace the script") : ask(s, m, a, o)); })()`);
    await run("w3.script.generate", { quiet: true });
    await until("the script replaced", async () => /replaced on request: war3map\.j written/.test(await page.evaluate(`(w3Workbench.output.channels.get("Map Script") ?? []).slice(${logBefore}).join("\\n")`)), 60000)
      .catch(() => fail("the map script wasn't replaced on request"));
    await page.evaluate(`w3.commands.execute("w3.script.settle")`).catch(() => {});
    await settled(page);
    if (/TRIGSTR_002/.test(readFileSync(file("war3map.j"), "utf8"))) fail("the regenerated script still names string 2 (control)");
    const files0 = snapshot(mapDir);

    const moved = await run("w3.strings.moveToTable");
    await settled(page);
    if (moved.e || moved.r?.moved !== 12 || moved.r?.dropped !== 2 || JSON.stringify(moved.r?.locales) !== JSON.stringify([DE])) fail(`the command: ${moved.e ?? JSON.stringify(moved.r)}`);
    // The World Editor's war3map.wts for this map (its save, then Export Strings), byte for byte.
    const weWts = "﻿" + [
      "STRING 3\r\n{\r\nLit Player\r\n}\r\n", "STRING 4\r\n{\r\nLit Force\r\n}\r\n",
      "STRING 5\r\n// Units: hpea (Lit Peasant), Name (Name)\r\n{\r\nLit Peasant\r\n}\r\n",
      "STRING 6\r\n// Units: h000 (Lit Unit), Name (Name)\r\n{\r\nLit Unit\r\n}\r\n",
      "STRING 7\r\n// Units: h000 (Lit Unit), Tip (Tooltip - Basic)\r\n{\r\nLit Tip\r\n}\r\n",
      "STRING 8\r\n// Units: h000 (Lit Unit), Ubertip (Tooltip - Extended)\r\n{\r\nLit Ubertip\r\n}\r\n",
      "STRING 9\r\n// Units: h000 (Lit Unit), Propernames (Proper Names)\r\n{\r\nLit Proper1,Lit Proper2\r\n}\r\n",
      "STRING 10\r\n// Units: h000 (Lit Unit), Hotkey (Hotkey)\r\n{\r\nF\r\n}\r\n",
      "STRING 11\r\n// Abilities: A000 (Lit Ability), Name (Name)\r\n{\r\nLit Ability\r\n}\r\n",
      "STRING 12\r\n// Abilities: A000 (Lit Ability), Tip (Tooltip - Normal)\r\n{\r\nLit AbTip1\r\n}\r\n",
      "STRING 13\r\n// Abilities: A000 (Lit Ability), Ubertip (Tooltip - Normal - Extended)\r\n{\r\nLit AbUber1\r\n}\r\n",
      "STRING 14\r\n// Abilities: A000 (Lit Ability), EditorSuffix (Editor Suffix)\r\n{\r\nLit Suffix\r\n}\r\n",
    ].join("\r\n") + "\r\n";
    const wts = readFileSync(file("war3map.wts"), "utf8");
    if (wts !== weWts) fail(`war3map.wts isn't the World Editor's: ${lit(wts.slice(0, 300))}`);
    // The German table: its own strings as they were (1 and 2 kept, though war3map.wts dropped them), then the new ones.
    const deWts = deBefore + weWts.slice(1);
    const de = readFileSync(join(dir, DE), "utf8");
    if (de !== deWts) fail(`the German table isn't its own strings and the new ones: ${lit(de.slice(0, 300))}`);
    // The moved fields in the kind's Skin file (made by the move, as the World Editor's save has them), the rest in the
    // main file.
    const values = (name) => Object.fromEntries(readMapJson(dir, name).custom[0].mods.map((m) => [m.field, m.value]));
    const u = values("war3map.w3u.json"), a = values("war3map.w3a.json");
    const us = values("war3mapSkin.w3u.json"), as = values("war3mapSkin.w3a.json");
    if (JSON.stringify(u) !== JSON.stringify({ umdl: "units\\human\\Footman\\Footman", ua1p: "ground,enemies" })) fail(`war3map.w3u after the move: ${lit(u)}`);
    if (us.unam !== "TRIGSTR_006" || us.uhot !== "TRIGSTR_010" || "umdl" in us) fail(`war3mapSkin.w3u after the move: ${lit(us)}`);
    if (JSON.stringify(a) !== JSON.stringify({ atar: "air,ground" })) fail(`war3map.w3a after the move: ${lit(a)}`);
    if (as.anam !== "TRIGSTR_011" || as.ansf !== "TRIGSTR_014") fail(`war3mapSkin.w3a after the move: ${lit(as)}`);
    const infoAfter = JSON.parse(readFileSync(file("war3map.w3i.json"), "utf8"));
    if (infoAfter.players[0].name !== "TRIGSTR_003" || infoAfter.forces[0].name !== "TRIGSTR_004" || infoAfter.name !== info.name || infoAfter.author !== info.author) fail(`war3map.w3i after the move: ${lit([infoAfter.players[0].name, infoAfter.forces[0].name, infoAfter.name, infoAfter.author])}`);
    const files1 = snapshot(mapDir);
    if (files1.get("war3map.wts") === files0.get("war3map.wts")) fail("the move didn't change war3map.wts (control)");

    // Undo puts every file back (before the project is opened again: that starts a new edit log); the command again
    // writes the same.
    await page.evaluate(`w3.commands.execute("w3.mcp.undo")`);
    await page.evaluate(`w3.commands.execute("w3.script.settle")`).catch(() => {});
    await settled(page);
    const files2 = snapshot(mapDir);
    for (const [f, h] of files0) if (files2.get(f) !== h) fail(`the undo of the move left ${f} changed`);
    const redo = await run("w3.strings.moveToTable");
    await page.evaluate(`w3.commands.execute("w3.script.settle")`).catch(() => {});
    await settled(page);
    if (redo.e || redo.r?.moved !== 12) fail(`the command after its undo: ${redo.e ?? JSON.stringify(redo.r)}`);
    const filesRedo = snapshot(mapDir);
    for (const [f, h] of files1) if (filesRedo.get(f) !== h) fail(`the command after its undo wrote another ${f}`);

    // Reopened, the texts come from the table.
    await page.evaluate(`w3.workspace.close()`);
    await page.evaluate(`w3.workspace.open(${lit(dir)})`);
    await until("the project again", () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`));
    const summary = JSON.parse(await mcpTool(page)("map_info"));
    if (summary.players?.[0]?.name !== "Lit Player" || summary.forces?.[0]?.name !== "Lit Force") fail(`reopened, map_info gives ${lit([summary.players?.[0], summary.forces?.[0]])}`);
    const unitName = await page.evaluate(`w3.services.get("w3.objects").then((o) => o.name("h000"))`).catch((e) => `(${e.message})`);
    if (unitName !== "Lit Unit") fail(`reopened, the Object Editor names h000 ${lit(unitName)}`);
    // Packed, the map holds them.
    await pack("moved");
    const inMap = spawnSync(cli, ["cat", join(work, "move-texts-moved.w3x"), "war3map.wts"]);
    if (inMap.status !== 0 || !inMap.stdout.equals(Buffer.from(weWts, "utf8"))) fail("the packed map's war3map.wts isn't the one written");
    const deInMap = spawnSync(cli, ["cat", join(work, "move-texts-moved.w3x"), "_Locales\\deDE.w3mod\\war3map.wts"]);
    if (deInMap.status !== 0 || !deInMap.stdout.equals(Buffer.from(deWts, "utf8"))) fail("the packed map's German table isn't the one written");

    // A second run changes nothing.
    const again = await run("w3.strings.moveToTable");
    await settled(page);
    if (again.e || again.r?.moved !== 0 || again.r?.dropped !== 0) fail(`the second run: ${again.e ?? JSON.stringify(again.r)}`);
    const filesSecond = snapshot(mapDir);
    for (const f of new Set([...files1.keys(), ...filesSecond.keys()])) if (files1.get(f) !== filesSecond.get(f)) fail(`the second run changed ${f}`);

    // Triggers (lib/formats/movetexts, "Triggers"): a GUI trigger with literals in the trigger folders (map/triggers/).
    // Its StringExt texts move, after the strings there are; a string comparison's text and a file path stay; the
    // generated script refers to the new strings; only the trigger's own file changes. The smoke app unpacks with
    // made-up trigger data (tests/fixtures/TriggerData.txt), which leaves cliff.w3m's war3map.wtg and war3map.wct raw:
    // its folders come from the CLI with the game's.
    const cliDir = join(work, "move-texts-cli");
    rmSync(cliDir, { recursive: true, force: true });
    spawnSync(cli, ["unpack", map, cliDir, ...(game ? ["--game", game] : [])], { encoding: "utf8" });
    if (!existsSync(join(cliDir, "map", "triggers", "triggers.json"))) {
      if (game) fail("the CLI couldn't unpack cliff.w3m's triggers although W3PROJ_GAME is set (the trigger part didn't run)");
      else console.log("move texts to string table: the trigger part skipped, the CLI couldn't read cliff.w3m's triggers (needs W3PROJ_GAME)");
      return;
    }
    // The project's raw files give way to the CLI's folders.
    await page.evaluate(`(async () => { await w3.workspace.delete("map/war3map.wtg").catch(() => {}); await w3.workspace.delete("map/war3map.wct").catch(() => {}); })()`);
    cpSync(join(cliDir, "map", "triggers"), join(mapDir, "triggers"), { recursive: true });
    await page.evaluate(`w3.workspace.refresh()`);
    const call = (name, params = []) => ({ type: 2, value: name, call: { kind: 3, name, hasParams: true, params, trailer: 0 } });
    const str = (value) => ({ type: 3, value }), pre = (value) => ({ type: 0, value });
    const eca = (kind, name, params) => ({ kind, name, enabled: true, params, children: [] });
    const ecas = [
      eca(0, "MapInitializationEvent", []),
      eca(1, "OperatorCompareString", [call("GetPlayerName", [pre("Player00")]), pre("OperatorEqualENE"), str("lit cond")]),
      eca(2, "DisplayTextToForce", [call("GetPlayersAll"), str("Lit Message")]),
      eca(2, "CreateQuestBJ", [pre("QuestTypeReqDiscovered"), str("Lit Quest"), str("Lit Quest Text"), str("ReplaceableTextures\\CommandButtons\\BTNFootman.blp")]),
      eca(2, "DisplayTextToForce", [call("GetPlayersAll"), call("StringCase", [str("Lit Case"), pre("StringCaseUpper")])]),
    ];
    // Added at the end of the tree (in the map's root), with a text slot of its own, saved as the Trigger Editor saves.
    const added = await page.evaluate(`(async () => {
      const t = await w3.workspace.readTriggers();
      if (!t || t.file.items[0]?.type !== 1) return "cliff.w3m's trigger tree isn't as the test knows it (a Reforged tree)";
      t.file.items.push({ type: 8, name: "Lit Trigger", description: "", isComment: 0, id: 0x3fff000, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: t.file.items[0].id, ecas: ${lit(ecas)} });
      t.custom.texts.push(null);
      const w = await w3.workspace.writeTriggers({ file: t.file, custom: t.custom, stored: t.stored });
      return w.written.join(",");
    })()`);
    if (added !== "map/triggers/Lit_Trigger.gui.json,map/triggers/order.txt") return fail(`adding the trigger wrote ${lit(added)}, not its file and the root's order.txt`);
    const litFile = join(mapDir, "triggers", "Lit_Trigger.gui.json"), litBefore = readFileSync(litFile, "utf8");
    await page.evaluate(`w3.commands.execute("w3.script.settle")`).catch(() => {});
    await settled(page);
    if (!/DisplayTextToForce\( GetPlayersAll\(\), "Lit Message" \)/.test(readFileSync(file("war3map.j"), "utf8"))) fail("the script made from the trigger doesn't show its literal (control)");
    const files3 = snapshot(mapDir);
    const trig = await run("w3.strings.moveToTable");
    await page.evaluate(`w3.commands.execute("w3.script.settle")`).catch(() => {});
    await settled(page);
    if (trig.e || trig.r?.moved !== 4 || trig.r?.dropped !== 0 || trig.r?.triggers) fail(`the command on the trigger: ${trig.e ?? JSON.stringify(trig.r)}`);
    const trigBlocks = [[15, "Lit Message"], [16, "Lit Quest"], [17, "Lit Quest Text"], [18, "Lit Case"]].map(([n, t]) => `STRING ${n}\r\n{\r\n${t}\r\n}\r\n\r\n`).join("");
    if (readFileSync(file("war3map.wts"), "utf8") !== weWts + trigBlocks) fail(`war3map.wts after the trigger's move: ${lit(readFileSync(file("war3map.wts"), "utf8").slice(-200))}`);
    if (readFileSync(join(dir, DE), "utf8") !== deWts + trigBlocks) fail("the German table didn't get the trigger's strings");
    const lits = [];
    const walk = (p) => { if (p.type === 3) lits.push(p.value); p.call?.params.forEach(walk); };
    const litAfter = readFileSync(litFile, "utf8");
    JSON.parse(litAfter).ecas.forEach((e) => e.params.forEach(walk));
    if (JSON.stringify(lits) !== JSON.stringify(["lit cond", "TRIGSTR_015", "TRIGSTR_016", "TRIGSTR_017", "ReplaceableTextures\\CommandButtons\\BTNFootman.blp", "TRIGSTR_018"])) fail(`the trigger's literals after the move: ${lit(lits)}`);
    // Nothing else of the trigger folders changed: only the trigger's file, and with the four values put back it is the
    // file written.
    const triggersChanged = [...snapshot(mapDir)].filter(([f, h]) => f.startsWith("triggers/") && files3.get(f) !== h).map(([f]) => f);
    if (JSON.stringify(triggersChanged) !== JSON.stringify(["triggers/Lit_Trigger.gui.json"])) fail(`the move wrote these trigger files: ${lit(triggersChanged)}`);
    const back = litAfter.replace('"TRIGSTR_015"', '"Lit Message"').replace('"TRIGSTR_016"', '"Lit Quest"').replace('"TRIGSTR_017"', '"Lit Quest Text"').replace('"TRIGSTR_018"', '"Lit Case"');
    if (back !== litBefore) fail("the move changed more of the trigger's file than the four texts");
    const script = readFileSync(file("war3map.j"), "utf8");
    for (const line of ['DisplayTextToForce( GetPlayersAll(), "TRIGSTR_015" )', 'CreateQuestBJ( bj_QUESTTYPE_REQ_DISCOVERED, "TRIGSTR_016", "TRIGSTR_017", "ReplaceableTextures\\\\CommandButtons\\\\BTNFootman.blp" )',
      'StringCase("TRIGSTR_018", true)', 'GetPlayerName(Player(0)) == "lit cond"']) {
      if (!script.includes(line)) fail(`the script after the trigger's move lacks ${line}`);
    }
    // One undo puts the trigger and the tables back.
    await page.evaluate(`w3.commands.execute("w3.mcp.undo")`);
    await page.evaluate(`w3.commands.execute("w3.script.settle")`).catch(() => {});
    await settled(page);
    const files4 = snapshot(mapDir);
    for (const [f, h] of files3) if (files4.get(f) !== h) fail(`the undo of the trigger's move left ${f} changed`);
  } finally {
    await page.evaluate(`if (window.__mttWarn) { w3.window.notify = window.__mttWarn; delete window.__mttWarn; }`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } finally {
    await restoreWindow(page);
  }
}

/** Object data values past what the file stores are refused, never wrapped or overflowed: an int past 32 bits
 *  (99999999999) and a real past a 32-bit float (1e39, which would be stored as infinity), from set_object_fields and
 *  typed into the Object Editor, with a warning; the unit's object file stays byte for byte what it was. */
/** One file per object (map/objects/, docs/object-folders-spec.md): changing one unit in the Object Editor and saving
 *  changes that unit's file only, for a field of the main object file and for one of the Skin file (the name), and a
 *  first change of a standard unit adds its file only. */
/** A new project has its generated and local files in build/ and no .w3proj/. One as an older Studio left it (them in
 *  .w3proj/, with their .gitignore lines) is moved over when the app opens it. */
async function oldLocalFiles(page, found) {
  const fail = (what) => found.push(`old local files: ${what}`);
  const k = await heightKit(page, "OldLocal");
  try {
    await k.save();
    await settled(page);
    const at = (...p) => join(k.root, ...p);
    const NAMES = ["derived", "derived-from.json", "generated-script"];
    for (const n of NAMES) if (!existsSync(at("build", n))) fail(`a new map has no build/${n}`);
    if (existsSync(at(".w3proj"))) fail(`a new map has .w3proj/: ${lit(readdirSync(at(".w3proj")))}`);
    if (!/^build\/\r?$/m.test(readDiskFile(at(".gitignore"), "utf8")) || readDiskFile(at(".gitignore"), "utf8").includes(".w3proj")) fail(".gitignore of a new map");
    const wpm = hash(at("build", "derived", "war3map.wpm"));
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.close(); })()`);
    mkdirSync(at(".w3proj"), { recursive: true });
    for (const n of NAMES) renameSync(at("build", n), at(".w3proj", n));
    writeFileSync(at(".gitignore"), "build/\n.*.tmp\n/.w3proj/derived/\n/.w3proj/derived-from.json\n");
    await page.evaluate(`w3.workspace.open(${lit(k.root)})`);
    await settled(page);
    for (const n of NAMES) if (!existsSync(at("build", n))) fail(`opening didn't move ${n} into build/`);
    if (existsSync(at(".w3proj"))) fail(`opening left .w3proj/: ${lit(readdirSync(at(".w3proj")))}`);
    const ignore = readDiskFile(at(".gitignore"), "utf8");
    if (ignore !== "build/\n.*.tmp\n") fail(`.gitignore after the move is ${lit(ignore)}`);
    if (hash(at("build", "derived", "war3map.wpm")) !== wpm) fail("the moved pathing isn't the one there was");
    const listed = await page.evaluate(`w3.workspace.files().map((f) => f.path)`);
    for (const n of ["map/war3map.wpm", "map/war3map.j"]) if (!listed.includes(n)) fail(`the opened project doesn't list ${n}`);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Start gold through the placing path (round 15): a unit picked into the palette (Select In Tool Palette) and placed by a
 *  click gets the start gold, 12500 by default and, once the map's gold mine ability (Agld) sets Gld1, that amount. */
async function startGoldPalette(page, found) {
  const fail = (what) => found.push(`start gold by the palette: ${what}`);
  try {
    const k = await heightKit(page, "StartGold");
    const { hands } = k;
    await k.tool("place_objects", { objects: [{ id: "hfoo", x: 0, y: 0, player: 1 }], ignoreRoom: true });
    await k.save();
    const footmen = () => k.units().filter((u) => u.id === "hfoo");
    const placeAt = async (x, y) => {
      await k.tab("Select");
      await k.look(0, 0, { id: "hfoo", x: 0, y: 0 });
      await k.run("w3.terrain.selectInPalette");
      if (!(await soon(() => page.evaluate(`/Placing/.test(document.querySelector(".terrain-place-hint")?.textContent ?? "")`), 5000))) return fail(`the Objects tab says "${await page.evaluate(`document.querySelector(".terrain-place-hint")?.textContent`)}" after Select In Tool Palette`), null;
      await k.look(x, y);
      const n = footmen().length;
      await hands.click(".model-stage canvas");
      await k.save();
      if (footmen().length !== n + 1) { fail(`the click placed ${footmen().length - n} footmen`); return null; }
      return footmen().find((u) => u.position[0] !== 0 || u.position[1] !== 0 ? Math.abs(u.position[0] - x) < 200 && Math.abs(u.position[1] - y) < 200 : false) ?? null;
    };
    const first = await placeAt(512, 512);
    if (first && first.gold !== 12500) fail(`a footman placed from the palette has gold ${first.gold}, the default is 12500 (control)`);
    // The map's gold mine ability sets the amount a new unit gets (read again when the ability file is saved).
    await page.evaluate(`w3.workspace.writeText("map/war3map.w3a.json", ${lit(JSON.stringify({ format: "w3proj.objects/1", version: 3, original: [{ base: "Agld", mods: [{ field: "Gld1", type: "int", level: 1, value: 54321 }] }], custom: [] }))}).then(() => w3.workspace.refresh())`);
    await settled(page);
    const second = await placeAt(-512, 512);
    if (second && second.gold !== 54321) fail(`a footman placed from the palette after Agld's Gld1 was set to 54321 has gold ${second.gold}`);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Map Size by the UI: +32 tiles typed into the first side's box and Apply; the terrain, the pathing map and the shadow
 *  map grow together, the pathing map's header holding the new size (4 cells a tile). */
async function mapSizeUi(page, found) {
  const fail = (what) => found.push(`map size by the UI: ${what}`);
  try {
    const k = await heightKit(page, "MapSizeUi");
    const { hands } = k;
    const size = () => {
      const w3e = readMapFile(join(k.root, "map", "war3map.w3e.txt"), "utf8");
      const [, w, h] = /corners ([0-9]+) ([0-9]+)/.exec(w3e) ?? [];
      const wpm = readMapFile(join(k.root, "map", "war3map.wpm"));
      return { tiles: [Number(w) - 1, Number(h) - 1], wpm: [wpm.readUInt32LE(8), wpm.readUInt32LE(12)] };
    };
    const before = size();
    if (before.tiles[0] !== 64 || before.wpm[0] !== 256 || before.wpm[1] !== 256) return fail(`a new 64 x 64 map is ${lit(before)} (control)`);
    // Cut in two (west and east, as the Subterrains view does): the resize below is one of a split project, whose edge
    // subterrains have to grow with the canvas (the old failure was a race, 3 of 4 first runs left the layout behind).
    const layoutFile = () => JSON.parse(readFileSync(join(k.root, "map", "terrain", "terrain.json"), "utf8"));
    for (const [id, arg] of [["w3.terrainLayout.newSubterrain", { name: "east", rect: "32,0,33,65", quiet: true }], ["w3.terrainLayout.renameSubterrain", { name: "main", to: "west", quiet: true }]]) {
      const said = await k.run(id, arg);
      if (said) return fail(`${id} failed: ${said}`);
      await settled(page);
    }
    const cut = layoutFile();
    if (lit(cut.subterrains.map((s) => [s.name, s.x, s.w])) !== lit([["west", 0, 32], ["east", 32, 33]])) return fail(`the cut project's subterrains are ${lit(cut.subterrains)} (control)`);
    await until("the terrain editor after the cut", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt" && !!document.querySelector(".model-stage canvas") && !!document.querySelector(".terrain-tab")`), 30000);
    await settled(page);
    // The question before a resize is answered "Apply" (put back by the finally).
    await page.evaluate(`(() => { window.__sizeAsk = w3.window.showWarning; w3.window.showWarning = async () => "Apply"; })()`);
    // The terrain editor's tab, in front now, is marked (its pane, its tab, its drawn stage): made again in place, the tab
    // and pane keep the mark and the stage inside is a new one; closed and opened again, the mark would be gone.
    const TERRAIN_TAB = `document.querySelector(".tab[data-smoke-kept]")`;
    const tabs = () => page.evaluate(`[...document.querySelectorAll(".tab")].map((t) => t.title)`);
    const marked = await page.evaluate(`(() => {
      const stage = document.querySelector(".editor-pane:not([hidden]) .model-stage"), pane = stage?.closest(".editor-pane"), tab = document.querySelector(".tab.active");
      if (w3.editors.activePath() !== "map/war3map.w3e.txt" || !stage || !pane || !tab) return false;
      stage.dataset.smokeOld = "1"; pane.dataset.smokeKept = "1"; tab.dataset.smokeKept = "1";
      return true;
    })()`);
    if (!marked) return fail(`the terrain editor's tab wasn't found to mark (control; in front: ${await page.evaluate(`w3.editors.activePath()`)})`);
    await page.evaluate(`w3.commands.execute("w3.terrainMapSize.edit")`);
    await until("the Map Size tab", () => page.evaluate(`document.querySelectorAll(".mapsize-num").length > 1`), 10000);
    await page.evaluate(`(() => { const i = document.querySelectorAll(".mapsize-num")[0]; i.value = "32"; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await settled(page);
    const tabsBefore = await tabs();
    const nowText = () => page.evaluate(`document.querySelector(".mapsize-info")?.textContent ?? ""`);
    if (!/^Now 64 × 64 tiles/.test(await nowText())) fail(`the Map Size tab says "${await nowText()}" before (control)`);
    await until("Apply on in the Map Size tab", () => page.evaluate(`document.querySelector(".mapsize-buttons button.primary")?.disabled === false`), 60000);
    await hands.click(".mapsize-buttons button.primary");
    const grew = await soon(async () => { await settled(page); const s = size(); return s.tiles[0] * s.tiles[1] > 64 * 64; }, 30000);
    if (!grew) return fail(`Apply left the map at ${lit(size())}`);
    await settled(page);
    // The editor made again in its tab: a new stage with its canvas inside the marked pane, the Map Size tab still in front.
    const inPlace = () => page.evaluate(`(() => {
      const pane = document.querySelector(".editor-pane[data-smoke-kept]"), stage = pane?.querySelector(".model-stage");
      return { pane: !!pane, newStage: !!stage && !stage.dataset.smokeOld && !!stage.querySelector("canvas"), oldStage: !!document.querySelector(".model-stage[data-smoke-old]"), tab: !!${TERRAIN_TAB}?.dataset.smokeKept, active: w3.editors.activePath() };
    })()`);
    await until("the terrain editor made again", async () => (await inPlace()).newStage, 30000).catch(() => {});
    const kept = await inPlace();
    if (!kept.pane || !kept.tab) fail(`the resize closed the terrain editor's tab and opened a new one (the marked pane ${kept.pane ? "is" : "isn't"} there, the marked tab ${kept.tab ? "is" : "isn't"})`);
    else if (!kept.newStage || kept.oldStage) fail(`the terrain editor wasn't made again in its tab: ${lit(kept)}`);
    if (kept.active !== "w3:terrain-mapsize") fail(`after Apply the tab in front is ${kept.active}, not the Map Size tab it was applied in`);
    if (lit(await tabs()) !== lit(tabsBefore)) fail(`the tabs were ${lit(tabsBefore)} and are ${lit(await tabs())} after the resize`);
    await until("the Map Size tab on the new size", async () => /^Now 96 × 64 tiles/.test(await nowText()), 10000).catch(async () => fail(`the Map Size tab says "${await nowText()}" after the resize, not the new size (its panel isn't the new editor's)`));
    const after = size();
    const area = after.tiles[0] * after.tiles[1];
    if (area !== 96 * 64) fail(`+32 tiles on one side made ${after.tiles.join(" x ")} tiles, wanted 96 x 64 on one of the axes`);
    if (after.wpm[0] !== after.tiles[0] * 4 || after.wpm[1] !== after.tiles[1] * 4) fail(`the pathing map is ${after.wpm.join(" x ")} cells for ${after.tiles.join(" x ")} tiles`);
    const shd = readMapFile(join(k.root, "map", "war3map.shd")).length;
    if (shd !== after.tiles[0] * 4 * after.tiles[1] * 4) fail(`the shadow map has ${shd} cells for ${after.tiles.join(" x ")} tiles`);
    // The subterrains cover the grown canvas: the west one starts at the new left edge and takes the 32 tiles, the east one
    // follows it and ends at the canvas's right edge (what the Subterrains overlay draws).
    const grown = layoutFile();
    const rects = grown.subterrains.map((s) => [s.name, s.x, s.y, s.w, s.h]);
    const [cw, ch] = grown.corners;
    if (lit(grown.corners) !== lit([cut.corners[0] + 32, cut.corners[1]])) fail(`the grown canvas is ${lit(grown.corners)}, was ${lit(cut.corners)}`);
    else if (lit(rects) !== lit([["west", 0, 0, 64, ch], ["east", 64, 0, 33, ch]])) fail(`the subterrains after +32 on the left: ${lit(rects)}, not west 0..64 and east 64..${cw} over the full height`);
  } finally {
    await page.evaluate(`(() => { if (window.__sizeAsk) w3.window.showWarning = window.__sizeAsk; window.__sizeAsk = null; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Pack Map without the game's doodad tables (game.installDir a folder that isn't there): Snap and Fix Doodads on Load
 *  can't tell which types float, so a raised doodad off its grid keeps its place, height and scale in the packed
 *  war3map.doo (its flags follow the playable area as with the tables), and the Project output says the tables can't be
 *  read (openrules.ts; it said the pathing data can't be read: the start location's type counted as tables read). The
 *  control: the same doodad packed with the game's tables comes down to the ground. */
async function packNoGameTables(page, found) {
  const fail = (what) => found.push(`pack without the game's tables: ${what}`);
  const installWas = await page.evaluate(`w3.settings.inspect("game.installDir").user ?? null`);
  try {
    const k = await heightKit(page, "PackNoTables");
    const { root } = k;
    await k.tool("place_objects", { objects: [{ id: "LTlt", x: 0, y: 0 }], ignoreRoom: true });
    await k.save();
    // The script tracked as it is: without the game it can't be made again, and the pack takes the one there.
    await page.evaluate(`w3.commands.execute("w3.script.settle")`);
    await setScriptMode(page, root, "kept");
    await page.evaluate(`w3.editors.closeAll()`);
    await settled(page);
    const DOO = join(root, "map", "war3map.doo.json");
    const doc = JSON.parse(readMapFile(DOO, "utf8"));
    const tree = doc.doodads.find((d) => d.id === "LTlt");
    if (!tree) return fail(`the placed tree isn't in war3map.doo (control): ${lit(doc.doodads.map((d) => d.id))}`);
    const RAISED = { position: [37, -21, 300], scale: [0.8, 0.8, 1.2], flags: (tree.flags ?? 0) & ~4 };
    Object.assign(tree, RAISED);
    const raisedText = JSON.stringify(doc, null, 2);
    const built = resolve(root, await page.evaluate(`w3.workspace.project().default_output`));
    const projectLog = () => page.evaluate(`(w3Workbench.output.channels.get("Project") ?? []).join("\\n")`);
    const f32 = (v) => v.map(Math.fround);
    /** Packs through the app (Pack Map, its questions answered Pack anyway) and reads the packed tree back. */
    const packTree = async (label) => {
      await writeMapFile(page, DOO, raisedText);
      await page.evaluate(`w3.workspace.refresh()`);
      await settled(page);
      rmSync(built, { force: true });
      const logFrom = (await projectLog()).length;
      await page.evaluate(`(() => { window.__pnAsk ??= w3.window.showWarning; w3.window.showWarning = async (m, ...a) => (a.includes("Pack anyway") ? "Pack anyway" : window.__pnAsk(m, ...a)); })()`);
      await page.evaluate(`void w3.commands.execute("w3.project.pack")`);
      if (!(await soon(() => existsSync(built), 90000))) { fail(`${label}: Pack Map wrote no map (Project: ${(await projectLog()).slice(logFrom).slice(-400)})`); return null; }
      await settled(page);
      const back = join(work, "heights", `PackNoTables-${label.replace(/\W+/g, "-")}`);
      rmSync(back, { recursive: true, force: true });
      const unpack = spawnSync(cli, ["unpack", built, back], { encoding: "utf8", env: { ...process.env, W3PROJ_GAME: "none" } });
      if (unpack.status !== 0) { fail(`${label}: the packed map doesn't unpack: ${(unpack.stdout + unpack.stderr).slice(-300)}`); return null; }
      const packed = JSON.parse(readMapFile(join(back, "map", "war3map.doo.json"), "utf8")).doodads.find((d) => d.id === "LTlt");
      return { tree: packed, log: (await projectLog()).slice(logFrom) };
    };
    // The control: with the game's tables the tree comes down to the ground (Fix Doodads on Load).
    const withGame = await packTree("with the game");
    if (!withGame) return;
    if (!withGame.tree || Math.abs(withGame.tree.position[2] - 300) < 0.5) return fail(`with the game's tables the raised tree packed at ${lit(withGame.tree?.position)}: the rules didn't touch it (control)`);
    // No game: the tables can't be read.
    const nowhere = join(work, "no-game", "pack-no-tables");
    await page.evaluate(`w3.settings.set("game.installDir", ${lit(nowhere)}, "user")`);
    await settled(page);
    const read = await page.evaluate(`w3.game.readText("Units\\\\DestructableData.slk").then(() => "read", () => null)`);
    if (read !== null) return fail("the game's tables are still read with game.installDir set to a folder that isn't there (control)");
    const noGame = await packTree("without the game");
    if (!noGame) return;
    const t = noGame.tree;
    if (!t) return fail("the tree is gone from the packed war3map.doo");
    if (JSON.stringify(f32(t.position)) !== JSON.stringify(f32(RAISED.position))) fail(`without the game's tables the raised tree packed at ${lit(t.position)}, not ${lit(RAISED.position)}`);
    if (JSON.stringify(f32(t.scale)) !== JSON.stringify(f32(RAISED.scale))) fail(`without the game's tables the tree's scale packed as ${lit(t.scale)}, not ${lit(RAISED.scale)}`);
    // The flags follow the playable area (Fix Doodads on Load), which needs no table: as packed with the game.
    if ((t.flags ?? 0) !== (withGame.tree.flags ?? 0)) fail(`without the game's tables the tree's flags packed as ${t.flags}, with them ${withGame.tree.flags}`);
    if (!/Snap and Fix Doodads on Load: the game's doodad and destructable tables can't be read/.test(noGame.log)) fail(`the Project output doesn't say the tables can't be read: ${lit(noGame.log.slice(-400))}`);
  } finally {
    await page.evaluate(`w3.settings.set("game.installDir", ${installWas === null ? "undefined" : lit(installWas)}, "user")`).catch(() => {});
    await page.evaluate(`(() => { if (window.__pnAsk) w3.window.showWarning = window.__pnAsk; window.__pnAsk = null; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await settled(page).catch(() => {});
    await restoreWindow(page);
  }
}

/** The Translation Table (builtin/translation-table): Add Language makes a German table (a byte copy of war3map.wts, on
 *  the import list) and an empty French one; the table shows both with the game's names, the missing filter lists every
 *  string for French and none for German; a German translation edited in place is a dirty tab, its save changes only that
 *  string's bytes, and undo plus save gives the copy back byte for byte; the main text of a unit's name edited in the
 *  table reaches an open Object Editor after the save; the usage column names the unit. Ends saved, editors closed. */
async function translationTable(page, found) {
  const fail = (what) => found.push(`translation table: ${what}`);
  try {
    const k = await heightKit(page, "Translations");
    const mapDir = join(k.root, "map");
    const wtsFile = join(mapDir, "war3map.wts"), deFile = join(mapDir, "_Locales", "deDE.w3mod", "war3map.wts"), frFile = join(mapDir, "_Locales", "frFR.w3mod", "war3map.wts");
    const DOC = "w3:translations";
    const base = existsSync(wtsFile) ? readFileSync(wtsFile, "utf8") : "";
    const eol = base.includes("\r\n") || !base.includes("\n") ? "\r\n" : "\n";
    const GOLD = "|cffffcc00Gold|r: <A000,DataA1>";
    const main = `${base.replace(/(\r?\n)*$/, "")}${base.trim() ? `${eol}${eol}` : ""}STRING 900${eol}{${eol}TT Footman${eol}}${eol}${eol}STRING 901${eol}{${eol}${GOLD}${eol}}${eol}`;
    await page.evaluate(`w3.workspace.writeText("map/war3map.wts", ${lit(main)})`);
    const unit = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo" })).id;
    await k.tool("set_object_fields", { kind: "units", id: unit, changes: [{ field: "unam", value: "TRIGSTR_900" }] });
    await k.save();
    const mainCount = [...readFileSync(wtsFile, "utf8").matchAll(/STRING \d+/g)].length;

    // Add Language: a copy and an empty table, each on the import list; a second German one is refused.
    const added = await k.run("w3.translations.addLanguage", "deDE", "copy");
    if (added) return fail(`Add Language deDE: ${added}`);
    if (!existsSync(deFile) || !readDiskFile(deFile).equals(readDiskFile(wtsFile))) return fail("the German table isn't a byte copy of war3map.wts");
    if ((await k.run("w3.translations.addLanguage", "frFR", "empty")) || !existsSync(frFile) || readDiskFile(frFile).length !== 0) return fail("Add Language frFR (empty) didn't make an empty table");
    const again = await k.run("w3.translations.addLanguage", "deDE", "copy");
    if (!/already/.test(again ?? "")) fail(`a second German table: ${lit(again)}`);
    await settled(page);
    const listed = (k.read("war3map.imp.json").files ?? []).map((f) => f.path);
    for (const l of ["deDE", "frFR"]) if (!listed.includes(`_Locales\\${l}.w3mod\\war3map.wts`)) fail(`the ${l} table isn't on the import list: ${lit(listed)}`);
    const deCopy = readFileSync(deFile, "utf8");

    await page.evaluate(`void w3.commands.execute("w3.translations.open")`);
    const row = (n) => `.tt-row[data-num="${n}"]`, cell = (l, n) => `td.tt-cell[data-table="${l}"][data-num="${n}"]`;
    await until("the table's row of string 900", () => page.evaluate(`!!document.querySelector(${lit(row(900))})`), 30000);
    const heads = await page.evaluate(`[...document.querySelectorAll(".tt-table thead th")].map((t) => t.textContent)`);
    if (!heads.some((t) => t.includes("deDE · Deutsch")) || !heads.some((t) => t.includes("frFR · Français") && t.includes(`${mainCount} missing`))) fail(`the columns: ${lit(heads)}`);
    // The usage column names the unit; 901 is unused.
    if (!(await soon(() => page.evaluate(`(document.querySelector(${lit(`${row(900)} .tt-usage-open`)})?.textContent ?? "").includes(${lit(unit)})`), 30000))) {
      fail(`the usage of string 900: ${lit(await page.evaluate(`document.querySelector(${lit(`${row(900)} .tt-usage`)})?.textContent`))}`);
    }
    if (!(await page.evaluate(`!!document.querySelector(${lit(`${row(901)} .tt-unused`)})`))) fail("string 901, used by nothing, isn't marked unused");

    // The missing filter: every string for French, none for German.
    const filter = (value) => page.evaluate(`(() => { const s = document.querySelector("select.tt-filter"); s.value = ${lit(value)}; s.dispatchEvent(new Event("change", { bubbles: true })); return document.querySelectorAll(".tt-row").length; })()`);
    if ((await filter("missing:frFR")) !== mainCount) fail(`missing in frFR lists ${await page.evaluate(`document.querySelectorAll(".tt-row").length`)} rows, not ${mainCount}`);
    if ((await filter("missing:deDE")) !== 0) fail("missing in deDE lists rows of a full copy");
    await filter("all");

    // A German translation edited in place: dirty, codes marked, saved as that string's bytes alone.
    const GOLD_DE = "Gold: |cffffcc00Gold|r <A000,DataA2>";
    await k.hands.click(cell("deDE", 901));
    await until("the cell editor", () => page.evaluate(`!!document.querySelector("textarea.tt-input")`), 5000);
    await retype(k.hands, "textarea.tt-input", GOLD_DE);
    await until("the edit taken", () => page.evaluate(`!document.querySelector("textarea.tt-input") && w3.editors.isDirty(${lit(DOC)})`), 5000)
      .catch(() => fail("the edited translation left the table saved or the editor open"));
    if (!(await page.evaluate(`!!document.querySelector(${lit(`${cell("deDE", 901)} .tt-codes`)})`))) fail("a translation naming another level isn't marked 'codes differ'");
    await k.save();
    const deWant = deCopy.replace(GOLD, GOLD_DE);
    if (readFileSync(deFile, "utf8") !== deWant) fail(`the German table after the edit isn't the copy with string 901 changed: ${lit(readFileSync(deFile, "utf8").slice(-200))}`);
    if (await page.evaluate(`w3.editors.isDirty(${lit(DOC)})`)) fail("the table is unsaved after its save");
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await settled(page);
    if (!(await page.evaluate(`w3.editors.isDirty(${lit(DOC)})`))) fail("undo of a saved edit left the table saved");
    if (!(await page.evaluate(`(document.querySelector(${lit(`${cell("deDE", 901)} .tt-text`)})?.textContent ?? "") === ${lit(GOLD)}`))) fail("undo didn't put the German text back in the cell");
    await k.save();
    // war3map.wts hasn't changed yet: the German table is its copy again, byte for byte.
    if (!readDiskFile(deFile).equals(readDiskFile(wtsFile))) fail("undo and save didn't give the copy back byte for byte");

    // The unit's name in war3map.wts, edited here: an open Object Editor follows the save.
    const nameInput = ".obj-table .obj-value-cell input:not(.color-tools-picker)";
    const showName = async () => {
      await page.evaluate(`void w3.commands.execute("w3.objectEditor.open", "w3u", ${lit(unit)})`);
      await until("the unit's fields", () => page.evaluate(`document.querySelectorAll(".obj-table .obj-value-cell").length > 0`), 30000);
      if ((await page.evaluate(`document.querySelectorAll(${lit(nameInput)}).length`)) !== 1) await retype(k.hands, "input.obj-field-search", "unam");
      await until("the name field", () => page.evaluate(`document.querySelectorAll(${lit(nameInput)}).length === 1`), 5000);
      return page.evaluate(`document.querySelector(${lit(nameInput)}).value`);
    };
    if ((await showName()) !== "TT Footman") fail(`the Object Editor shows the name as ${lit(await page.evaluate(`document.querySelector(${lit(nameInput)})?.value`))} (control)`);
    await page.evaluate(`void w3.editors.open(${lit(DOC)})`);
    await until("the table in front", () => page.evaluate(`w3.editors.activePath() === ${lit(DOC)} && !!document.querySelector(${lit(cell("main", 900))})`), 10000);
    await k.hands.click(cell("main", 900));
    await until("the cell editor", () => page.evaluate(`!!document.querySelector("textarea.tt-input")`), 5000);
    await retype(k.hands, "textarea.tt-input", "TT Renamed");
    await until("the main text's edit taken", () => page.evaluate(`!document.querySelector("textarea.tt-input") && w3.editors.isDirty(${lit(DOC)})`), 5000)
      .catch(() => fail("the edited main text left the table saved or the editor open"));
    await k.save();
    if (readFileSync(wtsFile, "utf8") !== main.replace("TT Footman", "TT Renamed")) fail("war3map.wts after the main text's edit isn't the file with string 900 changed");
    let shown = "";
    if (!(await soon(async () => (shown = await showName()) === "TT Renamed", 20000))) fail(`after the table's save the Object Editor shows the name as ${lit(shown)}`);
    if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3u.json")`)) fail("the Object Editor is unsaved after it followed the table's save");
    await k.save();
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

export { cliCheck, codePageChoice, codePageOtherEditors, codePageStrings, codePageTextEditor, dataSafety,
  derivedAfterDeletes, derivedSaveQueue, derivedSaveTaken, editDuringSave, fileCommandsOffMain, inOrderOffMain,
  mapInfoColorTools, mapInfoUndoKept, mapNumberTyping, mapPropertiesPriorities, mapSizeUi, moduleFunctions, moveTextsToTable, newMaps,
  oldLocalFiles, packAttributes, packLocaleTables, packNoGameTables, playerSyncRefused, realMapSave, rebuildCli,
  startGoldPalette, stringsBeforeListing, stringsUnreadable, tabsBeforeListing, translationTable, typedFieldSave };
