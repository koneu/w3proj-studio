// The app smoke test's checks of source control: merges, history and checkpoints.
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { basename, cli, cpSync, dirname, existsSync, FIXTURE, game, Hands, heightKit, join, lit, mcpTool, mkdirSync, readdirSync,
  readFileSync, relative, restoreWindow, rmSync, run, settled, sleep, spawnSync, statSync, until, work, writeFileSync } from "../app-smoke.mjs";

/** The merge editor: a real merge conflict (git, in a scratch project) in a text file, a JSON file of keyed entries and a
 *  third file. The text file is solved per conflict (Accept Both, Accept Incoming), the JSON merges by entry (only the
 *  entry both sides changed is a conflict; Accept Current), Complete Merge writes and stages each; discarding the third,
 *  still conflicted file asks for a version and checks out the base. */
async function sourceControlMerge(page, found) {
  try {
  const fail = (what) => found.push(`source control merge: ${what}`);
  const folder = join(work, "scm-merge");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await mcpTool(page)("new_map", { name: "ScmMerge", width: 64, height: 64, folder });
  const root = await page.evaluate(`w3.workspace.project().root`);
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(root) };
  const git = (...args) => spawnSync("git", ["-c", "user.name=Smoke", "-c", "user.email=smoke@example.invalid", ...args], { cwd: root, encoding: "utf8", env });
  if (git("init", "-q", "-b", "main").status !== 0) return fail("git init failed");
  mkdirSync(join(root, "merge"), { recursive: true });
  const units = (list) => JSON.stringify({ format: "w3proj.units/1", units: list }, null, 2) + "\n";
  const unit = (editorId, player = 0, extra = {}) => ({ id: "hfoo", editorId, player, ...extra });
  const notes = (a, b) => `top\n${a}\nmiddle\nmore\nmore\n${b}\nend\n`;
  const files = {
    "merge/notes.txt": [notes("a0", "b0"), notes("a-ours", "b-ours"), notes("a-theirs", "b-theirs")],
    "merge/units.json": [units([unit(1), unit(2), unit(3)]), units([unit(1, 5), unit(2, 0, { angle: 1 }), unit(3), unit(4)]), units([unit(1, 7), unit(2, 9), unit(5)])],
    "merge/third.txt": ["base\n", "ours\n", "theirs\n"],
  };
  const put = (i) => { for (const [f, v] of Object.entries(files)) writeFileSync(join(root, f), v[i]); };
  put(0);
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  git("switch", "-q", "-c", "other");
  put(2);
  git("commit", "-q", "-am", "theirs");
  git("switch", "-q", "main");
  put(1);
  git("commit", "-q", "-am", "ours");
  const merged = git("merge", "--no-edit", "other");
  if (merged.status === 0) return fail("the scratch merge had no conflict");
  const unmerged = () => git("ls-files", "-u").stdout.split("\n").filter(Boolean).map((l) => l.split("\t")[1]);
  if (lit([...new Set(unmerged())].sort()) !== lit(["merge/notes.txt", "merge/third.txt", "merge/units.json"])) return fail(`the conflicts are ${lit(unmerged())}`);
  await page.evaluate(`(() => {
    window.__asked = [];
    w3.window.showWarning = async (m) => { window.__asked.push(m); return /in conflict/.test(m) ? "Base" : /not resolved/.test(m) ? "Complete" : "Discard"; };
  })()`);
  await page.evaluate(`w3.workspace.refresh().then(() => w3.commands.execute("w3.scm.show"))`);
  await page.evaluate(`w3.commands.execute("w3.scm.refresh")`);
  const conflicts = () => page.evaluate(`document.querySelectorAll(".merge-conflict").length`);
  const click = (n, cls) => page.evaluate(`document.querySelector('.merge-conflict[data-conflict="${n}"] .${cls}').click()`);
  const resultText = () => page.evaluate(`document.querySelector(".merge-result .cm-content").textContent`);
  const complete = async (path) => {
    await page.evaluate(`document.querySelector(".merge-complete").click()`);
    await until(`${path} staged`, () => !unmerged().includes(path), 15000).catch(() => fail(`Complete Merge left ${path} unmerged`));
    await settled(page);
  };

  // The text file: two conflicts; Accept Both on the first, Accept Incoming on the second.
  await page.evaluate(`w3.commands.execute("w3.scm.resolve", "merge/notes.txt")`);
  await until("the merge editor", async () => (await conflicts()) === 2, 20000).catch(async () => fail(`the merge editor shows ${await conflicts()} conflicts for the text file, not 2`));
  if (!/a0/.test(await resultText())) fail(`before any choice the Result doesn't hold the base: ${lit(await resultText())}`);
  await click(0, "merge-both");
  await click(1, "merge-theirs");
  await until("the Result built from the choices", async () => /a-oursa-theirs/.test(await resultText()) && /b-theirs/.test(await resultText()), 10000).catch(async () => fail(`the Result is ${lit(await resultText())}`));
  await complete("merge/notes.txt");
  if (readFileSync(join(root, "merge/notes.txt"), "utf8") !== "top\na-ours\na-theirs\nmiddle\nmore\nmore\nb-theirs\nend\n") fail(`the text file holds ${lit(readFileSync(join(root, "merge/notes.txt"), "utf8"))}`);
  if (git("diff", "--name-only", "--cached", "--", "merge/notes.txt").stdout.trim() === "" && git("status", "--porcelain", "--", "merge/notes.txt").stdout.startsWith("UU")) fail("the text file isn't staged");

  // The JSON file: by entry, one conflict (unit 1's player); unit 2's fields, 4 and 5 merge on their own.
  await page.evaluate(`w3.commands.execute("w3.scm.resolve", "merge/units.json")`);
  await until("the merge editor for JSON", async () => (await conflicts()) === 1, 20000).catch(async () => fail(`the merge editor shows ${await conflicts()} conflicts for the JSON file, not 1 (entries not merged by id?)`));
  if (!/merged by entry/.test(await page.evaluate(`document.querySelector(".merge-pane .diff-head").textContent`))) fail("the JSON file wasn't merged by entry");
  await click(0, "merge-ours");
  await until("the Result with Current", async () => /"editorId": 5/.test(await resultText()), 10000).catch(async () => fail(`the JSON Result is ${lit(await resultText())}`));
  await complete("merge/units.json");
  let out;
  try { out = JSON.parse(readFileSync(join(root, "merge/units.json"), "utf8")); } catch (e) { return fail(`the merged JSON doesn't parse: ${e.message}`); }
  const summary = out.units.map((u) => `${u.editorId}:${u.player}:${u.angle ?? ""}`).join(",");
  if (summary !== "1:5:,2:9:1,5:0:,4:0:") fail(`the merged units are ${summary}`);

  // Discarding the file that's still in conflict asks which version stays, and takes the base (control: nothing else asked).
  await page.evaluate(`w3.commands.execute("w3.scm.discardAll")`);
  await until("the conflict resolved by discarding", () => !unmerged().length, 20000).catch(() => fail("Discard on a conflicted file left it unmerged"));
  await settled(page);
  if (readFileSync(join(root, "merge/third.txt"), "utf8") !== "base\n") fail(`discarding with Base left ${lit(readFileSync(join(root, "merge/third.txt"), "utf8"))}`);
  if (!(await page.evaluate(`window.__asked.some((m) => /in conflict/.test(m))`))) fail("discarding a conflicted file asked no question about the version");
  } finally {
    await restoreWindow(page).catch(() => {});
  }
}

