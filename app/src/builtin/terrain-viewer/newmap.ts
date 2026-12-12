// New Map: asks for name, size, tileset, ground tiles, base tile, initial cliff level,
// water and random hills, and script language, then writes a project folder with
// the map in it, as the World Editor 2.0 makes
// one (World Editor 3.0.1, editor 7003; checked against a new map it saved): no
// map header, map info (w3i v39), terrain (w3e v12, centred on the origin, camera
// margins 6/6/4/8 tiles), one player with a start location, no doodads, the
// default melee trigger (wtg/wct) and the map script it compiles to, and the
// derived files (pathing, shadows, minimap). The project is opened in the
// terrain editor afterwards.

import type { W3Api } from "../../extensions/api";
import { lookupWestring, parseIni, parseSlk } from "../../lib/formats/text";
import { isFullPath, joinPath } from "../../lib/paths";
import { maxGroundTiles, heightAt, markMapEdge, randomVariation, setGroundHeight, setWaterLevel, waterLevelAt, waterSurfaceAt, writeW3e, type Corner, type Terrain } from "../../lib/terrain/w3e";
import { meleeFlagsAfter } from "../../lib/terrain/owner";
import { tilesetFlagAfter } from "../../lib/terrain/tilesetflag";
import { w3eToText } from "../../lib/terrain/w3etext";
import { SCRIPT_STAMP, scriptHash, writeScriptFile } from "../../lib/script/guard";
import { parseWct, textTriggers } from "../../lib/triggers/wtg";
import { h } from "../../workbench/dom";
import { keyOf } from "../../lib/keys";
import { buildMinimap, minimapSettings } from "./minimapgen";
import { minimapIcons } from "../../lib/terrain/minimapicons";
import { buildPathingMap } from "./pathmap";
import { terrainShadows } from "./shadows";
import { defaultTriggerFile, defaultWct, MELEE_ACTIONS } from "./triggers";
import { requireProject } from "../../lib/formats/mapdoc";

export interface NewMapOptions {
  /** Folder to create (must not exist or be empty). */
  dir: string;
  name: string;
  author: string;
  description: string;
  /** Map size in tiles, camera margins included (multiples of 32). */
  width: number;
  height: number;
  tileset: string;
  /** Ground tiles (the tileset's own, or a custom list of at most 64) and the cliff types standing on them. */
  groundTiles: string[];
  cliffTiles: string[];
  /** The tile list differs from the tileset's. */
  customTiles: boolean;
  /** Ground tile the map is covered with (one of groundTiles). */
  baseTile: string;
  /** Cliff level of the ground (0–15; the World Editor starts at 2). */
  layer: number;
  /** Water over the whole map, as the World Editor's dialog makes it: the ground stays at `layer`, the surface
   *  WATER_DEPTH above it. */
  water: "none" | "shallow" | "deep";
  /** The World Editor's "Random height field": uneven ground, about ±50. */
  noise: boolean;
  lua: boolean;
  /** Equal camera margins all round (6 tiles, the sum of the default's left and right), so the playable area is centred
   *  on the map's middle, the point the mirror tools turn around. The default margins (6, 6, 4, 8) shift it 256 south. */
  centred?: boolean;
}

/** How far the water surface of a new map stands above its ground. World Editor 7003's new maps (we-drive saves,
 *  2026-11-11): flat ground at the chosen cliff level, the stored water level 0x2200 (shallow) and 0x2400 (deep) at
 *  level 2, 0x2800 deep at level 4, every corner flagged as water. */
export const WATER_DEPTH = { shallow: 38.4, deep: 166.4 } as const;

/** Camera margins (tiles): left, right, bottom, top, as the World Editor sets them. */
const MARGINS: readonly [number, number, number, number] = [6, 6, 4, 8];
/** The margins with `centred`: the same left and right, the bottom and top averaged (6 and 6), so the playable part is as big as the default's. */
const CENTRED_MARGINS: readonly [number, number, number, number] = [6, 6, 6, 6];
export const marginsOf = (o: Pick<NewMapOptions, "centred">) => (o.centred ? CENTRED_MARGINS : MARGINS);
/** Map flags of a fresh melee map (World Editor 3.0.1): melee, masked areas partially
 *  visible, 0x400, water waves on cliff and rolling shores, item classification. */
const FLAGS = 0x9c14;
/** Ambient sound sets (UI\SoundInfo\AmbientMusic.slk, "<name>Day"/"<name>Night") by tileset. */
const AMBIENCE: Record<string, string> = {
  A: "Ashenvale", B: "Barrens", C: "Felwood", D: "Dungeon", F: "LordaeronFall", G: "DungeonCave", I: "IceCrown",
  J: "DalaranRuins", K: "BlackCitadel", L: "LordaeronSummer", N: "Northrend", Q: "VillageFall", V: "Village",
  W: "LordaeronWinter", X: "Dalaran", Y: "CityScape", Z: "SunkenRuins",
};
const SIZES = Array.from({ length: 15 }, (_, i) => 32 * (i + 1));

