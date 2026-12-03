import assert from "node:assert/strict";
import { test } from "node:test";
import { allocItemId, textTriggers, type Eca, type Item, type TriggerFile, type TriggerItem } from "../../lib/triggers/wtg";
import { sameData, Snapshots, TRIGGER_UNDO_LIMIT, triggerHistory, withExpanded, type Snapshot, type TriggerStep } from "./snapshots";
import { applyExpanded, collapsedOf, moveItem, moveItems, pasteBlock, subtree } from "./tree";

const eca = (name: string, value: string, children: Eca[] = []): Eca => ({
  kind: 2, name, enabled: true, children,
  params: [{ type: 2, value: "", call: { kind: 3, name: "GetUnit", hasParams: true, params: [{ type: 0, value, index: { type: 3, value: "1" } }] } }],
});
const trig = (name: string, id: number, parent: number): TriggerItem => ({
  type: 8, name, description: "", isComment: 0, id, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent,
  ecas: [eca("A", `${name}-a`), eca("If", "x", [{ ...eca("Then", `${name}-t`), group: 1 }])],
});

const file = (reforged = true): TriggerFile => {
  const items: Item[] = [{ type: 1, id: 0, name: "Map", isComment: 0, expanded: 1, parent: -1 }];
  const cat = (name: string, id: number, parent = 0, expanded = 1) => items.push({ type: 4, id, name, isComment: 0, expanded, parent });
  cat("Init", 0x2000001);
  for (let i = 0; i < 4; i++) items.push(trig(`I${i}`, 0x3000000 + i, 0x2000001));
  cat("Closed", 0x2000002, 0, 0);
  for (let i = 4; i < 8; i++) items.push(trig(`C${i}`, 0x3000000 + i, 0x2000002));
  cat("Sub", 0x2000003, 0x2000002);
  items.push(trig("Deep", 0x3000008, 0x2000003));
  items.push({ type: 64, id: 0x6000000, name: "hero", parent: 0 });
  return {
    reforged, version: 7, unknown: 2, counts: Array.from({ length: 7 }, (_, i) => ({ count: i === 2 ? 4 : i === 3 ? 9 : 1, deleted: [] })),
    variables: [{ name: "hero", type: "unit", unknown: 1, isArray: false, arraySize: 1, initialized: false, initialValue: "", id: 0x6000000, parent: 0 }],
    items,
  };
};

/** How states are taken and put back: the editor's way (Snapshots) or whole copies (as before it). */
interface Taker {
  take(file: TriggerFile, collapsed: ReadonlySet<number>, texts: (string | null)[], header: string | null): Snapshot;
  restore(s: Snapshot, current: TriggerFile): TriggerFile;
  expanded(s: Snapshot, collapsed: ReadonlySet<number>): Snapshot;
}
const wholeCopies: Taker = {
  take(f, collapsed, texts, header) { const c = structuredClone(f); applyExpanded(c, collapsed); return { file: c, texts, header }; },
  restore: (s) => structuredClone(s.file),
  // What the editor did before: the step's state changed in place.
  expanded(s, collapsed) { applyExpanded(s.file, collapsed); return s; },
};
const shared = (): Taker => {
  const s = new Snapshots();
  return { take: (...a) => s.take(...a), restore: (x, c) => s.restore(x, c), expanded: withExpanded };
};

