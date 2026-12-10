// A prefab: a piece of a map (ground and the objects on it) saved as a file of the project, `prefabs/<name>.prefab.json`,
// to be placed again elsewhere, turned or mirrored, as a paste is (terrain-viewer clipboard.ts). It is the clipboard's
// fragment (fragment.ts) written as plain, stable JSON that diffs well: every object's keys sorted, one corner or object
// per line, tiles and cliff types by their ids, positions from the piece's centre. No creation numbers, nothing that
// names something of the map it came from (item tables, regions, random groups), no absolute position.
//
// Reading one is reading untrusted input: a file that isn't a prefab, or holds sizes past a map's, numbers that aren't
// finite, values of the wrong type or fields this version doesn't know, is refused whole with a PrefabError.

import type { Fragment, FragmentCorner, FragmentObject } from "./fragment";
import { FRAGMENT_FORMAT } from "./fragment";
import { MAX_SIZE } from "./resize";

export const PREFAB_FORMAT = "w3proj.prefab";
export const PREFAB_VERSION = 1;
/** The project folder prefabs are saved in: a project file, not a map file, so packing leaves it out. */
export const PREFAB_FOLDER = "prefabs";
export const PREFAB_SUFFIX = ".prefab.json";
/** Corners per side: a map's most (MAX_SIZE tiles). */
const MAX_CORNERS = MAX_SIZE + 1;
/** As far from its centre as a piece of the largest map reaches, with room for an object's grid. */
const MAX_REACH = MAX_CORNERS * 128;
/** More objects than any map holds is no prefab. */
const MAX_OBJECTS = 200_000;
/** Bigger than the largest map's prefab could be written. */
export const MAX_PREFAB_BYTES = 128 * 1024 * 1024;

export class PrefabError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrefabError";
  }
}

type Check = (v: unknown) => boolean;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const int = (lo: number, hi: number): Check => (v) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
const U8 = int(0, 0xff), U32 = int(0, 0xffffffff), I32 = int(-0x80000000, 0x7fffffff);
const finite: Check = (v) => typeof v === "number" && Number.isFinite(v);
const bool: Check = (v) => typeof v === "boolean";
const fourCC: Check = (v) => typeof v === "string" && /^[\x21-\x7e]{4}$/.test(v);
const within = (limit: number): Check => (v) => finite(v) && Math.abs(v as number) <= limit;
const tuple = (n: number, item: Check): Check => (v) => Array.isArray(v) && v.length === n && v.every(item);
const listOf = (item: Check, max = 4096): Check => (v) => Array.isArray(v) && v.length <= max && v.every(item);
const struct = (fields: Record<string, Check>): Check => {
  const keys = Object.keys(fields);
  return (v) => isObject(v) && Object.keys(v).length === keys.length && keys.every((k) => k in v && fields[k](v[k]));
};

/** The fields of a placed object a prefab keeps, each with the values its file can hold (crates/w3proj/formats
 *  doodads.json, units.json). The rest is the map's own: its creation number (editorId, a v13 trailer), an item table or
 *  a region it names, a random group, the 3.0 words of unknown meaning; a placement gets this map's (pastedEntry). */
const ITEM_SETS = listOf(listOf(struct({ id: fourCC, chance: U32 }), 256), 256);
const COMMON: Record<string, Check> = { id: fourCC, variation: U32, scale: tuple(3, within(1e6)), skinId: fourCC, flags: U8, itemSets: ITEM_SETS };
const FIELDS: Record<FragmentObject["list"], Record<string, Check>> = {
  doodads: { ...COMMON, life: U8 },
  units: {
    ...COMMON, player: U32, unknown1: U8, unknown2: U8, hp: I32, mana: I32, gold: U32, targetAcquisition: within(1e9),
    level: U32, strength: U32, agility: U32, intelligence: U32,
    inventory: listOf(struct({ slot: U32, id: fourCC }), 256),
    abilities: listOf(struct({ id: fourCC, autocast: U32, level: U32 }), 1024),
    // A random unit or item by level only: one from a map's group (1) or a list (2) isn't a prefab's.
    randomType: int(0, 0), randomLevel: (v) => typeof v === "string" && /^[0-9a-fA-F]{6}$/.test(v), randomClass: U8, color: I32,
  },
};

