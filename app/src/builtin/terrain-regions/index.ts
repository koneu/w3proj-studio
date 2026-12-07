// Region Editor: regions (war3map.w3r, "rects" in triggers) as a tool group
// of the terrain editor (service "w3.terrain"). Drag on empty ground to
// create one, inside one to move it, at an edge or corner to resize it.
// The file goes through the format engine ("regions" definition).

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { TERRAIN_SERVICE, TRIGGERS_SERVICE, type TerrainEditorHandle, type TerrainService, type TerrainToolGroupInstance, type TriggersService } from "../../extensions/services";
import { parseIni, parseSlk } from "../../lib/formats/text";
import { weatherName } from "../../lib/terrain/weather";
import { BoxPicture, texel } from "../../lib/terrain/overlaypicture";
import { moveInList, stepInList, type ListCommand } from "../../lib/terrain/objectlist";
import { renameInTriggers, SavedNames } from "../../lib/triggers/renamed";
import { jsonPathOf, readMapDoc, requireMap, terrainFacts } from "../../lib/formats/mapdoc";
import { MCP_EDITS_SERVICE, type McpEditsService } from "../../extensions/services";
import { h } from "../../workbench/dom";
import { NO_WEATHER as NONE, resolveWeather } from "../../lib/terrain/atmosphere";
import { nextRegionIndex, regionBoxProblem, regionEdgeOnGrid, regionsOnGrid, shiftInside, typedRegionEdge } from "../../lib/terrain/regions";
import { worldRect } from "../../lib/terrain/resize";
import { loadIdLayout, type IdLayout } from "../../lib/terrain/creationids";
import { openAreaTest } from "../../lib/terrain/openarea";
import { keptUntilGameReload } from "../../lib/modecache";
import { notOpenText } from "../../lib/terrain/openset";

const FILE = "map/war3map.w3r";
/** Regions snap to this grid (World Editor default). */
const GRID = 32;

interface Region {
  left: number;
  bottom: number;
  right: number;
  top: number;
  name: string;
  index: number;
  weather: string;
  sound: string;
  color: { blue: number; green: number; red: number; alpha: number };
  trailer?: number[];
}
interface RegionsDoc { format?: string; version: number; regions: Region[] }

/** Colours for new regions (cycled). */
const PALETTE: [number, number, number][] = [[255, 128, 128], [128, 192, 255], [128, 255, 128], [255, 224, 128], [224, 128, 255], [128, 255, 224]];
const NO_WEATHER = "0x00000000";

/** One edit of the map's regions. */
async function editRegions(w3: W3Api, title: string, change: (doc: RegionsDoc) => void) {
  const { root } = requireMap(w3);
  const path = jsonPathOf(w3, "war3map.w3r");
  const edits = await w3.services.get<McpEditsService>(MCP_EDITS_SERVICE);
  return edits.edit(title, async (read) => {
    const text = await read(path);
    const doc: RegionsDoc = text === null ? { format: "w3proj.regions/1", version: 5, regions: [] } : JSON.parse(text);
    change(doc);
    // Every region on the grid, as the World Editor's open puts them and its save writes them (regionEdgeOnGrid).
    doc.regions = regionsOnGrid(doc.regions) ?? doc.regions;
    return [{ path, text: await w3.backend.invoke<string>("codec_canonicalize", { root, path, text: JSON.stringify(doc) }) }];
  });
}

