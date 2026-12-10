// The Analysis layers of the terrain view, made from the map as the view holds it: the legend over the view, the
// marks of gold mines and creep camps, and the picture of the layer asked for (one pixel per pathing cell, in
// the format of the other ground layers). View state only: nothing here is saved into the map.

import type { W3Api } from "../../extensions/api";
import { NO_WALK } from "../../lib/terrain/pathing";
import type { Terrain } from "../../lib/terrain/w3e";
import { h } from "../../workbench/dom";
import { BLOCK, blockedShare, CELL, densityGrid, paintGrid, rampGradient, walkDistance, type Legend, type Marker } from "./analysis";
import { campsOf } from "./meleecheck";
import { meleeUnits, walkGrid, type WalkSource } from "./meleefacts";

export const ANALYSIS_LAYERS = ["analysisDensity", "analysisBlocked", "analysisDistance"] as const;
export type AnalysisLayer = (typeof ANALYSIS_LAYERS)[number];

const LAYER_TITLE: Record<AnalysisLayer, string> = { analysisDensity: "Doodad density", analysisBlocked: "Blocked pathing", analysisDistance: "Walking distance from the start locations" };

export interface AnalysisHost {
  w3: W3Api;
  terrain: Terrain;
  /** The placed doodads and destructables as the view holds them now. */
  doodads(): readonly { position: readonly number[] }[];
  /** The map's ground and objects, as the melee checks read them. */
  walk(): WalkSource;
  /** The pathing map the Pathing layer draws. */
  pathing(): Promise<{ cells: Uint8Array; width: number; height: number }>;
}

/** What the layer drew last, for the state report. */
export interface AnalysisState { layer: AnalysisLayer | null; title: string; lo: string | null; hi: string | null; note: string | null; painted: number; markers: { kind: string; text: string }[] }

