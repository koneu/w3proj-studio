// Makes target/pools/pools.w3x for the question what the World Editor's random objects (Cycle Random Groups: a creep of a
// level YYU, a building YYB, an item of a class and level Y?I, with an equipment type and tag: Z.I) draw from: do the
// pools hold the map's own object data, and which of its fields do they honour (features.md "Cycle Random Groups'
// pools"). flat.w3x with custom objects whose models tell them apart, and four random groups, each placed 24 times (group 1: 48):
// Rows 176 apart, a blank row between groups, group 0 from y -2816 (group 1 has 48, the others 24 placed objects).
// - group 0, a unit position of YYUD (a creep of level 20: the game has none above 11): n000 (base ngno, a creep, level
//   20, Infernal), n001 (base hfoo, race human, level 20, Pit Lord);
// - group 1, a building position of YYB/: n002 (base nmer, a neutral building, Infernal), n003 (base hbar, a human
//   building, Pit Lord);
// - group 2, an item position of YiI8 (a permanent item of level 8; the game has none): I000 (base rat6, level 8,
//   Battle Standard), I001 (the same with Include As Random Choice off, Glyph), I002 (Treasure Chest, equipment Head,
//   tag Droppable);
// - group 3, an item position of the filtered id for level 8, Permanent, Head, Droppable (0x5a41491d);
// - group 4, YiI2 (the game's permanent items of level 2), group 5, YYI/ (any item).
//
// --round 2 makes pools2.w3x instead: group 0 YYB/ placed 192 times (16 by 12) with the buildings n002 (base nmer,
// Infernal), n003 (base hbar, a human building, Pit Lord) and n004 (base nmer with Neutral Building - Shows Minimap Icon
// off, Abomination); group 1 YiI7 placed 24 times with I006 (base rat6, level 7, Include As Random Choice off; the game
// has no permanent item of level 7). A model that is drawn tells the object is in the pool.
// --round 3 makes pools3.w3x: three groups of 12 items, YiI9 (nothing has level 9), YiI8 and YlI8 (an artifact of level 8),
// with I007 (base rat6, level 8, class Artifact) the only item of level 8 in the map.
// --round 4 makes pools4.w3x: items J000 to J006 of rat6 (permanent, level 2) each with one field changed (see the code),
// in groups YiI2 (96 placed, 16 by 6), YiI3 and YjI2 (24 each).
//
//   node tests/fixtures/we-specs/make-pools.mjs <w3proj cli> <game folder> [--out DIR] [--allow-stale] [--round 2|3|4]
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const [cli, game] = argv.slice(0, 2).map((p) => (p ? resolve(p) : p));
if (!game) { console.error("usage: make-pools.mjs <w3proj cli> <game folder> [--out DIR]"); process.exit(2); }
requireFresh(cli, "cli");
let out = resolve(here, "..", "..", "..", "target", "pools");
let round = 1;
for (let i = 2; i < argv.length; i++) {
  if (argv[i] === "--out") out = resolve(argv[++i]);
  else if (argv[i] === "--round") round = Number(argv[++i]);
  else if (argv[i] !== "--allow-stale") throw new Error(`unknown argument ${argv[i]}`);
}
const run = (...args) => {
  const r = spawnSync(cli, args, { encoding: "utf8", env: { ...process.env, W3PROJ_GAME: game } });
  if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
};
const file = (custom) => JSON.stringify({ format: "w3proj.objects/1", version: 3, original: [], custom }, null, 2);
const str = (field, value) => ({ field, type: "string", value });
const int = (field, value) => ({ field, type: "int", value });
const scratch = mkdtempSync(join(tmpdir(), "we-pools-"));
try {
  const dir = join(scratch, "map");
  run("unpack", join(here, "flat.w3x"), dir);
  if (existsSync(join(dir, "map", "terrain", "terrain.json"))) run("terrain", "merge", dir);
  const m = (name) => join(dir, "map", name);
  const model = (path) => str("umdl", path);
  writeFileSync(m("war3map.w3u.json"), file([
    { base: "ngno", id: "n000", mods: [int("ulev", 20)] },
    { base: "hfoo", id: "n001", mods: [int("ulev", 20)] },
    { base: "nmer", id: "n002", mods: [] },
    { base: "hbar", id: "n003", mods: [] },
  ]));
  writeFileSync(m("war3mapSkin.w3u.json"), file([
    { base: "ngno", id: "n000", mods: [model("Units\\Demon\\Infernal\\Infernal.mdx")] },
    { base: "hfoo", id: "n001", mods: [model("Units\\Demon\\Pitlord\\Pitlord.mdx")] },
    { base: "nmer", id: "n002", mods: [model("Units\\Demon\\Infernal\\Infernal.mdx")] },
    { base: "hbar", id: "n003", mods: [model("Units\\Demon\\Pitlord\\Pitlord.mdx")] },
  ]));
  // Level 8 permanent items of rat6, each with a model of its own: I000 plain, I001 Include As Random Choice off, I002
  // equipment Head and tag Droppable, I003 tag Droppable alone, I004 Head alone, I005 Head, Droppable and Include off.
  const items = [
    ["I000", [], "BattleStandard\\BattleStandard"], ["I001", [int("iprn", 0)], "Glyph\\Glyph"],
    ["I002", [str("iequ", "Head"), str("itag", "Droppable")], "TreasureChest\\treasurechest"], ["I003", [str("itag", "Droppable")], "BundleofGifts\\BundleofGifts"],
    ["I004", [str("iequ", "Head")], "BundleofLumber\\BundleofLumber"], ["I005", [int("iprn", 0), str("iequ", "Head"), str("itag", "Droppable")], "CrystalShard\\CrystalShard"],
  ];
  writeFileSync(m("war3map.w3t.json"), file(items.map(([id, mods]) => ({ base: "rat6", id, mods: [int("ilev", 8), ...mods] }))));
  writeFileSync(m("war3mapSkin.w3t.json"), file(items.map(([id, , mdx]) => ({ base: "rat6", id, mods: [str("ifil", `Objects\\InventoryItems\\${mdx}.mdx`)] }))));
  if (round === 4) {
    // Seven items of rat6 (permanent, level 2), each changed in one field: J000 nothing (Battle Standard), J001 Include As
    // Random Choice off (Glyph), J002 equipment Head (Bundle of Lumber), J003 tag Droppable (Bundle of Gifts), J004 both
    // (Crystal Shard), J005 level 3 (Pot of Gold), J006 class Charged (Horn of Cenarius).
    const js = [["J000", [], "BattleStandard\\BattleStandard"], ["J001", [int("iprn", 0)], "Glyph\\Glyph"], ["J002", [str("iequ", "Head")], "BundleofLumber\\BundleofLumber"],
      ["J003", [str("itag", "Droppable")], "BundleofGifts\\BundleofGifts"], ["J004", [str("iequ", "Head"), str("itag", "Droppable")], "CrystalShard\\CrystalShard"],
      ["J005", [int("ilev", 3)], "PotofGold\\PotofGold"], ["J006", [str("icla", "Charged")], "HornOfCenarius\\HornOfCenarius"]];
    writeFileSync(m("war3map.w3t.json"), file(js.map(([id, mods]) => ({ base: "rat6", id, mods }))));
    writeFileSync(m("war3mapSkin.w3t.json"), file(js.map(([id, , mdx]) => ({ base: "rat6", id, mods: [str("ifil", `Objects\\InventoryItems\\${mdx}.mdx`)] }))));
  }
  if (round === 3) {
    writeFileSync(m("war3map.w3t.json"), file([{ base: "rat6", id: "I007", mods: [int("ilev", 8), str("icla", "Artifact")] }]));
    writeFileSync(m("war3mapSkin.w3t.json"), file([{ base: "rat6", id: "I007", mods: [str("ifil", "Objects\\InventoryItems\\Glyph\\Glyph.mdx")] }]));
  }
  if (round === 2) {
    writeFileSync(m("war3map.w3u.json"), file([
      { base: "nmer", id: "n002", mods: [] }, { base: "hbar", id: "n003", mods: [] }, { base: "nmer", id: "n004", mods: [int("unbm", 0)] },
    ]));
    writeFileSync(m("war3mapSkin.w3u.json"), file([
      { base: "nmer", id: "n002", mods: [model("Units\\Demon\\Infernal\\Infernal.mdx")] }, { base: "hbar", id: "n003", mods: [model("Units\\Demon\\Pitlord\\Pitlord.mdx")] },
      { base: "nmer", id: "n004", mods: [model("Units\\Undead\\Abomination\\Abomination.mdx")] },
    ]));
    writeFileSync(m("war3map.w3t.json"), file([{ base: "rat6", id: "I006", mods: [int("ilev", 7), int("iprn", 0)] }]));
    writeFileSync(m("war3mapSkin.w3t.json"), file([{ base: "rat6", id: "I006", mods: [str("ifil", "Objects\\InventoryItems\\Glyph\\Glyph.mdx")] }]));
  }
  const infoFile = m("war3map.w3i.json");
  const info = JSON.parse(readFileSync(infoFile, "utf8"));
  const table = (number, name, type, id) => ({ number, name, positions: [type], lines: [{ chance: 100, ids: [id] }] });
  info.unitTables = round === 4 ? [table(0, "Level 2", 2, "YiI2"), table(1, "Level 3", 2, "YiI3"), table(2, "Charged 2", 2, "YjI2")] : round === 3 ? [table(0, "None", 2, "YiI9"), table(1, "Permanent", 2, "YiI8"), table(2, "Artifact", 2, "YlI8")] : round === 2 ? [table(0, "Buildings", 1, "YYB/"), table(1, "Items", 2, "YiI7")] : [table(0, "Creeps", 0, "YYUD"), table(1, "Buildings", 1, "YYB/"), table(2, "Items", 2, "YiI8"), table(3, "Filtered", 2, "0x5a41491d"), table(4, "Game items", 2, "YiI2"), table(5, "Any item", 2, "YYI/")];
  writeFileSync(infoFile, JSON.stringify(info, null, 1));
  const unitsFile = m("war3mapUnits.doo.json");
  const doo = JSON.parse(readFileSync(unitsFile, "utf8"));
  const template = doo.units.find((u) => u.id === "sloc") ?? doo.units[0];
  const ids = round === 4 ? ["iDNR", "iDNR", "iDNR"] : round === 3 ? ["iDNR", "iDNR", "iDNR"] : round === 2 ? ["bDNR", "iDNR"] : ["uDNR", "bDNR", "iDNR", "iDNR", "iDNR", "iDNR"];
  let n = 0;
  // Rows of six, 256 apart, a gap of one row between the groups: group g starts at the row `row`.
  let row = 0;
  for (let group = 0; group < ids.length; group++) {
    const count = round === 4 ? [96, 24, 24][group] : round === 3 ? 12 : round === 2 ? [192, 24][group] : group === 1 ? 48 : 24;
    const wide = (round === 2 || round === 4) && group === 0;
    for (let i = 0; i < count; i++) {
      const placed = {
        ...template, id: ids[group], skinId: ids[group], player: 0,
        position: wide ? [(i % 16 - 7.5) * 130, Math.floor(i / 16) * 130 - 900, 0] : [(i % 6 - 2.5) * 176, (row + Math.floor(i / 6) - 16) * 176 + (round === 2 ? 3600 : round === 3 ? 1500 : round === 4 ? 3300 : 0), 0],
        hp: -1, mana: -1, level: 1, gold: 12500, targetAcquisition: -1, randomType: 1, randomGroup: group, randomPosition: 0, editorId: ++n + 10, trailer: [0, 0],
      };
      delete placed.randomLevel;
      delete placed.randomClass;
      doo.units.push(placed);
    }
    row += wide ? 0 : count / 6 + 1;
  }
  // The custom objects themselves, to see their models: the units at x -1400, the items at x 1400, 300 apart from y -450.
  (round === 4 ? ["J000", "J001", "J002", "J003", "J004", "J005", "J006"] : round >= 2 ? [] : ["n000", "n001", "n002", "n003", "I000", "I001", "I002", "I003", "I004", "I005"]).forEach((id, i) => {
    const item = id.startsWith("I");
    doo.units.push({ ...template, id, skinId: id, position: [item ? 1400 : -1400, (item && round !== 4 ? i - 4 : i) * 300 - (round === 4 ? 900 : 750), 0], player: 0, hp: -1, mana: -1, level: 1, gold: 12500, targetAcquisition: -1, editorId: 200 + i, trailer: [0, 0] });
  });
  writeFileSync(unitsFile, JSON.stringify(doo, null, 1));
  mkdirSync(out, { recursive: true });
  run("pack", "--keep-objects", dir, "-o", join(out, round === 1 ? "pools.w3x" : `pools${round}.w3x`), "--force-stale");
  console.log(`made ${join(out, round === 1 ? "pools.w3x" : `pools${round}.w3x`)}`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
