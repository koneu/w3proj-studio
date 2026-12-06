// Shadow prediction for a terrain and its doodads (see shadows.ts): terrain
// shadows plus doodad models (opaque and alpha-tested parts). Destructables
// (trees) cast no baked shadows.

import { decodeImageAsync, parseModelAsync } from "../../lib/work/decodepool";
import { mdlCandidates, readModel } from "../../lib/model/mdl";
import type { Model } from "../../lib/model/mdx";
import { neverStoredLast, textureCandidates } from "../../lib/model/texpath";
import { ModeCache, trackImports } from "../../lib/modecache";
import { modelPath, plainModelPath, reforgedModelPath, type loadSkins, type Placed, type Skin } from "./objectskins";
import { parseSlk } from "../../lib/formats/text";
import { ALPHA_CUTOFF, alphaTexturePaths, castShadow, cliffCellHeights, shadowCliffName, shadowCliffVariation, shadowMesh, shadowRampName, rampCellHeights, shadowCellHeights, specialCellHeights, terrainShadows, terrainShadowsInSteps, DEFAULT_SUN, changedCells, castReach, walkReach, type CellRect, type ShadowCaster, type TerrainPart, type AlphaMap, type CliffCells, type ShadowMesh, type Sun } from "./shadows";
import type { SpecialDoodad } from "./pathmap";
import { SPECIAL_FACING, specialBase, specialFootprints, specialTiles, type Footprint, type TileRect } from "./specials";
import type { W3Api } from "../../extensions/api";
import type { Terrain } from "../../lib/terrain/w3e";
import { cliffSlot, cliffTileType, rampSides } from "../../lib/terrain/cliffs";
import { alphaMask, checkTriangles, f32, i16, indices, json, nullable, triangles, type Codec, type Facts } from "./derivedinputs";

type Skins = Awaited<ReturnType<typeof loadSkins>>;

/** A model that was read and casts nothing (no opaque or alpha-tested faces in its most detailed geosets). */
const NO_FACES = "no casting faces" as const;

/** A model's shadow as recorded (derivedinputs.ts): its casting triangles, NO_FACES, or unreadable (`there`: read but
 *  not parsable). Its alpha maps are facts of their own, one a texture (`alpha:<path>`): decoded, `alphaMaps` is empty
 *  and `alphaPaths` names them. */
type MeshFact = ShadowMesh | typeof NO_FACES | { unreadable: true; there: boolean };
/** `codec` with each object's encoding kept while the object lives: the meshes and alpha maps are the session's cached
 *  ones (`meshes`), recorded again on every save. */
function keptEncoding<T>(codec: Codec<T>): Codec<T> {
  const kept = new WeakMap<object, unknown>();
  return {
    encode: (v) => {
      if (typeof v !== "object" || v === null) return codec.encode(v);
      if (!kept.has(v)) kept.set(v, codec.encode(v));
      return kept.get(v);
    },
    decode: codec.decode,
  };
}
const alphaFact = keptEncoding(alphaMask(ALPHA_CUTOFF));
export const meshFact: Codec<MeshFact> = keptEncoding<MeshFact>({
  encode: (m) => {
    if (typeof m === "string" || "unreadable" in m) return m;
    // Without alpha maps no face is alpha-tested (castShadow): the texture coordinates aren't needed.
    const alpha = !!(m.alphaMaps?.length && m.uvs && m.faceAlpha);
    if (alpha && m.alphaPaths?.length !== m.alphaMaps!.length) throw new Error("a model's alpha maps without their textures");
    const w = compactMesh(m, alpha);
    return {
      p: f32.encode(w.positions), f: indices.encode(w.faces),
      ...(alpha ? { ua: f32.encode(w.uvs!), far: alphaRuns(w.faceAlpha!), ap: m.alphaPaths!.map((p) => p.toLowerCase()) } : {}),
    };
  },
  decode: (j) => {
    if (j === NO_FACES) return NO_FACES;
    const o = j as Record<string, unknown>;
    if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("not a model's shadow");
    if (o.unreadable === true && typeof o.there === "boolean") return { unreadable: true, there: o.there };
    const positions = f32.decode(o.p), faces = indices.decode(o.f);
    checkTriangles(positions.length, faces);
    if (o.ap === undefined) return { positions, faces };
    if (!Array.isArray(o.ap) || !o.ap.every((p) => typeof p === "string")) throw new Error("not alpha maps");
    const alphaPaths = o.ap as string[], vertices = positions.length / 3;
    let uvs: Float32Array, faceAlpha: Int16Array;
    if (o.ua !== undefined) {
      // Format /2: the coordinates of the alpha-tested faces' vertices only, which come first (compactMesh).
      const ua = f32.decode(o.ua);
      faceAlpha = alphaRunsDecode(o.far, faces.length / 3, alphaPaths.length);
      if (ua.length % 2 || ua.length / 2 > vertices) throw new Error("not a model's shadow");
      for (let f = 0; f < faceAlpha.length; f++) {
        if (faceAlpha[f] >= 0 && Math.max(faces[f * 3], faces[f * 3 + 1], faces[f * 3 + 2]) >= ua.length / 2) throw new Error("not a model's shadow");
      }
      uvs = new Float32Array(vertices * 2);
      uvs.set(ua);
    } else {
      uvs = f32.decode(o.uv);
      faceAlpha = i16.decode(o.fa);
      if (uvs.length !== vertices * 2 || faceAlpha.length !== faces.length / 3 || faceAlpha.some((a) => a < -1 || a >= alphaPaths.length)) throw new Error("not a model's shadow");
    }
    return { positions, faces, uvs, faceAlpha, alphaMaps: [], alphaPaths };
  },
});

