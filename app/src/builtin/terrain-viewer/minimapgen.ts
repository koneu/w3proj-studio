// Gathers the minimap inputs (see minimap.ts) from the project and the game
// and encodes war3mapMap.blp.

import type { W3Api } from "../../extensions/api";
import { encodeBlp1Jpeg } from "../../lib/image/encode";
import { smallestMipColor } from "../../lib/image/mipcolor";
import { decodeImageAsync, mipColorAsync, modelLookAsync } from "../../lib/work/decodepool";
import { Lane } from "../../lib/work/lane";
import { errorText } from "../../lib/oserror";
import { parseIni, parseSlk } from "../../lib/formats/text";
import type { ModelLook } from "../../lib/model/look";
import { readModelAs } from "../../lib/model/mdl";
import { MINIMAP_JPEG_QUALITY, MINIMAP_SIZE, renderMinimap, type MinimapInput, type MinimapObject, type MinimapParams, type PathMask, type Rgb } from "./minimap";
import { importedPath, modeNames } from "../../lib/imports";
import { loadSkins, modelPath, plainModelPath, reforgedModelPath, type Placed, type Skin } from "./objectskins";
import { objectMods, pathOverrides, readMapJson } from "./pathmap";
import { loadKind } from "../../lib/objects/metadata";
import { iconWorld, minimapIcons, type MinimapIcon } from "../../lib/terrain/minimapicons";
import { neverStoredLast, textureCandidates } from "../../lib/model/texpath";
import { maxPlayers } from "../../lib/terrain/startlocations";
import { ModeCache, trackImports } from "../../lib/modecache";
import { drawnGroundTiles, type Terrain } from "../../lib/terrain/w3e";
import { ownGroundTiles } from "../../lib/terrain/tilesets";
import { applyTilesetWater } from "./wateroffset";

/** What a partial load's picture takes from the stored minimap outside the open part. */
export interface PartialPicture {
  /** Whether a world point lies in the open part (drawn from the editor's state, units and icons from its objects). */
  open(x: number, y: number): boolean;
  /** war3mapMap.blp decoded (the playable area, square); null when there is none or it can't be read (drawn as loaded). */
  picture: { width: number; height: number; rgba: ArrayLike<number> } | null;
  /** war3map.mmp's icons at world points: those outside the open part are drawn as stored. */
  icons: { type: 0 | 1 | 2; x: number; y: number; tint?: Rgb }[];
}

/** Colour of a ground tile's or cliff's texture (smallestMipColor), by graphics mode and tile or cliff id (textures
 *  are shared; the modes have their own). */
const tileColors = new ModeCache<Rgb | null>();
/** What the doodads' dots and shapes are made of, for the next picture (the panel's is made again after each edit; a big
 *  map's 180 models and as many textures are 680 MB to read): what a model shows by the names it is read under, a
 *  texture's colour by the path the model names, a pathing texture's cells by its path. Small values, never the files. */
const modelLooks = new ModeCache<ModelLook | null>();
const modelTextureColors = new ModeCache<Rgb | null>();
const pathMasks = new ModeCache<PathMask | null>();

/** Forgets the colours and shapes read (the map's imports changed, or another project is open); w3.game.reload does it too. */
export function clearTileColors(): void { for (const c of [tileColors, modelLooks, modelTextureColors, pathMasks]) c.clear(); }

/** How many of the pictures' lookups run at once, all pictures together: each holds one file at a time (a model, a
 *  texture of up to 20 MB). One at a time, each waited out the view's own loading (100 ms a call on a big map). On wowr4.6
 *  the doodads took 22 s with 6, 16 s with 10 and 12 s with 16, at no more memory. */
export const MINIMAP_LOOKUPS = 10;
const lookupLane = new Lane(MINIMAP_LOOKUPS);

/** Thrown by a picture nobody waits for any more (`live` said so): the panel's, overtaken by a later one or closed. */
export class MinimapStopped extends Error {
  constructor() { super("the minimap picture isn't needed any more"); this.name = "MinimapStopped"; }
}
/** A reader for one value of the caches above. `keep`: false when it was made from a file of the map's own (another
 *  project, or this one after the import changed, has another file under the path), or when a read failed for another
 *  reason than the file not being there (the next picture tries again). */
function keptReader(readFile: (path: string) => Promise<Uint8Array>) {
  const t = trackImports(readFile);
  let failed = false;
  const read = (path: string) => t.read(path).catch((e: unknown) => { failed ||= !/^not found: /.test(errorText(e)); throw e; });
  return { read, keep: () => !failed && !t.own() };
}

