// Editable placement files: war3map.doo (doodads, destructables) and
// war3mapUnits.doo (units, items), held as the format engine's JSON. They are
// saved back as JSON when the project unpacked them that way, else encoded to
// the raw file by the backend (`codec_write`).

import type { W3Api } from "../../extensions/api";
import { errorText } from "../../lib/oserror";
import { NEUTRAL_PASSIVE } from "../../lib/terrain/owner";
import { placedText, splitOwners } from "../../lib/terrain/owner";
import { allocateNumber, loadIdLayout, type IdLayout, type IssuedNumbers } from "../../lib/terrain/creationids";
import { doodadNumber } from "../../lib/terrain/dooversion";
import type { Placed } from "./objectskins";
import { requireMap } from "../../lib/formats/mapdoc";

/** First World Editor build whose version-8 placement files (war3map.doo, war3mapUnits.doo)
 *  carry skinId (Reforged 1.32; measured in World Editor: 6088 crashes with skinId, 6089 opens cleanly). */
export const REFORGED_SKIN_ID_EDITOR_VERSION = 6089;

const W3I_JSON = "map/war3map.w3i.json";
const W3I_RAW = "map/war3map.w3i";

const findProjectPath = (w3: W3Api, lower: string) =>
  w3.workspace.files().find((f) => f.path.toLowerCase() === lower)?.path ?? null;

class ProjectSwitchedError extends Error {}

async function readW3iReforged(w3: W3Api, read?: (path: string) => Promise<string | null>): Promise<boolean | null> {
  const root = w3.workspace.project?.()?.root;
  const checkProject = () => {
    if (w3.workspace.project?.()?.root !== root) {
      throw new ProjectSwitchedError("The project changed meanwhile; nothing was read.");
    }
  };
  const jsonPath = findProjectPath(w3, W3I_JSON);
  const rawPath = findProjectPath(w3, W3I_RAW);
  let text: string | null = null;
  if (jsonPath) {
    try {
      text = read ? await read(jsonPath) : await w3.workspace.readText(jsonPath);
    } catch (e) {
      checkProject();
      throw new Error(`war3map.w3i is there but can't be read (${errorText(e)}), so version 8 skinIds can't be told.`);
    }
    checkProject();
    if (text === null) throw new Error("war3map.w3i is there but can't be read, so version 8 skinIds can't be told.");
  } else if (rawPath) {
    try {
      text = root ? await w3.backend.invoke<string>("codec_decode", { root, path: rawPath }) : null;
    } catch (e) {
      checkProject();
      throw new Error(`war3map.w3i is there but can't be read (${errorText(e)}), so version 8 skinIds can't be told.`);
    }
    checkProject();
    if (text === null) throw new Error("war3map.w3i is there but can't be read, so version 8 skinIds can't be told.");
  } else if (read) {
    try {
      text = await read(W3I_JSON);
    } catch (e) {
      checkProject();
      throw new Error(`war3map.w3i can't be read (${errorText(e)}), so version 8 skinIds can't be told.`);
    }
    checkProject();
    if (text === null) return null;
  } else {
    return null;
  }
  let info: unknown;
  try {
    info = JSON.parse(text);
  } catch (e) {
    throw new Error(`war3map.w3i is there but can't be parsed (${errorText(e)}), so version 8 skinIds can't be told.`);
  }
  if (!info || typeof info !== "object" || Array.isArray(info)) {
    throw new Error("war3map.w3i is there but can't be read, so version 8 skinIds can't be told.");
  }
  const ev = (info as { editorVersion?: unknown }).editorVersion;
  if (typeof ev !== "number" || !Number.isSafeInteger(ev) || ev < 0 || ev > 0xffffffff) {
    throw new Error("war3map.w3i has no valid editorVersion, so version 8 skinIds can't be told.");
  }
  return ev >= REFORGED_SKIN_ID_EDITOR_VERSION;
}

const hasSkinId = (list: Placed[]) => list.some((e) => "skinId" in e);

