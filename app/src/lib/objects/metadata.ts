// Object editor knowledge from the game's own data: which fields exist for
// which objects, their labels and types, base objects, their names and the
// default (inherited) value of every field.

import type { W3Api } from "../../extensions/api";
import { rangeOf, type FieldRange } from "./limits";
import { artValue, reforgedArt } from "./artset";
import { isSkinFileOf, SkinIds } from "./skinids";
import { listItem, parseIni, parseIniRaw, parseSlk, unquote, westring } from "../formats/text";
import { forgetWithGameFiles } from "../modecache";

export type ValueType = "int" | "real" | "unreal" | "string";

/** "forceDisplayHP" → "Force Display HP". */
function humanize(name: string): string {
  return name
    .replace(/([a-z])([A-Z0-9])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/^./, (c) => c.toUpperCase());
}

/** The World Editor label, or — for newer fields whose WESTRING the game
 *  doesn't ship — the readable column name. */
function fieldLabel(we: Map<string, string>, r: Record<string, string>): string {
  const label = westring(we, r.displayName ?? r.field ?? r.ID);
  return label.startsWith("WESTRING_") ? humanize(r.field ?? r.ID) : label;
}

/** Enum/flag metadata types that the binary format stores as integers. */
const INT_TYPES = new Set(["int", "bool", "attackBits", "channelType", "deathType", "teamColor", "spellDetail", "detectionType", "defenseTypeInt"]);

export function valueTypeOf(metaType: string): ValueType {
  if (INT_TYPES.has(metaType) || metaType.endsWith("Flags")) return "int";
  return metaType === "real" ? "real" : metaType === "unreal" ? "unreal" : "string";
}

/** The Profile keys (lower case) that a metadata file splits into list items: those with a row of `index` 1 or more
 *  (Buttonpos: ubpx index 0, ubpy index 1). Index 0 alone doesn't say so: a key no other row shares has index 0 too
 *  (Name, Ubertip, Art), and its value is the whole text, commas and all. */
export function profileListKeys(rows: Iterable<Record<string, string>>): Set<string> {
  const out = new Set<string>();
  for (const r of rows) if (r.slk === "Profile" && r.field && Number(r.index) >= 1) out.add(r.field.toLowerCase());
  return out;
}

/** Which item of its Profile value a non-repeating field is, or -1 for the whole value (see profileListKeys). */
export function profileItem(f: Pick<FieldMeta, "field" | "index">, listKeys: ReadonlySet<string>): number {
  return f.index >= 0 && listKeys.has(f.field.toLowerCase()) ? f.index : -1;
}

export interface FieldMeta {
  id: string;
  label: string;
  category: string;
  type: string;
  valueType: ValueType;
  /** Source table ("UnitBalance", "AbilityData", "Profile", …) and column/key. */
  slk: string;
  field: string;
  index: number;
  /** > 0: one value per level. */
  repeat: number;
  /** Ability "DataA…" column (1 = A) — also the mod's data pointer. */
  data: number;
  sort: string;
  /** The range the World Editor keeps a number field in. */
  range?: FieldRange;
  use: Record<string, string>;
  useSpecific?: string[];
  notSpecific?: string[];
}

export interface FacetDef {
  id: string;
  label: string;
}

/** A stored name as text: a WESTRING_ key the game knows becomes its text; a plain value or an unknown key stays as it is. */
export function storedName(we: ReadonlyMap<string, string>, value: string): string {
  if (!/^WESTRING_/i.test(value)) return value;
  const text = westring(we, value);
  return text.toUpperCase().startsWith("WESTRING_") ? value : text;
}

