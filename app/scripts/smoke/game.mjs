// The app smoke test's checks of the game and the World Editor: test maps, game reads, fast transfer, the AI client.
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { bridgeDir, build, chmodSync, CLIENT_HOME, cpSync, exe, exeName, existsSync, FIXTURE, game, gamePath, Hands,
  isAbsolute, join, LINUX, lit, mainCheckout, mcpTool, mkdirSync, networkInterfaces, readdirSync, readFileSync,
  readMapFile, REAL_WE, relative, renameSync, repo, resolve, restoreWindow, rmSync, settled, sleep, snapshot, Socket,
  spawnSync, statSync, until, WE_REAL, work, writeFileSync } from "../app-smoke.mjs";

/** Test Map when the game can't start: the user is told why, whichever way it was asked for, and
 *  nothing is left uncaught in the page (the run's `problems` list would show it). */
async function testMapWithoutGame(page, found) {
  try {
  // Test Map needs a map it could start: a new one (it has a start location).
  const folder = join(work, "test-map-only");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await mcpTool(page)("new_map", { name: "TestMapOnly", width: 64, height: 64, folder });
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
  const hands = new Hands(page);
  const gamePath = await page.evaluate(`w3.settings.inspect("game.path").user ?? null`);
  const noExe = join(work, "no-game", "test-map", "Warcraft III.exe");
  await page.evaluate(`w3.settings.set("game.path", ${lit(noExe)})`);
  const ways = {
    "the command": () => page.evaluate(`w3Workbench.run("w3.project.testMap")`),
    "the status bar": () => hands.click('.statusbar-item[data-id="w3.project.test"]'),
    "Ctrl+F5": () => hands.key("F5", "F5", 116, 2),
  };
  for (const [way, go] of Object.entries(ways)) {
    await page.evaluate(`document.querySelectorAll(".toast").forEach((t) => t.remove())`);
    await go();
    const toast = await until(`the error toast (${way})`, () => page.evaluate(`document.querySelector(".toast.error")?.textContent ?? null`), 60000);
    if (!/not found/.test(toast)) found.push(`test map (${way}): the toast says "${toast.slice(0, 200)}"`);
    // This way's pack and its writes over before the next way starts.
    await settled(page);
  }
  // The Test Map options: a wrong one stops before packing, naming the setting; the backend takes only the game's
  // Test Map flags, and with good ones gets as far as starting the program (which isn't there).
  await page.evaluate(`w3.settings.set("testMap.assetMode", "4k")`);
  const wrong = await page.evaluate(`w3.commands.execute("w3.project.testMap").then(() => null, (e) => String(e))`);
  if (!/testMap\.assetMode/.test(wrong ?? "")) found.push(`test map: a wrong asset mode gave ${lit(wrong)}`);
  await page.evaluate(`w3.settings.set("testMap.assetMode", undefined)`);
  const invoke = (args) => page.evaluate(`w3.backend.invoke("game_test_map", { exe: ${lit(noExe)}, map: ${lit(join(work, "no-game", "test-map", "map.w3x"))}, args: ${lit(args)} }).then(() => null, (e) => String(e))`);
  const flag = await invoke(["-loadfile", "C:/other.w3x"]);
  if (!/isn't a Test Map option/.test(flag ?? "")) found.push(`test map: the backend let ${lit(flag)} through for -loadfile`);
  const good = await invoke(["-windowmode", "windowed", "-hd", "0", "-mapdiff", "2", "-testmapprofile", "WorldEdit", "-fixedseed", "1"]);
  if (/isn't a Test Map option/.test(good ?? "")) found.push(`test map: the backend refused the World Editor's own flags: ${good}`);
  } finally {
    await page.evaluate(`w3.settings.set("game.path", ${gamePath === null ? "undefined" : lit(gamePath)}, "user")`).catch(() => {});
    await restoreWindow(page);
  }
}

/** AI client setup: "Add it" for a client writes its settings file with the bridge next to the app. The app runs with
 *  W3PROJ_TEST_CLIENT_HOME (a stand-in home under the run's folder), so no real client file is touched. */
async function aiClientSetup(page, found) {
  const fail = (what) => found.push(`ai client setup: ${what}`);
  const bridge = join(bridgeDir(), `w3proj${exeName}`);
  const rel = relative(repo, resolve(bridge));
  if (rel.startsWith("..") || isAbsolute(rel)) { console.log("ai client setup: skipped, the app is outside the repository, so no CLI is copied next to it"); return; }
  const home = CLIENT_HOME;
  rmSync(home, { recursive: true, force: true });
  try {
    const clients = await page.evaluate(`w3.backend.invoke("mcp_clients")`);
    const cursor = clients.find((c) => c.id === "cursor");
    if (!cursor || resolve(cursor.path) !== resolve(join(home, "home", ".cursor", "mcp.json"))) return fail(`the clients aren't the stand-in's: ${lit(clients)}`);
    if (cursor.found) fail("the stand-in client is found before it was made");
    const refused = await page.evaluate(`w3.backend.invoke("mcp_client_setup", { id: "cursor" }).then(() => "done", (e) => String(e))`);
    if (!/wasn't found/.test(refused)) fail(`a missing client got: ${refused}`);
    if (existsSync(cursor.path)) fail("a client that isn't there got a file");
    mkdirSync(join(home, "home", ".cursor"), { recursive: true });
    writeFileSync(cursor.path, JSON.stringify({ mcpServers: { other: { command: "x" } } }));
    const done = await page.evaluate(`w3.backend.invoke("mcp_client_setup", { id: "cursor" }).then((r) => r, (e) => ({ error: String(e) }))`);
    if (done.error) return fail(`setup answered: ${done.error}`);
    if (!done.changed || !done.backup || !existsSync(done.backup)) fail(`setup result: ${lit(done)}`);
    const got = JSON.parse(readFileSync(cursor.path, "utf8"));
    if (got.mcpServers?.other?.command !== "x") fail(`the other server was lost: ${lit(got)}`);
    const entry = got.mcpServers?.w3proj;
    if (!entry || resolve(entry.command) !== resolve(bridge) || JSON.stringify(entry.args) !== '["mcp"]') fail(`the entry is ${lit(entry)}, not ${bridge} mcp`);
    const again = await page.evaluate(`w3.backend.invoke("mcp_client_setup", { id: "cursor" })`);
    if (again.changed) fail("a second setup changed the file again");
    const listed = (await page.evaluate(`w3.backend.invoke("mcp_clients")`)).find((c) => c.id === "cursor");
    if (!listed?.found || !listed.configured) fail(`the client list after setup: ${lit(listed)}`);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** Game files are read once a session: opening a map's terrain again, with its doodads, units,
 *  cliffs and water, asks the backend for no game file at all. Counts, not times, so it isn't flaky. */
/** What the first opening of gameReadsOnce's scene (the mini map with a tree, a goldmine and a footman) took
 *  when last recorded: backend reads, reads asked of the game service, textures made by the terrain view. One more
 *  each since HD emissive textures are drawn: the gold mine's Neutral_GoldMine_Emissive (branch render-fixes-4). Three
 *  more read and asked and two more textures since the view draws shadows (branch view-shadows): the shadow images
 *  and textures of ReplaceableTextures\Shadows (the tree's and the footman's) and the ground's shadow map. Two more
 *  textures since HD casts real shadows (branch hd-shadows): the sun's shadow map and the depth texture shaders read
 *  without one. Measured with the minimap panel on, the default (branch small-fixes-48): six to ten more read and 14 to 20 more
 *  asked for the panel's own game files, which the old numbers
 *  were the highest of (they varied from run to run). Now the scene starts from an emptied game cache (game.reload()) with the
 *  minimap panel off, so the numbers don't depend on the checks before or on a timer: alone 114 reads, 139 asked, 139 textures
 *  in every run; in the full part one fewer asked (a table another check was reading meanwhile), hence a limit. The panel is
 *  turned on afterwards, its reads counted apart (PANEL_READS_MAX, alone 9 and 19; after other checks fewer: it keeps tile
 *  colours in a cache of its own). Branch reads-order-free. Two more read and asked since doodads are put on their grids
 *  when the map opens (branch doodad-snap-pref, doodadgrid.ts): the pathing textures PathTextures\4x2Default.tga and
 *  4x4Default.tga of the scene's doodads (with terrain.doodads.snapOnLoad off it is 114 and 139 again). One more read,
 *  asked and texture since HD water has waves (branch water-waves-we): the game's ReplaceableTextures\Water\Water_Normal.blp
 *  (without that read: 116, 141, 139 again, measured alone 2026-11-14). The panel asked 20 alone (15 in the full part,
 *  its tile colours kept) since gates and walls are drawn as their pathing texture's cells: the texture was asked for
 *  its cells and again for its size; read once for both (branch game-reads-alone), 19 alone again. One more asked
 *  since the skins take Units\UnitBalance.slk's collision sizes and building marks (objects.ts SKIN_TABLES, b1cb0a28,
 *  units on the ground on save): once per skins load, served from the cache (another loader read it), so no more read.
 *  One more texture since HD draws the border's shade over a copy of the picture (renderer.ts drawHdBorder's
 *  copyScene, 349c45f0): one per view and size, as HD water's (measured alone 2026-11-19 by bisecting, branch
 *  fix-reads-once: 117, 143, 141). Four more reads and textures since the scene's map names a sky in its
 *  war3mapExtra.txt (SkyModel=2, feat-lights-fog-sky): FelwoodSky.mdx and its FelwoodSky.dds, and the sky's
 *  RaysOfLight.dds and Clouds8x8.blp; loaded only for a map that names a sky: 121, 148, 145). Five more read and four
 *  more textures since HD draws the ground's foliage (View > Foliage, on by default; feat/foliage, foliage.ts):
 *  Environment\Foliage\Foliage.txt, the two grass models the scene's few Lgrs corners get at Low and their Diffuse and
 *  ORM textures, and the two models' bone textures (measured alone 2026-11-29: 126, 153, 149). One more read since HD
 *  water reflects the cube near the horizon (feat-hd-water-sky, groundart.ts hdCubeFaces: Water_IBL.dds), measured in
 *  the batch 11 gate 2026-12-02: 127, 152, 143. */
// Two more asked since about batch 28 (2026-12-03), both served from the read cache (reads and textures unchanged);
// re-recorded in batch 32 after its gate showed 154 on dev too.
// One more read and asked since we-foliage-checks (5e7ec757: FOLIAGE_PER_TILE 0.16, foliageRank's even 4x4 dither,
// FOLIAGE_JITTER 0.9): the scene's Lgrs corners now get a third grass model at Low, Foliage_LS_Grass_02.mdl, asked
// and read once; it shares the other two's Diffuse and ORM, so no more textures (measured 2026-12-06: 128, 155, 143).
// Since the models' textures are as large as the view shows them (texturestream.ts), a texture seen from near is made
// twice, small and large: 20 of the scene's, 163 textures. Its file is asked for a second time (from the read cache)
// unless the size was known at the first read, which is a matter of timing (9 to 19 in three runs): one second request
// per model texture isn't counted. Measured alone, three times: 128, 155, 163.
const GAME_READS_RECORDED = { reads: 128, asked: 155, textures: 163 };
// Five more asked by the panel (19 before) since it draws the ground alone before its first whole picture (panelrefresh.ts):
// the ground's tables (Terrain, CliffTypes, WorldEditData, Water twice) a second time, from the read cache. No more read.
const PANEL_READS_MAX = { reads: 9, asked: 24 };

async function gameReadsOnce(page, found) {
  try {
  const fail = (what) => found.push(`game reads: ${what}`);
  if (!game) { fail("needs W3PROJ_GAME"); return; }
  // The minimap panel is off for the first opening: it keeps the colours of the tiles' textures it made before (in a cache
  // of its own that the page can't empty), so what it reads depends on the checks before; its reads are counted apart below.
  await page.evaluate(`w3.settings.set("terrain.minimap.panel", false, "user")`);
  const root = join(work, "game-reads");
  rmSync(root, { recursive: true, force: true });
  cpSync(FIXTURE, root, { recursive: true });
  // A tree, a goldmine (a ground mark) and a footman: models, textures and splats from the game.
  const doo = JSON.parse(readMapFile(join(root, "map", "war3map.doo.json"), "utf8"));
  doo.doodads.push({ ...doo.doodads[0], id: "LTlt", skinId: "LTlt", variation: 0, position: [256, 256, 0], editorId: 900 });
  writeFileSync(join(root, "map", "war3map.doo.json"), JSON.stringify(doo, null, 2));
  const units = JSON.parse(readMapFile(join(root, "map", "war3mapUnits.doo.json"), "utf8"));
  const unit = units.units.find((u) => u.id !== "sloc") ?? units.units[0];
  if (unit) {
    units.units.push({ ...unit, id: "ngol", skinId: "ngol", player: 24, position: [-512, -512, 0], gold: 12500, editorId: 901 }, { ...unit, id: "hfoo", skinId: "hfoo", player: 0, position: [512, -512, 0], editorId: 902 });
    writeFileSync(join(root, "map", "war3mapUnits.doo.json"), JSON.stringify(units, null, 2));
  }
  const tool = mcpTool(page);
  // The webview keeps the project's tabs from an earlier run (the same folder): a terrain that comes
  // back on its own would load before the first opening is counted.
  await page.evaluate(`(async () => {
    await w3.editors.closeAll();
    for (const k of Object.keys(localStorage)) if (k.startsWith("w3.openEditors:")) localStorage.removeItem(k);
    await w3.workspace.open(${lit(root)});
  })()`);
  await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
  const reads = () => page.evaluate(`w3Workbench.game.backendReads`);
  // Textures made for the terrain view (each one decoded from a game file or made by the view).
  await page.evaluate(`(() => {
    if (window.__texturesMade !== undefined) return;
    window.__texturesMade = 0;
    const P = WebGL2RenderingContext.prototype, make = P.createTexture;
    P.createTexture = function () { if (this.canvas.closest?.(".model-stage")) window.__texturesMade++; return make.call(this); };
  })()`);
  const asked = () => page.evaluate(`w3Workbench.game.requests`);
  // Reads others started (a table read after another, queued behind the terrain's; the Object
  // Manager's tables on a project opened) land first: what is counted is the terrain's.
  // (settled() doesn't wait for game reads nobody waits on, so these are waited for here: none running, and none
  // started for half a second, the time that must pass without one.)
  const readsSettled = () => until("the game reads to settle", async () => {
    const a = await page.evaluate(`[w3Workbench.game.readsPending, w3Workbench.game.backendReads]`);
    await sleep(500);
    const b = await page.evaluate(`[w3Workbench.game.readsPending, w3Workbench.game.backendReads]`);
    return a[0] === 0 && b[0] === 0 && a[1] === b[1];
  }, 30000);
  await readsSettled();
  // The picture waits until every model and texture is in.
  // Nothing earlier checks read is kept: the scene's reads are the same alone as in the full run.
  await page.evaluate(`w3Workbench.game.reload()`);
  await page.evaluate(`w3Workbench.game.requestLog = []`);
  const before = await reads(), askedBefore = await asked();
  const texturesBefore = await page.evaluate(`window.__texturesMade`);
  await tool("terrain_screenshot", { maxSize: 64 });
  await readsSettled();
  await readsSettled();
  const first = (await reads()) - before;
  const askedAll = (await asked()) - askedBefore;
  const askedNames = await page.evaluate(`(() => { const l = w3Workbench.game.requestLog ?? []; w3Workbench.game.requestLog = null; return l; })()`);
  const times = new Map();
  for (const n of askedNames) times.set(n.toLowerCase(), (times.get(n.toLowerCase()) ?? 0) + 1);
  // A model's texture asked for once more, in a larger size (the ground's are never loaded again).
  const larger = [...times].filter(([f, n]) => n > 1 && /\.(dds|blp|tga)$/.test(f) && !f.startsWith("terrainart")).length;
  const askedFirst = askedAll - larger;
  const texturesFirst = (await page.evaluate(`window.__texturesMade`)) - texturesBefore;
  // The default state, the minimap panel on (a new view has it): it draws on a timer after the view is open, and reads the
  // game files of its icons and the tiles' colours. What it reads is bounded, not counted: it depends on the checks before.
  const panelAt = [await reads(), await asked()];
  await page.evaluate(`w3.settings.set("terrain.minimap.panel", true, "user")`);
  const terrainState = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state() ?? null)()`);
  await until("the minimap's picture", async () => (await terrainState())?.minimap?.picture === true, 30000);
  await readsSettled();
  const panelReads = (await reads()) - panelAt[0], panelAsked = (await asked()) - panelAt[1];  console.log(`  game reads: the minimap panel read ${panelReads} game files, asked for ${panelAsked} (at most ${PANEL_READS_MAX.reads}, ${PANEL_READS_MAX.asked})`);
  if (panelReads > PANEL_READS_MAX.reads || panelAsked > PANEL_READS_MAX.asked) fail(`the minimap panel read ${panelReads} game files and asked for ${panelAsked}, at most ${PANEL_READS_MAX.reads} and ${PANEL_READS_MAX.asked} when recorded`);
  // A fixed scene: a count past what it took when recorded is a regression (a file read that wasn't, a
  // texture decoded twice, a table asked once per model) that no timing in the gate would show reliably.
  // When a change reads less, lower the number; a game patch that changes the files can move them too.
  const RECORDED = GAME_READS_RECORDED;
  console.log(`  game reads: the first opening of the scene read ${first} game files, asked for ${askedFirst} (and ${larger} textures once more, larger), made ${texturesFirst} textures (recorded: ${RECORDED.reads}, ${RECORDED.asked}, ${RECORDED.textures})`);
  if (first > RECORDED.reads) fail(`the first opening read ${first} game files, ${RECORDED.reads} when recorded`);
  if (askedFirst > RECORDED.asked) fail(`the first opening asked for ${askedFirst} game files, ${RECORDED.asked} when recorded`);
  if (askedFirst > RECORDED.asked) {
    // Which ones: the files asked for more than once, then every file in order.
    console.log(`  game reads: asked more than once: ${[...times].filter(([, n]) => n > 1).map(([f, n]) => `${f} x${n}`).join(", ") || "none"}`);
    console.log(`  game reads: asked for, in order: ${askedNames.join(", ")}`);
  }
  if (texturesFirst > RECORDED.textures) fail(`the first opening made ${texturesFirst} textures, ${RECORDED.textures} when recorded`);
  // HD models name .tif textures; the game stores them as .dds only, and that is asked for first.
  const tifMissed = await page.evaluate(`w3Workbench.game.backendMisses.filter((p) => /\\.tif$/i.test(p))`);
  if (tifMissed.length) fail(`${tifMissed.length} reads asked the game for a .tif it doesn't have (${tifMissed.slice(0, 3).join(", ")})`);
  const storedTif = await page.evaluate(`w3.game.list().then((l) => l.filter((p) => /\\.tif$/i.test(p)).slice(0, 3))`);
  if (storedTif.length) fail(`the game stores .tif files now (${storedTif.join(", ")}): texpath.ts's neverStoredLast no longer holds`);
  const reopen = async () => {
    await page.evaluate(`w3.editors.closeAll()`);
    await readsSettled();
    const at = await reads(), askedAt = await asked();
    await tool("terrain_screenshot", { maxSize: 64 });
    return [(await reads()) - at, (await asked()) - askedAt];
  };
  // Something besides the terrain can read a table of its own for the first time meanwhile
  // (the ability data, once): the third opening has nothing left to read.
  const [second, askedSecond] = await reopen(), [third, askedThird] = await reopen();
  // The control: the first opening did read the game's files.
  if (first < 10) fail(`the first opening read ${first} game files: the map's models didn't come from the game`);
  if (second > 2 || third !== 0) fail(`opening the terrain again read ${second}, then ${third} game files (the first opening read ${first})`);
  // Each opening loads the map's models and textures once: from the cache, but asked for alike.
  if (askedSecond < 10 || Math.abs(askedThird - askedSecond) > askedSecond / 10) fail(`two openings of the terrain asked for ${askedSecond}, then ${askedThird} game files`);

  // The project's tabs coming back while the terrain is being opened (a cold start: the editor's
  // extension still starting) made a second terrain editor, which loaded everything again: some
  // cold GoldRush opens asked for 2,060 files instead of 1,078. The extension's start is held back
  // here so that the tabs come back in the middle of it.
  const terrain = await page.evaluate(`w3.editors.activePath()`);
  const askedRaced = await asked();
  const raced = await page.evaluate(`(async () => {
    const ed = w3Workbench.editors, path = ${lit(terrain)};
    await w3.editors.closeAll();
    const memory = ed.memory, activate = ed.activate;
    ed.memory = { load: () => ({ tabs: [{ path, editor: "w3.terrainViewer" }], active: path }), store: (s) => memory?.store(s) };
    ed.activate = async (e) => { await new Promise((r) => setTimeout(r, 400)); return activate.call(ed, e); };
    try {
      const opening = ed.open(path, "w3.terrainViewer");
      await new Promise((r) => setTimeout(r, 100));
      await ed.restore();
      await opening;
    } finally { ed.memory = memory; ed.activate = activate; }
    return ed.tabs.filter((t) => t.path === path).length;
  })()`);
  if (raced !== 1) fail(`opening the terrain while the project's tabs came back made ${raced} terrain tabs`);
  // (With two, the tool can pick the hidden one: "isn't visible".)
  const shot = await tool("terrain_screenshot", { maxSize: 64 }).then(() => null, (e) => e.message);
  if (shot) fail(`after opening the terrain while the project's tabs came back: ${shot}`);
  // Every terrain view at rest: what a second editor would load is counted, not cut off after a while.
  await settled(page);
  const racedAsked = (await asked()) - askedRaced;
  if (racedAsked > askedSecond * 1.5) fail(`opening the terrain while the project's tabs came back asked for ${racedAsked} game files, a plain opening ${askedSecond}`);
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await page.evaluate(`w3.settings.set("terrain.minimap.panel", undefined, "user")`).catch(() => {});
    await restoreWindow(page);
  }
}

/** One raw HTTP exchange with 127.0.0.1:port: the answer as text, "error <code>" when the connection fails. */
function rawHttp(port, text, host = "127.0.0.1") {
  return new Promise((done) => {
    const s = new Socket();
    let data = "";
    const end = (v) => { s.destroy(); done(v); };
    s.setTimeout(5000, () => end(data || "timeout"));
    s.on("data", (d) => { data += d.toString("latin1"); });
    s.on("end", () => end(data));
    s.on("close", () => end(data));
    s.on("error", (e) => end(`error ${e.code}`));
    s.connect(port, host, () => s.write(text));
  });
}

/** The fast game file transfer (`game.fastTransfer`, backend fastgame.rs) in the real app with the real game: a map
 *  opened with it on reads its game files over 127.0.0.1 and none by game_read; a few files (a table, a model, a texture,
 *  a 20 MB map) have game_read's bytes; requests without the token, with another Origin or Host, or not GET are refused,
 *  and the port takes no connection on another address; the speed of both routes on the big file is printed; with the
 *  port closed (the server stopped under the page) reads fall back to game_read with the same bytes. Needs the game. */
async function fastGameTransfer(page, found) {
  const fail = (what) => found.push(`fast game transfer: ${what}`);
  if (!game) { fail("needs W3PROJ_GAME"); return; }
  const BIG = "War3.w3mod:Campaign/Reforged/TFT/NightElfX03.w3x";
  const FILES = ["Units\\UnitData.slk", "Units\\Human\\Footman\\Footman.mdx", "ReplaceableTextures\\CommandButtons\\BTNFootman.blp", BIG];
  const counts = () => page.evaluate(`({ fast: w3Workbench.game.fastReads, fallbacks: w3Workbench.game.fastFallbacks, reads: w3Workbench.game.backendReads })`);
  try {
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.settings.set("game.fastTransfer", true, "user"); w3Workbench.game.reload(); })()`);
    // A map opened with it on: the terrain's models and textures come over 127.0.0.1.
    const root = join(work, "fast-game-transfer");
    rmSync(root, { recursive: true, force: true });
    cpSync(FIXTURE, root, { recursive: true });
    await page.evaluate(`w3.workspace.open(${lit(root)})`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
    // The project's own reads (the Object Manager's tables) done first: what is counted is the terrain's.
    await settled(page);
    await until("the game reads to settle", () => page.evaluate(`w3Workbench.game.readsPending === 0`), 30000);
    const before = await counts();
    const servedBefore = await page.evaluate(`w3.backend.invoke("game_fast_transfer_served")`);
    await mcpTool(page)("terrain_screenshot", { maxSize: 64 });
    await settled(page);
    const opened = await counts();
    const served = (await page.evaluate(`w3.backend.invoke("game_fast_transfer_served")`)) - servedBefore;
    const reads = opened.reads - before.reads, fast = opened.fast - before.fast;
    console.log(`  fast game transfer: the map's opening read ${reads} game files, ${fast} over 127.0.0.1 (the server served ${served}), ${opened.fallbacks - before.fallbacks} fell back`);
    if (reads < 10) fail(`the map's opening read only ${reads} game files (control: it reads its models and textures)`);
    // The first read may find the storage not open in the backend yet (409, game_read opens it); after that, none.
    if (fast < reads - 1 || served < fast) fail(`of ${reads} game files the opening read, ${fast} came over 127.0.0.1 and the server served ${served}`);
    // The same bytes as game_read, each read through the server (nothing kept in between).
    const same = await page.evaluate(`(async () => {
      const g = w3Workbench.game, out = [];
      for (const path of ${lit(FILES)}) {
        g.reload();
        const fastBefore = g.fastReads;
        const viaFast = await g.read(path, undefined, false, true);
        const viaIpc = new Uint8Array(await w3.backend.invoke("game_read", { install: w3.settings.get("game.installDir"), modeName: w3.settings.get("game.graphicsMode"), path, tileset: null }));
        out.push({ path, fast: g.fastReads - fastBefore, size: viaFast.length, ipcSize: viaIpc.length, same: viaFast.length === viaIpc.length && viaFast.every((b, i) => b === viaIpc[i]) });
      }
      return out;
    })()`);
    for (const r of same) {
      if (r.fast !== 1) fail(`${r.path} wasn't read over 127.0.0.1`);
      if (!r.same) fail(`${r.path}: ${r.size} bytes over 127.0.0.1, ${r.ipcSize} by game_read, not the same`);
    }
    if (!(same.at(-1)?.size > 10e6)) fail(`the big file has ${same.at(-1)?.size} bytes (control: about 20 MB)`);
    // Speed on the big file: the best of three reads through each route.
    const speed = await page.evaluate(`(async () => {
      const g = w3Workbench.game, args = { install: w3.settings.get("game.installDir"), modeName: w3.settings.get("game.graphicsMode"), path: ${lit(BIG)}, tileset: null };
      let fast = Infinity, ipc = Infinity, size = 0;
      for (let i = 0; i < 3; i++) {
        g.reload();
        let t = performance.now();
        size = (await g.read(args.path, undefined, false, true)).length;
        fast = Math.min(fast, performance.now() - t);
        t = performance.now();
        await w3.backend.invoke("game_read", args);
        ipc = Math.min(ipc, performance.now() - t);
      }
      return { size, fast, ipc };
    })()`);
    const mbs = (ms) => (speed.size / 1e6 / (ms / 1000)).toFixed(0);
    console.log(`  fast game transfer: ${(speed.size / 1e6).toFixed(1)} MB in ${speed.fast.toFixed(0)} ms over 127.0.0.1 (${mbs(speed.fast)} MB/s), ${speed.ipc.toFixed(0)} ms by game_read (${mbs(speed.ipc)} MB/s)`);
    // From outside the page: the token, Host, Origin and method are checked; the port is on 127.0.0.1 only.
    const { port, token } = await page.evaluate(`w3.backend.invoke("game_fast_transfer", { on: true })`);
    const origin = await page.evaluate(`location.origin`);
    const install = await page.evaluate(`w3.settings.get("game.installDir")`);
    const target = `/${token}/read?install=${encodeURIComponent(install)}&mode=hd&path=Units%5CUnitData.slk`;
    const ask = (method, path, headers) => rawHttp(port, `${method} ${path} HTTP/1.1\r\n${headers}Connection: close\r\n\r\n`).then((a) => a.split(" ")[1] ?? a);
    const hostH = `Host: 127.0.0.1:${port}\r\n`, originH = `Origin: ${origin}\r\n`;
    const wrongToken = target.replace(token, token.replace(/.$/, (c) => (c === "0" ? "1" : "0")));
    const tries = {
      "the right request (control)": [await ask("GET", target, hostH + originH), "200"],
      "no token": [await ask("GET", target.replace(`/${token}`, ""), hostH + originH), "403"],
      "a wrong token": [await ask("GET", wrongToken, hostH + originH), "403"],
      "no Origin": [await ask("GET", target, hostH), "403"],
      "another Origin": [await ask("GET", target, hostH + "Origin: http://evil.example\r\n"), "403"],
      "another Host": [await ask("GET", target, `Host: localhost:${port}\r\n` + originH), "403"],
      "POST": [await ask("POST", target, hostH + originH + "Content-Length: 0\r\n"), "405"],
      "a filesystem path": [await ask("GET", target.replace("Units%5CUnitData.slk", "%2Fetc%2Fpasswd"), hostH + originH), "400"],
      "an /fs route": [await ask("GET", `/${token}/fs?path=%2Fetc%2Fpasswd`, hostH + originH), "404"],
    };
    for (const [what, [got, want]] of Object.entries(tries)) if (got !== want) fail(`${what}: ${got}, expected ${want}`);
    const outside = Object.values(networkInterfaces()).flat().find((a) => a && a.family === "IPv4" && !a.internal)?.address;
    if (outside) {
      const got = await rawHttp(port, `GET ${target} HTTP/1.1\r\nHost: ${outside}:${port}\r\n\r\n`, outside);
      if (!got.startsWith("error ")) fail(`the port takes connections on ${outside}: ${got.slice(0, 40)}`);
    } else console.log("  fast game transfer: no other address to try the port on");
    // The port closed under the page (the server stopped, the setting still on): reads fall back to game_read.
    await page.evaluate(`w3.backend.invoke("game_fast_transfer", { on: false })`);
    const closed = await rawHttp(port, `GET ${target} HTTP/1.1\r\n${hostH}${originH}\r\n`);
    if (!closed.startsWith("error ")) fail(`the port still answers after the server stopped: ${closed.slice(0, 40)}`);
    const back = await page.evaluate(`(async () => {
      const g = w3Workbench.game, path = "Units\\\\Human\\\\Peasant\\\\Peasant.mdx";
      const at = [g.fastReads, g.fastFallbacks];
      const bytes = await g.read(path, undefined, false, true);
      const viaIpc = new Uint8Array(await w3.backend.invoke("game_read", { install: w3.settings.get("game.installDir"), modeName: w3.settings.get("game.graphicsMode"), path, tileset: null }));
      const again = await g.read("ReplaceableTextures\\\\CommandButtons\\\\BTNPeasant.blp", undefined, false, true);
      return { fast: g.fastReads - at[0], fallbacks: g.fastFallbacks - at[1], size: bytes.length, same: bytes.length === viaIpc.length && bytes.every((b, i) => b === viaIpc[i]), again: again.length };
    })()`);
    if (back.fast !== 0 || back.fallbacks !== 2) fail(`with the port closed: ${back.fast} reads over 127.0.0.1, ${back.fallbacks} fell back (expected 0 and 2)`);
    if (!back.same || !(back.size > 0) || !(back.again > 0)) fail(`with the port closed the fallback's bytes aren't game_read's (${back.size} bytes)`);
  } finally {
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.settings.set("game.fastTransfer", undefined, "user"); w3Workbench.game.reload(); })()`).catch(() => {});
  }
}

/** The World Editor's stand-in for worldEditorSync: started with `<control folder> -launch -loadfile <map>` (the
 *  folder by its wrapper), it says so in `started-<pid>`, copies the map named in `save-<pid>` over its map when that
 *  file comes (whole and at once, as the editor's save: 13.8 MB stood whole 1.2 s after Ctrl+S, we-drive, branch
 *  we-compare-2) and exits when `exit-<pid>` comes (at the latest after 3 minutes). */
const WE_STANDIN = `import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [ctl, ...args] = process.argv.slice(2);
const map = args[args.indexOf("-loadfile") + 1];
const me = String(process.pid);
writeFileSync(join(ctl, "started-" + me), JSON.stringify({ args, map }));
const end = Date.now() + 180000;
const tick = () => {
  const save = join(ctl, "save-" + me);
  if (existsSync(save)) { const from = readFileSync(save, "utf8"); rmSync(save); copyFileSync(from, map); writeFileSync(join(ctl, "saved-" + me), ""); }
  if (existsSync(join(ctl, "exit-" + me)) || Date.now() > end) process.exit(0);
  setTimeout(tick, 100);
};
tick();
`;

/** Open in World Editor with a stand-in for the editor (WE_STANDIN, which takes the editor's -launch -loadfile): the
 *  status bar's "● World Editor" mark while it runs, a save there synced into the project (project.syncOnWorldEditorSave
 *  "always"), and the mark gone when it exits; with two open, it stays until both have exited. The real editor isn't
 *  started (only we-drive starts it): that its save writes the -loadfile map is we-drive's --save. */
async function worldEditorSync(page, found) {
  const fail = (what) => found.push(`World Editor sync: ${what}`);
  const dir = join(work, "we-sync");
  rmSync(dir, { recursive: true, force: true });
  const proj = join(dir, "proj"), changed = join(dir, "changed"), ctl = join(dir, "ctl"), saved = join(dir, "saved.w3x");
  cpSync(FIXTURE, proj, { recursive: true });
  mkdirSync(ctl, { recursive: true });
  const standin = join(dir, "standin.mjs");
  writeFileSync(standin, WE_STANDIN);
  const sq = (s) => `'${s.replace(/'/g, "'\\''")}'`;
  const exe = LINUX ? join(dir, "World Editor") : join(dir, "World Editor.cmd");
  writeFileSync(exe, LINUX ? `#!/bin/sh\nexec ${sq(process.execPath)} ${sq(standin)} ${sq(ctl)} "$@"\n` : `@"${process.execPath}" "${standin}" "${ctl}" %*\r\n`);
  if (LINUX) chmodSync(exe, 0o755);
  const mark = () => page.evaluate(`document.querySelector('.statusbar-item[data-id="w3.project.we"]')?.textContent ?? null`);
  const started = () => readdirSync(ctl).filter((n) => n.startsWith("started-")).map((n) => n.slice(8));
  const before = await page.evaluate(`({ exe: w3.settings.get("worldEditor.path") ?? null, sync: w3.settings.get("project.syncOnWorldEditorSave") ?? null })`);
  try {
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(proj)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(proj)}`));
    await page.evaluate(`(async () => {
      window.__weErrors = [];
      window.__weKeptError = w3.window.showError;
      w3.window.showError = (m, ...rest) => { window.__weErrors.push(String(m)); return window.__weKeptError(m, ...rest); };
      await w3.settings.set("worldEditor.path", ${lit(exe)});
      await w3.settings.set("project.syncOnWorldEditorSave", "always");
    })()`);
    const open = () => page.evaluate(`w3.commands.execute("w3.project.openInWorldEditor").then(() => null, (e) => String(e))`);
    const err = await open();
    if (err) return fail(`Open in World Editor: ${err}`);
    const [first] = await until("the stand-in started", () => (started().length === 1 ? started() : null), 30000);
    const { map } = JSON.parse(readFileSync(join(ctl, `started-${first}`), "utf8"));
    if (resolve(map) !== resolve(join(proj, "build", "proj.edit.w3x"))) fail(`the editor was given ${lit(map)}, not the project's edit build`);
    if (await mark() !== "● World Editor") fail(`with the editor open the status bar shows ${lit(await mark())}`);
    // The edit build's pack applied Snap and Fix Doodads on Load to the placement files, in an app whose terrain view
    // may never have opened (the command activates its extension): the mini map's doodads come off their grid.
    if (readMapFile(join(proj, "map", "war3map.doo.json"), "utf8") === readFileSync(join(FIXTURE, "map", "war3map.doo.json"), "utf8")) {
      fail("Open in World Editor packed the edit build without Snap and Fix Doodads on Load (war3map.doo.json as the fixture has it)");
    }
    // A save there: the map rewritten as the editor writes it (the project as the edit build has it, which the editor
    // opened), with a file the project hadn't. Of build/ only the derived files and their record: a split project
    // without them is never packed (the game crashes on such a map).
    const copied = (p) => {
      const [top, next] = relative(proj, p).split(/[\\/]/);
      return top !== "build" || next === undefined || next === "derived" || next === "derived-from.json";
    };
    cpSync(proj, changed, { recursive: true, filter: copied });
    mkdirSync(join(changed, "map", "war3mapImported"), { recursive: true });
    writeFileSync(join(changed, "map", "war3mapImported", "we-saved.txt"), "saved in the World Editor\n");
    const packed = await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(changed)}, output: ${lit(saved)} }).then(() => null, (e) => String(e))`);
    if (packed) return fail(`packing the map the editor "saves": ${packed}`);
    writeFileSync(join(ctl, `save-${first}`), saved);
    const synced = join(proj, "map", "war3mapImported", "we-saved.txt");
    await until("the save synced into the project", () => existsSync(synced), 30000)
      .catch(() => fail("the editor's save didn't reach the project"));
    await settled(page);
    // A save there while Studio has unsaved changes: asked before anything is synced, with "always" too. Cancel keeps
    // both; the command syncs that save later.
    const later = join(proj, "map", "war3mapImported", "we-later.txt"), W3I = "map/war3map.w3i.json";
    writeFileSync(join(changed, "map", "war3mapImported", "we-later.txt"), "saved again\n");
    const packedAgain = await page.evaluate(`w3.backend.invoke("project_pack", { root: ${lit(changed)}, output: ${lit(saved)} }).then(() => null, (e) => String(e))`);
    if (packedAgain) return fail(`packing the map the editor "saves" again: ${packedAgain}`);
    await page.evaluate(`(() => { const ask = window.__weWarn = w3.window.showWarning; window.__weAsked = []; w3.window.showWarning = async (m, ...a) => { if (!/^Unsaved changes in/.test(m)) return ask(m, ...a); window.__weAsked.push(m); return "Cancel"; }; })()`);
    const name = `[...document.querySelectorAll(".map-info label.form-row")].find((x) => x.querySelector(".form-label")?.textContent === "Name")?.querySelector("input, textarea")`;
    await page.evaluate(`w3.commands.execute("w3.mapInfo.open", "description")`);
    await until("Map Properties' name box", () => page.evaluate(`!!(${name})`), 20000);
    await page.evaluate(`(() => { const e = ${name}; e.value = "Typed In Studio"; e.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    writeFileSync(join(ctl, `save-${first}`), saved);
    const asked = await until("the question about the unsaved changes", () => page.evaluate(`window.__weAsked[0] ?? null`), 30000).catch(() => null);
    await settled(page);
    if (!asked?.includes(W3I) || !asked.includes(map)) fail(`an editor's save with unsaved changes in Studio asked ${lit(asked)}`);
    if (existsSync(later)) fail("the editor's save was synced though the question was answered with Cancel");
    if (!(await page.evaluate(`w3.editors.isDirty(${lit(W3I)})`)) || (await page.evaluate(`(${name})?.value`)) !== "Typed In Studio") fail("the editor's save cost the name typed in Studio");
    await page.evaluate(`w3.editors.closeAll()`);
    const lateErr = await page.evaluate(`w3.commands.execute("w3.project.syncFromMap", ${lit(map)}).then(() => null, (e) => String(e))`);
    if (lateErr || !existsSync(later)) fail(`syncing the cancelled save later: ${lateErr ?? "its file isn't in the project"}`);
    await settled(page);
    // A second editor on the map: closing the first leaves the mark, closing both ends it.
    // The second open leaves the edit build alone (the first editor has it open: a repack would show there as a save).
    const build = join(proj, "build", "proj.edit.w3x");
    const stamp = () => statSync(build).mtimeMs;
    const built = stamp();
    await sleep(1200);
    const err2 = await open();
    if (err2) return fail(`Open in World Editor again: ${err2}`);
    if (stamp() !== built) fail("a second Open in World Editor packed the edit build again, under the editor that has it open");
    const second = (await until("the second stand-in started", () => (started().length === 2 ? started() : null), 30000)).find((p) => p !== first);
    writeFileSync(join(ctl, `exit-${first}`), "");
    // The backend looks at the editor once a second: time for a wrong "closed", nothing to wait for.
    await sleep(3000);
    if (await mark() !== "● World Editor") fail(`with one of two editors closed the status bar shows ${lit(await mark())}`);
    writeFileSync(join(ctl, `exit-${second}`), "");
    await until("the mark gone", async () => (await mark()) === "", 20000)
      .catch(async () => fail(`after both editors closed the status bar still shows ${lit(await mark())}`));
    const errors = await page.evaluate(`window.__weErrors`);
    if (errors.length) fail(`errors shown: ${lit(errors)}`);
  } finally {
    for (const p of started()) writeFileSync(join(ctl, `exit-${p}`), "");
    await page.evaluate(`(async () => {
      if (window.__weKeptError) w3.window.showError = window.__weKeptError;
      if (window.__weWarn) { w3.window.showWarning = window.__weWarn; delete window.__weWarn; }
      await w3.settings.set("worldEditor.path", ${lit(before.exe)} ?? undefined);
      await w3.settings.set("project.syncOnWorldEditorSave", ${lit(before.sync)} ?? undefined);
      await w3.editors.closeAll();
    })()`).catch(() => {});
  }
}

