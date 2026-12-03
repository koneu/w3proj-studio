// Camera Editor: camera objects (war3map.w3c, "gg_cam_<name>" in triggers) as
// a tool group of the terrain editor (service "w3.terrain"). Cameras are
// created from the current view and previewed through it; on the map each
// shows as the World Editor's camera model (a small camera with an arrow to its
// target), a green circle round the selected one's target. Drag the arrow to move
// a camera, its camera to turn it and change its distance. Shift+click selects several:
// the panel then edits what they share; Duplicate copies the selected. A value
// being typed shows through its camera at once, and is an edit once entered.
// The file goes through the format engine ("cameras" definition).

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { TERRAIN_SERVICE, TRIGGERS_SERVICE, type TerrainEditorHandle, type TerrainService, type TerrainToolGroupInstance, type TerrainView, type TriggersService } from "../../extensions/services";
import { cameraGroundAt, markerGroundAt } from "../../lib/terrain/cameraground";
import { cameraMarkerMesh } from "../../lib/terrain/cameramodel";
import { moveInList, stepInList, type ListCommand } from "../../lib/terrain/objectlist";
import { horizontalFov, verticalFov } from "../../lib/terrain/camerafov";
import { CAMERA_FIELDS, cameraMarkers, markerHandles, nameDepthOfField, segmentDistance, targetInCameraBounds, typedCameraValue, VIEW_OUTSIDE_BOUNDS, viewInCameraBounds, type CameraField, type MarkerMesh, isFreeCamera, freeCameraAt, lookCamera, markerCamera, sightPoint } from "../../lib/terrain/cameras";
import { readMapDoc, readMapDocStrict, requireProject } from "../../lib/formats/mapdoc";
import { storableFloat32 } from "../../lib/formats/float32";
import { renameInTriggers, SavedNames } from "../../lib/triggers/renamed";
import { h } from "../../workbench/dom";
import { editMapDoc } from "../../extensions/mcpdocs";
import { describeCamera, emptyCameras, removeCamera, setCamera, type ToolCamerasDoc } from "./tools";

const FILE = "map/war3map.w3c";
/** The shortest distance a drag leaves a camera (world units). */
const CELL = 32;
const RAD = Math.PI / 180;
/** The World Editor's circle round the selected camera's target (we-drive, 2026-11-13, cliff.w3m, cameras of
 *  distance 1000 and 3000 seen from 2000): pure green, round the target on the ground (it follows the hills: 12b's
 *  first camera), world-sized, its radius 0.096 of the camera's distance (95 and 288 units, fitted on its extent on
 *  the picture within a pixel), as the model is scaled. */
const SELECTED_RGB: [number, number, number] = [0, 255, 0];
const SELECTED_RADIUS = 0.096;
/** A circle on the ground as a closed line (the renderer draws it two pixels wide, as the editor's). */
const circleOutline = (x: number, y: number, r: number): [number, number][] =>
  Array.from({ length: 96 }, (_, i) => [x + Math.cos((i / 96) * Math.PI * 2) * r, y + Math.sin((i / 96) * Math.PI * 2) * r]);
/** A free camera's fields, named as the World Editor's Camera Properties names them; it shows no distance and no near
 *  clipping for one. */
const FREE_LABELS: Partial<Record<CameraField, [string, string]>> = {
  targetX: ["X", "X"], targetY: ["Y", "Y"], rotation: ["Yaw", "Yaw (degrees; 90 looks north)"], angleOfAttack: ["Pitch", "Pitch (degrees; 270 looks straight down)"],
};
const FREE_HIDDEN: readonly CameraField[] = ["distance", "nearZ"];
/** What places a free camera: a change of one moves its height (Pos Absolute Z) along. */
const PLACING = ["targetX", "targetY", "zOffset", "rotation", "angleOfAttack"] as const;
/** How near (CSS pixels) a click must come to a camera's model to take it. */
const PICK_PX = 10;

interface Camera {
  targetX: number;
  targetY: number;
  zOffset: number;
  rotation: number;
  angleOfAttack: number;
  distance: number;
  roll: number;
  fieldOfView: number;
  farZ: number;
  nearZ: number;
  localPitch?: number;
  localYaw?: number;
  localRoll?: number;
  /** Version 3 (nameDepthOfField). */
  dofDistance?: number;
  dofScale?: number;
  posAbsoluteZ?: number;
  name: string;
  trailer?: number;
}
interface CamerasDoc { format?: string; version: number; cameras: Camera[] }

/** The editable values, in panel order (lib/terrain/cameras.ts). */
const FIELDS = CAMERA_FIELDS;

const wrap = (a: number) => ((a % 360) + 360) % 360;

