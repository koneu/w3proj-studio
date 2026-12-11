// The tech tree's input: every unit, building, hero and upgrade of the game and the map (and, when asked for, items and
// abilities) as lib/objects/techtree TechObjects. Open Object Editors' unsaved changes count, else the saved files.

import type { W3Api } from "../../extensions/api";
import type { LiveObject, LiveObjectData, ObjectsService } from "../../extensions/services";
import { loadKind, type KindData } from "../../lib/objects/metadata";
import { modsOf, tokensOf } from "../../lib/objects/refs";
import type { TechObject, TechRequirement } from "../../lib/objects/techtree";

type Entry = LiveObject & { id?: string };
type Mod = { field?: string; value: unknown; level?: number };

/** A field's value: the object's own modification (the last one; of the level for a leveled field), else its base's. */
function valueOf(kd: KindData, entry: Entry | null, base: string, code: string): string {
  const f = kd.fieldById.get(code);
  const level = f && f.repeat > 0 ? 1 : 0;
  const mods = entry ? (modsOf(entry as { mods?: Mod[] }) as Mod[]) : [];
  for (let i = mods.length - 1; i >= 0; i--) {
    if (mods[i].field === code && (level === 0 || (mods[i].level ?? 1) === level)) return String(mods[i].value ?? "").trim();
  }
  return (f ? kd.defaultValue(base, f, level) : undefined)?.trim() ?? "";
}

const num = (v: string): number | undefined => { const n = Number(v); return v !== "" && Number.isFinite(n) ? n : undefined; };
const list = (v: string): string[] => (v === "" ? [] : tokensOf(v).filter((t) => t !== ""));
const isTrue = (v: string) => /^(1|true)$/i.test(v);

/** Requirement ids with the level each needs, from the Requires and Requiresamount lists. */
function requirements(ids: string, amounts: string): TechRequirement[] {
  const levels = list(amounts).map(num);
  return list(ids).map((id, i) => (levels[i] === undefined ? { id } : { id, level: levels[i] }));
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
export async function loadTechObjects(w3: W3Api, svc: ObjectsService, names: { items: boolean; abilities: boolean }): Promise<TechObject[]> {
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
      requires: requirements(f("ureq"), f("urqa")),
      builds: list(f("ubui")), trains: list(f("utra")), researches: list(f("ures")), upgradesTo: list(f("uupt")), sells: list(f("useu")),
      sellsItems: list(f("usei")), abilities: [...list(f("uabi")), ...list(f("uhab"))],
    });
  }
  for (const [id, { entry, base, custom }] of upgrades.list) {
    const f = (code: string) => valueOf(qk, entry, base, code);
    const name = custom || entry ? await customName(svc, upgrades.live, id, "w3q") : undefined;
    out.push({
      id, kind: "upgrade", name: name ?? qk.names.get(id) ?? qk.names.get(base) ?? id, race: f("grac").toLowerCase(), custom, changed: !custom && entry !== null,
      gold: num(f("gglb")), lumber: num(f("glmb")), time: num(f("gtib")), requires: requirements(f("greq"), f("grqc")),
    });
  }
  for (const [kind, ext, wanted] of [["item", "w3t", names.items], ["ability", "w3a", names.abilities]] as const) {
    if (!wanted) continue;
    const kd = await loadKind(w3, ext);
    const s = await sources(svc, kd, ext);
    for (const [id, { entry, base, custom }] of s.list) {
      const name = custom || entry ? await customName(svc, s.live, id, ext) : undefined;
      out.push({ id, kind, name: name ?? kd.names.get(id) ?? kd.names.get(base) ?? id, race: "", custom, changed: !custom && entry !== null });
    }
  }
  return out;
}
