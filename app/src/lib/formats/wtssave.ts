// An editor's save of the string table its texts are in (war3map.wts, a campaign's war3campaign.wts): only the texts it
// changed, onto the file as it is now (another editor or an AI tool may have saved strings meanwhile). Map Properties, Game
// Settings, the Campaign Editor and the Translation Table (every language's table too) save with it. The Sound Editor, which adds strings too, has its own merge
// (DialogueStrings) with the same rule: a table that is gone or can't be read is never written over.

import { errorText, isNotFoundError } from "../oserror";
import { addLocaleStrings } from "./localewts";
import { readWts, StringTable, writeWts, WtsCutError, wtsCuts, type NewString } from "./wts";

export interface WtsSaveIo {
  readBytes(path: string): Promise<Uint8Array>;
  writeBytes(path: string, bytes: Uint8Array): Promise<unknown>;
}

/** Writes the texts `texts` (string number → text, only those the table has) changed compared with `base` (the file as
 *  the editor read or last saved it) onto `path` as it is on disk now. Returns the file as it is after (what the editor
 *  reads from then on), or null when no text differs from `base` (nothing read or written). Throws, writing nothing: a
 *  text the game would cut (WtsCutError), a file that is gone or can't be read. `editor`: its name, for what it says.
 *  `add`: strings to put at the end of a language's table (localewts addLocaleStrings: a number the file has by now with
 *  the same text is left, with another text it throws), in the same write. */
export async function saveTableTexts(io: WtsSaveIo, path: string, editor: string, base: string, texts: Iterable<[number, string]>,
  add: readonly NewString[] = []): Promise<string | null> {
  const edited = new StringTable(base);
  for (const [n, t] of texts) if (edited.has(n)) edited.set(n, t);
  if (!edited.dirty && !add.length) return null;
  const addCuts = wtsCuts(add.map((b) => [b.num, b.text]));
  if (addCuts.length) throw new WtsCutError(addCuts);
  const name = path.replace(/^.*\//, "");
  let current: string;
  try {
    current = await readWts(io, path);
  } catch (e) {
    throw new Error(isNotFoundError(e)
      ? `Not saved: ${name} was there when ${editor} read it and is gone now, so its texts weren't written. Restore it (a checkpoint or the packed ${/campaign/i.test(name) ? "campaign" : "map"} has it) and save again.`
      : `Not saved: ${name} is there but can't be read (${errorText(e)}), so its texts weren't written. Save again once it can be read.`);
  }
  let merged = StringTable.merge(base, edited, current);
  if (add.length) merged = addLocaleStrings(path, merged, add);
  if (merged !== current) await writeWts(io, path, merged);
  return merged;
}
