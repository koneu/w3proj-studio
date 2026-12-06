// The terrain view's selection of placed objects: one by click, several by box or Shift, Select All, the last
// selection again, found again by reference after a reload; its rings on the ground, and the side panel that shows it
// (the object's facts, owner, properties, drops, Mass Edit and the buttons for what can be done with it), with the
// Select tab's bar (box or area, filter, select same type). Taken out of the terrain editor (index.ts): what it
// selects (`selected`, `group`, held there for the other parts) and the edits its panel makes come through the host.

import { h } from "../../workbench/dom";
import { type ObjectInstance } from "./renderer";
import { type Placed, objectsInRect, type Skin } from "./objects";
import { type ObjectsService, OBJECTS_SERVICE } from "../../extensions/services";
import { loadKind } from "../../lib/objects/metadata";
import { goesOnWater, unitDrawHeight, heightByMoveType, dropToGround } from "./objheights";
import { waterSurfaceAt, heightAt } from "../../lib/terrain/w3e";
import { FIXED_HEIGHT } from "./selectionkeys";
import { TEAM_COLORS, type Vec3 } from "../../lib/model/renderer";
import { typeName } from "./projectfiles";
import { keyOf as eventKey } from "../../lib/keys";
import { type PlacedRef, type PlacedLike, matchPlaced } from "../../lib/terrain/pickmatch";
import { TILESETS } from "../../lib/terrain/tilesets";
import { type PathingData } from "./pathmap";
import { type ViewObjects } from "./viewobjects";
import { type ObjVars } from "./massedit";
import { type TerrainModels } from "./terrainmodels";
import type { Edit, MassField, Props, TerrainSession } from "./session";

const KIND_LABELS: Record<string, string> = { w3u: "Unit", w3t: "Item", w3b: "Destructable", w3d: "Doodad" };

/** What createSelection needs of the terrain editor besides the session: read when used (index.ts makes it of getters). */
export interface SelectionHost {
  readonly faceKey: () => string;
  readonly withAreaKey: (text: string) => string;
  readonly inOpenArea: (p: { position: readonly number[]; }) => boolean;
  readonly keysToMap: () => void;
  readonly pushEdit: (e: Edit) => void;
  readonly groundFacts: HTMLDivElement;
  readonly texHeading: HTMLElement;
  readonly texList: HTMLDivElement;
  readonly markerList: HTMLDivElement;
  readonly problems: HTMLDivElement;
  readonly texInfo: HTMLDivElement;
  readonly findInstances: ViewObjects["findInstances"];
  readonly rebuildObjects: ViewObjects["rebuild"];
  readonly shownInstances: ViewObjects["shownInstances"];
  readonly cliffInfo: TerrainModels["cliffInfo"];
  readonly foliageInfo: TerrainModels["foliageInfo"];
  objectsTouched: boolean;
  readonly cycleText: (pl: Placed) => string;
  readonly ownerName: (n: number) => string;
  readonly skinOf: (p: Placed) => Skin | undefined;
  readonly moveTypeOf: (p: Placed) => string | undefined;
  readonly groundFor: (id: string, x: number, y: number) => number;
  readonly deleteSelected: () => void;
  readonly flagsOf: (e: Placed) => number | undefined;
  readonly editProps: (entry: Placed, change: Partial<Props>) => void;
  readonly propsSlot: (selected: Placed[]) => HTMLDivElement;
  readonly dropsSlot: (selected: Placed[]) => HTMLDivElement;
  readonly varsOf: (p: Placed) => ObjVars;
  readonly applyMass: (entries: Placed[], change: (p: Placed, i: number) => Partial<Props> | null) => void;
  readonly massEdit: (entries: Placed[], field: MassField, src: string) => string | null;
  readonly allPlaced: () => { p: Placed; kind: string; id: string; }[];
  readonly selectSameTypes: () => void;
  readonly selectMatching: (src: string) => Promise<string | null>;
  readonly turnButtons: () => HTMLButtonElement[];
  readonly heightButtons: (includeReset?: boolean) => HTMLButtonElement[];
  readonly setArea: (a: null) => void;
  readonly setAreaObjects: (withObjects: boolean) => void;
  readonly startFacing: () => void;
  readonly modeHint: HTMLSpanElement;
  readonly pathing: () => Promise<PathingData>;
  readonly dragHintText: () => string;
  readonly dragHint: HTMLSpanElement;
  readonly look: (x: number, y: number, ref?: PlacedRef) => void;
  readonly viewSelection: (step?: 1 | -1) => string | null;
  readonly selectInPalette: () => Promise<string | null>;
}

