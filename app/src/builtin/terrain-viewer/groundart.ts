// The terrain view's ground art, as it loads: the ground tiles' textures (and the side panel's list of them), the
// tilesets' own tile lists, and what the tileset decides besides the tiles (blight, water, the shoreline's models,
// HD water's waves). Taken out of the terrain editor (index.ts), which hands it what it shares with the rest: the
// renderer, the terrain (edited in place, never replaced), and the art-load bookkeeping a picture waits for.

import type { EditorDocument, W3Api } from "../../extensions/api";
import { h } from "../../workbench/dom";
import { ddsSliceCount, decodeDdsSlice, decodeImage, type DecodedImage } from "../../lib/image/index.ts";
import { parseIni, parseSlk } from "../../lib/formats/text";
import { drawnGroundTiles, type Terrain } from "../../lib/terrain/w3e";
import { importOr, readFile, readImport } from "./projectfiles";
import { loadTilesets } from "./newmap";
import { BLIGHT_TEXTURE, type TerrainRenderer } from "./renderer";
import type { ShoreModels } from "./shoreline";
import { EXTRA_GROUND_TEXTURE } from "./cliffs";

/** Ground tile id → texture path, from TerrainArt\Terrain.slk. */
export async function tilePaths(w3: W3Api): Promise<Map<string, string>> {
  return new Map([...(await tileCatalog(w3))].map(([id, t]) => [id, t.path]));
}

/** Every ground tile type the game knows: texture path and a readable name. */
async function tileCatalog(w3: W3Api): Promise<Map<string, { path: string; name: string }>> {
  const rows = parseSlk(await w3.game.readText("TerrainArt\\Terrain.slk"));
  return new Map(rows.filter((r) => r.tileID).map((r) => [r.tileID, { path: `${r.dir}\\${r.file}.blp`, name: r.comment || r.file }]));
}

/** A ground tile texture. The map's own import wins; otherwise HD/DE modes use
 *  the Reforged "_Diffuse" texture (the plain name is the classic one). */
export async function readGroundTexture(w3: W3Api, doc: EditorDocument, path: string): Promise<{ buf: Uint8Array; name: string }> {
  const game = async () => {
    if ((w3.settings.get<string>("game.graphicsMode") ?? "hd") !== "sd") {
      const hd = path.replace(/\.\w+$/, "_Diffuse.blp");
      try { return { buf: await w3.game.read(hd, { shared: true }), name: hd }; } catch { /* classic texture */ }
    }
    return { buf: await w3.game.read(path, { shared: true }), name: path };
  };
  if (doc.path.startsWith("game:") || !w3.workspace.project()) return game();
  return importOr(readImport(w3, path).then((buf) => ({ buf, name: path })), game);
}

/** What the ground art needs of the editor that holds it. */
/** HD water's environment map: a DDS array of two cubes, the first a blurred light cube, the second the sky with a
 *  forest skyline that the water mirrors (docs/testing/terrain-and-water.md "HD water's environment cube"). The game
 *  has it for Lordaeron Summer only, and the editor's water shows it on every tileset but Outland (hdSkyFlat). */
export const HD_WATER_CUBE = "Environment\\EnvironmentMap\\LordaeronSummer\\Water_IBL.dds";

/** The six faces (+x, −x, +y, −y, +z, −z) of the sky cube in HD_WATER_CUBE's bytes: its second cube, at most 256
 *  texels a side (the water's waves blur it anyway); null when the file isn't two cubes of square faces. */
export function hdCubeFaces(bytes: Uint8Array): DecodedImage[] | null {
  try {
    if (ddsSliceCount(bytes) !== 12) return null;
    const faces = Array.from({ length: 6 }, (_, i) => decodeDdsSlice(bytes, 6 + i));
    const size = faces[0].width;
    if (!faces.every((f) => f.width === size && f.height === size && f.mipCount > 0)) return null;
    // The largest mip of at most 256 texels: the same level of every face.
    let level = 0;
    while ((size >> level) > 256 && level + 1 < faces[0].mipCount) level++;
    return faces.map((f) => {
      const m = f.mip(level);
      return { format: f.format, width: m.width, height: m.height, hasAlpha: f.hasAlpha, mipCount: 1, mip: () => m };
    });
  } catch {
    return null;
  }
}

export interface GroundArtHost {
  w3: W3Api;
  doc: EditorDocument;
  /** The view's terrain: edited in place by the editor, read here at each load. */
  terrain: Terrain;
  renderer: Pick<TerrainRenderer, "setGroundTexture" | "setWaterLook" | "setWaterFrame" | "setWaterWave" | "setWaterCube">;
  /** Tracks a load a picture waits for (the editor's artLoad). */
  artLoad<T>(load: Promise<T>): Promise<T>;
  /** A texture came in: drawn with the next frame the load lets through. */
  loadRedraw(): void;
  /** The tileset's shoreline models were read (Water.slk). */
  shoreFound(models: ShoreModels): void;
}

