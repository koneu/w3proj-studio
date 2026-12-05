// Export Minimap: a picture of the map as the minimap draws it, as a PNG file anywhere on disk, with the World
// Editor's options (WESTRING_EXPORTMINIMAP_*, MINIMAPOPT_*): what it includes (terrain, water, blight, the pathing map,
// doodads, units, regions, preview icons), the playable area or the whole map, the image size and smoothing. It is
// made from the terrain editor's state as it is now, unsaved edits included (regions: the Region Editor's).

import type { W3Api } from "../../extensions/api";
import { encodePng } from "../../lib/image/png";
import { TEAM_COLORS } from "../../lib/model/renderer";
import { NO_BUILD, NO_WALK, NO_WATER } from "../../lib/terrain/pathing";
import { startColor } from "../../lib/terrain/minimapicons";
import type { Terrain } from "../../lib/terrain/w3e";
import { h } from "../../workbench/dom";
import { keyOf } from "../../lib/keys";
import { minimapFrame, renderMinimap, type MinimapInput, type Rgb } from "./minimap";
import type { Placed } from "./objects";

export interface ExportOptions {
  terrain: boolean;
  water: boolean;
  /** Blighted ground in the tileset's blight colour (the editor paints it dark brown). */
  blight: boolean;
  pathing: boolean;
  doodads: boolean;
  units: boolean;
  regions: boolean;
  icons: boolean;
  /** Without them (false) the preview icons of gold mines and neutral buildings are left out (the minimap panel's Show
   *  Neutral Buildings; unset: drawn). */
  neutralBuildings?: boolean;
  /** One icon per creep camp (campicons.ts), the World Editor's "Include Creep Camp Icons". */
  camps: boolean;
  /** Only the playable area (else the whole map, its border too). */
  playableOnly: boolean;
  /** Side of the square picture in pixels. */
  size: number;
  smooth: boolean;
}

export const EXPORT_SIZES = [128, 256, 512, 1024, 2048];
/** The World Editor's (7003, 2026-11-12): terrain, water, doodads and the playable area only; blight, the pathing map,
 *  units, regions and the preview icons off. */
export const DEFAULT_EXPORT: ExportOptions = {
  terrain: true, water: true, blight: false, pathing: false, doodads: true, units: false, regions: false, icons: false, camps: false, playableOnly: true, size: 256, smooth: true,
};

/** What the minimap panel draws: Export Minimap's defaults with units, preview icons and blight on (the panel shows the
 *  whole picture of the playable area, blighted ground included). */
export const PANEL_EXPORT: ExportOptions = { ...DEFAULT_EXPORT, units: true, icons: true, blight: true, playableOnly: true };

/** The minimap panel's options from its three toggles (terrain.minimap.showNeutralBuildings, .showCreepCamps, .gameMinimap):
 *  the creep camps and neutral buildings as asked; the game's minimap draws no units. */
export function panelExport(shows: { neutralBuildings: boolean; creepCamps: boolean; game: boolean }): ExportOptions {
  return { ...PANEL_EXPORT, neutralBuildings: shows.neutralBuildings, camps: shows.creepCamps, units: !shows.game };
}

/** The minimap panel's picture with its three toggles. View Game Minimap draws the editor's own picture too, without
 *  the units, not the map's stored war3mapMap.blp: the World Editor (2026-12-05, a map whose imported war3mapMap.blp
 *  is red, green, blue and white quarters) shows its terrain picture with the box ticked as well. */
export function panelPicture(src: ExportSource, shows: { neutralBuildings: boolean; creepCamps: boolean; game: boolean }, size: number): Promise<Uint8ClampedArray> {
  return exportPicture(src, { ...panelExport(shows), size });
}

/** What the picture is made of, from the open terrain editor. */
export interface ExportSource {
  /** The margins, the ground's and water's colours, the doodads with a minimap colour (minimapgen's minimapBase). */
  base: Omit<MinimapInput, "params">;
  terrain: Terrain;
  units: Placed[];
  /** The pathing map as generated (cells over the whole map, rows from the south). */
  pathing(): Promise<{ cells: Uint8Array; width: number; height: number }>;
  regions(): Promise<{ left: number; bottom: number; right: number; top: number; color?: { red: number; green: number; blue: number } }[]>;
  /** Which icon a unit gets: 0 gold mine, 1 neutral building, null none (start locations by their id). */
  iconKind(): Promise<(u: { id: string; player?: number }) => 0 | 1 | null>;
  /** The creep camps' icons: where (the first creep) and the colour by level. */
  camps(): Promise<{ x: number; y: number; rgb: Rgb; tough: boolean }[]>;
  /** The icon pictures (WorldEditData's MinimapIconGold, …NeutralBuilding, …StartLoc; 3 is …CreepCampSmall, 4 …CreepCampLarge), null when unreadable. */
  iconImage(type: 0 | 1 | 2 | 3 | 4): Promise<{ width: number; height: number; rgba: Uint8Array } | null>;
  /** The look of the minimap (settings terrain.minimap.*). */
  params: MinimapInput["params"];
  /** A partial load (Open Subterrains…): the open part is drawn from the editor, the rest comes from the stored minimap. */
  partial?: PartialPicture;
}