interface Tile { id: string; name: string }
interface Tileset { id: string; name: string; tiles: Tile[]; cliffs: string[] }
interface TileData {
  sets: Tileset[];
  /** Every ground tile (Terrain.slk order), for custom tile lists. */
  all: Tile[];
  /** Cliff types standing on the given ground tiles. */
  cliffsOn(tiles: string[]): string[];
}

/** Tilesets with their ground tiles (Terrain.slk ids start with the tileset
 *  letter; that list, in table order, is what new maps get) and the cliff
 *  types standing on those tiles. */
export async function loadTilesets(w3: W3Api): Promise<TileData> {
  const strings = new Map<string, string>();
  for (const f of ["UI\\WorldEditStrings.txt", "UI\\WorldEditGameStrings.txt"]) {
    for (const sec of parseIni(await w3.game.readText(f).catch(() => "")).values()) for (const [k, v] of sec) strings.set(k.toUpperCase(), v);
  }
  // Read by hand: tileset letters are case-sensitive ("e" isn't "E") and parseIni lowercases keys.
  const text = await w3.game.readText("UI\\WorldEditData.txt");
  const section = text.slice(text.indexOf("[TileSets]") + "[TileSets]".length).split(/^\[/m)[0];
  const entries = [...section.matchAll(/^(\w)=([^,\r\n]*)/gm)].map((m) => [m[1], m[2]] as const);
  const tiles = parseSlk(await w3.game.readText("TerrainArt\\Terrain.slk")).filter((r) => r.tileID);
  const cliffs = parseSlk(await w3.game.readText("TerrainArt\\CliffTypes.slk")).filter((r) => r.cliffID);
  const cliffsOn = (ids: string[]) => cliffs.filter((r) => ids.includes(r.groundTile)).map((r) => r.cliffID);
  const tile = (r: Record<string, string>): Tile => ({ id: r.tileID, name: r.comment || r.tileID });
  const out: Tileset[] = [];
  for (const [id, label] of entries) {
    const own = tiles.filter((r) => r.tileID[0] === id).slice(0, 16);
    if (!own.length) continue;
    out.push({ id, name: (lookupWestring(strings, label) ?? id).replace(/&/g, ""), tiles: own.map(tile), cliffs: cliffsOn(own.map((r) => r.tileID)) });
  }
  return { sets: out.sort((a, b) => a.name.localeCompare(b.name)), all: tiles.map(tile), cliffsOn };
}

/** The author and description of World Editor 3.0.1's new map, written into war3map.w3i as they are (not as
 *  TRIGSTRs; light_map, a new map of that editor) and into the script's header and config. */
export const MAP_DEFAULTS = { author: "Unknown", description: "Nondescript" };

/** The folder a map of this name gets. */
const folderName = (name: string) => name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, "").replace(/[. ]+$/, "") || "Untitled";
/** The tileset's first ground tile, as the World Editor's default: its New Map dialog reads "Initial Tile: <tileset> -
 *  Dirt" in every tileset (we-drive, 2026-11-11: Summer, Ashenvale, Barrens, Cityscape, Winter, Northrend, Village),
 *  ground index 0, and every tileset's list starts with its Dirt. */
const defaultBase = (tiles: string[]) => tiles[0];

/** The choices of a new map from a tool's arguments, with the dialog's defaults. Throws what's
 *  wrong. Tiles aren't chosen here: the tileset's own, and painting adds others. */
