// Cliff models. A tile whose four corners sit on different layers is drawn
// with a model from the cliff type's folder, named after the corners' layers
// relative to the lowest one (A = lowest, B = +1, C = +2) in the order
// bottom-left, top-left, top-right, bottom-right, plus a variation number:
// Doodads\Terrain\Cliffs\CliffsAABA0.mdx. The model's replaceable texture 11
// is the cliff type's texture; Reforged cliff models instead name placeholder
// textures (#ignore_Cliffs\Cliff1_Diffuse…; the city ramps plain Textures\white…) that stand for its HD set.
// Ramps: see planCliffs.

import type { Mat4 } from "../../lib/model/renderer";
import type { ModelRequest } from "./objects";
import type { Terrain } from "../../lib/terrain/w3e";
import { cliffSlot, cliffTileType, rampSideAt, rampSideTile, type RampSide } from "../../lib/terrain/cliffs";

/** A Reforged cliff model's texture as drawn: its placeholders for the cliff type's HD set become that set
 *  (TerrainArt\CityScape\City_Cliff1_Diffuse.blp). The Cliffs models name Doodads\Terrain\#ignore_Cliffs\Cliff1_…,
 *  the City cliffs (CityCliffs) ReplaceableTextures\Cliff\Cliff1_…, a file the game doesn't have (drawn white
 *  before: OrcX02_03's city walls). Other paths stay. `slot` (hdSlots: "_Diffuse"…), when given, is the part of the
 *  set: the placeholder's own name can be wrong (the HD cave CliffDoodadCave lists Cliff1_ORM in its diffuse slot and
 *  Cliff1_Diffuse in its ORM slot, which drew it white). */
