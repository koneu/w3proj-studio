// `w3proj rebuild --only script` ends with its own work, over the real backend (`w3proj serve-backend`,
// headless/rustbackend.ts) on a copy of the mini map. The generate writes the Melee flag into war3map.w3i.json when it
// differs from what the triggers and units make; that write is a save of a script input, which the Map Script
// extension answered by generating the script again 800 ms later: seconds of work on a real map, still running when
// the job reported, so the host waited for it (ipc.ts finish, up to 10 s). Now the generate's own write starts no run
// (map-script followMelee), and a generated script's record takes the w3i as written (writeBody).
//
// A project whose triggers.json says "generated" while a script is still in map/: the job refuses, naming both files,
// and writes nothing (backend flatview::script_of, script::sources).

import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rustBackend } from "./rustbackend";
import type { ExtensionManifest } from "../extensions/api";
import { fixturePath, repoPath } from "../lib/testhelpers/testutil";

const cache = join(repoPath("app", "node_modules"), ".cache", "w3-rebuildscript-test");
mkdirSync(cache, { recursive: true });
const work = mkdtempSync(join(cache, "run-"));
const backend = rustBackend();
test.after(async () => { await backend.stop(); rmSync(work, { recursive: true, force: true }); });

// Every backend command, counted, to see what runs after the job returned. The game's TriggerData is the made-up one
// the mini map is made with (tests/fixtures/TriggerData.txt); every other game file is missing, as without a game.
const g = globalThis as unknown as { __TAURI_INTERNALS__: { invoke: (...a: unknown[]) => Promise<unknown> } };
const invoke = g.__TAURI_INTERNALS__.invoke;
const calls: string[] = [];
const triggerData = readFileSync(repoPath("tests", "fixtures", "TriggerData.txt"));
g.__TAURI_INTERNALS__.invoke = (...a: unknown[]) => {
  calls.push(String(a[0]));
  if (a[0] === "game_read" && /^UI[\\/]TriggerData\.txt$/i.test(String((a[1] as { path?: unknown }).path))) {
    return Promise.resolve(triggerData.buffer.slice(triggerData.byteOffset, triggerData.byteOffset + triggerData.byteLength));
  }
  return invoke(...a);
};

const { rebuild } = await import("./rebuild");
const { headless } = await import("./host");
const scriptExtension = await import("../builtin/map-script/core");
const { default: scriptManifest } = await import("../builtin/map-script/extension.json");

const MELEE_MAP = 0x4;
const settings = (root: string) => ({ "game.installDir": join(root, "..", "no-game") });

/** A served copy of the mini map whose Melee flag is the other way round from what its triggers and units make. */
function flipped(name: string) {
  const root = join(work, name);
  cpSync(fixturePath("mini-map"), root, { recursive: true });
  backend.serve(root);
  const info = join(root, "map", "war3map.w3i.json");
  writeFileSync(info, readFileSync(info, "utf8").replace(/"flags": (\d+)/, (_m, f: string) => `"flags": ${Number(f) ^ MELEE_MAP}`));
  return { root, info, before: readFileSync(info, "utf8") };
}

test("rebuild --only script: the generate's own write of the Melee flag starts no second run; nothing runs after the job", async () => {
  const { root, info, before } = flipped("melee");
  const report = await rebuild({ root, parts: ["script"], force: true, settings: settings(root) });
  const after = calls.length;
  // The control: the job wrote war3map.w3i.json (the Melee flag followed the triggers), a save of a script input.
  assert.notEqual(readFileSync(info, "utf8"), before, `the Melee flag was written: ${JSON.stringify(report)}`);
  assert.ok(report.alsoChanged.includes("map/war3map.w3i.json"), JSON.stringify(report));
  // The part's note is the job's own generate, not a run after the save of war3map.w3i.json.
  const script = report.parts.find((p) => p.part === "script");
  assert.match(script?.note ?? "", /^command: war3map\.j /, JSON.stringify(script));
  // Longer than the extension's 800 ms wait after a save.
  await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual(calls.slice(after), [], "no backend command after the job returned");
});

const scriptState = async (root: string) => {
  const s = await invoke("script_state", { root }) as { mode: string; freshness: string; changed?: string[] };
  return [s.mode, s.freshness, s.changed ?? []];
};

test("a generated script's record takes the war3map.w3i.json its generate wrote: the script follows its sources afterwards", async () => {
  const { root } = flipped("generated");
  await invoke("script_set_mode", { root, mode: "generated" });
  const report = await rebuild({ root, parts: ["script"], settings: settings(root) });
  assert.ok(report.alsoChanged.includes("map/war3map.w3i.json"), JSON.stringify(report));
  assert.deepEqual(await scriptState(root), ["generated", "fresh", []]);
});