/** Each face's alpha map (-1: solid) as runs: the map, how many faces in a row; a geoset's faces share one. */
function alphaRuns(fa: Int16Array): number[] {
  const out: number[] = [];
  for (let i = 0; i < fa.length; i++) {
    if (i && fa[i] === fa[i - 1]) out[out.length - 1]++;
    else out.push(fa[i], 1);
  }
  return out;
}
function alphaRunsDecode(j: unknown, faces: number, maps: number): Int16Array {
  const bad = () => new Error("not a model's shadow");
  if (!Array.isArray(j) || j.length % 2) throw bad();
  const out = new Int16Array(faces);
  let at = 0;
  for (let i = 0; i < j.length; i += 2) {
    const a = j[i], n = j[i + 1];
    if (!Number.isInteger(a) || a < -1 || a >= maps || !Number.isInteger(n) || n < 1 || n > faces - at) throw bad();
    out.fill(a, at, at + n);
    at += n;
  }
  if (at !== faces) throw bad();
  return out;
}

/** The mesh as recorded, with what castShadow reads of it the same bit for bit:
 *  - each vertex once (the same position, and where an alpha-tested face uses it the same texture coordinates): the
 *    geosets repeat them at every seam of normals and coordinates. Every vertex stays, used by a face or not
 *    (castShadow's bounds are of all);
 *  - the vertices of alpha-tested faces first, and only theirs with texture coordinates (`uvs`): no other face reads
 *    them. The order of vertices doesn't matter (each is projected on its own; the bounds are their least and most);
 *  - no face with a corner twice (projected flat: castShadow skips it), none twice over (the same corners in the same
 *    order and alpha map: the same heights, of which the lowest counts); the others in their order. */
function compactMesh(m: ShadowMesh, alpha: boolean): { positions: Float32Array; uvs?: Float32Array; faces: Uint32Array; faceAlpha?: Int16Array } {
  const n = m.positions.length / 3, bits = new Uint32Array(m.positions.buffer, m.positions.byteOffset, m.positions.length);
  const uvBits = alpha && m.uvs ? new Uint32Array(m.uvs.buffer, m.uvs.byteOffset, m.uvs.length) : null;
  const fa = alpha ? m.faceAlpha : undefined;
  const alphaUsed = new Uint8Array(n);
  if (uvBits && fa) for (let f = 0; f < fa.length; f++) if (fa[f] >= 0) alphaUsed[m.faces[f * 3]] = alphaUsed[m.faces[f * 3 + 1]] = alphaUsed[m.faces[f * 3 + 2]] = 1;
  const index = new Map<string, number>(), remap = new Uint32Array(n);
  const positions: number[] = [], uvs: number[] = [];
  for (const pass of [1, 0]) {
    for (let i = 0; i < n; i++) {
      if (alphaUsed[i] !== pass) continue;
      const key = `${bits[i * 3]},${bits[i * 3 + 1]},${bits[i * 3 + 2]}${pass ? `,${uvBits![i * 2]},${uvBits![i * 2 + 1]}` : ""}`;
      let at = index.get(key);
      if (at === undefined) {
        at = index.size;
        index.set(key, at);
        positions.push(m.positions[i * 3], m.positions[i * 3 + 1], m.positions[i * 3 + 2]);
        if (pass) uvs.push(m.uvs![i * 2], m.uvs![i * 2 + 1]);
      }
      remap[i] = at;
    }
  }
  const faces: number[] = [], faceAlpha: number[] = [], seen = new Set<string>();
  for (let f = 0; f < m.faces.length / 3; f++) {
    const a = remap[m.faces[f * 3]], b = remap[m.faces[f * 3 + 1]], c = remap[m.faces[f * 3 + 2]], k = fa ? fa[f] : -1;
    if (a === b || b === c || a === c) continue;
    const key = `${a},${b},${c},${k}`;
    if (seen.has(key)) continue;
    seen.add(key);
    faces.push(a, b, c);
    faceAlpha.push(k);
  }
  return {
    positions: Float32Array.from(positions), faces: Uint32Array.from(faces),
    ...(uvBits ? { uvs: Float32Array.from(uvs), faceAlpha: Int16Array.from(faceAlpha) } : {}),
  };
}
const cliffTypeList = json<[string, string, string][]>((v) => Array.isArray(v) && v.every((r) => Array.isArray(r) && r.length === 3 && r.every((s) => typeof s === "string")), "cliff types");

