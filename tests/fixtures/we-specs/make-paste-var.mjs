// Makes the maps of test.md "Pasting trigger lines that use a variable of the same name but another type or
// array-ness" into target/paste-var/ (not committed), all from flat.w3x (the World Editor's own new 64x64 map):
//   paste-var-src.w3x    variable `count` integer; GUI trigger "UseCount" (Map Initialization: Set count = 5) at the end
//                        of the Initialization category
//   paste-var-real.w3x   variable `count` real, no trigger of its own
//   paste-var-array.w3x  variable `count` integer array (size 2), no trigger of its own
// Copy UseCount in the source's Trigger Editor, paste it into the others, save: what does the editor do with `count`?
//
//   node tests/fixtures/we-specs/make-paste-var.mjs <w3proj cli> <game folder> [--out DIR] [--allow-stale]
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";
import { addGuiTrigger, addVariables } from "./trigger-folder.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const [cli, game] = argv.slice(0, 2).map((p) => (p ? resolve(p) : p));
if (!game) { console.error("usage: make-paste-var.mjs <w3proj cli> <game folder> [--out DIR]"); process.exit(2); }
requireFresh(cli, "cli");
let out = resolve(here, "..", "..", "..", "target", "paste-var");
for (let i = 2; i < argv.length; i++) {
  if (argv[i] === "--out" && argv[i + 1] !== undefined) out = resolve(argv[++i]);
  else if (argv[i] !== "--allow-stale") { console.error(`unknown argument ${argv[i]}`); process.exit(2); }
}
const run = (...args) => {
  const r = spawnSync(cli, args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
};
const variable = (type, isArray) => ({ name: "count", type, unknown: 1, isArray, arraySize: isArray ? 2 : 1, initialized: false, initialValue: "" });
const USE_COUNT = {
  name: "UseCount", description: "", isComment: 0, enabled: true, initiallyOff: false, runOnInit: false,
  ecas: [
    { kind: 0, name: "MapInitializationEvent", enabled: true, params: [], children: [] },
    { kind: 2, name: "SetVariable", enabled: true, params: [{ type: 1, value: "count" }, { type: 3, value: "5" }], children: [] },
  ],
};
const MAPS = [["paste-var-src", variable("integer", false), true], ["paste-var-real", variable("real", false), false], ["paste-var-array", variable("integer", true), false]];

mkdirSync(out, { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), "we-paste-var-"));
try {
  for (const [name, v, withTrigger] of MAPS) {
    const dir = join(scratch, name);
    run("unpack", join(here, "flat.w3x"), dir, "--game", game);
    addVariables(dir, [v]);
    if (withTrigger) addGuiTrigger(dir, USE_COUNT);
    // No script: the editor makes its own when it saves.
    rmSync(join(dir, "map", "war3map.j"), { force: true });
    run("pack", "--keep-objects", dir, "-o", join(out, `${name}.w3x`), "--force-stale");
    console.log(join(out, `${name}.w3x`));
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
