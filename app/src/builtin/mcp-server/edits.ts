// Every change an AI tool makes goes through here, so the rules hold for all of them:
//
// - Nothing is written while anything in the app is unsaved. An editor's memory and the file would
//   drift apart, and which of them wins would depend on who saves last. The one exception is an edit that put its
//   change into those editors itself (EditOptions.held): it writes everything but their files.
// - Only files under map/, but for the few the tools keep elsewhere themselves (loggedPath). An AI that could write
//   .w3proj/ as it likes could install its own extensions.
// - One edit at a time, reading and writing together: parallel calls can't overwrite each other.
// - The first edit of a project is preceded by a checkpoint, and each can be undone.

import { AiWordedError, projectPath } from "../../extensions/mcp";

/** A file's new text; null: it is removed (a trigger file whose item went). */
export interface EditFile { path: string; text: string | null }
/** A file an edit changed by way of what it wrote (the map script, regenerated from the triggers, and its stamp). */
export interface DerivedChange { path: string; before: string | null; after: string | null }
export interface EditRecord {
  id: number; title: string; at: number; files: { path: string; before: string | null; after: string | null }[]; follows: EditFollow[];
  /** Derived files as they were before the edit and after it: undo puts them back where nothing changed them since. */
  derived: DerivedChange[];
}
/** Work derived from the files, after an edit and after its undo: their change is done by then. */
export type EditFollow = (undoing: boolean) => Promise<void>;

export interface EditIO {
  /** A file's text, or null if it doesn't exist. */
  read(path: string): Promise<string | null>;
  /** null: deletes it. */
  write(path: string, text: string | null): Promise<void>;
  /** Files with unsaved changes in an editor. */
  unsaved(): string[];
  /** Saves editors whose only unsaved change is view state (opened or closed trigger categories). */
  saveViewOnly?(): Promise<unknown>;
  checkpoint(): Promise<void>;
  log(line: string): void;
  /** Files made from the changed ones by work that follows a save (the map script and its stamp, from the triggers and
   *  the rest): kept as they were before the edit, so undo can put back a script that regenerating can't make again. */
  derived?(changed: string[]): string[];
  /** Waits until that work is done (the map script due after a save is written). */
  settle?(): Promise<void>;
  /** Why the map's files can't be edited now (a map resize rewriting them, which reopens the terrain editor on its own
   *  files: an edit landing among its writes is lost or puts the old size back); null when they can. */
  busy?(): string | null;
  /** Which project opening read and write go to now (lib/formats/mapdoc.ts projectOpening). An edit or undo is bound
   *  to the one it started in: once another is open (a switch, or the same folder opened again) it reads and writes
   *  nothing more, since read and write go to whatever project is open. Absent: not bound. */
  opening?(): string | null;
}

/** How an edit or undo treats the editors. `held`: files whose unsaved editors hold the change themselves (a rename
 *  through the open editors' state, LiveModel): their unsaved changes don't refuse it, and it never writes them. */
export interface EditOptions { held?: readonly string[] }

const heldKey = (path: string) => path.replace(/\\/g, "/").toLowerCase();

/** An edit or undo refused because another project was opened while it was under way (EditIO.opening). */
export class ProjectSwitchedError extends Error {}

/** A file an edit may touch, normalized; throws for any other. A campaign's chapter map (`maps/<chapter>/`, a project of
 *  its own) has its map files in its own map/ folder: those count as map/ too (the pack's string rules change them);
 *  the chapter's .w3proj/ doesn't. */
