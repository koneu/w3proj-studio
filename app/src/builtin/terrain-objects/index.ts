// Object Placer: placing units, items, doodads and destructables as a tool
// group of the terrain editor (service "w3.terrain"). One object per click,
// or Scatter: a click or drag fills the brush, spaced by the objects' footprints, with
// random variation and scale, either loosely at random or (forests) packed in the World
// Editor's multiple-placement pattern (lib/terrain/forest). Start locations: one per
// player, placing it again moves it; saving adds/moves/removes the map's players to match.
// One at a time, an object takes the toolbar's look (lib/terrain/randomplace): a chosen or random
// variation, random rotation and random scale. "Random…" places a Random Unit, Building or Item.
// What a click would place is previewed under the pointer, for Scatter every object of the brush. Pick takes the type
// to place from an object on the map.

import type { ExtensionContext, W3Api } from "../../extensions/api";
import {
  OBJECTS_SERVICE, TERRAIN_SERVICE,
  type ObjectsService, type PlacedEntry, type TerrainEditorHandle, type TerrainService, type TerrainToolGroupInstance,
} from "../../extensions/services";
import { TEAM_COLORS } from "../../lib/model/renderer";
import { heightAt } from "../../lib/terrain/w3e";
import { capped, mapStrings, readMapDoc, readMapDocStrict, requireMap } from "../../lib/formats/mapdoc";
import { applyRandom, placeAngle, DEFAULT_FACING, RANDOM_IDS, RANDOM_SCALES, randomName, rollLook, rotatesRandomly, type Look, type LookOptions, type RandomGroup, type RandomScale, type RandomSpec } from "../../lib/terrain/randomplace";
import { forestLayout, FOREST_SIZES, forestCentre, forestOverlaps, forestPoints, forestReach, type ForestShape } from "../../lib/terrain/forest";
import { askRandom } from "./randomdialog";
import { placedList, placedTypes, type PlacedThing } from "./placedinfo";
import { parseRecent, withRecent, type RecentPlaced } from "./recent";
import { readArea } from "../../lib/terrain/area";
import { newSeed, scatterPoints, scatterSpacing, seeded } from "../../lib/terrain/scatter";
import { h } from "../../workbench/dom";

const NEUTRALS: Record<number, string> = { 24: "Neutral Hostile", 25: "Neutral Extra", 26: "Neutral Victim", 27: "Neutral Passive" };
const ownerName = (n: number) => (n < 24 ? `Player ${n + 1} (${TEAM_COLORS[n]?.[0] ?? "?"})` : NEUTRALS[n] ?? `Player ${n + 1}`);

export function activate(w3: W3Api, ctx: ExtensionContext) {
  ctx.subscriptions.push(w3.mcp.registerTool("list_placed", async (args) => {
    const { kind, id, player, limit, all: everything } = args;
    requireMap(w3);
    const key = kind === "doodads" ? "doodads" : "units";
    const file = await readMapDoc<Record<string, PlacedThing[]>>(w3, key === "units" ? "map/war3mapUnits.doo.json" : "map/war3map.doo.json");
    const all = file?.[key] ?? [];
    const objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE);
    const names = new Map<string, string | undefined>();
    for (const type of new Set(all.map((p) => p.id))) names.set(type, await objects.name(type).catch(() => undefined));
    const area = await readArea(w3, args);
    if (everything === true || typeof id === "string" || typeof player === "number" || area) {
      return capped(placedList(all, names, typeof id === "string" ? id : undefined, typeof player === "number" ? player : undefined, area), limit, everything === true ? 20000 : 200);
    }
    return { placed: all.length, types: capped(placedTypes(all, names), limit, 200) };
  }));
  ctx.subscriptions.push(w3.commands.register("w3.terrainObjects.toggleAutoCycleRandomGroups", () =>
    w3.settings.set("terrain.placement.autoCycleRandomGroups", w3.settings.get<boolean>("terrain.placement.autoCycleRandomGroups", true) === false)));
  void w3.services.get<TerrainService>(TERRAIN_SERVICE).then((s) => {
    ctx.subscriptions.push(s.registerToolGroup({ id: "objects", title: "Objects", order: 20, create: (ed) => placer(w3, ed) }));
  });
}