export function activate(w3: W3Api, ctx: ExtensionContext) {
  ctx.subscriptions.push(w3.mcp.registerTool("list_cameras", async () => {
    requireProject(w3);
    const file = await readMapDoc<{ cameras: Camera[] }>(w3, "map/war3map.w3c.json");
    return (file?.cameras ?? []).map(describeCamera);
  }));
  ctx.subscriptions.push(
    w3.mcp.registerTool("set_camera", async (args) => {
      requireProject(w3);
      // Enforce Camera Bounds, as for a target typed in the Cameras tab; a map info that can't be read holds nothing back.
      const enforced = w3.settings.get<boolean>("terrain.enforceCameraBounds", true) !== false;
      const bounds = enforced ? await readMapDocStrict<{ cameraBounds?: number[] }>(w3, "map/war3map.w3i.json").then((i) => i?.cameraBounds ?? null, () => null) : null;
      let done: ReturnType<typeof setCamera> | null = null;
      const name = typeof args.name === "string" ? args.name.trim() : "";
      await editMapDoc<ToolCamerasDoc>(w3, "war3map.w3c", `Set camera ${name}`, (doc) => { done = setCamera(doc, args, bounds); }, emptyCameras);
      const r = done as ReturnType<typeof setCamera> | null;
      if (!r) throw new Error("Nothing was changed.");
      return {
        ...(r.created ? { created: true } : r.changed ? { changed: true } : { changed: false, note: "It had these values already." }),
        camera: describeCamera(r.camera),
        ...(r.moved ? { note: `The target was outside the map's camera bounds and went to ${r.moved[0]}, ${r.moved[1]} (the user's setting Enforce Camera Bounds).` } : {}),
      };
    }),
    w3.mcp.registerTool("remove_camera", async ({ name }) => {
      requireProject(w3);
      let gone = "";
      await editMapDoc<ToolCamerasDoc>(w3, "war3map.w3c", `Remove camera ${String(name)}`, (doc) => { gone = removeCamera(doc, name).name; });
      return `Removed the camera ${gone}. list_problems shows triggers still using it.`;
    }),
  );
  void w3.services.get<TerrainService>(TERRAIN_SERVICE).then((s) => {
    ctx.subscriptions.push(s.registerToolGroup({ id: "cameras", title: "Cameras", order: 30, create: (ed) => cameraEditor(w3, ed) }));
  });
}

