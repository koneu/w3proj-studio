// Gathers what the pathing generator needs from the project and the game:
// map margins (w3i), ground tile rules, and pathing textures of placed
// doodads and walkable destructables (with the map's object data overrides).

import type { W3Api } from "../../extensions/api";
import { decodeImage } from "../../lib/image/index.ts";
import { parseSlk } from "../../lib/formats/text";
import { generatePathing, type PathingStamp, type TileRule } from "../../lib/terrain/pathing";
import type { Placed } from "./objectskins";
import { parseWaterOffsets, type Terrain } from "../../lib/terrain/w3e";
import { ownGroundTiles } from "../../lib/terrain/tilesets";
import { image, json, nullable, type Codec, type Facts } from "./derivedinputs";
import { requireMap } from "../../lib/formats/mapdoc";
import { errorText } from "../../lib/oserror";

/** What the project's map file holds, `undefined` when there is none: `map/<name>.json` if the project keeps it that way,
 *  else decoded from the raw file. Throws the reason alone, for a caller that names the file itself. */
export async function storedMapJson(w3: W3Api, name: string): Promise<unknown> {
  const files = new Set(w3.workspace.files().map((f) => f.path.toLowerCase()));
  const path = `map/${name}`;
  const json = files.has(`${path}.json`.toLowerCase());
  if (!json && !files.has(path.toLowerCase())) return undefined;
  // A listed file that isn't found throws too: it may be one put together from parts, of which one is gone.
  return JSON.parse(await (json ? w3.workspace.readText(`${path}.json`) : w3.backend.invoke<string>("codec_decode", { root: requireMap(w3).root, path })));
}

/** A map file as the format engine's JSON (storedMapJson). Null when there is none; one that is there but can't be read,
 *  decoded or isn't a map file's JSON throws, naming it: it must not pass for an empty one. */
export async function readMapJson<T>(w3: W3Api, name: string): Promise<T | null> {
  try {
    const doc = await storedMapJson(w3, name);
    if (doc === undefined) return null;
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new Error("not a map file's JSON");
    return doc as T;
  } catch (e) {
    throw new Error(`${name} can't be read (${errorText(e)})`);
  }
}

interface ObjectFile {
  original?: ObjectEntry[];
  custom?: ObjectEntry[];
}
interface ObjectEntry {
  base: string;
  id?: string;
  mods?: { field: string; value: unknown }[];
  sets?: { mods: { field: string; value: unknown }[] }[];
}

/** Object id → base id and all fields the map sets for it (first value per field). Throws as readMapJson. */
export async function objectMods(w3: W3Api, name: string): Promise<Map<string, { base: string; mods: Map<string, unknown> }>> {
  const out = new Map<string, { base: string; mods: Map<string, unknown> }>();
  const file = await readMapJson<ObjectFile>(w3, name);
  for (const o of [...(file?.original ?? []), ...(file?.custom ?? [])]) {
    const mods = new Map<string, unknown>();
    for (const m of [...(o.mods ?? []), ...(o.sets ?? []).flatMap((s) => s.mods)]) if (!mods.has(m.field)) mods.set(m.field, m.value);
    out.set(o.id ?? o.base, { base: o.base, mods });
  }
  return out;
}

/** Object id → base id and the pathing texture the map sets for it. Throws as readMapJson. */
export async function pathOverrides(w3: W3Api, name: string, field: string): Promise<Map<string, { base: string; pathTex?: string }>> {
  const out = new Map<string, { base: string; pathTex?: string }>();
  const file = await readMapJson<ObjectFile>(w3, name);
  for (const o of [...(file?.original ?? []), ...(file?.custom ?? [])]) {
    const mods = [...(o.mods ?? []), ...(o.sets ?? []).flatMap((s) => s.mods)];
    const tex = mods.find((m) => m.field === field)?.value;
    out.set(o.id ?? o.base, { base: o.base, pathTex: typeof tex === "string" ? tex : undefined });
  }
  return out;
}

export type PathImage = { width: number; height: number; rgba: Uint8ClampedArray };

/** Pathing inputs from the game and the map: margins, tile rules, and the
 *  pathing texture of any doodad/destructable/unit id (map overrides first). */