export interface KindData {
  kind: string;
  /** Attributes base objects can be filtered by (race, type, …). */
  facetDefs: FacetDef[];
  /** Facet id → display value for a base object. */
  facets(baseId: string): Record<string, string>;
  fields: FieldMeta[];
  fieldById: Map<string, FieldMeta>;
  /** Base object id → display name. */
  names: Map<string, string>;
  /** A stored WESTRING_… name as the game's text ("WESTRING_DOOD_APMS" on a new doodad); anything else, or a key the game lacks, unchanged. */
  westring(value: string): string;
  /** Lower-case English words for a base object from the game's tables, on any install: the shown
   *  names are in the install's language, so "footman" wouldn't find a German Fußsoldat. */
  searchText(baseId: string): string;
  /** Base object ids that exist in the game, in table order. */
  baseIds: string[];
  /** Level count of a base object (1 for kinds without levels). */
  levels(baseId: string): number;
  /** Fields that apply to a base object. */
  fieldsFor(baseId: string): FieldMeta[];
  /** Inherited value of a field (level is 1-based for repeating fields, else 0). `artMode`: the graphics mode whose
   *  art fields to read ("sd", "hd", "de"; see artset.ts), else the one set (`game.graphicsMode`). */
  defaultValue(baseId: string, f: FieldMeta, level: number, artMode?: string): string | undefined;
  /** An art field's other value in the 3.0 art (DE): the HD art of an entry without its own DE one (reforgedArt),
   *  read by the game when the first one's file isn't stored. Single values only. */
  reforgedDefault?(baseId: string, f: FieldMeta): string | undefined;
}

/** English words of table rows: their internal name and comment columns, which no locale changes.
 *  "HeroPaladin" gives "hero paladin" too. Strings to look up (WESTRING_…) aren't words. */
export function englishWords(rows: readonly Record<string, string>[]) {
  const words = new Set<string>();
  for (const row of rows) {
    for (const [column, value] of Object.entries(row)) {
      if (!/^(name|comments?|comment\(s\))$/i.test(column) || !value || value.startsWith("WESTRING_")) continue;
      words.add(value.trim().replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase());
    }
  }
  return [...words].join(" ");
}

/** Per object kind: metadata SLK and the data tables (SLK name → path, key column). The SLK name is the one the
 *  metadata's `slk` column gives (DoodadMetaData says "DoodadData" for Doodads.slk); see tableOf. */
const KINDS: Record<string, { meta: string; tables: Record<string, [string, string]>; main: string }> = {
  w3u: {
    meta: "Units\\UnitMetaData.slk",
    main: "UnitData",
    tables: {
      UnitData: ["Units\\UnitData.slk", "unitID"],
      UnitBalance: ["Units\\UnitBalance.slk", "unitBalanceID"],
      UnitUI: ["Units\\UnitUI.slk", "unitUIID"],
      UnitWeapons: ["Units\\UnitWeapons.slk", "unitWeaponID"],
      UnitAbilities: ["Units\\UnitAbilities.slk", "unitAbilID"],
    },
  },
  w3t: { meta: "Units\\UnitMetaData.slk", main: "ItemData", tables: { ItemData: ["Units\\ItemData.slk", "itemID"] } },
  w3a: { meta: "Units\\AbilityMetaData.slk", main: "AbilityData", tables: { AbilityData: ["Units\\AbilityData.slk", "alias"] } },
  w3h: { meta: "Units\\AbilityBuffMetaData.slk", main: "AbilityBuffData", tables: { AbilityBuffData: ["Units\\AbilityBuffData.slk", "alias"] } },
  w3b: { meta: "Units\\DestructableMetaData.slk", main: "DestructableData", tables: { DestructableData: ["Units\\DestructableData.slk", "DestructableID"] } },
  w3d: { meta: "Doodads\\DoodadMetaData.slk", main: "DoodadData", tables: { DoodadData: ["Doodads\\Doodads.slk", "doodID"] } },
  w3q: { meta: "Units\\UpgradeMetaData.slk", main: "UpgradeData", tables: { UpgradeData: ["Units\\UpgradeData.slk", "upgradeid"] } },
};

interface Shared {
  we: Map<string, string>;
  /** UI/WorldEditData.txt (category codes → labels). */
  editData: Map<string, Map<string, string>>;
  /** Merged INI "profile" data of every Units/Doodads *.txt, locale files last. */
  profile: Map<string, Map<string, string>>;
  names: Map<string, string>;
  /** Section names and skinTypes of each profile file (game path), for SkinIds. */
  sections: { path: string; sections: [string, string | undefined][] }[];
}

