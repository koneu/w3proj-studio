// The Replay layer of the terrain view: a replay's orders over the map, in the format of the other ground layers (one
// pixel per pathing cell) with a legend, as the Analysis layers (analysislayer.ts). The replay is read in Rust only (the
// w3proj crate's replay module, through the backend's replay_read) and comes here as JSON. A replay holds what players ordered,
// not where units went: the legend says so, and nothing here makes up paths, fights or deaths. Where units went and died
// comes from a recording of a test game (Test Map: Record Unit Paths; lib/recording.ts), drawn as each unit's path up
// to the scrubber's time and a cross where it died; with a replay as well, its orders are dots over them. View state only.

import type { Recording } from "../../lib/recording";
import { PLAYER_COLORS } from "../../lib/text/colortags";
import { h } from "../../workbench/dom";
import { BLOCK, CELL, paintGrid, rampGradient } from "./analysis";
import type { FolderReport } from "./replayfolder";
import { clock, mapKey, type ReplayData, type ReplayOrder, type ReplayPlayer } from "./replaydata";

export { clock, mapKey };
export type { ReplayData, ReplayOrder, ReplayPlayer };

/** What the legend says about what a replay is, word for word (app-smoke reads it). */
export const REPLAY_NOTE = "Orders given, not unit positions: a replay does not store where units were or died.";

/** The player colour as [r, g, b]; past the 24, neutral's. */
export function playerRgb(color: number): [number, number, number] {
  const hex = (PLAYER_COLORS[color] ?? PLAYER_COLORS[PLAYER_COLORS.length - 1]).rgb;
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}

/** The time the layer's scrubber goes to: the game's length, or the last order's time if later. */
export const replayEnd = (r: ReplayData) => r.orders.reduce((m, o) => Math.max(m, o.timeMs), r.lengthMs);

/** What the legend says about a recording, word for word (app-smoke reads it): `withReplay` when a replay's orders
 *  are drawn too. */
export function recordedNote(intervalMs: number, withReplay: boolean): string {
  const s = Math.round(intervalMs / 100) / 10;
  return `Recorded unit positions (every ${s} s) and deaths.${withReplay ? " Dots: orders given in the replay." : ""}`;
}

/** The recording's part of a picture: per owner (0-based player number) the units whose path or place is drawn and
 *  the deaths marked, and the line segments drawn. */
export interface RecordedDrawn { units: Record<number, number>; deaths: Record<number, number>; segments: number }

/** The most trigger entries the timeline lists (the first ones in time); the rest are counted. */
export const MAX_TIMELINE = 500;

/** The trace's note, word for word (app-smoke reads it): what the timeline lists and how repeats were folded. */
export function traceNote(rec: Recording): string {
  const folded = rec.triggers.filter((g) => g.fires > 1).length;
  const s = Math.round(rec.intervalMs / 100) / 10;
  const listed = Math.min(rec.triggers.length, MAX_TIMELINE);
  return `Trigger trace: ${rec.triggers.length} entr${rec.triggers.length === 1 ? "y" : "ies"}${rec.triggers.length > listed ? `, the first ${listed} listed` : ""}. A trigger that fires again within one ${s} s tick is one entry with its count (×n)${folded ? `; ${folded} entr${folded === 1 ? "y is" : "ies are"} folded so` : ""}.`;
}

export interface ReplayPicture {
  rgba: Uint8Array;
  /** Pixels coloured. */
  painted: number;
  /** Order points drawn per player id (those up to the time and on the map). */
  drawn: Record<number, number>;
  /** Lines drawn between a player's orders to the same selection. */
  lines: number;
  /** The heat map's top (orders in one block), 0 without it. */
  max: number;
  /** The recording's units, deaths and path segments drawn (none without a recording, or with the heat map). */
  recorded: RecordedDrawn;
}

/** A recording's player colour of `owner`: the colour it recorded for the player, else the player's own number. */
export const recordedRgb = (rec: Recording, owner: number) => playerRgb(rec.colors[owner] ?? owner);

