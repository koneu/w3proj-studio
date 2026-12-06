import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { AREA_COMMAND, borderFlags, CANCEL_COMMAND, FACE_COMMAND, HELD_COMMANDS, joinSteps, MOUSE_CONTROLS, mouseControlOf, OBJECT_EDITOR_COMMAND, RECALL_COMMAND, runsAsCommand, scaled, selectionEditOf, turnOf } from "./selectionkeys";
import { commandsFor, defaultBindings, eventChord, keyLabel, mouseChord, mouseCommandsFor, primaryKey, UNDO_BINDINGS, UNDO_CONTEXT } from "../../lib/keybindings";
import { repoPath } from "../../lib/testhelpers/testutil";
import { CAMERA_STEPS, cameraMoveOf } from "./viewmodes";

// The selection's keys are the terrain viewer's default key bindings (extension.json), read as the view reads them:
// what a key is bound to under terrainFocus (lib/keybindings.ts commandsFor), then what those commands do.
const manifest = JSON.parse(readFileSync(repoPath("app", "src", "builtin", "terrain-viewer", "extension.json"), "utf8")) as { contributes: { keybindings: { key: string; command: string; when?: string }[] } };
const bindings = defaultBindings([], manifest.contributes.keybindings);
type Ev = { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey?: boolean };
const bound = (e: Ev) => { const c = eventChord({ ...e, shiftKey: !!e.shiftKey }); return c ? commandsFor(bindings, c, { terrainFocus: true }) : []; };
const selectionKey = (e: Ev) => selectionEditOf(bound(e));
const turnKey = (e: Ev) => turnOf(bound(e));
const isRecallKey = (e: Ev) => bound(e).includes(RECALL_COMMAND);
const isFaceKey = (e: Ev) => bound(e).includes(FACE_COMMAND);
const isObjectEditorKey = (e: Ev) => bound(e).includes(OBJECT_EDITOR_COMMAND);
const viewKeyCommand = (e: Ev) => bound(e).find(runsAsCommand) ?? null;
const FACE_KEY = keyLabel(primaryKey(bindings, FACE_COMMAND) ?? "");

