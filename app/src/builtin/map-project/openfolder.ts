// Opening a folder that has no w3proj.toml: the user is asked before anything is written (VS Code opens any folder;
// here it becomes a files project), and a folder holding a map saved as a folder can be imported as a map instead.

import { CANCEL, CREATE_AND_OPEN, IMPORT_AS_MAP, noManifestQuestion } from "../../lib/projectkind";
import { joinPath } from "../../lib/paths";

export interface FolderDeps {
  /** Whether a file or folder is on disk (fs_exists). */
  exists(path: string): Promise<boolean>;
  /** The question; the chosen button, or undefined when it was dismissed. */
  ask(message: string, ...buttons: string[]): Promise<string | undefined>;
  /** Writes w3proj.toml with `[project] kind = "files"` (project_create_files). */
  createFiles(dir: string): Promise<void>;
  /** The map folder imported as a new project (w3.project.importMapFolder); it opens the project itself. */
  importMap(dir: string): Promise<void>;
}

/** What is left to do for `path`: "open" (a project is there now, or the backend should say why not), "done" (the folder
 *  was imported as a map, which opened it), "cancelled". Nothing is written before the user answered yes. */
export async function prepareFolder(deps: FolderDeps, path: string): Promise<"open" | "done" | "cancelled"> {
  // A manifest given itself, a path that isn't there, or a project already: the open decides (and fails with its reason).
  if (/[\\/]w3proj\.toml$/i.test(path)) return "open";
  if (!(await deps.exists(path))) return "open";
  if (await deps.exists(joinPath(path, "w3proj.toml"))) return "open";
  const holdsMap = (await deps.exists(joinPath(path, "war3map.w3i"))) || (await deps.exists(joinPath(path, "war3campaign.w3f")));
  const answer = await deps.ask(noManifestQuestion(path), CREATE_AND_OPEN, ...(holdsMap ? [IMPORT_AS_MAP] : []), CANCEL);
  if (answer === CREATE_AND_OPEN) {
    await deps.createFiles(path);
    return "open";
  }
  if (answer === IMPORT_AS_MAP && holdsMap) {
    await deps.importMap(path);
    return "done";
  }
  return "cancelled";
}
