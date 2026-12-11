// The Object Editor's side of the command card (lib/objects/commandcard.ts lays the card out): reads a unit's lists and
// the objects they name from the object data as the editors hold it now (else the saved files) and the game's own, as
// ButtonSources. Nothing is cached: the card is made again on every edit.

import type { KindData } from "../../lib/objects/metadata";
import { idList, type ButtonSource, type ObjectKind, type SourceLookup, type UnitCardInput } from "../../lib/objects/commandcard";
import type { EditorState } from "./editorstate";
import { findMod } from "./fieldtable";
import type { Obj } from "./objectlist";
import { stripColors } from "./service";
import type { Data } from "./tooltiprefs";

/** The field ids a kind's button is read from, as [normal, research] where an ability has both. */
interface Fields { name: string; tip: string; ubertip: string; hotkey: string; x: string; y: string; icon: string }
const FIELDS: Record<ObjectKind, { normal: Fields; research?: Fields }> = {
  w3u: { normal: { name: "unam", tip: "utip", ubertip: "utub", hotkey: "uhot", x: "ubpx", y: "ubpy", icon: "uico" } },
  w3t: { normal: { name: "unam", tip: "utip", ubertip: "utub", hotkey: "uhot", x: "ubpx", y: "ubpy", icon: "iico" } },
  w3a: {
    normal: { name: "anam", tip: "atp1", ubertip: "aub1", hotkey: "ahky", x: "abpx", y: "abpy", icon: "aart" },
    research: { name: "anam", tip: "aret", ubertip: "arut", hotkey: "arhk", x: "arpx", y: "arpy", icon: "arar" },
  },
  w3q: { normal: { name: "gnam", tip: "gtp1", ubertip: "gub1", hotkey: "ghk1", x: "gbpx", y: "gbpy", icon: "gar1" } },
};

/** What reads the data: the editor's state and the lookups of tooltiprefs.ts (`dataOf`, `kdOf`). */
export interface Reader {
  dataOf(kind: string): Data | undefined;
  kdOf(kind: string): KindData | undefined;
}

/** The value of field `fieldId` of object `id` of `kind` at `level`: the object's own modification, then (a custom
 *  object) what the map changes of its base, then the game's. Undefined when the data isn't read yet, the object or
 *  the field doesn't exist. */
function valueOf(r: Reader, kind: ObjectKind, id: string, fieldId: string, level: number, own?: Obj): string | undefined {
  const data = r.dataOf(kind), kd = r.kdOf(kind);
  if (!data || !kd) return undefined;
  const custom = own ?? data.custom.find((c) => c.id === id);
  const base = custom ? custom.base : id;
  if (!custom && !kd.baseIds.includes(id) && !data.original.some((o) => o.base === id)) return undefined;
  const f = kd.fieldById.get(fieldId);
  if (!f) return undefined;
  const at = f.repeat > 0 ? Math.max(1, level) : 0;
  for (const o of [custom, data.original.find((x) => x.base === base)]) {
    const found = o && findMod(o, f.id, at);
    if (found) return String(found.m.value);
  }
  return kd.defaultValue(base, f, at);
}

const num = (v: string | undefined): number | undefined => {
  const n = v === undefined || v.trim() === "" ? NaN : Number(v);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

/** The button of an object, or undefined when the object isn't known (yet). */
export function sourceOf(st: EditorState, r: Reader, kind: ObjectKind, id: string, mode: "normal" | "research", level: number): ButtonSource | undefined {
  const fs = (mode === "research" && FIELDS[kind].research) || FIELDS[kind].normal;
  const kd = r.kdOf(kind);
  if (!kd) return undefined;
  const levels = kind === "w3a" ? Math.max(1, Number(valueOf(r, kind, id, "alev", 0)) || 1) : 1;
  const at = Math.min(Math.max(1, level), levels);
  const get = (field: string) => valueOf(r, kind, id, field, at);
  if (!r.dataOf(kind) || !(r.dataOf(kind)!.custom.some((c) => c.id === id) || kd.baseIds.includes(id) || r.dataOf(kind)!.original.some((x) => x.base === id))) return undefined;
  const text = (field: string) => {
    const raw = get(field) ?? "";
    return kd.westring(st.resolveStr(raw) ?? raw);
  };
  const name = stripColors(text(fs.name)) || kd.names.get(id) || id;
  const icon = (get(fs.icon) ?? "").split(",")[0].trim();
  const costs: ButtonSource["costs"] = {};
  if (kind === "w3u") Object.assign(costs, { gold: num(get("ugol")), lumber: num(get("ulum")), food: num(get("ufoo")) });
  else if (kind === "w3t") Object.assign(costs, { gold: num(get("igol")), lumber: num(get("ilum")) });
  else if (kind === "w3a" && mode === "normal") costs.mana = num(get("amcs"));
  else if (kind === "w3q") {
    // Base plus increment per level above the first.
    const sum = (b: string, m: string) => (Number(get(b)) || 0) + (Number(get(m)) || 0) * (at - 1);
    Object.assign(costs, { gold: num(String(sum("gglb", "gglm"))), lumber: num(String(sum("glmb", "glmm"))) });
  }
  const tip = text(fs.tip), ubertip = text(fs.ubertip);
  // Assumption: an ability with no icon and no tooltip at all is one the game gives no button (the inventory's AInv has
  // neither); one with a tooltip but no icon is a button whose icon is missing.
  if (kind === "w3a" && !icon && !tip && !ubertip) return undefined;
  return {
    kind, id, name, icon,
    // The game's own value of a Button Position X is the whole "x,y" pair (metadata.ts reads index 0 as the whole
    // text): the first number is the X; a value the map sets is a single number, which this leaves as it is.
    x: (get(fs.x) ?? "").split(",")[0], y: get(fs.y) ?? "", hotkey: (get(fs.hotkey) ?? "").trim(),
    tip, ubertip, costs, levels,
  };
}

/** The card input of the selected unit; null while the units' game data isn't read. */
export function cardInput(st: EditorState, r: Reader, o: Obj): UnitCardInput | null {
  if (st.kind !== "w3u" || !st.kd) return null;
  const id = o.id ?? o.base;
  const list = (field: string) => {
    const f = st.kd!.fieldById.get(field);
    return f ? idList(valueOf(r, "w3u", id, field, 0, o) ?? "") : [];
  };
  const building = valueOf(r, "w3u", id, "ubdg", 0, o) === "1";
  const number = (field: string) => Number(valueOf(r, "w3u", id, field, 0, o)) || 0;
  const moveType = (valueOf(r, "w3u", id, "umvt", 0, o) ?? "").trim();
  const lookup: SourceLookup = (kind, oid, mode, level) => sourceOf(st, r, kind, oid, mode, level);
  return {
    abilities: list("uabi"), heroAbilities: list("uhab"), trains: list("utra"), researches: list("ures"), builds: list("ubui"),
    sellsUnits: list("useu"), sellsItems: list("usei"), makes: list("umki"),
    // A hero's base id starts with a capital (metadata.ts does the same).
    isHero: /^[A-Z]/.test(o.base), isBuilding: building, lookup,
    canMove: number("umvs") > 0 && moveType !== "" && moveType !== "_", canAttack: number("uaen") > 0,
  };
}