function cameraEditor(w3: W3Api, ed: TerrainEditorHandle): TerrainToolGroupInstance {
  const t = ed.terrain;
  let doc: CamerasDoc = { version: 3, cameras: [] };
  /** Kept as map/war3map.w3c.json (else the raw file, through the backend). */
  let asJson = true, unsaved = false, active = false;
  /** The editor's own camera model the markers are drawn with, once read from the game (cameramodel.ts). */
  let markerMesh: MarkerMesh | null = null;
  /** The selected cameras (Shift+click adds or takes one away); the last is the one dragged, viewed and previewed. */
  let selection: Camera[] = [];
  let selected: Camera | null = null;
  const select = (cams: Camera[]) => { selection = cams; selected = cams.at(-1) ?? null; };
  /** Looking through a camera: the markers are hidden until the next click on the map. */
  let previewing = false;
  /** The view's far and near clipping, which Create from view and Set from view give a camera (the World Editor's rule:
   *  its own view's until View looks through a camera, then that camera's; Ctrl and the wheel step the far one): the
   *  terrain view keeps it, as it draws with it (ed.viewClip, ed.lookThroughClip). */
  const clipping = { current: () => ed.viewClip(), lookThrough: (c: Camera) => ed.lookThroughClip(c) };

  /** The names as saved, for the gg_cam_ references in the triggers of cameras renamed since. */
  const names = new SavedNames<Camera>();
  /** The Trigger Editor's service, for following renames at once (TriggersService.followRenames). */
  let triggerService: TriggersService | null = null;
  void w3.services.get<TriggersService>(TRIGGERS_SERVICE).then((s) => { triggerService = s; }, () => {});
  /** What the open Trigger Editor follows of one edit (by object, not name): its undo and redo go with the edit's. */
  const follow = (before: Camera[], after: Camera[]) => {
    const f = names.follow(before, after);
    const handle = f.pairs.length && triggerService ? triggerService.followRenames("cam", f.pairs, "Rename cameras in triggers") : null;
    if (!handle) return null;
    f.took();
    return { undo: () => { handle.undo(); f.undo(); }, redo: () => { handle.redo(); f.redo(); } };
  };
  const read = async () => {
    const files = new Set(w3.workspace.files().map((f) => f.path.toLowerCase()));
    const root = w3.workspace.project()?.root;
    if (files.has(`${FILE}.json`)) doc = JSON.parse(await w3.workspace.readText(`${FILE}.json`));
    else if (files.has(FILE) && root) { doc = JSON.parse(await w3.backend.invoke<string>("codec_decode", { root, path: FILE })); asJson = false; }
    doc.cameras ??= [];
    for (const c of doc.cameras) nameDepthOfField(c);
    names.saved(doc.cameras);
    // Hot exit: the unsaved cameras this editor is restored from, in place of the file's.
    const kept = ed.restored?.("cameras");
    if (kept && !restoredOnce) {
      doc = JSON.parse(kept) as typeof doc;
      restoredOnce = unsaved = true;
    }
  };
  let restoredOnce = false;
  const load = read().catch((e) => w3.window.showError(`Cameras: ${(e as Error).message ?? e}`));

  // ---- geometry ----------------------------------------------------------------------
  /** The ground a camera's Z offset counts from: smoothed, as the World Editor's (cameraground.ts). */
  const ground = (x: number, y: number) => cameraGroundAt(t, x, y);
  /** The ground a camera's marker stands on, drawn and taken alike: the ground itself (cameraground.ts markerGroundAt). */
  const markerGround = (x: number, y: number) => markerGroundAt(t, x, y);
  /** How high a camera's target stands: its height offset over the ground. */
  const targetZ = (c: Camera) => ground(c.targetX, c.targetY) + (c.zOffset ?? 0);
  /** A camera whose target has numbers (else it has no marker or circle). */
  const drawable = (c: Camera) => [c.targetX, c.targetY, targetZ(c), c.distance].every(Number.isFinite) && c.distance > 0;
  /** The editor view that shows what the camera sees (roll and near clipping included). */
  const toView = (camera: Camera): TerrainView => {
    const c = lookCamera(camera, ground);
    // The game camera looks along rotation/angle of attack; the view's yaw and
    // pitch point the other way, from the target to the eye.
    const pitch = -((wrap(c.angleOfAttack) + 180) % 360 - 180) * RAD;
    return {
      target: [c.targetX, c.targetY, ground(c.targetX, c.targetY) + c.zOffset],
      yaw: (c.rotation + 180) * RAD, pitch, distance: c.distance,
      fov: verticalFov(c.fieldOfView * RAD, ed.aspect()),
      roll: Number.isFinite(c.roll) ? c.roll! * RAD : 0,
      nearZ: Number.isFinite(c.nearZ) && c.nearZ! > 0 ? c.nearZ : undefined,
    };
  };
  const round = (v: number, k = 100) => Math.round(v * k) / k;
  /** The current view as a camera's placing values, unrounded. */
  const lookFromView = () => {
    const v = ed.view();
    return {
      targetX: v.target[0], targetY: v.target[1], zOffset: v.target[2] - ground(v.target[0], v.target[1]),
      rotation: wrap(v.yaw / RAD - 180), angleOfAttack: wrap(-v.pitch / RAD), distance: v.distance,
    };
  };
  /** Camera values from the current view. */
  const fromView = (): Partial<Camera> => {
    const v = ed.view();
    return {
      targetX: round(v.target[0]), targetY: round(v.target[1]), zOffset: round(v.target[2] - ground(v.target[0], v.target[1])),
      rotation: round(wrap(v.yaw / RAD - 180)), angleOfAttack: round(wrap(-v.pitch / RAD)), distance: round(v.distance),
      fieldOfView: round(horizontalFov(v.fov, ed.aspect()) / RAD),
    };
  };

  /** A free camera's height, from where it stands now. */
  const freeHeight = (c: Camera) => round(freeCameraAt(c, ground).posAbsoluteZ);
  /** The values of a free camera standing where `c` (a view's values, or a camera) has its eye. */
  const freeValues = (c: Parameters<typeof freeCameraAt>[0]): Partial<Camera> => {
    const f = freeCameraAt(c, ground);
    return { targetX: round(f.targetX), targetY: round(f.targetY), zOffset: round(f.zOffset), distance: f.distance, posAbsoluteZ: round(f.posAbsoluteZ) };
  };

  // ---- overlay -----------------------------------------------------------------------
  /** Takes the tab's drawing out of the view. */
  const clear = () => { ed.setShapes(null); ed.setRings(null); ed.setLabels(null); };
  const render = () => {
    if (!active) return;
    count.textContent = `${doc.cameras.length} cameras`;
    if (previewing) { clear(); return; }
    // As the World Editor's camera mode: each camera's model (as the Camera Objects layer draws it), and a green
    // circle round the target of each selected one.
    ed.setShapes(cameraMarkers(doc.cameras, markerGround, undefined, markerMesh));
    ed.setRings(selection.filter(drawable).map((c) => markerCamera(c, ground)).map((c) => ({ x: c.targetX, y: c.targetY, r: 0, rgb: SELECTED_RGB, outline: circleOutline(c.targetX, c.targetY, SELECTED_RADIUS * c.distance), crisp: true, wide: true })));
    ed.setLabels(doc.cameras.map((c) => ({ x: c.targetX, y: c.targetY, text: c.name })));
  };

  // ---- undo --------------------------------------------------------------------------
  /** Puts a new list of cameras in place as one undo step, with `chosen` (cameras of `after`) selected; undo selects
   *  the same places in `before`. */
  const commit = (before: Camera[], after: Camera[], chosen: Camera[]) => {
    const set = (v: Camera[], sel: Camera[]) => { doc.cameras = v; select(sel); unsaved = true; renderPanel(); render(); };
    set(after, chosen);
    // An open Trigger Editor takes renamed cameras' gg_cam_ names at once, and back with undo.
    const triggers = follow(before, after);
    const at = chosen.map((c) => after.indexOf(c));
    const pick = (list: Camera[]) => at.map((i) => list[i]).filter((c): c is Camera => !!c);
    ed.pushEdit({
      undo: () => { set(before, pick(before)); triggers?.undo(); },
      redo: () => { set(after, pick(after)); triggers?.redo(); },
      terrain: false, objects: false,
    });
  };
  /** A copy of `c` with `change`; a free camera that moved or turned gets its height from where it now stands (unless
   *  the change gives it one). */
  const changed = (c: Camera, change: Partial<Camera>): Camera => {
    const next = { ...structuredClone(c), ...change };
    if (isFreeCamera(next) && change.posAbsoluteZ === undefined && PLACING.some((k) => change[k] !== undefined && change[k] !== c[k])) next.posAbsoluteZ = freeHeight(next);
    return next;
  };
  /** Changes cameras (by copy) as one undo step; they stay selected. */
  const updateAll = (cams: Camera[], change: Partial<Camera> | ((c: Camera) => Partial<Camera>)) => {
    const copies = new Map(cams.map((c) => [c, names.copy(c, changed(c, typeof change === "function" ? change(c) : change))]));
    const after = doc.cameras.map((x) => copies.get(x) ?? x);
    commit(doc.cameras, after, selection.map((c) => copies.get(c) ?? c).filter((c) => after.includes(c)));
  };
  /** Changes one camera (by copy) as an undo step, and selects it alone. */
  const update = (c: Camera, change: Partial<Camera>) => {
    const copy = names.copy(c, changed(c, change));
    commit(doc.cameras, doc.cameras.map((x) => (x === c ? copy : x)), [copy]);
  };
  const uniqueName = (taken = new Set(doc.cameras.map((c) => c.name))) => {
    let i = taken.size + 1;
    while (taken.has(`Camera ${String(i).padStart(3, "0")}`)) i++;
    return `Camera ${String(i).padStart(3, "0")}`;
  };
  /** Set once the tab is gone with its view: a check still waiting then changes nothing. */
  let gone = false;
  /** Whether Enforce Camera Bounds is on (on until it is set, as in the World Editor). */
  const enforcing = () => w3.settings.get<boolean>("terrain.enforceCameraBounds", true) !== false;
  /** The map's camera bounds as its w3i has them; null without a w3i. A w3i that is there but can't be read holds
   *  nothing back and is named (unless `quiet`): its bounds aren't known. */
  const mapBounds = async (quiet = false): Promise<readonly number[] | null> => {
    try { return (await readMapDocStrict<{ cameraBounds?: number[] }>(w3, "map/war3map.w3i.json"))?.cameraBounds ?? null; } catch (e) {
      if (!quiet) w3.window.showWarning(`Enforce Camera Bounds couldn't be checked: ${(e as Error).message ?? e}`);
      return null;
    }
  };
  /** The bounds Enforce Camera Bounds holds a camera to; null with the switch off. */
  const enforcedBounds = async () => (enforcing() ? mapBounds() : null);
  /** The camera bounds a drag is held to, as last read (when the tab opens and at each press): a drag's steps can't
   *  wait for a file. */
  let knownBounds: readonly number[] | null = null;
  const learnBounds = () => void mapBounds(true).then((b) => { if (!gone) knownBounds = b; });
  /** Enforce Camera Bounds (lib/terrain/cameras.ts viewInCameraBounds): whether the view `v`, taken at the click,
   *  may not become a camera; says so, in the World Editor's words. */
  const viewRefused = async (v: Partial<Camera>): Promise<boolean> => {
    if (viewInCameraBounds(await enforcedBounds(), v.targetX ?? 0, v.targetY ?? 0)) return false;
    w3.window.showWarning(`${VIEW_OUTSIDE_BOUNDS} Turn off Enforce Camera Bounds to allow it.`);
    return true;
  };
  /** A value typed into the panel for `cams`, as one undo step. A Target X or Y past the camera bounds lands on the
   *  bound while Enforce Camera Bounds is on, as in the World Editor's Camera Properties (targetInCameraBounds);
   *  cameras that went while the bounds were read are left out. */
  const typeValue = async (cams: Camera[], key: CameraField, typed: string) => {
    // A value war3map.w3c can't hold is refused with a word, before anything changes (typedCameraValue).
    let t = typedCameraValue(doc.cameras, cams, key, typed);
    if ("refused" in t) {
      w3.window.showWarning(`Not changed: ${t.refused}`);
      renderPanel();
      return;
    }
    if (key === "targetX" || key === "targetY") {
      const [x, y] = targetInCameraBounds(await enforcedBounds(), t.value, t.value);
      if (gone || !ed.editable) return;
      // The cameras as they are after the wait: ones deleted meanwhile are left out.
      t = typedCameraValue(doc.cameras, cams, key, String(key === "targetX" ? x : y));
      if ("refused" in t) { renderPanel(); return; }
    }
    if (t.changing.length) updateAll(t.changing, { [key]: t.value });
    // The box shows what the camera has, not what was typed.
    else renderPanel();
  };
  /** Create from view, or (`free`) the World Editor's Create Free Camera: a camera standing where the view's eye is. */
  const create = async (free = false) => {
    const v = fromView(), clip = clipping.current();
    // The same view's own values for the free camera, unrounded: its place is worked out from them.
    const eye = free ? lookFromView() : null;
    if (await viewRefused(v) || gone || !ed.editable) return;
    const c: Camera = {
      targetX: 0, targetY: 0, zOffset: 0, rotation: 90, angleOfAttack: 304, distance: 1650, roll: 0, fieldOfView: 70,
      ...v, ...clip, name: uniqueName(), ...(eye ? { ...freeValues(eye), trailer: 1 } : {}),
    };
    commit(doc.cameras, [...doc.cameras, c], [c]);
  };
  /** Set from view: the camera takes the view's values, unless Enforce Camera Bounds refuses the view. The camera may
   *  have gone while the bounds were read (deleted, or put back by an undo): then nothing changes. */
  const setFromView = async (c: Camera) => {
    // A free camera stays one (as the World Editor's Set Camera To Current View keeps it).
    const eye = isFreeCamera(c) ? lookFromView() : null;
    const v = { ...fromView(), ...clipping.current() };
    if (await viewRefused(v) || gone || !ed.editable || !doc.cameras.includes(c)) return;
    update(c, eye ? { ...v, ...freeValues(eye) } : v);
  };
  /** Duplicate: a copy of each selected camera with every value but its name (a new one, as Create gives), after the
   *  originals; the copies are selected. One undo step. */
  const duplicate = () => {
    if (!selection.length) return;
    const taken = new Set(doc.cameras.map((c) => c.name));
    const copies = selection.map((c) => {
      const name = uniqueName(taken);
      taken.add(name);
      return { ...structuredClone(c), name };
    });
    commit(doc.cameras, [...doc.cameras, ...copies], copies);
  };
  /** Looks through a camera (the markers hidden until the next click on the map); `focus` gives the map the keys, which
   *  a value being typed keeps. */
  const preview = (c: Camera, focus = true) => { previewing = true; render(); ed.setView(toView(c)); if (focus) ed.focus(); };
  /** The view before a value being typed was shown through its camera: it comes back once the value is entered, the
   *  field is left, or the panel is made again (an undo, a save's reload, another selection), so the preview of a
   *  value never stays as the user's view. View (the button) is looking through a camera on purpose and stays. */
  let viewBeforeTyping: TerrainView | null = null;
  const previewTyped = (c: Camera) => { viewBeforeTyping ??= ed.view(); preview(c, false); };
  const endTypedPreview = () => {
    const v = viewBeforeTyping;
    if (!v) return;
    viewBeforeTyping = null;
    previewing = false;
    ed.setView(v);
    render();
  };

  // ---- pointer -----------------------------------------------------------------------
  /** The camera handle under the pointer: its model's camera (which aims it) or its arrow and target (which move it),
   *  found on the view as drawn (`client`: the pointer on the page); else a target near the ground point (x, y). */
  const hit = (x: number, y: number, client: [number, number]): { cam: Camera; part: "eye" | "target" } | null => {
    let best: { cam: Camera; part: "eye" | "target"; d: number } | null = null;
    const take = (cam: Camera, part: "eye" | "target", d: number) => {
      if (!best || d < best.d || (d === best.d && cam === selected)) best = { cam, part, d };
    };
    const [px, py] = client;
    const on = (p: number[]) => ed.project(p as [number, number, number]);
    for (const cam of doc.cameras) {
      const m = markerHandles(cam, markerGround);
      if (!m) continue;
      const tip = on(m.target), front = on(m.front), back = on(m.back);
      if (!tip || !front || !back) continue;
      // The box's half width on the view, at its front: the reach round the camera.
      const side = on(m.front.map((v, i) => v + (i === 2 ? m.width / 2 : 0)));
      const reach = Math.max(PICK_PX, side ? Math.hypot(side[0] - front[0], side[1] - front[1]) : 0);
      // The arrow first: where the two lie over each other (a camera seen along its view, as one just made from the
      // view is), a drag moves the camera rather than turning it.
      const arrowD = segmentDistance(px, py, tip, front);
      if (arrowD <= PICK_PX) take(cam, "target", arrowD);
      const camD = segmentDistance(px, py, front, back);
      if (camD <= reach && !(arrowD <= PICK_PX && arrowD <= camD + 2)) take(cam, "eye", camD);
    }
    if (best) return best;
    // Near a target on the ground, as before the models (a target under other cameras' models).
    const reach = Math.max(96, ed.view().distance / 60);
    let near: { cam: Camera; d: number } | null = null;
    for (const cam of doc.cameras) {
      const d = Math.hypot(x - cam.targetX, y - cam.targetY);
      if (d < reach && (!near || d < near.d)) near = { cam, d };
    }
    return near ? { cam: near.cam, part: "target" } : null;
  };
  /** A drag in progress: the target of every selected camera moves along, the eye turns the grabbed one only. */
  let drag: { part: "eye" | "target"; start: [number, number]; client: [number, number]; orig: Camera; others: Map<Camera, Camera>; moved: boolean } | null = null;

  // ---- toolbar -----------------------------------------------------------------------
  const count = h("span.muted");
  const hover = h("span.terrain-place-hint");
  const jump = h("select", { title: "Go to a camera", onchange: () => {
    const c = doc.cameras[Number(jump.value)];
    if (c) { select([c]); ed.lookAt(c.targetX, c.targetY); renderPanel(); render(); }
    jump.value = "";
  } });
  const panel = h("div.terrain-region-panel");
  const renderPanel = () => {
    // The field being typed in goes (without a blur event): its preview ends with it.
    endTypedPreview();
    jump.replaceChildren(h("option", { value: "" }, "Go to camera…"),
      ...doc.cameras.map((c, i) => [c, i] as const).sort(([a], [b]) => a.name.localeCompare(b.name)).map(([c, i]) => h("option", { value: String(i) }, c.name)));
    const c = selected, many = selection.length > 1;
    if (!c) {
      panel.replaceChildren(h("span.muted", {}, "Click a camera to select it, Shift+click for several · drag its arrow to move it, its camera to aim it · Del deletes"));
      return;
    }
    const name = many ? h("span.terrain-camera-count", { title: selection.map((x) => x.name).join(", ") }, `${selection.length} cameras`)
      : h("input.terrain-region-name", { type: "text", value: c.name, title: "Name (triggers use gg_cam_<name>)", onchange: () => {
        const v = (name as HTMLInputElement).value.trim();
        if (v && v !== c.name) update(c, { name: v });
      } });
    // Several selected: a field shows the value they share, or stays empty where they differ; a value typed goes to all.
    const free = selection.every(isFreeCamera);
    const fields = FIELDS.filter(([key]) => !free || !FREE_HIDDEN.includes(key)).map(([key, normalLabel, normalTitle]) => {
      const [label, title] = (free && FREE_LABELS[key]) || [normalLabel, normalTitle];
      // A classic camera has no depth of field values: 0, as a version 3 save gives it.
      const values = new Set(selection.map((x) => (x[key] as number | undefined) ?? 0));
      const shared = values.size === 1 ? round((c[key] as number | undefined) ?? 0) : null;
      const input = h("input.terrain-camera-value", {
        type: "number", step: "any", value: shared === null ? "" : String(shared), placeholder: shared === null ? "—" : "",
        title: shared === null ? `${title} (differs between the selected cameras)` : title,
        // Each value typed shows at once through the camera it's for (the last selected), before it's an edit.
        oninput: () => {
          const v = Number(input.value);
          if (input.value.trim() !== "" && storableFloat32(v)) previewTyped({ ...c, [key]: v });
        },
        onblur: () => endTypedPreview(),
        onchange: () => {
          endTypedPreview();
          void typeValue([...selection], key, input.value);
        },
      });
      return h("label.terrain-camera-field", { title }, label, input);
    });
    panel.replaceChildren(name,
      ...(free ? [h("span.muted.terrain-camera-free", { title: "A free camera is kept by where it stands, not by what it looks at" }, many ? "Free cameras" : "Free camera")] : []),
      h("button", { title: "Look through this camera", onclick: () => { clipping.lookThrough(c); preview(c); } }, "View"),
      // Several cameras made one by the view would be nothing but copies: this is for one.
      ...(many ? [] : [h("button", { title: "Take target, angles, distance, field of view and clipping from the current view", onclick: () => void setFromView(c) }, "Set from view")]),
      h("button", { title: many ? "A copy of each selected camera, with a new name" : "A copy of this camera, with a new name", onclick: () => { if (ed.editable) duplicate(); } }, "Duplicate"),
      h("button", { title: many ? "Delete the selected cameras (Del)" : "Delete this camera (Del)", onclick: () => deleteSelected() }, "Delete"),
      ...fields);
  };
  const deleteSelected = () => {
    if (!selection.length) return;
    const gone = new Set(selection);
    commit(doc.cameras, doc.cameras.filter((x) => !gone.has(x)), []);
  };
  /** The camera list in the map's order (lib/terrain/objectlist.ts): Select Next / Previous selects and shows one, Move
   *  Up / Down changes the selected one's place (one undo step; the order war3map.w3c keeps). */
  const listCommand = (cmd: ListCommand): string | null => {
    if (!doc.cameras.length) return "The map has no cameras.";
    if (cmd === "next" || cmd === "previous") {
      const c = stepInList(doc.cameras, selected, cmd === "next" ? 1 : -1)!;
      select([c]);
      ed.lookAt(c.targetX, c.targetY);
      renderPanel();
      render();
      return null;
    }
    if (!ed.editable) return "This map can't be changed here.";
    if (!selected) return "Select a camera first.";
    const moved = moveInList(doc.cameras, selected, cmd === "up" ? -1 : 1);
    if (!moved) return `${selected.name} is already ${cmd === "up" ? "first" : "last"} in the list.`;
    commit(doc.cameras, moved, [selected]);
    return null;
  };
  /** Free view: off again when the tab goes, with the view as it was. */
  const freeViewBox = h("input", { type: "checkbox", onchange: () => { ed.setFreeView(freeViewBox.checked); ed.focus(); } });
  const freeView = h("label.terrain-camera-freeview", {
    title: "Look around from where the view is, also upward, to stand close over the ground: dragging to turn turns in place, the wheel moves forward and back where you look. Off again, the view is as it was.",
  }, freeViewBox, " Free view");
  const toolbar = h("div.terrain-group-tools", {},
    h("button", { title: "New camera from the current view", onclick: () => { if (ed.editable) void create(); } }, "Create from view"),
    h("button", { title: "New free camera where the view is, looking the same way (the World Editor's Create Free Camera)", onclick: () => { if (ed.editable) void create(true); } }, "Create free camera"),
    freeView, jump, count, hover, panel);

  return {
    toolbar,
    activate() {
      active = true; previewing = false; learnBounds(); void load.then(() => { renderPanel(); render(); });
      if (!markerMesh) void cameraMarkerMesh((p) => w3.game.read(p, { shared: true })).then((m) => { if (!m || markerMesh) return; markerMesh = m; render(); });
    },
    deactivate() { endTypedPreview(); freeViewBox.checked = false; ed.setFreeView(false); active = false; drag = null; clear(); ed.host.style.cursor = ""; },
    pointerDown(p) {
      if (!ed.editable || !p.ground) return false;
      learnBounds();
      previewing = false;
      const [x, y] = p.ground;
      const g = hit(x, y, [p.event.clientX, p.event.clientY]);
      if (p.event.shiftKey) {
        // Shift+click adds a camera to the selection or takes it away; it doesn't drag.
        if (g) select(selection.includes(g.cam) ? selection.filter((c) => c !== g.cam) : [...selection, g.cam]);
        drag = null;
        renderPanel();
        render();
        return !!g;
      }
      // A click on one of the selected keeps them all (to drag them), the grabbed one last; elsewhere it alone.
      select(!g ? [] : selection.includes(g.cam) ? [...selection.filter((c) => c !== g.cam), g.cam] : [g.cam]);
      drag = g ? { part: g.part, start: [x, y], client: [p.event.clientX, p.event.clientY], orig: structuredClone(g.cam), others: new Map(selection.filter((c) => c !== g.cam).map((c) => [c, structuredClone(c)])), moved: false } : null;
      renderPanel();
      render();
      return !!g;
    },
    pointerMove(p) {
      if (!p.ground) return;
      const [x, y] = p.ground;
      if (!p.down || !drag || !selected) {
        const g = hit(x, y, [p.event.clientX, p.event.clientY]);
        hover.textContent = g ? `${g.cam.name} (${g.part === "eye" ? "camera: drag to aim" : "target: drag to move"})` : "";
        ed.host.style.cursor = g ? (selection.includes(g.cam) ? "grab" : "pointer") : "";
        return;
      }
      // A click (the ground under a still pointer can come out a hair apart) isn't a drag: it starts a few units off.
      // A click isn't a drag: it starts once the pointer has gone a few pixels. Selecting changes the panel above the
      // map, which can move the map under a still pointer, so the drag measures from where it starts, not the press.
      if (!drag.moved) {
        if (Math.hypot(p.event.clientX - drag.client[0], p.event.clientY - drag.client[1]) < 4) return;
        drag.moved = true;
        drag.start = [x, y];
        return;
      }
      const o = drag.orig, c = selected;
      if (drag.part === "target") {
        const dx = x - drag.start[0], dy = y - drag.start[1];
        // Enforce Camera Bounds: a step that would take a dragged target past the camera bounds is refused, and the
        // cameras stay where the last step left them, as the World Editor's dragged camera does (we-drive 2026-11-14:
        // the drag that took a camera from 2700 to 3117.1 with the switch off left it at 2805.0, short of the bound 2816).
        const held = enforcing() ? knownBounds : null;
        if (held && [o, ...drag.others.values()].some((was) => !viewInCameraBounds(held, round(was.targetX + dx), round(was.targetY + dy)))) return;
        c.targetX = round(o.targetX + dx);
        c.targetY = round(o.targetY + dy);
        for (const [cam, was] of drag.others) { cam.targetX = round(was.targetX + dx); cam.targetY = round(was.targetY + dy); }
      } else {
        // The camera turns round the target as the pointer goes round it, and comes nearer or goes farther with it:
        // the ground point under the pointer when the drag started (behind the model, which stands in the air) is
        // its handle.
        const r0 = Math.hypot(drag.start[0] - o.targetX, drag.start[1] - o.targetY), r1 = Math.hypot(x - o.targetX, y - o.targetY);
        if (r0 < 1 || r1 < 1) return;
        const turn = Math.atan2(y - o.targetY, x - o.targetX) - Math.atan2(drag.start[1] - o.targetY, drag.start[0] - o.targetX);
        if (isFreeCamera(o)) {
          // A free camera turns where it stands; nearer or farther means nothing to it.
          const rotation = round(wrap(o.rotation + turn / RAD));
          const [ex, ey, ez] = sightPoint(o, ground, 0);
          Object.assign(c, freeValues({ targetX: ex, targetY: ey, zOffset: ez - ground(ex, ey), distance: 0, rotation, angleOfAttack: o.angleOfAttack }), { rotation, posAbsoluteZ: o.posAbsoluteZ });
        } else {
          c.rotation = round(wrap(o.rotation + turn / RAD));
          c.distance = round(Math.max(CELL, o.distance * (r1 / r0)));
        }
      }
      render();
    },
    pointerUp() {
      const d = drag;
      drag = null;
      if (!d || !d.moved || !selected) return;
      // The live edit becomes one undo step: restore, then apply as an update.
      const moved = new Map([[selected, d.orig], ...(d.part === "target" ? d.others : [])]);
      const dragged = (c: Camera) => ({ targetX: c.targetX, targetY: c.targetY, zOffset: c.zOffset, rotation: c.rotation, distance: c.distance });
      const now = new Map([...moved.keys()].map((c) => [c, dragged(c)]));
      for (const [c, was] of moved) Object.assign(c, dragged(was));
      // A click whose pointer didn't take a camera anywhere is no edit.
      const touched = [...moved.keys()].filter((c) => (["targetX", "targetY", "rotation", "distance"] as const).some((k) => now.get(c)![k] !== c[k]));
      if (touched.length) updateAll(touched, (c) => now.get(c)!);
    },
    pointerLeave() { hover.textContent = ""; ed.host.style.cursor = ""; },
    // What the Camera Objects layer draws: the cameras as edited here, saved or not.
    async cameraObjects() { await load; return doc.cameras; },
    // Delete, Escape and the list keys come as the view's commands (their keys are bindings: Delete and Backspace,
    // Escape, Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+Page Up and Down by default).
    deleteSelection() {
      if (!selected) return false;
      deleteSelected();
      return true;
    },
    cancel() {
      if (!selected) return false;
      select([]); renderPanel(); render();
      return true;
    },
    listCommand,
    // The Object Manager's entries: the camera selected and shown, then renamed or deleted as with the panel's name
    // field and Delete button.
    async itemAction(name, action, to) {
      await load;
      const c = doc.cameras.find((x) => x.name === name) ?? doc.cameras.find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (!c) return `There's no camera "${name}" (it may have been renamed or deleted since).`;
      select([c]);
      ed.lookAt(c.targetX, c.targetY);
      renderPanel();
      render();
      if (action === "select") return null;
      if (!ed.editable) return "This map can't be changed here.";
      if (action === "delete") deleteSelected();
      else if (to && to !== c.name) update(c, { name: to });
      return null;
    },
    backup: () => (unsaved ? JSON.stringify(doc) : null),
    async save() {
      if (!unsaved) return;
      // Version 0 files (classic, or written empty) take the Reforged layout once they have cameras.
      if (doc.version < 3 && doc.cameras.length) doc.version = 3;
      if (doc.version >= 3) {
        for (const c of doc.cameras) {
          Object.assign(c, { localPitch: c.localPitch ?? 0, localYaw: c.localYaw ?? 0, localRoll: c.localRoll ?? 0, trailer: c.trailer ?? 0 });
          nameDepthOfField(c, true);
        }
      }
      const root = w3.workspace.project()!.root;
      const text = JSON.stringify({ format: "w3proj.cameras/1", ...doc });
      // The renames this save makes, taken with the text it writes.
      const saved = doc.cameras, renamed = names.renamedAtSave(saved);
      if (asJson) {
        const canonical = await w3.backend.invoke<string>("codec_canonicalize", { root, path: `${FILE}.json`, text });
        await w3.workspace.writeText(`${FILE}.json`, canonical);
      } else {
        await w3.backend.invoke("codec_write", { root, path: FILE, text });
      }
      if (doc.cameras === saved) unsaved = false;
      names.saved(saved);
      // The triggers follow the saved names (GUI parameters; script text after a question).
      if (renamed.pending.length || renamed.followed.length) await renameInTriggers(w3, "cam", renamed.pending, "cameras", renamed.followed);
    },
    async reloadFile(path) {
      if (!path.startsWith(FILE)) return false;
      await read();
      unsaved = false;
      select([]);
      if (active) { renderPanel(); render(); }
      return true;
    },
    dispose() { gone = true; clear(); ed.host.style.cursor = ""; },
  };
}
