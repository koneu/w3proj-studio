// The app smoke test's checks of the terrain viewer: cameras, view modes and commands, toolbars, weather, and the editing by hand.
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { cli, closeTerrainSettings, countFrames, editTriggerTree, existsSync, fixtureTriggerData, framesDrawn, game, Hands, hash,
  heightKit, join, limits, lit, mapFileExists, mapFileThere, mapPicture, mcpTool, meanColour, mkdirSync, NEW_MAPS,
  openTerrainSettings, pixelsApart, plainGridView, readDiskFile, readFileSync, readMapFile, readMapJson, readTriggerTree,
  relative, resetViewSettings, resolve, restoreWindow, retype, rmSync, run, settled, settledMapPicture, sleep, soon, spawnSync,
  unfold, until, walk, work, writeFileSync } from "../app-smoke.mjs";
import { createHash } from "node:crypto";
import { utimesSync } from "node:fs";
import { processesBelow } from "../webdriver.mjs";
import { constants as zlibConstants, crc32, deflateSync } from "node:zlib";

/** set_sky and set_weather: the w3i and w3r after a save, one undo step each, names refused with the choices. */
async function atmosphereTools(page, found) {
  try {
  const fail = (what) => found.push(`sky and weather tools: ${what}`);
  // A smoke run is silent (W3PROJ_MUTE, lib/audio/mute.ts): the weather's ambient sound, the sound previews and every
  // other element the app makes are muted, and still play. The weather sound's own list (`playing()`) is a unit test.
  const audio = await page.evaluate(`(async () => { await window.w3Audio.ready; const a = window.w3Audio.make("data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA="); return { flag: window.w3Audio.muted(), made: a.muted, live: window.w3Audio.live().filter((x) => !x.muted).length }; })()`);
  if (!audio.flag || !audio.made || audio.live) fail(`the smoke app isn't muted: ${JSON.stringify(audio)}`);
  const tool = mcpTool(page);
  const folder = join(work, "atmosphere");
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await tool("new_map", { name: "Atmosphere", width: 64, height: 64, folder });
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
  const root = await page.evaluate(`w3.workspace.project()?.root`);
  const read = (name) => JSON.parse(readMapFile(join(root, "map", name), "utf8"));
  await tool("save_project");
  const w3i0 = read("war3map.w3i.json"), edits = () => tool("list_edits").then((t) => JSON.parse(t).length);
  const n0 = await edits();
  const sky = await tool("set_sky", { lightEnvironment: "A", fogStyle: "Exponential 1", fogEnd: 7000, fogColor: "#ff0000", waterTint: [0, 255, 0], overSky: 1 }).catch((e) => { fail(`set_sky: ${e.message}`); return undefined; });
  if (sky === undefined) return;
  if (!/light environment/.test(sky) || !/terrain fog: off/.test(sky)) fail(`the reply doesn't list the changes: ${sky}`);
  if (await edits() !== n0 + 1) fail("set_sky wasn't one edit");
  await tool("save_project");
  const w3i = read("war3map.w3i.json");
  if (w3i.lightEnvironment !== "A" || w3i.fog.style !== 1 || w3i.fog.end !== 7000 || JSON.stringify(w3i.fog.color.slice(0, 3)) !== "[0,0,255]" || JSON.stringify(w3i.waterTint.slice(0, 3)) !== "[0,255,0]") fail(`war3map.w3i after set_sky: ${lit({ l: w3i.lightEnvironment, f: w3i.fog, t: w3i.waterTint })}`);
  if ((w3i.flags & 0x12000) !== 0x12000) fail(`fog and tint flags not on: ${w3i.flags}`);
  // overSky is Draw Fog Over Sky, the terrain fog's sixth word (w3i.json drawOverSky; Height Start is the first).
  if (w3i.terrainFog?.drawOverSky !== 1 || w3i.terrainFog?.heightStart !== 0) fail(`set_sky overSky 1: terrain fog ${lit(w3i.terrainFog)}`);
  const refused = await tool("set_sky", { lightEnvironment: "Nowhere Land" }).then(() => "not refused", (e) => e.message);
  if (!/Choices: .*Ashenvale/.test(refused)) fail(`an unknown light environment wasn't refused with the choices: ${refused.slice(0, 300)}`);
  // A fog value war3map.w3i's float can't hold is refused with why, and is no edit (atmosphere.ts).
  const editsPast = await edits();
  const pastFog = await tool("set_sky", { fogStart: 1e39 }).then(() => "not refused", (e) => e.message);
  if (!pastFog.includes("fogStart must be a number from -3.4e38 to 3.4e38")) fail(`set_sky fogStart 1e39 wasn't refused with why: ${pastFog}`);
  if (await edits() !== editsPast) fail("the refused set_sky made an edit");
  await tool("undo_last_edit");
  await tool("save_project");
  const back = read("war3map.w3i.json");
  if (JSON.stringify(back) !== JSON.stringify(w3i0)) fail(`one undo didn't restore war3map.w3i: ${lit(Object.keys(back).filter((k) => JSON.stringify(back[k]) !== JSON.stringify(w3i0[k])).map((k) => [k, back[k], w3i0[k]]))}`);
  // The World Editor's other fog styles (Height 3, New Exponential 1 and 2: 4 and 5), by name or number.
  for (const [fogStyle, want] of [["Height", 3], ["New Exponential 2", 5], ["4", 4]]) {
    await tool("set_sky", { fogStyle }).catch((e) => fail(`set_sky fogStyle ${fogStyle}: ${e.message}`));
    await tool("save_project");
    if (read("war3map.w3i.json").fog.style !== want) fail(`set_sky fogStyle ${fogStyle} saved fog.style ${read("war3map.w3i.json").fog.style}, not ${want}`);
  }
  const badStyle = await tool("set_sky", { fogStyle: "6" }).then(() => "not refused", (e) => e.message);
  if (!/Choices: .*5 = New Exponential 2/.test(badStyle)) fail(`set_sky fogStyle 6 wasn't refused with the six styles: ${badStyle}`);

  // The sky model is the map's own: war3mapExtra.txt's SkyModel (Map Properties > Prefs > Sky Display), one edit, undone
  // in one step; with a fog change in the same call it is one edit of both files.
  {
    const extraFile = join(root, "map", "war3mapExtra.txt");
    const extraText = () => (existsSync(extraFile) ? readMapFile(extraFile, "utf8") : "");
    const n1 = await edits();
    const reply = await tool("set_sky", { sky: "Felwood Sky", fogEnd: 6500 }).catch((e) => { fail(`set_sky sky: ${e.message}`); return ""; });
    if (!/SkyModel/.test(reply)) fail(`set_sky sky: the reply doesn't list the sky model: ${reply}`);
    if (await edits() !== n1 + 1) fail("set_sky with a sky and a fog change wasn't one edit");
    await tool("save_project");
    if (!/^SkyModel=2$/m.test(extraText())) fail(`war3mapExtra.txt after set_sky sky: ${lit(extraText())}`);
    if (read("war3map.w3i.json").fog.end !== 6500) fail("set_sky sky with fogEnd didn't change the w3i too");
    await tool("undo_last_edit");
    await tool("save_project");
    if (/SkyModel/.test(extraText())) fail(`one undo didn't take SkyModel back: ${lit(extraText())}`);
    // "none" with no SkyModel there is no change, and no edit.
    const n2 = await edits();
    await tool("set_sky", { sky: "none" }).catch((e) => fail(`set_sky sky none: ${e.message}`));
    if (await edits() !== n2) fail("set_sky sky none on a map without a SkyModel made an edit");
  }

  // Weather: global, then a region's.
  await tool("set_weather", { effect: "RAlr" });
  await tool("add_region", { name: "Storm", left: -512, bottom: -512, right: 512, top: 512 });
  await tool("set_weather", { region: "Storm", effect: "Lordaeron Rain (Heavy)" }).catch((e) => fail(`set_weather for a region: ${e.message}`));
  await tool("save_project");
  if (read("war3map.w3i.json").weather !== "RAlr") fail(`the global weather is ${read("war3map.w3i.json").weather}, not RAlr`);
  const storm = read("war3map.w3r.json").regions.find((r) => r.name === "Storm");
  if (storm?.weather !== "RLhr") fail(`the region's weather is ${storm?.weather}, not RLhr`);
  if (!/"weather":\s*"RLhr"/.test(await tool("list_regions"))) fail("list_regions doesn't show the weather");
  await tool("set_weather", { region: "Storm", effect: "none" });
  await tool("undo_last_edit");
  await tool("save_project");
  if (read("war3map.w3r.json").regions.find((r) => r.name === "Storm")?.weather !== "RLhr") fail("undo didn't bring back the region's weather");
  await tool("set_weather", { effect: "none" });
  await tool("save_project");
  if (read("war3map.w3i.json").weather !== "0x00000000") fail("none didn't clear the global weather");
  if (await tool("set_weather", { region: "Nowhere", effect: "RAlr" }).then(() => true, (e) => !/no region/i.test(e.message))) fail("an unknown region wasn't refused");
  if (await tool("set_weather", { effect: "Snowstorm of doom" }).then(() => true, (e) => !/Choices: /.test(e.message))) fail("an unknown weather wasn't refused with the choices");
  // A region edge war3map.w3r's float can't hold is refused with why, and is no edit (lib/terrain/regions.ts).
  const regionsBefore = readMapFile(join(root, "map", "war3map.w3r.json"), "utf8"), editsBefore = await edits();
  const past = await tool("add_region", { name: "Huge", left: 0, bottom: 0, right: 1e39, top: 512 }).then(() => "added", (e) => e.message);
  if (!/32-bit float/.test(past)) fail(`add_region with right 1e39 wasn't refused with why: ${past}`);
  if (await edits() !== editsBefore) fail("the refused add_region made an edit");
  // A region outside the map is refused too, wholly or across an edge (regionBoxProblem, we-drive 2026-11-16: the editor makes none).
  for (const box of [{ left: 1e6, bottom: 0, right: 2e6, top: 512 }, { left: 0, bottom: 0, right: 1e6, top: 512 }]) {
    const out = await tool("add_region", { name: "Outside", ...box }).then(() => "added", (e) => e.message);
    if (!/inside the map/.test(out)) fail(`add_region ${lit(box)} wasn't refused for the map: ${out}`);
  }
  if (await edits() !== editsBefore) fail("the add_region outside the map made an edit");
  await tool("save_project");
  if (readMapFile(join(root, "map", "war3map.w3r.json"), "utf8") !== regionsBefore) fail("the refused add_region changed war3map.w3r.json");
  // The same on the Regions tab: Storm's Right edge typed as 1e39 is refused with why, the field marked, no edit.
  await page.evaluate(`[...document.querySelectorAll(".terrain-tab")].find((b) => b.textContent === "Regions").click()`);
  await until("the Regions tab", () => page.evaluate(`document.querySelector(".terrain-tab.on")?.textContent === "Regions"`), 5000);
  await until("Storm in the region list", () => page.evaluate(`(() => { const s = [...document.querySelectorAll(".terrain-group-tools select")].find((x) => [...x.options].some((o) => o.textContent === "Storm"));
    if (!s) return false; s.value = [...s.options].find((o) => o.textContent === "Storm").value; s.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`), 10000);
  await settled(page);
  await page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);
  const typed = await page.evaluate(`(() => { const i = document.querySelector(".terrain-region-right"); if (!i) return "no Right field"; i.value = "1e39"; i.dispatchEvent(new Event("change", { bubbles: true })); return i.classList.contains("invalid") ? "marked" : "not marked"; })()`);
  await settled(page);
  const said = await page.evaluate(`[...document.querySelectorAll(".notification, .toast")].map((e) => e.textContent).join(" | ")`);
  if (typed !== "marked" || !/Not changed: Right must be a number/.test(said)) fail(`Right typed as 1e39 on the Regions tab: ${typed}, said "${said}"`);
  const outside = await page.evaluate(`(() => { const i = document.querySelector(".terrain-region-right"); i.classList.remove("invalid"); i.value = "1000000"; i.dispatchEvent(new Event("change", { bubbles: true })); return i.classList.contains("invalid") ? "marked" : "not marked"; })()`);
  await settled(page);
  const saidOut = await page.evaluate(`[...document.querySelectorAll(".notification, .toast")].map((e) => e.textContent).join(" | ")`);
  if (outside !== "marked" || !/Not changed: Right: a region must lie inside the map/.test(saidOut)) fail(`Right typed past the map on the Regions tab: ${outside}, said "${saidOut}"`);
  if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`)) fail("the refused Right edge left unsaved changes");
  await tool("save_project");
  if (readMapFile(join(root, "map", "war3map.w3r.json"), "utf8") !== regionsBefore) fail("the refused Right edge changed war3map.w3r.json");
  for (let i = 0; i < 4; i++) await tool("undo_last_edit");
  await tool("save_project");
  if (read("war3map.w3i.json").weather !== "0x00000000" || (mapFileExists(join(root, "map", "war3map.w3r.json")) ? read("war3map.w3r.json").regions.length > 0 : true)) fail("the undos didn't bring back the map as it was");
  } finally {
    await restoreWindow(page);
  }
}

/** HD weather (lib/model/popcorn/weather.ts): on a new HD map with Lordaeron Rain (Light, Splash), RLls, the terrain
 *  view runs the weather model's PopcornFX effect, whose drops splash rings on the ground (the effect's
 *  CleanwaveBlur picture: a ring is drawn only for a drop that hit the terrain); in Classic no PopcornFX weather runs
 *  (the row's particles show; the control). */
async function hdWeather(page, found) {
  const fail = (what) => found.push(`HD weather: ${what}`);
  if (!game) return fail("needs W3PROJ_GAME");
  const userMode = await page.evaluate(`w3.settings.inspect("game.graphicsMode").user ?? null`);
  try {
    await page.evaluate(`w3.settings.set("game.graphicsMode", "hd")`);
    const tool = mcpTool(page);
    const folder = join(work, "hdweather");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
    await tool("new_map", { name: "Rain", width: 32, height: 32, folder, baseTile: "Lgrs" });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    const state = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state()?.weatherDrawn ?? null)()`);
    let last = await state();
    if (!last || last.running !== 0) fail(`a map without weather runs PopcornFX weather: ${lit(last)}`);
    await tool("set_weather", { effect: "RLls" });
    const rings = (s) => Object.entries(s?.pictures ?? {}).filter(([name]) => /CleanwaveBlur/i.test(name)).reduce((n, [, q]) => n + q, 0);
    await until("splash rings of the HD rain", async () => { await settled(page); last = await state(); return !!last && last.running >= 1 && last.particles > 0 && rings(last) > 0; }, 60000)
      .catch(() => fail(`RLls on an HD map: ${lit(last)} drawn`));
    console.log(`  HD weather: ${last?.running} on, ${last?.particles} particles, ${rings(last)} splash rings`);
    await page.evaluate(`w3.settings.set("game.graphicsMode", "sd")`);
    await until("the terrain view in Classic", async () => { await settled(page); last = await state(); return !!last && last.running === 0 && last.quads === 0; }, 60000)
      .catch(() => fail(`Classic runs PopcornFX weather: ${lit(last)}`));
  } finally {
    await page.evaluate(`w3.settings.set("game.graphicsMode", ${userMode === null ? "undefined" : lit(userMode)})`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The map's fog over what the terrain view draws, on a new HD map of Lordaeron grass with a magenta Linear fog (500 to
 *  3000), the Lordaeron Summer Sky, Lordaeron Rain and torches a near and a far one: Draw Fog Over Sky turns the sky
 *  to the fog's colour (off: the sky's own, the control; the sky's layers are all flagged Unfogged, which the fog
 *  over the sky overrides), the terrain fog block's Max Opacity 0.5 lets 0.243 of that fog over it (HD mixes in linear
 *  light), and the torches' fire and the rain, taken away by the Effects and Weather boxes, change a window around the
 *  far torch far less with the fog than without it, around the near one hardly less. */