/** Casting triangles by graphics mode and model path (shared by all editors; HD and Classic models share paths). */
const meshes = new ModeCache<ShadowMesh | typeof NO_FACES>();

/** Forgets the casting triangles of every model read (the app smoke's way to make a calculation read the game again). */
export function clearShadowMeshes(): void { meshes.clear(); clearCliffHeights(); meshGeneration++; }
/** Counts clearShadowMeshes: what a ShadowMemo was made under. */
let meshGeneration = 0;

/** What a prediction was made from and came to, kept so the next one for nearly the same state (an edit, the doodads
 *  or terrain a little changed) works out only the cells that can differ (predictShadows' `memo`). The kept state is
 *  never changed, so a clone shares it. */
export class ShadowMemo {
  /** @internal */
  state: { w: number; h: number; offsetX: number; offsetY: number; heights: Float32Array; doodads: Placed[]; skins: Skins; sun: string; art: string; generation: number; result: Uint8Array } | null = null;
  /** How many cells the last prediction worked out: all of them without a state to build on. For tests and measuring. */
  lastCells = 0;
  clone(): ShadowMemo {
    const m = new ShadowMemo();
    m.state = this.state;
    return m;
  }
}

/** A placed doodad as the shadows read it: what makes its shadow different. */
const doodadKey = (d: Placed) => `${d.id}|${d.variation}|${d.position.join(",")}|${d.angle}|${d.scale.join(",")}`;

/** The doodads that are in only one of two lists (counted: a doodad twice over is two). */
function doodadsApart(a: readonly Placed[], b: readonly Placed[]): Placed[] {
  const count = new Map<string, { n: number; d: Placed }>();
  for (const d of a) { const k = doodadKey(d), e = count.get(k); if (e) e.n++; else count.set(k, { n: 1, d }); }
  const out: Placed[] = [];
  for (const d of b) { const e = count.get(doodadKey(d)); if (e && e.n > 0) e.n--; else out.push(d); }
  for (const e of count.values()) for (let i = 0; i < e.n; i++) out.push(e.d);
  return out;
}

const joinRects = (a: CellRect | null, b: CellRect | null): CellRect | null =>
  !a ? b : !b ? a : { x0: Math.min(a.x0, b.x0), y0: Math.min(a.y0, b.y0), x1: Math.max(a.x1, b.x1), y1: Math.max(a.y1, b.y1) };

async function alphaMap(path: string, readFile: (path: string) => Promise<Uint8Array>): Promise<AlphaMap | null> {
  // Reforged names .tif/.blp sources the game ships as .dds; a .tif is never there, so last.
  for (const p of neverStoredLast([...new Set([...textureCandidates(path), ...textureCandidates(path.replace(/\.\w+$/, ".blp"))])])) {
    try {
      const mip = (await decodeImageAsync(await readFile(p), p)).mip(0);
      const alpha = new Uint8Array(mip.width * mip.height);
      for (let i = 0; i < alpha.length; i++) alpha[i] = mip.rgba[i * 4 + 3];
      return { width: mip.width, height: mip.height, alpha };
    } catch { /* next variant */ }
  }
  return null;
}

const parseAsync = (bytes: Uint8Array) => parseModelAsync(bytes);

/** modelMesh's key in `failed` for a model file that was there (read) but couldn't be used. */
const thereKey = (artMode: () => string, path: string) => `${artMode()}|${path.toLowerCase()}|there`;
/** A model file that was read but couldn't be parsed. */
class Unparsable extends Error {}

