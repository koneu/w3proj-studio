// The tech tree's input: every unit, building, hero and upgrade of the game and the map (and, when asked for, items and
// abilities) as lib/objects/techtree TechObjects. Open Object Editors' unsaved changes count, else the saved files.

import type { W3Api } from "../../extensions/api";
import type { LiveObject, LiveObjectData, ObjectsService } from "../../extensions/services";
import { loadKind, type FieldMeta, type KindData } from "../../lib/objects/metadata";
import { modsOf, tokensOf } from "../../lib/objects/refs";
import { makeKindOf, tieredRequirements, type TechMake, type TechObject } from "../../lib/objects/techtree";

type Entry = LiveObject & { id?: string };
type Mod = { field?: string; value: unknown; level?: number };

/** A field's value: the object's own modification (the last one; of the level for a leveled field), else its base's. */
function valueOf(kd: KindData, entry: Entry | null, base: string, code: string, at?: number): string {
  const f = kd.fieldById.get(code);
  const level = at ?? (f && f.repeat > 0 ? 1 : 0);
  const mods = entry ? (modsOf(entry as { mods?: Mod[] }) as Mod[]) : [];
  for (let i = mods.length - 1; i >= 0; i--) {
    if (mods[i].field === code && (level === 0 || (mods[i].level ?? 1) === level)) return String(mods[i].value ?? "").trim();
  }
  return (f ? kd.defaultValue(base, f, level) : undefined)?.trim() ?? "";
}

const num = (v: string): number | undefined => { const n = Number(v); return v !== "" && Number.isFinite(n) ? n : undefined; };
const list = (v: string): string[] => (v === "" ? [] : tokensOf(v).filter((t) => t !== ""));
const isTrue = (v: string) => /^(1|true)$/i.test(v);

/** The ids of one requirement list with the level each needs, from a Requires and a Requiresamount list. */
const tier = (ids: string, amounts = "") => ({ ids: list(ids), amounts: list(amounts).map(num) });

/** An upgrade's level `at`: the level's own value of Requires (the mod's, else the game's: its profile spells the levels
 *  Requires, Requires1, Requires2 …, which the metadata's own default doesn't follow). */
function upgradeTier(kd: KindData, entry: Entry | null, base: string, at: number) {
  const f = kd.fieldById.get("greq");
  const mods = entry ? (modsOf(entry as { mods?: Mod[] }) as Mod[]) : [];
  const own = [...mods].reverse().find((m) => m.field === "greq" && (m.level ?? 1) === at);
  let ids = own ? String(own.value ?? "").trim() : "";
  if (!own && f) ids = (kd.defaultValue(base, { ...f, field: at === 1 ? "Requires" : `Requires${at - 1}`, repeat: 0, index: -1 }, 0) ?? "").trim();
  return tier(ids, valueOf(kd, entry, base, "grqc", at));
}

/** The most levels an upgrade has: its own, or what its requirements are set for. */
function upgradeLevels(kd: KindData, entry: Entry | null, base: string): number {
  const mods = entry ? (modsOf(entry as { mods?: Mod[] }) as Mod[]) : [];
  const set = num(valueOf(kd, entry, base, "glvl")) ?? kd.levels(base);
  const required = Math.max(0, ...mods.filter((m) => m.field === "greq" || m.field === "grqc").map((m) => m.level ?? 1));
  return Math.min(16, Math.max(1, Math.floor(set), required));
}

/** The unit-type data fields of an ability (by their metadata type) with what each says: a unit made or turned into. */
function makesOf(kd: KindData, entry: Entry | null, base: string, fields: { f: FieldMeta; kind: TechMake["kind"] }[]): TechMake[] {
  const out: TechMake[] = [];
  const levels = kd.levels(base);
  for (const { f, kind } of fields) {
    if ((f.useSpecific && !f.useSpecific.includes(base)) || f.notSpecific?.includes(base)) continue;
    for (let at = f.repeat > 0 ? 1 : 0; at <= (f.repeat > 0 ? levels : 0); at++) {
      for (const id of list(valueOf(kd, entry, base, f.id, at))) if (/^[A-Za-z0-9]{4}$/.test(id)) out.push({ id, kind });
    }
  }
  return out;
}

interface Source { entry: Entry | null; base: string; custom: boolean }

/** The kind's objects: the game's (changed ones with the map's changes) and the map's custom ones. */
async function sources(svc: ObjectsService, kd: KindData, kind: string): Promise<{ list: Map<string, Source>; live: LiveObjectData | undefined }> {
  const live = svc.liveObjects().get(kind);
  const file = live ?? (await svc.savedObjects(kind));
  const original = (file?.original ?? []) as readonly Entry[], custom = (file?.custom ?? []) as readonly Entry[];
  const out = new Map<string, Source>();
  for (const id of kd.baseIds) out.set(id, { entry: null, base: id, custom: false });
  for (const o of original) { const id = o.id ?? o.base; if (id) out.set(id, { entry: o, base: id, custom: false }); }
  for (const o of custom) if (o.id) out.set(o.id, { entry: o, base: o.base, custom: true });
  return { list: out, live };
}