const always = () => true;
const stopUnless = (live: () => boolean) => { if (!live()) throw new MinimapStopped(); };

/** The colour the World Editor's minimap gives a texture (lib/image/mipcolor.ts, shared with the Terrain Layout editor). */
export { smallestMipColor };

/** The files a ground, cliff or blight texture's colour is read from, the first that can be: in HD and DE (`mode`
 *  not "sd") its Reforged `_Diffuse` texture, then the plain (classic) one. DE reads the 3.0 layer's own `_Diffuse`
 *  (the game's DE lookup), as the World Editor's DE minimap has them (we-compare de-ruins-minimap-de, 2026-11-22). */
export function hdFirst(path: string, mode: string): string[] {
  return mode === "sd" ? [path] : [path.replace(/\.\w+$/, "_Diffuse.blp"), path];
}

/** Pathing cells along a tile's side (a pathing texture has one pixel per cell). */
const CELLS_PER_TILE = 4;
/** The dot of a doodad with no pathing texture and no model colour (the palisade LSpl): the editor's inner pixels there
 *  average 181.5 on all three channels, its grain taking about 1.5 off a colour. */
const NO_MODEL_RGB: Rgb = [183, 183, 183];

/** `make` once per key: the same promise for every later call. */
function memo<T, A = string>(make: (arg: A) => Promise<T>, keyOf: (arg: A) => string = String): (arg: A) => Promise<T> {
  const made = new Map<string, Promise<T>>();
  return (arg) => {
    const key = keyOf(arg);
    let p = made.get(key);
    if (!p) made.set(key, p = make(arg));
    return p;
  };
}

/** `many` asked for one key at a time: the keys asked for while a call is on its way go together in the next one. */
export function batched<T>(many: (keys: string[]) => Promise<T[]>): (key: string) => Promise<T> {
  let waiting: { key: string; resolve: (v: T) => void; reject: (e: unknown) => void }[] = [], running = false;
  const pump = async () => {
    running = true;
    // The other asks of this moment come along.
    await Promise.resolve();
    while (waiting.length) {
      const now = waiting;
      waiting = [];
      try {
        const got = await many(now.map((w) => w.key));
        if (got.length !== now.length) throw new Error(`${now.length} asked for, ${got.length} answered`);
        now.forEach((w, i) => w.resolve(got[i]));
      } catch (e) {
        for (const w of now) w.reject(e);
      }
    }
    running = false;
  };
  return (key) => new Promise<T>((resolve, reject) => {
    waiting.push({ key, resolve, reject });
    if (!running) void pump();
  });
}

/** The model's texture ids in the order the minimap colour looks at them: the textures its geosets' materials show
 *  first (an ice gate's first texture is a cloud one, for its particles: the editor colours it by the walls' texture,
 *  SnowareBay 2026-11-13), then the others in file order. */
export function textureOrder(model: { textures: readonly unknown[]; geosets: readonly { materialId: number }[]; materials: readonly { layers: readonly { textureIds: readonly number[] }[] }[] }): number[] {
  const shown = model.geosets.flatMap((g) => model.materials[g.materialId]?.layers.map((l) => l.textureIds[0]) ?? []);
  return [...new Set([...shown, ...model.textures.keys()])];
}

/** The mean of the colours of the textures a model's materials show, one per material (its first layer's texture; the
 *  materials of the model's geosets, each once, of the full detail level when it has levels: an HD model's other
 *  levels are copies), a team colour texture (replaceable 1 and 2) counting black; `colorOf`: a texture's colour, null
 *  when it has none or can't be read (left out); null when none gives a colour. The editor's dot of a goblin shipyard
 *  ruin (materials: its own texture, its own again, team colour with a second layer) is two thirds of the first
 *  texture's colour, a granary's (three materials, two textures) a third of the first and two thirds of the second
 *  (we-drive 2026-11-17, dots-more and dots-models: LSgr 84 where one of each texture said 94; the Sun Well, four
 *  materials of which three show one water texture, 0.75 of it). A material that is never seen (its first layer's alpha
 *  0 with no alpha track) doesn't count: the HD Ashenvale pier ASpr's walk plane, the diffuse texture again at alpha 0
 *  beside the diffuse and a glow material, leaves the editor's dot the mean of the other two (we-drive 2026-11-18,
 *  branch we-compare-3: core about 182, 152, 95 against 179.5, 149.5, 94.5; with the walk plane it would be 154). */