export function mapChoices(a: Record<string, unknown>, data: Pick<TileData, "sets" | "all" | "cliffsOn">, fallbackParent: string | null): NewMapOptions {
  if (typeof a.name !== "string" || !a.name.trim()) throw new Error("The map needs a name.");
  const parent = typeof a.folder === "string" && a.folder.trim() ? a.folder.trim() : fallbackParent;
  if (!parent) throw new Error("No project is open to put it next to: give folder, the parent folder of the new map's project.");
  if (!isFullPath(parent)) throw new Error(`folder must be a full path, not "${parent}".`);
  const size = (v: unknown, what: string) => {
    if (v === undefined) return 96;
    if (!SIZES.includes(v as number)) throw new Error(`${what} must be one of ${SIZES.join(", ")} tiles.`);
    return v as number;
  };
  const width = size(a.width, "width"), height = size(a.height, "height");
  const tileset = a.tileset === undefined ? "L" : a.tileset;
  const set = data.sets.find((s) => s.id === tileset);
  if (!set) throw new Error(`"${String(tileset)}" isn't a tileset. They are: ${data.sets.map((s) => `${s.id} (${s.name})`).join(", ")}.`);
  const tiles = set.tiles.map((t) => t.id);
  const nameOf = (id: string) => data.all.find((x) => x.id === id)?.name ?? id;
  const baseTile = a.baseTile === undefined ? defaultBase(tiles) : a.baseTile;
  if (typeof baseTile !== "string" || !tiles.includes(baseTile)) throw new Error(`${set.name} has no ground tile "${String(baseTile)}". It has: ${tiles.map((t) => `${t} (${nameOf(t)})`).join(", ")}. Paint others on afterwards.`);
  const layer = a.cliffLevel === undefined ? 2 : a.cliffLevel;
  if (!Number.isInteger(layer) || (layer as number) < 0 || (layer as number) > 14) throw new Error("cliffLevel must be a whole number from 0 to 14.");
  const water = a.water === undefined ? "none" : a.water;
  if (water !== "none" && water !== "shallow" && water !== "deep") throw new Error("water must be none, shallow or deep.");
  if (a.centred !== undefined && typeof a.centred !== "boolean") throw new Error("centred must be true or false.");
  const script = a.script === undefined ? "jass" : a.script;
  if (script !== "jass" && script !== "lua") throw new Error("script must be jass or lua.");
  const text = (v: unknown, fallback: string) => (typeof v === "string" ? v.trim() : fallback);
  return {
    dir: joinPath(parent, folderName(a.name)), name: a.name.trim(),
    author: text(a.author, MAP_DEFAULTS.author), description: text(a.description, MAP_DEFAULTS.description),
    width, height, tileset: set.id, groundTiles: tiles, cliffTiles: data.cliffsOn(tiles), customTiles: false, baseTile,
    layer: layer as number, water, noise: a.hills === true, lua: script === "lua",
    ...(a.centred !== undefined ? { centred: a.centred === true } : {}),
  };
}

/** What can be played of a map of that size, past the camera margins. */
export const playableOf = (width: number, height: number, margins: readonly number[] = MARGINS) => [width - margins[0] - margins[1], height - margins[2] - margins[3]] as const;

/** The New Map dialog; resolves with the choices, or null when cancelled. */
/** Preset for the dialog (e.g. a campaign's chapter map): parent folder, a suffix for the folder
 *  name (".w3x": chapter projects are named like their map file), dialog title. */
export interface NewMapPreset { parent?: string; suffix?: string; title?: string }

