// The built-in checks of the Problems view (more in mapchecks.ts): the map script's errors, file
// paths in object data that don't exist (or point to someone's disk),
// textures of imported models, placed objects of unknown types, placed objects
// without a Classic model, and import list entries without their file.

import { readMapDoc, readMapDocStrict, requireMap } from "../../lib/formats/mapdoc";
import type { W3Api } from "../../extensions/api";
import type { Problem, ProblemCheck, ProblemFix } from "../../extensions/services";
import { toProjectPath } from "../../lib/formats/archivepath";
import { isLocaleWts } from "../../lib/formats/localewts";
import { parseSlk } from "../../lib/formats/text";
import { encodeBlp1Jpeg } from "../../lib/image/encode";
import { decodeImage } from "../../lib/image/index.ts";
import { toClassicMdx } from "../../lib/model/classic";
import { checkJassSliced, envFromSliced } from "../../lib/jass/check";
import { sliceTurn } from "../../lib/slice";
import { checkLua, luaKnownNames } from "../../lib/lua/check";
import { gameLuaApi } from "../../lib/lua/env";
import { ident } from "../../lib/script/names";
import { readScriptFile } from "../../lib/script/guard";
import { TRIGGERS_ROOT, type ProjectTriggers } from "../../lib/triggers/project";
import { lintTexts, placeScriptDiagnosticsSliced, textPositions, type TextDiagnostic, type TriggerText } from "../../lib/triggers/textcheck";
import { mapScriptJassEnv } from "../../lib/jass/env";
import { parseMdx, renameTextures } from "../../lib/model/mdx";
import { loadKind } from "../../lib/objects/metadata";
import type { ModeChoices, ModelPicker } from "./modelchoices";
import { chooseFolder, mergedValues, modelExists, modelFieldValue, modelNames, planImports, planModelEdit, serialQueue, textureLacking } from "./fixplan";
import { conversionPlans, conversionSources, type ModelArt, readLayered, refuseUnlikeClassic, type Source, SOURCE_NAME, sourcesText, textureCandidates, uniqueName, variationFiles } from "./reforged";
import { gamePartOf, isMachinePath } from "../../lib/model/texpath";
import { editPlacedFile, isRandomId, knownPlacedTypes, rebuildDerived } from "./invalid";
import { FileLookup, modesWithout, plainPath, withoutVariant, type FileKind } from "./lookup";
import { mapLimit, RunScope } from "./runscope";
import { archivePath, CAMPAIGN_IMPORT_FOLDER, classicPathOf, entryFile, IMPORT_FOLDER, isReforgedPath, kindOf as kindOfImport, listedPath, otherExtensionImports, reforgedPathOf, unlistedFiles, type ImportEntry } from "../../lib/imports";
import { checkpointOrStop } from "../../lib/checkpoint";
import { orNullIfMissing } from "../../lib/oserror";

export { FileLookup };

const KINDS = ["w3u", "w3t", "w3a", "w3h", "w3b", "w3d", "w3q"];
/** Object data field types that hold file paths (shadow textures are names, not paths). */
const PATH_TYPES = new Set(["model", "modelList", "icon", "texture", "pathingTexture"]);
/** At most this many problems per check (the rest is summarised). */
const LIMIT = 200;

interface Obj { base: string; id?: string; mods?: Mod[]; sets?: { mods: Mod[] }[] }
interface Mod { field: string; value: number | string; level?: number }

/** A path that only exists on someone's machine, or climbs out of the map. */
export const isAbsolute = (p: string) => /^[a-z]:[\\/]/i.test(p) || /^[\\/]{2}/.test(p) || /(^|[\\/])\.\.([\\/]|$)/.test(p);

/** A map file's JSON document ("map/x.json"), also from the raw file of older projects. */
export { readMapDoc };
export const capped = (list: Problem[], what: string): Problem[] =>
  list.length > LIMIT ? [...list.slice(0, LIMIT), { severity: "warning", message: `… and ${list.length - LIMIT} more ${what}` }] : list;

/** A kind's object files: the map's and the campaign's, each with its skin file. */
const objectFiles = (kind: string) => [`map/war3map.${kind}.json`, `map/war3mapSkin.${kind}.json`, `map/war3campaign.${kind}.json`, `map/war3campaignSkin.${kind}.json`];
/** At most this many numbered variations of a model are looked up in the batch; more are asked one by one. */
const BATCH_VARIATIONS = 64;
/** Imported models read at the same time by "Textures of imported models". */
const MODEL_READS = 6;

const JASS_SCRIPT = "map/war3map.j", LUA_SCRIPT = "map/war3map.lua";

/** The script files of the trigger folders as they are on disk: the header, each custom-text trigger (with its gg_trg_
 *  global) and script item. A file that isn't there any more is left out, and so is a disabled trigger's: the editor
 *  leaves its text out of the map script (a documentation text kept in a disabled custom-text trigger is no JASS). */
export async function triggerTexts(w3: W3Api, layout: ProjectTriggers): Promise<TriggerText[]> {
  const wanted: { path: string; global: string | null }[] = [];
  if (layout.headerFile) wanted.push({ path: layout.headerFile, global: null });
  layout.file.items.forEach((item, i) => {
    const path = layout.files[i];
    if (!path || !/\.(j|vjass|lua)$/i.test(path) || !("ecas" in item) || item.enabled === false) return;
    wanted.push({ path, global: item.type === 8 ? `gg_trg_${ident(item.name)}` : null });
  });
  const read = await mapLimit(wanted, 8, async (w): Promise<TriggerText | null> => {
    const text = await orNullIfMissing(w3.workspace.readText(w.path));
    return text === null ? null : { ...w, text };
  });
  return read.filter((r): r is TriggerText => r !== null);
}

/** A parse error "CHUNK: N bytes needed, M left at P" says the file ends inside that chunk: said so, with the missing count. */
export function cutOff(message: string): string {
  const m = /^(\w+): (\d+) bytes needed, (\d+) left/.exec(message);
  return m ? `${message} (the file is cut off inside ${m[1]}, ${Number(m[2]) - Number(m[3])} bytes short: damaged or only partly copied)` : message;
}

/** A folder the listing couldn't read: a campaign's chapter (`maps/<chapter>`) is named as such, with its path and why. */
export function unreadableProblems(list: { path: string; error: string }[]): Problem[] {
  return list.map((u): Problem => {
    const parts = u.path.replace(/\\/g, "/").split("/");
    const chapter = parts.length >= 2 && parts[0].toLowerCase() === "maps" ? parts[1] : null;
    return {
      severity: "error",
      message: `${chapter ? `The campaign's chapter "${chapter}"` : `The folder ${u.path}`} can't be read (${u.error}), so it isn't listed or checked. The rest of the project works.`,
      location: u.path,
      about: u.path,
    };
  });
}

/** `scope`: what the checks of the current run share (the Problems service makes one per run);
 *  without it, every check reads everything itself. */
/** The settings files' values that don't fit their declarations, as problems: at the file, opening the Settings
 *  editor. A project's value comes first, since it is the one in force. */
export function settingsProblems(user: readonly { key: string; message: string }[], project: readonly { key: string; message: string }[]): Problem[] {
  const at = (file: string) => ({ location: file, reveal: { command: "w3.settings.open", args: [] } });
  return [
    ...project.map((i) => ({ severity: "warning" as const, message: `${i.message} It is used as written.`, about: `setting:project:${i.key}`, ...at(".w3proj/settings.json") })),
    ...user.map((i) => ({ severity: "warning" as const, message: `${i.message} It is used as written.`, about: `setting:user:${i.key}`, ...at("settings.json (user)") })),
  ];
}

