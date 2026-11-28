// Object codes in triggers: a code ('hfoo') that names no object of its kind, neither the game's nor the map's or
// its campaign's custom one. GUI triggers are judged by the type of the parameter (TriggerData's unitcode, abilcode,
// …); script text (custom script triggers, the header) only where a rawcode is the whole argument of a native whose
// parameter is an object id by its name (OBJECT_PARAMS: CreateUnit's unitid, UnitAddAbility's abilityId, …). A code
// in any other place (a variable, an arithmetic expression, a function of the map's own) is left alone: it can be
// anything.

import type { W3Api } from "../../extensions/api";
import { loadKind } from "../../lib/objects/metadata";
import { readMapDocStrict } from "../../lib/formats/mapdoc";
import type { FunctionSig } from "../../lib/jass/check";
import type { TriggerData, TriggerFunction } from "../../lib/triggers/triggerdata";
import { lineLabel, type TriggerIssue } from "../../lib/triggers/validate";
import type { Eca, Param, TriggerFile, TriggerItem } from "../../lib/triggers/wtg";
import { findCampaign, isRandomId, objectFilesOf, type KindLoader } from "./invalid";

/** The object kinds' ids that are known: the game's and the map's (and its campaign's). A kind whose game data couldn't
 *  be read is missing: its codes aren't judged (they would all look unknown). */
export type KnownIds = Map<string, Set<string>>;

/** TriggerData's code types → the kinds (object data files) a code of that type can be of. A tech is an upgrade or a
 *  unit type (as the object pickers take it, trigger-gui-objects). */
export const CODE_KINDS: Record<string, string[]> = {
  unitcode: ["w3u"], itemcode: ["w3t"], abilcode: ["w3a"], heroskillcode: ["w3a"], buffcode: ["w3h"],
  destructablecode: ["w3b"], doodadcode: ["w3d"], upgradecode: ["w3q"], techcode: ["w3q", "w3u"],
};

/** What each kind is called in a message. */
const KIND_NAMES: Record<string, string> = { w3u: "unit type", w3t: "item type", w3a: "ability", w3h: "buff", w3b: "destructable type", w3d: "doodad type", w3q: "upgrade" };
const kindsText = (kinds: string[]) => {
  const name = kinds.map((k) => KIND_NAMES[k]).join(" or ");
  return `${/^(?:[aeio]|upg)/.test(name) ? "an" : "a"} ${name}`;
};

const ALL_KINDS = ["w3u", "w3t", "w3a", "w3h", "w3b", "w3d", "w3q"];

/** The ids of every kind. `load`: the game's data of a kind; `read`: an object file (a file that is there and can't be
 *  read throws: its objects would all look unknown). */
export async function knownObjectIds(w3: W3Api, load: KindLoader = loadKind, read: (path: string) => Promise<unknown> = (path) => readMapDocStrict(w3, path)): Promise<KnownIds> {
  const campaign = await findCampaign(w3);
  const [loaded, docs] = await Promise.all([
    Promise.all(ALL_KINDS.map((kind) => load(w3, kind).catch(() => null))),
    Promise.all(ALL_KINDS.map((kind) => Promise.allSettled(objectFilesOf(kind, campaign).map((file) => read(file) as Promise<{ custom?: { id?: string }[] } | null>)))),
  ]);
  const out: KnownIds = new Map();
  for (const [i, kind] of ALL_KINDS.entries()) {
    const ids = new Set<string>(kind === "w3u" ? ["sloc"] : []);
    for (const doc of docs[i]) {
      if (doc.status === "rejected") throw doc.reason;
      for (const o of doc.value?.custom ?? []) if (o.id) ids.add(o.id);
    }
    const game = loaded[i];
    if (!game || !game.baseIds.length) continue;
    for (const id of game.baseIds) ids.add(id);
    out.set(kind, ids);
  }
  return out;
}

/** Whether `code` is none of the kinds' objects; false too where that can't be told (a kind not loaded, a random id). */
function unknownCode(known: KnownIds, kinds: string[], code: string): boolean {
  if (isRandomId(code)) return false;
  const sets = kinds.map((k) => known.get(k));
  if (sets.some((s) => !s)) return false;
  return !sets.some((s) => s!.has(code));
}