function placer(w3: W3Api, ed: TerrainEditorHandle): TerrainToolGroupInstance {
  /** Type chosen with "Place…", or a random unit, building or item chosen with "Random…". */
  let placing: { kind: string; id: string; name: string; random?: RandomSpec } | null = null;
  // The owner, Scatter and its size stay as they were left (settings, as the other placement options).
  const kept = (key: string, low: number, high: number, fallback: number) => {
    const v = w3.settings.get<number>(key);
    return typeof v === "number" && Number.isInteger(v) && v >= low && v <= high ? v : fallback;
  };
  let owner = kept("terrain.placement.owner", 1, 28, 1) - 1, size = kept("terrain.placement.scatterSize", 1, 10, 2);
  let scatter = w3.settings.get<boolean>("terrain.placement.scatter") === true;
  // Scatter's pattern: loose at random, or packed as the World Editor's brush places (its sizes and shapes).
  const PATTERNS = [["random", "Random"], ["circle", "Packed circle"], ["square", "Packed square"]] as const;
  let pattern: "random" | ForestShape = PATTERNS.find(([v]) => v === w3.settings.get<string>("terrain.placement.scatterPattern"))?.[0] ?? "random";
  const keptForest = kept("terrain.placement.forestSize", 2, 8, 5);
  /** The packed brush's sizes: the World Editor's palette sizes but 1, which is one object at a time. */
  const FOREST_STOPS = FOREST_SIZES.filter((n) => n > 1);
  let forestSize: number = FOREST_STOPS.find((n) => n === keptForest) ?? 5;
  /** The shape of the packed brush in use; null: one at a time, or loose scatter. */
  const packed = (): ForestShape | null => (scatter && pattern !== "random" ? pattern : null);
  /** The packed brush's spacing for the type being placed (its footprint, or without one its model's width, once
   *  read), and whether it places freely (forestLayout: on the pointer itself, on top of what is there). */
  let spacing = 128, free = false;
  /** How the packed brush lays out a type: by its footprint, a pathless doodad or destructable by its model. */
  const layoutOf = async (kind: string, id: string, fp: { width: number; height: number } | null) =>
    forestLayout(fp, fp || (kind !== "w3d" && kind !== "w3b") ? null : (await ed.objects.modelShape(id).catch(() => null))?.length ?? null);
  /** Where the packed brush's centre is for a pointer position. */
  const centreOf = (x: number, y: number): [number, number] => (free ? [x, y] : forestCentre(x, y));
  const keepOwner = () => void w3.settings.set("terrain.placement.owner", owner + 1);
  const RECENT_KEY = "w3.placer.recent";
  let recent: RecentPlaced[] = parseRecent((() => { try { return localStorage.getItem(RECENT_KEY); } catch { return null; } })());
  /** The label the object browser gave the type being placed (with its tilesets), else its name. */
  const labels = new Map<string, string>();
  const respect = () => w3.settings.get<boolean>("terrain.placement.respectPathing");
  const deg = (d: number) => (d * Math.PI) / 180;

  /** A variation chosen in the toolbar for the type being placed; null: random or the first (the setting). */
  let chosenVariation: number | null = null;
  const lookOptions = (): LookOptions => ({
    variation: chosenVariation,
    randomVariation: w3.settings.get<boolean>("terrain.placement.randomVariation") === true,
    randomRotation: w3.settings.get<boolean>("terrain.placement.randomRotation", true) !== false,
    randomScale: w3.settings.get<RandomScale>("terrain.placement.randomScale") ?? "symmetric",
  });
  /** How the next single placement looks: rolled ahead, so the ghost shows what a click places. */
  let next: Look | null = null;
  let lastGround: [number, number, number] | null = null;
  const reroll = () => {
    next = placing ? rollLook(ed.objects.type(placing.id), lookOptions()) : null;
    void showGhost(lastGround);
  };

  /** Pick: the next click on a placed object takes its type (and a unit's owner) as what is placed. */
  let picking = false;
  /** A place one object of a brush fill goes to, and its look where the type has a choice. */
  type Spot = { x: number; y: number; angle: number; variation?: number; scale?: [number, number, number] };
  /** What the random numbers of the next brush fill come from: the same until something was placed, so the preview
   *  keeps its shape while the pointer moves and a click places what the preview showed. */
  let seed = newSeed();

  /** Where Scatter's brush at `pos` places the chosen type, and how each object looks. `before`: what the drag has
   *  placed so far. `dry`: for the preview, nothing is marked as taken. */
  const brushSpots = async (pos: [number, number, number], before: readonly PlacedEntry[], dry: boolean): Promise<Spot[]> => {
    if (!placing) return [];
    const { kind, id } = placing;
    const type = ed.objects.type(id), options = lookOptions(), random = seeded(seed), fitted = respect();
    const shared = await ed.objects.occupancy();
    const occ = dry && fitted ? shared.scratch() : shared;
    const fp = await occ.footprint(kind, id);
    /** One object's look: the same count of random numbers each time, so an object keeps its look whichever others are left out. */
    const look = () => {
      const angle = placeAngle(type, options.randomRotation, random), v = random(), k = random();
      const size = type?.randScale && type.maxScale > type.minScale ? type.minScale + k * (type.maxScale - type.minScale) : null;
      return { angle, variation: type && type.numVar > 1 ? Math.floor(v * type.numVar) : undefined, scale: size === null ? undefined : [size, size, size] as [number, number, number] };
    };
    const spots: Spot[] = [];
    const shape = packed();
    if (shape) {
      const layout = await layoutOf(kind, id, fp), apart = layout.spacing;
      // The centre: the pointer itself for a pathless doodad; else the place the type's own grid gives nearest the
      // pointer (a tree's is the 64 grid, a barrel's lies half a cell off it: World Editor, 2026-11-28).
      const own = layout.free ? null : await ed.objects.placedSpot(kind, id, pos[0], pos[1], placeAngle(type, false));
      const [cx, cy] = own ? [own.x, own.y] : [pos[0], pos[1]];
      // Never two of a type with a footprint on top of each other, whether or not pathing is respected: filling a spot
      // again adds nothing. A pathless doodad collides with nothing: the whole pattern again, as the World Editor.
      const reach = forestReach(forestSize, apart) + apart;
      const near = layout.free ? [] : ed.objects.list().filter((o) => o.id === id && Math.abs(o.position[0] - cx) <= reach && Math.abs(o.position[1] - cy) <= reach)
        .map((o) => ({ x: o.position[0], y: o.position[1] }));
      for (const [dx, dy] of forestPoints(forestSize, shape, apart)) {
        const l = look();
        // A point halfway between two places of the type's grid (a barrel's shifted rows) goes to the one farther
        // from the map's middle, as the editor rounds (-960 to -992, 512 to 544).
        const away = (v: number) => (layout.free ? v : v + Math.sign(v) * 0.01);
        const spot = await ed.objects.placedSpot(kind, id, away(cx + dx), away(cy + dy), l.angle);
        if (!layout.free && near.some((o) => forestOverlaps(o, spot, apart))) continue;
        if (fitted && fp) {
          if (!ed.objects.backdrop(kind, spot.x, spot.y) && !(await occ.fits(kind, id, spot.x, spot.y, spot.angle))) continue;
          await occ.mark(kind, id, spot.x, spot.y, spot.angle);
        }
        near.push(spot);
        spots.push({ ...l, ...spot });
      }
      return spots;
    }
    // A jittered grid over the brush, spaced by the footprint (wider at lower density).
    const spacing = scatterSpacing(fp, w3.settings.get<number>("terrain.placement.scatterDensity") ?? 1);
    const taken = before.map((e) => ({ x: e.position[0], y: e.position[1] }));
    for (const { dx, dy, extra: l } of scatterPoints(size * 128, spacing, random, look)) {
      // Snap to the pathing grid like the World Editor (cell centres for trees; a doodad's own grid, doodadedit.ts).
      const spot = await ed.objects.placedSpot(kind, id, Math.round((pos[0] + dx) / 32) * 32, Math.round((pos[1] + dy) / 32) * 32, l.angle);
      if (fp) {
        if (fitted) {
          if (!ed.objects.backdrop(kind, spot.x, spot.y) && !(await occ.fits(kind, id, spot.x, spot.y, spot.angle))) continue;
          await occ.mark(kind, id, spot.x, spot.y, spot.angle);
        } else if ([...spots, ...taken].some((o) => Math.hypot(o.x - spot.x, o.y - spot.y) < spacing * 0.75)) continue;
      }
      spots.push({ ...l, ...spot });
    }
    return spots;
  };

  /** Scatter's preview: every object a click would place now, at the pointer. One run at a time; a request made
   *  meanwhile runs after it, from where the pointer is then. Nothing while a drag fills (it places as it moves). */
  let brushBusy = false, brushAgain = false;
  const showBrush = async () => {
    if (brushBusy) { brushAgain = true; return; }
    brushBusy = true;
    try {
      do {
        brushAgain = false;
        const g = lastGround, p = placing;
        if (!g || !p || !scatter || picking || drag || isStart()) { ed.objects.setGhosts([]); continue; }
        const spots = await brushSpots(g, [], true).catch(() => [] as Spot[]);
        if (brushAgain) continue;
        const group = p.random?.by === "group" ? { group: p.random.group, position: p.random.position } : undefined;
        ed.objects.setGhosts(spots.map((s) => ({ id: p.id, x: s.x, y: s.y, angle: s.angle, variation: s.variation, scale: s.scale, player: p.kind === "w3u" ? owner : undefined, group, ok: true })));
      } while (brushAgain);
    } finally {
      brushBusy = false;
    }
  };

  /** Ghost preview at the pointer: the latest request wins (fit checks are async). */
  let ghostSeq = 0;
  const showGhost = async (g: [number, number, number] | null) => {
    const seq = ++ghostSeq;
    void showBrush();
    if (!g || !placing || scatter || picking) { ed.objects.setGhost(null); return; }
    const { kind, id, random: spec } = placing;
    const type = ed.objects.type(id);
    // Where a click puts it: a building on its grid, a doodad on its own (turned by quarters if its footprint isn't square).
    const { x, y, angle } = await ed.objects.placedSpot(kind, id, g[0], g[1], next?.angle ?? (type?.fixedRot != null ? deg(type.fixedRot) : deg(DEFAULT_FACING)));
    let ok = true;
    if (respect()) {
      const occ = await ed.objects.occupancy();
      ok = ed.objects.backdrop(kind, x, y) || await occ.fits(kind, id, x, y, angle);
    }
    if (seq !== ghostSeq) return;
    ed.objects.setGhost({ id, x, y, angle, variation: next?.variation, scale: next?.scale, player: kind === "w3u" ? owner : undefined, group: spec?.by === "group" ? { group: spec.group, position: spec.position } : undefined, ok });
  };

  const START = { kind: "w3u", id: "sloc", name: "Start Location" };
  const isStart = () => placing?.id === START.id;

  /** Places the owner's start location, or moves the one it has (same entry, so the file keeps
   *  its order and editor id); one undo step. Snapped to 64 like the game's maps' (730 of 732). */
  const placeStart = (pos: [number, number, number]) => {
    if (owner >= 24) { w3.window.showWarning("Start locations are for players 1–24, not neutral players."); return; }
    const x = Math.round(pos[0] / 64) * 64, y = Math.round(pos[1] / 64) * 64;
    const old = ed.objects.list().find((o) => o.id === START.id && o.player === owner);
    if (old) {
      const before = [...old.position] as [number, number, number], after: [number, number, number] = [x, y, heightAt(ed.terrain, x, y)];
      const set = (p: [number, number, number]) => { const was = structuredClone(old); old.position = [...p]; ed.objects.update([old], [was]); };
      set(after);
      ed.pushEdit({ undo: () => set(before), redo: () => set(after), terrain: false, objects: true });
      return;
    }
    const e = ed.objects.create(START.kind, START.id, { x, y, angle: deg(270), player: owner });
    if (typeof e === "string") { w3.window.showError(e); return; }
    ed.objects.insert([e]);
    ed.pushEdit({ undo: () => ed.objects.remove([e]), redo: () => ed.objects.insert([e]), terrain: false, objects: true, listOps: true });
  };

  /** What a drag has placed so far, and what Recent gets from it. */
  type Stroke = { entries: PlacedEntry[]; placed?: RecentPlaced };
  /** A scatter drag: everything it places is one undo step. `last` is where it last filled the brush. */
  let drag: (Stroke & { last: [number, number, number]; queue: Promise<void> }) | null = null;

  const autoCycle = () => w3.settings.get<boolean>("terrain.placement.autoCycleRandomGroups", true) !== false;

  /** Places the chosen object at `pos`, or (with `stroke`) fills the brush there. */
  const placeAt = async (pos: [number, number, number], stroke?: Stroke) => {
    if (!placing) return;
    if (isStart()) { if (!stroke) placeStart(pos); return; }
    const { kind, id, name, random } = placing;
    const type = ed.objects.type(id);
    // Taken before the waits below: a click places what its ghost showed, even if the pointer moved on meanwhile.
    const look = stroke ? null : next ?? rollLook(type, lookOptions());
    const spots: Spot[] = [];
    if (!stroke) {
      const occ = respect() ? await ed.objects.occupancy() : null;
      const fp = occ ? await occ.footprint(kind, id) : null;
      const { x, y, angle } = await ed.objects.placedSpot(kind, id, pos[0], pos[1], look!.angle);
      if (respect() && fp && !ed.objects.backdrop(kind, x, y) && !(await occ!.fits(kind, id, x, y, angle))) {
        w3.window.showWarning(`No room for ${name} here (its footprint overlaps blocked ground or another object). Turn off "Respect pathing" to place it anyway.`);
        return;
      }
      spots.push({ x, y, angle, variation: look!.variation, scale: [...look!.scale] });
    } else {
      spots.push(...await brushSpots(pos, stroke.entries, false));
      // The next fill, and its preview, look different again.
      seed = newSeed();
      if (!spots.length) return;
    }

    const entries: PlacedEntry[] = [];
    for (const s of spots) {
      const e = ed.objects.create(kind, id, { x: s.x, y: s.y, angle: s.angle, player: kind === "w3u" ? owner : undefined });
      if (typeof e === "string") { w3.window.showError(e); return; }
      if (s.variation !== undefined) e.variation = s.variation;
      if (s.scale) e.scale = [...s.scale];
      if (random) applyRandom(e as unknown as Record<string, unknown>, random);
      entries.push(e);
    }
    ed.objects.insert(entries);
    const placed: RecentPlaced = { kind, id, label: labels.get(id) ?? name, ...(random ? { random } : {}) };
    // A stroke is noted when it ends: a new line in Recent can wrap the toolbar, which moves the view under the pointer.
    if (stroke) { stroke.entries.push(...entries); stroke.placed = placed; }
    else {
      noteRecent(placed);
      ed.pushEdit({ undo: () => ed.objects.remove(entries), redo: () => ed.objects.insert(entries), terrain: false, objects: true, listOps: true });
      // The next one looks different again (when anything is random).
      if (placing?.id === id) reroll();
    }
  };

  // ---- toolbar -----------------------------------------------------------------------
  const hint = h("span.terrain-place-hint");
  const toggle = (label: string, title: string, get: () => boolean, set: (v: boolean) => void) => {
    const box = h("input", { type: "checkbox", checked: get(), onchange: () => { set(box.checked); ed.focus(); } });
    return h("label.terrain-place-opt", { title }, box, ` ${label}`);
  };
  const ownerSel = h("select", { title: "Owner of placed units", onchange: () => { owner = Number(ownerSel.value); keepOwner(); ed.focus(); } },
    ...Array.from({ length: 28 }, (_, i) => h("option", { value: String(i), selected: i === owner }, ownerName(i))));
  const ownerWrap = h("span.terrain-tool-opt", {}, "for ", ownerSel);
  const sizeWrap = h("label.terrain-tool-opt", { title: "Scatter brush radius in tiles" }, "Size ",
    h("input", { type: "range", min: "1", max: "10", value: String(size), oninput: (e: Event) => { size = Number((e.target as HTMLInputElement).value); void showBrush(); },
      onchange: () => { void w3.settings.set("terrain.placement.scatterSize", size); ed.focus(); } }));
  const patternSel = h("select.terrain-place-pattern", { title: "Random: spread loosely over the brush. Packed: the World Editor's multiple placement, as close as the footprints allow (forests); a doodad without pathing is spaced by its model's width and placed again at every press, also on top of what is there; setting terrain.placement.scatterPattern",
    onchange: () => {
      pattern = patternSel.value as typeof pattern;
      void w3.settings.set("terrain.placement.scatterPattern", pattern);
      update();
      void showBrush();
      ed.focus();
    } }, ...PATTERNS.map(([v, label]) => h("option", { value: v, selected: v === pattern }, label)));
  const patternWrap = h("label.terrain-tool-opt", {}, "Pattern ", patternSel);
  // The packed brush's size: a slider as the other brushes', over the World Editor's palette sizes (2, 3, 5, 8).
  const forestValue = h("span.terrain-place-forest-value", {}, String(forestSize));
  const takeForest = () => {
    forestSize = FOREST_STOPS[Number(forestInput.value)] ?? forestSize;
    forestValue.textContent = String(forestSize);
    void showBrush();
  };
  const forestInput = h("input.terrain-place-forest", { type: "range", min: "0", max: String(FOREST_STOPS.length - 1), step: "1", value: String(FOREST_STOPS.findIndex((n) => n === forestSize)),
    oninput: takeForest,
    onchange: () => {
      takeForest();
      void w3.settings.set("terrain.placement.forestSize", forestSize);
      ed.focus();
    } });
  const forestWrap = h("label.terrain-tool-opt", { title: "The packed brush's size, as the World Editor's palette sizes: 2, 3, 5 or 8 (setting terrain.placement.forestSize)" }, "Size ", forestInput, forestValue);
  const densityWrap = h("label.terrain-place-opt", { title: "Scatter density: 100% packs objects as close as their footprints allow (setting terrain.placement.scatterDensity)" }, "Density ",
    h("input", { type: "range", min: "10", max: "100", value: String(Math.round((w3.settings.get<number>("terrain.placement.scatterDensity") ?? 1) * 100)),
      onchange: (e: Event) => { void w3.settings.set("terrain.placement.scatterDensity", Number((e.target as HTMLInputElement).value) / 100).then(showBrush); ed.focus(); } }));
  // Per placement (not Scatter, which always varies): Variation, Random Rotation and Random Scale, as the World
  // Editor's palettes and Tools › Random Doodad Scaling. Settings, so they stay for the next session.
  const variationSel = h("select.terrain-place-variation", { title: "Variation of the placed object: one of the type's, or a random one each time (setting terrain.placement.randomVariation)",
    onchange: () => {
      if (variationSel.value === "random") { chosenVariation = null; void w3.settings.set("terrain.placement.randomVariation", true); }
      else { chosenVariation = Number(variationSel.value); void w3.settings.set("terrain.placement.randomVariation", false); }
      reroll();
      ed.focus();
    } });
  const variationWrap = h("label.terrain-tool-opt", {}, "Variation ", variationSel);
  const rotationWrap = toggle("Random rotation", "Each placed object faces a random way (types with a fixed rotation keep theirs); setting terrain.placement.randomRotation",
    () => w3.settings.get<boolean>("terrain.placement.randomRotation", true) !== false, (v) => { void w3.settings.set("terrain.placement.randomRotation", v).then(reroll); });
  rotationWrap.classList.add("terrain-place-rotation");
  const scaleSel = h("select.terrain-place-scale", { title: "Random Scale within the type's scale range: the same on every axis (symmetric), each axis on its own (asymmetric), only the height (Z) or only the width (XY); setting terrain.placement.randomScale",
    onchange: () => { void w3.settings.set("terrain.placement.randomScale", scaleSel.value).then(reroll); ed.focus(); } },
    ...RANDOM_SCALES.map(([v, label]) => h("option", { value: v, selected: v === lookOptions().randomScale }, label)));
  const scaleWrap = h("label.terrain-tool-opt", {}, "Random scale ", scaleSel);
  // The setting also changes from outside (the API, settings.json): the select follows, and the next look is rolled anew.
  const scaleWatch = w3.settings.onDidChange((key) => {
    if (key !== "terrain.placement.randomScale") return;
    const now = lookOptions().randomScale;
    if (scaleSel.value !== now) { scaleSel.value = now; reroll(); }
  });
  /** The variations of the type being placed (and Random); what was chosen stays while the type does. */
  const fillVariations = () => {
    const n = placing && !isStart() ? ed.objects.type(placing.id)?.numVar ?? 1 : 1;
    variationSel.replaceChildren(h("option", { value: "random" }, "Random"), ...Array.from({ length: n }, (_, i) => h("option", { value: String(i) }, String(i + 1))));
    variationSel.value = chosenVariation !== null && chosenVariation < n ? String(chosenVariation) : lookOptions().randomVariation ? "random" : "0";
    variationWrap.hidden = n <= 1 || scatter;
  };
  const update = () => {
    pickButton.classList.toggle("active", picking);
    pickButton.setAttribute("aria-pressed", String(picking));
    hint.textContent = picking ? "Pick: click a placed object to place more of its type · Esc to stop"
      : !placing ? "Choose what to place: Place…, Random…, Pick or Start location."
      : isStart() ? "Placing the start location: click the ground (moves it if the player has one) · Esc to stop"
      : `Placing ${placing.name} (${placing.id}): click the ground · Esc to stop`;
    ownerWrap.hidden = placing?.kind !== "w3u";
    patternWrap.hidden = !scatter || isStart();
    forestWrap.hidden = !packed() || isStart();
    sizeWrap.hidden = densityWrap.hidden = !scatter || !!packed() || isStart();
    const type = placing && !isStart() ? ed.objects.type(placing.id) : null;
    fillVariations();
    rotationWrap.hidden = !placing || isStart() || scatter || type?.fixedRot != null || !rotatesRandomly(type);
    scaleWrap.hidden = !placing || isStart() || scatter || !(type?.randScale && type.maxScale > type.minScale);
  };
  /** Starts placing another type: its look is rolled anew, a variation chosen for the last one doesn't carry over. */
  const startPlacing = (p: typeof placing) => {
    if (p?.id !== placing?.id || p?.random !== placing?.random) chosenVariation = null;
    placing = p;
    spacing = 128;
    free = false;
    update();
    reroll();
    if (p) void ed.objects.occupancy().then(async (occ) => { const l = await layoutOf(p.kind, p.id, await occ.footprint(p.kind, p.id)); if (placing === p) { ({ spacing, free } = l); void showBrush(); } }).catch(() => { /* a tree's */ });
    seed = newSeed();
    // A destructable's fixed rotation depends on its pathing texture, which is read now: look again.
    if (p) void ed.objects.ready(p.id).then(() => { if (placing === p) { update(); reroll(); } });
  };
  const choose = async () => {
    try {
      const objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE);
      const r = await objects.pick(ed.host, { title: "Place…", kinds: ["w3u", "w3t", "w3b", "w3d"], remember: "place", preview: w3.settings.get<boolean>("terrain.placement.preview3d") === true });
      if (r) { labels.set(r.id, r.label ?? r.name); startPlacing({ kind: r.kind, id: r.id, name: r.name }); }
    } catch (e) {
      w3.window.showError(String((e as Error).message ?? e));
    }
    update();
    ed.focus();
  };
  /** Random Unit, Building or Item, by level or from one of Map Properties' random groups. */
  let lastRandom: RandomSpec | null = null;
  const chooseRandom = async () => {
    try {
      const strings = await mapStrings(w3).catch(() => (v: string) => v);
      // A file that isn't there has no groups; one that can't be read is said, and only Random is offered.
      const info = await readMapDocStrict<{ unitTables?: RandomGroup[] }>(w3, "map/war3map.w3i.json").catch((e) => {
        w3.window.showWarning(`Map Properties couldn't be read, so its random groups aren't offered: ${(e as Error).message ?? e}`);
        return null;
      });
      const groups = (info?.unitTables ?? []).map((g) => ({ ...g, name: strings(g.name) }));
      const objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE);
      const spec = await askRandom(ed.host, groups, lastRandom, (title, kinds) => objects.pick(ed.host, { title, kinds }).then((r) => (r ? { id: r.id, label: r.label ?? r.name } : undefined)));
      if (spec) {
        lastRandom = spec;
        const id = RANDOM_IDS[spec.what];
        startPlacing({ kind: spec.what === "item" ? "w3t" : "w3u", id, name: randomName(spec, groups), random: spec });
      }
    } catch (e) {
      w3.window.showError(String((e as Error).message ?? e));
    }
    ed.focus();
  };
  const recentSel = h("select.terrain-place-recent", { title: "The last objects placed: choose one to place it again",
    onchange: () => { const r = recent[Number(recentSel.value)]; recentSel.value = ""; if (r) void takeRecent(r); ed.focus(); } });
  const fillRecent = () => {
    recentSel.replaceChildren(h("option", { value: "" }, "Recent…"), ...recent.map((r, i) => h("option", { value: String(i) }, r.random ? r.label : `${r.label} (${r.id})`)));
    recentSel.value = "";
    recentSel.disabled = !recent.length;
  };
  const noteRecent = (placed: RecentPlaced) => {
    recent = withRecent(recent, placed);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recent)); } catch { /* not remembered */ }
    fillRecent();
  };
  const takeRecent = async (r: RecentPlaced) => {
    labels.set(r.id, r.label);
    if (r.random) { startPlacing({ kind: r.kind, id: r.id, name: r.label, random: r.random }); return; }
    // A custom object of another map isn't in this one.
    const objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE);
    const name = await objects.name(r.id, [r.kind]).catch(() => undefined);
    if (name === undefined) { void w3.window.showWarning(`${r.label} (${r.id}) isn't an object of this map.`); return; }
    startPlacing({ kind: r.kind, id: r.id, name });
  };

  /** Pick on or off: while on, the previews are away and a click takes an object's type. */
  const setPicking = (on: boolean) => {
    picking = on;
    if (on) ed.setBrush(null);
    update();
    void showGhost(on ? null : lastGround);
  };
  const pickButton = h("button.terrain-place-pick", { title: "Pick from the map: click a placed object to place more of its type, a unit's for its owner (as Select In Tool Palette does for the selection)",
    onclick: () => { setPicking(!picking); ed.focus(); } }, "Pick");
  const select = async (what: { kind: string; id: string; player?: number }) => {
    if (what.id === START.id) startPlacing(START);
    else if (/^[uib]DNR$/.test(what.id)) {
      // A random object chosen from the map: random again, of any level (Random… sets the rest).
      const spec: RandomSpec = { what: what.id === "iDNR" ? "item" : what.id === "bDNR" ? "building" : "unit", by: "level", level: -1 };
      startPlacing({ kind: spec.what === "item" ? "w3t" : "w3u", id: what.id, name: randomName(spec), random: spec });
    } else {
      const objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE);
      startPlacing({ kind: what.kind, id: what.id, name: await objects.name(what.id, [what.kind]).catch(() => undefined) ?? what.id });
    }
    if (what.kind === "w3u" && typeof what.player === "number" && what.player >= 0 && what.player < 28) { owner = what.player; ownerSel.value = String(owner); keepOwner(); }
    picking = false;
    update();
    void showGhost(null);
    return true;
  };
  const toolbar = h("div.terrain-group-tools", {},
    h("button", { title: "Choose a unit, item, doodad or destructable", onclick: () => void choose() }, "Place…"),
    h("button.terrain-place-random", { title: "Place a Random Unit, Random Building or Random Item: chosen when the game starts, by level or from a random group of Map Properties",
      onclick: () => void chooseRandom() }, "Random…"),
    pickButton,
    h("button", { title: "Place or move a player's start location; saving adds, moves or removes the map's players to match",
      onclick: () => { startPlacing(START); ed.focus(); } }, "Start location"),
    recentSel, hint, ownerWrap, variationWrap, rotationWrap, scaleWrap,
    toggle("Scatter", "Click or drag to fill the brush with this object, spaced by its footprint, with random variation, facing and scale",
      () => scatter, (v) => { scatter = v; void w3.settings.set("terrain.placement.scatter", v); update(); void showGhost(lastGround); }),
    patternWrap, forestWrap, sizeWrap, densityWrap,
    toggle("Auto cycle random groups", "Every 3 seconds the units and items from a random group are drawn as a random line of the group (maybe the same again), as the World Editor does; setting terrain.placement.autoCycleRandomGroups",
      () => autoCycle(), (v) => void w3.settings.set("terrain.placement.autoCycleRandomGroups", v)),
    toggle("Respect pathing", "Only place where the object's footprint is free (no cliffs, deep water or other objects); setting terrain.placement.respectPathing",
      () => respect(), (v) => void w3.settings.set("terrain.placement.respectPathing", v)),
  );
  fillRecent();
  update();

  return {
    toolbar,
    select,
    paletteCommand(c) {
      if (!("player" in c)) return false;
      owner = c.player; ownerSel.value = String(owner); keepOwner();
      void showGhost(lastGround);
      return true;
    },
    // What is placed changed (also by an undo, or another tab): the brush's preview shows what fits now.
    changed(what) { if (what.objects || what.terrain) void showBrush(); },
    dispose() { scaleWatch.dispose(); },
    // No activate: opening the tab asks nothing (the object browser lay over the view and this toolbar); Place… and
    // the hint are there.
    deactivate() { lastGround = null; picking = false; update(); ed.setBrush(null); void showGhost(null); },
    pointerDown(p) {
      if (picking) {
        // The click is the pick's whether or not it hit: nothing is selected, and a miss leaves Pick on.
        const hit = ed.objects.at(p.event);
        if (hit) { ed.setBrush(null); void select(hit); }
        return true;
      }
      if (!ed.editable || !placing || !p.ground) return false;
      if (!scatter || isStart()) { void placeAt(p.ground); return true; }
      const d: NonNullable<typeof drag> = { entries: [], last: p.ground, queue: Promise.resolve() };
      d.queue = placeAt(p.ground, d);
      drag = d;
      void showBrush();
      return true;
    },
    pointerMove(p) {
      lastGround = p.ground ?? null;
      if (picking) {
        // A ring round what a click would take.
        const hit = ed.objects.at(p.event);
        ed.setBrush(hit ? { x: hit.x, y: hit.y, r: 64, rgb: [255, 217, 51] } : null);
        return;
      }
      const shape = packed(), centre = shape && p.ground ? centreOf(p.ground[0], p.ground[1]) : null;
      ed.setBrush(scatter && placing && !picking && !isStart() && p.ground
        ? { x: centre?.[0] ?? p.ground[0], y: centre?.[1] ?? p.ground[1], r: shape ? forestReach(forestSize, spacing) : size * 128, rgb: [140, 230, 140], square: shape === "square" }
        : null);
      void showGhost(p.ground);
      const d = drag;
      // Fills again once the pointer moved half a brush radius; the packed brush whenever its centre moves.
      const moved = (g: [number, number, number], from: [number, number, number]) => shape
        ? centreOf(g[0], g[1]).some((v, i) => v !== centreOf(from[0], from[1])[i])
        : Math.hypot(g[0] - from[0], g[1] - from[1]) >= size * 64;
      if (p.down && d && p.ground && moved(p.ground, d.last)) {
        const g = p.ground;
        d.last = g;
        d.queue = d.queue.then(() => placeAt(g, d));
      }
    },
    pointerUp() {
      const d = drag;
      drag = null;
      if (!d) return;
      void d.queue.then(() => {
        if (!d.entries.length) { if (placing) w3.window.showWarning(`No free room for ${placing.name} under the brush.`); void showBrush(); return; }
        if (d.placed) noteRecent(d.placed);
        const entries = d.entries;
        ed.pushEdit({ undo: () => ed.objects.remove(entries), redo: () => ed.objects.insert(entries), terrain: false, objects: true, listOps: true });
        void showBrush();
      });
    },
    pointerLeave() { lastGround = null; ed.setBrush(null); void showGhost(null); },
    // Escape (the view's Cancel) stops placing.
    cancel() {
      if (picking) { setPicking(false); return true; }
      if (!placing) return false;
      placing = null; update(); void showGhost(null);
      return true;
    },
  };
}
