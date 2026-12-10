// More checks of the Problems view: what GUI triggers refer to, sound files, the terrain's tiles,
// and the art named by Map Properties and the Game Interface.

import type { W3Api } from "../../extensions/api";
import type { Problem, ProblemCheck } from "../../extensions/services";
import { parseIni, parseSlk } from "../../lib/formats/text";
import { ident, placedName, type PlacedJson } from "../../lib/script/jass";
import { headerPrintfIssues, printfIssueText } from "../../lib/script/printf";
import { MAX_CLIFF_TYPES } from "../../lib/terrain/cliffs";
import { parseW3e } from "../../lib/terrain/w3e";
import { readTerrainBytes, terrainPath } from "../../lib/terrain/w3etext";
import { errorText, orNullIfMissing } from "../../lib/oserror";
import { missingRefs, triggerRefs } from "../../lib/triggers/refs";
import type { TriggerIssue } from "../../lib/triggers/validate";
import { isTriggerLayoutPath, TRIGGERS_ROOT, wtgPath } from "../../lib/triggers/project";
import type { FileKind } from "./lookup";
import { RunScope } from "./runscope";
import { gameJassEnv } from "../../lib/jass/env";
import { lineLabel } from "../../lib/triggers/validate";
import { textTriggers, type Eca } from "../../lib/triggers/wtg";
import { capped, triggerTexts } from "./checks";
import { badScriptCodes, badTriggerCodes, kindsText, type ScriptCode } from "./objectcodes";
import { leakChecks } from "./leaks";
import { fixTriggerTree, treeProblem, type TreeIssue } from "./triggertree";

const GITATTRIBUTES = ".gitattributes";
/** The rule a project with trigger folders needs (written by a new project, crates/w3proj/src/project/sync.rs GITATTRIBUTES). */
/** A file of the object layout (map/objects/: objects.json and the kinds' folders; a campaign chapter's too). Another
 *  file under Objects\ is the game's folder of that name, an import. */
const OBJECT_LAYOUT = /^(maps\/[^/]+\/)?map\/objects\/(objects\.json$|(units|items|destructables|doodads|abilities|buffs|upgrades)\/)/i;

export const TRIGGERS_GIT_RULE = "map/triggers/** -text";

/** Whether a .gitattributes has a rule that keeps Git off the trigger texts' line endings: `map/triggers/**` (or a
 *  pattern covering every file) with `-text` or `binary`, the last matching line deciding as Git reads it. */
export function hasTriggerTextRule(text: string): boolean {
  let off: boolean | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const [pattern, ...attrs] = raw.trim().split(/\s+/);
    if (!pattern || pattern.startsWith("#") || !["map/triggers/**", "map/triggers/", "/map/triggers/**", "*", "**"].includes(pattern)) continue;
    if (attrs.includes("-text") || attrs.includes("binary")) off = true;
    else if (attrs.some((a) => a === "text" || a.startsWith("text=") || a.startsWith("eol="))) off = false;
  }
  return off === true;
}

/** At most this many problems per check (the rest is summarised). */
const LIMIT = 200;

/** One answer of the terrain view's w3.terrain.haloSnaps (terrain-viewer halosnap.ts HaloSnap): a doodad in a seam's halo that Snap Doodads on Load moves. */
interface HaloSnap { subterrain: string; folder: string; halos: string[]; index: number; id: string; editorId: number | null; from: [number, number]; to: [number, number]; crosses: string | null }

const WHAT: Record<string, string> = { rct: "region", cam: "camera", snd: "sound", trg: "trigger", unit: "placed unit", item: "placed item", dest: "placed destructable", doodad: "placed doodad" };