export function activate(w3: W3Api, ctx: ExtensionContext) {
  ctx.subscriptions.push(
    w3.mcp.registerTool("add_region", async ({ name, left, bottom, right, top }) => {
      if (typeof name !== "string" || !name.trim()) throw new Error("add_region needs a name.");
      // Inside the map as the terrain file has it (no terrain file: nothing to hold it to); a terrain file that can't be read refuses.
      const facts = await terrainFacts(w3);
      // On the region grid (regionEdgeOnGrid) before the checks: where the World Editor puts the edges.
      const box = { left, bottom, right, top } as Record<"left" | "bottom" | "right" | "top", unknown>;
      for (const k of ["left", "bottom", "right", "top"] as const) if (typeof box[k] === "number") box[k] = regionEdgeOnGrid(box[k] as number);
      const problem = regionBoxProblem(box, facts && worldRect(facts));
      if (problem) throw new Error(`Not added: ${problem}`);
      // A partial load (Open Subterrains…): a region belongs to the subterrain of its minimum corner, which must be open.
      const open = await openAreaTest(w3);
      if (open && !open(box.left as number, box.bottom as number)) throw new Error(notOpenText("Not added: its south-west corner at", box.left as number, box.bottom as number));
      // A split terrain's ranges: the subterrain holding the minimum corner numbers it.
      const idLayout = await loadIdLayout(w3);
      await editRegions(w3, `Add region ${name}`, (doc) => {
        if (doc.regions.some((r) => r.name.toLowerCase() === name.trim().toLowerCase())) throw new Error(`There's already a region "${name}".`);
        const index = nextRegionIndex(doc.regions, idLayout, [box.left as number, box.bottom as number]);
        if (typeof index !== "number") throw new Error(`Not added: ${index.refused}`);
        const [red, green, blue] = PALETTE[doc.regions.length % PALETTE.length];
        doc.regions.push({
          left: box.left as number, bottom: box.bottom as number, right: box.right as number, top: box.top as number, name: name.trim(),
          index, weather: NO_WEATHER, sound: "",
          color: { red, green, blue, alpha: 255 }, ...(doc.version >= 7 ? { trailer: [0, 0] } : {}),
        });
      });
      return `Added the region ${name.trim()}.`;
    }),
    w3.mcp.registerTool("remove_region", async ({ name }) => {
      await editRegions(w3, `Remove region ${String(name)}`, (doc) => {
        const at = doc.regions.findIndex((r) => r.name.toLowerCase() === String(name).toLowerCase());
        if (at < 0) throw new Error(`There's no region "${String(name)}".`);
        doc.regions.splice(at, 1);
      });
      return `Removed the region ${String(name)}. list_problems shows triggers still using it.`;
    }),
  );
  ctx.subscriptions.push(w3.mcp.registerTool("set_weather", async ({ region, effect }) => {
    requireMap(w3);
    if (region !== undefined && (typeof region !== "string" || !region.trim())) throw new Error("region must be a region's name, or left out for the map's global weather.");
    if (typeof effect !== "string") throw new Error("effect must be a weather effect's id or name, or \"none\".");
    const list = await weatherList(w3);
    if (!list.length) throw new Error("The game's weather list (TerrainArt\\Weather.slk) can't be read.");
    const id = resolveWeather(effect, list);
    const label = id === NONE ? "no weather" : `${list.find(([i]) => i === id)?.[1] ?? id} (${id})`;
    if (region === undefined) {
      const { root } = requireMap(w3);
      const path = jsonPathOf(w3, "war3map.w3i");
      const edits = await w3.services.get<McpEditsService>(MCP_EDITS_SERVICE);
      const changed = await edits.edit(`Set the map's weather to ${label}`, async (read) => {
        const text = await read(path);
        if (text === null) throw new Error("This map has no readable war3map.w3i.");
        const doc = JSON.parse(text);
        if (typeof doc.version === "number" && doc.version < 25) throw new Error(`This map's format (v${doc.version}) has no weather setting.`);
        doc.weather = id;
        return [{ path, text: await w3.backend.invoke<string>("codec_canonicalize", { root, path, text: JSON.stringify(doc) }) }];
      });
      return changed ? `The map's global weather is now ${label}.` : `The map's global weather was already ${label}.`;
    }
    const changed = await editRegions(w3, `Set weather of region ${region} to ${label}`, (doc) => {
      const r = doc.regions.find((x) => x.name.toLowerCase() === region.trim().toLowerCase());
      if (!r) throw new Error(`There's no region "${region}". Regions: ${doc.regions.map((x) => x.name).join(", ") || "(none)"}.`);
      r.weather = id;
    });
    return changed ? `The weather of region ${region} is now ${label}.` : `The weather of region ${region} was already ${label}.`;
  }));
  ctx.subscriptions.push(w3.mcp.registerTool("list_regions", async () => {
    requireMap(w3);
    const file = await readMapDoc<{ regions: { name: string; left: number; bottom: number; right: number; top: number; weather: string; sound: string }[] }>(w3, "map/war3map.w3r.json");
    return (file?.regions ?? []).map(({ name, left, bottom, right, top, weather, sound }) => ({
      name, left, bottom, right, top, ...(weather !== "0x00000000" ? { weather } : {}), ...(sound ? { sound } : {}),
    }));
  }));
  void w3.services.get<TerrainService>(TERRAIN_SERVICE).then((s) => {
    ctx.subscriptions.push(s.registerToolGroup({ id: "regions", title: "Regions", order: 25, create: (ed) => regionEditor(w3, ed) }));
  });
}

