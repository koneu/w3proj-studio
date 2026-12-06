// The fast layer of the vJASS live check: a syntax check of the text being edited, in-process, without JassHelper.
//
// It tells what can be told from the text alone, and nothing it isn't sure of (a false error on valid vJASS is worse
// than a missed one; JassHelper's check, run on idle, tells the rest):
//   - structure: library/scope/struct/module/interface/method/function/globals/if/loop each closed by its own end word,
//     else/elseif inside an if, a method inside a struct, module or interface (interface methods have no body);
//   - the header lines: names, `initializer`, `requires`/`needs`/`uses` lists, `takes … returns …`, `then`;
//   - `//!` blocks (textmacro, zinc, novjass, inject) are skipped over, their content isn't vJASS to read here;
//   - plain JASS inside: top-level functions and globals blocks that use no vJASS syntax (member access, this,
//     hook …) go through the JASS checker's syntax pass (lib/jass/check syntaxJass); names aren't judged.

import { syntaxJass } from "../../lib/jass/check";

export interface VjassDiagnostic {
  /** From 1. */
  line: number;
  /** Offsets in the text: the line's code. */
  from: number;
  to: number;
  message: string;
  severity: "error";
}

/** The text with comments (and, in `code`, string and rawcode contents) replaced by spaces, offsets kept;
 *  `//!` lines by line index. */
interface Blanked { code: string; plain: string; directives: Map<number, string>; unclosedComment: number | null }

function blank(text: string): Blanked {
  const code: string[] = [], plain: string[] = [];
  const directives = new Map<number, string>();
  let line = 0, lineBlank = true, inBlock = false, blockLine = 0;
  const n = text.length;
  const both = (c: string) => { code.push(c); plain.push(c); };
  const space = (c: string) => { const s = c === "\n" || c === "\r" ? c : " "; code.push(s); plain.push(s); };
  for (let i = 0; i < n; i++) {
    const c = text[i];
    if (c === "\n") { line++; lineBlank = true; both(c); continue; }
    if (inBlock) {
      if (c === "*" && text[i + 1] === "/") { inBlock = false; space(c); space("/"); i++; } else space(c);
      continue;
    }
    if (c === "/" && text[i + 1] === "*") { inBlock = true; blockLine = line; space(c); space("*"); i++; lineBlank = false; continue; }
    if (c === "/" && text[i + 1] === "/") {
      let e = text.indexOf("\n", i);
      if (e < 0) e = n;
      if (lineBlank && text[i + 2] === "!") directives.set(line, text.slice(i + 3, e).replace(/\r$/, ""));
      for (let k = i; k < e; k++) space(text[k]);
      i = e - 1;
      continue;
    }
    if (c === '"' || c === "'") {
      // A string ends at its quote or the end of its line; a quote that never closes stays a lone character.
      let e = i + 1;
      while (e < n && text[e] !== c && text[e] !== "\n") e += text[e] === "\\" && c === '"' ? 2 : 1;
      if (e < n && text[e] === c) {
        code.push(c); plain.push(c);
        for (let k = i + 1; k < e; k++) { code.push(text[k] === "\n" || text[k] === "\r" ? text[k] : " "); plain.push(text[k]); }
        code.push(c); plain.push(c);
        i = e;
        lineBlank = false;
        continue;
      }
    }
    if (c !== " " && c !== "\t" && c !== "\r") lineBlank = false;
    both(c);
  }
  return { code: code.join(""), plain: plain.join(""), directives, unclosedComment: inBlock ? blockLine : null };
}

