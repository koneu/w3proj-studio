// The Replay layer of the terrain view: a replay's orders over the map, in the format of the other ground layers (one
// pixel per pathing cell) with a legend, as the Analysis layers (analysislayer.ts). The replay is read in Rust only (the
// w3proj crate's replay module, through the backend's replay_read) and comes here as JSON. A replay holds what players ordered,
// not where units went: the legend says so, and nothing here makes up paths, fights or deaths. View state only.

import { PLAYER_COLORS } from "../../lib/text/colortags";
import { h } from "../../workbench/dom";
import { BLOCK, CELL, paintGrid, rampGradient } from "./analysis";

export interface ReplayOrder { timeMs: number; player: number; kind: string; orderId: number; unit?: string; x: number; y: number; onObject: boolean; selection: number }
export interface ReplayPlayer { id: number; name: string; slot: number; team: number; color: number; race: string; computer: boolean; observer: boolean; clan?: string; actions: number; orders: number; leftMs?: number }
export interface ReplayData {
  version: number; build: number; multiplayer: boolean; lengthMs: number; gameName: string; mapPath: string; creator: string;
  players: ReplayPlayer[]; orders: ReplayOrder[];
  chat: { timeMs: number; player: number; to: string; text: string }[];
  coverage: { dataBytes: number; parsedBytes: number; unparsedBytes: number; cutBlocks: number; wholeBlocks: number; unknownActions: Record<string, number>; trustedMs: number; stopped?: string };
  warnings: string[];
}

/** What the legend says about what a replay is, word for word (app-smoke reads it). */
export const REPLAY_NOTE = "Orders given, not unit positions: a replay does not store where units were or died.";

/** A time as m:ss (h:mm:ss past an hour), as `w3proj replay` prints it. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(s / 60) % 60).padStart(2, "0"), ss = String(s % 60).padStart(2, "0");
  return s >= 3600 ? `${Math.floor(s / 3600)}:${mm}:${ss}` : `${Math.floor(s / 60)}:${ss}`;
}

/** The map file's name in a path of either slash, lower case and without .w3x/.w3m: what a replay's map path and the
 *  project's map are compared by (the folders differ: the game saw the map where it was tested). */
export function mapKey(path: string | undefined | null): string {
  const name = (path ?? "").split(/[\\/]/).pop() ?? "";
  return name.replace(/\.w3[xm]$/i, "").toLowerCase();
}

/** The player colour as [r, g, b]; past the 24, neutral's. */
export function playerRgb(color: number): [number, number, number] {
  const hex = (PLAYER_COLORS[color] ?? PLAYER_COLORS[PLAYER_COLORS.length - 1]).rgb;
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}

/** The time the layer's scrubber goes to: the game's length, or the last order's time if later. */
export const replayEnd = (r: ReplayData) => r.orders.reduce((m, o) => Math.max(m, o.timeMs), r.lengthMs);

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
}

/**
 * The orders given up to `upToMs`, over a W x H grid of pathing cells starting at the map's corner (offsetX, offsetY):
 * each a dot in its player's colour, with a line from the order before it when both went to the same selection of the
 * same player (the replay's selections say which units an order went to, as far as they name them). With `heat`, a
 * picture of how many orders fall in each block of 4 x 4 cells instead, on the Analysis layers' colour scale.
 */
export function replayPicture(r: ReplayData, upToMs: number, heat: boolean, offsetX: number, offsetY: number, W: number, H: number): ReplayPicture {
  const colour = new Map(r.players.map((p) => [p.id, playerRgb(p.color)]));
  const drawn: Record<number, number> = {};
  const cell = (o: ReplayOrder) => [Math.floor((o.x - offsetX) / CELL), Math.floor((o.y - offsetY) / CELL)] as const;
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H;
  const shown = r.orders.filter((o) => o.timeMs <= upToMs && Number.isFinite(o.x) && Number.isFinite(o.y));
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
    return { rgba, painted, drawn, lines: 0, max };
  }
  const rgba = new Uint8Array(W * H * 4);
  let painted = 0;
  const put = (x: number, y: number, c: readonly number[], a: number) => {
    if (!inside(x, y)) return;
    const i = (y * W + x) * 4;
    if (rgba[i + 3] === 0) painted++;
    rgba[i] = c[0]; rgba[i + 1] = c[1]; rgba[i + 2] = c[2]; rgba[i + 3] = a;
  };
  // Lines first, the dots over them. A line only between points on the map.
  const last = new Map<number, ReplayOrder>();
  let lines = 0;
  for (const o of shown) {
    const before = last.get(o.player);
    last.set(o.player, o);
    if (!before || o.selection === 0 || before.selection !== o.selection) continue;
    const [x0, y0] = cell(before), [x1, y1] = cell(o);
    if (!inside(x0, y0) || !inside(x1, y1)) continue;
    const c = colour.get(o.player) ?? playerRgb(99);
    // Bresenham, both ends included.
    let x = x0, y = y0;
    const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    for (;;) {
      put(x, y, c, 140);
      if (x === x1 && y === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x += sx; }
      if (e2 <= dx) { err += dx; y += sy; }
    }
    lines++;
  }
  for (const o of shown) {
    const [cx, cy] = cell(o);
    if (!inside(cx, cy)) continue;
    const c = colour.get(o.player) ?? playerRgb(99);
    // A dot five cells across without its corners (160 units: visible at a whole-map view).
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (Math.abs(dx) + Math.abs(dy) < 4) put(cx + dx, cy + dy, c, 235);
  }
  return { rgba, painted, drawn, lines, max: 0 };
}

