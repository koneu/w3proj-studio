// The question before deleting an object, a variable or an import that is still used: the editors call it, the Usages
// extension (builtin/object-manager/usages.ts, command w3.usages.confirmDelete) answers it.

import type { W3Api } from "../extensions/api";
import { commandNotFound } from "./commanderror";
import type { Subject } from "./usages";

/** "unused": nothing refers to them (or the check isn't there), delete as usual. "yes": they are used, the user was told
 *  where and said to go on. "no": the user cancelled. */
export type DeleteVerdict = "unused" | "yes" | "no";

export async function askIfUsed(w3: W3Api, subjects: Subject[]): Promise<DeleteVerdict> {
  if (!subjects.length) return "unused";
  try {
    return await w3.commands.execute<DeleteVerdict>("w3.usages.confirmDelete", subjects);
  } catch (e) {
    if (String((e as Error)?.message ?? e).includes(commandNotFound("w3.usages.confirmDelete"))) return "unused";
    throw e;
  }
}
