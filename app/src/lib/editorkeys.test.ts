// The list keys of the Import Manager, the Trigger Editor and the Object Editor are commands with default keys under
// their editor's context (extension.json), not handlers that compare keys: they show in Keyboard Shortcuts, can be
// rebound or taken away, and a text field keeps its own Ctrl+A, Ctrl+C, Ctrl+X, Ctrl+V and Delete.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { commandsFor, defaultBindings, effectiveBindings, eventChord, targetContext, userRules } from "./keybindings";
import { repoPath } from "./testhelpers/testutil";

type Manifest = { contributes: { commands: { id: string; hidden?: boolean }[]; keybindings: { key: string; command: string; when?: string }[] } };
const load = (dir: string) => {
  const m = JSON.parse(readFileSync(repoPath("app", "src", "builtin", dir, "extension.json"), "utf8")) as Manifest;
  return { dir, ...m.contributes };
};
const EDITORS = [
  { ...load("import-manager"), context: "importManager", keys: { "ctrl+a": "w3.imports.selectAll", delete: "w3.imports.removeSelected" } },
  {
    ...load("trigger-editor"), context: "triggerEditor",
    keys: { delete: "w3.triggers.deleteItem", "ctrl+c": "w3.triggers.copyItem", "ctrl+x": "w3.triggers.cutItem", "ctrl+v": "w3.triggers.pasteItem", "ctrl+a": "w3.triggers.selectAll" },
  },
  {
    ...load("object-editor"), context: "objectList",
    keys: { delete: "w3.objects.list.remove", "ctrl+a": "w3.objects.list.selectAll", "ctrl+c": "w3.objects.list.copy", "ctrl+v": "w3.objects.list.paste" },
  },
];
const all = defaultBindings([], EDITORS.flatMap((e) => e.keybindings));
const press = (key: string, ctx: Record<string, unknown>, bindings = all) => {
  const chord = key === "delete" ? eventChord({ key: "Delete", ctrlKey: false, altKey: false, shiftKey: false }) : eventChord({ key: key.slice(5), ctrlKey: true, altKey: false, shiftKey: false });
  return chord ? commandsFor(bindings, chord, ctx) : [];
};

test("each editor's keys are bound to its commands under its own context", () => {
  for (const e of EDITORS) {
    for (const [key, command] of Object.entries(e.keys)) {
      assert.deepEqual(press(key, { [e.context]: true }).filter((c) => c === command), [command], `${e.dir} ${key}`);
      assert.ok(e.commands.some((c) => c.id === command && !c.hidden), `${command} is declared and shown in the palette`);
    }
  }
});

test("the keys do nothing outside their editor, nor in another editor's context", () => {
  for (const e of EDITORS) {
    for (const [key, command] of Object.entries(e.keys)) {
      assert.deepEqual(press(key, {}), [], `${key} with no editor`);
      const others = EDITORS.filter((o) => o !== e).map((o) => o.context);
      for (const c of others) assert.ok(!press(key, { [c]: true }).includes(command), `${command} in ${c}`);
    }
  }
});

test("in a text field the keys are not taken (inputFocus), so Ctrl+A, Ctrl+C, Ctrl+X, Ctrl+V and Delete stay the field's", () => {
  // The element a key went to, as the workbench reads it (targetContext): an input inside an editor says inputFocus.
  const inEditor = (tagName: string, context: string) => {
    const holder = { getAttribute: () => context, parentElement: null, closest: () => null };
    return { tagName, type: "text", closest: (s: string) => (s === "[data-key-context]" ? holder : null) } as unknown as EventTarget;
  };
  for (const e of EDITORS) {
    for (const tag of ["INPUT", "TEXTAREA"]) {
      const t = targetContext(inEditor(tag, e.context));
      assert.equal(t.inputFocus, true, tag);
      const ctx = { inputFocus: t.inputFocus, ...Object.fromEntries([...t.own].map((k) => [k, true])) };
      for (const key of Object.keys(e.keys)) assert.deepEqual(press(key, ctx), [], `${e.dir} ${key} in a ${tag}`);
    }
    // The list itself: not a field, the keys apply.
    const list = targetContext(inEditor("DIV", e.context));
    assert.equal(list.inputFocus, false);
    assert.ok(list.own.has(e.context));
  }
});

test("a user rebinds one: the new key runs it, the old key goes (with a removal) or stays; the command is the same", () => {
  const user = userRules([
    { key: "ctrl+shift+a", command: "w3.imports.selectAll", when: "importManager && !inputFocus" },
    { key: "ctrl+a", command: "-w3.imports.selectAll" },
    { key: "ctrl+d", command: "-w3.objects.list.copy" },
  ]).rules;
  const mine = effectiveBindings(all, user);
  const ctx = { importManager: true };
  assert.deepEqual(commandsFor(mine, "ctrl+shift+a", ctx), ["w3.imports.selectAll"]);
  assert.deepEqual(commandsFor(mine, "ctrl+a", ctx), [], "the removed default no longer selects");
  assert.deepEqual(commandsFor(mine, "ctrl+a", { objectList: true }), ["w3.objects.list.selectAll"], "other editors keep theirs");
  // Control: with the default bindings alone, the new key does nothing, so the test can fail.
  assert.deepEqual(commandsFor(all, "ctrl+shift+a", ctx), []);
  // Removing a command's keys takes them all away, and only its own.
  const none = effectiveBindings(all, userRules([{ command: "-w3.objects.list.copy" }]).rules);
  assert.deepEqual(commandsFor(none, "ctrl+c", { objectList: true }), []);
  assert.deepEqual(commandsFor(none, "ctrl+v", { objectList: true }), ["w3.objects.list.paste"]);
});