/** What a partial load's picture takes from the stored minimap outside the open part. */
export interface PartialPicture {
  /** Whether a world point lies in the open part (drawn from the editor's state, units and icons from its objects). */
  open(x: number, y: number): boolean;
  /** war3mapMap.blp decoded (the playable area, square); null when there is none or it can't be read (drawn as loaded). */
  picture: { width: number; height: number; rgba: ArrayLike<number> } | null;
  /** war3map.mmp's icons at world points: those outside the open part are drawn as stored. */
  icons: { type: 0 | 1 | 2; x: number; y: number; tint?: Rgb }[];
}

/** The stored picture's colour at each pixel of a picture of `size` (the whole map or the playable area) outside the
 *  open part; null inside it, off the stored picture, or where there is none. */
function storedAt(src: ExportSource, part: PartialPicture, size: number, wholeMap: boolean): MinimapInput["stored"] {
  const pic = part.picture;
  if (!pic || pic.width !== pic.height || pic.width < 1) return undefined;
  const t = src.base.terrain, margins = src.base.margins;
  const out = minimapFrame(t, margins, size, wholeMap), from = minimapFrame(t, margins, pic.width);
  const [left, top, w, h] = from.box;
  return (px, py) => {
    const [x, y] = out.toWorld(px + 0.5, py + 0.5);
    if (part.open(x, y)) return null;
    const [sx, sy] = from.toPixel(x, y).map(Math.floor);
    if (sx < left || sy < top || sx >= left + w || sy >= top + h) return null;
    const i = (sy * pic.width + sx) * 4;
    return [pic.rgba[i], pic.rgba[i + 1], pic.rgba[i + 2]];
  };
}

/** The pathing map's colours: unwalkable ground red, deep water blue, shallow water light blue, unbuildable yellow. */
export function pathingOverlay(cells: Uint8Array): Uint8Array {
  const rgba = new Uint8Array(cells.length * 4);
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    if (c & NO_WALK) rgba.set(c & NO_WATER ? [230, 30, 30, 170] : [30, 90, 240, 170], i * 4);
    else if (!(c & NO_WATER)) rgba.set([60, 150, 255, 110], i * 4);
    else if (c & NO_BUILD) rgba.set([230, 200, 40, 110], i * 4);
  }
  return rgba;
}

const NEUTRAL_RGB: Rgb = [46, 45, 46];
const ownerRgb = (player: number | undefined): Rgb => (player !== undefined && player < TEAM_COLORS.length ? TEAM_COLORS[player][1] as Rgb : NEUTRAL_RGB);

/** The picture's pixels (RGBA, rows from the top) with these options. */
export async function exportPicture(src: ExportSource, o: ExportOptions): Promise<Uint8ClampedArray> {
  const input: MinimapInput = {
    ...src.base,
    objects: o.doodads ? src.base.objects : [],
    params: { ...src.params, ...(o.smooth ? {} : { blurPasses: 0 }) },
    size: o.size,
    show: { terrain: o.terrain, water: o.water, blight: o.blight },
    wholeMap: !o.playableOnly,
  };
  const part = src.partial;
  if (part) input.stored = storedAt(src, part, o.size, !o.playableOnly);
  if (o.pathing) {
    const p = await src.pathing();
    input.overlay = { rgba: pathingOverlay(p.cells), width: p.width, height: p.height };
  }
  if (o.units) input.units = src.units.filter((u) => u.id !== "sloc").map((u) => ({ x: u.position[0], y: u.position[1], rgb: ownerRgb(u.player) }));
  if (o.regions) {
    input.regions = (await src.regions()).map((r) => ({ left: r.left, bottom: r.bottom, right: r.right, top: r.top, rgb: r.color ? [r.color.red, r.color.green, r.color.blue] as Rgb : [255, 255, 255] }));
  }
  if (o.icons) {
    const kindOf = await src.iconKind();
    const images = await Promise.all(([0, 1, 2] as const).map((t) => src.iconImage(t)));
    // A partial load: the open part's from its objects, the rest as war3map.mmp has them (the halo's objects are
    // loaded but drawn as stored too, so none comes twice).
    const live = part ? src.units.filter((u) => part.open(u.position[0], u.position[1])) : src.units;
    const wanted = (type: number | null) => type !== null && (o.neutralBuildings !== false || type === 2);
    input.icons = live.flatMap((u) => {
      const type = u.id === "sloc" ? 2 : kindOf(u);
      const image = !wanted(type) ? null : images[type!];
      if (!image) return [];
      const c = type === 2 ? startColor(u.player ?? 0) : null;
      return [{ x: u.position[0], y: u.position[1], image, tint: c ? [c.red, c.green, c.blue] as Rgb : undefined }];
    });
    for (const i of part?.icons ?? []) {
      const image = wanted(i.type) ? images[i.type] : null;
      if (image && !part!.open(i.x, i.y)) input.icons.push({ x: i.x, y: i.y, image, tint: i.tint });
    }
  }
  if (o.camps) {
    const [marks, small, large] = await Promise.all([src.camps(), src.iconImage(3), src.iconImage(4)]);
    // Tough camps have the large picture, drawn as wide as the small one (measured: 16 pixels of 256).
    input.icons = [...(input.icons ?? []), ...marks.flatMap((m) => { const image = m.tough ? large ?? small : small; return image ? [{ x: m.x, y: m.y, image, tint: m.rgb, onPixel: true, average: true }] : []; })];
  }
  return renderMinimap(input);
}