/** The game reads of one load, as background reads while nobody waits on it (see loadKind). */
class Reads {
  /** Asked and not landed yet. */
  private running = new Set<string>();
  constructor(private w3: W3Api, private background: boolean) {}
  text(path: string): Promise<string> {
    this.running.add(path);
    const read = this.w3.game.readText(path, this.background ? { background: true } : undefined);
    const done = () => { this.running.delete(path); };
    read.then(done, done);
    return read;
  }
  /** Someone waits on the load now: its reads still queued go ahead of the background ones (asked
   *  again, the game's read queue moves them up), and the rest are asked as reads waited on. */
  waitedOn() {
    if (!this.background) return;
    this.background = false;
    for (const path of this.running) this.w3.game.readText(path).catch(() => {});
  }
}

let shared: { data: Promise<Shared>; reads: Reads } | null = null;
let strings: { data: Promise<Map<string, string>>; reads: Reads } | null = null;

/** WorldEditStrings.txt and WorldEditGameStrings.txt merged (keys in upper case), read and parsed once for everyone
 *  who needs them (the object data's labels, the Object Editor's value types). A file the game lacks adds nothing. */
function stringsOf(reads: Reads, background: boolean): Promise<Map<string, string>> {
  if (strings) {
    if (!background) strings.reads.waitedOn();
    return strings.data;
  }
  const texts = ["UI\\WorldEditStrings.txt", "UI\\WorldEditGameStrings.txt"].map((file) => reads.text(file).catch(() => ""));
  const data = (async () => {
    const we = new Map<string, string>();
    for (const text of texts) {
      for (const section of parseIni(await text).values()) for (const [k, v] of section) we.set(k.toUpperCase(), v);
    }
    return we;
  })();
  const entry = { data, reads };
  strings = entry;
  data.catch(() => { if (strings === entry) strings = null; });
  return data;
}

export function loadWorldEditStrings(w3: W3Api): Promise<Map<string, string>> {
  return stringsOf(new Reads(w3, false), false);
}
const cache = new Map<string, { data: Promise<KindData>; reads: Reads }>();
// Read before the game folder was set, the tables are empty or failed: read again once it is (or changes).
forgetWithGameFiles(() => { shared = null; strings = null; cache.clear(); });

function loadShared(w3: W3Api, background: boolean): Promise<Shared> {
  if (shared) {
    if (!background) shared.reads.waitedOn();
    return shared.data;
  }
  const reads = new Reads(w3, background);
  const data = (async () => {
    // All asked at once (about 70 files): one after another, each waited its turn behind the reads
    // queued meanwhile (a map's models), and the last landed seconds after the terrain's picture.
    // They're merged in the order below, whichever lands first.
    const weAsked = stringsOf(reads, background);
    const editDataText = reads.text("UI/WorldEditData.txt").catch(() => "");
    // Base-layer and locale INI files under Units/ and Doodads/ hold the
    // "Profile" fields (names, tooltips, art, hotkeys, …).
    const files = (await w3.game.list()).filter((p) =>
      /^war3\.w3mod:(_locales\/[a-z]{4}\.w3mod:)?(units|doodads)\/[^/]*\.txt$/i.test(p));
    files.sort((a, b) => Number(a.includes("_Locales")) - Number(b.includes("_Locales")));
    const texts = files.map((f) => reads.text(f));
    // One that fails fails the whole (as before); the others aren't left as unhandled rejections.
    for (const t of texts) t.catch(() => {});
    const we = await weAsked;
    const profile = new Map<string, Map<string, string>>();
    const sections: Shared["sections"] = [];
    for (const [i, text] of texts.entries()) {
      const ini = parseIniRaw(await text);
      sections.push({ path: files[i], sections: [...ini].map(([id, kv]) => [id, kv.get("skintype")]) });
      for (const [id, kv] of ini) {
        const merged = profile.get(id) ?? new Map();
        for (const [k, v] of kv) merged.set(k, v);
        profile.set(id, merged);
      }
    }
    const editData = parseIni(await editDataText);
    const names = new Map<string, string>();
    for (const [id, kv] of profile) {
      const n = kv.get("name") ?? kv.get("bufftip") ?? kv.get("editorname");
      // Doodads and destructables name a string (Name=WESTRING_DOOD_APMS), which can be missing:
      // then the object's own table has something better than the key.
      const text = n ? westring(we, unquote(n)) : "";
      if (n && !text.startsWith("WESTRING_")) names.set(id, unquote(n).startsWith("WESTRING_") ? text : unquote(n));
    }
    return { we, editData, profile, names, sections };
  })();
  const entry = { data, reads };
  shared = entry;
  data.catch(() => { if (shared === entry) shared = null; });
  return data;
}

