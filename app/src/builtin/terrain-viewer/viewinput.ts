// The terrain view's mouse and keys, as the World Editor's by default (the user's keybindings over them): the camera
// (pan, turn, zoom, far clipping, by key, wheel, drag and the screen's edge), clicks and boxes that select, dragging
// the selection, facing the pointer, areas of ground, the paste's clicks, and the key commands in the view's order
// (picking, the paste and the selection first, then the open tab's, then the rest: earlyKeys, tabKeys, lateKeys).
// Taken out of the terrain editor (index.ts) as it was: what the keys and clicks act on comes through the host.

import { type Vec3 } from "../../lib/model/renderer";
import { wheelPivot, zoomPivotRow, heldPan, zoomBy as zoomByFactor } from "./wheelzoom";
import { wholeMap } from "./mcptools";
import { panReach, lookAround } from "./freelook";
import { type Placed } from "./objectskins";
import { type Pose, refuseShift } from "./moveedit";
import { h } from "../../workbench/dom";
import { tileOf, areaBetween, type Fragment, type CornerArea } from "../../lib/terrain/fragment";
import { mouseControlOf, HELD_COMMANDS, CANCEL_COMMAND, RECALL_COMMAND, OBJECT_EDITOR_COMMAND, runsAsCommand, FACE_COMMAND, DELETE_COMMAND, selectionEditOf, AREA_COMMAND, type SelectionKey } from "./selectionkeys";
import { addKeyContext, UNDO_CONTEXT, undoStepOf } from "../../lib/keybindings";
import { lateCancel, hasTabKey, tabTarget, tabKeyClearsSelection } from "./tabkeys";
import { cameraMoveOf, dragPanScale, dragZoomFactor, dragClipDelta, dragTurn, edgeScroll, EDGE_SCROLL } from "./viewmodes";
import { MAX_PITCH } from "./viewcmds";
import { type TerrainEditorHandle, type TerrainToolGroupInstance } from "../../extensions/services";
import { type Bounds } from "./limits";
import { type TerrainToolRegistry } from "./toolhost";
import { type ObjectInstance } from "./renderer";
import { type ViewClipping } from "../../lib/terrain/cameras";
import { keyOf as eventKey } from "../../lib/keys";
import type { ViewObjects } from "./viewobjects";
import type { TerrainSession } from "./session";

/** Which key on the keyboard an event is of, whatever Shift made of it (A and a), so that a held key's release is found. */
const keyCodeOf = (e: KeyboardEvent) => e.code || eventKey(e).toLowerCase();

