// Handles a script function makes and never removes (JASS and Lua): a location, unit group, player group, special
// effect, lightning or timer that stays in memory for the rest of the game. Found by looking at one function at a
// time and only where it can be followed all the way:
//   - the result goes straight into a game function that only reads it (GetLocationX(GetUnitLoc(u))), or is dropped
//     (`call CreateGroup()`), or is kept in a local that the function only reads, compares and assigns;
//   - and nothing in the function removes it (RemoveLocation, DestroyGroup, …).
// A value that escapes in a way this can't follow is left alone: returned, stored in a global, array, field or
// hashtable, handed to a function of the map's own (it may remove it), a nested function that may capture it. A
// function that sets bj_wantDestroyGroup is left alone for groups.

type HandleType = "location" | "group" | "force" | "effect" | "lightning" | "timer";

/** The game's functions that make a new handle every call, by the type they make (a short list on purpose: a
 *  function that returns a handle it didn't make, GetLastCreatedGroup or StartTimerBJ, must never be on it), and the
 *  function that removes it. */
const MAKERS: Record<HandleType, { remove: string; makers: string[] }> = {
  location: {
    remove: "RemoveLocation",
    makers: ["Location", "GetUnitLoc", "GetItemLoc", "GetDestructableLoc", "GetOrderPointLoc", "GetSpellTargetLoc", "GetStartLocationLoc", "GetPlayerStartLocationLoc", "GetUnitRallyPoint",
      "GetRectCenter", "GetRandomLocInRect", "OffsetLocation", "PolarProjectionBJ", "GetCameraEyePositionLoc", "GetCameraTargetPositionLoc", "CameraSetupGetDestPositionLoc"],
  },
  group: {
    remove: "DestroyGroup",
    makers: ["CreateGroup", "GetUnitsInRectAll", "GetUnitsInRectOfPlayer", "GetUnitsInRectMatching", "GetUnitsInRangeOfLocAll", "GetUnitsInRangeOfLocMatching", "GetUnitsOfPlayerAll",
      "GetUnitsOfPlayerAndTypeId", "GetUnitsOfPlayerMatching", "GetUnitsOfTypeIdAll", "GetUnitsSelectedAll", "GetRandomSubGroup"],
  },
  force: { remove: "DestroyForce", makers: ["CreateForce", "GetForceOfPlayer", "GetPlayersByMapControl", "GetPlayersMatching", "GetPlayersAllies", "GetPlayersEnemies"] },
  effect: { remove: "DestroyEffect", makers: ["AddSpecialEffect", "AddSpecialEffectLoc", "AddSpecialEffectTarget", "AddSpellEffect", "AddSpellEffectLoc", "AddSpellEffectById", "AddSpellEffectByIdLoc", "AddSpellEffectTarget", "AddSpellEffectTargetById"] },
  lightning: { remove: "DestroyLightning", makers: ["AddLightning", "AddLightningEx"] },
  timer: { remove: "DestroyTimer", makers: ["CreateTimer"] },
};

const MAKER = new Map<string, HandleType>();
const REMOVERS = new Set<string>();
for (const [type, { remove, makers }] of Object.entries(MAKERS) as [HandleType, (typeof MAKERS)[HandleType]][]) {
  REMOVERS.add(remove);
  for (const m of makers) MAKER.set(m, type);
}
// Other ways out of the handle, all of them a removal for this lint.
for (const r of ["RemoveLocation", "DestroyGroup", "DestroyForce", "DestroyEffect", "DestroyLightning", "DestroyTimer", "DestroyEffectBJ", "RemoveEffectBJ", "DestroyLightningBJ", "DestroyTimerDialog"]) REMOVERS.add(r);

