// The map's names and texts in the script: identifiers, string literals, comments.

/** A line break in a text of the map's. */
export const LINE_BREAK = /\r\n|\r|\n/;
const LINE_BREAKS = /\r\n|\r|\n/g;

/** A string literal, for JASS and Lua alike. A line break is written as \n: Lua has no bare one in a string, and the
 *  game's own JASS has the escape (common.ai's Trace calls). What the World Editor writes isn't known: none of the
 *  game's 375 maps has a line break in a trigger's text. */
export const str = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(LINE_BREAKS, "\\n")}"`;

/** A text as comment lines, every line after `lead` (jassToLua leaves them all out). */
export const comment = (text: string, lead = "// ") => text.split(LINE_BREAK).map((l) => lead + l);

/** Identifiers from names: trailing spaces dropped, every byte of the UTF-8 text that isn't a letter,
 *  digit or _ becomes _ (so a Chinese character makes three), and a "u" is appended when that leaves
 *  a trailing _ (JASS doesn't allow one). */
export function ident(name: string): string {
  let s = "";
  for (const b of new TextEncoder().encode(name.trimEnd())) {
    const c = String.fromCharCode(b);
    s += /[A-Za-z0-9_]/.test(c) ? c : "_";
  }
  return s.endsWith("_") ? `${s}u` : s;
}