export async function shownTextureMean(model: { textures: readonly { replaceableId: number; path: string }[]; geosets: readonly { materialId: number; lod?: number }[]; materials: readonly { layers: readonly { textureIds: readonly number[]; alpha?: number; alphaTrack?: unknown }[] }[] },
  colorOf: (tex: { replaceableId: number; path: string }) => Promise<Rgb | null>): Promise<Rgb | null> {
  const top = model.geosets.filter((g) => !g.lod);
  const unseen = (m: number) => { const l = model.materials[m]?.layers[0]; return !!l && l.alpha === 0 && !l.alphaTrack; };
  const materials = [...new Set((top.length ? top : model.geosets).map((g) => g.materialId))].filter((m) => !unseen(m));
  const shown = materials.map((m) => model.materials[m]?.layers[0]?.textureIds[0]).filter((t): t is number => t !== undefined);
  const colors: Rgb[] = [];
  const known = new Map<number, Rgb | null>();
  for (const id of shown) {
    const tex = model.textures[id];
    if (!tex) continue;
    if (tex.replaceableId === 1 || tex.replaceableId === 2) { colors.push([0, 0, 0]); continue; }
    if (!known.has(id)) known.set(id, await colorOf(tex));
    const c = known.get(id);
    if (c) colors.push(c);
  }
  if (!colors.some((c) => c[0] + c[1] + c[2] > 0)) return null;
  return [0, 1, 2].map((k) => colors.reduce((a, c) => a + c[k], 0) / colors.length) as Rgb;
}

/** What a model's minimap colour is looked up with. */
interface ColorLookups {
  /** What the first of these model files that can be read shows; null when none can. */
  look(candidates: string[]): Promise<ModelLook | null>;
  /** The colour of a texture a model names; null when it has none or can't be read. */
  color(path: string): Promise<Rgb | null>;
}

/** The lookups as they are read, nothing kept. */
const readLookups = (readFile: (path: string) => Promise<Uint8Array>): ColorLookups => ({
  look: (candidates) => readModelAs(candidates, readFile, (b) => modelLookAsync(b)).catch(() => null),
  /** HD models name their textures as the artists exported them (.tif); the game stores those as .dds (texpath.ts). */
  color: async (path) => {
    for (const p of neverStoredLast([...new Set([path, ...textureCandidates(path)])])) {
      try { return await mipColorAsync(await readFile(p), p); } catch { /* the next name */ }
    }
    return null;
  },
});

type ColorSkin = Pick<Skin, "file" | "numVar" | "texId" | "texFile" | "reforgedFile">;

/** The minimap colour of a doodad or destructable without its own (useMMColor 0): the smallest mip colour of its
 *  model's first texture (its replaceable texture, trees' for example, where the model asks for one), null when the
 *  model or texture can't be read. The first variation's model stands for all.
 *  `mean`: for a dot, shownTextureMean's colour when it has one. */
export const modelTextureColor = (skin: ColorSkin, readFile: (path: string) => Promise<Uint8Array>, mean = false): Promise<Rgb | null> =>
  skinColor(skin, readLookups(readFile), mean);

async function skinColor(skin: ColorSkin, lookups: ColorLookups, mean: boolean): Promise<Rgb | null> {
  const candidates = [
    modelPath(skin, 0),
    plainModelPath(skin),
    reforgedModelPath(skin, 0),
    skin.reforgedFile ? plainModelPath({ file: skin.reforgedFile, numVar: skin.numVar }) : undefined,
  ].filter((p): p is string => !!p);
  const model = await lookups.look(candidates);
  if (!model) return null;
  const pathOf = (tex: { replaceableId: number; path: string }) => tex.replaceableId === 0 ? tex.path
    : tex.replaceableId === skin.texId && skin.texFile ? (/\.\w{3}$/.test(skin.texFile) ? skin.texFile : `${skin.texFile}.blp`) : "";
  // A model with no textures at all: the editor's dot is white (HD Ashenvale rock ARrk, 249 with its grain).
  if (mean && model.textures.length === 0) return [255, 255, 255];
  if (mean) {
    const m = await shownTextureMean(model, async (tex) => { const path = pathOf(tex); return path ? lookups.color(path) : null; });
    if (m) return m;
  }
  for (const id of textureOrder(model)) {
    const tex = model.textures[id];
    const path = tex && pathOf(tex);
    if (!path) continue;
    return lookups.color(path);
  }
  return null;
}

