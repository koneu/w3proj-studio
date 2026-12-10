// The app smoke test's checks of triggers and scripts: the trigger tree, JASS, Lua, vJass and the generated script.
// app-smoke.mjs runs them: its runner, shared helpers, --only map and CHECKS table are there.

import { pathToFileURL } from "node:url";
import { build, cli, cpSync, editTriggerTree, existsSync, FIXTURE, game, Hands, heightKit, join, limits, lit,
  mcpTool, mkdirSync, readdirSync, readDiskFile, readFileSync, readTriggerTree, relative, repo, restoreWindow, rmSync, run,
  scriptOnDisk, setScriptMode, settled, soon, spawnSync, statSync, triggersOnDisk, until, walk, work, writeFileSync,
  writeMapFile, writeTriggerTree } from "../app-smoke.mjs";

/** The parameter dialog of the trigger editor: a StringExt (message) parameter's Value tab has the colour tools and a
 *  preview, a plain string's doesn't; the toolbar's colour lands in the value the dialog returns. */
async function triggerParamColorTools(page, found) {
  const fail = (what) => found.push(`trigger parameter colour tools: ${what}`);
  try {
    await page.evaluate(`(async () => {
      const gui = await w3.services.get("w3.triggers.gui");
      const data = { functions: [new Map(), new Map(), new Map(), new Map()], find: () => undefined, categories: new Map(), presets: new Map(),
        types: new Map([["StringExt", { name: "Message", base: "StringExt", global: false }], ["string", { name: "String", base: "string", global: false }]]) };
      window.__colorDialog = (type) => { window.__colorResult = undefined; gui.editParam({ data, display: { data }, type, current: { type: 3, value: "Hello world" } }).then((p) => { window.__colorResult = p ?? null; }); };
    })()`);
    const root = `document.querySelector(".trig-dialog-body .color-tools")`;
    await page.evaluate(`window.__colorDialog("string")`);
    await until("the string dialog", () => page.evaluate(`!!document.querySelector(".trig-dialog-body input")`), 20000);
    if (await page.evaluate(`!!${root}`)) fail("a plain string parameter has colour tools");
    await page.evaluate(`document.querySelector(".trig-dialog-body .primary").click()`);
    await until("the dialog closed", () => page.evaluate(`window.__colorResult !== undefined`), 20000);
    await page.evaluate(`window.__colorDialog("StringExt")`);
    await until("the message dialog", () => page.evaluate(`!!${root}`), 20000);
    await page.evaluate(`(() => { const e = ${root}.querySelector("input.picker-search"); e.focus(); e.setSelectionRange(6, 11); e.dispatchEvent(new Event("select")); })()`);
    await page.evaluate(`${root}.querySelector('.color-tools-swatch[title^="Player 1:"]').click()`);
    const shown = await page.evaluate(`(() => { const p = ${root}.querySelector(".color-tools-preview"); return { hidden: p.hidden, text: p.textContent }; })()`);
    if (shown.hidden || shown.text !== "Hello world") fail(`preview ${lit(shown)}`);
    // Line break puts |n (the form a script string holds), not a real line break.
    await page.evaluate(`(() => { const e = ${root}.querySelector("input.picker-search"); e.focus(); e.setSelectionRange(0, 0); e.dispatchEvent(new Event("select")); })()`);
    await page.evaluate(`[...${root}.querySelectorAll(".color-tools-button")].find((x) => x.textContent === "Line break").click()`);
    await page.evaluate(`document.querySelector(".trig-dialog-body .primary").click()`);
    await until("the dialog closed", () => page.evaluate(`window.__colorResult !== undefined`), 20000);
    const got = await page.evaluate(`window.__colorResult?.value ?? null`);
    if (got !== "|nHello |cffFF0303world|r") fail(`the dialog returned ${lit(got)}`);
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); }
}

/** The parameter dialog's Value tab pulls a number past the function's limits (_Limits) to the nearer one, as the World
 *  Editor's dialog does (docs/testing/numeric-limits-measured.md): an integer of 0..100 typed 150 is 100, a real of 1..10000
 *  typed 0 is 1.00; one inside is kept; an empty box is 0. */
async function triggerValueLimits(page, found) {
  const fail = (what) => found.push(`trigger value limits: ${what}`);
  try {
    await page.evaluate(`(async () => {
      const gui = await w3.services.get("w3.triggers.gui");
      const data = { functions: [new Map(), new Map(), new Map(), new Map()], find: () => undefined, categories: new Map(), presets: new Map(),
        types: new Map([["integer", { name: "Integer", base: "integer", global: false }], ["real", { name: "Real", base: "real", global: false }]]) };
      window.__limitDialog = (type, limits) => { window.__limitResult = undefined; gui.editParam({ data, display: { data }, type, current: { type: 3, value: "1" }, limits }).then((p) => { window.__limitResult = p ?? null; }); };
    })()`);
    // An emptied box, or text the box drops to nothing, is 0 (then the limits): Wait typed empty 0.00, a filter state typed abc 0.
    for (const [type, limits, typed, want] of [["integer", [0, 100], "150", "100"], ["real", [1, 10000], "0", "1.00"], ["integer", [0, 100], "42", "42"],
      ["real", [0, null], "", "0.00"], ["integer", [0, 2], "abc", "0"], ["real", [1, 10000], "", "1.00"]]) {
      await page.evaluate(`window.__limitDialog(${lit(type)}, ${JSON.stringify(limits)})`);
      await until("the value dialog", () => page.evaluate(`!!document.querySelector(".trig-dialog-body input.picker-search")`), 20000);
      await page.evaluate(`(() => { const e = document.querySelector(".trig-dialog-body input.picker-search"); e.value = ${lit(typed)}; e.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector(".trig-dialog-body .primary").click(); })()`);
      await until("the dialog closed", () => page.evaluate(`window.__limitResult !== undefined`), 20000).catch(() => {});
      const got = await page.evaluate(`window.__limitResult === undefined ? "(still open: " + (document.querySelector(".trig-value-note")?.textContent ?? "") + ")" : window.__limitResult?.value ?? null`);
      if (got !== want) fail(`${type} limited to ${limits} typed ${typed} gave ${lit(got)}, the World Editor keeps ${want}`);
      await page.evaluate(`document.querySelector(".picker-overlay")?.remove()`);
    }
  } finally { await page.evaluate(`w3.editors.closeAll()`).catch(() => {}); }
}

/** A closed Trigger Editor lets go of the trigger kinds' change listeners: each one opened added one for its New menu
 *  and kept it (and with it the closed view, its tree and undo history) for the rest of the session. Control: an open
 *  editor listens. */