const CORNER: Record<string, Check> = {
  ground: (v) => finite(v) && (v as number) >= -10240 && (v as number) <= 6143.75 && Number.isInteger((v as number) * 4),
  water: int(0, 0x3fff), hasWater: bool, tile: fourCC, cliff: (v) => fourCC(v) || int(0, 15)(v),
  variation: int(0, 0x1f), cliffVariation: int(0, 7), layer: int(0, 15), ramp: bool, blight: bool, boundary: bool,
};

/** -0 written as 0: JSON has no -0, and a file read back must give the same text. */
const plain = (v: unknown): unknown => {
  if (typeof v === "number") return Object.is(v, -0) ? 0 : v;
  if (Array.isArray(v)) return v.map(plain);
  if (isObject(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, plain(v[k])]));
  return v;
};
const line = (v: unknown) => JSON.stringify(plain(v));

const what = (o: { list: string; entry: Record<string, unknown> }, n: number) => `object ${n + 1} (${typeof o.entry.id === "string" ? o.entry.id : "?"})`;

/** The prefab file of a fragment. Throws a PrefabError when it holds something a prefab can't keep (a random unit from
 *  a group or a list), naming it: nothing is left out without saying. */
export function writePrefab(f: Fragment): string {
  if (!f.ground && !f.objects.length) throw new PrefabError("There is nothing to save: select objects or an area of ground.");
  const objects = f.objects.map((o, n) => {
    const fields = FIELDS[o.list];
    const entry: Record<string, unknown> = {};
    for (const [k, check] of Object.entries(fields)) {
      if (!(k in o.entry)) continue;
      if (!check(o.entry[k])) {
        throw new PrefabError(k.startsWith("random")
          ? `${what(o, n)} is a random ${o.list === "units" ? "unit or item" : "object"} picked from a group or a list of the map: a prefab keeps random ones by level only.`
          : `${what(o, n)} has a ${k} a prefab can't keep (${JSON.stringify(o.entry[k])?.slice(0, 60)}).`);
      }
      entry[k] = o.entry[k];
    }
    if (!fourCC(entry.id)) throw new PrefabError(`${what(o, n)} has no type id.`);
    return { list: o.list, at: [...o.at], angle: o.angle, entry };
  });
  const head: Record<string, unknown> = { format: PREFAB_FORMAT, version: PREFAB_VERSION };
  if (f.free) head.free = true;
  const parts: [string, string][] = Object.entries(head).map(([k, v]) => [k, line(v)]);
  if (f.ground) {
    const g = f.ground;
    parts.push(["ground", line({ at: g.at, width: g.width, height: g.height })]);
    const corners = g.corners.map((c) => line({
      ground: c.ground, water: c.water, hasWater: c.hasWater, tile: g.tiles[c.texture] ?? g.tiles[0],
      cliff: c.cliffTexture < g.cliffs.length ? g.cliffs[c.cliffTexture] : c.cliffTexture,
      variation: c.variation, cliffVariation: c.cliffVariation, layer: c.layer, ramp: c.ramp, blight: c.blight, boundary: c.boundary,
    }));
    parts.push(["corners", corners.length ? `[\n    ${corners.join(",\n    ")}\n  ]` : "[]"]);
  }
  parts.push(["objects", objects.length ? `[\n    ${objects.map(line).join(",\n    ")}\n  ]` : "[]"]);
  parts.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{\n${parts.map(([k, v]) => `  ${JSON.stringify(k)}: ${v}`).join(",\n")}\n}\n`;
}

/** Reads a prefab file into a fragment to paste. Throws a PrefabError saying what is wrong; nothing is half read. */
export function readPrefab(text: string): Fragment {
  if (typeof text !== "string") throw new PrefabError("A prefab is a text file.");
  if (text.length > MAX_PREFAB_BYTES) throw new PrefabError(`The file is ${Math.round(text.length / 1048576)} MB, more than a prefab of the largest map.`);
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new PrefabError(`The file isn't JSON (${(e as Error).message}).`);
  }
  if (!isObject(doc)) throw new PrefabError("The file holds no prefab.");
  if (doc.format !== PREFAB_FORMAT) throw new PrefabError(`The file isn't a prefab (its format is ${JSON.stringify(doc.format)?.slice(0, 40) ?? "missing"}).`);
  if (!Number.isInteger(doc.version) || (doc.version as number) < 1) throw new PrefabError("The prefab has no valid version number.");
  if ((doc.version as number) > PREFAB_VERSION) throw new PrefabError(`The prefab is of version ${doc.version}, written by a newer Studio; this one reads version ${PREFAB_VERSION}.`);
  const known = new Set(["format", "version", "free", "ground", "corners", "objects"]);
  const extra = Object.keys(doc).filter((k) => !known.has(k));
  if (extra.length) throw new PrefabError(`The prefab has fields this version doesn't know: ${extra.slice(0, 5).join(", ")}.`);
  if ("free" in doc && doc.free !== true) throw new PrefabError("The prefab's \"free\" must be true or left out.");
  if (!Array.isArray(doc.objects)) throw new PrefabError("The prefab has no list of objects.");
  if (doc.objects.length > MAX_OBJECTS) throw new PrefabError(`The prefab has ${doc.objects.length} objects, more than a map holds.`);

  const fragment: Fragment = { format: FRAGMENT_FORMAT, objects: [] };
  if (doc.free) fragment.free = true;
  if ("ground" in doc || "corners" in doc) {
    const g = doc.ground, corners = doc.corners;
    if (!struct({ at: tuple(2, within(MAX_REACH)), width: int(2, MAX_CORNERS), height: int(2, MAX_CORNERS) })(g)) {
      throw new PrefabError(`The prefab's ground must give "at" (two numbers) and a width and height of 2 to ${MAX_CORNERS} corners.`);
    }
    const { at, width, height } = g as { at: [number, number]; width: number; height: number };
    if (!Array.isArray(corners) || corners.length !== width * height) {
      throw new PrefabError(`The prefab's ground is ${width} × ${height} corners, so it needs ${width * height} corners, not ${Array.isArray(corners) ? corners.length : "none"}.`);
    }
    const tiles: string[] = [], cliffs: string[] = [];
    const indexIn = (list: string[], id: string) => { const i = list.indexOf(id); return i >= 0 ? i : list.push(id) - 1; };
    const cliffIds = new Set<string>();
    const read: FragmentCorner[] = new Array(corners.length);
    corners.forEach((c, i) => {
      if (!struct(CORNER)(c)) throw new PrefabError(`Corner ${i + 1} of the prefab's ground ${cornerProblem(c)}.`);
      const v = c as Record<string, unknown>;
      if (typeof v.cliff === "string") cliffIds.add(v.cliff);
      read[i] = {
        ground: v.ground as number, water: v.water as number, hasWater: v.hasWater as boolean, texture: indexIn(tiles, v.tile as string), texExtra: 0,
        variation: v.variation as number, cliffVariation: v.cliffVariation as number, cliffTexture: -1, layer: v.layer as number,
        ramp: v.ramp as boolean, blight: v.blight as boolean, boundary: v.boundary as boolean,
      };
    });
    // A raw number is a corner whose cliff type was past its map's list: kept as it is (stampGround), so it must be past
    // the prefab's list too, as a written one always is (the map's list held every id the prefab names).
    for (const id of cliffIds) cliffs.push(id);
    if (cliffs.length > 15) throw new PrefabError(`The prefab's ground uses ${cliffs.length} cliff types; a map has 15 at most.`);
    corners.forEach((c, i) => {
      const cliff = (c as Record<string, unknown>).cliff;
      if (typeof cliff === "number" && cliff < cliffs.length) throw new PrefabError(`Corner ${i + 1} of the prefab's ground has the cliff number ${cliff}, which would name one of its ${cliffs.length} cliff types: give the id.`);
      read[i].cliffTexture = typeof cliff === "string" ? cliffs.indexOf(cliff) : cliff as number;
    });
    if (tiles.length > 16) throw new PrefabError(`The prefab's ground uses ${tiles.length} ground tiles; a map has 16 at most.`);
    fragment.ground = { at: [at[0], at[1]], width, height, tiles, cliffs, corners: read };
  }
  (doc.objects as unknown[]).forEach((o, n) => {
    if (!isObject(o)) throw new PrefabError(`Object ${n + 1} of the prefab isn't an object.`);
    const keys = Object.keys(o).sort().join();
    if (keys !== "angle,at,entry,list") throw new PrefabError(`Object ${n + 1} of the prefab must have exactly "angle", "at", "entry" and "list".`);
    if (o.list !== "doodads" && o.list !== "units") throw new PrefabError(`Object ${n + 1} of the prefab has the list ${JSON.stringify(o.list)?.slice(0, 20)}, not "doodads" or "units".`);
    if (!tuple(3, within(MAX_REACH * 4))(o.at) || !within(1e6)(o.angle)) throw new PrefabError(`Object ${n + 1} of the prefab has no valid "at" (three numbers) or "angle".`);
    if (!isObject(o.entry) || !fourCC(o.entry.id)) throw new PrefabError(`Object ${n + 1} of the prefab has no type id.`);
    const fields = FIELDS[o.list];
    const entry: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o.entry)) {
      if (!(k in fields)) throw new PrefabError(`Object ${n + 1} (${o.entry.id}) of the prefab has the field "${k.slice(0, 40)}", which a placed ${o.list === "units" ? "unit" : "doodad"} of a prefab doesn't have.`);
      if (!fields[k](v)) throw new PrefabError(`Object ${n + 1} (${o.entry.id}) of the prefab has a ${k} its file can't hold.`);
      entry[k] = structuredClone(v);
    }
    const at = o.at as number[];
    fragment.objects.push({ list: o.list, at: [at[0], at[1], at[2]], angle: o.angle as number, entry });
  });
  if (!fragment.ground && !fragment.objects.length) throw new PrefabError("The prefab holds neither ground nor objects.");
  return fragment;
}