export function editablePath(path: string): string {
  const p = projectPath(path);
  if (!/^(maps\/[^/]+\/)?map\//i.test(p)) throw new Error(`AI edits stay inside map/: "${path}" isn't.`);
  return p;
}

/** What tools keep with the project outside map/ (reserve_area's list). */
const TOOL_FILES = new Set([".w3proj/reserved-areas.json"]);

/** A file an edit of the list may write, normalized: those under map/, and what the tools themselves keep elsewhere
 *  in the project: their own files (TOOL_FILES) and AI Editor files (.wai), wherever the user put them, but never in
 *  .w3proj/. edit_text_file takes editablePath alone, so a client's own text never lands outside map/. */
export function loggedPath(path: string): string {
  const p = projectPath(path), lower = p.toLowerCase();
  if (TOOL_FILES.has(lower) || (lower.endsWith(".wai") && !lower.startsWith(".w3proj/"))) return p;
  return editablePath(path);
}

export class EditLog {
  private records: EditRecord[] = [];
  private queue: Promise<unknown> = Promise.resolve();
  private checkpointed = false;
  private next = 1;
  /** What has happened, undone edits too, for showing: it stays when an edit goes. */
  private past: { id: number; title: string; undone: boolean }[] = [];
  /** Open group: edits go into this record, which is the newest one. */
  private group: EditRecord | null = null;
  /** After an edit or an undo. */
  onChange: () => void = () => {};

  constructor(private io: EditIO, private keep = 30) {}

  /** The group edits are going into, if one is open. */
  get openGroup(): string | null {
    return this.group?.title ?? null;
  }

  /** The edits so far, newest first, with those undone marked. */
  history(): readonly { title: string; undone: boolean }[] {
    return [...this.past].reverse();
  }

  private remember(r: EditRecord) {
    this.past.push({ id: r.id, title: r.title, undone: false });
    if (this.past.length > this.keep) this.past.shift();
  }

  list(): readonly EditRecord[] {
    return this.records;
  }

  /** Another project: its edits and its checkpoint are its own. In turn, so an edit still under way for the old
   *  project lands in the old log, not in the new project's. */
  reset(): Promise<void> {
    return this.inTurn(async () => {
      this.records = [];
      this.past = [];
      this.group = null;
      this.checkpointed = false;
      this.onChange();
    });
  }

  private inTurn<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => {});
    return run;
  }

  /** The project opening the edit or undo in its turn belongs to, and what it wrote there; undefined: not bound. */
  private bound: { at: string | null; what: string; written: string[] } | undefined;

  /** The opening now (EditIO.opening); undefined when the log isn't bound to one. */
  private openingNow(): string | null | undefined {
    return this.io.opening?.();
  }

  /** In turn, bound to project opening `at` (undefined: unbound): its reads and writes are refused once another is open. */
  private inProject<T>(at: string | null | undefined, what: string, task: () => Promise<T>, opts: EditOptions = {}): Promise<T> {
    return this.inTurn(async () => {
      this.bound = at === undefined ? undefined : { at, what, written: [] };
      this.held = new Set((opts.held ?? []).map(heldKey));
      try {
        this.stillOpen();
        return await task();
      } finally {
        this.bound = undefined;
        this.held = new Set();
      }
    });
  }

  /** Whether another project was opened since the edit or undo in its turn started. */
  private switched(): boolean {
    return this.bound !== undefined && this.openingNow() !== this.bound.at;
  }

  /** Refuses once another project is open: what's read or written would be the new project's. */
  private stillOpen() {
    const b = this.bound;
    if (!b || !this.switched()) return;
    const old = b.written.length
      ? ` ${b.written.join(", ")} ${b.written.length === 1 ? "was" : "were"} written in the project it started in before that; the rest wasn't.`
      : "";
    throw new ProjectSwitchedError(`${b.what}: another project was opened while it was under way, so nothing was written into the project open now.${old}`);
  }

  /** io.read for the bound edit or undo. */
  private read(path: string): Promise<string | null> {
    this.stillOpen();
    return this.io.read(path);
  }

  /** io.write for the bound edit or undo. */
  private async write(path: string, text: string | null): Promise<void> {
    this.stillOpen();
    await this.io.write(path, text);
    this.bound?.written.push(path);
  }

  /** The paths whose unsaved editors the edit or undo in its turn holds its change in (EditOptions.held), lower case. */
  private held = new Set<string>();

  /** The unsaved files that keep an edit from being written: all but the held ones. */
  private unsavedNow(): string[] {
    return this.io.unsaved().filter((p) => !this.held.has(heldKey(p)));
  }

  /** Refuses writing a file whose unsaved editor holds the change (EditOptions.held): its save would write over it. */
  private refuseHeld(not: "Not changed" | "Not undone", paths: readonly string[]) {
    const held = paths.filter((p) => this.held.has(heldKey(p)));
    if (held.length) throw new Error(`${not}: ${held.join(", ")} ${held.length === 1 ? "has" : "have"} unsaved changes in the editor, which this would write over.`);
  }

  private async refuseUnsaved(not: "Not changed" | "Not undone") {
    // Opened or closed categories alone are saved, not refused.
    if (this.unsavedNow().length) await this.io.saveViewOnly?.();
    this.refuseUnsavedNow(not);
  }

  private refuseUnsavedNow(not: "Not changed" | "Not undone") {
    const open = this.unsavedNow();
    if (!open.length) return;
    // The app's own commands (Adjust Map String IDs, …) come here too: a person reads the first, an AI client the second.
    const what = `${not}: ${open.join(", ")} ${open.length === 1 ? "has" : "have"} unsaved changes in the editor.`;
    throw new AiWordedError(`${what} Save or discard them first, then try again.`, `${what} Ask the user to save or discard them first.`);
  }

  /** Right before the writes: what was checked when the turn began may have changed while the change was worked out, the
   *  map script settled or the checkpoint was made. Refuses when the user has unsaved changes now, when a file isn't as
   *  `files` says it was read (`text`; they saved it meanwhile, and the write would take that back), or when the files
   *  are being rewritten. Nothing is awaited after the last look. */
  private async refuseChangedSince(not: "Not changed" | "Not undone", files: { path: string; text: string | null }[]) {
    // Another project's unsaved editors aren't this edit's: the switch is what is said.
    this.stillOpen();
    await this.refuseUnsaved(not);
    for (const f of files) {
      if ((await this.read(f.path)) !== f.text) throw new Error(`${not}: ${f.path} was changed by something else while this was being worked out. Try again.`);
    }
    this.stillOpen();
    this.refuseUnsavedNow(not);
    this.refuseBusy(not);
  }

  /** Refuses while the map's files are being rewritten by something else (EditIO.busy): nothing written. */
  private refuseBusy(what: string) {
    const why = this.io.busy?.();
    if (why) throw new Error(`${what}: ${why}`);
  }

  /** Puts files back; a failure here is reported along with what caused it. */
  private async restore(files: { path: string; before: string | null }[]) {
    for (const f of [...files].reverse()) await this.write(f.path, f.before);
  }

  /** The derived files' texts (null: missing); one that can't be read is left out, so it's never written back. */
  private async readDerived(paths: string[]): Promise<Map<string, string | null>> {
    const out = new Map<string, string | null>();
    for (const p of paths) {
      try {
        out.set(p, await this.read(p));
      } catch (e) {
        if (e instanceof ProjectSwitchedError) throw e;
        this.io.log(`${p} can't be read, so undo won't put it back: ${String(e)}`);
      }
    }
    return out;
  }

  /** Waits for the work that follows a save; its failure is only logged. */
  private async settle() {
    await this.io.settle?.().catch((e) => this.io.log(`waiting for the map script: ${String(e)}`));
  }

  /** A failure here doesn't take the edit back: files derived from it are only out of date. */
  private async followUp(title: string, follow: EditFollow | undefined, undoing: boolean) {
    // Its work (rebuilding pathing and shadows, …) would be done on the project open now.
    if (follow && this.switched()) { this.io.log(`after "${title}": another project is open, so what follows the files wasn't done`); return; }
    await follow?.(undoing).catch((e) => this.io.log(`after "${title}": ${String(e)}`));
  }

  /** The edits from here until endGroup are one: one entry, one undo. Ends any group still open. */
  beginGroup(title: string): Promise<void> {
    return this.inTurn(async () => {
      this.group = { id: this.next++, title, at: Date.now(), files: [], follows: [], derived: [] };
    });
  }

  /** The group's title and how many files it changed, or null if none is open. */
  endGroup(): Promise<{ title: string; files: number } | null> {
    return this.inTurn(async () => {
      const g = this.group;
      this.group = null;
      return g ? { title: g.title, files: g.files.length } : null;
    });
  }

  /** `change` reads what it needs and gives the new texts. False if nothing changed. `startedIn`: the project opening
   *  the edit belongs to (EditIO.opening, taken when the tool started); by default the one open now. */
  edit(title: string, change: (read: (path: string) => Promise<string | null>) => Promise<EditFile[]>, follow?: EditFollow, startedIn?: string | null, opts?: EditOptions): Promise<boolean> {
    return this.editRecord(title, change, follow, startedIn, opts).then((id) => id !== null);
  }

  /** The id of the newest edit that can be undone (undo takes it back first), or null for none. */
  newest(): number | null {
    return this.records.at(-1)?.id ?? null;
  }

  /** Like `edit`; resolves with the edit's id (the group's, in a group), null if nothing changed. */
  editRecord(title: string, change: (read: (path: string) => Promise<string | null>) => Promise<EditFile[]>, follow?: EditFollow, startedIn?: string | null, opts?: EditOptions): Promise<number | null> {
    // Bound when it's asked for, not when its turn comes: a switch while it waits refuses it too.
    const at = startedIn === undefined ? this.openingNow() : this.io.opening ? startedIn : undefined;
    return this.inProject(at, `Not changed ("${title}")`, async () => {
      this.refuseBusy("Not changed");
      await this.refuseUnsaved("Not changed");
      // Unsaved editors of another project opened meanwhile aren't this edit's.
      this.stillOpen();
      /** The files as the change read them first: its new texts are made from these. */
      const seen = new Map<string, string | null>();
      let settled = false;
      const wanted = (await change(async (path) => {
        const p = loggedPath(path);
        // Work due from an earlier save may write what the script is made from (the Melee flag in war3map.w3i): it ends
        // before the first such file is read, or that write would be lost, or taken for someone else's below.
        if (!settled && this.io.derived?.([p]).length) { settled = true; await this.settle(); }
        const text = await this.read(p);
        if (!seen.has(p)) seen.set(p, text);
        return text;
      })).map((f) => ({ path: loggedPath(f.path), text: f.text }));
      const files: EditRecord["files"] = [];
      for (const f of wanted) {
        const before = seen.has(f.path) ? seen.get(f.path)! : await this.read(f.path);
        if (before !== f.text) files.push({ path: f.path, before, after: f.text });
      }
      if (!files.length) return null;
      this.refuseHeld("Not changed", files.map((f) => f.path));
      const derivedPaths = this.io.derived?.(files.map((f) => f.path)) ?? [];
      // Work due from an earlier save belongs to the files as they are now, not to this edit.
      if (derivedPaths.length) await this.settle();
      const derivedBefore = await this.readDerived(derivedPaths);
      if (!this.checkpointed) {
        // Of the project this edit belongs to, not of one opened meanwhile.
        this.stillOpen();
        // A checkpoint is the second safety net, after undo: not reason enough to refuse.
        await this.io.checkpoint().catch((e) => this.io.log(`no checkpoint before the first AI edit: ${String(e)}`));
        this.checkpointed = true;
      }
      // The user may have typed or saved meanwhile, or a resize started (the change was read from the old files).
      await this.refuseChangedSince("Not changed", files.map((f) => ({ path: f.path, text: f.before })));
      const done: EditRecord["files"] = [];
      try {
        for (const f of files) { done.push(f); await this.write(f.path, f.after); }
      } catch (e) {
        // Another project open: putting files back would write into it (the error names what the old one got).
        if (!(e instanceof ProjectSwitchedError)) await this.restore(done).catch((e2) => this.io.log(`couldn't put files back: ${String(e2)}`));
        throw e;
      }
      const g = this.group;
      let record: EditRecord;
      if (g) {
        // First in the group: it joins the list only now, so an empty group leaves no trace.
        if (!this.records.includes(g)) { this.records.push(g); this.remember(g); }
        for (const f of files) {
          const known = g.files.find((x) => x.path === f.path);
          if (known) known.after = f.after; else g.files.push({ ...f });
        }
        if (follow) g.follows.push(follow);
        record = g;
      } else {
        record = { id: this.next++, title, at: Date.now(), files, follows: follow ? [follow] : [], derived: [] };
        this.records.push(record);
        this.remember(record);
      }
      if (this.records.length > this.keep) this.records.shift();
      this.io.log(`AI edit: ${title} (${files.map((f) => f.path).join(", ")})`);
      await this.followUp(title, follow, false);
      // The map script follows the save a moment later: what it is then is this edit's "after" (in a group, the first
      // edit's "before" stays). Not once another project is open: the files read would be its own.
      if (derivedPaths.length && !this.switched()) {
        await this.settle();
        // The edit is written all the same: its log goes with the old project.
        const after = await this.readDerived([...derivedBefore.keys()]).catch((e) => {
          if (e instanceof ProjectSwitchedError) return new Map<string, string | null>();
          throw e;
        });
        for (const [path, before] of derivedBefore) {
          if (!after.has(path)) continue;
          const now = after.get(path)!;
          const known = record.derived.find((x) => x.path === path);
          if (known) known.after = now;
          else if (now !== before) record.derived.push({ path, before, after: now });
        }
      }
      this.onChange();
      return record.id;
    }, opts);
  }

  /** Takes back the newest edit, unless its files changed since. Its title, or null if there's none. `only`: only
   *  that edit (EditLog.editRecord's id); null, and nothing undone, when another one is the newest now. */
  undo(only?: number, opts?: EditOptions): Promise<string | null> {
    return this.inProject(this.openingNow(), "Not undone", async () => {
      const last = this.records.at(-1);
      if (!last || (only !== undefined && last.id !== only)) return null;
      this.refuseBusy("Not undone");
      await this.refuseUnsaved("Not undone");
      this.refuseHeld("Not undone", last.files.map((f) => f.path));
      // Undoing closes a group: edits after this one wouldn't belong to anything.
      this.group = null;
      for (const f of last.files) {
        if ((await this.read(f.path)) !== f.after) throw new Error(`Not undone: ${f.path} changed after "${last.title}".`);
      }
      // A derived file is put back only as the edit left it: one changed since (the script edited by hand, or made
      // again from a later save) is left to the work that follows the restored files.
      if (last.derived.length) await this.settle();
      const now = await this.readDerived(last.derived.map((d) => d.path));
      const putBack = last.derived.filter((d) => {
        if (now.has(d.path) && now.get(d.path) === d.after) return true;
        this.io.log(`${d.path} changed after "${last.title}", so undo doesn't put it back; it follows the restored files instead.`);
        return false;
      });
      await this.refuseChangedSince("Not undone", last.files.map((f) => ({ path: f.path, text: f.after })));
      await this.restore(last.files);
      this.records.pop();
      const shown = this.past.find((p) => p.id === last.id);
      if (shown) shown.undone = true;
      this.io.log(`AI edit undone: ${last.title}`);
      for (const follow of [...last.follows].reverse()) await this.followUp(last.title, follow, true);
      if (last.derived.length && !this.switched()) {
        // The restored files' own regeneration first, then the script as it was before the edit over it (a script
        // written by hand, which no regeneration makes again), with its stamp.
        await this.settle();
        try {
          for (const d of putBack) {
            if ((await this.read(d.path).catch(() => undefined)) !== d.before) await this.write(d.path, d.before);
          }
        } catch (e) {
          // The edit's own files are back; the old project's script follows them when it's opened again.
          if (!(e instanceof ProjectSwitchedError)) throw e;
          this.io.log(`after undoing "${last.title}": another project is open, so the map script wasn't put back`);
        }
      }
      this.onChange();
      return last.title;
    }, opts);
  }
}