/** Resolves `doc.skinIds` on version-8 placement docs: non-empty lists use the entries' own layout,
 *  and empty lists (including stale unpacked `.json` with `skinIds: true`) use `war3map.w3i`
 *  (false when pre-Reforged or absent; throws when `war3map.w3i` is present but unreadable). */
export async function resolveV8SkinIds(
  w3: W3Api,
  doc: Record<string, unknown>,
  list: Placed[],
  read?: (path: string) => Promise<string | null>,
): Promise<void> {
  if (Number(doc.version) !== 8) return;
  if (list.length > 0) {
    if (!hasSkinId(list)) doc.skinIds = false;
    return;
  }
  doc.skinIds = (await readW3iReforged(w3, read)) === true;
}

export interface PlacedFile {
  /** Archive name: war3map.doo or war3mapUnits.doo. */
  name: string;
  key: "doodads" | "units";
  /** The whole decoded document; `list` is its `key` array. */
  doc: Record<string, unknown>;
  list: Placed[];
  /** Kept as `map/<name>.json` in the project (else the raw file). */
  json: boolean;
  dirty: boolean;
  /** The numbers newEntry has handed out (editorId, a v13 doodad's first trailer value): entries made before any
   *  of them is put into `list` (a scatter fill makes them all, then inserts) still get one number each. One set for
   *  the file, a namespace of its own: a save may move the doodads' numbers from editorId into the trailer between two
   *  placements (dooversion.ts). */
  issued?: IssuedNumbers;
  /** The split terrain's subterrains and id ranges new numbers come from (lib/terrain/creationids.ts); null in a flat
   *  project. loadPlacedFile sets it; a file made without it numbers as a flat project's. */
  idLayout?: IdLayout | null;
  /** Set on a read-only load of an empty version-8 file when `war3map.w3i` couldn't be read; blocks `blankEntry`. */
  skinIdsError?: string;
}

/** The placement files that are in the project while an open terrain editor holds none of them (`doo`, `units` null): they
 *  couldn't be read when it opened. Its lists are empty then, which must not pass for a map without objects. */
export function unreadPlaced(w3: W3Api, doo: PlacedFile | null, units: PlacedFile | null): string[] {
  return ([[doo, "war3map.doo"], [units, "war3mapUnits.doo"]] as const).flatMap(([f, name]) => {
    const lower = `map/${name}`.toLowerCase();
    return !f && (findProjectPath(w3, lower) || findProjectPath(w3, `${lower}.json`)) ? [`${name} couldn't be read when the terrain editor opened`] : [];
  });
}

/** A placement file; null when the project has none. One that is there but can't be read throws, naming it. */
export async function loadPlacedFile(w3: W3Api, name: string, key: "doodads" | "units"): Promise<PlacedFile | null> {
  try {
    return await readPlacedFile(w3, name, key);
  } catch (e) {
    if (e instanceof ProjectSwitchedError || errorText(e).includes(name)) throw e;
    throw new Error(`${name} can't be read (${errorText(e)})`);
  }
}

async function readPlacedFile(w3: W3Api, name: string, key: "doodads" | "units"): Promise<PlacedFile | null> {
  const root = w3.workspace.project?.()?.root;
  const path = `map/${name}`;
  const jsonPath = findProjectPath(w3, `${path}.json`.toLowerCase());
  const rawPath = findProjectPath(w3, path.toLowerCase());
  let text: string, json: boolean;
  if (jsonPath) { text = await w3.workspace.readText(jsonPath); json = true; }
  else if (rawPath) { text = await w3.backend.invoke<string>("codec_decode", { root: root!, path: rawPath }); json = false; }
  else return null;
  // A split terrain's ranges: a terrain.json that can't be read stops the load (new objects would get flat numbers).
  const idLayout = await loadIdLayout(w3);
  if (w3.workspace.project?.()?.root !== root) throw new ProjectSwitchedError("The project changed meanwhile; nothing was loaded.");
  const doc = JSON.parse(text) as Record<string, unknown>;
  const list = (doc[key] ?? []) as Placed[];
  if (!Array.isArray(list)) throw new Error(`its ${key} aren't a list`);
  doc[key] = list;
  let skinIdsError: string | undefined;
  try {
    await resolveV8SkinIds(w3, doc, list);
  } catch (e) {
    if (e instanceof ProjectSwitchedError) throw e;
    if (w3.workspace.project?.()?.root !== root) throw new ProjectSwitchedError("The project changed meanwhile; nothing was loaded.");
    skinIdsError = errorText(e);
  }
  splitOwners(list);
  return skinIdsError ? { name, key, doc, list, json, dirty: false, idLayout, skinIdsError } : { name, key, doc, list, json, dirty: false, idLayout };
}