/** What the layer shows now, for the state report (app-smoke). */
export interface ReplayState {
  loaded: boolean; source: string | null; title: string; note: string; upToMs: number; endMs: number; heat: boolean;
  players: { id: number; name: string; color: number; drawn: number; orders: number }[]; painted: number; lines: number; coverage: string | null;
}

export function createReplayLayer(host: { refresh: () => void }) {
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
  const controls = h("div.replay-controls", {},
    h("label.replay-time", {}, "Up to ", timeLabel, slider),
    h("label.replay-heat", {}, heatBox, " Heat map"));
  const legend = h("div.terrain-legend.replay-legend", { hidden: true, role: "group", "aria-label": "Replay legend" }, title, controls, rows, bar, scale, coverage, note);
  let data: ReplayData | null = null, source: string | null = null;
  let last: ReplayPicture | null = null;
  let upTo = 0, frame = 0;
  // The scrubber and the box redraw at most once a frame while dragged.
  const changed = () => {
    upTo = Number(slider.value);
    timeLabel.textContent = clock(upTo);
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
  const showRows = (pic: ReplayPicture | null) => {
    const r = data;
    if (!r) { rows.replaceChildren(); return; }
    rows.replaceChildren(...r.players.filter((p) => !p.observer && p.orders > 0).map((p) => {
      const [cr, cg, cb] = playerRgb(p.color);
      return h("div.replay-player", { "data-player": String(p.id) },
        h("span.replay-swatch", { style: `background: rgb(${cr}, ${cg}, ${cb})` }),
        h("span.replay-name", {}, p.name),
        h("span.replay-count", {}, `${pic?.drawn[p.id] ?? 0} / ${p.orders}`));
    }));
  };

  return {
    legend,
    /** A replay to show (the layer's previous one goes); the scrubber starts at its end. */
    load(r: ReplayData, from: string) {
      data = r; source = from;
      const end = replayEnd(r);
      slider.max = String(end);
      slider.value = String(end);
      upTo = end;
      timeLabel.textContent = clock(end);
      const file = r.mapPath.split(/[\\/]/).pop() || r.mapPath;
      title.textContent = `Replay: ${file}, ${clock(r.lengthMs)}, version ${r.version} build ${r.build}`;
      coverage.textContent = coverageText(r) ?? "";
      coverage.hidden = !coverage.textContent;
      showRows(null);
    },
    /** The layer's picture (W x H pixels, one per pathing cell) and the legend to go with it. */
    picture(offsetX: number, offsetY: number, W: number, H: number): Uint8Array | null {
      legend.hidden = false;
      if (!data) {
        title.textContent = "Replay";
        controls.hidden = true;
        coverage.textContent = "No replay is open: Replay: Open… in the command palette opens one.";
        coverage.hidden = false;
        rows.replaceChildren();
        bar.hidden = scale.hidden = true;
        last = null;
        return null;
      }
      controls.hidden = false;
      last = replayPicture(data, upTo, heatBox.checked, offsetX, offsetY, W, H);
      bar.hidden = scale.hidden = !heatBox.checked;
      lo.textContent = "0";
      hi.textContent = `${last.max} orders per ${CELL * BLOCK} x ${CELL * BLOCK}`;
      showRows(last);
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
      host.refresh();
    },
    dispose() { if (frame) cancelAnimationFrame(frame); frame = 0; data = null; },
    state: (): ReplayState => ({
      loaded: !!data, source, title: title.textContent ?? "", note: note.textContent ?? "", upToMs: upTo, endMs: Number(slider.max), heat: heatBox.checked,
      players: (data?.players ?? []).map((p) => ({ id: p.id, name: p.name, color: p.color, drawn: last?.drawn[p.id] ?? 0, orders: p.orders })),
      painted: last?.painted ?? 0, lines: last?.lines ?? 0, coverage: data ? coverageText(data) : null,
    }),
  };
}
