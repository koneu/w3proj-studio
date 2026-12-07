// The pictures the terrain editor makes of its map: the minimap panel in the view's corner (made again after edits,
// its outline after the camera moved, a click moves the view), what Export Minimap draws (exportSource, unsaved edits
// included), and the AI tools' screenshot of the view or of an area. Taken out of the terrain editor (index.ts): the
// view's state and the placed objects come through the session and the host.

import { MinimapPanel, viewOutline } from "./minimappanel";
import { minimapFrame, MINIMAP_SIZE } from "./minimap";
import { errorText } from "../../lib/oserror";
import { cameraGroundAt } from "../../lib/terrain/cameraground";
import { panelGroundPicture, panelPicture, type ExportSource } from "./minimapexport";
import { partialPicture, minimapBase, minimapGround, iconKinds, minimapIconImage, minimapSettings, MinimapStopped } from "./minimapgen";
import { PanelRefresh } from "./panelrefresh";
import { readFile } from "./projectfiles";
import { editableAt } from "../../lib/terrain/openset";
import { type Placed } from "./objectskins";
import { NEUTRAL_HOSTILE, creepLevel } from "./dropsview";
import { campMarks, campStyle } from "./campicons";
import { type Area } from "../../lib/terrain/area";
import { type ViewAngle, hiddenInPicture, viewOfArea } from "./aitools";
import { layOutOffscreen } from "./picturetarget";
import { heightAt } from "../../lib/terrain/w3e";
import { h } from "../../workbench/dom";
import type { TerrainEditorHandle } from "../../extensions/services";
import type { TypeFacts } from "./unitprops";
import type { RegionBox } from "./viewcmds";
import type { TerrainSession } from "./session";

/** How long a picture waits for models and textures at most: a backend call that never answers
 *  mustn't hang the screenshot tool. What isn't in by then is left out. */
const PICTURE_WAIT_MS = 120_000;

/** How long after the view opened the panel draws the ground alone, at the earliest (its colours are read before).
 *  Drawing it holds the page up for a tenth of a second: on a usual map the doodads are there by then (4 to 4.5 s) and
 *  come no later for it, on a big one (30 s) it doesn't count. */
const GROUND_AFTER_MS = 5000;

/** What createPictures needs of the terrain editor besides the session: read when used (index.ts makes it of getters). */
export interface PicturesHost {
  readonly artSettled: () => Promise<void>;
  readonly labels: () => readonly { x: number; y: number; el: HTMLElement; }[];
  readonly closedLabels: { x: number; y: number; el: HTMLSpanElement; }[];
  readonly subterrainLabels: () => readonly { x: number; y: number; el: HTMLElement; }[];
  readonly factsOf: (entries: Placed[]) => Promise<{ entry: Placed; facts: TypeFacts; }[]>;
  readonly handle: TerrainEditorHandle;
  readonly viewSyncs: (() => void)[];
  readonly regionsNow: () => Promise<readonly RegionBox[]>;
  readonly ready: () => Promise<void>;
}