/** The merge editor on a map's own files: a made map (an object with a hit points field and a name, and a script trigger)
 *  merged from two branches that change the same fields and the same line. The object file (one file per object, merged
 *  by entry) shows its two conflicts and merges the field only the incoming branch added on its own; the trigger's text
 *  shows one. The two are resolved by clicks, saved by Complete Merge; the merged files parse, pack (`w3proj pack`) and the
 *  packed map unpacks again with the resolved values. */
async function sourceControlMergeProject(page, found) {
  try {
  const fail = (what) => found.push(`source control merge of a map: ${what}`);
  const folder = join(work, "scm-merge-map");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  const tool = mcpTool(page);
  await tool("new_map", { name: "ScmMergeMap", width: 64, height: 64, folder });
  const id = JSON.parse(await tool("create_object", { kind: "units", base: "hfoo", name: "Merge Unit" })).id;
  await tool("set_object_fields", { kind: "units", id, changes: [{ field: "uhpm", value: 400 }] });
  await tool("create_script_trigger", { name: "Merge Trigger", script: 'function InitTrig_Merge_Trigger takes nothing returns nothing\n    call BJDebugMsg("base")\nendfunction\n' });
  const root = await page.evaluate(`w3.workspace.project().root`);
  const unitFile = join(root, "map", "objects", "units", "custom", `${id}.json`);
  const triggerFile = join(root, "map", "triggers", "Initialization", "Merge_Trigger.j");
  await until("the object and the trigger on disk", async () => existsSync(unitFile) && existsSync(triggerFile) && /"uhpm"/.test(readFileSync(unitFile, "utf8")), 20000);
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(root) };
  const git = (...args) => spawnSync("git", ["-c", "user.name=Smoke", "-c", "user.email=smoke@example.invalid", ...args], { cwd: root, encoding: "utf8", env });
  if (git("init", "-q", "-b", "main").status !== 0) return fail("git init failed");
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const edit = (hp, name, mods, word) => {
    let text = readFileSync(unitFile, "utf8");
    text = text.replace('"value": 400}', `"value": ${hp}}${mods}`).replace('"value": "Merge Unit"', `"value": "Merge Unit (${name})"`);
    writeFileSync(unitFile, text);
    writeFileSync(triggerFile, readFileSync(triggerFile, "utf8").replace('"base"', `"${word}"`));
  };
  git("switch", "-q", "-c", "other");
  edit(650, "theirs", ',\n      {"field": "umvs", "type": "int", "value": 300}', "theirs");
  git("commit", "-q", "-am", "theirs");
  git("switch", "-q", "main");
  edit(500, "ours", "", "ours");
  git("commit", "-q", "-am", "ours");
  if (git("merge", "--no-edit", "other").status === 0) return fail("the scratch merge had no conflict");
  const unmerged = () => [...new Set(git("ls-files", "-u").stdout.split("\n").filter(Boolean).map((l) => l.split("\t")[1]))].sort();
  const rel = (f) => relative(root, f).replace(/\\/g, "/");
  if (lit(unmerged()) !== lit([rel(triggerFile), rel(unitFile)].sort())) return fail(`the conflicts are ${lit(unmerged())}`);
  await page.evaluate(`w3.workspace.refresh().then(() => w3.commands.execute("w3.scm.show"))`);
  await page.evaluate(`w3.commands.execute("w3.scm.refresh")`);
  const conflicts = () => page.evaluate(`document.querySelectorAll(".merge-conflict").length`);
  const click = (n, cls) => page.evaluate(`document.querySelector('.merge-conflict[data-conflict="${n}"] .${cls}').click()`);
  const resultText = () => page.evaluate(`document.querySelector(".merge-result .cm-content").textContent`);
  const labels = () => page.evaluate(`[...document.querySelectorAll(".merge-conflict-head code")].map((e) => e.textContent)`);
  const complete = async (path) => {
    await page.evaluate(`document.querySelector(".merge-complete").click()`);
    await until(`${path} staged`, () => !unmerged().includes(path), 15000).catch(() => fail(`Complete Merge left ${path} unmerged`));
    await settled(page);
  };
  /** Both panes and the Result hold text one can read: lines of the file, not an empty or placeholder box. */
  const readable = async (what, word, incomingWord = word) => {
    const panes = await page.evaluate(`[...document.querySelectorAll(".merge-sides .cm-content")].map((e) => e.textContent)`);
    if (panes.length !== 2 || !panes[0].includes(incomingWord) || !panes[1].includes(word)) fail(`${what}: the panes hold ${lit(panes.map((t) => t.slice(0, 60)))}`);
    if (!(await resultText()).includes(word)) fail(`${what}: the Result is ${lit((await resultText()).slice(0, 80))}`);
  };

  await page.evaluate(`w3.commands.execute("w3.scm.resolve", ${lit(rel(unitFile))})`);
  await until("the object's merge editor", async () => (await conflicts()) === 2, 20000).catch(async () => fail(`the object file shows ${await conflicts()} conflicts, not 2`));
  const names = await labels();
  if (lit(names) !== lit(["data.mods[uhpm||].value", "skin.mods[unam||].value"])) fail(`the object's conflicts are labelled ${lit(names)}`);
  await readable("object", `"uhpm"`, `"umvs"`);
  await click(0, "merge-theirs");
  await click(1, "merge-ours");
  await until("the Result with both choices", async () => /650/.test(await resultText()) && /Merge Unit \(ours\)/.test(await resultText()), 10000).catch(async () => fail(`the object's Result is ${lit(await resultText())}`));
  await complete(rel(unitFile));

  await page.evaluate(`w3.commands.execute("w3.scm.resolve", ${lit(rel(triggerFile))})`);
  await until("the trigger's merge editor", async () => (await conflicts()) === 1, 20000).catch(async () => fail(`the trigger shows ${await conflicts()} conflicts, not 1`));
  await readable("trigger", "InitTrig_Merge_Trigger");
  await click(0, "merge-theirs");
  await until("the trigger's Result", async () => /theirs/.test(await resultText()) && !/ours/.test(await resultText()), 10000).catch(async () => fail(`the trigger's Result is ${lit(await resultText())}`));
  await complete(rel(triggerFile));
  if (unmerged().length) fail(`still unmerged: ${lit(unmerged())}`);

  // The merged object parses with the resolved values and the field theirs added alone; the merged script is theirs.
  let unit;
  try { unit = JSON.parse(readFileSync(unitFile, "utf8")); } catch (e) { return fail(`the merged object file doesn't parse: ${e.message}`); }
  const mod = (half, field) => unit[half]?.mods?.find((m) => m.field === field)?.value;
  if (mod("data", "uhpm") !== 650 || mod("data", "umvs") !== 300 || mod("skin", "unam") !== "Merge Unit (ours)") fail(`the merged object holds ${lit(unit)}`);
  if (!readFileSync(triggerFile, "utf8").includes('BJDebugMsg("theirs")')) fail(`the merged trigger holds ${lit(readFileSync(triggerFile, "utf8"))}`);
  git("commit", "-q", "--no-edit");

  // The merged project packs, and the packed map unpacks again with the resolved values.
  const packed = join(work, "scm-merge-map.w3x");
  const pack = spawnSync(cli, ["pack", root, "--output", packed], { encoding: "utf8" });
  if (pack.status !== 0) return fail(`w3proj pack: ${(pack.stdout + pack.stderr).slice(-300)}`);
  const back = join(work, "scm-merge-map-back");
  rmSync(back, { recursive: true, force: true });
  const un = spawnSync(cli, ["unpack", packed, back, "--game", game ?? "none"], { encoding: "utf8" });
  if (un.status !== 0) return fail(`unpacking the packed map: ${(un.stdout + un.stderr).slice(-300)}`);
  let again;
  try { again = JSON.parse(readFileSync(join(back, "map", "objects", "units", "custom", `${id}.json`), "utf8")); } catch (e) { return fail(`the unpacked object doesn't read: ${e.message}`); }
  const m = (half, field) => again[half]?.mods?.find((x) => x.field === field)?.value;
  if (m("data", "uhpm") !== 650 || m("data", "umvs") !== 300 || m("skin", "unam") !== "Merge Unit (ours)") fail(`the packed and unpacked object holds ${lit(again)}`);
  const script = spawnSync(cli, ["cat", packed, "war3map.j"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).stdout;
  if (!script.includes('BJDebugMsg("theirs")') || script.includes('BJDebugMsg("ours")')) fail("the packed map's script doesn't hold the resolved trigger");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page).catch(() => {});
  }
}

