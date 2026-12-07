// `w3proj rebuild`: the derived files of a project made by the app's own code, without the app. The CLI (crates/cli,
// rebuild.rs) decides what is due, starts this in Node with the job as its argument, answers its backend commands
// over the pipe (ipc.ts) and prints the report this ends with.
//
//   wpm      war3map.wpm, as a rebuild after an edit writes it (terrain-viewer/derive.ts deriveFromProject, with the
//            Pathing tool's saved overrides: terrain-pathing's filterSavedPathing)
//   shd      war3map.shd updated only where the terrain and doodads changed since the last record, as the app does after
//            an edit (derive.ts updatedShadows), when the backend kept a copy of that record's sources
//            (`derived_base`); else made again in whole, as Calculate Shadows does (fullShadows), as does `force`. The
//            stored one is kept when the result would leave the doodads out (shadowVerdict: the game's data unreadable)
//   minimap  war3mapMap.blp and its icons war3map.mmp, as the rebuild writes them
//   script   war3map.j / war3map.lua from the triggers, as the Map Script extension's Generate Map Script: a script
//            that isn't the one Studio wrote last is kept (lib/script/guard.ts) unless the job has `force`; a vJASS map's is
//            compiled by the game's JassHelper (the vJASS extension, tool_run), which fails the part when the game isn't there

import { headless, type Message } from "./host";
import type { ExtensionManifest } from "../extensions/api";
import { TERRAIN_SERVICE, type TerrainToolGroup } from "../extensions/services";
import { terrainPath } from "../lib/terrain/w3etext";
import { deriveFromProject, fullShadows, lastRecordedState, SECTION_SETTINGS, updatedShadows } from "../builtin/terrain-viewer/derive";
import { Facts, INPUTS_FILE, isSplit, readInputs, saveInputs, SECTIONS, type Section } from "../builtin/terrain-viewer/derivedinputs";
import { readFile, savedObjects } from "../builtin/terrain-viewer/projectfiles";
import * as pathingExtension from "../builtin/terrain-pathing/core";
import * as scriptExtension from "../builtin/map-script/core";
import * as vjassExtension from "../builtin/vjass/core";
import terrainManifest from "../builtin/terrain-viewer/extension.json";
import pathingManifest from "../builtin/terrain-pathing/extension.json";
import scriptManifest from "../builtin/map-script/extension.json";
import vjassManifest from "../builtin/vjass/extension.json";
import { requireProject } from "../lib/formats/mapdoc";

export type Part = "wpm" | "shd" | "minimap" | "script";

export interface Job {
  /** The project folder. */
  root: string;
  parts: Part[];
  /** The script also over one that isn't the one Studio wrote last (`w3proj rebuild --force` or `--replace-script`,
   *  which backs it up first); the note names it. */
  force?: boolean;
  /** Shadows made in whole (Calculate Shadows) even when the last record's sources are kept and could update only what
   *  changed (`w3proj rebuild --force`). */
  fullShadows?: boolean;
  /** A vJASS map's script is compiled with the game's JassHelper (the backend runs it: `tool_run`); else it is kept
   *  as it is and the note says no extension compiles it (`w3proj pack`'s remaking of the script). */
  compileVjass?: boolean;
  /** Settings that win over the project's and the defaults (the game folder, the graphics mode). */
  settings: Record<string, unknown>;
  /** Pathing and shadows from the game's facts the project recorded (.w3proj/derived-inputs.json), not from the game
   *  (`w3proj rebuild` / `pack` without it), with the settings they were recorded with. The minimap isn't recorded. */
  replay?: boolean;
}

export interface PartResult {
  part: Part;
  /** The project files it writes. */
  files: string[];
  /** written: changed on disk; unchanged: made again, the same bytes; kept: not written on purpose (note says why);
   *  failed: not made (note says why). */
  status: "written" | "unchanged" | "kept" | "failed";
  note?: string;
}

export interface Report {
  /** In the order of `REPORTED`, whatever order they were made in. */
  parts: PartResult[];
  messages: Message[];
  alsoChanged: string[];
  /** The terrain and doodad files' fingerprints (`derived_sources`) pathing, shadows and the minimap were made from;
   *  null when none of them was asked for, or when the files couldn't be read. */
  sources: Record<string, string> | null;
}

const REPORTED: readonly Part[] = ["wpm", "shd", "minimap", "script"];

const PART_FILES: Record<Part, string[]> = {
  wpm: ["map/war3map.wpm"],
  shd: ["map/war3map.shd"],
  minimap: ["map/war3mapMap.blp", "map/war3map.mmp", "map/war3map.mmp.json"],
  script: ["map/war3map.j", "map/war3map.lua"],
};
/** Written along with the script when a save would write them (the Melee flag, lib/terrain/meleesave; the
 *  destructables' flag "placed by the game", which follows the script: map-script followFlags). */
const SIDE_FILES = ["map/war3map.w3i.json", "map/war3map.doo.json", "map/war3map.doo"];

