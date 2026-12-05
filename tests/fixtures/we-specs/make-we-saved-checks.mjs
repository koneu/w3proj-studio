// Inputs for tests/we-compare/we-saved-checks.json: maps the release CLI writes in ways only a World Editor can judge, into
// <repo>/target/we-saved-checks/ (flat.w3x, the editor's own new 64x64 Lordaeron Summer map, and one map of the main
// checkout's smoketest maps; nothing of them goes into the repo).
//   node tests/fixtures/we-specs/make-we-saved-checks.mjs <w3proj cli> <game folder>
//   attrs.w3x           flat.w3x unpacked and packed with `--attributes` (unencrypted (listfile) and (attributes))
//   hash32768.w3x       flat.w3x unpacked, w3proj.toml's [archive] hash_table_size set to 32768 (what a World Editor save
//                       often has; flat.w3x itself has 64), packed: the archive's hash table has 32768 slots (checked here)
//   prereforged-v8.w3x  flat.w3x as a pre-Reforged editor saves it: w3i editorVersion 6059, three trees, a lamp post and
//                       a footman, war3map.doo version 8 and war3mapUnits.doo version 8 / subversion 11, both without
//                       skin ids (the editor tells their layout by editorVersion)
//   prereforged-v7.w3x  the same with war3map.doo version 7 (no item tables, item sets or skin ids)
//   nowts-trigstr.w3x   flat.w3x without war3map.wts, its map name, author, description, suggested players, loading
//                       screen and prologue texts TRIGSTR_003 to _012, none with a string
//   doo-v8-snap.w3x     flat.w3x with war3map.doo version 8 with skin ids holding one LTbr at 256,256, scale 1, angle 0
//                       (app-smoke resizeDooV13's doodad, which Studio's Map Size moved to 288,288)
//   jass-helper.w3x     smoketest_maps "Firebrand Exarchate Race" (a plain JASS map: its one vJass trigger, Damage Engine,
//                       is disabled) with a war3mapExtra.txt of EnableJassHelper=true, EnableJassHelperVJass=false;
//                       jass-helper-opt.w3x with EnableJassHelperOptimizer=true too, jass-helper-vjass.w3x and
//                       jass-helper-vjass-opt.w3x the same with vJass on (no EnableJassHelperVJass line)
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, openSync, readSync, closeSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";
import { mainCheckout } from "../../gamepath.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");
const [cli, game] = process.argv.slice(2, 4).map((p) => (p ? resolve(p) : p));
if (!game) { console.error("usage: make-we-saved-checks.mjs <w3proj cli> <game folder>"); process.exit(2); }
requireFresh(cli, "cli"); // refuses a stale binary (--allow-stale / W3_ALLOW_STALE=1 overrides)
const env = { ...process.env, W3PROJ_GAME: game };
const run = (...args) => {
  const r = spawnSync(cli, args, { env, encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout;
};
const edit = (project, file, change) => {
  const path = join(project, "map", file);
  const doc = JSON.parse(readFileSync(path, "utf8"));
  change(doc);
  writeFileSync(path, JSON.stringify(doc, null, 2));
};

/** The hash table's slot count of an MPQ: the header (at a 512-byte boundary, "MPQ\x1a") holds it at +0x18. */
function hashTableSize(file) {
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(32);
    for (let at = 0; at < 1 << 24; at += 512) {
      if (readSync(fd, head, 0, 32, at) < 32) break;
      if (head.toString("latin1", 0, 4) === "MPQ\x1a") return head.readUInt32LE(0x18);
    }
  } finally {
    closeSync(fd);
  }
  throw new Error(`${file}: no MPQ header`);
}

const doodad = (id, x, y, more = {}) => ({
  id, variation: 0, position: [x, y, 0], angle: (270 * Math.PI) / 180, scale: [1, 1, 1], skinId: id,
  preFlags: 4294967295, flags: 2, life: 100, itemTable: -1, itemSets: [], editorId: 4294967295, trailer: [0, 0, 0], extras: [], ...more,
});
const unit = (id, x, y, more) => ({
  id, variation: 0, position: [x, y, 0], angle: 4.712389, scale: [1, 1, 1], skinId: id, preFlags: 4294967295, flags: 2,
  player: 0, unknown1: 0, unknown2: 0, hp: -1, mana: -1, itemTable: -1, itemSets: [], gold: 0, targetAcquisition: -1,
  level: 1, strength: 0, agility: 0, intelligence: 0, inventory: [], abilities: [], randomType: 0, randomLevel: "010000",
  randomClass: 0, color: -1, waygate: -1, editorId: 0, trailer: [0, 0], extras: [], ...more,
});
/** A placement file's layout as an older editor wrote it: `version`, `subversion` (units), no skin ids, no 3.0 fields. */
const oldLayout = (key, version, subversion) => (doc) => {
  doc.version = version;
  if (subversion !== undefined) doc.subversion = subversion;
  if (version === 8) doc.skinIds = false; else delete doc.skinIds;
  for (const e of doc[key]) {
    for (const k of ["skinId", "preFlags", "trailer", "extras"]) delete e[k];
    if (key === "doodads" && version === 7) for (const k of ["itemTable", "itemSets"]) delete e[k];
  }
};
/** flat.w3x's objects for the pre-Reforged maps: three trees and a lamp post, the start location and a footman. */
const preReforgedObjects = (project) => {
  edit(project, "war3map.doo.json", (doc) => {
    // An older layout's editorId is the creation number (0, 1, …), which the upgrade to version 13 moves to trailer[0].
    doc.doodads = [doodad("LTlt", -512, 512), doodad("LTlt", -384, 512, { variation: 3 }), doodad("LTlt", -256, 512, { scale: [1.1, 1.1, 1.1] }), doodad("LOlp", 288, 544)]
      .map((d, k) => ({ ...d, editorId: k }));
  });
  edit(project, "war3mapUnits.doo.json", (doc) => {
    const start = doc.units.find((u) => u.id === "sloc");
    if (!start) throw new Error("flat.w3x has no start location");
    doc.subversion = 11;
    // Subversion 11 (item tables, hero attributes): the start location again with all its fields.
    doc.units = [unit("sloc", start.position[0], start.position[1], { targetAcquisition: 0, level: 0, editorId: 0 }), unit("hfoo", 0, 0, { editorId: 1 })];
  });
  // war3map.w3i as World Editor 1.31 wrote it: version 25 (no game version, script type, modes, fog, water, zooms or
  // HUD skins; the layout MatrixPCDefense_v4.3 has), editorVersion 6059. With flat.w3x's version 39 under 6059 the
  // editor's open grew past its 20 GB memory cap (2026-12-05).
  edit(project, "war3map.w3i.json", (w3i) => {
    w3i.version = 25;
    w3i.editorVersion = 6059;
    for (const k of ["cameraZoom", "gameDataVersion", "gameVersion", "playerHudSkins", "scriptType", "supportedModes", "terrainFog", "water"]) delete w3i[k];
    for (const p of w3i.players) for (const k of ["enemyHigh", "enemyLow", "hudSkin"]) delete p[k];
  });
  // Files only Reforged's editor writes.
  for (const f of ["war3map.w3l.json", "war3map.w3grp"]) rmSync(join(project, "map", f), { force: true });
  // A pre-Reforged editor wrote war3map.w3e version 11 (flat.w3x's is 12).
  const w3e = join(project, "map", "war3map.w3e.txt");
  writeFileSync(w3e, readFileSync(w3e, "utf8").replace(/^W3E version 12\n/, "W3E version 11\n"));
};

const final = join(repo, "target", "we-saved-checks");
const out = `${final}.new`;
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const flat = join(out, "flat");
run("unpack", join(here, "flat.w3x"), flat, "--game", game);
// An unpack writes the terrain and placed objects split (map/terrain/); this script edits them as single files.
if (existsSync(join(flat, "map", "terrain", "terrain.json"))) run("terrain", "merge", flat);
const copy = (name) => { const dir = join(out, name); cpSync(flat, dir, { recursive: true }); return dir; };
const pack = (dir, name, ...more) => run("pack", "--keep-objects", "--keep-script", dir, "-o", join(out, name), "--force-stale", ...more);

pack(copy("attrs"), "attrs.w3x", "--attributes");

const hash = copy("hash");
const toml = join(hash, "w3proj.toml");
const text = readFileSync(toml, "utf8");
if (!/^hash_table_size = \d+$/m.test(text)) throw new Error("flat.w3x's unpack wrote no hash_table_size");
writeFileSync(toml, text.replace(/^hash_table_size = \d+$/m, "hash_table_size = 32768"));
pack(hash, "hash32768.w3x");
if (hashTableSize(join(out, "hash32768.w3x")) !== 32768) throw new Error(`hash32768.w3x has ${hashTableSize(join(out, "hash32768.w3x"))} hash slots, not 32768`);

const v8 = copy("prereforged-v8");
preReforgedObjects(v8);
edit(v8, "war3map.doo.json", oldLayout("doodads", 8));
edit(v8, "war3mapUnits.doo.json", oldLayout("units", 8, 11));
pack(v8, "prereforged-v8.w3x");
const v7 = copy("prereforged-v7");
preReforgedObjects(v7);
edit(v7, "war3map.doo.json", oldLayout("doodads", 7));
edit(v7, "war3mapUnits.doo.json", oldLayout("units", 8, 11));
pack(v7, "prereforged-v7.w3x");

// nowts-trigstr.w3x: no war3map.wts, and the w3i's map name, author, description, suggested players, loading screen and
// prologue texts all TRIGSTR_ references that have no string (the player's and force's names already are).
const nowts = copy("nowts");
rmSync(join(nowts, "map", "war3map.wts"));
edit(nowts, "war3map.w3i.json", (w3i) => {
  let n = 3;
  const ref = () => `TRIGSTR_${String(n++).padStart(3, "0")}`;
  for (const k of ["name", "author", "description", "suggestedPlayers"]) w3i[k] = ref();
  for (const k of ["text", "title", "subtitle"]) w3i.loadingScreen[k] = ref();
  for (const k of ["text", "title", "subtitle"]) w3i.prologue[k] = ref();
});
pack(nowts, "nowts-trigstr.w3x", "--keep-unused-strings");

const snap = copy("snap");
edit(snap, "war3map.doo.json", (doc) => {
  Object.assign(doc, { version: 8, skinIds: true, doodads: [{ id: "LTbr", variation: 0, position: [256, 256, 0], angle: 0, scale: [1, 1, 1], skinId: "LTbr", flags: 2, life: 100, itemTable: -1, itemSets: [], editorId: 7 }] });
});
pack(snap, "doo-v8-snap.w3x");

const firebrand = join(mainCheckout(), "smoketest_maps", "new(er)_maps", "Firebrand Exarchate Race.w3x");
if (existsSync(firebrand)) {
  const jh = join(out, "jass-helper");
  run("unpack", firebrand, jh, "--game", game);
  // The JassHelper menu's switches in the editor's key order (lib/formats/mapextra.ts): vJass off or on (the default),
  // the optimizer off (the default) or on.
  for (const [name, keys] of [["jass-helper", ["EnableJassHelperVJass=false"]], ["jass-helper-opt", ["EnableJassHelperOptimizer=true", "EnableJassHelperVJass=false"]],
    ["jass-helper-vjass", []], ["jass-helper-vjass-opt", ["EnableJassHelperOptimizer=true"]]]) {
    writeFileSync(join(jh, "map", "war3mapExtra.txt"), ["[MapExtraInfo]", "EnableJassHelper=true", ...keys, ""].join("\n"));
    run("pack", "--keep-objects", "--keep-script", jh, "-o", join(out, `${name}.w3x`), "--allow-terrain-only-derived");
  }
  rmSync(jh, { recursive: true, force: true });
} else console.warn(`no ${firebrand}: jass-helper.w3x not made`);

for (const dir of ["flat", "attrs", "hash", "prereforged-v8", "prereforged-v7", "nowts", "snap"]) rmSync(join(out, dir), { recursive: true, force: true });
rmSync(final, { recursive: true, force: true });
renameSync(out, final);
console.log(`made ${final}`);