function cornerProblem(c: unknown): string {
  if (!isObject(c)) return "isn't an object";
  const missing = Object.keys(CORNER).filter((k) => !(k in c));
  if (missing.length) return `lacks ${missing.join(", ")}`;
  const unknown = Object.keys(c).filter((k) => !(k in CORNER));
  if (unknown.length) return `has fields this version doesn't know: ${unknown.slice(0, 5).map((k) => k.slice(0, 40)).join(", ")}`;
  const bad = Object.keys(CORNER).find((k) => !CORNER[k](c[k]));
  return `has a ${bad} out of range or of the wrong type`;
}

/** Why a name can't be a prefab's file name, or null. Kept to what every system's files can be called. */
export function prefabNameProblem(name: string): string | null {
  if (!name.trim()) return "A prefab needs a name.";
  if (name.length > 100) return "A prefab's name can be 100 characters at most.";
  if (/[\\/:*?"<>|\x00-\x1f]/.test(name)) return "A prefab's name can't hold \\ / : * ? \" < > | or control characters.";
  if (name !== name.trim() || name.endsWith(".")) return "A prefab's name can't start or end with a space, or end with a dot.";
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) return `"${name}" is a name Windows keeps for itself.`;
  return null;
}

/** The prefab's name of a project path in the prefab folder, or null when it is no prefab. */
export function prefabNameOf(path: string): string | null {
  const p = path.replace(/\\/g, "/");
  const head = `${PREFAB_FOLDER}/`;
  if (p.slice(0, head.length).toLowerCase() !== head || p.slice(-PREFAB_SUFFIX.length).toLowerCase() !== PREFAB_SUFFIX) return null;
  const name = p.slice(head.length, -PREFAB_SUFFIX.length);
  return name && !name.includes("/") ? name : null;
}

/** Ground tile ids a fragment's corners use, once each. */
export const usedTiles = (f: Fragment): string[] => (f.ground ? [...new Set(f.ground.corners.map((c) => f.ground!.tiles[c.texture]))] : []);
