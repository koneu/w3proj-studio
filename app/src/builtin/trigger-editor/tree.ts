// Moving items in the trigger tree (drag and drop). Items are listed in file
// order with a parent category; a category moves together with everything in
// it, so parents always come before their contents (as the World Editor
// writes them). Triggers, comments and variables live in categories;
// categories nest only in Reforged files.

import type { Item, TriggerFile, Variable } from "../../lib/triggers/wtg";

export type DropMode = "into" | "before";

const isCategory = (it: Item) => it.type === 4 || it.type === 2;

/** The category (or map root) with this id (ids of other item types may repeat it in older files). */
function container(file: TriggerFile, id: number): Item | undefined {
  return file.items.find((i) => i.id === id && (isCategory(i) || i.type === 1));
}

/** Whether the only unsaved change is a folded or unfolded category (view state the file keeps): the editor's state is
 *  the one last saved, and categories were toggled since. A real edit, or a name typed and not committed, says no. */
export function onlyFoldsUnsaved(s: { state: number; savedAt: number; toggles: number; savedToggles: number; pendingName: boolean }): boolean {
  return s.state === s.savedAt && s.toggles !== s.savedToggles && !s.pendingName;
}

/** The categories the file has closed (each category's `expanded`): how the tree opens. */
export function collapsedOf(file: TriggerFile): Set<number> {
  const out = new Set<number>();
  for (const it of file.items) if (isCategory(it) && "expanded" in it && !it.expanded) out.add(it.id);
  return out;
}

/** The tree's open and closed categories written into `file` (changed in place), as the World Editor saves them.
 *  Only a flag that disagrees with the tree changes, so a file whose tree wasn't toggled keeps its bytes (an
 *  `expanded` other than 0 or 1 too). Classic files don't store it. */
export function applyExpanded(file: TriggerFile, collapsed: ReadonlySet<number>): void {
  if (!file.reforged) return;
  for (const it of file.items) {
    const v = expandedFor(it, collapsed);
    if (v !== undefined && "expanded" in it) it.expanded = v;
  }
}

/** The `expanded` that applyExpanded gives the item in a Reforged file (as it is when nothing disagrees); undefined
 *  for an item that has none. */
export function expandedFor(it: Item, collapsed: ReadonlySet<number>): number | undefined {
  if (!isCategory(it) || !("expanded" in it)) return undefined;
  if (collapsed.has(it.id)) return it.expanded ? 0 : it.expanded;
  return it.expanded ? it.expanded : 1;
}

/** The tree's structure, from the items' order: each item's folder (null: the map root) and each folder's contents
 *  (`children.get(null)`: the root's), in file order. A Reforged file lists a folder before what is in it (a preorder),
 *  so an item's folder is the nearest open one with its parent id: World Editor maps have categories that share an id,
 *  and a lookup by id alone would mix their contents. A Classic file lists its categories first and gives each trigger
 *  its category's index (the first category with that id, as the file is read). */
export interface TreeStructure { parentOf: Map<Item, Item | null>; children: Map<Item | null, Item[]> }

export function treeStructure(file: TriggerFile): TreeStructure {
  const parentOf = new Map<Item, Item | null>(), children = new Map<Item | null, Item[]>([[null, []]]);
  const put = (it: Item, parent: Item | null) => {
    parentOf.set(it, parent);
    children.get(parent)?.push(it) ?? children.set(parent, [it]);
    if (isCategory(it)) children.set(it, children.get(it) ?? []);
  };
  if (file.reforged) {
    const open: Item[] = [];
    for (const it of file.items) {
      if (it.type === 1) continue;
      while (open.length && open[open.length - 1].id !== it.parent) open.pop();
      put(it, open[open.length - 1] ?? null);
      if (isCategory(it)) open.push(it);
    }
  } else {
    const first = new Map<number, Item>();
    for (const it of file.items) if (isCategory(it) && !first.has(it.id)) first.set(it.id, it);
    for (const it of file.items) {
      if (it.type === 1) continue;
      put(it, isCategory(it) ? null : first.get(it.parent) ?? null);
    }
  }
  return { parentOf, children };
}

/** One item's row in the tree: its label, its class (the icon), how deep it sits, `toggle`: a category's id (it opens
 *  and closes), `off`: a disabled trigger, `conflict`: changed outside the app too. */
export interface TreeRow { item: Item; label: string; cls: string; depth: number; toggle?: number; off?: boolean; conflict?: boolean; title?: string }

