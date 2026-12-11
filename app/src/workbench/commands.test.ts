import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { CommandService } from "./commands";
import { defaultBindings, isViewBinding, resolve, targetContext } from "../lib/keybindings";

/** The app's src folder, found from where the tests run (app/ or the repository). */
const appSrc = (() => {
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    for (const p of [join(dir, "src"), join(dir, "app", "src")]) if (existsSync(join(p, "builtin", "terrain-viewer", "extension.json"))) return p;
    if (dirname(dir) === dir) throw new Error("app/src not found from " + process.cwd());
  }
})();
type Manifest = { contributes: { commands: { id: string; title: string; keybinding?: string }[]; keybindings?: { key: string; command: string; when?: string }[] } };
// [Refactored] Read and parse terrain-viewer/extension.json and map-project/extension.json once at module load instead of 3 times across tests.
const terrainManifest = JSON.parse(readFileSync(join(appSrc, "builtin", "terrain-viewer", "extension.json"), "utf8")) as Manifest;
const projectManifest = JSON.parse(readFileSync(join(appSrc, "builtin", "map-project", "extension.json"), "utf8")) as Manifest;

test("a chord WebKitGTK gives as key Unidentified is read from the physical key", () => {
  const ev = (key: string, code: string, shift: boolean) => ({ key, code, ctrlKey: true, metaKey: false, altKey: false, shiftKey: shift }) as KeyboardEvent;
  assert.equal(CommandService.chord(ev("Unidentified", "Tab", true)), "ctrl+shift+tab");
  assert.equal(CommandService.chord(ev("Unidentified", "KeyZ", true)), "ctrl+shift+z");
  // Control: a key the webview names stays its own.
  assert.equal(CommandService.chord(ev("Tab", "Tab", false)), "ctrl+tab");
  assert.equal(CommandService.chord(ev("P", "KeyP", true)), "ctrl+shift+p");
});

test("the terrain view's keys stay with it while it has the keyboard; elsewhere Ctrl+R is the workbench's", () => {
  // The workbench's own Ctrl+R and Ctrl+S, then the terrain viewer's bindings, as the workbench has them.
  const svc = new CommandService();
  svc.contribute("core", { id: "workbench.reload", title: "Reload Window", keybinding: "ctrl+r" });
  svc.contribute("core", { id: "workbench.save", title: "Save", keybinding: "ctrl+s" });
  const bindings = defaultBindings(svc.contributions(), terrainManifest.contributes.keybindings ?? []);
  // The canvas says whose keys they are; the workbench asks the element the key went to.
  const canvas = { tagName: "CANVAS", getAttribute: (n: string) => (n === "data-key-context" ? "terrainFocus" : null), closest: (s: string) => (s === "[data-key-context]" ? canvas : null) };
  const inView = targetContext(canvas as unknown as EventTarget);
  const ctx = Object.fromEntries([...inView.own].map((k) => [k, true]));
  const ctrlR = resolve(bindings, ["ctrl+r"], ctx);
  assert.ok(ctrlR && "binding" in ctrlR && ctrlR.binding.command === "w3.terrain.toggleRegions");
  assert.equal(isViewBinding(ctrlR.binding, inView.own), true, "left to the view, not reloading the window");
  const ctrlS = resolve(bindings, ["ctrl+s"], ctx);
  assert.ok(ctrlS && "binding" in ctrlS && ctrlS.binding.command === "workbench.save" && !isViewBinding(ctrlS.binding, inView.own), "Ctrl+S still saves");
  const v = resolve(bindings, ["v"], ctx);
  assert.ok(v && "binding" in v && isViewBinding(v.binding, inView.own), "plain keys are the view's");
  // Elsewhere: no view's context.
  const out = targetContext({ closest: () => null } as unknown as EventTarget);
  const away = resolve(bindings, ["ctrl+r"], {});
  assert.ok(away && "binding" in away && away.binding.command === "workbench.reload" && !isViewBinding(away.binding, out.own));
  assert.equal(resolve(bindings, ["v"], {}), null, "plain keys aren't bound in the workbench");
});