export interface PathingData {
  margins: [number, number, number, number];
  tileRules: Map<string, TileRule>;
  /** A tileset's own ground tiles (tilesets.ts ownGroundTiles), which a w3e with the "custom tilesets" flag 0 is
   *  drawn with (generatePathing's `ownTiles`). */
  ownTiles(tileset: string): string[];
  /** How far below its stored level a tileset's water surface lies (generatePathing's `waterOffset`); undefined for
   *  a tileset the game's water table doesn't have. */
  waterOffset(tileset: string): number | undefined;
  /** Doodad or destructable (`dest`, `walkable` for bridges) pathing texture. `fallback`: the type's own from the
   *  game's table, when the map's object data names another (see placedImage). */
  placedTex(id: string): PlacedTex | null;
  /** The pathing picture of a placed doodad or destructable: its texture, else (the map's object data names a file
   *  that is neither imported nor the game's) its type's own from the game's table, as `fallback` says. `image` null
   *  with neither: then it leaves no pathing, and `missing` names what wasn't found. */
  placedImage(info: PlacedTex): Promise<{ image: PathImage | null; fellBackTo?: string; missing?: string }>;
  /** Units: building pathing texture or collision size (world units). */
  unitShape(id: string): { path?: string; collision: number } | null;
  texture(path: string): Promise<PathImage | null>;
  /** Texture paths that couldn't be read. */
  missing: Set<string>;
  /** The map's files that are there but couldn't be read, by name, with why: what they say is left out above. What is
   *  written or placed by this data asks requireRead first. */
  unread: ReadonlyMap<PathingSource, string>;
}

/** The map's files the pathing data is made from. */
export type PathingSource = "war3map.w3i" | "war3map.w3d" | "war3map.w3b" | "war3map.w3u";

/** The files that say where placed objects leave room. */
export const ROOM_SOURCES: readonly PathingSource[] = ["war3map.w3d", "war3map.w3b", "war3map.w3u"];

/** Throws, naming them, when files of `names` are there but couldn't be read. */
export function requireRead(data: Pick<PathingData, "unread">, names: readonly PathingSource[]): void {
  const why = names.flatMap((n) => data.unread.get(n) ?? []);
  if (why.length) throw new Error(why.join("; "));
}

export interface PlacedTex { path?: string; fallback?: string; dest: boolean; walkable: boolean }

const usable = (p: string | undefined): p is string => !!p && p !== "_" && p !== "-" && p.toLowerCase() !== "none";

/** A ground tile's pathing as recorded: id, walkable, buildable, flyable (Terrain.slk's order). */
type TileFact = [string, boolean, boolean, boolean];
const tileFacts = json<TileFact[]>((v) => Array.isArray(v) && v.every((t) => Array.isArray(t) && t.length === 4 && typeof t[0] === "string" && t.slice(1).every((b) => typeof b === "boolean")), "ground tiles");
const waterFacts = json<[string, number][]>((v) => Array.isArray(v) && v.every((t) => Array.isArray(t) && t.length === 2 && typeof t[0] === "string" && Number.isFinite(t[1])), "water offsets");
/** A doodad's or destructable's table row as the pathing reads it. */
type RowFact = { pathTex?: string; walkable?: string };
const rowFact = nullable(json<RowFact>((v) => !!v && typeof v === "object" && !Array.isArray(v) &&
  Object.entries(v).every(([k, x]) => (k === "pathTex" || k === "walkable") && typeof x === "string"), "a table row"));
const pickRow = (r: Record<string, string> | undefined, keys: (keyof RowFact)[]): RowFact | null =>
  r ? Object.fromEntries(keys.flatMap((k) => (r[k] === undefined ? [] : [[k, r[k]]]))) : null;

/** The game's tables the pathing reads. */
async function pathingTables(w3: W3Api) {
  const tileRows = parseSlk(await w3.game.readText("TerrainArt\\Terrain.slk"));
  const tiles = tileRows.flatMap((r): TileFact[] => (r.tileID ? [[r.tileID, r.walkable !== "0", r.buildable !== "0", r.flyable !== "0"]] : []));
  // A tileset's water is the row "<letter>Sha"; its height is in tiles (128), negative below the stored level.
  const waterOffsets = parseWaterOffsets(parseSlk(await w3.game.readText("TerrainArt\\Water.slk").catch(() => "")));
  const doodadRows = new Map(parseSlk(await w3.game.readText("Doodads\\Doodads.slk")).map((r) => [r.doodID, r]));
  const destRows = new Map(parseSlk(await w3.game.readText("Units\\DestructableData.slk")).map((r) => [r.DestructableID, r]));
  const unitRows = new Map(parseSlk(await w3.game.readText("Units\\UnitData.slk").catch(() => "")).map((r) => [r.unitID, r]));
  const unitBalance = new Map(parseSlk(await w3.game.readText("Units\\UnitBalance.slk").catch(() => "")).map((r) => [r.unitBalanceID, r]));
  return { tiles, waterOffsets, doodadRows, destRows, unitRows, unitBalance };
}