/** Asks for the options (starting from `last`); null when cancelled. */
export function askExportOptions(last: ExportOptions): Promise<ExportOptions | null> {
  return new Promise((resolve) => {
    const box = (key: keyof ExportOptions, label: string) => {
      const input = h("input", { type: "checkbox", checked: last[key] === true, "data-option": key });
      return { key, input, el: h("label.minimap-opt", {}, input, ` ${label}`) };
    };
    const boxes = [box("terrain", "Include terrain"), box("water", "Include water"), box("blight", "Include blight"), box("pathing", "Include pathing map"), box("doodads", "Include doodads"),
      box("units", "Include units"), box("regions", "Include regions"), box("icons", "Include preview icons"), box("camps", "Include creep camp icons"), box("playableOnly", "Playable area only")];
    const size = h("select.minimap-size", {}, ...EXPORT_SIZES.map((s) => h("option", { value: String(s), selected: s === last.size }, `${s} × ${s}`)));
    const smooth = h("input.minimap-smooth", { type: "checkbox", checked: last.smooth });
    const close = (v: ExportOptions | null) => { overlay.remove(); resolve(v); };
    const ok = () => {
      const o = { ...last, size: Number(size.value), smooth: smooth.checked } as ExportOptions;
      for (const b of boxes) (o as unknown as Record<string, unknown>)[b.key] = b.input.checked;
      close(o);
    };
    const overlay = h("div.picker-overlay.newmap-overlay.minimap-export-overlay", {
      tabindex: -1,
      onmousedown: (e: MouseEvent) => { if (e.target === overlay) close(null); },
      onkeydown: (e: KeyboardEvent) => { if (keyOf(e) === "Escape") close(null); if (keyOf(e) === "Enter") ok(); },
    }, h("div.picker.newmap-dialog.minimap-export-dialog", {},
      h("div.picker-header", {}, h("strong", {}, "Export Minimap"), h("button.icon-button", { title: "Close (Esc)", onclick: () => close(null) }, "×")),
      h("div.minimap-opts", {}, ...boxes.map((b) => b.el)),
      h("label.newmap-row", {}, h("span.newmap-label", {}, "Image size"), size),
      h("label.newmap-row", {}, h("span.newmap-label", {}, "Smoothing"), smooth),
      h("div.newmap-buttons", {}, h("button", { onclick: () => close(null) }, "Cancel"), h("button.primary", { onclick: ok }, "Export…"))));
    document.body.append(overlay);
    overlay.focus();
  });
}

/** What was chosen last (this session). */
let lastOptions: ExportOptions = { ...DEFAULT_EXPORT };

/** Asks for the options (unless `given`) and a file, and writes the picture there; returns the path, null when
 *  cancelled. `source` is asked for after the options, so the picture has the edits made up to then. */
export async function exportMinimap(w3: W3Api, source: () => Promise<ExportSource>, given?: Partial<ExportOptions>): Promise<string | null> {
  const project = w3.workspace.project();
  if (!project) throw new Error("Open or import a project first.");
  const options = given ? { ...DEFAULT_EXPORT, ...given } : await askExportOptions(lastOptions);
  if (!options) return null;
  if (!given) lastOptions = options;
  const size = Math.round(options.size);
  if (!(size >= 16 && size <= 4096)) throw new Error(`The image size ${options.size} isn't between 16 and 4096 pixels.`);
  const target = await w3.window.pickSaveFile({ title: "Export Minimap", defaultPath: `${project.name} minimap.png`, filters: [{ name: "PNG image", extensions: ["png"] }] });
  if (!target) return null;
  const src = await source();
  const rgba = await exportPicture(src, { ...options, size });
  const png = await encodePng(size, size, rgba);
  // The dialogs wait for the person: the picture is of the project it was asked for, or none.
  if (w3.workspace.project()?.root !== project.root) throw new Error("Another project was opened meanwhile; the minimap wasn't exported.");
  const path = /\.png$/i.test(target) ? target : `${target}.png`;
  await w3.backend.writeBytes(path, png);
  void w3.window.showInfo(`Minimap (${size}×${size}) exported to ${path}`);
  return path;
}
