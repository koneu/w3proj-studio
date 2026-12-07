// A partial load's derived files at the seam (docs/terrain-subterrains-spec.md, "Working on Part of the Map"): the
// doodads beyond the halo that reach into the open part (a large pathing texture, a long shadow) count, so the open
// part's pathing and the shadows come out as a full open's. writeDerived over a fake app; the backend's
// terrain_reach_doodads gives those doodads (crates/w3proj terrain_open.rs reach_doodads, tested there).

import assert from "node:assert/strict";
import { test } from "node:test";
import type { W3Api } from "../../extensions/api";
import { towerModel } from "../../lib/testhelpers/tower";
import type { Terrain } from "../../lib/terrain/w3e";
import { OPEN, partialMask, type OpenState } from "../../lib/terrain/openset";
import { newTerrain, type NewMapOptions } from "./newmap";
import { loadSkins, type Placed } from "./objects";
import { predictShadows } from "./shadowmap";
import { buildPathingMap } from "./pathmap";
import { writeDerived } from "./derive";

const SIZE = 33;
const flat = (): Terrain =>
  newTerrain({ width: SIZE - 1, height: SIZE - 1, tileset: "L", groundTiles: ["Ldrt"], cliffTiles: [], baseTile: "Ldrt", layer: 2, water: "none", noise: false, customTiles: false } as unknown as NewMapOptions);

function slk(rows: string[][]) {
  const out = ["ID;PWXL;N;E"];
  rows.forEach((row, y) => row.forEach((v, x) => { if (v !== "") out.push(`C;X${x + 1};Y${y + 1};K"${v}"`); }));
  return [...out, "E"].join("\r\n");
}

/** A white (blocks everything) uncompressed TGA of w × h pixels. */
function whiteTga(w: number, h: number): Uint8Array {
  const b = new Uint8Array(18 + w * h * 3).fill(255);
  b.fill(0, 0, 18);
  b[2] = 2; b[12] = w; b[14] = h; b[16] = 24; b[17] = 0x20;
  return b;
}

const BIG = "PathTextures\\40x40Test.tga";
const game: Record<string, string> = {
  "TerrainArt\\Terrain.slk": slk([["tileID", "walkable", "flyable", "buildable"], ["Ldrt", "1", "1", "1"]]),
  // A building-sized footprint (40 × 40 cells: 640 from its middle) that casts no shadow, and a tower that casts one.
  "Doodads\\Doodads.slk": slk([["doodID", "pathTex"], ["LBig", BIG], ["LTow", "_"]]),
  "Units\\DestructableData.slk": slk([["DestructableID", "pathTex", "walkable"]]),
  "TerrainArt\\Water.slk": slk([["waterID", "height"], ["LSha", "-0.7"]]),
  "Doodads\\DoodadSkins.txt": "[LBig]\nfile=Doodads\\Big\nshadow=0\n[LTow]\nfile=Doodads\\Tower\nshadow=1",
  "Units\\DestructableSkin.txt": "", "Units\\UnitSkin.txt": "", "Units\\ItemSkin.txt": "", "Units\\UnitData.slk": "ID;P\nE",
};
const TOWER = towerModel(0, 1000);
const read = async (p: string) => {
  if (p === BIG) return whiteTga(40, 40);
  if (/Tower\.mdx$/i.test(p)) return TOWER;
  throw new Error(`not found: ${p}`);
};

/** Columns 0–16 of corners open (a 16-tile-wide subterrain at the west), 17–18 the halo, the rest closed. */
const OPEN_STATE = {
  partial: true,
  mask: Array.from({ length: SIZE * SIZE }, (_, i) => (i % SIZE <= 16 ? "2" : i % SIZE <= 18 ? "1" : "0")).join(""),
} as unknown as OpenState;
/** World x and y of tile corner (x, y) of the test's terrain (newTerrain centres it on 0, 0). */
const OFFSET = [flat().offsetX, flat().offsetY];
const EDGE = 16 * 128;