async function fogOverSkyAndParticles(page, found) {
  const fail = (what) => found.push(`fog over sky and particles: ${what}`);
  if (!game) return fail("needs W3PROJ_GAME");
  const userMode = await page.evaluate(`w3.settings.inspect("game.graphicsMode").user ?? null`);
  const userFog = await page.evaluate(`w3.settings.inspect("terrain.fog").user ?? null`);
  try {
    await page.evaluate(`w3.settings.set("game.graphicsMode", "hd")`);
    await page.evaluate(`w3.settings.set("terrain.fog", true, "user")`);
    const tool = mcpTool(page);
    const folder = join(work, "fogsky");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
    await tool("new_map", { name: "FogSky", width: 32, height: 32, folder, baseTile: "Lgrs" });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    await tool("set_weather", { effect: "RLls" });
    await tool("place_objects", { objects: [{ id: "LOth", x: 0, y: -200 }, { id: "LOth", x: 0, y: 1500 }], ignoreRoom: true });
    await page.evaluate(`(async () => { const s = await w3.services.get("w3.terrain"); window.__fogEd = null; s.registerToolGroup({ id: "smoke-fog", title: "SmokeFog", order: 996, create: (ed) => { window.__fogEd = ed; return { toolbar: document.createElement("div") }; } }); })()`);
    /** The view opened again (it reads the map's fog and sky then), looking along y at the torches from low down. */
    const reopen = async () => {
      await page.evaluate(`window.__fogEd = null; w3.editors.closeAll().then(() => w3.editors.open("map/war3map.w3e.txt"))`);
      await until("the terrain view", () => page.evaluate(`!!window.__fogEd && !!document.querySelector(".model-stage canvas")`), 60000);
      await page.evaluate(`(() => { const ed = window.__fogEd; ed.lookAt(0, 650); ed.setView({ target: ed.view().target, yaw: -Math.PI / 2, pitch: 0.38, distance: 1800 }); })()`);
      await settled(page);
    };
    const shot = () => settledMapPicture(page);
    const set = (args) => tool("set_sky", args);
    await set({ sky: "Lordaeron Summer Sky", fogStyle: "Linear", fogStart: 500, fogEnd: 3000, fogColor: "#ff00ff", useFog: true, overSky: 1 });
    await reopen();
    const top = [0, 0, 1, 0.08], skyBox = [0.1, 0.12, 0.9, 0.2];
    const over = await meanColour(page, await shot(), top);
    if (over[0] < 245 || over[1] > 10 || over[2] < 245) fail(`with Draw Fog Over Sky on the sky is ${lit(over)}, not the fog's 255, 0, 255`);
    await set({ overSky: 0 });
    await reopen();
    const clear = await meanColour(page, await shot(), top);
    if (clear[1] < 100 || Math.hypot(clear[0] - 255, clear[1], clear[2] - 255) < 100) fail(`with Draw Fog Over Sky off the sky is ${lit(clear)}: fogged all the same`);
    // Max Opacity 0.5 (the terrain fog block of the 3.0 map format) over the sky: the sky's colour and 0.243 of the way to the fog's.
    await set({ overSky: 1 });
    await page.evaluate(`(async () => { const t = JSON.parse(await w3.workspace.readText("map/war3map.w3i.json")); t.terrainFog = { ...(t.terrainFog ?? {}), maxOpacity: 0.5 }; await w3.workspace.writeText("map/war3map.w3i.json", JSON.stringify(t, null, 2)); })()`);
    await reopen();
    const capped = await meanColour(page, await shot(), top);
    const share = (capped[0] - clear[0]) / (255 - clear[0]);
    if (Math.abs(share - 0.243) > 0.08 || capped[0] > 230) fail(`Max Opacity 0.5 over the sky mixes ${share.toFixed(3)} of the fog in (${lit(capped)} from ${lit(clear)}), not about 0.243`);
    console.log(`  fog over sky: ${lit(over.map(Math.round))} on, ${lit(clear.map(Math.round))} off, ${lit(capped.map(Math.round))} at Max Opacity 0.5 (${share.toFixed(3)} of the fog)`);

    // The fire and the rain: a window around each torch's flame, with and without the Effects and Weather boxes.
    await set({ overSky: 1 });
    await page.evaluate(`(async () => { const t = JSON.parse(await w3.workspace.readText("map/war3map.w3i.json")); t.terrainFog = { ...(t.terrainFog ?? {}), maxOpacity: 1 }; await w3.workspace.writeText("map/war3map.w3i.json", JSON.stringify(t, null, 2)); })()`);
    await reopen();
    const windows = await page.evaluate(`(() => { const ed = window.__fogEd, r = document.querySelector(".model-stage canvas").getBoundingClientRect();
      return [-200, 1500].map((y) => { const p = ed.project([0, y, 90]); return p && [(p[0] - r.left) / r.width, (p[1] - r.top) / r.height]; }); })()`);
    if (windows.some((w) => !w || w[0] < 0 || w[0] > 1 || w[1] < 0 || w[1] > 1)) return fail(`a torch is out of the picture: ${lit(windows)}`);
    const around = ([x, y]) => [x - 0.03, y - 0.05, x + 0.03, y + 0.05];
    const run = (id) => page.evaluate(`w3.commands.execute(${lit(id)}).then(() => null, (e) => String(e))`);
    const turn = async (command) => { const err = await run(command); if (err) fail(`${command}: ${err}`); await settled(page); };
    const pair = async (fogOn) => {
      await page.evaluate(`w3.settings.set("terrain.fog", ${fogOn}, "user")`);
      await settled(page);
      const withFx = await shot();
      await turn("w3.terrain.toggleEffects");
      await turn("w3.terrain.toggleWeather");
      const without = await shot();
      await turn("w3.terrain.toggleEffects");
      await turn("w3.terrain.toggleWeather");
      const out = [];
      for (const w of windows) {
        const [a, b] = [await meanColour(page, withFx, around(w)), await meanColour(page, without, around(w))];
        out.push(Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]));
      }
      return out;
    };
    const clearFx = await pair(false);
    const fogFx = await pair(true);
    console.log(`  fog over particles: near torch ${clearFx[0].toFixed(1)} → ${fogFx[0].toFixed(1)}, far torch ${clearFx[1].toFixed(1)} → ${fogFx[1].toFixed(1)} (effects on against off, fog off → on)`);
    if (clearFx[0] < 6 || clearFx[1] < 3) fail(`the torches' fire changes the windows by only ${lit(clearFx)} without fog (control)`);
    if (fogFx[1] > clearFx[1] * 0.4) fail(`the far torch's fire keeps ${fogFx[1].toFixed(1)} of ${clearFx[1].toFixed(1)} inside the fog`);
    if (fogFx[0] < clearFx[0] * 0.4) fail(`the near torch's fire keeps only ${fogFx[0].toFixed(1)} of ${clearFx[0].toFixed(1)} in the fog`);
  } finally {
    await page.evaluate(`w3.settings.set("game.graphicsMode", ${userMode === null ? "undefined" : lit(userMode)})`).catch(() => {});
    await page.evaluate(`w3.settings.set("terrain.fog", ${userFog === null ? "undefined" : lit(userFog)}, "user")`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Three things of the terrain viewer that only the real app shows:
 *  - the Camera Objects layer draws a camera made in the Cameras tab before it is saved (the layer against itself off,
 *    and the file on disk still without it, show it's the unsaved one);
 *  - terrain_screenshot, in a project with two terrain files, takes the tab in front and doesn't switch to the other,
 *    and pictures the other behind it without bringing it to the front;
 *  - a click on an object without a model (drawn as the World Editor's checkered cube) selects it, as a selection box does. */
async function terrainSelectCameras(page, found) {
  try {
  const fail = (what) => found.push(`terrain select and cameras: ${what}`);
  const k = await heightKit(page, "SelectCameras");
  const TXT = "map/war3map.w3e.txt", BIN = "binary/war3map.w3e";
  const active = () => page.evaluate(`w3.editors.activePath()`);
  const cameras = () => k.read("war3map.w3c.json").cameras ?? [];

  // View Selection, as the World Editor's Cycle Main View (we-drive 2026-11-12, verification round 3 2026-11-13): each
  // press pans to one of the selected objects and keeps the camera's distance and angles, goes through the selection
  // west to east (the doodads are placed east one first) and round again; Previous goes back, round the other way.
  await k.tool("place_objects", { objects: [{ id: "LTlt", x: -512, y: 0 }, { id: "LTlt", x: -1024, y: -512 }], ignoreRoom: true });
  await k.tab("Select");
  await k.look(0, -768);
  await k.focusMap();
  await k.hands.key("a", "KeyA", 65, 2);
  await settled(page);
  const camera = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state().camera ?? null)()`);
  const from = await camera(), looks = [];
  // Ctrl+A selects the start location too (as the World Editor's does): three stops, the fourth press back at the first,
  // Previous from there to the third.
  for (const id of ["w3.terrain.viewSelection", "w3.terrain.viewSelection", "w3.terrain.viewSelection", "w3.terrain.viewSelection", "w3.terrain.viewSelectionPrevious"]) {
    const err = await k.run(id);
    if (err) fail(`${id}: ${err}`);
    looks.push(await camera());
  }
  const spot = (c) => c ? c.target.slice(0, 2).map(Math.round).join(",") : "none";
  const spots = looks.map(spot);
  const xs = looks.slice(0, 3).map((c) => c?.target[0] ?? NaN);
  if (new Set(spots.slice(0, 3)).size !== 3 || !["-512,0", "-1024,-512"].every((s) => spots.slice(0, 3).includes(s))) fail(`View Selection three times didn't go to the two doodads and the start location in turn: ${spots.join(" | ")}`);
  else if (!(xs[0] < xs[1] && xs[1] < xs[2])) fail(`View Selection didn't go west to east: ${spots.join(" | ")}`);
  else if (spots[3] !== spots[0] || spots[4] !== spots[2]) fail(`View Selection didn't go round to the first after the last, or Previous didn't go round back: ${spots.join(" | ")}`);
  const moved = looks.filter((c) => !c || ["distance", "yaw", "pitch", "fov"].some((key) => Math.abs(c[key] - from[key]) > 1e-6));
  if (moved.length) fail(`View Selection changed the camera's distance or angles: from ${lit(from)} to ${lit(moved[0])}`);
  // By key, as the World Editor's ~ (the key left of 1) and Shift+~: the US characters typed, then the German ^ (a dead
  // key: key "Dead", code "Backquote") and its Shift+^ "°" as the webview gives them. From the third stop (Previous
  // went round to it) the next key goes round to the first, the previous one back to the third, at the same distance.
  const byKey = [
    ["`", () => k.hands.chord("`")],
    ["Shift+`", () => k.hands.chord("Shift+`")],
    ["German ^", () => page.evaluate(`document.querySelector(".model-stage canvas").dispatchEvent(new KeyboardEvent("keydown", { key: "Dead", code: "Backquote", bubbles: true, cancelable: true }))`)],
    ["German Shift+^", () => page.evaluate(`document.querySelector(".model-stage canvas").dispatchEvent(new KeyboardEvent("keydown", { key: "°", code: "Backquote", shiftKey: true, bubbles: true, cancelable: true }))`)],
    // Layouts whose key left of 1 gives another character (French ²; UK Shift+¬): bound by its place, matched by event.code.
    ["French ²", () => page.evaluate(`document.querySelector(".model-stage canvas").dispatchEvent(new KeyboardEvent("keydown", { key: "\u00b2", code: "Backquote", bubbles: true, cancelable: true }))`)],
    ["UK Shift+¬", () => page.evaluate(`document.querySelector(".model-stage canvas").dispatchEvent(new KeyboardEvent("keydown", { key: "\u00ac", code: "Backquote", shiftKey: true, bubbles: true, cancelable: true }))`)],
  ];
  for (const [i, [what, press]] of byKey.entries()) {
    await k.focusMap();
    await press();
    await settled(page);
    const c = await camera(), want = spots[i % 2 ? 2 : 0];
    if (spot(c) !== want) fail(`${what} in the terrain view didn't pan to ${want}: it looks at ${spot(c)}`);
    else if (Math.abs(c.distance - from.distance) > 1e-6) fail(`${what} changed the distance: ${from.distance} to ${c.distance}`);
  }
  await k.hands.key("Escape", "Escape", 27);

  // Cameras: a still picture (no water, no animation), the plain view against itself first.
  await page.evaluate(`w3.settings.set("terrain.animate", false)`);
  await page.evaluate(`[...document.querySelectorAll(".model-toggle")].filter((l) => ["Water", "Effects"].includes(l.textContent.trim()) && l.querySelector("input").checked).forEach((l) => l.querySelector("input").click())`);
  await k.tab("Select");
  await k.look(0, 0);
  await k.clearToasts();
  // (mapPicture waits for the app at rest: the view's models and textures loaded, a frame drawn.)
  await mapPicture(page);
  const plain = await mapPicture(page), noise = await pixelsApart(page, plain, await mapPicture(page));
  if (noise > 200) fail(`the same view gave two pictures ${noise} pixels apart`);
  if (cameras().length) fail(`a new map has ${cameras().length} cameras`);
  await k.tab("Cameras");
  await page.evaluate(`[...document.querySelectorAll(".terrain-group-tools button")].find((b) => b.textContent === "Create from view").click()`);
  await settled(page);
  // Back on Select, the Cameras tab draws nothing of its own: what shows is the layer.
  await k.tab("Select");
  const err = await k.run("w3.terrain.toggleCameraObjects");
  if (err) fail(`Toggle Camera Objects: ${err}`);
  const shown = await pixelsApart(page, plain, await mapPicture(page));
  // As the World Editor's: a solid marker per camera (an arrow from a small camera model), not a picture on the ground.
  const marks = async () => (await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state().shapes ?? null)()`))?.cameras ?? 0;
  const markCorners = await marks();
  if (!markCorners) fail("the Camera Objects layer draws no camera marker");
  await k.run("w3.terrain.toggleCameraObjects");
  await settled(page);
  if (await marks()) fail("the Camera Objects layer switched off leaves its camera markers drawn");
  if (cameras().length) fail("the camera was saved before the picture, so the picture proves nothing");
  else if (shown < 150 + noise) fail(`the Camera Objects layer doesn't show the unsaved camera (${shown} pixels changed, noise ${noise})`);
  // On the Cameras tab, which draws the cameras itself, the layer adds nothing: else its picture of a camera being
  // dragged there stays behind until the drag ends (it follows finished edits only).
  await k.run("w3.terrain.toggleCameraObjects");
  await k.tab("Cameras");
  const tabWithLayer = await mapPicture(page);
  if (await marks()) fail("on the Cameras tab, the Camera Objects layer's markers stay drawn over the tab's own cameras");
  // The tab's own: the World Editor's camera mode, a camera model each and a green circle round the selected one's
  // target (the camera made from the view is selected).
  const drawn = () => page.evaluate(`(async () => { const s = (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state(); return s ? { shapes: s.shapes.tab ?? 0, rings: s.rings.tab ?? 0 } : null; })()`);
  const onTab = await drawn();
  if (!onTab?.shapes || onTab.shapes !== markCorners) fail(`the Cameras tab doesn't draw the camera's model as the layer does: ${onTab?.shapes} corners, the layer's ${markCorners}`);
  if (onTab?.rings !== 1) fail(`the Cameras tab draws ${onTab?.rings} circles for the one camera selected`);
  // The preview through a camera has its roll and near clipping: typed into the fields, the view takes them; the field
  // left, the view is the editor's again.
  const typeField = (label, value, event) => page.evaluate(`(() => { const l = [...document.querySelectorAll(".terrain-camera-field")].find((x) => x.textContent.startsWith(${lit(label)})); const i = l?.querySelector("input"); if (!i) return false;
    if (${lit(event)} === "blur") { i.dispatchEvent(new Event("blur")); return true; } i.value = ${lit(value)}; i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`);
  if (!(await typeField("Roll", "30", "input"))) fail("the camera's Roll field isn't on the Cameras tab");
  else {
    const rolled = await camera();
    if (Math.abs(rolled?.roll - (30 * Math.PI) / 180) > 1e-4) fail(`the preview of a camera of roll 30 shows roll ${rolled?.roll}`);
    await typeField("Roll", "", "blur");
    if (!(await typeField("Near", "123", "input"))) fail("the camera's Near field isn't on the Cameras tab");
    else if ((await camera())?.nearZ !== 123) fail(`the preview of a camera of near 123 shows near ${(await camera())?.nearZ}`);
    await typeField("Near", "", "blur");
    const level = await camera();
    if (level?.roll !== 0 || level?.nearZ !== null) fail(`after the field was left the view keeps roll ${level?.roll}, near ${level?.nearZ}`);
  }
  await k.tab("Select");
  if ((await drawn())?.shapes || (await drawn())?.rings) fail(`the Select tab keeps the Cameras tab's models or circle: ${lit(await drawn())}`);
  // As the World Editor's camera mode: with Camera Objects off the tab shows the green circle but no camera models; the
  // layer toggled on again brings them back, once.
  await k.run("w3.terrain.toggleCameraObjects");
  await k.tab("Cameras");
  const noModels = await drawn();
  if (noModels?.shapes || noModels?.rings !== 1) fail(`on the Cameras tab with Camera Objects off: ${noModels?.shapes} model corners (want 0), ${noModels?.rings} circles (want 1)`);
  await k.run("w3.terrain.toggleCameraObjects");
  await settled(page);
  if ((await drawn())?.shapes !== markCorners) fail(`on the Cameras tab, Camera Objects turned on again draws ${(await drawn())?.shapes} corners, not ${markCorners}`);
  if (await marks()) fail("on the Cameras tab, the Camera Objects layer draws the cameras a second time");
  // The circle: in the picture, and gone with the selection (Escape).
  await k.focusMap();
  await k.hands.key("Escape", "Escape", 27);
  await settled(page);
  if ((await drawn())?.rings !== 0) fail("the selected camera's circle stays after Escape took the selection away");
  else {
    const circle = await pixelsApart(page, tabWithLayer, await mapPicture(page));
    if (circle < 100 + noise) fail(`the selected camera's circle doesn't show: ${circle} pixels changed without it (noise ${noise})`);
  }
  await k.tab("Select");
  await k.save();
  if (cameras().length !== 1) fail(`saved, the map has ${cameras().length} cameras`);

  // Two terrain files: the binary one, from the packed map, beside the text one (in a folder of its own: next to the
  // split layout's map/terrain/ a map/war3map.w3e would be a second terrain of the map).
  const map = join(work, "heights", "SelectCameras.w3x");
  const packed = spawnSync(cli, ["pack", k.root, ...fixtureTriggerData(k.root), "-o", map], { encoding: "utf8" });
  const w3e = packed.status === 0 ? spawnSync(cli, ["cat", map, "war3map.w3e"]) : null;
  if (!w3e || w3e.status !== 0 || !w3e.stdout.length) return fail(`no binary war3map.w3e: ${packed.stderr}${w3e?.stderr ?? ""}`);
  mkdirSync(join(k.root, "binary"), { recursive: true });
  writeFileSync(join(k.root, "binary", "war3map.w3e"), w3e.stdout);
  await page.evaluate(`w3.workspace.refresh()`);
  for (const path of [BIN, TXT]) {
    await page.evaluate(`w3.editors.open(${lit(path)}, "w3.terrainViewer")`);
    await until(`the editor of ${path}`, async () => (await active()) === path, 30000);
  }
  await settled(page);
  await k.tool("terrain_screenshot", { maxSize: 64 }).catch((e) => fail(e.message));
  if ((await active()) !== TXT) fail(`terrain_screenshot switched from the text terrain's tab to ${await active()}`);
  // With file: the project's terrain (the binary copy outside map/ isn't one of its terrain files), open behind the
  // tab in front, is pictured where it is: the user's tab stays in front, and the other stays hidden.
  await page.evaluate(`w3.editors.open(${lit(BIN)}, "w3.terrainViewer")`);
  await until(`the editor of ${BIN} in front`, async () => (await active()) === BIN, 30000);
  const onScreen = () => page.evaluate(`[...document.querySelectorAll("canvas")].filter((c) => c.getBoundingClientRect().right > 0 && c.clientWidth > 0).length`);
  const before = await onScreen();
  // (A tab that couldn't be laid out off screen refuses: "isn't visible".)
  await k.tool("terrain_screenshot", { maxSize: 64, file: TXT }).catch((e) => fail(`with file: ${e.message}`));
  if ((await active()) !== BIN) fail(`terrain_screenshot of ${TXT} behind ${BIN} brought ${await active()} to the front`);
  const after = await onScreen();
  if (after !== before) fail(`after the picture of the tab behind, ${after} canvases are on screen, ${before} before`);
  const wrong = await k.tool("terrain_screenshot", { maxSize: 64, file: "map/war3map.j" }).then(() => null, (e) => e.message);
  if (!wrong || !/terrain files/.test(wrong)) fail(`terrain_screenshot of a file that isn't terrain: ${wrong ?? "a picture"}`);
  await page.evaluate(`w3.editors.closeAll()`);
  rmSync(join(k.root, "binary"), { recursive: true });
  await page.evaluate(`w3.workspace.refresh()`);

  // An object without a model: a footman given an id no table knows, written as another tool would.
  await k.tool("place_objects", { objects: [{ id: "hfoo", x: 512, y: 512, player: 1 }], ignoreRoom: true });
  await k.save();
  const units = k.read("war3mapUnits.doo.json");
  for (const u of units.units) if (u.id === "hfoo") { u.id = "Zzzz"; if (u.skinId !== undefined) u.skinId = "Zzzz"; }
  await page.evaluate(`w3.workspace.writeText("map/war3mapUnits.doo.json", ${lit(JSON.stringify(units))})`);
  await page.evaluate(`w3.commands.execute("w3.terrain.open")`);
  await until("the terrain editor", async () => (await active()) === TXT, 20000);
  await k.tab("Select");
  await k.look(512, 512);
  const at = `(() => { const i = document.querySelectorAll(".terrain-sel-triple input"); return i.length >= 2 ? [Number(i[0].value), Number(i[1].value)] : null; })()`;
  const name = `document.querySelector(".terrain-sel-name")?.textContent ?? ""`;
  if (await page.evaluate(at)) fail("something was selected before the click");
  // Clicked until it's selected: the cube is drawn once the reloaded file is in. A click that can't select it never will.
  await until("Zzzz selected by a click on its cube", async () => {
    await k.clickMiddle();
    await settled(page);
    const p = await page.evaluate(at);
    return p && Math.abs(p[0] - 512) <= 32 && Math.abs(p[1] - 512) <= 32 && (await page.evaluate(name)) === "Zzzz";
  }, 20000).catch(async (e) => fail(`${e.message} (the selection: ${lit(await page.evaluate(at))} "${await page.evaluate(name)}")`));
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await page.evaluate(`w3.settings.set("terrain.animate", undefined)`).catch(() => {});
    await page.evaluate(`w3.settings.set("terrain.minimap.panel", undefined, "user")`).catch(() => {});
    await restoreWindow(page);
  }
}

async function viewModes(page, found) {
  try {
  const fail = (what) => found.push(`view modes: ${what}`);
  const k = await heightKit(page, "ViewModes");
  const TXT = "map/war3map.w3e.txt";
  const state = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state() ?? null)()`);
  const key = async (name, code, vk, modifiers = 0) => { await k.focusMap(); await k.hands.key(name, code, vk, modifiers); await settled(page); };
  const CTRL = 2, SHIFT = 8;
  /** The camera's distance for a close look at one object (Ctrl+Up until it is this near). */
  const ZOOMED_IN = 2000;
  // A tree and a lit brazier (LObz: a light reaching 200) west of the start location, a footman east of it, a region north.
  await k.tool("place_objects", { objects: [{ id: "LTlt", x: -384, y: 0 }, { id: "LObz", x: -384, y: -384 }], ignoreRoom: true });
  await k.tool("place_objects", { objects: [{ id: "hfoo", x: 384, y: 0, player: 1 }], ignoreRoom: true });
  await k.save();
  const start = k.units().find((u) => u.id === "sloc");
  if (!start) return fail("the new map has no start location");
  const regions = k.read("war3map.w3r.json");
  regions.regions = [{ left: -256, bottom: 256, right: 256, top: 640, name: "Smoke Region", index: 0, weather: "0x00000000", sound: "", color: { red: 255, green: 60, blue: 60, alpha: 255 }, ...(regions.version >= 7 ? { trailer: [0, 0] } : {}) }];
  await page.evaluate(`w3.workspace.writeText("map/war3map.w3r.json", ${lit(JSON.stringify(regions))})`);
  await page.evaluate(`w3.settings.set("terrain.animate", false)`);
  // The picture to compare with is taken in an editor opened after the placing and the save: the one open before drew
  // the start building of the melee map it was opened on, and placing a player's unit (the footman) ends that (a melee
  // map has no player units), which the open editor doesn't follow; a fresh one reads the map as it is now, as the
  // later ones of this check do. In a full run the timing of that follow-up decided, under --only it went the other way.
  await page.evaluate(`w3.editors.closeAll()`);
  await page.evaluate(`w3.commands.execute("w3.terrain.open")`);
  await until("the terrain editor, opened again", async () => (await page.evaluate(`w3.editors.activePath()`)) === TXT && (await state()) !== null, 20000);
  /** Water and Effects off, by their boxes: the brazier's flames are particles, new ones at random places every frame,
   *  which made two pictures of the same view differ (and the view draw without end). The boxes are greyed in game
   *  view, where a click does nothing: called with game view off, and the state says it took. */
  const stillView = async () => {
    await page.evaluate(`[...document.querySelectorAll(".model-toggle")].filter((l) => ["Water", "Effects"].includes(l.textContent.trim()) && l.querySelector("input").checked).forEach((l) => l.querySelector("input").click())`);
    await until("Water and Effects off", async () => { const v = await state(); return v && !v.water && !v.effects; }, 5000)
      .catch(async () => { const v = await state(); fail(`Water and Effects didn't go off by their boxes: ${lit(v && { water: v.water, effects: v.effects, gameView: v.gameView })}`); });
  };
  await stillView();
  await plainGridView(page);
  await k.tab("Select");
  await k.look(start.position[0], start.position[1] + 128);
  await k.clearToasts();
  await countFrames(page);
  // The pictures compared are taken once the view stands still: on a busy machine a redraw after a key, or the end of a
  // camera move, can come later than a fixed wait (Ctrl+D measured a handful of pixels in a full run now and then).
  let plain = await settledMapPicture(page), noise = await pixelsApart(page, plain, await mapPicture(page));
  if (noise > 200) return fail(`the same view gave two pictures ${noise} pixels apart`);
  const changed = async () => (await pixelsApart(page, plain, await settledMapPicture(page))) - noise;
  // The window isn't reloaded by Ctrl+R in the map: this stays.
  await page.evaluate(`window.__viewModesMark = 1`);

  // Game view by its key: the start location and its town hall go, the badge shows, the boxes grey out.
  await key("v", "KeyV", 86);
  let s = await state();
  await until("game view on", async () => (s = await state())?.gameView, 5000).catch(() => {});
  if (!s?.gameView || s.shown.starts || !s.shown.lighting || !s.shown.fog) fail(`V didn't turn game view on: ${lit(s && { gameView: s.gameView, shown: s.shown })}`);
  if ((await k.setting("terrain.gameView")) !== true) fail("game view isn't kept as the setting terrain.gameView");
  if (!(await page.evaluate(`!document.querySelector(".terrain-gameview-badge")?.hidden`))) fail("no Game View badge over the view");
  if ((await changed()) < 300) fail("game view didn't change the picture (the start location should be gone)");
  if (!(await page.evaluate(`[...document.querySelectorAll(".model-toggle")].find((l) => l.textContent.trim() === "Regions")?.querySelector("input")?.disabled`))) fail("the Regions box can be used in game view");
  // View > Shadows is greyed in game view, as in the World Editor.
  if (!(await page.evaluate(`[...document.querySelectorAll(".model-toggle")].find((l) => l.textContent.trim() === "Shadows")?.querySelector("input")?.disabled`))) fail("the Shadows box can be used in game view");
  // Game view draws shadows with View > Shadows off, as the World Editor's does, and its greyed box shows them on.
  const shadowsBox = () => page.evaluate(`[...document.querySelectorAll(".model-toggle")].find((l) => l.textContent.trim() === "Shadows")?.querySelector("input")?.checked`);
  await page.evaluate(`w3.settings.set("terrain.shadows.visible", false)`);
  await until("the Shadows setting off", async () => (await k.setting("terrain.shadows.visible")) === false, 5000).catch(() => {});
  if (!(await state()).shadowsDrawn || !(await shadowsBox())) fail(`game view with View > Shadows off: shadows drawn ${(await state()).shadowsDrawn}, box ticked ${await shadowsBox()}`);
  const refused = await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands.toggleLayer("regions"))()`);
  if (typeof refused !== "string" || (await state()).regions) fail(`a layer toggle in game view: ${lit(refused)}`);
  // The start location can't be picked where it isn't drawn.
  await k.look(start.position[0], start.position[1]);
  await k.clickMiddle();
  await settled(page);
  if (await page.evaluate(`document.querySelector(".terrain-sel-name")?.textContent === "Start location"`)) fail("the hidden start location was selected by a click");
  // Remembered: the next editor opens in game view.
  await page.evaluate(`w3.editors.closeAll()`);
  await page.evaluate(`w3.commands.execute("w3.terrain.open")`);
  await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)}`), 20000);
  // Its view commands come with its view.
  await until("the new editor's view", async () => (s = await state()) !== null, 20000).catch(() => {});
  if (!s?.gameView || s.shown.starts) fail("a terrain editor opened again isn't in game view");
  await k.tab("Select");
  await k.look(start.position[0], start.position[1] + 128);
  await key("v", "KeyV", 86);
  await until("game view off", async () => (s = await state()) && !s.gameView, 5000).catch(() => {});
  if (s.gameView || !s.shown.starts || (await k.setting("terrain.gameView")) !== false) fail("V again didn't turn game view off");
  if (!(await page.evaluate(`document.querySelector(".terrain-gameview-badge")?.hidden`))) fail("the badge stays after game view");
  // Out of game view View > Shadows counts again (it was left off above), then back to its default.
  if ((await state()).shadowsDrawn || await shadowsBox()) fail(`View > Shadows off after game view: shadows drawn ${(await state()).shadowsDrawn}, box ticked ${await shadowsBox()}`);
  await page.evaluate(`w3.settings.set("terrain.shadows.visible", undefined, "user")`);
  await until("shadows on again", async () => (await state()).shadowsDrawn, 5000).catch(() => fail("View > Shadows back to its default didn't draw shadows"));
  // The new editor's view as the first one's was (its boxes were greyed until now).
  await stillView();
  await plainGridView(page);
  await k.clearToasts();
  if ((await changed()) > 150) fail("after game view the picture isn't the plain one again");
  // A click on the start location selects it (as a box does), and Ctrl+A takes it along with the others.
  await k.look(start.position[0], start.position[1]);
  await k.clickMiddle();
  await settled(page);
  const selName = () => page.evaluate(`document.querySelector(".terrain-sel-name")?.textContent ?? ""`);
  if ((await selName()) !== "Start location") fail(`a click on the start location selected "${await selName()}"`);
  const count = () => page.evaluate(`document.querySelector(".terrain-selection")?.textContent.match(/^(\\d+) objects selected/)?.[1] ?? "0"`);
  await key("a", "KeyA", 65, CTRL);
  const all = Number(await count());
  await key("Escape", "Escape", 27);
  await k.look(start.position[0], start.position[1] + 4000);
  await k.clickMiddle();
  await settled(page);
  if (await selName()) fail(`the selection stayed after a click on empty ground: "${await selName()}"`);
  await k.look(start.position[0], start.position[1] + 128);
  const placedCount = await page.evaluate(`(async () => { const o = (await w3.services.get("w3.terrain")).placedObjects(); return o.units.length + o.doodads.length; })()`);
  if (all !== placedCount) fail(`Ctrl+A selected ${all} objects of ${placedCount} (the start location is one)`);

  /** A View key: the state (against `s`, taken before) changes and the picture by at least `least` pixels. */
  const trial = async (label, field, press, least) => {
    const before = await framesDrawn(page);
    await press();
    // The key's change in the state (a busy machine can take longer than key's pause), and a frame drawn after it.
    let on = await state();
    await until(`${label} in the state`, async () => (on = await state())[field] !== s[field], 5000).catch(() => {});
    if (on[field] === s[field]) fail(`${label} didn't change ${field} (${lit(on[field])})`);
    await until(`a frame after ${label}`, async () => (await framesDrawn(page)) > before, 5000).catch(() => {});
    const diff = await changed();
    if (diff < least) fail(`${label} changed ${diff} pixels`);
    return on;
  };
  s = await state();
  await trial("Ctrl+R", "regions", () => key("r", "KeyR", 82, CTRL), 500);
  if (!(await page.evaluate(`window.__viewModesMark === 1`))) fail("Ctrl+R in the map reloaded the window");
  await key("r", "KeyR", 82, CTRL);
  if ((await changed()) > 150) fail("Ctrl+R twice isn't the plain picture");
  // The Regions tab draws the regions itself, and the Pathing tab the ground pathing: the box and the state say they're
  // shown, and the layer can't be turned off under the tab; back on Select it's the choice again, off or on as it was.
  const toggleUnder = (layer) => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands.toggleLayer(${lit(layer)}))()`);
  for (const [tab, label, layer, before] of [["Regions", "Regions", "regions", false], ["Pathing", "Ground pathing", "pathing", false], ["Pathing", "Ground pathing", "pathing", true]]) {
    const what = `the ${tab} tab (${label} ${before ? "on" : "off"} before)`;
    const layerBox = `(() => { const i = [...document.querySelectorAll(".model-toggle")].find((l) => l.textContent.trim() === ${lit(label)})?.querySelector("input"); return i ? { checked: i.checked, disabled: i.disabled } : null; })()`;
    if (before && (await toggleUnder(layer)) !== true) { fail(`${label} couldn't be turned on before ${what}`); continue; }
    await k.tab(tab);
    let rb = await page.evaluate(layerBox), rs = await state();
    if (!rb?.checked || !rb.disabled || !rs[layer] || !rs.shown[layer]) fail(`with ${what} open the ${label} box is ${lit(rb)} and the state ${rs[layer]}/${rs.shown[layer]}`);
    const underTab = await toggleUnder(layer);
    if (typeof underTab !== "string") fail(`the ${label} layer toggled under ${what}: ${lit(underTab)}`);
    await k.tab("Select");
    rb = await page.evaluate(layerBox);
    rs = await state();
    if (rb?.checked !== before || rb?.disabled || rs[layer] !== before || rs.shown[layer] !== before) fail(`back on Select after ${what} the ${label} box is ${lit(rb)} and the state ${rs[layer]}/${rs.shown[layer]}`);
    if (before) await toggleUnder(layer);
  }
  s = await state();
  let t = await trial("Ctrl+T", "terrain", () => key("t", "KeyT", 84, CTRL), 20000);
  if (t.terrain !== "wireframe") fail(`Ctrl+T gave ${t.terrain}`);
  await key("t", "KeyT", 84, CTRL);
  if ((await state()).terrain !== "hidden") fail("Ctrl+T twice isn't hidden terrain");
  await key("t", "KeyT", 84, CTRL);
  if ((await state()).terrain !== "textured" || (await changed()) > 150) fail("Ctrl+T three times isn't the textured picture again");
  for (const [label, field, press, least, at] of [
    ["Ctrl+U", "units", () => key("u", "KeyU", 85, CTRL), 300],
    // The tree in the middle of the view and zoomed in: seen from the start location it was under a hundred pixels, as
    // near the noise as the threshold was (round 4). Three Ctrl+Up from the new map's distance (about 7400) left it at
    // 5400, where the tree, its shadows and the brazier made 290-480 pixels by run (the shadow's edge on the ground,
    // whose tiles a new map picks at random, and the flames before Effects really went off): too near the 300.
    // At ZOOMED_IN they made 3600-6500 in seven runs (three beside a CPU hog), and two pictures of the view 0 apart.
    ["Ctrl+D", "doodads", () => key("d", "KeyD", 68, CTRL), 300, [-384, 0]],
    ["P", "pathing", () => key("p", "KeyP", 80), 300],
    // Info Display: the start location and its town hall go (the World Editor's I).
    ["I", "info", () => key("i", "KeyI", 73), 300],
    ["Ctrl+Shift+L", "lightRanges", () => key("L", "KeyL", 76, CTRL | SHIFT), 100],
  ]) {
    let zooms = 0;
    if (at) {
      await k.look(at[0], at[1]);
      while ((await state()).camera.distance > ZOOMED_IN && zooms < 30) { await key("ArrowUp", "ArrowUp", 38, CTRL); zooms++; }
      // The keys zoom about the World Editor's camera target, above the middle, so the object drifts down: back to it.
      await k.look(at[0], at[1]);
      plain = await settledMapPicture(page);
      noise = await pixelsApart(page, plain, await mapPicture(page));
    }
    s = await state();
    const on = await trial(label, field, press, least);
    // Hidden doodads leave no shadow images on the ground (the tree's and the brazier's).
    if (field === "doodads" && !(s.shadowImages >= 1 && on.shadowImages === 0)) fail(`Ctrl+D left shadow images on the ground: ${s.shadowImages} before, ${on.shadowImages} after`);
    if (field === "units" && await page.evaluate(`[...document.querySelectorAll(".model-side label.model-row")].find((l) => /Units/.test(l.textContent))?.querySelector("input")?.checked`)) fail("the side panel's Units box didn't follow Ctrl+U");
    await press();
    if ((await changed()) > 150) fail(`${label} twice isn't the plain picture`);
    if (at) {
      for (let i = 0; i < zooms; i++) await key("ArrowDown", "ArrowDown", 40, CTRL);
      await k.look(start.position[0], start.position[1] + 128);
      plain = await settledMapPicture(page);
      noise = await pixelsApart(page, plain, await mapPicture(page));
    }
  }
  // The camera keys, with nothing selected (viewmodes.ts cameraKey): Up scrolls north, Shift+Up further, Ctrl+Up and
  // Ctrl+Down zoom in and back, Ctrl+Left turns; Page Up moves nothing.
  await key("Escape", "Escape", 27);
  const cam = async () => (await state()).camera;
  let c0 = await cam();
  await key("ArrowUp", "ArrowUp", 38);
  let c1 = await cam();
  const step = c1.target[1] - c0.target[1];
  if (!(step > 0) || Math.abs(c1.target[0] - c0.target[0]) > 1) fail(`Up moved the camera by ${c1.target[0] - c0.target[0]}, ${step}`);
  await key("ArrowUp", "ArrowUp", 38, SHIFT);
  const c2 = await cam();
  if (!(c2.target[1] - c1.target[1] > 3 * step)) fail(`Shift+Up moved ${c2.target[1] - c1.target[1]}, Up ${step}`);
  // Ctrl+Up is a wheel notch exactly (the World Editor's, wheelzoom.ts zoomStep): the distance over 1.1 and the target
  // towards the point above the middle that stays put; Ctrl+Down undoes it.
  c0 = await cam();
  await key("ArrowUp", "ArrowUp", 38, CTRL);
  c1 = await cam();
  const towards = c1.target[1] - c0.target[1];
  if (Math.abs(c1.distance * 1.1 - c0.distance) > 1e-6 * c0.distance || !(towards > 1) || Math.abs(c1.target[0] - c0.target[0]) > 1) fail(`Ctrl+Up: distance ${c0.distance} → ${c1.distance}, target ${c0.target} → ${c1.target}`);
  await key("ArrowDown", "ArrowDown", 40, CTRL);
  const back = await cam();
  if (Math.abs(back.distance - c0.distance) > 1e-6 * c0.distance || Math.hypot(back.target[0] - c0.target[0], back.target[1] - c0.target[1]) > 0.01) fail(`Ctrl+Down didn't undo Ctrl+Up's zoom: ${lit(back)} vs ${lit(c0)}`);
  {
    const where = await k.hands.where(".model-stage canvas");
    await k.focusMap();
    await k.hands.wheel(where.x + 50, where.y + 50, -120);
    await settled(page);
    const wheeled = await cam();
    if (Math.abs(wheeled.distance - c1.distance) > 1e-6 * c1.distance || Math.hypot(wheeled.target[0] - c1.target[0], wheeled.target[1] - c1.target[1]) > 0.01) fail(`a wheel notch in isn't Ctrl+Up: ${lit(wheeled)} vs ${lit(c1)}`);
    await key("ArrowDown", "ArrowDown", 40, CTRL);
    // Ctrl and the wheel are the World Editor's Adjust Clipping (cameras.ts stepFarClip): the far plane a notch nearer
    // (50000 → 45454.543) and back, the camera left where it was; the picture's top goes black at a far of 101
    // (seventy notches nearer: the floor) and comes back (control: the same view before). The wheel with Ctrl is a
    // page event: WebKitWebDriver's wheel actions arrive without the keyboard's Ctrl (ctrlKey false, 2026-11-23).
    const before = await cam();
    if (before.farZ !== 50000) fail(`the view's far clipping is ${before.farZ} when the map opens, not the World Editor's 50000`);
    const open = await settledMapPicture(page);
    const ctrlWheel = (deltaY) => page.evaluate(`document.querySelector(".model-stage canvas").dispatchEvent(new WheelEvent("wheel", { deltaY: ${deltaY}, ctrlKey: true, clientX: ${where.x + 50}, clientY: ${where.y + 50}, bubbles: true, cancelable: true }))`);
    await ctrlWheel(-120);
    await settled(page);
    const nearer = await cam();
    if (Math.abs(nearer.farZ - 45454.54296875) > 1e-3 || nearer.distance !== before.distance || nearer.target.join() !== before.target.join()) fail(`Ctrl+Wheel Up: far ${before.farZ} → ${nearer.farZ}, distance ${before.distance} → ${nearer.distance}`);
    await ctrlWheel(120);
    await settled(page);
    if ((await cam()).farZ !== 50000) fail(`Ctrl+Wheel Down after Up gives far ${(await cam()).farZ}, not 50000`);
    for (let i = 0; i < 70; i++) await page.evaluate(`w3.commands.execute("w3.terrain.camera.clipNearer")`);
    await settled(page);
    if ((await cam()).farZ !== 101) fail(`seventy notches nearer leave far ${(await cam()).farZ}, not the floor 101`);
    const clipped = await settledMapPicture(page);
    const gone = await pixelsApart(page, open, clipped);
    if (!(gone > 5000)) fail(`the far clipping at 101 changed only ${gone} pixels of the picture`);
    for (let i = 0; i < 80; i++) await page.evaluate(`w3.commands.execute("w3.terrain.camera.clipFarther")`);
    await settled(page);
    if ((await cam()).farZ !== 100000) fail(`eighty notches farther leave far ${(await cam()).farZ}, not the ceiling 100000`);
  }
  await key("ArrowLeft", "ArrowLeft", 37, CTRL);
  if (!((await cam()).yaw > c0.yaw)) fail("Ctrl+Left didn't turn the view");
  await key("ArrowRight", "ArrowRight", 39, CTRL);
  c1 = await cam();
  await key("PageUp", "PageUp", 33);
  const c3 = await cam();
  if (c3.distance !== c1.distance || c3.target.join() !== c1.target.join() || c3.yaw !== c1.yaw) fail("Page Up moved the camera with nothing selected");

  // Screen-edge scrolling: the pointer resting in the middle moves nothing, at the left side of the view it scrolls
  // west, and back in the middle it stops.
  const view = await k.hands.where(".model-stage canvas");
  await k.focusMap();
  await k.hands.mouse("mouseMoved", view.x, view.y);
  c0 = await cam();
  // Edge scrolling goes by time: these pauses are the time the pointer rests (in the middle it must not move the
  // camera; at the side it scrolls for that long; back in the middle it must stop).
  await sleep(600);
  c1 = await cam();
  if (c1.target.join() !== c0.target.join()) fail(`the pointer in the middle of the view moved the camera: ${c0.target} → ${c1.target}`);
  await k.hands.mouse("mouseMoved", view.x - view.width / 2 + 2, view.y);
  await sleep(600);
  c1 = await cam();
  await k.hands.mouse("mouseMoved", view.x, view.y);
  await sleep(200);
  const c4 = await cam();
  await sleep(400);
  const c5 = await cam();
  if (!(c1.target[0] < c0.target[0] - 50) || Math.abs(c1.target[1] - c0.target[1]) > 1) fail(`the pointer at the view's left side scrolled ${c1.target[0] - c0.target[0]}, ${c1.target[1] - c0.target[1]}`);
  if (c5.target.join() !== c4.target.join()) fail("the view kept scrolling after the pointer left its side");

  // The View menu's G, B and F (we-drive --view-menu): G goes round none, large, medium, small; B draws a line round
  // the camera bounds (looked at on their west side); F is Fog Effects, a setting. And T turns the selection toward
  // the pointer, which F did before.
  await k.look(start.position[0], start.position[1] + 128);
  plain = await settledMapPicture(page);
  noise = await pixelsApart(page, plain, await mapPicture(page));
  s = await state();
  const grids = [(await trial("G", "grid", () => key("g", "KeyG", 71), 300)).grid];
  for (let i = 0; i < 3; i++) { await key("g", "KeyG", 71); grids.push((await state()).grid); }
  if (grids.join() !== "large,medium,small,none") fail(`G went round ${grids.join(", ")}`);
  if ((await changed()) > 150) fail("G four times isn't the plain picture");
  const bounds = k.read("war3map.w3i.json").cameraBounds;
  await k.look(bounds[0], (bounds[1] + bounds[3]) / 2);
  plain = await settledMapPicture(page);
  noise = await pixelsApart(page, plain, await mapPicture(page));
  s = await state();
  const enforced = await k.setting("terrain.enforceCameraBounds");
  await trial("B", "cameraBounds", () => key("b", "KeyB", 66), 100);
  // One toolbar box shows the line (the World Editor's Camera Bounds) and follows B; the other is Enforce Camera Bounds,
  // a setting B leaves alone, named so the two aren't taken for each other.
  const boundsBoxes = await page.evaluate(`[...document.querySelectorAll(".model-toggle")].map((l) => l.textContent.trim()).filter((t) => /bounds/i.test(t))`);
  if (boundsBoxes.join() !== "Camera bounds,Enforce camera bounds") fail(`the toolbar's bounds boxes: ${lit(boundsBoxes)}`);
  // Enforce Camera Bounds is on by default, as in the World Editor: B shows the line and leaves the setting as it was.
  if (enforced === false) fail("Enforce Camera Bounds isn't on by default");
  if ((await k.box("Camera bounds")) !== true || (await k.box("Enforce camera bounds")) !== (enforced !== false) || (await k.setting("terrain.enforceCameraBounds")) !== enforced)
    fail(`after B the Camera bounds box is ${await k.box("Camera bounds")}, Enforce camera bounds ${await k.box("Enforce camera bounds")} (setting ${enforced} before)`);
  await key("b", "KeyB", 66);
  if ((await k.box("Camera bounds")) !== false) fail("the Camera bounds box didn't follow B off");
  if ((await k.box("Enforce camera bounds")) !== (enforced !== false)) fail("B off changed the Enforce camera bounds box");
  if ((await state()).cameraBounds || (await changed()) > 150) fail("B twice isn't the plain picture");
  const fogBefore = (await state()).shown.fog;
  // Off by default, as the World Editor's Fog Effects (the user's decision, 2026-11-11).
  if (fogBefore !== false || (await k.setting("terrain.fog")) !== false) fail(`Fog Effects isn't off by default: shown ${fogBefore}, setting ${await k.setting("terrain.fog")}`);
  await key("f", "KeyF", 70);
  if ((await state()).shown.fog === fogBefore || (await k.setting("terrain.fog")) !== !fogBefore) fail(`F didn't toggle Fog Effects: ${fogBefore} → ${(await state()).shown.fog}`);
  if (!/\(F\)/.test(await page.evaluate(`[...document.querySelectorAll(".model-toggle")].find((l) => l.textContent.trim() === "Fog")?.title ?? ""`))) fail("the Fog box's tooltip doesn't name F");
  await key("f", "KeyF", 70);
  if ((await state()).shown.fog !== fogBefore) fail("F twice isn't Fog Effects as before");
  await page.evaluate(`w3.settings.set("terrain.fog", undefined, "user")`);
  const facingHint = `[...document.querySelectorAll(".terrain-place-hint")].map((e) => e.textContent).join(" ")`;
  const footman = k.units().find((u) => u.id === "hfoo");
  await k.look(footman.position[0], footman.position[1], { id: "hfoo", x: footman.position[0], y: footman.position[1] });
  await key("f", "KeyF", 70);
  if (/Facing/.test(await page.evaluate(facingHint))) fail("F still turns the selection toward the pointer");
  await key("f", "KeyF", 70);
  await key("T", "KeyT", 84, SHIFT);
  if (!/Facing/.test(await page.evaluate(facingHint))) fail(`Shift+T didn't start turning the selection toward the pointer (hint: "${await page.evaluate(facingHint)}")`);
  await key("Escape", "Escape", 27);
  await key("Escape", "Escape", 27);

  // The toolbar's box is the same item as the key.
  await unfold(page, "Overlays");
  await k.hands.click(".model-toggle", "Light ranges");
  if (!(await state()).lightRanges) fail("the Light ranges box didn't turn them on");
  await unfold(page, "Overlays");
  await k.hands.click(".model-toggle", "Light ranges");
  // Light Ranges and the graphics mode: rings for the brazier in HD, none in SD, back in HD.
  {
    const mode = await k.setting("game.graphicsMode");
    const setMode = (m) => page.evaluate(`w3.settings.set("game.graphicsMode", ${lit(m)})`);
    const lightRings = async () => { const v = await state(); return v?.lightRanges ? (v.rings?.lights ?? 0) : -1; };
    /** Waits for the rings count to match `want` (the editor may open again on a mode change, its models load later). */
    const ringsBecome = async (what, want) => {
      let n = -2;
      await until(what, async () => {
        // The editor opened again for the mode: Light Ranges is a choice of the view, put it on if the new one lost it.
        await unfold(page, "Overlays");
        if ((await state())?.lightRanges === false) await k.hands.click(".model-toggle", "Light ranges");
        n = await lightRings();
        return want(n);
      }, 30000).catch(() => fail(`${what}: ${n} rings`));
    };
    try {
      await setMode("hd");
      await until("the editor in HD", async () => (await state()) !== null, 20000).catch(() => {});
      await ringsBecome("Light Ranges in HD shows rings", (n) => n > 0);
      await setMode("sd");
      await ringsBecome("Light Ranges in SD shows no rings", (n) => n === 0);
      await setMode("hd");
      await ringsBecome("Light Ranges back in HD shows rings again", (n) => n > 0);
    } finally {
      await setMode(mode);
      await unfold(page, "Overlays");
      if ((await state())?.lightRanges) await k.hands.click(".model-toggle", "Light ranges");
    }
  }
  // Looking isn't editing.
  await settled(page);
  if (await page.evaluate(`w3.editors.isDirty(${lit(TXT)}) || w3.editors.unsavedPaths().length > 0`)) fail("the View keys left unsaved changes");
  await page.evaluate(`w3.settings.set("terrain.gameView", undefined, "user")`);
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await page.evaluate(`w3.settings.set("terrain.animate", undefined)`).catch(() => {});
    await page.evaluate(`w3.settings.set("terrain.minimap.panel", undefined, "user")`).catch(() => {});
    await page.evaluate(`w3.settings.set("terrain.gameView", undefined, "user")`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The World Editor's palette keys in the terrain view (tabkeys.ts; we-drive 2026-11-20, docs/testing/branch-rounds.md
 *  "Branch terrain-hotkeys"), pressed in the hidden window: T the Terrain tab, D, U and O the Objects tab, R Regions, M
 *  Cameras; Space the Select tab and back to the tab before; Escape deselects first, then goes from a tab to the
 *  Select tab. Keys typed into a field of the view's panel switch nothing, and the same keys on the map again do (the
 *  control). The commands from the palette do the same; switching tabs is no edit. */