export function builtinChecks(w3: W3Api, scope: () => RunScope = () => new RunScope(w3, false)): ProblemCheck[] {
  return [
    {
      // A hand-edited settings value that doesn't fit its declaration (type, enum, range) is used as written; said
      // here too, not only in a notice when the file is read and in the Settings editor's row.
      id: "settings",
      title: "Settings",
      async run() {
        // A host without settings files (the command line's) has nothing to say here.
        const issues = (target: "user" | "project") => (typeof w3.settings.issues === "function" ? w3.settings.issues(target) : []);
        return settingsProblems(issues("user"), issues("project"));
      },
    },
    {
      id: "unreadable",
      title: "Unreadable folders",
      async run() {
        return unreadableProblems(w3.workspace.unreadable());
      },
    },
    {
      // The map script, and in a project with trigger folders each script file of them with its own file and line
      // (lib/triggers/textcheck.ts): a finding in a text the script copied as it is is told once, at the file.
      id: "jass",
      title: "Map script",
      async run() {
        const shared = scope();
        const layout = w3.workspace.files().some((f) => f.path.toLowerCase() === TRIGGERS_ROOT)
          // A tree that can't be read is Trigger validation's error.
          ? (await shared.triggersAndTexts().catch(() => null))?.layout ?? null : null;
        const texts = layout ? await triggerTexts(w3, layout) : [];
        // Any encoding (readScriptFile): an old map's script in its code page is checked, not taken for none.
        const src = await readScriptFile(w3.workspace, JASS_SCRIPT).catch(() => null);
        const luaSrc = src === null ? await readScriptFile(w3.workspace, LUA_SCRIPT).catch(() => null) : null;
        const language = layout?.language ?? (src === null && luaSrc !== null ? "lua" : "jass");
        const fileProblem = (d: TextDiagnostic): Problem => ({
          severity: d.severity, message: d.message, location: `${d.path}:${d.line}`, reveal: { command: "w3.text.revealAt", args: [d.path, d.offset] },
        });
        /** The script's findings that aren't in a file's text, and those that are (moved to the file). */
        const turn = sliceTurn();
        const told = async <D extends { from: number; message: string; severity: "error" | "warning" }>(script: string, path: string, diags: D[], perFile: TextDiagnostic[]): Promise<Problem[]> => {
          const { kept, moved } = await placeScriptDiagnosticsSliced(script, texts, language, diags, perFile, turn);
          const files = [...perFile, ...moved].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line).map(fileProblem);
          // The text editor counts a line break as one character, also in CRLF files.
          const at = textPositions(script);
          return [...files, ...kept.map((d): Problem => ({
            severity: d.severity, message: d.message, location: `${path.slice(4)}:${at.line(d.from)}`,
            reveal: { command: "w3.text.revealAt", args: [path, at.editorOffset(d.from)] },
          }))];
        };
        if (language === "lua") {
          if (luaSrc === null && !texts.length) return [];
          // Names against the game's API and the script's globals; the files' also against each other's. Without the
          // script the files' names aren't judged: the triggers' functions would be missing.
          const api = await gameLuaApi((p) => w3.game.readText(p));
          const perFile = lintTexts(texts, "lua", null, true, luaSrc === null ? null : luaKnownNames(api, [luaSrc, ...texts.map((t) => t.text)]));
          const diags = luaSrc === null ? [] : checkLua(luaSrc, luaKnownNames(api));
          return capped(await told(luaSrc ?? "", LUA_SCRIPT, diags, perFile), "script problems");
        }
        if (src === null && !texts.length) return [];
        // The map's own Scripts\common.j or Blizzard.j, where it imports one, stands in for the game's (its common.j only
        // where it is compatible with the game's: else a warning says what it lacks or changes).
        const files = shared.lookup();
        const commonWarnings: Problem[] = [];
        const env = await mapScriptJassEnv((p) => w3.game.readText(p), async (p) => {
          const bytes = await files.read(p);
          return bytes === null ? null : new TextDecoder().decode(bytes);
        }, (message) => commonWarnings.push({ severity: "warning", message, location: "Scripts\\common.j", about: "map:Scripts\\common.j" }));
        // A file's text is checked against the map script's declarations and the other files'. Its udg_ and gg_ names
        // are the whole script's to judge (a kept script may not follow the triggers): what that check finds in the
        // file's text is moved to the file's line below.
        // The script is megabytes on a big map: read in pieces that let the page go on (a save starts this run by itself).
        const declared = await envFromSliced([...(src !== null ? [src] : []), ...texts.map((t) => t.text)], env, ["map"], turn);
        const perFile = lintTexts(texts, "jass", declared, false);
        await turn();
        const diags = src === null ? [] : await checkJassSliced(src, env, turn);
        return [...commonWarnings, ...capped(await told(src ?? "", JASS_SCRIPT, diags, perFile), "script problems")];
      },
    },
    {
      id: "objectPaths",
      title: "Files used by object data",
      async run() {
        const s = scope();
        const files = s.lookup();
        const out: Problem[] = [];
        // First what to look up, in the order of the problems; then the game paths of all of it at once.
        const found = await objectPathUses(w3, s);
        /** The game's own pathing texture of a doodad or destructable type (its table's pathTex), read when needed. */
        let pathTables: Promise<Map<string, string>> | null = null;
        const ownPathTex = async (base: string) => {
          pathTables ??= (async () => {
            const out = new Map<string, string>();
            for (const [path, key] of [["Doodads\\Doodads.slk", "doodID"], ["Units\\DestructableData.slk", "DestructableID"]]) {
              for (const r of parseSlk(await w3.game.readText(path).catch(() => ""))) if (r[key] && r.pathTex) out.set(r[key], r.pathTex);
            }
            return out;
          })();
          return (await pathTables).get(base);
        };
        await files.prefetch(found.flatMap(({ p, what, variations }) => (what ? modelNames(p, Math.min(variations!, BATCH_VARIATIONS)).map((x): [string, FileKind] => [x, what]) : [])));
        // The fixes of a type's own model: the project it was found in, the game's models, the map's graphics modes.
        const root = w3.workspace.project()?.root;
        let models: Promise<{ game: GameModels; supported: (typeof MODES)[number][] }> | null = null;
        const modelFixes = async (owner: ModelOwner): Promise<ProblemFix[]> => {
          models ??= (async () => {
            const info = await s.doc<{ supportedModes?: number }>("map/war3map.w3i.json");
            return { game: await runGameModels(w3, s), supported: MODES.filter((m) => (info?.supportedModes ?? 1) & m.bit) };
          })();
          // Without the game's file list the warning stays, without fixes.
          const got = await models.catch(() => null);
          if (!got) return [];
          const { game, supported } = got;
          const reforged = replaceWithReforged(w3, root, owner, supported, true, game.stored, game.reforgedModels);
          return [{
            label: "Replace with a Classic game model…",
            title: "Pick one of the game's own Classic models for this type (every graphics mode can load those), or a Reforged one converted to Classic; it's written into the map's object data",
            run: () => useClassicModel(w3, root, owner.kind, owner.base, owner.id, owner.name, owner.current, game.classicModels, game.reforgedModels, []),
          }, ...(reforged ? [reforged] : [])];
        };
        for (const { p, at, reveal, what, variations, pathing, owner } of found) {
          if (!what) out.push({ severity: "error", message: `${p}: a path on someone's disk, not in the map`, location: at, reveal });
          else if (!(await modelExists(p, variations!, (x) => files.exists(x, what)))) {
            // What the pathing map does instead: the base type's own texture, else nothing blocks.
            const table = pathing ? (await ownPathTex(pathing.base))?.replace(/\\+/g, "\\") : undefined;
            const own = table && table !== "_" && table !== "-" && table.toLowerCase() !== "none" && table.toLowerCase() !== p.toLowerCase() && await files.exists(table, "texture") ? table : null;
            const instead = !pathing ? "" : own ? `; the pathing map uses its base type's ${own} instead` : "; placed ones leave no pathing (they don't block)";
            // A type's own model, found nowhere: the same model fixes as "Graphics modes" offers (nothing to convert).
            const fixes = owner && what === "model" ? await modelFixes({ ...owner, current: p }) : undefined;
            out.push({ severity: "warning", message: `${files.notFound(p)}${instead}`, location: at, reveal, ...(fixes ? { fixes } : {}) });
          }
        }
        return capped(out, "missing files");
      },
    },
    {
      id: "modelTextures",
      title: "Textures of imported models",
      async run() {
        const files = scope().lookup();
        const out: Problem[] = [];
        const models = w3.workspace.files().filter((f) => /^map\/.+\.mdx$/i.test(f.path.replace(/\\/g, "/")));
        // Several models read at once; only their texture lists are kept.
        const read = await mapLimit(models, MODEL_READS, async (f) => {
          try { return { textures: parseMdx(await w3.workspace.readBytes(f.path)).textures.map(({ replaceableId, path }) => ({ replaceableId, path })) }; } catch (e) { return { error: e }; }
        });
        const lookedUp = (t: { replaceableId: number; path: string }) => t.replaceableId === 0 && !!t.path && !isAbsolute(t.path);
        await files.prefetch(read.flatMap((r) => (r.textures ?? []).filter(lookedUp).map((t): [string, FileKind] => [t.path, "texture"])));
        for (const [i, f] of models.entries()) {
          const { textures, error: e } = read[i];
          if (!textures) {
            out.push({ severity: "warning", message: `can't be read: ${cutOff((e as Error).message ?? String(e))}`, location: f.path, reveal: { command: "w3.problems.open", args: [f.path] } });
            continue;
          }
          for (const t of textures) {
            if (t.replaceableId !== 0 || !t.path) continue;
            const reveal = { command: "w3.problems.open", args: [f.path] };
            if (isAbsolute(t.path)) out.push({ severity: "warning", message: `texture ${t.path}: a path on someone's disk`, location: f.path, reveal });
            else if (!(await files.exists(t.path, "texture"))) out.push({ severity: "warning", message: `texture ${files.notFound(t.path)}`, location: f.path, reveal });
          }
        }
        return capped(out, "texture problems");
      },
    },
    {
      id: "placements",
      title: "Placed objects",
      async run() {
        const s = scope();
        const readJson = <T>(_: W3Api, path: string) => s.doc<T>(path);
        await s.prefetch(["map/war3mapUnits.doo.json", "map/war3map.doo.json", "map/war3map.w3i.json"]);
        const { known, inUnits, inDoodads } = await knownPlacedTypes(w3, loadKind, (path) => s.docStrict(path));
        const random = isRandomId;
        const unknown = new Map<string, { n: number; x: number; y: number; file: string }>();
        const misplaced = new Map<string, { n: number; x: number; y: number; file: string }>();
        for (const [file, key] of [["map/war3mapUnits.doo.json", "units"], ["map/war3map.doo.json", "doodads"]] as const) {
          const list = (await readJson<Record<string, { id: string; position: number[] }[]>>(w3, file))?.[key] ?? [];
          for (const p of list) {
            if (random(p.id)) continue;
            const own = key === "units" ? inUnits : inDoodads, other = key === "units" ? inDoodads : inUnits;
            const list2 = !known.has(p.id) ? unknown : other.has(p.id) && !own.has(p.id) ? misplaced : null;
            if (!list2) continue;
            const u = list2.get(p.id) ?? { n: 0, x: p.position[0], y: p.position[1], file };
            u.n++;
            list2.set(p.id, u);
          }
        }
        // The script leaves a missing table out, so such objects drop nothing, and nobody would know.
        const tables = new Set(((await readJson<{ itemTables?: { number: number }[] }>(w3, "map/war3map.w3i.json"))?.itemTables ?? []).map((t) => t.number));
        const noTable = new Map<string, { n: number; x: number; y: number; file: string }>();
        for (const [file, key] of [["map/war3mapUnits.doo.json", "units"], ["map/war3map.doo.json", "doodads"]] as const) {
          for (const p of (await readJson<Record<string, { id: string; position: number[]; itemTable?: number }[]>>(w3, file))?.[key] ?? []) {
            if ((p.itemTable ?? -1) < 0 || tables.has(p.itemTable as number)) continue;
            const u = noTable.get(p.id) ?? { n: 0, x: p.position[0], y: p.position[1], file };
            u.n++;
            noTable.set(p.id, u);
          }
        }
        const report = (list: typeof unknown, say: (id: string, u: { n: number }) => string) => [...list].map(([id, u]): Problem => ({
          severity: "warning", message: say(id, u), location: u.file.slice(4), reveal: { command: "w3.terrain.showPoint", args: [u.x, u.y] },
        }));
        return capped([
          ...report(unknown, (id, u) => `${id}: unknown object type (not in the game's or the map's object data), placed ${u.n}×`),
          ...report(noTable, (id, u) => `${id}: drops from an item table the map no longer has, placed ${u.n}×: it drops nothing from it`),
          ...report(misplaced, (id, u) => `${id}: in the wrong placement file, placed ${u.n}×: units and items belong in war3mapUnits.doo, doodads and destructables in war3map.doo`),
        ], "unknown types");
      },
    },
    {
      id: "classicModels",
      title: "Graphics modes",
      run: () => classicModels(w3, scope()),
    },
    {
      id: "imports",
      title: "Imported files",
      async run() {
        const s = scope();
        const files = s.lookup();
        const out: Problem[] = [];
        const lists = [["map/war3map.imp.json", "war3mapImported"], ["map/war3campaign.imp.json", "war3campImported"]] as const;
        await s.prefetch(lists.map(([list]) => list));
        // inMap knows a chapter map's campaign files only once they are listed (fails if they can't be).
        await files.whenReady();
        /** The names an entry's file may have: "standard path" entries (flags 5, 8) name a file inside
         *  the import folder; a sound may be stored under its other extensions. */
        const variantsOf = (e: { flags: number; path: string }, folder: string) => {
          const paths = [5, 8].includes(e.flags) ? [`${folder}\\${e.path}`, e.path] : [e.path];
          const sound = /\.(flac|ogg|mp3|wav)$/i.test(e.path);
          return paths.flatMap((p) => (sound ? [".flac", ".ogg", ".mp3", ".wav"].map((x) => p.replace(/\.\w+$/, x)) : [p]));
        };
        // The game paths of every entry the map doesn't have, at once.
        const gamePaths: string[] = [];
        // Entries stored without a name (some tools write the list that way, naming the files only in the archive's
        // (listfile)) can't be looked up: one message per list for all of them, not one per entry.
        const named = (entries: { flags: number; path: string }[] | undefined) => (entries ?? []).filter((e) => e.path !== "");
        for (const [list, folder] of lists) {
          for (const e of named((await s.doc<{ files?: { flags: number; path: string }[] }>(list))?.files)) {
            const variants = variantsOf(e, folder);
            if (!variants.some((v) => files.inMap(v))) gamePaths.push(...variants);
          }
        }
        await files.prefetchGame(gamePaths);
        // The Import Manager's clean-up works on the list it opens: the campaign's in a campaign project, else the map's.
        const root = w3.workspace.project()?.root;
        const names = new Set(w3.workspace.files().map((f) => f.path.replace(/\\/g, "/").toLowerCase()));
        const managed = names.has("map/war3campaign.w3f.json") || names.has("map/war3campaign.w3f") ? lists[1][0] : lists[0][0];
        for (const [list, folder] of lists) {
          const data = await s.doc<{ files?: { flags: number; path: string }[] }>(list);
          const blank = (data?.files?.length ?? 0) - named(data?.files).length;
          const fixes = list === managed ? [cleanUpFix(w3, root)] : undefined;
          if (blank) out.push({ severity: "warning", message: blankMessage(blank), location: list.slice(4), reveal: { command: "w3.imports.open" }, ...(fixes ? { fixes } : {}) });
          for (const e of named(data?.files)) {
            const variants = variantsOf(e, folder);
            if (variants.some((v) => files.inMap(v))) continue;
            let inGame = false;
            for (const v of variants) if (await files.inGame(v)) { inGame = true; break; }
            if (!inGame) out.push({ severity: "warning", message: `${e.path} is listed but its file is missing${files.hasCampaign() ? " (also not in the campaign's files)" : ""}`, location: list.slice(4), reveal: { command: "w3.imports.open" }, ...(fixes ? { fixes } : {}) });
          }
        }
        return capped(out, "missing imports");
      },
    },
    {
      id: "unlistedImports",
      title: "Files not in the import list",
      run: () => unlistedImports(w3, scope()),
    },
    {
      id: "otherExtensionImports",
      title: "Imports stored under another extension",
      run: () => importsUnderOtherExtension(w3, scope()),
    },
    {
      id: "unlistedLocaleTexts",
      title: "Locale string tables not in the import list",
      run: () => unlistedLocaleTexts(w3, scope()),
    },
    {
      id: "missingStrings",
      title: "Strings the map refers to without a string table",
      run: () => missingStrings(w3),
    },
  ];
}