const same = (a: Uint8Array | null, b: Uint8Array | null) => a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]));
const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function rebuild(job: Job): Promise<Report> {
  const parts = new Set(job.parts);
  const h = headless([terrainManifest, pathingManifest, scriptManifest, vjassManifest] as ExtensionManifest[], {
    ...job.settings,
    // Shadows are made in whole on their own (fullShadows); the rebuild writes pathing and the minimap only when asked.
    "terrain.shadows.update": false,
    "terrain.pathing.regenerate": parts.has("wpm"),
    "terrain.minimap.regenerate": parts.has("minimap") ? "always" : "never",
    "script.generateOnSave": true,
  });
  const { w3, workspace, messages } = h;
  await workspace.open(job.root);
  const files = () => new Set(w3.workspace.files().map((f) => f.path.toLowerCase()));
  /** A project file's bytes; null when it isn't there. One that is there but can't be read fails the job: it would
   *  be reported as made when it wasn't. */
  const bytes = async (p: string) => (files().has(p.toLowerCase()) ? w3.workspace.readBytes(p) : null);
  const snapshot = async (paths: string[]) => new Map(await Promise.all(paths.map(async (p) => [p, await bytes(p)] as const)));
  const watched = [...Object.values(PART_FILES).flat(), ...SIDE_FILES];
  const before = await snapshot(watched);
  const saved = new Set<string>();
  w3.workspace.onDidSave((p) => saved.add(p.toLowerCase()));
  const results: PartResult[] = [];
  /** What changed on disk of `paths` since the start. */
  const changed = async (paths: string[]) => {
    await workspace.refresh();
    const now = await snapshot(paths);
    return paths.filter((p) => !same(before.get(p) ?? null, now.get(p) ?? null));
  };
  const result = async (part: Part, ok: boolean, note?: string): Promise<PartResult> => {
    const all = PART_FILES[part];
    const differ = await changed(all);
    const files = all.filter((p) => differ.includes(p) || before.get(p));
    return { part, files: files.length ? files : [all[0]], status: !ok ? "failed" : differ.length ? "written" : "unchanged", note };
  };

  // The script first: it writes war3map.doo too (the destructables' flags, SIDE_FILES), which pathing, shadows and the
  // minimap are made from.
  if (parts.has("script")) {
    await h.activate(scriptManifest.id, scriptExtension);
    // vJASS maps are compiled with the game's JassHelper (tool_run, as the app runs it); without the game it says so.
    if (job.compileVjass) {
      await h.activate(vjassManifest.id, vjassExtension);
      await Promise.resolve();
    }
    let failure: string | undefined;
    try {
      await w3.commands.execute("w3.script.generate", { quiet: true, force: job.force === true });
    } catch (e) {
      failure = text(e);
    }
    // The extension's work ends with its part: its look at the script when the project opened (map-script `opened`:
    // refreshGenerated runs after the generate, which came first in its queue). Left running, the host waited for it
    // before reporting (ipc.ts finish, up to 10 s). The generate's own writes (the Melee flag, the destructables'
    // flags) don't start another run (map-script followMelee, writeBody).
    await w3.commands.execute("w3.script.settle").catch(() => {});
    const lines = h.output.get("Map Script") ?? [];
    const last = lines[lines.length - 1];
    const r = await result("script", !failure, failure ?? last);
    // Generate Map Script says when it left the script as it is (edited by hand, vJASS): kept, not made.
    if (r.status === "unchanged" && last && / not written: /.test(last)) r.status = "kept";
    results.push(r);
  }

  // Taken after the script wrote and before the first of the derived files is made: a terrain or doodad file written
  // from here on shows as changed since.
  let sources: Report["sources"] = null;
  if (parts.has("wpm") || parts.has("shd") || parts.has("minimap")) {
    sources = await w3.backend.invoke<Record<string, string>>("derived_sources", { root: job.root })
      .catch((e) => { messages.push({ severity: "warning", text: `the terrain and doodad files couldn't be read for the record: ${text(e)}` }); return null; });
  }
  let terrain = parts.has("wpm") || parts.has("shd") || parts.has("minimap") ? terrainPath(w3.workspace.files().map((f) => f.path)) : null;
  for (const part of (["wpm", "shd", "minimap"] as const).filter((p) => parts.has(p) && !terrain)) {
    results.push({ part, files: [PART_FILES[part][0]], status: "kept", note: "the project has no terrain (map/war3map.w3e or war3map.w3e.txt)" });
  }
  // Replaying: each part from its section of the record, with the settings it was recorded with; a part whose section
  // isn't there fails (the minimap isn't recorded: kept).
  let replayed: Partial<Record<Section, Facts>> | undefined;
  if (terrain && job.replay) {
    const { doc, problem } = await readInputs(w3);
    replayed = {};
    for (const s of SECTIONS) {
      const sec = doc?.[s];
      if (!sec) continue;
      replayed[s] = Facts.replaying(sec);
      for (const key of SECTION_SETTINGS[s]) if (key in sec.settings) await h.w3.settings.set(key, sec.settings[key]);
    }
    const lacking = (s: Section) => problem ?? (doc ? `${INPUTS_FILE} has no ${s} facts` : `the project has no ${INPUTS_FILE}`);
    for (const [part, s] of [["wpm", "pathing"], ["shd", "shadows"]] as const) {
      if (parts.has(part) && !replayed[s]) results.push({ part, files: [PART_FILES[part][0]], status: "failed", note: `${lacking(s)}: made by W3Proj Studio (or \`w3proj rebuild\`) with the game` });
    }
    if (parts.has("minimap")) results.push({ part: "minimap", files: [PART_FILES.minimap[0]], status: "kept", note: "the minimap is drawn from the game's terrain textures, which aren't recorded" });
    if (!replayed.pathing) parts.delete("wpm");
    if (!replayed.shadows) parts.delete("shd");
    parts.delete("minimap");
    if (!parts.has("wpm") && !parts.has("shd")) terrain = null;
  }
  if (terrain) {
    const read = (p: string) => readFile(w3, { path: terrain! }, p);
    const objects = () => savedObjects(w3);
    if (parts.has("shd")) {
      let shadowsNote: string | undefined;
      try {
        // Updated only where the cells changed since the last record, when its sources are kept (a sync from a map and an
        // earlier rebuild keep them): the cells the World Editor baked elsewhere stay. Else in whole. Replayed from the
        // recorded game facts (no game): in whole, as the facts were recorded (derivedinputs.ts).
        let baseWhy: string | undefined;
        const base = job.fullShadows || replayed ? null : await lastRecordedState(w3, job.root).catch((e) => { baseWhy = text(e); return null; });
        // Made in whole, a split project's game facts are recorded with the file, or replayed.
        const facts = base ? undefined : replayed ? replayed.shadows : isSplit(w3) ? Facts.recording() : undefined;
        const { shd, stored, write, leftOut, problem } = await (base ? updatedShadows(w3, base, { terrainPath: terrain, objects, read }) : fullShadows(w3, { terrainPath: terrain, objects, read, facts }));
        shadowsNote = base ? "updated only where the terrain and doodads changed since the last record" : baseWhy ? `made in whole: the last record's sources couldn't be read (${baseWhy})` : undefined;
        // As Calculate Shadows: a result without the doodads' models (the game's data unreadable) would be cliffs only,
        // written over baked shadows. The stored file stays.
        if (!write) {
          results.push({ part: "shd", files: [PART_FILES.shd[0]], status: "kept", note: `${problem}: the stored war3map.shd is kept` });
        } else {
          if (!same(shd, stored)) await w3.workspace.writeBytes("map/war3map.shd", shd);
          if (facts && !facts.replaying) {
            await saveInputs(w3, requireProject(w3).root, { shadows: facts }, false)
              .catch((e) => messages.push({ severity: "warning", text: `${INPUTS_FILE} couldn't be written (${text(e)}): a clone without the game can't make the shadows` }));
          }
          const warning = leftOut ? `warning: ${leftOut} doodad${leftOut === 1 ? "" : "s"} left out of the shadows, their models couldn't be read` : undefined;
          results.push(await result("shd", true, [shadowsNote, warning].filter(Boolean).join("; ") || undefined));
        }
      } catch (e) {
        results.push(await result("shd", false, text(e)));
      }
    }
    if (parts.has("wpm") || parts.has("minimap")) {
      // The Pathing tool's overrides (.w3proj/pathing.json) go into the pathing map as the app's rebuild puts them.
      const groups: TerrainToolGroup[] = [];
      w3.services.provide(TERRAIN_SERVICE, { registerToolGroup: (g: TerrainToolGroup) => { groups.push(g); return { dispose() {} }; } });
      await h.activate(pathingManifest.id, pathingExtension);
      await Promise.resolve();
      const from = messages.length;
      let failure: string | undefined;
      try {
        await deriveFromProject(w3, { terrainPath: terrain, from: { doodads: [] }, objects, read, groups, stillOpen: () => true, facts: replayed });
      } catch (e) {
        failure = text(e);
      }
      // Each part's failure is shown as an error naming its file (writeDerived); a part that went through wrote its
      // file (pathing and the minimap are written whether or not they changed).
      const errors = (file: RegExp) => messages.slice(from).filter((m) => m.severity === "error" && file.test(m.text)).map((m) => m.text).join(" ");
      for (const [part, written, file] of [["wpm", "map/war3map.wpm", /war3map\.wpm/i], ["minimap", "map/war3mapmap.blp", /war3mapMap\.blp|war3map\.mmp/i]] as const) {
        if (!parts.has(part)) continue;
        const why = failure ?? errors(file);
        results.push(await result(part, !why && saved.has(written), why || (saved.has(written) ? undefined : "not written")));
      }
    }
  }
  // Nothing of the Map Script extension runs on after the job (see above).
  if (parts.has("script")) await w3.commands.execute("w3.script.settle").catch(() => {});
  results.sort((a, b) => REPORTED.indexOf(a.part) - REPORTED.indexOf(b.part));
  return { parts: results, messages, alsoChanged: await changed(SIDE_FILES), sources };
}