/** A model's casting triangles; NO_FACES when it was read and casts nothing; null when it can't be read. A failed read
 *  isn't kept for the session (the next prediction tries again); within one prediction, or a set of them sharing
 *  `failed`, it's tried once. A file that was there but couldn't be parsed is in `failed` under thereKey as well. */
function modelMesh(path: string, readFile: (path: string) => Promise<Uint8Array>, artMode: () => string, failed: Set<string>): Promise<ShadowMesh | typeof NO_FACES | null> {
  const key = `${artMode()}|${path.toLowerCase()}`;
  if (failed.has(key)) return Promise.resolve(null);
  // A mesh made from the map's own import (the model or a texture) isn't kept: another project, or this one after the
  // import changed, has other files under the path.
  const t = trackImports(readFile);
  return meshes.get(artMode, path.toLowerCase(), async () => {
    // Exactly this file, either form (predictShadows asks for the .mdl names after the .mdx ones, as readModel).
    const bytes = await t.read(path);
    let model;
    try { model = await parseModelAsync(bytes); } catch (e) { throw new Unparsable(String(e)); }
    const maps = new Map<string, AlphaMap | null>();
    // Classic art: the editor casts alpha-tested geosets whole, their textures' holes included (we-drive, branch
    // we-shadow-3, SD: LRrk's ten variations and eight turns, 984 cells; whole quads 983 of them and 5 more, with the
    // alpha test 659 and 3 more).
    if (artMode() !== "sd") for (const p of alphaTexturePaths(model)) maps.set(p, await alphaMap(p, t.read));
    return shadowMesh(model, (p) => maps.get(p) ?? null) ?? NO_FACES;
  }, () => !t.own()).catch((e: unknown) => {
    failed.add(key);
    if (e instanceof Unparsable) failed.add(thereKey(artMode, path));
    return null;
  });
}

/** Cliff models' heights for the shadows (shadows.ts cliffCellHeights) by graphics mode and model path; null when the
 *  model can't be read. CliffTypes.slk's model folders by mode, the same way. */
const cliffHeights = new ModeCache<Float32Array | null>();
const cliffDirs = new ModeCache<Map<string, { cliff: string; ramp: string }>>();
/** Ramp models' triangles for the shadows (rampCellHeights reads them per tile) by mode and path; null: unreadable. */
const rampMeshes = new ModeCache<{ positions: number[]; faces: number[] } | null>();
/** Special doodads' triangles for the shadows (specialCellHeights) by mode and path; null: unreadable. */
const specialMeshes = new ModeCache<{ positions: number[]; faces: number[] } | null>();

/** A model's most detailed triangles, in its own space. */
function modelTriangles(model: Model): { positions: number[]; faces: number[] } {
  const positions: number[] = [], faces: number[] = [];
  for (const g of model.geosets) {
    if (g.lod > 0) continue;
    const base = positions.length / 3;
    positions.push(...g.positions);
    for (const f of g.faces) faces.push(base + f);
  }
  return { positions, faces };
}

/** The most variations a cliff model name is looked for with (the game's have 1 to 3; the w3e keeps 0 to 15). */
const MAX_CLIFF_VARIATIONS = 16;

/** Forgets the cliff heights read (with clearShadowMeshes). */
function clearCliffHeights(): void { cliffHeights.clear(); cliffDirs.clear(); rampMeshes.clear(); specialMeshes.clear(); }

/** The cliff tiles' heights for the terrain's shadows: per tile, the model shadowCliffName names in its cliff type's
 *  folder (CliffTypes.slk `cliffModelDir`; the tile's type as cliffTileType takes it, as the renderer does (measured on ct-g.w3x,
 *  shadowmap.test.ts, branch fix-cliff-type-rules), and the bottom-left corner's variation, a variation the name doesn't
 *  have counted round its variations: shadowCliffVariation; we-drive, branch we-shadow-4: variation 3 on BAAB and BBAA,
 *  which have two, reads variation 1, make-shadow-probes.mjs shadow-cliffvar: 0 cells off, 383 with variation 0); a
 *  ramp side's tiles from its ramp model (shadowRampName). Undefined when the cliff types can't be read; a tile whose
 *  model can't be read is taken as ground (shadowCellHeights). */
