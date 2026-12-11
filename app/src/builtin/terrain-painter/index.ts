// Terrain Painter: the terrain brushes as a tool group of the terrain editor
// (service "w3.terrain"): height, ground textures, cliffs, water, blight, ramps.

import { keptUntilGameReload } from "../../lib/modecache";
import type { ExtensionContext, W3Api } from "../../extensions/api";
import { MAP_INFO_SERVICE, TERRAIN_SERVICE, type MapInfoService, type TerrainEditorHandle, type TerrainService, type TerrainToolGroupInstance } from "../../extensions/services";
import { MAP_EXTRA_PATH, readMapExtra } from "../../lib/formats/mapextra";
import { parseSlk } from "../../lib/formats/text";
import { MAX_CLIFF_TYPES } from "../../lib/terrain/cliffs";
import { terrainPath } from "../../lib/terrain/w3etext";
import { HEIGHT_TICK, strokePoints } from "../../lib/terrain/strokepath";
import { h } from "../../workbench/dom";
import { SETTINGS_DOC, settingsEditor } from "./settings";
import { toolIcon } from "./toolicons";
import { applyHeight, applyLayer, HILLS_DEFAULTS, paintBlight, paintBoundary, paintTexture, retypeCliffs, Stroke, layerTarget, rampClick, brushCorners, brushOf, brushReach, takesShape, topRefusal, type Brush, type HeightTool, type LayerTarget, type LayerTool } from "./tools";
import { basin, FILL_LIMIT, fillBasin, fillSurface, groundOf, levelFor, levelOf, nearestWaterLevel, shiftBody, spreadWater, surfaceOf, waterBody, type WaterResult } from "../../lib/terrain/watertools";

/** The Water tools (water without cliffs, lib/terrain/watertools.ts); Dry is a layer tool and sits with them. */
type WaterTool = "spread" | "fill" | "waterUp" | "waterDown";
const WATER_TOOLS: readonly string[] = ["spread", "fill", "waterUp", "waterDown"];
const isWaterTool = (t: string): t is WaterTool => WATER_TOOLS.includes(t);
type Tool = HeightTool | LayerTool | WaterTool | "paint" | "ramp" | "blight" | "unblight" | "boundary" | "unboundary";
const LAYER_TOOLS: Tool[] = ["cliffUp", "cliffUp2", "cliffLevel", "cliffDown", "cliffDown2", "shallow", "deep", "dry"];
const isLayerTool = (t: Tool): t is LayerTool => LAYER_TOOLS.includes(t);

/** World units between brush stamps per step of the brush size (half its radius). */
const BRUSH_SPACING = 64;
/** How far (world units) the pointer's ground point must have gone from a Raise, Lower or Smooth stroke's last stamp
 *  for the next tick to stamp again: an eighth of a tile, so a hand that shakes a pixel adds nothing. */
const STEP_MOVE = 16;

/** The toolbar's sections and their tools: [tool, label, tooltip]. */
const SECTIONS: [string, [Tool, string, string][]][] = [
  ["Paint", [
    ["paint", "Paint", "Paint a ground texture"],
    ["blight", "Blight", "Paint Undead blight"], ["unblight", "Unblight", "Remove blight"],
    ["boundary", "Boundary", "Make tiles unplayable, as past the map's edge: nothing walks there, doodads can stand there"], ["unboundary", "No boundary", "Remove Boundary"],
  ]],
  ["Cliffs", [
    ["cliffUp", "+1", "Raise a cliff level (one above where the stroke starts)"],
    ["cliffUp2", "+2", "Raise two cliff levels (two above where the stroke starts)"],
    ["cliffLevel", "Level", "Bring everything to the cliff level where the stroke starts"],
    ["cliffDown", "−1", "Lower a cliff level (one below where the stroke starts)"],
    ["cliffDown2", "−2", "Lower two cliff levels (two below where the stroke starts)"],
    ["ramp", "Ramp", "Click the edge of a one-level cliff: the corner nearest the pointer and the two below it become ramp, as in the World Editor (Size doesn't matter); click or drag along the edge for a wider ramp; hold Shift to take off what a click there would build"],
    ["shallow", "Shallow", "Shallow water: one level below where the stroke starts"],
    ["deep", "Deep", "Deep water: two levels below where the stroke starts"],
  ]],
  ["Water", [
    ["spread", "Spread", "Spread water: the brush's corners take the water of the water nearest where the stroke starts (no water on the map: the Surface field, else the ground there plus Depth); cliff levels and ground stay, and corners above the surface stay dry"],
    ["fill", "Fill", "Fill basin: click a low spot; water fills every corner joined to it whose ground lies below the surface (the Surface field, the water there, or the ground there plus Depth), up to the ground above it and the map's edge. The area is shown before the click"],
    ["waterUp", "Water +", "Raise the water level of the body of water clicked by Step: corners the new surface covers turn wet (Brush area: only under the brush)"],
    ["waterDown", "Water −", "Lower the water level of the body of water clicked by Step: corners above the new surface turn dry (Brush area: only under the brush)"],
    ["dry", "Dry", "Remove water: the brush's corners lose their water flag, the ground stays"],
  ]],
  ["Terrain", [
    ["raise", "Raise", "Raise the ground: a step per click, as the World Editor's (6.4 a Size at the centre), and more while the pointer moves; holding still adds nothing"], ["lower", "Lower", "Lower the ground: a step per click, as the World Editor's, and more while the pointer moves"],
    ["plateau", "Plateau", "Level to the height where the stroke starts"], ["smooth", "Smooth", "Smooth bumps: a step per click, and more while the pointer moves"],
    ["noise", "Noise", "Roughen the ground (the World Editor's spiky tool): every corner under the brush goes up or down by a random whole step of 0 to 10 times 25.6 stored units, once per click or step of the drag"],
    ["hills", "Hills", "Smooth noise (Studio's own): adds soft hills and dips of the Scale given, from the Seed given (the same seed over the same ground gives the same hills), fading out at the brush's rim; once per click or step of the drag. Strength sets how high"],
    ["erode", "Erode", "Thermal erosion (Studio's own): material moves from every corner to its lower neighbours where the step is steeper than 8 world units, so peaks wear down and hollows fill, and the total height stays; one pass per 50% Strength"],
  ]],
];