const press = (key: string, more: Partial<{ code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) =>
  selectionKey({ key, code: more.code ?? "", ctrlKey: false, metaKey: false, altKey: false, ...more });

test("Ctrl+PageUp and PageDown move a doodad up and down", () => {
  assert.deepEqual(press("PageUp", { ctrlKey: true }), { raise: 16 });
  assert.deepEqual(press("PageDown", { ctrlKey: true }), { raise: -16 });
});

test("sizes: plus and minus all over, Home and End across, PageUp and PageDown upwards", () => {
  assert.deepEqual(press("+"), { scale: [0.05, 0.05, 0.05] });
  assert.deepEqual(press("-"), { scale: [-0.05, -0.05, -0.05] });
  assert.deepEqual(press("Home"), { scale: [0.05, 0.05, 0] });
  assert.deepEqual(press("End"), { scale: [-0.05, -0.05, 0] });
  assert.deepEqual(press("PageUp"), { scale: [0, 0, 0.05] });
  assert.deepEqual(press("PageDown"), { scale: [0, 0, -0.05] });
});

test("slash and star turn", () => {
  assert.deepEqual(press("/"), { rotate: 5 });
  assert.deepEqual(press("*"), { rotate: -5 });
});

test("the number pad with NumLock on nudges (the World Editor's Edit > Nudge Selection, we-drive 2026-11-13)", () => {
  assert.deepEqual(press("4", { code: "Numpad4" }), { nudge: [-8, 0] });
  assert.deepEqual(press("6", { code: "Numpad6" }), { nudge: [8, 0] });
  assert.deepEqual(press("8", { code: "Numpad8" }), { nudge: [0, 8] });
  assert.deepEqual(press("2", { code: "Numpad2" }), { nudge: [0, -8] });
  // The diagonals nudge both ways by the whole step (we-drive 2026-11-13: a tree 64 and 64).
  assert.deepEqual(press("7", { code: "Numpad7" }), { nudge: [-8, 8] });
  assert.deepEqual(press("9", { code: "Numpad9" }), { nudge: [8, 8] });
  assert.deepEqual(press("1", { code: "Numpad1" }), { nudge: [-8, -8] });
  assert.deepEqual(press("3", { code: "Numpad3" }), { nudge: [8, -8] });
});

test("Ctrl and the arrows aren't the nudge: in the World Editor they zoom and turn the camera", () => {
  for (const [key, code] of [["ArrowLeft", "ArrowLeft"], ["ArrowRight", "ArrowRight"], ["ArrowUp", "ArrowUp"], ["ArrowDown", "ArrowDown"], ["4", "Numpad4"], ["8", "Numpad8"]]) {
    assert.equal(press(key, { ctrlKey: true, code }), null, `ctrl+${code}`);
  }
  assert.equal(press("ArrowUp", { code: "Numpad8" }), null, "NumLock off: an arrow, which pans the view");
});

test("plain arrows and everything else stay out of it", () => {
  assert.equal(press("ArrowLeft", { code: "ArrowLeft" }), null, "they pan the view");
  assert.equal(press("a"), null);
  assert.equal(press("z", { ctrlKey: true }), null, "undo isn't ours");
  assert.equal(press("PageUp", { altKey: true }), null);
});

test("Select the Last Selection has no key: Space is the World Editor's selection brush (tabkeys.ts)", () => {
  const keys = { key: " ", code: "Space", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
  assert.equal(isRecallKey(keys), false);
  assert.equal(primaryKey(bindings, RECALL_COMMAND), undefined);
});

test("Shift+T turns the selection toward the pointer; T is the World Editor's Terrain palette, F its Fog Effects, Ctrl+T its Terrain", () => {
  const keys = { key: "T", code: "KeyT", ctrlKey: false, metaKey: false, altKey: false, shiftKey: true };
  assert.equal(FACE_KEY, "Shift+T");
  assert.equal(isFaceKey(keys), true);
  assert.equal(isFaceKey({ ...keys, key: "Unidentified" }), true, "WebKitGTK's unnamed key, by its code");
  assert.equal(isFaceKey({ ...keys, key: "t", shiftKey: false }), false, "plain T is the Terrain tab");
  assert.equal(isFaceKey({ ...keys, ctrlKey: true }), false);
  assert.equal(isFaceKey({ ...keys, altKey: true }), false);
  assert.equal(isFaceKey({ ...keys, key: "f", code: "KeyF", shiftKey: false }), false);
  // No View key and no selection key takes Shift+T.
  assert.equal(viewKeyCommand(keys), null);
  assert.equal(bindings.some((b) => b.key === "shift+t" && runsAsCommand(b.command)), false);
  assert.equal(turnKey(keys), null);
  assert.equal(selectionKey(keys), null);
});

test("Ctrl+F1 is the Object Editor, plain F1 isn't", () => {
  const keys = { key: "F1", code: "F1", ctrlKey: true, metaKey: false, altKey: false };
  assert.equal(isObjectEditorKey(keys), true);
  assert.equal(isObjectEditorKey({ ...keys, ctrlKey: false }), false);
  assert.equal(isObjectEditorKey({ ...keys, altKey: true }), false);
});

test("the border flag follows where a doodad stands, and leaves the others alone", () => {
  assert.equal(borderFlags(2, true), 3);
  assert.equal(borderFlags(3, false), 2);
  assert.equal(borderFlags(6, true), 7, "visible and fixed height stay");
  assert.equal(borderFlags(7, false), 6);
  assert.equal(borderFlags(3, true), 3);
});

test("joined steps undo backwards and redo forwards", () => {
  const log: string[] = [];
  const step = (name: string, objects: boolean) => ({ undo: () => log.push("undo " + name), redo: () => log.push("redo " + name), terrain: false, objects });
  const held = joinSteps(joinSteps(step("a", false), step("b", false)), step("c", true));
  held.undo();
  held.redo();
  assert.deepEqual(log, ["undo c", "undo b", "undo a", "redo a", "redo b", "redo c"]);
  assert.equal(held.objects, true);
  assert.equal(held.terrain, false);
  // c's objects are drawn by the rebuild after an undo, so the joined step is too.
  assert.equal(held.listOps, false);
});

test("joined steps that draw their objects themselves still do; one that needs the rebuild makes the whole step need it", () => {
  const step = (objects: boolean, listOps?: boolean) => ({ undo: () => {}, redo: () => {}, terrain: false, objects, ...(listOps === undefined ? {} : { listOps }) });
  assert.equal(joinSteps(step(true, true), step(true, true)).listOps, true);
  assert.equal(joinSteps(step(false), step(true, true)).listOps, true, "a step without objects needs nothing");
  assert.equal(joinSteps(step(true, true), step(true)).listOps, false);
});

test("H and V mirror, Ctrl+NumPad * and / and Shift+R turn, but Ctrl+V is still paste and R the Regions tab", () => {
  const keys = { code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
  assert.equal(turnKey({ ...keys, key: "h" }), "mirrorX");
  assert.equal(turnKey({ ...keys, key: "v" }), "mirrorY");
  assert.equal(turnKey({ ...keys, key: "r" }), null, "R is the World Editor's Region palette");
  assert.equal(turnKey({ ...keys, key: "*", code: "NumpadMultiply", ctrlKey: true }), "cw", "the World Editor's Rotate Paste 90 CW");
  assert.equal(turnKey({ ...keys, key: "/", code: "NumpadDivide", ctrlKey: true }), "ccw", "its Rotate Paste 90 CCW");
  assert.equal(turnKey({ ...keys, key: "R", shiftKey: true }), "ccw");
  assert.equal(turnKey({ ...keys, key: "v", ctrlKey: true }), null);
  assert.equal(turnKey({ ...keys, key: "a" }), null);
});

test("keys the webview calls Unidentified (WebKitGTK) go by the physical key (lib/keys.ts)", () => {
  assert.deepEqual(press("Unidentified", { code: "NumpadAdd" }), { scale: [0.05, 0.05, 0.05] });
  assert.deepEqual(press("Unidentified", { code: "NumpadDivide" }), { rotate: 5 });
  assert.deepEqual(press("Unidentified", { code: "PageUp", ctrlKey: true }), { raise: 16 });
  const plain = { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
  assert.equal(isFaceKey({ key: "Unidentified", code: "KeyT", ...plain, shiftKey: true }), true);
  assert.equal(isObjectEditorKey({ key: "Unidentified", code: "F1", ...plain, ctrlKey: true }), true);
  assert.equal(turnKey({ key: "Unidentified", code: "KeyR", ...plain, shiftKey: true }), "ccw");
});

test("mouse controls by default: the right button pans, with Ctrl turns, with Shift zooms, with Ctrl+Shift clips; Alt and Ctrl with the left move and face", () => {
  type M = Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }>;
  const CAMERA = ["translate", "rotate", "zoom", "clip"];
  const control = (button: number, mods: M = {}, selection = true) => {
    const chord = mouseChord({ type: "mousedown", button, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
    const ids = chord ? mouseCommandsFor(bindings, chord, { terrainFocus: true }) : [];
    return mouseControlOf(ids, (c) => CAMERA.includes(c) || selection);
  };
  // we-drive 2026-11-29 (spec camera-mouse): the right button's drags, the most modifiers named first.
  assert.equal(control(2), "translate");
  assert.equal(control(2, { ctrlKey: true }), "rotate");
  assert.equal(control(2, { metaKey: true }), "rotate", "Cmd counts as Ctrl");
  assert.equal(control(2, { shiftKey: true }), "zoom");
  assert.equal(control(2, { ctrlKey: true, shiftKey: true }), "clip");
  // The editor's middle button does nothing to the camera.
  assert.equal(control(1), null);
  assert.equal(control(0, { altKey: true }), "moveToPointer");
  assert.equal(control(0, { ctrlKey: true }), "rotateToPointer");
  assert.equal(control(0, { metaKey: true }), "rotateToPointer", "Cmd counts as Ctrl");
  assert.equal(control(0, { ctrlKey: true, altKey: true }), "moveToPointer", "Alt first, as before");
  assert.equal(control(0, { altKey: true, shiftKey: true }), "moveToPointer");
  assert.equal(control(0, { altKey: true }, false), null, "nothing selected: the left button's own (select, box)");
  for (const mods of [{}, { shiftKey: true }] as M[]) assert.equal(control(0, mods), null, JSON.stringify(mods));
  assert.equal(control(3), null, "back and forward do nothing");
  // The wheel zooms, with or without Shift or Alt; Wheel Up comes nearer. With Ctrl it is the World Editor's Adjust
  // Clipping (we-drive 2026-11-23: Ctrl and the wheel left the distance at 3000), which wins over the zoom.
  const wheel = (deltaY: number, mods: M = {}) => {
    const chord = mouseChord({ type: "wheel", button: 0, deltaY, ctrlKey: false, altKey: false, shiftKey: false, ...mods });
    return chord ? mouseCommandsFor(bindings, chord, { terrainFocus: true }) : [];
  };
  assert.deepEqual(wheel(-100), ["w3.terrain.camera.zoomIn"]);
  assert.deepEqual(wheel(100, { shiftKey: true }), ["w3.terrain.camera.zoomOut"]);
  assert.deepEqual(cameraMoveOf(wheel(100, { ctrlKey: true })), { clip: { farther: true } });
  assert.deepEqual(cameraMoveOf(wheel(-100, { ctrlKey: true })), { clip: { farther: false } });
  assert.deepEqual(cameraMoveOf(wheel(-100, { metaKey: true })), { clip: { farther: false } }, "Cmd counts as Ctrl");
  // Control: the plain wheel is still the zoom.
  assert.deepEqual(cameraMoveOf(wheel(100)), { zoom: CAMERA_STEPS.zoom });
  // Their commands are held, not run, and declared.
  const declared = new Set((manifest as unknown as { contributes: { commands: { id: string }[] } }).contributes.commands.map((c) => c.id));
  for (const id of [...Object.values(MOUSE_CONTROLS), AREA_COMMAND]) { assert.ok(HELD_COMMANDS.has(id), id); assert.ok(declared.has(id), id); assert.equal(runsAsCommand(id), false, id); }
});

test("Undo's keys reach the map too (its editor says undoKeys), but the view doesn't run them: the editor's handler does", () => {
  // With the workbench's Undo and Redo bindings, Ctrl+Z on the canvas is bound to workbench.undo there; run by the view
  // as one of "the other commands bound here" as well, a resize was undone twice (app-smoke resizeUndo).
  const all = [...defaultBindings([], UNDO_BINDINGS), ...bindings];
  const ctx = { terrainFocus: true, [UNDO_CONTEXT]: true };
  for (const chord of ["ctrl+z", "ctrl+y", "ctrl+shift+z"]) {
    const ids = commandsFor(all, chord, ctx);
    assert.ok(ids.length > 0, `${chord} is bound on the map (control)`);
    assert.equal(ids.find(runsAsCommand), undefined, chord);
  }
});

test("Escape cancels; A held is no area key (the World Editor's drag with A held is its box select of objects)", () => {
  const plain = { code: "", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false };
  assert.deepEqual(bound({ ...plain, key: "Escape" }), [CANCEL_COMMAND]);
  // we-drive, verify round 3 (2026-11-13): a box dragged over two trees with A held selected both, Delete removed them.
  for (const key of [{ key: "a" }, { key: "A", shiftKey: true }, { key: "Unidentified", code: "KeyA" }]) {
    assert.equal(bound({ ...plain, ...key }).includes(AREA_COMMAND), false, JSON.stringify(key));
  }
  // The command is still there to be given a key (Keyboard Shortcuts), and the manifest binds nothing to it.
  const manifestBindings = manifest.contributes.keybindings;
  assert.equal(manifestBindings.some((b) => b.command === AREA_COMMAND), false);
  assert.ok(manifestBindings.some((b) => b.command === CANCEL_COMMAND), "control: the manifest's bindings are read");
  assert.equal(runsAsCommand(CANCEL_COMMAND), false);
});

test("a size has a floor, and no drift from adding fractions", () => {
  assert.deepEqual(scaled([1, 1, 1], [0.05, 0.05, 0]), [1.05, 1.05, 1]);
  assert.deepEqual(scaled([0.05, 0.05, 0.05], [-0.05, -0.05, -0.05]), [0.05, 0.05, 0.05]);
  assert.deepEqual(scaled([1.1, 1, 1], [0.1, 0, 0]), [1.2, 1, 1]);
});