/** What createViewInput needs of the terrain editor besides the session: read when used (index.ts makes it of getters). */
export interface ViewInputHost {
  readonly toolGroups: TerrainToolRegistry;
  readonly keysToMap: () => void;
  readonly moveBounds: (e: Placed) => Bounds;
  readonly groupInsts: Map<string, TerrainToolGroupInstance>;
  readonly undo: () => void;
  readonly redo: () => void;
  readonly byKey: (repeat: boolean, edit: () => void) => void;
  readonly groundAt: (e: MouseEvent) => Vec3 | null;
  readonly findInstance: ViewObjects["findInstance"];
  readonly ruledPose: (id: string, x: number, y: number, angle: number) => { x: number; y: number; angle: number; };
  readonly setPlacement: (entry: Placed, wanted: [number, number, number], angle: number, flags?: number) => void;
  readonly refreshGroupRings: () => void;
  readonly poseOf: (p: Placed) => Pose;
  readonly moveEdits: (entries: Placed[], before: Pose[]) => void;
  readonly deleteSelected: () => void;
  readonly landed: (from: Pose, x: number, y: number, id: string) => { position: [number, number, number]; flags: number | undefined; };
  readonly keyEdit: (key: SelectionKey) => void;
  readonly pasting: () => Fragment | null;
  readonly terrainArea: () => (CornerArea & { objects: boolean; }) | null;
  readonly setArea: (a: (CornerArea & { objects: boolean; }) | null) => void;
  readonly showAreaPanel: () => Promise<void>;
  readonly areaMode: () => boolean;
  readonly withObjects: () => boolean;
  readonly showPaste: (g: Vec3) => void;
  readonly placePaste: (g: Vec3) => Promise<void>;
  readonly earlyKeys: (ids: readonly string[], repeat: boolean) => boolean;
  readonly tabKeys: (ids: readonly string[]) => boolean;
  readonly facing: { entries: Placed[]; before: Pose[]; } | null;
  readonly startFacing: () => void;
  readonly faceToward: (g: Vec3) => void;
  readonly endFacing: (apply: boolean) => void;
  readonly openObject: (kind: string, id: string) => void;
  readonly lastSelected: () => Placed[];
  readonly clearSelection: () => void;
  readonly pickRadius: (inst: ObjectInstance) => number;
  readonly selectEntries: (entries: Placed[]) => void;
  readonly selectedEntries: () => Placed[];
  readonly objectsInBox: (x0: number, y0: number, x1: number, y1: number) => Placed[];
  readonly pickAt: (e: MouseEvent) => void;
  readonly viewClipping: ViewClipping;
  readonly clipChanged: () => void;
  readonly handle: TerrainEditorHandle;
  readonly activeGroup: string | null;
  readonly lastTab: string | null;
  readonly activeInst: () => TerrainToolGroupInstance | null;
  readonly showTab: (id: string | null) => void;
  readonly pickTarget: (g: [number, number, number] | null) => Placed | null;
  readonly showPickTarget: (t: Placed | null) => void;
  readonly isFreeView: () => boolean;
  readonly groundUnder: (x: number, y: number) => number;
  readonly maxDistance: () => number;
  readonly zoomView: (out: boolean) => void;
}