export function cliffRetexture(path: string, type: Pick<CliffType, "texDir" | "texFile">, slot?: string): string {
  // The city cliffs' ramps (CityCliffTrans, all 16 of HD and of DE) name no placeholder of the set but the plain
  // Textures\white, normal and ORM: the World Editor draws them with the cliff type's set all the same (we-drive
  // 2026-11-28, HD and DE, Ruins CZlb ramps: stone stairs where Studio drew them white).
  const plain = /^Textures[\\/](white|normal|orm)\.blp$/i.exec(path);
  if (plain) return `${type.texDir}\\${type.texFile}${slot ?? { white: "_Diffuse", normal: "_Normal", orm: "_ORM" }[plain[1].toLowerCase() as "white" | "normal" | "orm"]}.blp`;
  return path.replace(/^.*(?:#ignore_Cliffs|ReplaceableTextures[\\/]Cliff)[\\/]Cliff\d+_(\w+)\.\w+$/i,
    (_m, own: string) => `${type.texDir}\\${type.texFile}${slot ?? `_${own}`}.blp`);
}

export interface CliffType {
  cliffID: string;
  cliffModelDir: string;
  /** Folder (and name prefix) of the ramp models, e.g. CliffTrans. */
  rampModelDir: string;
  texDir: string;
  texFile: string;
  /** Ground tile the cliff belongs to (and paints around itself). */
  groundTile: string;
  /** Ground tile of the cliff tiles' upper corners ("_" or missing: none; Outland's abyss cliff COrd has Osmb). */
  upperTile?: string;
}

/** Where the textures of the ground tiles a classic (SD) cliff plan draws though the map's list lacks them start
 *  (CliffPlan's extraGround): past the most ground tiles a list holds (64), before the blight (100), so they are drawn
 *  over the list's tiles. */
export const EXTRA_GROUND_TEXTURE = 64;
const MAX_EXTRA_GROUND = 36;

/** What the default cliff type is picked by (tilesetDefaultCliff): CliffTypes.slk's id, model folder and texture. */
export type CliffLook = Pick<CliffType, "cliffID" | "cliffModelDir" | "texFile">;

/** The cliff type the World Editor's water brush and cliff palette start on for a tileset (its letter, as the cliff
 *  ids' second one): of the tileset's own cliff types (`types`, CliffTypes.slk), the first natural one (cliffModelDir
 *  Cliffs, not CityCliffs) with the second texture (texFile …Cliff1), else the first natural one, else the first with
 *  the second texture. Seen (we-compare, the water brush's cliff type): Grass Cliff CLgr on Lordaeron Summer, CAgr on
 *  Ashenvale, and on Dungeon, Underground and Black Citadel the natural CDdi, CGdi, CKdi, not their …Cliff1 (CDsq,
 *  CGsq, CKdt: CityCliffs; water-dungeon, branch we-compare-14). Null when the tileset has none. */
export function tilesetDefaultCliff(tileset: string, types: ReadonlyMap<string, CliffLook>): string | null {
  const own = [...types.values()].filter((c) => c.cliffID[1] === tileset);
  const natural = (c: CliffLook) => /^cliffs$/i.test(c.cliffModelDir);
  const second = (c: CliffLook) => /cliff1$/i.test(c.texFile);
  return (own.find((c) => natural(c) && second(c)) ?? own.find(natural) ?? own.find(second))?.cliffID ?? null;
}

/** The cliff type number (in `list`, cliffList's) the World Editor's cliff palette starts on: the tileset's default
 *  cliff (tilesetDefaultCliff) wherever it is in the w3e's cliff list (we-compare water-brush-swapped, 2026-11-13: Grass
 *  Cliff under CLdi CLgr and CLgr CLdi; branch we-compare-14: CLgr third in CLdi CWsn CLgr, second in CKdt CLgr CLdi
 *  CYsq). The editor appends it to a list without it (CAgr CLdi became CAgr CLdi CLgr on Lordaeron Summer: Studio's
 *  strokes do that first, defaultCliffToAdd); without it here (a full list, the game's types not read) the first entry
 *  with the second texture. -1 when the map has neither. */
export function weDefaultCliffType(list: readonly (CliffLook | undefined)[], tileset = "", types: ReadonlyMap<string, CliffLook> = new Map()): number {
  const id = tilesetDefaultCliff(tileset, types);
  const at = id === null ? -1 : list.findIndex((c) => c?.cliffID === id);
  return at >= 0 ? at : list.findIndex((c) => !!c && /_cliff1$/i.test(c.texFile));
}

/** The cliff id a stroke on the palette's default cliff type appends to the w3e's cliff list (`ids`) first: the
 *  tileset's default cliff (tilesetDefaultCliff) when the list lacks it and has room (`max` entries, the numbers a corner
 *  can name). The World Editor's water brush on Lordaeron Summer with the list CAgr CLdi saved CAgr CLdi CLgr and typed
 *  the rim with CLgr (2), while an open and save alone kept CAgr CLdi (we-compare water-cliff-append, branch
 *  we-compare-14 and -15). Null when nothing is to be added. */
export function defaultCliffToAdd(ids: readonly string[], tileset: string, types: ReadonlyMap<string, CliffLook>, max: number): string | null {
  const id = tilesetDefaultCliff(tileset, types);
  return id === null || ids.includes(id) || ids.length >= max ? null : id;
}

/** A cliff model and the tiles (y × (width-1) + x) it covers. */
export type CliffRequest = ModelRequest & { tiles: number[] };

export interface CliffPlan {
  requests: CliffRequest[];
  /** Corner index → ground texture index: corners touching a cliff show its ground tile. */
  groundOverrides: Map<number, number>;
  /** The tiles another model stands for (`hidden`, inside the map), cliff tiles or flat: no ground is drawn there. */
  hiddenTiles: number[];
  /** The ground tiles groundOverrides names past the map's list (classic only): texture EXTRA_GROUND_TEXTURE + k is
   *  tile k. */
  extraGround: string[];
}

/** The cliff types a corner's cliff texture index refers to: the w3e's own cliff list, in its order, whatever the
 *  ground list says and with custom-tilesets 0 or 1 (we-compare ct0-cliff-*: the World Editor's Grass Cliff is 1
 *  under the cliff list CLdi CLgr and 0 under CLgr CLdi, with the ground list either way round). An entry the game
 *  doesn't define (CLno) keeps its place, as undefined, so the numbers after it stay. */
export function cliffList(t: Pick<Terrain, "cliffTiles">, types: ReadonlyMap<string, CliffType>): CliffList {
  return t.cliffTiles.map((id) => types.get(id));
}

/** cliffList's result: by cliff type number, undefined for an entry the game doesn't define. */
export type CliffList = readonly (CliffType | undefined)[];

/** `exists` tells whether a game path is present (to pick a variation that has a file). `hidden`: tiles (y ×
 *  (width-1) + x) another model stands for (special doodads): no cliff or ramp model there, and no ground either, on
 *  flat ground too (the plan's `hiddenTiles`). The World Editor leaves every tile of a special's footprint without
 *  ground: on flat ground, where the cave or collapse model doesn't cover its tiles, the view shows through to what is
 *  behind the ground (we-specials-5, 2026-11-18: the white quads of SD and the blue ones of HD at the footprint's edge,
 *  the black inside of a cave; Studio drew the ground there).
 *
 *  A cliff tile's corners show its type's ground tile, those above the tile's lowest layer its upper tile where it has
 *  one (the abyss cliff COrd: Osmb on the plateau's rim over the black Oaby round its foot, in SD and DE alike when the
 *  map lists both; make-cliff-types.mjs e, we-drive 2026-12-05). `classic` (SD): a tile the map's ground list lacks is
 *  drawn all the same, over the list's tiles (extraGround); the World Editor's SD view blends it round the cliff (the
 *  32a abyss plateau's jagged black edge and Osmb rim, the snow of CWsn on Lordaeron), its HD and DE views draw no
 *  ground there. */
export function planCliffs(t: Terrain, types: Map<string, CliffType>, exists: (path: string) => boolean,
  hidden: ReadonlySet<number> = new Set(), classic = false): CliffPlan {
  return new CliffPlanner(t, types, exists, classic).full(hidden);
}

type CliffInstance = CliffRequest["instances"][number];

/** One cliff or ramp model of a plan, and the ground it gives the corners round it. */
interface CliffPiece {
  /** Its request's key: the model and the cliff texture. */
  key: string;
  path: string;
  type: CliffType;
  /** The tile it was planned at: a ramp side's the tile rampSides' search found it from (the order of the ramp sides),
   *  an ordinary cliff's its own. */
  at: number;
  tiles: number[];
  inst: CliffInstance;
  /** Whether its model is drawn: an ordinary cliff tile a special covers (`hidden`) has none, but gives ground. */
  drawn: boolean;
  /** The corners it gives a ground texture (corners[k] → codes[k]), in the order planCliffs set them. */
  corners: number[];
  codes: number[];
  /** The ground tile ids it looked up that the map's list lacks, in order: the order of the classic extra tiles
   *  (extraGround). Mostly none. */
  asks: string[];
}

const samePiece = (a: CliffPiece, b: CliffPiece) => a.key === b.key && a.type === b.type && a.at === b.at && a.drawn === b.drawn
  && a.inst.world[12] === b.inst.world[12] && a.inst.world[13] === b.inst.world[13] && a.inst.world[14] === b.inst.world[14]
  && a.tiles.length === b.tiles.length && a.tiles.every((v, k) => v === b.tiles[k])
  && a.corners.length === b.corners.length && a.corners.every((v, k) => v === b.corners[k] && a.codes[k] === b.codes[k]);

/** The plan's corner fields (per corner: layer, ramp, cliff variation, cliff type). */
const PLAN_FIELDS = 4;

/**
 * planCliffs, kept up to date after edits: `plan` looks for the corners whose cliff fields changed since the last plan
 * and plans again only round them, the ramp sides whose search can have read them (rampSides' search reads the tiles
 * beside it in a row or a column, so it reaches along a chain of ramp tiles) and the cliff tiles that read them (their
 * own corners and the 5x5 cliffTileType reads), and keeps the requests (and their instances) of the models nothing
 * changed of. What it plans is what planCliffs plans on the same terrain (the ground overrides' order aside).
 */
export class CliffPlanner {
  private list: CliffList = [];
  private readonly tw: number;
  private readonly th: number;
  /** Ramp sides by their `at`; per tile the `at` of the ramp side covering it, or -1. */
  private ramps = new Map<number, CliffPiece>();
  private rampAt: Int32Array;
  /** Per tile its ordinary cliff, if any. */
  private ords: (CliffPiece | undefined)[] = [];
  /** Per tile whether it is a rampSideTile, as last planned. */
  private cand: Uint8Array;
  private snap: Int32Array;
  private seen: Int32Array;
  private gen = 0;
  private extra: string[] = [];
  private hidden: ReadonlySet<number> = new Set();
  private hiddenKey = "";
  private listKey = "";
  private groundKey = "";
  private reqs = new Map<string, CliffRequest>();
  private last: CliffPlan | null = null;
  private readonly corners: Terrain["corners"];
  private readonly offset: [number, number];
  /** How far (in tiles) a changed corner reaches past its own tiles: what plan() plans again round it. Only a test
   *  narrows it (its control). */
  private reach = 2;

  constructor(readonly t: Terrain, readonly types: Map<string, CliffType>, readonly exists: (path: string) => boolean, readonly classic = false) {
    this.tw = Math.max(0, t.width - 1);
    this.th = Math.max(0, t.height - 1);
    const n = this.tw * this.th;
    this.rampAt = new Int32Array(n);
    this.cand = new Uint8Array(n);
    this.seen = new Int32Array(Math.max(n, t.corners.length));
    this.snap = new Int32Array(t.corners.length * PLAN_FIELDS);
    this.corners = t.corners;
    this.offset = [t.offsetX, t.offsetY];
  }

  /** Whether this planner can plan again for these (else a new one is needed: the map was resized, the art changed). */
  fits(t: Terrain, types: Map<string, CliffType>, exists: (path: string) => boolean, classic: boolean): boolean {
    return t === this.t && t.corners === this.corners && t.corners.length * PLAN_FIELDS === this.snap.length && t.width - 1 === this.tw
      && t.offsetX === this.offset[0] && t.offsetY === this.offset[1] && types === this.types && exists === this.exists && classic === this.classic;
  }

  /** Since plan() started: a piece looked up a ground tile the map's list lacks (made, or gone: noteAsks). */
  private askedExtra = false;
  private noteAsks(p: CliffPiece) {
    if (p.asks.length) this.askedExtra = true;
  }

  /** The texture a ground tile id is drawn with: its index in the map's list, else (classic) an extra one, else -1. */
  private groundIndex(id: string | undefined): number {
    if (!id || id === "_") return -1;
    const i = this.t.groundTiles.indexOf(id);
    if (i < 0) this.askedExtra = true;
    if (i >= 0 || !this.classic) return i;
    let k = this.extra.indexOf(id);
    if (k < 0 && this.extra.length < MAX_EXTRA_GROUND) k = this.extra.push(id) - 1;
    return k < 0 ? -1 : EXTRA_GROUND_TEXTURE + k;
  }

  private corner(x: number, y: number) {
    return this.t.corners[y * this.t.width + x];
  }

  private piece(path: string, type: CliffType, world: Mat4, at: number, tiles: number[], drawn: boolean, corners: number[], codes: number[], asks: (string | undefined)[]): CliffPiece {
    const lacking = asks.filter((id): id is string => !!id && id !== "_" && !this.t.groundTiles.includes(id));
    return { key: `${path}|${type.texDir}\\${type.texFile}.blp`, path, type, at, tiles, inst: { world, team: 0 }, drawn, corners, codes, asks: lacking };
  }

  private newRequest(p: CliffPiece): CliffRequest {
    const texture = `${p.type.texDir}\\${p.type.texFile}.blp`, type = p.type;
    return { path: p.path, replaceable: { 11: texture }, instances: [], tiles: [], retexture: (path: string, slot?: string) => cliffRetexture(path, type, slot), retextureKey: texture };
  }

  // Ramp sides: a 2×1 or 1×2 block where a ramp meets the cliff, drawn with
  // a model from the type's ramp folder named after the block's outer
  // corners (bottom-left, top-left, top-right, bottom-right): A/B/C as for
  // cliffs, L/H/X for ramp corners 0/1/2 layers up. Pure ramp tiles (all
  // corners flagged) stay sloped ground.
  // The ground of the ramp blocks' corners wins over the ordinary cliff tiles' beside them (their bottom-left corner
  // can hold the 15 of no cliff: the first type's ground).
  /** The ramp side rampSides takes at tile (x, y), if a model of the cliff type's ramp folder exists for it (the others
   *  are ordinary cliffs). */
  private rampPiece(x: number, y: number): CliffPiece | undefined {
    let made: CliffPiece | undefined;
    rampSideAt(this.t, x, y, (i) => this.rampAt[i] >= 0, (side) => !!(made = this.rampSidePiece(side, y * this.tw + x)));
    return made;
  }

  /** The piece of a ramp side found from tile `at`, if its model exists and no special covers it. */
  private rampSidePiece({ x: bx, y: by, w: bw, h: bh, outer, base, tiles }: RampSide, at: number): CliffPiece | undefined {
    const t = this.t, list = this.list, exists = this.exists, hidden = this.hidden;
    const corner = (cx: number, cy: number) => this.corner(cx, cy);
    // The piece's far side falls high, low, low: its middle corner on the ramp's low layer, as along a straight cliff. A
    // ramp row ending beside a corner that sticks out of a bent cliff (flags of older Studio's Ramp brush) has that
    // corner a level up: the piece's edge would drop where the cliff beside it doesn't and leave a hole the size of the
    // tile. Ordinary cliffs are drawn there instead, as the World Editor does: what is left is its thin sliver between
    // the ramp's lifted middle corner and the cliff's foot (ramp-black-polygon, we-drive 2026-11-14).
    const lowRamp = Math.min(...outer.filter((c) => c.ramp).map((c) => c.layer));
    const farMiddle = bw === 2 ? corner(bx + 1, outer[0].ramp ? by + 1 : by) : corner(outer[0].ramp ? bx + 1 : bx, by + 1);
    if (farMiddle.layer !== lowRamp) return undefined;
    const name = outer.map((c) => (c.ramp ? "LHX" : "ABC")[c.layer - base]).join("");
    // The cliff type of the ramp corners, or the block's other corners, that have one, not the bottom-left corner's,
    // which can hold the 15 of no cliff: the piece's floor takes the type's texture, and both side pieces of the editor's
    // ramps on a grass cliff are the grass cliff's (we-drive shadow-ramps and ramp-plateau's Ramp tool, 2026-11-29).
    const type = list[cliffSlot(([...outer.filter((c) => c.ramp), ...outer].find((c) => c.cliffTexture !== 15) ?? outer[0]).cliffTexture)] ?? list[0];
    if (!type?.rampModelDir) return undefined;
    const path = `Doodads\\Terrain\\${type.rampModelDir}\\${type.rampModelDir}${name}0.mdx`;
    if (!exists(path)) return undefined;
    // A block a special covers part of is left to the ordinary cliffs below, which skip only the special's tiles.
    if (tiles.some((i) => hidden.has(i))) return undefined;
    // The block's corners take the cliff's ground like an ordinary cliff tile's: the ground blends round the side piece
    // and across the ramp's mouth (we-drive shadow-ramps, 2026-11-29). The block's tiles themselves stay under the model.
    const ground = this.groundIndex(type.groundTile), corners: number[] = [];
    if (ground >= 0) for (let cy = by; cy <= by + bh; cy++) for (let cx = bx; cx <= bx + bw; cx++) corners.push(cy * t.width + cx);
    // Origin at the block's bottom-right corner, like cliff models.
    const world = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, t.offsetX + (bx + bw) * 128, t.offsetY + by * 128, (base - 2) * 128, 1]);
    return this.piece(path, type, world, at, tiles, true, corners, corners.map(() => ground), [type.groundTile]);
  }

  /** The ordinary cliff of tile (x, y), if any (it must not be covered by a ramp side). */
  private ordPiece(x: number, y: number): CliffPiece | undefined {
    const t = this.t, list = this.list, exists = this.exists, tw = this.tw;
    const corner = (cx: number, cy: number) => this.corner(cx, cy);
    const bl = corner(x, y), br = corner(x + 1, y), tl = corner(x, y + 1), tr = corner(x + 1, y + 1);
    // Ramp surfaces stay ground; tiles a ramp model covers are done; any
    // other tile touching a ramp corner is an ordinary cliff.
    if ((bl.layer === br.layer && bl.layer === tl.layer && bl.layer === tr.layer) || (bl.ramp && br.ramp && tl.ramp && tr.ramp) || this.rampAt[y * tw + x] >= 0) return undefined;
    const cs = [bl, tl, tr, br];
    const base = Math.min(bl.layer, tl.layer, tr.layer, br.layer);
    if (cs.some((c) => c.layer - base > 2)) return undefined;
    const name = cs.map((c) => String.fromCharCode(65 + c.layer - base)).join("");
    // The bottom-left corner decides; where it names no entry (15, or past the list), the corners round it.
    const type = list[cliffTileType(t, x, y, list.length)] ?? list[0];
    if (!type) return undefined;
    const dir = `Doodads\\Terrain\\${type.cliffModelDir}\\${type.cliffModelDir}${name}`;
    // Missing variations fall back to the highest one that exists.
    let v = bl.cliffVariation;
    while (v > 0 && !exists(`${dir}${v}.mdx`)) v--;
    const path = `${dir}${v}.mdx`;
    if (!exists(path)) return undefined;

    const ground = this.groundIndex(type.groundTile), upper = this.groundIndex(type.upperTile);
    const corners: number[] = [], codes: number[] = [];
    for (const [cx, cy] of [[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]]) {
      const g = upper >= 0 && corner(cx, cy).layer > base ? upper : ground;
      if (g >= 0) { corners.push(cy * t.width + cx); codes.push(g); }
    }

    // Cliff models stand on their lowest layer; the renderer adds the ground
    // height (without layers) per vertex.
    const z = (base - 2) * 128;
    // The models span one tile to the -x side of their origin (bottom-right corner).
    const world: Mat4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, t.offsetX + (x + 1) * 128, t.offsetY + y * 128, z, 1]);
    const i = y * tw + x;
    return this.piece(path, type, world, i, [i], !this.hidden.has(i), corners, codes, [type.groundTile, type.upperTile]);
  }

  /** The ground texture corner `ci` shows by the plan, -1 for its own: the last ramp side round it that gives it one,
   *  else the last ordinary cliff (in rampSides' and the tiles' order, as planCliffs sets them). */
  private cornerGround(ci: number): number {
    const W = this.t.width, tw = this.tw, cx = ci % W, cy = (ci - cx) / W;
    let best = -1, bestAt = -1;
    const around: number[] = [];
    for (const [tx, ty] of [[cx - 1, cy - 1], [cx, cy - 1], [cx - 1, cy], [cx, cy]]) if (tx >= 0 && ty >= 0 && tx < tw && ty < this.th) around.push(ty * tw + tx);
    for (const k of around) {
      const a = this.rampAt[k];
      if (a <= bestAt) continue;
      const p = this.ramps.get(a)!, at = p.corners.indexOf(ci);
      if (at >= 0) { bestAt = a; best = p.codes[at]; }
    }
    if (bestAt >= 0) return best;
    for (const k of around) {
      const p = this.ords[k], at = p ? p.corners.indexOf(ci) : -1;
      if (at >= 0) best = p!.codes[at];
    }
    return best;
  }

  /** Reads the corners' plan fields into the snapshot; the box of those that changed (x0, y0, x1, y1), null for none. */
  private takeSnapshot(): [number, number, number, number] | null {
    const cs = this.t.corners, s = this.snap, W = this.t.width;
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let i = 0, o = 0; i < cs.length; i++, o += PLAN_FIELDS) {
      const c = cs[i], ramp = c.ramp ? 1 : 0;
      if (s[o] === c.layer && s[o + 1] === ramp && s[o + 2] === c.cliffVariation && s[o + 3] === c.cliffTexture) continue;
      s[o] = c.layer; s[o + 1] = ramp; s[o + 2] = c.cliffVariation; s[o + 3] = c.cliffTexture;
      const x = i % W, y = (i - x) / W;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    return x1 < 0 ? null : [x0, y0, x1, y1];
  }

  private keys(hidden: ReadonlySet<number>) {
    return { hiddenKey: `${hidden.size}:${[...hidden].join()}`, listKey: this.t.cliffTiles.join(), groundKey: this.t.groundTiles.join() };
  }

  /** The whole map planned anew. */
  full(hidden: ReadonlySet<number> = new Set()): CliffPlan {
    const t = this.t, tw = this.tw, th = this.th, n = tw * th;
    Object.assign(this, this.keys(hidden));
    this.hidden = hidden;
    this.list = cliffList(t, this.types);
    this.ramps = new Map();
    this.rampAt.fill(-1);
    this.ords = new Array(n);
    this.extra = [];
    this.takeSnapshot();
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      const i = y * tw + x;
      this.cand[i] = rampSideTile(t, x, y) ? 1 : 0;
      if (!this.cand[i] || this.rampAt[i] >= 0) continue;
      const p = this.rampPiece(x, y);
      if (p) { this.ramps.set(i, p); for (const k of p.tiles) this.rampAt[k] = i; }
    }
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) this.ords[y * tw + x] = this.ordPiece(x, y);
    const groundOverrides = new Map<number, number>();
    for (const p of this.ords) if (p) for (let k = 0; k < p.corners.length; k++) groundOverrides.set(p.corners[k], p.codes[k]);
    for (const p of this.ramps.values()) for (let k = 0; k < p.corners.length; k++) groundOverrides.set(p.corners[k], p.codes[k]);
    const hiddenTiles = [...hidden].filter((i) => i >= 0 && i < n);
    return this.assemble(null, groundOverrides, hiddenTiles);
  }

  /** The plan after the corners changed since the last one (a stroke's stamp): planned again only round the corners
   *  whose cliff fields changed; the whole map when what it is planned from changed otherwise (the cliff or ground
   *  list, the hidden tiles) or nothing was planned yet. Unchanged, the last plan itself. */
  plan(hidden: ReadonlySet<number> = new Set()): CliffPlan {
    const last = this.last;
    if (!last) return this.full(hidden);
    const keys = this.keys(hidden);
    if (keys.hiddenKey !== this.hiddenKey || keys.listKey !== this.listKey || keys.groundKey !== this.groundKey) return this.full(hidden);
    const box = this.takeSnapshot();
    if (!box) return last;
    const t = this.t, tw = this.tw, th = this.th;
    // What a changed corner reaches: the tiles whose corners or cliffTileType's 5x5 hold it, and the ramp sides whose
    // blocks hold it (a block reaches a tile beyond its search's): two tiles round the box.
    const r = this.reach;
    const sx0 = Math.max(0, box[0] - r), sy0 = Math.max(0, box[1] - r), sx1 = Math.min(tw - 1, box[2] + r), sy1 = Math.min(th - 1, box[3] + r);
    if ((sx1 - sx0 + 1) * (sy1 - sy0 + 1) * 4 > tw * th) return this.full(hidden);
    const isCand = (i: number) => this.cand[i] === 1 || rampSideTile(t, i % tw, Math.floor(i / tw));
    // The ramp sides planned again: every search tile (as last planned or now) round the box, and every one whose search
    // can read what such a search writes (a tile two or less away in rows plus columns), and so on: what is outside
    // can't read or change what is inside.
    const gen = ++this.gen, seen = this.seen, stack: number[] = [], again: number[] = [];
    for (let y = sy0; y <= sy1; y++) for (let x = sx0; x <= sx1; x++) {
      const i = y * tw + x;
      if (isCand(i)) { seen[i] = gen; stack.push(i); }
    }
    while (stack.length) {
      const i = stack.pop()!, x = i % tw, y = (i - x) / tw;
      again.push(i);
      for (let dy = -2; dy <= 2; dy++) for (let dx = Math.abs(dy) - 2; dx <= 2 - Math.abs(dy); dx++) {
        const nx = x + dx, ny = y + dy, j = ny * tw + nx;
        if (nx < 0 || ny < 0 || nx >= tw || ny >= th || seen[j] === gen || !isCand(j)) continue;
        seen[j] = gen;
        stack.push(j);
      }
    }
    again.sort((a, b) => a - b);
    const removed = new Map<number, CliffPiece>();
    for (const i of again) {
      const p = this.ramps.get(i);
      if (!p) continue;
      this.ramps.delete(i);
      for (const k of p.tiles) this.rampAt[k] = -1;
      removed.set(i, p);
    }
    const dirty = new Set<string>(), moved: number[] = [];
    this.askedExtra = false;
    for (const i of again) {
      const x = i % tw, y = (i - x) / tw;
      this.cand[i] = rampSideTile(t, x, y) ? 1 : 0;
      if (!this.cand[i] || this.rampAt[i] >= 0) continue;
      let p = this.rampPiece(x, y);
      if (!p) continue;
      const old = removed.get(i);
      if (old && samePiece(old, p)) { p = old; removed.delete(i); }
      else { dirty.add(p.key); moved.push(...p.tiles); }
      this.ramps.set(i, p);
      for (const k of p.tiles) this.rampAt[k] = i;
    }
    for (const p of removed.values()) { dirty.add(p.key); moved.push(...p.tiles); this.noteAsks(p); }
    // The ordinary cliffs planned again: the tiles round the box, and those a ramp side came onto or left.
    const ordGen = ++this.gen, tiles: number[] = [];
    const take = (i: number) => { if (seen[i] !== ordGen) { seen[i] = ordGen; tiles.push(i); } };
    for (let y = sy0; y <= sy1; y++) for (let x = sx0; x <= sx1; x++) take(y * tw + x);
    for (const i of moved) take(i);
    let changed = dirty.size > 0;
    for (const i of tiles) {
      const old = this.ords[i], p = this.ordPiece(i % tw, Math.floor(i / tw));
      if (old && p && samePiece(old, p)) continue;
      this.ords[i] = p;
      if (old) { dirty.add(old.key); this.noteAsks(old); }
      if (p) dirty.add(p.key);
      changed = true;
    }
    if (!changed) return last;
    // The classic extra ground tiles are numbered in the order the whole plan meets them: when a piece that looks one up
    // came or went, that order can have changed, and with it the numbers the plan gave.
    if (this.classic && this.askedExtra && !this.sameExtra()) return this.full(hidden);
    const groundOverrides = new Map(last.groundOverrides), W = t.width;
    const cornerGen = ++this.gen;
    for (const i of tiles) {
      const x = i % tw, y = (i - x) / tw;
      for (const ci of [y * W + x, y * W + x + 1, (y + 1) * W + x, (y + 1) * W + x + 1]) {
        if (seen[ci] === cornerGen) continue;
        seen[ci] = cornerGen;
        const g = this.cornerGround(ci);
        if (g >= 0) groundOverrides.set(ci, g); else groundOverrides.delete(ci);
      }
    }
    return this.assemble(dirty, groundOverrides, last.hiddenTiles);
  }

  /** Whether the extra ground tiles are numbered as the whole plan would number them now. */
  private sameExtra(): boolean {
    const order: string[] = [];
    const ask = (p: CliffPiece) => {
      for (const id of p.asks) if (!order.includes(id) && order.length < MAX_EXTRA_GROUND) order.push(id);
    };
    for (const at of [...this.ramps.keys()].sort((a, b) => a - b)) ask(this.ramps.get(at)!);
    for (const p of this.ords) if (p?.asks.length) ask(p);
    return order.length === this.extra.length && order.every((id, k) => id === this.extra[k]);
  }

  /** The requests in planCliffs' order (the ramp sides in rampSides' order, then the cliff tiles row by row); those of
   *  the models not in `dirty` (all are, for null) are the last plan's. */
  private assemble(dirty: ReadonlySet<string> | null, groundOverrides: Map<number, number>, hiddenTiles: number[]): CliffPlan {
    const prev = this.reqs, byKey = new Map<string, CliffRequest>(), fresh = new Set<string>();
    const put = (p: CliffPiece) => {
      if (!p.drawn) return;
      let r = byKey.get(p.key);
      if (!r) {
        const old = dirty && !dirty.has(p.key) ? prev.get(p.key) : undefined;
        if (old) { byKey.set(p.key, old); return; }
        r = this.newRequest(p);
        byKey.set(p.key, r);
        fresh.add(p.key);
      } else if (!fresh.has(p.key)) return;
      r.instances.push(p.inst);
      r.tiles.push(...p.tiles);
    };
    for (const at of [...this.ramps.keys()].sort((a, b) => a - b)) put(this.ramps.get(at)!);
    for (const p of this.ords) if (p) put(p);
    this.reqs = byKey;
    this.last = { requests: [...byKey.values()], groundOverrides, hiddenTiles, extraGround: [...this.extra] };
    return this.last;
  }
}
