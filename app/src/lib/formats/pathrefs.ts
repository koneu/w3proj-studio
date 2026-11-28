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
export function samePathRef(a: string, b: string): boolean {
  const norm = (p: string) => p.replace(/\//g, "\\").toLowerCase().replace(/\.mdl$/, ".mdx");
  return norm(a) === norm(b);
}

/** Which of `paths` (archive paths) a text mentions: as a whole reference (`countPathRefs`), or, to err on the side of
 *  "used", as its folder and name without the extension (object data may name a texture so). `self`: a path the text
 *  doesn't count for (the file that is that import). */
export function mentionedPaths(text: string, paths: Iterable<string>, self?: string): Set<string> {
  const out = new Set<string>();
  const low = text.toLowerCase();
  // One text, many paths: a path whose file name isn't in the text at all is no reference (cheap), the rest is looked at.
  let flat: string | undefined;
  for (const p of paths) {
    if (self !== undefined && samePathRef(p, self)) continue;
    const stem = p.replace(/\.[^.\\/]*$/, "");
    const name = stem.split(/[\\/]/).pop()!.toLowerCase();
    if (!name || !low.includes(name)) continue;
    if (countPathRefs(text, p) > 0) { out.add(p); continue; }
    flat ??= low.replace(/\\\\|\//g, "\\");
    if (stem.includes("\\") || stem.includes("/")) { if (flat.includes(stem.replace(/\//g, "\\").toLowerCase())) out.add(p); }
  }
  return out;
}