async function shadowCliffs(t: Terrain, readFile: (path: string) => Promise<Uint8Array>, artMode: () => string,
  specials: readonly SpecialShadow[] = [], facts?: Facts): Promise<CliffCells | undefined> {
  const fact = <T,>(key: string, live: () => Promise<T>, codec: Codec<T>, absent: T) => (facts ? facts.getAsync(key, live, codec, absent) : live());
  const tw = t.width - 1, tiles: number[] = [];
  for (let ty = 0; ty < t.height - 1; ty++) {
    for (let tx = 0; tx < tw; tx++) {
      const cs = [t.corners[ty * t.width + tx], t.corners[ty * t.width + tx + 1], t.corners[(ty + 1) * t.width + tx], t.corners[(ty + 1) * t.width + tx + 1]];
      if (cs.every((c) => c.layer === cs[0].layer) || cs.every((c) => c.ramp)) continue;
      const low = Math.min(...cs.map((c) => c.layer));
      if (cs.every((c) => c.layer - low <= 2)) tiles.push(ty * tw + tx);
    }
  }
  if (!tiles.length && !specials.length) return undefined;
  // The special doodads' tiles, all of their footprints', read from their models (shadows.ts specialCellHeights).
  const special = new Map<number, Float32Array>();
  for (const sp of specials) {
    const rd = trackImports(readFile);
    const mesh = await fact(`special:${sp.path.toLowerCase()}`, () => specialMeshes.get(artMode, sp.path.toLowerCase(), async () => {
      try {
        const m = modelTriangles(await readModel([sp.path], rd.read, parseAsync));
        return m.faces.length ? m : null;
      } catch { return null; }
    }, () => !rd.own()), nullable(triangles), null);
    if (!mesh) continue;
    const { x0, y0, x1, y1 } = sp.tiles, base = specialBase(t, sp.tiles);
    for (let ty = Math.max(0, y0); ty <= Math.min(t.height - 2, y1); ty++) {
      for (let tx = Math.max(0, x0); tx <= Math.min(tw - 1, x1); tx++) {
        const cs = [t.corners[ty * t.width + tx], t.corners[ty * t.width + tx + 1], t.corners[(ty + 1) * t.width + tx], t.corners[(ty + 1) * t.width + tx + 1]];
        // Over the footprint's lowest layer, where shadowCellHeights adds the tile's own.
        const lift = base - (Math.min(...cs.map((c) => c.layer)) - 2) * 128;
        special.set(ty * tw + tx, specialCellHeights(mesh.positions, mesh.faces, x1 - x0 + 1, y1 - y0 + 1, SPECIAL_FACING, tx - x0, ty - y0).map((z) => z + lift));
      }
    }
  }
  const withSpecials = (cells: (tx: number, ty: number) => Float32Array | null): CliffCells =>
    Object.assign((tx: number, ty: number) => special.get(ty * tw + tx) ?? cells(tx, ty), { special: (tx: number, ty: number) => special.has(ty * tw + tx) });
  if (!tiles.length) return withSpecials(() => null);
  const dirsRead = trackImports(readFile);
  const dirList = await fact("cliffTypes", () => cliffDirs.get(artMode, "CliffTypes", async () => {
    const rows = parseSlk(new TextDecoder().decode(await dirsRead.read("TerrainArt\\CliffTypes.slk")));
    return new Map(rows.filter((r) => r.cliffID && r.cliffModelDir).map((r) => [r.cliffID, { cliff: r.cliffModelDir, ramp: r.rampModelDir ?? "" }]));
  }, () => !dirsRead.own()).then((m) => [...m].map(([id, d]): [string, string, string] => [id, d.cliff, d.ramp]), () => null), nullable(cliffTypeList), null);
  const dirs = dirList && new Map(dirList.map(([id, cliff, ramp]) => [id, { cliff, ramp }]));
  if (!dirs) return special.size ? withSpecials(() => null) : undefined;
  const list = t.cliffTiles.map((id) => dirs.get(id));
  // A model that can't be read is kept as null for the mode (most are variations the cliff type doesn't have, read
  // again on every prediction otherwise): before and after of a save agree on it. clearShadowMeshes forgets it.
  const heights = (path: string) => {
    const rd = trackImports(readFile);
    return fact(`cliff:${path.toLowerCase()}`, () => cliffHeights.get(artMode, path.toLowerCase(), async () => {
      try {
        const { positions, faces } = modelTriangles(await readModel([path], rd.read, parseAsync));
        return faces.length ? cliffCellHeights(positions, faces) : null;
      } catch { return null; }
    }, () => !rd.own()), nullable(f32), null);
  };
  const byTile = new Map<number, Float32Array>();
  // Ramp sides (the tiles where a ramp meets the cliff beside it, in twos): from the ramp model shadowRampName names in
  // the cliff type's ramp folder (its bottom-left corner's type, as drawn; variation 0), where it can be read; the
  // others, and the side's flat tile, as any other tile.
  for (const side of rampSides(t)) {
    const dir = (list[cliffSlot(side.outer[0].cliffTexture)] ?? list[0])?.ramp;
    if (!dir) continue;
    const path = `Doodads\\Terrain\\${dir}\\${dir}${shadowRampName(side.outer, side.base)}0.mdx`;
    const rd = trackImports(readFile);
    const mesh = await fact(`ramp:${path.toLowerCase()}`, () => rampMeshes.get(artMode, path.toLowerCase(), async () => {
      try {
        const m = modelTriangles(await readModel([path], rd.read, parseAsync));
        return m.faces.length ? m : null;
      } catch { return null; }
    }, () => !rd.own()), nullable(triangles), null);
    if (!mesh) continue;
    for (const i of side.tiles) {
      const tx = i % tw, ty = (i - tx) / tw;
      const cs = [t.corners[ty * t.width + tx], t.corners[ty * t.width + tx + 1], t.corners[(ty + 1) * t.width + tx], t.corners[(ty + 1) * t.width + tx + 1]];
      // Over the side's base, where shadowCellHeights adds the tile's own lowest layer.
      const lift = (side.base - Math.min(...cs.map((c) => c.layer))) * 128;
      byTile.set(i, rampCellHeights(mesh.positions, mesh.faces, tx - side.x, ty - side.y).map((z) => z + lift));
    }
  }
  /** How many variations a name has (0, 1, … read until one is missing). */
  const counts = new Map<string, number>();
  const variations = async (stem: string) => {
    let n = counts.get(stem);
    if (n === undefined) {
      n = 0;
      while (n < MAX_CLIFF_VARIATIONS && await heights(`${stem}${n}.mdx`)) n++;
      counts.set(stem, n);
    }
    return n;
  };
  for (const i of tiles) {
    if (byTile.has(i) || special.has(i)) continue;
    const tx = i % tw, ty = (i - tx) / tw, bl = t.corners[ty * t.width + tx];
    const dir = (list[cliffTileType(t, tx, ty, list.length)] ?? list[0])?.cliff;
    if (!dir) continue;
    const stem = `Doodads\\Terrain\\${dir}\\${dir}${shadowCliffName(t, tx, ty)}`;
    const n = await variations(stem);
    const found = n ? await heights(`${stem}${shadowCliffVariation(bl.cliffVariation, n)}.mdx`) : null;
    if (found) byTile.set(i, found);
  }
  return withSpecials((tx, ty) => byTile.get(ty * tw + tx) ?? null);
}