export type CodeIssue = Omit<TriggerIssue, "kind" | "severity"> & { kind: "unknownCode"; severity: "warning" | "info" };

/** The object codes of GUI triggers' parameters of a code type that name nothing. A disabled line is no part of the
 *  map script and isn't judged (as Validate Map Triggers); a disabled trigger's are, as information. */
export function badTriggerCodes(file: TriggerFile, data: TriggerData, known: KnownIds): CodeIssue[] {
  const out: CodeIssue[] = [];
  const variableType = new Map(file.variables.map((v) => [v.name.toLowerCase(), v.type]));
  const find = (kind: number, name: string): TriggerFunction | undefined => data.functions[kind]?.get(name) ?? data.find(kind, name);
  const typeName = (t: string) => data.types.get(t)?.name ?? t;
  for (const t of file.items) {
    if (!("ecas" in t) || t.type !== 8 || t.isCustom || t.isComment) continue;
    const trigger: TriggerItem = t;
    const severity = t.enabled ? "warning" as const : "info" as const;
    const param = (p: Param, want: string, path: number[], at: number[], label: string) => {
      if (p.type === 3) {
        const kinds = CODE_KINDS[want];
        if (kinds && /^.{4}$/.test(p.value) && unknownCode(known, kinds, p.value)) {
          out.push({ kind: "unknownCode", severity, trigger, path, param: at, where: lineLabel(trigger, path), message: `${label}: ${p.value} isn't ${kindsText(kinds)} of the game or this map` });
        }
      } else if (p.type === 2 && p.call?.name) {
        const f = find(p.call.kind, p.call.name);
        if (f && p.call.hasParams) args(f, p.call.params, path, at, `${label} › ${f.displayName}`);
      } else if (p.type === 1 && p.index) param(p.index, "integer", path, [...at, -1], `${label}, its index,`);
    };
    const args = (f: TriggerFunction, params: Param[], path: number[], prefix: number[], label: string) => {
      if (params.length !== f.args.length) return;
      params.forEach((p, i) => {
        // SetVariable's value takes its variable's type.
        let want = f.args[i];
        if (f.name === "SetVariable" && i === 1 && params[0]?.type === 1) want = variableType.get(params[0].value.toLowerCase()) ?? want;
        param(p, want, path, [...prefix, i], `${label}, parameter ${i + 1} (${typeName(want)})`);
      });
    };
    const walk = (list: Eca[], prefix: number[]) => {
      list.forEach((e, i) => {
        if (!e.enabled) return;
        const f = find(e.kind, e.name);
        if (!f) return;
        const path = [...prefix, i];
        args(f, e.params, path, [], f.displayName);
        walk(e.children, path);
      });
    };
    walk(t.ecas, []);
  }
  return out;
}

// ---- script text --------------------------------------------------------------------------------

/** Natives' integer parameters that are object ids, by the parameter's name in common.j (lower case) → the kinds. A
 *  parameter named otherwise (id, skinId, effectID, order ids, …) isn't judged, nor is buffId: UnitApplyTimedLife's
 *  'BTLF' is a buff the game's tables don't list. */
const OBJECT_PARAMS: Record<string, string[]> = {
  unitid: ["w3u"], unittype: ["w3u"], portraitunitid: ["w3u"],
  itemid: ["w3t"],
  abilityid: ["w3a"], abilcode: ["w3a"], abilid: ["w3a"],
  objectid: ["w3b"],
  doodadid: ["w3d"],
  techid: ["w3q", "w3u"],
};

/** The natives that have such a parameter by name but mean something else by it: order ids, or ids of the neutral
 *  structures' own (IssueNeutral…ById takes an item or unit to buy). */
const NOT_OBJECT_PARAMS = /^(?:Issue|BlzQueue)Neutral/;

const CALL_TOKENS = 600;

interface Tok { kind: "id" | "str" | "raw" | "p"; text: string; from: number }

