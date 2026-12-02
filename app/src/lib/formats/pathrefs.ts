// References to a map file by its archive path (war3mapImported\foo.blp) in text: object data
// and other JSON (backslashes escaped as \\), map scripts and trigger text (JASS/Lua strings,
// also \\), INI-style .txt files, MDL models (plain \ or /). Used to follow an import that
// moves. Case-insensitive like the game; a separator is \, \\ or /, and the reference keeps the
// separator and the case of the rest of its text. Models are matched with either extension
// (object data names Foo.mdl for an imported Foo.mdx) or none (doodads and destructables store
// their model without one).

const MODEL = /\.(mdx|mdl)$/i;

/** A pattern for the path as a whole word of a path: not preceded or followed by more path. */
function pattern(path: string): RegExp {
  const model = MODEL.test(path);
  const stem = model ? path.replace(MODEL, "") : path;
  const parts = stem.split(/[\\/]/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // Separator: \\ (escaped) before \ so the escaped form is matched whole.
  const body = parts.join("(\\\\\\\\|\\\\|/)");
  // Without an extension the text can't show where the path ends, so it has to end the value
  // (not "Fx\Hero\a.blp" or "Fx\Hero 2"), and it needs a folder (a bare "Hero" is just a word).
  const ext = "(\\.(?:mdx|mdl))";
  const end = !model ? "" : parts.length > 1 ? `(?:${ext}|(?=["',\\r\\n]|$))` : ext;
  return new RegExp(`(?<![\\w\\\\/.-])${body}${end}(?![\\w.])`, "gi");
}

/** Where a bare model name (no folder, no extension: "Hero") counts: only as the whole value of a model-typed field.
 *  `modelFields`: the ids of the object data fields whose type is a model ("umdl", "dfil", …), lower case. */
export interface RefOptions { modelFields?: ReadonlySet<string> }

/** The two places a whole field value stands: object data JSON (a mod's "field" then its "value") and INI-style text. */
function bareForms(from: string, opts?: RefOptions): { re: RegExp; sep: string }[] {
  if (!opts?.modelFields?.size || !MODEL.test(from) || /[\\/]/.test(from)) return [];
  const name = from.replace(MODEL, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const ids = [...opts.modelFields].map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return [
    { re: new RegExp(`("field"\\s*:\\s*"(?:${ids})"[^{}]*?"value"\\s*:\\s*")${name}(")`, "gi"), sep: "\\\\" },
    { re: new RegExp(`(^[ \\t]*(?:${ids})[ \\t]*=[ \\t]*)${name}([ \\t]*$)`, "gim"), sep: "\\" },
  ];
}

/** Number of references to `from` in a text. */
export function countPathRefs(text: string, from: string, opts?: RefOptions): number {
  return (text.match(pattern(from))?.length ?? 0) + bareForms(from, opts).reduce((n, f) => n + (text.match(f.re)?.length ?? 0), 0);
}

/** The text with every reference to `from` changed to `to` (in the reference's separator
 *  style; a model keeps the extension it was referenced with, or stays without one). */
export function replacePathRefs(text: string, from: string, to: string, opts?: RefOptions): string {
  const model = MODEL.test(from) && MODEL.test(to);
  if (model) {
    for (const f of bareForms(from, opts)) text = text.replace(f.re, (_m, pre: string, post: string) => pre + to.replace(MODEL, "").split(/[\\/]/).join(f.sep) + post);
  }
  return text.replace(pattern(from), (...m: unknown[]) => {
    const groups = (m.slice(1, -2) as (string | undefined)[]).filter((g) => g !== undefined);
    const sep = groups.find((g) => g === "\\\\" || g === "\\" || g === "/") ?? "\\";
    const target = model ? to.replace(MODEL, "") + (groups.find((g) => MODEL.test(g)) ?? "") : to;
    return target.split(/[\\/]/).join(sep);
  });
}

/** Lines (1-based) of a script (JASS or Lua) that seem to build the path of `from` by joining pieces, which isn't
 *  followed: a line with no whole reference, a `+` (JASS) or `..` (Lua) next to a string literal that holds the path's
 *  folder or its name without extension. A guess that errs toward listing; the lines are only shown. */
export function builtPathLines(text: string, from: string): number[] {
  const flat = (s: string) => s.replace(/\\\\|\//g, "\\").toLowerCase();
  const stem = flat(from.replace(/\.[^.\\/]*$/, ""));
  const slash = stem.lastIndexOf("\\");
  const folder = slash > 0 ? stem.slice(0, slash + 1) : "";
  const out: number[] = [];
  text.split(/\r\n|\r|\n/).forEach((line, i) => {
    if (!/\+|\.\./.test(line) || countPathRefs(line, from) > 0) return;
    for (const m of line.matchAll(/"((?:[^"\\]|\\.)*)"/g)) {
      const lit = flat(m[1]);
      if (lit && (lit.includes(stem) || (folder && lit.includes(folder)))) { out.push(i + 1); return; }
    }
  });
  return out;
}

/** The same archive path (case and separators aside; models with either extension). */
const normRef = (p: string) => p.replace(/\//g, "\\").toLowerCase().replace(/\.mdl$/, ".mdx");
export function samePathRef(a: string, b: string): boolean {
  return normRef(a) === normRef(b);
}

/** A path's stem (without its extension), file name in lower case and samePathRef's form, which every text asks of every path: kept. */
const stems = new Map<string, { stem: string; name: string; norm: string }>();
function stemOf(path: string): { stem: string; name: string; norm: string } {
  let s = stems.get(path);
  if (!s) {
    const stem = path.replace(/\.[^.\\/]*$/, "");
    s = { stem, name: stem.split(/[\\/]/).pop()!.toLowerCase(), norm: normRef(path) };
    if (stems.size > 100_000) stems.clear();
    stems.set(path, s);
  }
  return s;
}

/** Whether the text refers to the path as a whole (`countPathRefs(text, path) > 0`) without the whole text being run
 *  through the pattern: a whole-word match of the path holds its file name, so only the places where `low` (the text in
 *  lower case) has `name` are looked at, each with room for the rest of the path and one character either side (what
 *  the pattern's look-behind and look-ahead read). A text of megabytes and some hundred imports took half a minute. */
function referredTo(text: string, low: string, path: string, name: string): boolean {
  // Some letters change length in lower case: the places in `low` aren't the text's then.
  if (low.length !== text.length) return countPathRefs(text, path) > 0;
  const re = pattern(path);
  const { stem } = stemOf(path);
  // A separator is up to two characters in the text, one in the path; what follows the name is the extension (the
  // model's either one) and the one character the look-ahead reads.
  const before = stem.length * 2 + 4, after = name.length + (path.length - stem.length) + 12;
  let at = low.indexOf(name), windows = 0;
  while (at >= 0) {
    // Past what the whole text costs (a name that stands everywhere), the whole text is searched instead.
    if (++windows * (before + after) > text.length) return countPathRefs(text, path) > 0;
    const from = Math.max(0, at - before);
    const part = text.slice(from, at + after);
    re.lastIndex = 0;
    for (let m = re.exec(part); m; m = re.exec(part)) {
      // A match at the window's start was cut off from the character before it (look-behind), unless that is the text's start.
      if (m.index > 0 || from === 0) return true;
      re.lastIndex = m.index + 1;
    }
    at = low.indexOf(name, at + 1);
  }
  return false;
}

/** Which of `paths` (archive paths) a text mentions: as a whole reference (`countPathRefs`), or, to err on the side of
 *  "used", as its folder and name without the extension (object data may name a texture so). `self`: a path the text
 *  doesn't count for (the file that is that import). */
export function mentionedPaths(text: string, paths: Iterable<string>, self?: string): Set<string> {
  const steps = mentionedSteps(text, paths, self);
  for (;;) { const r = steps.next(); if (r.done) return r.value; }
}

/** mentionedPaths for a text of megabytes and thousands of paths, which add up to seconds: the work is done in turns,
 *  `pause` (the event loop's turn, by default) awaited whenever a turn has run `budgetMs` (`now`: the clock), so the page
 *  stays alive meanwhile. */
export async function mentionedPathsInTurns(text: string, paths: Iterable<string>, self?: string,
  turns: { budgetMs?: number; now?: () => number; pause?: () => Promise<void> } = {}): Promise<Set<string>> {
  const { budgetMs = 20, now = () => performance.now(), pause = () => new Promise<void>((r) => setTimeout(r, 0)) } = turns;
  const steps = mentionedSteps(text, paths, self);
  let began = now();
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    if (now() - began >= budgetMs) { await pause(); began = now(); }
  }
}

/** The work of mentionedPaths, stopping after each path looked at. */
function* mentionedSteps(text: string, paths: Iterable<string>, self?: string): Generator<void, Set<string>> {
  const out = new Set<string>();
  const low = text.toLowerCase();
  // One text, many paths: a path whose file name isn't in the text at all is no reference (cheap), the rest is looked at.
  let flat: string | undefined;
  const own = self === undefined ? undefined : normRef(self);
  for (const p of paths) {
    yield;
    const { stem, name, norm } = stemOf(p);
    if (norm === own) continue;
    if (!name || !low.includes(name)) continue;
    if (referredTo(text, low, p, name)) { out.add(p); continue; }
    flat ??= low.replace(/\\\\|\//g, "\\");
    if (stem.includes("\\") || stem.includes("/")) { if (flat.includes(stem.replace(/\//g, "\\").toLowerCase())) out.add(p); }
  }
  return out;
}