async function terrainTabKeys(page, found) {
  try {
  const fail = (what) => found.push(`terrain tab keys: ${what}`);
  const k = await heightKit(page, "TabKeys");
  const TXT = "map/war3map.w3e.txt";
  const SHIFT = 8;
  // [Refactored] Tab-switching keys mutate DOM state synchronously without editing files or 3D assets;
  // avoid calling full `settled(page)` 22+ times in a row (saved ~20 s of WebGL/workbench settle round-trips).
  const key = async (name, code, vk, modifiers = 0) => { await k.focusMap(); await k.hands.key(name, code, vk, modifiers); };
  const tabNow = () => page.evaluate(`document.querySelector(".terrain-tab.on")?.textContent ?? null`);
  const selected = () => page.evaluate(`document.querySelectorAll(".terrain-sel-triple input").length >= 2`);
  const expectTab = async (want, what) => { const t = await tabNow(); if (t !== want) fail(`${what}: the ${t} tab is open, not ${want}`); };
  const KEYS = { t: ["t", "KeyT", 84], d: ["d", "KeyD", 68], u: ["u", "KeyU", 85], o: ["o", "KeyO", 79], r: ["r", "KeyR", 82], m: ["m", "KeyM", 77], space: [" ", "Space", 32], esc: ["Escape", "Escape", 27] };
  const press = (name, modifiers = 0) => key(...KEYS[name], modifiers);
  await k.tool("place_objects", { objects: [{ id: "hfoo", x: 384, y: 0, player: 1 }], ignoreRoom: true });
  await k.save();
  const footman = k.units().find((u) => u.id === "hfoo");
  if (!footman) return fail("the footman to select wasn't placed");
  const pick = () => k.look(footman.position[0], footman.position[1], { id: "hfoo", x: footman.position[0], y: footman.position[1] });
  await k.tab("Select");

  // Each palette key from the Select tab and from another tab.
  for (const [name, tab] of [["t", "Terrain"], ["d", "Objects"], ["m", "Cameras"], ["u", "Objects"], ["r", "Regions"], ["o", "Objects"], ["t", "Terrain"]]) {
    await press(name);
    await expectTab(tab, name.toUpperCase());
  }
  // Brush keys (the World Editor's Configure Controls): on the Terrain tab Ctrl+3 is brush size 3, Ctrl+4 size 5, Ctrl+] a
  // square brush and Ctrl+6 toggles it back; on the Objects tab 3 makes Player 3 the current player, ] Neutral Passive.
  const sizeNow = () => page.evaluate(`document.querySelector(".painter-options input[type=range]")?.value ?? null`);
  const shapeNow = () => page.evaluate(`document.querySelector(".painter-options select")?.value ?? null`);
  const ownerNow = () => page.evaluate(`document.querySelector(".terrain-group-tools select[title='Owner of placed units']")?.value ?? null`);
  await k.focusMap(); await k.hands.chord("Ctrl+3");
  if ((await sizeNow()) !== "3") fail(`Ctrl+3 on the Terrain tab didn't set brush size 3: ${await sizeNow()}`);
  await k.focusMap(); await k.hands.chord("Ctrl+4");
  if ((await sizeNow()) !== "5") fail(`Ctrl+4 didn't set brush size 5: ${await sizeNow()}`);
  await k.focusMap(); await k.hands.chord("Ctrl+]");
  if ((await shapeNow()) !== "square") fail(`Ctrl+] didn't set the square brush: ${await shapeNow()}`);
  await k.focusMap(); await k.hands.chord("Ctrl+6");
  if ((await shapeNow()) !== "round") fail(`Ctrl+6 didn't toggle back to the round brush: ${await shapeNow()}`);
  await press("o");
  await k.focusMap(); await k.hands.chord("3");
  if ((await ownerNow()) !== "2") fail(`3 on the Objects tab didn't make Player 3 the current player: ${await ownerNow()}`);
  await k.focusMap(); await k.hands.chord("]");
  if ((await ownerNow()) !== "27") fail(`] on the Objects tab didn't make Neutral Passive the current player: ${await ownerNow()}`);
  await k.focusMap(); await k.hands.chord("1");
  await press("t");
  await expectTab("Terrain", "T after the brush keys");
  // The tab buttons name their keys.
  const tip = await page.evaluate(`[...document.querySelectorAll(".terrain-tab")].find((b) => b.textContent === "Objects")?.title ?? ""`);
  if (!/\bO\b/.test(tip) || !/\bD\b/.test(tip) || !/\bU\b/.test(tip)) fail(`the Objects tab's tooltip doesn't name O, D and U: "${tip}"`);
  // With a modifier they don't switch, as in the World Editor (Shift+T faces the pointer, Ctrl+T is View > Terrain).
  await press("m", SHIFT);
  await expectTab("Terrain", "Shift+M");

  // Space: to the Select tab, then back to the tab before.
  await press("space");
  await expectTab("Select", "Space from the Terrain tab");
  await press("space");
  await expectTab("Terrain", "Space from the Select tab");
  await press("r");
  await press("space");
  await press("space");
  await expectTab("Regions", "Space twice from the Regions tab");

  // Escape with nothing selected: from a tab to the Select tab; there, nothing more.
  await press("esc");
  await expectTab("Select", "Escape on the Regions tab with nothing selected");
  await press("esc");
  await expectTab("Select", "Escape on the Select tab");

  // Escape with an object selected: deselected first, the tab stays; the next one goes to the Select tab.
  await pick();
  if (!(await selected())) return fail("the footman wasn't selected (control)");
  await press("esc");
  if (await selected()) fail("Escape on the Select tab didn't deselect the footman");
  await expectTab("Select", "Escape deselecting on the Select tab");
  await pick();
  // O is Studio's own key (the World Editor has none): the selection stays over it, and Escape deselects first.
  await press("o");
  await expectTab("Objects", "O with the footman selected");
  if (!(await selected())) fail("O cleared the selection (it is no World Editor palette key)");
  await press("esc");
  await expectTab("Objects", "Escape with the footman selected (it deselects first)");
  if (await selected()) fail("Escape on the Objects tab didn't deselect the footman");
  await press("esc");
  await expectTab("Select", "the second Escape on the Objects tab");
  // The World Editor's T, D, U, R and M clear the selection when they switch palette (we-drive 2026-11-28, tabkeys.ts):
  // from the Select tab (the unit tests cover another tab and the open palette's own key); the tab button is no key.
  for (const [name, tab, from] of [["t", "Terrain", "Select"], ["r", "Regions", "Select"], ["m", "Cameras", "Select"], ["u", "Objects", "Select"], ["d", "Objects", "Select"]]) {
    await k.tab("Select");
    await pick();
    if (!(await selected())) return fail(`the footman wasn't selected before ${name.toUpperCase()} (control)`);
    await press(name);
    await expectTab(tab, `${name.toUpperCase()} with the footman selected`);
    if (await selected()) fail(`${name.toUpperCase()} from the ${from} tab left the footman selected`);
  }
  await k.tab("Select");
  await pick();
  await k.tab("Terrain");
  if (!(await selected())) fail("clicking the Terrain tab cleared the selection (the World Editor's key does, the mouse isn't measured)");
  await k.tab("Select");

  // Typed into a field of the view's panel (the footman's position), the keys switch nothing.
  await pick();
  await page.evaluate(`document.querySelector(".terrain-sel-triple input").focus()`);
  for (const name of ["t", "r", "m", "o", "space"]) await k.hands.key(...KEYS[name]);
  await settled(page);
  await expectTab("Select", "keys typed into the position box");
  if (!(await selected())) fail("keys typed into the position box changed the selection");
  // The same key on the map again (the control).
  await press("m");
  await expectTab("Cameras", "M on the map after the position box");

  // The commands, as the command palette runs them.
  for (const [id, tab] of [["w3.terrain.tab.regions", "Regions"], ["w3.terrain.tab.toggleSelect", "Select"], ["w3.terrain.tab.toggleSelect", "Regions"], ["w3.terrain.tab.units", "Objects"], ["w3.terrain.tab.terrain", "Terrain"]]) {
    const err = await k.run(id);
    if (err) fail(`${id}: ${err}`);
    await expectTab(tab, id);
  }
  await k.tab("Select");
  // Switching tabs is no edit.
  await settled(page);
  if (await page.evaluate(`w3.editors.isDirty(${lit(TXT)}) || w3.editors.unsavedPaths().length > 0`)) fail("the tab keys left unsaved changes");
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** The Cameras tab: two cameras selected with a click and a Shift+click show the values they share and an empty field
 *  where they differ; a value typed there goes to both as one undo step. Duplicate copies the selected cameras with new
 *  names, one step. A value typed for one camera shows through it in the view at once, before it's an edit. */
async function cameraEditing(page, found) {
  try {
  const fail = (what) => found.push(`camera editing: ${what}`);
  const k = await heightKit(page, "CameraEditing");
  const TXT = "map/war3map.w3e.txt", SHIFT = 8;
  const cameras = () => k.read("war3map.w3c.json").cameras ?? [];
  const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(TXT)}) || w3.editors.unsavedPaths().length > 0`);
  const view = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(${lit(TXT)})?.viewCommands?.state().camera ?? null)()`);
  const button = (label) => page.evaluate(`(() => { const b = [...document.querySelectorAll(".terrain-group-tools button")].find((x) => x.textContent === ${lit(label)}); if (!b) return "missing"; b.click(); return "clicked"; })()`);
  /** A camera field (its label: X, Y, Dist, …): its input, given a value and the event. */
  const field = (label) => `[...document.querySelectorAll(".terrain-camera-field")].find((l) => l.firstChild?.textContent === ${lit(label)})?.querySelector("input")`;
  const type = (label, value, event) => page.evaluate(`(() => { const i = ${field(label)}; if (!i) return false; i.value = ${lit(String(value))}; i.dispatchEvent(new Event(${lit(event)}, { bubbles: true })); return true; })()`);
  const shown = (label) => page.evaluate(`${field(label)}?.value ?? null`);
  // (k.look waits for the view drawn where it looks.)
  const clickAt = async (x, y, modifiers = 0) => {
    await k.look(x, y);
    const c = await k.hands.where(".model-stage canvas");
    await k.hands.mouse("mouseMoved", c.x, c.y, 0, modifiers);
    await k.hands.click(".model-stage canvas", null, modifiers);
    await settled(page);
  };

  await k.tab("Cameras");
  await k.look(0, 0);
  if ((await button("Create from view")) === "missing") return fail("no Create from view button");
  await k.look(1024, 0);
  await button("Create from view");
  await k.save();
  const made = cameras();
  if (made.length !== 2) return fail(`two cameras made from views gave ${made.length}`);
  const [a, b] = made;
  if (Math.abs(a.targetX - b.targetX) < 500) return fail(`the two cameras aren't apart (control): ${a.targetX}, ${b.targetX}`);

  // Several at once: a click, then a Shift+click.
  await clickAt(a.targetX, a.targetY);
  await clickAt(b.targetX, b.targetY, SHIFT);
  const count = await page.evaluate(`document.querySelector(".terrain-camera-count")?.textContent ?? ""`);
  if (count !== "2 cameras") return fail(`a click and a Shift+click on two cameras selected "${count}"`);
  if ((await shown("X")) !== "") fail(`the X field shows "${await shown("X")}" for two cameras with different X`);
  if ((await shown("AoA")) !== String(Math.round(a.angleOfAttack * 100) / 100)) fail(`the shared angle of attack shows "${await shown("AoA")}", not ${a.angleOfAttack}`);
  await type("Dist", 2222, "change");
  await k.save();
  const both = cameras();
  if (both.some((c) => c.distance !== 2222)) fail(`a distance typed for two cameras gave ${both.map((c) => c.distance).join(", ")}`);
  if (both[0].targetX !== a.targetX || both[1].targetX !== b.targetX) fail("setting the distance for two cameras changed their X");
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await k.save();
  if (cameras().map((c) => c.distance).join() !== [a.distance, b.distance].join()) fail(`one undo of the shared distance left ${cameras().map((c) => c.distance).join(", ")}`);
  // The World Editor's DoF Scale (version 3's second float after the local angles), named in the file; then undone.
  if ((await shown("DoF ×")) !== "0") fail(`the DoF Scale field shows ${lit(await shown("DoF ×"))} for two new cameras, not 0`);
  await type("DoF ×", 123, "change");
  await k.save();
  if (cameras().some((c) => c.dofScale !== 123 || "unknown" in c)) fail(`a DoF Scale typed for two cameras saved ${lit(cameras().map((c) => [c.dofDistance, c.dofScale, c.posAbsoluteZ, c.unknown]))}`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await k.save();
  // A value war3map.w3c's float can't hold is refused with why, for both, and is no edit (typedCameraValue).
  const keptCams = JSON.stringify(cameras());
  await k.clearToasts();
  await type("Dist", "1e39", "change");
  await settled(page);
  if (!/Not changed: Distance to the target must be a number/.test(await k.toasts())) fail(`a distance of 1e39 wasn't refused with why: ${await k.toasts()}`);
  if (await dirty()) fail("the refused distance left unsaved changes");
  await k.save();
  if (JSON.stringify(cameras()) !== keptCams) fail(`the refused distance changed the cameras: ${lit(cameras().map((c) => c.distance))}`);
  // What the World Editor's Camera Properties would move is refused too (lib/terrain/cameras.ts CAMERA_RANGES, we-drive 2026-11-16).
  for (const [label, typed, why] of [["Dist", "0", /must be from 0\.5 to 100000\./], ["FoV", "200", /must be from 5 to 120\./], ["Far", "50", /must be from 101 to 100000\./]]) {
    await k.clearToasts();
    await type(label, typed, "change");
    await settled(page);
    if (!why.test(await k.toasts())) fail(`${label} ${typed} wasn't refused with why: ${await k.toasts()}`);
    if (await dirty()) fail(`the refused ${label} ${typed} left unsaved changes`);
    await k.save();
    if (JSON.stringify(cameras()) !== keptCams) fail(`the refused ${label} ${typed} changed the cameras`);
  }
  // Control: the editor's own end (distance 0.5) goes through, and one undo takes it back.
  await type("Dist", "0.5", "change");
  await settled(page);
  await k.save();
  if (cameras().some((c) => c.distance !== 0.5)) fail(`a distance of 0.5 wasn't taken: ${lit(cameras().map((c) => c.distance))}`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await k.save();
  if (JSON.stringify(cameras()) !== keptCams) fail("the undo didn't bring back the distance");

  // Duplicate the two (still selected after the undo): two copies with new names, one step.
  if ((await page.evaluate(`document.querySelector(".terrain-camera-count")?.textContent ?? ""`)) !== "2 cameras") fail("the undo didn't keep the two cameras selected");
  if ((await button("Duplicate")) === "missing") return fail("no Duplicate button");
  await k.save();
  const four = cameras();
  if (four.length !== 4) fail(`Duplicate of two cameras gave ${four.length} cameras`);
  else {
    if (new Set(four.map((c) => c.name)).size !== 4) fail(`the copies' names aren't new: ${four.map((c) => c.name).join(", ")}`);
    const same = (x, y) => JSON.stringify({ ...x, name: "" }) === JSON.stringify({ ...y, name: "" });
    if (!same(four[2], four[0]) || !same(four[3], four[1])) fail(`the copies differ from their cameras: ${lit(four[2])} / ${lit(four[0])}`);
  }
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await k.save();
  if (cameras().length !== 2) fail(`one undo of Duplicate left ${cameras().length} cameras`);
  if (await dirty()) fail("unsaved after saving the undone Duplicate");

  // Live: a value typed for one camera shows through it before it's an edit. Clicking it (which changes the panel above
  // the map from two cameras' to one's) is no edit either: it once moved the camera by the panel's height.
  await clickAt(a.targetX, a.targetY);
  if (await dirty()) fail(`a click selecting a camera made an edit: ${lit(cameras().map((c) => [c.targetX, c.targetY]))}`);
  const before = await view();
  await type("Dist", 3333, "input");
  await settled(page);
  const live = await view();
  if (!live || Math.abs(live.distance - 3333) > 1) fail(`typing a distance didn't show it in the view: ${lit(live)} (before ${lit(before)})`);
  if (live && Math.abs(live.target[0] - a.targetX) > 1) fail(`the live view isn't through the camera: target ${live.target}`);
  if (await dirty()) fail("a value being typed is already an edit");
  // The preview's aspect is the panel's, not 4:3, and the camera's field of view is horizontal: it keeps its width.
  const fovShown = Number(await shown("FoV"));
  if (live && Number.isFinite(fovShown) && fovShown > 0) {
    const want = 2 * Math.atan(Math.tan((fovShown * Math.PI) / 360) / live.aspect);
    if (Math.abs(live.fov - want) > 1e-3) fail(`the preview's vertical field of view is ${live.fov}, not ${want} for ${fovShown} degrees at aspect ${live.aspect}`);
    if (Math.abs(live.aspect - 4 / 3) < 0.01) fail(`the panel's aspect is 4:3 (${live.aspect}), so the check can't tell the real aspect from the old fixed one`);
  } else fail(`the FoV field shows ${lit(await shown("FoV"))}`);
  await type("Dist", 3333, "change");
  if (!(await dirty())) fail("the value, entered, isn't an edit");
  // The preview of a value ends with it: the view is the user's again once it's entered, the field left, or the panel
  // made again by an undo (which takes the field away without a blur); it once stayed at the previewed camera.
  const userView = async (when) => {
    await settled(page);
    const now = await view();
    if (!now || Math.abs(now.distance - before.distance) > 1 || Math.abs(now.target[0] - before.target[0]) > 1 || Math.abs(now.target[1] - before.target[1]) > 1) {
      fail(`${when}, the view stays at the previewed camera: ${lit(now)} (the user's: ${lit(before)})`);
    }
  };
  await userView("after a value is entered");
  await k.save();
  if (cameras()[0].distance !== 3333) fail(`the entered distance saved as ${cameras()[0].distance}`);
  await type("Dist", 4444, "input");
  await settled(page);
  if (Math.abs(((await view())?.distance ?? 0) - 4444) > 1) fail("typing a second distance didn't show it in the view (control)");
  await type("Dist", 4444, "blur");
  await userView("after the field is left");
  await type("Dist", 5555, "input");
  await k.save();
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await userView("after a save and an undo while a value was being typed");
  await k.save();
  if (cameras()[0].distance !== a.distance) fail(`the undo gave the distance ${cameras()[0].distance}, not ${a.distance}`);

  // Aiming by the model, as the World Editor's camera mode shows it: the camera's box (seen from the side, the view
  // turned a quarter round its target) dragged turns the camera round its target, which stays; one undo step.
  const was = cameras()[0];
  await k.look(was.targetX, was.targetY);
  // The editor's handle, through a tool group of the smoke's own (made for the open editor at once).
  await page.evaluate(`(async () => { const s = await w3.services.get("w3.terrain"); window.__camGroup = s.registerToolGroup({ id: "smoke-cam", title: "SmokeCam", order: 998, create: (ed) => { window.__camEd = ed; return { toolbar: document.createElement("div") }; } }); })()`);
  if (!(await page.evaluate(`!!window.__camEd`))) return fail("no handle of the terrain editor (control)");
  await page.evaluate(`(() => { const v = window.__camEd.view(); window.__camEd.setView({ yaw: v.yaw + Math.PI / 2 }); })()`);
  await settled(page);
  // The box's middle: a third of the distance back from the target toward the eye (lib/terrain/cameras.ts MARKER).
  const R = Math.PI / 180, f = [Math.cos(was.angleOfAttack * R) * Math.cos(was.rotation * R), Math.cos(was.angleOfAttack * R) * Math.sin(was.rotation * R), Math.sin(was.angleOfAttack * R)];
  const ground = (await view()).target[2] + (was.zOffset ?? 0);
  const box = [0, 1, 2].map((i) => [was.targetX, was.targetY, ground][i] - f[i] * 0.33 * was.distance);
  const at = await page.evaluate(`window.__camEd.project(${lit(box)})`);
  const hint = async () => page.evaluate(`[...document.querySelectorAll(".terrain-group-tools .terrain-place-hint")].map((e) => e.textContent).join("")`);
  if (!at) fail("the selected camera's box isn't in the view (control)");
  else {
    await k.hands.mouse("mouseMoved", at[0], at[1]);
    await settled(page);
    if (!/\(camera/.test(await hint())) fail(`the pointer over the camera's box offers "${await hint()}", not to aim it`);
    await k.hands.drag({ x: at[0], y: at[1] }, { x: at[0] + 40, y: at[1] + 120 });
    await k.save();
    const now = cameras()[0];
    const turned = Math.abs(((now.rotation - was.rotation + 540) % 360) - 180);
    if (now.targetX !== was.targetX || now.targetY !== was.targetY) fail(`dragging the camera's box moved its target: ${was.targetX},${was.targetY} to ${now.targetX},${now.targetY}`);
    else if (turned < 2) fail(`dragging the camera's box didn't turn it: rotation ${was.rotation} to ${now.rotation}`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await k.save();
    if (JSON.stringify(cameras()[0]) !== JSON.stringify(was)) fail(`one undo of the aiming drag left ${lit(cameras()[0])}`);
  }
  await page.evaluate(`window.__camGroup?.dispose(); window.__camGroup = window.__camEd = null;`);

  // A free camera (the World Editor's Create Free Camera), made beside a normal one from the same view: it stands at
  // that one's eye, its target one unit ahead, camera type 1; its panel has no distance; Set from view keeps it free.
  const count0 = cameras().length;
  await k.look(0, 512);
  await button("Create from view");
  if ((await button("Create free camera")) === "missing") return fail("no Create free camera button");
  await until("the free camera's panel", () => page.evaluate(`!!document.querySelector(".terrain-camera-free")`), 10000);
  await k.save();
  const [plain, free] = cameras().slice(count0);
  const eyeOf = (c, base) => {
    const f = [Math.cos(c.angleOfAttack * R) * Math.cos(c.rotation * R), Math.cos(c.angleOfAttack * R) * Math.sin(c.rotation * R), Math.sin(c.angleOfAttack * R)];
    return [c.targetX - f[0] * c.distance, c.targetY - f[1] * c.distance, base + c.zOffset - f[2] * c.distance];
  };
  if (!free || free.trailer !== 1 || free.distance !== 1 || plain.trailer) fail(`Create from view and Create free camera made ${lit([plain, free].map((c) => c && [c.trailer, c.distance]))} (type, distance)`);
  else {
    // The new map is flat: the ground under the normal camera's target is the view's own.
    const want = eyeOf(plain, ground - (was.zOffset ?? 0)), got = eyeOf(free, 0);
    // This view's eye is above what a camera's height holds (4096): the height stops there, X and Y don't (as in the editor).
    if (!(want[2] > 4096)) fail(`the view's eye isn't above 4096 (control): ${want[2]}`);
    // (2 units: the normal camera's angles are kept to a hundredth of a degree, which is that much at this distance.)
    if ([0, 1].some((i) => Math.abs(want[i] - got[i]) > 2) || free.posAbsoluteZ !== 4096 || free.zOffset !== 4096) fail(`the free camera stands at ${got.map(Math.round)}, Pos Absolute Z ${free.posAbsoluteZ}, not at the view's eye ${want.map(Math.round)}: ${lit([plain, free])}`);
    if (free.rotation !== plain.rotation || free.angleOfAttack !== plain.angleOfAttack || free.fieldOfView !== plain.fieldOfView) fail("the free camera's angles or field of view aren't the view's");
    if ((await shown("Dist")) !== null || (await shown("Near")) !== null || (await shown("Yaw")) === null) fail("a free camera's panel shows a distance or near clipping, or no Yaw");
    await k.look(512, 0);
    await button("Create from view");
    await k.save();
    await page.evaluate(`(() => { const j = document.querySelector('select[title="Go to a camera"]'); j.value = [...j.options].find((o) => o.textContent === ${lit(free.name)}).value; j.dispatchEvent(new Event("change")); })()`);
    await k.look(-512, 0);
    await page.evaluate(`[...document.querySelectorAll(".terrain-region-panel button")].find((b) => b.textContent === "Set from view").click()`);
    await settled(page);
    await k.save();
    const set = cameras().find((c) => c.name === free.name);
    if (set.trailer !== 1 || set.distance !== 1 || Math.abs(set.targetX - free.targetX) < 100) fail(`Set from view on a free camera gave ${lit([set.trailer, set.distance, set.targetX])}, not a free camera moved with the view`);
  }

  // Free view: the wheel goes down to the floor, a turn drag looks up from there, Set from view takes that, and with
  // it off the view is as before.
  await k.look(0, 0);
  const start = await view();
  const eyeNow = async () => { const v = await view(); return { v, eye: v.target[2] + v.distance * Math.sin(v.pitch) }; };
  const freeBox = `document.querySelector(".terrain-camera-freeview input")`;
  if (!(await page.evaluate(`!!${freeBox}`))) return fail("no Free view checkbox");
  await page.evaluate(`${freeBox}.click()`);
  // The new map is flat: the ground everywhere is where the view looked.
  const floor = start.target[2];
  const canvas = await k.hands.where(".model-stage canvas");
  for (let i = 0; i < 40; i++) await page.evaluate(`document.querySelector(".model-stage canvas").dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true, clientX: ${canvas.x}, clientY: ${canvas.y} }))`);
  await settled(page);
  const low = await eyeNow();
  if (!(low.eye - floor < 40 && low.eye - floor > 10)) fail(`40 wheel notches in Free view left the eye ${Math.round(low.eye - floor)} over the ground`);
  // A turn drag (the right button with Ctrl, the World Editor's: Ctrl+Right Button) upward.
  const turn = (type, y, buttons) => page.evaluate(`(${type === "mousedown" ? 'document.querySelector(".model-stage canvas")' : "window"}).dispatchEvent(new MouseEvent(${lit(type)}, { button: 2, buttons: ${buttons}, ctrlKey: true, bubbles: true, cancelable: true, clientX: ${canvas.x}, clientY: ${y} }))`);
  await turn("mousedown", canvas.y, 2);
  await turn("mousemove", canvas.y - 400, 2);
  await turn("mouseup", canvas.y - 400, 0);
  await settled(page);
  const up = await eyeNow();
  if (!(up.v.pitch < -0.2)) fail(`a turn drag upward in Free view gave the pitch ${up.v.pitch}, not looking up`);
  if (Math.abs(up.eye - low.eye) > 1) fail(`turning in Free view moved the eye from ${low.eye} to ${up.eye}`);
  await page.evaluate(`${freeBox}.click()`);
  await settled(page);
  const after = await view();
  if (Math.abs(after.pitch - start.pitch) > 1e-6 || Math.abs(after.distance - start.distance) > 1e-3) fail(`Free view off left the view at ${lit([after.pitch, after.distance])}, not as before ${lit([start.pitch, start.distance])}`);
  await page.evaluate(`w3.editors.closeAll()`);
  } finally {
    await restoreWindow(page);
  }
}

/** Enforce Camera Bounds and Enforce Water Height Limits. Each is run on and off against the same input, which is what
 *  shows the setting made the difference: a nudge, a paste and a placement against the camera bounds, and deep water
 *  drawn on ground raised so high that its surface would pass the limit of the stored level. */
async function heightsLimits(page, found) {
  let k;
  try {
  const fail = (what) => found.push(`height tools (limits): ${what}`);
  k = await heightKit(page, "Limits");
  const { hands } = k;
  // On by default, as in the World Editor; the toggles below start from off.
  if ((await k.setting("terrain.enforceCameraBounds")) === false || (await k.box("Enforce camera bounds")) !== true) fail("Enforce Camera Bounds isn't on by default");
  if ((await k.setting("terrain.enforceWaterLimits")) === false || (await k.box("Water limits")) !== true) fail("Enforce Water Height Limits isn't on by default");
  await page.evaluate(`w3.settings.set("terrain.enforceCameraBounds", false)`);
  await page.evaluate(`w3.settings.set("terrain.enforceWaterLimits", false)`);
  // The nudges and the paste below go by 8 to the bound: without the doodads' grid (doodadRulesEdit has it).
  await page.evaluate(`w3.settings.set("terrain.doodads.snapOnLoad", false)`);
  const bounds = k.read("war3map.w3i.json").cameraBounds;
  const [bl, bb, br, bt] = bounds;
  if (!(bl < br && bb < bt)) return fail(`camera bounds ${bounds}`);
  await k.tool("place_objects", { objects: [{ id: "LTlt", x: 0, y: 0 }, { id: "LTlt", x: br - 40, y: 0 }], ignoreRoom: true });
  await k.save();
  const count = () => k.doodads().length;
  const nearEdge = () => k.doodads().find((d) => d.position[1] === 0 && d.position[0] > br - 100 && d.position[0] < br + 400);
  await k.tab("Select");
  await k.look(0, 0, { id: "LTlt", x: 0, y: 0 });
  await k.focusMap();
  await hands.key("c", "KeyC", 67, 2);

  // A nudge: the doodad 40 inside the bound moves right, past the bound with the switch on and off alike, as the
  // World Editor's nudges and drags do (we-drive 2026-11-13).
  await k.look(br - 40, 0, { id: "LTlt", x: br - 40, y: 0 });
  await k.focusMap();
  await k.run("w3.terrain.toggleEnforceCameraBounds");
  if ((await k.setting("terrain.enforceCameraBounds")) !== true || (await k.box("Enforce camera bounds")) !== true) fail("the toggle command didn't switch Enforce Camera Bounds on");
  for (let i = 0; i < 12; i++) await hands.key("6", "Numpad6", 102);
  await k.save();
  if (nearEdge()?.position[0] !== br + 56) fail(`twelve nudges to the right with Enforce Camera Bounds on left the doodad at ${nearEdge()?.position[0]}, wanted ${br + 56} (past the bound ${br}, as in the World Editor)`);
  await k.run("w3.terrain.toggleEnforceCameraBounds");
  for (let i = 0; i < 4; i++) await hands.key("6", "Numpad6", 102);
  await k.save();
  if (nearEdge()?.position[0] !== br + 88) fail(`a nudge with Enforce Camera Bounds off left the doodad at ${nearEdge()?.position[0]}, wanted ${br + 88}`);

  // A unit nudged at the playable part's edge stops at the last step that keeps its collision size inside it (a footman, 31), the switch on.
  const w3eHead = readMapFile(join(k.root, "map", "war3map.w3e.txt"), "utf8");
  const cornersX = Number(/^corners (\d+)/m.exec(w3eHead)?.[1]), offsetX = Number(/^offset (\S+)/m.exec(w3eHead)?.[1]);
  const pr = offsetX + (cornersX - 1 - k.read("war3map.w3i.json").cameraComplements[1]) * 128;
  if (!Number.isFinite(pr)) return fail(`no playable edge from the terrain's head and the w3i (${pr})`);
  // Placed with the switch off (no object is held to the camera bounds), nudged with it on.
  await k.tool("place_objects", { objects: [{ id: "hfoo", x: pr - 100, y: 256, player: 1 }], ignoreRoom: true });
  await k.save();
  await k.run("w3.terrain.toggleEnforceCameraBounds");
  const footman = () => k.units().find((u) => u.id === "hfoo" && u.position[1] === 256);
  const fx0 = footman()?.position[0];
  await k.look(fx0, 256, { id: "hfoo", x: fx0, y: 256 });
  await k.focusMap();
  for (let i = 0; i < 10; i++) await hands.key("6", "Numpad6", 102);
  await k.save();
  // The World Editor refuses the step that would pass the limit: the last 8-step that fits (3296 from 3200).
  const lastFit = fx0 + 8 * Math.floor((pr - 31 - fx0) / 8);
  if (footman()?.position[0] !== lastFit) fail(`ten nudges took the footman from ${fx0} to ${footman()?.position[0]}; the World Editor leaves it at ${lastFit}, the last step that fits (its collision size inside the playable edge ${pr})`);
  await k.run("w3.terrain.toggleEnforceCameraBounds");

  // A paste outside the bounds is placed, with the switch on and off alike: the World Editor's pastes go past the
  // camera bounds too (we-compare camera-bounds-paste). The switch is off here; each round turns it on, then off.
  const pasteAt = async (x, y) => {
    await k.look(x, y);
    await k.clearToasts();
    await k.focusMap();
    await hands.key("v", "KeyV", 86, 2);
    await k.clickMiddle();
    await hands.key("Escape", "Escape", 27);
    await k.save();
  };
  const n0 = count();
  await k.run("w3.terrain.toggleEnforceCameraBounds");
  if ((await k.setting("terrain.enforceCameraBounds")) !== true) fail("Enforce Camera Bounds isn't on for the paste");
  await pasteAt(br + 500, 64);
  if (count() !== n0 + 1) fail(`a paste outside the camera bounds placed ${count() - n0} doodads with Enforce Camera Bounds on (the World Editor places it)`);
  if (/camera bounds/.test(await k.toasts())) fail(`a paste outside the camera bounds was warned about: "${await k.toasts()}"`);
  await k.run("w3.terrain.toggleEnforceCameraBounds");
  await pasteAt(br + 500, 256);
  if (count() !== n0 + 2) fail(`the same paste with Enforce Camera Bounds off placed ${count() - n0 - 1} doodads`);

  // A placement from the Objects tab: inside the bounds and outside them, the switch on; outside with it off.
  const edgeX = nearEdge().position[0];
  await k.look(edgeX, 0, { id: "LTlt", x: edgeX, y: 0 });
  await k.run("w3.terrain.selectInPalette");
  await soon(() => page.evaluate(`/Placing/.test(document.querySelector(".terrain-place-hint")?.textContent ?? "")`), 5000);
  const hint = await page.evaluate(`document.querySelector(".terrain-place-hint")?.textContent`);
  if (!/Placing/.test(hint ?? "")) return fail(`the Objects tab says "${hint}" after Select In Tool Palette`);
  await k.run("w3.terrain.toggleEnforceCameraBounds");
  await k.look(br - 1200, 256);
  const n1 = count();
  await hands.click(".model-stage canvas");
  await k.save();
  if (count() !== n1 + 1) fail(`a placement inside the camera bounds placed ${count() - n1} doodads (${await k.toasts()})`);
  await k.look(br + 600, 256);
  await k.clearToasts();
  await hands.click(".model-stage canvas");
  await k.save();
  if (count() !== n1 + 2) fail(`a placement outside the camera bounds placed ${count() - n1 - 1} doodads with Enforce Camera Bounds on (the World Editor places it; ${await k.toasts()})`);
  if (/camera bounds/.test(await k.toasts())) fail(`a placement outside the camera bounds was warned about: "${await k.toasts()}"`);
  await k.run("w3.terrain.toggleEnforceCameraBounds");
  await k.look(br + 600, 512);
  await hands.click(".model-stage canvas");
  await k.save();
  if (count() !== n1 + 3) fail(`a placement outside the camera bounds with Enforce Camera Bounds off placed ${count() - n1 - 2} doodads (${await k.toasts()})`);
  await k.tab("Select");

  // A typed position past the camera bounds is taken with the switch on: it holds no object.
  await k.run("w3.terrain.toggleEnforceCameraBounds");
  const at = (x) => k.doodads().some((d) => d.position[0] === x && d.position[1] === 0);
  const typeX = async (x) => { await k.look(...(x.from)); await k.clearToasts(); await retype(hands, ".terrain-sel-triple input", String(x.to)); await k.save(); };
  await typeX({ from: [0, 0, { id: "LTlt", x: 0, y: 0 }], to: br - 300 });
  if (!at(br - 300)) fail("a typed X inside the camera bounds wasn't taken");
  await typeX({ from: [br - 300, 0, { id: "LTlt", x: br - 300, y: 0 }], to: br + 300 });
  if (!at(br + 300)) fail(`a typed X past the camera bounds wasn't taken with Enforce Camera Bounds on (${await k.toasts()})`);
  if (/camera bounds/.test(await k.toasts())) fail(`a typed X past the camera bounds was warned about: "${await k.toasts()}"`);
  await k.run("w3.terrain.toggleEnforceCameraBounds");
  await k.save();

  // What the switch does, as the World Editor's (we-compare camera-bounds-create): on the Cameras tab, Create from view
  // and Set from view refuse a view whose target is outside the camera bounds, in the editor's words; a target on the
  // bound is inside. Off (as it is here), both take any view.
  await k.tab("Cameras");
  const camButton = (text) => page.evaluate(`(() => { const b = [...document.querySelectorAll(".terrain-group-tools button")].find((b) => b.textContent === ${lit(text)}); if (!b) return false; b.click(); return true; })()`);
  // (A map without cameras has no camera file yet.)
  const savedCams = () => (existsSync(join(k.root, "map", "war3map.w3c.json")) ? k.read("war3map.w3c.json").cameras ?? [] : []);
  const camFrom = async (x, button) => {
    await k.look(x, 0);
    await k.clearToasts();
    if (!(await camButton(button))) fail(`the Cameras tab has no "${button}" button`);
    await k.save();
    return savedCams().map((c) => c.targetX);
  };
  const refusedWord = /outside of the world camera bounds/;
  const cam0 = savedCams().length;
  await k.run("w3.terrain.toggleEnforceCameraBounds");
  let cams = await camFrom(br + 200, "Create from view");
  if (cams.length !== cam0) fail(`Create from view made a camera at ${cams.at(-1)}, past the camera bounds (${br}), with Enforce Camera Bounds on`);
  if (!refusedWord.test(await k.toasts())) fail(`no word on the refused camera: "${await k.toasts()}"`);
  cams = await camFrom(br, "Create from view");
  if (cams.length !== cam0 + 1 || cams.at(-1) !== br) fail(`Create from view on the camera bound itself made ${cams.length - cam0} cameras (${cams.at(-1)}; ${await k.toasts()})`);
  if (refusedWord.test(await k.toasts())) fail("a camera on the camera bound itself was warned about");
  cams = await camFrom(br + 200, "Set from view");
  if (cams.at(-1) !== br) fail(`Set from view took a view past the camera bounds with Enforce Camera Bounds on: the camera is at ${cams.at(-1)}`);
  if (!refusedWord.test(await k.toasts())) fail(`no word on the refused Set from view: "${await k.toasts()}"`);
  // A Target X typed past the bound lands on it (the World Editor's Camera Properties: 3100 became 2816), from inside
  // (control: br - 100 is taken as typed); off, it is taken as typed.
  const typeTargetX = async (x) => { await retype(hands, ".terrain-camera-field input", String(x)); await k.save(); return savedCams().at(-1)?.targetX; };
  if ((await typeTargetX(br - 100)) !== br - 100) fail(`a Target X typed inside the camera bounds wasn't taken: the camera is at ${savedCams().at(-1)?.targetX}`);
  if ((await typeTargetX(br + 250)) !== br) fail(`a Target X typed past the camera bounds left the camera at ${savedCams().at(-1)?.targetX}, not on the bound ${br}, with Enforce Camera Bounds on`);
  const shownX = await page.evaluate(`document.querySelector(".terrain-camera-field input")?.value`);
  if (Number(shownX) !== br) fail(`the Target X box shows "${shownX}" after the typed value was put on the bound ${br}`);
  // A dragged target stops short of the bound (a step past it is refused, as the World Editor's); off, it goes past.
  // The camera 200 inside the bound, its target in the view's middle, dragged right by far more than that.
  const dragTarget = async () => {
    await typeTargetX(br - 200);
    await k.look(br - 200, 0);
    const c = await hands.where(".model-stage canvas");
    await hands.drag({ x: c.x, y: c.y }, { x: c.x + 350, y: c.y }, 30);
    await k.save();
    return savedCams().at(-1)?.targetX;
  };
  const draggedOn = await dragTarget();
  if (!(draggedOn > br - 200 && draggedOn <= br)) fail(`a camera dragged from ${br - 200} past the camera bound ${br} is at ${draggedOn} with Enforce Camera Bounds on (wanted: moved, and not past the bound)`);
  await k.run("w3.terrain.toggleEnforceCameraBounds");
  const draggedOff = await dragTarget();
  if (!(draggedOff > br)) fail(`the same drag with Enforce Camera Bounds off left the camera at ${draggedOff}, not past the bound ${br}`);
  // A camera already past the bound (typed there with the switch off) dragged with it on: a drag that ends inside takes
  // it there, one that ends outside leaves it, outward or inward alike (the World Editor, we-drive 2026-11-18: a camera
  // at 3100 dragged in to 2716.3; one at 3100 dragged out and one at 3000 dragged to about 2940 stayed). The switch is
  // off before and after. 600 past the bound: 20 pixels of this view are about 270 units.
  const past = br + 600;
  const outsideDrag = async (px) => {
    await typeTargetX(past);
    await k.run("w3.terrain.toggleEnforceCameraBounds");
    await k.look(past, 0);
    const c = await hands.where(".model-stage canvas");
    await hands.drag({ x: c.x, y: c.y }, { x: c.x + px, y: c.y }, 30);
    await k.save();
    const x = savedCams().at(-1)?.targetX;
    await k.run("w3.terrain.toggleEnforceCameraBounds");
    return x;
  };
  const inward = await outsideDrag(-350);
  if (!(inward < br - 50)) fail(`a camera at ${past}, past the camera bound ${br}, dragged inward to well inside with Enforce Camera Bounds on is at ${inward} (the World Editor takes it in)`);
  const outward = await outsideDrag(350);
  if (outward !== past) fail(`a camera at ${past} dragged further out with Enforce Camera Bounds on is at ${outward}, wanted it left at ${past}`);
  const shortIn = await outsideDrag(-20);
  if (shortIn !== past) fail(`a camera at ${past} dragged a little inward, still past the bound ${br}, is at ${shortIn}, wanted it left at ${past}`);
  if ((await typeTargetX(br + 250)) !== br + 250) fail(`a Target X typed past the camera bounds with Enforce Camera Bounds off left the camera at ${savedCams().at(-1)?.targetX}, not ${br + 250}`);
  cams = await camFrom(br + 200, "Set from view");
  if (cams.at(-1) !== br + 200) fail(`Set from view with Enforce Camera Bounds off left the camera at ${cams.at(-1)}, not ${br + 200} (${await k.toasts()})`);
  cams = await camFrom(br + 300, "Create from view");
  if (cams.length !== cam0 + 2 || cams.at(-1) !== br + 300) fail(`Create from view past the camera bounds with Enforce Camera Bounds off made ${cams.length - cam0 - 1} cameras (${cams.at(-1)}; ${await k.toasts()})`);

  // The view stops at the map's edge as the World Editor's does, the switch on or off: held to the right from just
  // inside the edge, the arrow key leaves the view looking at the edge (the camera bounds and the playable part are
  // passed on the way: the look starts past both).
  await k.tab("Select");
  const mapRight = offsetX + (cornersX - 1) * 128;
  const targetX = async () => (await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state().camera.target ?? null)()`))?.[0];
  for (const on of [true, false]) {
    if (((await k.setting("terrain.enforceCameraBounds")) !== false) !== on) await k.run("w3.terrain.toggleEnforceCameraBounds");
    await k.look(mapRight - 300, 0);
    await k.focusMap();
    await hands.key("ArrowRight", "ArrowRight", 39);
    const one = await targetX();
    if (!(one > mapRight - 300 && one <= mapRight)) fail(`one press of the right arrow took the view from ${mapRight - 300} to ${one} (Enforce Camera Bounds ${on ? "on" : "off"})`);
    for (let i = 0; i < 12; i++) await hands.key("ArrowRight", "ArrowRight", 39);
    const end = await targetX();
    if (!(Math.abs(end - mapRight) < 0.5)) fail(`the right arrow held at the map's edge left the view at ${end}, not on the edge ${mapRight} (Enforce Camera Bounds ${on ? "on" : "off"})`);
  }

  // Water: four raises of 1000 make a mound whose top is past 2048, where the stored level of a surface at its height ends.
  for (let i = 0; i < 4; i++) {
    const raise = await k.tool("sculpt_terrain", { mode: "raise", amount: 1000, left: 256, bottom: 256, right: 2304, top: 2304, shape: "box" }).then(() => null, (e) => e.message);
    if (raise) return fail(`raising the ground: ${raise}`);
  }
  await k.save();
  const w3e = join(k.root, "map", "war3map.w3e.txt"), raised = hash(w3e);
  // The editor's handle, for onScreen below (a hidden tool group: registered before the tools are chosen).
  await page.evaluate(`(async () => {
    const s = await w3.services.get("w3.terrain");
    window.__limitsGroup?.dispose();
    window.__limitsGroup = s.registerToolGroup({ id: "smoke-limits", title: "smoke-limits", hidden: true, create: (ed) => { window.__limitsEd = ed; return { toolbar: document.createElement("div") }; } });
  })()`);
  await until("the editor's handle", () => page.evaluate(`!!window.__limitsEd`), 20000).catch(() => fail("no terrain editor handle for the limits check"));
  await k.tab("Terrain");
  await page.evaluate(`document.querySelector('button.tool-button[title^="Deep:"]').click()`);
  await k.clearToasts();
  // Where a ground point is on the screen: the view's camera stands on the ground smoothed round it (cameraground.ts),
  // so the middle of the picture isn't the mound's tip; the editor's handle (a hidden tool group) projects the point.
  const onScreen = async (x, y) => {
    const p = await page.evaluate(`(() => {
      const ed = window.__limitsEd, t = ed.terrain;
      const fx = Math.min(Math.max((${x} - t.offsetX) / 128, 0), t.width - 1.000001), fy = Math.min(Math.max((${y} - t.offsetY) / 128, 0), t.height - 1.000001);
      const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j, h = (a, b) => t.corners[(j + b) * t.width + i + a].height;
      const z = (h(0, 0) * (1 - u) + h(1, 0) * u) * (1 - v) + (h(0, 1) * (1 - u) + h(1, 1) * u) * v;
      return ed.project([${x}, ${y}, z]);
    })()`);
    if (!p) throw new Error(`${x}, ${y} isn't on the screen`);
    return { x: p[0], y: p[1] };
  };
  const dropLimitsGroup = () => page.evaluate(`window.__limitsGroup?.dispose(); window.__limitsGroup = null; window.__limitsEd = null;`);
  // A stroke on the mound starts a little below its tip, on the upper slope, which is above 2048 as well. `down` is
  // how far, in pixels.
  const stroke = async (x, y, down = 0) => {
    await k.look(x, y);
    const c = await onScreen(x, y);
    await hands.drag({ x: c.x - (down ? 6 : 40), y: c.y + down }, { x: c.x + (down ? 6 : 40), y: c.y + down });
    await k.save();
  };
  await unfold(page, "Behaviour");
  await hands.click(".model-toggle", "Water limits");
  if ((await k.setting("terrain.enforceWaterLimits")) !== true) fail("the toolbar box didn't switch Enforce Water Height Limits on");
  await stroke(-1024, -1024);
  const low = hash(w3e);
  if (low === raised) fail("deep water on low ground changed nothing with Enforce Water Height Limits on");
  await stroke(1280, 1280, 45);
  if (hash(w3e) !== low) fail("deep water past the limit was drawn with Enforce Water Height Limits on");
  if (!/water/i.test(await k.toasts())) fail(`no word on the refused water: "${await k.toasts()}"`);
  await k.run("w3.terrain.toggleEnforceWaterLimits");
  if ((await k.setting("terrain.enforceWaterLimits")) !== false || (await k.box("Water limits")) !== false) fail("the toggle command didn't switch Enforce Water Height Limits off");
  await stroke(1280, 1280, 45);
  if (hash(w3e) === low) fail("the same stroke with Enforce Water Height Limits off drew nothing");
  await k.tab("Select");

  // A paste whose ground would put water past the limit is refused whole, with the objects that stand on it. The source is the
  // mound with the water drawn on it above, and trees over it (the area dragged out below covers some of them). The area is
  // dragged round where that water is (the stroke's 45 px below the tip came down at about 1280,1088): the water brush
  // flattens the ground within its size + 1 round the clicked corner, the tip too, so the picture of the tip has moved.
  const trees = [];
  for (let x = 896; x <= 1664; x += 128) for (let y = 896; y <= 1664; y += 128) trees.push({ id: "LTlt", x, y });
  await k.tool("place_objects", { objects: trees, ignoreRoom: true });
  await k.save();
  await k.clearToasts();
  await hands.click(".chip", "Area");
  await k.look(1280, 1088);
  const c = await onScreen(1280, 1088);
  await dropLimitsGroup();
  await hands.drag({ x: c.x - 15, y: c.y - 15 }, { x: c.x + 15, y: c.y + 15 });
  const areaShown = () => page.evaluate(`/\\d+ × \\d+ tiles/.test(document.querySelector(".terrain-selection")?.textContent ?? "")`);
  await until("the area", areaShown, 8000).catch(() => fail("no area was selected for the copy"));
  await k.focusMap();
  await hands.key("c", "KeyC", 67, 2);
  await hands.key("Escape", "Escape", 27);
  // The paste needs a ground tile the map no longer has: the most used one (the mound's) is taken out of the list now
  // (Terrain Settings, ✕, Remove). When the paste is refused that tile goes again, and the side list says so at once.
  await openTerrainSettings(page);
  const tileRows = `[...document.querySelectorAll(".terrain-settings .terrain-tilemgr-row")].filter((r) => r.querySelector("img"))`;
  await until("the map's tile list", () => page.evaluate(`${tileRows}.length > 1`), 10000);
  const gone = await page.evaluate(`(() => {
    const rows = ${tileRows}, share = (r) => parseFloat(r.querySelector(".muted")?.textContent ?? "0");
    const top = rows.reduce((a, b) => (share(b) > share(a) ? b : a));
    top.querySelector('button[title^="Remove from the map"]').click();
    return top.querySelector(".terrain-tilemgr-name").textContent;
  })()`);
  await until("the removal's question", () => page.evaluate(`!!document.querySelector(".terrain-tilemgr-row.removing")`), 5000);
  await page.evaluate(`[...document.querySelectorAll(".terrain-tilemgr-row.removing button")].find((b) => b.textContent === "Remove").click()`);
  await settled(page);
  await closeTerrainSettings(page);
  await k.save();
  const groundLine = () => /^ground (.*)$/m.exec(readFileSync(w3e, "utf8"))?.[1].trim().split(" ") ?? [];
  const goneId = /\((\w{4})\)$/.exec(gone)?.[1];
  if (!goneId || groundLine().includes(goneId)) fail(`the tile ${gone} wasn't taken out of the map's list (control): ${groundLine().join(" ")}`);
  await k.tab("Select");
  await k.look(1024, -1536);
  await k.run("w3.terrain.toggleEnforceWaterLimits");
  if ((await k.setting("terrain.enforceWaterLimits")) !== true) fail("Enforce Water Height Limits wasn't switched on again");
  const w3eNow = hash(w3e), treesNow = count();
  await k.clearToasts();
  await k.focusMap();
  await hands.key("v", "KeyV", 86, 2);
  await k.clickMiddle();
  await k.save();
  if (hash(w3e) !== w3eNow) fail("a paste with water past the limit changed the ground with Enforce Water Height Limits on");
  if (count() !== treesNow) fail("a paste whose ground was refused still placed its objects");
  if (!/water/i.test(await k.toasts())) fail(`no word on the refused paste: "${await k.toasts()}"`);
  // The side list: its rows and count are the map's tiles, without the one the refused paste added and took out again.
  await settled(page);
  const side = await page.evaluate(`(() => {
    const head = [...document.querySelectorAll(".model-side h4")].find((e) => e.textContent.startsWith("Ground textures"));
    return { head: head.textContent, rows: [...head.nextElementSibling.querySelectorAll(".model-row")].map((r) => r.children[1].textContent.trim()) };
  })()`);
  const kept = groundLine();
  if (kept.includes(goneId)) fail(`the refused paste left ${goneId} in the map's tile list`);
  if (side.head !== `Ground textures (${kept.length})` || side.rows.join(" ") !== kept.join(" ")) fail(`after the refused paste the side list shows ${side.head}: ${side.rows.join(" ")}; the map has ${kept.join(" ")}`);
  await k.run("w3.terrain.toggleEnforceWaterLimits");
  await k.clickMiddle();
  await k.save();
  if (hash(w3e) === w3eNow || count() <= treesNow) fail(`the same paste with Enforce Water Height Limits off: ground ${hash(w3e) === w3eNow ? "unchanged" : "changed"}, ${count() - treesNow} objects`);
  await hands.key("Escape", "Escape", 27);
  await k.tab("Select");
  await k.verify(fail);
  } finally {
    await page.evaluate(`window.__limitsGroup?.dispose(); window.__limitsGroup = null; window.__limitsEd = null;`).catch(() => {});
    await k?.reset().catch(() => {});
    await page.evaluate(`w3.settings.set("terrain.doodads.snapOnLoad", undefined)`).catch(() => {});
    await restoreWindow(page);
  }
}

/** A box of a picture (fractions of its size): its mean colour, and how far its green lies from the smooth picture
 *  (the standard deviation of each pixel against the mean of its 32 × 32 block: a pattern, not a slow change). */
function colourSpread(page, data, box) {
  return page.evaluate(`(async () => {
    const i = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = "data:image/png;base64," + ${lit(data)}; });
    const c = document.createElement("canvas"); c.width = i.width; c.height = i.height;
    const g = c.getContext("2d"); g.drawImage(i, 0, 0);
    const [x0, y0, x1, y1] = ${lit(box)}.map((f, k) => Math.round(f * (k % 2 ? i.height : i.width)));
    const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0), p = g.getImageData(x0, y0, w, h).data, sum = [0, 0, 0];
    for (let k = 0; k < p.length; k += 4) for (let ch = 0; ch < 3; ch++) sum[ch] += p[k + ch];
    let apart = 0, n = 0;
    for (let by = 0; by < h; by += 32) for (let bx = 0; bx < w; bx += 32) {
      let s = 0, m = 0;
      for (let y = by; y < Math.min(h, by + 32); y++) for (let x = bx; x < Math.min(w, bx + 32); x++) { s += p[(y * w + x) * 4 + 1]; m++; }
      for (let y = by; y < Math.min(h, by + 32); y++) for (let x = bx; x < Math.min(w, bx + 32); x++) { apart += (p[(y * w + x) * 4 + 1] - s / m) ** 2; n++; }
    }
    return { mean: sum.map((s) => s / (p.length / 4)), spread: Math.sqrt(apart / n) };
  })()`);
}

/** How many pixels of a picture are the grid's line colours: `yellow` (every 4 tiles), `white` (the tiles' lines). */
function gridPixels(page, data) {
  return page.evaluate(`(async () => {
    const i = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = "data:image/png;base64," + ${lit(data)}; });
    const c = document.createElement("canvas"); c.width = i.width; c.height = i.height;
    const g = c.getContext("2d"); g.drawImage(i, 0, 0);
    const p = g.getImageData(0, 0, i.width, i.height).data;
    let yellow = 0, white = 0;
    for (let k = 0; k < p.length; k += 4) {
      if (p[k] > 200 && p[k + 1] > 200 && p[k + 2] < 90) yellow++;
      else if (p[k] > 225 && p[k + 1] > 225 && p[k + 2] > 225) white++;
    }
    return { yellow, white };
  })()`);
}

/** The terrain view's starting grid is the setting terrain.grid.default (large unless changed): a view opened after the
 *  change starts with it, one already open keeps its grid. */
async function gridDefault(page, found) {
  const fail = (what) => found.push(`gridDefault: ${what}`);
  await heightKit(page, "GridDefault");
  const TXT = "map/war3map.w3e.txt";
  const grid = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(${lit(TXT)})?.viewCommands?.state()?.grid ?? null)()`);
  const reopen = async () => {
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.editors.open(${lit(TXT)}, "w3.terrainViewer")`);
    await until("the reopened terrain view", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)}`), 30000);
    await settled(page);
  };
  const userGrid = await page.evaluate(`w3.settings.inspect("terrain.grid.default").user ?? null`);
  try {
    await reopen();
    if ((await grid()) !== "large") fail(`a fresh view starts with the grid ${await grid()}, not large`);
    for (const g of ["none", "small", "medium"]) {
      await page.evaluate(`w3.settings.set("terrain.grid.default", ${lit(g)}, "user")`);
      if (g === "none" && (await grid()) !== "large") fail(`the open view changed its grid with the setting: ${await grid()}`);
      await reopen();
      if ((await grid()) !== g) fail(`with the setting at ${g} a fresh view has the grid ${await grid()}`);
    }
  } finally {
    await page.evaluate(`w3.settings.set("terrain.grid.default", ${userGrid === null ? "undefined" : lit(userGrid)}, "user")`);
    await restoreWindow(page);
  }
}

/** The memory lines of the overlay as numbers (MB): { ram, vram } (null: no such line). */
const memoryOf = (text) => {
  const mb = (m) => (m ? Number(m[1]) * (m[2] === "GB" ? 1024 : 1) : null);
  return { ram: mb(/RAM ([\d.]+) (MB|GB)/.exec(text ?? "")), vram: mb(/VRAM about ([\d.]+) (MB|GB)/.exec(text ?? "")) };
};

/** The "Show FPS" setting (terrain.showFps) puts frames per second and frame time in a corner of the terrain view;
 *  off, the overlay is gone. The command Toggle Show FPS flips the setting. It also shows the memory in use: the RAM of
 *  the app and its web view processes (on Linux compared with /proc: the private parts of the app's process tree and
 *  all of their resident memory bracket it) and the graphics memory the view allocated, which rises when objects load. */
async function fpsOverlay(page, found) {
  const fail = (what) => found.push(`fpsOverlay: ${what}`);
  const kit = await heightKit(page, "FpsOverlay");
  const TXT = "map/war3map.w3e.txt";
  await page.evaluate(`w3.editors.open(${lit(TXT)}, "w3.terrainViewer")`);
  await until("the terrain view", () => page.evaluate(`w3.editors.activePath() === ${lit(TXT)}`), 30000);
  await settled(page);
  const badge = () => page.evaluate(`(() => { const e = document.querySelector(".terrain-fps-badge"); return e ? { hidden: e.hidden, shown: e.offsetParent !== null, text: e.textContent } : null; })()`);
  try {
    await page.evaluate(`w3.settings.set("terrain.showFps", undefined, "user")`);
    if ((await badge())?.shown) fail("the overlay shows with the setting at its default (control)");
    await page.evaluate(`w3.commands.execute("w3.terrain.toggleFps")`);
    await until("the overlay", async () => (await badge())?.shown === true, 5000).catch(() => {});
    let b = await badge();
    if (!b?.shown) fail(`no overlay after Toggle Show FPS: ${JSON.stringify(b)}`);
    // A still view shows idle; drawing frames (the camera moves) shows a number.
    await page.evaluate(`(async () => { const v = (await w3.services.get("w3.terrain")).editors.get(${lit(TXT)}); for (let i = 0; i < 40; i++) { v.viewCommands?.redraw?.(); await new Promise((r) => requestAnimationFrame(r)); } })()`);
    b = await badge();
    if (!/idle|fps/.test(b?.text ?? "")) fail(`the overlay says neither idle nor fps: ${b?.text}`);
    // Memory: RAM within what /proc says, VRAM present, and more of it once placed objects (their models' textures) are in.
    await until("the memory lines", async () => memoryOf((await badge())?.text).ram !== null && memoryOf((await badge())?.text).vram !== null, 10000).catch(() => {});
    const before = memoryOf((await badge())?.text);
    if (before.ram === null || before.vram === null) fail(`no RAM or VRAM line: ${JSON.stringify((await badge())?.text)}`);
    else if (page.appPid) {
      const status = (pid, key) => { try { return Number(new RegExp(`${key}:\\s+(\\d+) kB`).exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0) / 1024; } catch { return 0; } };
      const tree = [page.appPid, ...processesBelow(page.appPid)];
      const low = tree.reduce((a, p) => a + status(p, "RssAnon"), 0), high = tree.reduce((a, p) => a + status(p, "VmRSS"), 0);
      if (before.ram < low * 0.6 || before.ram > high * 1.4) fail(`RAM ${before.ram} MB isn't between /proc's private ${low.toFixed(0)} MB and resident ${high.toFixed(0)} MB (${tree.length} processes)`);
    }
    await kit.tool("place_objects", { objects: [{ id: "Hpal", x: 0, y: 0, player: 1 }, { id: "ngol", x: 768, y: 0 }, { id: "nwgt", x: 0, y: 768 }, { id: "hfoo", x: 768, y: 768, player: 1 }], ignoreRoom: true });
    await until("the VRAM line to rise with the objects", async () => (memoryOf((await badge())?.text).vram ?? 0) > (before.vram ?? 0), 30000).catch(() => {});
    const after = memoryOf((await badge())?.text);
    if (!((after.vram ?? 0) > (before.vram ?? 0))) fail(`VRAM didn't rise with four placed objects: ${before.vram} MB then ${after.vram} MB`);
    // With the minimap panel on too, the badge overlaps neither it nor another corner note.
    await page.evaluate(`w3.settings.set("terrain.minimap.panel", true, "user")`);
    await until("the minimap panel", () => page.evaluate(`(() => { const e = document.querySelector(".terrain-minimap"); return !!e && e.offsetParent !== null; })()`), 5000).catch(() => {});
    const rects = await page.evaluate(`(() => { const r = (s) => { const e = document.querySelector(s); if (!e || e.offsetParent === null) return null; const b = e.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; }; return { fps: r(".terrain-fps-badge"), map: r(".terrain-minimap"), stage: r(".model-stage") }; })()`);
    if (!rects.fps || !rects.map) fail(`badge or minimap panel not shown to compare: ${JSON.stringify(rects)}`);
    else if (rects.fps[0] < rects.map[2] && rects.map[0] < rects.fps[2] && rects.fps[1] < rects.map[3] && rects.map[1] < rects.fps[3]) fail(`the badge ${JSON.stringify(rects.fps)} overlaps the minimap panel ${JSON.stringify(rects.map)}`);
    await page.evaluate(`w3.commands.execute("w3.terrain.toggleFps")`);
    await until("the overlay gone", async () => (await badge())?.shown === false, 5000).catch(() => {});
    if ((await badge())?.shown) fail("the overlay stays with the setting off");
  } finally {
    await page.evaluate(`w3.settings.set("terrain.showFps", undefined, "user")`);
    await page.evaluate(`w3.settings.set("terrain.minimap.panel", undefined, "user")`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The World Editor's camera mouse drags (we-drive 2026-11-29, spec camera-mouse): the right button pans, with Ctrl it
 *  turns and tilts, with Shift it zooms, with Ctrl+Shift it moves the far clipping (a drag down: farther); the middle
 *  and left buttons leave the camera. Each is a binding of the Keyboard Shortcuts editor, so one rebound there moves it. */
async function cameraMouseDrags(page, found) {
  const fail = (what) => found.push(`camera mouse drags: ${what}`);
  const k = await heightKit(page, "CameraMouse");
  try {
    const cam = async () => (await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state() ?? null)()`)).camera;
    const where = await k.hands.where(".model-stage canvas");
    /** A drag of `dx`, `dy` pixels in four moves (the zoom and the clipping count every move), as page events. */
    const drag = async (button, mods, dx, dy) => {
      const at = (i) => `clientX: ${where.x + (dx * i) / 4}, clientY: ${where.y + (dy * i) / 4}`;
      const ev = (type, i, buttons) => `new MouseEvent(${lit(type)}, { button: ${button}, buttons: ${buttons}, ctrlKey: ${!!mods.ctrl}, shiftKey: ${!!mods.shift}, altKey: ${!!mods.alt}, bubbles: true, cancelable: true, ${at(i)} })`;
      await page.evaluate(`document.querySelector(".model-stage canvas").dispatchEvent(${ev("mousedown", 0, [1, 4, 2][button])})`);
      for (let i = 1; i <= 4; i++) await page.evaluate(`window.dispatchEvent(${ev("mousemove", i, [1, 4, 2][button])})`);
      await page.evaluate(`window.dispatchEvent(${ev("mouseup", 4, 0)})`);
      await settled(page);
    };
    await k.look(0, 0);
    await k.focusMap();
    const start = await cam();
    if (start.farZ !== 50000) fail(`the far clipping is ${start.farZ} when the map opens, not 50000`);
    const moved = (a, b) => Math.hypot(a.target[0] - b.target[0], a.target[1] - b.target[1]);
    // The right button pans: 120 px across and 120 down move the target, 1.4748 times as far down as across (the
    // editor's 170.92 and 252.08), and leave the angles, the distance and the clipping.
    await drag(2, {}, 120, 0);
    const across = await cam();
    await drag(2, {}, 0, 120);
    const down = await cam();
    const a = moved(start, across), b = moved(across, down);
    if (!(a > 1) || across.yaw !== start.yaw || across.pitch !== start.pitch || across.distance !== start.distance || across.farZ !== start.farZ) fail(`a right drag of 120 px gave ${lit(across)} from ${lit(start)}`);
    if (Math.abs(b / a - 1.4748) > 0.02) fail(`pans of ${a} across and ${b} down for 120 px each: not the editor's ratio of 1.4748`);
    // Ctrl: turns by 0.0668 degrees a pixel across and tilts by 0.0985 down, the target and the distance stay.
    const before = await cam();
    await drag(2, { ctrl: true }, 120, 120);
    const turned = await cam();
    const deg = (r) => (r * 180) / Math.PI;
    if (Math.abs(deg(before.yaw - turned.yaw) - 8.012) > 0.05) fail(`Ctrl+right drag of 120 px across turned the yaw by ${deg(before.yaw - turned.yaw)} degrees, not 8.012`);
    if (Math.abs(deg(turned.pitch - before.pitch) - 11.816) > 0.05) fail(`Ctrl+right drag of 120 px down tilted the pitch by ${deg(turned.pitch - before.pitch)} degrees, not 11.816`);
    if (moved(before, turned) > 1e-6 || turned.distance !== before.distance) fail(`Ctrl+right drag moved the target or the distance: ${lit(turned)} from ${lit(before)}`);
    // Shift: a drag down zooms out, one up back in; Studio's distance times 1 + 0.00035 a pixel down, per move.
    await drag(2, { shift: true }, 0, 120);
    const out = await cam();
    if (!(Math.abs(out.distance / turned.distance - 1.0427) < 0.002)) fail(`Shift+right drag of 120 px down took the distance from ${turned.distance} to ${out.distance}, not 4.27% farther`);
    if (out.yaw !== turned.yaw || out.pitch !== turned.pitch || out.farZ !== turned.farZ) fail(`Shift+right drag turned the view or moved the clipping: ${lit(out)}`);
    await drag(2, { shift: true }, 0, -120);
    if (!((await cam()).distance < out.distance)) fail("Shift+right drag up didn't bring the view nearer");
    const back = await cam();
    await drag(2, { shift: true }, 120, 0);
    if ((await cam()).distance !== back.distance) fail(`Shift+right drag across changed the distance: ${(await cam()).distance} from ${back.distance}`);
    // Ctrl+Shift: the far clipping 126.0 farther at the editor's distance 3000 for 120 px down; across nothing.
    const c0 = await cam();
    await drag(2, { ctrl: true, shift: true }, 0, 120);
    const c1 = await cam();
    const want = 0.00035 * 120 * c0.distance;
    if (Math.abs(c1.farZ - c0.farZ - want) > want * 0.01) fail(`Ctrl+Shift+right drag of 120 px down moved the far clipping by ${c1.farZ - c0.farZ}, not ${want}`);
    if (c1.distance !== c0.distance || c1.yaw !== c0.yaw || moved(c0, c1) > 1e-6) fail(`Ctrl+Shift+right drag moved the camera: ${lit(c1)} from ${lit(c0)}`);
    await drag(2, { ctrl: true, shift: true }, 0, -120);
    if (Math.abs((await cam()).farZ - c0.farZ) > 1e-6 * c0.farZ) fail(`the clipping drag up isn't the clipping drag down back: ${(await cam()).farZ} from ${c0.farZ}`);
    const c2 = await cam();
    await drag(2, { ctrl: true, shift: true }, 120, 0);
    if ((await cam()).farZ !== c2.farZ) fail("a Ctrl+Shift drag across moved the far clipping");
    // The middle button and the left leave the camera (the editor's, as the middle button pans nothing there); the
    // bindings are the Keyboard Shortcuts editor's.
    const still = await cam();
    await drag(1, {}, 120, 120);
    await drag(0, {}, 120, 120);
    const after = await cam();
    if (JSON.stringify(after) !== JSON.stringify(still)) fail(`a middle and a left drag moved the camera: ${lit(after)} from ${lit(still)}`);
    const keys = await page.evaluate(`w3.keybindings.labelFor("w3.terrain.camera.translate") + "|" + w3.keybindings.labelFor("w3.terrain.camera.rotate") + "|" + w3.keybindings.labelFor("w3.terrain.camera.zoomDrag") + "|" + w3.keybindings.labelFor("w3.terrain.camera.clipDrag")`);
    if (keys !== "Right Button|Ctrl+Right Button|Shift+Right Button|Ctrl+Shift+Right Button") fail(`the drags are bound to ${keys}`);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`);
    await restoreWindow(page);
  }
}

/** The terrain view's toggles in three labelled groups (View, Overlays, Behaviour), each one also a command, and what
 *  game view does to them: greyed with the note "Forced by game view", showing what the view draws then (Fog and
 *  Effects on, Doodads on though the choice is off, Regions off). Nothing is edited; the map is left saved. */
async function toggleGroups(page, found) {
  const fail = (what) => found.push(`toggle groups: ${what}`);
  const k = await heightKit(page, "ToggleGroups");
  try {
    const NOTE = "Forced by game view (V)";
    const run = (id) => page.evaluate(`w3.commands.execute(${lit(id)}).then(() => null, (e) => String(e))`);
    const state = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state() ?? null)()`);
    const box = (label) => page.evaluate(`(() => { const l = [...document.querySelectorAll(".model-toggle")].find((l) => l.textContent.trim() === ${lit(label)}); const i = l?.querySelector("input"); return i ? { checked: i.checked, disabled: i.disabled, title: l.title, group: l.closest("[data-group]")?.dataset.group ?? null } : null; })()`);
    await until("the terrain view's toolbar", async () => (await state()) !== null && (await box("Doodads")) !== null, 20000);
    if ((await state()).gameView) await run("w3.terrain.toggleGameView");
    await until("game view off", async () => !(await state()).gameView, 5000);
    // Groups and members.
    const groups = JSON.parse(await page.evaluate(`JSON.stringify(Object.fromEntries([...document.querySelectorAll(".model-toggle-group")].map((g) => [g.dataset.group, { labels: [...g.querySelectorAll(".model-toggle")].map((l) => l.textContent.trim()), selects: g.querySelectorAll("select").length, title: g.querySelector(".model-toggle-group-title")?.textContent }])))`));
    const WANT = {
      View: ["Foliage", "Doodads", "Units", "Water", "Blight", "Cliffs", "Effects", "Animate", "Lighting", "Fog", "Weather", "Shadows", "Boundary", "Minimap"],
      // Subterrains: every new map is split (one subterrain main).
      Overlays: ["Height map", "Ground pathing", "Naval pathing", "Regions", "Camera objects", "Light ranges", "Camera bounds", "Info", "Acquire ranges", "Subterrains"],
      Analysis: ["Doodad density", "Blocked pathing", "Start distance", "Replay orders"],
      Behaviour: ["Water limits", "Keep pasted height", "Reset fixed heights", "Enforce camera bounds"],
    };
    const SELECTS = { View: 3, Overlays: 1, Analysis: 0, Behaviour: 0 };
    if (JSON.stringify(Object.keys(groups)) !== JSON.stringify(Object.keys(WANT))) fail(`groups ${lit(Object.keys(groups))}`);
    for (const [g, want] of Object.entries(WANT)) {
      const has = groups[g];
      if (!has || JSON.stringify(has.labels) !== JSON.stringify(want)) fail(`${g} holds ${lit(has?.labels)}, not ${lit(want)}`);
      if (has && (has.selects !== SELECTS[g] || has.title !== g)) fail(`${g}: ${has.selects} selects, title ${has.title}`);
    }
    // Folded, a group is its name alone (its boxes take no room); its name unfolds and folds it, which is kept, and the
    // open one comes after the folded ones.
    const shape = () => page.evaluate(`(() => Object.fromEntries([...document.querySelectorAll(".model-toggle-group")].map((g) => [g.dataset.group,
      { open: g.querySelector(".model-toggle-group-title").getAttribute("aria-expanded"), shown: [...g.querySelectorAll(".model-toggle")].filter((l) => l.getBoundingClientRect().width > 0).length, x: g.getBoundingClientRect().x, y: g.getBoundingClientRect().y }])))()`);
    const press = (name) => page.evaluate(`document.querySelector(${lit(`.model-toggle-group[data-group="${name}"] > .model-toggle-group-title`)}).click()`);
    // Earlier checks of the run may have left some open (kept per user): fold those first. A click flips the kept list,
    // not the box, so a box open against an empty list (a toolbar of an earlier check still in the page) is clicked twice.
    await page.evaluate(`localStorage.setItem("w3.terrain.openGroups", "[]")`);
    await page.evaluate(`document.querySelectorAll(".model-toggle-group:not(.closed) > .model-toggle-group-title").forEach((b) => { b.click(); b.click(); })`);
    await page.evaluate(`localStorage.setItem("w3.terrain.openGroups", "[]")`);
    const folded = await shape();
    if (Object.values(folded).some((g) => g.open !== "false" || g.shown)) fail(`the groups don't fold: ${lit(folded)}`);
    await press("View");
    const one = await shape();
    if (one.View.open !== "true" || one.View.shown !== WANT.View.length || one.Overlays.shown) fail(`after View's name: ${lit(one)}`);
    if (!(one.Overlays.y < one.View.y || (one.Overlays.y === one.View.y && one.Overlays.x < one.View.x))) fail(`the open View group doesn't follow the folded Overlays: ${lit(one)}`);
    const keptOpen = await page.evaluate(`localStorage.getItem("w3.terrain.openGroups")`);
    if (keptOpen !== `["View"]`) fail(`the open groups are kept as ${lit(keptOpen)}`);
    await press("View");
    if ((await shape()).View.shown) fail("View's name doesn't fold the group again");
    // Every toggle is a command: the command flips its box, and the same command flips it back.
    const COMMANDS = {
      Foliage: "toggleFoliage", Doodads: "toggleDoodads", Units: "toggleUnits", Water: "toggleWater", Blight: "toggleBlight", Cliffs: "toggleCliffs", Effects: "toggleEffects",
      Animate: "toggleAnimate", Lighting: "toggleLighting", Fog: "toggleFogEffects", Weather: "toggleWeather", Shadows: "toggleShadows", Boundary: "toggleBoundary", Minimap: "toggleMinimap",
      "Height map": "toggleHeightMap", "Ground pathing": "toggleGroundPathing", "Naval pathing": "toggleNavalPathing", Regions: "toggleRegions", "Camera objects": "toggleCameraObjects",
      "Light ranges": "toggleLightRanges", "Camera bounds": "toggleCameraBounds", Info: "toggleInfoDisplay", "Acquire ranges": "toggleAcquireRanges", Subterrains: "toggleSubterrains",
      "Doodad density": "toggleDoodadDensity", "Blocked pathing": "toggleBlockedPathing", "Start distance": "toggleStartDistance",
      "Water limits": "toggleEnforceWaterLimits", "Keep pasted height": "togglePreserveCopiedHeight", "Reset fixed heights": "toggleResetFixedHeights", "Enforce camera bounds": "toggleEnforceCameraBounds",
    };
    for (const [label, cmd] of Object.entries(COMMANDS)) {
      const before = (await box(label))?.checked;
      for (const [step, to] of [["on", !before], ["back", before]]) {
        const err = await run(`w3.terrain.${cmd}`);
        if (err) { fail(`${cmd}: ${err}`); break; }
        await until(`${label} ${step}`, async () => (await box(label)).checked === to, 5000).catch(() => fail(`${cmd} didn't take the ${label} box ${step}`));
      }
    }
    // Each cycle changes something: the state (terrain, grid) or the setting (sky, hour) differs afterwards.
    const cycled = async () => ({ view: await state(), sky: await page.evaluate(`w3.settings.get("terrain.sky")`), hour: await page.evaluate(`w3.settings.get("terrain.lighting.hour", 12)`) });
    for (const [cmd, what, differs] of [["cycleSky", "Sky", (a, b) => a.sky !== b.sky], ["nextTimeOfDay", "Time of day", (a, b) => a.hour !== b.hour], ["cycleTerrainDisplay", "Terrain", (a, b) => a.view.terrain !== b.view.terrain], ["cycleGrid", "Grid", (a, b) => a.view.grid !== b.view.grid]]) {
      const was = await cycled();
      const err = await run(`w3.terrain.${cmd}`);
      if (err) { fail(`${cmd} (${what}): ${err}`); continue; }
      await until(`${what} changed`, async () => differs(was, await cycled()), 5000).catch(() => fail(`${cmd} (${what}) changed nothing`));
    }
    await page.evaluate(`w3.settings.set("terrain.lighting.hour", undefined, "user")`);
    await page.evaluate(`w3.settings.set("terrain.sky", undefined, "user")`);
    for (let i = 0; i < 4; i++) await run("w3.terrain.cycleTerrainDisplay");
    for (let i = 0; i < 4; i++) await run("w3.terrain.cycleGrid");
    // Effects and Cliffs have a tooltip of their own.
    for (const label of ["Effects", "Cliffs"]) if (!(await box(label))?.title) fail(`the ${label} box has no tooltip`);
    // The naval toggle says what its colours are: light red where ships can't sail (the control is another box's tooltip).
    const navalTip = (await box("Naval pathing"))?.title ?? "";
    if (!/ships can't sail/.test(navalTip) || !/light red/.test(navalTip)) fail(`the Naval pathing tooltip reads ${lit(navalTip)}, not light red where ships can't sail`);
    if (/light red/.test((await box("Ground pathing"))?.title ?? "")) fail("the Ground pathing tooltip also says light red (the naval check can't tell the boxes apart)");
    // Game view: Doodads off and Fog off first; greyed, they show what is drawn.
    await run("w3.terrain.toggleDoodads");
    await page.evaluate(`w3.settings.set("terrain.fog", false, "user")`);
    await until("Fog unchecked", async () => !(await box("Fog")).checked, 5000);
    await run("w3.terrain.toggleGameView");
    await until("game view on", async () => (await state()).gameView, 5000);
    const GREYED = ["Foliage", "Doodads", "Units", "Water", "Blight", "Cliffs", "Effects", "Lighting", "Fog", "Weather", "Shadows", ...WANT.Overlays, ...WANT.Analysis];
    for (const label of Object.values(WANT).flat()) {
      const b = await box(label);
      const grey = GREYED.includes(label);
      if (b.disabled !== grey) fail(`${label} is ${b.disabled ? "" : "not "}greyed in game view`);
      if (grey && b.title !== NOTE) fail(`${label}'s tooltip in game view is "${b.title}"`);
      if (!grey && (b.title === NOTE || !b.title)) fail(`${label} isn't greyed but its tooltip is "${b.title}"`);
    }
    for (const label of ["Foliage", "Doodads", "Units", "Water", "Blight", "Cliffs", "Effects", "Lighting", "Fog", "Weather"]) if (!(await box(label)).checked) fail(`${label} is greyed unchecked, but game view draws it`);
    for (const label of WANT.Overlays) if ((await box(label)).checked) fail(`${label} is greyed checked, but game view doesn't draw it`);
    // Back out: the choices are as they were, and the tooltips are the boxes' own.
    await run("w3.terrain.toggleGameView");
    await until("game view off", async () => !(await state()).gameView, 5000);
    for (const label of ["Doodads", "Fog"]) {
      const b = await box(label);
      if (b.checked || b.disabled || b.title === NOTE || !b.title) fail(`${label} after game view: ${lit(b)}`);
    }
    await run("w3.terrain.toggleDoodads");
    await page.evaluate(`w3.settings.set("terrain.fog", undefined, "user")`);
    await k.save();
  } finally {
    await restoreWindow(page);
  }
}

/** The terrain view's toolbar never takes the canvas away: with the view squeezed to a narrow column (the window itself
 *  can't be resized from here, so the viewer's own box is) the toolbar keeps to its cap and scrolls, the canvas stays
 *  at least 300 px high, the two don't overlap and the groups' boxes don't intersect. Nothing is edited. */
async function toolbarNarrow(page, found) {
  const fail = (what) => found.push(`toolbar narrow: ${what}`);
  const k = await heightKit(page, "ToolbarNarrow");
  try {
    await until("the terrain view's toolbar", () => page.evaluate(`!!document.querySelector(".model-toolbar .model-toggle-group") && !!document.querySelector(".model-canvas")`), 20000);
    const measure = () => page.evaluate(`(() => {
      const v = document.querySelector(".model-viewer"), r = (e) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
      return { viewer: r(v), toolbar: r(v.querySelector(".model-toolbar")), canvas: r(v.querySelector(".model-canvas")), groups: [...v.querySelectorAll(".model-toggle-group")].map((g) => ({ name: g.dataset.group, ...r(g) })),
        scrolls: v.querySelector(".model-toolbar").scrollHeight > v.querySelector(".model-toolbar").clientHeight };
    })()`).then((x) => x);
    const squeeze = (w) => page.evaluate(`(() => { const v = document.querySelector(".model-viewer"); v.style.width = "${w}px"; v.style.height = "1000px"; v.style.maxHeight = "none"; v.style.overflow = "hidden"; v.style.flex = "none"; })()`);
    const unsqueeze = () => page.evaluate(`(() => { const v = document.querySelector(".model-viewer"); for (const p of ["width", "height", "maxHeight", "overflow", "flex"]) v.style[p] = ""; })()`);
    for (const name of ["View", "Overlays", "Behaviour"]) await unfold(page, name);
    const hit = (a, b) => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
    for (const w of [800, 500, 400]) {
      await squeeze(w);
      await new Promise((r) => setTimeout(r, 400));
      const m = await measure();
      if (m.canvas.h < 300) fail(`${w} px wide: the canvas is ${m.canvas.w}x${m.canvas.h}, the toolbar ${m.toolbar.h} px high`);
      if (m.toolbar.y + m.toolbar.h > m.canvas.y + 0.5) fail(`${w} px wide: the toolbar (to ${m.toolbar.y + m.toolbar.h}) overlaps the canvas (from ${m.canvas.y})`);
      if (m.toolbar.h > 0.36 * m.viewer.h) fail(`${w} px wide: the toolbar takes ${m.toolbar.h} of ${m.viewer.h} px`);
      for (let i = 0; i < m.groups.length; i++) for (let j = i + 1; j < m.groups.length; j++) if (hit(m.groups[i], m.groups[j])) fail(`${w} px wide: the ${m.groups[i].name} and ${m.groups[j].name} groups intersect`);
      if (w === 400 && !m.scrolls) fail("at 400 px the toolbar doesn't scroll (control: it should have more than it shows)");
    }
    // Folded again, the toolbar is a few lines where it filled its cap.
    await squeeze(800);
    await new Promise((r) => setTimeout(r, 400));
    const unfolded = (await measure()).toolbar.h;
    await page.evaluate(`document.querySelectorAll(".model-toggle-group:not(.closed) > .model-toggle-group-title").forEach((b) => b.click())`);
    const low = (await measure()).toolbar.h;
    console.log(`  800 px wide: the toolbar is ${unfolded} px high with its groups open, ${low} folded`);
    if (!(low <= 130 && low < unfolded * 0.6)) fail(`800 px wide: the toolbar is ${low} px high with its groups folded, ${unfolded} with them open`);
    await unsqueeze();
    await k.save();
  } finally {
    await page.evaluate(`(() => { const v = document.querySelector(".model-viewer"); if (v) for (const p of ["width", "height", "maxHeight", "overflow", "flex"]) v.style[p] = ""; })()`).catch(() => {});
    await restoreWindow(page);
  }
}

async function viewCommands(page, found) {
  const { args, size } = NEW_MAPS.find((m) => m.args.water === "deep");
  const fail = (what) => found.push(`new map "${args.name}": ${what}`);
  try {
    const folder = join(work, "view-map");
    mkdirSync(folder, { recursive: true });
    const tool = mcpTool(page);
    await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
    await tool("new_map", { ...args, folder });
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    await tool("place_objects", { objects: [{ id: "LTlt", x: 0, y: 0 }, { id: "CPct", x: 512, y: 512 }], ignoreRoom: true });
    await tool("place_objects", { objects: [{ id: "hfoo", x: 256, y: 0, player: 1 }], ignoreRoom: true });
    await tool("place_objects", { objects: [{ id: "ratf", x: -256, y: 0, player: 1 }], ignoreRoom: true });
    await tool("save_project");
    await settled(page);
    await viewCommandsOn(page, fail, join(work, "view-shots"), size);
  } finally {
    await restoreWindow(page);
    await resetViewSettings(page).catch(() => {});
  }
}

/** The terrain viewer's View commands, through the command palette's own entry point: what each shows is
 *  judged on the window's picture (which has to change when a layer goes on, and come back when it goes off),
 *  and where the camera goes on the editor's own state. The pictures stay in `shots` to look at. */
async function viewCommandsOn(page, fail, shots, size) {
  const bad = (what) => fail(`view commands: ${what}`);
  mkdirSync(shots, { recursive: true });
  const run = (id) => page.evaluate(`w3.commands.execute(${lit(id)}).then(() => null, (e) => String(e))`);
  const state = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state() ?? null)()`);
  const picture = async (name) => {
    const data = await mapPicture(page);
    writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
    return data;
  };
  const differ = (a, b) => pixelsApart(page, a, b);
  // The map (`size` tiles) lies around the origin, its playable part inside the border of the map's info.
  const [bl, br, bb, bt] = JSON.parse(await page.evaluate(`w3.workspace.readText("map/war3map.w3i.json")`)).cameraComplements;
  const [w, h] = size.map((n) => n * 64);
  const side = Math.max((size[0] - bl - br) * 128, (size[1] - bb - bt) * 128);
  /** Where the World Editor shows the map with View Entire Map, as fractions of the view from its top left: the
   *  playable part's larger side across 932.6 of its 1184 pixels, the playable middle 221.9 of 844 down, and its
   *  4:3 projection squashing up and down by (4/3) / (1184/844) (viewcmds.ts viewOfMap). */
  const weMap = {
    left: 0.5 - (932.6 / 1184) * w / side, right: 0.5 + (932.6 / 1184) * w / side,
    south: 221.9 / 844 + (932.6 / 1184) * (4 / 3) * (bb * 128 + ((size[1] - bb - bt) * 128) / 2) / side,
    edge: (932.6 / 1184) * bl * 128 / side,
  };
  /** View Entire Map as the World Editor's: straight down (nearly), north up, the map's sides and its south edge where
   *  the editor shows them (within 6 of 1184 pixels). */
  const entireMap = (s, when) => {
    const c = s.camera;
    const eye = [c.target[0] + c.distance * Math.cos(c.pitch) * Math.cos(c.yaw), c.target[1] + c.distance * Math.cos(c.pitch) * Math.sin(c.yaw), c.target[2] + c.distance * Math.sin(c.pitch)];
    const f = c.target.map((v, i) => v - eye[i]), fl = Math.hypot(...f), fw = f.map((v) => v / fl);
    const rl = Math.hypot(fw[0], fw[1]), right = [fw[1] / rl, -fw[0] / rl, 0];
    const up = [right[1] * fw[2] - right[2] * fw[1], right[2] * fw[0] - right[0] * fw[2], right[0] * fw[1] - right[1] * fw[0]];
    const t = Math.tan(c.fov / 2);
    /** Where a ground point shows, as fractions of the view from its top left. */
    const at = (x, y) => {
      const d = [x - eye[0], y - eye[1], c.target[2] - eye[2]], dot = (v) => d[0] * v[0] + d[1] * v[1] + d[2] * v[2], depth = dot(fw);
      return { x: (dot(right) / depth / (t * c.aspect) + 1) / 2, y: (1 - dot(up) / depth / t) / 2 };
    };
    const sw = at(-w, -h), se = at(w, -h);
    const fine = c.pitch > 1.5 && Math.abs(c.yaw + Math.PI / 2) < 1e-6 && Math.abs(sw.x - weMap.left) < 0.005 && Math.abs(se.x - weMap.right) < 0.005 &&
      Math.abs(sw.y - weMap.south) < 0.007 && Math.abs(se.y - weMap.south) < 0.007;
    if (!fine) bad(`View Entire Map ${when}: pitch ${c.pitch}, yaw ${c.yaw}, the map's south-west at ${lit(sw)}, south-east at ${lit(se)} (the editor's: ${lit(weMap)})`);
  };
  // No water (it ripples) and no animation, so that the same view is the same picture.
  await page.evaluate(`w3.settings.set("terrain.animate", false)`);
  await page.evaluate(`[...document.querySelectorAll(".model-toggle")].filter((l) => ["Water", "Effects"].includes(l.textContent.trim())).forEach((l) => l.querySelector("input").click())`);
  await settled(page);
  /** A tab of the terrain editor opened, and the app at rest. */
  const openTab = async (name) => {
    await page.evaluate(`[...document.querySelectorAll(".terrain-tab")].find((b) => b.textContent === ${lit(name)}).click()`);
    await until(`the ${name} tab`, () => page.evaluate(`document.querySelector(".terrain-tab.on")?.textContent === ${lit(name)}`), 5000);
    await settled(page);
  };
  await plainGridView(page);
  const start = await state();
  if (!start) return bad("the terrain editor has no view commands");
  // A camera object to see (close to the unit placed at 256, 0), kept to put back.
  const cameras = await page.evaluate(`w3.workspace.readText("map/war3map.w3c.json")`);
  await page.evaluate(`w3.workspace.writeText("map/war3map.w3c.json", JSON.stringify({ format: "w3proj.cameras/1", version: 3, cameras: [{ name: "Smoke Camera", targetX: 0, targetY: 0, zOffset: 0, rotation: 90, angleOfAttack: 304, distance: 600, roll: 0, fieldOfView: 70, farZ: 5000, nearZ: 100 }] }))`);
  // Closing the toasts: they sit over the map.
  await page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);

  /** Each of these changes the picture, and pressing it again brings the plain picture back. */
  const trial = async (plain, noise, id, key, name, least) => {
    const err = await run(id);
    if (err) return bad(`${id}: ${err}`);
    const on = await state();
    if (!on[key] || (key === "grid" && on.grid !== name.slice(5))) bad(`${id} didn't switch ${key} on (${lit(on[key])})`);
    const changed = await differ(plain, await picture(name));
    if (changed < least + noise) bad(`${name} changed ${changed} pixels on screen`);
    await run(id);
    if (key === "grid" ? (await state()).grid !== "none" : (await state())[key]) bad(`${id} twice left ${key} on`);
    const back = await differ(plain, await picture(`${name}-off`));
    if (back > noise + 100) bad(`${name} off isn't the plain picture again (${back} pixels differ)`);
  };
  /** The same view twice differs by almost nothing: the control that tells a layer's difference from noise. */
  const settle = async (name) => {
    // Textures and models load while the first pictures are taken: the view at rest first (picture waits for it).
    await picture(`${name}-warmup`);
    const plain = await picture(name), noise = await differ(plain, await picture(`${name}-again`));
    if (noise > 200) bad(`the same view gave two pictures ${noise} pixels apart, so no layer can be judged`);
    return { plain, noise };
  };

  // The whole map, water and all: the layers that cover ground.
  await run("w3.terrain.viewEntireMap");
  entireMap(await state(), "at first");
  const far = await settle("plain");
  await trial(far.plain, far.noise, "w3.terrain.toggleNavalPathing", "naval", "naval", 2000);
  // As the World Editor's: the map's edge (the west one, inside the view's left side) flat brown over its dark,
  // and the sailable water left as it is. Its colours were measured with the editor's Foliage off (the farm's default,
  // docs/testing/foliage.md "The border"; branch-rounds.md we-compare-13 (4)), so they are held with View > Foliage off:
  // HD's grass on this Lgrs map stands over the View layers, and its blades (full-size at every distance since
  // we-foliage-checks, FOLIAGE_MIP_CAP) darkened the border's brown by 7 levels.
  const foliageOff = await run("w3.terrain.toggleFoliage");
  if (foliageOff) bad(`w3.terrain.toggleFoliage: ${foliageOff}`);
  const bare = await picture("naval-plain");
  await run("w3.terrain.toggleNavalPathing");
  const naval = await picture("naval-colours");
  await run("w3.terrain.toggleNavalPathing");
  await run("w3.terrain.toggleFoliage");
  const edgeBox = [weMap.left + weMap.edge * 0.2, 0.4, weMap.left + weMap.edge * 0.8, 0.6], waterBox = [0.25, 0.4, 0.35, 0.6];
  const [edge0, edge1] = [await meanColour(page, bare, edgeBox), await meanColour(page, naval, edgeBox)];
  const [water0, water1] = [await meanColour(page, far.plain, waterBox), await meanColour(page, naval, waterBox)];
  const round = (c) => c.map(Math.round).join(",");
  // The editor's half of the edge's dark and half of 211.5, 93.5, 25.5 (viewcmds.ts NAVAL_EDGE), drawn over the dark, not
  // under it: in plain sRGB in SD, in linear light in HD.
  const hdMode = (await page.evaluate(`w3.settings.get("game.graphicsMode") ?? "hd"`)) !== "sd";
  const dec = (v) => ((v / 255 + 0.055) / 1.055) ** 2.4, enc = (l) => 255 * (1.055 * l ** (1 / 2.4) - 0.055);
  const navalWant = edge0.map((v, i) => (hdMode ? enc(dec(v) / 2 + dec([211.5, 93.5, 25.5][i]) / 2) : v / 2 + [211.5, 93.5, 25.5][i] / 2));
  if (edge1.some((v, i) => Math.abs(v - navalWant[i]) > 6) || edge0[0] > 80) bad(`the naval layer over the map's edge isn't the editor's see-through brown: ${round(edge0)} became ${round(edge1)}, not ${round(navalWant)}`);
  if (water0.some((v, i) => Math.abs(v - water1[i]) > 6)) bad(`the naval layer covers sailable water: ${round(water0)} became ${round(water1)}`);
  // Pathing - Ground over the map's edge is the editor's flat grey (we-drive, border128x96, 2026-11-14: 137, 138, 137),
  // water on and off, drawn over the border's dark and its water (Studio's was purple, and gone under deep water).
  await run("w3.terrain.toggleGroundPathing");
  const groundPicture = await picture("ground-edge");
  const groundEdge = await meanColour(page, groundPicture, edgeBox);
  const groundWater = await meanColour(page, groundPicture, waterBox);
  await run("w3.terrain.toggleGroundPathing");
  // The layer lies over the water, at any depth (we-drive, a flat map of eight depths, 2026-11-14: the same purple all
  // over; the water's own blue-green is far from it), blended in linear light (viewcmds.ts GROUND_PATHING_ALPHA).
  if (Math.max(...groundWater.map((v, i) => Math.abs(v - water0[i]))) < 25) bad(`Pathing - Ground doesn't show over the water: ${round(water0)} became ${round(groundWater)}`);
  if (groundEdge.some((v, i) => Math.abs(v - [137, 138, 137][i]) > 12)) bad(`Pathing - Ground over the map's edge isn't the editor's flat grey: ${round(groundEdge)}`);
  // As the World Editor's (we-drive, map 03 and HillsbradCreek, 2026-11-12): black past the map's edge (Studio's was
  // 28, 31, 36), the border's ground keeping about 15 % of its colour (Studio's kept 35 %), and the border's water black.
  const voidBox = [0.02, 0.4, Math.max(0.03, weMap.left - 0.03), 0.6], insideBox = [weMap.left + weMap.edge * 1.3, 0.4, weMap.left + weMap.edge * 1.7, 0.6];
  const voidColour = await meanColour(page, far.plain, voidBox), inside0 = await meanColour(page, far.plain, insideBox);
  if (weMap.left < 0.06) bad(`the map fills the view's width (${weMap.left}): no void to judge`);
  else if (voidColour.some((v) => v > 3)) bad(`past the map's edge isn't black: ${round(voidColour)}`);
  const lum = (c) => c[0] + c[1] + c[2];
  if (lum(edge0) > 0.25 * lum(inside0)) bad(`the border's ground isn't as dark as the editor's: ${round(edge0)} against ${round(inside0)} just inside`);
  await page.evaluate(`[...document.querySelectorAll(".model-toggle")].filter((l) => l.textContent.trim() === "Water").forEach((l) => l.querySelector("input").click())`);
  const wet = await picture("water-border");
  await page.evaluate(`[...document.querySelectorAll(".model-toggle")].filter((l) => l.textContent.trim() === "Water").forEach((l) => l.querySelector("input").click())`);
  const [wetEdge, wetInside] = [await meanColour(page, wet, edgeBox), await meanColour(page, wet, insideBox)];
  // Not quite black in HD: past the edge the water keeps the border's HD share (renderer.ts HD_WATER_EDGE_KEEP; the
  // editor's is 2 to 7 per channel there, docs/testing/branch-rounds.md we-compare-15), so the sum may reach 30.
  if (lum(wetEdge) > 30 || lum(wetInside) < 60) bad(`the border's water isn't black against the lit water inside: ${round(wetEdge)} against ${round(wetInside)}`);
  // HD water reflects a sky that is brighter in the west (hdwater.ts; we-drive, flat deep maps, View Entire Map,
  // 2026-11-14: deep Lordaeron water 73, 87, 95 on the left, 46, 68, 82 on the right; Studio's was a flat 22, 57, 73).
  // With the map's reflectivity 0 (war3map.w3i's water) it is the flat deep colour 0, 48, 69: the control that the
  // difference is the reflection's.
  const westBox = [0.2, 0.4, 0.3, 0.6], eastBox = [0.75, 0.4, 0.85, 0.6];
  const reflecting = async (name) => {
    await page.evaluate(`[...document.querySelectorAll(".model-toggle")].filter((l) => l.textContent.trim() === "Water").forEach((l) => l.querySelector("input").click())`);
    await settled(page);
    const shot = await picture(name);
    await page.evaluate(`[...document.querySelectorAll(".model-toggle")].filter((l) => l.textContent.trim() === "Water").forEach((l) => l.querySelector("input").click())`);
    return [await meanColour(page, shot, westBox), await meanColour(page, shot, eastBox)];
  };
  const [westLit, eastLit] = [await meanColour(page, wet, westBox), await meanColour(page, wet, eastBox)];
  if (westLit[0] - eastLit[0] < 12 || westLit[0] < 45 || eastLit[0] > 60 || westLit.some((v, i) => i > 0 && v < westLit[0])) {
    bad(`HD deep water isn't lighter in the west as the editor's: ${round(westLit)} in the west, ${round(eastLit)} in the east`);
  }
  const infoText = await page.evaluate(`w3.workspace.readText("map/war3map.w3i.json")`);
  const info = JSON.parse(infoText);
  let westFlat, eastFlat;
  try {
    await page.evaluate(`w3.workspace.writeText("map/war3map.w3i.json", ${lit(JSON.stringify({ ...info, water: { ...(info.water ?? {}), reflectivity: 0 } }, null, 2))})`);
    await settled(page); // the view's reload after the w3i's write done (picture waits too)
    [westFlat, eastFlat] = await reflecting("water-no-reflection");
  } finally {
    await page.evaluate(`w3.workspace.writeText("map/war3map.w3i.json", ${lit(infoText)})`);
  }
  await settled(page);
  if (Math.abs(westFlat[0] - eastFlat[0]) > 4 || westFlat[0] > 8 || [westFlat, eastFlat].some((c) => Math.abs(c[1] - 48) > 8 || Math.abs(c[2] - 69) > 8)) {
    bad(`with the map's reflectivity 0 the deep water isn't the editor's flat 0, 48, 69: ${round(westFlat)} in the west, ${round(eastFlat)} in the east`);
  }
  await trial(far.plain, far.noise, "w3.terrain.toggleHeightMap", "heights", "height-map", 2000);

  // Close to the unit: what is thin, and the grids, whose lines would vanish from far away.
  await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.look(256, 0, { id: "hfoo", x: 256, y: 0 }))()`);
  await settled(page);
  const beforeSel = (await state()).camera;
  const nothing =await run("w3.terrain.viewSelection");
  if (nothing) bad(`View Selection with a selection: ${nothing}`);
  const near = await state();
  if (Math.hypot(near.camera.target[0] - 256, near.camera.target[1]) > 120) bad(`View Selection looks at ${near.camera.target}`);
  // As the World Editor's ~: it pans to the object and keeps the distance.
  if (Math.abs(near.camera.distance - beforeSel.distance) > 1) bad(`View Selection changed the distance: ${beforeSel.distance} → ${near.camera.distance}`);
  // Then in close with the zoom key, for what is thin and the grids.
  for (let i = 0; i < 60 && (await state()).camera.distance > 900; i++) await run("w3.terrain.camera.zoomIn");
  const closeDistance = (await state()).camera.distance;
  if (closeDistance > 900) bad(`zooming in didn't get close: ${closeDistance}`);
  // The zoom keeps the World Editor's camera target above the middle in place (wheelzoom.ts zoomStep), so the footman
  // drifts down and out of the view on the way in: View Selection brings it back, the distance kept.
  const reframe = await run("w3.terrain.viewSelection");
  if (reframe) bad(`View Selection after zooming in: ${reframe}`);
  await settled(page);
  const close = await settle("selection");
  await trial(close.plain, close.noise, "w3.terrain.toggleCameraObjects", "cameras", "cameras", 150);
  await trial(close.plain, close.noise, "w3.terrain.toggleSmallGrid", "grid", "grid-small", 400);
  await trial(close.plain, close.noise, "w3.terrain.toggleMediumGrid", "grid", "grid-medium", 400);
  await trial(close.plain, close.noise, "w3.terrain.toggleLargeGrid", "grid", "grid-large", 400);
  // HD water has the editor's waves (hdwater.ts HD_WAVES; we-drive, 200 deep Lordaeron water, 2026-11-14: its green
  // 2.6 to 4.6 levels apart round the smooth picture): open water beside the footman is patterned, and flat with the
  // map's wave strength 0 (war3map.w3i's wavesNormalMapStrength), which is the control that the pattern is the
  // waves' (and that this check can fail). Its mean colour is the same either way: the waves add as much as they take. The view's east side is open
  // water (the footman, a tree and the start location lie in its middle and west).
  const waveBox = [0.6, 0.1, 0.95, 0.9];
  const waterShot = async (name) => {
    await page.evaluate(`[...document.querySelectorAll(".model-toggle")].filter((l) => l.textContent.trim() === "Water").forEach((l) => l.querySelector("input").click())`);
    await settled(page);
    const shot = await picture(name);
    await page.evaluate(`[...document.querySelectorAll(".model-toggle")].filter((l) => l.textContent.trim() === "Water").forEach((l) => l.querySelector("input").click())`);
    return shot;
  };
  const waved = await colourSpread(page, await waterShot("water-waves"), waveBox);
  const waveInfoText = await page.evaluate(`w3.workspace.readText("map/war3map.w3i.json")`);
  const waveInfo = JSON.parse(waveInfoText);
  let still;
  try {
    await page.evaluate(`w3.workspace.writeText("map/war3map.w3i.json", ${lit(JSON.stringify({ ...waveInfo, water: { ...(waveInfo.water ?? {}), wavesNormalMapStrength: 0 } }, null, 2))})`);
    await settled(page);
    still = await colourSpread(page, await waterShot("water-no-waves"), waveBox);
  } finally {
    await page.evaluate(`w3.workspace.writeText("map/war3map.w3i.json", ${lit(waveInfoText)})`);
  }
  await settled(page);
  const places = (c) => c.map((v) => v.toFixed(1)).join(",");
  if (waved.spread < 2 || waved.spread > 7) bad(`HD water's waves aren't the editor's strength: green ${waved.spread.toFixed(2)} levels apart (colour ${places(waved.mean)})`);
  if (still.spread > 1.2 || still.spread * 2.5 > waved.spread) bad(`with the map's wave strength 0 the water isn't flat: green ${still.spread.toFixed(2)} levels apart, ${waved.spread.toFixed(2)} with waves`);
  if (waved.mean.some((v, i) => Math.abs(v - still.mean[i]) > 1.5)) bad(`the waves change the water's mean colour: ${places(still.mean)} without, ${places(waved.mean)} with`);
  // As the World Editor's grids (we-drive, 2026-11-12): the large one yellow every 4 tiles; the medium one keeps those
  // and adds the tiles' white lines (Studio's had the white only); the small one keeps both. The view looks at 256, 0,
  // so the yellow lines at x 0 and 512 and y 0 are in it.
  const lines = { plain: await gridPixels(page, close.plain) };
  for (const size of ["large", "medium", "small"]) {
    const id = `w3.terrain.toggle${size[0].toUpperCase()}${size.slice(1)}Grid`;
    await run(id);
    lines[size] = await gridPixels(page, await picture(`grid-${size}-lines`));
    await run(id);
  }
  const more = (size, colour, n) => lines[size][colour] - lines.plain[colour] >= n;
  if (!more("large", "yellow", 150) || more("large", "white", 150)) bad(`the large grid isn't yellow lines only: ${lit(lines)}`);
  if (!more("medium", "yellow", 150) || !more("medium", "white", 400)) bad(`the medium grid hasn't both the white tile lines and the yellow ones: ${lit(lines)}`);
  if (!more("small", "yellow", 150) || !more("small", "white", 400)) bad(`the small grid lost the coarser grids' lines: ${lit(lines)}`);
  // The grid box in the toolbar and the commands are the same thing.
  await run("w3.terrain.toggleSmallGrid");
  const shown = await page.evaluate(`document.querySelector('select[title^="Grid"] option:checked')?.textContent`);
  await run("w3.terrain.toggleSmallGrid");
  if (!/^Small grid/.test(shown ?? "")) bad(`the grid box said "${shown}" after Toggle Small Grid`);
  // View > Shadows, on by default: off takes the footman's shadow away, on brings the same picture back, and the
  // toolbar box follows the command.
  const shadowBox = () => page.evaluate(`[...document.querySelectorAll(".model-toggle")].find((l) => l.textContent.trim() === "Shadows")?.querySelector("input")?.checked ?? null`);
  if ((await shadowBox()) !== true) bad(`the Shadows box isn't checked at first (${await shadowBox()})`);
  // HD with the map's lighting: the models' real shadows from the sun (the footman casts into the sun's shadow map).
  const hd = (await page.evaluate(`w3.settings.get("game.graphicsMode")`)) !== "sd";
  const lighting = (await page.evaluate(`w3.settings.get("terrain.lighting.enabled")`)) !== false;
  const sunOn = (await state()).sunShadows;
  if (hd && lighting && !(sunOn.drawn && sunOn.casters >= 1 && sunOn.texel > 0)) bad(`HD casts no real shadows next to the footman: ${lit(sunOn)}`);
  const shadowsErr = await run("w3.terrain.toggleShadows");
  if (shadowsErr) bad(`w3.terrain.toggleShadows: ${shadowsErr}`);
  const unshaded = await differ(close.plain, await picture("shadows-off"));
  const sunOff = (await state()).sunShadows;
  if (sunOff.drawn) bad(`the real shadows stayed after Toggle Shadows: ${lit(sunOff)}`);
  if (unshaded < 150 + close.noise) bad(`Toggle Shadows changed only ${unshaded} pixels next to the footman`);
  if ((await shadowBox()) !== false) bad("the Shadows box stayed checked after Toggle Shadows");
  await run("w3.terrain.toggleShadows");
  const shadedAgain = await differ(close.plain, await picture("shadows-on"));
  if (shadedAgain > close.noise + 100) bad(`shadows on again isn't the first picture (${shadedAgain} pixels differ)`);

  const hands = new Hands(page);
  const canvasFocused = () => page.evaluate(`document.activeElement === document.querySelector(".model-stage canvas")`);

  // Focus: after a click on a toolbar control the keys belong to the map again, so an arrow key pans.
  const before = (await state()).camera.target;
  await unfold(page, "Overlays");
  await hands.click(".model-toggle", "Camera objects");
  if (!(await canvasFocused())) bad("a toolbar box kept the keyboard");
  await hands.key("ArrowRight", "ArrowRight", 39);
  const after = (await state()).camera.target;
  if (Math.hypot(after[0] - before[0], after[1] - before[1]) < 1) bad("an arrow key after a click on a toolbar box didn't pan");
  await unfold(page, "Overlays");
  await hands.click(".model-toggle", "Camera objects");
  await unfold(page, "View");
  await hands.click(".model-toggle", "Fog");
  if (!(await canvasFocused())) bad("the Fog box kept the keyboard");
  await unfold(page, "View");
  await hands.click(".model-toggle", "Fog");
  await page.evaluate(`(() => { const s = document.querySelector('select[title^="Grid"]'); s.focus(); s.value = "large"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  if (!(await canvasFocused())) bad("the grid box kept the keyboard");
  if ((await state()).grid !== "large") bad("the grid box didn't set the grid");
  await run("w3.terrain.toggleLargeGrid");
  await hands.click("button[title='View Entire Map']");
  if (!(await canvasFocused())) bad("the View Entire Map button kept the keyboard");

  // The naval layer follows ground painting: after a stroke it shows what a fresh toggle shows.
  await run("w3.terrain.viewSelection");
  await run("w3.terrain.toggleNavalPathing");
  const painted0 = await picture("naval-before-paint");
  await openTab("Terrain");
  await page.evaluate(`document.querySelector('button.tool-button[title^="Dry:"]').click()`);
  const c = await hands.where(".model-stage canvas");
  const stroke = (dy) => hands.drag({ x: c.x - 120, y: c.y + dy }, { x: c.x + 120, y: c.y + dy });
  // (picture waits for the app at rest: the layers due after a stroke or a toggle worked out and drawn.)
  const afresh = async (name) => {
    await run("w3.terrain.toggleNavalPathing");
    await settled(page);
    await run("w3.terrain.toggleNavalPathing");
    return picture(name);
  };
  let lagged0 = painted0;
  for (const [i, dy] of [[1, -80], [2, 80]]) {
    await stroke(dy);
    const lagged = await picture(`paint-${i}`);
    if ((await differ(lagged0, lagged)) < 300) bad(`stroke ${i} changed nothing on screen`);
    const exact = await afresh(`paint-${i}-fresh`);
    const gap = await differ(lagged, exact);
    if (gap > close.noise + 100) bad(`after stroke ${i} the naval layer differs from a fresh one in ${gap} pixels`);
    lagged0 = exact;
  }

  // No growth: strokes and object edits with every layer on keep as many buffers and arrays alive as after the first.
  // The ones made after the counting starts are kept in sets, so an old free can't hide a new leak.
  await run("w3.terrain.toggleHeightMap");
  await run("w3.terrain.toggleSmallGrid");
  await run("w3.terrain.toggleCameraObjects");
  await settled(page);
  await page.evaluate(`(() => {
    const gl = WebGL2RenderingContext.prototype, live = (window.__live = { buffers: new Set(), arrays: new Set() });
    for (const [make, free, key] of [["createBuffer", "deleteBuffer", "buffers"], ["createVertexArray", "deleteVertexArray", "arrays"]]) {
      const m = gl[make], f = gl[free];
      (window.__liveOrig ??= []).push([make, m], [free, f]);
      gl[make] = function (...a) { (live[key + "Made"] = (live[key + "Made"] || 0) + 1); const o = m.apply(this, a); if (o) live[key].add(o); return o; };
      gl[free] = function (...a) { live[key].delete(a[0]); return f.apply(this, a); };
    }
  })()`);
  /** Deleting the unit and undoing it (object edits, which rebuild the placed objects), then strokes of the Dry tool;
   *  after each the app at rest (the objects placed again, the layers worked out, a frame drawn). */
  const edits = async (nudges, dys) => {
    await openTab("Select");
    await page.evaluate(`document.querySelector(".model-stage canvas").focus()`);
    for (let i = 0; i < nudges; i++) {
      await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.look(256, 0, { id: "hfoo", x: 256, y: 0 }))()`);
      await settled(page);
      await page.evaluate(`document.querySelector(".model-stage canvas").focus()`);
      await hands.key("Delete", "Delete", 46);
      await settled(page);
      await run("workbench.undo");
      await settled(page);
    }
    await openTab("Terrain");
    for (const dy of dys) { await stroke(dy); await settled(page); }
  };
  const count = () => page.evaluate(`({ buffers: window.__live.buffers.size, arrays: window.__live.arrays.size })`);
  await edits(1, [-120]);
  const warm = await count();
  await edits(3, [-40, 40, 120]);
  const grown = await count();
  // Put the real methods back and drop the tracking sets.
  await page.evaluate(`(() => { for (const [k, fn] of window.__liveOrig ?? []) WebGL2RenderingContext.prototype[k] = fn; delete window.__liveOrig; delete window.__live; })()`);
  if (!(warm.buffers > 0 && warm.arrays > 0)) bad(`the GPU counter saw no live buffers (${warm.buffers}) or vertex arrays (${warm.arrays}) (control)`);
  if (grown.buffers > warm.buffers || grown.arrays > warm.arrays) bad(`three strokes and three deleted and restored objects left ${grown.buffers - warm.buffers} more GPU buffers and ${grown.arrays - warm.arrays} more vertex arrays in use`);
  for (const id of ["w3.terrain.toggleHeightMap", "w3.terrain.toggleSmallGrid", "w3.terrain.toggleCameraObjects", "w3.terrain.toggleNavalPathing"]) await run(id);
  // Every stroke is one step, and the nudges were undone: undoing the strokes leaves the project as it was saved.
  for (let i = 0; i < 6; i++) await run("workbench.undo");
  await settled(page);
  if (await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt") || w3.editors.unsavedPaths().length > 0`)) bad("undoing the strokes and objects of the view test left unsaved changes");
  await openTab("Select");

  // The whole map is in view from further away than an object, as the World Editor shows it (after the camera was
  // moved by View Selection and turned), and the camera keys go on from there.
  await run("w3.terrain.camera.rotateLeft");
  await run("w3.terrain.camera.rotateLeft");
  const err = await run("w3.terrain.viewEntireMap");
  if (err) bad(`View Entire Map: ${err}`);
  const whole = await state();
  entireMap(whole, "after turning");
  await run("w3.terrain.camera.zoomIn");
  await run("w3.terrain.camera.rotateLeft");
  const moved = (await state()).camera;
  if (!(moved.distance < whole.camera.distance * 0.95) || Math.abs(moved.yaw - whole.camera.yaw) < 0.05) bad(`zoom and turn after View Entire Map: ${lit(moved)}`);
  await run("w3.terrain.viewEntireMap");
  if (!(closeDistance < whole.camera.distance / 2)) bad(`the close view isn't closer than View Entire Map (${closeDistance} against ${whole.camera.distance})`);
  await picture("entire-map");
  // View In Object Manager by its key, F1 as the World Editor's (Edit > View Selection): the Object Manager shows, the
  // unit's row selected under its opened type.
  const selectFootman = async () => {
    await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.look(256, 0, { id: "hfoo", x: 256, y: 0 }))()`);
    await settled(page);
    await page.evaluate(`document.querySelector(".model-stage canvas").focus()`);
  };
  await selectFootman();
  await hands.chord("F1");
  await settled(page);
  const omRow = async () => page.evaluate(`document.querySelector(".om-tree .om-row.active .tree-label")?.textContent ?? null`);
  await until("F1's Object Manager row", async () => /^hfoo \d{4}$|^Footman \d{4}$/.test((await omRow()) ?? ""), 15000).catch(() => {});
  const row = await omRow();
  if (!/^(hfoo|Footman) \d{4}$/.test(row ?? "")) bad(`F1 on the selected footman: the Object Manager's selected row is ${lit(row)}`);
  // Select In Tool Palette by its key, Ctrl+P as the World Editor's (the unit is selected again: deleting it took the
  // selection away; the Object Manager took the keyboard): the Objects tab opens, with the unit's type chosen.
  await selectFootman();
  await hands.chord("Ctrl+P");
  await settled(page);
  const tab = await page.evaluate(`document.querySelector(".terrain-tab.on")?.textContent`), hint = await page.evaluate(`document.querySelector(".terrain-place-hint")?.textContent`);
  if (tab !== "Objects") bad(`Select In Tool Palette left the "${tab}" tab open`);
  if (!/Placing .*hfoo/.test(hint ?? "")) bad(`the Objects tab says "${hint}" after Select In Tool Palette`);
  await picture("palette");
  await openTab("Select");
  await page.evaluate(`w3.workspace.writeText("map/war3map.w3c.json", ${lit(cameras)})`);
  await page.evaluate(`w3.settings.set("terrain.animate", undefined)`);
  await page.evaluate(`[...document.querySelectorAll(".model-toggle")].filter((l) => ["Water", "Effects"].includes(l.textContent.trim())).forEach((l) => l.querySelector("input").click())`);
}