/** One terrain view's ground tiles and tileset art. */
export class GroundArt {
  /** The side panel's list of ground textures, its heading and the facts line. */
  readonly texList = h("div.model-list");
  readonly texHeading: HTMLElement;
  readonly groundFacts = h("div");
  /** Decoded ground textures by tile id. */
  readonly tileImages = new Map<string, Promise<{ img: DecodedImage; name: string }>>();
  /** Each tileset's own ground tiles, once read: a tile list equal to its tileset's isn't custom. */
  ownTiles: Map<string, string[]> | null = null;
  /** Settles once the own lists are read (or failed: then the file's list is drawn). */
  readonly ownReady: Promise<void>;

  constructor(private readonly host: GroundArtHost) {
    this.texHeading = h("h4", {}, `Ground textures (${host.terrain.groundTiles.length})`);
    this.ownReady = this.tilesetList().then(() => undefined, () => undefined /* the flag stays set; the palettes say what's missing */);
  }

  /** The game's tilesets with their own tile lists (and keeps those lists: ownTiles). */
  readonly tilesetList = () => loadTilesets(this.host.w3).then((d) => {
    const sets = d.sets.map((s) => ({ id: s.id, name: s.name, tiles: s.tiles.map((t) => t.id) }));
    this.ownTiles = new Map(sets.map((s) => [s.id, s.tiles]));
    return sets;
  });

  private status(row: HTMLElement, cls: string, title?: string) {
    row.firstElementChild!.className = `model-dot ${cls}`;
    if (title) row.title = title;
  }

  private facts() {
    const { terrain } = this.host;
    this.texHeading.textContent = `Ground textures (${terrain.groundTiles.length})`;
    this.groundFacts.textContent = `${terrain.groundTiles.length} ground · ${terrain.cliffTiles.length} cliff textures`;
  }

  /** Adds tile i's row to the side list and loads its texture. */
  loadTile(i: number, paths: Map<string, string>) {
    const { w3, doc, terrain, renderer } = this.host;
    const drawn = () => drawnGroundTiles(terrain, this.ownTiles?.get(terrain.tileset))[i];
    const id = drawn(), path = paths.get(id);
    const row = h("div.model-row", { title: path ?? id }, h("span.model-dot.pending", {}, "●"), h("span", {}, `${id} `), h("small.muted", {}, path?.split("\\").pop() ?? "unknown tile"));
    this.texList.append(row);
    this.facts();
    if (!path) { this.status(row, "missing"); return; }
    let img = this.tileImages.get(id);
    if (!img) {
      img = readGroundTexture(w3, doc, path).then(({ buf, name }) => ({ img: decodeImage(buf, name), name }));
      this.tileImages.set(id, img);
    }
    void this.host.artLoad(img.then(({ img: mip, name }) => {
      // The list may have changed meanwhile; only the current index gets it.
      if (drawn() !== id) return;
      renderer.setGroundTexture(i, mip);
      row.title = name;
      this.status(row, "ok");
      this.host.loadRedraw();
    }).catch((e) => this.status(row, "missing", `${path}: ${(e as Error).message ?? e}`)));
  }

  /** The ground tiles drawn past the map's list (texture EXTRA_GROUND_TEXTURE + k), as last asked. */
  private extraTiles: readonly string[] = [];

  /** Loads the textures of the ground tiles a cliff plan draws past the map's list (planCliffs' extraGround, SD): tile
   *  k into texture EXTRA_GROUND_TEXTURE + k. A load that a later call made another tile's is dropped. */
  loadExtraTiles(tiles: readonly string[]) {
    const before = this.extraTiles;
    this.extraTiles = [...tiles];
    const { w3, doc, renderer } = this.host;
    tiles.forEach((id, k) => {
      if (before[k] === id) return;
      void this.host.artLoad(tilePaths(w3).then(async (paths) => {
        const path = paths.get(id);
        if (!path || this.extraTiles[k] !== id) return;
        let img = this.tileImages.get(id);
        if (!img) {
          img = readGroundTexture(w3, doc, path).then(({ buf, name }) => ({ img: decodeImage(buf, name), name }));
          this.tileImages.set(id, img);
        }
        const { img: mip } = await img;
        if (this.extraTiles[k] !== id) return;
        renderer.setGroundTexture(EXTRA_GROUND_TEXTURE + k, mip);
        this.host.loadRedraw();
      }).catch(() => { /* the cliff's ground stays undrawn there, as without the tile */ }));
    });
  }