/** The doodads and destructables the minimap shows, and how (see minimap.ts): those whose type's row (Doodads.slk,
 *  DestructableData.slk; a custom type's base's) has showInMM, in their row's minimap colour (useMMColor) or else
 *  `modelColor`'s of the type (left out when that is null), in the shape of their pathing texture (the map's object
 *  data's first) turned by their angle when it isn't one full square (`pathMask`), else as big a dot as `footprint`
 *  says the texture is, in tiles (1 without one). In the doodads' order (a later one is drawn over an earlier one), as
 *  they stand when this is called; what they look like is looked up once per type and pathing texture, MINIMAP_LOOKUPS
 *  at a time. `live`: false stops it (MinimapStopped) before the next lookup. */
export async function minimapObjects(doodads: readonly (Pick<Placed, "id" | "position"> & { life?: number; angle?: number })[], tables: {
  rows: ReadonlyMap<string, Record<string, string>>;
  bases: ReadonlyMap<string, { base: string; pathTex?: string }>;
  /** `mean`: the colour of a dot (modelTextureColor), not of a shape drawn from its pathing texture's cells. */
  modelColor: (type: string, mean: boolean) => Promise<Rgb | null>;
  footprint: (pathTex: string) => Promise<number>;
  /** The texture's width and height in cells when it is known (a dot reaches the tiles by them, see dotReach);
   *  left out, `footprint` squared. */
  cells?: (pathTex: string) => Promise<[number, number] | null>;
  /** The cells of a pathing texture, drawn as they are; null (or left out): a dot of its `footprint` size. */
  pathMask?: (pathTex: string) => Promise<PathMask | null>;
}, live: () => boolean = always): Promise<MinimapObject[]> {
  const { rows, bases } = tables;
  /** A type with its pathing texture ("": none), and how it is drawn once that is looked up (null: not at all). */
  interface Kind { type: string; r: Record<string, string>; file: string; drawn: Omit<MinimapObject, "x" | "y" | "angle"> | null }
  const kinds = new Map<string, Kind>();
  const placed: { x: number; y: number; angle: number | undefined; kind: Kind }[] = [];
  for (const d of doodads) {
    const type = rows.has(d.id) ? d.id : bases.get(d.id)?.base ?? "";
    const r = rows.get(type);
    if (r?.showInMM !== "1") continue;
    // A destructable placed dead (life 0 %) is a dot like the others, of its row's pathTexDeath (the tree walls have
    // none: "_", the tile they stand in). Most of SnowareBay's 205 dead Northrend tree walls don't show on the
    // editor's export because a dot of one tile (or of 4 x 4 cells off a tile's edge) is faint at 1.6 pixels a tile,
    // not because they are left out (we-drive 2026-11-18, the same walls with life 100 give the same dots).
    const pathTex = bases.get(d.id)?.pathTex ?? (d.life === 0 && r.pathTexDeath !== undefined ? r.pathTexDeath : r.pathTex);
    const file = pathTex && !/^(_|none)$/i.test(pathTex.trim()) ? (/\.\w{3}$/i.test(pathTex) ? pathTex : `${pathTex}.tga`) : "";
    const key = `${type}|${file}`;
    let kind = kinds.get(key);
    if (!kind) kinds.set(key, kind = { type, r, file, drawn: null });
    placed.push({ x: d.position[0], y: d.position[1], angle: d.angle, kind });
  }
  const drawnAs = async ({ type, r, file }: Kind): Promise<Kind["drawn"]> => {
    const mask = await (file ? tables.pathMask?.(file) : null);
    stopUnless(live);
    // Gates, walls and rock spires are drawn as their texture's cells; a texture that is one full square (trees,
    // rocks) stays a dot, which the editor's squares of about that size fit as well (see minimap.ts).
    // A texture that is one full rectangle is a dot of tiles (dotReach, turned by the angle); one with gaps is its cells.
    const shape = !!mask && !mask.cells.every((c) => c);
    // No model colour to read (the palisade has no pathing texture; a model the game doesn't store in this mode, with one):
    // a grey dot, as the editor draws it (we-drive 2026-11-17: LRsr, UGsr, YOi1 and YOig, which Studio left out).
    const rgb = r.useMMColor === "1" ? [Number(r.MMRed), Number(r.MMGreen), Number(r.MMBlue)] as Rgb : await tables.modelColor(type, !shape) ?? (shape ? null : NO_MODEL_RGB);
    if (!rgb) return null;
    if (shape) return { rgb, mask: mask! };
    const size = file ? await tables.footprint(file) : 1;
    // No pathing texture (a palisade): the one tile it stands in.
    // (The doodad's scale makes no difference: tried on HillsbradCreek, TurtleRock and SnowareBay, 0.8 to 1.2.)
    const cells = file ? await tables.cells?.(file) ?? undefined : [0, 0] as [number, number];
    return { rgb, size: file ? size : 0, ...(cells ? { cells } : {}) };
  };
  await Promise.all([...kinds.values()].map((kind) => lookupLane.run(async () => {
    stopUnless(live);
    kind.drawn = await drawnAs(kind);
  })));
  stopUnless(live);
  return placed.flatMap(({ x, y, angle, kind }) => (kind.drawn ? [{ x, y, ...kind.drawn, ...(angle !== undefined ? { angle } : {}) }] : []));
}

