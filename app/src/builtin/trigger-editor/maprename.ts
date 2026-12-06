// Map-wide renames of what triggers name by generated globals (regions, cameras, …) when no Trigger Editor holds the
// triggers: read the files, apply the renames, write only what changed. No UI: the question about script text is
// handed in, so the caller (index.ts) shows it and tests answer it.

import { applyRenames, countRenames, type RenameCount } from "../../lib/triggers/rename";
import { readTriggerFiles, WCT_RAW, wtgPath, type TriggerIO, type TriggerSave, type TriggersWritten } from "../../lib/triggers/project";
import { writeWct, writeWtg, type CustomTextFile } from "../../lib/triggers/wtg";
import type { TriggerData } from "../../lib/triggers/triggerdata";

/** What the renames need of the workspace. */
export interface MapRenameIO extends TriggerIO {
  writeBytes(path: string, bytes: Uint8Array): Promise<void>;
  writeTriggers(save: TriggerSave): Promise<TriggersWritten>;
  filesReady(): Promise<void>;
  files(): { path: string }[];
}

/** The question's wording: which names appear how often in script text. */
export function scriptQuestion(renames: ReadonlyMap<string, string>, uses: number): string {
  const names = [...renames.keys()];
  const listed = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ");
  return `${listed} appear${names.length === 1 ? "s" : ""} ${uses} time${uses === 1 ? "" : "s"} in custom script. Rename ${names.length === 1 ? "it" : "them"} there too?`;
}

/** Script text of the custom texts file: header first, then each text. */
const scriptsOf = (c: CustomTextFile | null) => (c ? [c.header, ...c.texts] : []);

/** Outcome of renaming in the files: `retry` when the Trigger Editor opened meanwhile (it holds the triggers now),
 *  null when nothing can be renamed (no triggers) or the project changed. */
export type FileRename = (RenameCount & { inEditor: false }) | "retry" | null;

/**
 * Renames the globals in the project's trigger files. `ask` is the question whether script text follows (given the
 * number of uses there; it isn't asked when there are none to change). `state` is checked after every wait: "project"
 * (another project is open: nothing is written), "editor" (the Trigger Editor opened: `retry`) or "ok".
 * A trigger file that is there and can't be read throws and is not written over.
 */
export async function renameGlobalsInFiles(io: MapRenameIO, data: () => Promise<TriggerData>, renames: ReadonlyMap<string, string>,
  ask: (uses: number) => Promise<boolean>, state: () => "ok" | "project" | "editor"): Promise<FileRename> {
  const check = (): FileRename | undefined => { const s = state(); return s === "project" ? null : s === "editor" ? "retry" : undefined; };
  // No trigger file listed is "no triggers to rename" only once the list has every file (right after an open it may not).
  await io.filesReady();
  let stop = check();
  if (stop !== undefined) return stop;
  const path = wtgPath(io.files());
  if (!path) return null;
  const read = () => readTriggerFiles(io, path, data);
  const first = await read();
  const would = countRenames(first.file, scriptsOf(first.custom), renames);
  if (!would.gui && !would.script) return { gui: 0, script: 0, inEditor: false };
  const withScripts = would.script ? await ask(would.script) : false;
  stop = check();
  if (stop !== undefined) return stop;
  // Read again: the files may have changed during the question.
  const { file, custom, layout } = await read();
  const texts = custom ? [{ get: () => custom.header, set: (t: string) => { custom.header = t; } }, ...custom.texts.map((_, k) => ({ get: () => custom.texts[k], set: (t: string) => { custom.texts[k] = t; } }))] : [];
  const n = applyRenames(file, texts, renames, withScripts);
  // Custom Script actions are in the triggers too. The trigger folders write only the files that changed.
  if (n.gui || n.script) {
    if (layout) await io.writeTriggers({ file, custom: custom!, stored: layout.stored });
    else {
      await io.writeBytes(path, writeWtg(file));
      if (custom && n.script) await io.writeBytes(WCT_RAW, writeWct(custom));
    }
  }
  return { ...n, inEditor: false };
}