async function triggerViewsFreed(page, found) {
  const fail = (what) => found.push(`trigger views freed: ${what}`);
  await heightKit(page, "TriggerViewsFreed");
  const listening = `w3.services.get("w3.triggers").then((s) => s.listeners.size)`;
  const toolbar = `!!document.querySelector(".editor-pane:not([hidden]) .trig-toolbar")`;
  try {
    await page.evaluate(`w3.editors.closeAll()`);
    const before = await page.evaluate(listening);
    for (let round = 0; round < 3; round++) {
      await page.evaluate(`w3.commands.execute("w3.triggers.open")`);
      await until("the Trigger Editor's toolbar", () => page.evaluate(toolbar), 60000);
      const open = await page.evaluate(listening);
      if (round === 0 && !(open > before)) return fail(`control: an open Trigger Editor adds no listener (${before}, open ${open})`);
      await page.evaluate(`w3.editors.closeAll()`);
      await until("the Trigger Editor closed", async () => !(await page.evaluate(toolbar)), 20000);
    }
    const after = await page.evaluate(listening);
    if (after !== before) fail(`three Trigger Editors opened and closed left ${after - before} listeners behind (${before} before, ${after} after)`);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The leak lint of the Problems view: a GUI trigger that makes a point inline ("Position of Unit" in a Create Units
 *  line) is listed as information, the same trigger with the point stored and removed by hand is not, Store and remove
 *  makes the variable, the store and the remove line as one undo step, and the trigger is gone from the list; `w3proj check`
 *  lists the same row before and still passes (information is no error) after. */
async function leakLint(page, found) {
  const fail = (what) => found.push(`leak lint: ${what}`);
  const k = await heightKit(page, "LeakLint");
  const call = (name, params = []) => ({ type: 2, value: name, call: { kind: 3, name, hasParams: true, params, trailer: 0 } });
  const val = (value) => ({ type: 3, value }), pre = (value) => ({ type: 0, value }), variable = (value) => ({ type: 1, value });
  const eca = (kind, name, params) => ({ kind, name, enabled: true, params, children: [] });
  const create = (where) => eca(2, "CreateNUnitsAtLoc", [val("1"), val("hfoo"), pre("Player00"), where, val("0")]);
  const trigger = (id, name, ecas) => ({ type: 8, name, description: "", isComment: 0, id, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent: 0, ecas: [eca(0, "MapInitializationEvent", []), ...ecas] });
  const leaky = trigger(50331649, "Leaky Spawn", [create(call("GetUnitLoc", [call("GetTriggerUnit")]))]);
  const careful = trigger(50331650, "Careful Spawn", [eca(2, "SetVariable", [variable("HandPoint"), call("GetUnitLoc", [call("GetTriggerUnit")])]), create(variable("HandPoint")),
    eca(2, "CustomScriptCode", [val("call RemoveLocation(udg_HandPoint)")])]);
  const row = (text) => `[...document.querySelectorAll(".problem-row")].find((r) => r.textContent.includes(${lit(text)}))`;
  const leakRows = () => page.evaluate(`[...document.querySelectorAll(".problem-row")].filter((r) => r.textContent.includes("makes a point and nothing removes it")).map((r) => r.textContent)`);
  const rerun = async () => { await page.evaluate(`w3.commands.execute("w3.problems.run")`); await settled(page); };
  const cliCheck = () => {
    const env = { ...process.env, ...(game ? { W3PROJ_GAME: game } : {}) };
    const r = spawnSync(cli, ["check", k.root, "--json", "--only=problems"], { encoding: "utf8", env, timeout: 300000 });
    try { return { status: r.status, rows: JSON.parse(r.stdout).problems.flatMap((g) => g.problems.map((p) => p.message)) }; } catch { return { status: r.status, rows: [], bad: `${r.stdout}${r.stderr}`.slice(-400) }; }
  };
  try {
    await writeTriggerTree(page, { reforged: true, version: 7, counts: [], unknown: 2, variables: [], items: [leaky, careful] });
    await k.tool("add_trigger_variable", { name: "HandPoint", type: "location" });
    await k.save();
    await page.evaluate(`w3.views.show("problems")`);
    await rerun();
    await until("the leak row", async () => (await leakRows()).length > 0, 30000).catch(() => {});
    const rows = await leakRows();
    if (rows.length !== 1 || !/Leaky Spawn/.test(rows[0]) || !/Store and remove/.test(rows[0])) return fail(`the list has ${lit(rows)} for the leaky trigger (Store and remove expected, once); the view shows ${lit(await page.evaluate(`[...document.querySelectorAll(".problem-row, .problem-group")].map((r) => r.textContent).join(" | ").slice(0, 900)`))}; the service finds ${lit(await page.evaluate(`w3.services.get("w3.problems").then((s) => s.run()).then((p) => p.map((x) => x.message).join(" | ").slice(0, 900))`))}`);
    if (rows.some((r) => /Careful Spawn/.test(r))) fail("the trigger that removes the point by hand is listed");
    if (!game) console.log("leak lint: the CLI part skipped (no W3PROJ_GAME)");
    else {
      const before = cliCheck();
      if (before.bad || !before.rows.some((m) => /makes a point and nothing removes it/.test(m)) || before.status !== 0) fail(`w3proj check before the fix: status ${before.status}, ${before.bad ?? lit(before.rows).slice(0, 300)}`);
    }
    const names = () => readTriggerTree(page).then((t) => ({ actions: t.file.items.find((i) => i.name === "Leaky Spawn").ecas.filter((e) => e.kind === 2).map((e) => e.name), variables: t.file.variables.map((v) => `${v.name}:${v.type}`) }));
    const click = () => page.evaluate(`(() => { const b = [...(${row("makes a point and nothing removes it")}?.querySelectorAll("button.problem-fix") ?? [])].find((x) => x.textContent === "Store and remove"); if (!b) return false; b.click(); return true; })()`);
    for (const round of ["fix", "fix after undo"]) {
      if (!(await click())) return fail(`${round}: no Store and remove button`);
      if (!(await soon(async () => (await leakRows()).length === 0, 30000))) return fail(`${round}: the leaky trigger is still listed: ${lit(await leakRows())}`);
      const now = await names();
      if (JSON.stringify(now.actions) !== JSON.stringify(["SetVariable", "CreateNUnitsAtLoc", "CustomScriptCode"]) || !now.variables.includes("TempPoint:location")) fail(`${round}: the trigger became ${lit(now)}`);
      if (game) {
        const after = cliCheck();
        if (after.bad || after.status !== 0 || after.rows.some((m) => /makes a point and nothing removes it/.test(m))) fail(`${round}: w3proj check after the fix: status ${after.status}, ${after.bad ?? lit(after.rows).slice(0, 300)}`);
      }
      if (round === "fix") {
        // One step: a single undo gives the leaky trigger back, and the list shows it again.
        await page.evaluate(`w3.commands.execute("w3.mcp.undo")`);
        await settled(page);
        const back = await names();
        if (JSON.stringify(back.actions) !== JSON.stringify(["CreateNUnitsAtLoc"])) return fail(`one undo left ${lit(back)}`);
        await rerun();
        if (!(await soon(async () => (await leakRows()).length === 1, 30000))) return fail(`after the undo the list has ${lit(await leakRows())}`);
      }
    }
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** "Triggers: Insert Template…": the quick pick lists the built-in templates (a GUI and a script form each as it makes
 *  sense), picking one adds it to the open map's triggers through the Trigger Editor; a GUI template (two triggers and
 *  its variables) and a script template are both in the tree, the map check reports no error it didn't before, and one
 *  undo takes one insert back (the two triggers and the variables of the dialog together, the timer on its own). */
async function triggerTemplates(page, found) {
  const fail = (what) => found.push(`trigger templates: ${what}`);
  const k = await heightKit(page, "TriggerTemplates");
  const live = () => page.evaluate(`(async () => {
    const s = await w3.services.get("w3.triggers"), f = s.liveTriggers(), c = s.liveCustom();
    return { triggers: f.items.filter((i) => i.type === 8).map((i) => i.name + (i.isCustom ? " (script)" : "")), variables: f.variables.map((v) => v.name + ":" + v.type),
      texts: c ? c.texts.filter((t) => t).join(" ") : "" };
  })()`);
  const listed = () => page.evaluate(`[...document.querySelectorAll(".quick-input-item")].map((r) => (r.querySelector(".label")?.textContent ?? "") + " | " + (r.querySelector(".description")?.textContent ?? ""))`);
  /** Opens the command's quick pick, returns what it lists, picks the entry that starts with `choice` and waits for the insert. */
  const insert = async (choice) => {
    await page.evaluate(`window.__tplDone = undefined; window.__tpl = w3.commands.execute("w3.triggers.insertTemplate").then((r) => { window.__tplDone = r ?? null; }, (e) => { window.__tplDone = "error: " + e; }); null`);
    await until("the template list", async () => (await listed()).length > 0, 20000);
    const shown = await listed();
    const clicked = await page.evaluate(`(() => { const r = [...document.querySelectorAll(".quick-input-item")].find((x) => (x.querySelector(".label")?.textContent + " | " + x.querySelector(".description")?.textContent).startsWith(${lit(choice)})); if (!r) return false; r.click(); return true; })()`);
    if (!clicked) { await page.evaluate(`document.querySelector(".quick-input-box")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`); return { shown, error: `no entry "${choice}"` }; }
    await until("the insert", () => page.evaluate(`window.__tplDone !== undefined`), 20000);
    const done = await page.evaluate(`window.__tplDone`);
    return { shown, error: typeof done === "string" && done.startsWith("error") ? done : null };
  };
  const errors = () => page.evaluate(`w3.services.get("w3.problems").then((s) => s.run()).then((p) => p.filter((x) => x.severity === "error").map((x) => x.message))`);
  try {
    await page.evaluate(`w3.commands.execute("w3.triggers.open")`);
    await until("the Trigger Editor", () => page.evaluate(`!!document.querySelector(".editor-pane:not([hidden]) .trig-toolbar")`), 60000);
    const before = await live();
    const errorsBefore = await errors();
    // The GUI form: two triggers and three variables, as one step.
    const gui = await insert("Dialog with Two Buttons | GUI trigger");
    if (gui.error) return fail(gui.error);
    for (const want of ["Repeating Timer with Hashtable Data | Script", "Unit Takes Damage | GUI trigger", "Unit Takes Damage | Script", "Dialog with Two Buttons | GUI trigger", "Periodic Pick of Units in a Region | GUI trigger"]) {
      if (!gui.shown.includes(want)) fail(`the list lacks "${want}": ${lit(gui.shown)}`);
    }
    const afterGui = await live();
    for (const name of ["Question Dialog Show", "Question Dialog Answer"]) if (!afterGui.triggers.includes(name)) fail(`the GUI template left no "${name}" in the tree: ${lit(afterGui.triggers)}`);
    for (const v of ["QuestionDialog:dialog", "QuestionYes:button", "QuestionNo:button"]) if (!afterGui.variables.includes(v)) fail(`the GUI template made no variable ${v}: ${lit(afterGui.variables)}`);
    const treeText = await page.evaluate(`document.querySelector(".trig-tree")?.textContent ?? ""`);
    if (!treeText.includes("Question Dialog Show") || !treeText.includes("Question Dialog Answer")) fail("the tree doesn't show the inserted triggers");
    // The script form (the map is JASS).
    const script = await insert("Repeating Timer with Hashtable Data | Script");
    if (script.error) return fail(script.error);
    const afterScript = await live();
    if (!afterScript.triggers.includes("Repeating Timer (script)") || !/function InitTrig_Repeating_Timer takes nothing returns nothing/.test(afterScript.texts) || !afterScript.variables.includes("TimerData:hashtable")) {
      fail(`the script template left ${lit(afterScript)}`);
    }
    // One undo takes the script insert back, and only it; the second takes the dialog's two triggers and variables back.
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await settled(page);
    const undone = await live();
    if (undone.triggers.includes("Repeating Timer (script)") || undone.variables.includes("TimerData:hashtable")) fail(`one undo left the script template: ${lit(undone)}`);
    if (!undone.triggers.includes("Question Dialog Show") || !undone.triggers.includes("Question Dialog Answer")) fail(`one undo also took the dialog triggers: ${lit(undone)}`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await settled(page);
    const undone2 = await live();
    if (JSON.stringify(undone2) !== JSON.stringify(before)) fail(`two undos didn't give the map's own triggers back: ${lit(undone2)} against ${lit(before)}`);
    await page.evaluate(`w3.commands.execute("workbench.redo")`);
    await page.evaluate(`w3.commands.execute("workbench.redo")`);
    await settled(page);
    const redone = await live();
    if (!redone.triggers.includes("Repeating Timer (script)") || !redone.triggers.includes("Question Dialog Answer")) fail(`two redos left ${lit(redone)}`);
    // Saved like any trigger, and the map check finds no error that wasn't there before.
    await k.save();
    const saved = await readTriggerTree(page);
    const names = saved.file.items.filter((i) => i.type === 8).map((i) => i.name);
    for (const name of ["Question Dialog Show", "Question Dialog Answer", "Repeating Timer"]) if (!names.includes(name)) fail(`the saved triggers lack "${name}": ${lit(names)}`);
    const errorsAfter = await errors();
    const added = errorsAfter.filter((m) => !errorsBefore.includes(m));
    if (added.length) fail(`the map check reports new errors after the inserts: ${lit(added).slice(0, 600)}`);
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The parameter dialog's Value tab warns about an object code that nothing in the game or the map has, and keeps it all
 *  the same on a second OK (a quick OK shows the warning first); a game unit and the map's own unit pass at once. */
async function triggerCodeWarning(page, found) {
  const fail = (what) => found.push(`trigger code warning: ${what}`);
  const k = await heightKit(page, "CodeWarning");
  try {
    const own = JSON.parse(await k.tool("create_object", { kind: "units", base: "hfoo", name: "Code Warning Guard" })).id;
    await k.save();
    // The pickers (and with them the warning) come with the Trigger Editor.
    await page.evaluate(`w3.commands.execute("w3.triggers.open")`);
    await until("the Trigger Editor's pickers", () => page.evaluate(`w3.services.get("w3.triggers.gui").then((g) => g.forType("unitcode").length > 0)`), 60000);
    await page.evaluate(`(async () => {
      const gui = await w3.services.get("w3.triggers.gui");
      const data = { functions: [new Map(), new Map(), new Map(), new Map()], find: () => undefined, categories: new Map(), presets: new Map(),
        types: new Map([["unitcode", { name: "Unit-Type", base: "integer", global: false }]]) };
      window.__codeDialog = () => { window.__codeResult = undefined; gui.editParam({ data, display: { data }, type: "unitcode", current: { type: 3, value: "hfoo" } }).then((p) => { window.__codeResult = p ?? null; }); };
    })()`);
    const box = `document.querySelector(".trig-dialog-body input.picker-search")`;
    const note = () => page.evaluate(`(() => { const n = document.querySelector(".trig-value-note"); return n ? { text: n.textContent, warns: n.classList.contains("warning") } : null; })()`);
    const typeAndOk = async (typed) => {
      await page.evaluate(`window.__codeDialog()`);
      await until("the value dialog", () => page.evaluate(`!!${box}`), 20000);
      // OK in the same turn as the typing: before any lookup can have answered.
      await page.evaluate(`(() => { const e = ${box}; e.value = ${lit(typed)}; e.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector(".trig-dialog-body .primary").click(); })()`);
    };
    const got = () => page.evaluate(`window.__codeResult?.value ?? null`);
    for (const code of ["hfoo", own]) {
      await typeAndOk(code);
      if (!(await soon(async () => (await got()) === code, 20000))) fail(`${code} wasn't taken at once: ${lit(await note())}`);
      await page.evaluate(`document.querySelector(".picker-overlay")?.remove()`);
    }
    await typeAndOk("zzzz");
    if (!(await soon(async () => (await note())?.warns === true, 20000))) return fail(`zzzz gave no warning: ${lit(await note())}, result ${lit(await got())}`);
    if (!/No unit type "zzzz"/.test((await note()).text)) fail(`the warning says ${lit((await note()).text)}`);
    if ((await page.evaluate(`window.__codeResult === undefined`)) !== true) fail("zzzz was taken before the warning was seen");
    await page.evaluate(`document.querySelector(".trig-dialog-body .primary").click()`);
    if (!(await soon(async () => (await got()) === "zzzz", 20000))) fail(`a second OK didn't keep zzzz: ${lit(await got())}`);
  } finally {
    await page.evaluate(`(() => { document.querySelector(".picker-overlay")?.remove(); w3.editors.closeAll(); })()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The trigger editor's JASS check and completion know what the open editors hold, saved or not (the w3.jassEnv service):
 *  1. functions typed into a trigger in the Trigger Editor and not saved yet: known to another
 *     trigger's custom script (the saved war3map.j has neither), and completion offers them;
 *  2. a unit placed in the terrain editor and not saved yet: its gg_ global is known (the saved script has no such unit).
 *  The names the open editors don't hold stay unknown (control). */
async function jassLiveNames(page, found) {
  const fail = (what) => found.push(`jass live names: ${what}`);
  const k = await heightKit(page, "JassLive");
  const onDisk = () => (existsSync(scriptOnDisk(k.root)) ? readFileSync(scriptOnDisk(k.root), "latin1") : "");
  const rows = () => page.evaluate(`[...document.querySelectorAll(".cm-diag-row")].map((r) => r.textContent)`);
  const settle = () => new Promise((r) => setTimeout(r, 2500));
  const reveal = async (name) => {
    await page.evaluate(`w3.commands.execute("w3.triggers.reveal", ${lit(name)})`);
    await until(`the trigger ${name}`, () => page.evaluate(`document.querySelector("input.trig-name")?.value === ${lit(name)} && !!document.querySelector(".trig-code .cm-content")`), 20000);
    // The check runs after a pause: the rows are final once the list has settled for a moment.
    await settle();
    return rows();
  };
  /** Types a trigger's whole script into its code editor, as a user would (an unsaved change of the Trigger Editor). */
  const typeScript = async (text) => {
    await page.evaluate(`(() => { const v = document.querySelector(".trig-code .cm-content").cmTile.root.view; v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: ${lit(text)} } }); })()`);
    await settle();
  };
  try {
    await page.evaluate(`(async () => { const s = await w3.services.get("w3.terrain"); window.__liveGroup = s.registerToolGroup({ id: "smoke-live", title: "smoke-live", order: 999, create: (ed) => { window.__liveEd = ed; return { toolbar: document.createElement("div") }; } }); })()`);
    await until("the terrain editor handle", () => page.evaluate(`!!window.__liveEd`), 20000);
    const caller = (extra = "") => `function InitTrig_Live_Caller takes nothing returns nothing\n    call SmokeLiveFn()\n    call InitTrig_Live_Fn()\n${extra}endfunction\n`;
    await k.tool("create_script_trigger", { name: "Live Fn", script: "// nothing yet\n" });
    await k.tool("create_script_trigger", { name: "Live Caller", script: caller() });
    await k.save();
    await page.evaluate(`w3.commands.execute("w3.triggers.open")`);
    await until("the Trigger Editor", () => page.evaluate(`w3.editors.activePath() === "map/triggers"`), 30000);
    const before = await reveal("Live Caller");
    if (!before.some((r) => r.includes("SmokeLiveFn")) || !before.some((r) => r.includes("InitTrig_Live_Fn"))) return fail(`before the other trigger has the functions the rows say ${lit(before)} (control)`);

    // 1. Functions typed into another trigger and not saved: not in the script on disk, known to this trigger's check.
    await reveal("Live Fn");
    await typeScript("function SmokeLiveFn takes nothing returns nothing\nendfunction\nfunction InitTrig_Live_Fn takes nothing returns nothing\nendfunction\n");
    if (!(await page.evaluate(`w3.editors.isDirty("map/triggers")`))) return fail(`the typed script left the Trigger Editor saved (unsaved: ${lit(await page.evaluate(`w3.editors.unsavedPaths()`))}) (control)`);
    if (/function SmokeLiveFn\b/.test(onDisk())) return fail("the script on disk already has the typed function (control)");
    const after = await reveal("Live Caller");
    if (after.some((r) => /SmokeLiveFn|InitTrig_Live_Fn/.test(r))) fail(`with the functions typed in the other trigger and not saved the rows say ${lit(after)}`);
    const offered = await page.evaluate(`(async () => (await (await w3.services.get("w3.jassEnv")).map()).env.functions.has("SmokeLiveFn"))()`);
    if (!offered) fail("the live name table has no SmokeLiveFn");

    // 2. A unit placed in the terrain editor and not saved: its global.
    await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    const placed = await page.evaluate(`(() => {
      const ed = window.__liveEd;
      const e = ed.objects.create("w3u", "hfoo", { x: 256, y: 0, player: 0, angle: 0 });
      if (typeof e === "string") return { error: e };
      ed.objects.insert([e]);
      ed.pushEdit({ undo: () => ed.objects.remove([e]), redo: () => ed.objects.insert([e]), terrain: false, objects: true });
      return { editorId: e.editorId };
    })()`);
    if (placed.error) return fail(`placing the footman: ${placed.error}`);
    const global = `gg_unit_hfoo_${String(placed.editorId).padStart(4, "0")}`;
    if (!(await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`))) return fail("the placed footman left the terrain editor saved (control)");
    if (onDisk().includes(global)) return fail(`the script on disk already has ${global} (control)`);
    // The name table has the unit at once, before any check asks for it (the terrain editor's edit made a new one).
    const tableHas = () => page.evaluate(`(async () => (await (await w3.services.get("w3.jassEnv")).map()).env.globals.has(${lit(global)}))()`);
    if (!(await tableHas())) fail(`the name table doesn't have ${global} after the unit was placed`);
    await page.evaluate(`w3.commands.execute("w3.triggers.open")`);
    await until("the Trigger Editor again", () => page.evaluate(`w3.editors.activePath() === "map/triggers"`), 30000);
    await reveal("Live Caller");
    await typeScript(caller(`    call KillUnit(${global})\n    call KillUnit(gg_unit_hfoo_9999)\n`));
    const placedRows = await rows();
    if (placedRows.some((r) => r.includes(global))) fail(`the unsaved unit's ${global} is reported: ${lit(placedRows)}`);
    if (!placedRows.some((r) => r.includes("gg_unit_hfoo_9999"))) fail(`a unit nobody placed isn't reported: ${lit(placedRows)} (control)`);
  } finally {
    await page.evaluate(`window.__liveGroup?.dispose?.(); window.__liveEd = undefined`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The project's tabs come back after a start whose project is there before its file list (openpoints bugs.md,
 *  tab-restore-files): at a real start map-project reopens the last project, and the workbench restores its tabs as soon
 *  as the project is open, while its list is still read. Simulated with the listing held: the project opens, the
 *  workbench is told it changed (as its start does), the welcome page and a tab opened meanwhile are closed. Nothing may
 *  be stored over the remembered tabs while the list is read; once it's read the remembered tabs come back, but not the
 *  one closed meanwhile nor one whose file is really gone. Without the wait every tab was dropped as "not there" and
 *  closing the welcome page stored `{"tabs":[]}`. */
/** The trigger folders (map/triggers/) in the app: one document for the Trigger Editor; a GUI trigger and a custom text
 *  edited and saved write only their two files; files changed outside the app (a checkout) reload while a trigger with
 *  an unsaved edit keeps it, flagged where the files changed it too, and its save writes over nothing else; a category
 *  sharing another's id (as World Editor maps have them) deleted takes only its own contents. */
async function triggerFolders(page, found) {
  try {
  const fail = (what) => found.push(`trigger folders: ${what}`);
  // The mini map with the trigger-folders fixture's tree (imported ids, a library folder with a folder in it, a custom
  // text, a script item, a comment, variables in two folders) and a category "Events" that shares Initialization's id,
  // as World Editor maps have them.
  const dir = join(work, "trigger-folders"), trig = join(dir, "map", "triggers");
  rmSync(dir, { recursive: true, force: true });
  cpSync(FIXTURE, dir, { recursive: true });
  rmSync(trig, { recursive: true, force: true });
  cpSync(join(repo, "tests", "fixtures", "trigger-folders", "map", "triggers"), trig, { recursive: true });
  const initId = JSON.parse(readFileSync(join(trig, "Initialization", "_category.json"), "utf8")).id;
  mkdirSync(join(trig, "Events"), { recursive: true });
  writeFileSync(join(trig, "Events", "_category.json"), `${JSON.stringify({ type: 4, id: initId, name: "Events", isComment: 0, expanded: 1 })}\n`);
  writeFileSync(join(trig, "Events", "Boss_Dies.gui.json"), `${JSON.stringify({ type: 8, name: "Boss Dies", description: "", isComment: 0, enabled: true, initiallyOff: false, runOnInit: false, ecas: [] }, null, 2)}\n`);
  writeFileSync(join(trig, "order.txt"), readFileSync(join(trig, "order.txt"), "utf8").replace("Systems\n", "Systems\nEvents\n"));
  const mtimes = () => new Map(walk(trig).map((p) => [relative(trig, p).replaceAll("\\", "/"), statSync(p).mtimeMs]));
  const rows = () => page.evaluate(`(() => { document.querySelectorAll(".trig-row .trig-caret").forEach((c) => { if (c.textContent === "▸") c.click(); });
    return [...document.querySelectorAll(".trig-row .trig-label")].map((e) => e.textContent.trim()); })()`);
  const dirty = () => page.evaluate(`w3.editors.isDirty("map/triggers")`);
  const save = async () => { await page.evaluate(`w3.editors.saveAll()`); await settled(page); };
  /** Changes written since `before` (mtimes), as paths below map/triggers/: written or added, and removed. */
  const changedSince = (before) => {
    const now = mtimes();
    return { written: [...now].filter(([f, t]) => before.get(f) !== t).map(([f]) => f).sort(), removed: [...before.keys()].filter((f) => !now.has(f)).sort() };
  };
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(dir)}); })()`);
  await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`));
  try {
    // ---- Open: one document, the whole tree ----
    await page.evaluate(`w3.commands.execute("w3.triggers.open")`);
    await until("the trigger tree", async () => (await rows()).includes("Nested"), 20000).catch(async () => fail(`the tree shows ${lit(await rows())}`));
    if (await page.evaluate(`w3.editors.activePath()`) !== "map/triggers") fail(`the Trigger Editor's document is ${await page.evaluate(`w3.editors.activePath()`)}, not map/triggers`);
    for (const name of ["Initialization", "Melee Initialization", "Setup Players", "Systems", "Damage Engine", "Sub", "Padded", "Events", "Boss Dies"]) {
      if (!(await rows()).includes(name)) fail(`the tree lacks ${name}`);
    }
    // ---- A GUI trigger and a custom text edited, saved: only their files are written ----
    let before = mtimes();
    await new Promise((r) => setTimeout(r, 20));
    await page.evaluate(`(async () => { await w3.commands.execute("w3.triggers.reveal", "Melee Initialization"); await w3.commands.execute("w3.triggers.toggleTriggerEnabled"); })()`);
    await page.evaluate(`w3.commands.execute("w3.triggers.reveal", "Setup Players")`);
    await until("the custom text's code editor", () => page.evaluate(`document.querySelector("input.trig-name")?.value === "Setup Players" && !!document.querySelector(".trig-code .cm-content")`), 20000);
    const hands = new Hands(page);
    await hands.click(".trig-code .cm-content");
    await hands.chord("Ctrl+End");
    await hands.type("// typed in the trigger folders");
    await save();
    let w = changedSince(before);
    if (JSON.stringify(w) !== JSON.stringify({ written: ["Initialization/Melee_Initialization.gui.json", "Initialization/Setup_Players.j"], removed: [] })) fail(`the save wrote ${lit(w)}, not the two edited triggers' files`);
    const setupText = readFileSync(join(trig, "Initialization", "Setup_Players.j"), "utf8");
    if (!setupText.startsWith("// @w3proj {") || !setupText.includes("// typed in the trigger folders")) fail(`the custom text's file is ${lit(setupText.slice(0, 200))}`);
    if (!/"enabled": false/.test(readFileSync(join(trig, "Initialization", "Melee_Initialization.gui.json"), "utf8"))) fail("the GUI trigger's file doesn't say it is disabled");
    if (await dirty()) fail("the save left the Trigger Editor unsaved");
    // ---- Changed outside the app (a checkout) while a trigger has an unsaved edit: that edit stays (flagged where
    // the files changed it too), the others reload in place ----
    await page.evaluate(`(async () => { await w3.commands.execute("w3.triggers.reveal", "Nested"); await w3.commands.execute("w3.triggers.toggleTriggerEnabled"); })()`);
    if (!(await dirty())) fail("disabling Nested left the Trigger Editor saved (control)");
    const comment = join(trig, "Systems", "comment.comment.json");
    writeFileSync(comment, readFileSync(comment, "utf8").replace('"description":"About -----.\\nSecond line."', '"description":"From outside."'));
    const melee = join(trig, "Initialization", "Melee_Initialization.gui.json");
    writeFileSync(melee, readFileSync(melee, "utf8").replace('"name": "Melee Initialization"', '"name": "Melee From Git"'));
    const nested = join(trig, "Systems", "Sub", "Nested.gui.json");
    writeFileSync(nested, readFileSync(nested, "utf8").replace('"description": "About Nested.\\nSecond line."', '"description": "Changed outside too."'));
    // The window gets the focus back: the workbench looks for changes outside the app.
    await page.evaluate(`window.dispatchEvent(new Event("focus"))`);
    await until("the outside changes taken in", async () => (await rows()).includes("Melee From Git"), 20000).catch(async () => fail(`after the outside change the tree shows ${lit(await rows())}`));
    await settled(page);
    const held = await page.evaluate(`(async () => { const f = (await w3.services.get("w3.triggers")).liveTriggers(); const by = (n) => f.items.find((i) => i.name === n);
      return { nested: by("Nested")?.enabled, comment: by("-----")?.description, conflict: [...document.querySelectorAll(".trig-row.trig-conflict .trig-label")].map((e) => e.textContent.trim()) }; })()`);
    if (held.nested !== false) fail("the unsaved edit of Nested was lost by the reload");
    if (held.comment !== "From outside.") fail(`the comment changed outside shows ${lit(held.comment)}`);
    if (JSON.stringify(held.conflict) !== JSON.stringify(["Nested"])) fail(`the conflict flags are on ${lit(held.conflict)}, not on Nested (changed outside too)`);
    if (!(await dirty())) fail("after the reload the kept edit isn't unsaved any more");
    before = mtimes();
    await new Promise((r) => setTimeout(r, 20));
    await save();
    w = changedSince(before);
    if (JSON.stringify(w) !== JSON.stringify({ written: ["Systems/Sub/Nested.gui.json"], removed: [] })) fail(`saving the kept edit wrote ${lit(w)}`);
    if (!/"name": "Melee From Git"/.test(readFileSync(melee, "utf8"))) fail("the save wrote over the trigger changed outside");
    // ---- A category sharing another's id deleted: only its own contents go, the other keeps its id and triggers ----
    await page.evaluate(`(async () => { document.querySelectorAll(".trig-row .trig-caret").forEach((c) => { if (c.textContent === "▸") c.click(); });
      [...document.querySelectorAll(".trig-row.trig-cat")].find((r) => r.querySelector(".trig-label")?.textContent.trim() === "Events")?.click(); })()`);
    await until("Events selected", () => page.evaluate(`document.querySelector("input.trig-name")?.value === "Events"`), 5000).catch(() => fail("Events can't be selected"));
    await page.evaluate(`document.querySelector(".trig-toolbar button[title^='Delete']").click()`);
    await settled(page);
    const after = await rows();
    if (after.includes("Events") || after.includes("Boss Dies")) fail(`Events is still there: ${lit(after)}`);
    for (const name of ["Initialization", "Melee From Git", "Setup Players"]) if (!after.includes(name)) fail(`deleting Events took ${name} along`);
    before = mtimes();
    await save();
    w = changedSince(before);
    if (JSON.stringify(w.removed) !== JSON.stringify(["Events/Boss_Dies.gui.json", "Events/_category.json"]) || JSON.stringify(w.written) !== JSON.stringify(["order.txt"])) fail(`deleting Events saved ${lit(w)}`);
    if (existsSync(join(trig, "Events"))) fail("the deleted category's folder is still there");
    if (JSON.parse(readFileSync(join(trig, "Initialization", "_category.json"), "utf8")).id !== initId) fail("Initialization lost its id");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } finally {
    await restoreWindow(page);
  }
}

/** Check Trigger Tree and the per-file diagnostics in the real app, on the mini map with the trigger-folders fixture's
 *  tree as a merge leaves it: a GUI trigger copied into another folder (its stored id twice, order.txt not listing
 *  it), a folder another branch added with an existing folder's id, a folder id the import had twice (listed in
 *  triggers.json importedTwice: never reported, never renumbered) and a custom text calling a function nothing
 *  defines. The command lists both new ids as errors at the later holders, each with Renumber, the
 *  Map script check lists the text's problem at its own file and line; a click opens the file there; Renumber and Fix
 *  order.txt (buttons in the Problems view) write only the files they are about, and the next run has them gone.
 *  A fix waits for the map script due before it and after it (EditLog.settle); an open or a save never runs JassHelper
 *  for a kept script, so that wait is short. A fix is still waited for by its button ("Renumber…" until the run after
 *  it is over), not for a set time; a fix that wrote nothing by then failed. */