/** `text` is the file as taken earlier; without it the file is serialized now. */
export async function savePlacedFile(w3: W3Api, f: PlacedFile, text: string = placedText(f.doc)): Promise<void> {
  const root = requireMap(w3).root, path = `map/${f.name}`;
  if (f.json) {
    // Canonical formatting keeps diffs minimal (and validates by encoding).
    const canonical = await w3.backend.invoke<string>("codec_canonicalize", { root, path: `${path}.json`, text });
    await w3.workspace.writeText(`${path}.json`, canonical);
  } else {
    await w3.backend.invoke("codec_write", { root, path, text });
  }
  f.dirty = false;
}

type Entry = Placed & Record<string, unknown>;

// 0xFFFFFFFF marks an unset number (every v13 doodad's editorId; the number is the trailer's).
const UNSET = 0xffffffff;

/** An entry with the fields the file's version has (formats/doodads.json, units.json), for a file
 *  with nothing to copy: a new map has no doodads yet. */
function blankEntry(f: PlacedFile): Entry {
  if (f.skinIdsError) throw new Error(f.skinIdsError);
  const version = Number(f.doc.version), subversion = Number(f.doc.subversion);
  const skin = version >= 12 || (version === 8 && f.doc.skinIds === true && (f.list.length === 0 || hasSkinId(f.list)));
  const base = { id: "", variation: 0, position: [0, 0, 0], angle: 0, scale: [1, 1, 1] } as Entry;
  if (skin) base.skinId = "";
  if (version >= 12) base.preFlags = UNSET;
  base.flags = 2;
  const end = (trailer: number) => (version >= 12 ? { trailer: new Array<number>(trailer).fill(0), extras: [] } : {});
  if (f.key === "doodads") {
    Object.assign(base, { life: 100 }, version >= 8 ? { itemTable: -1, itemSets: [] } : {});
    return Object.assign(base, { editorId: version >= 13 ? UNSET : 0 }, end(version >= 13 ? 3 : 2));
  }
  const hero = subversion >= 11;
  Object.assign(base, { player: 0, unknown1: 0, unknown2: 0, hp: -1, mana: -1 }, hero ? { itemTable: -1 } : {});
  Object.assign(base, { itemSets: [], gold: 0, targetAcquisition: -1, level: 1 }, hero ? { strength: 0, agility: 0, intelligence: 0 } : {});
  Object.assign(base, { inventory: [], abilities: [], randomType: 0, randomLevel: "010000", randomClass: 0, color: -1, waygate: -1, editorId: 0 });
  return Object.assign(base, end(2));
}

/** The gold mine ability's (Agld) gold at level 1 (DataA1, field Gld1) in the game's AbilityData.slk. */
export const DEFAULT_START_GOLD = 12500;

interface GoldMod { field: string; level?: number; value: unknown }
/** An object file (as JSON) as far as startGoldOf reads it. */
export interface GoldObjectFile { original?: { id?: string; base: string; mods?: GoldMod[] }[] }

/** The gold the World Editor gives every new placed unit (a gold mine's amount, and the same number on every other
 *  unit): the gold mine ability's (Agld) Gld1 at level 1 as the object data sets it, else the game's 12500. `files`:
 *  war3campaign.w3a, war3campaignSkin.w3a, war3map.w3a, war3mapSkin.w3a, as far as there are: a later one wins.
 *  Real maps: 12500 on the placed units of every melee map in smoketest_maps; a Tides of Darkness chapter map's units
 *  carry 99000, its campaign's Agld Gld1 (others 35000, which it was before). */