/** The rows of the items the tree shows, in order: `mode` (triggers, variables or both; categories always), closed
 *  categories' contents left out, unless `shown` (a search's matches and the categories around them) says which. */
export function treeRows(children: Map<Item | null, Item[]>, view: { mode: "triggers" | "variables" | "all"; collapsed: ReadonlySet<number>;
  shown: ReadonlySet<Item> | null; conflict: (it: Item) => boolean; conflictTitle: string }): TreeRow[] {
  const rows: TreeRow[] = [];
  const { mode, collapsed, shown } = view;
  const walk = (parent: Item | null, depth: number) => {
    for (const it of children.get(parent) ?? []) {
      if (shown && !shown.has(it)) continue;
      const conflict = view.conflict(it);
      const marks = conflict ? { title: view.conflictTitle, conflict } : {};
      if (it.type === 2 || it.type === 4) {
        const comment = it.type === 4 && it.isComment;
        rows.push({ item: it, label: it.name, cls: it.type === 4 ? (comment ? "trig-cat.trig-cat-comment" : "trig-cat") : "trig-lib", depth,
          toggle: it.id, title: conflict ? view.conflictTitle : comment ? "Category is Comment" : undefined, conflict });
        if (shown || !collapsed.has(it.id)) walk(it, depth + 1);
      } else if (it.type === 64) { if (mode !== "triggers") rows.push({ item: it, label: it.name, cls: "trig-var", depth, ...marks }); }
      else if ("ecas" in it && mode !== "variables") {
        rows.push({ item: it, label: it.name, cls: it.type === 16 ? "trig-comment" : it.type === 32 ? "trig-script" : it.isCustom ? "trig-custom" : "trig-gui", depth,
          off: !it.enabled, ...marks });
      }
    }
  };
  walk(null, 1);
  return rows;
}

/** What a tree row shows, as one string: a row whose signature is the same needn't be built again (lib/rowcache).
 *  `id`: the item's type and id (what its clicks select), `active`: it is selected, `closed`: its category is closed,
 *  `editable`: it can be dragged. */
export function rowSignature(row: { label: string; cls: string; depth: number; toggle?: number; off?: boolean; conflict?: boolean; title?: string },
  state: { id?: string; active: boolean; closed: boolean; editable: boolean }): string {
  return JSON.stringify([row.label, row.cls, row.depth, row.toggle ?? null, !!row.off, !!row.conflict, row.title ?? "", state.id ?? "", state.active, state.closed, state.editable]);
}

/** An item and everything inside it, in file order (by the tree's structure: treeStructure). */
export function subtree(file: TriggerFile, it: Item, structure = treeStructure(file)): Item[] {
  if (!isCategory(it)) return [it];
  const inside = new Set<Item>();
  const visit = (x: Item) => { inside.add(x); for (const c of structure.children.get(x) ?? []) visit(c); };
  visit(it);
  return file.items.filter((x) => inside.has(x));
}

/** The contents of a folder (null: the map root), by the tree's structure. */
export function childrenOf(file: TriggerFile, folder: Item | null, structure = treeStructure(file)): Item[] {
  return structure.children.get(folder?.type === 1 ? null : folder) ?? [];
}

/** Where `drag` goes when dropped on `target` (`upper`: on its upper third), or null if it can't. */
export function dropMode(file: TriggerFile, drag: Item, target: Item, upper: boolean): DropMode | null {
  if (drag.type === 1 || target.type === 1 || subtree(file, drag).includes(target)) return null;
  if (isCategory(drag)) {
    if (isCategory(target) && file.reforged && !upper) return "into";
    return file.reforged || isCategory(target) ? "before" : null;
  }
  if (isCategory(target)) return "into";
  const parent = container(file, target.parent);
  return parent && parent.type !== 1 ? "before" : null;
}

/** Moves `drag` (with its contents) into `target` (at its end) or before it. */
export function moveItem(file: TriggerFile, drag: Item, target: Item, mode: DropMode): void {
  const block = subtree(file, drag);
  const items = file.items.filter((i) => !block.includes(i));
  let index: number;
  if (mode === "into") {
    drag.parent = target.id;
    const inside = subtree(file, target).filter((i) => !block.includes(i));
    index = items.indexOf(inside[inside.length - 1]) + 1;
  } else {
    drag.parent = target.parent;
    index = items.indexOf(target);
  }
  if (drag.type === 64) for (const v of file.variables) if (v.id === drag.id) v.parent = drag.parent;
  items.splice(index, 0, ...block);
  file.items = items;
}