/** specialShadows with the footprints read (specials.ts specialFootprints; one that can't be read is one tile, as the
 *  special is drawn then): what the shadow calculations pass predictShadows. */
export async function readSpecialShadows(w3: W3Api, specials: readonly SpecialDoodad[], skins: Skins,
  readFile: (path: string) => Promise<Uint8Array>, facts?: Facts): Promise<SpecialShadow[]> {
  if (!specials.length) return [];
  const sizes = await specialFootprints(w3, specials, readFile, facts).catch(() => new Map<string, Footprint>());
  return specialShadows(specials, skins, (id) => sizes.get(id));
}

/** A special doodad for the shadows: its model and the tiles its footprint covers (specials.ts specialTiles). */
export interface SpecialShadow { path: string; tiles: TileRect }

/** The special doodads (war3map.doo's second list) for predictShadows: those with a model in `skins`, by their footprint
 *  (`footprint`: specials.ts specialFootprints; one tile when it isn't known, as they are drawn). */
export function specialShadows(specials: readonly SpecialDoodad[], skins: Skins, footprint: (id: string) => Footprint | undefined): SpecialShadow[] {
  const out: SpecialShadow[] = [];
  for (const sp of specials) {
    const skin = skins.get(sp.id);
    if (!skin?.file) continue;
    out.push({ path: `${skin.file.replace(/\.(mdl|mdx)$/i, "")}${skin.numVar > 1 ? 0 : ""}.mdx`, tiles: specialTiles(sp, footprint(sp.id)) });
  }
  return out;
}

/** What a prediction could not use: `wanted` doodads whose model should cast a shadow, `unreadable` of those whose model
 *  (or its texture data) couldn't be read. `failed`: the models that couldn't be read, by mode and path; predictions
 *  sharing it read each failed model once and agree on it (the save's before/after diff, where a model read in one and
 *  not the other would wipe or add its baked shadow). */
export type ShadowStats = { wanted: number; unreadable: number; failed?: Set<string> };