export async function askNewMap(w3: W3Api, preset: NewMapPreset = {}): Promise<NewMapOptions | null> {
  const data = await loadTilesets(w3);
  const tilesets = data.sets;
  if (!tilesets.length) throw new Error("No tilesets found in the game data.");
  return new Promise((resolve) => {
    let parent = preset.parent ?? "";
    const name = h("input.newmap-input", { type: "text", value: "Untitled", placeholder: "Map name" });
    const author = h("input.newmap-input", { type: "text", value: MAP_DEFAULTS.author, placeholder: "Author" });
    const description = h("textarea.newmap-input", { rows: 2, placeholder: "Description" });
    description.value = MAP_DEFAULTS.description;
    const sizeSelect = (value: number) => h("select", {}, ...SIZES.map((s) => h("option", { value: String(s), selected: s === value }, String(s))));
    const width = sizeSelect(96), height = sizeSelect(96);
    const playable = h("span.muted");
    const tileset = h("select", {}, ...tilesets.map((t) => h("option", { value: t.id, selected: t.id === "L" }, t.name)));
    const base = h("select");
    const layer = h("select", {}, ...Array.from({ length: 15 }, (_, i) => h("option", { value: String(i), selected: i === 2 }, String(i))));
    const water = h("select", {}, h("option", { value: "none" }, "None"), h("option", { value: "shallow" }, "Shallow water"), h("option", { value: "deep" }, "Deep water"));
    const noise = h("input", { type: "checkbox" });
    const script = h("select", {}, h("option", { value: "jass" }, "JASS"), h("option", { value: "lua" }, "Lua"));
    const folder = h("span.newmap-folder.muted", {}, "Choose a parent folder…");
    const error = h("div.newmap-error");
    const current = () => tilesets.find((t) => t.id === tileset.value)!;
    /** The ground tile list: the tileset's, until edited. */
    let tiles: string[] = current().tiles.map((x) => x.id);
    let custom = false;
    const tileName = (id: string) => data.all.find((x) => x.id === id)?.name ?? id;
    const tilesSummary = h("span.muted");
    const fillTiles = () => {
      if (!custom) tiles = current().tiles.map((x) => x.id);
      const keep = tiles.includes(base.value) ? base.value : null;
      const pick = keep ?? defaultBase(tiles);
      base.replaceChildren(...tiles.map((x) => h("option", { value: x, selected: x === pick }, `${tileName(x)} (${x})`)));
      tilesSummary.textContent = `${tiles.length} tiles${custom ? " (custom)" : ""} `;
    };
    // Custom tile list: up to as many ground tiles from any tileset as a new map's (version 12) file holds.
    const most = maxGroundTiles({ version: 12 });
    const tileList = h("div.newmap-tiles", { hidden: true });
    const editTiles = () => {
      const count = h("div.muted");
      const boxes = data.all.map((t) => {
        const box = h("input", { type: "checkbox", checked: tiles.includes(t.id) });
        return { t, box, label: h("label.newmap-tile", {}, box, ` ${t.name} (${t.id})`) };
      });
      const sync = () => {
        const picked = boxes.filter((b) => b.box.checked).map((b) => b.t.id);
        for (const b of boxes) b.box.disabled = !b.box.checked && picked.length >= most;
        count.textContent = `${picked.length} of at most ${most} tiles`;
        if (picked.length) {
          tiles = picked;
          custom = picked.join() !== current().tiles.map((x) => x.id).join();
          fillTiles();
        }
      };
      for (const b of boxes) b.box.addEventListener("change", sync);
      tileList.replaceChildren(count,
        h("div.newmap-tile-grid", {}, ...boxes.map((b) => b.label)),
        h("button", { onclick: (e: Event) => { e.preventDefault(); custom = false; fillTiles(); editTiles(); } }, "Tileset's tiles"));
      tileList.hidden = false;
      sync();
    };
    const target = () => (parent ? joinPath(parent, `${folderName(name.value)}${preset.suffix ?? ""}`) : "");
    const update = () => {
      const [w, h] = playableOf(Number(width.value), Number(height.value));
      playable.textContent = `playable ${w} × ${h}`;
      // Shown right-aligned to clip the start of long paths; the mark keeps them left-to-right.
      folder.textContent = parent ? `‎${target()}` : "Choose a parent folder…";
      folder.title = target();
      folder.classList.toggle("muted", !parent);
    };
    tileset.addEventListener("change", () => { fillTiles(); if (!tileList.hidden) editTiles(); });
    for (const el of [name, width, height]) el.addEventListener("input", update);
    fillTiles();
    update();

    const close = (value: Parameters<typeof resolve>[0]) => { overlay.remove(); resolve(value); };
    const create = () => {
      if (!parent) { error.textContent = "Choose where to create the project."; return; }
      if (!name.value.trim()) { error.textContent = "The map needs a name."; return; }
      const w = water.value as NewMapOptions["water"];
      close({
        dir: target(), name: name.value.trim(), author: author.value.trim(), description: description.value.trim(),
        width: Number(width.value), height: Number(height.value), tileset: tileset.value,
        groundTiles: tiles, cliffTiles: data.cliffsOn(tiles), customTiles: custom, baseTile: base.value,
        layer: Number(layer.value), water: w, noise: noise.checked, lua: script.value === "lua",
      });
    };
    const row = (label: string, ...content: (HTMLElement | string)[]) => h("label.newmap-row", {}, h("span.newmap-label", {}, label), ...content);
    const overlay = h("div.picker-overlay.newmap-overlay", {
      tabindex: -1,
      onmousedown: (e: MouseEvent) => { if (e.target === overlay) close(null); },
      onkeydown: (e: KeyboardEvent) => {
        if (keyOf(e) === "Escape") close(null);
        if (keyOf(e) === "Enter" &&!(e.target instanceof HTMLTextAreaElement)) create();
      },
    }, h("div.picker.newmap-dialog", {},
      h("div.picker-header", {}, h("strong", {}, preset.title ?? "New Map"), h("button.icon-button", { title: "Close (Esc)", onclick: () => close(null) }, "×")),
      row("Name", name),
      row("Author", author),
      row("Description", description),
      row("Size", width, " × ", height, playable),
      row("Tileset", tileset),
      h("div.newmap-row", {}, h("span.newmap-label", {}, "Ground tiles"), tilesSummary,
        h("button", { title: "Choose the ground tiles, from any tileset (at most 64, as the World Editor)", onclick: (e: Event) => { e.preventDefault(); if (tileList.hidden) editTiles(); else tileList.hidden = true; } }, "Edit…")),
      tileList,
      row("Base tile", base),
      row("Cliff level", layer, h("span.muted", {}, " initial ground height")),
      row("Water", water),
      row("Random hills", noise),
      row("Script", script),
      row("Folder", h("button", { onclick: async (e: Event) => {
        e.preventDefault();
        const p = await w3.window.pickFolder({ title: "Create the project in…" });
        if (p) { parent = p; update(); }
      } }, "Browse…"), folder),
      error,
      h("div.newmap-buttons", {},
        h("button", { onclick: () => close(null) }, "Cancel"),
        h("button.primary", { onclick: create }, "Create"))));
    document.body.append(overlay);
    name.focus();
    name.select();
  });
}