export function startGoldOf(files: readonly (GoldObjectFile | null | undefined)[]): number {
  let gold = DEFAULT_START_GOLD;
  for (const f of files) {
    for (const o of f?.original ?? []) {
      if ((o.id ?? o.base) !== "Agld") continue;
      const v = (o.mods ?? []).find((m) => m.field === "Gld1" && (m.level === undefined || m.level === 1))?.value;
      if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 0x7fffffff) gold = v;
    }
  }
  return gold;
}

/** A new entry of type `id` at a position, modelled on an existing entry (same id if there is
 *  one), or a blank one, so every field the file version needs is present; per-object data is
 *  reset. `kind` is the type's object kind: as in the World Editor's files, a plain doodad has life
 *  255 where a destructable has its 100 percent, and items belong to Neutral Passive. `startGold`: what a new
 *  unit's gold is (startGoldOf); a start location and an item have 0. */
export function newEntry(f: PlacedFile, id: string, position: [number, number, number], player?: number, kind?: string, startGold = DEFAULT_START_GOLD): Placed {
  const list = f.list as Entry[];
  const simple = (e: Entry) => e.randomType === undefined || e.randomType === 0;
  const template = list.find((e) => e.id === id && simple(e)) ?? list.find((e) => e.id !== "sloc" && simple(e)) ?? list.find(simple) ?? blankEntry(f);
  const e = structuredClone(template) as Entry;
  // A new unit isn't placed uprooted because the one it's copied from was.
  delete e.playerFlags;
  // A number no object in the file has and none handed out before (not inserted yet, or taken out again by an undo):
  // two objects with one number would share a gg_unit_ global and an Object Manager reference. Flat: above all of them;
  // split terrain: from the subterrain at `position` (allocateNumber).
  // A doodad's number is in editorId or (version 13) trailer[0] (doodadNumber: also one an undo put back into a file a
  // save has upgraded since); a unit's in editorId (its trailer has two values). One number for the entry, in both
  // fields where it has both.
  let number: number | undefined;
  const nextOf = () => {
    if (number !== undefined) return number;
    const n = allocateNumber(f.key, list.map(doodadNumber), (f.issued ??= {}), f.idLayout ?? null, [position[0], position[1]]);
    if (n === null) throw new Error(`No ${f.key === "units" ? "unit" : "doodad"} creation number is free any more.`);
    return (number = n);
  };
  Object.assign(e, { id, variation: 0, position, angle: (270 * Math.PI) / 180, scale: [1, 1, 1] });
  if ("skinId" in e) e.skinId = id;
  if ("editorId" in e && e.editorId !== UNSET) e.editorId = nextOf();
  if ("itemTable" in e) e.itemTable = -1;
  if ("itemSets" in e) e.itemSets = [];
  if (f.key === "doodads") {
    if ("life" in e) e.life = kind === "w3d" ? 255 : 100;
    if ("flags" in e) e.flags = 2;
    // v13: the first trailer dword is a sequential placement id.
    if (Array.isArray(e.trailer) && Number(f.doc.version) >= 13) {
      e.trailer = [nextOf(), ...(e.trailer as number[]).slice(1)];
    }
  } else {
    Object.assign(e, { hp: -1, mana: -1, color: -1, waygate: -1, inventory: [], abilities: [] });
    // Copied from a start location it would be 0, from a camp's creep the camp setting.
    if ("targetAcquisition" in e) e.targetAcquisition = id === "sloc" ? 0 : -1;
    if (kind === "w3t") e.player = NEUTRAL_PASSIVE;
    else if (player !== undefined) e.player = player;
    if (id !== template.id) {
      if ("level" in e) e.level = 1;
      for (const k of ["strength", "agility", "intelligence"]) if (k in e) e[k] = 0;
    }
    // Every placed unit in a World Editor map has the start gold, a gold mine copied from one with its own amount too.
    if ("gold" in e) e.gold = id === "sloc" ? 0 : startGold;
    // The World Editor's items have level 0 and target acquisition 0 (all 78 placed items on the
    // campaign maps and builds in smoketest_maps), not a unit's 1 and -1 (Normal).
    if (kind === "w3t") {
      if ("level" in e) e.level = 0;
      if ("targetAcquisition" in e) e.targetAcquisition = 0;
      if ("gold" in e) e.gold = 0;
    }
  }
  return e;
}

