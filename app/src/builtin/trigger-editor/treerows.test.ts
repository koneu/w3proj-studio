import assert from "node:assert/strict";
import { test } from "node:test";
import type { Item, TriggerFile, TriggerItem } from "../../lib/triggers/wtg";
import { RowCache } from "../../lib/rowcache";
import { Snapshots } from "./snapshots";
import { rowSignature, treeRows, treeStructure } from "./tree";

// The trigger tree builds again only the rows an edit changed (wowr4.6's 2,631 items rebuilt every row on each edit).

const trig = (name: string, id: number, parent: number): TriggerItem => ({
  type: 8, name, description: "", isComment: 0, id, enabled: true, isCustom: false, initiallyOff: false, runOnInit: false, parent, ecas: [],
});

/** A Reforged file of 50 categories of 50 triggers each, and a variable. */
function bigFile(): TriggerFile {
  const items: Item[] = [{ type: 1, id: 0, name: "Map", isComment: 0, expanded: 1, parent: -1 }];
  for (let c = 0; c < 50; c++) {
    items.push({ type: 4, id: 0x2000000 + c, name: `Cat ${c}`, isComment: 0, expanded: 1, parent: 0 });
    for (let t = 0; t < 50; t++) items.push(trig(`T ${c}.${t}`, 0x3000000 + c * 50 + t, 0x2000000 + c));
  }
  items.push({ type: 64, id: 0x6000000, name: "hero", parent: 0 });
  return {
    reforged: true, version: 7, unknown: 2, counts: Array.from({ length: 7 }, () => ({ count: 0, deleted: [] })),
    variables: [{ name: "hero", type: "unit", unknown: 1, isArray: false, arraySize: 1, initialized: false, initialValue: "", id: 0x6000000, parent: 0 }],
    items,
  };
}

/** The tree's rows through a row cache, as the editor draws them: the rows built anew this time and the rows shown. */
function drawer() {
  const cache = new RowCache<{ item: Item }, Item>();
  return (file: TriggerFile, collapsed: ReadonlySet<number>, mode: "triggers" | "all" = "triggers") => {
    const before = cache.built;
    const rows = treeRows(treeStructure(file).children, { mode, collapsed, shown: null, conflict: () => false, conflictTitle: "" });
    const shown = rows.map((r) => cache.get(r.item, rowSignature(r, { id: `${r.item.type}:${r.item.id}`, active: false, closed: r.toggle !== undefined && collapsed.has(r.toggle), editable: true }), () => ({ item: r.item })));
    cache.prune(new Set(rows.map((r) => r.item)));
    return { built: cache.built - before, shown };
  };
}

test("the tree's rows: categories, their triggers in order, variables only in their modes", () => {
  const f = bigFile();
  const rows = treeRows(treeStructure(f).children, { mode: "triggers", collapsed: new Set([0x2000001]), shown: null, conflict: () => false, conflictTitle: "" });
  assert.equal(rows.length, 50 + 49 * 50);
  assert.deepEqual(rows.slice(0, 3).map((r) => [r.label, r.cls, r.depth, r.toggle]), [["Cat 0", "trig-cat", 1, 0x2000000], ["T 0.0", "trig-gui", 2, undefined], ["T 0.1", "trig-gui", 2, undefined]]);
  assert.deepEqual(rows[51].label, "Cat 1", "a closed category's triggers aren't shown");
  assert.equal(treeRows(treeStructure(f).children, { mode: "all", collapsed: new Set(), shown: null, conflict: () => false, conflictTitle: "" }).at(-1)?.cls, "trig-var");
});

test("an edit builds again only the row it changed; undo and redo only the rows they put back", () => {
  const f = bigFile(), collapsed = new Set<number>(), draw = drawer(), snapshots = new Snapshots();
  const first = draw(f, collapsed);
  assert.equal(first.built, 2550);
  assert.equal(draw(f, collapsed).built, 0, "a redraw without a change builds nothing");

  // Disable a trigger (the editor changes the item in place).
  const t = f.items.find((i) => i.name === "T 7.7") as TriggerItem;
  const before = snapshots.take(f, collapsed, [], null);
  t.enabled = false;
  const after = snapshots.take(f, collapsed, [], null);
  const edited = draw(f, collapsed);
  assert.equal(edited.built, 1);
  assert.equal(edited.shown.filter((r, i) => r !== first.shown[i]).length, 1, "the other rows are the same elements");

  // A rename.
  t.name = "Renamed";
  assert.equal(draw(f, collapsed).built, 1);

  // Undo puts back the state before: the unchanged items stay the editor's own objects.
  const undone = snapshots.restore(before, f);
  assert.equal(draw(undone, collapsed).built, 1);
  const redone = snapshots.restore(after, undone);
  assert.equal(draw(redone, collapsed).built, 1);
});

test("closing a category builds again its own row only; its contents come back built anew when it opens", () => {
  const f = bigFile(), collapsed = new Set<number>(), draw = drawer();
  draw(f, collapsed);
  collapsed.add(0x2000003);
  const closed = draw(f, collapsed);
  assert.equal(closed.built, 1);
  assert.equal(closed.shown.length, 2500);
  collapsed.delete(0x2000003);
  assert.equal(draw(f, collapsed).built, 51);
  // Showing the variables too: their row is the only new one.
  assert.equal(draw(f, collapsed, "all").built, 1);
});
