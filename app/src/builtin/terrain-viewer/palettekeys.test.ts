import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { PALETTE_COMMANDS, paletteCommandOf } from "../../lib/terrain/palettecmds";
import { KEY_COMMANDS, runsAsCommand } from "./selectionkeys";
import { commandsFor, defaultBindings, eventChord } from "../../lib/keybindings";
import { repoPath } from "../../lib/testhelpers/testutil";

// The brush size, brush shape and current player keys as the view reads them: the terrain viewer's default bindings
// (extension.json) under terrainFocus, the winner first. The keys are the World Editor's Configure Controls (we-drive,
// 2026-11-29): see lib/terrain/palettecmds.ts.
const manifest = JSON.parse(readFileSync(repoPath("app", "src", "builtin", "terrain-viewer", "extension.json"), "utf8")) as {
  contributes: { commands: { id: string; title: string; when?: string }[]; keybindings: { key: string; command: string; when?: string }[] };
};
const bindings = defaultBindings([], manifest.contributes.keybindings);
const bound = (key: string, ctrl = false) => {
  const c = eventChord({ key, code: "", ctrlKey: ctrl, metaKey: false, altKey: false, shiftKey: false });
  return c ? commandsFor(bindings, c, { terrainFocus: true }) : [];
};
const asked = (key: string, ctrl = false) => paletteCommandOf(bound(key, ctrl));

test("Set Brush Size keys are the World Editor's: Ctrl+1, 2, 3 are sizes 1, 2, 3, Ctrl+4 is 5 and Ctrl+5 is 8", () => {
  assert.deepEqual(asked("1", true), { size: 1 });
  assert.deepEqual(asked("2", true), { size: 2 });
  assert.deepEqual(asked("3", true), { size: 3 });
  assert.deepEqual(asked("4", true), { size: 5 });
  assert.deepEqual(asked("5", true), { size: 8 });
  // Sizes 4, 6 and 7 are commands without a key there.
  for (const n of [4, 6, 7]) {
    assert.deepEqual(PALETTE_COMMANDS[`w3.terrain.brushSize${n}`], { size: n });
    assert.equal(bindings.some((b) => b.command === `w3.terrain.brushSize${n}`), false);
  }
});

test("brush shape keys: Ctrl+[ circle, Ctrl+] square, Ctrl+6 toggles", () => {
  assert.deepEqual(asked("[", true), { shape: "round" });
  assert.deepEqual(asked("]", true), { shape: "square" });
  assert.deepEqual(asked("6", true), { shape: "toggle" });
});

test("Set Current Player: 1 to 9 are players 1 to 9, 0 is 10, - is 11, = is 12, [ Neutral Hostile, ] Neutral Passive", () => {
  for (let n = 1; n <= 9; n++) assert.deepEqual(asked(String(n)), { player: n - 1 }, `key ${n}`);
  assert.deepEqual(asked("0"), { player: 9 });
  assert.deepEqual(asked("-"), { player: 10 });
  assert.deepEqual(asked("="), { player: 11 });
  assert.deepEqual(asked("["), { player: 24 });
  assert.deepEqual(asked("]"), { player: 27 });
  // The same keys still do what they did where no tab takes them: - scales, [ and ] turn the selection.
  assert.ok(bound("-").includes("w3.terrain.selection.scaleDown"));
  assert.ok(bound("[").includes("w3.terrain.selection.rotateLeft"));
  assert.ok(bound("]").includes("w3.terrain.selection.rotateRight"));
  // A digit with Ctrl is a brush size, not a player.
  assert.ok(!("player" in (asked("1", true) ?? {})));
});

test("every palette command is a command with a title, is the view's own key command and isn't run twice as a plain command", () => {
  const listed = new Map(manifest.contributes.commands.map((c) => [c.id, c]));
  for (const id of Object.keys(PALETTE_COMMANDS)) {
    assert.ok(listed.get(id)?.title, `${id} is in extension.json`);
    assert.equal(listed.get(id)?.when, "terrain", `${id} needs a terrain editor`);
    assert.ok(KEY_COMMANDS.has(id), `${id} is a key command of the view`);
    assert.equal(runsAsCommand(id), false, `${id} is taken by the tab, not run as a command`);
  }
  // Control: a command that isn't one finds nothing.
  assert.equal(paletteCommandOf(["w3.terrain.toggleBlight"]), null);
  assert.equal(paletteCommandOf([]), null);
});