/** The World Editor's random height field (world units) for corners `width` × `height`: white noise, lightly blurred.
 *  Fitted to World Editor 7003's (we-drive save of a new 64 × 64 map, 2026-11-11): from -51 to 47.25, standard
 *  deviation 18.25, a mean step of 16.6 between neighbouring corners, correlation 0.37 with the next corner and none
 *  three corners on. Each corner is noise of ±1 plus 0.18 of its four neighbours' and 0.12 of its four diagonal ones'. */
export function hills(width: number, height: number, random: () => number = Math.random): (x: number, y: number) => number {
  const gw = width + 2;
  const g = Float32Array.from({ length: gw * (height + 2) }, () => random() * 2 - 1);
  const at = (x: number, y: number) => g[(y + 1) * gw + x + 1];
  return (x, y) => 29 * (at(x, y)
    + 0.18 * (at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1))
    + 0.12 * (at(x - 1, y - 1) + at(x + 1, y - 1) + at(x - 1, y + 1) + at(x + 1, y + 1)));
}

/** The terrain of `o.width` × `o.height` tiles, centred on the origin. */
export function newTerrain(o: NewMapOptions, random: () => number = Math.random): Terrain {
  const width = o.width + 1, height = o.height + 1;
  const texture = Math.max(0, o.groundTiles.indexOf(o.baseTile));
  const layer = Math.max(0, Math.min(15, o.layer));
  const level = o.water === "none" ? null : waterLevelAt((layer - 2) * 128 + WATER_DEPTH[o.water]);
  const lift = o.noise ? hills(width, height, random) : () => 0;
  const corners: Corner[] = Array.from({ length: width * height }, (_, i) => {
    const c: Corner = {
      height: 0, water: -89.6, texture, variation: randomVariation(random), cliffVariation: 0, cliffTexture: 15, layer,
      ramp: false, blight: false, hasWater: false, boundary: false, rawHeight: 0x2000, rawWater: 0x2000, texExtra: 0,
    };
    setGroundHeight(c, lift(i % width, Math.floor(i / width)));
    if (level !== null) setWaterLevel(c, level);
    return c;
  });
  const t: Terrain = {
    version: 12, tileset: o.tileset, customTilesets: o.customTiles, customTilesetsRaw: o.customTiles ? 1 : 0,
    groundTiles: o.groundTiles, cliffTiles: o.cliffTiles,
    width, height, offsetX: -o.width * 64, offsetY: -o.height * 64, corners, trailer: new Uint8Array(0),
  };
  markMapEdge(t, [...marginsOf(o)]);
  return t;
}

/** Camera bounds as the World Editor sets them: 4 tiles inside the left
 *  margin, 2 inside the bottom one, 2 inside the right and top ones. */
function cameraBounds(t: Terrain, margins: readonly number[]): { left: number; bottom: number; right: number; top: number } {
  const [l, r, b, top] = margins;
  return {
    left: t.offsetX + (l + 4) * 128, bottom: t.offsetY + (b + 2) * 128,
    right: t.offsetX + (t.width - 1 - (r + 4)) * 128, top: t.offsetY + (t.height - 1 - (top + 2)) * 128,
  };
}

/** Centre of the playable area. */
function playableCentre(t: Terrain, margins: readonly number[]): [number, number] {
  const [l, r, b, top] = margins;
  return [t.offsetX + (l + (t.width - 1 - l - r) / 2) * 128, t.offsetY + (b + (t.height - 1 - b - top) / 2) * 128];
}

/** The minimap icon of a start location (war3map.mmp), player 1's colour. */
export function startIcon(t: Terrain, x: number, y: number, margins: readonly number[] = MARGINS) {
  return minimapIcons({ width: t.width, height: t.height, offsetX: t.offsetX, offsetY: t.offsetY, margins: [...margins] }, [{ id: "sloc", player: 0, position: [x, y] }], () => null)[0];
}

