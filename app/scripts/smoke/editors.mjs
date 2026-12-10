// The app smoke test's checks of the sound, AI and lighting editors.
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { cli, cpSync, existsSync, FIXTURE, game, heightKit, join, lit, mcpTool, mkdirSync, readFileSync,
  restoreWindow, rmSync, settled, spawnSync, typeInto, until, work, writeFileSync } from "../app-smoke.mjs";

/** The Sound Editor's own keys with real key presses: Ctrl+Up/Down (Move Sound Variable), Ctrl+R (Sort), Ctrl+PageUp/Down
 *  (sound volume), Ctrl+Shift+PageUp/Down (music volume). The workbench leaves keys bound under the element's context to it. */
async function soundEditorKeys(page, found) {
  try {
  const fail = (what) => found.push(`sound editor keys: ${what}`);
  const k = await heightKit(page, "SoundKeys");
  try {
  const { hands } = k;
  const sound = (name) => ({
    name, file: "Sound\\Interface\\GoodJob.wav", eaxEffect: "DefaultEAXON", flags: 0, fadeInRate: 10, fadeOutRate: 10, volume: 127, pitch: 1, pitchVariance: 0, priority: 8,
    channel: 0, minDistance: 0, maxDistance: 10000, distanceCutoff: 3000, coneInside: 0, coneOutside: 0, coneOutsideVolume: 0, coneOrientation: [0, 0, 0],
    variableName: name, assetLabel: "", assetFile: "", dialogueTextKey: -1, dialogueText: "", speakerNameKey: -1, speakerName: "", unknown1: 0,
    speakerUnitType: "", facialAnimationLabel: "", facialAnimationGroupLabel: "", facialAnimationSetFile: "", unknown2: 1,
  });
  const w3s = "map/war3map.w3s.json";
  await page.evaluate(`w3.editors.closeAll()`);
  const body = { format: "w3proj.sounds/1", version: 3, sounds: ["gg_snd_Delta", "gg_snd_alpha", "gg_snd_Charlie"].map(sound) };
  await page.evaluate(`(async () => { await w3.workspace.writeText(${lit(w3s)}, ${lit(JSON.stringify(body))}); await w3.workspace.refresh(); })()`);
  await page.evaluate(`w3.editors.open(${lit(w3s)})`);
  await until("the sound list", () => page.evaluate(`document.querySelectorAll("tr.snd-row").length === 3`), 20000);
  const shown = () => page.evaluate(`[...document.querySelectorAll("tr.snd-row")].map((r) => r.firstChild.textContent).join()`);
  const toasts = () => page.evaluate(`document.body.innerText`);
  const press = async (spec) => { await hands.chord(spec); await settled(page); };
  const expectShown = async (what, want) => { const got = await shown(); if (got !== want) fail(`${what}: the list shows ${got}, not ${want}`); };
  await hands.click("tr.snd-row:nth-child(2)");
  await press("Ctrl+ArrowUp");
  await expectShown("Ctrl+Up", "alpha,Delta,Charlie");
  await press("Ctrl+ArrowDown");
  await expectShown("Ctrl+Down", "Delta,alpha,Charlie");
  await press("Ctrl+R");
  await expectShown("Ctrl+R", "alpha,Charlie,Delta");
  await k.clearToasts();
  await press("Ctrl+PageUp");
  if (!/Sound volume \d+%/.test(await toasts())) fail("Ctrl+PageUp gave no sound volume message");
  await k.clearToasts();
  await press("Ctrl+Shift+PageDown");
  if (!/Music volume \d+%/.test(await toasts())) fail("Ctrl+Shift+PageDown gave no music volume message");

  // The playing sound follows the volume keys: music the music ones, a sound the sound ones (the gain of the element's
  // route, or its volume where there is none), and the audio context runs (a suspended one plays silence).
  await page.evaluate(`w3.editors.closeAll()`);
  const wavDir = join(k.root, "map", "war3mapImported");
  mkdirSync(wavDir, { recursive: true });
  const wav = Buffer.alloc(44 + 16000 * 2 * 3);
  wav.write("RIFF", 0); wav.writeUInt32LE(wav.length - 8, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(wav.length - 44, 40);
  writeFileSync(join(wavDir, "SmokeTone.wav"), wav);
  const tone = (name, flags) => ({ ...sound(name), file: "war3mapImported\\SmokeTone.wav", flags });
  const playBody = { ...body, sounds: [tone("gg_snd_Music", 8), tone("gg_snd_Plain", 0)] };
  await page.evaluate(`(async () => { await w3.workspace.writeText(${lit(w3s)}, ${lit(JSON.stringify(playBody))}); await w3.workspace.refresh(); })()`);
  await page.evaluate(`w3.editors.open(${lit(w3s)})`);
  await until("the two playable sounds", () => page.evaluate(`document.querySelectorAll("tr.snd-row").length === 2`), 20000);
  const levels = () => page.evaluate(`w3Audio.levels().filter((l) => l.src.startsWith("blob:"))`);
  const level = (l) => l.gain ?? l.volume;
  const playing = async (what) => {
    await until(`${what} to start`, async () => (await levels()).length > 0 && await page.evaluate(`w3Audio.live().some((a) => !a.paused)`), 15000);
    const ls = await levels();
    return ls[ls.length - 1];
  };
  for (const [row, keys, word] of [[1, ["Ctrl+Shift+PageDown", "Ctrl+Shift+PageDown"], "Music"], [2, ["Ctrl+PageDown", "Ctrl+PageDown"], "Sound"]]) {
    await hands.click(`tr.snd-row:nth-child(${row})`);
    await until("the Play button", () => page.evaluate(`!!document.querySelector(".snd-head button")`), 10000);
    await page.evaluate(`document.querySelector(".snd-head button").click()`);
    const before = await playing(`the ${word.toLowerCase()} entry`);
    if (before.gain === null) fail(`${word} plays on the element's own volume (WebKitGTK ignores it: measured, 0.2 played as loud as 1), not through a gain`);
    else if (before.state !== "running") fail(`${word} plays through an audio context that is ${before.state}, not running (silence)`);
    for (const key of keys) await press(key);
    const after = await playing(`the ${word.toLowerCase()} entry`);
    if (!(level(after) < level(before))) fail(`${word} entry: the volume keys left the playing level at ${level(before)} -> ${level(after)}`);
    // The other kind's keys leave it alone.
    const other = word === "Music" ? "Ctrl+PageDown" : "Ctrl+Shift+PageDown";
    await press(other);
    const last = await playing(`the ${word.toLowerCase()} entry`);
    if (level(last) !== level(after)) fail(`${word} entry moved with the other kind's key: ${level(after)} -> ${level(last)}`);
    await page.evaluate(`document.querySelector("button[title='Stop playback']")?.click()`);
  }

  // The same dialogue text typed into a keyless sound makes no keys; another text does (control).
  await page.evaluate(`w3.editors.closeAll()`);
  const spoken = (name) => ({ ...sound(name), speakerUnitType: "hfoo", dialogueText: "For the king", speakerName: "Arthas" });
  await page.evaluate(`(async () => { await w3.workspace.writeText(${lit(w3s)}, ${lit(JSON.stringify({ ...body, sounds: ["gg_snd_Same", "gg_snd_Diff"].map(spoken) }))}); await w3.workspace.refresh(); })()`);
  await page.evaluate(`w3.editors.open(${lit(w3s)})`);
  await until("the two spoken sounds", () => page.evaluate(`document.querySelectorAll("tr.snd-row").length === 2`), 20000);
  const typeText = async (row, value) => {
    await hands.click(`tr.snd-row:nth-child(${row})`);
    await until("the dialogue text box", () => page.evaluate(`!!document.querySelector("textarea.snd-dialogue-text")`), 10000);
    await page.evaluate(`(() => { const t = document.querySelector("textarea.snd-dialogue-text"); t.value = ${lit(value)}; t.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await settled(page);
  };
  const keysOnDisk = () => JSON.parse(readFileSync(join(k.root, w3s), "utf8")).sounds.map((s) => [s.name, s.dialogueTextKey, s.speakerNameKey]);
  await until("the dialogue text shown", () => page.evaluate(`(async () => { document.querySelector("tr.snd-row:nth-child(1)")?.click(); return document.querySelector("textarea.snd-dialogue-text")?.value === "For the king"; })()`), 10000)
    .catch(() => fail("a keyless sound doesn't show its file's own dialogue text (control)"));
  await typeText(1, "For the king");
  await typeText(2, "Another text");
  await page.evaluate(`w3.editors.saveAll()`);
  await settled(page);
  await until("the second sound's keys", async () => keysOnDisk().find((s) => s[0] === "gg_snd_Diff")?.[1] >= 0, 15000).catch(() => fail(`another text made no keys for a keyless sound (control): ${lit(keysOnDisk())}`));
  const same = keysOnDisk().find((s) => s[0] === "gg_snd_Same");
  if (!same || same[1] >= 0 || same[2] >= 0) fail(`the same dialogue text made keys for a keyless sound: ${lit(same)}`);
  await page.evaluate(`w3.editors.closeAll()`);
  } finally { await restoreWindow(page); }
  } catch (e) { found.push(`sound editor keys: ${e.message}`); }
}

/** The Sound Editor's speaker name and dialogue text have the colour tools: a colour on the selection is stored as typed
 *  (|c..|r) in the string table, "Line break" inserts |n, each use is one undo step, and the toolbar's edit commits at once. */
async function soundEditorColorTools(page, found) {
  const fail = (what) => found.push(`sound editor colour tools: ${what}`);
  try {
    const k = await heightKit(page, "SoundColors");
    const w3s = "map/war3map.w3s.json", wtsFile = join(k.root, "map", "war3map.wts");
    const sound = {
      name: "gg_snd_Colored", file: "Sound\\Interface\\GoodJob.wav", eaxEffect: "DefaultEAXON", flags: 0, fadeInRate: 10, fadeOutRate: 10, volume: 127, pitch: 1, pitchVariance: 0, priority: 8,
      channel: 0, minDistance: 0, maxDistance: 10000, distanceCutoff: 3000, coneInside: 0, coneOutside: 0, coneOutsideVolume: 0, coneOrientation: [0, 0, 0],
      variableName: "gg_snd_Colored", assetLabel: "", assetFile: "", dialogueTextKey: -1, dialogueText: "Hello world", speakerNameKey: -1, speakerName: "Hello world", unknown1: 0,
      speakerUnitType: "hfoo", facialAnimationLabel: "", facialAnimationGroupLabel: "", facialAnimationSetFile: "", unknown2: 1,
    };
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`(async () => { await w3.workspace.writeText(${lit(w3s)}, ${lit(JSON.stringify({ format: "w3proj.sounds/1", version: 3, sounds: [sound] }))}); await w3.workspace.refresh(); })()`);
    await page.evaluate(`w3.editors.open(${lit(w3s)})`);
    await until("the sound list", () => page.evaluate(`document.querySelectorAll("tr.snd-row").length === 1`), 20000);
    await page.evaluate(`document.querySelector("tr.snd-row").click()`);
    await until("the dialogue fields", () => page.evaluate(`!!document.querySelector("textarea.snd-dialogue-text")`), 10000);
    const strings = () => new Map([...readFileSync(wtsFile, "utf8").matchAll(/STRING (\d+)\r?\n\{\r?\n([^}]*?)\r?\n\}/g)].map((m) => [Number(m[1]), m[2]]));
    for (const [sel, label] of [["input.snd-speaker-name", "speaker name"], ["textarea.snd-dialogue-text", "text"]]) {
      const root = `document.querySelector(${lit(sel)}).closest(".color-tools")`;
      const value = () => page.evaluate(`document.querySelector(${lit(sel)})?.value ?? null`);
      if (!(await page.evaluate(`!!${root}`))) { fail(`the ${label} field has no colour tools`); continue; }
      if ((await value()) !== "Hello world") { fail(`the ${label} shows ${lit(await value())} (control)`); continue; }
      await page.evaluate(`(() => { const e = document.querySelector(${lit(sel)}); e.focus(); e.setSelectionRange(6, 11); e.dispatchEvent(new Event("select")); })()`);
      await page.evaluate(`${root}.querySelector('.color-tools-swatch[title^="Player 1:"]').click()`);
      await settled(page);
      if ((await value()) !== "Hello |cffFF0303world|r") { fail(`the ${label} after the colour: ${lit(await value())}`); continue; }
      // The box is made anew when the keys are; the line break goes in at the start of the new one.
      await page.evaluate(`(() => { const e = document.querySelector(${lit(sel)}); e.focus(); e.setSelectionRange(0, 0); e.dispatchEvent(new Event("select")); })()`);
      const brk = await page.evaluate(`(() => { const b = [...${root}.querySelectorAll(".color-tools-button")].find((x) => x.textContent === "Line break"); return b.disabled ? null : (b.click(), true); })()`);
      await settled(page);
      if (brk !== true || (await value()) !== "|nHello |cffFF0303world|r") { fail(`the ${label} after Line break: ${lit(await value())} (${lit(brk)})`); continue; }
    }
    await page.evaluate(`w3.editors.saveAll()`);
    await until("saved", async () => (await page.evaluate(`w3.editors.unsavedPaths().length`)) === 0, 15000).catch(() => fail("still unsaved after the save"));
    await settled(page);
    const saved = [...strings().values()];
    if (saved.filter((s) => s === "|nHello |cffFF0303world|r").length !== 2) fail(`war3map.wts holds ${lit(saved)}, not the typed |c..|r form twice`);
    // One undo step per use: the line break first, then the colour.
    const text = () => page.evaluate(`document.querySelector("textarea.snd-dialogue-text")?.value ?? null`);
    await page.evaluate(`document.querySelector("textarea.snd-dialogue-text").dispatchEvent(new Event("blur"))`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await settled(page);
    if ((await text()) !== "Hello |cffFF0303world|r") fail(`one undo left the text ${lit(await text())}, not without the line break`);
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); await restoreWindow(page); }
}

/** A line placed right after the map opens (add-path ready): the pieces of a destructable with a pathing texture and a
 *  fixed rotation (LTlt, 270) are stored at 270° even though place_line comes before anything read the texture. */
async function addPathReady(page, found) {
  const fail = (what) => found.push(`add path ready: ${what}`);
  const tool = mcpTool(page);
  const dir = join(work, "add-path-ready");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  await page.evaluate(`(() => { window.__addPathKept = w3.window.confirm; w3.window.confirm = async () => true; })()`);
  try {
    await page.evaluate(`w3.settings.set("script.generateOnSave", false)`);
    const root = join(dir, "map");
    cpSync(FIXTURE, root, { recursive: true });
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
    await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(root)}`));
    await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
    // At once: no wait for the editor to settle, nothing read the types' pathing textures.
    await tool("place_line", { kind: "doodads", id: "LTlt", from: [-100, 150], to: [360, 150], spacing: 100, facingOffset: 30, ignoreRoom: true });
    const placed = JSON.parse(await page.evaluate(`(async () => JSON.stringify((await w3.services.get("w3.terrain")).placedObjects()?.doodads ?? null))()`)) ?? [];
    const trees = placed.filter((d) => d.id === "LTlt");
    if (trees.length < 2) { fail(`only ${trees.length} LTlt placed (control)`); return; }
    const want = Math.fround((270 * Math.PI) / 180);
    const wrong = trees.filter((d) => Math.fround(d.angle) !== want);
    if (wrong.length) fail(`${wrong.length} of ${trees.length} LTlt (fixed rotation 270) stored at ${lit(wrong.slice(0, 2).map((d) => d.angle))}, not ${want}`);
  } finally {
    await page.evaluate(`(async () => { if (window.__addPathKept) w3.window.confirm = window.__addPathKept; delete window.__addPathKept; w3.settings.set("script.generateOnSave", undefined); await w3.editors.closeAll(); })()`).catch(() => {});
  }
}

/** The AI Editor refuses numbers a .wai can't hold (u32 fields; app/src/builtin/ai-editor/numbers.ts): Initial Delay typed
 *  as 1.5 or -1 is refused with why, the box shows the value kept, the AI isn't changed; a whole number is taken
 *  (control, one change). */
async function aiNumbersRefused(page, found) {
  try {
  const fail = (what) => found.push(`AI Editor numbers: ${what}`);
  const k = await heightKit(page, "AiRefuse");
  const wai = join(k.root, "..", "Refuse Raider.wai");
  rmSync(wai, { force: true });
  await page.evaluate(`w3.editors.closeAll()`);
  await page.evaluate(`(async () => { window.__refuseSave = w3.window.pickSaveFile; w3.window.pickSaveFile = async () => ${lit(wai)}; await w3.commands.execute("w3.ai.new"); })()`);
  try {
    const field = `[...document.querySelectorAll("input.ai-num")].filter((e) => !e.disabled)[0]`;
    await until("the AI Editor", () => page.evaluate(`(() => { const b = [...document.querySelectorAll(".ai-tabs button")].find((x) => x.textContent === "Attacking"); b?.click(); return !!b && !!${field}; })()`), 20000);
    const path = await page.evaluate(`w3.editors.activePath()`);
    const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(path)})`);
    const was = await page.evaluate(`${field}.value`);
    const dirtyWas = await dirty();
    for (const bad of ["1.5", "-1", "4294967296"]) {
      await k.clearToasts();
      await typeInto(page, field, bad);
      await settled(page);
      const said = await k.toasts();
      const now = await page.evaluate(`${field}.value`);
      if (!/Initial Delay must be a whole number from 0 to 4294967295/.test(said)) fail(`Initial Delay typed as ${bad} said "${said}"`);
      if (now !== was) fail(`Initial Delay typed as ${bad} shows ${now}, not the kept ${was}`);
      if (await dirty() !== dirtyWas) fail(`Initial Delay typed as ${bad} changed the AI`);
    }
    const good = was === "7" ? "8" : "7";
    await typeInto(page, field, good);
    await settled(page);
    if (await page.evaluate(`${field}.value`) !== good || !(await dirty())) fail(`a whole number ${good} wasn't taken (control)`);
  } finally {
    await page.evaluate(`(() => { if (window.__refuseSave) w3.window.pickSaveFile = window.__refuseSave; delete window.__refuseSave; })()`);
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } catch (e) { found.push(`AI Editor numbers: ${e.message}`); } finally { await restoreWindow(page); }
}

/** The Sound Editor refuses numbers a .w3s can't hold (app/src/builtin/sound-editor/numbers.ts): a volume typed as 1.5, 128 or -2
 *  is refused with why, the box shows the value kept, the sound isn't changed; 77 is taken (control, one change). Past the
 *  World Editor's Sound Properties limits (SOUND_LIMITS) too: a pitch of 2.5 and a fade-in rate of 0; a pitch of 2 is taken. */
async function soundNumbersRefused(page, found) {
  try {
  const fail = (what) => found.push(`Sound Editor numbers: ${what}`);
  const k = await heightKit(page, "SoundRefuse");
  const w3s = "map/war3map.w3s.json";
  await page.evaluate(`w3.editors.closeAll()`);
  const bell = {
    name: "gg_snd_Refuse_Bell", file: "Sound\\Interface\\GoodJob.wav", eaxEffect: "DefaultEAXON", flags: 0, fadeInRate: 10, fadeOutRate: 10, volume: 100, pitch: 1, pitchVariance: 0, priority: 8,
    channel: 0, minDistance: 0, maxDistance: 10000, distanceCutoff: 3000, coneInside: 0, coneOutside: 0, coneOutsideVolume: 0, coneOrientation: [0, 0, 0],
    variableName: "gg_snd_Refuse_Bell", assetLabel: "", assetFile: "", dialogueTextKey: -1, dialogueText: "", speakerNameKey: -1, speakerName: "", unknown1: 0,
    speakerUnitType: "", facialAnimationLabel: "", facialAnimationGroupLabel: "", facialAnimationSetFile: "", unknown2: 1,
  };
  try {
    await page.evaluate(`(async () => { await w3.workspace.writeText(${lit(w3s)}, ${lit(JSON.stringify({ format: "w3proj.sounds/1", version: 3, sounds: [bell] }))}); await w3.workspace.refresh(); })()`);
    await page.evaluate(`w3.editors.open(${lit(w3s)})`);
    await until("the sound list", () => page.evaluate(`!!document.querySelector("tr.snd-row")`), 20000);
    await k.hands.click("tr.snd-row");
    const field = `document.querySelector("input.snd-num")`;
    await until("the volume box", () => page.evaluate(`!!${field}`), 20000);
    const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(w3s)})`);
    const dirtyWas = await dirty();
    const was = await page.evaluate(`${field}.value`);
    for (const bad of ["1.5", "128", "-2"]) {
      await k.clearToasts();
      await typeInto(page, field, bad);
      await settled(page);
      const said = await k.toasts();
      if (!/Volume must be a whole number from 0 to 127/.test(said)) fail(`Volume typed as ${bad} said "${said}"`);
      if (await page.evaluate(`${field}.value`) !== was) fail(`Volume typed as ${bad} shows ${await page.evaluate(`${field}.value`)}, not the kept ${was}`);
      if (await dirty() !== dirtyWas) fail(`Volume typed as ${bad} changed the sound`);
    }
    await typeInto(page, field, "77");
    await settled(page);
    if (await page.evaluate(`${field}.value`) !== "77" || !(await dirty())) fail("77 wasn't taken (control)");
    // The World Editor's Sound Properties limits (SOUND_LIMITS): a pitch of 2.5 and a fade-in rate of 0 are refused, 2 is taken.
    const pitch = `[...document.querySelectorAll("input.snd-num")].find((i) => i.closest(".snd-field")?.querySelector("label")?.textContent === "Pitch")`;
    const fade = `[...document.querySelectorAll("input.snd-num")].find((i) => i.closest(".snd-field")?.querySelector("label")?.textContent.startsWith("Fade in"))`;
    for (const [box, bad, want] of [[pitch, "2.5", /Pitch must be a number from 0\.1 to 2\./], [fade, "0", /Fade in rate must be a whole number from 1 to 127\./]]) {
      await k.clearToasts();
      const before = await page.evaluate(`${box}?.value ?? "no box"`);
      await typeInto(page, box, bad);
      await settled(page);
      const said = await k.toasts();
      if (!want.test(said)) fail(`typed ${bad} said "${said}"`);
      if (await page.evaluate(`${box}.value`) !== before) fail(`typed ${bad} shows ${await page.evaluate(`${box}.value`)}, not the kept ${before}`);
    }
    await typeInto(page, pitch, "2");
    await settled(page);
    if (await page.evaluate(`${pitch}.value`) !== "2") fail("a pitch of 2 wasn't taken (control)");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } catch (e) { found.push(`Sound Editor numbers: ${e.message}`); } finally { await restoreWindow(page); }
}

/** The AI tools (MCP) for cameras, sounds, imports, AI files, campaigns and reserved areas: each edit lands in its file,
 *  the open editor of that file shows it without being asked, and undo_last_edit takes it back. A call with a progress
 *  token hears how far a long tool is. */
async function aiDocTools(page, found) {
  try {
  const fail = (what) => found.push(`AI document tools: ${what}`);
  const k = await heightKit(page, "AiDocTools");
  const camp = join(work, "campaign-ai-tools");
  rmSync(camp, { recursive: true, force: true });
  const json = (text) => JSON.parse(text);
  const refused = (name, args) => k.tool(name, args).then(() => null, (e) => e.message);
  try {
    // Cameras: made, shown by the Cameras tab of the open terrain editor (taken in place), changed, refused, undone.
    const cams = () => (existsSync(join(k.root, "map", "war3map.w3c.json")) ? k.read("war3map.w3c.json").cameras : []);
    await k.tool("set_camera", { name: "Smoke Cam", target: [256, -256], distance: 2000 });
    await settled(page);
    if (cams().map((c) => `${c.name}:${c.targetX}:${c.distance}`).join() !== "Smoke Cam:256:2000") fail(`set_camera wrote ${lit(cams())}`);
    await k.tab("Cameras");
    await until("the new camera in the Cameras tab", () => page.evaluate(`[...document.querySelectorAll('select[title="Go to a camera"] option')].some((e) => e.textContent.includes("Smoke Cam"))`), 10000)
      .catch(() => fail("the open terrain editor's Cameras tab doesn't show the camera set_camera made"));
    const far = await refused("set_camera", { name: "Smoke Cam", fieldOfView: 170 });
    if (!far || !/Field of view must be from 5 to 120/.test(far)) fail(`a field of view of 170 wasn't refused: ${lit(far)}`);
    if (json(await k.tool("list_cameras"))[0]?.fieldOfView !== 70) fail("the refused set_camera changed the camera");
    await k.tool("undo_last_edit");
    await settled(page);
    if (cams().length) fail(`undo_last_edit left the camera: ${lit(cams())}`);
    await k.tab("Terrain");

    // Sounds: a game sound added while the Sound Editor is open, which then lists it; removed again.
    const soundFile = await page.evaluate(`w3.game.list().then((l) => { const bs = String.fromCharCode(92);
      for (const x of l) { const low = x.toLowerCase().split(bs).join("/"); if (!low.startsWith("war3.w3mod:sound/") || low.indexOf(":", 11) >= 0 || !["flac", "wav", "mp3", "ogg"].includes(low.split(".").pop())) continue; return x.slice(11).split("/").join(bs); }
      return "none of " + l.length + ": " + l.slice(0, 3).join(" | "); })`);
    if (soundFile?.startsWith("none of ")) fail(`no game sound found (control): ${soundFile}`);
    if (soundFile && !soundFile.startsWith("none of ")) {
      await page.evaluate(`w3.commands.execute("w3.sounds.open")`);
      await until("the Sound Editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3s.json"`), 20000);
      const made = json(await k.tool("set_sound", { name: "SmokeTool", file: soundFile, volume: 80 }));
      await settled(page);
      const sounds = () => k.read("war3map.w3s.json").sounds;
      if (!made.created || sounds().map((x) => `${x.name}:${x.volume}`).join() !== "gg_snd_SmokeTool:80") fail(`set_sound wrote ${lit(sounds().map((x) => [x.name, x.volume]))}`);
      await until("the sound in the Sound Editor", () => page.evaluate(`document.querySelector(".tab-content:not([hidden]), .editor-area")?.textContent.includes("SmokeTool") || document.body.textContent.includes("gg_snd_SmokeTool")`), 10000)
        .catch(() => fail("the open Sound Editor doesn't show the sound set_sound added"));
      // A sound that plays a game label shows the label's values in its empty fields (the pitch here, left unset).
      if (sounds()[0]?.assetLabel) {
        await page.evaluate(`document.querySelector("tr.snd-row")?.click()`);
        const hints = await until("the sound's fields", () => page.evaluate(`(() => { const i = [...document.querySelectorAll("input.snd-num")]; return i.length ? i.map((x) => x.placeholder) : null; })()`), 10000).catch(() => []);
        if (!hints.some((t) => /^label: -?[0-9.]+$/.test(t))) fail(`a sound of the label ${sounds()[0].assetLabel} shows the hints ${lit(hints)} in its fields, none with the label's value`);
      }
      const loud = await refused("set_sound", { name: "SmokeTool", volume: 300 });
      if (!loud || !/Volume must be a whole number from 0 to 127/.test(loud)) fail(`a volume of 300 wasn't refused: ${lit(loud)}`);
      await k.tool("remove_sound", { name: "gg_snd_SmokeTool" });
      await settled(page);
      if (sounds().length) fail("remove_sound left the sound");
      await page.evaluate(`w3.editors.close("map/war3map.w3s.json")`);
    }

    // Imports: a file from disk lands in the import folder and the list; removed with its file.
    const src = join(work, "ai-tools-import.txt");
    writeFileSync(src, "imported by a tool\n");
    // Any file of this computer can be named: the user is asked first, the question naming it; a no copies nothing.
    await page.evaluate(`(() => { window.__importAsked = []; window.__importAnswer = false; window.__importConfirm = w3.window.confirm; w3.window.confirm = async (m) => { window.__importAsked.push(m); return window.__importAnswer; }; })()`);
    try {
      const said = await refused("import_file", { source: src });
      const asked = await page.evaluate(`window.__importAsked`);
      if (!said || !/said no/.test(said) || asked.length !== 1 || !asked[0].includes(src)) fail(`import_file without the user's yes: ${lit(said)}, asked ${lit(asked)}`);
      if (existsSync(join(k.root, "map", "war3mapImported", "ai-tools-import.txt"))) fail("import_file copied the file the user said no to");
      await page.evaluate(`window.__importAnswer = true`);
    } catch (e) {
      await page.evaluate(`(() => { w3.window.confirm = window.__importConfirm; })()`).catch(() => {});
      throw e;
    }
    const imported = json(await k.tool("import_file", { source: src }));
    await settled(page);
    const list = () => k.read("war3map.imp.json").files.map((f) => f.path);
    if (imported.imported !== "war3mapImported\\ai-tools-import.txt" || !existsSync(join(k.root, "map", "war3mapImported", "ai-tools-import.txt")) || !list().includes(imported.imported)) {
      fail(`import_file gave ${lit(imported)}; the list has ${lit(list())}`);
    }
    const twice = await refused("import_file", { source: src, path: "war3mapImported/ai-tools-import.txt" });
    if (!twice || !/already has/.test(twice)) fail(`importing onto a taken path wasn't refused: ${lit(twice)}`);
    if (!json(await k.tool("list_imports")).imports.some((e) => e.path === imported.imported && e.size > 0)) fail("list_imports doesn't show the import with its file");
    await k.tool("remove_import", { path: imported.imported, deleteFile: true });
    await settled(page);
    if (list().length || existsSync(join(k.root, "map", "war3mapImported", "ai-tools-import.txt"))) fail("remove_import with deleteFile left the entry or the file");
    await page.evaluate(`(() => { w3.window.confirm = window.__importConfirm; })()`);

    // An AI file: made, shown by the AI Editor opened on it, changed under it, undone.
    const made = json(await k.tool("set_ai", { file: "map/Smoke.wai", create: true, name: "Smoke Rush", initialDelay: 90 }));
    if (!made.created || made.ai?.name !== "Smoke Rush" || !existsSync(join(k.root, "map", "Smoke.wai"))) fail(`set_ai with create gave ${lit(made)}`);
    await page.evaluate(`w3.editors.open("map/Smoke.wai", "w3.aiEditor")`);
    const nameBox = `[...document.querySelectorAll(".ai-editor input, .tab-content input")].some((i) => i.value === NAME)`;
    await until("the AI Editor on the new file", () => page.evaluate(nameBox.replace("NAME", lit("Smoke Rush"))), 20000).catch(() => fail("the AI Editor doesn't show the AI set_ai made"));
    await k.tool("set_ai", { file: "map/smoke.wai", name: "Smoke Turtle", options: { heroesFlee: false } });
    await until("the AI Editor on the changed file", () => page.evaluate(nameBox.replace("NAME", lit("Smoke Turtle"))), 20000).catch(() => fail("the open AI Editor doesn't follow set_ai's change"));
    const got = json(await k.tool("get_ai", { file: "map/Smoke.wai" }));
    if (got.name !== "Smoke Turtle" || got.options.heroesFlee !== false || got.initialDelay !== 90) fail(`get_ai reads ${lit([got.name, got.options?.heroesFlee, got.initialDelay])}`);
    await k.tool("undo_last_edit");
    if (json(await k.tool("get_ai", { file: "map/Smoke.wai" })).name !== "Smoke Rush") fail("undo_last_edit didn't put the AI file's name back");
    // Harvest and target priorities, attack groups and waves through the tool, read back from the file.
    const waved = json(await k.tool("set_ai", { file: "map/Smoke.wai", harvest: [{ resource: "gold", workers: 5 }, { resource: "wood", town: "any", workers: "All NA" }],
      targets: [{ target: "Creep Camp", creepLevels: [1, 4], flyers: true }, { target: "Enemy - Any Town" }],
      groups: [{ name: "Smoke Squad", units: [{ id: "hfoo", quantity: 4 }, { id: "1HIA" }] }], waves: [{ group: "Smoke Squad", delay: 45 }], minimumForces: "Smoke Squad" }));
    const read = json(await k.tool("get_ai", { file: "map/Smoke.wai" }));
    const wantAi = { harvest: [{ resource: "gold", town: "Main", workers: "5" }, { resource: "wood", town: "Any", workers: "All NA" }],
      targets: [{ target: "Creep Camp", creepLevels: [1, 4], flyers: true }, { target: "Enemy - Any Town" }],
      groups: [{ name: "Smoke Squad", units: [{ id: "hfoo", quantity: "4" }, { id: "1HIA", quantity: "All" }] }], waves: [{ group: "Smoke Squad", delay: 45 }], minimumForces: "Smoke Squad" };
    if (!waved.changed || Object.keys(wantAi).some((key) => lit(read[key]) !== lit(wantAi[key]))) fail(`set_ai with harvest, targets, groups and waves left ${lit(Object.fromEntries(Object.keys(wantAi).map((key) => [key, read[key]])))}`);
    const noWave = await refused("set_ai", { file: "map/Smoke.wai", groups: [{ name: "Other", units: [] }] });
    if (!noWave || !/give waves too/.test(noWave)) fail(`replacing a group its wave uses wasn't refused: ${lit(noWave)}`);
    await page.evaluate(`w3.editors.close("map/Smoke.wai")`);

    // Reserved areas: doodads keep off, units are placed and named in the answer; reserving is undone as an edit.
    const reservedFile = join(k.root, ".w3proj", "reserved-areas.json");
    await k.tool("reserve_area", { name: "base", left: -512, bottom: -512, right: 512, top: 512 });
    if (!existsSync(reservedFile) || json(readFileSync(reservedFile, "utf8"))[0]?.name !== "base") fail("reserve_area didn't write the area");
    const trees = json(await k.tool("place_objects", { objects: [{ id: "LTlt", x: 0, y: 0 }, { id: "LTlt", x: 1536, y: 1536 }] }));
    if (trees.placed !== 1 || !/reserved area "base"/.test(trees.skippedByReason?.[0]?.reason ?? "")) fail(`a tree on a reserved area: ${lit(trees)}`);
    const unit = json(await k.tool("place_objects", { objects: [{ id: "hfoo", x: 128, y: 128 }] }));
    if (unit.placed !== 1 || unit.onReserved?.[0]?.area !== "base") fail(`a unit on a reserved area: ${lit(unit)}`);
    await k.tool("undo_last_edit");
    await k.tool("undo_last_edit");
    await k.tool("undo_last_edit");
    await settled(page);
    if (existsSync(reservedFile)) fail(`three undos left the reserved areas: ${readFileSync(reservedFile, "utf8")}`);
    if (k.doodads().length || k.units().some((u) => u.id === "hfoo")) fail("the undos left placed objects");

    // Progress: a call with a token hears the tool's counts before its answer; one without hears nothing.
    const objects = Array.from({ length: 60 }, (_, i) => ({ id: "LTlt", x: -2048 + (i % 10) * 384, y: 1024 + Math.floor(i / 10) * 384 }));
    const call = (meta) => page.evaluate(`(async () => { const notes = [];
      const reply = JSON.parse(await w3.mcp.handle(${lit(JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "place_objects", arguments: { objects, dryRun: true }, ...(meta ? { _meta: meta } : {}) } }))}, (l) => notes.push(JSON.parse(l))));
      return { notes, error: reply.result?.isError ? reply.result.content[0].text : null }; })()`);
    const heard = await call({ progressToken: "smoke" });
    if (heard.error) fail(`place_objects (dry run) with a progress token: ${heard.error}`);
    const last = heard.notes.at(-1)?.params;
    if (!heard.notes.length || heard.notes[0].method !== "notifications/progress" || last?.progressToken !== "smoke" || last?.total !== 60) fail(`progress of a 60-object call: ${lit(heard.notes.slice(0, 3))}`);
    if (heard.notes.some((n, i) => i && !(n.params.progress > heard.notes[i - 1].params.progress))) fail("the progress values don't grow");
    if ((await call(null)).notes.length) fail("a call without a progress token sent progress");

    // A campaign: its texts changed where they are kept, the open Campaign Editor follows, undo takes it back.
    await page.evaluate(`w3.backend.invoke("project_create", { dir: ${lit(camp)}, name: "Tool Campaign", flags: 0, maxPlayers: 0, campaign: true })`);
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(camp)}); })()`);
    await until("the campaign", () => page.evaluate(`w3.workspace.project()?.root === ${lit(camp)}`), 20000);
    const campInfo = { format: "w3proj.campaign/1", version: 3, campaignVersion: 1, editorVersion: 6116, name: "TRIGSTR_001", difficulty: "Normal", author: "", description: "",
      flags: 1, background: 2, backgroundPath: "", minimapPath: "", ambientSound: 3, ambientSoundPath: "", fogStyle: 0, fogStartZ: 0, fogEndZ: 0, fogDensity: 0, fogColor: [0, 0, 0, 0], race: 0,
      unknown3: [0, 0, 0, 0, 0, 0, 1], chapters: [], mapOrder: [] };
    await page.evaluate(`(async () => {
      const root = w3.workspace.project().root, path = "map/war3campaign.w3f.json";
      await w3.workspace.writeText(path, await w3.backend.invoke("codec_canonicalize", { root, path, text: ${lit(JSON.stringify(campInfo))} }));
      await w3.workspace.writeText("map/war3campaign.wts", ${lit("STRING 1\r\n{\r\nTool Campaign\r\n}\r\n")});
      await w3.workspace.refresh();
    })()`);
    await page.evaluate(`w3.commands.execute("w3.campaign.open", "general")`);
    const shows = (text) => page.evaluate(`[...document.querySelectorAll(".camp-editor input, .camp-editor textarea")].some((i) => i.value === ${lit(text)})`);
    await until("the Campaign Editor", () => shows("Tool Campaign"), 20000);
    const info = json(await k.tool("set_campaign_info", { name: "Tools of War", author: "Smoke", race: "orc" }));
    if (!info.changed || info.campaign?.name !== "Tools of War" || info.campaign?.race !== "orc") fail(`set_campaign_info gave ${lit(info)}`);
    await settled(page);
    const w3f = json(readFileSync(join(camp, "map", "war3campaign.w3f.json"), "utf8")), wts = readFileSync(join(camp, "map", "war3campaign.wts"), "utf8");
    if (w3f.name !== "TRIGSTR_001" || w3f.author !== "Smoke" || w3f.race !== 1 || !wts.includes("Tools of War")) fail(`the campaign files hold ${lit([w3f.name, w3f.author, w3f.race])} and ${lit(wts)}`);
    await until("the Campaign Editor on the new texts", async () => (await shows("Tools of War")) && (await shows("Smoke")), 20000).catch(() => fail("the open Campaign Editor doesn't follow set_campaign_info"));
    await k.tool("undo_last_edit");
    await settled(page);
    if (!readFileSync(join(camp, "map", "war3campaign.wts"), "utf8").includes("Tool Campaign")) fail("undo_last_edit didn't put the campaign's name back");
    if (json(await k.tool("campaign_info")).name !== "Tool Campaign") fail("campaign_info doesn't read the name through the string table");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } catch (e) { found.push(`AI document tools: ${e.message}`); } finally { await restoreWindow(page); }
}

/** AI Editor's Test AI (without starting the game): from the game's GruntMaster.wai on its Lost Temple, the copy
 *  has a watching user, two computers on two teams, the edited AI imported and started, the standard AI for the other;
 *  a second user is refused in the World Editor's words. */
async function aiTestRun(page, found) {
  try {
  const fail = (what) => found.push(`Test AI: ${what}`);
  if (!game) return;
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.editors.open("game:War3.w3mod:AI Scripts/GruntMaster.wai", "w3.aiEditor"); })()`);
  await until("the AI Editor", () => page.evaluate(`!!document.querySelector(".ai-tabs button")`), 30000);
  await page.evaluate(`[...document.querySelectorAll(".ai-tabs button")].find((b) => b.textContent === "Test Configuration").click()`);
  await until("the Test AI button", () => page.evaluate(`!!document.querySelector("button.ai-test")`), 10000);
  const teams = await page.evaluate(`[...document.querySelectorAll("select.ai-team")].map((s) => s.selectedOptions[0].textContent).join()`);
  if (teams !== "Observer,Team 1,Team 2") fail(`the teams show ${teams}, as the World Editor shows Observer, Team 1, Team 2`);
  const built = await page.evaluate(`w3.commands.execute("w3.ai.testAi", { launch: false })`);
  const read = (name) => spawnSync(cli, ["cat", built.map, name], { encoding: "utf8", maxBuffer: 1 << 24 });
  const script = read("war3map.j").stdout ?? "", ai = read("war3mapImported\\w3proj-testai-2.ai").stdout ?? "";
  if (!ai.includes("Grunt Master")) fail("the edited AI isn't in the test map");
  // The user's player is the first one (the game seats the person there), the computers follow.
  for (const line of ['call SetPlayerController( Player(0), MAP_CONTROL_USER )', 'call StartMeleeAI( Player(1), "war3mapImported\\\\w3proj-testai-2.ai" )', "call W3ProjTestAI_Standard( Player(2) )", "call W3ProjTestAI_StartingUnits(", "call SetPlayerTeam( Player(2), 1 )"]) {
    if (!script.includes(line)) fail(`the test map's script lacks ${line}`);
  }
  if (/call MeleeStartingAI|call MeleeInitVictoryDefeat/.test(script)) fail("the test map's script still starts the map's own AIs or victory conditions");
  if (!built.notes.some((n) => /Game Speed 3/.test(n))) fail(`no note about the game speed: ${lit(built.notes)}`);
  // A copy of the AI with a second user, as a file of the project's work folder.
  const copy = join(work, "two-users.wai");
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.writeBytes(${lit(copy)}, await w3.game.read("War3.w3mod:AI Scripts/GruntMaster.wai")); await w3.editors.open(${lit(copy.replace(/\\/g, "/"))}, "w3.aiEditor"); })()`);
  await until("the copy's AI Editor", () => page.evaluate(`!!document.querySelector(".ai-tabs button")`), 30000);
  await page.evaluate(`[...document.querySelectorAll(".ai-tabs button")].find((b) => b.textContent === "Test Configuration").click()`);
  await until("the control boxes", () => page.evaluate(`document.querySelectorAll("select.ai-control").length === 3`), 10000);
  await page.evaluate(`(() => { const s = document.querySelectorAll("select.ai-control")[1]; s.selectedIndex = 0; s.dispatchEvent(new Event("change")); })()`);
  await settled(page);
  const said = await page.evaluate(`w3.commands.execute("w3.ai.testAi", { launch: false }).then(() => "built", (e) => String(e.message ?? e))`);
  if (!/Multiple players specified as user-controlled/.test(said)) fail(`two users gave ${said}`);
  await page.evaluate(`w3.editors.closeAll()`);
  } catch (e) { found.push(`Test AI: ${e.message}`); } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); }
}

/** The Lighting side bar: Customize copies a light into the map and opens its form there; the terrain view shows it at
 *  the preview's time; a change is saved at once and drawn, Undo takes it back; Export writes the .mdx and .mdl; Done
 *  gives the view its own light again. */
async function lightSideBar(page, found) {
  try {
  const fail = (what) => found.push(`Lighting side bar: ${what}`);
  const k = await heightKit(page, "LightSide");
  const TXT = "map/war3map.w3e.txt";
  const lit_ = () => page.evaluate(`(async () => JSON.stringify((await w3.services.get("w3.terrain")).editors.get(${lit(TXT)})?.viewCommands?.state().light ?? null))()`);
  const session = `document.querySelector(".lighting-session")`;
  const press = (label) => page.evaluate(`(() => { const b = [...${session}.querySelectorAll("button")].find((x) => x.textContent === ${lit(label)}); if (!b || b.disabled) return false; b.click(); return true; })()`);
  const time = (v) => page.evaluate(`(() => { const s = ${session}.querySelector(".lighting-hour"); s.value = ${lit(String(v))}; s.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  const own = await lit_();
  await page.evaluate(`(() => { window.__sideQuick = w3.window.quickPick; w3.window.quickPick = async (items) => items[0]; window.__sideSave = w3.window.pickSaveFile; w3.commands.execute("w3.lighting.show"); })()`);
  try {
    await until("the Lighting view's Customize button", () => page.evaluate(`(() => { const b = [...document.querySelectorAll(".lighting-section button")].find((x) => x.textContent === "Customize…"); b?.click(); return !!b; })()`), 20000);
    await until("the form in the side bar", () => page.evaluate(`!!${session}?.querySelector(".lighting-forms input[type=color]")`), 30000);
    if ((await page.evaluate(`w3.editors.activePath()`)) !== TXT) fail("Customize took the terrain view's tab away");
    await time(12);
    await settled(page);
    const noon = await lit_();
    await time(0);
    await settled(page);
    const night = await lit_();
    if (noon === night) fail(`the preview's time changes nothing in the terrain view: ${noon}`);
    await time(12);
    const file = await page.evaluate(`w3.workspace.files().map((f) => f.path).find((p) => /^map\\/[0-9a-f-]{36}\\.mdl$/i.test(p))`);
    const body = async () => (await page.evaluate(`w3.workspace.readText(${lit(file)})`)).split("\n").slice(2).join("\n");
    const before = await body();
    await page.evaluate(`(() => { for (let i = 0; ; i++) { const p = ${session}.querySelectorAll("input[type=color]")[i]; if (!p) break; p.value = "#00ff00"; p.dispatchEvent(new Event("input", { bubbles: true })); } })()`);
    await settled(page);
    const green = await lit_();
    if (green === noon) fail("a changed colour isn't drawn in the terrain view");
    await until("the change saved to the light's file", async () => (await body()) !== before, 10000).catch((e) => fail(e.message));
    if ((await page.evaluate(`w3.editors.unsavedPaths().length`)) !== 0) fail("a side bar change left something unsaved");
    // The direction as a sun angle: typed as direction and height, drawn from there and stored as the key's rotation.
    const sunBox = (i) => `${session}.querySelectorAll(".lighting-sun tbody tr:first-child input")[${i}]`;
    const typeSun = (i, v) => page.evaluate(`(() => { const b = ${sunBox(i)}; b.value = ${lit(String(v))}; b.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    const sunDir = async () => JSON.parse(await lit_()).terrain?.dir ?? null;
    if (!(await page.evaluate(`!!${sunBox(1)}`))) fail("the light's form has no sun angle boxes");
    else {
      const saved = await body();
      await typeSun(0, 90);
      await typeSun(1, 30);
      await settled(page);
      const dir = await sunDir();
      const want = [0, Math.cos(Math.PI / 6), 0.5];
      if (!dir || dir.some((v, i) => Math.abs(v - want[i]) > 1e-3)) fail(`sun direction 90, height 30 lights the view from ${lit(dir)}, not from the north, 30° up`);
      const shown = await page.evaluate(`[0, 1].map((i) => ${session}.querySelectorAll(".lighting-sun tbody tr:first-child input")[i].value)`);
      if (shown.join() !== "90,30") fail(`the sun angle boxes show ${shown.join(", ")} after 90, 30 was typed`);
      await until("the sun angle saved as the light's rotation", async () => { const t = await body(); return t !== saved && /Rotation \d+ \{[\s\S]*?\{ -0\.5, 0, 0, 0\.866025 \}/.test(t); }, 10000).catch((e) => fail(e.message));
      await typeSun(1, 120);
      await settled(page);
      if ((await page.evaluate(`${sunBox(1)}.value`)) !== "30") fail("a sun height of 120 was taken");
    }
    for (const ext of ["mdx", "mdl"]) {
      const out = join(work, `light-side.${ext}`);
      rmSync(out, { force: true });
      await page.evaluate(`(() => { w3.window.pickSaveFile = async () => ${lit(out)}; })()`);
      await press("Export…");
      await until(`the exported .${ext}`, () => existsSync(out), 10000).catch((e) => fail(e.message));
      if (existsSync(out)) {
        const bytes = readFileSync(out);
        if (ext === "mdx" ? bytes.toString("latin1", 0, 8) !== "MDLXVERS" : !/Light "/.test(bytes.toString("utf8"))) fail(`the exported .${ext} isn't a light model`);
      }
    }
    for (let i = 0; i < 60 && (await press("\u21b6")); i++);
    await until("Undo back to the first state, saved", async () => (await body()) === before, 10000).catch((e) => fail(e.message));
    await press("Done");
    await until("the form closed", () => page.evaluate(`!${session}`), 10000);
    await settled(page);
    // The slot is on, so the view now reads the map's own copy: the game's values, at the view's own hour again.
    if ((await lit_()) === green) fail(`after Done the view still shows the edited light (before: ${own})`);
  } finally {
    await page.evaluate(`(() => { if (window.__sideQuick) w3.window.quickPick = window.__sideQuick; if (window.__sideSave) w3.window.pickSaveFile = window.__sideSave; delete window.__sideQuick; delete window.__sideSave; })()`);
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } catch (e) { found.push(`Lighting side bar: ${e.message}`); } finally { await restoreWindow(page); }
}