/** The New Map dialog and the terrain painter, by mouse and keyboard. */
async function byHand(page, found) {
  try {
  const hands = new Hands(page), folder = join(work, "by-hand");
  mkdirSync(folder, { recursive: true });
  const fail = (what) => found.push(`by hand: ${what}`);
  const errorText = () => page.evaluate(`document.querySelector(".newmap-error")?.textContent ?? ""`);
  const dialogOpen = () => page.evaluate(`!!document.querySelector(".newmap-dialog")`);
  const openDialog = async () => {
    await page.evaluate(`void w3.commands.execute("w3.map.new")`);
    await until("the New Map dialog", dialogOpen, 20000);
  };

  // Stands for the folder picker, which is the system's.
  await page.evaluate(`(() => { w3.window.pickFolder = async () => ${lit(folder)}; })()`);

  // Cancel and Esc leave everything as it was.
  const before = await page.evaluate(`w3.workspace.project()?.root`);
  await openDialog();
  await hands.click(".newmap-buttons button", "Cancel");
  if (await dialogOpen()) fail("Cancel left the dialog open");
  await openDialog();
  await hands.key("Escape", "Escape", 27);
  if (await dialogOpen()) fail("Esc left the dialog open");

  // What can't work is refused, with a reason.
  await openDialog();
  await hands.click(".newmap-buttons button", "Create");
  if (!/where/.test(await errorText())) fail(`no folder gave "${await errorText()}"`);
  await hands.click(".newmap-dialog button", "Browse…");
  await until("the folder chosen", () => page.evaluate(`document.querySelector(".newmap-folder")?.classList.contains("muted") === false`), 5000);
  // Deep water on cliff level 0 is allowed now, as in the World Editor (the ground stays, the water goes on top;
  // newmap.test.ts pins it), so it's no longer among the refusals.
  if ((await page.evaluate(`w3.workspace.project()?.root`)) !== before) fail("a refused map changed the project");

  // Filled in by hand, and created with Enter.
  await page.evaluate(`(() => {
    const rows = [...document.querySelectorAll(".newmap-row")];
    const set = (label, value) => { const e = rows.find((r) => r.textContent.startsWith(label)).querySelector("select"); e.value = value; e.dispatchEvent(new Event("change", { bubbles: true })); e.dispatchEvent(new Event("input", { bubbles: true })); };
    set("Cliff level", "2"); set("Water", "none"); set("Tileset", "A");
    const [w, h] = rows.find((r) => r.textContent.startsWith("Size")).querySelectorAll("select");
    w.value = "64"; w.dispatchEvent(new Event("input", { bubbles: true }));
    h.value = "128"; h.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await hands.click("input.newmap-input");
  await hands.key("a", "KeyA", 65, 2);
  await hands.type("Typed Map");
  await hands.key("Tab", "Tab", 9);
  await hands.type("Someone");
  await hands.key("Enter", "Enter", 13);
  const root = await until("the map", () => page.evaluate(`(() => { const r = w3.workspace.project()?.root; return r && r !== ${lit(before)} && w3.editors.activePath() ? r : null; })()`));
  if (!root.replaceAll("\\", "/").endsWith("/by-hand/Typed Map")) fail(`it went to ${root}`);
  const info = JSON.parse(readFileSync(join(root, "map", "war3map.w3i.json"), "utf8"));
  const wts = readFileSync(join(root, "map", "war3map.wts"), "utf8");
  const shown = (v) => (/^TRIGSTR_/.test(v) ? wts : v);
  if (!shown(info.name).includes("Typed Map")) fail(`its name is ${info.name}`);
  if (!shown(info.author).includes("Someone")) fail(`its author is ${info.author}`);
  if (info.tileset !== "A") fail(`its tileset is ${info.tileset}`);
  const wpm = readMapFile(join(root, "map", "war3map.wpm"));
  if (wpm.readUInt32LE(8) !== 64 * 4 || wpm.readUInt32LE(12) !== 128 * 4) fail("its size isn't the one chosen");

  // Painting: a drag on the canvas changes the ground, saving keeps it, undo takes it back.
  const ground = join(root, "map", "war3map.w3e.txt");
  const untouched = hash(ground);
  await until("the terrain view", () => page.evaluate(`[...document.querySelectorAll("button, .tab")].some((b) => b.textContent.trim() === "Terrain")`), 20000);
  await settled(page);
  await page.evaluate(`[...document.querySelectorAll("button, .tab, [role=tab]")].find((b) => b.textContent.trim() === "Terrain").click()`);
  await until("the ground tiles", () => page.evaluate(`document.querySelectorAll(".terrain-tex-thumb").length > 1`), 10000);
  // A new map is the tileset's first tile (Dirt): paint the second, so the stroke changes the ground.
  await page.evaluate(`document.querySelectorAll(".terrain-tex-thumb")[1]?.click()`);
  await until("the second tile chosen", () => page.evaluate(`!!document.querySelectorAll(".terrain-tex-thumb")[1]?.classList.contains("on")`), 5000);
  const canvas = await hands.where(".terrain-view canvas, canvas");
  /** Saves once the app is at rest (the stroke or undo before it landed), and waits for the save's writes. */
  const save = async () => { await settled(page); await page.evaluate(`w3.editors.saveAll()`); await settled(page); };
  await hands.drag({ x: canvas.x - 60, y: canvas.y + 20 }, { x: canvas.x + 60, y: canvas.y + 20 });
  await save();
  const painted = hash(ground);
  if (painted === untouched) fail("painting changed nothing on disk");
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await save();
  if (hash(ground) !== untouched) fail(`undo didn't take the paint back (${hash(ground) === painted ? "nothing happened" : "the file differs"})`);

  // Noise: a drag roughens the ground (a stamp at the press and one per step of the pointer, as the World Editor's), and the
  // whole stroke is one undo step. Studio's Strength slider is at 100% until set: a stamp's size is the editor's.
  await page.evaluate(`document.querySelector('button.tool-button[title^="Noise:"]').click()`);
  if ((await page.evaluate(`document.querySelector(".painter-strength:not([hidden]) input")?.value ?? null`)) !== "100") fail("Noise's Strength slider isn't at 100%");
  await hands.drag({ x: canvas.x - 40, y: canvas.y + 20 }, { x: canvas.x + 40, y: canvas.y + 20 });
  await save();
  const noisy = hash(ground);
  if (noisy === untouched) fail("a Noise stroke changed nothing on disk");
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await save();
  if (hash(ground) !== untouched) fail(`one undo didn't take the whole Noise stroke back (${hash(ground) === noisy ? "nothing happened" : "the file differs"})`);

  // Shallow water, one click at the default size 2: the World Editor's brush, the nearest corner and the 4 next to it
  // (terrain-painter/tools.ts cornerBrush). Wet corners: the water bit (4) of the w3e's flags.
  const wetCorners = () => {
    const text = readFileSync(ground, "utf8"), all = /^\[flags\] all (\S)/m.exec(text);
    if (all) return (parseInt(all[1], 36) & 4) ? -1 : 0;
    const rows = text.split("\n[flags]\n")[1]?.split("\n[")[0].split("\n") ?? [];
    return rows.reduce((n, r) => n + [...r].filter((ch) => parseInt(ch, 36) & 4).length, 0);
  };
  await page.evaluate(`document.querySelector('button.tool-button[title^="Shallow:"]').click()`);
  if (await page.evaluate(`document.querySelector('.painter-options input[type=range]')?.value`) !== "2") fail("the brush size isn't 2 by default (control)");
  await hands.drag({ x: canvas.x + 7, y: canvas.y - 5 }, { x: canvas.x + 7, y: canvas.y - 5 }, 1);
  await save();
  if (wetCorners() !== 5) fail(`a Shallow water click of size 2 made ${wetCorners()} corners wet, the World Editor's 5`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await save();
  if (hash(ground) !== untouched) fail("undo didn't take the water back");
  await brushSizesByHand(page, hands, ground, untouched, canvas, save, fail);

  await objectByHand(page, hands, root, fail);
  await triggerByHand(page, hands, root, fail);
  await toGameByHand(page, hands, folder, fail);
  } finally {
    await restoreWindow(page);
  }
}

/** The World Editor's brush sizes (we-drive, one click each on flat ground, 2026-11-13): +1 cliff and a ground texture
 *  take the corners within size − 1 tiles of the corner nearest the pointer (size 3: 13; size 1: that corner), Raise
 *  those strictly inside (size 3: 9), wherever in the cell the click lands (terrain-painter/tools.ts brushOf). Each
 *  click undone after. */
async function brushSizesByHand(page, hands, ground, untouched, canvas, save, fail) {
  /** Corners whose value in a section of the w3e text isn't the most common one. */
  const changed = (name) => {
    const text = readFileSync(ground, "utf8");
    if (new RegExp(`^\\[${name}\\] all `, "m").test(text)) return 0;
    const rows = text.split(`\n[${name}]\n`)[1]?.split("\n[")[0].trim().split("\n") ?? [];
    // Height rows are numbers ("0*42 13 30 …"), the others a character per corner.
    const values = rows.flatMap((r) => (name === "height" ? r.trim().split(/\s+/).flatMap((v) => { const [x, n] = v.split("*"); return Array(Number(n ?? 1)).fill(x); }) : [...r]));
    const counts = new Map();
    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
    const most = Math.max(...counts.values());
    return values.length - most;
  };
  const setSize = (s) => page.evaluate(`(() => { const i = document.querySelector(".painter-options input[type=range]"); i.value = "${s}"; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const steps = [
    ["+1:", "layer", 3, 13], ["+1:", "layer", 1, 1],
    ["Paint:", "texture", 3, 13],
    ["Raise:", "height", 3, 9],
  ];
  for (const [title, section, size, want] of steps) {
    // A click off the corner, in another part of the cell each time: the count stays.
    for (const [dx, dy] of [[7, -5], [-9, 11]]) {
      await page.evaluate(`document.querySelector('button.tool-button[title^=${lit(title)}]').click()`);
      await setSize(size);
      // The button held still a moment, with a move on the same pixel past the stroke's tick (HEIGHT_TICK, 40 ms), as a
      // busy machine's click came out: the ground under the pointer has risen by then, and a dab there would land on
      // the next corner (18 corners for a +1 of size 3, two brushes one corner apart). The brush stays where it was.
      const at = { x: canvas.x + dx, y: canvas.y + dy };
      await hands.mouse("mouseMoved", at.x, at.y);
      await hands.mouse("mousePressed", at.x, at.y, 1);
      // The hold is the thing measured (longer than the stroke's tick): a time, not a state to wait for.
      await sleep(150);
      await hands.mouse("mouseMoved", at.x, at.y, 1);
      await hands.mouse("mouseReleased", at.x, at.y);
      await save(); // at rest first, then saved
      const n = changed(section);
      if (n !== want) fail(`a ${title.slice(0, -1)} click of size ${size} (${dx},${dy} px off the middle) changed ${n} corners' ${section}, the World Editor's ${want}`);
      if (title === "Raise:") {
        // One stamp of the World Editor's, held still or not: 76 stored units at the middle for size 3 (we-compare
        // height-raise-3; terrain-painter/tools.ts raiseLower). The old brush went by time and the hold added more.
        const values = readFileSync(ground, "utf8").split("\n[height]\n")[1].split("\n[")[0].trim().split(/\s+/)
          .flatMap((v) => { const [x, k] = v.split("*"); return Array(Number(k ?? 1)).fill(Number(x)); });
        const counts = new Map();
        for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
        const flat = [...counts].sort((a, b) => b[1] - a[1])[0][0];
        const top = Math.max(...values) - flat;
        if (top !== 76) fail(`a Raise click of size 3 held still 150 ms raised the middle corner by ${top} stored units, the World Editor's one stamp 76`);
      }
      await page.evaluate(`w3.commands.execute("workbench.undo")`);
      await save();
      if (hash(ground) !== untouched) { fail(`undo didn't take the ${title.slice(0, -1)} click back`); return; }
    }
  }
  // The Strength slider: at 200% one Raise stamp of size 3 moves the middle corner 153 stored units (76 at the World
  // Editor's 100%, checked above); the cliff tools have none. Back to 100% for what follows.
  const strength = (v) => page.evaluate(`(() => { const i = document.querySelector(".painter-strength input"); if (!i || i.closest("[hidden]")) return false; i.value = "${v}"; i.dispatchEvent(new Event("input", { bubbles: true })); i.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
  await page.evaluate(`document.querySelector('button.tool-button[title^="Raise:"]').click()`);
  await setSize(3);
  if (!(await strength(200))) fail("the Raise tool has no Strength slider");
  await hands.mouse("mouseMoved", canvas.x + 7, canvas.y - 5);
  await hands.mouse("mousePressed", canvas.x + 7, canvas.y - 5, 1);
  await hands.mouse("mouseReleased", canvas.x + 7, canvas.y - 5);
  await save();
  {
    const values = readFileSync(ground, "utf8").split("\n[height]\n")[1].split("\n[")[0].trim().split(/\s+/)
      .flatMap((v) => { const [x, k] = v.split("*"); return Array(Number(k ?? 1)).fill(Number(x)); });
    const counts = new Map();
    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
    const top = Math.max(...values) - [...counts].sort((x, y) => y[1] - x[1])[0][0];
    if (top !== 153) fail(`a Raise click of size 3 at 200% raised the middle corner by ${top} stored units, not 153`);
  }
  if ((await page.evaluate(`document.querySelector(".painter-strength-value")?.textContent`)) !== "200%") fail("the slider doesn't show its value");
  await strength(100);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await save();
  if (hash(ground) !== untouched) { fail("undo didn't take the strong Raise back"); return; }
  await page.evaluate(`document.querySelector('button.tool-button[title^="+1:"]').click()`);
  if (!(await page.evaluate(`document.querySelector(".painter-strength").hidden`))) fail("a cliff tool shows the Strength slider");

  // A cliff tool with "Paint texture too" (the World Editor's Apply Texture and Apply Cliff): one click changes the
  // levels and the ground, and one undo takes both back. The box is off before, and the paint tool has none.
  await page.evaluate(`document.querySelector('button.tool-button[title^="+1:"]').click()`);
  await setSize(3);
  // The tile stays the paint tool's (the check above: it differs from the ground).
  if (await page.evaluate(`(() => { const b = document.querySelector(".painter-paint-too input"), before = b.checked; b.click(); return before; })()`)) fail("Paint texture too was on before anyone set it");
  await hands.mouse("mouseMoved", canvas.x + 7, canvas.y - 5);
  await hands.mouse("mousePressed", canvas.x + 7, canvas.y - 5, 1);
  await hands.mouse("mouseReleased", canvas.x + 7, canvas.y - 5);
  await save();
  if (changed("layer") !== 13 || changed("texture") !== 13) fail(`+1 of size 3 with Paint texture too changed ${changed("layer")} corners' layer and ${changed("texture")} corners' texture, not 13 and 13`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await save();
  if (hash(ground) !== untouched) { fail("one undo didn't take the cliff and its paint back"); return; }
  await page.evaluate(`document.querySelector(".painter-paint-too input").click()`);
  await page.evaluate(`document.querySelector('button.tool-button[title^="Paint:"]').click()`);
  if (!(await page.evaluate(`document.querySelector(".painter-paint-too").hidden`))) fail("the Paint tool shows Paint texture too");

  // A Decrease that would go below level 0 is no stroke, as the World Editor's (we-compare cliff-floor, 2026-11-14):
  // −2 of size 3 makes a pit on level 0; −2 of size 5 on its floor changes nothing and leaves no undo step.
  const press = async (title, size) => {
    await page.evaluate(`document.querySelector('button.tool-button[title^=${lit(title)}]').click()`);
    await setSize(size);
    await hands.mouse("mouseMoved", canvas.x, canvas.y);
    await hands.mouse("mousePressed", canvas.x, canvas.y, 1);
    await hands.mouse("mouseReleased", canvas.x, canvas.y);
    await save();
  };
  await press("−2:", 3);
  const pit = changed("layer"), pitHash = hash(ground);
  if (pit !== 13) fail(`a −2 click of size 3 changed ${pit} corners' layer, the World Editor's 13`);
  await press("−2:", 5);
  if (hash(ground) !== pitHash) fail(`a −2 click of size 5 on the floor of a level-0 pit changed the map (${changed("layer")} corners off the common level): the World Editor's does nothing`);
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await save();
  if (hash(ground) !== untouched) { fail("one undo after a pit and a refused −2 didn't give the map back: the refused click left an undo step"); return; }
  // An Increase past the top is refused with a toast, never wrapped round to level 0 as the World Editor's (we-compare
  // cliff-slope-wrap; tools.ts topRefusal): the whole map up to level 14 (Adjust Cliff Levels +10, +2), then +2 there.
  for (const by of [10, 2]) {
    const err = await page.evaluate(`w3.commands.execute("w3.terrain.adjustCliffLevels", ${by}).then(() => null, (e) => String(e))`);
    if (err) { fail(`Adjust Cliff Levels +${by}: ${err}`); return; }
  }
  await save();
  const top = hash(ground);
  if (!/^\[layer\] all e$/m.test(readFileSync(ground, "utf8"))) { fail("the whole map isn't on level 14 after Adjust Cliff Levels +10, +2 (control)"); return; }
  await page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);
  await press("+2:", 1);
  const toastText = () => page.evaluate(`[...document.querySelectorAll(".notification, .toast")].map((e) => e.textContent).join(" | ")`);
  await until("the refusal's toast", async () => /Not raised/.test(await toastText()), 5000).catch(() => {});
  const said = await toastText();
  if (hash(ground) !== top) fail(`a +2 click on level 14 changed the map (${changed("layer")} corners off the common level): it must be refused, not wrapped round`);
  if (!/Not raised: level 16 is above (15|14)/.test(said)) fail(`a +2 click on level 14 wasn't refused with why: "${said}"`);
  for (let i = 0; i < 2; i++) await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await save();
  if (hash(ground) !== untouched) { fail("two undos after Adjust Cliff Levels +10, +2 and a refused +2 didn't give the map back: the refused click left an undo step"); return; }
  await setSize(2);
}

