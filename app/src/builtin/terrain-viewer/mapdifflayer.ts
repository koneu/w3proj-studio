// The visual map diff in the terrain view: the old state of the map (a git commit's files, mapdiffsource.ts), what
// differs from the map as the view holds it now (mapdiff.ts), the legend over the view and the marks of added, removed
// and moved objects. Made again after edits like the Analysis layers. View state only: nothing here is saved.

import type { Terrain } from "../../lib/terrain/w3e";
import { doodadNumber } from "../../lib/terrain/dooversion";
import { h } from "../../workbench/dom";
import { CHANGE_KINDS, CHANGE_RGB, diffObjects, diffTerrain, paintDiff, type ChangeKind, type ObjectDiff, type PlacedFacts, type TerrainDiff } from "./mapdiff";

/** The old state a comparison is made against. */
export interface DiffBase {
  hash: string;
  short: string;
  subject: string;
  terrain: Terrain;
  doodads: PlacedFacts[];
  units: PlacedFacts[];
}

export interface DiffHost {
  /** The terrain the editor holds (the same object while it is open). */
  terrain: Terrain;
  /** The placed doodads and destructables, and units and items, as the view holds them now. */
  doodads(): readonly PlacedFacts[];
  units(): readonly PlacedFacts[];
}

const MARK_KINDS = ["added", "removed", "moved"] as const;
type MarkKind = (typeof MARK_KINDS)[number];
const MARK_TEXT: Record<MarkKind, string> = { added: "+", removed: "×", moved: "↔" };
const MARK_TITLE: Record<MarkKind, string> = { added: "Added", removed: "Removed", moved: "Moved or changed" };
/** More marks than this aren't made (the counts still say how many): a map with thousands changed would drown the view. */
export const MAX_MARKS = 400;

/** What the comparison shows now, for the state report. */
export interface DiffState {
  active: boolean;
  hash: string | null;
  short: string | null;
  subject: string | null;
  cells: Record<ChangeKind | "mixed" | "total", number>;
  objects: Record<MarkKind, number>;
  note: string | null;
  /** The marks made (up to MAX_MARKS). */
  marks: { kind: MarkKind; id: string; x: number; y: number; unit: boolean }[];
}

const NO_CELLS = { height: 0, tile: 0, cliff: 0, water: 0, mixed: 0, total: 0 };
const noState = (): DiffState => ({ active: false, hash: null, short: null, subject: null, cells: { ...NO_CELLS }, objects: { added: 0, removed: 0, moved: 0 }, note: null, marks: [] });

const KIND_TEXT: Record<ChangeKind | "mixed", string> = { height: "Height", tile: "Ground tile", cliff: "Cliff level or type", water: "Water", mixed: "More than one kind" };
const MARK_COLOUR: Record<MarkKind, string> = { added: "#3ddc4a", removed: "#ff4d4d", moved: "#ffd21f" };
const rgb = (c: readonly number[]) => `rgb(${c[0]}, ${c[1]}, ${c[2]})`;

export function createMapDiff(host: DiffHost) {
  const title = h("div.terrain-legend-title");
  const rows = h("div.terrain-legend-rows");
  const note = h("div.terrain-legend-note");
  const legend = h("div.terrain-legend.diff-legend", { hidden: true, role: "group", "aria-label": "Map comparison legend" }, title, rows, note);
  let base: DiffBase | null = null;
  let marks: { x: number; y: number; el: HTMLElement }[] = [];
  let state = noState();

  const row = (swatch: string, text: string, count: number) =>
    h("div.terrain-legend-row", {}, h("span.terrain-legend-swatch", { style: `background: ${swatch}` }), h("span", {}, text), h("span.terrain-legend-count", {}, String(count)));

  /** Compares the old state with the map as it is now: the picture, or null when the terrain can't be compared. The
   *  legend, the marks and the state follow. */
  const compare = (): { rgba: Uint8Array | null } => {
    if (!base) return { rgba: null };
    const now = host.terrain;
    const t = diffTerrain(base.terrain, now);
    const units = diffObjects(base.units, host.units(), (e) => (e as { editorId?: unknown }).editorId);
    const doodads = diffObjects(base.doodads, host.doodads(), (e) => doodadNumber(e as unknown as Record<string, unknown>));
    const terrain: TerrainDiff | null = "error" in t ? null : t;
    const found: { kind: MarkKind; e: PlacedFacts; unit: boolean; was?: PlacedFacts }[] = [];
    const take = (d: ObjectDiff<PlacedFacts>, unit: boolean) => {
      for (const e of d.added) found.push({ kind: "added", e, unit });
      for (const e of d.removed) found.push({ kind: "removed", e, unit });
      for (const c of d.changed) found.push({ kind: "moved", e: c.now, unit, was: c.was });
    };
    take(units, true);
    take(doodads, false);
    const counts = { added: 0, removed: 0, moved: 0 };
    for (const f of found) counts[f.kind]++;
    const shown = found.slice(0, MAX_MARKS);
    marks = shown.map((f) => ({
      x: f.e.position[0], y: f.e.position[1],
      el: h(`span.terrain-label.diff-mark.${f.kind}`, { title: `${MARK_TITLE[f.kind]}: ${f.e.id}${f.was && f.kind === "moved" ? ` (was at ${Math.round(f.was.position[0])}, ${Math.round(f.was.position[1])})` : ""}` }, MARK_TEXT[f.kind]),
    }));
    const cells = terrain?.counts ?? { ...NO_CELLS };
    const notes = [terrain?.note ?? ("error" in t ? `The terrain can't be compared: ${t.error}.` : null), found.length > MAX_MARKS ? `Only the first ${MAX_MARKS} of ${found.length} objects are marked.` : null].filter(Boolean) as string[];
    title.textContent = `Changes since ${base.short}: ${base.subject}`;
    rows.replaceChildren(
      ...CHANGE_KINDS.map((k) => row(rgb(CHANGE_RGB[k]), `${KIND_TEXT[k]} (tiles)`, cells[k])),
      row(rgb(CHANGE_RGB.mixed), `${KIND_TEXT.mixed} (tiles)`, cells.mixed),
      ...MARK_KINDS.map((k) => row(MARK_COLOUR[k], `${MARK_TITLE[k]} (objects)`, counts[k])),
    );
    note.textContent = notes.join(" ");
    note.hidden = !notes.length;
    legend.hidden = false;
    state = {
      active: true, hash: base.hash, short: base.short, subject: base.subject, cells: { ...cells }, objects: counts, note: notes.join(" ") || null,
      marks: shown.map((f) => ({ kind: f.kind, id: f.e.id, x: f.e.position[0], y: f.e.position[1], unit: f.unit })),
    };
    return { rgba: terrain ? paintDiff(terrain) : null };
  };

  return {
    legend,
    active: () => base !== null,
    /** Starts comparing against `from` (the map as of a commit). */
    start(from: DiffBase) { base = from; },
    /** Stops: the legend and marks go. */
    stop() {
      base = null;
      marks = [];
      legend.hidden = true;
      state = noState();
    },
    /** The picture over the ground (4 x 4 pixels a tile, as the other layers; null: nothing to tint), the legend and marks made again. */
    picture(): Uint8Array | null { return compare().rgba; },
    /** The marks to lay over the map (world positions). */
    labels: (): { x: number; y: number; el: HTMLElement }[] => marks,
    state: (): DiffState => state,
  };
}