/** The graphics mode set (game.graphicsMode), which the game's files are read in. */
export const graphicsMode = (w3: W3Api) => w3.settings.get<string>("game.graphicsMode") ?? "hd";

/** The minimap parameters from the settings (terrain.minimap.*). */
export function minimapSettings(w3: W3Api): Partial<MinimapParams> {
  const cfg = <T,>(key: string) => w3.settings.get<T>(`terrain.minimap.${key}`);
  return {
    groundBrightness: cfg<number>("groundBrightness"),
    groundNoise: cfg<number>("groundNoise"),
    objectRadius: cfg<number>("objectRadius"),
    blurPasses: cfg<number>("blurPasses"),
  };
}

export async function buildMinimap(w3: W3Api, terrain: Terrain, doodads: Placed[],
  readFile: (path: string) => Promise<Uint8Array>, params?: Partial<MinimapParams>, quality = MINIMAP_JPEG_QUALITY): Promise<Uint8Array> {
  const rgba = renderMinimap({ ...await minimapBase(w3, terrain, doodads, readFile), params, savedDots: true });
  return encodeBlp1Jpeg(MINIMAP_SIZE, MINIMAP_SIZE, rgba, quality);
}

/** Whether a resolved game path (`War3.w3mod:_de.w3mod:…`) lies in the 3.0 art layer. */
export const inDeLayer = (stored: string | null) => stored !== null && /:_de\.w3mod:/i.test(stored);

/** What every minimap picture is made of: the ground (minimapGround) and the doodads and destructables shown on the
 *  minimap (doodadObjects). `live`: false stops it (MinimapStopped), nothing more is read; without it the picture is
 *  always the whole one. */
export async function minimapBase(w3: W3Api, terrain: Terrain, doodads: Placed[],
  readFile: (path: string) => Promise<Uint8Array>, live: () => boolean = always): Promise<Omit<MinimapInput, "params">> {
  const ground = await minimapGround(w3, terrain, readFile, live);
  return { ...ground, objects: await doodadObjects(w3, doodads, readFile, live) };
}

/** The part of the picture that needs no placed object: the camera margins, the ground tiles', cliffs' and the water's
 *  colours. */