/** How many doodad and destructable types with a model the skins have: what tells whether the game's tables were read.
 *  Not `skins.size`: the built-in few (start location, random objects) are always there, and the map's own custom types
 *  of a base no table gave have no model. Skins made from recorded facts (projectfiles.ts factSkins) carry the count the
 *  whole map's had. */
export function doodadTypes(skins: Skins): number {
  const fixed = (skins as { doodadTypes?: number }).doodadTypes;
  if (fixed !== undefined) return fixed;
  let n = 0;
  for (const s of skins.values()) if ((s.kind === "w3d" || s.kind === "w3b") && s.file) n++;
  return n;
}

/** Whether a calculated shadow map may replace the stored one. Nothing wanted from models, or all of them readable:
 *  write. Every wanted model unreadable (the game's files can't be opened): refuse, the result would be cliffs only.
 *  Some unreadable: write, and say how many objects were left out. `types`: doodadTypes of the skins (0 with doodads
 *  placed: the game's object tables weren't read, refuse). */
export function shadowVerdict(stats: ShadowStats, doodads: number, types: number): { write: boolean; leftOut: number; problem?: string } {
  if (doodads > 0 && types === 0) return { write: false, leftOut: doodads, problem: "the game's object tables couldn't be read (is the game folder set?)" };
  if (stats.wanted > 0 && stats.unreadable === stats.wanted) return { write: false, leftOut: stats.unreadable, problem: `none of the ${stats.wanted} doodad models could be read (is the game folder set?)` };
  return { write: true, leftOut: stats.unreadable };
}

/** Model paths tried for a doodad's shadow: own variation, unnumbered Classic file (YSw5), and DE's HD fallback (EW00/ET00/EMt0). */
function shadowPaths(skin: Pick<Skin, "file" | "numVar" | "reforgedFile">, variation: number): string[] {
  const out = [modelPath(skin, variation)];
  const plain = plainModelPath(skin);
  if (plain) out.push(plain);
  const reforged = reforgedModelPath(skin, variation);
  if (reforged) out.push(reforged);
  if (skin.reforgedFile) {
    const rPlain = plainModelPath({ file: skin.reforgedFile, numVar: skin.numVar });
    if (rPlain) out.push(rPlain);
  }
  return out;
}

/** `pause`: the terrain's part is done a few rows at a time, waiting for it in between (the terrain view, where it
 *  would hold up the page for a second or two on a big map); it returning false stops the work (rejects).
 *  `artMode`: the graphics mode `readFile` reads in (game.graphicsMode), which the models' meshes are kept by.
 *  `specials`: the special doodads (specialShadows), whose tiles are read from their models instead of the cliffs'.
 *  `facts`: what is read of the game's models recorded, or taken from a record instead (derivedinputs.ts).
 *  `memo`: what an earlier prediction (this one's, or one of a state the same up to a few edits) was made from: where it
 *  still fits (the same sun, skins, graphics mode, terrain size) only the cells the edits can change are worked out
 *  again (the terrain's heights that differ, and the shadows of the doodads that were added, removed or changed, with
 *  how far a walk toward the sun reaches), the others are the memo's; the memo then holds this prediction. */