export function createPictures(sess: TerrainSession, d: PicturesHost) {
  const { terrain, renderer, redraw, w3, canvas, doc, partial } = sess;
  const { viewSyncs, handle, regionsNow, factsOf, artSettled, closedLabels } = d;
  /** The camera margins the picture leaves out (war3map.w3i), as the picture was last made with. */
  let minimapMargins: [number, number, number, number] = [0, 0, 0, 0];
  const minimapPanel = new MinimapPanel(176, (px, py) => {
    const [wx, wy] = minimapFrame(terrain, minimapMargins, MINIMAP_SIZE).toWorld(px, py);
    const x = Math.max(terrain.offsetX, Math.min(terrain.offsetX + (terrain.width - 1) * 128, wx));
    const y = Math.max(terrain.offsetY, Math.min(terrain.offsetY + (terrain.height - 1) * 128, wy));
    renderer.target = [x, y, cameraGroundAt(terrain, x, y)];
    redraw();
  });
  /** The panel's three toggles (settings terrain.minimap.*): neutral buildings and creep camp icons default on. */
  const minimapShows = () => ({
    neutralBuildings: w3.settings.get<boolean>("terrain.minimap.showNeutralBuildings", true) !== false,
    creepCamps: w3.settings.get<boolean>("terrain.minimap.showCreepCamps", false) === true,
    game: w3.settings.get<boolean>("terrain.minimap.gameMinimap", false) === true,
  });
  const opened = performance.now();
  /** Why the panel's last picture failed, as said; null once one is drawn. */
  let minimapFailure: string | null = null;
  /** The panel's picture, made again from the editor's state (unsaved edits included) as Export Minimap draws it; on
   *  opening the ground alone first (panelrefresh.ts). */
  const minimapRefresh = new PanelRefresh<{ rgba: Uint8ClampedArray; margins: [number, number, number, number] }>({
    shown: () => minimapPanel.shown,
    hasWhole: () => minimapPanel.whole,
    ground: async (live) => {
      const src = await groundSource(live);
      const early = opened + GROUND_AFTER_MS - performance.now();
      if (early > 0) await new Promise((done) => setTimeout(done, early));
      if (!live()) throw new MinimapStopped();
      return { rgba: await panelGroundPicture(src, MINIMAP_SIZE), margins: src.base.margins };
    },
    whole: async (live) => {
      const shows = minimapShows();
      const src = await sourceNow(live);
      if (!live()) throw new MinimapStopped();
      return { rgba: await panelPicture(src, shows, MINIMAP_SIZE), margins: src.base.margins };
    },
    show: ({ rgba, margins }, whole) => {
      if (whole) minimapFailure = null;
      minimapMargins = margins;
      minimapPanel.setPicture(rgba, MINIMAP_SIZE, whole);
      showMinimapOutline();
    },
    // Said once for each reason: it is drawn again after every edit (a map file that can't be read stays so).
    failed: (e) => {
      const why = errorText(e);
      if (why === minimapFailure) return;
      minimapFailure = why;
      void w3.window.showError(`The minimap panel couldn't be drawn: ${why}`);
    },
  });
  const refreshMinimapPanelSoon = (ms?: number) => minimapRefresh.soon(ms);
  /** Waits for the panel's refresh that is due or running: the view isn't at rest with a black panel, or the ground alone. */
  const settleMinimapPanel = () => minimapRefresh.settled();
  /** The view's outline on the panel, after the camera moved (each frame drawn). */
  const showMinimapOutline = () => {
    if (!minimapPanel.shown || !canvas.clientWidth) return;
    const frame = minimapFrame(terrain, minimapMargins, MINIMAP_SIZE);
    const ground = viewOutline((x, y) => renderer.ray(x, y), canvas.clientWidth, canvas.clientHeight, renderer.target[2], renderer.distance * 20);
    minimapPanel.setOutline(ground.map(([x, y]) => frame.toPixel(x, y)));
  };
  const minimapShown = () => w3.settings.get<boolean>("terrain.minimap.panel", true) === true;
  const applyMinimapSetting = () => {
    const on = minimapShown();
    if (on === minimapPanel.shown) return;
    minimapPanel.shown = on;
    viewSyncs.forEach((f) => f());
    if (on) refreshMinimapPanelSoon(0);
  };
  applyMinimapSetting();
  const rf = (p: string) => readFile(w3, doc, p);
  /** What Export Minimap draws, as the editor has it now (unsaved edits included): always the whole map, its placed
   *  objects waited for. */
  const exportSource = (): Promise<ExportSource> => sourceNow(() => true);
  /** exportSource for the minimap panel, which stops it (MinimapStopped) once `live` is false. */
  const sourceNow = async (live: () => boolean): Promise<ExportSource> => {
    await d.ready();
    if (!live()) throw new MinimapStopped();
    // Copies: the picture is of the moment it was asked for, whatever is edited while it is drawn.
    const doodads = [...(sess.dooFile?.list ?? [])], units = [...(sess.unitsFile?.list ?? [])];
    return sourceOf(await minimapBase(w3, terrain, doodads, rf, live), units);
  };
  /** The ground alone, for the panel only: nothing is waited for, and its textures are read behind the models the
   *  opening view waits for. */
  const groundSource = async (live: () => boolean): Promise<ExportSource> =>
    sourceOf({ ...await minimapGround(w3, terrain, (p) => readFile(w3, doc, p, undefined, true), live), objects: [] }, []);
  const sourceOf = async (base: ExportSource["base"], units: Placed[]): Promise<ExportSource> => {
    // A partial load: outside the open subterrains the stored minimap and its icons (the editor has the
    // closed ones default-filled); the open part from the editor's state, so its edits show.
    const mask = partial;
    const open = (x: number, y: number) => editableAt(mask, terrain.offsetX, terrain.offsetY, x, y);
    return {
      base,
      ...(mask ? { partial: await partialPicture(w3, terrain, base.margins, open) } : {}),
      terrain, units,
      pathing: () => handle.pathing({ filtered: true }),
      // The Region Editor's, unsaved edits included, as the Regions layer draws them.
      regions: async () => [...await regionsNow()],
      iconKind: () => iconKinds(w3),
      // The creeps (Neutral Hostile units) as they stand now: a hero by its own level, the rest by their type's.
      camps: async () => {
        const creeps = units.filter((u) => (u as Placed & { player?: number }).player === NEUTRAL_HOSTILE);
        const [items, misc] = await Promise.all([factsOf(creeps), w3.game.readText("UI\\MiscData.txt").catch(() => "")]);
        return campMarks(items.filter((it) => it.facts.kind === "w3u").map(({ entry, facts }) => ({ x: entry.position[0], y: entry.position[1], level: creepLevel(entry, facts) })), campStyle(misc));
      },
      iconImage: (type) => minimapIconImage(w3, type, rf),
      params: minimapSettings(w3),
    };
  };
  const takeScreenshot = async (size: number, area: Area | null, angle: ViewAngle, colors: { rgba: Uint8Array; width: number; height: number } | null, hide: ReturnType<typeof hiddenInPicture>) => {
    const inTime = async (work: () => Promise<unknown>) => {
      let timer = 0;
      const done = await Promise.race([work().then(() => true), new Promise<false>((late) => { timer = window.setTimeout(() => late(false), PICTURE_WAIT_MS); })]);
      clearTimeout(timer);
      return done;
    };
    if (!await inTime(async () => { await d.ready(); await sess.loader.settled(); await artSettled(); })) {
      void w3.window.showWarning(`Some models or textures were still loading after ${PICTURE_WAIT_MS / 1000} seconds: the terrain picture leaves them out.`);
    }
    // A tab behind another one is laid out off screen for the picture, at the editor area's size: the user's tab
    // stays in front.
    const laidOut = <T>(draw: () => T): T => {
      const unhide = layOutOffscreen(canvas);
      try {
        if (!canvas.clientWidth) throw new Error("The terrain editor isn't visible.");
        return draw();
      } finally {
        unhide();
      }
    };
    // Textures are only as large as the user's view needs them: the picture's view is drawn once to find what it shows,
    // and that is loaded before the picture is taken. (Nothing of either is seen: the user's view is back before the
    // browser shows a frame.)
    const { view } = sess.loader;
    const held = view.holdFor(laidOut(() => inPictureView(area, angle, null, hide, () => { renderer.render(); return renderer.seenSizes; })));
    try {
      if (!await inTime(() => held.ready)) void w3.window.showWarning(`Some textures were still loading after ${PICTURE_WAIT_MS / 1000} seconds: they are blurred in the terrain picture.`);
      return laidOut(() => pictureNow(area, angle, colors, hide, size));
    } finally {
      held.release();
    }
  };
  /** `draw` with the picture's camera and layers; the user's are back after it. */
  const inPictureView = <T>(area: Area | null, angle: ViewAngle, colors: { rgba: Uint8Array; width: number; height: number } | null, hide: ReturnType<typeof hiddenInPicture>, draw: () => T): T => {
    if (sess.glDead) throw new Error("The terrain editor's 3D view stopped (the graphics device was reset): save, then open the editor again.");
    const before = handle.view();
    if (area) {
      const middle = heightAt(terrain, (area.left + area.right) / 2, (area.bottom + area.top) / 2);
      handle.setView(viewOfArea(area, middle, canvas.clientWidth / canvas.clientHeight, renderer.fov, angle));
    }
    const restore = renderer.showEverything(hide);
    if (colors) handle.setGroundOverlay(colors.rgba, colors.width, colors.height);
    try {
      return draw();
    } finally {
      restore();
      handle.setView(before);
      redraw();
    }
  };
  const pictureNow = (area: Area | null, angle: ViewAngle, colors: { rgba: Uint8Array; width: number; height: number } | null, hide: ReturnType<typeof hiddenInPicture>, size: number) =>
    inPictureView(area, angle, colors, hide, () => {
      // WebGL keeps a picture only until control returns to the browser: drawn and copied in one go.
      renderer.render();
      const scale = Math.min(1, size / Math.max(canvas.width, canvas.height));
      const copy = h("canvas", { width: Math.round(canvas.width * scale), height: Math.round(canvas.height * scale) });
      const g = copy.getContext("2d")!;
      g.drawImage(canvas, 0, 0, copy.width, copy.height);
      if (area) {
        const per = copy.width / canvas.clientWidth;
        const at = (x: number, y: number) => renderer.project([x, y, heightAt(terrain, x, y)])?.map((n) => n * per) ?? null;
        const corners = [[area.left, area.top], [area.right, area.top], [area.right, area.bottom], [area.left, area.bottom]];
        const points = corners.map(([x, y]) => at(x, y));
        g.strokeStyle = "#ffe14d";
        g.lineWidth = 2;
        g.beginPath();
        points.forEach((p) => { if (p) g.lineTo(p[0], p[1]); });
        g.closePath();
        g.stroke();
        g.font = "bold 13px sans-serif";
        g.fillStyle = "#ffe14d";
        g.shadowColor = "#000";
        g.shadowBlur = 3;
        points.forEach((p, i) => { if (p) g.fillText(`${corners[i][0]}, ${corners[i][1]}`, p[0] + 4, p[1] + (i < 2 ? -6 : 16)); });
      }
      // The names over the map (regions, cameras, subterrains): HTML over the canvas, so drawn onto the copy here.
      const per = copy.width / canvas.clientWidth;
      g.font = `${Math.max(10, Math.round(12 * per))}px sans-serif`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.shadowColor = "#000";
      g.shadowBlur = 3;
      for (const { el, x, y } of [...d.labels(), ...closedLabels, ...d.subterrainLabels()]) {
        const at = renderer.project([x, y, renderer.groundHeight(x, y)]);
        if (!at || !el.textContent) continue;
        g.fillStyle = el.style.color || getComputedStyle(el).color || "#fff";
        g.fillText(el.textContent, at[0] * per, at[1] * per);
      }
      return copy.toDataURL("image/png").split(",")[1];
    });
  const disposeMinimap = () => minimapRefresh.dispose();
  return {
    minimapPanel, minimapShown, settleMinimapPanel, takeScreenshot, exportSource, disposeMinimap,
    minimapPanelSoon: refreshMinimapPanelSoon, minimapOutline: showMinimapOutline, minimapSetting: applyMinimapSetting,
  };
}