const at = (id: string, x: number, y: number): Placed => ({ id, variation: 0, position: [OFFSET[0] + x, OFFSET[1] + y, 0], angle: 0, scale: [1, 1, 1], flags: 2 } as Placed);
// Beyond the halo (which ends at 18 tiles, 2304 from the west): the footprint 600 past the open edge reaches 40 back
// into it; the tower 900 past it throws its shadow south-west across the edge, to about tile (13, 12).
const far = [at("LBig", EDGE + 600, 12 * 128), at("LTow", EDGE + 900, 22 * 128)];
// The open part's own, which the load has; the tower in it stands in the far one's shadow and is deleted by the edit.
const near = [at("LBig", 4 * 128, 4 * 128)];
const deleted = at("LTow", 15.5 * 128, 14.5 * 128);

/** One save of an edit in the open part (the tower in the far one's shadow deleted): what writeDerived writes, over
 *  the same stored files. `partial`: with the closed subterrains closed, the backend giving `reach`. */
async function save(partial: boolean, reach: Placed[] | null, damaged?: string) {
  const skins = await loadSkins({ settings: { get: () => "sd-derive-reach" }, game: { readText: async (p: string) => game[p] ?? "" } } as unknown as W3Api);
  const terrain = flat();
  const settings: Record<string, unknown> = {
    "terrain.shadows.update": true, "terrain.pathing.regenerate": true, "terrain.minimap.regenerate": "never", "game.graphicsMode": "sd-derive-reach",
    "terrain.shadows.sunAzimuth": 45, "terrain.shadows.sunElevation": 30,
  };
  const all = [...near, ...far];
  const sun = { azimuth: 45, elevation: 30 };
  const storedShd = await predictShadows(terrain, [...all, deleted], skins, () => undefined, read, sun);
  const storedWpm = (await buildPathingMap({ game: { readText: async (p: string) => game[p] ?? "" }, workspace: { files: () => [], project: () => ({ root: "/p" }) } } as unknown as W3Api, terrain, all, read)).wpm;
  const writes = new Map<string, Uint8Array>(), errors: string[] = [], asked: unknown[] = [];
  const w3 = {
    settings: { get: (k: string) => settings[k] },
    game: { readText: async (p: string) => { if (p in game) return game[p]; throw new Error(`not found: ${p}`); } },
    workspace: {
      project: () => ({ root: "/p" }),
      files: () => [{ path: "map/war3map.shd" }, { path: "map/war3map.wpm" }, ...(damaged ? [{ path: `map/${damaged}.json` }] : [])],
      readText: async () => "{ half",
      readBytes: async (p: string) => (p === "map/war3map.shd" ? storedShd.slice() : p === "map/war3map.wpm" ? storedWpm.slice() : Promise.reject(new Error(`no ${p}`))),
      writeBytes: async (p: string, b: Uint8Array) => { writes.set(p, b); },
    },
    backend: {
      invoke: async (cmd: string, args: Record<string, unknown>) => {
        if (cmd === "terrain_reach_doodads") {
          asked.push(args);
          return reach && JSON.stringify({ format: "w3proj.doodads/1", doodads: reach, specials: [] });
        }
        return cmd === "derived_sources" ? {} : undefined;
      },
    },
    window: { showWarning: () => {}, showError: (m: string) => { errors.push(m); } },
  } as unknown as W3Api;
  // The load: a full one has every doodad, a partial one the open part's (and the halo's: none here).
  const loaded = partial ? near : all;
  await writeDerived(w3, {
    partial: partial ? partialMask(OPEN_STATE, SIZE, SIZE) : null,
    now: terrain, doodads: loaded, specials: [], baseTerrain: terrain, baseDoodads: [...loaded, deleted], units: null,
    skins, baseOf: () => undefined, read, filterPathing: () => {}, minimapStale: false,
  });
  if (!damaged) assert.deepEqual(errors, []);
  return { wpm: writes.get("map/war3map.wpm")!, shd: writes.get("map/war3map.shd") ?? storedShd, asked, errors, written: [...writes.keys()] };
}

