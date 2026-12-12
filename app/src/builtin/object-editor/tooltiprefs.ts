// The values the field references of a tooltip (`<A000,DataA1>`) stand for, from the map's object data as the editors
// hold it now, else the game's own: the preview under a text field (extensions/colortools.ts) shows them in place.
// Everything is read from what is already loaded; what isn't (another kind's game tables, a saved file) is asked
// for in the background, and the previews are painted again when it arrives.

import { loadKind, type FieldMeta, type KindData } from "../../lib/objects/metadata";
import type { TooltipRef } from "../../lib/text/tooltip";
import type { EditorState } from "./editorstate";
import { findMod } from "./fieldtable";
import type { Obj } from "./objectlist";
import { KINDS } from "./shared";

export interface Data { custom: readonly Obj[]; original: readonly Obj[] }

/** The value `ref` names in `data`, or undefined. `kd` is the game's data of the kind the data belongs to. */
export function referencedValue(ref: TooltipRef, data: Data, kd: KindData, str: (v: unknown) => string | null): number | string | undefined {
  const custom = data.custom.find((c) => c.id === ref.id);
  const base = custom ? custom.base : ref.id;
  if (!custom && !kd.baseIds.includes(ref.id) && !data.original.some((o) => o.base === ref.id)) return undefined;
  // The object's own mods, then (a custom object) what the map changes of its base, then the game's.
  const chain: Obj[] = [custom, data.original.find((o) => o.base === base)].filter((o): o is Obj => !!o);
  const fields = kd.fieldsFor(base);
  const lower = ref.field.toLowerCase();
  const candidates: [FieldLike, number][] = [];
  for (const f of fields) {
    const column = columnOf(f).toLowerCase();
    if (column === ref.name.toLowerCase() && !f.repeat) candidates.push([f, 0]);
    else if (column === lower) candidates.push([f, f.repeat ? ref.level ?? 1 : 0]);
  }
  for (const [f, level] of candidates) {
    for (const o of chain) {
      const found = findMod(o, f.id, level);
      if (found) return typeof found.m.value === "string" ? str(found.m.value) ?? found.m.value : found.m.value;
    }
    const v = kd.defaultValue(base, f, level);
    if (v !== undefined) return v;
  }
  return undefined;
}
/** The column the game's texts name a field by: the ability data fields are all "Data" in the metadata, told apart by
 *  their data pointer (1 = DataA). */
export const columnOf = (f: FieldMeta): string => (f.data > 0 ? `${f.field}${String.fromCharCode(64 + f.data)}` : f.field);
type FieldLike = ReturnType<KindData["fieldsFor"]>[number];

/** The resolver of a tab, and `watch` to be told when it learned something. Previews are held weakly: one that is gone
 *  (its row redrawn) isn't called. */
export function tooltipRefs(st: EditorState) {
  const kinds = [st.kind, ...KINDS.map((k) => k.ext).filter((k) => k !== st.kind)];
  const data = new Map<string, KindData | null>();
  const saved = new Map<string, Data | null>();
  const asked = new Set<string>();
  const watchers = new Set<WeakRef<() => void>>();
  const notify = () => {
    if (st.closed) return;
    for (const w of [...watchers]) { const f = w.deref(); if (f) f(); else watchers.delete(w); }
  };
  const ask = (key: string, load: () => Promise<void>) => {
    if (asked.has(key)) return;
    asked.add(key);
    void load().catch(() => {}).then(notify);
  };
  const dataOf = (kind: string): Data | undefined => {
    if (kind === st.kind) return st.file;
    const l = st.objects.liveObjects().get(kind);
    if (l) return l as unknown as Data;
    if (saved.has(kind)) return saved.get(kind) ?? undefined;
    ask(`saved:${kind}`, async () => {
      const s = await st.objects.savedObjects(kind);
      // A map without the kind's file changes nothing of the game's objects: empty, not unknown (a file that can't be
      // read throws and stays unknown).
      saved.set(kind, { custom: (s?.custom ?? []) as Obj[], original: (s?.original ?? []) as Obj[] });
    });
    return undefined;
  };
  const kdOf = (kind: string): KindData | undefined => {
    if (kind === st.kind && st.kd) return st.kd;
    if (data.has(kind)) return data.get(kind) ?? undefined;
    ask(`kd:${kind}`, async () => { data.set(kind, await loadKind(st.w3, kind).catch(() => null)); });
    return undefined;
  };
  // Saved data of a kind is read again after a save or an edit elsewhere.
  const sub = st.objects.onDidEdit((kind) => {
    if (st.closed) { sub.dispose(); return; }
    saved.delete(kind); asked.delete(`saved:${kind}`);
    notify();
  });
  const resolve = (ref: TooltipRef): string | number | undefined => {
    for (const kind of kinds) {
      const d = dataOf(kind), kd = kdOf(kind);
      if (!d || !kd) continue;
      const v = referencedValue(ref, d, kd, (x) => (kind === st.kind ? st.resolveStr(x) : null));
      if (v !== undefined) return v;
    }
    return undefined;
  };
  return {
    resolve,
    /** A kind's object data as the editors hold it now (else the saved file), and its game data: undefined while they
     *  are being read (`watch` says when they arrived). */
    dataOf,
    kdOf,
    watch: (repaint: () => void) => { watchers.add(new WeakRef(repaint)); },
  };
}

