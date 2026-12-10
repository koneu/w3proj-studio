// Prefabs placed by hand: "Save Selection as Prefab…" writes what is selected in the terrain editor in front (an area
// of ground with what stands on it, or objects) to `prefabs/<name>.prefab.json` in the project (lib/terrain/prefab.ts);
// "Place Prefab…" reads one back and places it as a paste is placed (clipboard.ts: the same keys turn and mirror it,
// each click is one undo step). A prefab is a project file: packing leaves the folder out (only map/ is packed).

import type { Disposable, W3Api } from "../../extensions/api";
import { type ObjectsService, OBJECTS_SERVICE } from "../../extensions/services";
import { joinPath, fileKey } from "../../lib/paths";
import { errorText } from "../../lib/oserror";
import { MAX_PREFAB_BYTES, PREFAB_FOLDER, PREFAB_SUFFIX, PrefabError, prefabNameOf, prefabNameProblem, readPrefab, usedTiles, writePrefab } from "../../lib/terrain/prefab";
import type { Fragment } from "../../lib/terrain/fragment";
import type { TerrainHost } from "./host";

/** The object types a prefab's objects need in the map: their own and their skins, what they carry and can do. */
export function prefabTypeIds(f: Fragment): string[] {
  const out = new Set<string>();
  for (const { entry } of f.objects) {
    for (const v of [entry.id, entry.skinId]) if (typeof v === "string") out.add(v);
    for (const k of ["inventory", "abilities"]) for (const x of (Array.isArray(entry[k]) ? entry[k] : []) as { id?: unknown }[]) if (typeof x?.id === "string") out.add(x.id);
  }
  return [...out];
}

export function registerPrefabCommands(w3: W3Api, host: TerrainHost): Disposable[] {
  const { toolGroups } = host;
  /** The prefab source of the terrain editor in front, with its path. */
  const front = () => {
    const path = w3.editors.activePath();
    const source = path ? toolGroups.editors.get(path)?.prefabs : undefined;
    if (!path || !source) throw new Error("Switch to a terrain editor first.");
    return { path, source };
  };
  const listed = () => w3.workspace.files().filter((f) => !f.virtual && prefabNameOf(f.path) !== null);
  return [
    // `given`: the name, without asking (scripts and tests); `overwrite`: replace a prefab of that name without asking.
    // The project path written, or null when cancelled.
    w3.commands.register("w3.terrain.saveSelectionAsPrefab", async (given?: unknown, overwrite?: unknown) => {
      const root = w3.workspace.project()?.root;
      if (!root) throw new Error("Open or import a project first.");
      const { source } = front();
      // What is selected now: taken before the name is asked.
      const fragment = await source.selection();
      if (!fragment) throw new Error("Select objects, or an area of ground (the Select tab's Area), first.");
      let text: string;
      try {
        text = writePrefab(fragment);
      } catch (e) {
        throw new Error(`Not saved as a prefab: ${errorText(e)}`);
      }
      const typed = typeof given === "string" ? given : await w3.window.inputBox({ prompt: "Name of the prefab (saved in the project's prefabs folder)", placeholder: "e.g. Ruined Tower" });
      if (typed === undefined) return null;
      const name = typed.trim();
      const problem = prefabNameProblem(name);
      if (problem) throw new Error(problem);
      if (w3.workspace.project()?.root !== root) return null;
      const file = joinPath(PREFAB_FOLDER, `${name}${PREFAB_SUFFIX}`);
      if (await w3.workspace.exists(file)) {
        const replace = overwrite === true || (typeof given !== "string" && await w3.window.confirm(`A prefab named "${name}" exists. Replace it?`, "Replace", 60_000));
        if (!replace) {
          if (typeof given === "string") throw new Error(`A prefab named "${name}" exists already.`);
          return null;
        }
        if (w3.workspace.project()?.root !== root) return null;
      }
      if (!(await w3.workspace.exists(PREFAB_FOLDER))) await w3.workspace.createFolder(PREFAB_FOLDER);
      await w3.workspace.writeText(file, text);
      await w3.workspace.refresh();
      const what = [...(fragment.ground ? [`${fragment.ground.width - 1} × ${fragment.ground.height - 1} tiles`] : []), ...(fragment.objects.length ? [`${fragment.objects.length} object${fragment.objects.length === 1 ? "" : "s"}`] : [])];
      void w3.window.showInfo(`Saved the prefab "${name}" (${what.join(" and ")}) as ${file}. Terrain: Place Prefab… places it.`);
      return file;
    }),
    // `given`: the prefab's name, without the list (scripts and tests). The name placed, or null when cancelled.
    w3.commands.register("w3.terrain.placePrefab", async (given?: unknown) => {
      const root = w3.workspace.project()?.root;
      if (!root) throw new Error("Open or import a project first.");
      const { path, source } = front();
      await w3.workspace.filesReady();
      const files = listed().sort((a, b) => a.path.localeCompare(b.path));
      if (!files.length) throw new Error(`This project has no prefabs yet (${PREFAB_FOLDER}/*${PREFAB_SUFFIX}): Terrain: Save Selection as Prefab… makes one.`);
      let picked = typeof given === "string" ? files.find((f) => fileKey(f.path, root) === fileKey(joinPath(PREFAB_FOLDER, `${given}${PREFAB_SUFFIX}`), root)) : undefined;
      if (typeof given === "string" && !picked) throw new Error(`This project has no prefab named "${given}".`);
      if (!picked) {
        const choice = await w3.window.quickPick(files.map((f) => ({ label: prefabNameOf(f.path)!, description: f.path, value: f })), { placeholder: "Prefab to place" });
        if (!choice?.value) return null;
        picked = choice.value;
      }
      const name = prefabNameOf(picked.path)!;
      if (picked.size > MAX_PREFAB_BYTES) throw new Error(`The prefab "${name}" is ${Math.round(picked.size / 1048576)} MB, more than a prefab of the largest map: not read.`);
      let fragment: Fragment;
      try {
        fragment = readPrefab(await w3.workspace.readText(picked.path));
      } catch (e) {
        throw new Error(`The prefab "${name}" can't be placed: ${e instanceof PrefabError ? e.message : `it couldn't be read (${errorText(e)})`}`);
      }
      // A tile the game doesn't have would be painted as nothing: refused (with the game's list unread, it isn't known).
      const tiles = await source.tileNames();
      const unknownTiles = tiles.size ? usedTiles(fragment).filter((id) => !tiles.has(id)) : [];
      if (unknownTiles.length) throw new Error(`The prefab "${name}" can't be placed: the game has no ground tile ${unknownTiles.join(", ")}.`);
      // Object types this map lacks (a custom one of the map the prefab came from): refused, naming them.
      const objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE);
      const ids = prefabTypeIds(fragment);
      const named = await Promise.all(ids.map((id) => objects.name(id).catch(() => undefined)));
      const missing = ids.filter((_, i) => named[i] === undefined);
      if (missing.length) throw new Error(`The prefab "${name}" can't be placed: this map has no object type ${missing.join(", ")} (a custom object of the map it was saved in?). Create ${missing.length === 1 ? "it" : "them"} in the Object Editor first.`);
      // The editor closed, or another project opened, while the file and the types were read.
      if (w3.workspace.project()?.root !== root || toolGroups.editors.get(path)?.prefabs !== source) return null;
      const refused = source.place(fragment, name);
      if (refused) throw new Error(refused);
      return name;
    }),
  ];
}
