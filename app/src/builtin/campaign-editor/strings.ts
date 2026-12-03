// The Campaign Editor's save of war3campaign.wts: only the texts it changed, onto the file as it is now (the Campaign
// Object Editor, Game Settings or an AI tool may have saved strings meanwhile), as map-info and the Sound Editor do.

import { StringTable } from "../../lib/formats/wts";
import { isNotFoundError } from "../../lib/oserror";

/** Writes the texts `texts` (string number → text, only those the table has) changed compared with `base` (the file as
 *  the editor read or last saved it) onto war3campaign.wts as `io.read` finds it now. Returns the file as it is after
 *  (what the editor reads from then on), or null when no text differs from `base` (nothing read or written). Throws,
 *  writing nothing: a text the game would cut (WtsCutError), a file that is gone or can't be read. */
export async function saveCampaignStrings(io: { read(): Promise<string>; write(text: string): Promise<unknown> }, base: string,
  texts: ReadonlyMap<number, string>): Promise<string | null> {
  const edited = new StringTable(base);
  for (const [n, t] of texts) if (edited.has(n)) edited.set(n, t);
  if (!edited.dirty) return null;
  let current: string;
  try {
    current = await io.read();
  } catch (e) {
    if (!isNotFoundError(e)) throw e;
    throw new Error("Not saved: war3campaign.wts was there when the Campaign Editor read it and is gone now, so its texts weren't "
      + "written. Restore it (a checkpoint or the packed campaign has it) and save again.");
  }
  const merged = StringTable.merge(base, edited, current);
  if (merged !== current) await io.write(merged);
  return merged;
}
