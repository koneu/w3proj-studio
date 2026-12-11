// Terrain: Export Height Map… and Import Height Map…: the ground heights of the whole map or of a region as a 16-bit
// greyscale PNG, and a PNG (8 or 16 bit grey, or colour by its luminance) as ground heights, one undo step (the
// pure part is lib/terrain/heightmap.ts; the edit is wholemapcmds.ts' heightMapCmds).
// Both take their options as the dialog would give them when run with an argument (scripts and tests).

import type { Disposable, W3Api } from "../../extensions/api";
import { keyOf } from "../../lib/keys";
import { readMapDoc } from "../../lib/formats/mapdoc";
import { defaultRange, readHeightMap, type HeightImage, type ImportOptions } from "../../lib/terrain/heightmap";
import { readArea, type Area } from "../../lib/terrain/area";
import { shapeOf, type ToolShape } from "../../lib/terrain/shapes";
import { h } from "../../workbench/dom";
import type { TerrainHost } from "./host";
import type { HeightMapGround } from "./toolhost";

/** The area a command was given: a region, a rectangle, or points (as the AI tools take them), none for the whole map. */
export interface HeightMapArea { region?: string; left?: number; bottom?: number; right?: number; top?: number; shape?: string; points?: unknown; width?: number }
export interface ExportRequest extends HeightMapArea { file?: string; cliffs?: boolean }
export interface ImportRequest extends HeightMapArea { file?: string; min?: number; max?: number; mode?: "replace" | "add"; cliffs?: boolean }

const PNG = [{ name: "PNG image", extensions: ["png"] }];

/** What the import panel asks: the height black and white stand for, replace or add, and whether the cliff levels are in
 *  the picture's heights. null when cancelled. */
export function askHeightImport(file: { width: number; height: number; bits: number; stored: boolean }, into: { width: number; height: number; where: string }, start: ImportOptions): Promise<ImportOptions | null> {
  return new Promise((resolve) => {
    const num = (value: number, title: string) => h("input.newmap-input.height-import-num", { type: "number", step: "any", value: String(value), title }) as HTMLInputElement;
    const black = num(start.min, "The height, in world units, that black stands for"), white = num(start.max, "The height, in world units, that white stands for");
    const mode = h("select.height-import-mode", {}, h("option", { value: "replace" }, "Replace the heights"), h("option", { value: "add" }, "Add to the current heights")) as HTMLSelectElement;
    mode.value = start.mode;
    const cliffs = h("input.height-import-cliffs", { type: "checkbox", checked: start.cliffs }) as HTMLInputElement;
    const note = h("div.muted", {}, `${file.width}×${file.height}, ${file.bits}-bit${file.stored ? ", with the range it was exported with" : ""} → ${into.where} (${into.width}×${into.height} corners)${file.width !== into.width || file.height !== into.height ? ", resampled" : ""}. Cliff levels, ramps and water stay.`);
    const error = h("div.muted.height-import-error", { style: { color: "var(--error, #e06c75)" } });
    const close = (v: ImportOptions | null) => { overlay.remove(); resolve(v); };
    const ok = () => {
      const min = Number(black.value), max = Number(white.value);
      if (!Number.isFinite(min) || !Number.isFinite(max) || black.value.trim() === "" || white.value.trim() === "") { error.textContent = "Black and white need a height each."; return; }
      if (min > max) { error.textContent = "Black is the lower height: it can't be above white."; return; }
      close({ min, max, mode: mode.value === "add" ? "add" : "replace", cliffs: cliffs.checked });
    };
    const row = (label: string, ...content: HTMLElement[]) => h("label.newmap-row", {}, h("span.newmap-label", {}, label), ...content);
    const overlay = h("div.picker-overlay.newmap-overlay.height-import-overlay", {
      tabindex: -1,
      onmousedown: (e: MouseEvent) => { if (e.target === overlay) close(null); },
      onkeydown: (e: KeyboardEvent) => {
        if (keyOf(e) === "Escape") close(null);
        if (keyOf(e) === "Enter" && (e.target as HTMLElement).tagName !== "SELECT") ok();
      },
    }, h("div.picker.newmap-dialog.height-import-dialog", {},
      h("div.picker-header", {}, h("strong", {}, "Import Height Map"), h("button.icon-button", { title: "Close (Esc)", onclick: () => close(null) }, "×")),
      row("Black is", black, h("span", {}, " world units")),
      row("White is", white, h("span", {}, " world units")),
      row("Heights", mode),
      h("label.newmap-row.height-import-check", { title: "The picture's heights include each corner's cliff level (level − 2) × 128, as an export with that option made them" }, cliffs, " Cliff levels are in the heights"),
      note, error,
      h("div.newmap-buttons", {},
        h("button", { onclick: () => close(null) }, "Cancel"),
        h("button.primary", { onclick: ok }, "Import"))));
    document.body.append(overlay);
    black.focus();
  });
}