/** The Trigger Editor's edit, undo and redo (index.ts TriggerView: snapshot, restore, edit, step), on a taker. */
class Model {
  file = file();
  collapsed = collapsedOf(this.file);
  texts = new Map<Item, string | null>(textTriggers(this.file).map((t, i) => [t, i % 3 ? null : `text ${i}`]));
  header: string | null = "header";
  history = triggerHistory();
  pushed: TriggerStep[] = [];
  constructor(private taker: Taker) {}
  snapshot() { return this.taker.take(this.file, this.collapsed, textTriggers(this.file).map((t) => this.texts.get(t) ?? null), this.header); }
  restore(s: Snapshot, follow: boolean) {
    this.file = this.taker.restore(s, this.file);
    this.texts = new Map(textTriggers(this.file).map((t, i) => [t, s.texts[i]]));
    this.header = s.header;
    if (follow) this.collapsed = collapsedOf(this.file);
  }
  edit(change: (m: Model) => void, replaces = false) {
    const before = this.snapshot();
    change(this);
    const step = { before, after: this.snapshot(), ...(replaces ? { replaces: true } : {}) };
    this.pushed.push(step);
    this.history.push("edit", step);
  }
  step(dir: -1 | 1) {
    const s = (dir < 0 ? this.history.undo() : this.history.redo())?.data;
    if (!s) return false;
    if (s.replaces) {
      if (dir < 0) s.after = this.taker.expanded(s.after, this.collapsed);
      else s.before = this.taker.expanded(s.before, this.collapsed);
    }
    this.restore(dir < 0 ? s.before : s.after, !!s.replaces);
    return true;
  }
  item(name: string) { return this.file.items.find((i) => i.name === name)!; }
  view() { return { file: this.file, texts: textTriggers(this.file).map((t) => this.texts.get(t) ?? null), header: this.header, collapsed: [...this.collapsed].sort() }; }
}

type Action = { edit: (m: Model) => void; replaces?: boolean } | { undo: number } | { redo: number } | { toggle: number };
const T = (m: Model, name: string) => m.item(name) as TriggerItem;
const actions: Action[] = [
  { edit: (m) => { m.item("I1").name = "Renamed"; } },
  { edit: (m) => { T(m, "I2").ecas[1].children[0].params[0].call!.params[0].value = "deep change"; } },
  { edit: (m) => { T(m, "C4").enabled = false; T(m, "C5").initiallyOff = true; m.texts.set(T(m, "C5"), "new text"); } },
  { toggle: 0x2000002 },
  { edit: (m) => { moveItem(m.file, m.item("C6"), m.item("Init"), "into"); } },
  { undo: 2 },
  { toggle: 0x2000001 },
  { redo: 1 },
  { edit: (m) => { moveItems(m.file, [m.item("I0"), m.item("Deep")], m.item("C7"), "before"); } },
  { edit: (m) => { const s = m.item("Sub"); m.file.items = m.file.items.filter((i) => !subtree(m.file, s).includes(i)); } },
  { edit: (m) => { const v = m.file.variables[0]; v.name = "boss"; v.isArray = true; v.arraySize = 4; m.item("hero").name = "boss"; } },
  { edit: (m) => {
    const id = allocItemId(m.file, 64);
    m.file.variables.push({ name: "count", type: "integer", unknown: 1, isArray: false, arraySize: 1, initialized: true, initialValue: "3", id, parent: 0 });
    m.file.items.push({ type: 64, id, name: "count", parent: 0 });
  } },
  { edit: (m) => { const at = m.file.items.indexOf(m.item("Init")); pasteBlock(m.file, { items: subtree(m.file, m.item("Init")), variables: [] }, { parent: 0, index: at }, (t) => allocItemId(m.file, t)); } },
  { edit: (m) => { m.header = "new header"; T(m, "C7").ecas.splice(0, 1); T(m, "I3").ecas.push(eca("B", "pushed")); } },
  { edit: (m) => { delete (T(m, "I3").ecas[0] as Partial<Eca>).group; (T(m, "I3").ecas[0] as Eca).group = undefined; } },
  { undo: 4 },
  { redo: 2 },
  { edit: (m) => { m.file.counts[3].deleted.push(77); T(m, "C4").description = "described"; } },
  // A whole other file (Reset Triggers, Import), the tree following it on undo and redo.
  { edit: (m) => { const f = file(); f.items = f.items.slice(0, 4); f.items.push(trig("Fresh", 0x3000100, 0x2000001)); m.file = f; m.texts = new Map(); m.collapsed = collapsedOf(f); }, replaces: true },
  { toggle: 0x2000001 },
  { undo: 1 },
  { toggle: 0x2000002 },
  { redo: 1 },
  { undo: 30 },
  { redo: 30 },
  { undo: 7 },
  { edit: (m) => { T(m, "C5").ecas[0].enabled = false; } },
  { undo: 3 },
  { redo: 3 },
];