export function createViewInput(sess: TerrainSession, d: ViewInputHost) {
  const { renderer, redraw, canvas, el, terrain, w3 } = sess;
  const { selectedEntries, poseOf, handle, groundUnder, maxDistance, moveBounds, ruledPose, landed, setPlacement, refreshGroupRings, keysToMap, toolGroups, groundAt, pickTarget, showPickTarget, placePaste, activeInst, endFacing, setArea, startFacing, faceToward, pickRadius, showPaste, pickAt, redo, undo, showTab, clearSelection, groupInsts, selectEntries, findInstance, openObject, deleteSelected, byKey, keyEdit, zoomView, viewClipping, clipChanged, earlyKeys, tabKeys, showAreaPanel, moveEdits, objectsInBox } = d;
  /** Alt: the selection goes to the pointer, keeping its shape, and follows it while held. */
  const startMoveTo = (g: Vec3) => {
    const entries = selectedEntries();
    objDrag = { entries, before: entries.map(poseOf), anchor: [...entries[0].position] as Vec3, moved: true };
    dragObjects(g);
  };
  const initial = { yaw: renderer.yaw, pitch: renderer.pitch, distance: renderer.distance, fov: renderer.fov };
  const resetCamera = () => { Object.assign(renderer, initial, { target: [...renderer.center] }); redraw(); };
  /** Moves the target over the ground by screen pixels, in the camera's facing. The view stops at the map's
   *  edges as the World Editor's does (wheelzoom.ts heldPan), whatever Enforce Camera Bounds says: keys, the
   *  mouse and the screen's edge all pan through here. */
  const panBy = (dx: number, dy: number, sx: number, sy: number) => {
    const cy = Math.cos(renderer.yaw), sn = Math.sin(renderer.yaw);
    // The ground follows the pointer: right = (-sin, cos), forward = (-cos, -sin).
    renderer.target[0] += (sn * dx * sx - cy * dy * sy);
    renderer.target[1] += (-cy * dx * sx - sn * dy * sy);
    // Free view looks anywhere, also at the sky: nothing to hold to the map.
    if (!d.isFreeView()) {
      const pivot = wheelPivot(renderer.ray(canvas.clientWidth / 2, zoomPivotRow(canvas.clientHeight)), renderer.target, renderer.distance * 20);
      renderer.target = heldPan(renderer.target, pivot, wholeMap(handle));
    }
    redraw();
  };
  const pan = (dx: number, dy: number) => {
    const s = (d.isFreeView() ? panReach(renderer, groundUnder) : renderer.distance) / Math.max(1, canvas.clientHeight) * 0.9;
    panBy(dx, dy, s, s);
  };
  /** A zoom by `factor` of the distance (above 1 out), about the same point as the wheel's (zoomStep), within its limits. */
  const zoomBy = (factor: number) => {
    if (d.isFreeView() || !(factor > 0)) return;
    const next = zoomByFactor({ width: canvas.clientWidth, height: canvas.clientHeight, target: renderer.target, distance: renderer.distance, ray: (x, y) => renderer.ray(x, y) }, factor, 200, maxDistance());
    renderer.target = next.target;
    renderer.distance = next.distance;
    redraw();
  };
  /** The camera being dragged with a mouse button (MOUSE_CONTROLS' translate, rotate, zoom or clip). */
  type CameraDrag = "translate" | "rotate" | "zoom" | "clip";
  const CAMERA_DRAGS: readonly string[] = ["translate", "rotate", "zoom", "clip"];
  let drag: { x: number; y: number; mode: CameraDrag } | null = null;
  /** Selected objects being dragged: offsets follow the pointer from `anchor`. */
  let objDrag: { entries: Placed[]; before: Pose[]; anchor: Vec3; moved: boolean; shift?: [number, number] } | null = null;
  const dragObjects = (p: Vec3) => {
    if (!objDrag) return;
    // The group keeps its shape and stops together at the map's edge (units and items with what they take up
    // inside the playable part); not at the camera bounds, as in the World Editor. A motion that would pass the
    // limit is refused: the group stays where the last one that fitted put it (we-compare edge-last-step).
    const [dx, dy] = refuseShift(objDrag.before.map((b) => [b.position[0], b.position[1]] as const),
      objDrag.entries.map(moveBounds), p[0] - objDrag.anchor[0], p[1] - objDrag.anchor[1], objDrag.shift ?? [0, 0],
      (i, x, y) => { const at = ruledPose(objDrag!.entries[i].id, x, y, objDrag!.before[i].angle); return [at.x, at.y]; });
    objDrag.shift = [dx, dy];
    objDrag.entries.forEach((entry, i) => {
      const [x, y] = objDrag!.before[i].position;
      // A doodad jumps from grid point to grid point while it's dragged, as in the World Editor.
      const at = ruledPose(entry.id, x + dx, y + dy, objDrag!.before[i].angle);
      const to = landed(objDrag!.before[i], at.x, at.y, entry.id);
      setPlacement(entry, to.position, at.angle, to.flags);
    });
    refreshGroupRings();
  };
  /** A selection box being dragged (canvas CSS pixels). */
  let box: { x0: number; y0: number; x1: number; y1: number; add: boolean; shown: boolean } | null = null;
  const boxEl = h("div.terrain-select-box", { hidden: true });
  el.append(boxEl);
  const showBox = () => {
    if (!box) { boxEl.hidden = true; return; }
    const rect = canvas.getBoundingClientRect();
    Object.assign(boxEl.style, {
      left: `${rect.left + Math.min(box.x0, box.x1)}px`, top: `${rect.top + Math.min(box.y0, box.y1)}px`,
      width: `${Math.abs(box.x1 - box.x0)}px`, height: `${Math.abs(box.y1 - box.y0)}px`,
    });
    boxEl.hidden = !box.shown;
  };
  canvas.tabIndex = 0;
  canvas.addEventListener("contextmenu", (e) => e.preventDefault());
  /** Where the left button went down; a release close by is a click (select). */
  let press: { x: number; y: number } | null = null;
  /** Held area key state, in-flight area drag, tab pointer drag, and Ctrl+drag face hold. */
  let areaKey = false, areaKeyCode = "";
  let areaPress: { from: [number, number]; x: number; y: number; moved: boolean } | null = null;
  let groupDrag = false, faceHeld = false;
  canvas.addEventListener("mousedown", (e) => {
    keysToMap();
    if (toolGroups.picking && e.button === 0) {
      e.preventDefault();
      const g = groundAt(e);
      const target = pickTarget(g);
      showPickTarget(null);
      if (g) toolGroups.picking.finish({ x: g[0], y: g[1], ...(target ? { object: target } : {}) });
      return;
    }
    if (d.pasting() && e.button === 0) {
      e.preventDefault();
      const g = groundAt(e);
      if (g) void placePaste(g);
      return;
    }
    const gi = activeInst();
    if (gi && e.button === 0 && gi.pointerDown?.({ ground: groundAt(e), event: e, down: false })) {
      e.preventDefault();
      groupDrag = true;
      return;
    }
    if (d.facing) {
      e.preventDefault();
      endFacing(e.button === 0);
      return;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.button === 0 && !d.activeGroup && !e.altKey && !ctrl && !e.shiftKey && (areaKey || d.areaMode())) {
      const g = groundAt(e);
      if (g) {
        e.preventDefault();
        areaPress = { from: tileOf(terrain, g[0], g[1]), x: e.clientX, y: e.clientY, moved: false };
        return;
      }
    }
    if (e.button === 0) setArea(null);
    // What the button is bound to (the World Editor's mouse controls: the middle button pans, the right one turns,
    // Alt and the left button move the selection to the pointer, Ctrl and the left button turn it toward it).
    const ids = w3.keybindings.mouseCommandsFor(e);
    const control = mouseControlOf(ids, (c) => CAMERA_DRAGS.includes(c) || (sess.editable && !d.activeGroup && selectedEntries().length > 0));
    if (control === "moveToPointer" || control === "rotateToPointer") {
      const g = groundAt(e);
      if (g) {
        e.preventDefault();
        if (control === "moveToPointer") startMoveTo(g);
        else {
          startFacing();
          // Nothing to turn when every selected object is a building (startFacing leaves them).
          if (d.facing) { faceHeld = true; faceToward(g); }
        }
        refreshGroupRings();
        return;
      }
    }
    if (e.button === 1) e.preventDefault();
    if (control === "translate" || control === "rotate" || control === "zoom" || control === "clip") {
      drag = { x: e.clientX, y: e.clientY, mode: control };
      press = null;
      return;
    }
    // Any other command bound to the button (the user's) runs once per press.
    const others = ids.filter((id) => !HELD_COMMANDS.has(id));
    if (others.length && lateKeys(others, false)) { e.preventDefault(); return; }
    if (e.button === 0) {
      const rect = canvas.getBoundingClientRect();
      const inst = sess.editable && !e.ctrlKey && !e.shiftKey ? renderer.pickObject(renderer.ray(e.clientX - rect.left, e.clientY - rect.top), pickRadius, sess.objects.strays) : null;
      // Dragging a selected object moves the whole selection.
      const entries = selectedEntries();
      const anchor = inst?.pick && entries.includes(inst.pick.placed) ? groundAt(e) : null;
      if (anchor) {
        objDrag = { entries, before: entries.map(poseOf), anchor, moved: false };
        return;
      }
      // Otherwise a click selects, a drag draws a selection box (pan: middle button or arrow keys).
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      box = { x0: x, y0: y, x1: x, y1: y, add: e.shiftKey, shown: false };
      press = { x: e.clientX, y: e.clientY };
      return;
    }
    press = null;
  });
  canvas.addEventListener("mousemove", (e) => {
    if (toolGroups.picking?.objects) { showPickTarget(pickTarget(groundAt(e))); return; }
    if (d.pasting()) { const g = groundAt(e); if (g) showPaste(g); }
    if (areaPress) {
      if (Math.hypot(e.clientX - areaPress.x, e.clientY - areaPress.y) >= 4) areaPress.moved = true;
      const g = areaPress.moved ? groundAt(e) : null;
      if (g) setArea({ ...areaBetween(areaPress.from, tileOf(terrain, g[0], g[1])), objects: d.withObjects() });
      return;
    }
    activeInst()?.pointerMove?.({ ground: groundAt(e), event: e, down: groupDrag });
    if (groupDrag) return;
    if (d.facing) { const g = groundAt(e); if (g) faceToward(g); return; }
    if (objDrag) {
      const p = groundAt(e);
      if (p) {
        objDrag.moved = true;
        dragObjects(p);
      }
      return;
    }
    if (drag) return;
  });
  canvas.addEventListener("mouseleave", () => { if (!groupDrag) activeInst()?.pointerLeave?.(); });
  canvas.addEventListener("mouseup", (e) => {
    if (e.button === 0 && press && !box?.shown) pickAt(e);
    press = null;
  });
  // Undo/redo anywhere in the editor (toolbars, panels), except while typing: Undo and Redo's keys (Ctrl+Z, Ctrl+Y,
  // Ctrl+Shift+Z by default), which the workbench leaves to the editor (undoKeys).
  addKeyContext(el, UNDO_CONTEXT);
  // Removed on dispose: the tab's element outlives this editor when a resize makes it again in place (inplace.ts).
  const undoKeys = (e: KeyboardEvent) => {
    if (sess.glDead) return;
    const t = e.target as HTMLElement;
    if (t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && !["checkbox", "range", "button"].includes((t as HTMLInputElement).type))) return;
    const step = undoStepOf(w3.keybindings.commandsFor(e));
    if (step) { e.preventDefault(); if (step === "redo") redo(); else undo(); }
  };
  el.addEventListener("keydown", undoKeys);
  /** The key commands after a tab's own keys (`ids` as earlyKeys'): Escape's last steps, the tab keys (T, D, U, R, M,
   *  O, Space), Select the Last Selection, Ctrl+F1, the View keys and any other
   *  command bound here, facing the pointer, deleting, the selection's keys, and last the camera's (as the World
   *  Editor's: arrows scroll, Shift faster, Ctrl+Up and Down zoom, Ctrl+Left and Right turn; with a selection the
   *  number pad's 8 2 4 6 nudge it instead). True when one did something. */
  const lateKeys = (ids: readonly string[], repeat: boolean) => {
    // Escape with nothing else to end: facing the pointer, else the selection, else from a tab to the Select tab.
    if (ids.includes(CANCEL_COMMAND)) {
      const step = lateCancel({ facing: !!d.facing, selected: selectedEntries().length, tab: d.activeGroup });
      if (step === "facing") endFacing(false);
      else if (step === "selectTab") showTab(null);
      else clearSelection();
      return true;
    }
    // The World Editor's palette keys (T, D, U, R, M; O and Space as tabkeys.ts says): a tab to the front.
    if (hasTabKey(ids)) {
      const tab = tabTarget(ids, d.activeGroup, d.lastTab, (id) => groupInsts.has(id));
      if (!repeat && tab !== undefined) {
        if (d.facing) endFacing(false);
        // The World Editor's T, D, U, R and M clear the selection when they switch palette (tabkeys.ts).
        if (tabKeyClearsSelection(ids, d.activeGroup, tab)) clearSelection();
        showTab(tab);
      }
      return true;
    }
    if (ids.includes(RECALL_COMMAND) && !d.activeGroup) {
      if (repeat || d.facing) return true;
      if (selectedEntries().length) clearSelection(); else selectEntries(d.lastSelected());
      return true;
    }
    if (ids.includes(OBJECT_EDITOR_COMMAND)) {
      const pick = selectedEntries().map(findInstance)[0]?.pick;
      if (pick) openObject(pick.kind, pick.id);
      return true;
    }
    // The World Editor's View keys (V game view, Ctrl+T terrain, Ctrl+D doodads, …), and whatever else the user
    // bound under terrainFocus: run as commands, once per press. H and V mirror what's selected or being pasted
    // first (earlyKeys).
    const command = ids.find(runsAsCommand);
    if (command) {
      if (!repeat) void w3.commands.execute(command).catch((err) => w3.window.showError(String((err as Error)?.message ?? err)));
      return true;
    }
    if (ids.includes(FACE_COMMAND) && !d.activeGroup) { startFacing(); return true; }
    if (ids.includes(DELETE_COMMAND) && sess.editable && selectedEntries().length) { deleteSelected(); return true; }
    // Turning by key works with a tab open too ([ and ] did before they were bindings); the rest wants none.
    const edit = sess.editable && selectedEntries().length ? selectionEditOf(ids) : null;
    if (edit && (!d.activeGroup || "rotate" in edit)) { byKey(repeat, () => keyEdit(edit)); return true; }
    const move = cameraMoveOf(ids);
    if (!move) return false;
    if ("pan" in move) pan(-move.pan[0] * canvas.clientHeight, move.pan[1] * canvas.clientHeight);
    else if ("zoom" in move) zoomView(move.zoom > 1);
    else if ("clip" in move) { viewClipping.stepFar(move.clip.farther); clipChanged(); }
    else if (d.isFreeView()) { Object.assign(renderer, lookAround(renderer, move.turn, 0)); redraw(); }
    else { renderer.yaw += move.turn; renderer.roll = 0; renderer.nearZ = null; redraw(); }
    return true;
  };
  // The keys, as the World Editor's by default.
  canvas.addEventListener("keydown", (e) => {
    // No edits by key on a view that isn't drawn (the message over it takes the mouse). Ctrl+S still saves: it's a command.
    if (sess.glDead) return;
    // What the key is bound to here (the World Editor's keys by default; the user's keybindings.json), the binding
    // that wins first. The view keeps its own order: picking, the paste and the selection first, then the open
    // tab's, then the rest.
    const ids = w3.keybindings.commandsFor(e);
    // The area key counts while held (up again: areaKeyUp), whatever else it does.
    if (ids.includes(AREA_COMMAND)) { areaKey = true; areaKeyCode = keyCodeOf(e); }
    if (earlyKeys(ids, e.repeat)) { e.preventDefault(); return; }
    if (tabKeys(ids)) { e.preventDefault(); return; }
    if (activeInst()?.keyDown?.(e)) { e.preventDefault(); return; }
    if (lateKeys(ids, e.repeat)) e.preventDefault();
  });
  const onMove = (e: MouseEvent) => {
    if (box) {
      const rect = canvas.getBoundingClientRect();
      box.x1 = e.clientX - rect.left;
      box.y1 = e.clientY - rect.top;
      if (Math.hypot(box.x1 - box.x0, box.y1 - box.y0) >= 4) box.shown = true;
      showBox();
      return;
    }
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.x = e.clientX; drag.y = e.clientY;
    if (drag.mode === "translate") {
      if (d.isFreeView()) pan(dx, dy);
      else { const s = dragPanScale(renderer.distance); panBy(dx, dy, s.across, s.along); }
    } else if (drag.mode === "zoom") {
      zoomBy(dragZoomFactor(dy));
    } else if (drag.mode === "clip") {
      viewClipping.moveFar(dragClipDelta(dy, renderer.distance));
      clipChanged();
    } else if (d.isFreeView()) {
      Object.assign(renderer, lookAround(renderer, -dx * 0.005, dy * 0.005));
    } else {
      const t = dragTurn(dx, dy);
      renderer.yaw -= t.yaw;
      renderer.roll = 0;
      renderer.nearZ = null;
      renderer.pitch = Math.max(0.15, Math.min(MAX_PITCH, renderer.pitch + t.pitch));
    }
    redraw();
  };
  const onUp = (e: MouseEvent) => {
    if (faceHeld) { faceHeld = false; endFacing(true); return; }
    if (areaPress) {
      const { moved } = areaPress;
      areaPress = null;
      if (!moved) setArea(null);
      else if (d.terrainArea()) { clearSelection(); void showAreaPanel(); }
      return;
    }
    if (groupDrag) {
      groupDrag = false;
      activeInst()?.pointerUp?.({ ground: groundAt(e), event: e, down: false });
      return;
    }
    drag = null;
    if (objDrag?.moved) moveEdits(objDrag.entries, objDrag.before);
    objDrag = null;
    if (box?.shown) {
      const found = objectsInBox(box.x0, box.y0, box.x1, box.y1);
      const base = box.add ? selectedEntries() : [];
      selectEntries([...base, ...found.filter((p) => !base.includes(p))]);
    }
    box = null;
    showBox();
  };
  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
  // Wherever the key comes up, and if it never does here: Alt+Tab takes it along.
  const areaKeyUp = (e: KeyboardEvent) => { if (areaKey && keyCodeOf(e) === areaKeyCode) areaKey = false; };
  const areaKeyLost = () => { areaKey = false; };
  window.addEventListener("keyup", areaKeyUp);
  window.addEventListener("blur", areaKeyLost);
  canvas.addEventListener("wheel", (e) => {
    e.preventDefault();
    // The wheel's bindings: Camera - Zoom In and Out by default (a wheel step zooms by its own amount), or what else
    // the user bound to it.
    const ids = w3.keybindings.mouseCommandsFor(e);
    const move = cameraMoveOf(ids);
    if (move && "zoom" in move) {
      // About the World Editor's camera target, wherever the pointer is (zoomView).
      zoomView(move.zoom > 1);
      return;
    }
    // Ctrl and the wheel: the World Editor's Adjust Clipping, the far clipping a step nearer or farther.
    if (move && "clip" in move) {
      viewClipping.stepFar(move.clip.farther);
      clipChanged();
      return;
    }
    const others = ids.filter((id) => !HELD_COMMANDS.has(id));
    if (others.length) lateKeys(others, false);
  }, { passive: false });
  // Screen-edge scrolling, as the World Editor's (viewmodes.ts edgeScroll): the pointer resting at a side of the
  // view scrolls it, while the view has the keyboard, the window has the focus and no button is held (a drag pans
  // or draws a box itself). Only a pointer that moved over the canvas counts: one that left it, or never came,
  // scrolls nothing.
  /** The pointer over the canvas (CSS pixels), or null when it's off it or a button is down. */
  let edgeAt: { x: number; y: number } | null = null;
  let edgeRaf = 0, edgeLast = 0;
  const edgeStep = (now: number) => {
    edgeRaf = 0;
    const free = edgeAt && !drag && !box && !objDrag && !areaPress && !groupDrag && !sess.glDead && !sess.disposed
      && document.activeElement === canvas && document.hasFocus();
    const dir = free ? edgeScroll(edgeAt!.x, edgeAt!.y, canvas.clientWidth, canvas.clientHeight) : null;
    if (!dir) { edgeLast = 0; return; }
    // A long gap between frames (the window was hidden) doesn't jump.
    const dt = edgeLast ? Math.min(0.1, (now - edgeLast) / 1000) : 0;
    edgeLast = now;
    if (dt) { const s = EDGE_SCROLL.speed * dt * canvas.clientHeight; pan(-dir[0] * s, dir[1] * s); redraw(); }
    edgeRaf = requestAnimationFrame(edgeStep);
  };
  canvas.addEventListener("mousemove", (e) => {
    if (e.buttons) { edgeAt = null; return; }
    const rect = canvas.getBoundingClientRect();
    edgeAt = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    if (!edgeRaf) edgeRaf = requestAnimationFrame(edgeStep);
  });
  canvas.addEventListener("mouseleave", () => { edgeAt = null; });
  /** The editor closed: the edge scrolling stops, and the listeners on the window and the tab's element go (the tab's
   *  element outlives this editor when a resize makes it again in place). */
  const disposeInput = () => {
    cancelAnimationFrame(edgeRaf);
    edgeAt = null;
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    window.removeEventListener("keyup", areaKeyUp);
    window.removeEventListener("blur", areaKeyLost);
    el.removeEventListener("keydown", undoKeys);
  };
  /** A brush stroke, a drag of objects or of an area, or the facing of the selection is under way: the terrain is between two undo steps. */
  const busy = () => groupDrag || !!objDrag || !!areaPress || !!d.facing;
  return { lateKeys, resetCamera, disposeInput, busy };
}