const BRUSH_COLORS: Record<Tool, [number, number, number]> = {
  raise: [120, 220, 255], lower: [255, 150, 90], plateau: [255, 230, 120], smooth: [190, 160, 255], noise: [160, 230, 190], hills: [150, 210, 140], erode: [210, 180, 140], paint: [140, 255, 140],
  cliffUp: [255, 200, 120], cliffUp2: [255, 180, 90], cliffLevel: [240, 220, 160], cliffDown: [220, 140, 80], cliffDown2: [200, 110, 60], shallow: [110, 190, 255], deep: [60, 120, 255], dry: [210, 190, 150],
  spread: [90, 200, 255], fill: [70, 160, 255], waterUp: [130, 210, 255], waterDown: [60, 110, 200],
  ramp: [255, 170, 220], blight: [170, 120, 200], unblight: [200, 220, 160], boundary: [120, 120, 130], unboundary: [220, 220, 230],
};

/** The terrain editors open now (each has a painter), for the Terrain Settings tab; `editorsChanged` when they change. */
const editors = new Set<TerrainEditorHandle>();
const editorsChanged = new Set<() => void>();
const editorsSet = {
  add(ed: TerrainEditorHandle) { editors.add(ed); for (const f of editorsChanged) f(); },
  delete(ed: TerrainEditorHandle) { editors.delete(ed); for (const f of editorsChanged) f(); },
};

/** The project's terrain editor (the newest open one of the project's terrain file), or null. */
function projectEditor(w3: W3Api): TerrainEditorHandle | null {
  const path = terrainPath(w3.workspace.files().map((f) => f.path));
  return [...editors].reverse().find((e) => e.path === path) ?? null;
}

export function activate(w3: W3Api, ctx: ExtensionContext) {
  void w3.services.get<TerrainService>(TERRAIN_SERVICE).then((s) => {
    ctx.subscriptions.push(s.registerToolGroup({ id: "terrain", title: "Terrain", order: 10, create: (ed) => painter(w3, ed) }));
  });
  const openEditor = async () => {
    if (!projectEditor(w3)) await w3.commands.execute("w3.terrain.open");
    // The painter is made with the editor's tools: wait for it (a few frames).
    for (let i = 0; i < 100 && !projectEditor(w3); i++) await new Promise((r) => setTimeout(r, 50));
  };
  ctx.subscriptions.push(
    w3.editors.registerProvider(SETTINGS_EDITOR, {
      resolve: (el) => settingsEditor(w3, el, {
        editor: () => projectEditor(w3),
        onEditors: (f) => { editorsChanged.add(f); return { dispose: () => editorsChanged.delete(f) }; },
        openEditor: async () => { await openEditor(); await w3.editors.open(SETTINGS_DOC, SETTINGS_EDITOR); },
        tileNames: () => tileNames(w3),
      }),
    }),
    // Edit Tileset / Terrain Settings: the terrain editor opened behind it if need be (the settings are its edits).
    w3.commands.register("w3.terrain.settings", async () => {
      if (!w3.workspace.project()) throw new Error("Open or import a project first.");
      await openEditor();
      await w3.editors.open(SETTINGS_DOC, SETTINGS_EDITOR);
    }),
  );
}

/** The Terrain Settings tab's editor id. */
export const SETTINGS_EDITOR = "w3.terrainSettings";

/** Every ground tile type the game knows: a readable name per id. */
const tileNames = keptUntilGameReload((w3: W3Api) => w3.game.readText("TerrainArt\\Terrain.slk")
  .then((t) => new Map(parseSlk(t).filter((r) => r.tileID).map((r) => [r.tileID, r.comment || r.file])))
  .catch(() => new Map<string, string>()));