// [Merged] Consolidated the two terrain-view vs workbench keybinding resolution tests into one.
test("in the terrain view Ctrl+Shift+B, Y, F1, Ctrl+F1 and Ctrl+P resolve to the World Editor's bindings; elsewhere Ctrl+Shift+B packs and Ctrl+P opens a file", () => {
  const svc = new CommandService();
  svc.contribute("core", { id: "workbench.quickOpen", title: "Go to File…", keybinding: "ctrl+p", when: "project" });
  for (const c of [...projectManifest.contributes.commands, ...terrainManifest.contributes.commands]) svc.contribute("x", c);
  const bindings = defaultBindings(svc.contributions(), [...(projectManifest.contributes.keybindings ?? []), ...(terrainManifest.contributes.keybindings ?? [])]);
  const inView = { terrainFocus: true, project: true, terrain: true };
  const outside = { project: true, terrain: true };
  const command = (chord: string, ctx: Record<string, boolean>) => { const r = resolve(bindings, [chord], ctx); return r && "binding" in r ? r.binding.command : null; };
  assert.equal(command("ctrl+shift+b", inView), "w3.terrain.toggleEnforceCameraBounds");
  assert.equal(command("ctrl+shift+b", outside), "w3.project.pack", "outside the terrain view it packs");
  assert.equal(command("y", inView), "w3.terrain.setUniformDoodadHeightsToMean");
  assert.equal(command("ctrl+shift+h", inView), "w3.terrain.toggleResetFixedHeights");
  assert.equal(command("f1", inView), "w3.terrain.selection.viewInObjectManager");
  assert.equal(command("ctrl+f1", inView), "w3.terrain.selection.viewInObjectEditor");
  assert.equal(command("ctrl+p", inView), "w3.terrain.selectInPalette");
  assert.equal(command("ctrl+p", outside), "workbench.quickOpen", "outside the terrain view it opens a file");
});

test("a command that needs a map is refused in a files project, by every way to run it", async () => {
  const svc = new CommandService();
  const ran: string[] = [];
  svc.contribute("x", { id: "w3.project.pack", title: "Pack", when: "map" });
  svc.contribute("x", { id: "w3.explorer.refresh", title: "Refresh", when: "project" });
  svc.contribute("x", { id: "w3.free", title: "Free" });
  for (const id of ["w3.project.pack", "w3.explorer.refresh", "w3.free"]) svc.register(id, () => { ran.push(id); });
  let files = true;
  svc.refuse = (info) => (info.when === "map" && files ? "no map here" : undefined);
  await assert.rejects(svc.execute("w3.project.pack"), /no map here/);
  await svc.execute("w3.explorer.refresh");
  await svc.execute("w3.free");
  assert.deepEqual(ran, ["w3.explorer.refresh", "w3.free"], "the refused one never started");
  // Control: with a map the same command runs.
  files = false;
  await svc.execute("w3.project.pack");
  assert.deepEqual(ran, ["w3.explorer.refresh", "w3.free", "w3.project.pack"]);
});

test("the built-in map extensions mark what needs a map: pack, the map's editors, views and tools", () => {
  const manifest = (dir: string) => JSON.parse(readFileSync(join(appSrc, "builtin", dir, "extension.json"), "utf8")) as {
    contributes: { commands?: { id: string; when?: string }[]; viewContainers?: { id: string; when?: string }[]; editors?: { id: string; when?: string }[]; mcpTools?: { name: string; when?: string }[] };
  };
  const project = manifest("map-project").contributes.commands!;
  for (const id of ["w3.project.pack", "w3.project.packAs", "w3.project.packToGame", "w3.project.testMap", "w3.project.syncFromMap", "w3.project.openInWorldEditor"]) {
    assert.equal(project.find((c) => c.id === id)?.when, "map", id);
  }
  // What stays: opening, importing, closing, revealing.
  for (const id of ["w3.project.open", "w3.project.openRecent", "w3.project.importMap", "w3.project.close", "w3.project.reveal"]) assert.notEqual(project.find((c) => c.id === id)?.when, "map", id);
  for (const dir of ["terrain-viewer", "trigger-editor", "object-editor", "import-manager", "sound-editor", "map-info", "problems", "checkpoints"]) {
    const c = manifest(dir).contributes;
    for (const cmd of c.commands ?? []) if (cmd.id !== "w3.map.new") assert.ok(cmd.when === "map" || cmd.when === "terrain", `${dir}: ${cmd.id} is ${cmd.when}`);
    for (const vc of c.viewContainers ?? []) assert.equal(vc.when, "map", `${dir}: container ${vc.id}`);
    for (const t of c.mcpTools ?? []) if (t.name !== "new_map") assert.equal(t.when, "map", `${dir}: tool ${t.name}`);
  }
  // The viewers of single files stay, and so do Source Control and the explorer.
  for (const dir of ["model-viewer", "image-viewer", "hex-viewer", "text-editor", "source-control", "explorer"]) {
    const c = manifest(dir).contributes;
    for (const e of c.editors ?? []) assert.notEqual(e.when, "map", `${dir}: ${e.id}`);
    // But for the map merge driver's set-up, which is about a map project's files.
    for (const cmd of c.commands ?? []) if (!/^w3\.scm\.(setUp|remove)GitMerge$/.test(cmd.id)) assert.notEqual(cmd.when, "map", `${dir}: ${cmd.id}`);
  }
  assert.equal(manifest("terrain-viewer").contributes.editors!.find((e) => e.id === "w3.terrainViewer")?.when, "map");
});