/**
 * The orders given up to `upToMs`, over a W x H grid of pathing cells starting at the map's corner (offsetX, offsetY):
 * each a dot in its player's colour, with a line from the order before it when both went to the same selection of the
 * same player (the replay's selections say which units an order went to, as far as they name them). With `heat`, a
 * picture of how many orders fall in each block of 4 x 4 cells instead, on the Analysis layers' colour scale.
 * With a recording `rec` (and no heat map), under the orders: each unit's path through its recorded points up to
 * `upToMs` in its owner's colour, its place then as a small dot, and a cross where it died. A unit that went away
 * without a death (removed, loaded into a transport) just ends.
 */
export function replayPicture(r: ReplayData | null, upToMs: number, heat: boolean, offsetX: number, offsetY: number, W: number, H: number, rec: Recording | null = null): ReplayPicture {
  const colour = new Map((r?.players ?? []).map((p) => [p.id, playerRgb(p.color)]));
  const drawn: Record<number, number> = {};
  const recorded: RecordedDrawn = { units: {}, deaths: {}, segments: 0 };
  const toCell = (x: number, y: number) => [Math.floor((x - offsetX) / CELL), Math.floor((y - offsetY) / CELL)] as const;
  const cell = (o: ReplayOrder) => toCell(o.x, o.y);
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H;
  const shown = (r?.orders ?? []).filter((o) => o.timeMs <= upToMs && Number.isFinite(o.x) && Number.isFinite(o.y));
  for (const o of shown) { const [x, y] = cell(o); if (inside(x, y)) drawn[o.player] = (drawn[o.player] ?? 0) + 1; }
  if (heat) {
    const bw = Math.ceil(W / BLOCK), bh = Math.ceil(H / BLOCK), counts = new Uint32Array(bw * bh);
    let max = 0;
    for (const o of shown) {
      const [x, y] = cell(o);
      if (!inside(x, y)) continue;
      const i = Math.floor(y / BLOCK) * bw + Math.floor(x / BLOCK);
      max = Math.max(max, ++counts[i]);
    }
    const { rgba, painted } = paintGrid(counts, bw, BLOCK, W, H, 0, Math.max(1, max), 0.7, (v) => v === 0);
    return { rgba, painted, drawn, lines: 0, max, recorded };
  }
  const rgba = new Uint8Array(W * H * 4);
  let painted = 0;
  const put = (x: number, y: number, c: readonly number[], a: number) => {
    if (!inside(x, y)) return;
    const i = (y * W + x) * 4;
    if (rgba[i + 3] === 0) painted++;
    rgba[i] = c[0]; rgba[i + 1] = c[1]; rgba[i + 2] = c[2]; rgba[i + 3] = a;
  };
  /** Bresenham from one cell to another, both ends included; nothing when either end is off the map. */
  const line = (x0: number, y0: number, x1: number, y1: number, c: readonly number[], a: number) => {
    if (!inside(x0, y0) || !inside(x1, y1)) return false;
    let x = x0, y = y0;
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      put(x, y, c, a);
      if (x === x1 && y === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x += sx; }
      if (e2 <= dx) { err += dx; y += sy; }
    }
    return true;
  };
  // The recording first: paths, then each unit's place, then the deaths' crosses over them.
  if (rec) {
    const crosses: [number, number, readonly number[]][] = [];
    for (const t of rec.tracks) {
      let i = 0;
      while (i < t.points.length && t.points[i].t <= upToMs) i++;
      if (i === 0) continue;
      const pts = t.points.slice(0, i);
      let onMap = false;
      for (let k = 1; k < pts.length; k++) {
        const [x0, y0] = toCell(pts[k - 1].x, pts[k - 1].y), [x1, y1] = toCell(pts[k].x, pts[k].y);
        if (line(x0, y0, x1, y1, recordedRgb(rec, pts[k].owner), 170)) { recorded.segments++; onMap = true; }
      }
      const end = pts[pts.length - 1], [ex, ey] = toCell(end.x, end.y);
      if (inside(ex, ey)) onMap = true;
      const dead = t.death && t.death.t <= upToMs;
      if (dead) crosses.push([ex, ey, recordedRgb(rec, t.death!.owner)]);
      // Where it is at the scrubber's time: a dot three cells across.
      else for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) put(ex + dx, ey + dy, recordedRgb(rec, end.owner), 220);
      if (onMap) recorded.units[end.owner] = (recorded.units[end.owner] ?? 0) + 1;
      if (dead && inside(ex, ey)) recorded.deaths[t.death!.owner] = (recorded.deaths[t.death!.owner] ?? 0) + 1;
    }
    // A cross five cells across: its colour with a dark rim on the diagonals' sides, readable on the unit's own path.
    for (const [cx, cy, c] of crosses) {
      for (let k = -2; k <= 2; k++) for (const [x, y] of [[cx + k, cy + k], [cx + k, cy - k]]) {
        put(x + 1, y, [0, 0, 0], 200);
      }
      for (let k = -2; k <= 2; k++) { put(cx + k, cy + k, c, 255); put(cx + k, cy - k, c, 255); }
    }
  }
  // The orders' lines, then their dots over everything. A line only between points on the map.
  const last = new Map<number, ReplayOrder>();
  let lines = 0;
  for (const o of shown) {
    const before = last.get(o.player);
    last.set(o.player, o);
    if (!before || o.selection === 0 || before.selection !== o.selection) continue;
    const [x0, y0] = cell(before), [x1, y1] = cell(o);
    if (line(x0, y0, x1, y1, colour.get(o.player) ?? playerRgb(99), 140)) lines++;
  }
  for (const o of shown) {
    const [cx, cy] = cell(o);
    if (!inside(cx, cy)) continue;
    const c = colour.get(o.player) ?? playerRgb(99);
    // A dot five cells across without its corners (160 units: visible at a whole-map view).
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (Math.abs(dx) + Math.abs(dy) < 4) put(cx + dx, cy + dy, c, 235);
  }
  return { rgba, painted, drawn, lines, max: 0, recorded };
}