export function createAnalysis(host: AnalysisHost) {
  const bar = h("div.terrain-legend-bar", { style: `background: ${rampGradient()}` });
  const title = h("div.terrain-legend-title");
  const lo = h("span"), hi = h("span");
  const scale = h("div.terrain-legend-scale", {}, lo, hi);
  const note = h("div.terrain-legend-note");
  const legend = h("div.terrain-legend", { hidden: true, role: "group", "aria-label": "Analysis legend" }, title, bar, scale, note);
  let markers: Marker[] = [];
  let state: AnalysisState = { layer: null, title: "", lo: null, hi: null, note: null, painted: 0, markers: [] };

  const show = (layer: AnalysisLayer, l: Legend, painted: number) => {
    title.textContent = l.title;
    lo.textContent = l.lo ?? "";
    hi.textContent = l.hi ?? "";
    bar.hidden = scale.hidden = l.lo === undefined;
    note.textContent = l.note ?? "";
    note.hidden = !l.note;
    legend.hidden = false;
    state = { layer, title: l.title, lo: l.lo ?? null, hi: l.hi ?? null, note: l.note ?? null, painted, markers: markers.map((m) => ({ kind: m.kind, text: m.text })) };
  };

  /** The doodads per block of 4 x 4 cells. */
  const density = (W: number, H: number) => {
    const t = host.terrain, g = densityGrid(host.doodads(), t.offsetX, t.offsetY, W, H);
    const { rgba, painted } = paintGrid(g.counts, g.bw, BLOCK, W, H, 0, Math.max(1, g.max), 0.62, (v) => v === 0);
    return { rgba, painted, legend: { title: `Doodad density: doodads and destructables per ${CELL * BLOCK} x ${CELL * BLOCK}`, lo: "0", hi: String(g.max) } };
  };

  /** The share of the cells nothing walks on, per block of 4 x 4 cells. */
  const blocked = async (W: number, H: number) => {
    const p = await host.pathing();
    if (p.width !== W || p.height !== H) return { rgba: null, painted: 0, legend: { title: "Blocked pathing", note: "The pathing map doesn't fit the terrain yet." } };
    const g = blockedShare(p.cells, p.width, p.height, NO_WALK);
    const { rgba, painted } = paintGrid(g.share, g.bw, BLOCK, W, H, 0, 1);
    return { rgba, painted, legend: { title: `Blocked pathing: share of cells nothing walks on, per ${CELL * BLOCK} x ${CELL * BLOCK}`, lo: "0 %", hi: "100 %" } };
  };

  /** Walking distance from the nearest start location, and the marks of the mines and camps. */
  const distance = async (W: number, H: number, latest: () => boolean) => {
    const t = host.terrain, src = host.walk();
    const [grid, { placed, units, level }] = await Promise.all([walkGrid(src), meleeUnits(host.w3, src)]);
    if (!latest()) return null;
    const starts = units.filter((u) => u.id === "sloc");
    const none = { rgba: null, painted: 0, legend: { title: "Walking distance from the start locations", note: "This map has no start locations, so there is no distance to show." } };
    if (!starts.length) { markers = []; return none; }
    if (grid.width !== W || grid.height !== H) return { ...none, legend: { title: none.legend.title, note: "The pathing map doesn't fit the terrain yet." } };
    const sources = starts.map((s) => [Math.floor((s.x - t.offsetX) / CELL), Math.floor((s.y - t.offsetY) / CELL)] as [number, number]);
    const d = await walkDistance(grid.blocked, W, H, sources, { cancelled: () => !latest() });
    if (!d || !latest()) return null;
    let far = 0;
    for (const v of d) if (Number.isFinite(v) && v > far) far = v;
    const { rgba, painted } = paintGrid(d, W, 1, W, H, 0, Math.max(1, far));
    const mines = placed.filter((e) => e.id === "ngol");
    const camps = campsOf(units, { level });
    markers = [
      ...mines.map((m): Marker => ({ x: m.position[0], y: m.position[1], kind: "mine", text: `${m.gold ?? 0}`, title: `Gold mine: ${m.gold ?? 0} gold` })),
      ...camps.map((c): Marker => ({ x: c.centre[0], y: c.centre[1], kind: "camp", text: `L${c.level}`, title: `Creep camp: ${c.creeps.length} creep${c.creeps.length === 1 ? "" : "s"}, total level ${c.level}` })),
    ];
    return { rgba, painted, legend: { title: "Walking distance from the nearest start location (units)", lo: "0", hi: String(Math.round(far)), note: "Clear: unreachable on foot. Numbers: gold of a mine, L and the total level of a camp." } };
  };

  return {
    legend,
    /** The marks to lay over the map (world positions), as label elements. */
    labels: (): { x: number; y: number; el: HTMLElement }[] => markers.map((m) => ({
      x: m.x, y: m.y, el: h(`span.terrain-label.analysis-mark.${m.kind}`, { title: m.title }, m.text),
    })),
    /** The picture of `layer` (W x H pixels, one per pathing cell) and its legend and marks; null when `latest`
     *  says a newer one was asked for meanwhile (nothing is changed then). Throws what the data's reading throws. */
    async picture(layer: AnalysisLayer, W: number, H: number, latest: () => boolean): Promise<Uint8Array | null | undefined> {
      let made;
      try {
        made = layer === "analysisDensity" ? density(W, H) : layer === "analysisBlocked" ? await blocked(W, H) : await distance(W, H, latest);
      } catch (e) {
        // What can't be read (the game's unit table, a pathing map that fails) is said in the legend, where the layer is looked at.
        if (!latest()) return undefined;
        markers = [];
        show(layer, { title: LAYER_TITLE[layer], note: `Couldn't be worked out: ${(e as Error)?.message ?? e}` }, 0);
        return null;
      }
      if (!made || !latest()) return undefined;
      if (layer !== "analysisDistance") markers = [];
      show(layer, made.legend, made.painted);
      return made.rgba;
    },
    /** No analysis layer is shown: the legend and marks go. */
    off() {
      legend.hidden = true;
      markers = [];
      state = { layer: null, title: "", lo: null, hi: null, note: null, painted: 0, markers: [] };
    },
    state: (): AnalysisState => state,
  };
}