/** `facts`: the game's part recorded as it is read (derivedinputs.ts), or taken from a record instead of the game; the
 *  units' shapes aren't recorded (the pathing map doesn't use them). A map file that can't be read is noted in `unread`,
 *  not thrown: the terrain view still snaps and draws by the rest. */
export async function loadPathingData(w3: W3Api, readFile: (path: string) => Promise<Uint8Array>,
  unitBase: (id: string) => string | undefined = () => undefined, facts?: Facts): Promise<PathingData> {
  const unread = new Map<PathingSource, string>();
  const noted = <T,>(name: PathingSource, read: Promise<T>, without: T) => read.catch((e) => { unread.set(name, errorText(e)); return without; });
  const w3i = await noted("war3map.w3i", readMapJson<{ cameraComplements?: number[] }>(w3, "war3map.w3i"), null);
  const m = w3i?.cameraComplements ?? [0, 0, 0, 0];
  const live = facts?.replaying ? null : await pathingTables(w3);
  const fact = <T,>(key: string, get: () => T, codec: Codec<T>, absent: T) => (facts ? facts.get(key, get, codec, absent) : get());
  const tiles = fact("tiles", () => live!.tiles, tileFacts, []);
  const tileRules = new Map<string, TileRule>(tiles.map(([id, walkable, buildable, flyable]) => [id, { walkable, buildable, flyable }]));
  const waterOffsets = new Map(fact("water", () => [...live!.waterOffsets], waterFacts, []));
  const doodadRow = (id: string) => fact(`doodad:${id}`, () => pickRow(live!.doodadRows.get(id), ["pathTex"]), rowFact, null);
  const destRow = (id: string) => fact(`destructable:${id}`, () => pickRow(live!.destRows.get(id), ["pathTex", "walkable"]), rowFact, null);
  const unitRows = live?.unitRows ?? new Map<string, Record<string, string>>();
  const unitBalance = live?.unitBalance ?? new Map<string, Record<string, string>>();
  const doodadMods = await noted("war3map.w3d", pathOverrides(w3, "war3map.w3d", "dptx"), new Map());
  const destMods = await noted("war3map.w3b", pathOverrides(w3, "war3map.w3b", "bptx"), new Map());
  const unitMods = await noted("war3map.w3u", objectMods(w3, "war3map.w3u"), new Map());

  const textures = new Map<string, Promise<PathImage | null>>();
  const missing = new Set<string>();
  const texture = (path: string): Promise<PathImage | null> => {
    // The SLKs write some paths with doubled backslashes.
    const p = path.replace(/\\+/g, "\\");
    let t = textures.get(p.toLowerCase());
    if (!t) {
      const read = () => readFile(p).then((b): PathImage => decodeImage(b, p).mip(0)).catch(() => null);
      t = (facts ? facts.getAsync(`texture:${p.toLowerCase()}`, read, nullable(image), null) : read()).then((img) => { if (!img) missing.add(p); return img; });
      textures.set(p.toLowerCase(), t);
    }
    return t;
  };
  return {
    margins: [m[0], m[1], m[2], m[3]],
    tileRules,
    ownTiles: (tileset) => ownGroundTiles(tiles.map(([tileID]) => ({ tileID })), tileset),
    waterOffset: (tileset) => waterOffsets.get(tileset),
    missing,
    unread,
    texture,
    placedTex(id) {
      /** The map's texture, with the type's own as the fallback when they differ. */
      const tex = (own: string | undefined, table: string | undefined) => {
        const path = own ?? table;
        const fallback = own !== undefined && usable(table) && table.toLowerCase() !== own.toLowerCase() ? table : undefined;
        return { path: usable(path) ? path : undefined, ...(fallback && usable(path) ? { fallback } : {}) };
      };
      const destMod = destMods.get(id);
      const dest = destRow(id) ?? (destMod ? destRow(destMod.base) : null);
      if (dest) return { ...tex(destMod?.pathTex, dest.pathTex), dest: true, walkable: dest.walkable === "1" };
      const mod = doodadMods.get(id);
      const row = doodadRow(id) ?? (mod ? doodadRow(mod.base) : null);
      if (!row) return null;
      return { ...tex(mod?.pathTex, row.pathTex), dest: false, walkable: false };
    },
    async placedImage(info) {
      if (!info.path) return { image: null };
      const own = await texture(info.path);
      if (own) return { image: own };
      const other = info.fallback ? await texture(info.fallback) : null;
      return other ? { image: other, fellBackTo: info.fallback } : { image: null, missing: info.path };
    },
    unitShape(id) {
      // Not recorded: a replay can't tell.
      if (facts?.replaying) { facts.missing.add(`unit:${id}`); return null; }
      // The map's own values (collision ucol, pathing texture upat) win over the base unit's.
      const mod = unitMods.get(id);
      const key = unitRows.has(id) ? id : mod?.base ?? unitBase(id) ?? id;
      const row = unitRows.get(key), bal = unitBalance.get(key);
      if (!row && !bal && !mod) return null;
      const path = typeof mod?.mods.get("upat") === "string" ? (mod.mods.get("upat") as string) : row?.pathTex;
      const collision = typeof mod?.mods.get("ucol") === "number" ? (mod.mods.get("ucol") as number) : Number(bal?.collision ?? 16);
      return { path: usable(path) ? path : undefined, collision: collision || 16 };
    },
  };
}