/** The merge driver for unpacked maps: Project: Set Up Git Merge writes the .gitattributes block and the repository's
 *  driver line (Studio's own git still runs there); a real conflict on one object field (the scratch merge run with
 *  the CLI as driver) leaves the object file valid with the current value and lists the entry in the Problems view
 *  ("Merge Conflicts"); its Take Incoming button writes the incoming value, build/merge-conflicts.json goes, and the
 *  question's Stage Files adds the file, so the merge commits. The field only the merged branch added is merged in
 *  without a conflict. */
async function mergeConflictList(page, found) {
  try {
  const fail = (what) => found.push(`merge conflict list: ${what}`);
  const folder = join(work, "scm-merge-driver");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => {
    w3.window.confirm = async () => true;
    window.__mdInfos = [];
    w3.window.showInfo = async (m, ...actions) => { window.__mdInfos.push(String(m)); return actions.includes("Stage Files") ? "Stage Files" : undefined; };
    // What went wrong is part of what a failed check says ("Stage Files: …" when git add failed).
    const showError = w3.window.showError.bind(w3.window);
    w3.window.showError = (m, ...actions) => { window.__mdInfos.push("error: " + String(m)); return showError(m, ...actions); };
  })()`);
  const tool = mcpTool(page);
  await tool("new_map", { name: "ScmMergeDriver", width: 64, height: 64, folder });
  const id = JSON.parse(await tool("create_object", { kind: "units", base: "hfoo", name: "Driver Unit" })).id;
  await tool("set_object_fields", { kind: "units", id, changes: [{ field: "uhpm", value: 400 }] });
  const root = await page.evaluate(`w3.workspace.project().root`);
  const unitFile = join(root, "map", "objects", "units", "custom", `${id}.json`);
  const sideFile = join(root, "build", "merge-conflicts.json");
  await until("the object on disk", async () => existsSync(unitFile) && /"uhpm"/.test(readFileSync(unitFile, "utf8")), 20000);
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(root) };
  const git = (...args) => spawnSync("git", ["-c", "user.name=Smoke", "-c", "user.email=smoke@example.invalid", ...args], { cwd: root, encoding: "utf8", env });
  if (git("init", "-q", "-b", "main").status !== 0) return fail("git init failed");
  git("add", "-A");
  git("commit", "-q", "-m", "base");

  const setup = await page.evaluate(`w3.commands.execute("w3.scm.setUpGitMerge", { quiet: true }).then((r) => r, (e) => ({ error: String(e) }))`);
  if (setup?.action !== "installed") return fail(`Set Up Git Merge answered ${lit(setup)}`);
  const attributes = readFileSync(join(root, ".gitattributes"), "utf8");
  if (!attributes.includes("map/objects/*/*/*.json merge=w3proj")) fail(`.gitattributes has no merge driver line: ${lit(attributes.slice(-400))}`);
  const driver = git("config", "--get", "merge.w3proj.driver").stdout.trim();
  if (!/ merge-file %O %A %B %P$/.test(driver)) fail(`the repository's driver line is ${lit(driver)}`);
  // Studio's own git still runs in the repository whose config now names the driver.
  const status = await page.evaluate(`w3.backend.invoke("git_status", { root: ${lit(root)} }).then(() => null, (e) => String(e))`);
  if (status) fail(`Studio's git refuses the set-up repository: ${status}`);
  git("add", "-A");
  git("commit", "-q", "-m", "merge driver");

  const edit = (from, to) => writeFileSync(unitFile, readFileSync(unitFile, "utf8").replace(from, to));
  git("switch", "-q", "-c", "other");
  edit('"value": 400}', '"value": 650},\n      {"field": "umvs", "type": "int", "value": 300}');
  git("commit", "-q", "-am", "theirs");
  git("switch", "-q", "main");
  edit('"value": 400}', '"value": 500}');
  git("commit", "-q", "-am", "ours");
  // The merge with this build's CLI as the driver (the app's bridge may not be next to a development build).
  const merged = git("-c", `merge.w3proj.driver='${cli.replace(/\\/g, "/")}' merge-file %O %A %B %P`, "merge", "--no-edit", "other");
  if (merged.status === 0) return fail("the scratch merge had no conflict");
  let unit;
  try { unit = JSON.parse(readFileSync(unitFile, "utf8")); } catch (e) { return fail(`the conflicted object file doesn't parse: ${e.message}`); }
  const mod = (u, field) => u.data?.mods?.find((m) => m.field === field)?.value;
  if (mod(unit, "uhpm") !== 500 || mod(unit, "umvs") !== 300) fail(`the conflicted object holds ${lit(unit.data)}, not the current 500 and the incoming field umvs`);
  if (!existsSync(sideFile)) return fail(`the driver wrote no build/merge-conflicts.json: ${(merged.stdout + merged.stderr).slice(-300)}`);

  await page.evaluate(`w3.workspace.refresh()`);
  await page.evaluate(`w3.commands.execute("w3.problems.show")`);
  const listed = await page.evaluate(`w3.services.get("w3.problems").then((s) => s.run()).then((p) => p.filter((x) => x.about?.includes("#data/mods/uhpm")).map((x) => x.message + " | " + x.location))`);
  if (listed.length !== 1 || !/field uhpm/.test(listed[0])) return fail(`the Problems view lists ${lit(listed)} for the conflict`);
  const row = `[...document.querySelectorAll(".problem-row")].find((r) => r.textContent.includes("field uhpm"))`;
  await until("the conflict's row", () => page.evaluate(`!!${row}`), 15000).catch(() => fail("the Problems view shows no row for the conflict"));
  const clicked = await page.evaluate(`(() => { const b = [...(${row})?.querySelectorAll(".problem-fix") ?? []].find((x) => x.textContent === "Take Incoming"); b?.click(); return !!b; })()`);
  if (!clicked) return fail("the conflict's row has no Take Incoming button");
  await until("the incoming value written", () => { try { return mod(JSON.parse(readFileSync(unitFile, "utf8")), "uhpm") === 650; } catch { return false; } }, 20000)
    .catch(() => fail(`Take Incoming left ${lit(readFileSync(unitFile, "utf8"))}`));
  await until("the side file gone", () => !existsSync(sideFile), 10000).catch(() => fail("build/merge-conflicts.json is still there with nothing open"));
  const unmerged = () => git("ls-files", "-u").stdout.trim();
  await until("the file staged", () => unmerged() === "", 15000).catch(async () => fail(`Stage Files left ${lit(unmerged())} (asked: ${lit(await page.evaluate("window.__mdInfos"))})`));
  const infos = await page.evaluate(`window.__mdInfos`);
  if (!infos.some((m) => /Merge conflicts settled: git add map\/objects\/units\/custom\//.test(m))) fail(`no notice told to git add the file: ${lit(infos)}`);
  if (git("commit", "-q", "--no-edit").status !== 0) fail("the merge doesn't commit after the conflict was settled");
  unit = JSON.parse(readFileSync(unitFile, "utf8"));
  if (mod(unit, "uhpm") !== 650 || mod(unit, "umvs") !== 300) fail(`the merged object holds ${lit(unit.data)}`);
  // Nothing of the merge is left in the list.
  const left = await page.evaluate(`w3.services.get("w3.problems").then((s) => s.run()).then((p) => p.filter((x) => x.about?.includes("#data/mods/")).length)`);
  if (left) fail(`${left} merge conflicts are still listed`);

  // A GUI trigger merges per action: theirs disables one melee action and deletes another, ours disables that other
  // one; only it is a conflict ("trigger Melee Initialization, action 7"), settled as theirs from its row.
  const findGui = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? findGui(join(dir, e.name)) : e.name.endsWith(".gui.json") ? [join(dir, e.name)] : []);
  const melee = findGui(join(root, "map", "triggers")).find((f) => readFileSync(f, "utf8").includes('"MeleeStartingAI"'));
  if (!melee) return fail("the new map has no GUI trigger with MeleeStartingAI");
  const editTrigger = (fn) => writeFileSync(melee, fn(readFileSync(melee, "utf8")));
  const disable = (name) => (t) => t.replace(`"name":"${name}","enabled":true`, `"name":"${name}","enabled":false`);
  git("switch", "-q", "-c", "other2");
  editTrigger(disable("MeleeClearExcessUnits"));
  editTrigger((t) => t.split("\n").filter((l) => !l.includes('"MeleeStartingAI"')).join("\n"));
  // The same merge has a second file with a conflict (the unit's hit points again): settled first, it is staged
  // together with the trigger by the one Stage Files at the end.
  const hitPoints = (to) => writeFileSync(unitFile, readFileSync(unitFile, "utf8").replace(/("field":\s*"uhpm"[^}]*"value":\s*)650/, `$1${to}`));
  hitPoints(700);
  git("commit", "-q", "-am", "theirs: trigger");
  git("switch", "-q", "main");
  editTrigger(disable("MeleeStartingAI"));
  hitPoints(800);
  git("commit", "-q", "-am", "ours: trigger");
  const merged2 = git("-c", `merge.w3proj.driver='${cli.replace(/\\/g, "/")}' merge-file %O %A %B %P`, "merge", "--no-edit", "other2");
  if (merged2.status === 0) return fail("the trigger merge had no conflict");
  const actions = () => JSON.parse(readFileSync(melee, "utf8")).ecas.filter((e) => e.kind === 2).map((e) => `${e.name}${e.enabled ? "" : " off"}`);
  let now;
  try { now = actions(); } catch (e) { return fail(`the conflicted trigger doesn't parse: ${e.message}`); }
  if (!now.includes("MeleeClearExcessUnits off") || !now.includes("MeleeStartingAI off")) fail(`the conflicted trigger's actions are ${lit(now)}: the incoming disabled action and the current one expected`);
  await page.evaluate(`w3.workspace.refresh()`);
  const label = "trigger Melee Initialization, action 7";
  const listed2 = await page.evaluate(`w3.services.get("w3.problems").then((s) => s.run()).then((p) => p.filter((x) => /#ecas\\//.test(x.about ?? "")).map((x) => x.message + " | " + x.about))`);
  if (listed2.length !== 1 || !listed2[0].includes(label) || !listed2[0].includes("#ecas/b7")) return fail(`the Problems view lists ${lit(listed2)} for the trigger, one conflict "${label}" expected`);
  const unitRow = `[...document.querySelectorAll(".problem-row")].find((r) => r.textContent.includes("field uhpm"))`;
  await until("the second file's row", () => page.evaluate(`!!${unitRow}`), 15000).catch(() => fail("the Problems view shows no row for the unit's conflict of the trigger merge"));
  await page.evaluate(`[...(${unitRow})?.querySelectorAll(".problem-fix") ?? []].find((x) => x.textContent === "Take Incoming")?.click()`);
  await until("the unit's incoming value written", () => { try { return mod(JSON.parse(readFileSync(unitFile, "utf8")), "uhpm") === 700; } catch { return false; } }, 20000)
    .catch(() => fail(`Take Incoming of the trigger merge's unit left ${lit(readFileSync(unitFile, "utf8"))}`));
  const row2 = `[...document.querySelectorAll(".problem-row")].find((r) => r.textContent.includes(${lit(label)}))`;
  await until("the trigger conflict's row", () => page.evaluate(`!!${row2}`), 15000).catch(() => fail("the Problems view shows no row for the trigger conflict"));
  const clicked2 = await page.evaluate(`(() => { const b = [...(${row2})?.querySelectorAll(".problem-fix") ?? []].find((x) => x.textContent === "Take Incoming"); b?.click(); return !!b; })()`);
  if (!clicked2) return fail("the trigger conflict's row has no Take Incoming button");
  await until("the incoming deletion written", () => { try { return !actions().some((a) => a.startsWith("MeleeStartingAI")); } catch { return false; } }, 20000)
    .catch(() => fail(`Take Incoming left the actions ${lit(actions())}`));
  await until("both files staged", () => unmerged() === "" && !existsSync(sideFile), 15000).catch(async () => fail(`after the unit and the trigger were settled (Stage Files adds both): unmerged ${lit(unmerged())}, side file ${existsSync(sideFile)} (asked: ${lit(await page.evaluate("window.__mdInfos"))})`));
  if (git("commit", "-q", "--no-edit").status !== 0) fail("the trigger merge doesn't commit after its conflict was settled");
  if (!actions().includes("MeleeClearExcessUnits off")) fail(`the merged trigger lost the incoming change: ${lit(actions())}`);
  await page.evaluate(`w3.editors.saveAll()`);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page).catch(() => {});
  }
}