/** Inserts copies of `clip.items` (a block: an item and its contents) at `at`, with new ids
 *  from `allocId`; taken names get " Copy" (triggers, categories) or "Copy" (variables, whose
 *  names must stay valid and unique). Returns the new items in order. */
export function pasteBlock(file: TriggerFile, clip: { items: Item[]; variables: Variable[] }, at: { parent: number; index: number },
  allocId: (type: number) => number): Item[] {
  const names = new Set(file.items.filter((i) => i.type !== 64).map((i) => i.name));
  const free = (name: string) => {
    if (!names.has(name)) return name;
    for (let n = 1; ; n++) { const c = `${name} Copy${n > 1 ? ` ${n}` : ""}`; if (!names.has(c)) return c; }
  };
  const varNames = new Set(file.variables.map((v) => v.name));
  const freeVar = (name: string) => {
    if (!varNames.has(name)) return name;
    for (let n = 1; ; n++) { const c = `${name}Copy${n > 1 ? n : ""}`; if (!varNames.has(c)) return c; }
  };
  const ids = new Map<number, number>();
  return clip.items.map((src, k) => {
    const it = structuredClone(src);
    const id = allocId(it.type);
    if (isCategory(it)) ids.set(src.id, id);
    it.id = id;
    it.parent = k === 0 ? at.parent : ids.get(src.parent) ?? at.parent;
    if (it.type === 64) {
      const v = structuredClone(clip.variables.find((x) => x.id === src.id)!);
      it.name = v.name = freeVar(v.name);
      varNames.add(v.name);
      v.id = id;
      v.parent = it.parent;
      file.variables.push(v);
    } else {
      it.name = free(it.name);
      names.add(it.name);
    }
    // One by one: older files number new items from those already there.
    file.items.splice(at.index + k, 0, it);
    return it;
  });
}

/** Whether an item can be one of several selected in the tree: not the map's root, and not a variable (its delete asks
 *  about its uses, so it stays a one-by-one action). */
export const pickable = (it: Item) => it.type !== 1 && it.type !== 64;

/** What a click on `clicked` selects, `now` being selected with `anchor` the first of a range (as VS Code's explorer: Ctrl
 *  takes the row in or out, Shift takes the rows from the anchor to it, in the order they are shown, `visible`). Null:
 *  select that row alone (a plain click, or one that doesn't fit). Else the items and the lead (the one the actions
 *  and Paste are relative to). */
export function clickPick(visible: readonly Item[], now: ReadonlySet<Item>, anchor: Item | null, clicked: Item, how: { ctrl: boolean; shift: boolean }): { items: Set<Item>; lead: Item } | null {
  if (!(how.ctrl || how.shift) || !anchor || !pickable(anchor) || !pickable(clicked)) return null;
  const a = visible.indexOf(anchor), c = visible.indexOf(clicked);
  if (c < 0 || (how.shift && a < 0)) return null;
  let items: Set<Item>;
  if (how.shift) items = new Set(visible.slice(Math.min(a, c), Math.max(a, c) + 1).filter(pickable));
  else {
    items = new Set([...now].filter(pickable));
    if (!items.has(anchor)) items.add(anchor);
    if (items.has(clicked)) items.delete(clicked); else items.add(clicked);
  }
  if (!items.size) return null;
  return { items, lead: items.has(clicked) ? clicked : [...items][items.size - 1] };
}

/** The items to act on for a selection: those of `picked` still in the file, in file order, without any that lies inside
 *  another picked folder (it goes with that folder). */
export function pickedRoots(file: TriggerFile, picked: ReadonlySet<Item>): Item[] {
  const live = file.items.filter((i) => picked.has(i) && pickable(i));
  const structure = treeStructure(file);
  const inside = new Set<Item>();
  for (const it of live) for (const x of subtree(file, it, structure)) if (x !== it) inside.add(x);
  return live.filter((i) => !inside.has(i));
}

/** Where several dragged items go when dropped on `target`: the one mode all of them take, or null (none of them may
 *  hold the target). */
export function dropModeAll(file: TriggerFile, drags: readonly Item[], target: Item, upper: boolean): DropMode | null {
  if (!drags.length) return null;
  const modes = drags.map((d) => dropMode(file, d, target, upper));
  const first = modes[0];
  return first && modes.every((m) => m === first) ? first : null;
}

/** Moves each of `drags` (in file order) into `target` or before it, keeping their order. */
export function moveItems(file: TriggerFile, drags: readonly Item[], target: Item, mode: DropMode): void {
  for (const d of drags) moveItem(file, d, target, mode);
}