/** A new object in `f` from a copied one. It's numbered as a new one, and takes only the fields this
 *  file's version has: the copy may come from another map. */
export function pastedEntry(f: PlacedFile, copied: { entry: Record<string, unknown>; angle: number }, position: [number, number, number]): Placed {
  const made = newEntry(f, String(copied.entry.id), position, copied.entry.player as number | undefined) as Placed & Record<string, unknown>;
  for (const [key, value] of Object.entries(copied.entry)) {
    if (key in made && key !== "editorId" && key !== "trailer") made[key] = structuredClone(value);
  }
  made.angle = copied.angle;
  return made;
}

/** The grid a copied group moves on when pasted, so every object keeps the parity of its own grid. */
const PASTE_GRID = 64;
/** On the paste grid, half-way values up (Math.round: -15.5 cells is -15), never -0. */
const onPasteGrid = (v: number) => Math.round(v / PASTE_GRID) * PASTE_GRID + 0;

/** The centre of a copied group of objects, as the World Editor's: the mean of their positions (not the middle of
 *  their extent), each on its own grid as a paste would put it (a farm saved at 290 counts at 320), on the 64 grid.
 *  A group with nothing on a grid (`free`: pathless doodads, units and items without a building texture) keeps the
 *  mean itself. we-drive 2026-11-12, nine pastes of barrels, and 2026-11-15, tests/we-compare/paste-centre.json
 *  (placement.test.ts). */
export function copyCentre(positions: readonly (readonly number[])[], free = false): [number, number] {
  const mean = (i: number) => positions.reduce((sum, p) => sum + p[i], 0) / positions.length;
  return free ? [mean(0), mean(1)] : [onPasteGrid(mean(0)), onPasteGrid(mean(1))];
}

/** Where the World Editor puts a copied group's centre for the pointer at (x, y): on the 64 grid, or at the pointer
 *  itself for a group with nothing on a grid (`free`, see copyCentre: a pasted LPcr, footman or item lands where the
 *  pointer is). */
export function pasteCentreAt(x: number, y: number, free = false): [number, number] {
  return free ? [x, y] : [onPasteGrid(x), onPasteGrid(y)];
}

/** The building grid: a building's edges lie on the 64 grid, so a 6×6 one stands at 32 past it and an
 *  8×8 one on it. All 251 buildings on 14 real maps do. `cells` is its pathing texture's side. */
export const onBuildingGrid = (v: number, cells: number) => {
  const half = cells * 16;
  return Math.round((v - half) / 64) * 64 + half;
};

/** The building grid a start location stands on, as a 4×4 building's: the 64 grid. A start location has no pathing
 *  texture, but the World Editor puts it there all the same (we-drive 2026-11-13, tests/we-compare/mine-start-grid.json:
 *  placed from the palette at -1899.5, 500.3 it stood at -1920, 512; Alt-moved to about -1900, 500 and -2000, 900 at
 *  -1920, 512 and -1984, 896; nudged from -2141, 675 at -2112, 768). A gold mine goes by its 16×16 texture, also 64n. */
export const START_CELLS: readonly [number, number] = [4, 4];

/** The building grid cells a unit type `id` snaps by: a start location's, else its pathing texture's size (`texture`;
 *  null or missing: none, the unit stands where it is put). */
export const unitGridCells = (id: string, texture: readonly [number, number] | null | undefined): readonly [number, number] | null =>
  id === "sloc" ? START_CELLS : texture ?? null;