/** The map's generated globals. */
async function mapGlobals(s: RunScope, triggers: string[]): Promise<Set<string>> {
  const names = new Set(triggers.map((t) => `gg_trg_${ident(t)}`));
  await s.prefetch(["map/war3map.w3r.json", "map/war3map.w3c.json", "map/war3map.w3s.json", "map/war3mapUnits.doo.json", "map/war3map.doo.json"]);
  for (const r of (await s.doc<{ regions: { name: string }[] }>("map/war3map.w3r.json"))?.regions ?? []) names.add(`gg_rct_${ident(r.name)}`);
  for (const c of (await s.doc<{ cameras: { name: string }[] }>("map/war3map.w3c.json"))?.cameras ?? []) names.add(`gg_cam_${ident(c.name)}`);
  for (const snd of (await s.doc<{ sounds: { name: string }[] }>("map/war3map.w3s.json"))?.sounds ?? []) names.add(snd.name);
  const units = (await s.doc<{ units: PlacedJson[] }>("map/war3mapUnits.doo.json"))?.units ?? [];
  const doodads = (await s.doc<{ doodads: PlacedJson[] }>("map/war3map.doo.json"))?.doodads ?? [];
  for (const p of units) { names.add(placedName(p, "unit")); names.add(placedName(p, "item")); }
  for (const p of doodads) { names.add(placedName(p, "dest")); names.add(placedName(p, "doodad")); }
  return names;
}

/** Problems of Validate Map Triggers; a click shows the trigger, the line and the parameter. */
function triggerProblems(issues: (Omit<TriggerIssue, "kind" | "severity"> & { severity: Problem["severity"] })[], what: string, limit = LIMIT, about = false): Problem[] {
  const out = issues.slice(0, limit).map((i): Problem => ({
    severity: i.severity,
    message: `${i.where ? `${i.where}: ` : ""}${i.message}${i.trigger.enabled ? "" : " (disabled trigger)"}`,
    location: i.trigger.name,
    ...(about ? { about: i.trigger.name } : {}),
    reveal: { command: "w3.triggers.reveal", args: [i.trigger.name, { id: i.trigger.id, ...(i.path ? { path: i.path } : {}), ...(i.param ? { param: i.param } : {}) }] },
  }));
  if (issues.length > limit) out.push({ severity: "warning", message: `… and ${issues.length - LIMIT} more ${what}` });
  return out;
}

/** A code check that couldn't run: an object file is there and can't be read, so its objects would all look unknown. */
const notJudged = (what: string, e: unknown): Problem => ({ severity: "warning", message: `${what} weren't checked: ${errorText(e)}`, location: "map object data" });