export async function predictShadows(terrain: Terrain, doodads: Placed[], skins: Skins, baseOf: (id: string) => string | undefined,
  readFile: (path: string) => Promise<Uint8Array>, sun?: Sun, pause?: () => Promise<boolean>, artMode: () => string = () => "",
  stats?: ShadowStats, specials: readonly SpecialShadow[] = [], facts?: Facts, memo?: ShadowMemo): Promise<Uint8Array> {
  const cliffs = await shadowCliffs(terrain, readFile, artMode, specials, facts);
  const heights = shadowCellHeights(terrain, cliffs);
  const w = (terrain.width - 1) * 4, h = (terrain.height - 1) * 4, light = sun ?? DEFAULT_SUN, art = artMode();
  const prior = memo?.state;
  const fits = !!prior && prior.w === w && prior.h === h && prior.offsetX === terrain.offsetX && prior.offsetY === terrain.offsetY
    && prior.skins === skins && prior.sun === `${light.azimuth},${light.elevation}` && prior.art === art && prior.generation === meshGeneration;
  let since = performance.now();
  const failed = stats?.failed ?? new Set<string>();
  const modelMeshOf = (path: string): Promise<ShadowMesh | typeof NO_FACES | null> => {
    if (!facts) return modelMesh(path, readFile, artMode, failed);
    return facts.getAsync(`mesh:${path.toLowerCase()}`, async (): Promise<MeshFact> => {
      const m = await modelMesh(path, readFile, artMode, failed);
      return m === null ? { unreadable: true, there: failed.has(thereKey(artMode, path)) } : m;
    }, meshFact, { unreadable: true, there: false }).then((m) => {
      if (typeof m === "string") return m;
      if (!("unreadable" in m)) {
        // Each alpha map once a texture: recorded beside the mesh, or replayed into it.
        const maps = (m.alphaPaths ?? []).map((p, i) => facts.get(`alpha:${p.toLowerCase()}`, () => m.alphaMaps![i], alphaFact, { width: 1, height: 1, alpha: new Uint8Array(1) }));
        return facts.replaying ? { ...m, alphaMaps: maps } : m;
      }
      // Replayed: the read's "there but unparsable", which decides whether its .mdl names are tried.
      if (m.there) failed.add(thereKey(artMode, path));
      return null;
    });
  };
  // What this prediction has to work out: everything, or (from a memo that fits) the area the edits can change.
  const doodadCaster = async (d: Placed): Promise<ShadowCaster | null> => {
    const skin = skins.get(d.id) ?? skins.get(baseOf(d.id) ?? "");
    // Doodads whose table says shadow=0 (corn, flowers, …) aren't in the World Editor's war3map.shd.
    if (!skin || skin.kind !== "w3d" || skin.bakesShadow === false) return null;
    let mesh: ShadowMesh | typeof NO_FACES | null = null;
    const paths = shadowPaths(skin, d.variation);
    for (const path of paths) {
      mesh = await modelMeshOf(path);
      if (mesh !== null) break;
    }
    // A model the map only has as MDL text: its .mdl names, when none of the .mdx files is there (readModel).
    if (mesh === null && !paths.some((p) => failed.has(thereKey(artMode, p)))) {
      for (const path of mdlCandidates(paths)) {
        mesh = await modelMeshOf(path);
        if (mesh !== null) break;
      }
    }
    // Only a model that couldn't be read is unreadable; one read with nothing to cast is used (as nothing).
    if (stats) { stats.wanted++; if (mesh === null) stats.unreadable++; }
    // The model's own scale on top of the placed one, as it is drawn: in HD its defScale:hd (objects.ts
    // doodadModelScale). The World Editor's HD Calculate Shadows bakes the shadow of the model at that size
    // (we-compare shadow-defscale-hd, branch we-compare-9: the cage LOce 0.75 shades about half the cells, the
    // RuinFountain ZOfo 1.45 about twice as many).
    const k = skin.modelScale;
    const scale: [number, number, number] = [d.scale[0] * k, d.scale[1] * k, d.scale[2] * k];
    return mesh && mesh !== NO_FACES ? { mesh, x: d.position[0], y: d.position[1], z: d.position[2], angle: d.angle, scale } : null;
  };
  const stillWanted = async () => {
    if (pause && performance.now() - since > 8) {
      if (!(await pause())) throw new Error("superseded");
      since = performance.now();
    }
  };
  let area: CellRect | null = null;
  if (fits) {
    // The heights that differ reach every cell whose walk toward the sun passes them; a doodad that was added, removed
    // or changed, the cells its shadow (old and new) can fall on.
    const moved = changedCells(prior!.heights, heights, w);
    if (moved) {
      let top = -Infinity, bottom = Infinity;
      for (const a of [prior!.heights, heights]) for (const v of a) { if (v > top) top = v; if (v < bottom) bottom = v; }
      area = walkReach(moved, w, h, light, top, bottom);
    }
    for (const d of doodadsApart(prior!.doodads, doodads)) {
      await stillWanted();
      const c = await doodadCaster(d);
      if (c) area = joinRects(area, castReach(terrain, c, light));
    }
    // Nothing differs: the memo's own prediction.
    if (!area) { memo!.lastCells = 0; memo!.state = { ...prior!, doodads }; return prior!.result; }
  }
  const part: TerrainPart = { heights, ...(area ? { base: prior!.result, area } : {}) };
  const out = pause ? await terrainShadowsInSteps(terrain, sun, pause, cliffs, part) : terrainShadows(terrain, sun, cliffs, part);
  since = performance.now();
  for (const d of doodads) {
    await stillWanted();
    const caster = await doodadCaster(d);
    if (caster) castShadow(out, terrain, caster, sun, heights, area ?? undefined);
  }
  if (memo) {
    memo.lastCells = area ? (area.x1 - area.x0 + 1) * (area.y1 - area.y0 + 1) : w * h;
    memo.state = { w, h, offsetX: terrain.offsetX, offsetY: terrain.offsetY, heights, doodads, skins, sun: `${light.azimuth},${light.elevation}`, art, generation: meshGeneration, result: out };
  }
  return out;
}