/** Game functions that keep what they are given (a hashtable, a cache): handing a handle to one is an escape. */
const KEEPS = /^(?:Save|BlzSave|Store|Set.*(?:Handle|Table)|Flush)|Hashtable|GameCache|Cache/i;
/** What may be done to a timer without it leaving the function (TimerStart is no such thing: its callback removes it). */
const TIMER_READS = /^(?:Pause|Resume)Timer$|^TimerGet/;

export interface ScriptLeak {
  /** The function (or method) the handle is made in. */
  fn: string;
  /** The made handle's type, the function that made it and the one that would remove it. */
  type: HandleType;
  made: string;
  remove: string;
  /** Where the making call is: line (from 1) and character offset (a CRLF counts one) in the text. */
  line: number;
  offset: number;
  /** How it is left: kept in a local, passed straight to a game function, or dropped. */
  how: "local" | "argument" | "dropped";
  /** The local that holds it (how = "local"). */
  variable?: string;
}

interface Tok { k: "id" | "str" | "num" | "op"; s: string; line: number; from: number }

const KEYWORDS = new Set(["if", "elseif", "while", "until", "and", "or", "not", "return", "set", "call", "then", "loop", "exitwhen", "local", "function", "for", "in", "do", "else", "debug", "takes", "returns", "repeat", "type", "extends", "array"]);
const TWO = new Set(["==", "!=", "~=", "<=", ">=", ".."]);

