// The MCP tools over object data: list_objects, get_object, set_object_fields, create_object, delete_object.
//
// Which object data they work on follows the World Editor: in a campaign project, the campaign's own
// (war3campaign.<kind>, which every chapter map has), as its Object Editor edits it there. In a chapter map, the
// map's own (war3map.<kind>); the campaign's objects are listed and shown too, as the chapter has them, but they're
// changed in the campaign project (the World Editor changes them in its Campaign Editor), so the tools refuse to
// change them from a chapter and say where that's done. A chapter can still change a game object the campaign
// changes: the map's values win where both set a field.

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { MCP_EDITS_SERVICE, type McpEditsService } from "../../extensions/services";
import { capped, jsonPathOf, mapStrings, readMapDoc, readMapDocStrict, requireMap, terrainFacts } from "../../lib/formats/mapdoc";
import { StringTable } from "../../lib/formats/wts";
import { nextFreeId, type KindData } from "../../lib/objects/metadata";
import { modsOf } from "../../lib/objects/refs";
import { usageSummary, type Usage } from "../../lib/usages";
import { dummyFieldsFor, type DummyField } from "./dummyunit";
import { addCustomObject, fieldLevel, fieldValue, NEGATIVE_REALS_SETTING, objectToEdit, rawOnlySkin, removeObject, setObjectField, type EditFile } from "./objectedit";
import { changedFields, compactLine, gameFields, gameObjectList, mapObjectList, modelPacks, OBJECT_KINDS, objectName, type MapObject, type MapObjects } from "./objectinfo";
import { campaignObjects, stripColors } from "./service";
import { isSkinField, listedPath, skinChanged, skinWritable, splitSkin, withLists, withSkin } from "./skin";
import { mergeSkin } from "./w3o";

/** Whether a project (its files) is a campaign: it has war3campaign.w3f, as the Campaign Editor decides. */
export const isCampaignFiles = (files: readonly { path: string }[]) => files.some((f) => /^map\/war3campaign\.w3f(\.json)?$/i.test(f.path.replace(/\\/g, "/")));

/** The name the open project's own object data files start with: a campaign's war3campaign, else war3map. */
export const objectPrefix = (w3: W3Api) => (isCampaignFiles(w3.workspace.files()) ?"war3campaign" : "war3map");

/** A chapter map's campaign's objects of one kind, as campaignObjects reads them, with their texts. */
interface Campaign { custom: MapObject[]; original: MapObject[]; resolve: (value: string) => string }

/** Where an id is in object data: a custom object's id, or a changed game object's base. */
const findIn = (file: { custom?: MapObject[]; original?: MapObject[] }, id: string): { o: MapObject; custom: boolean } | null => {
  const custom = file.custom?.find((o) => o.id === id);
  if (custom) return { o: custom, custom: true };
  const changed = file.original?.find((o) => o.base === id);
  return changed ? { o: changed, custom: false } : null;
};

const named = (o: MapObject) => modsOf(o).some((m) => /nam$/.test(m.field) && typeof m.value === "string" && m.value !== "");

/** The campaign's objects a chapter map's list shows besides its own: those it doesn't have itself (its own replace
 *  the campaign's custom objects, and its changes to a game object are listed as the map's). */
export function campaignListed(own: MapObjects, campaign: Pick<Campaign, "custom" | "original">): MapObjects {
  const ids = new Set((own.custom ?? []).map((o) => o.id)), bases = new Set((own.original ?? []).map((o) => o.base));
  return { custom: campaign.custom.filter((o) => o.id && !ids.has(o.id)), original: campaign.original.filter((o) => !bases.has(o.base)) };
}

/** What the Usages search (lib/usages.ts through w3.usages.list) answers for one subject. */
export interface UsesFound { usages: Usage[]; unreadable: string[] }

/** The tool's sentence about what still names `id`, from the Usages search's answer; "" when nothing does. */
export function describeUses(id: string, u: UsesFound): string {
  const summary = usageSummary(id, u.usages, 8);
  const still = summary ? `${summary.replace(/\.$/, "")}: those aren't changed, and now refer to nothing.` : "";
  const unknown = u.unreadable.length ? `Not checked, as ${u.unreadable.length === 1 ? "it is" : "they are"} there but can't be read: ${u.unreadable.join(", ")}.` : "";
  return [still, unknown].filter(Boolean).join(" ");
}