/** Open in World Editor with the real editor: the app started with W3PROJ_WE_LAUNCH naming we-launch.mjs (a wrapper,
 *  WE_REAL), which starts World Editor.exe on slot 0 in we-drive's sandbox (own display, no network, the game's files
 *  read-only, Proton's runinprefix as the app uses) with the app's edit build itself. On a real map (cliff.w3m, imported
 *  through the app) with two tabs open: the "● World Editor" mark while the editor loads, a save there (Ctrl+S, through
 *  the control folder: we-launch's cmd/done files) asks "Sync changes into the project?" (project.syncOnWorldEditorSave
 *  "ask"), Sync clicked brings the project up to date and the two tabs back, and the editor's close ends the mark (the
 *  app's child is we-launch, which ends when the editor's Proton does). Runs only with --only=worldEditorReal (it holds
 *  slot 0's lock for minutes); skipped with a message without the game, a slot farm or the map. */
async function worldEditorReal(page, found) {
  const fail = (what) => found.push(`World Editor (real): ${what}`);
  const say = (m) => console.log(`  World Editor (real): ${m}`);
  if (!REAL_WE) { console.log("World Editor (real): skipped, it starts the real World Editor on slot 0: run it with --only=worldEditorReal"); return; }
  if (!LINUX) { console.log("World Editor (real): skipped, the World Editor runs in we-drive's sandbox, on Linux only"); return; }
  const check = spawnSync(process.execPath, [WE_REAL.launcher, "--check", "--slot", "0"], { encoding: "utf8", timeout: 60000 });
  let said = null;
  try { said = JSON.parse(check.stdout.trim().split("\n").at(-1)); } catch { /* said below */ }
  if (!said) return fail(`we-launch --check said: ${check.stdout}${check.stderr}`);
  if (said.skipped) { console.log(`World Editor (real): skipped, ${said.skipped}`); return; }
  const map = join(process.env.W3PROJ_CORPUS ?? join(mainCheckout(repo), "smoketest_maps"), "cliff.w3m");
  if (!existsSync(map)) { console.log(`World Editor (real): skipped, ${map} isn't there`); return; }
  const proj = join(WE_REAL.dir, "cliff"), ctl = WE_REAL.ctl;
  rmSync(proj, { recursive: true, force: true });
  rmSync(ctl, { recursive: true, force: true });
  mkdirSync(ctl, { recursive: true });
  const readCtl = (name) => { try { return JSON.parse(readFileSync(join(ctl, name), "utf8")); } catch { return null; } };
  let sent = 0;
  /** A step for the editor (we-launch's control folder), and its result. */
  const step = async (name, ms) => {
    const n = ++sent, tmp = join(ctl, `.cmd-${n}.tmp`);
    writeFileSync(tmp, JSON.stringify({ step: name }));
    renameSync(tmp, join(ctl, `cmd-${n}.json`));
    return until(`the editor's ${name}`, () => readCtl(`done-${n}.json`) ?? (readCtl("exit.json") ? { error: `we-launch ended: ${readCtl("exit.json").why}` } : null), ms);
  };
  const mark = () => page.evaluate(`document.querySelector('.statusbar-item[data-id="w3.project.we"]')?.textContent ?? null`);
  const toasts = () => page.evaluate(`[...document.querySelectorAll(".toast")].map((t) => ({ text: t.querySelector(".toast-body")?.textContent ?? "", asks: t.hasAttribute("data-asks") }))`);
  const hands = new Hands(page);
  const before = await page.evaluate(`({ sync: w3.settings.get("project.syncOnWorldEditorSave") ?? null })`);
  const TABS = ["map/war3map.w3i.json", "map/war3mapUnits.doo.json"];
  const t0 = Date.now(), at = () => `${((Date.now() - t0) / 1000).toFixed(1)} s`;
  try {
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.backend.invoke("project_unpack", { map: ${lit(map)}, dir: ${lit(proj)}, allowIncomplete: false, install: ${lit(game ?? gamePath(repo))} }); await w3.workspace.open(${lit(proj)}); })()`, { timeout: 300000 });
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(proj)}`));
    for (const t of TABS) await page.evaluate(`w3.editors.open(${lit(t)}, "w3.textEditor")`);
    await until("the two tabs", () => page.evaluate(`${lit(TABS)}.every((t) => w3.editors.openPaths().includes(t))`), 30000);
    await page.evaluate(`(async () => {
      window.__weErrors = [];
      window.__weKeptError = w3.window.showError;
      w3.window.showError = (m, ...rest) => { window.__weErrors.push(String(m)); return window.__weKeptError(m, ...rest); };
      await w3.settings.set("project.syncOnWorldEditorSave", "ask");
      document.querySelectorAll(".toast").forEach((t) => t.remove());
    })()`);
    const err = await page.evaluate(`w3.commands.execute("w3.project.openInWorldEditor").then(() => null, (e) => String(e))`, { timeout: 300000 });
    if (err) return fail(`Open in World Editor: ${err}`);
    if (await mark() !== "● World Editor") fail(`with the editor starting the status bar shows ${lit(await mark())}`);
    const started = await until("we-launch started the editor", () => readCtl("started.json") ?? (readCtl("exit.json") ? { gone: readCtl("exit.json") } : null), 15 * 60000);
    if (started.gone) return fail(`we-launch ended before starting the editor: ${lit(started.gone)}`);
    const ready = await until("the editor ready", () => readCtl("ready.json") ?? (readCtl("exit.json") ? { ready: false, gone: readCtl("exit.json") } : null), 10 * 60000);
    if (!ready.ready) return fail(`the editor didn't get ready: ${lit(ready)}`);
    say(`editor ready at ${at()} (${ready.readyMs} ms after its start, "${ready.title}")`);
    if (await mark() !== "● World Editor") fail(`with the editor open the status bar shows ${lit(await mark())}`);

    // A save in the editor: its Ctrl+S writes the edit build itself, which the app watches.
    const QUESTION = "The World Editor saved the map. Sync changes into the project?";
    // The control: opening (the edit build packed, the editor loading it) asked nothing.
    if ((await toasts()).some((t) => t.text === QUESTION)) return fail("the Sync question came before the editor saved (control)");
    const mapBefore = snapshot(join(proj, "map"));
    const sentAt = Date.now();
    const saved = await step("save", 10 * 60000);
    if (!saved.saved) return fail(`the editor's save: ${lit(saved)}`);
    say(`saved at ${at()} (${saved.bytes} bytes, written ${saved.writes?.[0]?.ms ?? "?"} ms after Ctrl+S; answered ${lit(saved.answered)})`);
    const asked = await until("the Sync question", async () => (await toasts()).find((t) => t.text === QUESTION) ?? null, 120000)
      .catch(async () => { fail(`no "Sync changes?" question after the editor's save; toasts: ${lit(await toasts())}`); return null; });
    if (!asked) return;
    say(`the question came ${Date.now() - sentAt} ms after Ctrl+S`);
    await page.evaluate(`(() => { const t = [...document.querySelectorAll(".toast")].find((t) => t.querySelector(".toast-body")?.textContent === ${lit(QUESTION)}); const b = [...t.querySelectorAll(".toast-actions button")].find((b) => b.textContent === "Sync"); b.id = "we-real-sync"; })()`);
    await hands.click("#we-real-sync");
    const done = await until("the sync's answer", async () => {
      const ts = await toasts();
      const other = ts.find((t) => t.asks && t.text !== QUESTION);
      if (other) return { other: other.text };
      return ts.find((t) => /^Project (synced|already up to date)/.test(t.text)) ?? null;
    }, 300000).catch(async () => ({ other: `nothing said; toasts: ${lit(await toasts())}` }));
    if (done.other) return fail(`after Sync: ${done.other}`);
    const mapAfter = snapshot(join(proj, "map"));
    const changed = [...new Set([...mapBefore.keys(), ...mapAfter.keys()])].filter((f) => mapBefore.get(f) !== mapAfter.get(f)).sort();
    say(`sync: "${done.text}" at ${at()}; changed in map/: ${changed.join(", ") || "nothing"}`);
    const updated = Number(/(\d+) files updated/.exec(done.text)?.[1] ?? 0);
    if (!updated) fail(`the editor's save changed nothing in the project ("${done.text}"): the tabs had nothing to come back from`);
    await until("the tabs back", () => page.evaluate(`${lit(TABS)}.every((t) => w3.editors.openPaths().includes(t))`), 60000)
      .catch(async () => fail(`after the sync the tabs are ${lit(await page.evaluate(`w3.editors.openPaths()`))}, not ${lit(TABS)}`));

    // The editor closed: the mark ends.
    const closed = await step("close", 5 * 60000);
    if (!closed.closed) fail(`the editor's close: ${lit(closed)}`);
    const closedAt = Date.now();
    const exit = await until("we-launch's end", () => readCtl("exit.json"), 120000).catch(() => null);
    if (!exit) fail("we-launch didn't end after the editor closed");
    else say(`we-launch ended ${Date.now() - closedAt} ms after the close (${lit(exit)})`);
    await until("the mark gone", async () => (await mark()) === "", 30000)
      .catch(async () => fail(`after the editor closed the status bar still shows ${lit(await mark())}`));
    say(`the mark went ${Date.now() - closedAt} ms after the close`);
    const errors = await page.evaluate(`window.__weErrors`);
    if (errors.length) fail(`errors shown: ${lit(errors)}`);
  } finally {
    // Nothing of the editor stays: an editor still running is killed (we-launch's kill step, else its process ended).
    const started = readCtl("started.json");
    if (started && !readCtl("exit.json")) {
      const n = ++sent;
      writeFileSync(join(ctl, `.cmd-${n}.tmp`), JSON.stringify({ step: "kill" }));
      renameSync(join(ctl, `.cmd-${n}.tmp`), join(ctl, `cmd-${n}.json`));
      const gone = await until("we-launch's end after the kill", () => readCtl("exit.json"), 60000).catch(() => null);
      if (!gone) try { process.kill(started.pid, "SIGTERM"); } catch { /* gone */ }
      await until("we-launch's end", () => readCtl("exit.json"), 60000).catch(() => fail(`we-launch (pid ${started.pid}) didn't end`));
    }
    await page.evaluate(`(async () => {
      if (window.__weKeptError) w3.window.showError = window.__weKeptError;
      await w3.settings.set("project.syncOnWorldEditorSave", ${lit(before.sync)} ?? undefined);
      document.querySelectorAll(".toast").forEach((t) => t.remove());
      await w3.editors.closeAll();
    })()`).catch(() => {});
  }
}

export { aiClientSetup, fastGameTransfer, gameReadsOnce, testMapWithoutGame, worldEditorReal, worldEditorSync };