export function mapInfo(o: NewMapOptions, t: Terrain): unknown {
  const margins = marginsOf(o), c = cameraBounds(t, margins), [sx, sy] = playableCentre(t, margins);
  return {
    format: "w3proj.mapinfo/1", version: 39, saves: 1, editorVersion: 7003, gameVersion: [3, 0, 1, 24371],
    name: o.name, author: o.author, description: o.description, suggestedPlayers: "Any",
    cameraBounds: [c.left, c.bottom, c.right, c.top, c.left, c.top, c.right, c.bottom],
    cameraComplements: [...margins],
    playableWidth: t.width - 1 - margins[0] - margins[1], playableHeight: t.height - 1 - margins[2] - margins[3],
    // A start under water is "in an invalid position": World Editor 7003's new maps on water aren't melee maps.
    // Custom tilesets add flag 0x0008, as the World Editor's save does (tilesetflag.ts).
    flags: tilesetFlagAfter(meleeFlagsAfter({ flags: FLAGS }, [], waterSurfaceAt(t, sx, sy) !== null), t), tileset: o.tileset,
    loadingScreen: { number: -1, crestRace: 64, model: "", text: "", title: "", subtitle: "" },
    gameDataSet: 0xffffffff,
    prologue: { path: "", text: "", title: "", subtitle: "" },
    fog: { style: 0, start: 3000, end: 5000, density: 0.5, color: [0, 0, 0, 255] },
    terrainFog: { heightStart: 0, heightEnd: 0, linearStart: 10000, linearEnd: 10000, maxOpacity: 1, drawOverSky: 0 },
    weather: "0x00000000", soundEnvironment: "", lightEnvironment: "", waterTint: [255, 255, 255, 255],
    scriptType: o.lua ? 1 : 0, supportedModes: 3, gameDataVersion: 2,
    cameraZoom: { default: 0, max: 0, min: 0 },
    water: {
      minOpacity: 0, maxOpacity: 100, reflectivity: 10, emissivity: 0, edgeSoftness: 50, wavesVertexDisplacement: 20,
      wavesNormalMapStrength: 100, overrideColor: 0, environmentMapReflectivity: 100, unknown: -1,
    },
    playerHudSkins: true,
    // Names live in war3map.wts (STRINGS), as the World Editor keeps them.
    players: [{ id: 0, controller: 1, race: 1, hudSkin: 32759, fixedStart: 0, name: "TRIGSTR_001", start: [sx, sy], allyLow: 0, allyHigh: 0, enemyLow: 0, enemyHigh: 0 }],
    forces: [{ flags: 0, players: 0xffffffff, name: "TRIGSTR_002" }],
    upgrades: [], techs: [], unitTables: [], itemTables: [],
  };
}

export function placements(t: Terrain, margins: readonly number[] = MARGINS): { doodads: unknown; units: unknown } {
  const [sx, sy] = playableCentre(t, margins);
  return {
    doodads: { format: "w3proj.doodads/1", magic: "W3do", version: 13, subversion: 11, doodads: [], specialVersion: 0, specials: [] },
    // Hit points and mana -1 from the start: what every later save of Studio writes for a 0 (lib/terrain/owner.ts
    // savedUnitValues; decided 2026-11-22), so the first save in the terrain view doesn't change the file.
    units: {
      format: "w3proj.units/1", magic: "W3do", version: 13, subversion: 9, units: [{
        id: "sloc", variation: 0, position: [sx, sy, heightAt(t, sx, sy)], angle: 4.712389, scale: [1, 1, 1], skinId: "sloc",
        preFlags: 0xffffffff, flags: 2, player: 0, unknown1: 0, unknown2: 0, hp: -1, mana: -1, itemSets: [], gold: 0,
        targetAcquisition: 0, level: 0, inventory: [], abilities: [], randomType: 0, randomLevel: "010000", randomClass: 0,
        color: -1, waygate: -1, editorId: 0, trailer: [0, 0], extras: [],
      }],
    },
  };
}

/** The map script: camera bounds, day/night models, ambience, one player
 *  slot and the melee initialization trigger, in JASS or Lua. */
