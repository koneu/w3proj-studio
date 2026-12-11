// Which parts of a JASS or Lua text are code, and which are text inside a string or a comment: a rename rewrites a
// reference in code and leaves what only mentions it in a string or comment (lib/rename.ts). JASS's 'h001' is an
// integer (code); Lua's 'h001' is a string, and only FourCC("h001") as a whole is code there.

export type ScriptLanguage = "jass" | "lua";

/** A part of the text that isn't code: [start, end). */
export interface TextSpan { start: number; end: number; kind: "string" | "comment" }

/** The strings and comments of a script, in order. An unterminated one runs to the end of its line (a string) or of the
 *  text (a block comment), so a broken file never makes code of what follows a quote. */
export function textSpans(text: string, lang: ScriptLanguage): TextSpan[] {
  const out: TextSpan[] = [];
  const n = text.length;
  const lineEnd = (i: number) => { while (i < n && text[i] !== "\n" && text[i] !== "\r") i++; return i; };
  /** A quoted string from `i` (its quote) to after its closing quote; a line break ends an unterminated one. */
  const quoted = (i: number, q: string) => {
    let j = i + 1;
    while (j < n && text[j] !== q) {
      if (text[j] === "\\") j++;
      else if (text[j] === "\n" || text[j] === "\r") return j;
      j++;
    }
    return Math.min(n, j + 1);
  };
  /** Lua's long bracket at `i` ("[[", "[==["): its level, or -1 when there is none. */
  const longOpen = (i: number) => {
    if (text[i] !== "[") return -1;
    let j = i + 1;
    while (text[j] === "=") j++;
    return text[j] === "[" ? j - i - 1 : -1;
  };
  const longEnd = (from: number, level: number) => {
    const close = `]${"=".repeat(level)}]`;
    const at = text.indexOf(close, from);
    return at < 0 ? n : at + close.length;
  };
  let i = 0;
  while (i < n) {
    const c = text[i];
    if (lang === "jass") {
      if (c === "/" && text[i + 1] === "/") { const e = lineEnd(i); out.push({ start: i, end: e, kind: "comment" }); i = e; continue; }
      // vJASS block comments.
      if (c === "/" && text[i + 1] === "*") { const at = text.indexOf("*/", i + 2); const e = at < 0 ? n : at + 2; out.push({ start: i, end: e, kind: "comment" }); i = e; continue; }
      if (c === "\"") { const e = quoted(i, "\""); out.push({ start: i, end: e, kind: "string" }); i = e; continue; }
      // A rawcode integer ('h001', '\n'): code, skipped whole so a quote in it isn't taken for a string.
      if (c === "'") { const e = quoted(i, "'"); i = e; continue; }
    } else {
      if (c === "-" && text[i + 1] === "-") {
        const level = longOpen(i + 2);
        const e = level >= 0 ? longEnd(i + 2 + level + 2, level) : lineEnd(i);
        out.push({ start: i, end: e, kind: "comment" });
        i = e;
        continue;
      }
      if (c === "\"" || c === "'") { const e = quoted(i, c); out.push({ start: i, end: e, kind: "string" }); i = e; continue; }
      const level = longOpen(i);
      if (level >= 0) { const e = longEnd(i + level + 2, level); out.push({ start: i, end: e, kind: "string" }); i = e; continue; }
    }
    i++;
  }
  return out;
}

/** Whether `at` is inside one of the spans (sorted, as textSpans gives them). */
export function inTextSpan(spans: readonly TextSpan[], at: number): TextSpan | null {
  let lo = 0, hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, s = spans[mid];
    if (at < s.start) hi = mid - 1;
    else if (at >= s.end) lo = mid + 1;
    else return s;
  }
  return null;
}

/** The matches of `re` (global) in `text`, split into those that start in code and those that start in a string or a
 *  comment. */
export function splitMatches(text: string, re: RegExp, lang: ScriptLanguage): { code: RegExpExecArray[]; text: RegExpExecArray[] } {
  const spans = textSpans(text, lang);
  const out = { code: [] as RegExpExecArray[], text: [] as RegExpExecArray[] };
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0] === "") { re.lastIndex++; continue; }
    (inTextSpan(spans, m.index) ? out.text : out.code).push(m);
  }
  return out;
}

/** The matches of `re` (global) that start in a string or a comment: where they are. */
export function matchesInText(text: string, re: RegExp, lang: ScriptLanguage): number[] {
  return splitMatches(text, re, lang).text.map((m) => m.index);
}

/** `text` with the matches of `re` that start in code replaced (`to` gets the match); the others stay. How many were
 *  replaced and how many were left. */
export function replaceInCode(text: string, re: RegExp, to: (m: RegExpExecArray) => string, lang: ScriptLanguage): { text: string; replaced: number; left: number } {
  const { code, text: left } = splitMatches(text, re, lang);
  let out = "", from = 0;
  for (const m of code) { out += text.slice(from, m.index) + to(m); from = m.index + m[0].length; }
  return { text: code.length ? out + text.slice(from) : text, replaced: code.length, left: left.length };
}
