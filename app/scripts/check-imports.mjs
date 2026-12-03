// Keeps the module boundaries: a built-in extension may import its own files,
// src/lib (shared code), src/extensions (the API and service contracts) and
// workbench/dom — never another extension's files (use w3.services instead),
// lib may not import extensions or the workbench, the workbench itself (tests aside) knows no built-in extension,
// and the extension API files import only lib, each other and workbench/dom.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const src = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
const area = (file) => {
  const [top, name] = relative(src, file).split(sep);
  return top === "builtin" ? `builtin/${name}` : top;
};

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
            : true;
    if (!ok) problems.push(`${relative(src, file).split(sep).join("/")}: imports ${rel} (${from} → ${to})`);
  }
}
if (problems.length) {
  console.error(`Module boundary violations:\n  ${[...new Set(problems)].join("\n  ")}`);
  process.exit(1);
}
console.log("module boundaries ok");