test("pathing and shadows aren't written from object data that is there but can't be read; each says which file", async () => {
  for (const [name, left] of [["war3map.w3d", []], ["war3map.w3b", []], ["war3mapSkin.w3d", ["map/war3map.wpm"]], ["war3map.w3i", ["map/war3map.shd"]]] as const) {
    const r = await save(false, null, name);
    assert.deepEqual(r.written, [...left], name);
    const said = r.errors.filter((e) => e.includes(`${name} can't be read`));
    assert.equal(said.length, 2 - left.length, `${name}: ${r.errors.join(" | ")}`);
  }
  // Control: both are written where nothing is damaged.
  assert.deepEqual((await save(false, null)).written.sort(), ["map/war3map.shd", "map/war3map.wpm"]);
});

/** The pathing map's cells in the open part (tiles whose south-west corner is open). */
const openCells = (wpm: Uint8Array) => {
  const m = partialMask(OPEN_STATE, SIZE, SIZE)!, w = (SIZE - 1) * 4, out: number[] = [];
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) if (m.corners[(y >> 2) * SIZE + (x >> 2)] === OPEN) out.push(wpm[16 + y * w + x]);
  return out;
};

test("a partial load's pathing and shadows at the seam equal a full open's: doodads beyond the halo that reach in by footprint or shadow count", async () => {
  const full = await save(false, null);
  assert.deepEqual(full.asked, [], "a full open asks for nothing more");
  const part = await save(true, far);
  assert.deepEqual(openCells(part.wpm), openCells(full.wpm), "the open part's pathing");
  assert.deepEqual(part.shd, full.shd, "the shadows");
  // Asked once, as far as the far tower stands and its shadow reaches (900 + about 1750 would be more than needed).
  assert.equal(part.asked.length, 1);
  const { root, reach } = part.asked[0] as { root: string; reach: number };
  assert.ok(root === "/p" && reach >= 1750, `asked ${JSON.stringify(part.asked)}`);
  // The control: the load alone (as before) leaves the footprint's cells at the seam open, and takes the far tower's
  // shadow off where the deleted one's lay.
  const alone = await save(true, null);
  assert.notDeepEqual(openCells(alone.wpm), openCells(full.wpm), "control: the footprint reaching in is missing");
  const shadowOnly = await save(true, [far[1]]);
  assert.deepEqual(openCells(shadowOnly.wpm), openCells(alone.wpm), "the tower has no footprint");
  assert.notDeepEqual(shadowOnly.shd, alone.shd, "control: the tower's shadow is missing without it");
  assert.deepEqual(shadowOnly.shd, full.shd);
});

test("a partial load whose reaching doodads can't be read leaves pathing and shadows as they are, and says why", async () => {
  const errors: string[] = [], writes: string[] = [];
  const w3 = {
    settings: { get: (k: string) => ({ "terrain.shadows.update": true, "terrain.pathing.regenerate": true, "terrain.minimap.regenerate": "never" } as Record<string, unknown>)[k] },
    workspace: { project: () => ({ root: "/p" }), files: () => [], writeBytes: async (p: string) => { writes.push(p); } },
    backend: { invoke: async (cmd: string) => { if (cmd === "terrain_reach_doodads") throw new Error("map/terrain/b0/doodads.json can't be read"); return {}; } },
    window: { showWarning: () => {}, showError: (m: string) => { errors.push(m); } },
  } as unknown as W3Api;
  const t = flat();
  await writeDerived(w3, {
    partial: partialMask(OPEN_STATE, SIZE, SIZE), now: t, doodads: [], specials: [], baseTerrain: t, baseDoodads: [], units: null,
    skins: new Map(), baseOf: () => undefined, read, filterPathing: () => {}, minimapStale: false,
  });
  assert.deepEqual(writes, []);
  assert.match(errors.join(" "), /weren't updated.*b0\/doodads\.json can't be read/);
});