/** What in the open project still names `id`, by the Usages search (lib/usages.ts, through the Object Manager's
 *  w3.usages.list): scripts, triggers, other objects, placed ones, drop tables, the map info. */
export async function usesOf(w3: W3Api, id: string): Promise<UsesFound> {
  const found = await w3.commands.execute<{ results: { usages: Usage[] }[]; unreadable: string[] }>("w3.usages.list", [{ kind: "object", id }]);
  return { usages: found?.results?.[0]?.usages ?? [], unreadable: found?.unreadable ?? [] };
}

export interface ObjectToolDeps {
  /** The game's tables of an object kind (loadKind). */
  loadKind(kind: string): Promise<KindData>;
  /** An object data file without objects, for a kind the project has no file of yet. */
  emptyFile(): Promise<EditFile>;
}

/** Registers the object data tools (see the top of this file). */
export function registerObjectTools(w3: W3Api, ctx: ExtensionContext, deps: ObjectToolDeps) {
  const kindOf = (name: unknown) => {
    const kind = OBJECT_KINDS[String(name)];
    if (!kind) throw new Error(`kind must be one of: ${Object.keys(OBJECT_KINDS).join(", ")}.`);
    return kind;
  };
  const singular = (kind: string) => (Object.entries(OBJECT_KINDS).find(([, k]) => k === kind)?.[0] ?? "object").replace(/s$/, "");
  /** A chapter map's campaign's objects of `kind`; null when the map isn't a chapter (or the campaign has none of it).
   *  Throws when that can't be told or read. */
  const campaignOf = async (kind: string): Promise<Campaign | null> => {
    const c = await campaignObjects(w3, kind);
    if (!c) return null;
    const table = c.wts === null ? null : new StringTable(c.wts);
    return { custom: c.custom as MapObject[], original: c.original as MapObject[], resolve: (v) => table?.resolve(v) ?? v };
  };
  /** A tool's `kind` argument: the tables, what the project has of it, and in a chapter map its campaign's. */
  const toolKind = async (name: unknown) => {
    requireMap(w3);
    const kind = kindOf(name);
    const prefix = objectPrefix(w3);
    const [data, main, skin, resolve, campaign] = await Promise.all([
      deps.loadKind(kind), readMapDocStrict<EditFile>(w3, `map/${prefix}.${kind}.json`), readMapDocStrict<EditFile>(w3, `map/${prefix}Skin.${kind}.json`),
      mapStrings(w3, `map/${prefix}.wts`), prefix === "war3map" ? campaignOf(kind) : Promise.resolve(null),
    ]);
    // With the Skin file's fields (names, art), its values winning, as the World Editor shows them (skin.ts).
    const file: MapObjects = (withSkin(main, skin) as MapObjects | null) ?? {};
    return { kind, data, file, resolve, campaign };
  };
  const inCampaign = (kind: string, id: string, what: string) =>
    `${id} is ${what} of the campaign (war3campaign.${kind}), which every chapter map has. It's changed in the campaign project: open that in W3Proj Studio.`;
  ctx.subscriptions.push(
    w3.mcp.registerTool("list_objects", async ({ kind, scope, filter, limit, tileset, category, trees, creeps, compact }) => {
      const { data, file, resolve, campaign } = await toolKind(kind);
      const text = typeof filter === "string" ? filter.toLowerCase() : "";
      const hit = (o: { id: string; name: string; base?: string }) => o.id.toLowerCase().includes(text) || o.name.toLowerCase().includes(text) || data.searchText(o.base ?? o.id).includes(text);
      const wantTileset = tileset === "map" ? (await terrainFacts(w3))?.tileset : typeof tileset === "string" ? tileset : undefined;
      const stored = scope === "game" ? modelPacks(await w3.game.list()) : null;
      const game = () => gameObjectList(data, stripColors, wantTileset, typeof category === "string" ? category : undefined, stored ?? undefined, trees === true, creeps === true);
      const theirs = () => (campaign ? mapObjectList(campaignListed(file, campaign), data, campaign.resolve).map((o) => ({ ...o, campaign: true })) : []);
      const found = capped<{ id: string; name: string; takesRoom?: boolean }>((scope === "game" ? game() : [...mapObjectList(file, data, resolve), ...theirs()]).filter(hit), limit, 200);
      return compact === true ? { ...found, items: found.items.map(compactLine) } : found;
    }),
    w3.mcp.registerTool("get_object", async ({ kind, id, gameValues }) => {
      const { data, file, resolve, campaign } = await toolKind(kind);
      const own = findIn(file, String(id)), theirs = campaign ? findIn(campaign, String(id)) : null;
      const found = own ?? theirs;
      const base = found?.o.base ?? String(id);
      if (!found && !data.baseIds.includes(base)) throw new Error(`There's no ${String(kind)} object "${String(id)}" in this ${campaign ? "map, its campaign" : "project"} or the game.`);
      // The name the map gives it, else the campaign's, else the game's.
      const name = own && named(own.o) ? objectName(own.o, data, resolve) : theirs ? objectName(theirs.o, data, campaign!.resolve) : objectName(own?.o ?? { base }, data, resolve);
      return {
        id, name, ...(found?.custom ? { base } : {}), custom: !!found?.custom,
        ...(!own && theirs ? { campaign: true } : {}),
        changes: own ? changedFields(own.o, data, resolve) : theirs ? changedFields(theirs.o, data, campaign!.resolve) : [],
        // A game object both change: the campaign's changes under the map's.
        ...(own && theirs ? { campaignChanges: changedFields(theirs.o, data, campaign!.resolve) } : {}),
        ...(gameValues === true ? { gameValues: gameFields(base, data) } : {}),
      };
    }),
  );
  /** One edit of a kind's object data (the project's own: see the top). Files without changes to game objects stay
   *  tidy, as the editor keeps them. `change` gets the chapter map's campaign's objects of the kind (null when it isn't
   *  a chapter; an error when they can't be read, for `change` to fail with where it needs them). */
  const editObjects = async (title: string, kindName: unknown, change: (file: EditFile, kind: string, data: KindData, campaign: Campaign | Error | null) => void | Promise<void>) => {
    const root = requireMap(w3).root;
    const kind = kindOf(kindName);
    const prefix = objectPrefix(w3);
    const path = jsonPathOf(w3, `${prefix}.${kind}`);
    const [data, edits, campaign] = await Promise.all([
      deps.loadKind(kind), w3.services.get<McpEditsService>(MCP_EDITS_SERVICE),
      prefix === "war3map" ? campaignOf(kind).catch((e: unknown) => (e instanceof Error ? e : new Error(String(e)))) : Promise.resolve(null),
    ]);
    // The Skin file: changed through `read` as text; kept raw, it is read through its codec and can't be changed.
    const paths = w3.workspace.files().map((f) => f.path);
    const skinPath = listedPath(paths, `map/${prefix}Skin.${kind}.json`);
    const rawSkin = rawOnlySkin(paths, kind, prefix);
    const raw = rawSkin ? await readMapDocStrict<EditFile>(w3, skinPath) : null;
    return edits.edit(title, async (read) => {
      // Which file, and the campaign's objects, were the project's then: another one opened meanwhile isn't edited.
      if (w3.workspace.project()?.root !== root) throw new Error("Another project was opened meanwhile; nothing was changed.");
      const text = await read(path);
      const main: EditFile | null = text === null ? null : JSON.parse(text);
      const skinText = rawSkin ? null : await read(skinPath);
      const skin: EditFile | null = rawSkin ? raw : skinText === null ? null : JSON.parse(skinText);
      // The objects as the World Editor shows them, the Skin file's fields in them; split again below (skin.ts).
      const file = mergeSkin(main ? withLists(main) : { ...(await deps.emptyFile()), ...(skin ? { version: skin.version } : {}) }, skin && withLists(skin), { addSkinOnly: true });
      await change(file, kind, data, campaign);
      const split = splitSkin(file, main && withLists(main), skin && withLists(skin), {
        toSkin: (field) => isSkinField(data.fieldById.get(field)),
        skinWritable: skinWritable(file.version, rawSkin ? "raw" : skin ? "json" : "none"),
      });
      const tidy = { ...split.main, original: split.main.original.filter((o) => (o.sets ?? [{ mods: o.mods ?? [] }]).some((s) => s.mods.length)) };
      // Encodes it too: what can't be packed doesn't get written.
      const out = [{ path, text: await w3.backend.invoke<string>("objects_canonicalize", { name: path, text: JSON.stringify(tidy) }) }];
      if (skinChanged(skin && withLists(skin), split.skin)) {
        if (rawSkin) throw new Error(`${prefix}Skin.${kind} is kept raw in this project and holds fields of what was changed, so it can't be changed here. Nothing was changed.`);
        // Written first: a field moving into it is never missing from both files.
        out.unshift({ path: skinPath, text: await w3.backend.invoke<string>("objects_canonicalize", { name: skinPath, text: JSON.stringify(split.skin) }) });
      }
      return out;
    });
  };
  /** Fails, saying why, when `id` is the campaign's and not the map's (the map would change nothing of it). */
  const refuseCampaignOnly = (file: EditFile, kind: string, id: string, campaign: Campaign | Error | null, gameHas: boolean) => {
    if (findIn(file, id) || gameHas || !campaign) return;
    if (campaign instanceof Error) throw new Error(`"${id}" isn't in this map's object data or the game's, and the campaign's can't be read: ${campaign.message}`);
    if (campaign.custom.some((o) => o.id === id)) throw new Error(inCampaign(kind, id, `a custom ${singular(kind)}`));
  };
  ctx.subscriptions.push(
    w3.mcp.registerTool("set_object_fields", async ({ kind, id, changes }) => {
      if (!Array.isArray(changes) || !changes.length) throw new Error("changes must list what to change.");
      const list = changes as { field: string; level?: unknown; value: unknown }[];
      const allowNegative = w3.settings.get<boolean>(NEGATIVE_REALS_SETTING) === true;
      const changed = await editObjects(`Set ${list.length} field${list.length === 1 ? "" : "s"} of ${String(id)}`, kind, (file, ext, data, campaign) => {
        const gameHas = data.baseIds.includes(String(id));
        refuseCampaignOnly(file, ext, String(id), campaign, gameHas);
        const o = objectToEdit(file, String(id), gameHas);
        // A game object the campaign changes: what the map inherits is the campaign's value (a game object only: a
        // custom object of the map replaces the campaign's of that id whole).
        const inherited = !o.id && campaign && !(campaign instanceof Error) ? campaign.original.find((c) => c.base === o.base) : undefined;
        // Runs on a parsed copy: a throw here leaves the file as it was.
        for (const c of list) {
          const f = data.fieldsFor(o.base).find((x) => x.id === c.field);
          if (!f) throw new Error(`${String(c.field)} isn't a field of ${o.base}. get_object with gameValues lists them.`);
          const at = fieldLevel(f, c.level);
          const fromCampaign = inherited && modsOf(inherited).find((m) => m.field === f.id && (m.level ?? 0) === at);
          const before = fromCampaign ? String(fromCampaign.value) : data.defaultValue(o.base, f, at);
          setObjectField(o, ext, f, at, c.value === null ? null : fieldValue(f, c.value, { allowNegative }), before);
        }
      });
      return changed ? `Changed ${list.length} field${list.length === 1 ? "" : "s"} of ${String(id)}.` : "It already had those values.";
    }),
    w3.mcp.registerTool("create_object", async ({ kind, base, name, preset }) => {
      if (preset !== undefined && preset !== "dummy") throw new Error(`preset "${String(preset)}" isn't known: the one there is "dummy".`);
      if (preset === "dummy" && kind !== "units") throw new Error("The dummy preset is for units.");
      let made = "";
      let presetSet: DummyField[] = [];
      const prefix = objectPrefix(w3);
      await editObjects(`Create an object from ${String(base)}`, kind, async (file, ext, data, campaign) => {
        const from = String(base);
        if (!data.baseIds.includes(from)) throw new Error(`There's no game object "${from}" of that kind.`);
        const taken = new Set([...file.custom.map((o) => o.id ?? ""), ...file.original.map((o) => o.base), ...data.baseIds]);
        // Ids should be unique over all kinds: scripts name them without saying which. A chapter map's campaign's
        // custom objects count too: a new one of the same id would replace the campaign's in this map.
        if (campaign instanceof Error) throw new Error(`The campaign's object data can't be read (${campaign.message}), so it isn't known which ids it uses.`);
        for (const o of campaign?.custom ?? []) if (o.id) taken.add(o.id);
        for (const other of Object.values(OBJECT_KINDS).filter((k) => k !== ext)) {
          const known = await readMapDoc<MapObjects>(w3, `map/${prefix}.${other}.json`);
          for (const o of known?.custom ?? []) if (o.id) taken.add(o.id);
          for (const b of (await deps.loadKind(other)).baseIds) taken.add(b);
          if (prefix === "war3map") {
            const theirs = await campaignOf(other).catch((e: unknown) => { throw new Error(`The campaign's object data can't be read (${e instanceof Error ? e.message : String(e)}), so it isn't known which ids it uses.`); });
            for (const o of theirs?.custom ?? []) if (o.id) taken.add(o.id);
          }
        }
        made = nextFreeId(ext, from, taken);
        const o = addCustomObject(file, from, made);
        if (typeof name === "string" && name) {
          const f = data.fieldsFor(from).find((x) => /nam$/.test(x.id) && x.valueType === "string");
          if (f) setObjectField(o, ext, f, f.repeat > 0 ? 1 : 0, fieldValue(f, name), undefined);
        }
        if (preset === "dummy") {
          const fields = new Map(data.fieldsFor(from).map((f) => [f.id, f]));
          presetSet = dummyFieldsFor(new Set(fields.keys())).set;
          for (const d of presetSet) {
            const f = fields.get(d.field)!;
            const at = f.repeat > 0 ? 1 : 0;
            setObjectField(o, ext, f, at, fieldValue(f, d.value), data.defaultValue(from, f, at));
          }
        }
      });
      return presetSet.length ? { id: made, set: presetSet.map((d) => ({ field: d.field, value: d.value, why: d.why })) } : { id: made };
    }),
    w3.mcp.registerTool("delete_object", async ({ kind, id }) => {
      const prefix = objectPrefix(w3), root = w3.workspace.project()?.root;
      await editObjects(`Delete object ${String(id)}`, kind, (file, ext, _data, campaign) => {
        if (removeObject(file, String(id))) return;
        if (campaign instanceof Error) throw new Error(`The map has no object or change "${String(id)}", and its campaign's object data can't be read: ${campaign.message}`);
        const theirs = campaign && findIn(campaign, String(id));
        if (theirs) throw new Error(inCampaign(ext, String(id), theirs.custom ? `a custom ${singular(ext)}` : "a game object changed"));
        throw new Error(`The ${prefix === "war3campaign" ? "campaign" : "map"} has no object or change "${String(id)}".`);
      });
      // What still names it, from the files as they are now (the edit is saved); not another project's.
      if (w3.workspace.project()?.root !== root) return `Removed ${String(id)}. Another project was opened since, so what still names it wasn't looked at.`;
      let found: UsesFound;
      try { found = await usesOf(w3, String(id)); } catch (e) {
        return `Removed ${String(id)}. What still names it couldn't be looked at (${e instanceof Error ? e.message : String(e)}). list_problems shows what's left.`;
      }
      if (w3.workspace.project()?.root !== root) return `Removed ${String(id)}. Another project was opened since, so what still names it wasn't looked at.`;
      const uses = describeUses(String(id), found);
      const chapters = prefix === "war3campaign" ? " Its chapter maps' own scripts and placed objects weren't looked at: open each to check." : "";
      return `Removed ${String(id)}.${uses ? ` ${uses}` : " Nothing in the project names it."}${chapters} list_problems shows what's left.`;
    }),
  );
}
