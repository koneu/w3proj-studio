// Protects map scripts that aren't made from the map's triggers. Maps can carry code that exists
// only in war3map.j / war3map.lua (W3Champions' maps: 800 injected functions), and regenerating
// the script from the triggers would drop it without a trace.

import { isCampaignObjectFile } from "../objects/campaign";
import { decodeLossless, encodeLossless } from "../formats/lossless";

/** Project file holding the hash of the script this app wrote last: a script that still has it holds nothing but
 *  what the map's data made, so it's replaced without asking. */
export const SCRIPT_STAMP = "build/generated-script";

/** Words every warning about a script that is kept (not regenerated) has: Map Size's undo withdraws those its
 *  resize caused. */
export const KEPT_SCRIPT_WORDS = "so it isn't regenerated";

/** The map script's files (JASS, Lua): what the generator writes. */
export const SCRIPT_FILES = ["map/war3map.j", "map/war3map.lua"];

/** A map script's text from its file, whatever its encoding (lib/formats/lossless): an old map's script in its code
 *  page reads, and the strings the generator takes from a table in one (readWts) are the same characters. Rejects as
 *  `io.readBytes` does (a missing file: not found). */
export async function readScriptFile(io: { readBytes(path: string): Promise<Uint8Array> }, path: string): Promise<string> {
  return decodeLossless(await io.readBytes(path));
}

/** Writes a map script's text as `readScriptFile` reads it: the original bytes where its strings came from a file that
 *  isn't UTF-8, plain UTF-8 otherwise. */
export function writeScriptFile<T>(io: { writeBytes(path: string, bytes: Uint8Array): Promise<T> }, path: string, text: string): Promise<T> {
  return io.writeBytes(path, encodeLossless(text));
}

/** Files the map script is made from (also as their .json documents, every file of the trigger folders,
 *  map/triggers/, and the object folders' files of those kinds, map/objects/; the map preferences, whose Enable
 *  JassHelper sends the script through JassHelper): saving one regenerates it. */
export const SCRIPT_INPUTS = /^map\/((war3map\.(wtg|wct|wts|w3i|w3r|w3c|w3s|w3l|doo|w3e|w3u|w3t|w3a|w3b)|war3mapUnits\.doo|war3mapSkin\.(w3u|w3a|w3b))(\.json)?|war3mapExtra\.txt|triggers\/.+|objects\/(objects\.json|(units|items|abilities|destructables)\/.+))$/i;

/** A campaign's object files the map script of its chapter maps is made from too (in the campaign project's map/
 *  folder; also as their .json documents). */
const CAMPAIGN_INPUTS = /^war3campaign(\.(w3u|w3t|w3a|w3b)|Skin\.(w3u|w3a|w3b))(\.json)?$/i;

/** Whether saving `path` (a project path, or an absolute one as the workspace reports saves outside the project)
 *  changes the map script: one of the map's inputs, or, for a chapter map, one of its campaign's object files
 *  (`campaign`: the campaign project's folder, see lib/objects/campaign). */
export function isScriptInput(path: string, campaign?: string): boolean {
  if (SCRIPT_INPUTS.test(path)) return true;
  const name = path.replace(/\\/g, "/").split("/").pop() ?? "";
  return CAMPAIGN_INPUTS.test(name) && isCampaignObjectFile(path, campaign);
}

/** Top-level functions of a JASS or Lua script ("function f", also Lua's "f = function"). */
function functionsOf(script: string): Set<string> {
  return new Set([...script.matchAll(/^(?:local )?(?:function ([\w.:]+)|([\w.]+) *= *function\b)/gm)].map((m) => m[1] ?? m[2]));
}

/** Functions the generator itself writes, which come and go with the map's contents (a deleted
 *  trigger, the last region, …). */
const GENERATED = new RegExp("^(?:main|config|InitGlobals|InitSounds|InitCustomTriggers|InitCustomPlayerSlots|InitCustomTeams" +
  "|InitAllyPriorities|InitRandomGroups|InitUpgrades(?:_Player\\d+)?|InitTechTree(?:_Player\\d+)?|RunInitializationTriggers" +
  "|CreateRegions|CreateCameras|CreateAllDestructables|CreateAllItems|CreateAllUnits|CreatePlayerBuildings|CreatePlayerUnits" +
  "|CreateNeutral\\w*|CreateBuildingsForPlayer\\d+|CreateUnitsForPlayer\\d+|Trig_\\w+|InitTrig_\\w+|\\w+_DropItems)$");

/** A function's name as JassHelper's runs agree on it: JassHelper isn't deterministic, and two runs on the same input
 *  name a library's private function `Ascii__i` once and `Ascii___i` the next (trigger-folders stage 0), so runs of
 *  underscores count as two. */
