// Name help for Lua map scripts: where the cursor is, and what a text declares. The game's natives
// and Blizzard.j functions are the same ones JASS has (see jass/env), so only Lua's own side is here.

import type { CodeSpot } from "../jass/callsite";
import type { JassEnv } from "../jass/check";
import { jassSymbols, type JassSymbol } from "../jass/env";
import { LUA_STANDARD } from "./check";

/** Looks back at most this far for the call. */
const WINDOW = 4000;

/** The cursor in Lua text: strings use either quote, and a string given to FourCC is a rawcode. */
export function luaSpot(text: string, pos: number): CodeSpot & { quote?: string } {
  let start = Math.max(0, pos - WINDOW);
  if (start > 0) start = text.indexOf("\n", start) + 1 || pos;
  const stack: { name: string | null; argIndex: number }[] = [];
  let lastIdent: string | null = null;
  const none = { inString: false, inRawcode: false, prefix: "", from: pos };
  let i = start;
  while (i < pos) {
    const c = text[i];
    if (c === "-" && text[i + 1] === "-") {
      const long = /^--\[(=*)\[/.exec(text.slice(i, i + 40));
      const end = long ? text.indexOf(`]${long[1]}]`, i) : text.indexOf("\n", i);
      if (end < 0 || end >= pos) return none; // the cursor is in a comment
      i = end + (long ? long[1].length + 2 : 1);
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < pos && text[j] !== c && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      if (j >= pos) {
        const rawcode = stack[stack.length - 1]?.name === "FourCC";
        // A rawcode is an argument of the call around FourCC: that says which kind of object.
        const top = stack[stack.length - (rawcode ? 2 : 1)];
        return { inString: !rawcode, inRawcode: rawcode, prefix: text.slice(i + 1, pos).replace(/\\(.)/g, "$1"), from: i + 1, quote: c,
          call: top?.name ? { name: top.name, argIndex: top.argIndex } : undefined };
      }
      i = j + 1;
      lastIdent = null;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < pos && /[\w.:]/.test(text[j])) j++;
      lastIdent = text.slice(i, j);
      i = j;
      continue;
    }
    if (c === "(") stack.push({ name: lastIdent, argIndex: 0 });
    else if (c === ")") stack.pop();
    else if (c === "," && stack.length) stack[stack.length - 1].argIndex++;
    if (!/\s/.test(c)) lastIdent = null;
    i++;
  }
  const word = /\w*$/.exec(text.slice(start, pos))?.[0] ?? "";
  const top = stack[stack.length - 1];
  return { inString: false, inRawcode: false, prefix: word, from: pos - word.length, call: top?.name ? { name: top.name, argIndex: top.argIndex } : undefined };
}

const KEYWORDS = ["and", "break", "do", "else", "elseif", "end", "false", "for", "function", "goto", "if", "in", "local", "nil", "not", "or", "repeat", "return", "then", "true", "until", "while"];
/** Lua's own globals that map scripts can use (the checker knows them too). */
const STANDARD = LUA_STANDARD;
/** Lua 5.3's standard libraries: their members (offered after `math.`). */
const LIBRARIES: Record<string, string[]> = {
  math: ["abs", "ceil", "cos", "deg", "exp", "floor", "fmod", "huge", "log", "max", "maxinteger", "min", "mininteger", "modf", "pi", "rad", "random",
    "randomseed", "sin", "sqrt", "tan", "tointeger", "type", "ult", "acos", "asin", "atan"],
  string: ["byte", "char", "dump", "find", "format", "gmatch", "gsub", "len", "lower", "match", "pack", "packsize", "rep", "reverse", "sub", "unpack", "upper"],
  table: ["concat", "insert", "move", "pack", "remove", "sort", "unpack"],
  os: ["clock", "date", "difftime", "time"],
  io: ["close", "flush", "input", "lines", "open", "output", "read", "stderr", "stdin", "stdout", "tmpfile", "type", "write"],
  coroutine: ["create", "isyieldable", "resume", "running", "status", "wrap", "yield"],
  utf8: ["char", "charpattern", "codepoint", "codes", "len", "offset"],
};
const VALUES = new Set(["math.huge", "math.maxinteger", "math.mininteger", "math.pi", "io.stderr", "io.stdin", "io.stdout", "utf8.charpattern"]);
/** Warcraft III's Lua leaves io out (the game's sandbox): offered, but said so. */
const NOT_IN_GAME = new Set(["io"]);

/** Where a function ends: the first `end` at its own indentation after its header (or on the header's line
 *  when it closes there). `ends` maps an indentation to the positions of the `end`s at it, ascending. */
function closeOf(code: string, ends: Map<string, number[]>, indent: string, from: number): number {
  const eol = code.indexOf("\n", from);
  const line = code.slice(from, eol < 0 ? code.length : eol);
  const same = /\bend\b/.exec(line);
  if (same) return from + same.index + 3;
  const list = ends.get(indent);
  if (!list) return code.length;
  let lo = 0, hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] < from) lo = mid + 1; else hi = mid; }
  return lo < list.length ? list[lo] + 3 : code.length;
}

