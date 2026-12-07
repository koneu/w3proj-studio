// .w3proj/pathing.json (the Pathing Editor's overrides) for what is made from it: the pathing map and a resize.

import { errorText, orNullIfMissing } from "../oserror";
import { validPathingOverrides, type PathingOverrides } from "./resize";

export const PATHING_FILE = ".w3proj/pathing.json";

/** The overrides, of whatever size; null when there is no file. One that is there but can't be read, or isn't an overrides
 *  file, throws, naming it: a pathing map made without its overrides would be written over a good one. */
export async function readPathingOverrides(readText: (path: string) => Promise<string>): Promise<PathingOverrides | null> {
  let parsed: unknown;
  try {
    const text = await orNullIfMissing(readText(PATHING_FILE));
    if (text === null) return null;
    parsed = JSON.parse(text);
  } catch (e) {
    throw new Error(`${PATHING_FILE} can't be read (${errorText(e)})`);
  }
  if (!validPathingOverrides(parsed)) throw new Error(`${PATHING_FILE} can't be read (it isn't a pathing overrides file)`);
  return parsed;
}