/** The AI Editor sets an attack group unit to "All but N" (app/src/builtin/ai-editor/labels.ts setQuantityMode): the choice is
 *  offered, its number is edited, and the saved .wai holds quantity 0xffffffff then N for that unit (as the game's files do). */
async function aiAllBut(page, found) {
  try {
  const fail = (what) => found.push(`AI Editor all but N: ${what}`);
  const k = await heightKit(page, "AiAllBut");
  const wai = join(k.root, "..", "AllBut Raider.wai");
  rmSync(wai, { force: true });
  await page.evaluate(`w3.editors.closeAll()`);
  await page.evaluate(`(async () => { window.__allButSave = w3.window.pickSaveFile; w3.window.pickSaveFile = async () => ${lit(wai)}; await w3.commands.execute("w3.ai.new"); })()`);
  try {
    await until("the attack units", () => page.evaluate(`(() => { const b = [...document.querySelectorAll(".ai-tabs button")].find((x) => x.textContent === "Attacking"); b?.click(); return !!b && !!document.querySelector("tr.ai-row"); })()`), 20000);
    await page.evaluate(`document.querySelector("tr.ai-row").click()`);
    const select = `[...document.querySelectorAll(".ai-detail select")].find((s) => [...s.options].some((o) => o.textContent === "All but N"))`;
    await until("the quantity choice", () => page.evaluate(`!!(${select})`), 20000);
    if (await page.evaluate(`[...(${select}).options].map((o) => o.textContent).join("|")`) !== "All|All but N|Fixed Value|Range: Minimum - All|Range: Minimum - Maximum") fail("the quantity choices aren't All, All but N, Fixed, Range");
    await page.evaluate(`(() => { const s = ${select}; s.selectedIndex = 1; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await settled(page);
    const kept = `[...document.querySelectorAll(".ai-detail input.ai-num")].find((e) => e.getAttribute("aria-label") === "Units kept back" || e.title === "Units kept back") ?? document.querySelector(".ai-detail input.ai-num")`;
    await until("the number of units kept back", () => page.evaluate(`!!(${kept})`), 20000);
    await typeInto(page, kept, "3");
    await settled(page);
    const cell = await page.evaluate(`document.querySelector("tr.ai-row.active td:nth-child(2)")?.textContent`);
    if (cell !== "All but 3") fail(`the unit's quantity reads "${cell}", not "All but 3"`);
    await k.save();
    const bytes = existsSync(wai) ? readFileSync(wai) : Buffer.alloc(0);
    if (!bytes.includes(Buffer.from("ffffffff03000000", "hex"))) fail("the saved .wai has no quantity all with maximum 3");
  } finally {
    await page.evaluate(`(() => { if (window.__allButSave) w3.window.pickSaveFile = window.__allButSave; delete window.__allButSave; })()`);
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } catch (e) { found.push(`AI Editor all but N: ${e.message}`); } finally { await restoreWindow(page); }
}

/** The Lighting Editor edits the in and out tangents of a Hermite key (form.ts tangent): a typed tangent marks the model
 *  changed and, saved, is in the .mdl as the key's InTan / OutTan. */
async function lightTangents(page, found) {
  try {
  const fail = (what) => found.push(`Lighting Editor tangents: ${what}`);
  const k = await heightKit(page, "LightTangent");
  await page.evaluate(`w3.editors.closeAll()`);
  await page.evaluate(`(() => { window.__tanQuick = w3.window.quickPick; w3.window.quickPick = async (items) => items[0]; w3.commands.execute("w3.lighting.show"); })()`);
  try {
    await until("the Lighting view's Customize button", () => page.evaluate(`(() => { const b = [...document.querySelectorAll(".lighting-section button")].find((x) => x.textContent === "Customize…"); b?.click(); return !!b; })()`), 20000);
    await until("the light's form in the side bar", () => page.evaluate(`!!document.querySelector(".lighting-session input.lighting-num")`), 30000);
    await page.evaluate(`(async () => { const b = [...document.querySelectorAll(".lighting-session button")].find((x) => x.textContent === "Done"); b.click(); await new Promise((r) => setTimeout(r, 500)); await w3.editors.open(w3.workspace.files().map((f) => f.path).find((p) => /^map\\/[0-9a-f-]{36}\\.mdl$/i.test(p)), "w3.lightingEditor"); })()`);
    await until("the Lighting Editor", () => page.evaluate(`!!document.querySelector(".lighting-editor.form-body input.lighting-num")`), 30000);
    const path = await page.evaluate(`w3.editors.activePath()`);
    const field = `document.querySelector(".lighting-editor td.lighting-tangent input.lighting-num")`;
    if (!(await page.evaluate(`!!${field}`))) { fail("no Hermite key shows tangent boxes"); return; }
    if (await page.evaluate(`w3.editors.isDirty(${lit(path)})`)) fail("the model counts as changed before an edit");
    await typeInto(page, field, "0.625");
    await settled(page);
    if (!(await page.evaluate(`w3.editors.isDirty(${lit(path)})`))) fail("a typed tangent didn't mark the model changed");
    await k.save();
    const text = readFileSync(join(k.root, path), "utf8");
    if (!/InTan \{[^}]*0\.625/.test(text) && !/OutTan \{[^}]*0\.625/.test(text)) fail("the saved model has no tangent 0.625");
  } finally {
    await page.evaluate(`(() => { if (window.__tanQuick) w3.window.quickPick = window.__tanQuick; delete window.__tanQuick; })()`);
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } catch (e) { found.push(`Lighting Editor tangents: ${e.message}`); } finally { await restoreWindow(page); }
}

/** The Lighting Editor refuses numbers a lighting model's float can't hold (app/src/builtin/lighting-editor/numbers.ts): a
 *  value typed as 1e39 or an hour past the day is refused with why, the box shows the value kept, the model isn't
 *  changed; 0.31 is taken (control, one change). */
async function lightNumbersRefused(page, found) {
  try {
  const fail = (what) => found.push(`Lighting Editor numbers: ${what}`);
  const k = await heightKit(page, "LightRefuse");
  await page.evaluate(`w3.editors.closeAll()`);
  await page.evaluate(`(() => { window.__refuseQuick = w3.window.quickPick; w3.window.quickPick = async (items) => items[0]; w3.commands.execute("w3.lighting.show"); })()`);
  try {
    await until("the Lighting view's Customize button", () => page.evaluate(`(() => { const b = [...document.querySelectorAll(".lighting-section button")].find((x) => x.textContent === "Customize…"); b?.click(); return !!b; })()`), 20000);
    await until("the light's form in the side bar", () => page.evaluate(`!!document.querySelector(".lighting-session input.lighting-num")`), 30000);
      await page.evaluate(`(async () => { const b = [...document.querySelectorAll(".lighting-session button")].find((x) => x.textContent === "Done"); b.click(); await new Promise((r) => setTimeout(r, 500)); await w3.editors.open(w3.workspace.files().map((f) => f.path).find((p) => /^map\\/[0-9a-f-]{36}\\.mdl$/i.test(p)), "w3.lightingEditor"); })()`);
      await until("the Lighting Editor", () => page.evaluate(`!!document.querySelector(".lighting-editor.form-body input.lighting-num")`), 30000);
    const path = await page.evaluate(`w3.editors.activePath()`);
    const dirty = () => page.evaluate(`w3.editors.isDirty(${lit(path)})`);
    const field = `document.querySelector("input.lighting-num")`;
    const dirtyWas = await dirty();
    const was = await page.evaluate(`${field}.value`);
    for (const bad of ["1e39", "-1e39", "abc"]) {
      await k.clearToasts();
      await typeInto(page, field, bad);
      await settled(page);
      const said = await k.toasts();
      if (!/must be a number from -3\.4e38 to 3\.4e38/.test(said)) fail(`a value typed as ${bad} said "${said}"`);
      if (await page.evaluate(`${field}.value`) !== was) fail(`a value typed as ${bad} shows ${await page.evaluate(`${field}.value`)}, not the kept ${was}`);
      if (await dirty() !== dirtyWas) fail(`a value typed as ${bad} changed the model`);
    }
    // An hour past the day (the key times of the first day track).
    const hour = `[...document.querySelectorAll("input.lighting-num")].find((e) => e.step === "0.25")`;
    if (await page.evaluate(`!!${hour}`)) {
      const hourWas = await page.evaluate(`${hour}.value`);
      await k.clearToasts();
      await typeInto(page, hour, "25");
      await settled(page);
      if (!/Hour must be a number from 0 to 24/.test(await k.toasts()) || await page.evaluate(`${hour}.value`) !== hourWas || await dirty() !== dirtyWas) fail("an hour of 25 wasn't refused with the box and the model kept");
    } else fail("the lighting panel has no Hour box (step 0.25): the hour-25 refusal wasn't checked");
    await typeInto(page, field, was === "0.31" ? "0.32" : "0.31");
    await settled(page);
    if (!(await dirty())) fail("0.31 wasn't taken (control)");
  } finally {
    await page.evaluate(`(() => { if (window.__refuseQuick) w3.window.quickPick = window.__refuseQuick; delete window.__refuseQuick; })()`);
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } catch (e) { found.push(`Lighting Editor numbers: ${e.message}`); } finally { await restoreWindow(page); }
}

export { addPathReady, aiAllBut, aiDocTools, aiNumbersRefused, aiTestRun, lightNumbersRefused, lightSideBar,
  lightTangents, soundEditorColorTools, soundEditorKeys, soundNumbersRefused };
