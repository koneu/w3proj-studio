// The Terrain Layout editor when Apply or an undo is refused or fails: the user's draft stays (it took work to draw), the
// reason is said, and a layout on disk that changed under it (the change failed halfway) is told. A rename whose
// question outlived the tab changes nothing. Runs the editor itself on a small fake page.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { W3Api } from "../../extensions/api";
import { layoutEditor, sameLayout, type LayoutEditorState, type LayoutOps, type LayoutState } from "./editor";

class FakeElement {
  className = ""; hidden = false; style = {}; value = ""; clientWidth = 0; clientHeight = 0;
  attrs = new Map<string, string>();
  listeners = new Map<string, ((e: unknown) => void)[]>();
  children: unknown[] = [];
  classList = { toggle() {}, add() {}, remove() {}, contains: () => false };
  setAttribute(k: string, v: string) { this.attrs.set(k, v); }
  addEventListener(k: string, f: (e: unknown) => void) { this.listeners.set(k, [...(this.listeners.get(k) ?? []), f]); }
  append(...c: unknown[]) { this.children.push(...c); }
  replaceChildren(...c: unknown[]) { this.children = c; }
  focus() {} setPointerCapture() {} getContext() { return null; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 600, height: 400 }; }
  fire(k: string, e: unknown = {}) { for (const f of this.listeners.get(k) ?? []) f(e); }
}
const created: FakeElement[] = [];
const g = globalThis as Record<string, unknown>;
g.HTMLTextAreaElement ??= class {};
g.ResizeObserver ??= class { observe() {} disconnect() {} };
g.document = { createElement: () => { const e = new FakeElement(); created.push(e); return e; }, createTextNode: (t: string) => ({ text: t }) };

const text = (n: unknown): string => (n && typeof n === "object" && "text" in n ? String((n as { text: string }).text) : n instanceof FakeElement ? n.children.map(text).join("") : "");

const sub = (name: string, x: number, w: number) => ({ name, x, y: 0, w, h: 8, open: true, halo: false, idRanges: [[0, 9]] as [number, number][], bytes: 100 });
const one = (): LayoutState => ({ layout: "split", canvas: [8, 8], subterrains: [sub("main", 0, 8)], partial: false, error: null });
const halved = (): LayoutState => ({ layout: "split", canvas: [8, 8], subterrains: [sub("main", 0, 4), sub("east", 4, 4)], partial: false, error: null });

/** The editor on a layout `disk()` returns; `ops.apply` and `ops.undo` run what the test gives them. */
async function open(disk: { now: LayoutState }, ops: Partial<LayoutOps> = {}) {
  const said: string[] = [];
  const states: (LayoutEditorState | null)[] = [];
  let reads = 0;
  const asks = { box: (): Promise<string | undefined> => Promise.resolve(undefined) };
  const w3 = {
    workspace: { project: () => ({ root: "/p" }), onDidChange: () => ({ dispose() {} }) },
    window: { showWarning: async (m: string) => { said.push(m); }, showError: async (m: string) => { said.push(m); }, showInfo: async () => {}, inputBox: () => asks.box() },
  } as unknown as W3Api;
  const full: LayoutOps = {
    readState: async () => { reads++; return structuredClone(disk.now); },
    picture: async () => null,
    preview: async () => ({ written: [], removed: [], subterrains: [], moves: [] }),
    previewSplit: async () => ({ written: [], removed: [], subterrains: [], moves: [] }),
    apply: async () => 1,
    undo: async () => {},
    split: async () => {},
    seams: async () => [],
    ...ops,
  };
  created.length = 0;
  const el = new FakeElement();
  const editor = layoutEditor(w3, el as unknown as HTMLElement, full, (s) => states.push(s));
  await flush();
  const latest = (prop: string) => created.filter((e) => e.attrs.get("data-layout") === prop).at(-1)!;
  const side = () => created.find((e) => e.className === "layout-side")!;
  const stage = created.find((e) => e.className === "layout-stage")!;
  return { editor, asks, said, states, reads: () => reads, click: (prop: string) => latest(prop).fire("click"), sideText: () => text(side()), stage, last: () => states.at(-1)! };
}
const flush = () => new Promise((r) => setTimeout(r, 5));

test("sameLayout tells another rectangle, another canvas and a kind change; not the object", () => {
  assert.equal(sameLayout(one(), one()), true);
  assert.equal(sameLayout(one(), halved()), false);
  assert.equal(sameLayout(one(), { ...one(), canvas: [9, 8] }), false);
  assert.equal(sameLayout(one(), { ...one(), layout: "flat" }), false);
});

test("a refused Apply keeps the draft and says why; the layout on disk is the same, so nothing is called stale", async () => {
  const t = await open({ now: one() }, { apply: async () => { throw new Error("Change Subterrains: save the open files first."); } });
  t.click("cols+");
  assert.equal(t.last()?.draft.length, 2, "the cut is drawn");
  t.click("apply");
  await flush();
  assert.equal(t.last()?.draft.length, 2, "the draft is still there");
  assert.equal(t.last()?.pending, true);
  assert.ok(t.said.some((m) => /save the open files first/.test(m)), `said ${t.said}`);
  assert.doesNotMatch(t.sideText(), /changed on disk/);
});

test("an Apply that failed halfway: the draft stays and says the layout on disk changed", async () => {
  const disk = { now: one() };
  const t = await open(disk, { apply: async () => { disk.now = halved(); throw new Error("Change Subterrains: writing failed."); } });
  t.click("cols+");
  t.click("apply");
  await flush();
  assert.equal(t.last()?.draft.length, 2, "the draft is kept");
  assert.match(t.sideText(), /changed on disk/);
});

test("a refused undo keeps the draft and the step", async () => {
  const disk = { now: one() };
  const t = await open(disk, { apply: async () => { disk.now = halved(); return 7; }, undo: async () => { disk.now = one(); throw new Error("files changed since"); } });
  t.click("cols+");
  t.click("apply");
  await flush();
  assert.equal(t.last()?.canUndo, true, "the applied change is a step");
  // The draft after the applied layout: one more cut, not applied.
  t.click("rows+");
  assert.equal(t.last()?.draft.length, 4);
  // Draft steps are undone first; the applied one comes after them.
  t.click("undo");
  await flush();
  t.click("undo");
  await flush();
  assert.ok(t.said.some((m) => /files changed since/.test(m)), `said ${t.said}`);
  assert.equal(t.last()?.canUndo, true, "the step stays");
  assert.match(t.sideText(), /changed on disk/, "the undo failed halfway: the disk differs from what the draft began from");
});

test("a rename whose question outlived the tab changes nothing", async () => {
  const t = await open({ now: one() });
  let answer: (s: string) => void = () => {};
  t.asks.box = () => new Promise((r) => { answer = r; });
  t.stage.fire("dblclick", { clientX: 300, clientY: 200 });
  await flush();
  t.editor.dispose?.();
  const seen = t.states.length;
  answer("renamed");
  await flush();
  assert.equal(t.states.length, seen, "the closed editor was not changed or told");
});

test("control: the same rename with the tab open changes the draft", async () => {
  const t = await open({ now: one() });
  let answer: (s: string) => void = () => {};
  t.asks.box = () => new Promise((r) => { answer = r; });
  t.stage.fire("dblclick", { clientX: 300, clientY: 200 });
  await flush();
  answer("renamed");
  await flush();
  assert.deepEqual(t.last()?.draft.map((d) => d.name), ["renamed"]);
});
