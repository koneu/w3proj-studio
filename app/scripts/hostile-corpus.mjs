// Writes tests/fixtures/hostile/: the shared hostile-input corpus of the formats with a parser in TypeScript and one
// in Rust, and what reading each file gives (app/src/lib/testhelpers/hostilecorpus.ts says how). The TypeScript test
// lib/hostilecorpus.test.ts fails when the folder isn't what this writes; crates/w3proj/tests/hostile_corpus.rs holds
// the Rust parsers to the same expect.json files. Run it after changing the cases or a parser on purpose, then make
// the Rust test pass: a case it fails is a file the two sides read differently.
//
//   node scripts/hostile-corpus.mjs           writes the folder
//   node scripts/hostile-corpus.mjs --check   only says whether it is up to date (exit 1 if not)
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(app, "..");
const root = join(repo, "tests", "fixtures", "hostile");
const check = process.argv.includes("--check");

const tmpRoot = join(repo, "target", "hostile-corpus");
mkdirSync(tmpRoot, { recursive: true });
const tmp = mkdtempSync(join(tmpRoot, "run-"));
try {
  await build({
    entryPoints: [join(app, "src", "lib", "testhelpers", "hostilecorpus.ts")],
    bundle: true, format: "esm", platform: "node", outfile: join(tmp, "corpus.mjs"), logLevel: "warning",
  });
  const { corpusFiles } = await import(pathToFileURL(join(tmp, "corpus.mjs")).href);
  const files = corpusFiles(readFileSync(join(repo, "tests", "fixtures", "TriggerData.txt"), "utf8"));
  const formats = new Set([...files.keys()].map((p) => p.split("/")[0]));
  let stale = 0;
  for (const [path, bytes] of files) {
    const file = join(root, ...path.split("/"));
    if (existsSync(file) && Buffer.compare(readFileSync(file), Buffer.from(bytes)) === 0) continue;
    stale++;
    if (check) console.log(`differs: ${path}`);
    else { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, bytes); }
  }
  // Files of a format folder that the corpus no longer has (a case renamed or dropped), and folders of no format.
  if (existsSync(root)) {
    for (const dir of readdirSync(root, { withFileTypes: true })) {
      if (!dir.isDirectory()) continue;
      for (const name of readdirSync(join(root, dir.name))) {
        if (files.has(`${dir.name}/${name}`)) continue;
        stale++;
        if (check) console.log(`not in the corpus: ${dir.name}/${name}`);
        else rmSync(join(root, dir.name, name));
      }
      if (!formats.has(dir.name) && !check && readdirSync(join(root, dir.name)).length === 0) rmSync(join(root, dir.name), { recursive: true });
    }
  }
  console.log(`${files.size} files in ${formats.size} formats; ${stale} ${check ? "out of date" : "written or removed"}`);
  if (check && stale) process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