export async function minimapGround(w3: W3Api, terrain: Terrain,
  readFile: (path: string) => Promise<Uint8Array>, live: () => boolean = always): Promise<Omit<MinimapInput, "params" | "objects">> {
  await applyTilesetWater(w3, terrain);
  // One that is there but can't be read throws: the picture would show another part of the map.
  const w3i = await readMapJson<{ cameraComplements?: number[] }>(w3, "war3map.w3i");
  const m = w3i?.cameraComplements ?? [0, 0, 0, 0];

  /** A texture's colour, null when there is none or it can't be read. In HD and DE the Reforged `_Diffuse` texture
   *  first, as the terrain draws: the World Editor's HD export has its colours (HillsbradCreek's grass 23, 119, 16,
   *  the classic one's 44, 108, 27; we-drive 2026-11-13). */
  const textureColor = (key: string, path: string | null) => {
    if (!path) return Promise.resolve(null);
    const r = keptReader(readFile);
    return lookupLane.run(async () => {
      stopUnless(live);
      return tileColors.get(() => graphicsMode(w3), key, () => (async () => {
        for (const p of hdFirst(path, graphicsMode(w3))) {
          try { return await mipColorAsync(await r.read(p), p); } catch { /* the next */ }
        }
        return null;
      })(), r.keep);
    });
  };
  stopUnless(live);
  const terrainSlk = parseSlk(await w3.game.readText("TerrainArt\\Terrain.slk"));
  const tileRows = new Map(terrainSlk.map((r) => [r.tileID, r]));
  // Under "custom tilesets" 0 the slots show the tileset's own tiles, in the World Editor's saved minimap as in its view
  // (we-compare custom-tilesets-0: its minimap of a reversed list has the tileset's order).
  const drawnTiles = drawnGroundTiles(terrain, ownGroundTiles(terrainSlk, terrain.tileset));
  const colors = new Map<string, Rgb>();
  await Promise.all([...new Set(drawnTiles)].map(async (id) => {
    const row = tileRows.get(id);
    colors.set(id, await textureColor(id, row ? `${row.dir}\\${row.file}.blp` : null) ?? [128, 128, 128]);
  }));
  stopUnless(live);
  // A cliff whose colour isn't known shows its ground's.
  const cliffRows = new Map(parseSlk(await w3.game.readText("TerrainArt\\CliffTypes.slk")).map((r) => [r.cliffID, r]));
  const cliffColors = new Map<string, Rgb | null>();
  await Promise.all([...new Set(terrain.cliffTiles)].map(async (id) => {
    const row = cliffRows.get(id);
    cliffColors.set(id, await textureColor(`cliff:${id}`, row ? `${row.texDir}\\${row.texFile}.blp` : null));
  }));
  stopUnless(live);

  // The tileset's blight texture (UI\WorldEditData.txt, [TileSets]: name,texture), for Export Minimap's Include Blight.
  const tilesets = parseIni(await w3.game.readText("UI\\WorldEditData.txt").catch(() => "")).get("TileSets");
  const blightPath = tilesets?.get(terrain.tileset.toLowerCase())?.split(",")[1]?.trim();
  const blightColor = await textureColor(`blight:${terrain.tileset}`, blightPath ? `${blightPath}.blp` : null);

  const water = parseSlk(await w3.game.readText("TerrainArt\\Water.slk"));
  const wrow = water.find((r) => r.waterID === `${terrain.tileset}Sha`) ?? water.find((r) => r.waterID === "LSha");
  const waterColor: Rgb = wrow ? [Number(wrow.mmRed), Number(wrow.mmGreen), Number(wrow.mmBlue)] : [0, 0, 192];
  const mmAlpha = Number(wrow?.mmAlpha);
  const waterAlpha = wrow?.mmAlpha && Number.isFinite(mmAlpha) ? Math.min(255, Math.max(0, mmAlpha)) / 255 : undefined;

  return {
    terrain, margins: [m[0], m[1], m[2], m[3]], waterColor, waterAlpha, blightColor, drawnTiles,
    tileColor: (id) => colors.get(id) ?? [128, 128, 128],
    cliffColor: (id) => cliffColors.get(id) ?? null,
  };
}

/** The doodads and destructables shown on the minimap (minimapObjects), from the game's and the map's files.
 *  In HD a doodad whose model is stored only under `_DE.w3mod` (EOcr, LCpa, LRsr, UO*, YO*) gets the grey dot, as the World
 *  Editor draws it in its Export Minimap and in the war3mapMap.blp its save writes alike (we-compare 2026-11-17 and branch
 *  we-compare-12, 2026-11-19: 56 such types of minimap-dots-models.w3x), while the terrain view does show such models (the
 *  game's layer fallback). A model the map imports itself is still read. */