/** Weather effects: id → display name. */
const weatherList = keptUntilGameReload((w3: W3Api) => (async () => {
  const rows = parseSlk(await w3.game.readText("TerrainArt\\Weather.slk"));
  const strings = new Map<string, string>();
  for (const sec of parseIni(await w3.game.readText("UI\\WorldEditStrings.txt").catch(() => "")).values()) {
    for (const [k, v] of sec) strings.set(k.toUpperCase(), v);
  }
  return rows.filter((r) => r.effectID).map((r) => [r.effectID, weatherName(r.name, r.effectID, strings)] as [string, string]);
})().catch(() => []));

function regionEditor(w3: W3Api, ed: TerrainEditorHandle): TerrainToolGroupInstance {
  const t = ed.terrain;
  const W = (t.width - 1) * 4, H = (t.height - 1) * 4;
  let doc: RegionsDoc = { version: 5, regions: [] };
  /** Kept as map/war3map.w3r.json (else the raw file, through the backend). */
  let asJson = true, unsaved = false, active = false;
  let selected: Region | null = null;
  /** Further regions selected with Shift or Ctrl (by index): colour, weather, sound, moving and Delete work on all. */
  let extra = new Set<number>();
  /** Every selected region, the one clicked last first. */
  const selection = (): Region[] => selected ? [selected, ...doc.regions.filter((r) => r !== selected && extra.has(r.index))] : [];

  /** The names as saved, for the gg_rct_ references in the triggers of regions renamed since. */
  const names = new SavedNames<Region>();
  /** The Trigger Editor's service, for following renames at once (TriggersService.followRenames). */
  let triggerService: TriggersService | null = null;
  void w3.services.get<TriggersService>(TRIGGERS_SERVICE).then((s) => { triggerService = s; }, () => {});
  /** What the open Trigger Editor follows of one edit (by object, not name): its undo and redo go with the edit's. */
  const follow = (before: Region[], after: Region[]) => {
    const f = names.follow(before, after);
    const handle = f.pairs.length && triggerService ? triggerService.followRenames("rct", f.pairs, "Rename regions in triggers") : null;
    if (!handle) return null;
    f.took();
    return { undo: () => { handle.undo(); f.undo(); }, redo: () => { handle.redo(); f.redo(); } };
  };
  /** A split terrain's subterrains and id ranges, for a new region's number (null: a flat project; undefined: not read,
   *  or terrain.json couldn't be: then no region is drawn rather than numbered as in a flat project). */
  let idLayout: IdLayout | null | undefined;
  /** A partial load (Open Subterrains…): whether a point lies in an open subterrain (null: everything is open;
   *  undefined: not told, then no region is drawn). */
  let openTest: ((x: number, y: number) => boolean) | null | undefined;
  const read = async () => {
    const files = new Set(w3.workspace.files().map((f) => f.path.toLowerCase()));
    const root = w3.workspace.project()?.root;
    idLayout = undefined;
    idLayout = await loadIdLayout(w3);
    openTest = undefined;
    openTest = await openAreaTest(w3).catch(() => undefined);
    if (files.has(`${FILE}.json`)) doc = JSON.parse(await w3.workspace.readText(`${FILE}.json`));
    else if (files.has(FILE) && root) { doc = JSON.parse(await w3.backend.invoke<string>("codec_decode", { root, path: FILE })); asJson = false; }
    doc.regions ??= [];
    // On the grid as the World Editor's open puts them (regionEdgeOnGrid); the file changes with the next save of the
    // regions, as the editor's save writes them.
    doc.regions = regionsOnGrid(doc.regions) ?? doc.regions;
    names.saved(doc.regions);
    // Hot exit: the unsaved regions this editor is restored from, in place of the file's.
    const kept = ed.restored?.("regions");
    if (kept && !restoredOnce) {
      doc = JSON.parse(kept) as typeof doc;
      restoredOnce = unsaved = true;
    }
  };
  let restoredOnce = false;
  const load = read().catch((e) => w3.window.showError(`Regions: ${(e as Error).message ?? e}`));
  /** The map's sounds (war3map.w3s), offered for the ambient sound. */
  const soundList = h("datalist", { id: `terrain-region-sounds-${Math.random().toString(36).slice(2)}` });
  void (async () => {
    const files = new Set(w3.workspace.files().map((f) => f.path.toLowerCase()));
    const root = w3.workspace.project()?.root;
    const sounds = "map/war3map.w3s";
    const text = files.has(`${sounds}.json`) ? await w3.workspace.readText(`${sounds}.json`)
      : files.has(sounds) && root ? await w3.backend.invoke<string>("codec_decode", { root, path: sounds }) : null;
    const names: string[] = text ? (JSON.parse(text).sounds ?? []).map((x: { name: string }) => x.name) : [];
    soundList.replaceChildren(...names.sort().map((n) => h("option", { value: n })));
  })().catch(() => {});

  // ---- overlay -----------------------------------------------------------------------
  const cellRange = (r: Region) => [
    Math.max(0, Math.round((r.left - t.offsetX) / GRID)), Math.min(W, Math.round((r.right - t.offsetX) / GRID)),
    Math.max(0, Math.round((r.bottom - t.offsetY) / GRID)), Math.min(H, Math.round((r.top - t.offsetY) / GRID)),
  ];
  /** A region being drawn (not yet in the list). */
  let draft: Region | null = null;
  /** The regions as drawn on the ground; null while the tab isn't shown. */
  let picture: BoxPicture | null = null;
  const render = () => {
    if (!active) return;
    // Larger regions first, so small ones stay visible on top.
    const list = [...doc.regions, ...(draft ? [draft] : [])].sort((a, b) => (b.right - b.left) * (b.top - b.bottom) - (a.right - a.left) * (a.top - a.bottom));
    picture ??= new BoxPicture(W, H);
    const changed = picture.draw(list.map((r) => {
      const [x0, x1, y0, y1] = cellRange(r);
      const sel = r === selected || r === draft;
      const c = r.color;
      return { x0, x1, y0, y1, fill: texel(c.red, c.green, c.blue, sel ? 110 : 60), edge: sel ? texel(255, 255, 255, 240) : texel(c.red, c.green, c.blue, 230) };
    }));
    ed.setGroundOverlay(picture.rgba, W, H, changed);
    ed.setLabels(doc.regions.map((r) => ({ x: (r.left + r.right) / 2, y: (r.bottom + r.top) / 2, text: r.name })));
    count.textContent = `${doc.regions.length} regions`;
  };

  // ---- undo --------------------------------------------------------------------------
  const commit = (before: Region[], after: Region[], select: Region | null, others: Iterable<number> = []) => {
    const keep = new Set(others);
    const set = (v: Region[], sel: Region | null) => {
      doc.regions = v;
      selected = sel;
      extra = new Set(sel ? v.filter((r) => r !== sel && keep.has(r.index)).map((r) => r.index) : []);
      unsaved = true;
      renderPanel();
      render();
    };
    set(after, select);
    // An open Trigger Editor takes renamed regions' gg_rct_ names at once, and back with undo.
    const triggers = follow(before, after);
    const selName = select?.index;
    const pick = (v: Region[]) => v.find((r) => r.index === selName) ?? null;
    ed.pushEdit({
      undo: () => { set(before, pick(before)); triggers?.undo(); },
      redo: () => { set(after, pick(after)); triggers?.redo(); },
      terrain: false, objects: false,
    });
  };
  /** Changes one region (by copy) as an undo step. */
  const update = (r: Region, change: Partial<Region>) => updateAll([r], () => change);
  /** Changes several regions (by copy) as one undo step; the selection stays on them. */
  const updateAll = (list: Region[], change: (r: Region) => Partial<Region>) => {
    const before = doc.regions;
    const copies = new Map(list.map((r) => [r, names.copy(r, { ...structuredClone(r), ...change(r) })]));
    const after = before.map((x) => copies.get(x) ?? x);
    const primary = selected && copies.get(selected) ? copies.get(selected)! : copies.get(list[0]) ?? null;
    commit(before, after, primary, list.map((r) => r.index));
  };

  // ---- pointer -----------------------------------------------------------------------
  const snap = (v: number) => Math.round(v / GRID) * GRID;
  const hit = (x: number, y: number) =>
    doc.regions.filter((r) => x >= r.left && x <= r.right && y >= r.bottom && y <= r.top)
      .sort((a, b) => (a.right - a.left) * (a.top - a.bottom) - (b.right - b.left) * (b.top - b.bottom))[0] ?? null;
  /** Which edges of `r` a point grabs (within a few cells of them). */
  const edges = (r: Region, x: number, y: number) => {
    const m = Math.max(GRID, Math.min(96, (r.right - r.left) / 4, (r.top - r.bottom) / 4));
    return { l: x - r.left < m, r: r.right - x < m, b: y - r.bottom < m, t: r.top - y < m };
  };
  /** `origs`: every region a move takes along, as it was. */
  let drag: { kind: "new" | "move" | "resize"; start: [number, number]; orig: Region; grab: ReturnType<typeof edges>; moved: boolean; origs: Map<Region, Region> } | null = null;

  // ---- toolbar -----------------------------------------------------------------------
  const count = h("span.muted");
  const hover = h("span.terrain-place-hint");
  const jump = h("select", { title: "Go to a region", onchange: () => {
    const r = doc.regions.find((x) => String(x.index) === jump.value);
    if (r) { selected = r; ed.lookAt((r.left + r.right) / 2, (r.bottom + r.top) / 2); renderPanel(); render(); }
    jump.value = "";
  } });
  const panel = h("div.terrain-region-panel");
  const renderPanel = () => {
    jump.replaceChildren(h("option", { value: "" }, "Go to region…"),
      ...[...doc.regions].sort((a, b) => a.name.localeCompare(b.name)).map((r) => h("option", { value: String(r.index) }, r.name)));
    const r = selected;
    if (!r) { panel.replaceChildren(h("span.muted", {}, "Drag on the map to draw a region · click one to select it · Shift+click adds one · drag inside to move, at an edge to resize · Del deletes")); return; }
    const all = selection(), many = all.length > 1;
    // Colour, weather and sound: what the first shows, set on every selected region (one undo step).
    const same = <T>(get: (x: Region) => T) => all.every((x) => get(x) === get(r));
    const hex = `#${[r.color.red, r.color.green, r.color.blue].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
    const color = h("input", { type: "color", value: hex, title: many ? `Colour in the editor, for all ${all.length}` : "Colour in the editor", onchange: () => {
      const v = color.value;
      updateAll(all, (x) => ({ color: { ...x.color, red: parseInt(v.slice(1, 3), 16), green: parseInt(v.slice(3, 5), 16), blue: parseInt(v.slice(5, 7), 16) } }));
    } });
    const mixed = h("option", { value: "", disabled: true, selected: true }, "(different weather)");
    const weather = h("select", { title: many ? `Weather effect, for all ${all.length}` : "Weather effect", onchange: () => { if (weather.value) updateAll(all, () => ({ weather: weather.value })); } },
      ...(same((x) => x.weather) ? [] : [mixed]), h("option", { value: NO_WEATHER, selected: same((x) => x.weather) && r.weather === NO_WEATHER }, "No weather"));
    void weatherList(w3).then((list) => weather.append(...list.map(([id, label]) => h("option", { value: id, selected: same((x) => x.weather) && id === r.weather }, `${label} (${id})`))));
    const sound = h("input.terrain-region-sound", { type: "text", value: same((x) => x.sound) ? r.sound : "", placeholder: same((x) => x.sound) ? "ambient sound (variable)" : "(different sounds)", list: soundList.id,
      title: "Ambient sound: a sound variable name (from the map's sounds), empty for none", onchange: () => updateAll(all, () => ({ sound: sound.value.trim() })) });
    const remove = h("button", { title: many ? `Delete these ${all.length} regions (Del)` : "Delete this region (Del)", onclick: () => deleteSelected() }, "Delete");
    if (many) {
      panel.replaceChildren(h("span.terrain-region-count", {}, `${all.length} regions`), color, weather, sound, remove);
      return;
    }
    const name = h("input.terrain-region-name", { type: "text", value: r.name, title: "Name (triggers use gg_rct_<name>)", onchange: () => {
      const v = name.value.trim();
      if (v && v !== r.name) update(r, { name: v });
    } });
    // The bounds as numbers (world units): a value that leaves the region with no size, or that war3map.w3r can't hold,
    // is refused with a word (typedRegionEdge); the field stays marked with it.
    const bound = (key: "left" | "right" | "bottom" | "top", label: string) => {
      const input = h(`input.terrain-region-bound.terrain-region-${key}`, { type: "number", step: String(GRID), value: String(r[key]), title: `${label} edge (world units)` });
      input.addEventListener("change", () => {
        const t = typedRegionEdge(r, key, input.value, worldRect(ed.terrain));
        if (t && "refused" in t) {
          input.classList.add("invalid");
          input.title = t.refused;
          w3.window.showWarning(`Not changed: ${t.refused}`);
          return;
        }
        if (t) update(r, t.change);
        // A value that lands on the grid line the edge is on already: the field shows that line again.
        else input.value = String(r[key]);
      });
      return h("label.terrain-region-boundrow", {}, h("span.muted", {}, `${label} `), input);
    };
    panel.replaceChildren(name, color, weather, sound,
      bound("left", "Left"), bound("right", "Right"), bound("bottom", "Bottom"), bound("top", "Top"),
      h("span.muted", {}, `${Math.round(r.right - r.left)} × ${Math.round(r.top - r.bottom)}`), remove);
  };
  const deleteSelected = () => {
    const gone = new Set(selection());
    if (!gone.size) return;
    commit(doc.regions, doc.regions.filter((x) => !gone.has(x)), null);
  };
  /** The region list in the map's order (lib/terrain/objectlist.ts): Select Next / Previous selects and shows one, Move
   *  Up / Down changes the selected one's place (one undo step; the order war3map.w3r keeps). */
  const listCommand = (cmd: ListCommand): string | null => {
    if (!doc.regions.length) return "The map has no regions.";
    if (cmd === "next" || cmd === "previous") {
      const r = stepInList(doc.regions, selected, cmd === "next" ? 1 : -1)!;
      selected = r;
      extra = new Set();
      ed.lookAt((r.left + r.right) / 2, (r.bottom + r.top) / 2);
      renderPanel();
      render();
      return null;
    }
    if (!ed.editable) return "This map can't be changed here.";
    if (!selected) return "Select a region first.";
    const moved = moveInList(doc.regions, selected, cmd === "up" ? -1 : 1);
    if (!moved) return `${selected.name} is already ${cmd === "up" ? "first" : "last"} in the list.`;
    commit(doc.regions, moved, selected);
    return null;
  };
  const toolbar = h("div.terrain-group-tools", {}, jump, count, hover, panel, soundList);

  return {
    toolbar,
    activate() { active = true; void load.then(() => { renderPanel(); render(); }); },
    deactivate() { active = false; drag = null; draft = null; picture = null; ed.setGroundOverlay(null); ed.setLabels(null); ed.host.style.cursor = ""; },
    // What the Regions layer draws: the regions as edited here, saved or not.
    async regionObjects() { await load; return doc.regions; },
    pointerDown(p) {
      if (!ed.editable || !p.ground) return false;
      const [x, y] = p.ground;
      const r = hit(x, y);
      const adding = p.event.shiftKey || p.event.ctrlKey || p.event.metaKey;
      if (r && adding) {
        // Shift/Ctrl+click: adds the region to the selection, or takes it out.
        const all = selection();
        if (all.includes(r)) {
          const rest = all.filter((x) => x !== r);
          selected = rest[0] ?? null;
          extra = new Set(rest.slice(1).map((x) => x.index));
        } else {
          if (selected) extra.add(selected.index);
          selected = r;
        }
        renderPanel();
        render();
        return true;
      }
      if (r) {
        const together = selection().includes(r) && selection().length > 1;
        if (!together) extra = new Set();
        selected = r;
        const grab = edges(r, x, y);
        // Inside one of several selected regions, a drag moves them all.
        const kind = !together && (grab.l || grab.r || grab.b || grab.t) ? "resize" : "move";
        drag = { kind, start: [x, y], orig: structuredClone(r), grab, moved: false, origs: new Map(selection().map((s) => [s, structuredClone(s)])) };
      } else if (adding) {
        return false;
      } else {
        selected = null;
        extra = new Set();
        const index = nextRegionIndex(doc.regions);
        if (typeof index !== "number") {
          w3.window.showWarning(`No region drawn: ${index.refused}`);
          renderPanel();
          render();
          return true;
        }
        const [c0, c1, c2] = PALETTE[doc.regions.length % PALETTE.length];
        draft = {
          left: snap(x), right: snap(x), bottom: snap(y), top: snap(y), name: "", index, weather: NO_WEATHER, sound: "",
          color: { red: c0, green: c1, blue: c2, alpha: 255 }, ...(doc.version >= 7 ? { trailer: [0, 0] } : {}),
        };
        drag = { kind: "new", start: [x, y], orig: draft, grab: { l: false, r: false, b: false, t: false }, moved: false, origs: new Map() };
      }
      renderPanel();
      render();
      return true;
    },
    pointerMove(p) {
      if (!p.ground) return;
      const [x, y] = p.ground;
      if (!p.down || !drag) {
        const r = hit(x, y);
        hover.textContent = r ? r.name : "";
        const g = r && r === selected ? edges(r, x, y) : null;
        ed.host.style.cursor = g ? ((g.l || g.r) && (g.b || g.t) ? "move" : g.l || g.r ? "ew-resize" : g.b || g.t ? "ns-resize" : "grab") : r ? "pointer" : "crosshair";
        return;
      }
      drag.moved = true;
      const o = drag.orig;
      if (drag.kind === "new") {
        const [sx, sy] = drag.start;
        Object.assign(draft!, { left: snap(Math.min(sx, x)), right: snap(Math.max(sx, x)), bottom: snap(Math.min(sy, y)), top: snap(Math.max(sy, y)) });
      } else if (drag.kind === "move") {
        // Held inside the map, as the World Editor stops a region at its edge (shiftInside).
        const [dx, dy] = shiftInside([...drag.origs.values()], snap(x - drag.start[0]), snap(y - drag.start[1]), worldRect(ed.terrain));
        for (const [r, b] of drag.origs) Object.assign(r, { left: b.left + dx, right: b.right + dx, bottom: b.bottom + dy, top: b.top + dy });
      } else {
        const g = drag.grab, r = selected!;
        if (g.l) r.left = Math.min(snap(x), o.right - GRID);
        if (g.r) r.right = Math.max(snap(x), o.left + GRID);
        if (g.b) r.bottom = Math.min(snap(y), o.top - GRID);
        if (g.t) r.top = Math.max(snap(y), o.bottom + GRID);
      }
      render();
    },
    pointerUp() {
      const d = drag;
      drag = null;
      if (!d) return;
      if (d.kind === "new") {
        const r = draft!;
        draft = null;
        if (r.right - r.left >= GRID && r.top - r.bottom >= GRID) {
          // Numbered now its minimum corner is known: in a split terrain that corner's subterrain gives the number.
          const index = idLayout === undefined ? { refused: "the split terrain's map/terrain/terrain.json couldn't be read." }
            : openTest === undefined ? { refused: "which subterrains are open can't be told (Open Subterrains… says why)." }
            : openTest && !openTest(r.left, r.bottom) ? { refused: notOpenText("its south-west corner at", r.left, r.bottom) }
            : nextRegionIndex(doc.regions, idLayout, [r.left, r.bottom]);
          if (typeof index !== "number") {
            w3.window.showWarning(`No region drawn: ${index.refused}`);
            render();
            return;
          }
          r.index = index;
          r.name = `Region ${String(r.index).padStart(3, "0")}`;
          commit(doc.regions, [...doc.regions, r], r);
        } else render();
        return;
      }
      if (!d.moved || !selected) { renderPanel(); render(); return; }
      // The live edit becomes one undo step: restore, then apply as an update (of every region moved along).
      const box = (r: Region) => ({ left: r.left, right: r.right, bottom: r.bottom, top: r.top });
      const moved = d.kind === "move" ? [...d.origs.keys()] : [selected];
      const now = new Map(moved.map((r) => [r, box(r)]));
      for (const r of moved) Object.assign(r, box(d.kind === "move" ? d.origs.get(r)! : d.orig));
      updateAll(moved, (r) => now.get(r)!);
    },
    pointerLeave() { hover.textContent = ""; ed.host.style.cursor = ""; },
    // Delete, Escape and the list keys come as the view's commands (their keys are bindings: Delete and Backspace,
    // Escape, Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+Page Up and Down by default).
    deleteSelection() {
      if (!selected) return false;
      deleteSelected();
      return true;
    },
    cancel() {
      if (!selected) return false;
      selected = null; extra = new Set(); renderPanel(); render();
      return true;
    },
    listCommand,
    // The Object Manager's entries: the region selected and shown, then renamed or deleted as with the panel's name
    // field and Delete button.
    async itemAction(name, action, to) {
      await load;
      const r = doc.regions.find((x) => x.name === name) ?? doc.regions.find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (!r) return `There's no region "${name}" (it may have been renamed or deleted since).`;
      selected = r;
      extra = new Set();
      ed.lookAt((r.left + r.right) / 2, (r.bottom + r.top) / 2);
      renderPanel();
      render();
      if (action === "select") return null;
      if (!ed.editable) return "This map can't be changed here.";
      if (action === "delete") deleteSelected();
      else if (to && to !== r.name) update(r, { name: to });
      return null;
    },
    backup: () => (unsaved ? JSON.stringify(doc) : null),
    async save() {
      if (!unsaved) return;
      const root = requireMap(w3).root;
      const text = JSON.stringify({ format: "w3proj.regions/1", ...doc });
      // The renames this save makes, taken with the text it writes.
      const saved = doc.regions, renamed = names.renamedAtSave(saved);
      if (asJson) {
        const canonical = await w3.backend.invoke<string>("codec_canonicalize", { root, path: `${FILE}.json`, text });
        await w3.workspace.writeText(`${FILE}.json`, canonical);
      } else {
        await w3.backend.invoke("codec_write", { root, path: FILE, text });
      }
      if (doc.regions === saved) unsaved = false;
      names.saved(saved);
      // The triggers follow the saved names (GUI parameters; script text after a question).
      if (renamed.pending.length || renamed.followed.length) await renameInTriggers(w3, "rct", renamed.pending, "regions", renamed.followed);
    },
    async reloadFile(path) {
      if (!path.startsWith(FILE)) return false;
      await read();
      unsaved = false;
      selected = null;
      extra = new Set();
      if (active) { renderPanel(); render(); }
      return true;
    },
    dispose() { ed.setGroundOverlay(null); ed.setLabels(null); ed.host.style.cursor = ""; },
  };
}
