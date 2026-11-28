// Objects that triggers name by a generated global (regions gg_rct_, cameras gg_cam_), renamed in an editor:
// which one edit renamed (the open Trigger Editor follows at once, and with the edit's undo), which were renamed
// since the last save, and the triggers following the saved names.

import type { W3Api } from "../../extensions/api";

/** The names objects had at the last save. Editors replace an object by an edited copy (undo keeps the
 *  old one), so a copy is marked as the same object (`copy`); objects made since have no saved name. */
export class SavedNames<T extends { name: string }> {
  private lineage = new WeakMap<T, number>();
  private next = 1;
  private names = new Map<number, string>();

  private key(o: T): number {
    let k = this.lineage.get(o);
    if (k === undefined) this.lineage.set(o, (k = this.next++));
    return k;
  }
  /** `to` is an edited copy of `from`; returns `to`. */
  copy(from: T, to: T): T {
    this.lineage.set(to, this.key(from));
    return to;
  }
  /** The names the open Trigger Editor holds for objects it followed (by identity), where they differ from the saved ones. */
  private held = new Map<number, string>();
  /** `list` is what was saved (or read). */
  saved(list: readonly T[]) {
    this.names = new Map(list.map((o) => [this.key(o), o.name]));
    // What the editor holds and is the saved name now is no difference any more; a follow of an edit made while saving stays.
    for (const [k, v] of this.held) if (this.names.get(k) === v) this.held.delete(k);
  }
  /** What the Trigger Editor can follow of one edit (renamedBetween's pairs for the objects whose references it holds
   *  under the old name, by identity): `pairs` for followRenames; `took` once it did; `undo`/`redo` with the edit. */
  follow(before: readonly T[], after: readonly T[]): { pairs: [string, string][]; took(): void; undo(): void; redo(): void } {
    const was = new Map(before.map((o) => [this.key(o), o.name]));
    const moves: { k: number; from: string; to: string }[] = [];
    for (const o of after) {
      const k = this.key(o), from = was.get(k);
      if (from === undefined || from === o.name) continue;
      // References are held under another name than the one it had (an earlier rename wasn't followed): not this one's.
      const holds = this.held.get(k) ?? this.names.get(k);
      if (holds === undefined || holds === from) moves.push({ k, from, to: o.name });
    }
    const set = (to: boolean) => { for (const m of moves) this.held.set(m.k, to ? m.to : m.from); };
    return { pairs: moves.map((m) => [m.from, m.to]), took: () => set(true), undo: () => set(false), redo: () => set(true) };
  }
  /** The renames a save makes, by identity: `followed` the open Trigger Editor holds already (its save only
   *  has to be kept), `pending` those the triggers still have to take. A pending name that now belongs to an object made
   *  since is left out: references to it were made for that object, not the renamed one. */
  renamedAtSave(list: readonly T[]): { pending: [string, string][]; followed: [string, string][] } {
    const out = { pending: [] as [string, string][], followed: [] as [string, string][] };
    const fresh = new Set(list.filter((o) => !this.names.has(this.key(o))).map((o) => o.name));
    for (const o of list) {
      const k = this.key(o), was = this.names.get(k);
      if (was === undefined || was === o.name) continue;
      if (this.held.get(k) === o.name) out.followed.push([was, o.name]);
      else if (!fresh.has(was)) out.pending.push([was, o.name]);
    }
    return out;
  }
  /** [name before, name after] of the objects in `after` that are in `before` (as themselves or an edited copy)
   *  under another name: what one edit renamed. */
  renamedBetween(before: readonly T[], after: readonly T[]): [string, string][] {
    const was = new Map(before.map((o) => [this.key(o), o.name]));
    const out: [string, string][] = [];
    for (const o of after) {
      const name = was.get(this.key(o));
      if (name !== undefined && name !== o.name) out.push([name, o.name]);
    }
    return out;
  }
  /** [saved name, name now] of the objects in `list` renamed since. */
  renamed(list: readonly T[]): [string, string][] {
    const out: [string, string][] = [];
    for (const o of list) {
      const was = this.names.get(this.key(o));
      if (was !== undefined && was !== o.name) out.push([was, o.name]);
    }
    return out;
  }
}

/** The triggers follow renamed objects (w3.triggers.renameGlobals: GUI parameters, script text after a
 *  question). A failure is shown, not thrown: the objects are saved already. */
export async function renameInTriggers(w3: W3Api, kind: string, renamed: [string, string][], what: string, followed: [string, string][] = []): Promise<void> {
  try {
    const n = await w3.commands.execute<{ gui: number; script: number; inEditor: boolean } | null>("w3.triggers.renameGlobals", kind, renamed, what, followed);
    if (n && (n.gui || n.script)) {
      w3.output.channel("Triggers").append(`renamed ${what} in triggers: ${n.gui} parameter${n.gui === 1 ? "" : "s"}${n.script ? `, ${n.script} use${n.script === 1 ? "" : "s"} in script` : ""}${n.inEditor ? " (in the Trigger Editor)" : ""}`);
    }
  } catch (e) {
    void w3.window.showError(`The ${what} are saved, but their references in the triggers couldn't be renamed: ${e instanceof Error ? e.message : String(e)}. Problems › References in triggers lists them.`);
  }
}