/** The Object Editor: finds the Footman, changes its hit points, saves. */
async function objectByHand(page, hands, root, fail) {
  // A new map has no unit data yet: the kind's row in the side view makes the file.
  await page.evaluate(`w3.editors.closeAll()`);
  if (!mapFileThere(root, "war3map.w3u.json")) await page.evaluate(`w3.workspace.writeText("map/war3map.w3u.json", JSON.stringify({ format: "w3proj.objects/1", version: 3, original: [], custom: [] }))`);
  await page.evaluate(`w3.editors.open("map/war3map.w3u.json")`);
  await until("the object list", () => page.evaluate(`!!document.querySelector("input.obj-search")`), 30000);

  // Edit standard…, then the Footman in the picker.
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
  await retype(hands, ".obj-table .obj-value-cell input:not(.color-tools-picker)", "777");
  await limits(page, hands, root, fail);
  if (!(await page.evaluate(`w3.editors.isDirty("map/war3map.w3u.json")`))) fail("changing a field didn't mark the file as changed");
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  const objects = readMapJson(root, "war3map.w3u.json");
  const mod = objects.original.find((o) => o.base === "hfoo")?.mods.find((m) => m.field === "uhpm");
  if (mod?.value !== 777) fail(`the Footman's hit points are ${lit(mod)}`);
}

