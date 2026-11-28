// Inputs for the languages' string tables against the World Editor (tests/we-compare/locale-tables.json,
// docs/testing/saved-data-rules.md "Languages' string tables"): flat.w3x (the editor's own new 64x64 map) with a German
// and a French copy of its string table (`_Locales\deDE.w3mod\war3map.wts`, `_Locales\frFR.w3mod\war3map.wts`), into
// <repo>/target/locale-tables/ (not committed).
//
//   node tests/fixtures/we-specs/make-locale-tables.mjs <w3proj cli> <game folder> [--out DIR]
//
//   locale-tables-unlisted   war3map.imp names the French table, not the German one
//   locale-tables-listed     the same project packed with `w3proj pack --list-locale-tables`: the packed list names both
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const [cli, game] = argv.slice(0, 2).map((p) => (p ? resolve(p) : p));
if (!game) { console.error("usage: make-locale-tables.mjs <w3proj cli> <game folder> [--out DIR]"); process.exit(2); }
requireFresh(cli, "cli");
let out = resolve(here, "..", "..", "..", "target", "locale-tables");
for (let i = 2; i < argv.length; i++) {
  if (argv[i] === "--out") {
    if (argv[i + 1] === undefined) { console.error("--out needs a folder"); process.exit(2); }
    out = resolve(argv[++i]);
  } else if (argv[i] !== "--allow-stale") { console.error(`unknown argument ${argv[i]}`); process.exit(2); }
}

const run = (...args) => {
  const r = spawnSync(cli, args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
};

mkdirSync(out, { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), "we-specs-locale-tables-"));
try {
  const dir = join(scratch, "p");
  run("unpack", join(here, "flat.w3x"), dir, "--game", "none");
  const map = join(dir, "map");
  // Each language's table is the map's own with every text marked as that language's.
  const main = readFileSync(join(map, "war3map.wts"), "utf8");
  const table = (lang) => main.replace(/(\{\r?\n)([^\r\n}]*)/g, (_, open, text) => `${open}${lang} ${text}`);
  for (const lang of ["deDE", "frFR"]) {
    const file = join(map, "_Locales", `${lang}.w3mod`, "war3map.wts");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, table(lang));
  }
  const impFile = join(map, "war3map.imp.json");
  const imp = existsSync(impFile) ? JSON.parse(readFileSync(impFile, "utf8")) : { format: "w3proj.imports/1", version: 1, files: [] };
  imp.files.push({ flags: 21, path: "_Locales\\frFR.w3mod\\war3map.wts" });
  writeFileSync(impFile, JSON.stringify(imp, null, 2));
  const pack = (name, ...extra) => {
    run("pack", dir, "-o", join(out, `${name}.w3x`), "--keep-objects", "--keep-script", "--force-stale", "--game", "none", ...extra);
    console.log(join(out, `${name}.w3x`));
  };
  pack("locale-tables-unlisted");
  pack("locale-tables-listed", "--list-locale-tables");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