const jassHelperName = (name: string) => name.replace(/_{3,}/g, "__");
/** Functions JassHelper writes with a suffix that changes from run to run (`jasshelper__initstructs1234`): never code
 *  of the map's own. */
const JASSHELPER_RUN = /^jasshelper__initstructs/;

/** Functions of `current` that `generated` doesn't have and that the generator didn't write:
 *  code that would be lost by replacing the one with the other. JassHelper's run-to-run naming is no difference
 *  (`jassHelperName`, `JASSHELPER_RUN`). */
export function lostFunctions(current: string, generated: string): string[] {
  const kept = new Set([...functionsOf(generated)].map(jassHelperName));
  return [...functionsOf(current)].filter((f) => !JASSHELPER_RUN.test(f) && !kept.has(jassHelperName(f)) && !GENERATED.test(f));
}

/** Functions that create the placed objects one after another: in which order the objects come doesn't matter to
 *  the game, and the World Editor's order isn't always Studio's (placed destructables, items, units). */
const PLACING = /^function (?:CreateAllDestructables|CreateAllItems|CreateBuildingsForPlayer\d+|CreateUnitsForPlayer\d+|CreateNeutral(?:Hostile|Passive)(?:Buildings)?) takes /;
/** A line that creates one placed object: it begins a block, with the lines after it that use what it made. */
const CREATES = /^\s*(?:set \w+ = |call )(?:Blz)?Create(?:Dead)?(?:Destructable|Item|Unit|BlightedGoldmine)\w*\s*\(/;
/** A line that begins a random pick of the next object's type (its lines up to that object belong to it). */
const PICKS = /^\s*(?:call RandomDistReset\b|set (?:unitID|itemID) = )/;
/** A unit's acquisition range: nothing else placing it reads that, and the World Editor sets it after the hero level
 *  and the mana, where Studio set it before until 2026-11 (scripts of that Studio still count as the same). */
const ACQUIRE = /^\s*call SetUnitAcquireRange\s*\(\s*(\w+)\s*,/;

/** The script with the object blocks of every placing function in one fixed order; everything else, the lines before
 *  a function's first object and the lines of each block among themselves, stays in its order (but for the
 *  acquisition range, which goes right after the line creating its unit). A block is a line that creates an object
 *  (or begins a random pick at the function's own level, with its `if … endif`) and the lines after it up to the next
 *  such line: they set up what it made (`set u = …` then `call SetUnitState( u, … )`). */
function placingInOrder(script: string): string {
  const lines = script.split("\n"), out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    if (!PLACING.test(lines[i])) continue;
    // `made`: the variable the block's unit was put into (null: a random pick, or an object not in a variable).
    type Block = { lines: string[]; acquire: string[]; made: string | null };
    const head: string[] = [], blocks: Block[] = [];
    let block: Block | null = null, depth = 0, picking = false;
    for (i++; i < lines.length && !/^endfunction\b/.test(lines[i]); i++) {
      const line = lines[i];
      let begins = false;
      const top = depth === 0;
      if (top) {
        if (CREATES.test(line)) { begins = !picking; picking = false; }
        else if (PICKS.test(line)) { begins = !picking; picking = true; }
      }
      if (/^\s*if\b.*\bthen\s*$/.test(line)) { depth++; picking = false; }
      else if (/^\s*endif\b/.test(line)) depth = Math.max(0, depth - 1);
      if (begins) blocks.push((block = { lines: [], acquire: [], made: picking ? null : (/^\s*set (\w+) = /.exec(line)?.[1] ?? null) }));
      if (block?.made && top && !begins && ACQUIRE.exec(line)?.[1] === block.made) block.acquire.push(line);
      else (block?.lines ?? head).push(line);
    }
    const sorted = blocks.map((b) => [b.lines[0], ...b.acquire, ...b.lines.slice(1)].join("\n")).sort();
    out.push(...head, ...sorted);
    if (i < lines.length) out.push(lines[i]);
  }
  return out.join("\n");
}

/** Whether two scripts differ at most in the order of their placed objects (see `placingInOrder`). */
export function sameButPlacingOrder(a: string, b: string): boolean {
  // The same lines in another order are as long.
  return a === b || (a.length === b.length && placingInOrder(a) === placingInOrder(b));
}

/** What regenerating does with the script there is now:
 *  - "same": it's what the map's data makes already (nothing to write);
 *  - "write": it's replaced: there is none, it's the one this app wrote last (`stamp` is its hash), it differs from
 *    what the map's data makes only in the order of its placed objects, or `force`;
 *  - "keep": anything else (changed by hand or by another program, the World Editor's own, not readable as text) stays,
 *    with `lost` the functions replacing it would drop that the generator never writes.
 *  `current`: the script's text, null when there's none, undefined when it's there but can't be read. */
export function scriptDecision(current: string | null | undefined, generated: string, stamp: string | null, force = false):
  { action: "same" | "write" } | { action: "keep"; lost: string[] } {
  if (current === generated) return { action: "same" };
  if (force || current === null) return { action: "write" };
  if (current !== undefined && stamp?.trim() === scriptHash(current)) return { action: "write" };
  if (current !== undefined && sameButPlacingOrder(current, generated)) return { action: "write" };
  return { action: "keep", lost: current === undefined ? [] : lostFunctions(current, generated) };
}

/** `call DefineStartLocation(i, x, y)` (JASS) or `DefineStartLocation(i, x, y)` (Lua): before x, the index, x, between,
 *  y, the rest of the line. */
const DEFINE_START = /^(\s*(?:call\s+)?DefineStartLocation\s*\(\s*(\d+)\s*,\s*)([^,()]+?)(\s*,\s*)([^,()]+?)(\s*\).*)$/;
const NUMBER = /^-?(?:\d+\.?\d*|\.\d+)$/;

/** The start locations `config` defines: line index and parts per start location index. Null when the script has no
 *  `config`, a start location index comes twice or a place isn't a plain number (code of the map's own). */
function configStarts(lines: readonly string[]): Map<number, { at: number; m: RegExpExecArray }> | null {
  const begin = lines.findIndex((l) => /^function\s+config(?:\s+takes\b|\s*\()/.test(l));
  if (begin < 0) return null;
  const out = new Map<number, { at: number; m: RegExpExecArray }>();
  for (let at = begin + 1; at < lines.length && !/^(?:endfunction|end)\b/.test(lines[at]); at++) {
    const m = DEFINE_START.exec(lines[at]);
    if (!m) continue;
    const index = Number(m[2]);
    if (out.has(index) || !NUMBER.test(m[3]) || !NUMBER.test(m[5])) return null;
    out.set(index, { at, m });
  }
  return out;
}

/**
 * A kept script (not regenerated: `scriptDecision` "keep") with the places of its start locations as `generated` has
 * them, which come from the players' starts in war3map.w3i: in the game a player starts where `config`'s
 * DefineStartLocation puts it, so a start location placed or moved (the terrain view's save gives every player without
 * one a start location, and moves the player's start there) would otherwise leave the players starting at the old
 * places. Only the numbers of those lines change; the rest of the script stays as it is. Null when they can't be
 * matched: no `config` in either, other start location indices (players added or removed: only regenerating writes
 * those), or a place that isn't a plain number. The same text when nothing differs.
 */
export function withStartsOf(current: string, generated: string): string | null {
  const lines = current.split("\n");
  const own = configStarts(lines.map((l) => l.replace(/\r$/, "")));
  const made = configStarts(generated.split("\n").map((l) => l.replace(/\r$/, "")));
  if (!own || !made || !own.size || own.size !== made.size || [...own.keys()].some((k) => !made.has(k))) return null;
  let changed = false;
  for (const [index, { at, m }] of own) {
    const want = made.get(index)!.m;
    if (Number(m[3]) === Number(want[3]) && Number(m[5]) === Number(want[5])) continue;
    const cr = lines[at].endsWith("\r") ? "\r" : "";
    lines[at] = `${m[1]}${want[3]}${m[4]}${want[5]}${m[6]}${cr}`;
    changed = true;
  }
  return changed ? lines.join("\n") : current;
}

/** The backend's script_state (crates/backend/src/script.rs): "generated" (in build/derived/, out of git, with a
 *  record of its sources), "kept" (a tracked map/war3map.j|lua), null (no map/triggers/: tracked as in "kept").
 *  `freshness` only for a generated one. */
export interface ScriptState {
  mode: "generated" | "kept" | null;
  freshness?: "fresh" | "stale" | "unknown" | "unreadable" | "partial" | null;
  changed?: string[];
  why?: string;
  stored?: boolean;
}

/** Why a generated script can't go into a build as it is, or null when it can (or the script is tracked). */
export function staleScriptReason(state: ScriptState | null): string | null {
  if (state?.mode !== "generated") return null;
  if (!state.stored) return "the generated map script is missing (build/derived/ has none)";
  switch (state.freshness) {
    case "fresh": return null;
    case "stale": {
      const changed = state.changed ?? [];
      return `the generated map script doesn't follow ${changed.slice(0, 3).map((c) => `map/${c}`).join(", ")}${changed.length > 3 ? ", …" : ""} any more`;
    }
    case "unknown": return "there is no record of what the generated map script was made from";
    default: return state.why ?? "the record of what the generated map script was made from can't be read";
  }
}

/** A short hash (FNV-1a), to recognise a script this app wrote. */
export function scriptHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}