/** The tokens of script text without comments. In JASS 'xxxx' is a rawcode; in Lua it is a string like "xxxx". */
function lex(text: string, lua: boolean): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) { i++; continue; }
    if (!lua && c === "/" && text[i + 1] === "/") { i = text.indexOf("\n", i); if (i < 0) break; continue; }
    if (!lua && c === "/" && text[i + 1] === "*") { const end = text.indexOf("*/", i + 2); if (end < 0) break; i = end + 2; continue; }
    if (lua && c === "-" && text[i + 1] === "-") {
      const long = /^--\[(=*)\[/.exec(text.slice(i, i + 40));
      if (long) { const end = text.indexOf(`]${long[1]}]`, i + long[0].length); if (end < 0) break; i = end + long[1].length + 2; continue; }
      i = text.indexOf("\n", i); if (i < 0) break; continue;
    }
    if (lua && c === "[" && /^\[=*\[/.test(text.slice(i, i + 40))) {
      const eq = /^\[(=*)\[/.exec(text.slice(i, i + 40))![1];
      const end = text.indexOf(`]${eq}]`, i + 2 + eq.length); if (end < 0) break; i = end + eq.length + 2; continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      // An unclosed quote ends at the line's end: the rest is read again from there.
      toks.push({ kind: c === "'" && !lua ? "raw" : "str", text: text.slice(i + 1, j), from: i });
      i = text[j] === c ? j + 1 : j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) { let j = i + 1; while (j < text.length && /\w/.test(text[j])) j++; toks.push({ kind: "id", text: text.slice(i, j), from: i }); i = j; continue; }
    if (/[0-9]/.test(c)) { let j = i + 1; while (j < text.length && /[\w.]/.test(text[j])) j++; toks.push({ kind: "p", text: "0", from: i }); i = j; continue; }
    toks.push({ kind: "p", text: c, from: i });
    i++;
  }
  return toks;
}

export interface ScriptCode { code: string; line: number; offset: number; call: string; param: string; kinds: string[] }

/** The rawcodes of `text` that are the whole argument of a native's object-id parameter and name nothing. `natives`: the
 *  game's functions (a function the text defines itself, or one that isn't known, isn't judged). Lua has the same API
 *  and writes the code as FourCC("hfoo"); JASS as 'hfoo' (FourCC('hfoo') too). */
export function badScriptCodes(text: string, lua: boolean, natives: ReadonlyMap<string, FunctionSig>, known: KnownIds): ScriptCode[] {
  const toks = lex(text, lua);
  const out: ScriptCode[] = [];
  for (let i = 0; i + 1 < toks.length; i++) {
    const t = toks[i];
    if (t.kind !== "id" || toks[i + 1].text !== "(" || toks[i + 1].kind !== "p") continue;
    if (i > 0 && toks[i - 1].kind === "id" && /^(?:function|takes)$/.test(toks[i - 1].text)) continue;
    const sig = natives.get(t.text);
    if (!sig?.native || NOT_OBJECT_PARAMS.test(t.text)) continue;
    // The arguments, split at the commas of this call's own level.
    const args: Tok[][] = [[]];
    let depth = 0, closed = false;
    // A call is short; one that isn't closed within the limit is left (an unclosed text would cost every call a look to its end).
    for (let j = i + 2; j < Math.min(toks.length, i + 2 + CALL_TOKENS); j++) {
      const k = toks[j];
      if (k.kind === "p" && (k.text === "(" || k.text === "[" || k.text === "{")) depth++;
      else if (k.kind === "p" && (k.text === ")" || k.text === "]" || k.text === "}")) { if (depth === 0) { closed = k.text === ")"; break; } depth--; }
      else if (k.kind === "p" && k.text === "," && depth === 0) { args.push([]); continue; }
      args[args.length - 1].push(k);
    }
    if (!closed) continue;
    args.forEach((a, n) => {
      const p = sig.params[n];
      const kinds = p && p.type === "integer" ? OBJECT_PARAMS[p.name.toLowerCase()] : undefined;
      if (!kinds) return;
      let lit: Tok | undefined;
      if (a.length === 1 && a[0].kind === "raw") lit = a[0];
      else if (a.length === 4 && a[0].kind === "id" && a[0].text === "FourCC" && a[1].text === "(" && (a[2].kind === "str" || a[2].kind === "raw") && a[3].text === ")") lit = a[2];
      if (!lit || !/^.{4}$/.test(lit.text) || /\\/.test(lit.text) || !unknownCode(known, kinds, lit.text)) return;
      const before = text.slice(0, lit.from);
      out.push({ code: lit.text, line: before.split("\n").length, offset: before.replace(/\r\n/g, "\n").length, call: t.text, param: p.name, kinds });
    });
  }
  return out;
}

export { kindsText };