/** What the layer shows now, for the state report (app-smoke). */
export interface ReplayState {
  loaded: boolean; source: string | null; title: string; note: string; upToMs: number; endMs: number; heat: boolean;
  players: { id: number; name: string; color: number; drawn: number; orders: number }[]; painted: number; lines: number; coverage: string | null;
  /** The recording shown (Replay: Open Recorded Test…), null without one. */
  /** The trigger trace's timeline: entries listed, how many fired up to the scrubber's time, the entries folded
   *  (fires above 1), and the whole count; null without trace records. */
  /** A folder of replays shown (Replay: Open Folder…), null without one; and the reading's line while a folder is read. */
  folder: FolderState | null; reading: string | null;
  trace: null | { entries: number; listed: number; fired: number; folded: number; note: string };
  recorded: null | {
    source: string; key: string; run: string; intervalMs: number; endMs: number; chunks: number; tracks: number; deaths: number;
    /** Drawn up to the scrubber's time: units per owner, deaths per owner, path segments. */
    drawn: RecordedDrawn;
  };
}

/** What the legend of a folder's replays says it reads: the numbers of the report as the app-smoke check reads them. */
export interface FolderState {
  from: string; summary: string; replays: number; skipped: number; radius: number;
  /** Replays recognised by a hash of a packed map file, counted on request; the other map names' groups. */
  byHash: number; byRequest: number; otherMaps: { name: string; count: number }[];
  /** The line said when replays went in through a recorded map although the project's map changed since. */
  changed: string | null;
  expansions: { index: number; taken: number; medianText: string }[];
  starts: { index: number; openings: { rank: number; name: string; medianText: string }[] }[];
}

