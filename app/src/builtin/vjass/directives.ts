// The //! directives that make JassHelper read files or start programs on the user's computer. A map's script is
// somebody else's: in a folder the user doesn't trust (Workspace Trust) a script with one isn't given to JassHelper at all
// (run.ts). Nothing is taken out of it: without the line the script would be another one.
//
// Which they are, from the program's own texts (the game's jasshelper.exe) and runs of it with --scriptonly on made-up
// files (2026-12-07):
//   //! import [once|vjass|zinc|comment] "file"     the file's text goes into the script
//   //! external NAME …, //! externalblock … NAME   starts a program jasshelper.conf names (noted and not started with
//                                                   --scriptonly; refused all the same)
//   //! loaddata "file.slk"                         reads a table into the script
//   //! require …                                   starts WarlockCompiler.exe (stops the run with --scriptonly)
//
// How it reads them: the line starts with //! after blanks or after the end of a block comment; blanks or tabs, then the
// word in small letters; a lone CR ends a line too. Zinc blocks don't matter. Inside a block comment or //! novjass it
// takes none, but where a comment starts and ends is its own rule (a string with /* in it opens none), so one there is
// refused as well, as are //!import and //! IMPORT, which this version ignores. One that is commented out ("///! external",
// "// //! external", as libraries ship their ObjectMerger lines) is a line comment wherever it stands and is let through,
// unless the line has a */ (the end of a block comment, and what follows it counts).
//
// Textmacros: imports are taken before macros are written out, external and loaddata after. A macro can put one
// together from its arguments ("//! $A$ernal" with "ext", "$S$$S$! external" with "/"). An argument is put in as it is (a
// $B$ in it stays, only \" is undone), and a runtextmacro a macro writes isn't run. So a line with $name$ is refused when
// any of the script's runtextmacro arguments, in any mix, would make it one of the directives.
//
// JassHelper looks for directives in the script only, not in the common.j and Blizzard.j it gets.

const WORDS = ["import", "external", "loaddata", "require"];
const BLANK = "[\\0-\\x09\\x0b\\x0c\\x0e-\\x20\\xa0]";
const DIRECT = new RegExp(`//!${BLANK}*(?:${WORDS.join("|")})`, "i");
const IS_BLANK = new RegExp(`^${BLANK}$`);
/** A line that is a comment whatever comes before it and whatever a textmacro puts into it. */
const commentedOut = (line: string) => /^[ \t]*\/\/(?![!$])/.test(line) && !line.includes("*/");

/** The line (1-based) of a script that reads a file or starts a program, and its text. `macro`: a textmacro puts the
 *  directive together there. */
export interface ReachingDirective { line: number; text: string; macro: boolean }

// How far a piece of text has got into a directive: "" (not started), "/", "//", "//!", "//!i", … up to a whole one.
const WHOLE = new Set(WORDS.map((w) => `//!${w}`));
const PARTS = new Set([...WHOLE].flatMap((d) => Array.from({ length: d.length }, (_, i) => d.slice(0, i + 1))));

/** `at` after one more character; null: it was none. */
function next(at: string, c: string): string | null {
  if (WHOLE.has(at) || (at === "//!" && IS_BLANK.test(c))) return at;
  const to = at + c.toLowerCase();
  return PARTS.has(to) ? to : null;
}
function through(at: string, text: string, from = 0): string | null {
  let s: string | null = at;
  for (let i = from; i < text.length && s !== null; i++) s = next(s, text[i]);
  return s;
}

/** Where each part of a directive can be once any one of `args` was put in after it. */
function afterAnyArg(args: ReadonlySet<string>): Map<string, Set<string>> {
  // Directives that start inside an argument.
  const started = new Set<string>();
  for (const a of args) {
    for (let i = a.indexOf("/"); i >= 0; i = a.indexOf("/", i + 1)) {
      const s = through("", a, i);
      if (s !== null) started.add(s);
    }
  }
  const out = new Map<string, Set<string>>([["", started]]);
  for (const part of PARTS) {
    const to = new Set(started);
    for (const a of args) {
      const s = through(part, a);
      if (s !== null) to.add(s);
    }
    out.set(part, to);
  }
  return out;
}

/** Whether `line` can hold a directive once each `$name$` in it is one of the arguments. */
function macroMakesOne(line: string, after: Map<string, Set<string>>): boolean {
  let now = new Set<string>();
  /** The parts reached behind a `$name$`, by where it ends. */
  const behind = new Map<number, Set<string>>();
  for (let i = 0; i <= line.length; i++) {
    for (const s of behind.get(i) ?? []) now.add(s);
    behind.delete(i);
    for (const s of now) if (WHOLE.has(s)) return true;
    if (i === line.length) return false;
    // A directive can start at any character.
    now.add("");
    if (line[i] === "$") {
      const end = line.indexOf("$", i + 1);
      if (end > i + 1) {
        const to = behind.get(end + 1) ?? new Set<string>();
        for (const s of now) for (const t of after.get(s)!) to.add(t);
        behind.set(end + 1, to);
      }
    }
    const then = new Set<string>();
    for (const s of now) {
      const t = next(s, line[i]);
      if (t !== null) then.add(t);
    }
    now = then;
  }
  return false;
}

/** The first line of `script` with a directive that makes JassHelper read a file or start a program, or null. */
export function reachingDirective(script: string): ReachingDirective | null {
  const lines = script.split(/\r\n|\r|\n/);
  const hit = (i: number, macro: boolean): ReachingDirective => ({ line: i + 1, text: lines[i].trim(), macro });
  const direct = lines.findIndex((l) => DIRECT.test(l) && !commentedOut(l));
  if (direct >= 0) return hit(direct, false);
  // Every argument of every runtextmacro: what is between two quotes. (\" ends a piece here: no directive has a quote
  // before its word is over.) The empty one is there always.
  const args = new Set<string>([""]);
  for (const l of lines) if (/runtextmacro/i.test(l)) for (const a of l.split("\"")) args.add(a);
  if (args.size === 1) return null;
  const after = afterAnyArg(args);
  const made = lines.findIndex((l) => l.indexOf("$") !== l.lastIndexOf("$") && !commentedOut(l) && macroMakesOne(l, after));
  return made >= 0 ? hit(made, true) : null;
}

/** Thrown instead of starting JassHelper on a script of a folder that isn't trusted. */
export class UntrustedDirectiveError extends Error {
  constructor(public directive: ReachingDirective) {
    const text = directive.text.length > 120 ? `${directive.text.slice(0, 120)}…` : directive.text;
    super(`JassHelper wasn't started: line ${directive.line} of the map's script is \`${text}\`, ${directive.macro ? "which a textmacro can turn into a directive that makes" : "which makes"} `
      + "JassHelper read a file or start a program on this computer, and this folder isn't trusted. If you know where the map comes from, "
      + "trust its folder with the command \"Manage Workspace Trust\" (`w3proj rebuild`: --trust) and try again.");
    this.name = "UntrustedDirectiveError";
  }
}
