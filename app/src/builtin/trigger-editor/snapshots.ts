// The Trigger Editor's undo states, kept small: a state is the whole trigger file as it was, but the items, variables
// and other parts that didn't change since the state before share one frozen copy. Each edit copies only what it
// changed (a trigger file of thousands of items stays one copy, plus the items each step touched), instead of two
// whole copies per step.
//
// A state taken is never changed afterwards: the editor's working file and the states share no object. Taking a state
// compares each working item with the copy taken of it last time (equal: that copy is used again); putting a state
// back keeps each working item that equals the state's copy, and copies the others. So what a state holds, and what
// putting it back gives, are exactly what a whole copy (structuredClone) would hold and give.

import { expandedFor } from "./tree";
import { StepHistory } from "../../lib/undo";
import type { Item, TriggerFile, Variable } from "../../lib/triggers/wtg";

export interface Snapshot { file: TriggerFile; texts: (string | null)[]; header: string | null }

/** How many undo steps the Trigger Editor keeps (the oldest go first), as the Object Editor. A step holds only what it
 *  changed, so this bounds the history's memory too. */
export const TRIGGER_UNDO_LIMIT = 199;

/** One undo step: the states before and after it; `replaces`: it put a whole other file in (Reset, Import, a reload). */
export interface TriggerStep { before: Snapshot; after: Snapshot; replaces?: boolean }

/** The Trigger Editor's undo history (lib/undo StepHistory), at most TRIGGER_UNDO_LIMIT steps. */
export const triggerHistory = () => new StepHistory<TriggerStep>({ limit: TRIGGER_UNDO_LIMIT });

/** Deep equality of data as structuredClone copies it (plain objects, arrays, primitives): a property that is there
 *  with `undefined` differs from one that isn't. */
export function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return typeof a === "number" && typeof b === "number" && Number.isNaN(a) && Number.isNaN(b);
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameData(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  let n = 0;
  for (const k in x) {
    if (!(k in y) || !sameData(x[k], y[k])) return false;
    n++;
  }
  for (const _ in y) n--;
  return n === 0;
}

/** Takes undo states of one editor's working file and puts them back (see the top). */
export class Snapshots {
  /** Working object → the copy taken of it last (equal to it then, its `expanded` as the tree had it). */
  private copyOf = new WeakMap<object, object>();
  /** A state's copy → the working object it was taken from or put back as. */
  private workingOf = new WeakMap<object, object>();
  /** The file's other parts (counts and such) as taken last. */
  private rest: Record<string, unknown> = {};

  private link(working: object, copy: object) {
    this.copyOf.set(working, copy);
    this.workingOf.set(copy, working);
  }

  /** The copy of `working` for a state, its last one when that is still equal (`as`: what it should equal, when that
   *  differs from the working object, e.g. another `expanded`). */
  private copy<T extends object>(working: T, as: T = working): T {
    const last = this.copyOf.get(working) as T | undefined;
    if (last && sameData(as, last)) return last;
    const made = structuredClone(as);
    this.link(working, made);
    return made;
  }

  /** The state now: the file with the tree's open and closed categories written in (applyExpanded), each trigger's
   *  custom text, the header. */
  take(file: TriggerFile, collapsed: ReadonlySet<number>, texts: (string | null)[], header: string | null): Snapshot {
    const items = file.items.map((it): Item => {
      const v = file.reforged ? expandedFor(it, collapsed) : undefined;
      return this.copy(it, v === undefined || ("expanded" in it && it.expanded === v) ? it : { ...it, expanded: v } as Item);
    });
    const variables = file.variables.map((v): Variable => this.copy(v));
    const out = {} as Record<string, unknown>;
    const rest: Record<string, unknown> = {};
    for (const k of Object.keys(file)) {
      if (k === "items") out.items = items;
      else if (k === "variables") out.variables = variables;
      else {
        const value = (file as unknown as Record<string, unknown>)[k];
        rest[k] = out[k] = k in this.rest && sameData(value, this.rest[k]) ? this.rest[k] : structuredClone(value);
      }
    }
    this.rest = rest;
    return { file: out as unknown as TriggerFile, texts: [...texts], header };
  }

  /** A working file equal to the state's (as structuredClone(s.file) would be): working items that still equal the
   *  state's copies stay, the others are copied from it. `current`: the working file now. */
  restore(s: Snapshot, current: TriggerFile): TriggerFile {
    const free = new Set<object>([...current.items, ...current.variables]);
    const back = <T extends object>(c: T): T => {
      const w = this.workingOf.get(c) as T | undefined;
      if (w && free.has(w) && sameData(w, c)) {
        free.delete(w);
        this.copyOf.set(w, c);
        return w;
      }
      const made = structuredClone(c);
      this.link(made, c);
      return made;
    };
    const out = {} as Record<string, unknown>;
    for (const k of Object.keys(s.file)) {
      const value = (s.file as unknown as Record<string, unknown>)[k];
      out[k] = k === "items" ? s.file.items.map(back) : k === "variables" ? s.file.variables.map(back) : structuredClone(value);
    }
    return out as unknown as TriggerFile;
  }
}

/** The state with the tree's open and closed categories `collapsed` written in, as a new state (the one given, like
 *  every state, stays as it is): what applyExpanded on a copy of its file would give. */
export function withExpanded(s: Snapshot, collapsed: ReadonlySet<number>): Snapshot {
  if (!s.file.reforged) return s;
  const items = s.file.items.map((it) => {
    const v = expandedFor(it, collapsed);
    return v === undefined || ("expanded" in it && it.expanded === v) ? it : { ...it, expanded: v } as Item;
  });
  return { ...s, file: { ...s.file, items } };
}