export function mapScript(o: NewMapOptions, t: Terrain, lights: { terrain: string; unit: string }): string {
  const margins = marginsOf(o), c = cameraBounds(t, margins), [sx, sy] = playableCentre(t, margins);
  const num = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
  const str = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, "\\n")}"`;
  const m = (side: string) => `GetCameraMargin(CAMERA_MARGIN_${side})`;
  const bounds = [
    `${num(c.left)} + ${m("LEFT")}`, `${num(c.bottom)} + ${m("BOTTOM")}`, `${num(c.right)} - ${m("RIGHT")}`, `${num(c.top)} - ${m("TOP")}`,
    `${num(c.left)} + ${m("LEFT")}`, `${num(c.top)} - ${m("TOP")}`, `${num(c.right)} - ${m("RIGHT")}`, `${num(c.bottom)} + ${m("BOTTOM")}`,
  ].join(", ");
  const amb = AMBIENCE[o.tileset];
  const melee = MELEE_ACTIONS;
  const mainCalls = [
    `SetCameraBounds(${bounds})`,
    `SetDayNightModels(${str(lights.terrain)}, ${str(lights.unit)})`,
    `NewSoundEnvironment("Default")`,
    ...(amb ? [`SetAmbientDaySound("${amb}Day")`, `SetAmbientNightSound("${amb}Night")`] : []),
    `SetMapMusic("Music", true, 0)`,
    "InitBlizzard()", "InitGlobals()", "InitCustomTriggers()", "RunInitializationTriggers()",
  ];
  const slotCalls = [
    "SetPlayerStartLocation(Player(0), 0)", "SetPlayerColor(Player(0), ConvertPlayerColor(0))",
    "SetPlayerRacePreference(Player(0), RACE_PREF_USER_SELECTABLE)", "SetPlayerRaceSelectable(Player(0), true)",
    "SetPlayerController(Player(0), MAP_CONTROL_USER)",
  ];
  const configCalls = [
    `SetMapName(${str(o.name)})`, `SetMapDescription(${str(o.description)})`, "SetPlayers(1)", "SetTeams(1)",
    "SetGamePlacement(MAP_PLACEMENT_USE_MAP_SETTINGS)", `DefineStartLocation(0, ${num(sx)}, ${num(sy)})`,
    "InitCustomPlayerSlots()", "SetPlayerSlotAvailable(Player(0), MAP_CONTROL_USER)", "InitGenericPlayerSlots()",
  ];
  const header = [`${o.name}`, "", "  Warcraft III map script", "  Generated by W3Proj Studio", ...(o.author ? [`  Map Author: ${o.author}`] : [])];

  if (o.lua) {
    const fn = (name: string, body: string[]) => [`function ${name}()`, ...body.map((l) => `    ${l}`), "end", ""];
    return [
      "--" + "=".repeat(75), ...header.map((l) => `-- ${l}`.trimEnd()), "--" + "=".repeat(75), "",
      "gg_trg_Melee_Initialization = nil", "",
      ...fn("InitGlobals", []),
      ...fn("Trig_Melee_Initialization_Actions", melee.map((f) => `${f}()`)),
      ...fn("InitTrig_Melee_Initialization", ["gg_trg_Melee_Initialization = CreateTrigger()", "TriggerAddAction(gg_trg_Melee_Initialization, Trig_Melee_Initialization_Actions)"]),
      ...fn("InitCustomTriggers", ["InitTrig_Melee_Initialization()"]),
      ...fn("RunInitializationTriggers", ["ConditionalTriggerExecute(gg_trg_Melee_Initialization)"]),
      ...fn("InitCustomPlayerSlots", slotCalls),
      ...fn("main", mainCalls),
      ...fn("config", configCalls),
    ].join("\r\n");
  }
  const fn = (name: string, body: string[]) => [`function ${name} takes nothing returns nothing`, ...body.map((l) => `    call ${l.replace(/\((.*)\)$/, "( $1 )").replace("(  )", "( )")}`), "endfunction", ""];
  return [
    "//" + "=".repeat(75), ...header.map((l) => `// ${l}`.trimEnd()), "//" + "=".repeat(75), "",
    "globals", "    trigger gg_trg_Melee_Initialization = null", "endglobals", "",
    "function InitGlobals takes nothing returns nothing", "endfunction", "",
    ...fn("Trig_Melee_Initialization_Actions", melee.map((f) => `${f}()`)),
    "function InitTrig_Melee_Initialization takes nothing returns nothing",
    "    set gg_trg_Melee_Initialization = CreateTrigger( )",
    "    call TriggerAddAction( gg_trg_Melee_Initialization, function Trig_Melee_Initialization_Actions )",
    "endfunction", "",
    ...fn("InitCustomTriggers", ["InitTrig_Melee_Initialization()"]),
    ...fn("RunInitializationTriggers", ["ConditionalTriggerExecute(gg_trg_Melee_Initialization)"]),
    ...fn("InitCustomPlayerSlots", slotCalls),
    ...fn("main", mainCalls),
    ...fn("config", configCalls),
  ].join("\r\n");
}

/** Writes the project for `o` and opens it in the terrain editor. `before`: called right before the project's folder is made
 *  and right before the other project's tabs are closed (without asking); a throw stops there. */
