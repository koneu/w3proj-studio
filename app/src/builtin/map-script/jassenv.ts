// The "w3.jassEnv" service: the names the editors' JASS checks use, made from the editors' live state (lib/jass/tables.ts).

import type { FileInfo, W3Api } from "../../extensions/api";
import { CODE_EDITOR_SERVICE, TERRAIN_SERVICE, TRIGGERS_SERVICE, type CodeEditorService, type JassEnvService, type TerrainService, type TriggersService } from "../../extensions/services";
import { importedPath, listedPath, projectPath } from "../../lib/imports";
import { JassTables, type LiveScript } from "../../lib/jass/tables";
import { findCampaign } from "../../lib/objects/campaign";
import { joinPath } from "../../lib/paths";
import { readScriptFile } from "../../lib/script/guard";
import type { CustomTextFile, TriggerFile } from "../../lib/triggers/wtg";

/** What the generator is given in place of the saved files: the editors' triggers and texts, placed objects, regions, cameras. */
export interface LiveHeld { triggers: TriggerFile; custom: CustomTextFile | null }

/** The map's Scripts\ file (an archive path) of the map as the editors have it: an open text editor's text, else the saved
 *  file, else a chapter map's campaign's; null when none has it. */
export async function readOwnScript(w3: Pick<W3Api, "workspace" | "backend">, archive: string, openText: (path: string) => string | null): Promise<string | null> {
  const own = importedPath(w3, archive);
  if (own !== undefined) {
    const open = openText(own);
    if (open !== null) return open;
    return new TextDecoder().decode(await w3.workspace.readBytes(own));
  }
  // A chapter map has its campaign's files too; whether there is a campaign must be known (findCampaign throws if not).
  const campaign = await findCampaign(w3 as W3Api);
  if (campaign === undefined) return null;
  let list: { files: FileInfo[]; unreadable: { path: string; error: string }[] };
  try { list = await w3.backend.invoke("project_files_partial", { root: campaign }); } catch (e) {
    throw new Error(`The campaign's files (${campaign}) couldn't be listed (${e instanceof Error ? e.message : String(e)}), so its ${archive} can't be looked for.`);
  }
  const theirs = listedPath(list.files, projectPath(archive));
  return theirs === undefined ? null : new TextDecoder().decode(await w3.backend.readBytes(joinPath(campaign, theirs)));
}

/** `script`: the map script as the editors would generate it now (null: none). Provides the service for the extension's lifetime. */
export function provideJassEnv(w3: W3Api, script: (held: LiveHeld | null) => Promise<LiveScript | null>): { service: JassEnvService; tables: JassTables; dispose(): void } {
  let editors: CodeEditorService | null = null;
  let triggers: TriggersService | null = null;
  const subs: { dispose(): void }[] = [];
  let hooked: Promise<void> | null = null;
  /** The services the tables follow, found on the first question (none is activated before someone asks). */
  const hook = () => hooked ??= (async () => {
    const [e, t, g] = await Promise.all([
      w3.services.get<CodeEditorService>(CODE_EDITOR_SERVICE).catch(() => null),
      w3.services.get<TriggersService>(TRIGGERS_SERVICE).catch(() => null),
      w3.services.get<TerrainService>(TERRAIN_SERVICE).catch(() => null),
    ]);
    editors = e; triggers = t;
    if (e) subs.push(e.onDidChangeText((path) => { if (/(^|[\\/])scripts[\\/](common|blizzard)\.j$/i.test(path)) tables.changed(); }));
    if (t) subs.push(t.onDidEdit(() => tables.changed()));
    if (g) subs.push(g.onDidEdit((what) => { if (what.objects) tables.changed(); }));
  })();
  const tables = new JassTables({
    game: (p) => w3.game.readText(p),
    own: (p) => readOwnScript(w3, p, (path) => editors?.openText(path) ?? null),
    script: async () => {
      // Taken now: a trigger editor opened or closed during the generation is the next table's.
      const root = w3.workspace.project()?.root;
      if (!root) return null;
      const file = triggers?.liveTriggers() ?? null;
      const held = file ? { triggers: file, custom: triggers?.liveCustom() ?? null } : null;
      const made = await script(held);
      return w3.workspace.project()?.root === root ? made : null;
    },
    saved: () => readScriptFile(w3.workspace, "map/war3map.j").catch(() => null),
  });
  // A save of a file the tables are made from (triggers, objects, common.j …), another project: all start a new table.
  const watch = [w3.workspace.onDidSave(() => tables.changed()), w3.workspace.onDidChange(() => tables.changed())];
  const service: JassEnvService = {
    base: async (warn) => { await hook(); return tables.base(warn); },
    map: async () => { await hook(); return tables.map(); },
    liveScript: async () => { await hook(); return (await tables.map()).live ?? null; },
    onDidChange: (l) => tables.onDidChange(l),
  };
  return {
    service, tables,
    dispose: () => { for (const s of [...subs, ...watch]) s.dispose(); },
  };
}
