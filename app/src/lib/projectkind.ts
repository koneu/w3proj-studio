// What kind of project is open: a map or campaign (the default), or a folder opened only for its files
// (w3proj.toml `[project] kind = "files"`, crates/w3proj/src/project/manifest.rs). Everything that needs a map asks here.

/** The part of the project's facts these read (ProjectInfo, or a manifest alone). */
interface HasManifest { manifest?: { project?: { kind?: unknown } } | null }

/** Whether the project is a files project: no map, so nothing that needs one runs. Null (no project) is none. */
export function isFilesProject(project: HasManifest | null | undefined): boolean {
  return project?.manifest?.project?.kind === "files";
}

/** The sentence a map-only action refuses with in a files project. `root`: the project's folder; `what`: what was
 *  asked for ("pack", "open the terrain"), the part after "it has no map to". */
export function noMapSentence(root: string, what = "work on"): string {
  return `${root} is a files project (w3proj.toml [project] kind = "files"): it has no map to ${what}`;
}

/** The question's wording when a folder has no w3proj.toml (the Open command, Open Recent). */
export const noManifestQuestion = (folder: string) => `${folder} has no w3proj.toml. Create one to open it as a files project?`;
export const CREATE_AND_OPEN = "Create and Open";
export const IMPORT_AS_MAP = "Import as Map…";
export const CANCEL = "Cancel";