/** Model field and variation count field per object kind. */
const ART: Record<string, { model: string; variations?: string }> = {
  w3u: { model: "umdl" }, w3t: { model: "ifil" }, w3d: { model: "dfil", variations: "dvar" }, w3b: { model: "bfil", variations: "bvar" },
};

/** The field holding an object's name, per kind. */
const NAME_FIELD: Record<string, string | undefined> = { w3u: "unam", w3t: "unam", w3b: "bnam", w3d: "dnam", w3a: "anam", w3h: "fnam" };

/** A file path in an object's field: where (`at`, the object and field), what a click opens, and unless it is a path on
 *  someone's disk, what it is looked up as and how many numbered models it stands for (a doodad or destructable with
 *  several variations names its model without the number; the files are X0.mdx, X1.mdx…). */
interface PathUse {
  p: string; at: string; reveal: { command: string; args: unknown[] }; what?: FileKind; variations?: number;
  /** A doodad's or destructable's pathing texture, with its base type's own (what the pathing map uses when the file
   *  isn't found, terrain-viewer/pathmap.ts placedImage). */
  pathing?: { base: string };
  /** A unit's, item's, doodad's or destructable's own model field: the type its fixes change. */
  owner?: Omit<ModelOwner, "current">;
}
/** Per run: two checks read the object data's paths. */
const pathUses = new WeakMap<RunScope, Promise<PathUse[]>>();

/** Every file path the map's (and a campaign's) object data names, in the order of the object files. */
function objectPathUses(w3: W3Api, s: RunScope): Promise<PathUse[]> {
  let known = pathUses.get(s);
  if (!known) {
    known = readPathUses(w3, s);
    pathUses.set(s, known);
  }
  return known;
}

async function readPathUses(w3: W3Api, s: RunScope): Promise<PathUse[]> {
  type Meta = NonNullable<Awaited<ReturnType<typeof loadKind>>>;
  const lookupOf = (type: string, id: string, base: string, vars: Map<string, string>, meta: Meta, variationsField?: string) => {
    const what: FileKind = type.startsWith("model") ? "model" : type === "icon" || type.endsWith("exture") ? "texture" : "file";
    let variations = 1;
    if (what === "model" && variationsField) {
      // The count as the game merges the main and the skin file; else the base type's.
      const f = meta.fieldById.get(variationsField);
      variations = Number(vars.get(id) ?? (f ? meta.defaultValue(base, f, 0) : 1)) || 1;
    }
    return { what, variations };
  };
  // Every object file at once, and the game's data of each kind that has one.
  await s.prefetch(KINDS.flatMap(objectFiles));
  const metas = new Map(await Promise.all(KINDS.map(async (kind) => {
    const has = (await Promise.all(objectFiles(kind).map((f) => s.doc(f)))).some((d) => d);
    return [kind, has ? loadKind(w3, kind).catch(() => null) : null] as const;
  })));
  const found: PathUse[] = [];
  for (const kind of KINDS) {
    let meta: Awaited<ReturnType<typeof loadKind>> | null = null;
    const variationsField = ART[kind]?.variations;
    const vars = variationsField
      ? mergedValues(await Promise.all(objectFiles(kind).map((f) => s.doc<{ original?: Obj[]; custom?: Obj[] }>(f))), variationsField)
      : new Map<string, string>();
    // The objects' own names, the skin file's where both have one.
    const nameField = NAME_FIELD[kind];
    const ownNames = nameField
      ? mergedValues(await Promise.all(objectFiles(kind).map((f) => s.doc<{ original?: Obj[]; custom?: Obj[] }>(f))), nameField)
      : new Map<string, string>();
    for (const file of objectFiles(kind)) {
      const data = await s.doc<{ original?: Obj[]; custom?: Obj[] }>(file);
      if (!data) continue;
      meta ??= await metas.get(kind)!;
      if (!meta) continue;
      for (const o of [...(data.custom ?? []), ...(data.original ?? [])]) {
        const id = o.id ?? o.base;
        const own = ownNames.get(id)?.trim();
        const name = own && !/^TRIGSTR_/i.test(own) ? own : meta.names.get(o.base) ?? id;
        const mods = [...(o.mods ?? []), ...(o.sets ?? []).flatMap((s) => s.mods)];
        for (const m of mods) {
          const f = meta.fieldById.get(m.field);
          if (!f || !PATH_TYPES.has(f.type) || typeof m.value !== "string") continue;
          // "none.mdl" / "_": deliberately no model (e.g. no portrait).
          const paths = (f.type.endsWith("List") ? m.value.split(",") : [m.value]).map((p) => p.trim())
            .filter((p) => p && p !== "_" && p !== "." && !/^none(\.\w+)?$/i.test(p));
          const pathing = (m.field === "dptx" || m.field === "bptx") ? { base: o.base } : undefined;
          const owner = m.field === ART[kind]?.model && !m.level && paths.length === 1 ? { kind, base: o.base, id, name } : undefined;
          for (const p of paths) {
            const at = `${name} (${id}) › ${f.label}${m.level ? ` (level ${m.level})` : ""}`;
            const reveal = { command: "w3.objectEditor.open", args: [kind, id] };
            found.push(isAbsolute(p) ? { p, at, reveal } : { p, at, reveal, ...lookupOf(f.type, id, o.base, vars, meta, variationsField), ...(pathing ? { pathing } : {}), ...(owner ? { owner } : {}) });
          }
        }
      }
    }
  }
  return found;
}