export async function createMap(w3: W3Api, o: NewMapOptions, before?: { create(): void; close(): void }): Promise<void> {
  const t = newTerrain(o);
  const data = parseIni(await w3.game.readText("UI\\WorldEditData.txt"));
  const light = (section: string, kind: string) => data.get(section)?.get(o.tileset.toLowerCase())
    ?? `Environment\\DNC\\DNCLordaeron\\DNCLordaeron${kind}\\DNCLordaeron${kind}.mdl`;
  const lights = { terrain: light("TerrainLights", "Terrain"), unit: light("UnitLights", "Unit") };

  before?.create();
  await w3.backend.invoke("project_create", { dir: o.dir, name: o.name, flags: FLAGS, maxPlayers: 1, header: false });
  before?.close();
  // Switching projects closes the other project's editors (as Open Project does).
  await w3.editors.closeAll();
  await w3.workspace.open(o.dir);
  const root = requireProject(w3).root;
  const canonical = async (path: string, value: unknown) => w3.backend.invoke<string>("codec_canonicalize", { root, path, text: JSON.stringify(value) });
  const json = async (path: string, value: unknown) => w3.workspace.writeText(path, await canonical(path, value));
  const margins = marginsOf(o);
  const { doodads, units } = placements(t, margins);
  const [sx, sy] = playableCentre(t, margins);
  // The terrain, placed objects and (empty) regions go straight into map/terrain/, one subterrain main over the map: the
  // only layout (docs/terrain-subterrains-spec.md). From here on the editors read and write them by their flat names
  // (crates/backend flatview.rs), and the derived files written below land in build/derived/.
  await w3.backend.invoke("terrain_create", {
    root,
    files: {
      "war3map.w3e.txt": w3eToText(writeW3e(t)),
      "war3map.doo.json": await canonical("map/war3map.doo.json", doodads),
      "war3mapUnits.doo.json": await canonical("map/war3mapUnits.doo.json", units),
      "war3map.w3r.json": await canonical("map/war3map.w3r.json", { format: "w3proj.regions/1", version: 7, regions: [] }),
    },
  });
  await w3.workspace.refresh();
  await json("map/war3map.w3i.json", mapInfo(o, t));
  // Empty cameras, the default trigger (the World Editor needs the trigger files),
  // the player and force names, the start location's minimap icon, and the empty lights (no
  // edited lighting), object groups (format unknown) and conversation files World Editor 3.0.1 writes.
  await json("map/war3map.w3c.json", { format: "w3proj.cameras/1", version: 3, cameras: [] });
  // The trigger folders (map/triggers/), made here: the project has none yet. New items store no ids.
  await w3.workspace.writeTriggers({ file: defaultTriggerFile(o.name), custom: parseWct(defaultWct(), textTriggers(defaultTriggerFile(o.name)).length) }, { create: true });
  // A map made here has a generated script (trigger-folders spec, section 5): out of git, in build/derived/, made from
  // the map's data on saves and checked by `w3proj pack`. map/war3map.j below lands there. A backend that can't switch
  // leaves it a tracked file, as before.
  await w3.backend.invoke("script_set_mode", { root, mode: "generated" }).catch(() => {});
  await w3.workspace.writeText("map/war3map.wts", "\uFEFFSTRING 1\r\n{\r\nPlayer 1\r\n}\r\n\r\nSTRING 2\r\n{\r\nForce 1\r\n}\r\n\r\n");
  await json("map/war3map.mmp.json", { format: "w3proj.minimap/1", version: 0, icons: [startIcon(t, sx, sy, margins)] });
  await json("map/war3map.w3l.json", { format: "w3proj.lights/1", magic: "W3L!", version: 3, terrainModel: "", unitModel: "", terrainEnabled: 0, unitEnabled: 0, unknown: 0 });
  await w3.workspace.writeBytes("map/war3map.w3grp", new Uint8Array(12));
  await w3.workspace.writeText("map/conversation.json", '{\n    "stringTablePath": "war3map.wts",\n    "conversation": {}\n}');
  const script = mapScript(o, t, lights);
  await writeScriptFile(w3.workspace, o.lua ? "map/war3map.lua" : "map/war3map.j", script);
  // Written here, so it's this app's: the generator below replaces it without asking (lib/script/guard).
  await w3.workspace.writeText(SCRIPT_STAMP, `${scriptHash(script)}\n`);
  // What pathing, shadows and the minimap below are made from (w3proj::derived: `w3proj pack` checks it).
  const sources = await w3.backend.invoke<Record<string, string>>("derived_sources", { root: requireProject(w3).root }).catch(() => null);
  await w3.workspace.writeBytes("map/war3map.shd", terrainShadows(t));
  await w3.workspace.refresh();
  const read = (p: string) => w3.game.read(p, { shared: true });
  const { wpm } = await buildPathingMap(w3, t, [], read, w3.settings.get<number>("terrain.pathing.deepWater"));
  await w3.workspace.writeBytes("map/war3map.wpm", wpm);
  await w3.workspace.writeBytes("map/war3mapMap.blp", await buildMinimap(w3, t, [], read, minimapSettings(w3), w3.settings.get<number>("terrain.minimap.jpegQuality")));
  if (sources) await w3.backend.invoke("derived_record", { root: requireProject(w3).root, sources }).catch(() => {});
  await w3.workspace.refresh();
  // The map script from the files above, by the same generator as on save (the simple script
  // written above stays if the Map Script extension is off).
  await w3.commands.execute("w3.script.generate", { quiet: true }).catch(() => {});
  await w3.editors.open("map/war3map.w3e.txt", "w3.terrainViewer");
}