export function createReplayLayer(host: { refresh: () => void; /** A trigger entry clicked: its script name. */ openTrigger?: (name: string) => void;
  /** An expansion's row clicked: the place on the terrain. */ showPoint?: (x: number, y: number) => void;
  /** A group of other map names' button clicked: the folder read again counting these names as this map; with
   *  `remember` (the group's "…and remember"), that name recorded for the project first. */ countMaps?: (folder: string, names: string[], remember?: string) => void }) {
  const title = h("div.terrain-legend-title");
  const rows = h("div.replay-players");
  const timeLabel = h("span");
  const slider = h("input", { type: "range", min: "0", max: "0", step: "1000", value: "0", "aria-label": "Show orders up to this time" }) as HTMLInputElement;
  const heatBox = h("input", { type: "checkbox" }) as HTMLInputElement;
  const bar = h("div.terrain-legend-bar", { style: `background: ${rampGradient()}`, hidden: true });
  const lo = h("span"), hi = h("span");
  const scale = h("div.terrain-legend-scale", { hidden: true }, lo, hi);
  const coverage = h("div.terrain-legend-note");
  const note = h("div.terrain-legend-note", {}, REPLAY_NOTE);
  const heatLabel = h("label.replay-heat", {}, heatBox, " Heat map");
  const controls = h("div.replay-controls", {},
    h("label.replay-time", {}, "Up to ", timeLabel, slider),
    heatLabel);
  const traceBox = h("div.replay-trace", { hidden: true });
  const traceList = h("div.replay-trace-list", { role: "list", "aria-label": "Trigger trace" });
  // A folder of replays: while it is read, how far and a Cancel; after it, the report's rows (replayfolder.ts).
  const readingText = h("span.replay-reading-text");
  const cancelButton = h("button.replay-cancel", { type: "button" }, "Cancel") as HTMLButtonElement;
  const reading = h("div.replay-reading", { hidden: true, role: "status" }, readingText, " ", cancelButton);
  const folderBox = h("div.replay-folder", { hidden: true });
  const legend = h("div.terrain-legend.replay-legend", { hidden: true, role: "group", "aria-label": "Replay legend" }, title, reading, controls, rows, folderBox, bar, scale, traceBox, coverage, note);
  let folder: { report: FolderReport; from: string } | null = null;
  let cancelReading: (() => void) | null = null;
  cancelButton.addEventListener("click", () => { cancelReading?.(); cancelButton.disabled = true; readingText.textContent = "Stopping…"; });
  const buildFolder = () => {
    if (!folder) { folderBox.hidden = true; folderBox.replaceChildren(); return; }
    const r = folder.report;
    const mines = r.expansions.map((e) => {
      const el = h("button.replay-expansion", { type: "button", "data-mine": String(e.index), title: `Show the mine at ${e.x}, ${e.y} (${e.gold} gold) on the terrain` },
        h("span.replay-name", {}, `Mine ${e.index} (${e.gold} gold)`), h("span.replay-count", {}, `${e.taken} of ${r.replays}, median ${e.medianText}`));
      el.addEventListener("click", () => host.showPoint?.(e.x, e.y));
      return el;
    });
    const starts = r.starts.filter((s) => s.openings.length).map((s) => h("div.replay-opening", { "data-start": String(s.index) },
      h("div.replay-name", {}, `Start ${s.index} (player ${s.player + 1}), first buildings in ${s.replays} replay${s.replays === 1 ? "" : "s"}`),
      ...s.openings.map((o) => h("div.replay-count", {}, `${o.rank}. ${o.name}: median ${o.medianText} (${o.count})`))));
    // The replays of other map names, a button per group to count it as this map (the folder read again with it).
    const from = folder.from;
    const groups = (r.otherMaps ?? []).map((g) => {
      const el = h("button.replay-other-map", { type: "button", "data-map-name": g.name, title: `Read the folder again, counting the replays of ${g.name} as of this map` },
        h("span.replay-name", {}, g.name), h("span.replay-count", {}, `Count ${g.count === 1 ? "this replay" : `these ${g.count}`} as this map`));
      el.addEventListener("click", () => host.countMaps?.(from, [...r.counted, g.name]));
      const keep = h("button.replay-remember-map", { type: "button", "data-map-name": g.name, title: `Count the replays of ${g.name} as of this map from now on (recorded in w3proj.toml; Replay: Recorded Maps… lists and removes it)` }, "…and remember") as HTMLButtonElement;
      keep.addEventListener("click", () => host.countMaps?.(from, [...r.counted, g.name], g.name));
      return h("div.replay-other-group", {}, el, keep);
    });
    folderBox.replaceChildren(
      h("div.terrain-legend-note.replay-summary", {}, r.summary),
      ...(r.changed ? [h("div.terrain-legend-note.replay-changed", {}, r.changed)] : []),
      ...(groups.length ? [h("div.terrain-legend-note", {}, "Replays of other map names:"), ...groups] : []),
      ...(mines.length ? [h("div.terrain-legend-note", {}, `Expansion mines: a town hall ordered within ${r.radius} of the mine`), ...mines] : []),
      ...starts);
    folderBox.hidden = false;
  };
  let traceRows: { el: HTMLElement; t: number }[] = [];
  let traceFired = 0;
  /** The timeline: one button per trace entry (the first MAX_TIMELINE), made when a recording loads. */
  const buildTrace = (r: Recording | null) => {
    traceRows = [];
    if (!r || !r.triggers.length) { traceBox.hidden = true; traceBox.replaceChildren(); return; }
    for (const g of r.triggers.slice(0, MAX_TIMELINE)) {
      const el = h("button.replay-trace-entry", { type: "button", role: "listitem", "data-trigger": g.name, title: `Open ${g.name} in the trigger editor` },
        h("span.replay-trace-time", {}, clock(g.t)), h("span.replay-name", {}, g.name),
        h("span.replay-count", {}, `${g.fires > 1 ? `×${g.fires}` : ""}${g.passes < g.fires ? ` ${g.passes} passed` : ""}`.trim()));
      el.addEventListener("click", () => host.openTrigger?.(g.name));
      traceRows.push({ el, t: g.t });
    }
    traceList.replaceChildren(...traceRows.map((x) => x.el));
    traceBox.replaceChildren(h("div.terrain-legend-note", {}, traceNote(r)), traceList);
    traceBox.hidden = false;
  };
  /** The entries fired up to the scrubber's time are marked, the later ones dimmed. */
  const markTrace = () => {
    traceFired = 0;
    for (const x of traceRows) {
      const fired = x.t <= upTo;
      if (fired) traceFired++;
      x.el.classList.toggle("fired", fired);
      x.el.classList.toggle("later", !fired);
    }
  };
  let data: ReplayData | null = null, source: string | null = null;
  let rec: Recording | null = null, recSource: string | null = null;
  let last: ReplayPicture | null = null;
  let upTo = 0, frame = 0;
  // The scrubber and the box redraw at most once a frame while dragged.
  const changed = () => {
    upTo = Number(slider.value);
    timeLabel.textContent = clock(upTo);
    markTrace();
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; host.refresh(); });
  };
  slider.addEventListener("input", changed);
  heatBox.addEventListener("change", changed);
  // Keys pressed on the legend's controls stay there (the view's keys are on the map).
  legend.addEventListener("keydown", (e) => e.stopPropagation());

  const coverageText = (r: ReplayData) => {
    const c = r.coverage;
    if (c.stopped) return `Read up to ${clock(c.trustedMs)} only: ${c.stopped}.`;
    if (c.unparsedBytes) return `${c.cutBlocks} command block${c.cutBlocks === 1 ? "" : "s"} cut short at actions not known (${Object.keys(c.unknownActions).join(", ")}): some orders may be missing.`;
    return null;
  };
  const recordedCoverage = (r: Recording) => {
    const parts = [r.stopped ? `Recording read up to chunk ${r.chunks - 1} only: ${r.stopped}.` : "", r.skipped ? `${r.skipped} recorded line${r.skipped === 1 ? "" : "s"} not understood, passed over.` : ""];
    return parts.filter(Boolean).join(" ") || null;
  };
  const swatch = ([cr, cg, cb]: [number, number, number]) => h("span.replay-swatch", { style: `background: rgb(${cr}, ${cg}, ${cb})` });
  const showRows = (pic: ReplayPicture | null) => {
    const own = data ? data.players.filter((p) => !p.observer && p.orders > 0).map((p) =>
      h("div.replay-player", { "data-player": String(p.id) }, swatch(playerRgb(p.color)), h("span.replay-name", {}, p.name),
        h("span.replay-count", {}, `${pic?.drawn[p.id] ?? 0} / ${p.orders}`))) : [];
    const r = rec;
    const owners = r ? [...new Set(r.tracks.flatMap((t) => t.points.map((p) => p.owner)))].sort((a, b) => a - b) : [];
    const recorded = r ? owners.map((o) => {
      const units = pic?.recorded.units[o] ?? 0, deaths = pic?.recorded.deaths[o] ?? 0;
      return h("div.replay-player.replay-recorded", { "data-recorded-player": String(o) }, swatch(recordedRgb(r, o)), h("span.replay-name", {}, `Player ${o + 1}`),
        h("span.replay-count", {}, `${units} unit${units === 1 ? "" : "s"}, ${deaths} death${deaths === 1 ? "" : "s"}`));
    }) : [];
    rows.replaceChildren(...own, ...recorded);
  };
  /** Title, note, scrubber and coverage for what is loaded; the scrubber to the end of it all. */
  const loaded = () => {
    const end = Math.max(data ? replayEnd(data) : 0, rec?.endMs ?? 0);
    slider.max = String(end);
    slider.value = String(end);
    upTo = end;
    timeLabel.textContent = clock(end);
    const file = data ? data.mapPath.split(/[\\/]/).pop() || data.mapPath : "";
    const replayTitle = data ? `Replay: ${file}, ${clock(data.lengthMs)}, version ${data.version} build ${data.build}` : "";
    const recTitle = rec ? `recorded test ${clock(rec.endMs)}, ${rec.tracks.length} unit track${rec.tracks.length === 1 ? "" : "s"}, ${rec.deaths.length} death${rec.deaths.length === 1 ? "" : "s"}` : "";
    title.textContent = folder ? `Replays: ${folder.from.split(/[\\/]/).filter(Boolean).pop() ?? folder.from}, ${folder.report.replays} read` : replayTitle && recTitle ? `${replayTitle}; ${recTitle}` : replayTitle || `Replay: ${recTitle}`;
    note.textContent = rec ? recordedNote(rec.intervalMs, !!data) : REPLAY_NOTE;
    coverage.textContent = [data ? coverageText(data) : null, rec ? recordedCoverage(rec) : null].filter(Boolean).join(" ");
    coverage.hidden = !coverage.textContent;
    // The heat map counts orders: none without a replay.
    heatLabel.hidden = !data;
    if (!data) heatBox.checked = false;
    slider.setAttribute("aria-label", rec ? "Show paths and orders up to this time" : "Show orders up to this time");
    showRows(null);
    buildFolder();
    buildTrace(rec);
    markTrace();
  };

  return {
    legend,
    /** A replay to show (the layer's previous one goes, a recording stays); the scrubber starts at the end. */
    load(r: ReplayData, from: string) {
      data = r; source = from; folder = null;
      loaded();
    },
    /** A folder's replays read (replayfolder.ts): all their orders as one heat map (turned on), the report's rows in the
     *  legend. The layer's previous replay goes, a recording stays. */
    loadFolder(merged: ReplayData, report: FolderReport, from: string) {
      folder = { report, from };
      data = merged; source = from;
      loaded();
      heatBox.checked = true;
    },
    /** A folder is being read: the legend says how far (progress) and Cancel calls `onCancel`. Ends with `endReading`. */
    beginReading(from: string, onCancel: () => void) {
      cancelReading = onCancel;
      cancelButton.disabled = false;
      readingText.textContent = `Reading replays in ${from}…`;
      reading.hidden = false;
    },
    progress(done: number, total: number) { if (!cancelButton.disabled) readingText.textContent = `Reading replays: ${done} of ${total}`; },
    endReading() { cancelReading = null; reading.hidden = true; },
    /** A recording of a test game to show (the layer's previous one goes, a replay stays); the scrubber starts at the end. */
    loadRecording(r: Recording, from: string) {
      rec = r; recSource = from;
      loaded();
    },
    /** The layer's picture (W x H pixels, one per pathing cell) and the legend to go with it. */
    picture(offsetX: number, offsetY: number, W: number, H: number): Uint8Array | null {
      legend.hidden = false;
      if (!data && !rec && cancelReading) {
        title.textContent = "Replays";
        controls.hidden = true;
        coverage.hidden = true;
        rows.replaceChildren();
        bar.hidden = scale.hidden = true;
        last = null;
        return null;
      }
      if (!data && !rec) {
        title.textContent = "Replay";
        controls.hidden = true;
        coverage.textContent = "No replay is open: Replay: Open… or Replay: Open Recorded Test… in the command palette opens one.";
        coverage.hidden = false;
        rows.replaceChildren();
        bar.hidden = scale.hidden = true;
        last = null;
        return null;
      }
      controls.hidden = false;
      const heat = heatBox.checked && !!data;
      last = replayPicture(data, upTo, heat, offsetX, offsetY, W, H, rec);
      bar.hidden = scale.hidden = !heat;
      lo.textContent = "0";
      hi.textContent = `${last.max} orders per ${CELL * BLOCK} x ${CELL * BLOCK}`;
      showRows(last);
      markTrace();
      return last.painted ? last.rgba : null;
    },
    /** The layer is off: the legend goes (the replay stays, for when it is turned on again). */
    off() { legend.hidden = true; },
    /** The scrubber to `ms` and the heat map on or off, as a person sets them (scripts and tests). */
    set(opts: { upToMs?: number; heat?: boolean }) {
      if (opts.upToMs !== undefined) slider.value = String(opts.upToMs);
      if (opts.heat !== undefined) heatBox.checked = opts.heat;
      upTo = Number(slider.value);
      timeLabel.textContent = clock(upTo);
      markTrace();
      host.refresh();
    },
    dispose() { if (frame) cancelAnimationFrame(frame); frame = 0; data = null; rec = null; folder = null; cancelReading?.(); cancelReading = null; },
    state: (): ReplayState => ({
      loaded: !!data, source, title: title.textContent ?? "", note: note.textContent ?? "", upToMs: upTo, endMs: Number(slider.max), heat: heatBox.checked,
      players: (data?.players ?? []).map((p) => ({ id: p.id, name: p.name, color: p.color, drawn: last?.drawn[p.id] ?? 0, orders: p.orders })),
      painted: last?.painted ?? 0, lines: last?.lines ?? 0, coverage: data ? coverageText(data) : null,
      folder: folder ? { from: folder.from, summary: folder.report.summary, replays: folder.report.replays, skipped: folder.report.skipped.length, radius: folder.report.radius,
        byHash: folder.report.byHash, byRequest: folder.report.byRequest, otherMaps: folder.report.otherMaps.map((g) => ({ ...g })), changed: folder.report.changed ?? null,
        expansions: folder.report.expansions.map((e) => ({ index: e.index, taken: e.taken, medianText: e.medianText })),
        starts: folder.report.starts.map((s) => ({ index: s.index, openings: s.openings.map((o) => ({ rank: o.rank, name: o.name, medianText: o.medianText })) })) } : null,
      reading: cancelReading ? readingText.textContent ?? "" : null,
      trace: rec?.triggers.length ? { entries: rec.triggers.length, listed: traceRows.length, fired: traceFired, folded: rec.triggers.filter((g) => g.fires > 1).length, note: traceNote(rec) } : null,
      recorded: rec ? {
        source: recSource ?? "", key: rec.key, run: rec.run, intervalMs: rec.intervalMs, endMs: rec.endMs, chunks: rec.chunks, tracks: rec.tracks.length, deaths: rec.deaths.length,
        drawn: last?.recorded ?? { units: {}, deaths: {}, segments: 0 },
      } : null,
    }),
  };
}
