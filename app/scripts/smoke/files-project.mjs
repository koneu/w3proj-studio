// The app smoke test's check of a files project: a folder with no w3proj.toml opened for its files.
// app-smoke.mjs runs it: its runner, shared helpers, --only map and CHECKS table are there.

import { cli, existsSync, game, join, lit, mkdirSync, readFileSync, resolve, restoreWindow, rmSync, settled,
  spawnSync, until, work, writeFileSync } from "../app-smoke.mjs";

/** A tiny model written as text (parsed by the model viewer), naming Textures/Tiny.tga. */
const TINY_MDL = `Version {
\tFormatVersion 800,
}
Model "Tiny" {
\tNumGeosets 1,
\tBlendTime 150,
\tMinimumExtent { -1, -1, 0 },
\tMaximumExtent { 1, 1, 1 },
\tBoundsRadius 2,
}
Sequences 1 {
\tAnim "Stand" {
\t\tInterval { 0, 1000 },
\t\tMinimumExtent { -1, -1, 0 },
\t\tMaximumExtent { 1, 1, 1 },
\t\tBoundsRadius 2,
\t}
}
Textures 1 {
\tBitmap {
\t\tImage "Textures/Tiny.tga",
\t\tWrapWidth,
\t\tWrapHeight,
\t}
}
Materials 1 {
\tMaterial {
\t\tLayer {
\t\t\tFilterMode None,
\t\t\tstatic TextureID 0,
\t\t\tstatic Alpha 1,
\t\t}
\t}
}
Geoset {
\tVertices 3 {
\t\t{ 0, 0, 0 },
\t\t{ 1, 0, 0 },
\t\t{ 0, 1, 0 },
\t}
\tNormals 3 {
\t\t{ 0, 0, 1 },
\t\t{ 0, 0, 1 },
\t\t{ 0, 0, 1 },
\t}
\tTVertices 3 {
\t\t{ 0, 0 },
\t\t{ 1, 0 },
\t\t{ 0, 1 },
\t}
\tVertexGroup {
\t\t0,
\t\t0,
\t\t0,
\t}
\tFaces 1 3 {
\t\tTriangles {
\t\t\t{ 0, 1, 2, },
\t\t}
\t}
\tGroups 1 1 {
\t\tMatrices { 0 },
\t}
\tMinimumExtent { 0, 0, 0 },
\tMaximumExtent { 1, 1, 0 },
\tBoundsRadius 1,
\tMaterialID 0,
}
Bone "Root" {
\tObjectId 0,
\tGeosetId 0,
\tGeosetAnimId None,
}
PivotPoints 1 {
\t{ 0, 0, 0 },
}
`;

/** Opening a folder with no w3proj.toml: the question (nothing written before the answer), Cancel leaves the folder as it
 *  was, Create and Open writes `[project] kind = "files"` and opens it; then the Explorer lists the whole folder, the model
 *  viewer opens its model, what needs a map refuses with one sentence (Pack, Problems, the map's views, w3proj pack/check),
 *  no Problems run starts, and opening the folder again asks nothing. */