async function doodadObjects(w3: W3Api, doodads: Placed[], readFile: (path: string) => Promise<Uint8Array>, live: () => boolean): Promise<MinimapObject[]> {
  const rows = new Map([
    ...parseSlk(await w3.game.readText("Doodads\\Doodads.slk")).map((r) => [r.doodID, r] as const),
    ...parseSlk(await w3.game.readText("Units\\DestructableData.slk")).map((r) => [r.DestructableID, r] as const),
  ]);
  const bases = new Map([...await pathOverrides(w3, "war3map.w3d", "dptx"), ...await pathOverrides(w3, "war3map.w3b", "bptx")]);
  stopUnless(live);
  let skins: Promise<Map<string, Skin>> | null = null;
  /** Where the game stores a path. Asked in batches: one by one they took as long as the reads. */
  const stored = batched((paths: string[]) => w3.game.resolveMany(paths));
  const mode = () => graphicsMode(w3);
  /** keptReader, but a game file that only the 3.0 art layer has (HD falls back to it) isn't found, unless the map imports it. */
  const withoutDe = () => {
    let failed = false;
    const r = keptReader(readFile);
    const read = async (path: string) => {
      if (mode() === "hd" && !modeNames(path.replace(/\//g, "\\"), "hd").some((n) => importedPath(w3, n))) {
        const at = await stored(path).catch(() => { failed = true; return null; });
        if (inDeLayer(at)) throw new Error(`not found: ${path} (only in the 3.0 art layer)`);
      }
      return r.read(path);
    };
    return { read, keep: () => !failed && r.keep() };
  };
  // Each looked up once for this picture, kept for the next one or not. A stopped picture starts no more of them; one that
  // runs is left to end, as another picture may wait for it too.
  const lookups: ColorLookups = {
    look: memo(async (candidates: string[]) => {
      stopUnless(live);
      const r = withoutDe();
      return modelLooks.get(mode, candidates.join("|").toLowerCase(), () => readLookups(r.read).look(candidates), r.keep);
    }, (candidates) => candidates.join("|")),
    color: memo(async (path: string) => {
      stopUnless(live);
      const r = withoutDe();
      return modelTextureColors.get(mode, path.toLowerCase(), () => readLookups(r.read).color(path), r.keep);
    }),
  };
  const modelColor = async (type: string, mean: boolean): Promise<Rgb | null> => {
    try {
      const skin = (await (skins ??= loadSkins(w3))).get(type);
      return skin ? await skinColor(skin, lookups, mean) : null;
    } catch (e) {
      if (e instanceof MinimapStopped) throw e;
      return null;
    }
  };
  // A pathing texture is read and decoded once, for its cells and its size alike (null: unreadable).
  const pathMask = memo((path: string) => {
    const r = keptReader(readFile);
    return pathMasks.get(mode, path.toLowerCase(), () => (async () => {
      const image = (await decodeImageAsync(await r.read(path), path)).mip(0);
      const cells = new Uint8Array(image.width * image.height);
      for (let i = 0; i < cells.length; i++) cells[i] = image.rgba[i * 4] | image.rgba[i * 4 + 1] | image.rgba[i * 4 + 2] ? 1 : 0;
      return { width: image.width, height: image.height, cells };
    })().catch(() => null), r.keep);
  });
  const footprint = async (path: string) => {
    const mask = await pathMask(path);
    return mask ? Math.sqrt(mask.width * mask.height) / CELLS_PER_TILE : 1;
  };
  const cells = async (path: string): Promise<[number, number] | null> => { const mask = await pathMask(path); return mask ? [mask.width, mask.height] : null; };
  return minimapObjects(doodads, { rows, bases, modelColor, footprint, cells, pathMask }, live);
}

/** A partial load's picture outside the open part (minimapexport's PartialPicture): the stored war3mapMap.blp and
 *  war3map.mmp's icons as they are. A file that is absent or can't be read gives none (the picture shows what is
 *  loaded there); nothing is written. `open`: whether a world point lies in the open part. */
export async function partialPicture(w3: W3Api, terrain: Pick<Terrain, "width" | "height" | "offsetX" | "offsetY">, margins: readonly number[],
  open: (x: number, y: number) => boolean): Promise<PartialPicture> {
  const listed = (p: string) => w3.workspace.files().some((f) => f.path.toLowerCase() === p);
  let picture: PartialPicture["picture"] = null;
  if (listed("map/war3mapmap.blp")) {
    picture = await w3.workspace.readBytes("map/war3mapMap.blp").then(async (b) => {
      const mip = (await decodeImageAsync(b, "war3mapMap.blp")).mip(0);
      return { width: mip.width, height: mip.height, rgba: mip.rgba };
    }).catch(() => null);
  }
  const doc = await readMapJson<{ icons?: unknown }>(w3, "war3map.mmp").catch(() => null);
  const area = { width: terrain.width, height: terrain.height, offsetX: terrain.offsetX, offsetY: terrain.offsetY, margins };
  const icons = (Array.isArray(doc?.icons) ? doc.icons as MinimapIcon[] : [])
    .filter((i) => (i?.type === 0 || i?.type === 1 || i?.type === 2) && Number.isFinite(i.x) && Number.isFinite(i.y))
    .map((i) => {
      const [x, y] = iconWorld(area, i.x, i.y);
      return { type: i.type as 0 | 1 | 2, x, y, tint: i.type === 2 && i.color ? [i.color.red, i.color.green, i.color.blue] as Rgb : undefined };
    });
  return { open, picture, icons };
}

/** WorldEditData.txt's keys for the preview icons: gold mine, neutral building, start location, creep camp small and large. */
const ICON_KEYS = ["minimapicongold", "minimapiconneutralbuilding", "minimapiconstartloc", "minimapiconcreepcampsmall", "minimapiconcreepcamplarge"];
const ICON_FALLBACK = ["UI\\MiniMap\\MinimapIcon\\MinimapIconGold.blp", "UI\\MiniMap\\MinimapIcon\\MinimapIconNeutralBuilding.blp", "UI\\MiniMap\\MinimapIcon\\MinimapIconStartLoc.blp", "UI\\MiniMap\\MinimapIconCreepLoc.blp", "UI\\MiniMap\\MinimapIconCreepLoc2.blp"];

/** A preview icon's picture (a map's own import first, through `readFile`), or null when it can't be read. The
 *  game stores some of them only as .dds. */
export async function minimapIconImage(w3: W3Api, type: 0 | 1 | 2 | 3 | 4, readFile: (path: string) => Promise<Uint8Array>): Promise<{ width: number; height: number; rgba: Uint8Array } | null> {
  const data = parseIni(await w3.game.readText("UI\\WorldEditData.txt").catch(() => ""));
  const art = [...data].find(([s]) => s.toLowerCase() === "worldeditart")?.[1];
  const path = art?.get(ICON_KEYS[type]) ?? ICON_FALLBACK[type];
  for (const p of textureCandidates(path)) {
    try {
      const mip = (await decodeImageAsync(await readFile(p), p)).mip(0);
      return { width: mip.width, height: mip.height, rgba: Uint8Array.from(mip.rgba) };
    } catch { /* the next name */ }
  }
  return null;
}

const PLAYABLE_RACES =new Set(["human", "orc", "undead", "nightelf"]);
const GOLD_MINE_ABILITIES = ["Agld", "Abgm", "Aegm"];

/** The minimap icons (war3map.mmp) of the placed units, by the rules in lib/terrain/minimapicons
 *  with the game's unit data and the map's object data (and skin) changes. */
export async function buildMinimapIcons(w3: W3Api, terrain: Terrain, units: Placed[]): Promise<MinimapIcon[]> {
  const w3i = await readMapJson<{ version: number; cameraComplements?: number[] }>(w3, "war3map.w3i");
  const area = { width: terrain.width, height: terrain.height, offsetX: terrain.offsetX, offsetY: terrain.offsetY, margins: w3i?.cameraComplements ?? [0, 0, 0, 0] };
  return minimapIcons(area, units, await iconKinds(w3, w3i));
}

/** Which minimap icon a placed unit gets (0 gold mine, 1 neutral building, null none; start locations are told
 *  apart by their id), by the rules in lib/terrain/minimapicons. `w3i`: the map info, read if not given. */
export async function iconKinds(w3: W3Api, w3i?: { version: number } | null): Promise<(u: { id: string; player?: number }) => 0 | 1 | null> {
  w3i ??= await readMapJson<{ version: number }>(w3, "war3map.w3i");
  const kind = await loadKind(w3, "w3u");
  const mods = new Map([...await objectMods(w3, "war3map.w3u"), ...await objectMods(w3, "war3mapSkin.w3u")]);
  const base = (id: string) => mods.get(id)?.base ?? id;
  const value = (id: string, field: string): string => {
    const own = mods.get(id)?.mods.get(field);
    if (own !== undefined) return String(own);
    const f = kind.fieldById.get(field);
    return (f && kind.defaultValue(base(id), f, 0)) ?? "";
  };
  const ability = kind.fieldById.get("uabi");
  // Neutral Passive: player 15 before 24 players (w3i version 31), else 27.
  const neutralPassive = maxPlayers({ version: w3i?.version ?? 31 }) + 3;
  return (u) => {
    const abilities = ability ? kind.defaultValue(base(u.id), ability, 0) ?? "" : "";
    if (GOLD_MINE_ABILITIES.some((a) => abilities.split(",").includes(a))) return 0;
    if (u.player === neutralPassive && value(u.id, "unbm") === "1" && !PLAYABLE_RACES.has(value(u.id, "urac"))) return 1;
    return null;
  };
}