/** What a text declares: functions, with their parameters inside them, locals and globals. Table fields carry
 *  the scope of the local table they belong to; `self` inside a method stands for the method's table. */
export function luaDeclarations(text: string): JassSymbol[] {
  const out: JassSymbol[] = [];
  const seen = new Set<string>();
  const add = (s: JassSymbol) => { const key = `${s.name}@${s.scope?.[0] ?? ""}`; if (!seen.has(key)) { seen.add(key); out.push(s); } };
  // Comments and strings don't declare anything: blanked, keeping every offset.
  const code = text.replace(/--\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, (m) => m.replace(/[^\n]/g, " "));
  const ends = new Map<string, number[]>();
  for (const m of code.matchAll(/^([ \t]*)end\b/gm)) { const l = ends.get(m[1]); if (l) l.push(m.index + m[1].length); else ends.set(m[1], [m.index + m[1].length]); }
  // Every function, named or not: its range, parameters and (for a method) its table.
  interface Fn { from: number; to: number; params: string[]; owner?: string; parent?: Fn }
  const fns: Fn[] = [];
  const paramsOf = (list: string) => list.split(",").map((x) => x.trim()).filter((x) => /^[A-Za-z_]\w*$/.test(x));
  const declare = (fn: Fn) => {
    fns.push(fn);
    const scope: [number, number] = [fn.from, fn.to];
    for (const p of fn.params) add({ name: p, kind: "param", detail: p === "self" && fn.owner ? `parameter self (method of ${fn.owner})` : `parameter ${p}`, scope });
  };
  for (const m of code.matchAll(/^([ \t]*)(local[ \t]+)?function[ \t]+([\w.:]+)[ \t]*\(([^)]*)\)/gm)) {
    const name = m[3];
    add({ name, kind: "function", detail: `function ${name}(${m[4].trim()})`, at: m.index + m[0].indexOf(name) });
    const params = paramsOf(m[4]);
    const fn: Fn = { from: m.index, to: closeOf(code, ends, m[1], m.index + m[0].length), params };
    const colon = name.lastIndexOf(":");
    if (colon > 0) { fn.owner = name.slice(0, colon); fn.params = ["self", ...params]; }
    else if (name.includes(".") && params[0] === "self") fn.owner = name.slice(0, name.lastIndexOf("."));
    declare(fn);
  }
  // Anonymous functions: `T.m = function(self) ... end` is a method of T.
  for (const m of code.matchAll(/(?:([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+)[ \t]*=[ \t]*)?\bfunction[ \t]*\(([^)]*)\)/g)) {
    const params = paramsOf(m[2]);
    const lineStart = code.lastIndexOf("\n", m.index) + 1;
    const indent = /^[ \t]*/.exec(code.slice(lineStart, m.index))![0];
    const fn: Fn = { from: m.index, to: closeOf(code, ends, indent, m.index + m[0].length), params };
    if (m[1] && params[0] === "self") fn.owner = m[1].slice(0, m[1].lastIndexOf("."));
    declare(fn);
  }
  fns.sort((x, y) => x.from - y.from);
  const open: Fn[] = [];
  for (const f of fns) {
    while (open.length && open[open.length - 1].to < f.from) open.pop();
    f.parent = open[open.length - 1];
    open.push(f);
  }
  // The innermost function around an offset (ascending offsets, a stack of open ones).
  const stack: Fn[] = [];
  let next = 0;
  const innermost = (pos: number): Fn | undefined => {
    while (next < fns.length && fns[next].from <= pos) stack.push(fns[next++]);
    while (stack.length && stack[stack.length - 1].to < pos) stack.pop();
    return stack[stack.length - 1];
  };
  // Locals by name, with the function they sit in (none: the file's top level).
  const localsOf = new Map<string, { at: number; fn?: Fn }[]>();
  const localAt: { name: string; at: number }[] = [];
  for (const m of code.matchAll(/^[ \t]*local[ \t]+(?!function\b)([A-Za-z_][\w \t,]*)/gm)) {
    let at = m.index + m[0].indexOf(m[1]);
    for (const name of m[1].split(",")) {
      const n = name.trim();
      if (/^[A-Za-z_]\w*$/.test(n)) { const pos = at + name.indexOf(n); add({ name: n, kind: "local", detail: `local ${n}`, at: pos }); localAt.push({ name: n, at: pos }); }
      at += name.length + 1;
    }
  }
  for (const l of localAt) { const fn = innermost(l.at); const list = localsOf.get(l.name); const e = { at: l.at, fn }; if (list) list.push(e); else localsOf.set(l.name, [e]); }
  stack.length = 0; next = 0;
  for (const m of code.matchAll(/^([A-Za-z_]\w*)[ \t]*=[^=]/gm)) add({ name: m[1], kind: "global", detail: `global ${m[1]}`, at: m.index });
  // Table fields: `t.x = 1`, `a.b.c = 2` (also indented, e.g. `self.x = 1` in a function). A field a function
  // declaration already named keeps that declaration.
  for (const m of code.matchAll(/^[ \t]*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+)[ \t]*=[^=]/gm)) {
    const at = m.index + m[0].indexOf(m[1]);
    const dot = m[1].indexOf(".");
    const root = m[1].slice(0, dot);
    const fn = innermost(at);
    // The root is a parameter of an enclosing function, or a local declared in one: the field lives there only.
    let scope: [number, number] | undefined;
    let owner: string | undefined;
    for (let f: Fn | undefined = fn; f; f = f.parent) {
      if (f.params.includes(root)) { scope = [f.from, f.to]; owner = root === "self" ? f.owner : undefined; break; }
      const hit = localsOf.get(root)?.some((l) => l.fn === f && l.at < at);
      if (hit) { scope = [f.from, f.to]; break; }
    }
    if (owner) add({ name: `${owner}${m[1].slice(dot)}`, kind: "global", detail: `field ${owner}${m[1].slice(dot)}`, at });
    else add({ name: m[1], kind: "global", detail: `field ${m[1]}`, at, ...(scope ? { scope } : {}) });
  }
  return out;
}

