// Keeps the module boundaries: a built-in extension may import its own files,
// src/lib (shared code), src/extensions (the API and service contracts) and
// workbench/dom — never another extension's files (use w3.services instead),
// lib may not import extensions or the workbench, the workbench itself (tests aside) knows no built-in extension,
// and the extension API files import only lib, each other and workbench/dom.
// headless (the CLI's backend-less host) imports lib, extensions, itself, the workbench services it hosts and an
// explicit list of built-in modules, the "headless API" (HEADLESS_API below); a new one needs a reason here.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const src = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const area = (file) => {
  const [top, name] = relative(src, file).split(sep);
  return top === "builtin" ? `builtin/${name}` : top;
};

// Built-in modules the headless host may import. Each is the headless API of its extension: the check, rebuild and
// pack-prepare paths run them without a window. Each extension's core.ts is its window-less part (its index.ts adds the views
// and panels, DOM); the headless host takes core.ts, never index.ts. tsconfig.headless.json has no DOM lib, which keeps the
// whole chain behind these modules free of DOM (and WebGL) code (M-P8-2).
const HEADLESS_API = new Map([
  ["builtin/problems/checkconfig", "check config (severity, melee settings) shared with the Problems view"],
  ["builtin/problems/mode", "graphics mode of a map"],
  ["builtin/problems/core", "the Problems extension, activated by `w3proj check`"],
  ["builtin/problems/extension.json", "its manifest"],
  ["builtin/terrain-pathing/core", "the pathing extension (check and rebuild)"],
  ["builtin/terrain-pathing/extension.json", "its manifest"],
  ["builtin/map-script/core", "the script extension (pack prepare and rebuild)"],
  ["builtin/map-script/extension.json", "its manifest"],
  ["builtin/vjass/core", "the vJass extension (rebuild)"],
  ["builtin/vjass/extension.json", "its manifest"],
  ["builtin/terrain-viewer/extension.json", "its manifest"],
  ["builtin/terrain-viewer/derive", "derived terrain files (rebuild, pack prepare)"],
  ["builtin/terrain-viewer/derivedinputs", "derive inputs record (rebuild)"],
  ["builtin/terrain-viewer/projectfiles", "reading project files and saved objects"],
  ["builtin/terrain-viewer/switches", "check/derive switches"],
  ["builtin/terrain-viewer/meleefacts", "melee facts for the check"],
  ["builtin/terrain-viewer/halosnap", "halo snaps for the check"],
  ["builtin/terrain-viewer/openrules", "open rules applied before a pack"],
  ["builtin/terrain-viewer/pathcheck", "unit size default for the path check"],
  ["builtin/terrain-viewer/fairnesstool", "the fairness report of the saved map (w3proj fairness)"],
  ["builtin/terrain-viewer/fairness", "the fairness report's table type (w3proj fairness)"],
  ["builtin/terrain-viewer/replayfolder", "the replays of a folder counted for the map (w3proj replay <folder>)"],
  ["builtin/terrain-viewer/mapdiff", "the map comparison (w3proj diff-images)"],
  ["builtin/terrain-viewer/mapdiffparse", "a commit's map files parsed (w3proj diff-images)"],
  ["builtin/terrain-viewer/diffpicture", "the map from above, drawn in software (w3proj diff-images)"],
  ["builtin/terrain-viewer/minimapgen", "the minimap's ground colours (w3proj diff-images)"],
]);
const HEADLESS_WORKBENCH = new Set(["workbench/game", "workbench/backend", "workbench/trackedinvoke", "workbench/workspace"]);

const problems = [];

for (const file of walk(src).filter((f) => /\.ts$/.test(f))) {
  const from = area(file);
  const text = readFileSync(file, "utf8");
  // Static imports and re-exports at a line's start, and a dynamic import("./…") anywhere on a line.
  const specifiers = [...text.matchAll(/^\s*(?:import|export)[^"']*["'](\.[^"']+)["']/gm), ...text.matchAll(/\bimport\(\s*["'](\.[^"']+)["']\s*\)/g)];
  for (const m of specifiers) {
    const target = resolve(dirname(file), m[1]);
    const to = area(target);
    const rel = relative(src, target).split(sep).join("/");
    const ok = from.startsWith("builtin/")
      ? to === from || to === "lib" || to === "extensions" || rel === "workbench/dom"
      : from === "lib"
        ? to === "lib" || rel === "extensions/api"
        : from === "workbench"
          ? (to === "lib" || to === "extensions" || to === "workbench") || /\.test\.ts$/.test(file)
          : from === "extensions"
            ? to === "lib" || to === "extensions" || rel === "workbench/dom"
            : from === "headless"
              ? to === "lib" || to === "extensions" || to === "headless" || /\.test\.ts$/.test(file) || HEADLESS_WORKBENCH.has(rel) || (HEADLESS_API.has(rel))
              : true;
    if (!ok) problems.push(`${relative(src, file).split(sep).join("/")}: imports ${rel} (${from} → ${to})`);
  }
}
if (problems.length) {
  console.error(`Module boundary violations:\n  ${[...new Set(problems)].join("\n  ")}`);
  process.exit(1);
}
console.log("module boundaries ok");