/** A custom object's name as the editor (or the map) shows it. */
async function customName(svc: ObjectsService, live: { names: ReadonlyMap<string, string> } | undefined, id: string, kind: string): Promise<string | undefined> {
  return live?.names.get(id) ?? (await svc.name(id, [kind]).catch(() => undefined));
}

/** Units, buildings, heroes and upgrades, plus the names of items and abilities when `names` asks for them. */
export async function loadTechObjects(w3: W3Api, svc: ObjectsService, names: { items: boolean; abilities: boolean }): Promise<{ objects: TechObject[]; equivalents: Map<string, string[]> }> {
  const [uk, qk] = await Promise.all([loadKind(w3, "w3u"), loadKind(w3, "w3q")]);
  const [units, upgrades] = await Promise.all([sources(svc, uk, "w3u"), sources(svc, qk, "w3q")]);
  const out: TechObject[] = [];
  for (const [id, { entry, base, custom }] of units.list) {
    const f = (code: string) => valueOf(uk, entry, base, code);
    const primary = f("upra");
    const hero = primary !== "" && primary !== "_" && primary !== "-";
    const name = custom || entry ? await customName(svc, units.live, id, "w3u") : undefined;
    out.push({
      id, kind: hero ? "hero" : isTrue(f("ubdg")) ? "building" : "unit",
      name: name ?? uk.names.get(id) ?? uk.names.get(base) ?? id, race: f("urac").toLowerCase(), custom, changed: !custom && entry !== null,
      gold: num(f("ugol")), lumber: num(f("ulum")), time: num(f("ubld")), foodUsed: num(f("ufoo")), foodMade: num(f("ufma")),
      // Requires is the first tier's list (with its amounts), Requires1…Requires8 those of the next tiers.
      requires: tieredRequirements([{ ...tier(f("ureq"), f("urqa")) }, ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => tier(f(`urq${n}`)))]),
      builds: list(f("ubui")), trains: list(f("utra")), researches: list(f("ures")), upgradesTo: list(f("uupt")), sells: list(f("useu")),
      sellsItems: list(f("usei")), abilities: [...list(f("uabi")), ...list(f("uhab"))],
    });
  }
  for (const [id, { entry, base, custom }] of upgrades.list) {
    const f = (code: string) => valueOf(qk, entry, base, code);
    const name = custom || entry ? await customName(svc, upgrades.live, id, "w3q") : undefined;
    out.push({
      id, kind: "upgrade", name: name ?? qk.names.get(id) ?? qk.names.get(base) ?? id, race: f("grac").toLowerCase(), custom, changed: !custom && entry !== null,
      gold: num(f("gglb")), lumber: num(f("glmb")), time: num(f("gtib")), requires: tieredRequirements(Array.from({ length: upgradeLevels(qk, entry, base) }, (_, i) => upgradeTier(qk, entry, base, i + 1)), true),
    });
  }
  // Abilities are always read: what they summon or turn into decides whether a unit is an orphan. Items only when shown.
  const ak = await loadKind(w3, "w3a");
  const unitFields: { f: FieldMeta; kind: TechMake["kind"] }[] = [];
  for (const f of ak.fields) {
    if (f.slk.toLowerCase() !== "abilitydata" || (f.type !== "unitCode" && f.type !== "unitList")) continue;
    const kind = makeKindOf(f.label);
    if (kind) unitFields.push({ f, kind });
  }
  for (const [kind, ext, wanted] of [["item", "w3t", names.items], ["ability", "w3a", true]] as const) {
    if (!wanted) continue;
    const kd = kind === "ability" ? ak : await loadKind(w3, ext);
    const s = await sources(svc, kd, ext);
    for (const [id, { entry, base, custom }] of s.list) {
      const name = custom || entry ? await customName(svc, s.live, id, ext) : undefined;
      const makes = kind === "ability" ? makesOf(kd, entry, base, unitFields) : undefined;
      out.push({ id, kind, name: name ?? kd.names.get(id) ?? kd.names.get(base) ?? id, race: "", custom, changed: !custom && entry !== null, ...(makes?.length ? { makes } : {}) });
    }
  }
  // DependencyOr: the ids the game counts as a required one. It is a field of the unit data (the profile of the unit, or
  // of a stand-in such as TWN1 or HERO that no unit table has), read for every id a requirement names.
  const equivalents = new Map<string, string[]>();
  const dep = uk.fieldById.get("udep");
  if (dep) {
    const named = new Set(out.flatMap((o) => (o.requires ?? []).map((r) => r.id.trim())).filter((id) => id !== "" && id !== "_" && id !== "-"));
    for (const id of named) {
      const own = units.list.get(id);
      const alts = list(own ? valueOf(uk, own.entry, own.base, "udep") : (uk.defaultValue(id, dep, 0) ?? "").trim()).filter((a) => a !== id);
      if (alts.length) equivalents.set(id, alts);
    }
  }
  return { objects: out, equivalents };
}