/** war3map.wpm for the terrain and placed doodads. `readFile` reads the
 *  map's imports first, then the game. A texture the map's object data names that can't be read gives way to the
 *  type's own (`fellBack`: that texture → the one used); with neither, it's listed in `missing` (those objects leave
 *  no pathing; the Problems view names the object data field). `specials`: the doodad file's special doodads
 *  (specialsOf), stamped into the ground as the World Editor does on save. `facts`: loadPathingData's.
 *  Throws when the map's info, doodad or destructable data is there but can't be read (the margins or footprints would be
 *  wrong), except for those in `without`: for a picture or a check that goes on without them, never for what is written. */
export async function buildPathingMap(w3: W3Api, terrain: Terrain, doodads: Placed[],
  readFile: (path: string) => Promise<Uint8Array>, deepWater?: number, specials: readonly SpecialDoodad[] = [], facts?: Facts,
  without: readonly PathingSource[] = []): Promise<{ wpm: Uint8Array; missing: string[]; fellBack: [string, string][] }> {
  const data = await loadPathingData(w3, readFile, undefined, facts);
  requireRead(data, (["war3map.w3i", "war3map.w3d", "war3map.w3b"] as const).filter((n) => !without.includes(n)));
  const stamps: PathingStamp[] = [];
  const missing = new Set<string>(), fellBack = new Map<string, string>();
  await Promise.all(doodads.map(async (d) => {
    const e = d as Placed & { flags?: number };
    const info = data.placedTex(d.id);
    if (!info?.path) return;
    // Destructables are added by the game at run time, except that walkable
    // ones (bridges) clear the cells they cover. Only solid doodads (flag
    // bit 1) block.
    if (info.dest ? !info.walkable : e.flags !== undefined && !(e.flags & 2)) return;
    const { image: t, fellBackTo, missing: lost } = await data.placedImage(info);
    if (fellBackTo) fellBack.set(info.path, fellBackTo);
    if (lost) missing.add(lost);
    if (t) stamps.push({ x: d.position[0], y: d.position[1], angle: d.angle, width: t.width, height: t.height, rgba: t.rgba, clear: info.dest });
  }));
  // Cliff doodads (caves, collapsed cliffs): the doodad file's second list, placed by tile. Their texture lies with
  // its bottom left on that tile's, unturned.
  for (const sp of specials) {
    const info = data.placedTex(sp.id);
    if (!info?.path || info.dest) continue;
    const { image: t, fellBackTo, missing: lost } = await data.placedImage(info);
    if (fellBackTo) fellBack.set(info.path, fellBackTo);
    if (lost) missing.add(lost);
    if (!t) continue;
    stamps.push({
      x: terrain.offsetX + sp.x * 128 + t.width * 16, y: terrain.offsetY + sp.y * 128 + t.height * 16,
      angle: -Math.PI / 2, width: t.width, height: t.height, rgba: t.rgba, cliffDoodad: true,
    });
  }
  const wpm = generatePathing({ terrain, margins: data.margins, tileRules: data.tileRules, ownTiles: data.ownTiles(terrain.tileset), stamps, deepWater, waterOffset: data.waterOffset(terrain.tileset) });
  return { wpm, missing: [...missing], fellBack: [...fellBack] };
}

/** A special doodad (war3map.doo's second list: caves, collapsed cliffs), placed by tile from the map's bottom left. */
export interface SpecialDoodad { id: string; x: number; y: number }

/** The special doodads of a doodad file's JSON (`specials`); malformed entries are left out. */
export function specialsOf(doc: Record<string, unknown> | null | undefined): SpecialDoodad[] {
  const list = doc?.specials;
  if (!Array.isArray(list)) return [];
  return list.filter((s): s is SpecialDoodad => typeof s?.id === "string" && Number.isInteger(s.x) && Number.isInteger(s.y));
}