/** A kind's object data from the game's tables, read once. `background`: for a view nobody waits
 *  on (the Object Manager): its game reads go after the ones someone waits on (a map opening) until
 *  a caller without it asks for the same kind. */
export function loadKind(w3: W3Api, kind: string, opts?: { background?: boolean }): Promise<KindData> {
  const background = opts?.background === true;
  let entry = cache.get(kind);
  if (!entry) {
    const reads = new Reads(w3, background);
    const data = buildKind(w3, kind, reads, background);
    const made = { data, reads };
    entry = made;
    data.catch(() => { if (cache.get(kind) === made) cache.delete(kind); });
    cache.set(kind, made);
  } else if (!background) {
    entry.reads.waitedOn();
    // Its shared files too, which a background load may have started.
    shared?.reads.waitedOn();
  }
  return entry.data;
}

async function buildKind(w3: W3Api, kind: string, reads: Reads, background: boolean): Promise<KindData> {
  const spec = KINDS[kind];
  if (!spec) throw new Error(`unknown object kind ${kind}`);
  // The kind's own tables are asked for with the shared files, not after them.
  const tableTexts = Object.values(spec.tables).map(([path]) => reads.text(path));
  const metaText = reads.text(spec.meta);
  for (const t of [...tableTexts, metaText]) t.catch(() => {});
  const { we, editData, profile, names: sharedNames, sections } = await loadShared(w3, background);

  const tables = new Map<string, Map<string, Record<string, string>>>();
  for (const [i, [name, [, key]]] of Object.entries(spec.tables).entries()) {
    const rows = new Map<string, Record<string, string>>();
    for (const r of parseSlk(await tableTexts[i])) if (r[key]) rows.set(r[key], r);
    tables.set(name, rows);
  }
  const main = tables.get(spec.main)!;
  /** A metadata `slk` name's table: as spelled, else in another case, else a kind's only table (a metadata file
   *  naming its table otherwise than KINDS would otherwise give no defaults at all). */
  const tableOf = (slk: string) => {
    const lower = slk.toLowerCase();
    return tables.get(slk) ?? [...tables].find(([name]) => name.toLowerCase() === lower)?.[1] ?? (tables.size === 1 ? main : undefined);
  };
  // The kind's skin sections, for types whose section is spelled in another case (skinids.ts).
  const skinIds = new SkinIds(kind, sections.filter((s) => isSkinFileOf(kind, s.path)).flatMap((s) => s.sections));
  /** A type's profile values: its own sections', then its skin section's where that's spelled otherwise. */
  const profileOf = (baseId: string): ((key: string) => string | undefined) | undefined => {
    const own = profile.get(baseId), skin = skinIds.section(baseId);
    const other = skin !== undefined && skin !== baseId ? profile.get(skin) : undefined;
    if (!own && !other) return undefined;
    return (key) => own?.get(key) ?? other?.get(key);
  };

  const fields: FieldMeta[] = [];
  const metaRows = parseSlk(await metaText);
  const listKeys = profileListKeys(metaRows);
  for (const r of metaRows) {
    if (!r.ID) continue;
    if (kind === "w3t" && r.useItem !== "1") continue;
    if (kind === "w3u" && r.useUnit !== "1" && r.useHero !== "1" && r.useBuilding !== "1") continue;
    fields.push({
      id: r.ID,
      label: fieldLabel(we, r),
      category: westring(we, `WESTRING_OE_CAT_${(r.category ?? "").toUpperCase()}`).replace(/^WESTRING_OE_CAT_/, ""),
      type: r.type ?? "string",
      valueType: valueTypeOf(r.type ?? "string"),
      slk: r.slk ?? "",
      field: r.field ?? "",
      index: Number(r.index ?? -1),
      repeat: Number(r.repeat ?? 0),
      data: Number(r.data ?? 0),
      sort: r.sort ?? "",
      range: rangeOf(r.type ?? "string", r.minVal, r.maxVal),
      use: r,
      useSpecific: r.useSpecific ? r.useSpecific.split(",") : undefined,
      notSpecific: r.notSpecific ? r.notSpecific.split(",") : undefined,
    });
  }
  fields.sort((a, b) => a.sort.localeCompare(b.sort));
  const fieldById = new Map(fields.map((f) => [f.id, f]));

  const names = new Map(sharedNames);
  for (const id of main.keys()) {
    const skin = skinIds.section(id);
    if (!names.has(id) && skin !== undefined && skin !== id && sharedNames.has(skin)) names.set(id, sharedNames.get(skin)!);
  }
  for (const [id, r] of main) {
    const n = r.Name ?? r.name;
    const text = n?.startsWith("WESTRING_") ? westring(we, n) : "";
    if (text && !text.startsWith("WESTRING_")) names.set(id, text);
    else if (!names.has(id) && (r.comment || n)) names.set(id, r.comment || n);
  }

  const isHero = (id: string) => kind === "w3u" && /^[A-Z]/.test(id);
  const isBuilding = (id: string) => tables.get("UnitBalance")?.get(id)?.isbldg === "1";

  const row = (table: string, id: string) => tables.get(table)?.get(id) ?? {};
  /** "D" → "Destructibles" via a [Section] of WorldEditData.txt (value: label,icon). */
  const category = (section: string, code: string | undefined) =>
    code ? westring(we, (editData.get(section)?.get(code.toLowerCase()) ?? code).split(",")[0]) : "—";
  const facetFns: Record<string, [FacetDef, (id: string) => string][]> = {
    w3u: [
      [{ id: "race", label: "Race" }, (id) => raceLabel(row("UnitData", id).race)],
      [{ id: "type", label: "Type" }, (id) => (isHero(id) ? "Hero" : isBuilding(id) ? "Building" : "Unit")],
      [{ id: "source", label: "Source" }, (id) => (row("UnitUI", id).campaign === "1" ? "Campaign" : "Melee")],
    ],
    w3t: [
      [{ id: "class", label: "Class" }, (id) => row("ItemData", id).class ?? "—"],
      [{ id: "level", label: "Level" }, (id) => `Level ${row("ItemData", id).Level ?? "?"}`],
    ],
    w3a: [
      [{ id: "race", label: "Race" }, (id) => raceLabel(row("AbilityData", id).race)],
      [{ id: "use", label: "Used by" }, (id) => (row("AbilityData", id).hero === "1" ? "Hero" : row("AbilityData", id).item === "1" ? "Item" : "Unit")],
    ],
    w3h: [
      [{ id: "race", label: "Race" }, (id) => raceLabel(row("AbilityBuffData", id).race)],
      [{ id: "kind", label: "Kind" }, (id) => (row("AbilityBuffData", id).isEffect === "1" ? "Effect" : "Buff")],
    ],
    w3b: [
      [{ id: "category", label: "Category" }, (id) => category("DestructibleCategories", row("DestructableData", id).category)],
      [{ id: "target", label: "Targeted as" }, (id) => row("DestructableData", id).targType ?? "—"],
    ],
    w3d: [[{ id: "category", label: "Category" }, (id) => category("DoodadCategories", row("DoodadData", id).category)]],
    w3q: [[{ id: "race", label: "Race" }, (id) => raceLabel(row("UpgradeData", id).race)]],
  };
  const fns = facetFns[kind] ?? [];
  /** searchText's answers: a filtered list asks for every row's on each key typed. */
  const words = new Map<string, string>();

  return {
    kind,
    facetDefs: fns.map(([d]) => d),
    facets: (id) => Object.fromEntries(fns.map(([d, fn]) => [d.id, fn(id)])),
    fields,
    fieldById,
    names,
    westring: (value) => storedName(we, value),
    searchText: (id) => {
      let text = words.get(id);
      if (text === undefined) words.set(id, (text = englishWords([...tables.values()].flatMap((t) => { const r = t.get(id); return r ? [r] : []; }))));
      return text;
    },
    baseIds: [...main.keys()],
    levels(baseId) {
      if (kind === "w3a") return Math.max(1, Number(main.get(baseId)?.levels ?? 1));
      if (kind === "w3q") return Math.max(1, Number(main.get(baseId)?.maxlevel ?? 1));
      return 1;
    },
    fieldsFor(baseId) {
      return fields.filter((f) => {
        if (f.useSpecific && !f.useSpecific.includes(baseId)) return false;
        if (f.notSpecific?.includes(baseId)) return false;
        if (kind === "w3u") {
          const use = isHero(baseId) ? f.use.useHero : isBuilding(baseId) ? f.use.useBuilding : f.use.useUnit;
          return use === "1";
        }
        return true;
      });
    },
    defaultValue(baseId, f, level, artMode) {
      if (f.slk === "Profile") {
        // Reforged skin files split some fields per art set ("Art:sd", "Art:hd").
        const get = profileOf(baseId), key = f.field.toLowerCase();
        const mode = artMode ?? w3.settings.get<string>("game.graphicsMode") ?? "hd";
        const raw = get ? artValue(get, key, mode) : undefined;
        if (raw === undefined) return undefined;
        if (f.repeat > 0) return listItem(raw, Math.max(0, level - 1)) ?? undefined;
        const item = profileItem(f, listKeys);
        return item >= 0 ? listItem(raw, item) : unquote(raw);
      }
      const row = tableOf(f.slk)?.get(baseId);
      if (!row) return undefined;
      let col = f.field;
      if (f.data > 0) col += String.fromCharCode(64 + f.data);
      if (f.repeat > 0) col += String(level);
      const v = row[col];
      return v === undefined || v === "-" || v === "_" ? undefined : v;
    },
    reforgedDefault(baseId, f) {
      if (f.slk !== "Profile" || f.repeat > 0 || profileItem(f, listKeys) >= 0) return undefined;
      const get = profileOf(baseId);
      const raw = get ? reforgedArt(get, f.field.toLowerCase(), "de") : undefined;
      return raw === undefined ? undefined : unquote(raw);
    },
  };
}

const RACES: Record<string, string> = {
  human: "Human", orc: "Orc", undead: "Undead", nightelf: "Night Elf", naga: "Naga", demon: "Demon",
  creeps: "Creeps", critters: "Critters", commoner: "Commoner", other: "Neutral / Other", unknown: "Neutral / Other",
};
function raceLabel(race: string | undefined): string {
  return race ? (RACES[race.toLowerCase()] ?? race) : "Neutral / Other";
}

const ID_PREFIX: Record<string, string> = { w3t: "I", w3a: "A", w3h: "B", w3b: "B", w3d: "D", w3q: "R" };
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** The World Editor's id scheme: unit ids keep the base's first letter
 *  ("hfoo" → "h000"), other kinds use a fixed prefix; then 000, 001 … ZZZ. */
export function nextFreeId(kind: string, baseId: string, taken: Set<string>): string {
  const prefix = kind === "w3u" ? baseId[0] : (ID_PREFIX[kind] ?? "X");
  for (let n = 0; n < 36 ** 3; n++) {
    const id = prefix + DIGITS[Math.floor(n / 1296)] + DIGITS[Math.floor(n / 36) % 36] + DIGITS[n % 36];
    if (!taken.has(id)) return id;
  }
  throw new Error("no free object ids left");
}
