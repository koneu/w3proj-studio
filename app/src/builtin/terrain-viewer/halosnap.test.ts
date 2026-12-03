import assert from "node:assert/strict";
import { test } from "node:test";
import type { W3Api } from "../../extensions/api";
import { haloSnaps, readHaloSnaps, type HaloRect } from "./halosnap";
import type { PathSize } from "./doodadgrid";
import type { OpenRulesIo } from "./openrules";
import type { Placed } from "./objects";
import type { PathingData } from "./pathmap";
import type { Skin } from "./objects";

// Two subterrains side by side on a canvas whose corner (0, 0) is at world (-512, -512): west holds corners 0–3, east 4–7.
const OFFSET: [number, number] = [-512, -512];
const subs: HaloRect[] = [{ name: "west", folder: "west", x: 0, y: 0, w: 4, h: 8 }, { name: "east", folder: "east", x: 4, y: 0, w: 4, h: 8 }];
const SQUARE: PathSize = { width: 2, height: 2, mixed: false };
const doodad = (id: string, x: number, y: number, editorId = 1): Placed => ({ id, variation: 0, position: [x, y, 0], angle: 0, scale: [1, 1, 1], editorId } as unknown as Placed);
// The seam is at world x = 0 (corner 4); east's halo reaches corner 2, x = -256.

test("a doodad in the neighbour's halo that snaps is listed with its place and where it goes; the rest isn't", () => {
  const lists = new Map<string, Placed[]>([
    // West: off the grid and in east's halo (corner x 3.4); on the grid in the halo; off the grid far from the seam.
    ["west", [doodad("LTbr", -40, 10, 11), doodad("LTbr", -32, 32, 12), doodad("LTbr", -440, 10, 13)]],
    ["east", []],
  ]);
  const found = haloSnaps(subs, OFFSET, lists, () => SQUARE);
  assert.equal(found.length, 1, JSON.stringify(found));
  const d = found[0];
  assert.deepEqual([d.subterrain, d.halos, d.editorId, d.index], ["west", ["east"], 11, 0]);
  assert.deepEqual(d.from, [-40, 10]);
  assert.deepEqual(d.to, [-32, 32], "a 2×2 texture goes to 64n + 32");
  assert.equal(d.crosses, null);
});

test("a version-13 doodad is listed with its creation number from trailer[0], not its unset editorId", () => {
  const v13 = { ...doodad("LTbr", -40, 10, 0xffffffff), trailer: [21, 0, 0] } as unknown as Placed;
  const found = haloSnaps(subs, OFFSET, new Map([["west", [v13]], ["east", []]]), () => SQUARE);
  assert.deepEqual(found.map((d) => d.editorId), [21]);
});

test("control: with no pathing size the doodad stays, and a doodad on its grid stays", () => {
  const lists = new Map<string, Placed[]>([["west", [doodad("ATtr", -40, 10)]], ["east", [doodad("LTbr", -32, 32)]]]);
  assert.deepEqual(haloSnaps(subs, OFFSET, lists, () => null), []);
  assert.deepEqual(haloSnaps(subs, OFFSET, lists, (id) => (id === "LTbr" ? SQUARE : null)), []);
});

test("a snap that carries the doodad over the seam says which subterrain gets it", () => {
  const four: PathSize = { width: 4, height: 4, mixed: false };
  const lists = new Map<string, Placed[]>([["west", [doodad("LTbr", -20, 40)]], ["east", []]]);
  const [d] = haloSnaps(subs, OFFSET, lists, () => four);
  assert.deepEqual(d.to, [0, 64], "a 4×4 texture goes to 64n");
  assert.equal(d.crosses, "east", "x 0 is corner 4, east's");
  assert.equal(haloSnaps(subs, OFFSET, lists, () => SQUARE)[0].crosses, null, "control: a 2×2 one stays in west");
});

/** A project of files on a fake workspace, for readHaloSnaps. */
function project(files: Record<string, string>): W3Api {
  return {
    workspace: {
      project: () => ({ root: "/p" }),
      files: () => Object.keys(files).map((path) => ({ path, size: 1, modified: 1 })),
      readText: async (p: string) => { if (p in files) return files[p]; throw new Error(`${p}: not found (os error 2)`); },
    },
  } as unknown as W3Api;
}
const layout = JSON.stringify({ offset: OFFSET, subterrains: subs });
const io: OpenRulesIo = {
  objects: async () => ({ skins: new Map([["LTbr", { kind: "w3d" } as unknown as Skin]]), bases: new Map(), unread: [] }),
  pathing: async () => ({
    placedTex: (id: string) => (id === "LTbr" ? { path: "PathTextures\\x.tga" } : null),
    placedImage: async () => ({ image: { width: 2, height: 2, rgba: new Uint8Array(16).fill(255) } }),
  } as unknown as PathingData),
};
const doo = (list: Placed[]) => JSON.stringify({ doodads: list });

test("readHaloSnaps reads the subterrains' doodad files as stored; switched off or flat, nothing", async () => {
  const w3 = project({ "map/terrain/terrain.json": layout, "map/terrain/west/doodads.json": doo([doodad("LTbr", -40, 10, 11), doodad("ATtr", -40, 10, 12)]), "map/terrain/east/doodads.json": doo([]) });
  const found = await readHaloSnaps(w3, true, io);
  assert.deepEqual(found?.map((d) => [d.id, d.editorId, d.folder]), [["LTbr", 11, "west"]]);
  assert.equal(await readHaloSnaps(w3, false, io), null, "Snap Doodads on Load off");
  assert.equal(await readHaloSnaps(project({ "map/war3map.doo.json": doo([]) }), true, io), null, "a flat project");
});

test("a doodad file that is there but can't be read throws; a missing one is no doodads", async () => {
  const base = { "map/terrain/terrain.json": layout, "map/terrain/east/doodads.json": doo([]) };
  await assert.rejects(readHaloSnaps(project({ ...base, "map/terrain/west/doodads.json": "{ not json" }), true, io), /west\/doodads\.json can't be read/);
  assert.deepEqual(await readHaloSnaps(project(base), true, io), []);
});
