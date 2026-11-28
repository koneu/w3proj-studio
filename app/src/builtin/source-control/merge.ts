// The merge editor's model: a conflicted file's three versions (base, current = ours, incoming = theirs) as a list of
// conflicts and a result that is made from the choice taken for each of them. Text files merge by lines (diff3); the
// project's JSON files merge by entry where that is safe (a conflict only when both sides changed the same entry), and
// by text otherwise. Pure, so it can be tested; the view is in mergeeditor.ts.

export type Choice = "ours" | "theirs" | "both" | "base";

export interface Conflict {
  id: number;
  /** Where it is: "lines 12-15" or the entry's path. */
  label: string;
  base: string;
  ours: string;
  theirs: string;
}

export interface MergeModel {
  kind: "text" | "json";
  conflicts: Conflict[];
  /** "Accept Both" makes sense (text: the lines of both). */
  canBoth: boolean;
  /** The merged file; a conflict without a choice (or "base") holds what the base had. */
  render(choices: ReadonlyMap<number, Choice>): string;
}

// ---------------------------------------------------------------- text

const lines = (text: string): string[] => (text ? text.split(/(?<=\n)/) : []);

/** Longest common subsequence of two line lists, as matched index pairs. Past a size where the table would be too big
 *  the middle counts as changed whole (a bigger conflict, never a wrong merge). */
function matches(a: string[], b: string[]): [number, number][] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let ea = a.length, eb = b.length;
  while (ea > start && eb > start && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const out: [number, number][] = [];
  for (let i = 0; i < start; i++) out.push([i, i]);
  const n = ea - start, m = eb - start;
  if (n > 0 && m > 0 && n * m <= 6_000_000) {
    const w = m + 1;
    const t = new Int32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        t[i * w + j] = a[start + i] === b[start + j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
      }
    }
    for (let i = 0, j = 0; i < n && j < m;) {
      if (a[start + i] === b[start + j]) { out.push([start + i, start + j]); i++; j++; }
      else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++;
      else j++;
    }
  }
  for (let k = 0; ea + k < a.length; k++) out.push([ea + k, eb + k]);
  return out;
}

/** A side's change: base lines [bs, be) became `lines`. */
interface Hunk { bs: number; be: number; lines: string[] }

function hunksOf(base: string[], side: string[]): Hunk[] {
  const out: Hunk[] = [];
  let bi = 0, si = 0;
  for (const [b, s] of [...matches(base, side), [base.length, side.length] as [number, number]]) {
    if (b > bi || s > si) out.push({ bs: bi, be: b, lines: side.slice(si, s) });
    bi = b + 1;
    si = s + 1;
  }
  return out;
}

type Segment = string | { conflict: number };

/** Applies a side's hunks to the base lines [from, to). */
function applied(base: string[], hunks: Hunk[], from: number, to: number): string[] {
  const out: string[] = [];
  let at = from;
  for (const h of hunks) {
    out.push(...base.slice(at, h.bs), ...h.lines);
    at = h.be;
  }
  out.push(...base.slice(at, to));
  return out;
}