/** "Install Merge Hook" and "Remove Merge Hook" in the command palette (category Source Control) of a project in a git
 *  repository: picked there, Install writes .git/hooks/post-merge and a notice shows the hook's path; Remove takes it away. */
async function mergeHookPalette(page, found) {
  const hands = new Hands(page);
  try {
  const fail = (what) => found.push(`merge hook palette: ${what}`);
  const folder = join(work, "scm-hook");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await mcpTool(page)("new_map", { name: "ScmHook", width: 64, height: 64, folder });
  const root = await page.evaluate(`w3.workspace.project().root`);
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(root) };
  if (spawnSync("git", ["init", "-q", "-b", "main"], { cwd: root, encoding: "utf8", env }).status !== 0) return fail("git init failed");
  const hook = join(root, ".git", "hooks", "post-merge");
  const shown = `!document.querySelector(".quick-input").hidden`;
  const entries = () => page.evaluate(`[...document.querySelectorAll(".quick-input-item")].map((e) => e.textContent)`);
  const toasts = () => page.evaluate(`[...document.querySelectorAll(".notification, .toast")].map((e) => e.textContent).join(" | ")`);
  const pick = async (title) => {
    await page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);
    await settled(page);
    await hands.chord("Ctrl+Shift+P");
    await until("the command palette", () => page.evaluate(shown), 5000);
    await hands.type(title);
    await until(`${title} listed`, async () => (await entries()).some((t) => t.includes(title)), 10000)
      .catch(async () => fail(`"${title}" isn't in the command palette (${lit((await entries()).slice(0, 6))})`));
    const listed = (await entries()).filter((t) => t.includes("Merge Hook"));
    if (listed.length !== 1 || !/Source Control/.test(listed[0])) fail(`typing "${title}" lists ${lit(listed)}, one entry of the Source Control category expected`);
    await hands.chord("Enter");
    await until("the palette closed", async () => !(await page.evaluate(shown)), 5000);
  };
  if (existsSync(hook)) fail("the hook is there before Install (control)");
  await pick("Install Merge Hook");
  await until("the hook installed", () => existsSync(hook), 20000).catch(() => fail("Install Merge Hook from the palette wrote no .git/hooks/post-merge"));
  await until("the notice", async () => /Install Merge Hook/.test(await toasts()), 10000).catch(() => {});
  const note = await toasts();
  if (!/post-merge/.test(note)) fail(`the notice after Install doesn't show the hook path: ${lit(note)}`);
  await pick("Remove Merge Hook");
  await until("the hook removed", () => !existsSync(hook), 20000).catch(() => fail("Remove Merge Hook from the palette left .git/hooks/post-merge"));
  await settled(page);
  } finally {
    if (await page.evaluate(`!document.querySelector(".quick-input").hidden`)) await hands.chord("Escape");
    await restoreWindow(page).catch(() => {});
  }
}

