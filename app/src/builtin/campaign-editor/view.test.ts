// The Campaign Editor's form with text typed into it while it saves, and while the workspace changes. Runs the editor
// itself (the provider activate registers) on a small fake page: elements that keep their listeners and values.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { EditorInstance, ExtensionContext, W3Api } from "../../extensions/api";
import { activate } from "./index";

class FakeElement {
  className = ""; hidden = false; style = {}; value = ""; checked = false; tabIndex = 0; isConnected = false; scrollTop = 0;
  dataset: Record<string, string | undefined> = {};
  attrs = new Map<string, string>();
  listeners = new Map<string, ((e: unknown) => void)[]>();
  classList = { toggle() {}, add() {}, remove() {}, contains: () => false };
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  addEventListener(k: string, f: (e: unknown) => void) { this.listeners.set(k, [...(this.listeners.get(k) ?? []), f]); }
  append() {} replaceChildren() {} focus() {} querySelector() { return null; }
  fire(k: string) { for (const f of this.listeners.get(k) ?? []) f({}); }
}
const created: FakeElement[] = [];
const g = globalThis as Record<string, unknown>;
g.HTMLTextAreaElement ??= class {};
g.HTMLInputElement ??= class {};
g.document = { createElement: () => { const e = new FakeElement(); created.push(e); return e; }, createTextNode: () => ({}), activeElement: null, body: {} };

const INFO = { format: "w3proj.campaign/1", version: 3, campaignVersion: 1, editorVersion: 6116, name: "Orig", difficulty: "Normal", author: "", description: "",
  flags: 1, background: 2, backgroundPath: "", minimapPath: "", ambientSound: 3, ambientSoundPath: "", fogStyle: 0, fogStartZ: 0, fogEndZ: 0, fogDensity: 0, fogColor: [0, 0, 0, 0], race: 0,
  chapters: [], mapOrder: [] };

/** The campaign editor on a campaign project. `files`: the project's file list (the test changes it); `dirty`: what the
 *  tab was told; `writes`: the texts saved; `finishWrite`: lets the pending write end. */
async function open(wts: string | null = null) {
  const none = { dispose() {} };
  const changeHandlers: (() => void)[] = [];
  const files: { path: string }[] = [{ path: "map/war3campaign.w3f.json" }];
  const table = { text: wts };
  const dirty: boolean[] = [];
  const writes: string[] = [];
  let release: () => void = () => {};
  let hold = false;
  let provider: { resolve(el: unknown, doc: unknown): Promise<EditorInstance> } | null = null;
  const w3 = {
    commands: { register: () => none, execute: async () => {} },
    views: { register: () => none, refresh: () => {} },
    mcp: { registerTool: () => none },
    services: { get: async () => ({}) },
    keybindings: { commandsFor: () => [] },
    settings: { get: () => undefined },
    game: { readText: async () => { throw new Error("no game"); } },
    window: { showError: async () => {}, showWarning: async () => undefined },
    backend: { invoke: async (cmd: string, a: { text?: string }) => (cmd === "codec_canonicalize" ? a.text : []) },
    workspace: {
      project: () => ({ root: "/c" }), files: () => files, refresh: async () => {},
      readBytes: async () => { if (table.text === null) throw Object.assign(new Error("none"), { code: "ENOENT" }); return new TextEncoder().encode(table.text); },
      writeBytes: async (_p: string, b: Uint8Array) => { table.text = new TextDecoder().decode(b); },
      onDidChange: (f: () => void) => { changeHandlers.push(f); return none; }, onDidSave: () => none,
    },
    editors: { registerProvider: (_id: string, p: typeof provider) => { provider = p; return none; }, open: async () => {} },
  } as unknown as W3Api;
  activate(w3, { extensionId: "w3.campaignEditor", extensionPath: null, subscriptions: [] } as ExtensionContext);
  const doc = {
    path: "map/war3campaign.w3f.json", readOnly: false,
    readText: async () => JSON.stringify(wts === null ? INFO : { ...INFO, name: "TRIGSTR_001" }),
    setDirty: (d: boolean) => { dirty.push(d); },
    writeText: (t: string) => { writes.push(t); return hold ? new Promise<void>((r) => { release = r; }) : Promise.resolve(); },
  };
  created.length = 0;
  const instance = await provider!.resolve(new FakeElement(), doc);
  await tick();
  /** The text fields of the form (Name first). */
  const fields = () => created.filter((e) => e.className === "form-input");
  return {
    instance, table, dirty, writes, files, fields, changeHandlers,
    holdWrites: () => { hold = true; },
    finishWrite: () => release(),
    /** Types `text` into the Name field on the page now (the first of the form's four text fields, in the last draw),
     *  as the page does: its value, then `input`. */
    type(text: string) { const name = fields().at(-4)!; name.value = text; name.fire("input"); },
  };
}
const tick = () => new Promise((r) => setTimeout(r, 5));
const nameOf = (text: string) => (JSON.parse(text) as { name: string }).name;

test("text typed into a still-focused field while a save writes stays unsaved", async () => {
  const t = await open();
  t.type("a");
  assert.equal(t.dirty.at(-1), true);
  t.holdWrites();
  const saving = t.instance.save!();
  await tick();
  t.type("ab"); // during the write; the field keeps its focus
  t.finishWrite();
  await saving;
  assert.equal(t.dirty.at(-1), true, "the tab says unsaved: the file holds the text of the save's start");
  assert.equal(nameOf(t.writes[0]), "a");
});

test("text typed after a save is a step of its own: undo takes back only it", async () => {
  const t = await open();
  t.type("a");
  await t.instance.save!();
  assert.equal(t.dirty.at(-1), false);
  t.type("ab");
  assert.equal(t.dirty.at(-1), true);
  t.instance.undo!();
  await tick();
  assert.equal(t.dirty.at(-1), false, "undo is back at the saved text");
  await t.instance.save!();
  assert.equal(nameOf(t.writes.at(-1)!), "a");
});

test("a change of another file keeps the typed text and the focus: the fields aren't drawn again", async () => {
  const t = await open();
  t.type("typed");
  const drawn = created.length;
  t.files.push({ path: "map/war3map.j" });
  for (const f of t.changeHandlers) f();
  await tick();
  assert.equal(created.length, drawn, "no field was made anew");
});

test("a change of the campaign's maps draws the form again", async () => {
  const t = await open();
  const drawn = created.length;
  t.files.push({ path: "maps/One/w3proj.toml" });
  for (const f of t.changeHandlers) f();
  await tick();
  assert.ok(created.length > drawn, "the form was drawn anew");
});

const WTS = "STRING 1\r\n{\r\nOrig\r\n}\r\n";

test("a string table text typed while a save writes isn't written by it", async () => {
  const t = await open(WTS);
  t.type("a");
  t.holdWrites();
  const saving = t.instance.save!();
  await tick();
  t.type("ab");
  t.finishWrite();
  await saving;
  assert.match(t.table.text!, /\na\r?\n/, "the table holds the text of the save's start");
  assert.equal(t.dirty.at(-1), true);
  t.instance.undo!();
  await tick();
  assert.equal(t.dirty.at(-1), false, "undone to what the file holds");
});

test("undo after a save brings a string table's old text back, and the next save writes it", async () => {
  const t = await open(WTS);
  t.type("a");
  await t.instance.save!();
  assert.match(t.table.text!, /\na\r?\n/);
  t.instance.undo!();
  await tick();
  assert.equal(t.dirty.at(-1), true);
  await t.instance.save!();
  assert.match(t.table.text!, /\nOrig\r?\n/);
});