export function textModel(baseText: string, oursText: string, theirsText: string): MergeModel {
  const base = lines(baseText), ours = lines(oursText), theirs = lines(theirsText);
  const ho = hunksOf(base, ours), ht = hunksOf(base, theirs);
  const all = [...ho.map((h) => ({ h, o: true })), ...ht.map((h) => ({ h, o: false }))].sort((x, y) => x.h.bs - y.h.bs || x.h.be - y.h.be);
  const segments: Segment[] = [];
  const conflicts: Conflict[] = [];
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((l, i) => l === b[i]);
  let at = 0;
  for (let i = 0; i < all.length;) {
    // A group: changes that overlap or touch.
    let end = all[i].h.be;
    const group = [all[i]];
    for (i++; i < all.length && all[i].h.bs <= end; i++) { group.push(all[i]); end = Math.max(end, all[i].h.be); }
    const start = group[0].h.bs;
    segments.push(...base.slice(at, start));
    at = end;
    const go = group.filter((g) => g.o).map((g) => g.h), gt = group.filter((g) => !g.o).map((g) => g.h);
    const o = applied(base, go, start, end), t = applied(base, gt, start, end);
    if (!gt.length || same(o, t)) segments.push(...o);
    else if (!go.length) segments.push(...t);
    else {
      const id = conflicts.length;
      // Line numbers in the base (1-based); an insertion has an empty range.
      conflicts.push({ id, label: end > start ? `base lines ${start + 1}-${end}` : `before base line ${start + 1}`, base: base.slice(start, end).join(""), ours: o.join(""), theirs: t.join("") });
      segments.push({ conflict: id });
    }
  }
  segments.push(...base.slice(at));
  return {
    kind: "text", conflicts, canBoth: true,
    render(choices) {
      return segments.map((s) => {
        if (typeof s === "string") return s;
        const c = conflicts[s.conflict];
        switch (choices.get(c.id)) {
          case "ours": return c.ours;
          case "theirs": return c.theirs;
          case "both": return c.ours + (c.ours && !c.ours.endsWith("\n") ? "\n" : "") + c.theirs;
          default: return c.base;
        }
      }).join("");
    },
  };
}

// ---------------------------------------------------------------- JSON

/** A place in the merged tree where both sides changed the same thing. */
class Marker { constructor(readonly id: number) {} }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => equal(x, b[i]));
  if (isObject(a)) {
    if (!isObject(b)) return false;
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]));
  }
  return false;
}

/** What identifies an entry of an array in the project's files: a placed object's creation number (editorId), a custom
 *  object's id, a modified game object's base, a set's flag, a modification's field with level and data column, a name.
 *  The first of these that every entry of all versions has, with no two alike; null when there's none (the array then
 *  counts as one value). */
const KEYS: ((e: Record<string, unknown>) => string | undefined)[] = [
  (e) => (typeof e.editorId === "number" || typeof e.editorId === "string" ? String(e.editorId) : undefined),
  (e) => (typeof e.id === "string" || typeof e.id === "number" ? String(e.id) : undefined),
  (e) => (typeof e.base === "string" ? e.base : undefined),
  (e) => (typeof e.flag === "number" ? String(e.flag) : undefined),
  (e) => (typeof e.field === "string" ? `${e.field}|${e.level ?? ""}|${e.data ?? ""}` : undefined),
  (e) => (typeof e.name === "string" ? e.name : undefined),
];