async function triggerTree(page, found) {
  const fail = (what) => found.push(`check trigger tree: ${what}`);
  const soon = (check, ms) => until("", check, ms).then(() => true, () => false);
  const dir = join(work, "trigger-tree"), trig = join(dir, "map", "triggers");
  rmSync(dir, { recursive: true, force: true });
  cpSync(FIXTURE, dir, { recursive: true });
  rmSync(trig, { recursive: true, force: true });
  cpSync(join(repo, "tests", "fixtures", "trigger-folders", "map", "triggers"), trig, { recursive: true });
  const original = readFileSync(join(trig, "Initialization", "Melee_Initialization.gui.json"), "utf8");
  const copy = join(trig, "Systems", "Melee_Copy.gui.json");
  writeFileSync(copy, original);
  const setup = join(trig, "Initialization", "Setup_Players.j");
  const setupText = readFileSync(setup, "utf8");
  // Line 3 of the file (the frontmatter is line 1).
  writeFileSync(setup, setupText.replace(/(function Trig_Setup_Players_Actions takes nothing returns nothing)(\r?\n)/, "$1$2    call NoSuchSmokeFunction()$2"));
  // A file made outside Studio (no frontmatter) that defines the function of Setup Players, listed in order.txt: a copy of it.
  writeFileSync(join(trig, "Systems", "Stray_Copy.j"), "function InitTrig_Setup_Players takes nothing returns nothing\nendfunction\n");
  const order = join(trig, "Systems", "order.txt"), orderText = `${readFileSync(order, "utf8")}Stray_Copy.j\n`;
  writeFileSync(order, orderText);
  // Folder ids held twice: Sub shares Initialization's as the imported map had it (triggers.json importedTwice lists
  // it), and a folder "Merged" that another branch added got Systems' (a merge's, not listed).
  const catFile = (d) => join(trig, ...d.split("/"), "_category.json");
  const catJson = (d) => JSON.parse(readFileSync(catFile(d), "utf8"));
  const initId = catJson("Initialization").id, systemsId = catJson("Systems").id;
  writeFileSync(catFile("Systems/Sub"), `${JSON.stringify({ ...catJson("Systems/Sub"), id: initId })}\n`);
  const subText = readFileSync(catFile("Systems/Sub"), "utf8");
  const rootFile = join(trig, "triggers.json");
  writeFileSync(rootFile, readFileSync(rootFile, "utf8").replace(`"importedTwice": {}`, `"importedTwice": {"folders":[${initId}]}`));
  mkdirSync(join(trig, "Merged"), { recursive: true });
  writeFileSync(catFile("Merged"), `${JSON.stringify({ type: 4, id: systemsId, name: "Merged", isComment: 0, expanded: 1 })}\n`);
  writeFileSync(join(trig, "order.txt"), `${readFileSync(join(trig, "order.txt"), "utf8")}Merged\n`);
  const row = (text) => `[...document.querySelectorAll(".problem-row")].find((r) => r.textContent.includes(${lit(text)}))`;
  // Clicks the fix and answers with its button right after the click (the view is drawn again at once): null if there
  // was none.
  const fix = (text, label) => page.evaluate(`(() => {
    const b = [...(${row(text)}?.querySelectorAll("button.problem-fix") ?? [])].find((x) => x.textContent === ${lit(label)});
    if (!b) return null;
    b.click();
    const now = [...(${row(text)}?.querySelectorAll("button.problem-fix") ?? [])].find((x) => x.textContent.startsWith(${lit(label)}));
    return { text: now?.textContent ?? null, disabled: !!now?.disabled };
  })()`);
  // The fix and the run after it are over (JassHelper runs, each up to "vjass.timeout", 60 s, are waited for in it).
  const fixed = () => soon(() => page.evaluate(`!document.querySelector("button.problem-fix.busy")`), 180000);
  const scriptLog = () => page.evaluate(`(w3Workbench.output.channels.get("Map Script") ?? []).slice(-3).join(" | ")`).catch(() => "");
  const clicked = async (text, label) => {
    const b = await fix(text, label);
    if (!b) { fail(`the ${text} problem has no ${label} button`); return false; }
    // Busy until the fix and the run after it are over, taking no second click meanwhile.
    if (b.text !== `${label}…` || !b.disabled) fail(`right after the click ${label}'s button reads ${lit(b.text)} (disabled: ${b.disabled}), not "${label}…" and disabled`);
    if (!(await fixed())) { fail(`${label} was still going after 180 s (Map Script: ${await scriptLog()})`); return false; }
    return true;
  };
  const cursor =() => page.evaluate(`document.querySelector('.statusbar-item[data-id="w3.textEditor.cursor"]')?.textContent ?? ""`);
  await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(dir)}); })()`);
  await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`));
  try {
    // ---- The command: the trigger folders' group of a Problems run ----
    const group = await page.evaluate(`w3.commands.execute("w3.problems.checkTriggerTree")`);
    const listed = (group?.problems ?? []).map((p) => `${p.severity} ${p.location}: ${p.message}`);
    if (!listed.some((l) => l.startsWith("error map/triggers/Systems/Melee_Copy.gui.json: the item \"Melee Initialization\" has the id 0x3000000"))) fail(`the id held twice isn't listed at the copy: ${lit(listed)}`);
    if (!listed.some((l) => l.startsWith(`error map/triggers/Merged/_category.json: the folder "Merged" has the id 0x${systemsId.toString(16)}, as map/triggers/Systems/_category.json has`))) fail(`the folder id a merge made twice isn't listed at the later folder: ${lit(listed)}`);
    if (listed.some((l) => l.includes("Sub/_category.json") || l.includes("folder \"Sub\""))) fail(`the folder id the import had twice (importedTwice) is listed: ${lit(listed)}`);
    const idFixes = (group?.problems ?? []).filter((p) => /has the id/.test(p.message)).map((p) => (p.fixes ?? []).map((f) => f.label).join());
    if (JSON.stringify(idFixes) !== JSON.stringify(["Renumber", "Renumber"])) fail(`the ids held twice offer the fixes ${lit(idFixes)}, not Renumber each`);
    if (!listed.some((l) => l.startsWith("warning map/triggers/Systems/order.txt: Melee_Copy.gui.json isn't listed"))) fail(`the file order.txt doesn't list isn't: ${lit(listed)}`);
    if (!listed.some((l) => l.startsWith("warning map/triggers/Systems/Stray_Copy.j: has no frontmatter and defines InitTrig_Setup_Players"))) fail(`the file without frontmatter that copies a trigger's function isn't listed: ${lit(listed)}`);
    const all = await page.evaluate(`w3.services.get("w3.problems").then((s) => s.problems().map((p) => ({ message: p.message, location: p.location ?? null })))`);
    const text = all.find((p) => p.message === "Unknown function NoSuchSmokeFunction");
    if (text?.location !== "map/triggers/Initialization/Setup_Players.j:3") fail(`the custom text's problem is at ${lit(text?.location ?? all.filter((p) => /NoSuch/.test(p.message)))}, not at its file's line 3`);
    // ---- Click-through: the file at the line ----
    await until("the Problems rows", () => page.evaluate(`!!${row("NoSuchSmokeFunction")}`), 20000).catch(() => {});
    await page.evaluate(`${row("NoSuchSmokeFunction")}?.click()`);
    if (!(await soon(() => page.evaluate(`w3.editors.activePath() === "map/triggers/Initialization/Setup_Players.j"`), 20000))) fail(`a click on the text's problem opened ${await page.evaluate(`w3.editors.activePath()`)}`);
    else if (!(await soon(async () => (await cursor()).startsWith("Ln 3,"), 10000))) fail(`the text's file opened at ${lit(await cursor())}, not at line 3`);
    await page.evaluate(`${row("\"Melee Initialization\" has the id")}?.click()`);
    if (!(await soon(() => page.evaluate(`w3.editors.activePath() === "map/triggers/Systems/Melee_Copy.gui.json"`), 20000))) fail(`a click on the id's problem opened ${await page.evaluate(`w3.editors.activePath()`)}`);
    await page.evaluate(`w3.editors.closeAll()`);
    // ---- Fixes, on request: only their files change ----
    // Once a fix's button is no longer busy, its file is written and the run after it is drawn: nothing to wait for.
    if (await clicked("has the id", "Renumber")) {
      if (readFileSync(copy, "utf8").includes("\"id\"")) fail(`Renumber left the copy's id (Map Script: ${await scriptLog()})`);
      if (readFileSync(join(trig, "Initialization", "Melee_Initialization.gui.json"), "utf8") !== original) fail("Renumber changed the first trigger's file");
      if ("id" in catJson("Merged")) fail(`Renumber left the merged folder's id: ${readFileSync(catFile("Merged"), "utf8")}`);
      if (catJson("Systems").id !== systemsId) fail("Renumber changed the first folder's id");
      if (readFileSync(catFile("Systems/Sub"), "utf8") !== subText) fail("Renumber changed the folder whose id the import had twice");
      if (!readFileSync(rootFile, "utf8").includes(`"importedTwice": {"folders":[${initId}]}`)) fail(`after Renumber triggers.json reads ${lit(readFileSync(rootFile, "utf8"))}`);
      if (!(await page.evaluate(`!${row("has the id")} && !!${row("isn't listed")}`))) fail("after Renumber the Problems view still lists the id (or lost the order.txt warning)");
    }
    if (await clicked("isn't listed", "Fix order.txt")) {
      if (readFileSync(order, "utf8") !== `${orderText}Melee_Copy.gui.json\n`) fail(`Fix order.txt wrote ${lit(readFileSync(order, "utf8"))} (Map Script: ${await scriptLog()})`);
      if (!(await page.evaluate(`!${row("isn't listed")}`))) fail("after Fix order.txt the Problems view still lists the file");
    }
  } finally {
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** GUI triggers in a Lua map on a real tree (trigger-folders-spec.md section 5): a new Lua map gets the 32 triggers of
 *  tests/fixtures/lua-gui-triggers/make.mjs in nested folders (events, conditions, actions, variables and arrays, blocks,
 *  custom script lines, a disabled trigger, comments, script items, hand written custom text), two of them converted to
 *  custom text through the app. Held against the spec: the folder layout on disk, the tree read back after a save and
 *  after opening the project again (the app's and the CLI's reading), pack, unpack and pack giving the same
 *  war3map.wtg and war3map.wct, a war3map.lua with every trigger and no JASS in it that the app's Lua check takes, and
 *  Problems showing only what a made-up tree is known to show. Leaves the map saved. */
async function luaGuiTriggers(page, found) {
  const fail = (what) => found.push(`Lua GUI triggers: ${what}`);
  const tool = mcpTool(page);
  const folder = join(work, "lua-gui");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const { luaGuiTriggers: make } = await import(pathToFileURL(join(repo, "tests", "fixtures", "lua-gui-triggers", "make.mjs")).href);
  const { file, texts, convert, counts } = make();
  // lib/script/names.ts ident(): every UTF-8 byte that isn't a letter, digit or _ becomes _; a "u" after a trailing _.
  const ident = (n) => { const s = [...new TextEncoder().encode(n.trimEnd())].map((b) => (/[A-Za-z0-9_]/.test(String.fromCharCode(b)) ? String.fromCharCode(b) : "_")).join(""); return s.endsWith("_") ? `${s}u` : s; };
  const confirm = await page.evaluate(`(() => { window.__luaGuiConfirm = w3.window.confirm; w3.window.confirm = async () => true; return true; })()`);
  try {
    await page.evaluate(`w3.editors.closeAll()`);
    await tool("new_map", { name: "Lua Gui", script: "lua", width: 32, height: 32, folder });
    const root = await page.evaluate(`w3.workspace.project()?.root`);
    await page.evaluate(`w3.commands.execute("w3.script.settle")`);
    await writeTriggerTree(page, file, texts);
    await page.evaluate(`w3.commands.execute("w3.script.settle")`);
    const trig = join(root, "map", "triggers");

    // ---- The folder layout on disk ----
    const onDisk = () => walk(trig).map((p) => relative(trig, p).replaceAll("\\", "/")).sort();
    let files = onDisk();
    const count = (re) => files.filter((f) => re.test(f)).length;
    for (const dir of ["Setup/Players", "Setup/Regions", "Game/Waves/Boss", "Utility", "Notes"]) if (!files.some((f) => f.startsWith(`${dir}/`))) fail(`no folder ${dir}/ in map/triggers/ (${lit(files.slice(0, 12))})`);
    if (count(/\.gui\.json$/) !== counts.gui) fail(`${count(/\.gui\.json$/)} .gui.json files, not ${counts.gui}`);
    if (count(/\.comment\.json$/) !== file.items.filter((i) => i.type === 16).length) fail(`${count(/\.comment\.json$/)} .comment.json files`);
    if (count(/\.lua$/) !== 4) fail(`${count(/\.lua$/)} .lua files, not 4 (2 script items, a custom text, the header): ${lit(files.filter((f) => /\.lua$/.test(f)))}`);
    if (count(/\.(j|vjass)$/)) fail(`JASS files in a Lua map: ${lit(files.filter((f) => /\.(j|vjass)$/.test(f)))}`);
    if (!files.includes("header.lua")) fail("no header.lua");
    if (files.includes("Game/Waves/Boss/_category.json") === false) fail("the nested category Boss has no _category.json");
    if (!files.includes("Setup/Players/variables.json") || !files.includes("Setup/variables.json") || !files.includes("variables.json")) fail(`variables.json isn't in each folder that has variables: ${lit(files.filter((f) => /variables/.test(f)))}`);
    if (files.some((f) => /war3map\.w3[a-z]|war3map\.wtg|war3map\.wct/.test(f))) fail("a raw war3map.wtg / .wct beside the folders");
    if (JSON.parse(readFileSync(join(trig, "triggers.json"), "utf8")).script !== "generated") fail("the script isn't \"generated\"");
    const order = readFileSync(join(trig, "Game", "Waves", "order.txt"), "utf8").split("\n").filter(Boolean);
    if (!order.includes("Boss") || order.indexOf("Boss") < order.indexOf("Wave_One")) fail(`Waves/order.txt: ${lit(order)}`);
    const disabled = JSON.parse(readFileSync(join(trig, "Setup", "Regions", "Region_Disabled.gui.json"), "utf8"));
    if (disabled.enabled !== false) fail("the disabled trigger's file doesn't say it is disabled");
    const lua = readFileSync(join(trig, "Utility", "Hand_Written.lua"), "utf8");
    if (!lua.startsWith("-- @w3proj {") || !lua.includes("InitTrig_Hand_Written")) fail(`Hand_Written.lua starts ${lit(lua.slice(0, 80))}`);

    // ---- Two triggers converted to custom text, as a user does ----
    await page.evaluate(`w3.commands.execute("w3.triggers.open")`);
    for (const name of convert) {
      await page.evaluate(`(async () => { await w3.commands.execute("w3.triggers.reveal", ${lit(name)}); await w3.commands.execute("w3.triggers.convertToCustomText"); })()`);
    }
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    await page.evaluate(`w3.commands.execute("w3.script.settle")`);
    files = onDisk();
    for (const name of convert) {
      const stem = ident(name);
      if (files.includes(`${/Wave/.test(name) ? "Game/Waves" : "Game/Waves/Boss"}/${stem}.gui.json`)) fail(`${name} is still a .gui.json after the conversion`);
      const at = files.find((f) => f.endsWith(`/${stem}.lua`));
      if (!at) { fail(`no ${stem}.lua after converting ${name}`); continue; }
      const body = readFileSync(join(trig, at), "utf8");
      if (!body.includes(`function InitTrig_${stem}()`) || /\btakes nothing\b|\bendfunction\b|^\s*call /m.test(body)) fail(`${at} isn't Lua: ${lit(body.slice(0, 200))}`);
    }

    // ---- Saved and opened again: the same tree, read by the app and by the CLI ----
    const keep = await readTriggerTree(page);
    const cliRead = () => { const r = spawnSync(cli, ["triggers", root], { encoding: "utf8", maxBuffer: 1 << 28 }); if (r.status !== 0) throw new Error(`w3proj triggers: ${r.stderr}`); return JSON.parse(r.stdout); };
    const same = (a, b) => JSON.stringify({ file: a.file, custom: a.custom }) === JSON.stringify({ file: b.file, custom: b.custom });
    if (keep.file.items.filter((i) => i.type === 8 && i.isCustom).length !== 3) fail(`${keep.file.items.filter((i) => i.type === 8 && i.isCustom).length} custom-text triggers, not 3`);
    if (keep.file.items.length !== file.items.length || keep.file.variables.length !== file.variables.length) fail(`the tree read back has ${keep.file.items.length} items and ${keep.file.variables.length} variables, not ${file.items.length} and ${file.variables.length}`);
    // What was written and not converted comes back as written.
    const was = new Map(file.items.map((i) => [i.type + ":" + i.name, i]));
    for (const i of keep.file.items) {
      if (convert.includes(i.name)) continue;
      const w = was.get(i.type + ":" + i.name);
      if (!w) { fail(`${i.name} was not written`); continue; }
      const { id: _a, parent: _b, ...a } = i, { id: _c, parent: _d, ...b } = w;
      const sa = JSON.stringify(a), sb = JSON.stringify(b);
      if (sa !== sb) { const at = [...sa].findIndex((c, k) => c !== sb[k]); fail(`${i.name} changed in the round trip, from character ${at}: ${lit(sa.slice(Math.max(0, at - 60), at + 80))} against ${lit(sb.slice(Math.max(0, at - 60), at + 80))}`); }
    }
    if (!same(keep, cliRead())) fail("the CLI reads another tree from the folders than the app does");
    await page.evaluate(`(async () => { await w3.editors.closeAll(); await w3.workspace.open(${lit(root)}); })()`);
    await settled(page);
    const reopened = await readTriggerTree(page);
    if (!same(keep, reopened)) fail("the tree after opening the project again differs from the one saved");
    if (JSON.stringify(onDisk()) !== JSON.stringify(files)) fail("opening the project again changed the files in map/triggers/");

    // ---- Pack, unpack, pack: the same war3map.wtg and war3map.wct ----
    const packed = join(folder, "first.w3x");
    const p1 = spawnSync(cli, ["pack", root, "-o", packed], { encoding: "utf8" });
    if (p1.status !== 0) fail(`pack: ${(p1.stdout + p1.stderr).trim().slice(-300)}`);
    else {
      const cat = (map, name) => { const r = spawnSync(cli, ["cat", map, name], { maxBuffer: 1 << 28 }); return r.status === 0 ? r.stdout : null; };
      const back = join(folder, "back"), again = join(folder, "again.w3x");
      const u = spawnSync(cli, ["unpack", packed, back, ...(game ? ["--game", game] : [])], { encoding: "utf8" });
      const p2 = u.status === 0 ? spawnSync(cli, ["pack", back, "-o", again], { encoding: "utf8" }) : null;
      if (u.status !== 0 || p2?.status !== 0) fail(`round trip: ${(u.stderr + (p2?.stderr ?? "")).trim().slice(-300)}`);
      for (const name of ["war3map.wtg", "war3map.wct", "war3map.lua"]) {
        const a = cat(packed, name), b = p2?.status === 0 ? cat(again, name) : null;
        if (!a) fail(`no ${name} in the packed map`);
        else if (!b || !a.equals(b)) fail(`${name} differs after unpack and pack (${a.length} against ${b?.length} bytes)`);
      }
      const script = cat(packed, "war3map.lua")?.toString("utf8") ?? "";
      for (const t of file.items.filter((i) => i.type === 8 && i.enabled)) {
        if (!script.includes(`InitTrig_${ident(t.name)}`)) fail(`war3map.lua has no InitTrig_${ident(t.name)}`);
      }
      if (!script.includes("LuaGuiHeaderValue") || !script.includes("LuaGuiHelpers")) fail("the header or a script item isn't in war3map.lua");
      if (/\btakes nothing returns\b|^\s*endfunction\b|^\s*call /m.test(script)) fail("war3map.lua has JASS in it");
      // A disabled trigger has its gg_trg_ global and nothing else in the script (as in the World Editor).
      if (/Trig_Region_Disabled/.test(script)) fail("the disabled trigger's functions are in war3map.lua");
    }

    // ---- The app's Lua check of war3map.lua, and Problems ----
    const built = JSON.parse(await tool("build_script"));
    if (built?.language !== "lua") fail(`build_script checked ${lit(built?.language)}, not lua`);
    if (!built?.lines || built.lines < 100) fail(`build_script saw ${built?.lines} lines`);
    if (built?.errors) fail(`the Lua check of war3map.lua finds ${built.errors} errors: ${lit(JSON.stringify(built.problems).slice(0, 400))}`);
    const run = await page.evaluate(`(async () => (await w3.services.get("w3.problems")).runChecked())()`);
    // The leak check's hints are left out: the tree uses "Center Of Region" inline, as GUI triggers commonly do, and those hints are right.
    const reports = (run?.problems ?? []).filter((p) => !(p.severity === "info" && /nothing removes it/.test(p.message))).map((p) => `${p.severity} ${p.location ?? ""}: ${p.message}`);
    // The tree is made to be clean: Problems has nothing else to say about it (a report here is a wrong check or a wrong map).
    if (reports.length) fail(`Problems reports ${reports.length}: ${lit(reports.slice(0, 8))}`);
    if (await page.evaluate(`w3.editors.isDirty("map/triggers")`)) fail("the map is left unsaved");
    if (await page.evaluate(`!!document.querySelector(".modal, .dialog-backdrop, .confirm")`)) fail("a question is left on the screen");
  } finally {
    if (confirm) await page.evaluate(`(() => { w3.window.confirm = window.__luaGuiConfirm; delete window.__luaGuiConfirm; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** The Lua check's names in the Problems view, on a new Lua map with a script file in its trigger folders: a call of a
 *  name nothing defines is a warning at the file's line; the game's natives (also common.ai's UnitAlive), Blizzard
 *  functions, Lua's own, the generated war3map.lua's functions and a function defined further down aren't reported. */
async function luaNames(page, found) {
  const fail = (what) => found.push(`Lua names: ${what}`);
  const tool = mcpTool(page);
  const folder = join(work, "lua-names");
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const confirm = await page.evaluate(`(() => { window.__luaNamesConfirm = w3.window.confirm; w3.window.confirm = async () => true; return true; })()`);
  try {
    await page.evaluate(`w3.editors.closeAll()`);
    await tool("new_map", { name: "Lua Names", script: "lua", width: 32, height: 32, folder });
    await page.evaluate(`w3.commands.execute("w3.script.settle")`);
    const text = [
      `-- @w3proj {"type":32,"name":"Lua Names"}`,
      "function Lua_Names_Run()",
      "  NoSuchLuaFunction()",
      "  print(UnitAlive(nil), I2S(1), BJDebugMsg('x'), tostring(GetTriggerUnit()))",
      "  InitGlobals()",
      "  Lua_Names_Later()",
      "end",
      "function Lua_Names_Later() end",
      "",
    ].join("\n");
    await page.evaluate(`(async () => { await w3.workspace.writeText("map/triggers/Lua_Names.lua", ${lit(text)}); await w3.workspace.refresh(); })()`);
    await settled(page);
    const run = await page.evaluate(`(async () => (await w3.services.get("w3.problems")).runChecked())()`);
    const names = (run?.problems ?? []).filter((p) => /^Unknown function /.test(p.message)).map((p) => `${p.severity} ${p.location}: ${p.message}`);
    if (!names.includes("warning map/triggers/Lua_Names.lua:3: Unknown function NoSuchLuaFunction")) fail(`the unknown call isn't a warning at the file's line 3: ${lit(names)}`);
    if (names.length !== 1) fail(`other names are reported too: ${lit(names)}`);
    // Completion after `t.` offers the fields of the local table of that function only, and `self.` in a method its table's.
    const scopes = [
      `-- @w3proj {"type":32,"name":"Lua Scopes"}`,
      "Lua_Scopes_T = {}",
      "function Lua_Scopes_One()", "  local t = {}", "  t.alpha = 1", "  t.", "end",
      "function Lua_Scopes_Two()", "  local t = {}", "  t.beta = 1", "end",
      "function Lua_Scopes_T:run()", "  self.gamma = 1", "  self.", "end", ""].join("\n");
    await page.evaluate(`(async () => { await w3.workspace.writeText("map/triggers/Lua_Scopes.lua", ${lit(scopes)}); await w3.workspace.refresh(); })()`);
    const offered = async (line, col) => {
      await page.evaluate(`w3.commands.execute("w3.text.revealLine", "map/triggers/Lua_Scopes.lua", ${line})`);
      await until("the Lua text", () => page.evaluate(`!!document.querySelector(".cm-content")`), 20000);
      return page.evaluate(`(async () => {
        const view = document.querySelector(".cm-content").cmTile.root.view;
        const pos = view.state.doc.line(${line}).from + ${col};
        view.dispatch({ selection: { anchor: pos } });
        view.focus();
        document.querySelector(".cm-content").dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", keyCode: 32, ctrlKey: true, bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 1500));
        return [...document.querySelectorAll(".cm-tooltip-autocomplete li .cm-completionLabel")].map((e) => e.textContent).sort().join();
      })()`);
    };
    const inOne = await offered(6, 4);
    if (inOne !== "alpha") fail(`t. in the first function offers ${lit(inOne)}, not alpha`);
    const inSelf = await offered(14, 7);
    if (inSelf !== "gamma,run") fail(`self. in a method offers ${lit(inSelf)}, not gamma,run`);
  } finally {
    if (confirm) await page.evaluate(`(() => { w3.window.confirm = window.__luaNamesConfirm; delete window.__luaNamesConfirm; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** Validate Map Triggers, renaming what triggers refer to, the AI Editor's Add To Map and custom data, and the Problems'
 *  Map Properties links, through the app on a new map (the game's TriggerData): a broken parameter is reported and a
 *  click on it opens the trigger with the parameter marked, while the valid triggers report nothing; renaming a trigger
 *  rewrites its gg_trg_ references and, after the question, its InitTrig_ in its text, as one undo step; renaming a region
 *  rewrites gg_rct_ in GUI parameters and script, once with the Trigger Editor closed (the files) and once with it open
 *  (its GUI parameters at once, undone and redone with the rename, the script asked about and both saved with the
 *  terrain editor); a sound renamed in the Sound Editor rewrites gg_snd_ on save, and References in triggers stays empty; Add To Map writes Scripts\<name>.ai and its one
 *  import entry, the map packs and verifies; custom data goes in from a unit file, comes out as a .w3o, and undo takes it
 *  out again; a missing loading screen model opens Map Properties at Loading Screen. */
async function triggersAndAi(page, found) {
  try {
  const fail = (what) => found.push(`triggers and AI: ${what}`);
  const k = await heightKit(page, "TriggersAi");
  const dir = join(work, "triggers-ai");
  mkdirSync(dir, { recursive: true });
  // The answers a user gives: rename in script too; files chosen here.
  await page.evaluate(`(() => {
    window.__kept = { warn: w3.window.showWarning, pick: w3.window.pickFile, save: w3.window.pickSaveFile };
    window.__warned = [];
    w3.window.showWarning = async (m) => { window.__warned.push(m); return "Rename in script too"; };
  })()`);
  const warned = () => page.evaluate(`window.__warned.splice(0)`);
  const listProblems = () => page.evaluate(`(async () => { const s = await w3.services.get("w3.problems"); await s.run();
    return s.problems().map((p) => ({ severity: p.severity, message: p.message, location: p.location ?? "", reveal: p.reveal ?? null })); })()`);
  const refsProblems = (list) => list.filter((p) => /doesn't exist in this map/.test(p.message));
  // The trigger folders as they are on disk: their items, and all their texts as one (header first).
  const wtgFile = () => { const t = triggersOnDisk(k.root); return t && { items: t.items, variables: t.variables }; };
  const wct = () => triggersOnDisk(k.root)?.text ?? "";
  /** Clicks the Problems row whose text has `text`, then waits until `shown` (a page expression: where the row goes)
   *  comes true and the app is at rest. False: no such row. */
  const clickProblem = async (text, shown) => {
    await page.evaluate(`w3.views.show("problems")`);
    const row = `[...document.querySelectorAll(".problem-row.clickable")].find((r) => r.textContent.includes(${lit(text)}))`;
    if (!(await soon(() => page.evaluate(`!!${row}`), 5000))) return false;
    await page.evaluate(`${row}.click()`);
    // Not shown within the time: reported as no row to click (the callers fail on false).
    const arrived = await soon(() => page.evaluate(shown), 10000);
    await settled(page);
    return arrived;
  };
  /** Selects the tree's row of the trigger `name` (with `open`, closed categories opened first) and waits for it in
   *  the name box. False: no such row. */
  const selectTrigger = async (name, open = false) => {
    const clicked = await page.evaluate(`(() => {
      if (${open}) document.querySelectorAll(".trig-row .trig-caret").forEach((c) => { if (c.textContent === "▸") c.click(); });
      const row = [...document.querySelectorAll(".trig-row")].find((r) => r.textContent.trim() === ${lit(name)});
      row?.click();
      return !!row;
    })()`);
    // Not in the name box within the time: as no such row (the callers fail on false).
    return clicked && (await soon(() => page.evaluate(`document.querySelector("input.trig-name")?.value === ${lit(name)}`), 5000));
  };
  /** Types `to` as the selected trigger's name (its change event), then waits for the question about custom script
   *  and for the app at rest. */
  const renameTrigger = async (to) => {
    await page.evaluate(`(() => { const input = document.querySelector(".trig-name"); input.value = ${lit(to)}; input.dispatchEvent(new Event("change")); })()`);
    if (!(await soon(() => page.evaluate(`window.__warned.length > 0`), 5000))) fail(`renaming the trigger to ${to} asked nothing about the custom script`);
    await settled(page);
  };
  try {
    // ---- A region, triggers naming it, script naming both ---------------------------------------------------------
    await k.tool("add_region", { name: "Smoke Gate", left: -256, bottom: -256, right: 256, top: 256 });
    await k.tool("create_script_trigger", { name: "Gate Script", script: "function InitTrig_Gate_Script takes nothing returns nothing\n    call RemoveRect(gg_rct_Smoke_Gate)\nendfunction\n" });
    await k.tool("create_script_trigger", { name: "Gate Watch", script: "" });
    await k.tool("create_script_trigger", { name: "Broken Kill", script: "" });
    await k.tool("set_script_header", { script: "// gg_rct_Smoke_Gate and gg_trg_Gate_Watch\n" });
    const p1 = (value) => ({ type: 1, value });
    const line = (kind, name, params) => ({ kind, name, enabled: true, params, children: [] });
    const guis = {
      "Gate Watch": [line(0, "TriggerRegisterEnterRectSimple", [p1("gg_rct_Smoke_Gate")]), line(2, "TriggerExecute", [p1("gg_trg_Gate_Script")]), line(2, "RemoveRect", [p1("gg_rct_Smoke_Gate")])],
      "Broken Kill": [line(0, "MapInitializationEvent", []), line(2, "KillUnit", [{ type: 0, value: "PlayerNA" }])],
    };
    // Made GUI triggers, their text slots left as they are.
    await editTriggerTree(page, `for (const [name, ecas] of Object.entries(${lit(guis)})) { const t = file.items.find((i) => i.name === name); t.isCustom = false; t.ecas = ecas; }`);

    // ---- Validate Map Triggers ---------------------------------------------------------------------------------------
    let list = await listProblems();
    const flagged = list.filter((p) => p.reveal?.command === "w3.triggers.reveal");
    const broken = flagged.filter((p) => p.location === "Broken Kill");
    if (broken.length !== 1 || !/^Action 1: .*parameter 1 \(Unit\): .* is Player, not Unit$/.test(broken[0].message)) fail(`Broken Kill is reported as ${lit(broken.map((p) => p.message))}`);
    // Control: the map's own trigger, Gate Watch and the script triggers are valid, and their references exist.
    const others = flagged.filter((p) => p.location !== "Broken Kill");
    if (others.length) fail(`valid triggers are reported: ${others.map((p) => `${p.location}: ${p.message}`).join(" | ").slice(0, 400)}`);
    if (!(await clickProblem("is Player, not Unit", `w3.editors.activePath() === "map/triggers" && !!document.querySelector(".trig-eca.active .trig-param.trig-flagged")`))) fail("the Problems view has no row to click for Broken Kill");
    else {
      const shown = await page.evaluate(`({ active: w3.editors.activePath(), tree: document.querySelector(".trig-row.active")?.textContent ?? null,
        marked: !!document.querySelector(".trig-eca.active .trig-param.trig-flagged"), text: document.querySelector(".trig-eca.active .trig-flagged")?.textContent ?? null })`);
      if (shown.active !== "map/triggers" || !/Broken Kill/.test(shown.tree ?? "") || !shown.marked) fail(`a click on the problem shows ${lit(shown)}, not Broken Kill with its parameter marked`);
    }

    // ---- Renaming a trigger: its references, its InitTrig_ after the question, one undo step ---------------------------
    if (!(await selectTrigger("Gate Script"))) fail("no Gate Script in the tree");
    else await renameTrigger("Gate Runner");
    const askedTrigger = await warned();
    if (askedTrigger.length !== 1 || !/gg_trg_Gate_Script and InitTrig_Gate_Script appear 1 time in custom script/.test(askedTrigger[0] ?? "")) fail(`renaming the trigger asked ${lit(askedTrigger)}`);
    await k.save();
    const afterRename = JSON.stringify(wtgFile());
    if (!afterRename.includes("gg_trg_Gate_Runner") || afterRename.includes("gg_trg_Gate_Script") || !afterRename.includes("\"Gate Runner\"")) fail("the trigger's gg_trg_ parameter didn't follow its new name");
    if (!/InitTrig_Gate_Runner/.test(wct()) || /InitTrig_Gate_Script/.test(wct())) fail("the trigger's own InitTrig_ didn't follow its new name");
    list = await listProblems();
    if (refsProblems(list).length) fail(`after renaming the trigger, References in triggers reports ${refsProblems(list).map((p) => p.message).join(" | ")}`);
    await page.evaluate(`w3.editors.open("map/triggers")`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await k.save();
    const undone = JSON.stringify(wtgFile());
    if (!undone.includes("gg_trg_Gate_Script") || undone.includes("Gate Runner") || !/InitTrig_Gate_Script/.test(wct())) fail("one undo didn't take the rename and its references back");
    // A GUI trigger has only its gg_trg_ name in the script (the header): the question is about one name.
    if (!(await selectTrigger("Gate Watch", true))) fail("no Gate Watch in the tree");
    else {
      await renameTrigger("Gate Guard");
      await page.evaluate(`w3.commands.execute("workbench.undo")`);
      await settled(page);
      if (await page.evaluate(`w3.editors.isDirty("map/triggers")`)) fail("undoing the rename of Gate Watch left unsaved changes");
    }
    const askedGui = await warned();
    if (askedGui.length !== 1 || askedGui[0] !== "gg_trg_Gate_Watch appears 1 time in custom script. Rename it there too?") fail(`renaming a GUI trigger asked ${lit(askedGui)}`);
    // A parameter without a value (a variable of no name, as Validate reports "isn't set") shows its argument in red.
    const killParam = `file.items.find((i) => i.name === "Broken Kill").ecas[1].params`;
    await editTriggerTree(page, `window.__keptParam = ${killParam}[0]; ${killParam}[0] = { type: 1, value: "" }`);
    // The open Trigger Editor read the file again (a reload after a write is part of settled()).
    await settled(page);
    const unsetShown = (await selectTrigger("Broken Kill", true)) ? await page.evaluate(`[...document.querySelectorAll(".trig-eca .trig-param.unset")].map((e) => e.textContent)`) : null;
    if (!unsetShown?.length || unsetShown.some((t) => !/^<.+>$/.test(t))) fail(`a parameter without a value shows as ${lit(unsetShown)}, not its argument's name`);
    await editTriggerTree(page, `${killParam}[0] = window.__keptParam; delete window.__keptParam`);
    await settled(page);

    // ---- Renaming a region with the Trigger Editor closed: the files follow ---------------------------------------------
    await page.evaluate(`w3.editors.close("map/triggers")`);
    /** Renames the region in the Regions tab's name box, then saves the terrain editor unless `save` is false. */
    const renameRegion = async (from, to, save = true) => {
      await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
      await until("the terrain editor's tabs", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt" && [...document.querySelectorAll(".terrain-tab")].some((b) => b.textContent === "Regions")`), 20000);
      await k.tab("Regions");
      const index = k.read("war3map.w3r.json").regions.find((r) => r.name === from)?.index;
      const listed = await page.evaluate(`(() => {
        const s = document.querySelector('select[title="Go to a region"]');
        if (!s) return false;
        s.value = ${lit(String(index))}; s.dispatchEvent(new Event("change"));
        return true;
      })()`);
      if (!listed) return "no region list";
      // The region selected: its name in the name box.
      if (!(await soon(() => page.evaluate(`document.querySelector(".terrain-region-name")?.value === ${lit(from)}`), 5000))) return `no name box for ${from}`;
      await page.evaluate(`(() => { const i = document.querySelector(".terrain-region-name"); i.value = ${lit(to)}; i.dispatchEvent(new Event("change")); })()`);
      if (save) {
        await page.evaluate(`w3.commands.execute("workbench.save")`);
        await settled(page);
      }
      return null;
    };
    // A text editor open on a script trigger's file (saved: typed in, then Ctrl+S): the rename rewrites that file, and the
    // editor takes the new text in place: the same editor, the cursor where it was, the undo history still there.
    const gateScript = await page.evaluate(`w3.workspace.files().map((f) => f.path).find((p) => /Gate_Script\\.j$/i.test(p)) ?? null`);
    const scriptTab = `w3Workbench.editors.tabs.find((t) => t.path === ${lit(gateScript)})`;
    if (!gateScript) fail("no Gate_Script.j file in the triggers (control)");
    else {
      await page.evaluate(`w3.editors.open(${lit(gateScript)})`);
      await until("the script file's text editor", () => page.evaluate(`!!${scriptTab}?.instance?.viewState && !!document.querySelector(".editor-pane:not([hidden]) .cm-content")`), 20000);
      await k.hands.click(".editor-pane:not([hidden]) .cm-content");
      await k.hands.chord("Ctrl+End");
      await k.hands.type("// by hand");
      await k.hands.chord("Ctrl+S");
      await settled(page);
      await page.evaluate(`${scriptTab}.instance.__smoke = "kept"`);
      var cursorBefore = await page.evaluate(`${scriptTab}.instance.viewState()`);
      if (await page.evaluate(`w3.editors.isDirty(${lit(gateScript)})`)) fail("the script file's editor is unsaved after Ctrl+S (control)");
    }
    const r1 = await renameRegion("Smoke Gate", "Smoke Door");
    if (r1) fail(r1);
    if (gateScript) {
      const text = () => page.evaluate(`${scriptTab}?.instance?.backup?.() ?? null`);
      await until("the open script file's editor to take the new name", async () => /gg_rct_Smoke_Door/.test((await text()) ?? ""), 15000)
        .catch(async () => fail(`the open text editor of ${gateScript} still shows ${lit(((await text()) ?? "").slice(0, 120))}`));
      const same = await page.evaluate(`${scriptTab}?.instance?.__smoke ?? null`);
      if (same !== "kept") fail("the text editor of the script file was opened again, not reloaded in place");
      const cursorAfter = await page.evaluate(`${scriptTab}?.instance?.viewState?.() ?? null`);
      if (!cursorAfter || cursorAfter.anchor !== cursorBefore.anchor || cursorAfter.head !== cursorBefore.head) fail(`the cursor was ${lit(cursorBefore)} before the rename and is ${lit(cursorAfter)} after`);
      if (!/\/\/ by hand/.test((await text()) ?? "")) fail("the typed text went with the reload");
      if (await page.evaluate(`w3.editors.isDirty(${lit(gateScript)})`)) fail("the reload left the script file's editor with unsaved changes");
      // The undo history is still there: undoing (a step or two: the reload is an edit of its own) takes the typed text away.
      await page.evaluate(`w3.editors.open(${lit(gateScript)})`);
      let undos = 0;
      while (/\/\/ by hand/.test((await text()) ?? "") && undos < 4) {
        await page.evaluate(`w3.commands.execute("workbench.undo")`);
        undos++;
        await settled(page);
      }
      if (/\/\/ by hand/.test((await text()) ?? "")) fail(`${undos} undos in the reloaded text editor didn't take the typed text back (the history is gone)`);
      for (let i = 0; i < undos + 1 && (await page.evaluate(`w3.editors.isDirty(${lit(gateScript)})`)); i++) {
        await page.evaluate(`w3.commands.execute("workbench.redo")`);
        await settled(page);
      }
      if (await page.evaluate(`w3.editors.isDirty(${lit(gateScript)})`)) fail("redoing the undone steps didn't bring the script file's editor back to saved");
      await page.evaluate(`w3.editors.close(${lit(gateScript)})`);
    }
    const askedRegion = await warned();
    if (askedRegion.length !== 1 || !/gg_rct_Smoke_Gate appears 2 times in custom script/.test(askedRegion[0] ?? "")) fail(`renaming the region asked ${lit(askedRegion)}`);
    const doorWtg = JSON.stringify(wtgFile());
    if ((doorWtg.match(/gg_rct_Smoke_Door/g) ?? []).length !== 2 || doorWtg.includes("gg_rct_Smoke_Gate")) fail(`the region's GUI parameters didn't follow its new name (Trigger Editor closed): ${(doorWtg.match(/gg_rct_Smoke_\w+/g) ?? []).join(" ")}`);
    if (!/RemoveRect\(gg_rct_Smoke_Door\)/.test(wct()) || !/\/\/ gg_rct_Smoke_Door and/.test(wct())) fail("the region's script uses didn't follow its new name (Trigger Editor closed)");
    list = await listProblems();
    if (refsProblems(list).length) fail(`after renaming the region, References in triggers reports ${refsProblems(list).map((p) => p.message).join(" | ")}`);

    // ---- The same with the Trigger Editor open and nothing unsaved in it: its GUI parameters and, after the question, its
    // script text follow at once, undo and redo in the terrain editor take them along, and the save asks nothing and saves
    // both; a new region with the renamed one's old name keeps its own references ----------------------------------------
    await page.evaluate(`w3.commands.execute("w3.triggers.open")`);
    const held = () => page.evaluate(`(async () => JSON.stringify((await w3.services.get("w3.triggers")).liveTriggers()))()`);
    // The Trigger Editor open with the triggers it holds.
    await until("the Trigger Editor's triggers", async () => (await held()) !== "null", 20000);
    const trigDirty = () => page.evaluate(`w3.editors.isDirty("map/triggers")`);
    const holds = async (name, when) => {
      const now = await held();
      const other = name === "Smoke_Arch" ? "Smoke_Door" : "Smoke_Arch";
      if ((now.match(new RegExp(`gg_rct_${name}`, "g")) ?? []).length !== 2 || now.includes(`gg_rct_${other}`)) fail(`${when}, the open Trigger Editor doesn't hold gg_rct_${name} in its two parameters`);
    };
    /** The open Trigger Editor holding gg_rct_`name` (and no longer the other name), and the app at rest. */
    const follows = async (name) => {
      const other = name === "Smoke_Arch" ? "Smoke_Door" : "Smoke_Arch";
      if (!(await soon(async () => { const now = await held(); return now.includes(`gg_rct_${name}`) && !now.includes(`gg_rct_${other}`); }, 5000))) fail(`the open Trigger Editor didn't come to hold gg_rct_${name} instead of gg_rct_${other}`);
      // The script text too (header, custom text, Custom Script action): the rename's own question was answered.
      const texts = () => page.evaluate(`(async () => JSON.stringify((await w3.services.get("w3.triggers")).liveCustom()))()`);
      if (!(await soon(async () => { const now = await texts(); return now.includes(`gg_rct_${name}`) && !now.includes(`gg_rct_${other}`); }, 5000))) fail(`the open Trigger Editor's script text didn't come to hold gg_rct_${name} instead of gg_rct_${other}`);
      await settled(page);
    };
    const r2 = await renameRegion("Smoke Door", "Smoke Arch", false);
    if (r2) fail(r2);
    await follows("Smoke_Arch");
    await holds("Smoke_Arch", "right after the region's rename");
    if (!(await trigDirty())) fail("the Trigger Editor's follow of the region's new name isn't an unsaved change");
    // The question comes with the rename, and the files still have the old name: nothing is saved yet.
    const askedFollow = await warned();
    if (askedFollow.length !== 1 || !/gg_rct_Smoke_Door appears 2 times in custom script/.test(askedFollow[0] ?? "")) fail(`renaming the region with the Trigger Editor open asked ${lit(askedFollow)}`);
    if (!/RemoveRect\(gg_rct_Smoke_Door\)/.test(wct())) fail("the region's rename reached the script files before any save");
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await follows("Smoke_Door");
    await holds("Smoke_Door", "after undoing the region's rename");
    if (await trigDirty()) fail("undoing the region's rename left the Trigger Editor unsaved (its follow wasn't taken back)");
    await page.evaluate(`w3.commands.execute("workbench.redo")`);
    await follows("Smoke_Arch");
    await holds("Smoke_Arch", "after redoing the region's rename");
    await page.evaluate(`(async () => { await w3.editors.open("map/war3map.w3e.txt"); await w3.commands.execute("workbench.save"); })()`);
    await settled(page);
    const askedOpen = await warned();
    if (askedOpen.length) fail(`saving the renamed region with the Trigger Editor open asked again: ${lit(askedOpen)}`);
    if (await trigDirty()) fail("the open Trigger Editor wasn't saved after taking the region's new name");
    const archWtg = JSON.stringify(wtgFile());
    if ((archWtg.match(/gg_rct_Smoke_Arch/g) ?? []).length !== 2 || /RemoveRect\(gg_rct_Smoke_Door\)/.test(wct())) fail("the region's references didn't follow its new name through the open Trigger Editor");
    // Another region given the renamed one's old name: the references made to it afterwards are its own, not renamed at the save.
    // (Made first: the tools add no region while the terrain editor has unsaved changes.)
    await k.tool("add_region", { name: "Smoke Extra", left: 512, bottom: 512, right: 768, top: 768 });
    const r3 = await renameRegion("Smoke Arch", "Smoke Bow", false);
    if (r3) fail(r3);
    if (!(await soon(async () => (await held()).includes("gg_rct_Smoke_Bow"), 5000))) fail("the open Trigger Editor didn't follow the region's rename to Smoke Bow");
    await settled(page);
    await warned();
    const r4 = await renameRegion("Smoke Extra", "Smoke Arch", false);
    if (r4) fail(r4);
    await page.evaluate(`w3.editors.save("map/triggers")`);
    await settled(page);
    await editTriggerTree(page, `file.items.find((i) => i.name === "Gate Watch").ecas.push(${lit(line(2, "RemoveRect", [p1("gg_rct_Smoke_Arch")]))})`);
    await settled(page);
    await page.evaluate(`(async () => { await w3.editors.open("map/war3map.w3e.txt"); await w3.commands.execute("workbench.save"); })()`);
    await settled(page);
    await warned();
    const bowWtg = JSON.stringify(wtgFile());
    if ((bowWtg.match(/gg_rct_Smoke_Bow/g) ?? []).length !== 2 || (bowWtg.match(/gg_rct_Smoke_Arch/g) ?? []).length !== 1) fail(`with another region now named Smoke Arch the references are ${(bowWtg.match(/gg_rct_Smoke_\w+/g) ?? []).join(" ")}, not 2 Bow and the new region's one Arch`);
    if (/gg_rct_Smoke_Arch/.test(wct()) || !/RemoveRect\(gg_rct_Smoke_Bow\)/.test(wct())) fail("the script text didn't follow the renamed region to Smoke Bow");
    await page.evaluate(`w3.editors.closeAll()`);

    // ---- A sound renamed in the Sound Editor: saved, its gg_snd_ parameter and script uses follow (w3.triggers.renameGlobals)
    const bell = {
      name: "gg_snd_Smoke_Bell", file: "war3mapImported\\smokebell.wav", eaxEffect: "DefaultEAXON", flags: 16, fadeInRate: 10, fadeOutRate: 10, volume: 127, pitch: 1, pitchVariance: 0, priority: 8,
      channel: 0, minDistance: 0, maxDistance: 10000, distanceCutoff: 3000, coneInside: 0, coneOutside: 0, coneOutsideVolume: 0, coneOrientation: [0, 0, 0],
      variableName: "gg_snd_Smoke_Bell", assetLabel: "", assetFile: "", dialogueTextKey: -1, dialogueText: "", speakerNameKey: -1, speakerName: "", unknown1: 0,
      speakerUnitType: "", facialAnimationLabel: "", facialAnimationGroupLabel: "", facialAnimationSetFile: "", unknown2: 1,
    };
    await page.evaluate(`(async () => { await w3.workspace.writeText("map/war3map.w3s.json", ${lit(JSON.stringify({ format: "w3proj.sounds/1", version: 3, sounds: [bell] }))}); await w3.workspace.refresh(); })()`);
    await k.tool("create_script_trigger", { name: "Bell Script", script: "function InitTrig_Bell_Script takes nothing returns nothing\n    call StartSound(gg_snd_Smoke_Bell)\nendfunction\n" });
    await editTriggerTree(page, `file.items.find((i) => i.name === "Gate Watch").ecas.push(${lit(line(2, "PlaySoundBJ", [p1("gg_snd_Smoke_Bell")]))})`);
    const soundRenamed = await page.evaluate(`(async () => {
      const done = await w3.commands.execute("w3.sounds.soundAction", "gg_snd_Smoke_Bell", "rename", "Smoke_Gong");
      if (done !== true) return "the Sound Editor didn't rename gg_snd_Smoke_Bell";
      if (w3.editors.activePath() !== "map/war3map.w3s.json") return "the Sound Editor isn't the active editor: " + w3.editors.activePath();
      await w3.commands.execute("workbench.save");
      return null;
    })()`);
    if (soundRenamed) fail(soundRenamed);
    // The save's question answered and the files it renames in written.
    await settled(page);
    const askedSound = await warned();
    if (askedSound.length !== 1 || !/gg_snd_Smoke_Bell appears 1 time in custom script/.test(askedSound[0] ?? "")) fail(`renaming the sound asked ${lit(askedSound)}`);
    const gongWtg = JSON.stringify(wtgFile());
    if (!gongWtg.includes("gg_snd_Smoke_Gong") || gongWtg.includes("gg_snd_Smoke_Bell")) fail("the sound's GUI parameter didn't follow its new name");
    if (!/StartSound\(gg_snd_Smoke_Gong\)/.test(wct()) || /gg_snd_Smoke_Bell/.test(wct())) fail("the sound's script use didn't follow its new name");
    list = await listProblems();
    if (refsProblems(list).length) fail(`after renaming the sound, References in triggers reports ${refsProblems(list).map((p) => p.message).join(" | ")}`);
    await page.evaluate(`w3.editors.closeAll()`);

    // ---- Problems' Map Properties link: the loading screen's section ---------------------------------------------------
    const infoText = readFileSync(join(k.root, "map", "war3map.w3i.json"), "utf8");
    const info = JSON.parse(infoText);
    info.loadingScreen = { ...(info.loadingScreen ?? {}), model: "UI\\Smoke\\Missing.mdx" };
    await page.evaluate(`w3.workspace.writeText("map/war3map.w3i.json", ${lit(JSON.stringify(info, null, 2))})`);
    list = await listProblems();
    if (!list.some((p) => p.location === "Map Properties › Loading screen")) fail("the missing loading screen model isn't reported");
    else if (!(await clickProblem("UI\\Smoke\\Missing.mdx", `document.querySelector(".form-nav-item.active")?.textContent === "Loading Screen"`))) fail("no row to click for the loading screen model");
    else {
      const section = await page.evaluate(`document.querySelector(".form-nav-item.active")?.textContent ?? null`);
      if (section !== "Loading Screen") fail(`the loading screen's problem opens Map Properties at ${lit(section)}`);
    }
    await page.evaluate(`w3.editors.closeAll()`);
    // As it was, for packing below.
    await page.evaluate(`w3.workspace.writeText("map/war3map.w3i.json", ${lit(infoText)})`);

    // ---- AI Editor: Add To Map -------------------------------------------------------------------------------------------
    const wai = join(dir, "Smoke Raider.wai");
    rmSync(wai, { force: true });
    await page.evaluate(`(async () => { w3.window.pickSaveFile = async () => ${lit(wai)}; await w3.commands.execute("w3.ai.new"); })()`);
    await until("the AI Editor", () => page.evaluate(`!!document.querySelector(".ai-tabs")`), 20000).catch((e) => fail(e.message));
    await settled(page);
    // The World Editor's saved new AI is 1312 bytes, with two test players (verification round 3 package 6).
    const newBytes = existsSync(wai) ? readFileSync(wai) : Buffer.alloc(0);
    if (newBytes.length !== 1312) fail(`the new AI file is ${newBytes.length} bytes, the World Editor's new AI 1312`);
    const addErr = await k.run("w3.ai.addToMap");
    if (addErr) fail(`Add To Map: ${addErr}`);
    const script = join(k.root, "map", "Scripts", "Smoke Raider.ai");
    if (!existsSync(script) || !/function main takes nothing returns nothing/.test(readFileSync(script, "utf8"))) fail("Add To Map didn't write Scripts/Smoke Raider.ai with the AI script");
    await k.run("w3.ai.addToMap");
    const entries = k.read("war3map.imp.json").files.filter((f) => f.path === "Scripts\\Smoke Raider.ai");
    if (entries.length !== 1 || entries[0].flags !== 21) fail(`the import list has ${lit(entries)} for the AI script after two Add To Map`);
    await k.verify(fail);

    // ---- AI Editor: custom data in from a unit file, out as a .w3o, undo -------------------------------------------------
    const w3u = join(dir, "units.w3u");
    const unitFile = Buffer.alloc(24);
    unitFile.writeUInt32LE(2, 0); unitFile.writeUInt32LE(0, 4); unitFile.writeUInt32LE(1, 8); unitFile.write("hfooh000", 12, "latin1"); unitFile.writeUInt32LE(0, 20);
    writeFileSync(w3u, unitFile);
    await page.evaluate(`w3.window.pickFile = async () => ${lit(w3u)}`);
    const inErr = await k.run("w3.ai.importCustomData");
    if (inErr) fail(`Import Custom Data: ${inErr}`);
    const shows = () => page.evaluate(`document.querySelector(".ai-custom-data")?.textContent ?? null`);
    if (!/Object data from .*units\.w3u/.test((await shows()) ?? "")) fail(`after Import Custom Data the General tab shows ${lit(await shows())}`);
    const out = join(dir, "out.w3o");
    rmSync(out, { force: true });
    await page.evaluate(`w3.window.pickSaveFile = async () => ${lit(out)}`);
    const outErr = await k.run("w3.ai.exportCustomData");
    if (outErr) fail(`Export Custom Data: ${outErr}`);
    const w3o = existsSync(out) ? readFileSync(out) : Buffer.alloc(0);
    const want = Buffer.concat([Buffer.from([1, 0, 0, 0, 1, 0, 0, 0]), unitFile, Buffer.alloc(24)]);
    if (!w3o.equals(want)) fail(`the exported .w3o is ${w3o.length} bytes, not the unit file in a .w3o (${want.length})`);
    await page.evaluate(`w3.commands.execute("workbench.undo")`);
    await soon(async () => /^None/.test((await shows()) ?? ""), 5000);
    if (!/^None/.test((await shows()) ?? "")) fail(`one undo of Import Custom Data shows ${lit(await shows())}`);
    await page.evaluate(`w3.commands.execute("workbench.redo")`);
    await soon(async () => /units\.w3u/.test((await shows()) ?? ""), 5000);
    if (!/units\.w3u/.test((await shows()) ?? "")) fail(`redo of Import Custom Data shows ${lit(await shows())}`);
    await page.evaluate(`w3.editors.saveAll()`);
    await settled(page);
    if (!readFileSync(wai).includes(Buffer.from("units.w3u"))) fail("the saved AI doesn't carry the custom data");
    const aiUnsaved = await page.evaluate(`w3.editors.unsavedPaths().filter((p) => /\\.wai$/i.test(p))`);
    if (aiUnsaved.length) fail(`the AI Editor still has unsaved changes after the save: ${lit(aiUnsaved)}`);

    // ---- A Lua trigger file as text: Lua, its functions listed (it was always JASS) ------------------------------------
    // Its own file in the trigger folders (a Lua map's custom text), opened in the text editor; removed again after.
    await page.evaluate(`w3.editors.closeAll()`);
    const probe = "map/triggers/Lua_Probe.lua";
    try {
      await page.evaluate(`(async () => { await w3.workspace.writeText(${lit(probe)}, ${lit("function Lua_Probe_Actions()\n  print(\"probe\")\nend\n")}); await w3.workspace.refresh(); })()`);
      await page.evaluate(`w3.editors.open(${lit(probe)}, "w3.textEditor")`);
      const outline = () => page.evaluate(`(() => { const s = document.querySelector("select.cm-outline"); return s ? [...s.options].map((o) => o.textContent.trim()) : null; })()`);
      await until("the text's functions", async () => (await outline())?.includes("Lua_Probe_Actions"), 10000)
        .catch(async () => fail(`a Lua trigger file lists ${lit(await outline())}, not its Lua function`));
    } finally {
      await page.evaluate(`w3.editors.closeAll()`);
      await page.evaluate(`w3.workspace.delete(${lit(probe)})`).catch(() => {});
    }
  } finally {
    await page.evaluate(`(() => { const k = window.__kept; if (k) { w3.window.showWarning = k.warn; w3.window.pickFile = k.pick; w3.window.pickSaveFile = k.save; } })()`);
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } finally {
    await restoreWindow(page);
  }
}

/** "Check with JassHelper" on a vJASS text (Trigger Editor), with the game's jasshelper.exe (through Proton on Linux):
 *  the text is compiled inside the map's script, so a library that requires another text's library and names a placed
 *  unit's global has no errors, where the same text alone has two (the control: what the check did before). An error
 *  in another text is told with that text's name and line; a line typed and not saved is checked too, and its error
 *  told by the text's own line. A chapter map's compile takes its campaign's Scripts\common.j. Needs the game
 *  (W3PROJ_GAME). */
async function vjassCheck(page, found) {
  const fail = (what) => found.push(`vJASS check: ${what}`);
  if (!game) { fail("needs W3PROJ_GAME"); return; }
  try {
    // The steps up to the live check's test the button: no idle run in between (the live steps turn it on).
    await page.evaluate(`w3.settings.set("vjass.liveCheck", false)`);
    await vjassChapterCommon(page, fail);
    const k = await heightKit(page, "VjassCheck");
    // A tracked script: a save doesn't compile it either (pack, Regenerate Map Script… and build_script do; scriptGenerated
    // covers the generated one).
    await setScriptMode(page, k.root, "kept");
    // A save whose script JassHelper refuses says so once (Map Script): expected here while Lib A is broken.
    await page.evaluate(`(() => { window.__vjWarns = []; w3.window.showWarning = (m) => { window.__vjWarns.push(String(m)); }; })()`);
    await k.tool("place_objects", { objects: [{ id: "hfoo", x: 256, y: 0, player: 1 }], ignoreRoom: true });
    await k.save();
    const footman = k.units().find((u) => u.id === "hfoo");
    if (!footman) return fail("the placed footman isn't in the units file (control)");
    const global = `gg_unit_hfoo_${String(footman.editorId).padStart(4, "0")}`;
    const libA = (call) => `library A\r\n    function AF takes nothing returns nothing\r\n        call ${call}\r\n    endfunction\r\nendlibrary\r\n`;
    const usesA = (requires) => `library B initializer Init${requires}\r\n    private function Init takes nothing returns nothing\r\n        call KillUnit(${global})\r\n    endfunction\r\nendlibrary\r\n`;
    await k.tool("create_script_trigger", { name: "Lib A", script: libA("DoNothing()") });
    await k.tool("create_script_trigger", { name: "Uses A", script: usesA(" requires A") });
    await settled(page);
    // A save never runs JassHelper for a kept script: the explicit request does (build_script).
    await k.tool("build_script", {});
    // The map's own compile takes it: this is right code for this map.
    const made = readFileSync(scriptOnDisk(k.root), "latin1");
    if (!/LIBRARY_B\s*=\s*true/.test(made) || !made.includes(global)) return fail(`the map's script wasn't compiled with the two libraries (control): ${lit(await page.evaluate(`window.__vjWarns`))}`);

    /** Shows a trigger in the Trigger Editor, presses Check with JassHelper and gives what it says. */
    const check = async (name) => {
      await page.evaluate(`w3.commands.execute("w3.triggers.reveal", ${lit(name)})`);
      await until(`the vJASS text ${name}`, () => page.evaluate(`document.querySelector("input.trig-name")?.value === ${lit(name)} && !!document.querySelector("button.vjass-check")`), 20000)
        .catch(async (e) => { throw new Error(`${e.message}: ${await page.evaluate(`JSON.stringify({ name: document.querySelector("input.trig-name")?.value, btn: !!document.querySelector("button.vjass-check"), toasts: [...document.querySelectorAll(".toast, .notification, .notifications-toast")].map((x) => x.textContent), body: document.querySelector(".trig-code")?.textContent?.slice(0, 200) })`)}`); });
      return pressCheck();
    };
    /** `typing`: the last keystroke is typed and the button clicked in one go, the editor keeping its focus — the typed
     *  text not committed yet when the button's run starts (it commits it). */
    const pressCheck = async (typing) => {
      if (typing) await page.evaluate(`(() => { const v = document.querySelector(".trig-code .cm-content").cmTile.root.view; v.dispatch(v.state.replaceSelection(${lit(typing)})); document.querySelector("button.vjass-check").click(); })()`);
      else await k.hands.click("button.vjass-check");
      const said = () => page.evaluate(`document.querySelector(".vjass-check-status")?.textContent ?? ""`);
      await until("JassHelper's answer", async () => { const s = await said(); return s !== "" && !/^Compiling/.test(s); }, 120000);
      return said();
    };
    const clean = await check("Uses A");
    if (!/^JassHelper: no errors/.test(clean)) fail(`a library that requires another text's library and names a placed unit's global: ${clean}`);
    const tip = await page.evaluate(`document.querySelector("button.vjass-check").title`);
    if (/text alone/.test(tip) || !/map's script/.test(tip)) fail(`the check's tooltip says: ${tip}`);

    // A unit placed in the terrain editor and not saved yet: its gg_ global is in the checked script too (the check
    // compiles what the open editors hold). Control: the text names a unit nobody placed first, and is Undeclared.
    const usesGlobal = (g) => `library C initializer Init\r\n    private function Init takes nothing returns nothing\r\n        call KillUnit(${g})\r\n    endfunction\r\nendlibrary\r\n`;
    await k.tool("create_script_trigger", { name: "Uses Live", script: usesGlobal("gg_unit_hfoo_9999") });
    await settled(page);
    const none = await check("Uses Live");
    if (!/gg_unit_hfoo_9999/.test(none)) fail(`a text naming a unit nobody placed (control): ${none}`);
    await page.evaluate(`(async () => { const s = await w3.services.get("w3.terrain"); window.__vjLiveGroup = s.registerToolGroup({ id: "smoke-vj-live", title: "smoke-vj-live", order: 999, create: (ed) => { window.__vjLiveEd = ed; return { toolbar: document.createElement("div") }; } }); })()`);
    await until("the terrain editor handle", () => page.evaluate(`!!window.__vjLiveEd`), 20000);
    const unsavedUnit = await page.evaluate(`(() => {
      const ed = window.__vjLiveEd;
      const e = ed.objects.create("w3u", "hfoo", { x: 512, y: 0, player: 0, angle: 0 });
      if (typeof e === "string") return { error: e };
      ed.objects.insert([e]);
      ed.pushEdit({ undo: () => ed.objects.remove([e]), redo: () => ed.objects.insert([e]), terrain: false, objects: true });
      return { editorId: e.editorId };
    })()`);
    await page.evaluate(`window.__vjLiveGroup?.dispose?.()`).catch(() => {});
    if (unsavedUnit.error) return fail(`placing the unsaved footman: ${unsavedUnit.error}`);
    const liveGlobal = `gg_unit_hfoo_${String(unsavedUnit.editorId).padStart(4, "0")}`;
    if (readFileSync(scriptOnDisk(k.root), "latin1").includes(liveGlobal) || !(await page.evaluate(`w3.editors.isDirty("map/war3map.w3e.txt")`))) return fail(`${liveGlobal} is in the saved script or the terrain editor is saved (control)`);
    // The text typed to name the new unit (unsaved too); then the check.
    await page.evaluate(`w3.commands.execute("w3.triggers.reveal", "Uses Live")`);
    await until("the Uses Live text", () => page.evaluate(`document.querySelector("input.trig-name")?.value === "Uses Live" && !!document.querySelector(".trig-code .cm-content")`), 20000);
    await page.evaluate(`(() => { const v = document.querySelector(".trig-code .cm-content").cmTile.root.view; v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: ${lit(usesGlobal(liveGlobal))} } }); })()`);
    const live = await pressCheck();
    if (!/^JassHelper: no errors/.test(live)) fail(`a text naming the unsaved unit's ${liveGlobal}: ${live}`);
    // Saved, so the MCP tools below can edit again; the unit stays on the map.
    await k.save();

    // Control: the same text alone, as the check compiled it before, has both errors (one per run: JassHelper stops
    // at the first step that fails). Each run in a new folder; a run that wrote neither its output nor its errors did no
    // work (seen through Proton with another JassHelper in the prefix, 2026-11-14) and is made again, as the app does
    // (vjass/run.ts).
    const alone = (text) => page.evaluate(`(async () => {
      const stub = "function main takes nothing returns nothing\\r\\nendfunction\\r\\nfunction config takes nothing returns nothing\\r\\nendfunction\\r\\n";
      const said = [];
      for (let attempt = 1; attempt <= 3; attempt++) {
        const dir = await w3.backend.invoke("tool_temp_dir");
        const put = (name, content) => w3.workspace.writeText(dir + "/" + name, content);
        await put("common.j", await w3.game.readText("Scripts\\\\common.j"));
        await put("Blizzard.j", await w3.game.readText("Scripts\\\\Blizzard.j"));
        await put("input.j", ${lit(text)} + stub);
        const exe = w3.settings.get("game.installDir") + "/_retail_/x86_64/JassHelper/jasshelper.exe";
        const r = await w3.backend.invoke("tool_run", { exe, args: ["--scriptonly", "common.j", "Blizzard.j", "input.j", "output.j"], cwd: dir, guard: { idleMs: 60000, resultFiles: ["output.j", "logs/compileerrors.txt"] } });
        const log = await w3.workspace.readText(dir + "/logs/compileerrors.txt").catch(() => null);
        if (log !== null) return log;
        const compiled = await w3.backend.invoke("fs_exists", { path: dir + "/output.j" });
        said.push("run " + attempt + ": no errors written, exit code " + r.code + (r.killed ? ", " + r.killed : "") + (compiled ? ", output.j written" : "") + " (" + dir + ")" + (r.stderr || r.stdout ? ": " + (r.stderr || r.stdout).trim().slice(-300) : ""));
        if (compiled) break;
        await new Promise((done) => setTimeout(done, 500 + Math.random() * 1500));
      }
      return said.join(" · ");
    })()`, { timeout: 400000 });
    const noLibrary = await alone(usesA(" requires A")), noGlobal = await alone(usesA(""));
    if (!/Missing requirement: A/.test(noLibrary)) fail(`the text alone compiled without the library it requires (control): ${noLibrary}`);
    if (!noGlobal.includes(`Undeclared variable ${global}`)) fail(`the text alone compiled without the unit's global (control): ${noGlobal}`);

    // An error in the other text: told with that text's name and line, not as this text's.
    await k.tool("set_trigger_script", { name: "Lib A", script: libA("NoSuchFunction()") });
    await settled(page);
    const elsewhere = await check("Uses A");
    if (!/outside this text/.test(elsewhere) || !/in "Lib A", line 3: Undeclared function NoSuchFunction/.test(elsewhere) || /^JassHelper: Line/.test(elsewhere)) fail(`with an error in the other library, the check says: ${elsewhere}`);

    // The same error is a row under the status naming its file and line (the file's frontmatter line counted), and an
    // entry of the Problems view; a click on the row opens the file at that line.
    const rows = await page.evaluate(`[...document.querySelectorAll(".vjass-check-row")].map((e) => e.textContent)`);
    if (!rows.some((r) => /^map\/triggers\/.+:4: Undeclared function NoSuchFunction/.test(r))) fail(`the error in the other library isn't listed with its file and line: ${lit(rows)}`);
    const listedProblem = () => page.evaluate(`w3.services.get("w3.problems").then((p) => p.problems().filter((x) => /NoSuchFunction/.test(x.message)).map((x) => x.location))`);
    await until("the error in the Problems view", async () => (await listedProblem()).some((l) => /^map\/triggers\/.+:4$/.test(l)), 60000)
      .catch(async () => fail(`the error in the other library isn't a Problems entry: ${lit(await listedProblem())}`));
    await k.hands.click(".vjass-check-row");
    // The trigger editor's own code editor stays in the page, hidden: only a shown line counts.
    const shownActive = () => page.evaluate(`[...document.querySelectorAll(".cm-activeLine")].filter((e) => e.offsetParent !== null).map((e) => e.textContent)`);
    await until("the file of the other library", async () => (await shownActive()).some((l) => l.includes("NoSuchFunction")), 20000)
      .catch(async () => fail(`clicking the listed error didn't open its file at its line: ${lit(await shownActive())}`));
    await page.evaluate(`w3.commands.execute("w3.triggers.reveal", "Uses A")`);

    // A line typed and not saved: checked as typed, its error by the text's own line (its sixth; step 1
    // fails before Lib A's error is reached). Left unsaved: closing drops it.
    await page.evaluate(`w3.commands.execute("w3.triggers.reveal", "Uses A")`);
    await until("the vJASS text's code editor", () => page.evaluate(`document.querySelector("input.trig-name")?.value === "Uses A" && !!document.querySelector(".trig-code .cm-content")`), 20000);
    await k.hands.click(".trig-code .cm-content");
    await k.hands.chord("Ctrl+End");
    await k.hands.type("//! runtextmacro SmokeNoSuchMacro(");
    const typed = await pressCheck(")");
    if (!/^JassHelper: Line 6: Unable to find textmacro/.test(typed) || /changed since/.test(typed)) fail(`with a line typed and not saved, the check says: ${typed}`);
    // The error is also marked on that line in the editor and listed under it, a click on the row going to the line.
    const marked = await page.evaluate(`({ marks: [...document.querySelectorAll(".trig-code .cm-diag-error")].map((e) => e.closest(".cm-line")?.textContent ?? ""),
      rows: [...document.querySelectorAll(".trig-code ~ .cm-diag-list .cm-diag-row, .cm-diag-list .cm-diag-row")].map((e) => e.textContent) })`);
    if (!marked.marks.some((m) => m.includes("SmokeNoSuchMacro"))) fail(`the error line isn't underlined in the editor: ${lit(marked)}`);
    if (!marked.rows.some((r) => /Ln 6.*Unable to find textmacro/.test(r))) fail(`the error isn't listed under the editor: ${lit(marked)}`);
    await k.hands.click(".trig-code .cm-line");
    if ((await page.evaluate(`document.querySelector(".trig-code .cm-activeLine")?.textContent ?? ""`)).includes("SmokeNoSuchMacro")) fail("the cursor didn't leave the error line (control)");
    await k.hands.click(".cm-diag-list .cm-diag-row");
    const onLine = await page.evaluate(`document.querySelector(".trig-code .cm-activeLine")?.textContent ?? ""`);
    if (!onLine.includes("SmokeNoSuchMacro")) fail(`clicking the listed error didn't go to its line: ${lit(onLine)}`);
    if (triggersOnDisk(k.root)?.text.includes("SmokeNoSuchMacro")) fail("the check saved the typed line");
    if (!(await page.evaluate(`w3.editors.isDirty("map/triggers")`))) fail("the typed line isn't an unsaved change (control)");

    // Live check, fast layer: a structure error typed (a second endlibrary) is marked at the pause in typing, without
    // pressing Check (the status line stays as the last check left it).
    const statusBefore = await page.evaluate(`document.querySelector(".vjass-check-status")?.textContent ?? ""`);
    await page.evaluate(`w3.settings.set("vjass.liveCheck", false)`);
    await k.hands.click(".trig-code .cm-content");
    await k.hands.chord("Ctrl+End");
    await k.hands.type("\nendlibrary");
    const marks = () => page.evaluate(`[...document.querySelectorAll(".trig-code .cm-diag-error")].map((e) => e.closest(".cm-line")?.textContent ?? "")`);
    await until("the structure error marked while typing", async () => (await marks()).some((m) => m.includes("endlibrary")), 15000)
      .catch(async () => fail(`a typed second endlibrary wasn't marked without pressing Check: ${lit(await marks())}`));
    const rowsLive = await page.evaluate(`[...document.querySelectorAll(".cm-diag-list .cm-diag-row")].map((e) => e.textContent)`);
    if (!rowsLive.some((r) => /endlibrary without a library/.test(r))) fail(`the typed structure error isn't listed under the editor: ${lit(rowsLive)}`);
    if (await page.evaluate(`document.querySelector(".vjass-check-status")?.textContent ?? ""`) !== statusBefore) fail("the fast check changed the status line (it runs no JassHelper)");

    // Slow layer: the setting off (control) runs nothing; on, a text with an error only JassHelper sees (an unknown
    // textmacro) is marked on its line a few seconds after typing stopped, without pressing Check.
    await page.evaluate(`w3.settings.set("vjass.liveCheckDelay", 1)`);
    const liveText = usesA(" requires A") + "//! runtextmacro SmokeLiveMacro()\r\n";
    const typeAll = (text) => page.evaluate(`(() => { const v = document.querySelector(".trig-code .cm-content").cmTile.root.view; v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: ${lit(text)} } }); })()`);
    await typeAll(liveText);
    await new Promise((done) => setTimeout(done, 4000));
    if (/Live check/.test(await page.evaluate(`document.querySelector(".vjass-check-status")?.textContent ?? ""`))) fail("the live JassHelper check ran with vjass.liveCheck off");
    await page.evaluate(`w3.settings.set("vjass.liveCheck", true)`);
    await typeAll(liveText + "\r\n");
    await until("the live JassHelper answer", async () => /^Live check: JassHelper: /.test(await page.evaluate(`document.querySelector(".vjass-check-status")?.textContent ?? ""`)), 150000)
      .catch(async () => fail(`no live JassHelper answer after typing stopped: ${lit(await page.evaluate(`document.querySelector(".vjass-check-status")?.textContent ?? ""`))}`));
    const liveSaid = await page.evaluate(`document.querySelector(".vjass-check-status")?.textContent ?? ""`);
    if (!/Line 6: Unable to find textmacro/.test(liveSaid)) fail(`the live check says: ${liveSaid}`);
    if (!(await marks()).some((m) => m.includes("SmokeLiveMacro"))) fail(`the live check's error line isn't marked: ${lit(await marks())}`);
    // Check pressed while an idle run is going: the button's own run follows it (the idle answer dropped), not lost.
    const statusNow = () => page.evaluate(`document.querySelector(".vjass-check-status")?.textContent ?? ""`);
    await typeAll(liveText + "\r\n\r\n");
    await until("an idle run going", async () => /^Live check: compiling/.test(await statusNow()), 60000)
      .catch(async () => fail(`no idle run started after typing stopped (control): ${lit(await statusNow())}`));
    const pressedDuring = await pressCheck();
    if (!/^JassHelper: Line 6: Unable to find textmacro/.test(pressedDuring)) fail(`Check pressed while the live check ran says: ${pressedDuring}`);
    await page.evaluate(`(w3.settings.set("vjass.liveCheck", undefined), w3.settings.set("vjass.liveCheckDelay", undefined))`);
  } finally {
    await page.evaluate(`(w3.settings.set("vjass.liveCheck", undefined), w3.settings.set("vjass.liveCheckDelay", undefined))`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

/** vjassCheck's first step: a chapter map's compile takes its campaign's Scripts\common.j, as the editors' checks do
 *  (w3.jassEnv): a library calling a native only that file declares compiles. Control: without the campaign's file
 *  JassHelper refuses it. */
async function vjassChapterCommon(page, fail) {
    const c = await heightKit(page, "VjassChapter");
    await settled(page);
    const camp = join(work, "vjass-campaign"), chapter = join(camp, "maps", "Chapter.w3x");
    rmSync(camp, { recursive: true, force: true });
    cpSync(c.root, chapter, { recursive: true });
    mkdirSync(join(camp, "map", "Scripts"), { recursive: true });
    writeFileSync(join(camp, "map", "war3campaign.w3f.json"), "{}");
    try {
      await page.evaluate(`w3.commands.execute("w3.project.open", ${lit(chapter)})`);
      await until("the chapter map open", () => page.evaluate(`w3.workspace.project()?.root === ${lit(chapter)}`), 30000);
      await settled(page);
      await c.tool("create_script_trigger", { name: "Camp Lib", script: "library CampLib initializer Init\r\n    private function Init takes nothing returns nothing\r\n        call SmokeCampNative()\r\n    endfunction\r\nendlibrary\r\n" });
      await settled(page);
      const build = () => c.tool("build_script", {}, { timeout: 300000 }).then(() => null, (e) => String(e?.message ?? e));
      const refused = await build();
      if (!refused || !/SmokeCampNative/.test(refused)) fail(`a chapter whose campaign has no common.j compiled a call of a native only a common.j of its own declares (control): ${lit(refused)}`);
      writeFileSync(join(camp, "map", "Scripts", "common.j"), `${await page.evaluate(`w3.game.readText("Scripts\\\\common.j")`)}\r\nnative SmokeCampNative takes nothing returns nothing\r\n`);
      const built = await build();
      const chapterScript = existsSync(scriptOnDisk(chapter)) ? readFileSync(scriptOnDisk(chapter), "latin1") : "";
      if (built || !/LIBRARY_CampLib\s*=\s*true/.test(chapterScript) || !chapterScript.includes("SmokeCampNative()")) {
        fail(`with its campaign's common.j declaring the native, the chapter's script wasn't compiled: ${lit(built)}`);
      }
    } finally {
      rmSync(camp, { recursive: true, force: true });
    }
}

/** A map script changed by hand inside the functions the generator writes (main) isn't overwritten by the next save: it
 *  stays, a warning says so once per project, Show Difference shows it against what the map's data makes, and Replace
 *  makes a checkpoint first and then regenerates it. A project without the stamp (a fresh import) whose script is what
 *  the data makes gets the stamp when it opens, so its saves regenerate the script without a question; also one that
 *  differs only in the order of its placed units (the World Editor's order), when that first save changes the data. */
async function scriptGuard(page, found) {
  try {
  const fail = (what) => found.push(`script guard: ${what}`);
  const k = await heightKit(page, "ScriptGuard");
  const script = () => readFileSync(scriptOnDisk(k.root), "utf8");
  const stampFile = join(k.root, "build", "generated-script");
  const settle = () => page.evaluate(`w3.commands.execute("w3.script.settle")`);
  /** Saves the regions file with one region of this name (as an editor's save does: through the workspace). */
  const saveRegion = async (name) => {
    const regions = k.read("war3map.w3r.json");
    regions.regions = [{ left: -256, bottom: 256, right: 256, top: 640, name, index: 0, weather: "0x00000000", sound: "", color: { red: 255, green: 60, blue: 60, alpha: 255 }, ...(regions.version >= 7 ? { trailer: [0, 0] } : {}) }];
    await page.evaluate(`w3.workspace.writeText("map/war3map.w3r.json", ${lit(JSON.stringify(regions))})`);
    await settle();
  };
  await settle();
  // The guard is a tracked script's (a new map's is generated, in build/derived/, which nobody edits by hand).
  await setScriptMode(page, k.root, "kept");
  if (!existsSync(join(k.root, "map", "war3map.j"))) return fail("switched to a tracked script, map/war3map.j isn't there (control)");
  // The questions about a kept script come through notify (closed when another project opens).
  await page.evaluate(`(() => {
    window.__sg = { notify: w3.window.notify };
    window.__warns = [];
    w3.window.notify = (s, m, a, o) => (s === "warning" ? new Promise((r) => window.__warns.push({ m, a, r })) : window.__sg.notify(s, m, a, o));
  })()`);
  const warnings = () => page.evaluate(`window.__warns.map((w) => ({ m: w.m, a: w.a }))`);
  const answer = (i, choice) => page.evaluate(`window.__warns[${i}].r(${lit(choice)})`);
  try {
    // ---- A project without the stamp (as a fresh import) whose script is what the data makes: stamped on opening ------
    if (!existsSync(stampFile)) return fail("the new map has no stamp (control)");
    rmSync(stampFile);
    await page.evaluate(`w3.commands.execute("w3.project.open", ${lit(k.root)})`);
    await until("the stamp of the opened project", () => existsSync(stampFile), 60000).catch(() => fail("a project whose script is what its data makes got no stamp on opening"));
    await settle();
    await saveRegion("Guard Region");
    if (!/gg_rct_Guard_Region/.test(script())) fail("saving a region in the freshly stamped project didn't regenerate the script");
    if ((await warnings()).length) fail(`saving a region in the freshly stamped project asked: ${lit(await warnings())}`);

    // ---- A line changed by hand inside main: the next save keeps the script and says so, once ---------------------------
    const made = script();
    const at = made.indexOf("function main takes nothing returns nothing");
    const end = at < 0 ? -1 : made.indexOf("\nendfunction", at);
    if (end < 0) return fail("no main in the generated script (control)");
    // Long, so the difference view has to wrap it to show it whole.
    // Then a long tail of lines of its own: a big script must still show its changes apart, not as one.
    const filler = Array.from({ length: 6000 }, (_, i) => `// filler ${i}`).join("\n");
    const hand = `${made.slice(0, end)}\n    call BJDebugMsg("written by hand ${"and long ".repeat(40)}end")${made.slice(end)}\n${filler}\n`;
    writeFileSync(join(k.root, "map", "war3map.j"), hand);
    await settled(page);
    await saveRegion("Second Region");
    if (script() !== hand) fail(`saving a region overwrote the script changed by hand inside main${/gg_rct_Second_Region/.test(script()) ? " (it has the new region)" : ""}`);
    let w = await warnings();
    if (w.length !== 1 || !/war3map\.j isn't the script Studio wrote last/.test(w[0]?.m ?? "") || !w[0].a.includes("Replace the script") || !w[0].a.includes("Show Difference")) {
      fail(`the kept script's warning: ${lit(w)}`);
    }
    await saveRegion("Third Region");
    if (script() !== hand) fail("a second save overwrote the script changed by hand");
    if ((await warnings()).length !== 1) fail(`a second save warned again: ${(await warnings()).length} warnings`);

    // ---- Show Difference: the script against what the data makes, with Replace in it -------------------------------------
    if ((await warnings()).length) await answer(0, "Show Difference");
    await until("the difference", () => page.evaluate(`(w3.editors.activePath() ?? "").startsWith("w3:script-diff:") && !!document.querySelector(".script-diff-replace")`), 30000)
      .catch(async () => fail(`Show Difference opened no difference with Replace in it (active: ${await page.evaluate(`w3.editors.activePath()`)})`));
    // The hand-written line and the regions are the changes (the view draws only what's in sight, so it's counted).
    const head = await page.evaluate(`document.querySelector(".editor-pane:not([hidden]) .diff-head")?.innerText ?? ""`);
    if (!/war3map\.j/.test(head) || !/[1-9]\d* changes?/.test(head)) fail(`the difference's head: ${lit(head)}`);
    else if (!/\b([2-9]|\d\d+) changes/.test(head)) fail(`the difference of a script with a hand-written line and a long tail was one change: ${lit(head)}`);
    // Long lines wrap in both sides: nothing is cut at the right edge.
    const cut = await page.evaluate(`(() => { const s = [...document.querySelectorAll(".editor-pane:not([hidden]) .diff-view .cm-scroller")];
      return { sides: s.length, wrapped: s.filter((x) => x.querySelector(".cm-content.cm-lineWrapping")).length, wider: s.filter((x) => x.scrollWidth > x.clientWidth + 1).length,
        long: [...document.querySelectorAll(".editor-pane:not([hidden]) .diff-view .cm-line")].some((l) => l.textContent.includes("and long and long")) }; })()`);
    if (cut.sides !== 2 || cut.wrapped !== 2 || cut.wider || !cut.long) fail(`the difference's long lines: ${lit(cut)}`);

    // ---- Replace (asked for by name: Generate Map Script asks again): a checkpoint, then the script as the data makes it ---
    const checkpoints = () => (existsSync(join(k.root, "build", "checkpoints")) ? readdirSync(join(k.root, "build", "checkpoints")) : []);
    const before = checkpoints().length;
    await page.evaluate(`window.__warns.length = 0`);
    await k.run("w3.script.generate", { quiet: true });
    w = await warnings();
    if (w.length !== 1 || !w[0].a.includes("Replace the script")) fail(`Generate Map Script on the kept script asked: ${lit(w)}`);
    else {
      await answer(0, "Replace the script");
      await until("the replaced script", () => /gg_rct_Third_Region/.test(script()), 60000).catch(() => fail("Replace didn't regenerate the script"));
      await settle();
      if (/written by hand/.test(script())) fail("the replaced script still has the line written by hand");
      if (checkpoints().length <= before) fail("Replace made no checkpoint first");
      // The replaced script is this app's again: the next save regenerates it without a question.
      await page.evaluate(`window.__warns.length = 0`);
      await saveRegion("Fourth Region");
      if (!/gg_rct_Fourth_Region/.test(script()) || (await warnings()).length) fail(`after Replace a save didn't regenerate quietly: ${lit(await warnings())}`);
    }

    // ---- An unstamped script that differs only in the order of its placed objects (the World Editor's order) is stamped
    //      on opening too: the first save that also changes the data (a region) regenerates it without a question --------
    await k.tool("place_objects", { objects: [{ id: "hfoo", x: -512, y: -512, player: 1 }, { id: "hpea", x: 512, y: 512, player: 1 }], ignoreRoom: true });
    await k.save();
    await settle();
    const placed = script();
    const fn = placed.indexOf("function CreateUnitsForPlayer0 takes");
    const fnEnd = fn < 0 ? -1 : placed.indexOf("\nendfunction", fn);
    const body = fnEnd < 0 ? [] : placed.slice(fn, fnEnd).split("\n");
    const creates = body.map((l, i) => (/^\s*set u = (?:Blz)?CreateUnit/.test(l) ? i : -1)).filter((i) => i >= 0);
    if (creates.length !== 2) return fail(`the script places ${creates.length} units for player 1, not the 2 placed (control)`);
    // The two blocks swapped: each runs from its CreateUnit line to the next one (or the function's end).
    const first = body.slice(creates[0], creates[1]), second = body.slice(creates[1]);
    const swapped = `${placed.slice(0, fn)}${[...body.slice(0, creates[0]), ...second, ...first].join("\n")}${placed.slice(fnEnd)}`;
    if (swapped === placed || swapped.length !== placed.length) return fail("swapping the placed units changed nothing or the length (control)");
    writeFileSync(join(k.root, "map", "war3map.j"), swapped);
    rmSync(stampFile);
    await page.evaluate(`window.__warns.length = 0`);
    await page.evaluate(`w3.commands.execute("w3.project.open", ${lit(k.root)})`);
    await until("the stamp of the reopened project", () => existsSync(stampFile), 60000).catch(() => fail("a project whose script differs only in the order of its placed units got no stamp on opening"));
    await settle();
    await saveRegion("Fifth Region");
    if (!/gg_rct_Fifth_Region/.test(script()) || (await warnings()).length) fail(`the first save of a script in another placing order didn't regenerate quietly: ${lit(await warnings())}`);

    // ---- Only the line endings differ: the difference says so (not "0 changes") and still offers Replace, labelled for it ----
    const now = script();
    const flipped = now.includes("\r\n") ? now.replace(/\r\n/g, "\n") : now.replace(/\n/g, "\r\n");
    writeFileSync(join(k.root, "map", "war3map.j"), flipped);
    await settled(page);
    await page.evaluate(`w3.editors.open("w3:script-diff:map/war3map.j", "w3.scriptDiff")`);
    await until("the line-ending difference", () => page.evaluate(`!!document.querySelector(".editor-pane:not([hidden]) .script-diff-replace")`), 30000)
      .catch(() => fail("the difference of a script that differs only in line endings offers no Replace"));
    const endings = await page.evaluate(`({ head: document.querySelector(".editor-pane:not([hidden]) .diff-head")?.innerText ?? "", button: document.querySelector(".editor-pane:not([hidden]) .script-diff-replace")?.textContent ?? "" })`);
    if (!/only line endings differ/.test(endings.head) || /\b0 changes/.test(endings.head) || !/line endings/.test(endings.button)) fail(`the line-ending difference: ${lit(endings)}`);
  } finally {
    await page.evaluate(`(() => { for (const w of window.__warns ?? []) w.r(undefined); w3.window.notify = window.__sg.notify; })()`);
    await page.evaluate(`w3.editors.closeAll()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** A project's question about its kept script ("war3map.j has 1 function that the map's triggers don't make … Replace the
 *  script / Show Difference / Keep it") goes when another project opens: it stayed on screen, about a project no longer
 *  open (answering it was safe, but only said so). The real toast, not a stand-in: the question is there before the switch. */
async function scriptQuestionsOnSwitch(page, found) {
  try {
  const fail = (what) => found.push(`script questions on switch: ${what}`);
  const k = await heightKit(page, "ScriptQuestions");
  const asking = () => page.evaluate(`[...document.querySelectorAll(".toast[data-asks]")].filter((t) => /function that the map's triggers don't make/.test(t.textContent) && t.textContent.includes("Replace the script")).length`);
  try {
    await page.evaluate(`w3.commands.execute("w3.script.settle")`);
    // The question is a tracked script's (a new map's is generated: nobody's but the generator's).
    await setScriptMode(page, k.root, "kept");
    const file = join(k.root, "map", "war3map.j");
    const made = readFileSync(file, "utf8");
    const at = made.indexOf("function main takes nothing returns nothing");
    if (at < 0) return fail("no main in the generated script (control)");
    writeFileSync(file, `${made.slice(0, at)}function SmokeHandWritten takes nothing returns nothing\nendfunction\n\n${made.slice(at)}`);
    await settled(page);
    const err = await k.run("w3.script.generate", { quiet: true });
    if (err) return fail(`Generate Map Script: ${err}`);
    await until("the question about the kept script", async () => (await asking()) === 1, 30000)
      .catch(async () => fail(`Generate Map Script on a script with a hand-written function asked nothing (control); toasts: ${await k.toasts()}`));
    if ((await asking()) !== 1) return;
    // Another project opens (a new map, as heightKit makes one).
    const other = await heightKit(page, "ScriptQuestionsOther");
    if (other.root === k.root) return fail("the second project is the first (control)");
    await until("the question gone", async () => (await asking()) === 0, 10000)
      .catch(() => fail("the first project's question about its script stayed on screen after another project opened"));
    if (readFileSync(file, "utf8").includes("SmokeHandWritten") === false) fail("the first project's script was replaced");
  } finally {
    await page.evaluate(`w3.editors.closeAll()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The generated map script (trigger-folders spec, section 5; a new map has one): 1. it lives in build/derived/, never
 *  in map/, and a save makes it again and records its sources, which `w3proj pack` accepts (and refuses once a source
 *  changes outside the app). 2. Regenerate Map Script… on a tracked (kept) script names the function it would lose and
 *  changes nothing on Cancel; agreed, a checkpoint first, then the script moves out of map/ into the store and is made
 *  again. 3. A vJASS text: a save doesn't wait for JassHelper, which compiles the generated script in the background a few
 *  seconds later (a failed run is a Problems entry with file and line); Regenerate Map Script… compiles at once (with the game). 4. A plain JASS map with Enable JassHelper
 *  (war3mapExtra.txt): Regenerate Map Script… compiles it too, and its script is JassHelper's. */
async function scriptGenerated(page, found) {
  try {
  const fail = (what) => found.push(`script generated: ${what}`);
  const k = await heightKit(page, "ScriptGenerated");
  const store = join(k.root, "build", "derived", "war3map.j"), tracked = join(k.root, "map", "war3map.j");
  const settle = () => page.evaluate(`w3.commands.execute("w3.script.settle")`);
  const state = () => page.evaluate(`w3.backend.invoke("script_state", { root: ${lit(k.root)} })`);
  const log = () => page.evaluate(`(w3Workbench.output.channels.get("Map Script") ?? []).join("\\n")`);
  const saveRegion = async (name) => {
    const regions = k.read("war3map.w3r.json");
    regions.regions = [{ left: -256, bottom: 256, right: 256, top: 640, name, index: 0, weather: "0x00000000", sound: "", color: { red: 255, green: 60, blue: 60, alpha: 255 }, ...(regions.version >= 7 ? { trailer: [0, 0] } : {}) }];
    await page.evaluate(`w3.workspace.writeText("map/war3map.w3r.json", ${lit(JSON.stringify(regions))})`);
    await settle();
  };
  const pack = (label, extra = []) => spawnSync(cli, ["pack", k.root, "--game", "none", ...extra, "-o", join(k.root, "build", `${label}.w3x`)], { encoding: "utf8" });
  await page.evaluate(`(() => { window.__sgWarn = w3.window.showWarning; window.__sgAnswer = null; window.__sgAsked = [];
    w3.window.showWarning = (m, ...a) => { window.__sgAsked.push(String(m)); return Promise.resolve(window.__sgAnswer ?? undefined); }; })()`);
  try {
    await settle();
    // ---- 1. In the store, made again on a save, recorded; the CLI's pack takes it, and refuses it once stale ------------
    if (existsSync(tracked) || !existsSync(store)) return fail(`the new map's script: map/war3map.j ${existsSync(tracked) ? "is" : "isn't"} there, build/derived/war3map.j ${existsSync(store) ? "is" : "isn't"}`);
    await saveRegion("Generated Region");
    if (!/gg_rct_Generated_Region/.test(readFileSync(store, "utf8"))) fail("saving a region didn't make the generated script again");
    if (existsSync(tracked)) fail("saving wrote map/war3map.j");
    if ((await state())?.freshness !== "fresh") fail(`after the save the generated script doesn't follow its sources: ${lit(await state())}`);
    // Every file under map/terrain/ is a source of the derived files too: the region save leaves those to the next
    // terrain save, so only the script is held here (its own record).
    const ok = pack("fresh", ["--allow-terrain-only-derived"]);
    if (ok.status !== 0) fail(`w3proj pack refused the generated script the app recorded: ${(ok.stdout + ok.stderr).trim().slice(-300)}`);
    // A source changed outside the app: stale for the CLI until the app makes it again.
    const regionsFile = join(k.root, "map", "war3map.w3r.json");
    await writeMapFile(page, regionsFile, readFileSync(regionsFile, "utf8").replace("Generated Region", "Outside Region"));
    if (!readFileSync(regionsFile, "utf8").includes("Outside Region")) fail("writeMapFile did not write Outside Region (control)");
    const stale = pack("stale", ["--allow-terrain-only-derived"]);
    if (stale.status === 0 || !/(war3map\.w3r|regions)\.json changed/.test(stale.stderr)) fail(`w3proj pack took the script after its regions changed outside the app: ${(stale.stdout + stale.stderr).trim().slice(-300)}`);
    await page.evaluate(`w3.workspace.refresh()`);
    await saveRegion("Back Region");

    // ---- 2. Regenerate Map Script… on a tracked script: what would be lost, Cancel, then the switch ----------------------
    await setScriptMode(page, k.root, "kept");
    if (!existsSync(tracked) || existsSync(store)) return fail("switched to a tracked script, it isn't in map/ alone (control)");
    const made = readFileSync(tracked, "utf8");
    const at = made.indexOf("function main takes nothing returns nothing");
    if (at < 0) return fail("no main in the script (control)");
    writeFileSync(tracked, `${made.slice(0, at)}function SmokeOwnCode takes nothing returns nothing\nendfunction\n\n${made.slice(at)}`);
    await page.evaluate(`w3.workspace.refresh()`);
    const regenerate = () => page.evaluate(`w3.commands.execute("w3.script.regenerate").then((r) => r ?? null, (e) => ({ error: String(e) }))`);
    await page.evaluate(`window.__sgAnswer = "Cancel"`);
    const cancelled = await regenerate();
    const asked = await page.evaluate(`window.__sgAsked.slice(-1)[0] ?? ""`);
    if (cancelled !== null) fail(`Cancel: ${lit(cancelled)}`);
    if (!/SmokeOwnCode/.test(asked) || !/1 function/.test(asked)) fail(`Regenerate Map Script… didn't name the function it would lose: ${lit(asked)}`);
    if (!readFileSync(tracked, "utf8").includes("SmokeOwnCode") || existsSync(store) || (await state())?.mode !== "kept") fail("Cancel changed the project");
    const checkpoints = () => (existsSync(join(k.root, "build", "checkpoints")) ? readdirSync(join(k.root, "build", "checkpoints")).length : 0);
    const before = checkpoints();
    await page.evaluate(`window.__sgAnswer = "Switch to a Generated Script"`);
    const switched = await regenerate();
    if (switched?.mode !== "generated" || switched.written !== true || !switched.lost?.includes("SmokeOwnCode")) fail(`the switch: ${lit(switched)}`);
    if (existsSync(tracked) || !existsSync(store)) fail("after the switch the script isn't in build/derived/ alone");
    else if (/SmokeOwnCode/.test(readFileSync(store, "utf8")) || !/gg_rct_Back_Region/.test(readFileSync(store, "utf8"))) fail("the switched script wasn't made again from the map's data");
    if ((await state())?.freshness !== "fresh") fail(`after the switch the script doesn't follow its sources: ${lit(await state())}`);
    if (checkpoints() <= before) fail("the switch made no checkpoint first");

    // ---- 3. vJASS: a save compiles a generated script in the background, nothing pressed ------------------------------
    const lib = "library SmokeGen initializer Init\r\n    private function Init takes nothing returns nothing\r\n    endfunction\r\nendlibrary\r\n";
    const logged = (await log()).length;
    await k.tool("create_script_trigger", { name: "Smoke Gen", script: lib });
    await settled(page);
    await settle();
    const said = (await log()).slice(logged);
    if (!/not made now: its triggers are compiled with vJASS[^\n]*in the background/.test(said)) fail(`saving a vJASS text in a generated project: ${lit(said.slice(-400))}`);
    if (game) {
      // The save didn't wait for JassHelper (stale right after), the script follows by itself a few seconds later.
      if ((await state())?.freshness !== "stale") fail(`right after a vJASS save the generated script follows its sources: ${lit(await state())}`);
      await until("the background JassHelper run", async () => (await state())?.freshness === "fresh", 240000)
        .catch(async () => fail(`a vJASS save didn't regenerate the script by itself: ${lit(await state())} ${lit((await log()).slice(-400))}`));
      if (!/LIBRARY_SmokeGen\s*=\s*true/.test(readFileSync(store, "utf8"))) fail("the script regenerated in the background wasn't compiled with JassHelper");
      // A broken library: the next background run fails, its error is a Problems entry with file and line.
      await k.tool("set_trigger_script", { name: "Smoke Gen", script: lib.replace("endfunction", "call NoSuchSmokeFunction()\r\n    endfunction") });
      await settled(page);
      const listed = () => page.evaluate(`w3.services.get("w3.problems").then((p) => p.run().then(() => p.problems().filter((x) => /NoSuchSmokeFunction/.test(x.message)).map((x) => x.location)))`);
      await until("the background run's error in the Problems view", async () => (await listed()).some((l) => /^map\/triggers\/.+:\d+$/.test(l)), 240000)
        .catch(async () => fail(`a failed background compile isn't in the Problems view: ${lit(await listed())} ${lit((await log()).slice(-400))}`));
      // Regenerate Map Script… still compiles at once (it fails on the broken text, so mend it first).
      await k.tool("set_trigger_script", { name: "Smoke Gen", script: lib });
      await settled(page);
      await page.evaluate(`window.__sgAnswer = null`);
      const r = await page.evaluate(`w3.commands.execute("w3.script.regenerate").then((r) => r ?? null, (e) => ({ error: String(e) }))`, { timeout: 300000 });
      if (r?.written !== true) fail(`Regenerate Map Script… on the vJASS map: ${lit(r)} ${lit((await log()).slice(-300))}`);
      if ((await state())?.freshness !== "fresh") fail(`after Regenerate Map Script… the script doesn't follow its sources: ${lit(await state())}`);
    }

    // ---- 4. A plain JASS map whose preferences turn JassHelper on (war3mapExtra.txt): as the World Editor's save, its
    //      script goes through JassHelper too (inlined, `debug` lines dropped with the map's debug mode on, as the editor's
    //      do); a save of the preferences is a save of the script's sources, and doesn't run JassHelper ------------------
    const j = await heightKit(page, "ScriptGeneratedJassHelper");
    const jStore = join(j.root, "build", "derived", "war3map.j");
    const jState = () => page.evaluate(`w3.backend.invoke("script_state", { root: ${lit(j.root)} })`);
    const plain = "function SmokeTwice takes integer x returns integer\r\n    return x * 2\r\nendfunction\r\n\r\nfunction SmokePlain takes nothing returns nothing\r\n    debug call BJDebugMsg(\"smoke debug\")\r\n    call BJDebugMsg(I2S(SmokeTwice(3)))\r\nendfunction\r\n";
    await j.tool("create_script_trigger", { name: "Smoke Plain", script: plain });
    await settled(page);
    await settle();
    const jBefore = existsSync(jStore) ? readFileSync(jStore, "utf8") : "";
    if (!jBefore.includes("debug call BJDebugMsg(\"smoke debug\")") || /INLINED!!/.test(jBefore)) fail(`without Enable JassHelper the plain text isn't in the script as written (control): ${lit(jBefore.slice(-300))}`);
    const jLogged = (await log()).length;
    await page.evaluate(`w3.workspace.writeText("map/war3mapExtra.txt", "[MapExtraInfo]\\nEnableJassHelper=true\\nEnableJassHelperDebug=true\\n")`);
    await settle();
    const jSaid = (await log()).slice(jLogged);
    if (!/not made now: its triggers are compiled with vJASS \(JassHelper\)/.test(jSaid)) fail(`saving war3mapExtra.txt with Enable JassHelper on: ${lit(jSaid.slice(-400))}`);
    if ((await jState())?.freshness !== "stale") fail(`after Enable JassHelper was saved the script follows its sources: ${lit(await jState())}`);
    if (game) {
      const r = await page.evaluate(`w3.commands.execute("w3.script.regenerate").then((r) => r ?? null, (e) => ({ error: String(e) }))`, { timeout: 300000 });
      const jMade = existsSync(jStore) ? readFileSync(jStore, "utf8") : "";
      if (r?.written !== true) fail(`Regenerate Map Script… on the plain map with Enable JassHelper: ${lit(r)} ${lit((await log()).slice(-300))}`);
      else if (!/INLINED!!/.test(jMade) || jMade.includes("smoke debug") || !/function SmokePlain takes nothing returns nothing/.test(jMade)) fail(`the plain map's script wasn't JassHelper's (inlined, debug lines dropped): ${lit(jMade.slice(-600))}`);
      if ((await jState())?.freshness !== "fresh") fail(`after Regenerate Map Script… the plain map's script doesn't follow its sources: ${lit(await jState())}`);
    }
  } finally {
    await page.evaluate(`(() => { if (window.__sgWarn) w3.window.showWarning = window.__sgWarn; delete window.__sgWarn; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
  }
  } finally {
    await restoreWindow(page);
  }
}

/** The Trigger Editor's lines selected together: Shift/Ctrl-click, Select All and Clear (Ctrl+A, Escape), then Delete, Cut,
 *  Copy and Paste (Ctrl+X/C/V) and Toggle Function Enabled (Ctrl+E) acting on all of them as one undo step each; a paste
 *  into a map without the variables the lines use creates them (type, array, initial value) with the lines, in the same
 *  step, unless the setting triggers.autoCreateVariables is off; Toggle Trigger Enabled by its command. */
async function triggerMultiSelect(page, found) {
  try {
  const fail = (what) => found.push(`trigger multi-select: ${what}`);
  const k = await heightKit(page, "TrigMulti");
  const WTG = "map/triggers";
  await page.evaluate(`(() => { window.__mw = { warn: w3.window.showWarning, info: w3.window.showInfo, said: [] };
    w3.window.showWarning = async (m) => { window.__mw.said.push(String(m)); }; w3.window.showInfo = async (m) => { window.__mw.said.push(String(m)); }; })()`);
  try {
    await k.tool("add_trigger_variable", { name: "score", type: "integer", initialValue: "5" });
    await k.tool("add_trigger_variable", { name: "marks", type: "real", array: true, size: 4 });
    await k.tool("create_script_trigger", { name: "Multi", script: "" });
    const nothing = (n) => ({ kind: 2, name: "DoNothing", enabled: true, params: [], children: [] });
    const multiEcas = [{ kind: 2, name: "SetVariable", enabled: true, params: [{ type: 1, value: "score" }, { type: 3, value: "1" }], children: [] },
      { kind: 2, name: "SetVariable", enabled: true, params: [{ type: 1, value: "marks", index: { type: 3, value: "2" } }, { type: 3, value: "1.5" }], children: [] },
      nothing(), nothing(), nothing()];
    await editTriggerTree(page, `const t = file.items.find((i) => i.name === "Multi"); t.isCustom = false; t.ecas = ${lit(multiEcas)}`);
    await k.run("w3.triggers.reveal", "Multi");
    await until("the trigger's lines", () => page.evaluate(`document.querySelectorAll(".trig-eca").length === 5`), 20000).catch(() => fail("the editor doesn't show Multi's five lines"));
    const count = (sel) => page.evaluate(`document.querySelectorAll(${lit(sel)}).length`);
    const click = (i, how = {}) => page.evaluate(`(() => { const el = document.querySelectorAll(".trig-eca")[${i}];
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: ${!!how.ctrl}, shiftKey: ${!!how.shift} })); })()`);
    const key = (name, how = {}) => page.evaluate(`(() => { const el = document.querySelector(".trig-eca.active") ?? document.querySelector(".trig-eca");
      el.dispatchEvent(new KeyboardEvent("keydown", { key: ${lit(name)}, ctrlKey: ${!!how.ctrl}, shiftKey: ${!!how.shift}, bubbles: true, cancelable: true })); })()`);
    const active = () => page.evaluate(`[...document.querySelectorAll(".trig-eca")].flatMap((e, i) => (e.classList.contains("active") ? [i] : []))`);
    const lines = () => count(".trig-eca");
    const said = () => page.evaluate(`window.__mw.said.splice(0)`);
    // The map's variables as saved (the tool reads the file).
    const vars = async () => { await k.save(); return k.triggers().file.variables.map((v) => v.name); };
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const expectActive = async (what, want) => { const got = await active(); if (!same(got, want)) fail(`${what}: selected lines ${lit(got)}, not ${lit(want)}`); };

    // Selecting: Shift for a range, Ctrl to add and to take out, Ctrl+A and Escape.
    await click(0); await click(2, { shift: true });
    await expectActive("a click and a Shift-click", [0, 1, 2]);
    await click(4, { ctrl: true });
    await expectActive("a Ctrl-click", [0, 1, 2, 4]);
    await click(1, { ctrl: true });
    await expectActive("a Ctrl-click on a selected line", [0, 2, 4]);
    await click(3);
    await expectActive("a plain click", [3]);
    await key("a", { ctrl: true });
    await expectActive("Ctrl+A", [0, 1, 2, 3, 4]);
    await key("Escape");
    await expectActive("Escape", []);

    // Copy, then Delete: all selected lines go in one step, and one undo brings them all back.
    await click(0); await click(1, { shift: true });
    await key("c", { ctrl: true });
    await click(0); await click(3, { ctrl: true });
    await key("Delete");
    if ((await lines()) !== 3) fail(`Delete of two lines left ${await lines()} lines, not 3`);
    await key("z", { ctrl: true });
    if ((await lines()) !== 5) fail(`one undo of the Delete left ${await lines()} lines, not 5`);
    if (await page.evaluate(`!!document.querySelector(".trig-eca.active") && document.querySelectorAll(".trig-eca.active").length > 1`)) fail("undo left a stale multi-selection");

    // Toggle Function Enabled on several: all off, one undo, all on again.
    await click(2); await click(4, { shift: true });
    await key("e", { ctrl: true });
    if ((await count(".trig-eca.off")) !== 3) fail(`Ctrl+E on three lines turned off ${await count(".trig-eca.off")}`);
    await key("z", { ctrl: true });
    if ((await count(".trig-eca.off")) !== 0) fail("one undo of Toggle Function Enabled didn't turn all three back on");

    // Cut: two lines onto the clipboard with their variables, the map's variables removed, then Paste creates them.
    await click(0); await click(1, { shift: true });
    await key("x", { ctrl: true });
    if ((await lines()) !== 3) fail(`Cut of two lines left ${await lines()} lines, not 3`);
    // The tool leaves a file with unsaved changes alone.
    await k.save();
    await k.tool("remove_trigger_variable", { name: "score" }).catch((e) => fail(`score is still used after the cut: ${e.message}`));
    await k.tool("remove_trigger_variable", { name: "marks" }).catch((e) => fail(`marks is still used after the cut: ${e.message}`));
    if ((await vars())?.includes("score")) fail("the variable score wasn't removed");
    await said();
    await click(1);
    await key("v", { ctrl: true });
    if ((await lines()) !== 5) fail(`Paste of two lines gave ${await lines()} lines, not 5`);
    await expectActive("the lines just pasted", [2, 3]);
    const have = await vars();
    if (!have?.includes("score") || !have.includes("marks")) fail(`pasting didn't create the variables the lines use: ${lit(have)}`);
    await k.save();
    const made = k.triggers().file.variables;
    const score = made.find((v) => v.name === "score"), marks = made.find((v) => v.name === "marks");
    if (score?.type !== "integer" || score.initialValue !== "5") fail(`the created score is ${lit(score)}`);
    if (marks?.type !== "real" || marks.isArray !== true || marks.arraySize !== 4) fail(`the created marks is ${lit(marks)}`);
    if (!(await said()).some((m) => /Created the variables? /.test(m))) fail("pasting said nothing about the variables it created");
    // One undo takes lines and variables back together.
    await key("z", { ctrl: true });
    const after = await vars();
    if ((await lines()) !== 3 || after?.includes("score") || after?.includes("marks")) fail(`one undo of the Paste left ${await lines()} lines and the variables ${lit(after)}`);
    // The setting off: the lines come, the variables don't, and the warning names them.
    await page.evaluate(`w3.settings.set("triggers.autoCreateVariables", false)`);
    await click(1);
    await key("v", { ctrl: true });
    const off = await vars();
    if ((await lines()) !== 5 || off?.includes("score")) fail(`with the setting off, Paste gave ${await lines()} lines and the variables ${lit(off)}`);
    if (!(await said()).some((m) => /this map doesn't have: score, marks/.test(m))) fail("with the setting off, the warning doesn't name the variables");
    await page.evaluate(`w3.settings.set("triggers.autoCreateVariables", undefined)`);

    // A variable the map has with another type: kept as it is, the paste says so and marks the line (auto-create on creates the missing marks).
    await k.save();
    // The open editor takes the tool's change in on its own time (the workbench's fileSaved after the tool's writes, a
    // debounced read of the trigger folders), not before the tool answers: a paste before that pastes into the old
    // variables. On a loaded machine that came late enough twice to fail this step; here it is always late (a second
    // more), so a check that doesn't wait for the app at rest fails every time.
    await page.evaluate(`(() => { const ed = w3Workbench.editors, saved = ed.fileSaved; window.__slowTrig = () => { ed.fileSaved = saved; };
      ed.fileSaved = (...a) => new Promise((r) => setTimeout(r, 1000)).then(() => saved.apply(ed, a)); })()`);
    let clashed = [];
    try {
      await k.tool("add_trigger_variable", { name: "score", type: "real" });
      await settled(page);
      await said();
      await click(1);
      await key("v", { ctrl: true });
      clashed = await said();
    } finally {
      await page.evaluate(`window.__slowTrig()`);
    }
    if ((await lines()) !== 7) fail(`Paste with a clashing variable gave ${await lines()} lines, not 7`);
    if (!clashed.some((m) => /another type: score \(real here, integer in the copy\)/.test(m))) fail(`the paste doesn't name the clashing score: ${lit(clashed)}`);
    if (clashed.some((m) => /another type:.*marks/.test(m))) fail("the paste named marks, which has no clash");
    const warned = await page.evaluate(`[...document.querySelectorAll(".trig-eca")].flatMap((e, i) => (e.classList.contains("trig-warn") ? [i] : []))`);
    if (!same(warned, [2])) fail(`the lines marked for a clash are ${lit(warned)}, not [2]`);
    await k.save();
    const clashVars = k.triggers().file.variables;
    if (clashVars.find((v) => v.name === "score")?.type !== "real") fail("the paste changed the map's own score");
    if (!clashVars.some((v) => v.name === "marks")) fail("auto-create didn't make the missing marks next to the clash");
    await key("z", { ctrl: true });
    if ((await lines()) !== 5 || (await count(".trig-eca.trig-warn")) !== 0) fail("one undo of the paste left lines or a clash mark");

    // Toggle Trigger Enabled by its command, one undo step.
    const enabled = () => page.evaluate(`[...document.querySelectorAll(".trig-flag")].find((l) => l.textContent.trim() === "Enabled")?.querySelector("input")?.checked`);
    if ((await enabled()) !== true) fail("the trigger doesn't start enabled");
    if (await k.run("w3.triggers.toggleTriggerEnabled")) fail("Toggle Trigger Enabled was refused");
    if ((await enabled()) !== false) fail("Toggle Trigger Enabled didn't turn the trigger off");
    await key("z", { ctrl: true });
    if ((await enabled()) !== true) fail("one undo of Toggle Trigger Enabled didn't turn it on");

    // Dragging several selected lines: they move together, in their order, as one step.
    await k.save();
    const setLine = (n) => ({ kind: 2, name: "SetVariable", enabled: true, params: [{ type: 1, value: "score" }, { type: 3, value: String(n) }], children: [] });
    await k.tool("create_script_trigger", { name: "TrA", script: "" });
    await k.tool("create_script_trigger", { name: "TrB", script: "" });
    await k.tool("create_script_trigger", { name: "TrC", script: "" });
    await editTriggerTree(page, `for (const n of ["TrA", "TrB", "TrC"]) file.items.find((i) => i.name === n).isCustom = false; file.items.find((i) => i.name === "Multi").ecas = ${lit([1, 2, 3, 4, 5].map(setLine))}`);
    await k.run("w3.triggers.reveal", "Multi");
    await until("the five new lines", () => page.evaluate(`[...document.querySelectorAll(".trig-eca")].map((e) => e.textContent.trim()).join("|").includes("= 5")`), 20000).catch(() => fail("the editor doesn't show the five lines to drag"));
    const order = () => page.evaluate(`[...document.querySelectorAll(".trig-eca")].map((e) => e.textContent.match(/= (\\d+)/)?.[1] ?? "?").join("")`);
    const plain = (i, type) => page.evaluate(`(() => { const e = new Event(${lit(type)}, { bubbles: true, cancelable: true }); document.querySelectorAll(".trig-eca")[${i}].dispatchEvent(e); return e.defaultPrevented; })()`);
    if ((await order()) !== "12345") fail(`the lines read ${await order()}, not 12345`);
    await click(0); await click(1, { ctrl: true });
    await plain(0, "dragstart");
    const over = await plain(3, "dragover");
    if (!over) fail("dragging two selected lines over a line didn't offer a drop");
    await plain(3, "drop");
    await plain(0, "dragend");
    if ((await order()) !== "31245") fail(`dragging lines 1 and 2 before line 4 gave ${await order()}, not 31245`);
    await expectActive("the dragged lines", [1, 2]);
    await key("z", { ctrl: true });
    if ((await order()) !== "12345") fail(`one undo of the drag gave ${await order()}, not 12345`);
    // Dragging a line that isn't selected moves it alone; onto itself or into the selection nothing happens.
    await click(1); await click(2, { ctrl: true });
    await plain(4, "dragstart");
    await plain(0, "drop");
    if ((await order()) !== "51234") fail(`dragging the unselected line 5 first gave ${await order()}, not 51234`);
    await plain(4, "dragend");
    await key("z", { ctrl: true });
    await click(1); await click(2, { ctrl: true });
    await plain(1, "dragstart");
    if (await plain(2, "dragover")) fail("a drop onto a dragged line was offered");
    await plain(1, "dragend");

    // The tree: Ctrl and Shift select several triggers; delete, copy and paste, enable and drag act on all, one step each.
    await k.save();
    const rowLabels = () => page.evaluate(`[...document.querySelectorAll(".trig-row .trig-label")].map((e) => e.textContent.trim())`);
    const on = () => page.evaluate(`[...document.querySelectorAll(".trig-row.active .trig-label")].map((e) => e.textContent.trim())`);
    const offRows = () => page.evaluate(`document.querySelectorAll(".trig-row.off").length`);
    const row = (name, how = {}) => page.evaluate(`(() => { const el = [...document.querySelectorAll(".trig-row")].find((r) => r.querySelector(".trig-label")?.textContent.trim() === ${lit(name)});
      if (!el) return false;
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      el.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: ${!!how.ctrl}, shiftKey: ${!!how.shift} })); return true; })()`);
    const rowKey = (name, how = {}) => page.evaluate(`(() => { const el = document.querySelector(".trig-row.active") ?? document.querySelector(".trig-row");
      el.dispatchEvent(new KeyboardEvent("keydown", { key: ${lit(name)}, ctrlKey: ${!!how.ctrl}, bubbles: true, cancelable: true })); })()`);
    const expectRows = async (what, want) => { const got = await on(); if (!same(got, want)) fail(`${what}: selected rows ${lit(got)}, not ${lit(want)}`); };
    const names0 = await rowLabels();
    if (!["TrA", "TrB", "TrC"].every((n) => names0.includes(n))) { fail(`the tree lacks the triggers TrA to TrC: ${lit(names0)}`); return; }
    await row("TrA"); await row("TrC", { shift: true });
    await expectRows("a click and a Shift-click", ["TrA", "TrB", "TrC"]);
    await row("TrB", { ctrl: true });
    await expectRows("a Ctrl-click on a selected row", ["TrA", "TrC"]);
    // An edit and its undo build again only the rows they change (the others are the same elements).
    const markRows = () => page.evaluate(`document.querySelectorAll(".trig-row").forEach((r) => { r.dataset.smokeKept = "1"; })`);
    const newRows = () => page.evaluate(`[...document.querySelectorAll(".trig-row")].filter((r) => !r.dataset.smokeKept).map((r) => r.textContent.trim())`);
    await markRows();
    await k.run("w3.triggers.toggleTriggerEnabled");
    if ((await offRows()) !== 2) fail(`Toggle Trigger Enabled on two triggers turned off ${await offRows()}`);
    const rebuilt = await newRows();
    if (!same([...rebuilt].sort(), ["TrA", "TrC"])) fail(`Toggle Trigger Enabled on TrA and TrC built these tree rows again: ${lit(rebuilt)}`);
    await markRows();
    await rowKey("z", { ctrl: true });
    if ((await offRows()) !== 0) fail("one undo of Toggle Trigger Enabled didn't turn both back on");
    const undoRebuilt = await newRows();
    if (!same([...undoRebuilt].sort(), ["TrA", "TrC"])) fail(`the undo of Toggle Trigger Enabled built these tree rows again: ${lit(undoRebuilt)}`);
    await row("TrA"); await row("TrC", { ctrl: true });
    await rowKey("c", { ctrl: true });
    await row("Multi");
    await rowKey("v", { ctrl: true });
    const pasted = await rowLabels();
    if (pasted.length !== names0.length + 2) fail(`Paste of two triggers left ${pasted.length} rows, not ${names0.length + 2}`);
    await expectRows("the triggers just pasted", pasted.filter((n) => /^Tr[AC] Copy/.test(n)));
    await rowKey("z", { ctrl: true });
    if ((await rowLabels()).length !== names0.length) fail("one undo of the Paste didn't take both triggers away");
    await row("TrA"); await row("TrC", { ctrl: true });
    await rowKey("Delete");
    const left = await rowLabels();
    if (left.length !== names0.length - 2 || left.includes("TrA") || left.includes("TrC") || !left.includes("TrB")) fail(`Delete of two triggers left ${lit(left)}`);
    await rowKey("z", { ctrl: true });
    if ((await rowLabels()).length !== names0.length) fail("one undo of the Delete didn't bring both triggers back");
    // Drag both onto Multi: they follow it together (or into its folder), in order, one step.
    await row("TrC"); await row("TrA", { ctrl: true });
    const dragRow = (name, type) => page.evaluate(`(() => { const el = [...document.querySelectorAll(".trig-row")].find((r) => r.querySelector(".trig-label")?.textContent.trim() === ${lit(name)});
      const e = new Event(${lit(type)}, { bubbles: true, cancelable: true }); el.dispatchEvent(e); return e.defaultPrevented; })()`);
    await dragRow("TrA", "dragstart");
    const offered = await dragRow("Multi", "dragover");
    if (!offered) fail("dragging two selected triggers over another one didn't offer a drop");
    else {
      await dragRow("Multi", "drop");
      const moved = await rowLabels();
      const at = (n) => moved.indexOf(n);
      if (!(at("TrA") >= 0 && at("TrA") < at("TrC") && Math.abs(at("TrA") - at("Multi")) <= 2 && Math.abs(at("TrC") - at("Multi")) <= 2)) fail(`after the drag the rows read ${lit(moved)}`);
      await rowKey("z", { ctrl: true });
      if (!same(await rowLabels(), names0)) fail("one undo of the drag didn't put the triggers back");
    }
    await dragRow("TrA", "dragend");
  } finally {
    await page.evaluate(`(() => { w3.window.showWarning = window.__mw.warn; w3.window.showInfo = window.__mw.info; w3.settings.set("triggers.autoCreateVariables", undefined); w3.editors.closeAll(); })()`);
  }
  } finally {
    await restoreWindow(page);
  }
}

/** A map with its own kept script (map/war3map.j changed by hand, so the save keeps it: scriptDecision "keep"): a
 *  start-location move and a Map Size that moves the start rewrite only its config's DefineStartLocation, to the w3i's
 *  new start (guard.ts withStartsOf); every other line stays as it was. While the script has unsaved changes in its
 *  editor tab the file isn't written: those are the user's. */
async function keptScriptStarts(page, found) {
  const fail = (what) => found.push(`kept script starts: ${what}`);
  try {
    const k = await heightKit(page, "KeptStarts");
    const { hands, root } = k;
    const scriptFile = join(root, "map", "war3map.j");
    const start = () => k.read("war3map.w3i.json").players.find((p) => p.id === 0)?.start;
    const sloc = () => { const units = k.units(); const i = units.findIndex((u) => u.id === "sloc" && u.player === 0); return { i, at: units[i]?.position.slice(0, 2) }; };
    const startLine = (text) => text.split("\n").find((l) => /^\s*(?:call\s+)?DefineStartLocation\s*\(\s*0\s*,/.test(l));
    const startOf = (text) => { const m = /DefineStartLocation\s*\(\s*0\s*,\s*([-0-9.]+)\s*,\s*([-0-9.]+)\s*\)/.exec(startLine(text) ?? ""); return m ? [Number(m[1]), Number(m[2])] : null; };
    const near = (a, b) => !!a && !!b && Math.abs(a[0] - b[0]) < 0.1 && Math.abs(a[1] - b[1]) < 0.1;
    /** Null when `b` is `a` but for the line of start location 0, else where they differ. */
    const otherLines = (a, b) => {
      const x = a.split("\n"), y = b.split("\n");
      if (x.length !== y.length) return `${x.length} lines, now ${y.length}`;
      const bad = x.flatMap((l, i) => (l === y[i] || /DefineStartLocation\s*\(\s*0\s*,/.test(l) ? [] : [i]));
      return bad.length ? bad.slice(0, 3).map((i) => `${i + 1}: ${lit(x[i])} → ${lit(y[i])}`).join(" | ") : null;
    };
    const settle = async () => { await settled(page); await page.evaluate(`w3.commands.execute("w3.script.settle")`); await settled(page); };
    const scriptLog = () => page.evaluate(`(w3Workbench.output.channels.get("Map Script") ?? []).slice(-3).join(" | ")`);
    // The script tracked in map/ (a new map's is generated in build/derived/), made by a save.
    await k.save();
    await setScriptMode(page, root, "kept");
    await page.evaluate(`w3.commands.execute("w3.script.generate", { quiet: true }).catch(() => null)`);
    await settle();
    if (!existsSync(scriptFile)) return fail(`no map/war3map.j after switching the script to kept (control; Map Script: ${await scriptLog()})`);
    const made = readDiskFile(scriptFile, "utf8");
    if (!near(startOf(made), start())) return fail(`the made script's start ${lit(startOf(made))} isn't the w3i's ${lit(start())} (control)`);
    // Code of the map's own: the save keeps the script from now on (and asks; answered Keep it).
    const own = made.replace(/\r?\n$/, "") + "\r\n\r\n// Hand code, not made by the triggers\r\nfunction KeptStartsOwn takes nothing returns nothing\r\n    call BJDebugMsg(\"own\")\r\nendfunction\r\n";
    writeFileSync(scriptFile, own);
    await page.evaluate(`w3.workspace.refresh()`);
    await page.evaluate(`(() => { window.__ksAsked = []; window.__ksNotify = w3.window.notify; w3.window.notify = (s, m, a, o) => { if (/war3map\\.j/.test(m)) { window.__ksAsked.push(m); return Promise.resolve("Keep it"); } return window.__ksNotify(s, m, a, o); }; })()`);

    // 1. The script open in its editor with an unsaved change: a start nudged in the terrain editor and saved there
    //    (the AI tools refuse while the script is unsaved) leaves the file alone.
    await page.evaluate(`void w3.editors.open("map/war3map.j", "w3.textEditor")`);
    await until("war3map.j in the text editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.j" && !!document.querySelector(".editor-pane:not([hidden]) .cm-content")`), 20000);
    await hands.click(".editor-pane:not([hidden]) .cm-content");
    await hands.key("End", "End", 35, 2);
    await hands.type("// typed");
    if (!(await page.evaluate(`w3.editors.isDirty("map/war3map.j")`))) return fail("typing into war3map.j didn't mark it unsaved (control)");
    const s0 = sloc();
    if (s0.i < 0) return fail("a new map has no start location for player 1 (control)");
    await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    await k.tab("Select");
    await k.look(s0.at[0], s0.at[1], { id: "sloc", x: s0.at[0], y: s0.at[1] });
    await k.focusMap();
    await hands.key("6", "Numpad6", 102);
    await settled(page);
    await page.evaluate(`w3.editors.save("map/war3map.w3e.txt")`);
    await settle();
    if (!near(start(), [s0.at[0] + 64, s0.at[1]])) return fail(`the w3i's start is ${lit(start())} after a nudge east from ${lit(s0.at)} (control)`);
    if (readDiskFile(scriptFile, "utf8") !== own) fail(`map/war3map.j was written while its tab had unsaved changes (start ${lit(startOf(readDiskFile(scriptFile, "utf8")))})`);
    if (!(await page.evaluate(`w3.editors.isDirty("map/war3map.j")`))) fail("the script's tab lost its unsaved change");
    await page.evaluate(`w3.editors.close("map/war3map.j")`);
    await settled(page);

    // 2. A start-location move with no unsaved script: its DefineStartLocation follows, the rest stays.
    const s1 = sloc(), to = [-3200, 256];
    await k.tool("move_object", { kind: "units", index: s1.i, id: "sloc", x: to[0], y: to[1] });
    await settle();
    if (!near(start(), to)) return fail(`the w3i's start is ${lit(start())} after the move to ${lit(to)} (control)`);
    const moved = readDiskFile(scriptFile, "utf8");
    if (!near(startOf(moved), to)) fail(`after a start-location move the kept script's start is ${lit(startOf(moved))}, the w3i's ${lit(start())} (Map Script: ${await scriptLog()})`);
    const movedOther = otherLines(own, moved);
    if (movedOther) fail(`the start-location move changed more of the kept script than its start: ${movedOther}`);

    // 3. Map Size cutting the start off (32 tiles on the left): the start is moved into the map, the script follows.
    await page.evaluate(`(() => { window.__sizeAsk = w3.window.showWarning; w3.window.showWarning = async () => "Apply"; })()`);
    await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
    await until("the terrain editor", () => page.evaluate(`w3.editors.activePath() === "map/war3map.w3e.txt"`), 20000);
    await settled(page);
    await page.evaluate(`w3.commands.execute("w3.terrainMapSize.edit")`);
    await until("the Map Size tab", () => page.evaluate(`document.querySelectorAll(".mapsize-num").length > 1`), 10000);
    await page.evaluate(`(() => { const i = document.querySelectorAll(".mapsize-num")[0]; i.value = "-32"; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await settled(page);
    const before = start();
    // Apply is off until the typed change is taken: a click on it before does nothing.
    await until("Apply on in the Map Size tab", () => page.evaluate(`document.querySelector(".mapsize-buttons button.primary")?.disabled === false`), 60000);
    await hands.click(".mapsize-buttons button.primary");
    if (!(await soon(async () => { await settled(page); return !near(start(), before); }, 30000))) return fail(`Map Size left the w3i's start at ${lit(start())} (control: the left 32 tiles with the start at ${lit(before)} cut off)`);
    await settle();
    const resized = readDiskFile(scriptFile, "utf8");
    if (!near(startOf(resized), start())) fail(`after Map Size the kept script's start is ${lit(startOf(resized))}, the w3i's ${lit(start())} (Map Script: ${await scriptLog()})`);
    const resizedOther = otherLines(own, resized);
    if (resizedOther) fail(`Map Size changed more of the kept script than its start: ${resizedOther}`);
    if (!resized.includes("function KeptStartsOwn takes nothing")) fail("the kept script's own code is gone after Map Size");
    const asked = await page.evaluate(`window.__ksAsked.length`);
    if (!asked) fail("the save never said it keeps the script (control: the script wasn't kept)");
  } finally {
    await page.evaluate(`(() => { if (window.__sizeAsk) w3.window.showWarning = window.__sizeAsk; window.__sizeAsk = null; if (window.__ksNotify) w3.window.notify = window.__ksNotify; window.__ksNotify = null; })()`).catch(() => {});
    await page.evaluate(`w3.editors.closeAll()`).catch(() => {});
    await restoreWindow(page);
  }
}

export { jassLiveNames, keptScriptStarts, luaGuiTriggers, luaNames, scriptGenerated, scriptGuard, scriptQuestionsOnSwitch,
  leakLint, triggerCodeWarning, triggerFolders, triggerMultiSelect, triggerParamColorTools, triggersAndAi, triggerTemplates, triggerTree,
  triggerValueLimits, triggerViewsFreed, vjassCheck };