/** The one message for an import list's nameless entries. */
const blankMessage = (n: number) => `${n} import ${n === 1 ? "entry has" : "entries have"} no name (stored blank by the map's tool); the imported files can't be matched to the list`;

/** Files in the project's map folder that the import list doesn't name (lib/imports.ts unlistedFiles, the rule the
 *  Import Manager shows them by): the map packs them and the game uses them all the same, and nothing but the Import
 *  Manager's last section says so. Each is named with what it stands for: the game's file of its path, which it
 *  replaces, and the object data that names it. Fixes: list it, or delete it. A map without any list gets one warning
 *  for all of them (list them all, or show them in Output). A list that is there and can't be read
 *  fails the check (every file would pass for unlisted, and be offered for deletion). */
async function unlistedImports(w3: W3Api, s: RunScope): Promise<Problem[]> {
  const root = w3.workspace.project()?.root;
  const listed = w3.workspace.files();
  const names = new Set(listed.map((f) => f.path.replace(/\\/g, "/").toLowerCase()));
  const campaign = names.has("map/war3campaign.w3f.json") || names.has("map/war3campaign.w3f");
  const listPath = campaign ? "map/war3campaign.imp.json" : "map/war3map.imp.json";
  const folder = campaign ? CAMPAIGN_IMPORT_FOLDER : IMPORT_FOLDER;
  const list = await s.docStrict<{ files?: ImportEntry[] }>(listPath);
  if (list && !Array.isArray(list.files)) throw new Error(`${listPath} has no file list.`);
  const entries = list?.files ?? [];
  // A list of nameless entries only (the imports check reports that): which files it stands for is unknown, so none is "unlisted".
  if (entries.length && entries.every((e) => e.path === "")) return [];
  const unlisted = unlistedFiles(listed.map((f) => f.path), entries.filter((e) => e.path !== ""), folder);
  if (!unlisted.length) return [];
  const archives = unlisted.map(archivePath);
  const lookup = s.lookup();
  await lookup.prefetchGame(archives.map(withoutVariant));
  // A map without any import list never had one (maps whose list was stripped, made by other tools): one warning for
  // all of its files, not one per file.
  if (list === null) {
    let replacing = 0;
    for (const a of archives) if (await lookup.inGame(withoutVariant(a))) replacing++;
    const n = unlisted.length, listName = listPath.slice(4).replace(/\.json$/, "");
    return [{
      severity: "warning",
      message: `This map has no import list: ${n} file${n === 1 ? " is" : "s are"} packed anyway${replacing ? ` (${replacing} of them replace game files)` : ""}`,
      location: listName,
      reveal: { command: "w3.imports.open" },
      fixes: [
        {
          label: "Add all to import list",
          title: `Makes ${listName} with every one of the ${n} files, as the Import Manager's "Add to list" does: the World Editor then shows them among the imports`,
          run: () => serial(async () => { sameProject(w3, root); await w3.commands.execute("w3.imports.add", archives); }),
        },
        {
          label: "Show the files",
          title: "Lists them in the Output panel (Problems), the game files they replace marked",
          run: async () => {
            const channel = w3.output.channel("Problems");
            channel.append(`${n} file${n === 1 ? "" : "s"} packed into the map without an import list:`);
            for (const a of archives) channel.append(`  ${a}${(await lookup.inGame(withoutVariant(a))) ? `  (replaces the game's ${withoutVariant(a)})` : ""}`);
            channel.show();
          },
        },
      ],
    }];
  }
  // The object fields that name each file (by its plain path), as the game finds them: models also as .mdx, numbered
  // variations, textures also as .dds.
  const usedBy = new Map<string, string[]>();
  for (const u of await objectPathUses(w3, s)) {
    if (!u.what) continue;
    const keys = new Set(modelNames(u.p, Math.min(u.variations!, BATCH_VARIATIONS)).flatMap((n) => FileLookup.variants(n, u.what!)).map(plainPath));
    for (const k of keys) {
      const at = usedBy.get(k) ?? [];
      if (!at.includes(u.at)) at.push(u.at);
      usedBy.set(k, at);
    }
  }
  const out: Problem[] = [];
  for (const [i, file] of unlisted.entries()) {
    const archive = archives[i], game = withoutVariant(archive);
    const replaces = await lookup.inGame(game);
    const uses = usedBy.get(plainPath(archive)) ?? [];
    const more = uses.length > 1 ? ` and ${uses.length - 1} more` : "";
    out.push({
      severity: "warning",
      message: `${archive} isn't in the import list, but is packed into the map anyway${replaces ? ` and replaces the game's ${game}` : ""}${uses.length ? `; used by ${uses[0]}${more}` : ""}`,
      location: listPath.slice(4).replace(/\.json$/, ""),
      reveal: { command: "w3.imports.open" },
      fixes: [
        {
          label: "Add to import list",
          title: `Lists ${archive} in ${listPath.slice(4).replace(/\.json$/, "")}, as the Import Manager's "Add to list" does: the World Editor then shows it among the imports`,
          run: () => serial(async () => { sameProject(w3, root); await w3.commands.execute("w3.imports.add", [archive]); }),
        },
        {
          label: "Delete file",
          title: `Deletes ${file} from the project (after a question; a checkpoint is made first where they're enabled): the map no longer packs it`,
          run: () => deleteUnlisted(w3, root, file, archive, listPath, folder),
        },
        cleanUpFix(w3, root),
      ],
    });
  }
  return capped(out, "files not in the import list");
}

/** The files whose texts can be TRIGSTR_nnn references into war3map.wts (the map's info and its object data). */
const STRING_USERS = ["war3map.w3i.json", ...["w3u", "w3t", "w3b", "w3d", "w3a", "w3h", "w3q"].flatMap((k) => [`war3map.${k}.json`, `war3mapSkin.${k}.json`])];

/** A map without war3map.wts whose files still refer to its strings (TRIGSTR_nnn): the World Editor and the game show
 *  those texts empty, and Studio can't write the table again, since the texts are gone. Fix: bring the file back (a
 *  checkpoint or the packed map has it) or type the texts again. A file that can't be read is skipped. */
export async function missingStrings(w3: W3Api): Promise<Problem[]> {
  const names = new Set(w3.workspace.files().map((f) => f.path.replace(/\\/g, "/").toLowerCase()));
  if (names.has("map/war3map.wts") || !names.has("map/war3map.w3i.json")) return [];
  const refs = new Set<string>();
  const where: string[] = [];
  for (const f of STRING_USERS) {
    if (!names.has(`map/${f}`.toLowerCase())) continue;
    const text = await w3.workspace.readText(`map/${f}`).catch(() => null);
    const found = text?.match(/TRIGSTR_\d+/g);
    if (!found) continue;
    for (const r of found) refs.add(r);
    where.push(f.replace(/\.json$/, ""));
  }
  if (!refs.size) return [];
  const sample = [...refs].slice(0, 3).join(", ");
  return [{
    severity: "warning",
    message: `war3map.wts is missing but ${where.join(", ")} refer${where.length === 1 ? "s" : ""} to ${refs.size} string${refs.size === 1 ? "" : "s"} in it (${sample}${refs.size > 3 ? ", …" : ""}): the game shows its defaults instead ("Team 1" for a force, "Player 2" for a player; played 2026-11-22), and the World Editor blanks them on save. Restore war3map.wts from a checkpoint or the packed map, or type the texts again.`,
    location: "war3map.wts",
  }];
}

/** Import list entries whose file the map holds only under another extension (lib/imports.ts otherExtensionImports):
 *  Studio packs the file, the World Editor's save drops it without a word. No fix: which name is meant (the list's or the
 *  file's) is the map maker's call. A list that is there and can't be read fails the check. */
async function importsUnderOtherExtension(w3: W3Api, s: RunScope): Promise<Problem[]> {
  const listed = w3.workspace.files();
  const names = new Set(listed.map((f) => f.path.replace(/\\/g, "/").toLowerCase()));
  const campaign = names.has("map/war3campaign.w3f.json") || names.has("map/war3campaign.w3f");
  const listPath = campaign ? "map/war3campaign.imp.json" : "map/war3map.imp.json";
  const folder = campaign ? CAMPAIGN_IMPORT_FOLDER : IMPORT_FOLDER;
  const list = await s.docStrict<{ files?: ImportEntry[] }>(listPath);
  if (!list) return [];
  if (!Array.isArray(list.files)) throw new Error(`${listPath} has no file list.`);
  const location = listPath.slice(4).replace(/\.json$/, "");
  return capped(otherExtensionImports(listed.map((f) => f.path), list.files, folder).map(({ entry, file }) => ({
    severity: "warning" as const,
    message: `${entry} is listed, but the map holds it as ${archivePath(file)}: Studio packs the file, the World Editor's save drops it without a warning`,
    location,
    reveal: { command: "w3.imports.open" },
  })), "imports stored under another extension");
}

/** The `_Locales/x.w3mod/war3map.wts` string tables the import list doesn't name: the World Editor drops such a file
 *  when it saves the map (Blizzard's melee maps don't list theirs). Fix: list it. A list that can't be read fails the check. */
async function unlistedLocaleTexts(w3: W3Api, s: RunScope): Promise<Problem[]> {
  const root = w3.workspace.project()?.root;
  const files = w3.workspace.files().map((f) => f.path.replace(/\\/g, "/"));
  // A table is a folder (map/_Locales/deDE.w3mod/…) or, where unpack escaped the archive name's `/`, one file
  // (map/_Locales%2FdeDE.w3mod%2Fwar3map.wts): both are the archive path _Locales\deDE.w3mod\war3map.wts (localeTableOf).
  const tableName = (p: string) => archivePath(p).replace(/\//g, "\\");
  const tables = files.filter(isLocaleWts);
  if (!tables.length) return [];
  const names = new Set(files.map((p) => p.toLowerCase()));
  const campaign = names.has("map/war3campaign.w3f.json") || names.has("map/war3campaign.w3f");
  const listPath = campaign ? "map/war3campaign.imp.json" : "map/war3map.imp.json";
  const folder = campaign ? CAMPAIGN_IMPORT_FOLDER : IMPORT_FOLDER;
  const list = await s.docStrict<{ files?: ImportEntry[] }>(listPath);
  if (list && !Array.isArray(list.files)) throw new Error(`${listPath} has no file list.`);
  const entries = (list?.files ?? []).filter((e) => e.path !== "");
  const byLower = new Map<string, string>();
  for (const p of files) if (!byLower.has(p.toLowerCase())) byLower.set(p.toLowerCase(), p);
  const claimed = new Set(entries.map((e) => entryFile(e, folder, (l) => byLower.get(l))?.toLowerCase()).filter((x): x is string => !!x));
  for (const e of entries) claimed.add(e.path.replace(/\//g, "\\").toLowerCase());
  const listName = listPath.slice(4).replace(/\.json$/, "");
  const out: Problem[] = [];
  for (const file of tables.filter((p) => !claimed.has(p.toLowerCase()) && !claimed.has(tableName(p).toLowerCase()))) {
    const archive = tableName(file);
    out.push({
      severity: "warning",
      message: `${archive} isn't in the import list: the World Editor drops it when it saves the map`,
      location: listName,
      reveal: { command: "w3.imports.open" },
      fixes: [{
        label: "Add to import list",
        title: `Lists ${archive} in ${listName}, as the Import Manager's "Add to list" does: the World Editor then keeps it`,
        run: () => serial(async () => { sameProject(w3, root); await w3.commands.execute("w3.imports.add", [archive]); }),
      }],
    });
  }
  return capped(out, "locale string tables not in the import list");
}

/** The "Delete file" fix of an unlisted file: asks, makes a checkpoint, and deletes it, unless meanwhile another
 *  project opened, the file went, or the import list names it now (then it is an import, no leftover). */
async function deleteUnlisted(w3: W3Api, root: string | undefined, file: string, archive: string, listPath: string, folder: string) {
  sameProject(w3, root);
  const unsaved = w3.editors.unsavedPaths().some((p) => p.toLowerCase() === file.toLowerCase());
  if (!(await w3.window.askDelete(`Delete ${archive} from the project? The map packs it and the game uses it, though the import list doesn't name it.`
    + `${unsaved ? " Its unsaved changes are lost." : ""} A checkpoint is made first, to come back to, where they're enabled.`, "Delete"))) return;
  await serial(async () => {
    sameProject(w3, root);
    // As things are now, after the question.
    const now = listedPath(w3.workspace.files(), file);
    if (now === undefined) return;
    const list = await readMapDocStrict<{ files?: ImportEntry[] }>(w3, listPath);
    if (!unlistedFiles([now], list?.files ?? [], folder).length) throw new Error(`${archive} is in the import list now, so it wasn't deleted.`);
    await checkpointOrStop(w3, `Delete ${archive}`);
    sameProject(w3, root);
    await w3.editors.close(now);
    await w3.workspace.delete(now);
  });
}

export interface PlacedEntry { id: string; variation?: number; position: number[] }

/** The graphics modes: the map info's supported-modes bit, and the game folder searched before
 *  the Classic one (bits as the game's maps use them: Classic campaign 1, Reforged campaign 2,
 *  melee 3, Forsaken Kingdom 4). */
const MODES = [
  { bit: 1, name: "Classic", layer: null, art: "sd" },
  { bit: 2, name: "Reforged (HD)", layer: "_hd", art: "hd" },
  { bit: 4, name: "Reforged (DE)", layer: "_de", art: "de" },
] as const;

/** Placed objects whose model is missing in a graphics mode the map supports (Classic falls
 *  back to nothing, HD and DE each only to Classic, never to one another): players in that mode
 *  don't see them. Maps without the supported-modes field (before 1.32) count as Classic only. */
/** What classicModels takes from the game's file list: game paths (lowercase, without the folder
 *  prefix) per art folder (Classic, _hd, _de), the Classic models and the Reforged ones by set (as
 *  stored, for the pickers of the fixes, which only read them). */
interface GameModels { stored: Map<string | null, Set<string>>; classicModels: Set<string>; reforgedModels: Record<Source, Set<string>> }
/** Per file list: the game service keeps one list until the game folder changes, so a new list is a new key. */
const gameModelsCache = new WeakMap<string[], GameModels>();

function gameModels(list: string[]): GameModels {
  const known = gameModelsCache.get(list);
  if (known) return known;
  const stored = new Map<string | null, Set<string>>(MODES.map((m) => [m.layer, new Set()]));
  const classicModels = new Set<string>();
  const reforgedModels: Record<Source, Set<string>> = { de: new Set(), hd: new Set() };
  for (const full of list) {
    const path = full.slice(full.lastIndexOf(":") + 1);
    const layer = /:_(hd|de)\.w3mod:/i.exec(full)?.[1].toLowerCase();
    stored.get(layer ? `_${layer}` : null)!.add(path.replace(/\\/g, "/").toLowerCase());
    if (/\.mdx$/i.test(path) && !/_portrait\.mdx$/i.test(path)) {
      if (!layer) classicModels.add(path.replace(/\//g, "\\"));
      else if (/:_(hd|de)\.w3mod:[^:]*$/i.test(full)) reforgedModels[layer as Source].add(path.replace(/\//g, "\\"));
    }
  }
  const out = { stored, classicModels, reforgedModels };
  gameModelsCache.set(list, out);
  return out;
}

/** Per run: "Graphics modes" and "Files used by object data" both want the game's models (one file list). */
const runModels = new WeakMap<RunScope, Promise<GameModels>>();
function runGameModels(w3: W3Api, s: RunScope): Promise<GameModels> {
  let known = runModels.get(s);
  if (!known) {
    known = w3.game.list().then(gameModels);
    runModels.set(s, known);
  }
  return known;
}

/** Placed objects whose model a graphics mode the map supports hasn't got (invisible there), and imported models one mode
 *  never reads. `placed`: only these objects, in place of the map's placed ones and its imports (place_objects). */
export async function classicModels(w3: W3Api, s: RunScope, placed?: { key: "units" | "doodads"; list: PlacedEntry[] }): Promise<Problem[]> {
  const readJson = <T>(_: W3Api, path: string) => s.doc<T>(path);
  const info = await readJson<{ supportedModes?: number }>(w3, "map/war3map.w3i.json");
  const supported = MODES.filter((m) => (info?.supportedModes ?? 1) & m.bit);
  if (!supported.length) return [];
  const { stored, classicModels, reforgedModels } = await runGameModels(w3, s);
  const files = s.lookup();
  // The project the problems were found in: the fixes write into no other.
  const root = w3.workspace.project()?.root;
  const kinds = new Map<string, Awaited<ReturnType<typeof loadKind>>>();
  const loaded = await Promise.all(Object.keys(ART).map((kind) => loadKind(w3, kind).catch(() => null)));
  Object.keys(ART).forEach((kind, i) => { if (loaded[i]) kinds.set(kind, loaded[i]); });
  await s.prefetch(Object.keys(ART).flatMap((kind) => [`map/war3map.${kind}.json`, `map/war3mapSkin.${kind}.json`]));
  // The map's own objects and skin changes: id → [kind, base, field → value].
  const custom = new Map<string, { kind: string; base: string; mods: Map<string, string> }>();
  for (const kind of Object.keys(ART)) {
    for (const file of [`map/war3map.${kind}.json`, `map/war3mapSkin.${kind}.json`]) {
      const data = await readJson<{ custom?: Obj[]; original?: Obj[] }>(w3, file);
      for (const o of [...(data?.original ?? []), ...(data?.custom ?? [])]) {
        const id = o.id ?? o.base;
        const c = custom.get(id) ?? { kind, base: o.base, mods: new Map() };
        for (const m of o.mods ?? []) c.mods.set(m.field, String(m.value));
        custom.set(id, c);
      }
    }
  }
  const kindOf = (id: string, fromUnits: boolean) => custom.get(id)?.kind
    ?? (fromUnits ? ["w3u", "w3t"] : ["w3d", "w3b"]).find((k) => kinds.get(k)?.names.has(id));
  /** `artMode`: the graphics mode whose game art to read (the skin tables split the model per mode: the Ogre
   *  Mauler's Classic model isn't its HD one), else the one set. */
  const value = (id: string, kind: string, field: string, artMode?: string): string | undefined => {
    const c = custom.get(id);
    if (c?.mods.has(field)) return c.mods.get(field);
    const k = kinds.get(kind), base = c?.base ?? id, f = k?.fieldById.get(field);
    return k && f ? k.defaultValue(base, f, 0, artMode) : undefined;
  };
  /** The 3.0 art's other model of a type the map doesn't give a model of its own (reforgedDefault), as a file path. */
  const reforgedModel = (id: string, kind: string, variation: number): string | undefined => {
    const c = custom.get(id), field = ART[kind].model;
    if (c?.mods.has(field)) return undefined;
    const k = kinds.get(kind), f = k?.fieldById.get(field);
    const model = k && f ? k.reforgedDefault?.(c?.base ?? id, f) : undefined;
    if (!model || model === "_") return undefined;
    const variations = Number(ART[kind].variations ? value(id, kind, ART[kind].variations!, "de") : 1) || 1;
    return `${model.replace(/\.(mdl|mdx)$/i, "")}${variations > 1 ? variation : ""}.mdx`;
  };
  const found = new Map<string, (typeof MODES)[number][]>();
  /** The supported modes that can't load a model (modesWithout): the map's plain copy counts for every mode, its
   *  Reforged version (`_HD.w3mod\…`) only for Reforged; then the game's Classic file, then the mode's folder. */
  const missingIn = async (path: string) => {
    const known = found.get(path);
    if (known) return known;
    const key = path.replace(/\\/g, "/").toLowerCase();
    // The map's own copies (once a chapter map's campaign files are listed too), then the game's art folders.
    await files.whenReady();
    const out = modesWithout(supported, (layer) => files.inMapFor(path, layer), (layer) => stored.get(layer)!.has(key));
    found.set(path, out);
    return out;
  };
  const inReforged = (path: string) => ["_de", "_hd"].some((l) => stored.get(l)!.has(path.replace(/\\/g, "/").toLowerCase()));

  const out: Problem[] = [];
  /** The models told of (plain paths as plainPath gives them). */
  const told = new Set<string>();
  for (const [file, key] of [["map/war3mapUnits.doo.json", "units"], ["map/war3map.doo.json", "doodads"]] as const) {
    const list = placed ? (placed.key === key ? placed.list : []) : (await readJson<Record<string, PlacedEntry[]>>(w3, file))?.[key] ?? [];
    const missing = new Map<string, { items: PlacedEntry[]; paths: Set<string>; modes: Set<string> }>();
    for (const p of list) {
      const kind = kindOf(p.id, key === "units");
      if (!kind) continue; // unknown types: the "Placed objects" check
      // Each mode by the model it reads: a Classic player sees the Classic one.
      let m: { items: PlacedEntry[]; paths: Set<string>; modes: Set<string> } | undefined;
      for (const mode of supported) {
        const model = value(p.id, kind, ART[kind].model, mode.art);
        if (!model || model === "_") continue;
        const variations = Number(ART[kind].variations ? value(p.id, kind, ART[kind].variations!, mode.art) : 1) || 1;
        const stem = model.replace(/\.(mdl|mdx)$/i, "");
        const path = `${stem}${variations > 1 ? p.variation ?? 0 : ""}.mdx`;
        if (!(await missingIn(path)).includes(mode)) continue;
        // A variation without its numbered file shows the type's plain one, as the terrain view draws it (plainModelPath:
        // the City wall endcap YSw5 has only CityWallEndcap.mdx in Classic).
        if (variations > 1 && !(await missingIn(`${stem}.mdx`)).includes(mode)) continue;
        // The 3.0 art reads the type's HD model when its own isn't stored (reforgedArt: EW00's RuinsWall0).
        const reforged = mode.art === "de" ? reforgedModel(p.id, kind, p.variation ?? 0) : undefined;
        if (reforged && reforged.toLowerCase() !== path.toLowerCase() && !(await missingIn(reforged)).includes(mode)) continue;
        m ??= missing.get(p.id) ?? { items: [], paths: new Set(), modes: new Set() };
        m.paths.add(path);
        m.modes.add(mode.name);
      }
      if (!m) continue;
      m.items.push(p);
      missing.set(p.id, m);
    }
    for (const [id, { items, paths, modes }] of missing) {
      const kind = kindOf(id, key === "units")!;
      const base = custom.get(id)?.base ?? id;
      const name = kinds.get(kind)?.names.get(base) ?? id;
      const where = MODES.filter((m) => modes.has(m.name)).map((m) => m.name).join(", ");
      const has = (s: Source, key: string) => stored.get(`_${s}`)!.has(key);
      // The Reforged sets a Classic model can be made from: the model the type reads in the set's own art (which
      // the skin tables may name apart from the missing one), else in the other set's art (EW00 names file:hd only,
      // and DE reads its plain Classic file: the DE set still has the HD art), else the missing model itself.
      const artOf = (art: string): ModelArt | null => {
        const model = value(id, kind, ART[kind].model, art);
        if (!model || model === "_") return null;
        return { model, variations: Number(ART[kind].variations ? value(id, kind, ART[kind].variations!, art) : 1) || 1 };
      };
      const missingArt = supported.filter((m) => modes.has(m.name)).map((m) => artOf(m.art)).filter((a): a is ModelArt => !!a);
      const candidatesOf = (s: Source) => [artOf(s), artOf(s === "de" ? "hd" : "de"), ...missingArt].filter((a): a is ModelArt => !!a);
      const plans = conversionPlans({ de: candidatesOf("de"), hd: candidatesOf("hd") }, has);
      // Importing the Reforged model as it is helps only at the path the type reads: the missing models themselves.
      const sources = conversionSources([...paths], has);
      // Models split over both sets: taken from whichever has each.
      if (!sources.length && [...paths].every(inReforged)) sources.push("de");
      const fixes: ProblemFix[] = [];
      // The map holds the model's Reforged version only: its Classic version can be added beside it.
      const reforgedOnly = modes.has("Classic") ? [...paths].find((p) => files.inMapFor(p, "_hd") && !files.inMapFor(p, null)) : undefined;
      if (reforgedOnly) {
        fixes.push({
          label: "Add Classic Version…",
          title: `Pick a Classic model on disk; it is stored as ${reforgedOnly} beside the Reforged version, so the type's one path finds a model in every graphics mode`,
          run: () => w3.commands.execute("w3.imports.addVersion", reforgedPathOf(reforgedOnly)).then(() => {}),
        });
      }
      // One button per set to take the model from, when there is a choice.
      for (const { source, model, variations } of plans) {
        const set = SOURCE_NAME[source], pick = plans.length > 1 ? ` from ${set}` : "";
        fixes.push({
          label: `Convert${pick} to a Classic model`,
          title: `Writes a Classic copy of the ${set} model ${variationFiles({ model, variations })[0]} (and its colour textures) into the map and points the type at it; every graphics mode shows it, with the Classic look (no Reforged extra maps or effects)`,
          run: () => serial(async () => {
            const bytes = await convertToClassic(w3, root, kind, base, id, model, variations, source);
            void w3.window.showInfo(`Converted ${name} from the ${set} model to a Classic model (${(bytes / 1048576).toFixed(1)} MB in the map).`);
          }),
        });
      }
      // Without Classic, the Reforged model itself can be imported: both Reforged modes draw it.
      for (const source of modes.has("Classic") ? [] : sources) {
        const set = SOURCE_NAME[source], pick = sources.length > 1 ? ` ${set}` : "";
        fixes.push({
          label: `Import the${pick} Reforged model`,
          title: `Copies the ${set} model (and the textures ${where} lacks) into the map, at the path the type names; the map doesn't support Classic, which couldn't draw it`,
          run: () => serial(async () => {
            const lacking = supported.filter((m) => m.layer && modes.has(m.name)).map((m) => m.layer!);
            // A texture the map has itself (the user's own import) is not lacking.
            const bytes = await importReforged(w3, root, [...paths], source, (cands, inMap) => textureLacking(cands, inMap, lacking, (l, k) => stored.get(l)!.has(k)));
            void w3.window.showInfo(`Imported ${name}'s ${set} model (${(bytes / 1048576).toFixed(1)} MB in the map).`);
          }),
        });
      }
      fixes.push({
        label: "Replace with a Classic game model…",
        title: "Pick one of the game's own Classic models for this type (every graphics mode can load those); it's written into the map's object data (a modified standard object), and the type's Reforged model is no longer used",
        run: () => useClassicModel(w3, root, kind, base, id, name, [...paths][0] ?? "", classicModels, reforgedModels, plans.map((p) => p.source)),
      });
      const reforgedFix = replaceWithReforged(w3, root, { kind, base, id, name, current: [...paths][0] ?? "" }, supported, modes.has("Classic"), stored, reforgedModels);
      if (reforgedFix) fixes.push(reforgedFix);
      fixes.push({
        label: `Remove the ${items.length} placed`,
        title: `Deletes every placed ${name} (${id}) from ${file.slice(4)}`,
        run: () => removePlaced(w3, root, file, key, id),
      });
      out.push({
        severity: "warning",
        message: `${name} (${id}): no model in ${where} graphics, invisible there; placed ${items.length}×`
          + (reforgedOnly ? ` (the map holds only the Reforged version, ${reforgedPathOf(reforgedOnly)})` : "")
          + (plans.length ? `. ${sourcesText(plans.map((p) => p.source), variationFiles(plans[0])[0])}` : ""),
        location: file.slice(4),
        reveal: { command: "w3.terrain.showPoint", args: [items[0].position[0], items[0].position[1]] },
        fixes,
      });
      for (const p of paths) told.add(plainPath(p));
    }
  }
  if (placed) return out;
  // Imported models one graphics mode never reads: a Reforged version alone (_HD.w3mod\…) on a map that supports
  // Classic, where nothing stands in for it (placed objects with it are told of above), and on a map that supports no
  // Reforged mode at all, any Reforged version.
  const classic = supported.some((m) => !m.layer), reforged = supported.some((m) => m.layer);
  // The map's list and, in a campaign project, the campaign's (war3campaign.imp).
  const importLists = [["map/war3map.imp.json", "war3map.imp"], ["map/war3campaign.imp.json", "war3campaign.imp"]] as const;
  for (const [, listName, e] of (await Promise.all(importLists.map(async ([file, name]) =>
    ((await readJson<{ files?: ImportEntry[] }>(w3, file))?.files ?? []).map((entry) => [file, name, entry] as const)))).flat()) {
    if (typeof e?.path !== "string" || !isReforgedPath(e.path) || kindOfImport(e.path) !== "Model") continue;
    const plain = classicPathOf(e.path), key = plainPath(plain);
    if (told.has(key)) continue;
    if (!reforged) {
      out.push({ severity: "warning", location: listName, message: `${e.path}: a Reforged version, but the map supports only Classic graphics: packed, never shown` });
      continue;
    }
    if (!classic || files.inMapFor(plain, null) || stored.get(null)!.has(key.replace(/\\/g, "/"))) continue;
    told.add(key);
    out.push({
      severity: "warning", location: listName,
      message: `${plain}: imported for Reforged only (${e.path}); Classic graphics have no model there, so what uses it is invisible in Classic`,
      fixes: [{ label: "Add Classic Version…", title: `Pick a Classic model on disk; it is stored as ${plain} beside the Reforged version`,
        run: () => w3.commands.execute("w3.imports.addVersion", e.path).then(() => {}) }],
    });
  }
  return capped(out, "objects with a missing model");
}

/** Deletes every placed object of a type from a placement file (JSON form or raw); pathing, shadows and the minimap
 *  follow. `root`: the project the check found them in (another one opened since is left alone). */
const removePlaced = (w3: W3Api, root: string | undefined, file: string, key: string, id: string) => serial(async () => {
  sameProject(w3, root);
  let before: unknown[] | null = null;
  await editPlacedFile(w3, file, (doc) => {
    if (key === "doodads") before = doc[key] ?? [];
    doc[key] = (doc[key] ?? []).filter((p) => p.id !== id);
  });
  await rebuildDerived(w3, before, root!);
});

/** Fixes run one at a time: each reads and writes war3map.imp and the object data. */
const serial = serialQueue();

/** The Import Manager's "Clean up import list" (previewed there, one undo step) as a fix of the import messages. Not
 *  in the fixes' queue: it waits for an answer to its preview. */
function cleanUpFix(w3: W3Api, root: string | undefined) {
  return {
    label: "Clean up import list",
    title: "Removes the list's entries without a name or without a file, and lists the map's files that aren't listed, in the Import Manager: previewed first, undoable there",
    run: async () => { sameProject(w3, root); await w3.commands.execute("w3.imports.cleanUp"); },
  };
}

/** The fix was found in a project; it must not write into another one opened since. */
function sameProject(w3: W3Api, root: string | undefined) {
  if (!root || w3.workspace.project()?.root !== root) throw new Error("Another project is open than the one this was found in; nothing was changed. Run the check again.");
}

/** Asks for one of the game's models (best name matches first), from the Classic files or, to be
 *  converted, a Reforged set's, and writes it into the type's model field in the map's object data
 *  (a modified standard object, or the custom object itself); variations are set to 1 (the chosen
 *  model has no numbered variants). A Reforged model is converted to a Classic one first. Only the
 *  type the picker was opened for changes. */
async function useClassicModel(
  w3: W3Api, root: string | undefined, kind: string, base: string, id: string, name: string, current: string,
  classic: Set<string>, reforged: Record<Source, Set<string>>, preferred: Source[],
) {
  const choices = (models: Set<string>) => modelChoices(current, models);
  const modes: ModeChoices[] = [{ mode: "classic", label: "Classic", choices: choices(classic) }];
  // The set the type's own Reforged model comes from first.
  for (const s of [...preferred, ...(["de", "hd"] as const).filter((x) => !preferred.includes(x))]) {
    if (reforged[s].size) modes.push({ mode: s, label: `Reforged (${SOURCE_NAME[s]}), converted to Classic`, choices: choices(reforged[s]) });
  }
  const pick = await pickModel(w3, { title: `Model for ${name} (${id})`, current: current || null, modes });
  if (!pick) return;
  if (pick.mode === "classic") {
    await writeGameModel(w3, root, { kind, base, id, name, current }, pick.path);
    return;
  }
  const bytes = await serial(() => convertToClassic(w3, root, kind, base, id, pick.path, 1, pick.mode as Source));
  void w3.window.showInfo(`Converted ${pick.path.split("\\").pop()} from the ${SOURCE_NAME[pick.mode as Source]} files to a Classic model for ${name} (${(bytes / 1048576).toFixed(1)} MB in the map).`);
}

/** The object type a missing-model fix changes: its kind, base, id, name, and the model it names now. */
interface ModelOwner { kind: string; base: string; id: string; name: string; current: string }

/** The game's Reforged models that every supported Reforged mode loads (from its own set or the Classic files), per
 *  set of a supported Reforged mode: what "Replace with a Reforged game model…" lists. Empty when the map supports no
 *  Reforged mode. */
export function reforgedChoices(
  supported: readonly { layer: string | null }[], stored: Map<string | null, Set<string>>, reforged: Record<Source, Set<string>>,
): { source: Source; models: string[] }[] {
  const layers = supported.map((m) => m.layer).filter((l): l is string => !!l);
  const loads = (p: string) => { const k = p.replace(/\\/g, "/").toLowerCase(); return layers.every((l) => stored.get(l)?.has(k) || stored.get(null)?.has(k)); };
  return (["hd", "de"] as const).filter((s) => layers.includes(`_${s}`)).map((source) => ({ source, models: [...reforged[source]].filter(loads) })).filter((c) => c.models.length);
}

/** Whether "Replace with a Reforged game model…" is offered: the map supports a Reforged mode, and no supported mode
 *  that has a model now would lose it. The type's one model field names the model for every mode (the map's object
 *  data has no per-mode model), so a Reforged model is invisible in Classic: offered on a map with Classic only while
 *  Classic has no model anyway (then the title says Classic stays without one). */
export function offersReforgedReplace(supported: readonly { layer: string | null }[], classicMissing: boolean): boolean {
  return supported.some((m) => m.layer) && (classicMissing || !supported.some((m) => !m.layer));
}

/** The "Replace with a Reforged game model…" fix (see offersReforgedReplace), or null. */
function replaceWithReforged(
  w3: W3Api, root: string | undefined, owner: ModelOwner, supported: readonly (typeof MODES)[number][], classicMissing: boolean,
  stored: Map<string | null, Set<string>>, reforged: Record<Source, Set<string>>,
): ProblemFix | null {
  if (!offersReforgedReplace(supported, classicMissing)) return null;
  const choices = reforgedChoices(supported, stored, reforged);
  if (!choices.length) return null;
  const classic = supported.some((m) => !m.layer);
  const modes = supported.filter((m) => m.layer).map((m) => m.name).join(" and ");
  return {
    label: "Replace with a Reforged game model…",
    title: `Pick one of the game's own Reforged models that ${modes} graphics load; it's written into the map's object data as it is (not converted)`
      + (classic ? ". Classic graphics can't load a Reforged model, so the type stays invisible there: Convert or a Classic game model fixes that" : ""),
    run: () => pickModelFor(w3, root, owner, choices.map(({ source, models }) => ({ mode: source, label: `Reforged (${SOURCE_NAME[source]})`, choices: modelChoices(owner.current, models) })),
      "The Reforged set to take the model from. It is used as it is: only Reforged graphics show it."),
  };
}

/** The picker's rows of `models`, best name matches with `current` first. */
function modelChoices(current: string, models: Iterable<string>) {
  // Words of the current model's file name ("Wood_Debris_Barrels_01" → wood, debris, barrels).
  const words = (current.split(/[\\/]/).pop() ?? "").replace(/\.\w+$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2);
  const score = (p: string) => { const l = p.toLowerCase(); return words.reduce((n, w) => n + (l.includes(w) ? 1 : 0), 0); };
  return [...models].map((p) => p.replace(/\//g, "\\")).map((p) => ({ p, s: score(p) })).sort((x, y) => y.s - x.s || x.p.localeCompare(y.p)).map(({ p, s }) => ({
    path: p, label: p.split("\\").pop()!.replace(/\.mdx$/i, ""), detail: p.replace(/\\[^\\]+$/, "") + (s ? "  ·  name match" : ""),
  }));
}

/** Asks for a model among `modes` and writes it, as it is, into the type's model field (variations 1). */
/** The model picker (modelpick.ts, a dialog) of the fixes that replace a model: set by index.ts; the CLI has none. */
let picker: ModelPicker | null = null;
export function setModelPicker(p: ModelPicker | null): void { picker = p; }
const pickModel: ModelPicker = (w3, opts) => {
  if (!picker) return Promise.reject(new Error("Picking a model needs the editor's window."));
  return picker(w3, opts);
};

async function pickModelFor(w3: W3Api, root: string | undefined, owner: ModelOwner, modes: ModeChoices[], modeTitle?: string) {
  const pick = await pickModel(w3, { title: `Model for ${owner.name} (${owner.id})`, current: owner.current || null, modes, modeTitle });
  if (pick) await writeGameModel(w3, root, owner, pick.path);
}

/** Writes a game model's path into the type's model field (a modified standard object, or the custom object itself),
 *  variations 1: only the type the fix was found for changes, and only in the project it was found in. */
async function writeGameModel(w3: W3Api, root: string | undefined, owner: ModelOwner, path: string) {
  await serial(async () => {
    sameProject(w3, root);
    const apply = await prepareModel(w3, owner.kind, owner.base, owner.id, modelFieldValue(owner.kind, path), 1);
    sameProject(w3, root);
    await apply();
    await w3.workspace.refresh();
  });
}

/** Works out a type's model edit (see planModelEdit) and returns the function that writes it: every
 *  check that can fail happens here, before the caller writes its first file. */
async function prepareModel(w3: W3Api, kind: string, base: string, id: string, model: string, variations: number): Promise<() => Promise<void>> {
  const path = `map/war3map.${kind}.json`, skinPath = `map/war3mapSkin.${kind}.json`;
  const names = new Set(w3.workspace.files().map((f) => f.path.toLowerCase()));
  // A file that is listed but can't be read is not an absent one: writing a fresh document over it would destroy it.
  const main = await readListed(w3, names, path);
  const skin = await readListed(w3, names, skinPath);
  if (skin === null && names.has(skinPath.slice(0, -5).toLowerCase())) throw new Error(`war3mapSkin.${kind} is kept raw in this project; set the model in the Object Editor.`);
  const plan = planModelEdit({ kind, base, id, model, variations, fields: MODEL_FIELDS[kind], main, mainRaw: names.has(path.slice(0, -5).toLowerCase()), skin });
  const canon = (p: string, doc: unknown) => w3.backend.invoke<string>("objects_canonicalize", { name: p, text: JSON.stringify(doc) });
  const mainText = await canon(path, plan.main);
  const skinText = plan.skin ? await canon(skinPath, plan.skin) : null;
  return async () => {
    await w3.workspace.writeText(path, mainText);
    if (skinText !== null) await w3.workspace.writeText(skinPath, skinText);
  };
}

/** The text of a project file that is in the file list: null only when it is not listed. A listed
 *  file that can't be read throws, naming it. */
export async function readListed(w3: W3Api, names: Set<string>, path: string): Promise<string | null> {
  if (!names.has(path.toLowerCase())) return null;
  try { return await w3.workspace.readText(path); } catch (e) { throw new Error(`${path} can't be read (${(e as Error).message ?? e}); nothing was changed.`); }
}

/** Model and variation count fields of a kind's object data. */
const MODEL_FIELDS: Record<string, { model: string; variations?: string }> = ART;

/** Works out the import list with `names` added and returns the function that writes it. */
async function prepareImports(w3: W3Api, names: string[]): Promise<() => Promise<void>> {
  const root = requireMap(w3).root;
  const listed = new Set(w3.workspace.files().map((f) => f.path.toLowerCase()));
  const json = await readListed(w3, listed, "map/war3map.imp.json");
  let raw: string | null = null;
  if (json === null && listed.has("map/war3map.imp")) {
    try { raw = await w3.backend.invoke<string>("codec_decode", { root, path: "map/war3map.imp" }); } catch (e) { throw new Error(`map/war3map.imp can't be read (${(e as Error).message ?? e}); nothing was changed.`); }
  }
  const { doc, asRaw } = planImports(json, raw, names);
  if (asRaw) return async () => { await w3.backend.invoke("codec_write", { root, path: "map/war3map.imp", text: JSON.stringify(doc) }); };
  const text = await w3.backend.invoke<string>("codec_canonicalize", { root, path: "map/war3map.imp.json", text: JSON.stringify(doc) });
  return async () => { await w3.workspace.writeText("map/war3map.imp.json", text); };
}

/** The game's copy of a file from the Reforged set `source` (else the other one, else Classic's), for
 *  a texture under the names the game also accepts (.dds for .tif/.blp/.tga, the game part of a
 *  build machine's path). `name` is the game path it was found under. */
async function readReforged(w3: W3Api, path: string, source: Source, modelPath = ""): Promise<{ name: string; bytes: Uint8Array }> {
  const isTexture = /\.(blp|tif|tiff|tga|png|jpg|dds)$/i.test(path);
  const candidates = isTexture ? textureCandidates(path, modelPath) : [path.replace(/\\/g, "/")];
  const { name, bytes } = await readLayered(candidates, source, (full) => w3.game.read(full, { shared: true }), path);
  return { name, bytes };
}

/** Writes a fix's files, then its steps (import list, object data), checking before each write that
 *  the project is still the one the fix was found in. If something fails before the first step is
 *  done, the files this fix newly created are removed again; later, the files and the entries made
 *  so far stay, and the error says so. */
export async function writeFix(w3: W3Api, root: string | undefined, files: Map<string, Uint8Array>, isNew: (archive: string) => boolean, steps: (() => Promise<void>)[]) {
  const created: string[] = [];
  let stepsDone = 0;
  try {
    for (const [archive, bytes] of files) {
      sameProject(w3, root);
      const path = `map/${toProjectPath(archive)}`;
      await w3.workspace.writeBytes(path, bytes);
      if (isNew(archive)) created.push(path);
    }
    for (const step of steps) { sameProject(w3, root); await step(); stepsDone++; }
  } catch (e) {
    const why = (e as Error).message ?? String(e);
    if (stepsDone === 0 && w3.workspace.project()?.root === root) {
      const failed: string[] = [];
      for (const p of created) await w3.workspace.delete(p).catch(() => failed.push(p));
      throw new Error(`${why} The files this fix had written were removed${failed.length ? ` (except ${failed.length}, which are left)` : ""}.`);
    }
    throw new Error(`${why} Files and entries already written are left in the map.`);
  }
}

/** A lookup of the map's files as they are now (the project's file list, read again). */
async function freshLookup(w3: W3Api): Promise<FileLookup> {
  const lookup = new FileLookup(w3);
  await lookup.exists("war3mapImported", "file");
  return lookup;
}

/** Imports Reforged models as they are (from the set `source`) at their own paths, with the textures
 *  `lacks` (the game paths a texture may have) says some mode doesn't have; a texture stored as .dds
 *  under another name is imported as .dds and the model renamed to it. A texture path of a build
 *  machine ("C:/Users/…/Art/HD//Doodads/…") is rewritten to the game path in it. A file the map
 *  already has under an archive name is never written over (the user's own import stays). Returns the
 *  bytes written. */
async function importReforged(
  w3: W3Api, root: string | undefined, models: string[], source: Source, lacks: (candidates: string[], inMap: (p: string) => boolean) => boolean,
): Promise<number> {
  const lookup = await freshLookup(w3);
  const inMap = (p: string) => lookup.inMap(p.replace(/\//g, "\\"));
  const files = new Map<string, Uint8Array>();
  for (const model of models) {
    const { bytes } = await readReforged(w3, model, source);
    const renamed = new Map<string, string>();
    for (const t of parseMdx(bytes).textures) {
      if (t.replaceableId || !t.path) continue;
      const candidates = textureCandidates(t.path, model);
      if (lacks(candidates, inMap)) {
        const tex = await readReforged(w3, t.path, source, model);
        const archive = tex.name.replace(/\//g, "\\");
        if (!inMap(archive)) files.set(archive, tex.bytes);
        if (archive.toLowerCase() !== t.path.replace(/\//g, "\\").toLowerCase()) renamed.set(t.path, archive);
      } else if (isMachinePath(t.path)) {
        const game = gamePartOf(t.path);
        if (game) renamed.set(t.path, game.replace(/\//g, "\\"));
      }
    }
    const archive = model.replace(/\//g, "\\");
    if (!inMap(archive)) files.set(archive, renamed.size ? renameTextures(bytes, (p) => renamed.get(p) ?? p) : bytes);
  }
  const applyImports = await prepareImports(w3, [...files.keys()]);
  await writeFix(w3, root, files, (a) => !inMap(a), [applyImports]);
  await w3.workspace.refresh();
  return [...files.values()].reduce((n, b) => n + b.length, 0);
}

/** Converts the type's Reforged models (every variation, from the set `source`) to Classic ones in
 *  the map (war3mapImported\Classic\<name>\…: the model as MDX 800, its colour textures as BLP, at
 *  most 512 px), lists them as imports and points the type's model field at them. The folder is a
 *  free one (see chooseFolder). Nothing is written unless every texture the new models name is among
 *  the files written, the object data and the import list can be changed, and the project is still
 *  the one the problem was found in. */
async function convertToClassic(
  w3: W3Api, root: string | undefined, kind: string, base: string, id: string, model: string, variations: number, source: Source,
): Promise<number> {
  const stem = model.replace(/\.(mdl|mdx)$/i, "").replace(/\//g, "\\");
  const name = stem.split("\\").pop()!;
  const lookup = await freshLookup(w3);
  const count = Math.max(1, variations);
  const parsedModels: { modelPath: string; suffix: string; parsed: ReturnType<typeof parseMdx> }[] = [];
  for (let v = 0; v < count; v++) {
    const suffix = variations > 1 ? String(v) : "";
    const modelPath = `${stem}${suffix}.mdx`;
    parsedModels.push({ modelPath, suffix, parsed: parseMdx((await readReforged(w3, modelPath, source)).bytes) });
  }
  // The converted textures, by source path (the same for every folder).
  const blps = new Map<string, Uint8Array>();
  const blpOf = async (path: string, owner: string) => {
    const known = blps.get(path);
    if (known) return known;
    const tex = await readReforged(w3, path, source, owner);
    const img = decodeImage(tex.bytes, tex.name);
    // The first level at most 512 px wide and high (Reforged textures are 1–2k).
    let k = 0;
    while (k < img.mipCount - 1 && Math.max(img.mip(k).width, img.mip(k).height) > 512) k++;
    const m = img.mip(k);
    const blp = encodeBlp1Jpeg(m.width, m.height, m.rgba, 90, { alpha: true, mipmaps: true });
    blps.set(path, blp);
    return blp;
  };
  const build = async (dir: string) => {
    const files = new Map<string, Uint8Array>();
    const textures = new Map<string, { target: string; owner: string }>();
    const used = new Set<string>();
    for (const { modelPath, suffix, parsed } of parsedModels) {
      const mdx = toClassicMdx(parsed, (i) => {
        const t = parsed.textures[i];
        if (!t.path) return null;
        const known = textures.get(t.path);
        if (known) return known.target;
        // The file name only: the path may be a build machine's.
        const file = (t.path.split(/[\\/]/).pop() ?? "").replace(/\.\w+$/, "");
        const target = uniqueName(dir, `${file}.blp`, used);
        textures.set(t.path, { target, owner: modelPath });
        return target;
      });
      files.set(`${dir}\\${name}${suffix}.mdx`, mdx);
    }
    for (const [path, { target, owner }] of textures) files.set(target, await blpOf(path, owner));
    return files;
  };
  // Absent is null; a file the map has that can't be read throws (it would look free and be overwritten).
  // A chapter map's file may be its campaign's: read from there, not from the chapter's own folder.
  const existing = (archive: string) => lookup.read(archive);
  const { dir, files } = await chooseFolder(name, build, existing);
  refuseUnlikeClassic(files);
  // Everything that can fail comes before the first write.
  const applyImports = await prepareImports(w3, [...files.keys()]);
  const applyModel = await prepareModel(w3, kind, base, id, modelFieldValue(kind, `${dir}\\${name}`), count);
  // A file only the campaign had is new in the chapter's folder: removed again if the fix fails.
  await writeFix(w3, root, files, (a) => !lookup.inOwnMap(a), [applyImports, applyModel]);
  await w3.workspace.refresh();
  return [...files.values()].reduce((n, b) => n + b.length, 0);
}