test("undo states that share their unchanged items undo and redo exactly as whole copies do", () => {
  for (const reforged of [true, false]) {
    const mine = new Model(shared()), ref = new Model(wholeCopies);
    for (const m of [mine, ref]) if (!reforged) { m.file = file(false); m.collapsed = collapsedOf(m.file); m.texts = new Map(textTriggers(m.file).map((t) => [t, null])); }
    actions.forEach((a, n) => {
      for (const m of [mine, ref]) {
        if ("edit" in a) m.edit(a.edit, a.replaces);
        else if ("toggle" in a) { if (m.collapsed.has(a.toggle)) m.collapsed.delete(a.toggle); else m.collapsed.add(a.toggle); }
        else for (let i = 0; i < ("undo" in a ? a.undo : a.redo); i++) m.step("undo" in a ? -1 : 1);
      }
      assert.deepEqual(mine.view(), ref.view(), `the editor's state after action ${n} (reforged ${reforged})`);
      assert.equal(mine.history.state, ref.history.state);
      // Every state kept is still what it was taken as: nothing done later changed one.
      mine.pushed.forEach((s, i) => assert.deepEqual(s, ref.pushed[i], `step ${i}'s states after action ${n}`));
      // And the working file shares nothing with them: an edit in place can't reach a state.
      const kept = new Set<object>(mine.pushed.flatMap((s) => [s.before, s.after].flatMap((x) => [...x.file.items, ...x.file.variables, x.file.counts])));
      for (const o of [...mine.file.items, ...mine.file.variables, mine.file.counts]) assert.ok(!kept.has(o), `a working object in a state after action ${n}`);
    });
  }
});

test("an edit of one trigger keeps a copy of that trigger only: the other items are the state before's", () => {
  const m = new Model(shared());
  m.edit((x) => { T(x, "C5").ecas[0].name = "B"; });
  m.edit((x) => { T(x, "I1").enabled = false; });
  const [a, b] = m.pushed;
  // The state before the second edit is the one after the first, item for item.
  b.before.file.items.forEach((it, i) => assert.equal(it, a.after.file.items[i]));
  const fresh = b.after.file.items.filter((it, i) => it !== b.before.file.items[i]).map((it) => it.name);
  assert.deepEqual(fresh, ["I1"]);
  assert.equal(b.after.file.variables[0], a.before.file.variables[0]);
  assert.equal(b.after.file.counts, a.before.file.counts);
});

test("putting a state back keeps the working items it has unchanged", () => {
  const m = new Model(shared());
  const untouched = m.item("C7");
  m.edit((x) => { T(x, "C5").ecas[0].name = "B"; });
  m.step(-1);
  assert.equal(m.item("C7"), untouched);
  assert.equal((m.item("C5") as TriggerItem).ecas[0].name, "A");
});

test("the Trigger Editor's undo history keeps at most TRIGGER_UNDO_LIMIT steps", () => {
  const m = new Model(shared());
  for (let i = 0; i < TRIGGER_UNDO_LIMIT + 50; i++) m.edit((x) => { T(x, "I0").description = `step ${i}`; });
  let undone = 0;
  while (m.step(-1)) undone++;
  assert.equal(undone, TRIGGER_UNDO_LIMIT);
  assert.equal(T(m, "I0").description, "step 49");
});

test("sameData tells what structuredClone keeps apart", () => {
  assert.ok(sameData({ a: [1, { b: "x" }], c: null }, { c: null, a: [1, { b: "x" }] }));
  assert.ok(sameData(NaN, NaN));
  assert.ok(!sameData({ a: undefined }, {}));
  assert.ok(!sameData({}, { a: undefined }));
  assert.ok(!sameData([1], { 0: 1 }));
  assert.ok(!sameData({ a: [1, 2] }, { a: [1, 2, 3] }));
  assert.ok(!sameData(0, "0"));
  assert.ok(!sameData(null, {}));
});