/** `scope`: what the checks of the current run share (see builtinChecks). */
export function mapChecks(w3: W3Api, scope: () => RunScope = () => new RunScope(w3, false)): ProblemCheck[] {
  return [
    ...leakChecks(w3, scope),
    {
      id: "triggerRefs",
      title: "References in triggers",
      async run() {
        // A trigger file that can't be read is the Trigger validation's to report.
        const file = await scope().triggers().catch(() => null);
        if (!file) return [];
        const items = file.items.filter((i) => "ecas" in i && i.type !== 16);
        const triggers = items.map((i) => i.name);
        // A disabled trigger isn't in the script: nothing breaks, it's just out of date. Told as information, as an
        // editor shows code that never runs: dimmed, not a warning (a map's own disabled trigger can be old).
        const live = new Set(items.filter((i) => "ecas" in i && i.enabled).map((i) => i.name));
        const missing = missingRefs(triggerRefs(file), await mapGlobals(scope(), triggers), file.variables);
        return missing.map(({ ref, triggers: users }): Problem => {
          const gg = /^gg_([a-z]+)_(.*)$/.exec(ref);
          const what = gg ? `${WHAT[gg[1]] ?? "object"} ${gg[2]}` : `variable ${ref.slice(4)}`;
          const running = users.some((u) => live.has(u));
          return { severity: running ? "error" : "info", message: `${what} doesn't exist in this map${running ? "" : " (disabled trigger)"}`, location: users.length > 1 ? `${users[0]} and ${users.length - 1} more` : users[0],
            reveal: { command: "w3.triggers.reveal", args: [users[0]] } };
        });
      },
    },
    {
      id: "triggerValidate",
      title: "Trigger validation",
      async run() {
        const path = wtgPath(w3.workspace.files());
        if (!path) return [];
        // Without the game's TriggerData nothing can be judged: the check fails (it isn't "no problems").
        await scope().triggerData();
        let issues: TriggerIssue[] | null;
        try { issues = await scope().triggerIssues(); } catch (e) {
          // There and unreadable is not "no triggers".
          return [{ severity: "error", message: `The triggers can't be read: ${errorText(e)}`, location: path.slice(4), reveal: { command: "w3.problems.open", args: [path] } }];
        }
        return triggerProblems((issues ?? []).filter((i) => i.kind !== "noEvents"), "trigger problems");
      },
    },
    {
      id: "triggerNoEvents",
      title: "Triggers nothing runs",
      async run() {
        // A trigger file that can't be read is the Trigger validation's to report.
        const issues = await scope().triggerIssues().catch(() => null);
        return triggerProblems((issues ?? []).filter((i) => i.kind === "noEvents"), "triggers nothing runs", 5000, true);
      },
    },
    {
      // A GUI parameter of a code type (unitcode, abilcode, …) that holds a code no object of that kind has.
      id: "triggerCodes",
      title: "Object codes in triggers",
      async run() {
        // A trigger file that can't be read is the Trigger validation's to report.
        const file = await scope().triggers().catch(() => null);
        if (!file) return [];
        const data = await scope().triggerData();
        let known;
        try { known = await scope().objectIds(); } catch (e) { return [notJudged("Object codes in triggers", e)]; }
        return triggerProblems(badTriggerCodes(file, data, known), "object codes");
      },
    },
    {
      // A rawcode that is the whole argument of a native's object-id parameter (CreateUnit's unitid, UnitAddAbility's
      // abilityId, …) in the map header, custom script triggers and Custom Script actions. Gg_ and udg_ names in script
      // are the map script's check (jass), which tells them at the file's line.
      id: "scriptCodes",
      title: "Object codes in custom script",
      async run() {
        const s = scope();
        const read = await s.triggersAndTexts().catch(() => null);
        if (!read) return [];
        let known;
        try { known = await s.objectIds(); } catch (e) { return [notJudged("Object codes in custom script", e)]; }
        // A map info that is there but can't be read doesn't say the script is JASS: judging a Lua script as JASS reports wrong problems.
        let info: { scriptType?: number } | null;
        try { info = await orNullIfMissing(s.doc<{ scriptType?: number }>("map/war3map.w3i.json")); } catch (e) { return [notJudged("Object codes in custom script", e)]; }
        // The natives are the game's, Lua's API has the same ones.
        const env = await gameJassEnv((p) => w3.game.readText(p)).catch(() => null);
        if (!env) return [];
        const language = read.layout?.language ?? (info?.scriptType === 1 ? "lua" : "jass");
        const out: Problem[] = [];
        const say = (c: ScriptCode) => `line ${c.line}: ${c.call}, parameter ${c.param}: '${c.code}' isn't ${kindsText(c.kinds)} of the game or this map`;
        const inFolders = w3.workspace.files().some((f) => f.path.toLowerCase() === TRIGGERS_ROOT) && read.layout;
        if (inFolders && read.layout) {
          for (const t of await triggerTexts(w3, read.layout)) {
            for (const c of badScriptCodes(t.text, language === "lua" || /\.lua$/i.test(t.path), env.functions, known)) {
              out.push({ severity: "warning", message: say(c), location: `${t.path}:${c.line}`, reveal: { command: "w3.text.revealAt", args: [t.path, c.offset] } });
            }
          }
        } else if (read.custom) {
          const header = read.custom.header;
          if (header) for (const c of badScriptCodes(header, language === "lua", env.functions, known)) out.push({ severity: "warning", message: say(c), location: `custom script header:${c.line}` });
          textTriggers(read.file).forEach((t, i) => {
            const text = read.custom!.texts[i];
            if (!text || !t.enabled || t.isComment || !t.isCustom) return;
            for (const c of badScriptCodes(text, language === "lua", env.functions, known)) {
              out.push({ severity: "warning", message: say(c), location: `${t.name}:${c.line}`, reveal: { command: "w3.triggers.reveal", args: [t.name, { id: t.id }] } });
            }
          });
        }
        // Custom Script actions of GUI triggers (enabled lines; a disabled trigger's as information).
        for (const t of read.file.items) {
          if (!("ecas" in t) || t.type !== 8 || t.isCustom || t.isComment) continue;
          const walk = (list: Eca[], prefix: number[]) => list.forEach((e, i) => {
            if (!e.enabled) return;
            const path = [...prefix, i];
            if (e.name === "CustomScriptCode" && e.params[0]?.type === 3) {
              for (const c of badScriptCodes(e.params[0].value, language === "lua", env.functions, known)) {
                out.push({ severity: t.enabled ? "warning" : "info", message: `${lineLabel(t, path)}: Custom Script, ${say(c)}${t.enabled ? "" : " (disabled trigger)"}`, location: t.name,
                  reveal: { command: "w3.triggers.reveal", args: [t.name, { id: t.id, path, param: [0] }] } });
              }
            }
            walk(e.children, path);
          });
          walk(t.ecas, []);
        }
        return capped(out, "object codes");
      },
    },
    {
      // The World Editor writes the custom script header through printf (lib/script/printf): a conversion in it is a
      // number of the editor's own in its save, or crashes that save. Studio's script keeps it as written.
      id: "headerPrintf",
      title: "Custom script header and printf",
      async run() {
        // A trigger file that can't be read is the Trigger validation's to report.
        const read = await scope().triggersAndTexts().catch(() => null);
        const issues = headerPrintfIssues(read?.custom?.header ?? "");
        if (!issues.length) return [];
        const file = w3.workspace.files().find((f) => /^map\/triggers\/header\.(j|lua)$/i.test(f.path))?.path;
        return issues.slice(0, LIMIT).map((i): Problem => ({
          severity: i.kind === "crash" ? "error" : "warning",
          message: `Custom script header: ${printfIssueText(i)} (write %% for a %)`,
          location: file ? `${file.slice(4)}:${i.line}` : "custom script header",
          ...(file ? { reveal: { command: "w3.problems.open", args: [file] } } : {}),
        }));
      },
    },
    {
      // Check Trigger Tree (crates/w3proj/src/trigger_check.rs, as `w3proj triggers --check` and pack run it): what the
      // files of map/triggers/ get wrong, mostly after a Git merge. Fixes are listed, never applied unasked.
      id: "triggerFolders",
      title: "Check Trigger Tree",
      async run() {
        const root = w3.workspace.project()?.root;
        if (!root || !w3.workspace.files().some((f) => isTriggerLayoutPath(f.path))) return [];
        const issues = await w3.backend.invoke<TreeIssue[]>("triggers_check", { root });
        const out = issues.slice(0, LIMIT).map((i) => treeProblem(i, (fix) => fixTriggerTree(w3, [fix])));
        if (issues.length > LIMIT) out.push({ severity: "warning", message: `… and ${issues.length - LIMIT} more` });
        return out;
      },
    },
    {
      // Check Objects (crates/w3proj/src/object_layout/check.rs, as `w3proj objects --check` runs it): what the files of
      // map/objects/ get wrong, mostly after a Git merge. Pack refuses its errors.
      id: "objectFolders",
      title: "Check Objects",
      async run() {
        const root = w3.workspace.project()?.root;
        if (!root || !w3.workspace.files().some((f) => OBJECT_LAYOUT.test(f.path))) return [];
        const issues = await w3.backend.invoke<TreeIssue[]>("objects_check", { root });
        const out: Problem[] = issues.slice(0, LIMIT).map((i) => ({
          severity: i.severity,
          message: i.message,
          location: i.line ? `${i.file}:${i.line}` : i.file,
          reveal: { command: "w3.text.revealLine", args: [i.file, i.line ?? 1] },
        }));
        if (issues.length > LIMIT) out.push({ severity: "warning", message: `… and ${issues.length - LIMIT} more` });
        return out;
      },
    },
    {
      // The trigger folders keep each text's own line endings (CRLF in one file, LF in the next): Git must not convert
      // them, or a checkout on another system changes the map's texts (openpoints spec, section 3B).
      id: "triggerFoldersGit",
      title: "Trigger folders and Git",
      async run() {
        if (!w3.workspace.files().some((f) => f.path.toLowerCase() === TRIGGERS_ROOT)) return [];
        const text = await w3.workspace.readText(GITATTRIBUTES).catch(async (e) => {
          // Absent is a warning of its own; there and unreadable is not "no rule".
          if (!(await w3.workspace.exists(GITATTRIBUTES).catch(() => true))) return null;
          throw e;
        }).catch((e) => e as Error);
        if (text instanceof Error) return [{ severity: "error", message: `.gitattributes can't be read (${errorText(text)}), so whether Git keeps the trigger texts' line endings can't be told`, location: GITATTRIBUTES, reveal: { command: "w3.problems.open", args: [GITATTRIBUTES] } }];
        if (text !== null && hasTriggerTextRule(text)) return [];
        return [{
          severity: "warning",
          message: `${text === null ? "The project has no .gitattributes" : ".gitattributes has no rule for map/triggers/"}: add the line "${TRIGGERS_GIT_RULE}", or Git may change the line endings of the trigger texts (map/triggers/) on another system`,
          location: GITATTRIBUTES,
          ...(text === null ? {} : { reveal: { command: "w3.problems.open", args: [GITATTRIBUTES] } }),
        }];
      },
    },
    {
      id: "soundFiles",
      title: "Sound files",
      async run() {
        const shared = scope(), files = shared.lookup();
        const out: Problem[] = [];
        const sounds = (await shared.doc<{ sounds: { name: string; file: string }[] }>("map/war3map.w3s.json"))?.sounds ?? [];
        // The game takes a sound under its other extensions too.
        const names = (file: string) => { const stem = file.replace(/\.\w+$/, ""); return [file.slice(stem.length), ".flac", ".ogg", ".mp3", ".wav"].map((ext) => `${stem}${ext}`); };
        await files.prefetch(sounds.filter((s) => s.file).flatMap((s) => names(s.file).map((n): [string, "file"] => [n, "file"])));
        for (const s of sounds) {
          if (!s.file) continue;
          let found = false;
          for (const name of names(s.file)) {
            if (await files.exists(name, "file")) { found = true; break; }
          }
          if (!found) out.push({ severity: "warning", message: files.notFound(s.file), location: s.name.replace(/^gg_snd_/, ""), reveal: { command: "w3.sounds.open" } });
        }
        return out;
      },
    },
    {
      id: "terrainTiles",
      title: "Terrain tiles",
      async run() {
        const path = terrainPath(w3.workspace.files().map((f) => f.path));
        if (!path) return [];
        const terrain = parseW3e(await readTerrainBytes(path, { readText: () => w3.workspace.readText(path), readBytes: () => w3.workspace.readBytes(path) }));
        const ids = async (file: string, key: string) => new Set(parseSlk(await w3.game.readText(file, { background: true })).map((r) => r[key]));
        const ground = await ids("TerrainArt\\Terrain.slk", "tileID"), cliffs = await ids("TerrainArt\\CliffTypes.slk", "cliffID");
        // A list entry no corner uses is fine, whatever it is: the game starts a map whose list holds a stale slot (the
        // W3Champions TurtleRock's third cliff type is CLno, which the game doesn't define; map 32b, played 2026-11-22).
        const unknown = (list: string[], known: Set<string>, what: string, used: (index: number) => boolean) => list.flatMap((id, i): Problem[] => known.has(id) || !used(i) ? [] : [{
          severity: "error", message: `${what} ${id} isn't one of the game's`, location: path.slice(4), reveal: { command: "w3.terrain.open" },
        }]);
        const usedCliffs = new Set(terrain.corners.filter((c) => c.cliffTexture < MAX_CLIFF_TYPES).map((c) => c.cliffTexture));
        // A corner names 0 to 14; 15 means none, so a 16th entry is never drawn (the game draws such corners like entry 0).
        const long: Problem[] = terrain.cliffTiles.length > MAX_CLIFF_TYPES ? [{
          severity: "warning", message: `The cliff list has ${terrain.cliffTiles.length} entries: a corner can name only the first ${MAX_CLIFF_TYPES} (0 to ${MAX_CLIFF_TYPES - 1}); ${terrain.cliffTiles.slice(MAX_CLIFF_TYPES).join(", ")} can't be used, and corners holding ${MAX_CLIFF_TYPES} draw with the first type`, location: path.slice(4), reveal: { command: "w3.terrain.open" },
        }] : [];
        return [...unknown(terrain.groundTiles, ground, "Ground tile", () => true), ...unknown(terrain.cliffTiles, cliffs, "Cliff type", (i) => usedCliffs.has(i)), ...long];
      },
    },
    {
      id: "interfaceArt",
      title: "Map Properties and Game Interface art",
      async run() {
        const shared = scope(), files = shared.lookup();
        const out: Problem[] = [];
        // What to look at, in order; then the game paths of all of it at once.
        const values: [value: string, location: string, command: string, args?: unknown[]][] = [];
        const info = await shared.doc<{ loadingScreen?: { model?: string }; prologue?: { path?: string } }>("map/war3map.w3i.json");
        if (info?.loadingScreen?.model) values.push([info.loadingScreen.model, "Map Properties › Loading screen", "w3.mapInfo.open", ["loading"]]);
        if (info?.prologue?.path) values.push([info.prologue.path, "Map Properties › Prologue", "w3.mapInfo.open", ["prologue"]]);
        const skin = await orNullIfMissing(w3.workspace.readText("map/war3mapSkin.txt"));
        // Which keys are files: the game's own table says (SkinMetaData.slk: icon is an image, model a model; the rest is
        // text, a tile list of an extended editor among it). Without the table (no game folder) a value counts when it
        // ends in an image or model extension.
        const types = new Map<string, string>();
        if (skin !== null) {
          const meta = await w3.game.readText("UI\\SkinMetaData.slk", { background: true }).then(parseSlk).catch(() => null);
          for (const r of meta ?? []) if (r.field) types.set(r.field.toLowerCase(), r.type);
        }
        const typeOf = (key: string) => types.get(key.toLowerCase()) ?? types.get(key.toLowerCase().replace(/_v[01]$/, ""));
        for (const [section, keys] of skin === null ? [] : parseIni(skin)) {
          for (const [key, value] of keys) {
            const type = typeOf(key);
            if (types.size && type !== "icon" && type !== "model") continue;
            for (const part of value.split(",")) values.push([types.size && part.trim() && !/\.\w+$/.test(part.trim()) ? part.trim() + (type === "model" ? ".mdx" : ".blp") : part, `Game Interface › ${section} › ${key}`, "w3.gameInterface.open"]);
          }
        }
        const art = (value: string) => { const p = value.trim(); return /\.(blp|dds|tga|mdx|mdl)$/i.test(p) ? { p, kind: /\.md[xl]$/i.test(p) ? "model" as const : "texture" as const } : null; };
        await files.prefetch(values.flatMap(([value]) => { const a = art(value); return a ? [[a.p, a.kind] as [string, FileKind]] : []; }));
        for (const [value, location, command, args] of values) {
          const a = art(value);
          if (!a || (await files.exists(a.p, a.kind))) continue;
          out.push({ severity: "warning", message: files.notFound(a.p), location, reveal: { command, ...(args ? { args } : {}) } });
        }
        return out.slice(0, 200);
      },
    },
    {
      id: "creationIds",
      title: "Duplicate creation numbers",
      async run() {
        const root = w3.workspace.project()?.root;
        if (!root) return [];
        // A project without terrain files has none; the plan itself changes nothing.
        const plan = await w3.backend.invoke<{ groups: { kind: string; number: number; members: { file: string; index: number }[] }[] }>("terrain_fix_ids", { root, mode: null }).catch(() => null);
        if (!plan?.groups.length) return [];
        const fix = (mode: "renumber" | "deleteCopies") => async () => { await w3.commands.execute("w3.terrainLayout.fixIds", { mode, quiet: false }); };
        const fixes = [
          { label: "Renumber", title: "Every object of a number but the first gets the next free number", run: fix("renumber") },
          { label: "Delete Copies", title: "Remove the objects that are exact copies of an earlier one", run: fix("deleteCopies") },
        ];
        const out = plan.groups.slice(0, LIMIT).map((g): Problem => ({
          severity: "error",
          message: `Creation number ${g.number} (${g.kind}) is held by ${g.members.length} objects: ${g.members.slice(0, 4).map((m) => `${m.file.replace(/^.*[\\/]/, "")}[${m.index}]`).join(", ")}${g.members.length > 4 ? ", …" : ""}. Split Terrain and pack refuse it.`,
          location: g.members[0]?.file,
          about: `${g.kind}:${g.number}`,
          fixes,
        }));
        if (plan.groups.length > LIMIT) out.push({ severity: "warning", message: `… and ${plan.groups.length - LIMIT} more creation numbers held twice` });
        return out;
      },
    },
    {
      id: "idRanges",
      title: "Overlapping id ranges",
      async run() {
        const root = w3.workspace.project()?.root;
        if (!root) return [];
        // Check Terrain IDs' report (terrain_ids.rs check): a flat project has no ranges; one that can't be read is
        // another check's to tell.
        const report = await w3.backend.invoke<{ overlaps: { a: string; aRange: [number, number]; b: string; bRange: [number, number] }[] }>("terrain_check", { root }).catch(() => null);
        if (!report?.overlaps.length) return [];
        const fixes = [{ label: "Re-assign", title: "The later subterrain's range moves to a fresh block; its objects get the numbers there, and triggers, scripts and waygates naming them follow", run: async () => { await w3.commands.execute("w3.terrainLayout.fixRanges", { apply: true }); } }];
        const span = (r: [number, number]) => `${r[0]}–${r[1]}`;
        return report.overlaps.slice(0, LIMIT).map((o): Problem => ({
          severity: "error",
          message: o.a === o.b
            ? `Two idRanges of subterrain "${o.a}" overlap (${span(o.aRange)} and ${span(o.bRange)}). Pack refuses it.`
            : `The idRanges of subterrains "${o.a}" and "${o.b}" overlap (${span(o.aRange)} and ${span(o.bRange)}), as a merge of two branches that each added a range leaves them. Pack refuses it.`,
          location: "map/terrain/terrain.json",
          about: `${o.a}:${o.aRange[0]}:${o.b}:${o.bRange[0]}`,
          fixes,
        }));
      },
    },
    {
      id: "haloSnaps",
      title: "Doodads off the grid at a seam",
      async run() {
        const root = w3.workspace.project()?.root;
        if (!root) return [];
        // Doodads in a neighbour's halo that Snap Doodads on Load moves (terrain-viewer halosnap.ts): drawn on the grid
        // while this subterrain is closed and the neighbour open, stored off it. A flat project, or the setting off: none.
        const found = await w3.commands.execute<HaloSnap[] | null>("w3.terrain.haloSnaps");
        if (!found?.length) return [];
        // The one fix, Snap Doodads on Load on the placement files, writes every subterrain's file: only when all are open.
        const state = await w3.backend.invoke<{ partial: boolean } | null>("terrain_open_state", { root }).catch(() => null);
        const fixes = state && !state.partial ? [{ label: "Snap Doodads", title: "Puts every doodad of the map on its grid, as packing does; written into the subterrains' files", run: async () => { await w3.commands.execute("w3.terrain.openRulesForPack"); } }] : undefined;
        const at = (p: [number, number]) => `(${Math.round(p[0] * 100) / 100}, ${Math.round(p[1] * 100) / 100})`;
        const out = found.slice(0, LIMIT).map((d): Problem => ({
          severity: "warning",
          message: `Doodad ${d.id}${d.editorId !== null ? ` #${d.editorId}` : ""} of subterrain "${d.subterrain}" is stored at ${at(d.from)} but snaps to ${at(d.to)}${d.crosses ? `, into subterrain "${d.crosses}"` : ""}: with ${d.halos.map((h) => `"${h}"`).join(" or ")} open and "${d.subterrain}" closed, the view draws it there and the file keeps the old place.${fixes ? "" : " Open all subterrains to fix it."}`,
          location: `map/terrain/${d.folder}/doodads.json[${d.index}]`,
          about: `${d.subterrain}:${d.editorId ?? d.index}:${d.id}`,
          fixes,
        }));
        if (found.length > LIMIT) out.push({ severity: "warning", message: `… and ${found.length - LIMIT} more doodads in halos that snap` });
        return out;
      },
    },
  ];
}