  /** Rebuilds the side list and the renderer's textures after the tile list changed. */
  readonly syncTileList = async () => {
    const paths = await tilePaths(this.host.w3);
    await this.ownReady;
    // Emptied only now: rows added meanwhile (another sync, a tile being added) would stay otherwise.
    this.texList.replaceChildren();
    this.facts();
    this.host.terrain.groundTiles.forEach((_, i) => this.loadTile(i, paths));
  };

  /** What the tileset decides besides the tiles: blight, water, shoreline, default lighting. */
  loadTilesetArt() {
    this.loadBlightAndWater();
    Promise.all([tilePaths(this.host.w3), this.ownReady]).then(([paths]) => this.host.terrain.groundTiles.forEach((_, i) => this.loadTile(i, paths)))
      .catch((e) => this.texList.replaceChildren(h("div.model-warn", {}, `Terrain.slk: ${(e as Error).message ?? e}`)));
  }

  /** The tileset's blight texture and water frames (also read again when the map's imports changed). */
  loadBlightAndWater() {
    const { w3, doc, terrain, renderer, artLoad, loadRedraw } = this.host;
    // The tileset's blight texture (UI\WorldEditData.txt, [TileSets]: name,texture).
    void artLoad(w3.game.readText("UI\\WorldEditData.txt").then(async (text) => {
      const entry = parseIni(text).get("TileSets")?.get(terrain.tileset.toLowerCase());
      const path = entry?.split(",")[1]?.trim();
      if (!path) return;
      const { buf, name } = await readGroundTexture(w3, doc, `${path}.blp`);
      renderer.setGroundTexture(BLIGHT_TEXTURE, decodeImage(buf, name));
      loadRedraw();
    }).catch(() => { /* blight shows as the placeholder colour */ }));
    // The tileset's water (TerrainArt\Water.slk, row "<tileset>Sha"): animation frames
    // <texFile>00…, frames per second, and the shallow/deep colour ramp (alpha, r, g, b).
    void artLoad(w3.game.readText("TerrainArt\\Water.slk").then((text) => {
      const rows = parseSlk(text);
      const row = rows.find((r) => r.waterID === `${terrain.tileset}Sha`) ?? rows.find((r) => r.waterID?.toLowerCase() === `${terrain.tileset}sha`.toLowerCase());
      if (!row) return;
      // Shoreline models: <shoreDir>\<file>\<file>0.mdx.
      const shore = (file: string) => `${row.shoreDir}\\${file}\\${file}0.mdx`;
      if (row.shoreDir && row.shoreSFile) {
        this.host.shoreFound({ straight: shore(row.shoreSFile), outside: shore(row.shoreOCFile || row.shoreSFile), inside: shore(row.shoreICFile || row.shoreSFile) });
      }
      const argb = (k: string) => [`${k}_R`, `${k}_G`, `${k}_B`, `${k}_A`].map((c) => Number(row[c] ?? 255) / 255);
      const frames = Math.max(1, Number(row.numTex) || 1);
      // `lighting` 0 (Dungeon, Underground, Felwood): the map's lighting leaves the water as it is.
      renderer.setWaterLook({ rate: Number(row.texRate) || 1, shallowMin: argb("Smin"), shallowMax: argb("Smax"), deepMin: argb("Dmin"), deepMax: argb("Dmax"), lit: Number(row.lighting ?? 1) !== 0 }, frames);
      for (let i = 0; i < frames; i++) {
        const path = frames > 1 ? `${row.texFile}${String(i).padStart(2, "0")}.blp` : `${row.texFile}.blp`;
        // The tileset's own water frames (`_Tilesets/<letter>.w3mod`) where it has them.
        void artLoad(readFile(w3, doc, path, terrain.tileset).then((buf) => { renderer.setWaterFrame(i, decodeImage(buf, path)); loadRedraw(); }, () => {}));
      }
    }).catch(() => { /* the default water colour */ }));
  }

  /** HD water's waves: the game's water normal map (the HD art has one; without it the water is flat). The same for
   *  every tileset, so read once; a graphics mode change opens the editor again. Nothing in classic graphics. */
  loadWaterWave(mode: string) {
    if (mode === "sd") return;
    const { w3, doc, renderer } = this.host;
    const path = "ReplaceableTextures\\Water\\Water_Normal.blp";
    void this.host.artLoad(readFile(w3, doc, path).then((buf) => { renderer.setWaterWave(decodeImage(buf, path)); this.host.loadRedraw(); }, () => {}));
    // The sky the water mirrors: the second cube of Lordaeron's water environment map (hdCubeFaces).
    void this.host.artLoad(readFile(w3, doc, HD_WATER_CUBE).then((buf) => {
      renderer.setWaterCube(hdCubeFaces(buf));
      this.host.loadRedraw();
    }, () => {}));
  }
}