test("in the app: a save whose script run writes the Melee flag records the w3i as written (the run after that write is dropped)", async () => {
  const { root, info } = flipped("app-save");
  const flags = () => Number(/"flags": (\d+)/.exec(readFileSync(info, "utf8"))![1]);
  const wrong = flags();
  await invoke("script_set_mode", { root, mode: "generated" });
  const h = headless([scriptManifest] as ExtensionManifest[], { ...settings(root), "script.generateOnSave": true });
  await h.workspace.open(root);
  await h.activate(scriptManifest.id, scriptExtension);
  // The opening's own look (it makes the stale script, and its run writes the flag) done first.
  await h.w3.commands.execute("w3.script.settle");
  assert.deepEqual(await scriptState(root), ["generated", "fresh", []], "control: the opening made the script");
  assert.notEqual(flags(), wrong, "control: the opening's run wrote the flag");
  // The flag the wrong way again, saved as the app saves (Map Properties): the save's run writes it back.
  await h.w3.workspace.writeText("map/war3map.w3i.json", readFileSync(info, "utf8").replace(/"flags": (\d+)/, `"flags": ${wrong}`));
  await h.w3.commands.execute("w3.script.settle");
  assert.notEqual(flags(), wrong, "the save's run wrote the flag");
  assert.deepEqual(await scriptState(root), ["generated", "fresh", []]);
});

test("the script's part comes before the derived ones: their sources have the flags it set, and not what is written while they are made", async () => {
  const root = join(work, "sources");
  cpSync(fixturePath("mini-map"), root, { recursive: true });
  backend.serve(root);
  // The tree as if a script created it: the mini map's doesn't, so the script's part sets the flag (2).
  const doo = join(root, "map", "war3map.doo.json"), start = readFileSync(doo, "utf8").replace('"flags": 2', '"flags": 0');
  writeFileSync(doo, start);
  const first = await invoke("derived_sources", { root }) as Record<string, string>;
  // Someone saves war3map.doo.json right after the sources were taken, while the shadows are made.
  const seen = { flagged: "", asked: 0 };
  const spied = g.__TAURI_INTERNALS__.invoke;
  g.__TAURI_INTERNALS__.invoke = async (...a: unknown[]) => {
    if (a[0] === "game_read" && /DestructableData\.slk$/i.test(String((a[1] as { path?: unknown }).path))) {
      return new TextEncoder().encode('ID;PWXL;N;E\nC;Y1;X1;K"DestructableID"\nC;Y2;X1;K"ATtr"\nC;Y3;X1;K"LOtr"\nE\n').buffer;
    }
    const answer = await spied(...a);
    if (a[0] === "derived_sources" && !seen.asked++) {
      seen.flagged = readFileSync(doo, "utf8");
      writeFileSync(doo, seen.flagged.replace("64.0,", "320.0,"));
    }
    return answer;
  };
  try {
    const report = await rebuild({ root, parts: ["shd", "script"], force: true, settings: settings(root) });
    assert.deepEqual(report.parts.map((p) => p.part), ["shd", "script"], "reported in the usual order");
    assert.ok(seen.asked > 0 && seen.flagged !== start, `the script's part set the flags first: ${JSON.stringify(report)}`);
    const now = await invoke("derived_sources", { root }) as Record<string, string>;
    const key = "war3map.doo.json";
    assert.ok(report.sources?.[key]);
    assert.notEqual(report.sources[key], first[key], "not the file from before the script");
    assert.notEqual(report.sources[key], now[key], "the file saved meanwhile counts as changed");
    writeFileSync(doo, seen.flagged);
    assert.deepEqual(report.sources, await invoke("derived_sources", { root }), "the files as the script left them");
  } finally {
    g.__TAURI_INTERNALS__.invoke = spied;
  }
});

/** Every file of a folder and its bytes, by path. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.set(p, readFileSync(p).toString("base64"));
    }
  };
  walk(dir);
  return out;
}

test("rebuild --only script on a generated project with its script still in map/: refused naming both files, nothing written", async () => {
  // The Melee flag the wrong way too: the generate would write war3map.w3i.json before the script.
  const { root } = flipped("left-in-map");
  await invoke("script_set_mode", { root, mode: "generated" });
  // A pull brings the tracked script back into map/.
  writeFileSync(join(root, "map", "war3map.j"), "// mine\n");
  const before = snapshot(root);
  const report = await rebuild({ root, parts: ["script"], force: true, settings: settings(root) });
  const script = report.parts.find((p) => p.part === "script");
  assert.equal(script?.status, "failed", JSON.stringify(report));
  assert.match(script?.note ?? "", /map\/war3map\.j is there too/);
  assert.match(script?.note ?? "", /build\/derived\/war3map\.j/);
  assert.deepEqual(report.alsoChanged, []);
  assert.deepEqual(snapshot(root), before, "no file written");
  // The file list and the reads agree: map/war3map.j is the file in map/.
  const h = headless([], settings(root));
  await h.workspace.open(root);
  assert.deepEqual(h.w3.workspace.files().map((f) => f.path).filter((p) => /^map\/war3map\.(j|lua)$/i.test(p)), ["map/war3map.j"]);
  assert.equal(await h.w3.workspace.readText("map/war3map.j"), "// mine\n");
  // Control: with the file in map/ gone, the job makes the script into the store.
  rmSync(join(root, "map", "war3map.j"));
  const made = (await rebuild({ root, parts: ["script"], force: true, settings: settings(root) })).parts.find((p) => p.part === "script");
  assert.notEqual(made?.status, "failed", JSON.stringify(made));
});
