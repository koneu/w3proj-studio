// Makes target/info-tint/<name>.w3x for the question which Neutral Hostile creeps the World Editor's Info Display tints
// navy (features.md "Info Display's navy tint"): flat.w3x with a grid of creeps. Maps: `all` = one creep of every
// 6th type of the game's creeps (race creeps, not heroes) of player 24 (Neutral Hostile); `p0` the same of player 0;
// `teams` = a footman of each owner 13, 20, 24, 25, 26, 27 and 0 and an ogre and a golem of 24 and 0; `vary` = a murloc
// of player 24 with the target acquisition -1, -2, 0, 200, 600, then -2 with an item set, with hp 50, of player 0 and of
// player 25 (the ones at -2 are navy with Info Display on). The ids come from the game's tables (`w3proj game slk`).
//
//   node tests/fixtures/we-specs/make-info-tint.mjs <w3proj cli> <game folder> [--out DIR] [--allow-stale] [--ids a,b,c] [--player N]
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { requireFresh } from "../../binfresh.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const [cli, game] = argv.slice(0, 2).map((p) => (p ? resolve(p) : p));
if (!game) { console.error("usage: make-info-tint.mjs <w3proj cli> <game folder> [--out DIR] [--ids a,b] [--player N]"); process.exit(2); }
requireFresh(cli, "cli");
let out = resolve(here, "..", "..", "..", "target", "info-tint");
let ids = null, player = 24;
for (let i = 2; i < argv.length; i++) {
  if (argv[i] === "--out") out = resolve(argv[++i]);
  else if (argv[i] === "--ids") ids = argv[++i].split(",");
  else if (argv[i] === "--player") player = Number(argv[++i]);
  else if (argv[i] !== "--allow-stale") throw new Error(`unknown argument ${argv[i]}`);
}
const run = (...args) => {
  const r = spawnSync(cli, args, { encoding: "utf8", env: { ...process.env, W3PROJ_GAME: game }, maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`w3proj ${args.join(" ")}: ${r.stderr}${r.stdout}`);
  return r.stdout;
};
const table = (path, cols) => new Map(run("game", "slk", "--col", cols, path).trim().split("\n").slice(1).map((l) => l.split("\t")).map((r) => [r[0], r]));

if (!ids) {
  const data = table("Units/unitData.slk", "unitID,race");
  const bal = table("Units/unitBalance.slk", "unitBalanceID,isbldg");
  const all = [...data.values()].filter((r) => r[1] === "creeps" && !/^[A-Z]/.test(r[0]) && bal.get(r[0])?.[1] === "0").map((r) => r[0]);
  ids = all.filter((_, i) => i % 6 === 0).slice(0, 48);
}
const scratch = mkdtempSync(join(tmpdir(), "we-info-tint-"));
try {
  const dir = join(scratch, "map");
  run("unpack", join(here, "flat.w3x"), dir);
  if (existsSync(join(dir, "map", "terrain", "terrain.json"))) run("terrain", "merge", dir);
  const file = join(dir, "map", "war3mapUnits.doo.json");
  const doo = JSON.parse(readFileSync(file, "utf8"));
  const unit = (id, x, y, more) => ({
    id, variation: 0, position: [x, y, 0], angle: 4.712389, scale: [1, 1, 1], skinId: id, preFlags: 4294967295, flags: 2,
    player, unknown1: 0, unknown2: 0, hp: -1, mana: -1, itemTable: -1, itemSets: [], gold: 0, targetAcquisition: -1,
    level: 1, strength: 0, agility: 0, intelligence: 0, inventory: [], abilities: [], randomType: 0, randomLevel: "010000",
    randomClass: 0, color: -1, waygate: -1, editorId: 0, trailer: [0, 0], extras: [], ...more,
  });
  doo.subversion = 11;
  mkdirSync(out, { recursive: true });
  const grid = (list, name) => {
    const cols = 8;
    doo.units = [unit("sloc", 0, -1600, { player: 0, targetAcquisition: 0, level: 0, editorId: 0 })];
    list.forEach(([id, more], i) => {
      doo.units.push(unit(id, ((i % cols) - (cols - 1) / 2) * 192, (Math.floor(i / cols) - 2) * 192, { editorId: i + 1, ...more }));
    });
    writeFileSync(file, JSON.stringify(doo, null, 1));
    run("pack", "--keep-objects", dir, "-o", join(out, name), "--force-stale");
    console.log(`made ${join(out, name)}`);
  };
  grid(ids.map((id) => [id, {}]), player === 24 ? "all.w3x" : `p${player}.w3x`);
  // teams.w3x: a footman of each owner 13 (Navy), 20 (Coal), 24 (Neutral Hostile), 25, 26, 27 and 0 (Red), then an
  // ogre (nogr) and a golem (ngst) of 24 and 0.
  grid([13, 20, 24, 25, 26, 27, 0].map((p) => ["hfoo", { player: p }]).concat([["nogr", { player: 24 }], ["nogr", { player: 0 }], ["ngst", { player: 24 }], ["ngst", { player: 0 }]]), "teams.w3x");
  // vary.w3x: one murloc (nmrl) of player 24 each with a differing target acquisition: -1 (type's own), -2 (camp),
  // 0, 200, 600, then -2 again with an item set, with hp 50, of player 0 (Red), of player 25.
  grid([
    ["nmrl", { targetAcquisition: -1 }], ["nmrl", { targetAcquisition: -2 }], ["nmrl", { targetAcquisition: 0 }],
    ["nmrl", { targetAcquisition: 200 }], ["nmrl", { targetAcquisition: 600 }],
    ["nmrl", { targetAcquisition: -2, itemSets: [[{ id: "rat6", chance: 100 }]] }], ["nmrl", { targetAcquisition: -2, hp: 50 }],
    ["nmrl", { targetAcquisition: -2, player: 0 }], ["nmrl", { targetAcquisition: -2, player: 25 }],
  ], "vary.w3x");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