type Kind = "library" | "scope" | "struct" | "module" | "interface" | "method" | "function" | "globals" | "if" | "loop";
const CLOSER: Record<string, Kind> = {
  endlibrary: "library", endscope: "scope", endstruct: "struct", endmodule: "module", endinterface: "interface",
  endmethod: "method", endfunction: "function", endglobals: "globals", endif: "if", endloop: "loop",
};
const MODIFIER = /^(?:private|public|static|stub|constant|readonly|delegate|debug)\b\s*/;
const NAME = "[A-Za-z_]\\w*";
const BLOCK_DIRECTIVE: Record<string, string> = { textmacro: "endtextmacro", textmacro_once: "endtextmacro", zinc: "endzinc", novjass: "endnovjass", inject: "endinject" };
/** vJASS syntax a plain-JASS check would take for errors. */
const NOT_PLAIN = /[.$]|->|\barray\s+\w+\s*\[|\b(?:this|thistype|super|hook|implement|delegate|static|stub|module|struct|method|operator|inject)\b/;

/** What is wrong with a library or scope line (JassHelper takes the lists loosely: spaces or commas, a comma too many), or "". */
function headerProblem(s: string): string {
  const m = new RegExp(`^(\\w+)\\s+(${NAME})?(.*)$`).exec(s);
  if (!m?.[2]) return `Expected a ${m?.[1] === "scope" ? "scope" : "library"} name`;
  const rest = m[3].trim();
  if (!rest) return "";
  if (!/^[\w\s,]+$/.test(rest)) return `Unexpected "${rest.replace(/[\w\s,]+/, "").slice(0, 1) || rest}" in the ${m[1]} line`;
  const words = rest.split(/[\s,]+/).filter(Boolean);
  const keyword = /^(?:initializer|requires|needs|uses)$/;
  if (!keyword.test(words[0])) return `Unexpected "${words[0]}" in the ${m[1]} line (expected initializer <function>, or requires/needs/uses <libraries>)`;
  for (let k = 0; k < words.length; k++) {
    if (!keyword.test(words[k])) continue;
    const next = words[k + 1];
    if (next === undefined || keyword.test(next)) return `Expected ${words[k] === "initializer" ? "a function name" : "a library name"} after "${words[k]}"`;
    if (words[k] === "initializer" && next === "optional") return `Expected a function name after "initializer"`;
  }
  return "";
}

interface Open { kind: Kind; line: number; name: string; plain: boolean; /** Already told (not told again for never being closed). */ told?: boolean }

/** The syntax errors of a vJASS text, by line. A text without any is `[]`. */
export function checkVjassSyntax(text: string): VjassDiagnostic[] {
  const { code, plain, directives, unclosedComment } = blank(text);
  const lines = code.split("\n");
  // A line that has a block comment in it may go on in the next lines (JassHelper joins them): its end isn't judged.
  const original = text.split("\n");
  const joined = (n: number) => original[n].includes("/*");
  const starts: number[] = [];
  for (let i = 0, at = 0; i < lines.length; i++) { starts.push(at); at += lines[i].length + 1; }
  const out: VjassDiagnostic[] = [];
  const report = (line: number, message: string) => {
    const l = lines[line] ?? "";
    const lead = l.length - l.trimStart().length;
    out.push({ line: line + 1, from: starts[line] + lead, to: starts[line] + Math.max(lead + 1, l.replace(/\r$/, "").length), message, severity: "error" });
  };
  if (unclosedComment !== null) report(unclosedComment, "This /* comment is never closed with */");

  const stack: Open[] = [];
  /** Plain JASS candidates: [first line, last line] of top-level functions and globals blocks. */
  const plainRanges: [number, number][] = [];
  let skip: { end: string; line: number; what: string } | null = null;
  const topLevel = () => stack.every((s) => s.kind === "library" || s.kind === "scope" || s.kind === "if");
  const parent = () => { for (let k = stack.length - 1; k >= 0; k--) if (stack[k].kind !== "if") return stack[k]; return undefined; };

  for (let n = 0; n < lines.length; n++) {
    const directive = directives.get(n);
    if (directive !== undefined) {
      const word = /^\s*(\w+)/.exec(directive)?.[1]?.toLowerCase() ?? "";
      if (skip) {
        if (word === skip.end) skip = null;
        continue;
      }
      if (BLOCK_DIRECTIVE[word]) skip = { end: BLOCK_DIRECTIVE[word], line: n, what: word };
      else if (word === "endtextmacro" || word === "endzinc" || word === "endinject") report(n, `//! ${word} without its ${word.slice(3)}`);
      continue;
    }
    if (skip) continue;
    let s = lines[n].trim();
    if (!s) continue;
    // A module's body may open a block that another module closes (modules are put together): not followed inside.
    if (stack.some((o) => o.kind === "module") && !/^(?:(?:private|public)\s+)?endmodule\b/.test(s)) continue;
    for (let m = MODIFIER.exec(s); m && s.length > m[0].length; m = MODIFIER.exec(s)) s = s.slice(m[0].length);
    const head = /^[A-Za-z_]\w*/.exec(s)?.[0] ?? "";
    switch (head) {
      case "library": case "library_once": case "scope": {
        const problem = joined(n) ? "" : headerProblem(s);
        if (problem) report(n, problem);
        const par = parent();
        if (par && par.kind !== "library" && par.kind !== "scope") report(n, `A ${head} can't be inside the ${par.kind} on line ${par.line + 1}`);
        stack.push({ kind: head === "scope" ? "scope" : "library", line: n, name: /^\w+\s+(\w+)/.exec(s)?.[1] ?? "", plain: true });
        break;
      }
      case "struct": case "module": case "interface": {
        const m = new RegExp(`^${head}\\s+(${NAME})\\b(.*)$`).exec(s);
        if (!m) { if (!/^interface\s*[=(]/.test(s)) { report(n, `Expected a ${head} name`); stack.push({ kind: head, line: n, name: "", plain: false, told: true }); } break; }
        if (!/^[\w\s,[\]]*$/.test(m[2])) report(n, `Unexpected "${m[2].trim().split(/\s+/)[0]}" in the ${head} line`);
        stack.push({ kind: head, line: n, name: m[1], plain: false });
        break;
      }
      case "method": {
        if ((!/\btakes\b/.test(s) || !/\breturns\b/.test(s)) && !joined(n)) report(n, `A method needs "takes … returns …"`);
        const par = parent();
        if (!par || (par.kind !== "struct" && par.kind !== "module" && par.kind !== "interface")) {
          report(n, "A method belongs inside a struct, module or interface");
          stack.push({ kind: "method", line: n, name: "", plain: false, told: true });
        } else if (par.kind !== "interface") stack.push({ kind: "method", line: n, name: "", plain: false });
        break;
      }
      case "function": {
        if (/^function\s+interface\b/.test(s)) break;
        let bad = false;
        if ((!new RegExp(`^function\\s+${NAME}\\s+takes\\b`).test(s) || !/\breturns\b/.test(s)) && !joined(n)) { bad = true; report(n, `Expected "function <name> takes … returns …"`); }
        const par = parent();
        if (par && (par.kind === "function" || par.kind === "method")) {
          report(n, `The ${par.kind} on line ${par.line + 1} isn't closed with end${par.kind} before this function`);
          while (stack.length && stack[stack.length - 1] !== par) stack.pop();
          stack.pop();
        }
        stack.push({ kind: "function", line: n, name: /^function\s+(\w+)/.exec(s)?.[1] ?? "", plain: topLevel() && !bad });
        break;
      }
      case "globals": stack.push({ kind: "globals", line: n, name: "", plain: topLevel() }); break;
      case "loop": stack.push({ kind: "loop", line: n, name: "", plain: false }); break;
      case "if":
        if (!/\bthen\b\s*$/.test(s) && !joined(n)) report(n, `Expected "then" at the end of the if line`);
        stack.push({ kind: "if", line: n, name: "", plain: false });
        break;
      case "elseif":
        if (!/\bthen\b\s*$/.test(s) && !joined(n)) report(n, `Expected "then" at the end of the elseif line`);
        if (parentIs(stack, "if") === false) report(n, "elseif without an if");
        break;
      case "else":
        if (parentIs(stack, "if") === false) report(n, "else without an if");
        break;
      default: {
        const kind = CLOSER[head];
        if (!kind) break;
        let at = stack.length - 1;
        while (at >= 0 && stack[at].kind !== kind) at--;
        if (at < 0) { report(n, `${head} without a ${kind}`); break; }
        if (at < stack.length - 1) {
          const inner = stack[stack.length - 1];
          report(n, `${head} found, but the ${inner.kind}${inner.name ? ` ${inner.name}` : ""} on line ${inner.line + 1} isn't closed`);
        }
        const closed = stack[at];
        const clean = at === stack.length - 1;
        stack.length = at;
        if (clean && closed.plain && (kind === "function" || kind === "globals")) plainRanges.push([closed.line, n]);
      }
    }
  }
  if (skip && skip.what !== "novjass") report(skip.line, `//! ${skip.what} is never closed with //! ${skip.end}`);
  for (const open of stack) if (!open.told) report(open.line, `The ${open.kind}${open.name ? ` ${open.name}` : ""} is never closed (missing end${open.kind})`);

  const told = new Set(out.map((d) => d.line));
  // A function with a structure error in it is left to that error: the JASS checker would only tell what follows from it.
  const toldSorted = [...told].sort((a, b) => a - b);
  const clean = plainRanges.filter(([first, last]) => {
    // Any told line l with first <= l - 1 <= last: the first told line from first + 1 on, looked up by bisection.
    let lo = 0, hi = toldSorted.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (toldSorted[mid] < first + 1) lo = mid + 1; else hi = mid; }
    return !(lo < toldSorted.length && toldSorted[lo] - 1 <= last);
  });
  out.push(...plainErrors(text, plain, code, lines, starts, clean).filter((d) => !told.has(d.line)));
  return out.sort((a, b) => a.line - b.line);
}

/** The 0-based line an offset is on, `starts` being the offsets the lines begin at (bisection). */
export function lineAtOffset(starts: readonly number[], offset: number): number {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; }
  return lo;
}