/** The Trigger Editor: renames the map's trigger, switches it off, and Build carries both. */
/** The status bar's To Game: one click packs into the game's Maps folder, in its "w3proj" folder. The backend's answer
 *  for where that is stands in a scratch folder: the real one is the user's. */
async function toGameByHand(page, hands, folder, fail) {
  const maps = join(folder, "stand-in-maps");
  mkdirSync(maps, { recursive: true });
  await page.evaluate(`(() => { const real = w3.backend.invoke.bind(w3.backend); window.__realInvoke = w3.backend.invoke;
    w3.backend.invoke = (cmd, args) => (cmd === "game_maps_folder" ? Promise.resolve(${lit(maps)}) : real(cmd, args)); })()`);
  try {
    const output = await page.evaluate(`w3.workspace.project().default_output`);
    const target = join(maps, "w3proj", output.split(/[\\/]/).pop());
    await hands.click('.statusbar-item[data-id="w3.project.toGame"]');
    await until("the map in the stand-in Maps folder", () => existsSync(target), 20000).catch(() => fail(`one click on To Game packed nothing to ${target}`));
  } finally {
    await page.evaluate(`w3.backend.invoke = window.__realInvoke`);
  }
}

async function triggerByHand(page, hands, root, fail) {
  await page.evaluate(`w3.editors.closeAll()`);
  await page.evaluate(`w3.editors.open("map/triggers")`);
  await until("the trigger tree", () => page.evaluate(`[...document.querySelectorAll(".trig-tree-rows .trig-label")].some((e) => e.textContent === "Initialization")`), 20000);
  // The category starts closed, so its arrow comes first.
  await page.evaluate(`[...document.querySelectorAll(".trig-tree-rows .trig-label")].find((e) => e.textContent === "Initialization").parentElement.querySelector(".trig-caret").setAttribute("data-smoke", "caret")`);
  await hands.click("[data-smoke=caret]");
  await until("the trigger's row", () => page.evaluate(`[...document.querySelectorAll(".trig-tree-rows .trig-label")].some((e) => e.textContent.trim() === "Melee Initialization")`), 5000);
  await hands.click(".trig-tree-rows .trig-label", "Melee Initialization");
  await until("the trigger", () => page.evaluate(`document.querySelector("input.trig-name")?.value === "Melee Initialization"`), 5000);
  await retype(hands, "input.trig-name", "Typed Trigger");
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  const output = await page.evaluate(`w3.workspace.project().default_output`);
  const map = resolve(root, output);
  // The pack writes the map beside it and renames it into place (project.rs pack): there is a map once it is whole.
  await page.evaluate(`void w3.commands.execute("w3.project.pack")`);
  await until("the build", () => existsSync(map), 20000);
  const script = spawnSync(cli, ["cat", map, "war3map.j"], { maxBuffer: 1 << 28 }).stdout.toString("latin1");
  if (!script.includes("function InitTrig_Typed_Trigger takes")) fail("the renamed trigger isn't in the script");
  if (script.includes("InitTrig_Melee_Initialization")) fail("the old trigger name is still in the script");
  if (!script.includes("BlzCreateUnitWithSkin") && !script.includes("function main")) fail("the script looks empty");

  // Convert to Custom Text: asked first (No leaves it), then the trigger is the script the map script had for it, so the
  // packed war3map.j stays the same; one undo turns it back.
  const typed = async () => (await readTriggerTree(page))?.file.items.find((i) => i.name === "Typed Trigger");
  const dirty = () => page.evaluate(`w3.editors.isDirty("map/triggers")`);
  await page.evaluate(`(() => { window.__asked = []; w3.window.confirm = async (m) => { window.__asked.push(m); return false; }; })()`);
  await hands.click("button.trig-convert");
  // The question asked, and what the No brings ended.
  await soon(() => page.evaluate(`window.__asked.length > 0`), 5000);
  await settled(page);
  if (!/can't be turned back/.test(await page.evaluate(`window.__asked[0] ?? ""`))) fail(`Convert to Custom Text didn't ask first: ${await page.evaluate(`JSON.stringify(window.__asked)`)}`);
  if (await dirty()) fail("answering No to Convert to Custom Text changed the trigger file");
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await hands.click("button.trig-convert");
  await until("the converted trigger's script", () => page.evaluate(`!document.querySelector("button.trig-convert") && !!document.querySelector(".trig-code, .trig-code-edit")`), 5000)
    .catch(() => fail("the trigger doesn't show as custom text after converting"));
  if (!(await dirty())) fail("converting didn't mark the trigger file as changed");
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  const t = await typed();
  if (!t?.isCustom || t.ecas.length || !t.runOnInit) fail(`the converted trigger is ${lit(t)?.slice(0, 300)}`);
  rmSync(map, { force: true });
  await page.evaluate(`void w3.commands.execute("w3.project.pack")`);
  await until("the build", () => existsSync(map), 20000);
  const after = spawnSync(cli, ["cat", map, "war3map.j"], { maxBuffer: 1 << 28 }).stdout.toString("latin1");
  if (after !== script) {
    const a = script.split("\r\n"), b = after.split("\r\n"), at = a.findIndex((l, k) => l !== b[k]);
    fail(`war3map.j changed with the conversion, from line ${at + 1}: "${a[at]}" became "${b[at]}"`);
  }
  await page.evaluate(`w3.commands.execute("workbench.undo")`);
  await settled(page);
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  const back = await typed();
  if (back?.isCustom !== false || !back?.ecas.length) fail("one undo didn't turn the converted trigger back into a GUI trigger");
}

/** The lights of placed models light the ground (groundlights.ts, lib/model/pointlights.ts): at night in game view, SD,
 *  a lamp post's light is collected and the ground beside it is brighter than ground far off; before it was placed the
 *  two were alike (the control), and with the lighting off no light is collected. */
async function groundLights(page, found) {
  const fail = (what) => found.push(`ground lights: ${what}`);
  const userMode = await page.evaluate(`w3.settings.get("game.graphicsMode") ?? null`);
  // SD (the HD view draws no model's light on the ground, as the World Editor's), before the map opens.
  await page.evaluate(`w3.settings.set("game.graphicsMode", "sd")`);
  const k = await heightKit(page, "GroundLights");
  try {
    await page.evaluate(`Promise.all([w3.settings.set("terrain.gameView", true), w3.settings.set("terrain.lighting.enabled", true), w3.settings.set("terrain.lighting.hour", 0)])`);
    const view = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state() ?? null)()`);
    const state = async () => (await view())?.groundLights ?? null;
    // In to about 2500 away (the picture's left edge then lies some 1000 units from the lamp, its light about 570 long),
    // then at the lamp's place.
    for (let i = 0; i < 60 && ((await view())?.camera.distance ?? 0) > 2500; i++) await k.run("w3.terrain.camera.zoomIn");
    await k.look(0, 0);
    // Beside the lamp (round the view's target, where its post stands) and far off on the same rows (the picture's left).
    const NEAR = [0.44, 0.48, 0.56, 0.58], FAR = [0.02, 0.48, 0.12, 0.58];
    const ratio = async () => {
      const shot = await mapPicture(page);
      const [n, f] = [await meanColour(page, shot, NEAR), await meanColour(page, shot, FAR)];
      return n[0] / Math.max(1, f[0]);
    };
    const before = await ratio();
    if (!(before < 1.15)) fail(`without a lamp the ground near the view's middle is ${before.toFixed(2)} times as bright as far off`);
    // Variation 0: the SD art has only LanternPost0 and 1 (2 to 5 are HD's), and a model not found is a cube, unlit; the
    // World Editor places and draws them alike (make-lamp-variation-input.mjs), so a random variation would flake here.
    await k.tool("place_objects", { objects: [{ id: "LOlp", x: 0, y: 0, variation: 0 }], ignoreRoom: true });
    let lights = null;
    await until("the lamp post's light collected", async () => { await settled(page); lights = await state(); return lights?.placed === 1 && lights.used === 1; }, 60000)
      .catch(async () => fail(`a lamp post at night: ${lit(lights)} lights (${lit(await page.evaluate(`[...document.querySelectorAll(".model-warn")].map((e) => e.textContent)`))})`));
    const after = await ratio();
    if (!(after > before * 1.3)) fail(`at night the ground beside a lamp post is ${after.toFixed(2)} times as bright as far off (${before.toFixed(2)} before it was placed)`);
    console.log(`  ground lights: beside the lamp ${after.toFixed(2)} times as bright as far off at night (${before.toFixed(2)} before)`);
    await page.evaluate(`Promise.all([w3.settings.set("terrain.gameView", false), w3.settings.set("terrain.lighting.enabled", false)])`);
    await until("no lights with the lighting off", async () => { await settled(page); lights = await state(); return lights?.placed === 0; }, 30000)
      .catch(() => fail(`with the lighting off: ${lit(lights)} lights`));
  } finally {
    await resetViewSettings(page).catch(() => {});
    await page.evaluate(`w3.settings.set("game.graphicsMode", ${userMode === null ? "undefined" : lit(userMode)})`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The Analysis layers (analysis.ts): each is switched on from the toolbar's Analysis group (and by its command),
 *  shows a legend with the scale's numbers and has drawn something; a doodad placed changes the density's scale; the
 *  distance layer says so without start locations and, with them, marks the gold mine's gold and the camp's level;
 *  switching off hides the legend. View state only: saving afterwards leaves the doodad file as the placing made it. */
async function analysisLayers(page, found) {
  const fail = (what) => found.push(`analysis layers: ${what}`);
  const k = await heightKit(page, "AnalysisLayers");
  try {
    const state = async () => (await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state() ?? null)()`));
    const legend = () => page.evaluate(`(() => { const l = document.querySelector(".terrain-legend"); return l && !l.hidden ? { text: l.textContent, scale: [...l.querySelectorAll(".terrain-legend-scale span")].map((s) => s.textContent) } : null; })()`);
    const box = (label) => page.evaluate(`(() => { const i = [...document.querySelectorAll(".model-toggle")].find((l) => l.textContent.trim() === ${lit(label)})?.querySelector("input"); return i ? { checked: i.checked, disabled: i.disabled } : null; })()`);
    const marks = () => page.evaluate(`[...document.querySelectorAll(".terrain-label.analysis-mark")].map((e) => e.className.includes("mine") ? "mine " + e.textContent : "camp " + e.textContent)`);
    await until("the terrain view's toolbar", async () => (await state()) !== null && (await box("Doodad density")) !== null, 20000);
    if ((await state()).gameView) await k.run("w3.terrain.toggleGameView");
    const LAYERS = [["Doodad density", "toggleDoodadDensity", "analysisDensity"], ["Blocked pathing", "toggleBlockedPathing", "analysisBlocked"], ["Start distance", "toggleStartDistance", "analysisDistance"]];
    if (await legend()) fail("a legend shows with no layer on");
    // The control: the box is what turns a layer on (a click, as a person does), the command does the same.
    const on = async (label, cmd, layer, how) => {
      if (how === "click") await page.evaluate(`[...document.querySelectorAll(".model-toggle")].find((l) => l.textContent.trim() === ${lit(label)}).querySelector("input").click()`);
      else { const err = await k.run(`w3.terrain.${cmd}`); if (err) fail(`${cmd}: ${err}`); }
      let s;
      await until(`${label} drawn`, async () => (s = await state())?.analysis.layer === layer && (await legend()) !== null, 30000).catch(async () => fail(`${label}: the state says ${lit(s?.analysis)} and the legend ${lit(await legend())}`));
      return s;
    };
    const off = async (label) => {
      await page.evaluate(`[...document.querySelectorAll(".model-toggle")].find((l) => l.textContent.trim() === ${lit(label)}).querySelector("input").click()`);
      await until(`${label} off`, async () => (await legend()) === null && (await state()).analysis.layer === null, 10000).catch(async () => fail(`${label} turned off still shows ${lit(await legend())}`));
    };
    // Density: the doodads the new map has, then three trees in one block more.
    let s = await on("Doodad density", "toggleDoodadDensity", "analysisDensity", "click");
    const before = s.analysis, lg = await legend();
    if (!/Doodad density/.test(lg?.text ?? "") || lg.scale[0] !== "0" || lg.scale[1] !== before.hi) fail(`the density legend: ${lit(lg)} for ${lit(before)}`);
    if ((await state()).analysisDensity !== true || !(await box("Doodad density")).checked) fail("the density box and the state disagree");
    await k.tool("place_objects", { objects: [{ id: "LTlt", x: 0, y: 0 }, { id: "LTlt", x: 16, y: 16 }, { id: "LTlt", x: 32, y: 32 }, { id: "LTlt", x: 48, y: 48 }, { id: "LTlt", x: 64, y: 64 }, { id: "LTlt", x: 80, y: 80 }], ignoreRoom: true });
    let after;
    await until("the density's scale after placing", async () => (after = (await state()).analysis).hi !== before.hi, 20000)
      .catch(() => fail(`placing six trees in one block left the scale at ${before.hi} (${lit(after)})`));
    if (!(Number(after?.hi) >= 6) || !(after?.painted > 0)) fail(`after six trees in a block: scale ${after?.hi}, ${after?.painted} cells painted`);
    // Blocked pathing: the whole scale in percent, the picture drawn.
    s = await on("Blocked pathing", "toggleBlockedPathing", "analysisBlocked", "command");
    const lb = await legend();
    if (!/Blocked pathing/.test(lb?.text ?? "") || lb.scale.join("|") !== "0 %|100 %" || !(s.analysis.painted > 0)) fail(`the blocked legend ${lit(lb)}, painted ${s.analysis.painted}`);
    if ((await state()).analysisDensity) fail("blocked pathing on left the density on (one scale at a time)");
    // Start distance with the start location, a mine and a camp.
    const start = k.units().find((u) => u.id === "sloc");
    if (!start) return fail("the new map has no start location");
    const [sx, sy] = start.position;
    await k.tool("place_objects", { objects: [{ id: "ngol", x: sx + 640, y: sy, player: 28 }, { id: "hfoo", x: sx + 1600, y: sy + 640, player: 25 }, { id: "hfoo", x: sx + 1664, y: sy + 640, player: 25 }], ignoreRoom: true });
    s = await on("Start distance", "toggleStartDistance", "analysisDistance", "click");
    await until("the distance's marks", async () => (await marks()).length >= 2, 20000).catch(() => {});
    const ld = await legend(), ms = await marks();
    if (!/Walking distance/.test(ld?.text ?? "") || ld.scale[0] !== "0" || !(Number(ld.scale[1]) > 1000) || !((await state()).analysis.painted > 1000)) fail(`the distance legend ${lit(ld)}, state ${lit((await state()).analysis)}`);
    if (!ms.includes("mine 12500") || !ms.some((m) => /^camp L\d+$/.test(m))) fail(`the marks: ${lit(ms)}`);
    // The layers follow edits: without the start location (removed, then the removal undone) the legend says so, then the distance is back.
    const far = Number(ld.scale[1]);
    await k.tool("remove_objects", { ids: ["sloc"] });
    await until("the layer without a start", async () => /no start locations/.test((await legend())?.text ?? ""), 20000).catch(async () => fail(`without a start location the legend says ${lit(await legend())}`));
    if ((await marks()).length || (await state()).analysis.painted !== 0) fail(`without a start location the layer drew ${lit((await state()).analysis)}`);
    await k.tool("undo_last_edit");
    await until("the distance back with the start", async () => Number((await legend())?.scale?.[1]) > 0, 20000).catch(async () => fail(`undoing the removal didn't bring the distance back: ${lit(await legend())}`));
    if (Math.abs(Number((await legend())?.scale?.[1]) - far) > 1) fail(`after the undo the far end is ${(await legend())?.scale?.[1]}, not ${far}`);
    await off("Start distance");
    if ((await marks()).length) fail("the marks stay with the layer off");
    // Off costs nothing: no layer, no analysis state, and the pathing layers are unaffected.
    for (const [label, , layer] of LAYERS) if ((await state())[layer] || (await box(label)).checked) fail(`${label} still on at the end`);
    // View state only: saving writes no analysis into the map's files.
    await k.save();
    const files = await page.evaluate(`w3.workspace.files().map((f) => f.path).filter((p) => /analysis|legend/i.test(p))`);
    if (files.length) fail(`the project holds ${lit(files)}`);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The height grid of a map's text (war3map.w3e.txt), one number per corner, row 0 the south. The check's own reading of
 *  the file, apart from the app's codec. */
function heightGrid(text) {
  const lines = text.split("\n"), w = Number(lines.find((l) => l.startsWith("corners "))?.split(" ")[1]), h = Number(lines.find((l) => l.startsWith("corners "))?.split(" ")[2]);
  const at = lines.findIndex((l) => l.startsWith("[height]"));
  if (lines[at].includes(" all ")) return { w, h, v: new Array(w * h).fill(Number(lines[at].split(" all ")[1])) };
  const v = new Array(w * h);
  for (let row = 0; row < h; row++) {
    const cells = lines[at + 1 + row].trim().split(/\s+/).flatMap((t) => (t.includes("*") ? Array(Number(t.split("*")[1])).fill(Number(t.split("*")[0])) : [Number(t)]));
    for (let x = 0; x < w; x++) v[(h - 1 - row) * w + x] = cells[x];
  }
  return { w, h, v };
}

/** The tiles with a corner that differs between two height grids. */
function changedTiles(a, b) {
  let n = 0;
  for (let y = 0; y < a.h - 1; y++) {
    for (let x = 0; x < a.w - 1; x++) {
      const i = y * a.w + x;
      if ([i, i + 1, i + a.w, i + a.w + 1].some((c) => a.v[c] !== b.v[c])) n++;
    }
  }
  return n;
}

/** Terrain: Compare with Commit (mapdiff.ts): a project with a git history, a hill raised and a unit moved through the
 *  tools afterwards; the view tints exactly the tiles whose corners the hill changed and marks that one unit, then
 *  follows a unit added and one removed; Stop Comparing takes it all away; a commit without the map is refused with a
 *  message. View state only: the project has no file of the comparison. */
async function mapDiff(page, found) {
  const fail = (what) => found.push(`map diff: ${what}`);
  const k = await heightKit(page, "MapDiff");
  try {
    const state = async () => (await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state() ?? null)()`));
    const diff = async () => (await state())?.mapDiff;
    const legend = () => page.evaluate(`(() => { const l = document.querySelector(".diff-legend"); return l && !l.hidden ? l.textContent : null; })()`);
    const marks = () => page.evaluate(`[...document.querySelectorAll(".terrain-label.diff-mark")].map((e) => e.className.split(" ").find((c) => ["added", "removed", "moved"].includes(c)))`);
    await until("the terrain view's state", async () => (await state()) !== null, 20000);
    await page.evaluate(`(() => { window.__infos = []; w3.window.showInfo = async (m) => { window.__infos.push(String(m)); }; })()`);
    const infos = () => page.evaluate(`window.__infos`);
    const git = (...args) => spawnSync("git", ["-c", "user.name=Smoke", "-c", "user.email=smoke@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: k.root, encoding: "utf8" });
    // Units to start from: three footmen, far from where the hill goes.
    await k.tool("place_objects", { objects: [{ id: "hfoo", x: -1000, y: -1000, player: 1 }, { id: "hfoo", x: -1000, y: 1000, player: 1 }, { id: "hfoo", x: 400, y: -1000, player: 1 }], ignoreRoom: true });
    await k.save();
    writeFileSync(join(k.root, "notes.txt"), "before the map\n");
    if (git("init", "-q", "-b", "main").status !== 0) return fail("git init failed");
    git("add", "notes.txt");
    if (git("commit", "-q", "-m", "notes only").status !== 0) return fail("the first commit failed");
    const first = git("rev-parse", "HEAD").stdout.trim();
    git("add", "-A");
    if (git("commit", "-q", "-m", "the map as first saved").status !== 0) return fail("the second commit failed");
    const read = () => spawnSync(cli, ["cat", k.root, "war3map.w3e.txt"], { encoding: "utf8", maxBuffer: 1 << 28 }).stdout;
    const before = heightGrid(read());
    const unitsBefore = k.units();
    // The commit is picked from the list: its first item is the last commit.
    await page.evaluate(`(() => { window.__picks = null; w3.window.quickPick = async (items) => { window.__picks = items.map((i) => i.label); return items[0]; }; })()`);
    const err = await k.run("w3.terrain.compareWithCommit");
    if (err) return fail(`the command failed: ${err}`);
    await until("the comparison on", async () => (await diff())?.active === true, 30000).catch(async () => fail(`no comparison after the command: ${JSON.stringify(await diff())}, messages ${JSON.stringify(await infos())}`));
    const picks = await page.evaluate(`window.__picks`);
    if (!picks || !/^Last commit/.test(picks[0]) || !picks.some((p) => /the map as first saved/.test(p)) || picks.some((p) => /notes only/.test(p))) fail(`the pick lists ${JSON.stringify(picks)} (the commits that changed the map, the last one first)`);
    let d = await diff();
    if (d.short === null || d.subject !== "the map as first saved" || d.cells.total !== 0 || d.objects.added + d.objects.removed + d.objects.moved !== 0 || d.marks.length) fail(`against the last commit nothing differs, and the state says ${JSON.stringify(d)}`);
    if (!/the map as first saved/.test((await legend()) ?? "")) fail(`the legend: ${JSON.stringify(await legend())}`);
    if ((await marks()).length) fail("marks with nothing changed");
    // A commit before the map existed: refused with a message, the comparison stays as it was.
    await k.run("w3.terrain.compareWithCommit", first);
    await until("the message for the old commit", async () => (await infos()).some((m) => /didn't exist/.test(m)), 15000).catch(async () => fail(`no message for a commit without the map: ${JSON.stringify(await infos())}`));
    if ((await diff()).hash !== d.hash) fail("the refused commit replaced the comparison");
    // The hill and the move, through the tools, with the comparison on.
    const target = unitsBefore.findIndex((u) => u.id === "hfoo" && Math.abs(u.position[0] + 1000) < 1 && Math.abs(u.position[1] + 1000) < 1);
    if (target < 0) return fail(`the footman at -1000, -1000 isn't in the units file: ${JSON.stringify(unitsBefore.map((u) => [u.id, u.position]))}`);
    await k.tool("sculpt_terrain", { mode: "raise", left: 1000, bottom: 1000, right: 1800, top: 1800, shape: "box", amount: 128 });
    await k.tool("move_object", { kind: "units", index: target, id: "hfoo", x: -600, y: -1000 });
    await until("the hill and the move found", async () => { const x = await diff(); return x.cells.total > 0 && x.objects.moved === 1; }, 30000).catch(async () => fail(`after a hill and a move the state is ${JSON.stringify(await diff())}`));
    await k.save();
    const expected = changedTiles(before, heightGrid(read()));
    d = await diff();
    if (!(expected > 0)) return fail("the hill changed no corner in the saved file");
    if (d.cells.height !== expected || d.cells.total !== expected || d.cells.tile + d.cells.cliff + d.cells.water + d.cells.mixed !== 0) fail(`the file's corners say ${expected} tiles changed by height, the view counts ${JSON.stringify(d.cells)}`);
    if (d.objects.added !== 0 || d.objects.removed !== 0 || d.objects.moved !== 1 || d.marks.length !== 1 || d.marks[0].kind !== "moved" || d.marks[0].id !== "hfoo") fail(`one unit moved, the view marks ${JSON.stringify(d.objects)} ${JSON.stringify(d.marks)}`);
    if (JSON.stringify(await marks()) !== JSON.stringify(["moved"])) fail(`the mark elements: ${JSON.stringify(await marks())}`);
    // A unit added and one removed: the removed one is marked where it stood.
    const gone = unitsBefore.findIndex((u) => u.id === "hfoo" && Math.abs(u.position[0] - 400) < 1);
    // Placed first: a number freed by a removal goes to the next object placed, which would then be the same object moved.
    await k.tool("place_objects", { objects: [{ id: "hfoo", x: 1200, y: -1000, player: 1 }], ignoreRoom: true });
    await k.tool("remove_objects", { kind: "units", items: [{ index: gone, id: "hfoo" }] });
    await until("the added and the removed", async () => { const x = await diff(); return x.objects.added === 1 && x.objects.removed === 1; }, 30000).catch(async () => fail(`after one added and one removed: ${JSON.stringify(await diff())}`));
    d = await diff();
    const removed = d.marks.find((m) => m.kind === "removed");
    if (d.objects.moved !== 1 || d.cells.total !== expected || !removed || Math.abs(removed.x - 400) > 1 || Math.abs(removed.y + 1000) > 1) fail(`the removed unit should be marked at 400, -1000: ${JSON.stringify(d)}`);
    if ((await marks()).sort().join() !== "added,moved,removed") fail(`the mark elements: ${JSON.stringify(await marks())}`);
    // Stop: everything goes, and the project holds nothing of it.
    const stopped = await k.run("w3.terrain.stopComparing");
    if (stopped) fail(`Stop Comparing: ${stopped}`);
    await until("the comparison off", async () => (await diff()).active === false && (await legend()) === null && (await marks()).length === 0, 15000).catch(async () => fail(`after Stop the state is ${JSON.stringify(await diff())}, legend ${JSON.stringify(await legend())}, marks ${JSON.stringify(await marks())}`));
    await k.save();
    const files = await page.evaluate(`w3.workspace.files().map((f) => f.path).filter((p) => /diff|compar/i.test(p))`);
    if (files.length) fail(`the project holds ${JSON.stringify(files)}`);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** A made-up replay of the current game (replay version 10200, build 7003) recorded on `mapPath`, in the layout
 *  crates/w3proj/src/replay.rs reads (its `write` module makes the same in Rust): two players, Red#1 (player 1, colour 0)
 *  and Blue#2 (player 2, colour 1); `orders` are [timeMs, player, x, y] moves, each player's to one selection, or with
 *  a fifth entry (a unit code like "hbar") orders to build it there. */
function madeUpReplay(mapPath, orders, lengthMs, sha1 = null) {
  const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v); return b; };
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
  const f32 = (v) => { const b = Buffer.alloc(4); b.writeFloatLE(v); return b; };
  const cstr = (s) => Buffer.concat([Buffer.from(s, "utf8"), Buffer.from([0])]);
  // The settings string: per 7 bytes a mask byte, an even byte stored one more (its bit clear), so none is zero.
  const encode = (s) => {
    const out = [];
    for (let i = 0; i < s.length; i += 7) {
      let mask = 1;
      const enc = [...s.subarray(i, i + 7)].map((c, k) => { if (c % 2 === 0) return (c + 1) & 255; mask |= 1 << (k + 1); return c; });
      out.push(mask, ...enc);
    }
    return Buffer.from(out);
  };
  // The current game's settings end in an empty string and the map file's SHA-1 (`sha1`, a Buffer of 20).
  const settings = Buffer.concat([Buffer.from([2, 0x48, 6, 0, 0, 0x34, 0, 0x34, 0, 0x11, 0x22, 0x33, 0x44]), cstr(mapPath), cstr("Tester"), ...(sha1 ? [Buffer.from([0]), sha1] : [])]);
  const start = Buffer.from([2, 1, 100, 2, 0, 0, 0, 1, 1, 100, 2, 100, 2, 0, 1, 1, 2, 1, 100, 1, 2, 3, 4, 0, 2]);
  const parts = [Buffer.from([0x10, 1, 0, 0]), Buffer.from([0x00, 1]), cstr("Red#1"), Buffer.from([0]), cstr("Test Game"), Buffer.from([0]),
    encode(settings), Buffer.from([0]), u32(2), u32(0x00412001), u32(0), Buffer.from([0x16, 2]), cstr("Blue#2"), Buffer.from([0]), u32(0),
    Buffer.from([0x19]), u16(start.length), start, Buffer.from([0x1A, 1, 0, 0, 0, 0x1B, 1, 0, 0, 0, 0x1C, 1, 0, 0, 0])];
  const slot = (ms, commands) => {
    const body = Buffer.concat([u16(ms), ...commands.flatMap(([p, a]) => [Buffer.from([p]), u16(a.length), a])]);
    return Buffer.concat([Buffer.from([0x1F]), u16(body.length), body]);
  };
  let now = 0;
  const selected = new Set();
  for (const [t, p, x, y, unit] of [...orders].sort((a, b) => a[0] - b[0])) {
    // The player's selection, once: one unit (object id p, p).
    const select = selected.has(p) ? [] : [Buffer.from([0x16, 1]), u16(1), u32(p), u32(p)];
    selected.add(p);
    const move = Buffer.concat([...select, Buffer.from([0x11, 0, 0]), u32(unit ? Buffer.from(unit, "latin1").readUInt32BE() : 0x000D0012), Buffer.alloc(8, 0xff), f32(x), f32(y)]);
    parts.push(slot(t - now, [[p, move]]));
    now = t;
  }
  parts.push(slot(lengthMs - now, []));
  const data = Buffer.concat(parts);
  const fold = (v) => ((v ^ (v >>> 16)) & 0xffff) >>> 0;
  const blocks = [];
  for (let at = 0; at < data.length; at += 8192) {
    const chunk = Buffer.alloc(8192);
    data.copy(chunk, 0, at, Math.min(data.length, at + 8192));
    // Flushed, not finished, as the game writes its blocks.
    const comp = deflateSync(chunk, { finishFlush: zlibConstants.Z_SYNC_FLUSH });
    const head = Buffer.concat([u32(comp.length), u32(8192), u32(0)]);
    head.writeUInt32LE((fold(crc32(head)) | (fold(crc32(comp)) << 16)) >>> 0, 8);
    blocks.push(head, comp);
  }
  const body = Buffer.concat(blocks);
  const header = Buffer.concat([Buffer.from("Warcraft III recorded game", "latin1"), Buffer.from([0x1A, 0]), u32(68), u32(68 + body.length), u32(1),
    u32(data.length), u32(blocks.length / 2), Buffer.from("PX3W", "latin1"), u32(10200), u16(7003), u16(0x8000), u32(lengthMs), u32(0)]);
  header.writeUInt32LE(crc32(header) >>> 0, 64);
  return Buffer.concat([header, body]);
}

/** Replay: Open… (replaylayer.ts, the backend's replay_read): a made-up replay recorded on another map is asked about
 *  first and, refused, shows nothing; one of this map shows each player's order points in their colour, with the legend's
 *  plain words that orders aren't unit positions, a line between a player's orders to the same units, and an order off
 *  the map left out; the scrubber moved as a person does shows the orders up to its time only; the heat map box draws
 *  the heat map with a scale; the toolbar's box turns the layer off. View state only. */
async function replayLayer(page, found) {
  const fail = (what) => found.push(`replay layer: ${what}`);
  const k = await heightKit(page, "ReplayLayer");
  try {
    const state = async () => (await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state() ?? null)()`));
    const legend = () => page.evaluate(`(() => { const l = document.querySelector(".replay-legend"); return l && !l.hidden ? { text: l.textContent, rows: [...l.querySelectorAll(".replay-player")].map((r) => r.textContent), time: l.querySelector(".replay-time span")?.textContent, scale: !l.querySelector(".terrain-legend-scale").hidden } : null; })()`);
    await until("the terrain view", async () => (await state()) !== null, 20000);
    if ((await state()).gameView) await k.run("w3.terrain.toggleGameView");
    const output = await page.evaluate(`w3.workspace.project().default_output`);
    const mapFile = output.split(/[\\/]/).pop();
    const orders = [[1000, 1, -1024, -512], [2000, 1, -512, 0], [6000, 1, 0, 512], [3000, 2, 1024, 1024], [8000, 2, 512, -1024], [9000, 2, 60000, 0]];
    const ours = join(k.root, "made-up.w3g"), other = join(k.root, "other-map.w3g");
    writeFileSync(ours, madeUpReplay(`Maps/Test/${mapFile}`, orders, 10000));
    writeFileSync(other, madeUpReplay("Maps/Other/SomewhereElse.w3x", orders, 10000));
    const open = (path) => page.evaluate(`w3.commands.execute("w3.terrain.replayOpen", ${lit(path)}).then((v) => v, (e) => "error: " + String(e))`);
    // Another map: asked, and No shows nothing.
    await page.evaluate(`(() => { window.__replayAsked = null; w3.window.confirm = async (m) => { window.__replayAsked = m; return false; }; })()`);
    const refused = await open(other);
    const asked = await page.evaluate(`window.__replayAsked`);
    if (refused !== false || !/SomewhereElse\.w3x/.test(asked ?? "") || !(asked ?? "").includes(mapFile)) fail(`a replay of another map: answered ${lit(refused)}, asked ${lit(asked)}`);
    if ((await state()).replay.loaded || (await legend())) fail("a replay of another map refused still shows");
    // This map: no question, the orders drawn.
    await page.evaluate(`(() => { window.__replayAsked = null; w3.window.confirm = async (m) => { window.__replayAsked = m; return true; }; })()`);
    const shown = await open(ours);
    if (shown !== true) return fail(`Replay: Open… on this map's replay answered ${lit(shown)}`);
    if (await page.evaluate(`window.__replayAsked`)) fail(`a replay of this map asked ${lit(await page.evaluate(`window.__replayAsked`))}`);
    const drawn = (s) => Object.fromEntries(s.replay.players.map((p) => [p.name, p.drawn]));
    let s;
    await until("the replay's orders drawn", async () => (s = await state()).replayOrders && s.replay.painted > 0 && (await legend()) !== null, 20000)
      .catch(async () => fail(`after opening: state ${lit(s?.replay)}, legend ${lit(await legend())}`));
    let lg = await legend();
    if (!lg?.text.includes("Orders given, not unit positions: a replay does not store where units were or died.")) fail(`the legend's note: ${lit(lg?.text)}`);
    if (lit(drawn(s)) !== lit({ "Red#1": 3, "Blue#2": 2 })) fail(`order points drawn per player: ${lit(drawn(s))} (Red 3, Blue 2: Blue's third is off the map)`);
    if (lit(lg?.rows) !== lit(["Red#13 / 3", "Blue#22 / 3"])) fail(`the legend's rows: ${lit(lg?.rows)}`);
    if (s.replay.lines !== 3) fail(`${s.replay.lines} lines between a player's orders to the same units, not 3`);
    if (lg?.time !== "0:10" || lg?.scale) fail(`the legend at the start: ${lit(lg)}`);
    // The scrubber to 0:04, as a person drags it: the orders up to then only.
    await page.evaluate(`(() => { const r = document.querySelector(".replay-legend input[type=range]"); r.value = "4000"; r.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await until("the scrubber's effect", async () => lit(drawn(s = await state())) === lit({ "Red#1": 2, "Blue#2": 1 }), 10000)
      .catch(() => fail(`at 0:04 the drawn points are ${lit(drawn(s))}, not Red 2, Blue 1`));
    lg = await legend();
    if (lg?.time !== "0:04" || s.replay.lines !== 1) fail(`at 0:04: legend ${lit(lg)}, ${s.replay.lines} lines`);
    // The heat map, clicked on: its scale shows, the picture is drawn.
    await page.evaluate(`document.querySelector(".replay-heat input").click()`);
    await until("the heat map", async () => (s = await state()).replay.heat && s.replay.painted > 0 && (await legend())?.scale, 10000)
      .catch(async () => fail(`the heat map: ${lit(s?.replay)}, legend ${lit(await legend())}`));
    // Off from the toolbar's box: the legend goes.
    await page.evaluate(`[...document.querySelectorAll(".model-toggle")].find((l) => l.textContent.trim() === "Replay orders").querySelector("input").click()`);
    await until("the layer off", async () => (await legend()) === null && !(await state()).replayOrders, 10000).catch(() => fail("the Replay orders box left the legend up"));
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Replay: Open Folder… (replayfolder.ts, the backend's replay_folder_list / replay_folder_read): a folder the check writes
 *  itself, of three made-up replays of this map, one of another map and one that isn't a replay, beside a map with two
 *  starts, their own mines and two expansion mines. The legend says three read and two skipped, the expansion mine two
 *  replays took has its count and median, the starts' first buildings are named, the heat map is on, and a click on the
 *  expansion's row puts the camera on the mine. Beside them a made-up packed map at the test copy: a .nwg naming it by
 *  its MD5 and a .w3g of another name holding its SHA-1 count by hash; a .nwg of another MD5 is a group of its own whose
 *  legend button reads the folder again counting it. Replay: Convert… on the .nwg offers maps\<the map's name>, the
 *  copy reads with it, and a second run onto it is refused. An empty folder answers plainly. A read of many files
 *  slowed down is cancelled from the legend's button as a person would, and what was read is shown. The map is saved,
 *  the editors closed, the test copy and the stubs restored at the end. */
async function replayFolder(page, found) {
  const fail = (what) => found.push(`replay folder: ${what}`);
  const k = await heightKit(page, "ReplayFolder");
  await page.evaluate(`window.__realInvoke = w3.backend.invoke`);
  // The test copy the check writes, and what was there before (restored at the end).
  let copyPath = null, copyBefore = null;
  // w3proj.toml before the check records map identities in it (put back at the end if the check stopped halfway).
  let manifestBefore = null;
  try {
    const state = async () => (await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state() ?? null)()`));
    await until("the terrain view", async () => (await state()) !== null, 20000);
    if ((await state()).gameView) await k.run("w3.terrain.toggleGameView");
    const start = k.units().find((u) => u.id === "sloc");
    if (!start) return fail("the new map has no start location");
    const [sx, sy] = start.position;
    await k.tool("place_objects", { objects: [
      { id: "sloc", x: sx + 2000, y: sy, player: 2 },
      { id: "ngol", x: sx + 500, y: sy, player: 28 }, { id: "ngol", x: sx + 1500, y: sy, player: 28 },
      { id: "ngol", x: sx + 1000, y: sy + 1800, player: 28 }, { id: "ngol", x: sx + 1000, y: sy - 1800, player: 28 },
    ], ignoreRoom: true });
    await k.save();
    const output = await page.evaluate(`w3.workspace.project().default_output`);
    const mapFile = output.split(/[\\/]/).pop();
    const folder = join(k.root, "replays");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    const ours = `Maps/Test/${mapFile}`;
    writeFileSync(join(folder, "a.w3g"), madeUpReplay(ours, [[3000, 1, sx, sy, null], [5000, 1, sx - 100, sy + 100, "hbar"], [30000, 1, sx + 1000, sy + 1900, "htow"], [8000, 2, sx + 2100, sy, "hhou"]], 60000));
    writeFileSync(join(folder, "b.w3g"), madeUpReplay(ours, [[12000, 1, sx, sy + 200, "hhou"], [50000, 2, sx + 1000, sy + 1700, "ogre"]], 60000));
    writeFileSync(join(folder, "c.w3g"), madeUpReplay(ours, [[20000, 1, sx, sy + 300, "hbar"]], 60000));
    writeFileSync(join(folder, "other.w3g"), madeUpReplay("Maps/Other/SomewhereElse.w3x", [[1000, 1, sx, sy, "htow"]], 60000));
    writeFileSync(join(folder, "junk.w3g"), "not a replay");
    // A made-up packed map at Test Map's test copy (build/test/<the output's name>): a NetEase replay (.nwg) naming it by
    // its MD5 and a .w3g of another file name holding its SHA-1 are this map's; a .nwg of another MD5 is skipped, in a
    // group of its own that the legend's button counts. Their orders are moves, so the numbers below stay the same.
    const copy = join(k.root, "build", "test", mapFile);
    copyBefore = existsSync(copy) ? readFileSync(copy) : null;
    copyPath = copy;
    const packed = Buffer.from(`a made-up packed map for the replay check ${Date.now()}`);
    mkdirSync(join(k.root, "build", "test"), { recursive: true });
    writeFileSync(copy, packed);
    const md5 = createHash("md5").update(packed).digest("hex"), sha1 = createHash("sha1").update(packed).digest();
    const moves = [[4000, 1, sx, sy, null]];
    writeFileSync(join(folder, "d.nwg"), madeUpReplay(`Maps/dz/rpg/${md5.toUpperCase()}.w3x`, moves, 60000));
    writeFileSync(join(folder, "e.w3g"), madeUpReplay("maps\\Download\\Renamed.w3x", moves, 60000, sha1));
    const stranger = "b".repeat(32);
    writeFileSync(join(folder, "f.nwg"), madeUpReplay(`Maps/dz/rpg/${stranger.toUpperCase()}.w3x`, moves, 60000));
    const open = (path) => page.evaluate(`w3.commands.execute("w3.terrain.replayOpenFolder", ${lit(path)}).then((v) => v, (e) => "error: " + String(e))`);
    const shown = await open(folder);
    if (shown !== true) return fail(`Replay: Open Folder… answered ${lit(shown)}`);
    let s;
    await until("the folder's heat map", async () => (s = await state()).replayOrders && s.replay.folder && s.replay.painted > 0, 20000)
      .catch(() => fail(`after opening: ${lit(s?.replay)}`));
    const f = s?.replay.folder;
    if (!f) return fail("no folder in the layer's state");
    if (f.replays !== 5 || f.byHash !== 2 || f.skipped !== 3 || !/^5 replays of .* read \(2 by the map file's hash\), 3 skipped: 2 of another map, 1 unreadable\.$/.test(f.summary)) fail(`the summary: ${lit(f)}`);
    if (lit(f.otherMaps) !== lit([{ name: stranger, count: 1 }, { name: "somewhereelse", count: 1 }])) fail(`the other maps' groups: ${lit(f.otherMaps)}`);
    if (!s.replay.heat) fail("the heat map isn't on");
    const mine = f.expansions.find((e) => e.taken === 2);
    if (f.expansions.length !== 2 || !mine || mine.medianText !== "0:40" || f.expansions.some((e) => e.taken === 0) === false) fail(`the expansions: ${lit(f.expansions)} (two mines, one taken in 2 replays with median 0:40, one never)`);
    const one = f.starts[0]?.openings ?? [];
    if (one[0]?.name !== "Barracks" || one[0]?.medianText !== "0:12" || one.length !== 1) fail(`start 1 first buildings: ${lit(f.starts)}, the starts are ${lit(k.units().filter((u) => u.id === "sloc").map((u) => [u.player, u.position]))}`);
    if (f.starts[1]?.openings?.[0]?.name !== "Farm") fail(`start 2's first building: ${lit(f.starts[1])}, the starts are ${lit(k.units().filter((u) => u.id === "sloc").map((u) => [u.player, u.position]))}`);
    const legend = await page.evaluate(`(() => { const l = document.querySelector(".replay-legend"); return l && !l.hidden ? { text: l.textContent, rows: [...l.querySelectorAll(".replay-expansion")].map((r) => r.textContent), groups: [...l.querySelectorAll(".replay-other-map")].map((r) => r.textContent), reading: !l.querySelector(".replay-reading").hidden } : null; })()`);
    if (!legend || legend.rows.length !== 2 || !legend.rows.some((r) => r.includes("2 of 5, median 0:40")) || !legend.text.includes("Orders given, not unit positions") || legend.reading) fail(`the legend: ${lit(legend)}`);
    if (lit(legend?.groups) !== lit([`${stranger}Count this replay as this map`, "somewhereelseCount this replay as this map"])) fail(`the legend's groups: ${lit(legend?.groups)}`);
    // A click on the expansion's row shows it on the terrain.
    const at = [sx + 1000, sy + 1800];
    const index = f.expansions.indexOf(mine) + 1;
    const target = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state()?.camera?.target ?? null)()`);
    // The camera is somewhere else first: the other mine's row, then this one's.
    await page.evaluate(`document.querySelector('.replay-expansion[data-mine="${index === 1 ? 2 : 1}"]').click()`);
    await settled(page);
    await page.evaluate(`document.querySelector('.replay-expansion[data-mine="${index}"]').click()`);
    let now;
    await until("the camera at the mine", async () => (now = await target()) !== null && Math.hypot(now[0] - at[0], now[1] - at[1]) < 64, 20000)
      .catch(() => fail(`a click on the expansion's row left the camera at ${lit(now)}, the mine is at ${lit(at)}`));

    // The stranger .nwg's group counted as this map from its button, as a person clicks it: the folder is read again.
    await page.evaluate(`document.querySelector('.replay-other-map[data-map-name="${stranger}"]').click()`);
    await until("the group counted", async () => (s = await state()).replay.folder?.replays === 6 && s.replay.reading === null, 20000)
      .catch(() => fail(`after the group's button: ${lit(s?.replay.folder)}`));
    const g = s?.replay.folder;
    if (g && (g.byRequest !== 1 || g.byHash !== 2 || g.skipped !== 2 || lit(g.otherMaps) !== lit([{ name: "somewhereelse", count: 1 }]) || !/^6 replays of .* read \(2 by the map file's hash, 1 counted as this map on request\), 2 skipped/.test(g.summary))) fail(`after the group's button: ${lit(g)}`);

    // Replay: Convert… on the .nwg of this map's hash: the path offered is maps\<the packed map's name>, the written
    // replay reads with it; a second run onto the same file is refused (no yes to replace it was given).
    const converted = join(k.root, "replays-converted", "d.w3g");
    rmSync(join(k.root, "replays-converted"), { recursive: true, force: true });
    mkdirSync(join(k.root, "replays-converted"), { recursive: true });
    await page.evaluate(`(() => { window.__realInputBox = w3.window.inputBox; window.__offered = null; w3.window.inputBox = async (o) => { window.__offered = o?.value ?? null; return o?.value; }; })()`);
    const convert = () => page.evaluate(`w3.commands.execute("w3.terrain.replayConvert", ${lit({ input: join(folder, "d.nwg"), output: converted })}).then((v) => v, (e) => "error: " + String(e))`);
    const done = await convert();
    const offered = await page.evaluate(`window.__offered`);
    if (offered !== `maps\\${mapFile}` || done?.mapPath !== offered) fail(`Replay: Convert… offered ${lit(offered)}, answered ${lit(done)}`);
    const back = await page.evaluate(`window.__realInvoke.call(w3.backend, "replay_read", { path: ${lit(converted)} }).then((r) => [r.mapPath, r.orders.length, r.coverage.unparsedBytes], (e) => "error: " + String(e))`);
    if (lit(back) !== lit([`maps\\${mapFile}`, 1, 0])) fail(`the converted replay reads as ${lit(back)}`);
    const again = await convert();
    if (!/there already/.test(String(again))) fail(`converting onto the written file again answered ${lit(again)}`);

    // A map file recorded for the project (Replay: This Project Is Also Map…, as the import records its source): a .w3g
    // holding its SHA-1 and a .nwg naming its MD5 count by hash with no packed copy of it anywhere. Made-up bytes.
    manifestBefore = readFileSync(join(k.root, "w3proj.toml"));
    const source = join(k.root, "replays-source", "Made Up Original.w3x");
    mkdirSync(join(k.root, "replays-source"), { recursive: true });
    const sourceBytes = Buffer.from(`a made-up original map for the replay check ${Date.now()}`);
    writeFileSync(source, sourceBytes);
    const added = await page.evaluate(`w3.commands.execute("w3.terrain.replayAlsoMap", ${lit(source)}).then((v) => v, (e) => "error: " + String(e))`);
    const srcSha1 = createHash("sha1").update(sourceBytes).digest(), srcMd5 = createHash("md5").update(sourceBytes).digest("hex");
    if (added?.added !== true || added.entry?.sha1 !== srcSha1.toString("hex") || added.entry?.md5 !== srcMd5) fail(`Replay: This Project Is Also Map… answered ${lit(added)}`);
    const recFolder = join(k.root, "replays-recorded");
    rmSync(recFolder, { recursive: true, force: true });
    mkdirSync(recFolder, { recursive: true });
    writeFileSync(join(recFolder, "g.w3g"), madeUpReplay("maps\\Download\\Original Renamed.w3x", moves, 60000, srcSha1));
    writeFileSync(join(recFolder, "h.nwg"), madeUpReplay(`Maps/dz/rpg/${srcMd5.toUpperCase()}.w3x`, moves, 60000));
    writeFileSync(join(recFolder, "i.w3g"), madeUpReplay("Maps/Remembered Elsewhere.w3x", moves, 60000));
    const legendOf = () => page.evaluate(`(() => { const l = document.querySelector(".replay-legend"); return l && !l.hidden ? { changed: l.querySelector(".replay-changed")?.textContent ?? null, remember: [...l.querySelectorAll(".replay-remember-map")].map((b) => b.dataset.mapName) } : null; })()`);
    if ((await open(recFolder)) !== true) fail("the recorded map's folder wasn't opened");
    await until("the recorded map's replays", async () => (s = await state()).replay.folder?.from === recFolder && s.replay.reading === null, 20000).catch(() => fail(`the recorded map's folder: ${lit(s?.replay.folder)}`));
    let rf = s?.replay.folder, rl = await legendOf();
    if (!rf || rf.replays !== 2 || rf.byHash !== 2 || rf.changed !== null || lit(rf.otherMaps) !== lit([{ name: "remembered elsewhere", count: 1 }]) || rl?.changed !== null || lit(rl?.remember) !== lit(["remembered elsewhere"])) fail(`matched through the recorded map: ${lit(rf)}, legend ${lit(rl)}`);
    // The project's map changed since the map file was recorded: still counted, the legend says so in one line.
    await k.tool("place_objects", { objects: [{ id: "ngol", x: sx - 1500, y: sy + 1500, player: 28 }], ignoreRoom: true });
    await k.save();
    await open(recFolder);
    await until("the changed map's line", async () => (s = await state()).replay.folder?.changed && s.replay.reading === null, 20000).catch(() => fail(`after the map changed: ${lit(s?.replay.folder)}`));
    rl = await legendOf();
    if (s?.replay.folder?.replays !== 2 || !/^2 replays went in through a map recorded for this project \(Made Up Original\.w3x, recorded \d{4}-\d\d-\d\d\), and the project's map has changed since/.test(rl?.changed ?? "")) fail(`the changed map's line: ${lit(rl)}, ${lit(s?.replay.folder)}`);
    // "…and remember" on the other name's group, as a person clicks it: counted now, and a second open counts it without the button.
    await page.evaluate(`document.querySelector('.replay-remember-map[data-map-name="remembered elsewhere"]').click()`);
    await until("the group remembered", async () => (s = await state()).replay.folder?.from === recFolder && s.replay.folder.replays === 3 && s.replay.reading === null, 20000).catch(() => fail(`after "…and remember": ${lit(s?.replay.folder)}`));
    await open(recFolder);
    await until("the second open", async () => (s = await state()).replay.folder?.from === recFolder && s.replay.reading === null, 20000);
    rf = s?.replay.folder;
    if (!rf || rf.replays !== 3 || rf.byRequest !== 0 || rf.otherMaps.length !== 0) fail(`a second open after "…and remember": ${lit(rf)}`);
    // Replay: Recorded Maps… lists both; removing them leaves w3proj.toml as it was.
    const listed = await page.evaluate(`window.__realInvoke.call(w3.backend, "replay_map_sources", { root: w3.workspace.project().root })`);
    if (lit(listed?.maps?.map((m) => [m.from, m.file ?? m.name])) !== lit([["added", "Made Up Original.w3x"], ["remembered", "remembered elsewhere"]])) fail(`the recorded maps: ${lit(listed)}`);
    for (const m of listed?.maps ?? []) await page.evaluate(`w3.commands.execute("w3.terrain.replayMaps", ${lit({ remove: m })})`);
    if (!readFileSync(join(k.root, "w3proj.toml")).equals(manifestBefore)) fail(`w3proj.toml after removing both: ${readFileSync(join(k.root, "w3proj.toml"), "utf8")}`);

    // An empty folder answers plainly.
    const empty = join(k.root, "no-replays");
    mkdirSync(empty, { recursive: true });
    if ((await open(empty)) !== true) fail("an empty folder wasn't answered");
    await until("the empty folder's words", async () => /^The folder holds no replay/.test((s = await state()).replay.folder?.summary ?? ""), 10000).catch(() => fail(`an empty folder: ${lit(s?.replay.folder)}`));

    // Many files, each read slowed down: the legend says how far, Cancel stops it, and what was read is shown.
    const many = join(k.root, "many-replays");
    mkdirSync(many, { recursive: true });
    for (let i = 0; i < 20; i++) writeFileSync(join(many, `r${String(i).padStart(2, "0")}.w3g`), madeUpReplay(ours, [[5000, 1, sx, sy, "hbar"]], 20000));
    await page.evaluate(`(() => { const real = window.__realInvoke; w3.backend.invoke = async (c, a) => { if (c === "replay_folder_read") await new Promise((r) => setTimeout(r, 150)); return real.call(w3.backend, c, a); }; })()`);
    const pending = page.evaluate(`w3.commands.execute("w3.terrain.replayOpenFolder", ${lit(many)}).then((v) => v, (e) => "error: " + String(e))`);
    let line = "";
    await until("the reading's progress", async () => /Reading replays: [1-9]\d* of 20/.test(line = (await state())?.replay.reading ?? ""), 20000).catch(() => fail(`progress line: ${lit(line)}`));
    await page.evaluate(`document.querySelector(".replay-cancel").click()`);
    const cut = await pending;
    await page.evaluate(`w3.backend.invoke = window.__realInvoke`);
    await until("the cut reading shown", async () => (s = await state()).replay.folder?.from === many && s.replay.reading === null, 20000).catch(() => fail(`after Cancel: ${lit(s?.replay)}`));
    const part = s?.replay.folder;
    if (cut !== true || !part || part.replays < 1 || part.replays >= 20 || !/stopped early/.test(part.summary)) fail(`a cancelled read answered ${lit(cut)}, shows ${lit(part)}`);
  } catch (e) { fail(e.message); } finally {
    await page.evaluate(`(() => { if (window.__realInvoke) w3.backend.invoke = window.__realInvoke; window.__realInvoke = undefined; })()`).catch(() => {});
    await page.evaluate(`(() => { if (window.__realInputBox) w3.window.inputBox = window.__realInputBox; window.__realInputBox = undefined; })()`).catch(() => {});
    if (copyPath) { if (copyBefore) writeFileSync(copyPath, copyBefore); else rmSync(copyPath, { force: true }); }
    if (manifestBefore && !readFileSync(join(k.root, "w3proj.toml")).equals(manifestBefore)) writeFileSync(join(k.root, "w3proj.toml"), manifestBefore);
    await k.save().catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Test Map: Record Unit Paths (lib/script/recorder.ts) and Replay: Open Recorded Test… (lib/recording.ts). (a) With the
 *  setting on, Test Map (its game path a program that isn't there, so it stops at the launch) packs the test copy into
 *  build/test/ with the recorder in its script, and the release output not at all; the project's files, a pack and a
 *  release carry no `w3ps_rec_`. (b) A made-up recording in the recorder's format, under the map key and run the test
 *  copy's recorder names, in a folder standing in for CustomMapData (beside an older run and a chunk left from an
 *  earlier game, both passed over): the paths, a death's cross and the legend's sentence; the scrubber moved as a
 *  person does shows less. No game is started. */
async function testRecorder(page, found) {
  const fail = (what) => found.push(`test recorder: ${what}`);
  const k = await heightKit(page, "TestRecorder");
  const gamePath = await page.evaluate(`w3.settings.inspect("game.path").user ?? null`);
  try {
    const state = async () => (await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state() ?? null)()`));
    const legend = () => page.evaluate(`(() => { const l = document.querySelector(".replay-legend"); return l && !l.hidden ? { text: l.textContent, rows: [...l.querySelectorAll(".replay-recorded")].map((r) => r.textContent), time: l.querySelector(".replay-time span")?.textContent, heat: !l.querySelector(".replay-heat").hidden } : null; })()`);
    await until("the terrain view", async () => (await state()) !== null, 20000);
    if ((await state()).gameView) await k.run("w3.terrain.toggleGameView");
    const output = resolve(k.root, await page.evaluate(`w3.workspace.project().default_output`));
    const testCopy = join(k.root, "build", "test", output.split(/[\\/]/).pop());
    rmSync(output, { force: true });
    rmSync(join(k.root, "build", "test"), { recursive: true, force: true });
    const scriptOf = (map) => {
      for (const name of ["war3map.j", "war3map.lua"]) {
        const r = spawnSync(cli, ["cat", map, name], { maxBuffer: 1 << 28 });
        if (r.status === 0) return { name, text: r.stdout.toString("latin1") };
      }
      return null;
    };

    // (a) The command palette's toggle turns the setting on; Test Map stops at the launch (no game there).
    await page.evaluate(`w3.settings.set("game.path", ${lit(join(work, "no-game", "test-recorder", "Warcraft III.exe"))})`);
    const on = await page.evaluate(`w3.commands.execute("w3.project.toggleRecordUnits")`);
    if (on !== true || (await page.evaluate(`w3.settings.get("testMap.recordUnits")`)) !== true) fail(`Record Unit Paths (On/Off) answered ${lit(on)}, the setting is ${lit(await page.evaluate(`w3.settings.get("testMap.recordUnits")`))}`);
    const launched = await k.run("w3.project.testMap");
    if (!/not found/.test(launched ?? "")) fail(`Test Map without a game answered ${lit(launched)}, not that the game isn't found`);
    await settled(page);
    const test = existsSync(testCopy) ? scriptOf(testCopy) : null;
    if (!test) return fail(`no test copy with a script at ${testCopy}`);
    const head = /Preload\("w3ps 2 (\w+) (\w+) "/.exec(test.text);
    if (!test.text.includes(test.name === "war3map.j" ? "call w3ps_rec_Init()" : "w3ps_rec_init()") || !head) return fail(`the test copy's ${test.name} has no recorder: ${lit(test.text.slice(-400))}`);
    if (existsSync(output)) fail("Test Map with the recorder packed the release output too");
    const inProject = walk(k.root).filter((p) => !p.startsWith(join(k.root, "build", "test")) && readDiskFile(p).includes("w3ps_rec_"));
    if (inProject.length) fail(`the project's files hold the recorder: ${lit(inProject.map((p) => relative(k.root, p)))}`);
    // A normal pack and a release, the setting still on: no recorder.
    await page.evaluate(`void w3.commands.execute("w3.project.pack")`);
    await until("the pack", () => existsSync(output), 30000).catch(() => fail("Pack wrote no release output"));
    await settled(page);
    const packed = existsSync(output) ? scriptOf(output) : null;
    if (!packed || packed.text.includes("w3ps_rec_")) fail(`the pack's script: ${packed ? "holds the recorder" : "missing"}`);
    rmSync(output, { force: true });
    const released = JSON.parse(await page.evaluate(`w3.commands.execute("w3.project.release").then((r) => JSON.stringify(r), (e) => JSON.stringify({ threw: String(e) }))`));
    await settled(page);
    if (released.refused || released.threw || !released.output) fail(`Release: ${lit(released)}`);
    else {
      const rel = scriptOf(released.output);
      if (!rel || rel.text.includes("w3ps_rec_")) fail(`the release's script: ${rel ? "holds the recorder" : "missing"}`);
    }

    // (b) A recording under the test copy's key and run, in a stand-in for CustomMapData\w3proj-studio.
    const [, key, run] = head;
    const folder = join(k.root, "build", "fake-CustomMapData", "w3proj-studio");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    const chunk = (n, at, records) => ["function PreloadFiles takes nothing returns nothing", "", "\tcall PreloadStart()",
      ...[`w3ps 1 ${key} ${run} ${n} 2000 ${at}`, "c 0 1", ...records].map((r) => `\tcall Preload( "${r}" )`), "\tcall PreloadEnd( 0.0 )", "", "endfunction", ""].join("\r\n");
    const hfoo = 1751543663, now = Date.now() / 1000;
    const put = (name, text, ageS) => { const p = join(folder, name); writeFileSync(p, text); utimesSync(p, now - ageS, now - ageS); };
    put(`${key}-${run}-0.txt`, chunk(0, 0, [`p 2000 1048577 0 ${hfoo} -1024 -1024`, `p 4000 1048577 0 ${hfoo} -512 -1024`, `p 2000 1048578 1 ${hfoo} 512 512`, `d 5000 1048578 1 ${hfoo} 1048577 512 512`, `p 6000 1048577 0 ${hfoo} 0 -1024`]), 60);
    put(`${key}-${run}-1.txt`, chunk(1, 10000, [`p 12000 1048577 0 ${hfoo} 512 -1024`]), 50);
    // Left from an earlier, longer game of the same test copy (older than chunk 0), and an older run: both passed over.
    put(`${key}-${run}-2.txt`, chunk(2, 20000, [`p 22000 1048599 0 ${hfoo} 0 0`]), 3600);
    put(`${key}-0old-0.txt`, chunk(0, 0, [`p 2000 1048600 0 ${hfoo} 0 0`]).replaceAll(` ${run} `, " 0old "), 7200);
    const shown = await page.evaluate(`w3.commands.execute("w3.terrain.replayOpenRecorded", ${lit(folder)}).then((v) => v, (e) => "error: " + String(e))`);
    if (shown !== true) return fail(`Replay: Open Recorded Test… answered ${lit(shown)}`);
    let s;
    await until("the recording drawn", async () => (s = await state()).replayOrders && s.replay.recorded?.drawn.segments > 0 && (await legend()) !== null, 20000)
      .catch(async () => fail(`after opening: ${lit(s?.replay)}, legend ${lit(await legend())}`));
    const rec = s?.replay.recorded;
    if (!rec || rec.tracks !== 2 || rec.deaths !== 1 || rec.chunks !== 2 || rec.endMs !== 12000) fail(`the recording read: ${lit(rec)} (2 tracks, 1 death, 2 chunks, to 0:12)`);
    if (lit(rec?.drawn) !== lit({ units: { 0: 1, 1: 1 }, deaths: { 1: 1 }, segments: 4 })) fail(`drawn at the end: ${lit(rec?.drawn)} (unit 1's three steps and unit 2's last point to its death; a cross)`);
    let lg = await legend();
    if (!lg?.text.includes("Recorded unit positions (every 2 s) and deaths.")) fail(`the legend's sentence: ${lit(lg?.text)}`);
    if (lit(lg?.rows) !== lit(["Player 11 unit, 0 deaths", "Player 21 unit, 1 death"])) fail(`the legend's rows: ${lit(lg?.rows)}`);
    if (lg?.time !== "0:12" || lg?.heat) fail(`the legend at the end: time ${lit(lg?.time)}, heat map box shown ${lg?.heat} (no replay: no heat map)`);
    if (!(s.replay.painted > 0)) fail("nothing painted");
    // The scrubber to 0:04, as a person drags it: one step of unit 1, no death yet.
    await page.evaluate(`(() => { const r = document.querySelector(".replay-legend input[type=range]"); r.value = "4000"; r.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await until("the scrubber's effect", async () => lit((s = await state()).replay.recorded?.drawn) === lit({ units: { 0: 1, 1: 1 }, deaths: {}, segments: 1 }), 10000)
      .catch(() => fail(`at 0:04 drawn ${lit(s?.replay.recorded?.drawn)}, not one segment and no death`));
    lg = await legend();
    if (lg?.time !== "0:04" || lit(lg?.rows) !== lit(["Player 11 unit, 0 deaths", "Player 21 unit, 0 deaths"])) fail(`at 0:04 the legend: ${lit(lg)}`);
    // A folder without a recording of this map: said, nothing shown.
    const empty = join(k.root, "build", "fake-empty");
    mkdirSync(empty, { recursive: true });
    const none = await page.evaluate(`w3.commands.execute("w3.terrain.replayOpenRecorded", ${lit(empty)}).then((v) => v, (e) => "error: " + String(e))`);
    if (none !== false) fail(`an empty folder answered ${lit(none)}`);
  } finally {
    await page.evaluate(`w3.settings.set("testMap.recordUnits", undefined, "user")`).catch(() => {});
    await page.evaluate(`w3.settings.set("game.path", ${gamePath === null ? "undefined" : lit(gamePath)}, "user")`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Test Map: Trace Triggers. A test copy packed with the trace (alone, then with Record Unit Paths): the trigger calls of its
 *  script go through the trace's helpers, the project's own files and a pack and release don't change or hold them; a
 *  recording written here (version 2, with folded g records) is listed on a timeline under the Replay legend, the scrubber
 *  marks the entries fired up to its time, and a click on an entry opens that trigger in the trigger editor. */
async function testTrace(page, found) {
  const fail = (what) => found.push(`test trace: ${what}`);
  const k = await heightKit(page, "TestTrace");
  const gamePath = await page.evaluate(`w3.settings.inspect("game.path").user ?? null`);
  try {
    const state = async () => (await page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state() ?? null)()`));
    const entries = () => page.evaluate(`[...document.querySelectorAll(".replay-legend .replay-trace-entry")].map((e) => ({ name: e.dataset.trigger, text: e.textContent, fired: e.classList.contains("fired"), later: e.classList.contains("later") }))`);
    await until("the terrain view", async () => (await state()) !== null, 20000);
    if ((await state()).gameView) await k.run("w3.terrain.toggleGameView");
    const output = resolve(k.root, await page.evaluate(`w3.workspace.project().default_output`));
    const testCopy = join(k.root, "build", "test", output.split(/[\\/]/).pop());
    rmSync(output, { force: true });
    rmSync(join(k.root, "build", "test"), { recursive: true, force: true });
    const scriptOf = (map) => {
      for (const name of ["war3map.j", "war3map.lua"]) {
        const r = spawnSync(cli, ["cat", map, name], { maxBuffer: 1 << 28 });
        if (r.status === 0) return { name, text: r.stdout.toString("latin1") };
      }
      return null;
    };
    const projectFiles = () => walk(k.root).filter((p) => !p.startsWith(join(k.root, "build"))).sort().map((p) => `${relative(k.root, p)} ${createHash("sha256").update(readFileSync(p)).digest("hex")}`);
    const before = projectFiles();
    await page.evaluate(`w3.settings.set("game.path", ${lit(join(work, "no-game", "test-trace", "Warcraft III.exe"))})`);

    // (a) The trace alone: the toggle command, then Test Map (it stops at the launch: no game there).
    const on = await page.evaluate(`w3.commands.execute("w3.project.toggleTraceTriggers")`);
    if (on !== true || (await page.evaluate(`w3.settings.get("testMap.traceTriggers")`)) !== true) fail(`Trace Triggers (On/Off) answered ${lit(on)}`);
    const launched = await k.run("w3.project.testMap");
    if (!/not found/.test(launched ?? "")) fail(`Test Map without a game answered ${lit(launched)}, not that the game isn't found`);
    await settled(page);
    const test = existsSync(testCopy) ? scriptOf(testCopy) : null;
    if (!test) return fail(`no test copy with a script at ${testCopy}`);
    const jass = test.name === "war3map.j";
    const head = /Preload\("w3ps 2 (\w+) (\w+) "/.exec(test.text);
    if (!head) return fail(`the test copy's ${test.name} has no recorder header: ${lit(test.text.slice(-300))}`);
    const routed = jass ? /call w3ps_trc_(?:Action|Cond)\("\w+", /.test(test.text) : /\bw3ps_trc_(?:Action|Cond)\("\w+", /.test(test.text);
    if (!routed || !test.text.includes(jass ? "function w3ps_trc_Flush" : "function w3ps_trc_Action")) fail(`the test copy's trigger calls don't go through the trace: ${lit(test.text.slice(0, 300))}`);
    if (/call TriggerAdd(?:Action|Condition)\(gg_trg_/.test(test.text)) fail("the test copy still has a direct TriggerAdd… call on a GUI trigger");
    if (/w3ps_rec_Batch|w3ps_rec_Death|GroupEnumUnitsOfPlayer\(w3ps/.test(test.text)) fail("the trace alone has the unit recorder in it");
    // (b) With Record Unit Paths too: both in one script.
    await page.evaluate(`w3.settings.set("testMap.recordUnits", true, "user")`);
    await k.run("w3.project.testMap");
    await settled(page);
    const both = existsSync(testCopy) ? scriptOf(testCopy) : null;
    if (!both || !both.text.includes("w3ps_trc_Action") || !both.text.includes(jass ? "w3ps_rec_Batch" : "EVENT_PLAYER_UNIT_DEATH")) fail("with both on, the test copy doesn't hold the trace and the unit recorder");
    if (existsSync(output)) fail("Test Map with the trace packed the release output too");
    // The project's own files, a normal pack and a release: unchanged, without any of it.
    const after = projectFiles();
    if (lit(after) !== lit(before)) fail(`the project's files changed: ${lit(after.filter((f) => !before.includes(f)))}`);
    if (walk(k.root).filter((p) => !p.startsWith(join(k.root, "build", "test")) && /w3ps_(?:rec|trc)_/.test(readDiskFile(p).toString("latin1"))).length) fail("the project's files hold the trace");
    await page.evaluate(`void w3.commands.execute("w3.project.pack")`);
    await until("the pack", () => existsSync(output), 30000).catch(() => fail("Pack wrote no release output"));
    await settled(page);
    const packed = existsSync(output) ? scriptOf(output) : null;
    if (!packed || /w3ps_(?:rec|trc)_/.test(packed.text)) fail(`the pack's script: ${packed ? "holds the trace" : "missing"}`);
    if (packed && test.text.replace(/w3ps_trc_(?:Action|Cond)\("\w+", /g, "").length < packed.text.length) fail("the test copy's script is shorter than the map's own");

    // (c) A recording with trace records, as the game would write it: Melee Initialization once, a 0.01 s trigger folded to
    // 200 firings in each of two ticks, and a trigger the map's script makes itself.
    const [, key, run] = head;
    const folder = join(k.root, "build", "fake-CustomMapData", "w3proj-studio");
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    const records = ["w3ps 2 " + key + " " + run + " 0 2000 0", "c 0 1", "p 2000 1048577 0 1751543663 -1024 -1024", "p 8000 1048577 0 1751543663 512 -1024",
      "g 1000 Melee_Initialization 1 1", "g 2010 Periodic_Thing 200 200", "g 4010 Periodic_Thing 200 150", "g 6000 Made_In_Script 1 0"];
    writeFileSync(join(folder, `${key}-${run}-0.txt`), ["function PreloadFiles takes nothing returns nothing", "", "\tcall PreloadStart()", ...records.map((r) => `\tcall Preload( "${r}" )`), "\tcall PreloadEnd( 0.0 )", "", "endfunction", ""].join("\r\n"));
    const shown = await page.evaluate(`w3.commands.execute("w3.terrain.replayOpenRecorded", ${lit(folder)}).then((v) => v, (e) => "error: " + String(e))`);
    if (shown !== true) return fail(`Replay: Open Recorded Test… answered ${lit(shown)}`);
    let s;
    await until("the timeline", async () => (s = await state()).replay.trace?.entries === 4 && (await entries()).length === 4, 20000)
      .catch(async () => fail(`after opening: ${lit(s?.replay)}, entries ${lit(await entries())}`));
    const tr = s?.replay.trace;
    if (!tr || tr.entries !== 4 || tr.listed !== 4 || tr.fired !== 4 || tr.folded !== 2) fail(`the trace: ${lit(tr)} (4 entries, all fired at the end, 2 folded)`);
    if (!tr?.note.includes("folded") || !tr.note.includes("(×n)")) fail(`the note says nothing of folded repeats: ${lit(tr?.note)}`);
    const list = await entries();
    if (lit(list.map((e) => e.name)) !== lit(["Melee_Initialization", "Periodic_Thing", "Periodic_Thing", "Made_In_Script"])) fail(`the timeline: ${lit(list)}`);
    if (!list[1]?.text.includes("×200") || !list[2]?.text.includes("×200 150 passed") || !list[1].text.includes("0:02")) fail(`an entry's text: ${lit(list[1])}, ${lit(list[2])}`);
    if (list.some((e) => !e.fired || e.later)) fail("at the end of the recording not every entry is marked fired");
    // The scrubber to 0:03: the first two entries are marked, the others dimmed.
    await page.evaluate(`(() => { const r = document.querySelector(".replay-legend input[type=range]"); r.value = "3000"; r.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await until("the scrubber's marks", async () => lit((await entries()).map((e) => e.fired)) === lit([true, true, false, false]), 10000)
      .catch(async () => fail(`at 0:03 the marks: ${lit(await entries())}`));
    if ((await state()).replay.trace?.fired !== 2) fail(`at 0:03 the state says ${lit((await state()).replay.trace)}, not 2 fired`);
    // A trigger the editor doesn't have by that script name: said, nothing opened.
    const none = await page.evaluate(`w3.commands.execute("w3.triggers.revealScriptName", "Made_In_Script").then((v) => v, (e) => "error: " + String(e))`);
    if (none !== false) fail(`a script name without a trigger answered ${lit(none)}`);
    // A click on the first entry opens that trigger in the trigger editor.
    await page.evaluate(`document.querySelector('.replay-legend .replay-trace-entry[data-trigger="Melee_Initialization"]').click()`);
    await until("the trigger editor on the trigger", () => page.evaluate(`document.querySelector("input.trig-name")?.value === "Melee Initialization"`), 20000)
      .catch(async () => fail(`the click didn't open Melee Initialization: the active editor is ${lit(await page.evaluate(`w3.editors.activePath()`))}`));
  } finally {
    await page.evaluate(`w3.settings.set("testMap.traceTriggers", undefined, "user")`).catch(() => {});
    await page.evaluate(`w3.settings.set("testMap.recordUnits", undefined, "user")`).catch(() => {});
    await page.evaluate(`w3.settings.set("game.path", ${gamePath === null ? "undefined" : lit(gamePath)}, "user")`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Cinematic: Show Timeline (cinematiclayer.ts, lib/triggers/cinematic.ts): a GUI trigger of two camera objects (apply the
 *  first, wait 2 s, apply the second over 3 s, a transmission of 2.5 s that waits, a fade out) laid out in the terrain
 *  view's strip: its entries and total length; the scrubber inside the second move puts the view's camera between the two
 *  cameras and shows the subtitle, further on the fade; Stop gives the camera back; Play flies to the end and stops
 *  there; a click on an entry selects that action in the Trigger Editor; an edit of the wait there lays the timeline out
 *  again without reopening. A custom script trigger, and one without a cinematic action, are answered plainly. */
async function cinematicTimeline(page, found) {
  const fail = (what) => found.push(`cinematic timeline: ${what}`);
  const k = await heightKit(page, "CinematicTimeline");
  try {
    const cin = async () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get("map/war3map.w3e.txt")?.viewCommands?.state()?.cinematic ?? null)()`);
    const view = async () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get("map/war3map.w3e.txt")?.viewCommands?.state()?.camera ?? null)()`);
    const near = (a, b, tol) => Math.abs(a - b) <= tol;
    const call = (name, params = []) => ({ type: 2, value: name, call: { kind: 3, name, hasParams: true, params, trailer: 0 } });
    const val = (value) => ({ type: 3, value }), pre = (value) => ({ type: 0, value }), variable = (value) => ({ type: 1, value });
    const action = (name, params) => ({ kind: 2, name, enabled: true, params, children: [] });
    const apply = (camera, seconds) => action("CameraSetupApplyForPlayer", [pre("CameraApply"), variable(`gg_cam_${camera}`), pre("Player00"), val(seconds)]);
    const infos = () => page.evaluate(`window.__cinInfos`);
    await page.evaluate(`(() => { window.__cinInfos = []; w3.window.showInfo = async (m) => { window.__cinInfos.push(String(m)); }; })()`);
    // Two camera objects far apart, and the triggers.
    await k.tool("set_camera", { name: "Cin One", target: [-1000, -800], distance: 1500 });
    await k.tool("set_camera", { name: "Cin Two", target: [800, 600], distance: 2500 });
    const gui = (name, ecas) => ({ name, ecas });
    const triggers = [
      gui("Intro Cinematic", [apply("Cin_One", "0.00"), action("TriggerSleepAction", [val("2.00")]), apply("Cin_Two", "3.00"),
        action("TransmissionFromUnitWithNameBJ", [call("GetPlayersAll"), call("GetLastCreatedUnit"), val("Arthas"), pre("SoundNull"), val("Hello there"), pre("AddSetToSet"), val("2.50"), pre("WaitDontWait")]),
        action("CinematicFadeBJ", [pre("FadeTypeOptionFadeOut"), val("1.00"), pre("CineFilterTextureBlack"), val("0.00"), val("0.00"), val("0.00"), val("0.00")])]),
      gui("Only Waiting", [action("TriggerSleepAction", [val("1.00")])]),
    ];
    for (const t of triggers) await k.tool("create_script_trigger", { name: t.name, script: "" });
    await k.tool("create_script_trigger", { name: "Plain Script", script: "// nothing cinematic\n" });
    await editTriggerTreeOf(page, triggers);
    await page.evaluate(`w3.workspace.refresh()`);
    // The trigger selected in the Trigger Editor (its category opened), as a click on its row.
    const select = async (name) => {
      await page.evaluate(`w3.commands.execute("w3.triggers.reveal", ${lit(name)})`);
      await until("the trigger", () => page.evaluate(`w3.editors.activePath() === "map/triggers" && document.querySelector("input.trig-name")?.value === ${lit(name)}`), 20000);
    };
    // A custom script trigger and one with nothing to show: said plainly, no strip.
    for (const [name, want] of [["Plain Script", /custom script/], ["Only Waiting", /no cinematic action/]]) {
      await select(name);
      await page.evaluate(`window.__cinInfos.length = 0`);
      const answered = await page.evaluate(`w3.commands.execute("w3.triggers.cinematicTimeline").then((v) => v, (e) => "error: " + String(e))`);
      if (typeof answered !== "string" || !want.test(answered) || !want.test((await infos()).join(" | "))) fail(`${name}: answered ${lit(answered)}, said ${lit(await infos())}`);
      if ((await cin())?.open) fail(`${name} opened a timeline`);
    }

    // The timeline of the intro, from the palette command on the selected trigger.
    await select("Intro Cinematic");
    const before = await view();
    const shown = await page.evaluate(`w3.commands.execute("w3.triggers.cinematicTimeline").then((v) => v, (e) => "error: " + String(e))`);
    if (shown !== null) return fail(`Cinematic: Show Timeline answered ${lit(shown)}`);
    let s;
    await until("the timeline", async () => (s = await cin())?.open && s.entries === 5, 20000).catch(async () => fail(`after the command: ${lit(await cin())}`));
    if (s?.trigger !== "Intro Cinematic" || !near(s.total, 5.5, 1e-6) || s.end !== null) fail(`the timeline: ${lit(s)} (5 entries, 5.5 s, no end marker)`);
    const entries = () => page.evaluate(`[...document.querySelectorAll(".cinematic-strip .cinematic-entry")].map((e) => ({ kind: e.dataset.kind, action: e.dataset.action, text: e.textContent }))`);
    const list = await entries();
    if (lit(list.map((e) => e.kind)) !== lit(["camera", "wait", "camera", "transmission", "fade"])) fail(`the entries: ${lit(list)}`);
    if (!list[3]?.text.includes("Arthas") || !list[3].text.includes("2.50 s") || !list[2]?.text.includes("0:02.0") || !list[2].text.includes("3.00 s")) fail(`an entry's text: ${lit(list)}`);

    // Scrubbed to 3.5 s: half way through the second move (from 2 s over 3 s), the transmission running.
    const scrub = (t) => page.evaluate(`(() => { const r = document.querySelector(".cinematic-strip input[type=range]"); r.value = ${lit(String(t))}; r.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await scrub(3.5);
    let cam;
    await until("the camera in the second move", async () => { cam = await view(); return near(cam.distance, 2000, 3); }, 20000)
      .catch(() => fail(`at 3.5 s the camera is ${lit(cam)}: distance 2000 expected`));
    if (!cam || !near(cam.target[0], -100, 3) || !near(cam.target[1], -100, 3) || cam.target[0] <= -1000 || cam.target[0] >= 800) fail(`at 3.5 s the camera target ${lit(cam?.target)} isn't half way between the cameras (-100, -100)`);
    const subtitle = () => page.evaluate(`(() => { const e = document.querySelector(".cinematic-subtitle"); return e && !e.hidden ? e.textContent : null; })()`);
    if (!/Arthas: Hello there/.test((await subtitle()) ?? "")) fail(`the subtitle at 3.5 s is ${lit(await subtitle())}`);
    if (!near((await cin()).time, 3.5, 0.01) || !(await cin()).camera) fail(`the state at 3.5 s: ${lit(await cin())}`);
    // 5 s: the fade out (from 4.5 s over 1 s) is half dark, the transmission is over.
    await scrub(5);
    await until("the fade", async () => near((await cin()).fade, 0.5, 0.02), 10000).catch(async () => fail(`at 5 s the fade is ${lit((await cin()).fade)}`));
    if ((await subtitle()) !== null) fail("the subtitle is still there at 5 s");
    // Stop: the camera as the view had it, the overlay gone.
    await page.evaluate(`document.querySelector(".cinematic-stop").click()`);
    await until("the camera back", async () => { cam = await view(); return near(cam.distance, before.distance, 1e-3); }, 10000).catch(() => fail(`after Stop the camera is ${lit(cam)}, it was ${lit(before)}`));
    if (cam && (!before.target.every((v, i) => near(cam.target[i], v, 1e-3)) || !near(cam.yaw, before.yaw, 1e-6) || !near(cam.pitch, before.pitch, 1e-6) || !near(cam.fov, before.fov, 1e-6))) fail(`after Stop the camera is ${lit(cam)}, it was ${lit(before)}`);
    if ((await cin()).fade !== 0 || (await cin()).time !== 0 || (await cin()).camera !== null) fail(`after Stop: ${lit(await cin())}`);

    // Play: flies on its own to the end and stops there with the second camera.
    await page.evaluate(`document.querySelector(".cinematic-play").click()`);
    await until("playing", async () => (await cin()).playing && (await cin()).time > 0, 20000).catch(async () => fail(`Play: ${lit(await cin())}`));
    await until("the end of the cinematic", async () => !(await cin()).playing, 60000).catch(async () => fail(`Play never ended: ${lit(await cin())}`));
    s = await cin();
    cam = await view();
    if (!near(s.time, s.total, 1e-6) || !near(cam.distance, 2500, 2) || !near(cam.target[0], 800, 2) || !near(cam.target[1], 600, 2)) fail(`at the end: ${lit(s)}, camera ${lit(cam)}`);
    await page.evaluate(`document.querySelector(".cinematic-stop").click()`);
    await until("the camera back again", async () => near((cam = await view()).distance, before.distance, 1e-3), 10000).catch(() => fail(`after Play and Stop the camera is ${lit(cam)}`));

    // A click on the wait's entry selects that action in the Trigger Editor.
    await page.evaluate(`document.querySelector('.cinematic-entry[data-action="TriggerSleepAction"]').click()`);
    await until("the wait selected in the Trigger Editor", () => page.evaluate(`w3.editors.activePath() === "map/triggers" && document.querySelector("input.trig-name")?.value === "Intro Cinematic" && /Wait/.test(document.querySelector(".trig-eca.active")?.textContent ?? "")`), 20000)
      .catch(async () => fail(`the click left ${lit(await page.evaluate(`({ tab: w3.editors.activePath(), active: document.querySelector(".trig-eca.active")?.textContent ?? null })`))}`));
    // The wait changed to 4 s in the Trigger Editor (unsaved): the timeline is laid out again, without reopening.
    await page.evaluate(`document.querySelector(".trig-eca.active .trig-param").click()`);
    await until("the value dialog", () => page.evaluate(`!!document.querySelector(".trig-dialog-body input.picker-search")`), 20000);
    await page.evaluate(`(() => { const e = document.querySelector(".trig-dialog-body input.picker-search"); e.value = "4"; e.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector(".trig-dialog-body .primary").click(); })()`);
    await until("the timeline of the longer wait", async () => near((await cin()).total, 7.5, 1e-6), 20000).catch(async () => fail(`after the wait became 4 s: ${lit(await cin())} (7.5 s expected)`));
    const again = await entries();
    if (!again[1]?.text.includes("4 s") || again.length !== 5) fail(`the wait's entry after the edit: ${lit(again)}`);
    if (!(await page.evaluate(`w3.editors.isDirty("map/triggers")`))) fail("the edit of the wait isn't unsaved in the Trigger Editor (control)");
  } catch (e) { fail(e.message); } finally {
    await k.save().catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Gives the triggers of `list` ({ name, ecas }), made as script triggers first, GUI actions and an event each. */
async function editTriggerTreeOf(page, list) {
  const events = [{ kind: 0, name: "MapInitializationEvent", enabled: true, params: [], children: [] }];
  await editTriggerTree(page, `for (const g of ${lit(list)}) { const t = file.items.find((i) => i.name === g.name); t.isCustom = false; t.ecas = [...${lit(events)}, ...g.ecas]; }`);
}

/** The Fairness Report per Start command (fairnesstab.ts): two start locations, a mine at each and a camp of two creeps
 *  against one of three: the tab has a column per start and a row per measure, marks what differs beyond the tolerance
 *  (15 %, stated in the view, and the setting changes it), and a click on a cell moves the terrain camera to its spot.
 *  The MCP tool gives the same numbers; with no start location both answer plainly. */
async function fairnessReport(page, found) {
  const fail = (what) => found.push(`fairness report: ${what}`);
  const k = await heightKit(page, "FairnessReport");
  try {
    const json = (r) => (typeof r === "string" ? JSON.parse(r) : r);
    const start = k.units().find((u) => u.id === "sloc");
    if (!start) return fail("the new map has no start location");
    const [sx, sy] = start.position;
    await k.tool("place_objects", { objects: [
      { id: "sloc", x: sx + 2000, y: sy, player: 1 },
      { id: "ngol", x: sx + 500, y: sy, player: 28 }, { id: "ngol", x: sx + 1500, y: sy, player: 28 },
      { id: "hfoo", x: sx + 300, y: sy + 900, player: 25 }, { id: "hfoo", x: sx + 364, y: sy + 900, player: 25 },
      { id: "hfoo", x: sx + 1700, y: sy + 900, player: 25 }, { id: "hfoo", x: sx + 1764, y: sy + 900, player: 25 }, { id: "hfoo", x: sx + 1828, y: sy + 900, player: 25 },
    ], ignoreRoom: true });
    const tool = json(await k.tool("fairness_report", {}));
    if (tool.starts?.length !== 2 || tool.tolerance !== 15 || !(tool.differing >= 1)) return fail(`the MCP tool: ${lit({ starts: tool.starts, tolerance: tool.tolerance, differing: tool.differing, notes: tool.notes })}`);
    const level = tool.rows.find((r) => r.id === "camp.1.level");
    if (!level?.differs || !level.cells.every((c) => c.marked)) fail(`the camp levels aren't marked in the tool's answer: ${lit(level)}`);

    const err = await k.run("w3.terrain.fairness");
    if (err) return fail(`the command: ${err}`);
    await until("the report's rows", () => page.evaluate(`document.querySelectorAll(".fair-row").length > 3`), 60000);
    const table = () => page.evaluate(`({ starts: document.querySelectorAll(".fair-head .fair-start").length, rows: [...document.querySelectorAll(".fair-row:not(.fair-head)")].map((r) => ({ label: r.querySelector(".fair-label").textContent, differs: r.classList.contains("fair-differs"), cells: [...r.querySelectorAll(".fair-cell:not(.fair-label)")].map((c) => ({ text: c.textContent, marked: c.classList.contains("fair-marked") })) })), note: document.querySelector(".fair-tolerance")?.textContent ?? "", status: document.querySelector(".fair-status")?.textContent ?? "" })`);
    let t = await table();
    if (t.starts !== 2) fail(`columns: ${t.starts} start headers`);
    const camp = t.rows.find((r) => /^Camp 1: total creep level/.test(r.label));
    if (!camp?.differs || camp.cells.length !== 2 || !camp.cells.every((c) => c.marked)) fail(`the camp level row: ${lit(camp)}`);
    if (!/more than 15 %/.test(t.note) || !/terrain\.fairness\.tolerance/.test(t.note)) fail(`the tolerance isn't stated: ${t.note}`);
    if (JSON.stringify(t.rows.map((r) => r.label)) !== JSON.stringify(tool.rows.map((r) => r.differs ? `${r.label} (differs)` : r.label))) fail(`the view's rows aren't the tool's: ${lit(t.rows.map((r) => r.label))}`);
    // The setting is the tolerance: at 80 % the 3 against 2 creeps no longer differ, and the view says 80.
    await page.evaluate(`w3.settings.set("terrain.fairness.tolerance", 80)`);
    await page.evaluate(`[...document.querySelectorAll(".fair-report button")].find((b) => b.textContent === "Refresh").click()`);
    await until("the report at 80 %", async () => /more than 80 %/.test((await table()).note), 60000);
    t = await table();
    if (t.rows.find((r) => /^Camp 1: total creep level/.test(r.label))?.differs) fail("the camp level still differs at a tolerance of 80 %");
    await page.evaluate(`w3.settings.set("terrain.fairness.tolerance", 15)`);
    await page.evaluate(`[...document.querySelectorAll(".fair-report button")].find((b) => b.textContent === "Refresh").click()`);
    await until("the report at 15 % again", async () => /more than 15 %/.test((await table()).note), 60000);

    // A click on the second start's camp cell shows the camp on the terrain: the camera target goes there.
    const at = level.cells[1].at;
    const target = () => page.evaluate(`(async () => (await w3.services.get("w3.terrain")).editors.get(w3.editors.activePath())?.viewCommands?.state()?.camera?.target ?? null)()`);
    const before = await target();
    const row = await page.evaluate(`(() => { const r = [...document.querySelectorAll(".fair-row:not(.fair-head)")].find((r) => /^Camp 1: total creep level/.test(r.querySelector(".fair-label").textContent)); r.querySelectorAll("button.fair-cell")[1].click(); return true; })()`);
    if (!row) return fail("no cell to click");
    let now;
    await until("the camera at the camp", async () => (now = await target()) !== null && Math.hypot(now[0] - at[0], now[1] - at[1]) < 2, 20000)
      .catch(() => fail(`a click on the camp cell left the camera at ${lit(now)} (it was ${lit(before)}), the camp is at ${lit(at)}`));

    // No start location: the tool answers plainly (the view says the same in its status line).
    await k.tool("remove_objects", { ids: ["sloc"] });
    const none = json(await k.tool("fairness_report", {}));
    if (none.rows?.length !== 0 || !/no start locations/.test(none.notes?.[0] ?? "")) fail(`without start locations: ${lit(none)}`);
  } catch (e) { fail(e.message); } finally {
    await page.evaluate(`w3.settings.set("terrain.fairness.tolerance", 15)`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

export { analysisLayers, cinematicTimeline, fairnessReport, replayFolder, mapDiff, atmosphereTools, byHand, cameraEditing, cameraMouseDrags, fogOverSkyAndParticles, fpsOverlay, gridDefault, groundLights, hdWeather, heightsLimits,
  replayLayer, terrainSelectCameras, terrainTabKeys, testRecorder, testTrace, toggleGroups, toolbarNarrow, viewCommands, viewModes };