export function createSelection(sess: TerrainSession, d: SelectionHost) {
  const { w3, renderer, redraw, terrain, partial, canvas } = sess;
  const { inOpenArea, cycleText, ownerName, dropsSlot, editProps, propsSlot, selectSameTypes, keysToMap, faceKey, startFacing, turnButtons, heightButtons, deleteSelected, withAreaKey, pathing, moveTypeOf, flagsOf, findInstances, varsOf, massEdit, applyMass, skinOf, groundFor, pushEdit, rebuildObjects, allPlaced, shownInstances, groundFacts, cliffInfo, foliageInfo, texInfo, texHeading, texList, markerList, problems, setArea, modeHint, selectMatching } = d;
  /** The one selected object. */
  let selected: ObjectInstance | null = null;
  /** Several selected objects (box or Ctrl+click); `selected` is then null. */
  let group: Placed[] = [];
  /** What was selected before the selection was cleared, for Select the Last Selection (RECALL_COMMAND). */
  let lastSelected: Placed[] = [];
  /** The Select tab's mode: dragging selects objects or an area of ground; `withObjects` copies objects with an area. */
  let areaMode = false, withObjects = true;
  /** The selection panel's line for a selected random-group object: what the cycle puts there now. */
  let cycleLine: { el: HTMLElement; pl: Placed } | null = null;
  /** An object to select once the placed objects have models (Object Manager double-click). */
  let pendingSel: PlacedRef | null = null;
  const selInfo = h("div.terrain-selection.muted", {}, "Click a unit, item, doodad or destructable.");
  const row = (label: string, value: string) => h("div.terrain-sel-row", {}, h("span.muted", {}, label), h("span", {}, value));
  const fmt = (v: number) => (Math.round(v * 10) / 10).toString();
  /** What the selection says when a click or box took only read-only objects of a partial load. */
  const READ_ONLY_PICK = "That is outside the open subterrains (the dimmed strip or a closed one): read-only here, so it can't be selected. Open Subterrains… opens it.";
  const selectObject = (inst: ObjectInstance) => {
    // A partial load: objects outside the open subterrains are read-only, so they aren't selected (nor moved,
    // turned or deleted with a selection).
    if (inst.pick && !inOpenArea(inst.pick.placed)) {
      clearSelection();
      selInfo.replaceChildren(READ_ONLY_PICK);
      return;
    }
    pendingSel = null;
    selected = inst;
    const p = inst.pick!, pl = p.placed;
    cycleLine = (pl as Placed & { randomType?: number }).randomType === 1 && /^[uib]DNR$/.test(p.id) ? { el: h("span", {}, ""), pl } : null;
    if (cycleLine) cycleLine.el.textContent = cycleText(pl);
    const iconEl = h("img.terrain-sel-icon", { alt: "", hidden: true });
    void w3.services.get<ObjectsService>(OBJECTS_SERVICE).then((s) => s.icon(p.kind, p.id))
      .then((src) => { if (src) { iconEl.src = src; iconEl.hidden = false; } }).catch(() => { /* no icon */ });
    const nameEl = h("div.terrain-sel-name", {}, p.id === "sloc" ? "Start location" : p.id);
    loadKind(w3, p.kind).then((k) => {
      const base = k.names.get(p.base ?? p.id);
      if (base) nameEl.textContent = p.base ? `${p.id} (custom, based on ${base})` : base;
    }).catch(() => { /* raw id stays */ });
    const skin = sess.objects.ctx?.skins.get(p.id) ?? sess.objects.ctx?.skins.get(p.base ?? "");
    const numVar = skin?.numVar ?? 1;
    // Editable fields commit on Enter/blur; each change is one undo step.
    const num = (value: number, step: string, commit: (v: number) => void) =>
      h("input.terrain-sel-num", { type: "number", step, value: fmt(value), onchange: (e: Event) => {
        const typed = (e.target as HTMLInputElement).value, v = Number(typed);
        // An empty box or one that isn't a number changes nothing, and says so (Number("") would be 0).
        if (typed.trim() !== "" && Number.isFinite(v)) return commit(v);
        void w3.window.showWarning("Not changed: type a number.");
        if (selected) selectObject(selected);
      } });
    const triple = (values: number[], step: string, commit: (v: [number, number, number]) => void) =>
      h("span.terrain-sel-triple", {}, ...values.map((v, i) => num(v, step, (nv) => {
        const next = [...values] as [number, number, number];
        next[i] = nv;
        commit(next);
      })));
    const choice = (value: number, options: [number, string][], commit: (v: number) => void) => {
      if (!options.some(([v]) => v === value)) options.push([value, `#${value}`]);
      const sel = h("select", { onchange: () => commit(Number(sel.value)) },
        ...options.map(([v, label]) => h("option", { value: String(v), selected: v === value }, label)));
      return sel;
    };
    const field = (label: string, el: HTMLElement) => h("div.terrain-sel-row", {}, h("span.muted", {}, label), el);
    const ownerOptions = (): [number, string][] => Array.from({ length: 28 }, (_, i) => [i, ownerName(i)]);
    selInfo.className = "terrain-selection";
    selInfo.replaceChildren(
      h("div.terrain-sel-title", {}, iconEl, nameEl),
      row("Type", `${KIND_LABELS[p.kind] ?? p.kind} · ${p.id}${p.base ? ` ← ${p.base}` : ""}`),
      ...(cycleLine?.pl === pl ? [h("div.terrain-sel-row.terrain-sel-cycle", {}, h("span.muted", {}, "Cycle shows"), cycleLine.el)] : []),
      // Near the top, where it's found: what it drops (a creep's loot is what one looks for most).
      dropsSlot([pl]),
      ...(sess.editable ? [
        ...(pl.player !== undefined ? [field("Owner", choice(pl.player, ownerOptions(), (v) => editProps(pl, { player: v })))] : []),
        field("Position", triple(pl.position, "16", (v) => editProps(pl, { position: v }))),
        field("Facing", num((pl.angle * 180) / Math.PI, "15", (v) => editProps(pl, { angle: (v * Math.PI) / 180 }))),
        field("Scale", triple(pl.scale, "0.1", (v) => editProps(pl, { scale: v }))),
        numVar > 1
          ? field("Variation", choice(pl.variation, Array.from({ length: numVar }, (_, i) => [i, String(i)]), (v) => editProps(pl, { variation: v })))
          : row("Variation", String(pl.variation)),
      ] : [
        ...(pl.player !== undefined ? [row("Owner", ownerName(pl.player))] : []),
        row("Position", pl.position.map(fmt).join(", ")),
        row("Facing", `${fmt((pl.angle * 180) / Math.PI)}°`),
        row("Scale", pl.scale.map(fmt).join(", ")),
        row("Variation", String(pl.variation)),
      ]),
      row("Model", p.model),
      propsSlot([pl]),
      h("div.terrain-sel-actions", {},
        h("button", { title: "Ctrl+F1", onclick: () => openObject(p.kind, p.id) }, "Open in Object Editor")),
      // The same order as for several objects below, with Delete last.
      h("div.terrain-sel-actions.wrap", {},
        h("button", { title: "Select every object of this type", onclick: selectSameTypes }, "Select all of this type"),
        h("button", { title: "Move the camera to the object (command: View Selection)", onclick: () => { void d.viewSelection(); keysToMap(); } }, "View"),
        ...(sess.editable ? [
          h("button", { title: "Make this type the one the Objects tab places (command: Select In Tool Palette)", onclick: () => void d.selectInPalette().then((why) => { if (why) void w3.window.showInfo(why); keysToMap(); }) }, "Select in palette"),
          h("button", { title: `Turn toward the pointer (${faceKey()}); click to apply`, onclick: startFacing }, "Face point"), ...turnButtons(), ...heightButtons(),
          h("button", { title: "Delete (Del)", onclick: deleteSelected }, "Delete"),
        ] : [])),
      ...(sess.editable ? [h("div.muted", {}, `Drag it to move · [ ] to turn · ${faceKey()} face point · Del to delete · Ctrl+C, then Ctrl+V to copy`)] : []),
    );
    renderer.setSelection(ringOf(inst));
    redraw();
  };
  const openObject = (kind: string, id: string) => {
    w3.commands.execute("w3.objectEditor.open", kind, id).catch((e) => w3.window.showError(String(e)));
  };
  const clearSelection = () => {
    pendingSel = null;
    const was = selectedEntries();
    if (was.length) lastSelected = was;
    selected = null;
    cycleLine = null;
    group = [];
    selInfo.className = "terrain-selection muted";
    selInfo.replaceChildren(areaMode ? "Drag over the ground to select an area." : `Click a unit, item, doodad or destructable, or drag a box around several.${withAreaKey(" Hold {key} and drag for an area.") || " The Area button selects ground."}`);
    renderer.setSelection(null);
    redraw();
  };
  /** Object kinds a selection box picks up. */
  const boxKinds = new Set(["w3u", "w3t", "w3b", "w3d"]);
  /** Selection ring radius per type: the collision size (units) or the
   *  pathing footprint (buildings, doodads, destructables), like the game. */
  const ringRadius = new Map<string, number>();
  const ringLoading = new Set<string>();
  const radiusOf = (kind: string, id: string): number | undefined => {
    const key = `${kind}:${id}`;
    if (ringRadius.has(key)) return ringRadius.get(key);
    if (!ringLoading.has(key)) {
      ringLoading.add(key);
      void (async () => {
        const data = await pathing();
        const texRadius = async (path?: string) => { const t = path ? await data.texture(path) : null; return t ? Math.max(t.width, t.height) * 16 : undefined; };
        let r: number | undefined;
        if (kind === "w3t") r = 24;
        else if (kind === "w3u") { const sh = data.unitShape(id); r = (await texRadius(sh?.path)) ?? sh?.collision ?? 32; }
        else {
          const info = data.placedTex(id), img = info ? (await data.placedImage(info)).image : null;
          r = img ? Math.max(img.width, img.height) * 16 : 32;
        }
        ringRadius.set(key, Math.max(16, r));
        refreshRings();
      })().catch(() => { ringRadius.set(key, 32); });
    }
    return undefined;
  };
  const ringOf = (inst: ObjectInstance) => {
    const [, , , sr] = inst.sphere!, pl = inst.pick!.placed;
    // Until the size is known: a modest share of the model bounds.
    const r = radiusOf(inst.pick!.kind, inst.pick!.id) ?? Math.min(96, Math.max(24, sr * 0.4));
    // Centred on the object position (model bounds can be off-centre).
    // A ship's ring goes round it on the water, not on the sea bed. A flyer's lies on the ground under it, as
    // the World Editor draws it (we-drive, 2026-11-09: a gryphon's green circle on the grass, 240 below it).
    const moveType = moveTypeOf(pl);
    const onWater = goesOnWater(moveType) ? unitDrawHeight(moveType, pl.position[2], waterSurfaceAt(terrain, pl.position[0], pl.position[1]),
      { ground: heightAt(terrain, pl.position[0], pl.position[1]), height: 0 }) : undefined;
    const z = onWater !== undefined ? (Math.abs(onWater - heightAt(terrain, pl.position[0], pl.position[1])) > 0.01 ? onWater : undefined)
      : !heightByMoveType(moveType) && ((flagsOf(pl) ?? 0) & FIXED_HEIGHT) !== 0 ? pl.position[2] : undefined;
    return { x: pl.position[0], y: pl.position[1], z, r, rgb: (pl.player !== undefined && pl.player < 24 ? TEAM_COLORS[pl.player][1] : [120, 255, 120]) as Vec3 };
  };
  /** Click target per object: the same radius as its selection ring. */
  const pickRadius = (inst: ObjectInstance) =>
    radiusOf(inst.pick!.kind, inst.pick!.id) ?? Math.min(96, Math.max(24, (inst.sphere?.[3] ?? 64) * 0.4));
  /** Redraws the selection rings (after a size became known). */
  const refreshRings = () => {
    const insts = findInstances(group.length ? group : selected?.pick ? [selected.pick.placed] : []).filter((i): i is ObjectInstance => !!i?.pick);
    renderer.setSelection(insts.map(ringOf));
    redraw();
  };
  /** Moves the view to entries (the first one) and selects those that have a model. */
  const showEntries = (entries: Placed[]) => {
    if (!entries.length) return;
    // Close enough to see one object (objects without a model are only markers).
    renderer.distance = Math.min(renderer.distance, 1600);
    d.look(entries[0].position[0], entries[0].position[1]);
    selectEntries(entries);
  };
  /** Selects these entries: none clears, one shows its details, more a summary. */
  const selectEntries = (entries: Placed[]) => {
    pendingSel = null;
    const open = partial ? entries.filter(inOpenArea) : entries;
    const insts = findInstances(open).filter((i): i is ObjectInstance => !!i?.pick);
    if (!insts.length) { clearSelection(); if (open.length < entries.length) selInfo.replaceChildren(READ_ONLY_PICK); return; }
    if (insts.length === 1) { group = []; selectObject(insts[0]); return; }
    selected = null;
    group = insts.map((i) => i.pick!.placed);
    renderer.setSelection(insts.map(ringOf));
    // Summary: counts per type, most common first.
    const counts = new Map<string, { kind: string; id: string; n: number }>();
    for (const i of insts) {
      const key = `${i.pick!.kind}:${i.pick!.id}`;
      const c = counts.get(key) ?? { kind: i.pick!.kind, id: i.pick!.id, n: 0 };
      c.n++;
      counts.set(key, c);
    }
    const rows = [...counts.values()].sort((a, b) => b.n - a.n);
    const list = h("div.terrain-sel-list");
    const shown = rows.slice(0, 12);
    list.append(...shown.map((c) => {
      const name = h("span", {}, c.id);
      loadKind(w3, c.kind).then((k) => { const n = typeName(k.names, sess.objects.ctx?.bases, c.id); if (n) name.textContent = n; }).catch(() => { /* id */ });
      return h("div.terrain-sel-row", {}, h("span.muted", {}, `${c.n} ×`), name,
        h("button.icon-button.terrain-sel-open", {
          title: `Open ${c.id} in the Object Editor`,
          onclick: () => openObject(c.kind, c.id),
        }, "↗"));
    }), ...(rows.length > shown.length ? [h("div.muted", {}, `… ${rows.length - shown.length} more types`)] : []));
    // Owner for all selected units at once.
    const units = group.filter((p) => p.player !== undefined && sess.objects.ctx?.skins.get(p.id)?.kind !== "w3t");
    const ownerSel = units.length ? (() => {
      const first = units[0].player!, same = units.every((u) => u.player === first);
      const sel = h("select", { onchange: () => setGroupOwner(units, Number(sel.value)) },
        ...(same ? [] : [h("option", { value: "", selected: true }, "(mixed)")]),
        ...Array.from({ length: 28 }, (_, i) => h("option", { value: String(i), selected: same && i === first }, ownerName(i))));
      return sel;
    })() : null;
    // "Edit all": an expression per field, applied to every selected object.
    const vars = group.map(varsOf);
    const common = (k: MassField) => {
      const vs = vars.map((v) => v[k]);
      return vs.every((v) => Math.abs(v - vs[0]) < 1e-3) ? fmt(vs[0]) : "mixed";
    };
    const massField = (label: string, k: MassField, title: string) => {
      const input = h("input.terrain-sel-expr", {
        type: "text", placeholder: common(k), title,
        onkeydown: (e: KeyboardEvent) => {
          if (eventKey(e) !== "Enter" || !input.value.trim()) return;
          const err = massEdit(group, k, input.value.trim());
          input.classList.toggle("invalid", !!err);
          input.title = err ? `${err}\n\n${title}` : title;
          if (err) w3.window.showWarning(err);
          if (!err) input.value = "";
        },
      });
      return h("div.terrain-sel-row", {}, h("span.muted", {}, label), input);
    };
    const help = "Enter a number or an expression, applied to each object: v = current value, i = index, n = count, x y z facing scale of the object; random(1..1.2), randint(0,9), round(v, 32), min, max, abs, sin/cos (degrees). Examples: x+64 · random(0..360) · i*90 · v*1.1";
    const quick = (label: string, title: string, fn: () => void) => h("button", { title, onclick: fn }, label);
    selInfo.className = "terrain-selection";
    selInfo.replaceChildren(
      h("div.terrain-sel-name", {}, `${group.length} objects selected`),
      list,
      dropsSlot(group),
      ...(sess.editable ? [] : [h("div.terrain-sel-actions", {}, quick("Select all of these types", "Select every object of the selected types", selectSameTypes))]),
      ...(sess.editable ? [
        ...(ownerSel ? [h("div.terrain-sel-row", {}, h("span.muted", {}, `Owner (${units.length})`), ownerSel)] : []),
        propsSlot(group),
        h("div.terrain-sel-sub.muted", { title: help }, "Edit all (Enter applies; hover for help)"),
        massField("X", "x", help), massField("Y", "y", help), massField("Z", "z", help),
        massField("Facing", "facing", help), massField("Scale", "scale", help), massField("Variation", "variation", help),
        h("div.terrain-sel-actions.wrap", {},
          quick("Select all of these types", "Select every object of the selected types", selectSameTypes),
          quick("Face point", `Turn every selected object toward the pointer (${faceKey()}); click to apply`, startFacing),
          ...turnButtons(), ...heightButtons(false),
          quick("Random facing", "A random facing for each object", () => void massEdit(group, "facing", "random(0..360)")),
          quick("Random variation", "A random model variation for each object", () => applyMass(group, (p) => {
            const n = skinOf(p)?.numVar ?? 1;
            return n > 1 ? { variation: Math.floor(Math.random() * n) } : null;
          })),
          quick("Random scale", "A random scale within each type's own range (game data)", () => applyMass(group, (p) => {
            const sk = skinOf(p);
            if (!sk || sk.maxScale <= sk.minScale) return null;
            const k = sk.minScale + Math.random() * (sk.maxScale - sk.minScale);
            return { scale: [k, k, k] };
          })),
          quick("Drop to ground", "Put every selected object onto the ground under it and clear fixed doodad heights", () => applyMass(group, (p) => dropToGround({ position: p.position, flags: flagsOf(p) }, groundFor(p.id, p.position[0], p.position[1]), !!sess.dooFile?.list.includes(p)))),
          h("button", { title: "Delete all selected (Del)", onclick: deleteSelected }, `Delete ${group.length}`)),
        h("div.muted", {}, `Drag one to move all · [ ] turn each · ${faceKey()} face point · Del delete · Ctrl+click adds/removes · Shift+box adds`),
      ] : []),
    );
    redraw();
  };
  const setGroupOwner = (units: Placed[], player: number) => {
    const before = units.map((u) => u.player);
    const apply = (v: (number | undefined)[]) => units.forEach((u, i) => { u.player = v[i]; });
    apply(units.map(() => player));
    pushEdit({ undo: () => apply(before), redo: () => apply(units.map(() => player)), terrain: false, objects: true });
    d.objectsTouched = true;
    void rebuildObjects();
  };
  /** Entries currently selected (one or many). */
  const selectedEntries = (): Placed[] => (group.length ? group : selected?.pick ? [selected.pick.placed] : []);
  /** What is selected, said so that it can be found again among entries loaded anew (see matchPlaced). */
  const selectionRefs = (): PlacedRef[] => selectedEntries().map((p) => ({ id: p.id, editorId: (p as Placed & { editorId?: number }).editorId, x: p.position[0], y: p.position[1] }));
  /** Selects what `refs` name among the placed objects as they are now; true when any was found. */
  const reselect = (refs: readonly PlacedRef[]): boolean => {
    if (!refs.length) return false;
    const placed = allPlaced().map((o) => o.p);
    const like = placed as unknown as PlacedLike[];
    const found = [...new Set(refs.map((ref) => matchPlaced(like, ref)).filter((i) => i >= 0))].map((i) => placed[i]);
    if (found.length) selectEntries(found);
    return found.length > 0;
  };

  /** Objects whose position projects into the canvas rectangle (CSS pixels). */
  const objectsInBox = (x0: number, y0: number, x1: number, y1: number): Placed[] => {
    // What the render distance doesn't draw isn't boxed either, as a hidden group's isn't (markers' stand-ins are drawn).
    const markers = renderer.renderDistance > 0 ? new Set(sess.objects.strays.map((s) => s.inst)) : null, eye = markers ? renderer.eye() : null;
    const seen = markers ? shownInstances().filter((s) => markers.has(s.inst) || !renderer.beyondRenderDistance(s.inst, eye!)) : shownInstances();
    return objectsInRect(seen, (pos) => renderer.project(pos), renderer.hiddenGroups, boxKinds, x0, y0, x1, y1);
  };

  const pickAt = (e: MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    const ray = renderer.ray(e.clientX - rect.left, e.clientY - rect.top);
    // Objects shown only as markers are clicked through their stand-ins, as a box selects them.
    const inst = renderer.pickObject(ray, pickRadius, sess.objects.strays);
    // Shift+click adds or removes an object, as in the World Editor; so does Ctrl+click with nothing
    // selected yet, when it has no point to face.
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      if (!inst?.pick) return;
      const cur = selectedEntries(), entry = inst.pick.placed;
      selectEntries(cur.includes(entry) ? cur.filter((p) => p !== entry) : [...cur, entry]);
      return;
    }
    // The ground isn't selectable; it's edited with brushes.
    if (inst) { group = []; selectObject(inst); } else clearSelection();
  };

  const tiles = `${terrain.width - 1} × ${terrain.height - 1}`;
  const side = h("div.model-side", {},
    h("h3", {}, TILESETS[terrain.tileset] ?? `Tileset ${terrain.tileset}`),
    h("div.model-facts", {},
      h("div", {}, `w3e v${terrain.version} · ${tiles} tiles`),
      groundFacts,
      cliffInfo, foliageInfo, texInfo,
    ),
    texHeading, texList,
    h("h4", {}, "Selection"), selInfo,
    h("h4", {}, "Placed objects"), markerList, problems,
  );

  function selectBar() {
    const objectsOnly = h("button.chip", { title: `A drag selects objects (a box)${withAreaKey(". Hold {key} and drag to select a block of ground")}`, onclick: () => setMode(false) }, "Objects");
    const ground = h("button.chip", { title: `A drag selects a block of ground, then Ctrl+C copies it. Esc clears it${withAreaKey(". Holding {key} and dragging does this in Objects too")}`, onclick: () => setMode(true) }, "Area");
    const standing = h("input", { type: "checkbox", checked: withObjects, onchange: () => {
      withObjects = standing.checked;
      d.setAreaObjects(withObjects);
      keysToMap();
    } });
    const standingWrap = h("label.terrain-tool-opt", { title: "Copy the units, items and doodads standing on the area along with its ground" }, standing, " With objects");
    const kindsWrap = h("span.terrain-tool-opt", { title: "Kinds of objects a selection box picks up" }, "Box selects:",
        ...([["w3u", "Units"], ["w3t", "Items"], ["w3b", "Destructables"], ["w3d", "Doodads"]] as const).map(([k, label]) => {
          const cb = h("input", { type: "checkbox", checked: boxKinds.has(k), onchange: () => { if (cb.checked) boxKinds.add(k); else boxKinds.delete(k); keysToMap(); } });
          return h("label.terrain-place-opt", {}, cb, ` ${label}`);
        }));
    const filterRun = h("button", { title: "Select every object matching the filter", onclick: () => void runFilter() }, "Select matching");
    const setMode = (area: boolean) => {
      areaMode = area;
      objectsOnly.classList.toggle("on", !area);
      ground.classList.toggle("on", area);
      standingWrap.hidden = !area;
      kindsWrap.hidden = filterInput.hidden = filterRun.hidden = area;
      d.dragHint.textContent = d.dragHintText();
      setArea(null);
      clearSelection();
      keysToMap();
    };
    objectsOnly.classList.add("on");
    standingWrap.hidden = true;
    return h("div.terrain-group-tools", {}, h("span.terrain-tool-opt", {}, objectsOnly, ground), standingWrap, kindsWrap, filterInput, filterRun, modeHint);
  }
  const filterHelp = "Select all objects matching every condition (and the Box selects kinds): field op value, op = != < > <= >= or : (contains). Fields: id, kind (unit, item, destructable, doodad), owner (Player 1 = 1), name, x, y, z, facing, scale, variation. Examples: kind=unit owner=1 · name:tree scale>1.1 · id=LTlt";
  const filterInput = h("input.terrain-filter", {
    type: "text", placeholder: "Filter, e.g. kind=unit owner=1 · name:tree", title: filterHelp,
    onkeydown: (e: KeyboardEvent) => { if (eventKey(e) === "Enter") void runFilter(); },
  });
  const runFilter = async () => {
    if (!filterInput.value.trim()) return;
    const err = await selectMatching(filterInput.value.trim());
    filterInput.classList.toggle("invalid", !!err);
    filterInput.title = err ? `${err}\n\n${filterHelp}` : filterHelp;
  };

  return {
    showEntries, selectObject, selectEntries, clearSelection, ringOf, selectedEntries, boxKinds, selInfo, reselect,
    selectBar, side, pickRadius, pickAt, openObject, objectsInBox, selectionRefs,
    selected: () => selected, group: () => group, lastSelected: () => lastSelected,
    hasSelection: () => !!selected || group.length > 0,
    areaMode: () => areaMode, withObjects: () => withObjects,
    selectSingle: (inst: ObjectInstance) => { group = []; selectObject(inst); },
    refreshCycleLine: () => { if (cycleLine) cycleLine.el.textContent = cycleText(cycleLine.pl); },
    setPendingSel: (ref: PlacedRef | null) => { pendingSel = ref; },
    takePendingSel: () => { const p = pendingSel; pendingSel = null; return p; },
  };
}