export function registerHeightMapCommands(w3: W3Api, host: TerrainHost): Disposable[] {
  const { toolGroups, refuseLostView } = host;
  /** The terrain editor in front and its height map handle. */
  const front = (): { path: string; ground: HeightMapGround } => {
    const path = w3.editors.activePath();
    const ground = path ? toolGroups.editors.get(path)?.heightMap : undefined;
    if (!path || !ground) throw new Error("Switch to a terrain editor first.");
    refuseLostView(path);
    return { path, ground };
  };
  /** The shape a request names, else (UI) one of the map's regions or the whole map (null). */
  const chooseShape = async (given: HeightMapArea | undefined, ask: boolean, title: string): Promise<{ shape: ToolShape | null; name: string } | undefined> => {
    if (given && (given.region !== undefined || given.left !== undefined || given.points !== undefined)) {
      const area = await readArea(w3, given);
      const shape = shapeOf(given, area);
      return { shape: shape && shape.kind === "ellipse" && given.shape !== "ellipse" ? { kind: "box", area: shape.area } : shape, name: area?.name ?? "the area" };
    }
    if (!ask) return { shape: null, name: "the whole map" };
    const regions = (await readMapDoc<{ regions?: (Area & { name?: string })[] }>(w3, "map/war3map.w3r.json").catch(() => null))?.regions?.filter((r) => r.name) ?? [];
    if (!regions.length) return { shape: null, name: "the whole map" };
    const pick = await w3.window.quickPick<Area | null>([{ label: "Whole map", value: null }, ...regions.map((r) => ({ label: r.name!, description: "region", value: r }))], { placeholder: title });
    if (!pick) return undefined;
    return pick.value ? { shape: { kind: "box", area: { left: pick.value.left, bottom: pick.value.bottom, right: pick.value.right, top: pick.value.top, name: pick.value.name } }, name: pick.value.name ?? "the region" } : { shape: null, name: "the whole map" };
  };
  const same = (path: string, ground: HeightMapGround) => toolGroups.editors.get(path)?.heightMap === ground;
  const root = () => w3.workspace.project()?.root ?? null;

  return [
    w3.commands.register("w3.terrain.exportHeightMap", async (given?: ExportRequest) => {
      const { path, ground } = front(), project = root();
      const chosen = await chooseShape(given, !given, "Export the height map of…");
      if (!chosen) return null;
      const cliffs = given?.cliffs === true;
      const target = given?.file ?? await w3.window.pickSaveFile({ title: "Export Height Map", defaultPath: `${w3.workspace.project()?.name ?? "map"} heights.png`, filters: PNG });
      if (!target) return null;
      // The dialogs wait for the person: the editor and project are the ones asked in, or nothing is written.
      if (!same(path, ground) || root() !== project) throw new Error("The terrain editor closed or another project opened meanwhile; no height map was exported.");
      const place = ground.place(chosen.shape);
      if (!place) throw new Error(`${chosen.name} holds no corner of the map.`);
      const { png, info } = await ground.export(place, cliffs);
      const file = /\.png$/i.test(target) ? target : `${target}.png`;
      await w3.backend.writeBytes(file, png);
      const result = { file, width: info.width, height: info.height, min: info.min / 4, max: info.max / 4, cliffs };
      if (!given) void w3.window.showInfo(`Height map (${info.width}×${info.height}, ${result.min} to ${result.max}${cliffs ? ", cliff levels in" : ""}) exported to ${file}`);
      return result;
    }),
    w3.commands.register("w3.terrain.importHeightMap", async (given?: ImportRequest) => {
      const { path, ground } = front(), project = root();
      const chosen = await chooseShape(given, !given, "Import the height map into…");
      if (!chosen) return null;
      const source = given?.file ?? await w3.window.pickFile({ title: "Import Height Map", filters: PNG });
      if (!source) return null;
      const img: HeightImage = await readHeightMap(await w3.backend.readBytes(source));
      if (!same(path, ground) || root() !== project) throw new Error("The terrain editor closed or another project opened meanwhile; nothing was imported.");
      let place = ground.place(chosen.shape);
      if (!place) throw new Error(`${chosen.name} holds no corner of the map.`);
      const start = defaultRange(img);
      let options: ImportOptions | null = { min: given?.min ?? start.min, max: given?.max ?? start.max, mode: given?.mode ?? "replace", cliffs: given?.cliffs ?? start.cliffs };
      if (!given) {
        options = await askHeightImport({ width: img.width, height: img.height, bits: img.bits, stored: img.range !== null },
          { width: place.rect.x1 - place.rect.x0 + 1, height: place.rect.y1 - place.rect.y0 + 1, where: chosen.name }, options);
        if (!options) return null;
        // The editor may have closed, or the map changed size, while the panel was open.
        if (!same(path, ground) || root() !== project) throw new Error("The terrain editor closed or another project opened meanwhile; nothing was imported.");
        refuseLostView(path);
        place = ground.place(chosen.shape);
        if (!place) throw new Error(`${chosen.name} holds no corner of the map.`);
      }
      const r = ground.import(place, img, options);
      if (typeof r === "string") {
        if (given) throw new Error(r);
        void w3.window.showWarning(r);
        return null;
      }
      if (!given) {
        void w3.window.showInfo(r.changed.length
          ? `Height map imported: ${r.changed.length.toLocaleString()} corners changed${r.clamped ? `, ${r.clamped.toLocaleString()} cut off at the highest or lowest height a corner holds` : ""}. Undo takes it back.`
          : "The heights are the picture's already: nothing changed.");
      }
      return { changed: r.changed.length, clamped: r.clamped };
    }),
  ];
}