function painter(w3: W3Api, ed: TerrainEditorHandle): TerrainToolGroupInstance {
  const terrain = ed.terrain;
  let tool: Tool = "paint", size = 2, paintTex = 0, square = false;
  /** Tile type chosen for painting (may not be in the map yet). */
  let paintTile = terrain.groundTiles[0] ?? "";
  /** `px`: where on the page the pointer was at the last dab (clientX, clientY). */
  /** `target`: Plateau's stored ground word. `stepped`: a Raise, Lower, Smooth or Noise stroke's last stamp (ground point,
   *  page pixel) and the pointer's newest place since (steppedTick). */
  let stroke: {
    s: Stroke; target: number; layer: LayerTarget; last: number; at?: [number, number]; px?: [number, number];
    /** The newest move that came inside the HEIGHT_TICK window and wasn't stamped: pointerUp stamps it, so a quick drag keeps its last column. */
    held?: { g: [number, number]; px: [number, number] };
    stepped?: { at: [number, number]; px: [number, number]; next?: { g: [number, number]; px: [number, number] } };
    /** Takes the cliff type the stroke's start appended (claimDefaultCliffType) back out when the stroke changes nothing. */
    takeBack?: () => void;
    /** A cliff or water stroke that paints the chosen tile too (the World Editor's Apply Texture beside Apply Cliff). */
    paints?: boolean;
    /** The cliff brush can do nothing here (a Decrease from the floor): the stroke only paints. */
    paintOnly?: boolean;
    /** A Water tool's stroke: the stored water level its brush sets (Spread, Raise and Lower over the brush), decided
     *  where it starts; or the click a click tool (Fill, Raise and Lower on a body) acts on, done once. */
    water?: { level?: number; click?: number; done?: boolean };
  } | null = null;

  /** The World Editor's Enforce Water Height Limits (the terrain editor's switch, on unless set off). */
  const enforceWater = () => w3.settings.get<boolean>("terrain.enforceWaterLimits", true) !== false;
  /** The map's Enforce Terrain Limits as war3mapExtra.txt has it saved: off when the map has none, null while it is
   *  being read or when it is there but can't be read. */
  let savedLimits: boolean | null = null;
  let limitsRead = 0;
  const root = w3.workspace.project()?.root ?? null;
  const readLimits = async () => {
    const n = ++limitsRead;
    let on: boolean | null;
    try {
      on = readMapExtra(await w3.workspace.readText(MAP_EXTRA_PATH)).enforceTerrainLimits === true;
    } catch {
      // Absent is off; a file that is listed but unreadable says nothing (not off: that would let Increase wrap).
      await w3.workspace.filesReady().catch(() => {});
      on = w3.workspace.files().some((f) => f.path.toLowerCase() === MAP_EXTRA_PATH.toLowerCase()) ? null : false;
    }
    // A later read (the file saved again) or another project wins.
    if (n === limitsRead && (w3.workspace.project()?.root ?? null) === root) savedLimits = on;
  };
  void readLimits();
  const stopLimitsWatch = w3.workspace.onDidSave((path) => { if (path.toLowerCase() === MAP_EXTRA_PATH.toLowerCase()) { savedLimits = null; void readLimits(); } });
  let mapInfo: MapInfoService | null = null;
  void w3.services.get<MapInfoService>(MAP_INFO_SERVICE).then((s) => { mapInfo = s; }, () => {});
  /** Enforce Terrain Limits for a cliff stroke: the open Map Properties' (unsaved changes too), else the saved file's;
   *  unknown counts as on, the side that refuses more (strokeLayer). */
  const enforceLimits = () => (root !== null ? mapInfo?.liveEnforceTerrainLimits(root) : null) ?? savedLimits ?? true;
  /** One brush application at a ground point; true if it changed something. */
  const stamp = (x: number, y: number): boolean => {
    if (!stroke) return false;
    const brush = brushOf(tool, terrain, x, y, size, square);
    // Both at once: the tile first, then the cliff, as the two strokes after each other give the Editor's file.
    const painted = !!stroke.paints && paintTexture(terrain, brushOf("paint", terrain, x, y, size, square), paintTex, stroke.s, false);
    if (isWaterTool(tool)) return waterStamp(brush);
    const done = stroke.paintOnly ? false : tool === "paint"
      ? paintTexture(terrain, brush, paintTex, stroke.s)
      : tool === "blight" || tool === "unblight"
      ? paintBlight(terrain, brush, tool === "blight", stroke.s)
      : tool === "boundary" || tool === "unboundary"
      ? paintBoundary(terrain, brush, tool === "boundary", stroke.s)
      : isLayerTool(tool)
      ? applyLayer(terrain, brush, tool, stroke.layer, stroke.s, enforceWater())
      : applyHeight(terrain, brush, tool as HeightTool, tool === "plateau" ? stroke.target : 0, stroke.s, Math.random, strength / 100, hillsOptions);
    return done || painted;
  };
  /** A Water tool's stamp (lib/terrain/watertools.ts): a click tool acts once per stroke, the brush tools on each stamp. */
  const waterStamp = (brush: Brush): boolean => {
    const w = stroke?.water, s = stroke?.s;
    if (!w || !s) return false;
    const touch = (i: number) => s.touch(terrain, i);
    if (w.click !== undefined) {
      if (w.done) return false;
      w.done = true;
      const r: WaterResult = tool === "fill" && w.level !== undefined
        ? fillBasin(terrain, w.click, w.level, touch, waterLimit())
        : shiftBody(terrain, waterBody(terrain, w.click), stepWords(), touch, waterLimit());
      if ("refused" in r) { void w3.window.showWarning(r.refused); return false; }
      return r.changed.length > 0;
    }
    if (w.level === undefined) return false;
    return spreadWater(terrain, brushCorners(terrain, brush), w.level, touch, tool === "spread" ? { aboveGround: aboveBox.checked } : { dryAbove: true }).length > 0;
  };
  /** What a Water tool's stroke started on corner `i` does (its level, or the corner a click tool acts on), or null
   *  when it can do nothing there (said in a warning; no stroke, no undo step). */
  const waterStart = (i: number): { level?: number; click?: number } | null => {
    const refuse = (why: string) => { void w3.window.showWarning(why); return null; };
    const given = surfaceValue();
    if (tool === "fill") {
      const l = levelFor(terrain, fillSurface(terrain, i, depthValue(), given));
      return typeof l === "string" ? refuse(l) : { level: l, click: i };
    }
    if ((tool === "waterUp" || tool === "waterDown") && !brushAreaBox.checked) return { click: i };
    if (tool === "spread") {
      // The water the stroke starts on, or the nearest; none on the map: the Surface field, else the ground plus Depth.
      const near = given === undefined ? nearestWaterLevel(terrain, i % terrain.width, Math.floor(i / terrain.width)) : null;
      if (near !== null) return { level: near };
      const l = levelFor(terrain, given ?? groundOf(terrain, i) + depthValue());
      return typeof l === "string" ? refuse(l) : { level: l };
    }
    // Raise or Lower over the brush: the level of the water there, moved by Step.
    const body = waterBody(terrain, i);
    if (!body.length) return refuse("There is no water there to raise or lower.");
    const l = levelFor(terrain, surfaceOf(terrain, levelOf(terrain, body[0]) + stepWords()));
    return typeof l === "string" ? refuse(l) : { level: l };
  };
  /** The brush at a ground point, and along the way from the last one. */
  const applyAt = (p: [number, number, number]) => {
    if (!stroke) return;
    const points = stroke.at ? strokePoints(stroke.at, [p[0], p[1]], size * BRUSH_SPACING) : [[p[0], p[1]] as [number, number]];
    let did = false;
    for (const [x, y] of points) did = stamp(x, y) || did;
    stroke.at = [p[0], p[1]];
    stroke.last = performance.now();
    if (did) ed.terrainChanged(isLayerTool(tool), stroke.s.takeBox());
  };
  /** Raise, Lower, Smooth and Noise stamp as the World Editor's do (steppedTick): once at the press, then at each tick
   *  the pointer has moved on since the last stamp. */
  let holding: ReturnType<typeof setInterval> | undefined;
  const heightTick = () => steppedTick();
  /** A Raise, Lower, Smooth or Noise stroke's tick: one stamp at the pointer's newest place, if it has moved to another pixel
   *  and at least STEP_MOVE world units from the last stamp; nothing for the places between, as the World Editor's
   *  (it stamps only where the pointer is at its own ticks: a pointer held still for 3 s added nothing to the press's
   *  stamp, a drag of 20 steps of 1, 5, 10 and 15 px added 5, 15, 18 and 16 stamps to it; we-drive, 2026-11-15, branch
   *  raise-brush-we). */
  const steppedTick = () => {
    const s = stroke?.stepped;
    if (!s?.next) return;
    const { g, px } = s.next;
    s.next = undefined;
    if (px[0] === s.px[0] && px[1] === s.px[1]) return;
    if (Math.hypot(g[0] - s.at[0], g[1] - s.at[1]) < STEP_MOVE) return;
    s.at = g;
    s.px = px;
    if (stamp(g[0], g[1])) ed.terrainChanged(false, stroke?.s.takeBox());
  };
  const startHeight = (g: [number, number, number], px: [number, number]) => {
    if (!stroke) return;
    stroke.stepped = { at: [g[0], g[1]], px };
    if (stamp(g[0], g[1])) ed.terrainChanged(false, stroke?.s.takeBox());
    holding = setInterval(heightTick, HEIGHT_TICK);
  };
  /** The palette's cliff type as a number, or undefined for the ground tile's. */
  const chosenCliffType = (): number | undefined => {
    const type = cliffType === "default" ? ed.defaultCliffType() : cliffType;
    return type >= 0 ? type : undefined;
  };
  /** The presses whose stroke waits for its tile (`ensureGroundTile`): `released` once the button went up meanwhile,
   *  `dead` once the press is over without one (the tool ended, the tab closed, a newer press came before the release). */
  const pending = new Set<{ released: boolean; dead: boolean }>();
  const dropPending = (all: boolean) => { for (const q of pending) if (all || !q.released) { q.dead = true; pending.delete(q); } };
  const endStroke = () => {
    heightTick();
    clearInterval(holding);
    if (previewAt >= 0) previewAt = -2;
    if (!stroke) return;
    const s = stroke.s, takeBack = stroke.takeBack;
    stroke = null;
    // New cliffs and water take the chosen cliff type (or their ground tile's); painting ground re-types nothing.
    const chosen = isLayerTool(s.label as Tool) ? chosenCliffType() : undefined;
    const retyped = retypeCliffs(terrain, s, ed.cliffGroundTiles(), chosen);
    if (!s.finish(terrain)) { takeBack?.(); return; }
    // A cliff brush stroke (Level, ±1, ±2, the water tools) takes out the special doodads left without their cliff,
    // anywhere on the map, as the World Editor's does (lib/terrain/specialfit.ts); a ground tile stroke keeps them.
    ed.commitTerrain({ corners: s.corners(), undo: () => s.undo(terrain), redo: () => s.redo(terrain), cliffs: retyped || isLayerTool(s.label as Tool) || s.label === "ramp", specials: isLayerTool(s.label as Tool) });
  };

  // ---- toolbar -----------------------------------------------------------------------
  const buttons = new Map<Tool, HTMLButtonElement>();
  const thumbs = h("span.terrain-tex-thumbs");
  const thumbButtons = new Map<string, HTMLButtonElement>();
  /** `reset`: a chosen tile no slot is drawn with goes back to the first slot's (after the list changed). The picker
   *  shows the map's palette only; the palette itself is set up in the Terrain Settings tab (settings.ts). */
  const fillPalette = async (reset = false) => {
    const names = await tileNames(w3);
    // The tiles as drawn: with the w3e flag "custom tilesets" 0 the tileset's own list, not the file's.
    const was = paintTile, shown = await ed.paletteGroundTiles().catch(() => [...new Set(terrain.groundTiles)]);
    if (reset && paintTile === was && !shown.includes(paintTile)) paintTile = shown[0] ?? "";
    // Same tiles as shown: only the highlight moves. Rebuilding the buttons would leave their pictures empty (the row
    // collapsing) until each thumbnail has loaded again.
    if (shown.length === thumbButtons.size && shown.every((id, i) => [...thumbButtons.keys()][i] === id)) {
      for (const [id, b] of thumbButtons) b.classList.toggle("on", id === paintTile);
      return;
    }
    thumbButtons.clear();
    thumbs.replaceChildren(...shown.map((id) => {
      const img = h("img", { alt: id });
      void ed.groundTileThumb(id).then((src) => { if (src) img.src = src; });
      const b = h(`button.terrain-tex-thumb${id === paintTile ? ".on" : ""}`, {
        title: `${names.get(id) ?? id} (${id})`,
        onclick: () => { paintTile = id; void fillPalette(); ed.focus(); },
      }, img);
      thumbButtons.set(id, b);
      return b;
    }));
  };
  void fillPalette(true);

  // The map's tile list itself (tileset, template, order, adding, removal) is set up in the Terrain Settings tab.
  const texWrap = h("span.terrain-tool-opt", { title: "Paint with one of the map's ground tiles (the list: Edit Tileset / Terrain Settings)" }, thumbs);
  // Cliff type for the cliff and water tools (the World Editor's cliff palette choice): a cliff type number, -1 to
  // match the ground under the cliff, or until one is chosen the one the World Editor's palette starts on.
  let cliffType: number | "default" = "default";
  /** The chosen entry's id: when the cliff list changes (the Terrain Settings tab, an undo) the choice follows its entry. */
  let cliffTypeId: string | null = null;
  const cliffSelect = h("select", { onchange: () => {
    cliffType = Number(cliffSelect.value);
    cliffTypeId = cliffType >= 0 ? terrain.cliffTiles[cliffType] ?? null : null;
    ed.focus();
  } });
  const fillCliffTypes = async () => {
    const names = await tileNames(w3);
    const grounds = ed.cliffGroundTiles();
    if (typeof cliffType === "number" && cliffType >= 0 && terrain.cliffTiles[cliffType] !== cliffTypeId) {
      // The list changed under the choice: its entry's new number, or (gone) the palette's start again.
      const at = cliffTypeId === null ? -1 : terrain.cliffTiles.indexOf(cliffTypeId);
      cliffType = at >= 0 && at < MAX_CLIFF_TYPES ? at : "default";
    }
    if (typeof cliffType === "number" && cliffType >= Math.min(grounds.length, MAX_CLIFF_TYPES)) cliffType = "default";
    const shown = cliffType === "default" ? ed.defaultCliffType() : cliffType;
    // Only the first 15 entries: a corner's cliff type is 0 to 14 (15 is reserved), the rest can't be painted.
    cliffSelect.replaceChildren(
      h("option", { value: "-1", selected: shown < 0, title: "The cliff type of the ground tile under the cliff, where it has one" }, "Match the ground"),
      ...grounds.slice(0, MAX_CLIFF_TYPES).flatMap((g, i) => (g ? [h("option", { value: String(i), selected: shown === i }, `${names.get(g) ?? g} cliff (${terrain.cliffTiles[i]})`)] : [])));
  };

  // The cliff list itself (add the game's cliff types, remove entries) is set up in the Terrain Settings tab.
  const cliffWrap = h("span.terrain-tool-opt", {}, h("label.terrain-tool-opt", { title: "Which cliff new cliffs get (the map's cliff types: Edit Tileset / Terrain Settings)" }, "Cliff type ", cliffSelect));
  /** While the button is held on the Ramp tool: the drag builds on. What the press had to say, if nothing built. */
  let rampRemove = false, rampProblem: string | null = null;
  /** The tools whose stroke can paint a tile too: the cliff and water brushes (not Studio's own Dry). */
  const cliffPaints = (t: Tool) => isLayerTool(t) && t !== "dry";
  let paintToo = false;
  const paintTooBox = h("input", { type: "checkbox", onchange: () => { paintToo = paintTooBox.checked; setTool(tool); } }) as HTMLInputElement;
  const paintTooWrap = h("label.terrain-tool-opt.painter-paint-too", { title: "Each stamp paints the chosen ground tile too, as the World Editor's Apply Texture beside Apply Cliff (one undo step)" }, paintTooBox, "Paint texture too");
  /** The height tools: Studio's strength slider is theirs. */
  const isHeightTool = (t: Tool) => t === "raise" || t === "lower" || t === "plateau" || t === "smooth" || t === "noise" || t === "hills" || t === "erode";
  const savedStrength = w3.settings.get<number>("terrain.brush.strength");
  let strength = typeof savedStrength === "number" && savedStrength >= 10 && savedStrength <= 200 ? Math.round(savedStrength) : 100;
  const strengthValue = h("span.painter-strength-value", {}, `${strength}%`);
  const strengthSlider = h("input", { type: "range", min: "10", max: "200", step: "5", value: String(strength),
    oninput: () => { strength = Number(strengthSlider.value); strengthValue.textContent = `${strength}%`; },
    onchange: () => { void w3.settings.set("terrain.brush.strength", strength); ed.focus(); } }) as HTMLInputElement;
  const strengthWrap = h("label.terrain-tool-opt.painter-strength", { title: "How strong a stamp is. 100%: the World Editor's. Raise, Lower and Noise move up to twice as far; Plateau and Smooth go this part of the way (100% and more: all of it)" },
    "Strength ", strengthSlider, " ", strengthValue);
  // Hills' options: the noise's seed and scale (corners per hill), kept as settings.
  const savedSeed = w3.settings.get<number>("terrain.brush.hillsSeed"), savedScale = w3.settings.get<number>("terrain.brush.hillsScale");
  const hillsOptions = { seed: Number.isInteger(savedSeed) ? savedSeed! : HILLS_DEFAULTS.seed, scale: typeof savedScale === "number" && savedScale >= 1 && savedScale <= 64 ? savedScale : HILLS_DEFAULTS.scale };
  const hillsNum = (key: "seed" | "scale", title: string, min: string, max: string, step: string) => h(`input.painter-hills-${key}`, { type: "number", min, max, step, value: String(hillsOptions[key]), title, style: { width: "5em", font: "inherit" },
    onchange: (e: Event) => {
      const v = Number((e.target as HTMLInputElement).value), fits = Number.isFinite(v) && v >= Number(min) && v <= Number(max) && (key === "scale" || Number.isInteger(v));
      if (fits) { hillsOptions[key] = v; void w3.settings.set(key === "seed" ? "terrain.brush.hillsSeed" : "terrain.brush.hillsScale", v); }
      else (e.target as HTMLInputElement).value = String(hillsOptions[key]);
      ed.focus();
    } }) as HTMLInputElement;
  const hillsWrap = h("span.terrain-tool-opt.painter-hills", {},
    h("label", {}, "Scale ", hillsNum("scale", "How wide a hill is, in corners (1 to 64)", "1", "64", "any")), " ",
    h("label", {}, "Seed ", hillsNum("seed", "The noise's seed, a whole number: the same seed over the same ground gives the same hills", "-1000000000", "1000000000", "1")));
  // The Water tools' options. A changed value shows Fill's area again where the pointer is.
  const waterNum = (value: string, title: string, step = "any") => h("input.painter-water-num", { type: "number", step, value, title, style: { width: "5.5em", font: "inherit" },
    onchange: () => { if (previewAt >= 0) previewAt = -2; ed.focus(); } }) as HTMLInputElement;
  const surfaceInput = waterNum("", "World height of the water surface. Blank: Spread takes the nearest water's, Fill the water where it is clicked, else the ground there plus Depth");
  surfaceInput.placeholder = "auto";
  const depthInput = waterNum("64", "How deep new water is where it starts, when no Surface is given and there is no water there (world units; deeper than 52 can't be walked)");
  const stepInput = waterNum("16", "How far Water + and Water − move the surface per click (world units)");
  const limitInput = waterNum(String(FILL_LIMIT), "The most corners Fill and Water + may flood; more is refused with a warning instead of flooding the map", "1");
  const aboveBox = h("input", { type: "checkbox" }) as HTMLInputElement;
  const brushAreaBox = h("input", { type: "checkbox" }) as HTMLInputElement;
  const waterInfo = h("span.terrain-tool-opt.painter-water-info");
  const surfaceWrap = h("label.terrain-tool-opt", { title: surfaceInput.title }, "Surface ", surfaceInput);
  const depthWrap = h("label.terrain-tool-opt", { title: depthInput.title }, "Depth ", depthInput);
  const stepWrap = h("label.terrain-tool-opt", { title: stepInput.title }, "Step ", stepInput);
  const limitWrap = h("label.terrain-tool-opt", { title: limitInput.title }, "Limit ", limitInput);
  const aboveWrap = h("label.terrain-tool-opt", { title: "Also flag the corners whose ground is above the surface (they hold no water, but keep the flag)" }, aboveBox, "Also above ground");
  const brushAreaWrap = h("label.terrain-tool-opt", { title: "Change the water level under the brush only, not the whole body of water clicked" }, brushAreaBox, "Brush area");
  const finite = (input: HTMLInputElement) => { const v = input.value.trim() === "" ? NaN : Number(input.value); return Number.isFinite(v) ? v : undefined; };
  const surfaceValue = () => finite(surfaceInput);
  const depthValue = () => finite(depthInput) ?? 64;
  const stepWords = () => Math.round(Math.abs(finite(stepInput) ?? 16) * 4) * (tool === "waterDown" ? -1 : 1);
  const waterLimit = () => { const v = finite(limitInput); return v !== undefined && v >= 1 ? Math.floor(v) : FILL_LIMIT; };
  /** The corner Fill's area is shown for (-1: none; -2: what is shown is out of date). */
  let previewAt = -1, overlayOn = false;
  /** Fill's area from corner `i` in the view (blue; over the limit the corner red) and its size in the toolbar; -1 hides it. */
  const showFill = (i: number) => {
    if (i === previewAt) return;
    previewAt = i;
    const W = (terrain.width - 1) * 2, H = (terrain.height - 1) * 2;
    if (i < 0 || W <= 0 || H <= 0) {
      if (overlayOn) ed.setGroundOverlay(null);
      overlayOn = false;
      waterInfo.textContent = "";
      return;
    }
    overlayOn = true;
    const l = levelFor(terrain, fillSurface(terrain, i, depthValue(), surfaceValue()));
    const z = typeof l === "number" ? surfaceOf(terrain, l) : NaN;
    const area = typeof l === "number" ? basin(terrain, [i], z, waterLimit()) : null;
    const rgba = new Uint8Array(W * H * 4);
    const mark = (k: number, rgba_: [number, number, number, number]) => {
      const x = k % terrain.width, y = Math.floor(k / terrain.width);
      for (let cy = 2 * y - 1; cy <= 2 * y; cy++) for (let cx = 2 * x - 1; cx <= 2 * x; cx++) {
        if (cx >= 0 && cy >= 0 && cx < W && cy < H) rgba.set(rgba_, (cy * W + cx) * 4);
      }
    };
    if (area?.length) for (const k of area) mark(k, [60, 150, 255, 130]);
    else mark(i, [255, 80, 60, 200]);
    ed.setGroundOverlay(rgba, W, H);
    waterInfo.textContent = typeof l === "string" ? "Surface out of range"
      : area === null ? `Over the limit of ${waterLimit()} corners`
      : area.length ? `${area.length} corners to ${Math.round(z * 10) / 10}` : "Ground above the surface: nothing to fill";
  };
  const setTool = (t: Tool) => {
    tool = t;
    surfaceWrap.hidden = depthWrap.hidden = !(t === "spread" || t === "fill");
    stepWrap.hidden = brushAreaWrap.hidden = !(t === "waterUp" || t === "waterDown");
    limitWrap.hidden = !(t === "fill" || t === "waterUp" || t === "waterDown");
    aboveWrap.hidden = t !== "spread";
    waterInfo.hidden = t !== "fill";
    showFill(-1);
    strengthWrap.hidden = !isHeightTool(t);
    hillsWrap.hidden = t !== "hills";
    for (const [k, b] of buttons) b.classList.toggle("active", k === t);
    paintTooWrap.hidden = !cliffPaints(t);
    texWrap.hidden = !(t === "paint" || (paintToo && cliffPaints(t)));
    cliffWrap.hidden = !isLayerTool(t) || t === "dry";
    if (!cliffWrap.hidden) void fillCliffTypes();
    ed.setBrush(null);
    ed.focus();
  };
  // Row 1: the tools in sections; row 2: the active tool's options.
  // Size and shape: the controls, which the palette commands (Set Brush Size - n, Set Brush Shape, Ctrl+1 and the like) also set.
  const sizeInput = h("input", { type: "range", min: "1", max: "10", value: String(size), oninput: () => { size = Number(sizeInput.value); } });
  const shapeSelect = h("select", { onchange: () => { square = shapeSelect.value === "square"; ed.focus(); } },
    h("option", { value: "round" }, "Round"), h("option", { value: "square" }, "Square"));
  const toolbar = h("div.terrain-group-tools.painter-bar", {},
    h("div.painter-sections", {}, ...SECTIONS.map(([name, tools]) => h("div.painter-section", {},
      h("span.painter-section-title", {}, name),
      h("div.painter-section-buttons", {}, ...tools.map(([t, label, title]) => {
        // Narrow toolbars show icons only (the name stays in the tooltip).
        const b = h("button.tool-button", { title: `${label}: ${title}`, onclick: () => setTool(t) }, toolIcon(t), h("span.tool-label", {}, label));
        buttons.set(t, b);
        return b;
      }))))),
    h("div.painter-options", {}, h("label.terrain-tool-opt", { title: "Brush size, as the World Editor's: centred on the corner nearest the pointer, it reaches Size − 1 tiles from it (Size 1: that corner)" }, "Size ",
      sizeInput),
    h("label.terrain-tool-opt", { title: "Brush shape (not for Raise, Lower and ramps: they stay round, as the World Editor's)" }, "Shape ",
      shapeSelect),
    strengthWrap, hillsWrap, cliffWrap, paintTooWrap, texWrap, surfaceWrap, depthWrap, stepWrap, limitWrap, aboveWrap, brushAreaWrap, waterInfo),
  );
  setTool("paint");
  editorsSet.add(ed);

  return {
    toolbar,
    deactivate() { dropPending(true); endStroke(); ed.setBrush(null); showFill(-1); },
    paletteCommand(c) {
      if ("size" in c) { size = Math.min(10, Math.max(1, c.size)); sizeInput.value = String(size); return true; }
      if ("shape" in c) { square = c.shape === "toggle" ? !square : c.shape === "square"; shapeSelect.value = square ? "square" : "round"; return true; }
      return false;
    },
    // The editor is closing around this: a stroke still held isn't committed into it (a tab switch ends it by deactivate).
    dispose() { dropPending(true); clearInterval(holding); stroke = null; stopLimitsWatch.dispose(); editorsSet.delete(ed); showFill(-1); },
    pointerDown(p) {
      if (!ed.editable || !p.ground) return false;
      const g = p.ground;
      // A press still held whose tile is loading is over: this one replaces it (a released one still paints its dab).
      dropPending(false);
      if (tool === "ramp") {
        // A press builds, or with Shift takes off; a drag goes on doing the same, as the World Editor's.
        const s = new Stroke("ramp");
        rampRemove = p.event.shiftKey;
        const r = rampClick(terrain, g[0], g[1], s, rampRemove);
        rampProblem = r.problem ?? null;
        stroke = { s, target: 0, layer: { layer: 2 }, last: performance.now() };
        if (r.done !== "none") ed.terrainChanged(true);
        return true;
      }
      if (isWaterTool(tool)) {
        // Water tools need nothing read first: the stroke starts at once.
        const cx = Math.round((g[0] - terrain.offsetX) / 128), cy = Math.round((g[1] - terrain.offsetY) / 128);
        if (cx < 0 || cy < 0 || cx >= terrain.width || cy >= terrain.height) return true;
        const water = waterStart(cy * terrain.width + cx);
        if (!water) return true;
        stroke = { s: new Stroke(tool), target: 0, layer: { layer: terrain.corners[cy * terrain.width + cx].layer }, last: performance.now(), px: [p.event.clientX, p.event.clientY], water };
        applyAt(g);
        return true;
      }
      const press = { released: false, dead: false };
      pending.add(press);
      const picked = tool;
      const start = async () => {
        const paints = paintToo && cliffPaints(tool);
        if (tool === "paint" || paints) {
          const i = await ed.ensureGroundTile(paintTile);
          // The tool ended, the tab closed, another press began or the tool was switched while the tile loaded: no stroke
          // starts (it would never get its release). A click let go meanwhile still paints, once, as a whole stroke below.
          if (press.dead || tool !== picked || stroke) { pending.delete(press); return; }
          if (i === null) { pending.delete(press); return; }
          paintTex = i;
          void fillPalette();
        }
        pending.delete(press);
        const cx = Math.round((g[0] - terrain.offsetX) / 128), cy = Math.round((g[1] - terrain.offsetY) / 128);
        const c = terrain.corners[cy * terrain.width + cx];
        // A Decrease from too low a level does nothing, as the editor's (layerTarget): no stroke, no undo step.
        const layer: LayerTarget | null = !c ? { layer: 2 } : isLayerTool(tool) ? layerTarget(terrain, tool, cx, cy, chosenCliffType(), enforceLimits()) : { layer: c.layer };
        let paintOnly = false;
        if (layer === null) {
          // Past the top is refused with a word (topRefusal); a Decrease from the floor stays quiet, as the editor's.
          const why = c && isLayerTool(tool) ? topRefusal(tool, c.layer, enforceLimits()) : null;
          if (why) void w3.window.showWarning(why);
          // With Paint texture too the tile is painted all the same, as the editor does (painted-with-cliff-floor).
          if (!paints || !c) return;
          paintOnly = true;
        }
        // On the palette's default a cliff list without the tileset's default cliff gets it first, as the World
        // Editor's water brush (CAgr CLdi became CAgr CLdi CLgr on Lordaeron Summer; claimDefaultCliffType).
        const claim = !paintOnly && isLayerTool(tool) && tool !== "dry" && cliffType === "default" ? ed.claimDefaultCliffType() : null;
        const target: LayerTarget = layer ?? { layer: c?.layer ?? 2 };
        if (claim) target.cliffType = claim.type >= 0 ? claim.type : undefined;
        stroke = { s: new Stroke(tool), target: c ? c.rawHeight : 0x2000, layer: target, last: performance.now(), px: [p.event.clientX, p.event.clientY], takeBack: claim?.takeBack, paints, paintOnly };
        if (tool === "raise" || tool === "lower" || tool === "smooth" || tool === "noise" || tool === "hills" || tool === "erode") startHeight(g, [p.event.clientX, p.event.clientY]);
        else applyAt(g);
        // Let go while the tile loaded: the click paints its one dab, a complete stroke (one undo step).
        if (press.released) endStroke();
      };
      void start();
      return true;
    },
    pointerMove(p) {
      // The corner brush shows where it acts: round the nearest corner, half a tile past the corners it takes.
      // Fill and Raise / Lower on a whole body act on the corner clicked: a ring of size 1, and Fill shows its area.
      const oneCorner = tool === "fill" || ((tool === "waterUp" || tool === "waterDown") && !brushAreaBox.checked);
      if (tool === "fill" && !p.down) {
        const cx = p.ground ? Math.round((p.ground[0] - terrain.offsetX) / 128) : -1, cy = p.ground ? Math.round((p.ground[1] - terrain.offsetY) / 128) : -1;
        showFill(cx >= 0 && cy >= 0 && cx < terrain.width && cy < terrain.height ? cy * terrain.width + cx : -1);
      }
      const shown = p.ground && tool !== "ramp" ? brushOf(tool, terrain, p.ground[0], p.ground[1], oneCorner ? 1 : size, square) : null;
      ed.setBrush(p.ground ? { x: shown?.x ?? p.ground[0], y: shown?.y ?? p.ground[1], r: shown ? brushReach(shown) : 128, rgb: BRUSH_COLORS[tool], square: square && takesShape(tool) } : null);
      if (tool === "ramp") {
        if (p.down && stroke && p.ground && performance.now() - stroke.last > HEIGHT_TICK) {
          stroke.last = performance.now();
          if (rampClick(terrain, p.ground[0], p.ground[1], stroke.s, rampRemove).done !== "none") { rampProblem = null; ed.terrainChanged(true); }
        }
        return;
      }
      // Re-apply while held, a few times per second, where the pointer went. Not for a move that stays on the same
      // pixel (a pointer held still can still send them: app-smoke's clicks on Linux did): the ground under it has just risen or sunk, so
      // it would land on the next corner (a +1 click of size 3 took 18 corners, not the World Editor's 13).
      const px: [number, number] = [p.event.clientX, p.event.clientY];
      const still = !!stroke?.px && stroke.px[0] === px[0] && stroke.px[1] === px[1];
      if (p.down && stroke?.stepped && p.ground) stroke.stepped.next = { g: [p.ground[0], p.ground[1]], px };
      else if (p.down && stroke && p.ground && !still) {
        if (performance.now() - stroke.last > HEIGHT_TICK) { stroke.px = px; stroke.held = undefined; applyAt(p.ground); }
        else stroke.held = { g: [p.ground[0], p.ground[1]], px };
      }
    },
    pointerUp() {
      for (const q of pending) q.released = true;
      // A last move that came too soon after the previous stamp is stamped now (a different pixel than the last stamp).
      if (stroke?.held && !stroke.stepped) { const h = stroke.held; stroke.held = undefined; stroke.px = h.px; applyAt([h.g[0], h.g[1], 0]); }
      endStroke();
      // Only now: a press beside the cliff may have led to one on it.
      if (rampProblem) void w3.window.showWarning(rampProblem);
      rampProblem = null;
    },
    pointerLeave() { if (!stroke) { ed.setBrush(null); showFill(-1); } },
    changed(what) {
      // An undo or another tool's edit: Fill's area is worked out again at the next move.
      if (previewAt >= 0) previewAt = -2;
      // Tile list edits (the Terrain Settings tab's, and their undo) change the picker and the cliff types.
      if (!what.terrain) return;
      if (paintTex >= terrain.groundTiles.length) paintTex = 0;
      void fillPalette(true);
      void fillCliffTypes();
    },
  };
}