function keysOf(arrays: unknown[][]): ((e: Record<string, unknown>) => string) | null {
  for (const key of KEYS) {
    const ok = arrays.every((a) => {
      const seen = new Set<string>();
      return a.every((e) => {
        const k = isObject(e) ? key(e) : undefined;
        if (k === undefined || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    });
    if (ok) return key as (e: Record<string, unknown>) => string;
  }
  return null;
}

const stringify = (v: unknown) => (v === undefined ? "" : JSON.stringify(v, null, 2));

/** Whether the common entries of `side` come in the order the base has them. */
function sameOrder(base: string[], side: string[]): boolean {
  const inBase = new Set(base), inSide = new Set(side);
  const a = base.filter((k) => inSide.has(k)), b = side.filter((k) => inBase.has(k));
  return a.every((k, i) => k === b[i]);
}

/** Merges two JSON files by entry: objects per key, keyed arrays per entry, anything else as one value. Null when the
 *  files aren't JSON this can carry through (a number of 16 or more digits wouldn't survive being read; a file missing
 *  on a side or whose top isn't an object or array). */
export function jsonModel(baseText: string, oursText: string, theirsText: string): MergeModel | null {
  if ([baseText, oursText, theirsText].some((t) => !t || /\d{16,}/.test(t))) return null;
  let b: unknown, o: unknown, t: unknown;
  try { b = JSON.parse(baseText); o = JSON.parse(oursText); t = JSON.parse(theirsText); } catch { return null; }
  if (![b, o, t].every((v) => typeof v === "object" && v !== null)) return null;
  const conflicts: Conflict[] = [];
  const raw = new Map<number, { ours: unknown; theirs: unknown; base: unknown }>();
  const conflict = (path: string, base: unknown, ours: unknown, theirs: unknown) => {
    const id = conflicts.length;
    conflicts.push({ id, label: path || "the file", base: stringify(base), ours: stringify(ours), theirs: stringify(theirs) });
    raw.set(id, { ours, theirs, base });
    return new Marker(id);
  };
  const merge = (path: string, base: unknown, ours: unknown, theirs: unknown): unknown => {
    if (equal(ours, theirs) || equal(base, theirs)) return ours;
    if (equal(base, ours)) return theirs;
    if (isObject(base) && isObject(ours) && isObject(theirs)) {
      const out: Record<string, unknown> = {};
      for (const k of new Set([...Object.keys(ours), ...Object.keys(theirs)])) {
        const v = merge(path ? `${path}.${k}` : k, base[k], ours[k], theirs[k]);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    if (Array.isArray(base) && Array.isArray(ours) && Array.isArray(theirs)) {
      const key = keysOf([base, ours, theirs]);
      if (key) {
        const ks = (a: unknown[]) => a.map((e) => key(e as Record<string, unknown>));
        const kb = ks(base), ko = ks(ours), kt = ks(theirs);
        // Reordered entries: whose order wins is not for this to guess.
        if (sameOrder(kb, ko) && sameOrder(kb, kt)) {
          const at = (a: unknown[], k: string[], name: string) => { const i = k.indexOf(name); return i < 0 ? undefined : a[i]; };
          const order = [...ko];
          for (let i = 0; i < kt.length; i++) {
            if (order.includes(kt[i])) continue;
            // Added by theirs: after the entry it follows there, if that's in the result.
            const prev = i > 0 ? order.indexOf(kt[i - 1]) : -1;
            order.splice(prev + 1, 0, kt[i]);
          }
          // Entries only the base had, ours or theirs deleted.
          for (const k of kb) if (!order.includes(k)) order.push(k);
          const out: unknown[] = [];
          for (const k of order) {
            const v = merge(`${path}[${k}]`, at(base, kb, k), at(ours, ko, k), at(theirs, kt, k));
            if (v !== undefined) out.push(v);
          }
          return out;
        }
      }
    }
    return conflict(path, base, ours, theirs);
  };
  const tree = merge("", b, o, t);
  const final = oursText.endsWith("\n") ? "\n" : "";
  return {
    kind: "json", conflicts, canBoth: false,
    render(choices) {
      const resolve = (v: unknown): unknown => {
        if (v instanceof Marker) {
          const r = raw.get(v.id)!;
          const c = choices.get(v.id);
          return c === "ours" || c === "both" ? r.ours : c === "theirs" ? r.theirs : r.base;
        }
        if (Array.isArray(v)) return v.map(resolve).filter((x) => x !== undefined);
        if (isObject(v)) {
          const out: Record<string, unknown> = {};
          for (const [k, x] of Object.entries(v)) { const r = resolve(x); if (r !== undefined) out[k] = r; }
          return out;
        }
        return v;
      };
      // A conflict at the top has no tree around it: its pick is the whole file.
      return JSON.stringify(resolve(tree), null, 2) + final;
    },
  };
}

/** The model for a file: by entry for JSON that can be, by lines otherwise. */
export function mergeModel(path: string, base: string, ours: string, theirs: string): MergeModel {
  return (/\.json$/i.test(path) ? jsonModel(base, ours, theirs) : null) ?? textModel(base, ours, theirs);
}