/** The tokens of script text without comments (a JASS rawcode is a string token). */
function lex(text: string, lua: boolean): Tok[] {
  const out: Tok[] = [];
  let i = 0, line = 1;
  const eatTo = (end: number) => { for (let k = i; k < end && k < text.length; k++) if (text[k] === "\n") line++; i = end; };
  while (i < text.length) {
    const c = text[i];
    if (c === "\n") { line++; i++; continue; }
    if (c === " " || c === "\t" || c === "\r") { i++; continue; }
    if (!lua && c === "/" && text[i + 1] === "/") { const e = text.indexOf("\n", i); i = e < 0 ? text.length : e; continue; }
    if (!lua && c === "/" && text[i + 1] === "*") { const e = text.indexOf("*/", i + 2); eatTo(e < 0 ? text.length : e + 2); continue; }
    if (lua && c === "-" && text[i + 1] === "-") {
      const long = /^--\[(=*)\[/.exec(text.slice(i, i + 40));
      if (long) { const e = text.indexOf(`]${long[1]}]`, i + long[0].length); eatTo(e < 0 ? text.length : e + long[1].length + 2); continue; }
      const e = text.indexOf("\n", i); i = e < 0 ? text.length : e; continue;
    }
    if (lua && c === "[" && /^\[=*\[/.test(text.slice(i, i + 40))) {
      const eq = /^\[(=*)\[/.exec(text.slice(i, i + 40))![1];
      const from = i, start = line, e = text.indexOf(`]${eq}]`, i + 2 + eq.length);
      eatTo(e < 0 ? text.length : e + eq.length + 2);
      out.push({ k: "str", s: "", line: start, from });
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c && text[j] !== "\n") j += text[j] === "\\" && text[j + 1] !== "\n" ? 2 : 1;
      out.push({ k: "str", s: text.slice(i + 1, j), line, from: i });
      i = text[j] === c ? j + 1 : j;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) { let j = i + 1; while (j < text.length && /\w/.test(text[j])) j++; out.push({ k: "id", s: text.slice(i, j), line, from: i }); i = j; continue; }
    if (/[0-9]/.test(c)) { let j = i + 1; while (j < text.length && /[\w.]/.test(text[j])) j++; out.push({ k: "num", s: text.slice(i, j), line, from: i }); i = j; continue; }
    const two = text.slice(i, i + 2);
    if (TWO.has(two)) { out.push({ k: "op", s: two, line, from: i }); i += 2; continue; }
    out.push({ k: "op", s: c, line, from: i });
    i++;
  }
  return out;
}

interface Fn { name: string; from: number; to: number; nested: boolean }

/** The functions (token ranges of their bodies). JASS: `function Name takes … endfunction`, also `method`. Lua: every
 *  `function … end`; one with another function inside is `nested` (a closure may capture its locals). */
function functionsOf(toks: Tok[], lua: boolean): Fn[] {
  const out: Fn[] = [];
  if (!lua) {
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.k !== "id" || (t.s !== "function" && t.s !== "method")) continue;
      const name = toks[i + 1], takes = toks[i + 2];
      if (!name || name.k !== "id" || !takes || takes.k !== "id" || (takes.s !== "takes" && !(t.s === "method" && takes.s === "operator"))) continue;
      const end = t.s === "function" ? "endfunction" : "endmethod";
      let j = i + 3;
      // The header ends with its line.
      while (j < toks.length && toks[j].line === t.line) j++;
      const from = j;
      while (j < toks.length && !(toks[j].k === "id" && toks[j].s === end)) j++;
      out.push({ name: name.s, from, to: j, nested: false });
      i = j;
    }
    return out;
  }
  const stack: { fn: boolean; name: string; from: number; nested: boolean }[] = [];
  let header = false;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k !== "id") continue;
    if (t.s === "for" || t.s === "while") header = true;
    else if (t.s === "do") { if (header) header = false; else stack.push({ fn: false, name: "", from: i, nested: false }); }
    else if (t.s === "function") {
      for (const e of stack) if (e.fn) e.nested = true;
      let name = "(anonymous)";
      const n = toks[i + 1];
      if (n?.k === "id") { name = n.s; let j = i + 2; while ((toks[j]?.s === "." || toks[j]?.s === ":") && toks[j + 1]?.k === "id") { name += toks[j].s + toks[j + 1].s; j += 2; } }
      else if (toks[i - 1]?.s === "=" && toks[i - 2]?.k === "id") name = toks[i - 2].s;
      stack.push({ fn: true, name, from: i + 1, nested: false });
    } else if (t.s === "if" || t.s === "repeat") stack.push({ fn: false, name: "", from: i, nested: false });
    else if (t.s === "end" || t.s === "until") {
      const e = stack.pop();
      if (e?.fn) out.push({ name: e.name, from: e.from, to: i, nested: e.nested });
    }
  }
  return out;
}

/** The handle leaks of `text`. `lua`: Lua, else JASS. `isGame`: whether a name is a function of the game (common.j,
 *  Blizzard.j; the Lua API has the same names): a call to any other function is taken to maybe keep or remove what
 *  it is given. */
export function scriptLeaks(text: string, lua: boolean, isGame: (name: string) => boolean): ScriptLeak[] {
  const toks = lex(text, lua);
  const out: ScriptLeak[] = [];
  for (const fn of functionsOf(toks, lua)) {
    if (fn.nested) continue;
    const body = toks.slice(fn.from, fn.to);
    // Does not sort out which group a bj_wantDestroyGroup is for: a function that sets it is left alone for groups.
    const wantsGroupDestroyed = body.some((t) => t.k === "id" && t.s === "bj_wantDestroyGroup");
    // The call each token is an argument of: its name (null: a bracket that isn't a call, "?": a call that isn't a plain function).
    const callee: (string | null | undefined)[] = new Array(body.length);
    const close = new Map<number, number>();
    const stack: { open: number; name: string | null }[] = [];
    body.forEach((t, i) => {
      callee[i] = stack.length ? stack[stack.length - 1].name : undefined;
      if (t.k !== "op") return;
      if (t.s === "(" || t.s === "[" || t.s === "{") {
        let name: string | null = null;
        const p = body[i - 1];
        if (t.s === "(" && p?.k === "id" && !KEYWORDS.has(p.s)) {
          const before = body[i - 2];
          name = before && (before.s === "." || before.s === ":") ? "?" : p.s;
        }
        stack.push({ open: i, name });
      } else if (t.s === ")" || t.s === "]" || t.s === "}") {
        const e = stack.pop();
        if (e) close.set(e.open, i);
      }
    });
    const localNames = new Set<string>();
    body.forEach((t, i) => {
      if (t.k !== "id" || t.s !== "local") return;
      if (lua) { for (let j = i + 1; body[j]?.k === "id"; j += 2) { localNames.add(body[j].s); if (body[j + 1]?.s !== ",") break; } }
      else if (body[i + 1]?.k === "id" && body[i + 2]?.k === "id") localNames.add(body[i + 2].s === "array" ? body[i + 3]?.s ?? "" : body[i + 2].s);
    });
    const endsStatement = (j: number) => {
      const next = body[j + 1];
      if (!next) return true;
      if (!lua) return next.line !== body[j].line;
      return (next.k === "id" && next.s !== "and" && next.s !== "or") || next.s === ";";
    };
    // What the function does with a local: removes it (or lets it go where it can't be followed), or only reads it.
    const handled = (name: string, type: HandleType): boolean => {
      for (let k = 0; k < body.length; k++) {
        const t = body[k];
        if (t.k !== "id" || t.s !== name) continue;
        const prev = body[k - 1], next = body[k + 1];
        if (prev && (prev.s === "." || prev.s === ":")) continue;
        // A declaration, or the target of an assignment.
        if (prev?.s === "local" || (!lua && body[k - 2]?.s === "local") || (next?.k === "op" && next.s === "=")) continue;
        // `local a, b` in Lua, `local type array x` in JASS.
        if (lua && prev?.s === "," && body[k - 2]?.k === "id") continue;
        if (["==", "!=", "~="].includes(prev?.s ?? "") || ["==", "!=", "~="].includes(next?.s ?? "")) continue;
        const c = callee[k];
        if (typeof c === "string" && c !== "?") {
          if (REMOVERS.has(c)) return true;
          if (isGame(c) && !KEEPS.test(c) && (type !== "timer" || TIMER_READS.test(c))) continue;
        }
        return true;
      }
      return false;
    };
    for (let i = 0; i < body.length; i++) {
      const t = body[i];
      const type = t.k === "id" && body[i + 1]?.s === "(" ? MAKER.get(t.s) : undefined;
      const prev = body[i - 1];
      if (!type || (prev && (prev.s === "." || prev.s === ":" || prev.s === "function"))) continue;
      if (type === "group" && wantsGroupDestroyed) continue;
      const closing = close.get(i + 1);
      if (closing === undefined) continue;
      const leak = (how: ScriptLeak["how"], variable?: string) => {
        const before = text.slice(0, t.from);
        out.push({ fn: fn.name, type, made: t.s, remove: MAKERS[type].remove, line: t.line, offset: before.replace(/\r\n/g, "\n").length, how, ...(variable ? { variable } : {}) });
      };
      const inside = callee[i];
      if (typeof inside === "string") {
        // An argument of a game function that only reads it. A removing call, a function of the map's own and a
        // method may keep or remove it.
        if (inside !== "?" && !REMOVERS.has(inside) && isGame(inside) && !KEEPS.test(inside) && (type !== "timer" || TIMER_READS.test(inside))) leak("argument");
        continue;
      }
      if (inside === null) continue;
      if (!lua && prev?.s === "call") {
        // A permanent effect with no handle to remove is what some maps want.
        if (type !== "effect" && endsStatement(closing)) leak("dropped");
        continue;
      }
      if (prev?.s !== "=" || !endsStatement(closing)) continue;
      const target = body[i - 2], before = body[i - 3];
      if (target?.k !== "id" || !localNames.has(target.s)) continue;
      // `set x = …`, `local t x = …` (JASS), `local x = …` or `x = …` (Lua): a plain name, not a field or an element.
      if (before && (before.s === "." || before.s === ":")) continue;
      if (!handled(target.s, type)) leak("local", target.s);
    }
  }
  return out;
}