/** Source Control's history and branches in a scratch repository of 260 tiny commits (made with git fast-import in the
 *  project folder): the first page is 200, Load more adds the rest (also with a refresh overtaking it), the search finds by message, author and path (and says
 *  "No matches."), and branches are renamed and deleted: the current one and an unmerged one only after a question. */
async function sourceControlHistory(page, found) {
  try {
  const fail = (what) => found.push(`source control history: ${what}`);
  const folder = join(work, "scm-history");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await mcpTool(page)("new_map", { name: "ScmHistory", width: 64, height: 64, folder });
  const root = await page.evaluate(`w3.workspace.project().root`);
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(root) };
  const git = (...args) => spawnSync("git", ["-c", "user.name=Smoke", "-c", "user.email=smoke@example.invalid", ...args], { cwd: root, encoding: "utf8", env });
  const branchNames = () => git("branch", "--format=%(refname:short)").stdout.split("\n").filter(Boolean).sort();
  if (git("init", "-q", "-b", "main").status !== 0) return fail("git init failed");
  // 260 commits, each changing hist.txt; #7 adds special/marker.txt, #123 says "needle", every 50th is by Bob.
  const stream = [];
  const data = (s) => `data ${Buffer.byteLength(s)}\n${s}\n`;
  for (let i = 0; i < 260; i++) {
    const who = i % 50 === 0 ? "Bob" : "Ann";
    const at = `${who} <${who.toLowerCase()}@example.invalid> ${1700000000 + i} +0000`;
    stream.push(`commit refs/heads/main\nauthor ${at}\ncommitter ${at}\n${data(i === 123 ? "the needle" : `tiny commit ${i}`)}M 644 inline hist.txt\n${data(`${i}\n`)}`);
    if (i === 7) stream.push(`M 644 inline special/marker.txt\n${data("marker\n")}`);
  }
  const imported = spawnSync("git", ["fast-import", "--quiet"], { cwd: root, input: stream.join(""), encoding: "utf8", env });
  if (imported.status !== 0) return fail(`fast-import: ${imported.stderr}`);
  git("reset", "-q", "--hard");
  const count = git("rev-list", "--count", "HEAD").stdout.trim();
  if (count !== "260") return fail(`the scratch repository has ${count} commits, not 260`);
  const rows = () => page.evaluate(`document.querySelectorAll(".scm-log-row").length`);
  const hasMore = () => page.evaluate(`!!document.querySelector(".scm-log-more")`);
  const search = async (text) => {
    await page.evaluate(`(() => { const b = document.querySelector(".scm-log-search"); b.value = ${lit(text)}; b.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  };
  const subjects = () => page.evaluate(`[...document.querySelectorAll(".scm-log-subject")].map((e) => e.textContent)`);
  await page.evaluate(`w3.commands.execute("w3.scm.show")`);
  await until("the first page", async () => (await rows()) === 200, 20000)
    .catch(async () => fail(`the first page has ${await rows()} commits, not 200`));
  // The history's search box and the branch row's buttons (name, ✎, ✕, Push/Pull/remote) lie inside the side bar's width.
  const outside = await page.evaluate(`(() => {
    const side = document.querySelector(".sidebar").getBoundingClientRect();
    const els = [document.querySelector(".scm-log-search"), ...document.querySelectorAll(".scm-branch button")];
    return els.map((e) => e && e.getBoundingClientRect()).map((r, i) => !r || r.width === 0 || r.left < side.left || r.right > side.right ? i + ":" + (r && Math.round(r.left) + "-" + Math.round(r.right)) + " in " + Math.round(side.left) + "-" + Math.round(side.right) : null).filter(Boolean);
  })()`);
  if (outside.length) fail(`the search box or a branch button sticks out of the side bar: ${lit(outside)}`);
  if (!(await hasMore())) fail("no Load more after the first page of a 260 commit history");
  // A refresh overtakes the Load more every time (it came by chance before, from the watcher or a save, and the click
  // was lost: 200 commits): the second page's git log is held until a refresh has run, then let go (it is dropped).
  // (Extensions read w3.backend through a proxy of the page's w3 at each call; Tauri's own invoke can't be replaced.)
  await page.evaluate(`(() => {
    const b = w3.backend, invoke = (b.__scmInvoke ??= b.invoke);
    const g = window.__pageGate = { held: 0, release: null };
    const hold = new Promise((r) => { g.release = r; });
    b.invoke = (cmd, args) => {
      if (cmd === "tool_run" && Array.isArray(args?.args) && args.args.includes("--skip=200")) { g.held++; return hold.then(() => invoke(cmd, args)); }
      return invoke(cmd, args);
    };
  })()`);
  const unhook = () => page.evaluate(`(() => { const b = w3.backend; if (b.__scmInvoke) b.invoke = b.__scmInvoke; window.__pageGate?.release?.(); })()`);
  try {
    await page.evaluate(`document.querySelector(".scm-log-more").click()`);
    await until("the second page's read held", () => page.evaluate(`window.__pageGate.held > 0`), 20000)
      .catch(() => fail("Load more read no second page (git log --skip=200)"));
    await page.evaluate(`w3.commands.execute("w3.scm.refresh")`);
  } finally {
    await unhook();
  }
  await until("all commits", async () => (await rows()) === 260, 20000)
    .catch(async () => fail(`Load more overtaken by a refresh: ${await rows()} commits, not 260`));
  if (await hasMore()) fail("Load more is still there after the last commit");
  if (new Set(await subjects()).size !== 260) fail("a commit is listed twice or not at all after Load more");
  // The search: by message, by author, by path; none; and cleared it is the first page again.
  await search("needle");
  await until("the message search", async () => (await rows()) === 1, 10000).catch(async () => fail(`searching "needle" gives ${await rows()} rows`));
  if ((await subjects())[0] !== "the needle") fail(`searching "needle" shows ${lit(await subjects())}`);
  await search("author:Bob");
  await until("the author search", async () => (await rows()) === 6, 10000).catch(async () => fail(`author:Bob gives ${await rows()} rows, not 6`));
  await search("path:special/marker.txt");
  await until("the path search", async () => (await rows()) === 1, 10000).catch(async () => fail(`path:special/marker.txt gives ${await rows()} rows`));
  if ((await subjects())[0] !== "tiny commit 7") fail(`the path search shows ${lit(await subjects())}`);
  await search("no such words anywhere");
  await until("the empty search", async () => (await rows()) === 0 && (await page.evaluate(`document.querySelector(".scm-log-empty")?.textContent`)) === "No matches.", 10000)
    .catch(async () => fail(`a search without a match shows ${await rows()} rows and ${lit(await page.evaluate(`document.querySelector(".scm-log-empty")?.textContent`))}`));
  await search("");
  await until("the cleared search", async () => (await rows()) === 200 && await hasMore(), 10000).catch(async () => fail(`the cleared search shows ${await rows()} rows`));

  // Branches. The question dialogs and pickers are answered here.
  await page.evaluate(`(() => {
    window.__asked = [];
    window.__answer = "Cancel";
    window.__typed = undefined;
    w3.window.showWarning = async (m) => { window.__asked.push(m); return window.__answer; };
    w3.window.inputBox = async () => window.__typed;
  })()`);
  const run = (cmd, ...args) => page.evaluate(`w3.commands.execute(${lit(cmd)}, ...${lit(args)}).then(() => null, (e) => String(e && e.message || e))`);
  const typed = (v) => page.evaluate(`window.__typed = ${lit(v)}`);
  git("branch", "merged");
  git("switch", "-q", "-c", "unmerged");
  git("commit", "-q", "--allow-empty", "-m", "only here");
  git("switch", "-q", "main");
  const err1 = await run("w3.scm.deleteBranch", "main");
  if (!/branch the project is on/.test(err1 ?? "") || !branchNames().includes("main")) fail(`deleting the current branch: ${err1}`);
  const err2 = await run("w3.scm.deleteBranch", "--delete");
  if (!err2) fail("a branch called --delete was taken");
  await run("w3.scm.deleteBranch", "merged");
  if (branchNames().includes("merged")) fail("a merged branch wasn't deleted");
  if ((await page.evaluate(`window.__asked.length`)) !== 0) fail("deleting a merged branch asked a question");
  await run("w3.scm.deleteBranch", "unmerged");
  if (!branchNames().includes("unmerged") || (await page.evaluate(`window.__asked.length`)) !== 1) fail(`an unmerged branch: ${lit(branchNames())}, asked ${await page.evaluate(`window.__asked.length`)} (Cancel keeps it)`);
  await page.evaluate(`window.__answer = "Delete Branch"`);
  await run("w3.scm.deleteBranch", "unmerged");
  if (branchNames().includes("unmerged")) fail("an unmerged branch wasn't deleted after the question was answered Delete Branch");
  // Rename: refused names change nothing; the current branch and another one are renamed.
  git("branch", "side");
  for (const bad of ["--delete", "a b", "x..y", "a; rm -rf"]) {
    await typed(bad);
    const e = await run("w3.scm.renameBranch", "side");
    if (!e || lit(branchNames()) !== lit(["main", "side"])) fail(`renaming to ${lit(bad)}: ${e}, branches ${lit(branchNames())}`);
  }
  await typed("main");
  if ((await run("w3.scm.renameBranch", "side")) === null) fail("renaming onto an existing branch was taken");
  await typed("topic/one");
  const e3 = await run("w3.scm.renameBranch", "side");
  if (e3 || !branchNames().includes("topic/one") || branchNames().includes("side")) fail(`renaming another branch: ${e3}, ${lit(branchNames())}`);
  await typed("trunk");
  const e4 = await run("w3.scm.renameBranch", "main");
  if (e4 || git("branch", "--show-current").stdout.trim() !== "trunk") fail(`renaming the current branch: ${e4}, now ${git("branch", "--show-current").stdout.trim()}`);
  await until("the status bar to show the new name", () => page.evaluate(`document.body.textContent.includes("⎇ trunk")`), 10000)
    .catch(() => fail("the status bar doesn't show the renamed current branch"));

  // The history's Revert Commit and Take This Version (the questions are answered by __answer, as above).
  git("config", "user.name", "Smoke");
  git("config", "user.email", "smoke@example.invalid");
  const histFile = join(root, "hist.txt");
  const commits = () => git("rev-list", "--count", "HEAD").stdout.trim();
  const toasts = () => page.evaluate(`[...document.querySelectorAll(".notification, .toast")].map((e) => e.textContent).join(" | ")`);
  const clearToasts = () => page.evaluate(`document.querySelectorAll(".notification, .toast").forEach((e) => e.remove())`);
  const openRow = async (subject) => {
    await until(`the commit ${subject} listed`, async () => (await subjects())[0] === subject, 10000);
    // A commit that is open already stays open (a click would fold it).
    await page.evaluate(`(() => { const r = document.querySelector(".scm-log-row"); if (!r.querySelector(".scm-log-revert")) r.click(); })()`);
    await until(`the files of ${subject}`, () => page.evaluate(`!!document.querySelector(".scm-log-file") && !!document.querySelector(".scm-log-revert")`), 10000);
  };
  const was = commits();
  await search("needle");
  await openRow("the needle");
  // Cancel: nothing happens (control).
  await page.evaluate(`(() => { window.__asked = []; window.__answer = "Cancel"; document.querySelector(".scm-log-take").click(); })()`);
  await until("the Take This Version question", () => page.evaluate(`window.__asked.length === 1`), 10000).catch(() => fail("Take This Version asked nothing"));
  await settled(page);
  if (readFileSync(histFile, "utf8") !== "259\n") fail("Take This Version answered Cancel changed the file");
  // Taken: the working copy holds the old version, as a change; no commit is made.
  await page.evaluate(`(() => { window.__answer = "Take This Version"; document.querySelector(".scm-log-take").click(); })()`);
  await until("the old version of hist.txt", () => readFileSync(histFile, "utf8") === "123\n", 15000).catch(async () => fail(`Take This Version left hist.txt as ${lit(readFileSync(histFile, "utf8"))}; ${await toasts()}`));
  if (git("status", "--porcelain", "--", "hist.txt").stdout !== " M hist.txt\n" || commits() !== was) fail(`after Take This Version git says ${lit(git("status", "--porcelain", "--", "hist.txt").stdout)}, ${commits()} commits`);
  git("checkout", "-q", "--", "hist.txt");
  await settled(page);
  // A commit later ones built on: not reverted, said, nothing changed and no revert left half done.
  await clearToasts();
  await search("needle");
  await openRow("the needle");
  await page.evaluate(`(() => { window.__answer = "Revert"; document.querySelector(".scm-log-revert").click(); })()`);
  await until("the refusal", async () => /can't be reverted by itself/.test(await toasts()), 15000).catch(async () => fail(`reverting a commit that later ones changed says ${lit(await toasts())}`));
  await settled(page);
  if (commits() !== was || readFileSync(histFile, "utf8") !== "259\n" || git("status", "--porcelain", "--", "hist.txt").stdout !== "" || git("rev-parse", "-q", "--verify", "REVERT_HEAD").status === 0) fail("the refused revert left something changed");
  await clearToasts();
  // The last commit: reverted in a new commit.
  await search("");
  await openRow("tiny commit 259");
  await page.evaluate(`document.querySelector(".scm-log-revert").click()`);
  await until("the revert's commit", () => commits() === String(Number(was) + 1), 15000).catch(async () => fail(`Revert Commit made no commit: ${await toasts()}`));
  if (readFileSync(histFile, "utf8") !== "258\n") fail(`after the revert hist.txt holds ${lit(readFileSync(histFile, "utf8"))}`);
  await until("the revert in the history", async () => /^Revert "tiny commit 259"/.test((await subjects())[0] ?? ""), 10000).catch(async () => fail(`the history's first commit is ${lit((await subjects())[0])} after the revert`));
  await clearToasts();

  // Merge Branch runs Check Trigger Tree when the merge changed map/triggers/, and only then.
  const trigDir = join(root, "map", "triggers");
  const trigFile = existsSync(trigDir) ? ["header.j", ...readdirSync(trigDir)].map((n) => join(trigDir, n)).find((f) => existsSync(f) && statSync(f).isFile()) : undefined;
  if (!trigFile) fail("the new map has no file in map/triggers/ to merge a change of");
  else {
    const here = git("branch", "--show-current").stdout.trim();
    const mergeIn = async (branch) => {
      await clearToasts();
      await page.evaluate(`(() => { w3.window.quickPick = async (items) => items.find((i) => i.value === ${lit(branch)}); })()`);
      const e = await run("w3.scm.merge");
      if (e) fail(`merging ${branch}: ${e}`);
      await settled(page);
      return toasts();
    };
    git("add", "--", "map/triggers");
    git("commit", "-q", "-m", "the trigger tree");
    // A branch that changes another file only (control): merged, nothing said about the trigger tree.
    git("switch", "-q", "-c", "plain");
    writeFileSync(histFile, "plain\n");
    git("commit", "-q", "-am", "plain");
    git("switch", "-q", here);
    const plain = await mergeIn("plain");
    if (!/Merged plain/.test(plain) || /trigger tree/.test(plain)) fail(`merging a branch that left map/triggers/ alone says ${lit(plain)}`);
    // A branch that leaves a conflict's markers in a trigger file: the merge says what the check found.
    const trigWas = readFileSync(trigFile, "utf8");
    git("switch", "-q", "-c", "marked");
    writeFileSync(trigFile, `<<<<<<< ours\n${trigWas}\n=======\n>>>>>>> theirs\n`);
    git("commit", "-q", "-am", "markers");
    git("switch", "-q", here);
    await page.evaluate(`window.__asked = []`);
    await mergeIn("marked");
    // Said as a warning: those are answered (and kept) by the stand-in above.
    const marked = (await page.evaluate(`window.__asked`)).join(" | ");
    if (!/Check Trigger Tree found \d+ problem/.test(marked)) fail(`merging a branch that broke a trigger file says ${lit(marked)}, not what Check Trigger Tree found`);
    await until("the Problems view on the finding", () => page.evaluate(`document.body.textContent.includes("unresolved merge conflict")`), 15000).catch(() => fail("the Problems view doesn't show the trigger tree's finding after the merge"));
    writeFileSync(trigFile, trigWas);
    git("commit", "-q", "-am", "markers out");
    await clearToasts();
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The Checkpoints view (w3.checkpoints.list) on a real project: two checkpoints with a file changed and one added
 *  between them are listed, newest first, with their size and what changed since the one before; Compare with the
 *  project now (a third change since) lists the files that differ and a click on one opens its diff (the checkpoint's
 *  file against the working copy); Restore of the older one puts the files back, and removes the added one.
 *  Controls: the oldest says "first checkpoint", an unchanged file isn't in the comparison. */
async function checkpointsView(page, found) {
  const fail = (what) => found.push(`checkpoints view: ${what}`);
  let k;
  try {
    k = await heightKit(page, "CheckpointsView");
    const { root } = k;
    const file = (name) => join(root, "map", name);
    const make = async () => {
      await page.evaluate(`w3.workspace.refresh()`);
      const said = await page.evaluate(`w3.commands.execute("w3.checkpoints.create", { quiet: true }).then(() => null, (e) => String(e?.message ?? e))`);
      if (said) throw new Error(`the checkpoint failed: ${said}`);
    };
    await page.evaluate(`w3.editors.closeAll()`);
    await k.save();
    writeFileSync(file("cpa.txt"), "one\n");
    // What a packed map can't hold: a notes file, kept beside the checkpoint (a pathing override is checked below, in a flat project).
    mkdirSync(join(root, ".w3proj", "notes"), { recursive: true });
    writeFileSync(join(root, ".w3proj", "notes", "cp.txt"), "one");
    await make();
    await sleep(1100); // checkpoint names go by the second
    writeFileSync(file("cpa.txt"), "two\n");
    writeFileSync(file("cpb.txt"), "added\n");
    await make();
    writeFileSync(file("cpa.txt"), "three\n");
    await page.evaluate(`w3.workspace.refresh()`);
    await page.evaluate(`w3.commands.execute("w3.checkpoints.show")`);
    const rows = `[...document.querySelectorAll(".scm-log-row")].filter((r) => r.querySelector("button[title^='Compare']"))`;
    const texts = () => page.evaluate(`${rows}.map((r) => r.textContent)`);
    await until("two checkpoints listed", async () => (await texts()).length === 2, 20000)
      .catch(async () => fail(`the list has ${JSON.stringify(await texts())}`));
    if ((await texts()).length !== 2) return;
    // What changed since the one before (an unpack of each, in the background).
    await until("the changes of the newest", async () => /1 changed, 1 added/.test((await texts())[0] ?? ""), 60000)
      .catch(async () => fail(`the newest checkpoint's row says ${JSON.stringify(await texts())}, not "1 changed, 1 added"`));
    if (!/first checkpoint/.test((await texts())[1] ?? "")) fail(`the oldest checkpoint's row says ${JSON.stringify(await texts())}`);
    if (!/\d\s?(B|KB|MB)/.test((await texts())[0] ?? "")) fail(`no size in the row: ${JSON.stringify(await texts())}`);
    // Compare the newest with the project now: only cpa.txt differs (two -> three); cpb.txt and the rest are the same.
    await page.evaluate(`${rows}[0].querySelector("button[title^='Compare']").click()`);
    const files = () => page.evaluate(`[...document.querySelectorAll(".cp-compare .scm-log-file")].map((r) => r.textContent)`);
    await until("the comparison", async () => (await files()).length > 0, 60000).catch(() => {});
    const listed = await files();
    if (listed.length !== 1 || !/^Mmap\/cpa\.txt$/.test(listed[0] ?? "")) fail(`Compare lists ${JSON.stringify(listed)}, not only cpa.txt`);
    await page.evaluate(`document.querySelector(".cp-compare .scm-log-file").click()`);
    await until("the diff", () => page.evaluate(`w3.editors.activePath()?.startsWith("w3:diff:@dir=") && !!document.querySelector(".diff-pane .cm-mergeView")`), 20000)
      .catch(async () => fail(`the click opened ${await page.evaluate(`w3.editors.activePath()`)}`));
    const diff = await page.evaluate(`document.querySelector(".diff-pane")?.textContent ?? ""`);
    if (!/two/.test(diff) || !/three/.test(diff) || !/checkpoint/.test(diff)) fail(`the diff shows ${JSON.stringify(diff.slice(0, 200))}, not two against three`);
    await page.evaluate(`w3.editors.closeAll()`);
    // Restore the oldest: cpa.txt as it was, cpb.txt gone. The question is answered "Restore".
    await page.evaluate(`w3.window.showWarning = async () => "Restore"`);
    writeFileSync(join(root, ".w3proj", "notes", "later.txt"), "later");
    writeFileSync(join(root, ".w3proj", "notes", "cp.txt"), "changed");
    await page.evaluate(`${rows}[1].querySelector("button[title^='Restore']").click()`);
    await until("the files restored", () => Promise.resolve(existsSync(file("cpa.txt")) && readFileSync(file("cpa.txt"), "utf8") === "one\n" && !existsSync(file("cpb.txt"))), 60000)
      .catch(() => fail(`after Restore cpa.txt is ${existsSync(file("cpa.txt")) ? JSON.stringify(readFileSync(file("cpa.txt"), "utf8")) : "missing"} and cpb.txt ${existsSync(file("cpb.txt")) ? "is still there" : "is gone"}`));
    // A notes file changed after the checkpoint is back as it was, and one made after it is gone.
    await until("the formats restored", () => Promise.resolve(!existsSync(join(root, ".w3proj", "notes", "later.txt")) && readFileSync(join(root, ".w3proj", "notes", "cp.txt"), "utf8") === "one"), 60000)
      .catch(() => fail(`after Restore notes/cp.txt is ${JSON.stringify(readFileSync(join(root, ".w3proj", "notes", "cp.txt"), "utf8"))} and notes/later.txt ${existsSync(join(root, ".w3proj", "notes", "later.txt")) ? "is still there" : "is gone"}`));
    await settled(page);
    // What was there is a checkpoint of its own now (three in all).
    await until("the checkpoint made before the restore", async () => (await texts()).length === 3, 20000)
      .catch(async () => fail(`after the restore the list has ${JSON.stringify(await texts())}`));
    // A flat project: its pathing override (.w3proj/pathing.json) changed after a checkpoint is back as it was, an
    // unnamed/ file with it, and a file made after the checkpoint is gone. The checkpoint holds them beside its pack.
    const flat = join(work, "checkpoint-flat");
    rmSync(flat, { recursive: true, force: true });
    cpSync(FIXTURE, flat, { recursive: true });
    mkdirSync(join(flat, ".w3proj"), { recursive: true });
    mkdirSync(join(flat, "unnamed"), { recursive: true });
    writeFileSync(join(flat, ".w3proj", "pathing.json"), "override A");
    writeFileSync(join(flat, "unnamed", "u.bin"), "unnamed A");
    await page.evaluate(`w3.editors.closeAll()`);
    await page.evaluate(`w3.workspace.open(${lit(flat)}).then(() => null, (e) => String(e?.message ?? e))`);
    await page.evaluate(`w3.workspace.filesReady().then(() => null, (e) => String(e))`);
    const made = await page.evaluate(`w3.commands.execute("w3.checkpoints.create", { quiet: true }).then(() => null, (e) => String(e?.message ?? e))`);
    if (made) return fail(`the flat project's checkpoint failed: ${made}`);
    const newest = await page.evaluate(`w3.commands.execute("w3.checkpoints.newest")`);
    if (!newest) return fail("the flat project got no checkpoint");
    const beside = readdirSync(`${newest}.extra`, { recursive: true }).map(String).sort().join();
    if (!/\.complete/.test(beside) || !/pathing\.json/.test(beside) || !/u\.bin/.test(beside)) fail(`the checkpoint keeps ${beside} beside its pack`);
    writeFileSync(join(flat, ".w3proj", "pathing.json"), "override B, made after the checkpoint");
    writeFileSync(join(flat, ".w3proj", "later.json"), "later");
    rmSync(join(flat, "unnamed", "u.bin"));
    await page.evaluate(`w3.commands.execute("w3.checkpoints.restore", ${lit(basename(newest))}).then(() => null, (e) => String(e?.message ?? e))`);
    const text = (f) => (existsSync(f) ? readFileSync(f, "utf8") : null);
    await until("the override restored", () => Promise.resolve(text(join(flat, ".w3proj", "pathing.json")) === "override A"), 30000)
      .catch(() => fail(`after Restore the pathing override is ${lit(text(join(flat, ".w3proj", "pathing.json")))}, not override A`));
    if (text(join(flat, "unnamed", "u.bin")) !== "unnamed A") fail("the unnamed/ file isn't back");
    if (existsSync(join(flat, ".w3proj", "later.json"))) fail("a file made after the checkpoint is still in .w3proj/");
  } finally {
    await restoreWindow(page);
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await k?.reset().catch(() => {});
  }
}

/** Cancel on a pull that waits for its server: the remote is a socket that accepts and never answers. The pull shows
 *  the Cancel button next to its progress; the Cancel Push, Pull or Merge command ends it at once, with the "cancelled"
 *  note and no error, the button goes, and no git process of the project's remote is left behind. */
async function sourceControlCancel(page, found) {
  const net = await import("node:net");
  const silent = net.createServer((c) => c.on("error", () => {}));
  await new Promise((r) => silent.listen(0, "127.0.0.1", r));
  try {
  const fail = (what) => found.push(`source control cancel: ${what}`);
  const folder = join(work, "scm-cancel");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  await page.evaluate(`(() => { w3.window.confirm = async () => true; })()`);
  await mcpTool(page)("new_map", { name: "ScmCancel", width: 64, height: 64, folder });
  const root = await page.evaluate(`w3.workspace.project().root`);
  const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(root) };
  const git = (...args) => spawnSync("git", ["-c", "user.name=Smoke", "-c", "user.email=smoke@example.invalid", ...args], { cwd: root, encoding: "utf8", env });
  if (git("init", "-q", "-b", "main").status !== 0) return fail("git init failed");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
  const url = `http://127.0.0.1:${silent.address().port}/repo.git`;
  git("remote", "add", "origin", url);
  git("config", "branch.main.remote", "origin");
  git("config", "branch.main.merge", "refs/heads/main");
  await page.evaluate(`(() => { window.__notes = []; w3.window.showInfo = async (m) => { window.__notes.push(m); }; w3.window.showError = async (m) => { window.__notes.push("ERROR " + m); }; })()`);
  await page.evaluate(`w3.commands.execute("w3.scm.show")`);
  await page.evaluate(`w3.commands.execute("w3.scm.refresh")`);
  await until("the branch row's Pull", () => page.evaluate(`[...document.querySelectorAll(".scm-branch button")].some((b) => b.textContent === "Pull" && !b.disabled)`), 15000)
    .catch(() => fail("the branch row has no enabled Pull button for a branch with an upstream"));
  await page.evaluate(`window.__pull = w3.commands.execute("w3.scm.pull").then(() => null, (e) => String(e && e.message || e)); 0`);
  const cancelButton = `[...document.querySelectorAll(".scm-merging button")].find((b) => b.textContent === "Cancel")`;
  const shown = await until("the Cancel button", () => page.evaluate(`!!(${cancelButton})`), 15000).then(() => true, () => false);
  if (!shown) {
    // A git without its http transport fails at once: nothing to cancel.
    const early = await page.evaluate(`window.__pull`);
    return early && /remote-http|not supported|unable to|Could not/i.test(early) ? undefined : fail(`the pull shows no Cancel button: ${early}`);
  }
  await page.evaluate(`(${cancelButton}).click()`);
  const answer = await Promise.race([page.evaluate(`window.__pull`), sleep(15000).then(() => "still running 15 s after Cancel")]);
  if (answer !== null) fail(`the cancelled pull ended with ${lit(answer)}`);
  const notes = await page.evaluate(`window.__notes.join(" | ")`);
  if (!/Pull of main cancelled/.test(notes) || /ERROR/.test(notes)) fail(`the notes after Cancel are ${lit(notes)}`);
  if (await page.evaluate(`!!(${cancelButton})`)) fail("the Cancel button stays after the pull ended");
  // The command with nothing running says so.
  await page.evaluate(`w3.commands.execute("w3.scm.cancelTransfer")`);
  if (!/No push, pull or merge is running/.test(await page.evaluate(`window.__notes.join(" | ")`))) fail("Cancel with nothing running says nothing");
  const left = spawnSync("pgrep", ["-f", url], { encoding: "utf8" }).stdout.trim();
  if (process.platform !== "win32" && left) fail(`a git process of the remote is still running: ${left}`);
  } finally {
    silent.close();
    await restoreWindow(page);
  }
}

export { checkpointsView, mergeConflictList, mergeHookPalette, sourceControlCancel, sourceControlHistory, sourceControlMerge, sourceControlMergeProject };