async function filesProject(page, found) {
  const fail = (what) => found.push(`files project: ${what}`);
  const dir = join(work, "files-project", "Folder");
  const other = join(work, "files-project", "Cancelled");
  rmSync(join(work, "files-project"), { recursive: true, force: true });
  for (const d of [join(dir, "Models"), join(dir, "Textures"), other]) mkdirSync(d, { recursive: true });
  writeFileSync(join(dir, "Models", "tiny.mdl"), TINY_MDL);
  // A 2x2 uncompressed 32-bit TGA, made here.
  writeFileSync(join(dir, "Textures", "Tiny.tga"), Buffer.concat([Buffer.from([0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, 0, 32, 8]), Buffer.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255])]));
  writeFileSync(join(dir, "notes.txt"), "just a note\n");
  writeFileSync(join(other, "a.txt"), "a\n");
  const manifest = join(dir, "w3proj.toml");
  const toast = () => page.evaluate(`[...document.querySelectorAll(".toast")].map((t) => ({ text: t.querySelector(".toast-body")?.textContent ?? "", buttons: [...t.querySelectorAll("button:not(.toast-close)")].map((b) => b.textContent) }))`);
  const press = (label) => page.evaluate(`(() => { const b = [...document.querySelectorAll(".toast button")].find((x) => x.textContent === ${lit(label)}); if (!b) return false; b.click(); return true; })()`);
  const sameFolder = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
  const problemsOf = (action) => action().then(() => null, (e) => String(e?.message ?? e));
  try {
    await page.evaluate(`w3.editors.closeAll()`);

    // 1. The question, then Cancel: nothing written, the project open before stays.
    const before = await page.evaluate(`w3.workspace.project()?.root ?? null`);
    await page.evaluate(`void (window.__filesOpen = w3.commands.execute("w3.project.open", ${lit(other)}).then(() => "done", (e) => String(e)))`);
    await until("the question", async () => (await toast()).some((t) => t.text.includes("has no w3proj.toml")), 15000).catch(() => fail("a folder without w3proj.toml asked nothing"));
    const asked = (await toast()).find((t) => t.text.includes("has no w3proj.toml"));
    if (asked) {
      if (!asked.text.startsWith(other) || !asked.text.endsWith("Create one to open it as a files project?")) fail(`the question reads ${lit(asked.text)}`);
      if (JSON.stringify(asked.buttons) !== JSON.stringify(["Create and Open", "Cancel"])) fail(`the question's buttons are ${lit(asked.buttons)}`);
    }
    if (existsSync(join(other, "w3proj.toml"))) fail("a w3proj.toml was written before the user answered");
    await press("Cancel");
    await until("the open to end", () => page.evaluate(`window.__filesOpen.then(() => true)`), 15000);
    if (existsSync(join(other, "w3proj.toml"))) fail("Cancel still wrote a w3proj.toml");
    if ((await page.evaluate(`w3.workspace.project()?.root ?? null`)) !== before) fail("Cancel changed the open project");
    if ((await toast()).some((t) => t.text.includes("has no w3proj.toml"))) fail("the question stayed on screen after Cancel");

    // 2. Create and Open.
    await page.evaluate(`void (window.__filesOpen = w3.commands.execute("w3.project.open", ${lit(dir)}).then(() => "done", (e) => String(e)))`);
    await until("the question", async () => (await toast()).some((t) => t.text.includes("has no w3proj.toml")), 15000).catch(() => fail("the question didn't come for the second folder"));
    if (existsSync(manifest)) fail("a w3proj.toml was written before the user answered");
    await press("Create and Open");
    const result = await until("the open to end", () => page.evaluate(`window.__filesOpen`), 30000);
    if (result !== "done") fail(`opening failed: ${result}`);
    if (!existsSync(manifest)) fail("Create and Open wrote no w3proj.toml");
    else if (!/^\[project\]\nkind = "files"$/m.test(readFileSync(manifest, "utf8"))) fail(`w3proj.toml has no [project] kind = "files": ${lit(readFileSync(manifest, "utf8"))}`);
    const project = await page.evaluate(`(() => { const p = w3.workspace.project(); return p ? { root: p.root, kind: p.manifest?.project?.kind ?? null } : null; })()`);
    if (!project || !sameFolder(project.root, dir) || project.kind !== "files") fail(`the project open is ${lit(project)}`);
    if ((await toast()).some((t) => t.text.includes("has no w3proj.toml"))) fail("the question stayed on screen after Create and Open");

    // 3. The Explorer lists the whole folder, not only map/.
    await page.evaluate(`w3.views.show("explorer")`);
    await until("the folder's files listed", () => page.evaluate(`(() => { const f = w3.workspace.files().map((x) => x.path); return ["Models/tiny.mdl", "Textures/Tiny.tga", "notes.txt", "w3proj.toml"].every((p) => f.includes(p)); })()`), 15000)
      .catch(async () => fail(`the file list is ${lit(await page.evaluate(`w3.workspace.files().map((x) => x.path)`))}`));
    const shown = await page.evaluate(`document.querySelector(".sidebar")?.textContent ?? ""`);
    for (const name of ["Models", "Textures", "notes.txt"]) if (!shown.includes(name)) fail(`the Explorer doesn't show ${name}`);

    // 4. The model viewer opens the model; a text file opens in the text editor.
    await page.evaluate(`void w3.editors.open("Models/tiny.mdl", "w3.modelViewer")`);
    await until("the model viewer", () => page.evaluate(`w3Workbench.editors.tabs.some((t) => t.path === "Models/tiny.mdl" && t.providerId === "w3.modelViewer")`), 20000)
      .catch(async () => fail(`the model didn't open in the model viewer: ${lit(await page.evaluate(`w3Workbench.editors.tabs.map((t) => [t.path, t.providerId])`))}`));
    await page.evaluate(`void w3.editors.open("notes.txt")`);
    await until("the text editor", () => page.evaluate(`w3Workbench.editors.tabs.some((t) => t.path === "notes.txt" && t.providerId === "w3.textEditor")`), 20000).catch(() => fail("notes.txt didn't open in the text editor"));

    // The texture beside the model, found in the folder (it is no game file): not missing.
    await until("the folder model's texture", async () => (await page.evaluate(`document.querySelectorAll(".model-list .model-dot").length`)) > 0 && (await page.evaluate(`document.querySelectorAll(".model-list .model-dot.pending").length`)) === 0, 30000).catch(() => fail("the folder model's texture never finished loading"));
    if ((await page.evaluate(`document.querySelectorAll(".model-list .model-dot.missing").length`)) !== 0) fail(`the texture beside the model wasn't found: ${await page.evaluate(`document.querySelector(".model-list")?.innerText`)}`);

    // 4b. A plain open: a texture shows in the texture viewer; a sound file in the Sound Player (a binary file is
    // shown in the Sound Player).
    const plain = async (path) => {
      await page.evaluate(`void w3.editors.open(${lit(path)})`);
      await until(`a tab for ${path}`, () => page.evaluate(`w3Workbench.editors.tabs.some((t) => t.path === ${lit(path)})`), 20000);
      return page.evaluate(`w3Workbench.editors.tabs.find((t) => t.path === ${lit(path)}).providerId`);
    };
    const image = await plain("Textures/Tiny.tga");
    if (image !== "w3.imageViewer") fail(`a .tga opened in ${image}, not the texture viewer`);
    await page.evaluate(`w3.workspace.writeBytes("sound.flac", new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 0]))`);
    const flac = await plain("sound.flac");
    if (flac !== "w3.soundPlayer") fail(`a .flac opened in ${flac}, not the Sound Player`);
    // Eight bytes of "flac" can't be decoded: one sentence and the way to the binary viewer, not a player.
    await until("the sentence for a sound that can't be decoded", () => page.evaluate(`/can't be played/.test(document.querySelector(".editor-error")?.textContent ?? "") && [...document.querySelectorAll(".editor-error button")].some((b) => b.textContent === "Open in Binary Viewer")`), 20000)
      .catch(async () => fail(`an undecodable .flac shows ${lit(await page.evaluate(`document.querySelector(".editor-area")?.innerText?.slice(0, 200) ?? document.body.innerText.slice(0, 200)`))}`));

    // 4c. A real .mdx copied out of the game: opened by a plain open, it goes to the model viewer, draws geometry, and its
    // texture is found in the game's files (nothing of it is in the repo).
    if (!game) console.log("  files project: no game here, the .mdx step is skipped");
    else {
      await page.evaluate(`w3.editors.closeAll()`);
      const mdx = "Models/Footman.mdx";
      const copied = await page.evaluate(`(async () => { try { await w3.workspace.writeBytes(${lit(mdx)}, await w3Workbench.game.read("Units/Human/Footman/Footman.mdx")); return true; } catch (e) { return String(e); } })()`);
      if (copied !== true) fail(`the game's Footman.mdx couldn't be copied: ${copied}`);
      else {
        const provider = await plain(mdx);
        if (provider !== "w3.modelViewer") fail(`an .mdx opened in ${provider}, not the model viewer`);
        const dots = (c) => page.evaluate(`document.querySelectorAll(".model-list .model-dot${c}").length`);
        await until("the model's textures", async () => (await dots("")) > 0 && (await dots(".pending")) === 0, 30000).catch(() => fail("the model viewer's textures didn't finish loading"));
        if ((await dots(".missing")) !== 0) fail(`${await dots(".missing")} textures of the model are missing: they weren't found in the game's files: ${await page.evaluate(`document.querySelector(".model-list")?.innerText`)}`);
        const stats = await page.evaluate(`(document.querySelector(".model-facts")?.textContent ?? "").match(/([\\d,.]+) vertices/)?.[1] ?? null`);
        if (!stats || Number(stats.replace(/\D/g, "")) <= 0) fail(`the model viewer drew no geometry: ${stats}: ${await page.evaluate(`document.querySelector(".model-side")?.innerText?.slice(0, 300)`)}`);
      }
    }

    // 5. What needs a map refuses with one sentence; its commands, views and menus are held back.
    for (const id of ["w3.project.pack", "w3.project.testMap", "w3.project.syncFromMap", "w3.problems.run", "w3.terrain.open", "w3.triggers.open"]) {
      const why = await problemsOf(() => page.evaluate(`w3.commands.execute(${lit(id)})`));
      if (!why || !/files project.*no map/.test(why)) fail(`${id} wasn't refused for a files project: ${lit(why)}`);
    }
    const packWhy = await problemsOf(() => page.evaluate(`w3.commands.execute("w3.project.pack")`));
    if (packWhy && !packWhy.includes("it has no map to") ) fail(`Pack's refusal: ${lit(packWhy)}`);
    if ((await page.evaluate(`w3Workbench.blockedNow("map")`)) === undefined) fail("a menu entry that needs a map isn't greyed out");
    if ((await page.evaluate(`w3Workbench.blockedNow("project")`)) !== undefined) fail("a menu entry that needs a project is greyed out");
    const bar = await page.evaluate(`[...document.querySelectorAll(".activitybar button")].map((b) => b.title)`);
    for (const gone of ["Problems", "Terrain", "Triggers", "Object Editor", "Checkpoints", "Scenario"]) if (bar.includes(gone)) fail(`the activity bar still has ${gone}`);
    for (const kept of ["Explorer", "Source Control"]) if (!bar.includes(kept)) fail(`the activity bar lost ${kept}: ${lit(bar)}`);
    const status = await page.evaluate(`[...document.querySelectorAll(".statusbar *")].map((e) => e.textContent).join("|")`);
    if (/Build|To Game|▶ Test/.test(status)) fail(`the status bar still offers a build or test: ${lit(status)}`);
    // No Problems run started on its own: a save of a text file is what would have started one, with the setting on.
    await page.evaluate(`w3.settings.set("problems.autoRun", true)`);
    await page.evaluate(`w3.workspace.writeText("notes.txt", "changed\\n")`);
    await settled(page);
    await new Promise((r) => setTimeout(r, 3500));
    if (await page.evaluate(`!!document.querySelector(".problem-row, .problems-summary")`)) fail("Problems ran in a files project");
    if (existsSync(join(dir, "build"))) fail("something was made in build/");
    if (existsSync(join(dir, "map"))) fail("a map/ folder was made");

    // The CLI: pack and check say the same, and write nothing.
    for (const verb of ["pack", "check"]) {
      const r = spawnSync(cli, [verb, dir, "--game", "none"], { encoding: "utf8" });
      if (r.status === 0 || !(r.stderr + r.stdout).includes(`is a files project (w3proj.toml [project] kind = "files"): it has no map to ${verb}`)) fail(`w3proj ${verb} on a files project: ${lit((r.stdout + r.stderr).slice(-200))}`);
    }

    // 6. The same folder opened again asks nothing.
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`void (window.__filesOpen = w3.commands.execute("w3.project.open", ${lit(dir)}).then(() => "done", (e) => String(e)))`);
    const again = await until("the second open to end", () => page.evaluate(`window.__filesOpen`), 20000);
    if (again !== "done") fail(`opening the folder again failed: ${again}`);
    if ((await toast()).some((t) => t.text.includes("has no w3proj.toml"))) fail("opening a files project again asked the question");
    if (readFileSync(manifest, "utf8").split("[project]").length !== 2) fail("opening again changed the manifest");
  } finally {
    await page.evaluate(`document.querySelectorAll(".toast").forEach((t) => t.querySelector("button.toast-close")?.click())`).catch(() => {});
    await page.evaluate(`w3.settings.set("problems.autoRun", undefined)`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** A sound file of a files project opens in the Sound Player: its facts, Play moving the position, the tab's close
 *  stopping it, "Open With" still offering the binary viewer. The wav is made here (3 s of a quiet tone, 8000 Hz, mono). */
async function soundFilePlayer(page, found) {
  const fail = (what) => found.push(`sound file player: ${what}`);
  const dir = join(work, "sound-file-player");
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const frames = 24000, data = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) data.writeInt16LE(Math.round(Math.sin(i / 6) * 3000), i * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22); head.writeUInt32LE(8000, 24); head.writeUInt32LE(16000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write("data", 36); head.writeUInt32LE(data.length, 40);
  writeFileSync(join(dir, "tone.wav"), Buffer.concat([head, data]));
  try {
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`void (window.__sfp = w3.commands.execute("w3.project.open", ${lit(dir)}).then(() => "done", (e) => String(e)))`);
    // The folder has no w3proj.toml: the question, answered as a user does.
    await until("the question", () => page.evaluate(`[...document.querySelectorAll(".toast button")].some((b) => b.textContent === "Create and Open")`), 15000);
    await page.evaluate(`[...document.querySelectorAll(".toast button")].find((b) => b.textContent === "Create and Open").click()`);
    const opened = await until("the project open", () => page.evaluate(`window.__sfp`), 30000);
    if (opened !== "done") return fail(`opening the folder failed: ${opened}`);
    await page.evaluate(`void w3.editors.open("tone.wav")`);
    await until("the tab", () => page.evaluate(`w3Workbench.editors.tabs.some((t) => t.path === "tone.wav")`), 20000);
    const provider = await page.evaluate(`w3Workbench.editors.tabs.find((t) => t.path === "tone.wav").providerId`);
    if (provider !== "w3.soundPlayer") return fail(`a plain open of a .wav went to ${provider}`);
    await until("the player", () => page.evaluate(`!!document.querySelector(".snd-player .snd-facts")`), 20000);
    const facts = await page.evaluate(`document.querySelector(".snd-player .snd-facts").textContent`);
    for (const want of ["WAV", "0:03.0", "8000 Hz", "1 (mono)"]) if (!facts.includes(want)) fail(`the facts lack ${want}: ${lit(facts)}`);
    const position = () => page.evaluate(`document.querySelector(".snd-pos")?.textContent ?? ""`);
    if (!(await position()).startsWith("0:00.0 / 0:03.0")) fail(`the position reads ${lit(await position())} before Play`);
    const live = () => page.evaluate(`w3Audio.live().filter((a) => a.src.startsWith("blob:") && !a.paused).length`);
    await page.evaluate(`[...document.querySelectorAll(".snd-controls button")].find((b) => b.textContent.includes("Play")).click()`);
    await until("the position to move", async () => !(await position()).startsWith("0:00.0 /"), 20000)
      .catch(async () => fail(`Play didn't move the position: ${lit(await position())}`));
    if ((await live()) < 1) fail("nothing is playing after Play");
    if (!(await page.evaluate(`w3Audio.live().filter((a) => a.src.startsWith("blob:")).every((a) => a.muted)`))) fail("a sound of the run isn't muted");
    // Pause holds the position; Stop returns to the start.
    await page.evaluate(`[...document.querySelectorAll(".snd-controls button")].find((b) => b.textContent.includes("Pause")).click()`);
    await until("paused", async () => (await live()) === 0, 10000).catch(() => fail("Pause left the sound playing"));
    await page.evaluate(`[...document.querySelectorAll(".snd-controls button")].find((b) => b.textContent.includes("Stop")).click()`);
    if (!(await position()).startsWith("0:00.0 /")) fail(`after Stop the position reads ${lit(await position())}`);
    // Play again, then close the tab: it stops.
    await page.evaluate(`[...document.querySelectorAll(".snd-controls button")].find((b) => b.textContent.includes("Play")).click()`);
    await until("playing again", async () => (await live()) >= 1, 20000).catch(() => fail("Play after Stop didn't play"));
    await page.evaluate(`w3.editors.closeAll()`);
    await until("the sound to stop", async () => (await live()) === 0, 10000).catch(() => fail("closing the tab left the sound playing"));
    // "Open With" still offers the binary viewer.
    const options = await page.evaluate(`w3Workbench.editors.candidates("tone.wav").map((c) => c.id)`);
    if (!options.includes("w3.hexViewer") || !options.includes("w3.soundPlayer")) fail(`the editors offered for a .wav are ${lit(options)}`);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

export { filesProject, soundFilePlayer };