/** `self` (or `self.a`) inside a method stands for the method's table: the base with that table's name, as
 *  the symbols visible there say; the base itself elsewhere. */
export function luaResolveSelf(visibleSymbols: { name: string; kind: string; detail: string }[], base: string): string {
  if (base !== "self" && !base.startsWith("self.")) return base;
  const owner = visibleSymbols.find((s) => s.name === "self" && s.kind === "param")?.detail.match(/method of (\S+)\)/)?.[1];
  return owner ? owner + base.slice(4) : base;
}

/** The dotted name under `pos` in Lua text, up to the end of the part the cursor is on: `math.floor` for a
 *  cursor in "floor" (and `math` for one in "math"); `obj:run` too. Null if no name is there. */
export function luaDottedAt(text: string, pos: number): { from: number; to: number; text: string } | null {
  let to = pos;
  while (to < text.length && /\w/.test(text[to])) to++;
  let from = pos;
  while (from > 0 && /\w/.test(text[from - 1])) from--;
  if (from === to || /\d/.test(text[from])) return null;
  // Take the parts before it: `a.b.` and `a:`, each a plain name (not after a number or `..`).
  for (;;) {
    const sep = text[from - 1];
    if ((sep !== "." && sep !== ":") || text[from - 2] === "." ) break;
    let start = from - 1;
    while (start > 0 && /\w/.test(text[start - 1])) start--;
    if (start === from - 1 || /\d/.test(text[start])) break;
    from = start;
  }
  return { from, to, text: text.slice(from, to) };
}

/** Everything a Lua script can name: its own, Lua's, and the game's functions and constants. */
export function luaSymbols(env: JassEnv, text: string): JassSymbol[] {
  const game = jassSymbols(env, "").filter((s) => s.kind === "function" || s.kind === "native" || s.kind === "global" || s.kind === "constant");
  return [...luaDeclarations(text),
    ...KEYWORDS.map((name): JassSymbol => ({ name, kind: "keyword", detail: "Lua keyword" })),
    ...STANDARD.map((name): JassSymbol => ({ name, kind: "function", detail: name === "FourCC" ? "FourCC(rawcode) → the id of 'hfoo' as a number" : `Lua: ${name}${NOT_IN_GAME.has(name) ? " (not in Warcraft III's Lua)" : ""}` })),
    ...Object.entries(LIBRARIES).flatMap(([lib, members]) => members.map((m): JassSymbol => {
      const name = `${lib}.${m}`;
      return { name, kind: VALUES.has(name) ? "constant" : "function", detail: `Lua: ${name}${NOT_IN_GAME.has(lib) ? " (not in Warcraft III's Lua)" : ""}` };
    })),
    ...game];
}

/** The table a member is being typed of: "math" in `x = math.fl` (also `a.b.c`, and `obj:` for methods); null elsewhere. */
export function luaMemberBase(before: string): string | null {
  const m = /(?:^|[^\w.:])([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)[.:]\w*$/.exec(before);
  return m ? m[1] : null;
}

/** The members of `base` among `symbols` (dotted names: "math.floor", a text's "M.run" or "M:new"), by
 *  their next part; a deeper name ("M.a.b") gives its table ("a") once. */
export function luaMembers<S extends { name: string }>(symbols: S[], base: string): { name: string; symbol: S; table: boolean }[] {
  const out = new Map<string, { name: string; symbol: S; table: boolean }>();
  for (const s of symbols) {
    if (s.name.length <= base.length + 1 || !s.name.startsWith(base) || (s.name[base.length] !== "." && s.name[base.length] !== ":")) continue;
    const rest = s.name.slice(base.length + 1);
    const part = /^\w+/.exec(rest)?.[0];
    if (!part) continue;
    const table = part.length < rest.length;
    const had = out.get(part);
    if (!had || (had.table && !table)) out.set(part, { name: part, symbol: s, table });
  }
  return [...out.values()];
}