const parentIs = (stack: Open[], kind: Kind) => stack.length > 0 && stack[stack.length - 1].kind === kind;

/** The plain-JASS pieces (top-level functions and globals without vJASS syntax) through the JASS checker's syntax pass,
 *  as a text of the same length and lines with everything else blanked. */
function plainErrors(text: string, plain: string, code: string, lines: string[], starts: number[], ranges: [number, number][]): VjassDiagnostic[] {
  if (!ranges.length) return [];
  const proj = plain.replace(/[^\r\n]/g, " ").split("");
  let any = false;
  for (const [first, last] of ranges) {
    const from = starts[first], to = starts[last] + lines[last].length;
    const body = code.slice(from, to).replace(/\d+\.\d*|\.\d+/g, "0");
    if (NOT_PLAIN.test(body)) continue;
    any = true;
    let piece = plain.slice(from, to);
    // The words only vJASS knows before a declaration or statement.
    piece = piece.replace(/^([ \t]*)((?:(?:private|public|debug|constant)[ \t]+)+)(?=\S)/gm, (_, a: string, b: string) => a + " ".repeat(b.length));
    for (let k = 0; k < piece.length; k++) proj[from + k] = piece[k];
  }
  if (!any) return [];
  const diags = syntaxJass(proj.join(""));
  const out: VjassDiagnostic[] = [];
  for (const d of diags) {
    if (d.severity !== "error") continue;
    const line = lineAtOffset(starts, d.from);
    const lead = lines[line].length - lines[line].trimStart().length;
    out.push({ line: line + 1, from: starts[line] + lead, to: starts[line] + Math.max(lead + 1, lines[line].replace(/\r$/, "").length), message: d.message, severity: "error" });
  }
  return out;
}
