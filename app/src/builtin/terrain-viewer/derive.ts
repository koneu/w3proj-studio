// The files derived from the terrain and its doodads: pathing (war3map.wpm), shadows (war3map.shd), the
// minimap (war3mapMap.blp) and its icons (war3map.mmp). The open terrain editor writes them from what it has
// loaded; with no editor open, a rebuild reads the project's files instead (`deriveFromProject`), so a tab the
// person closed stays closed.

import type { W3Api } from "../../extensions/api";
import { errorText, isNotFoundError } from "../../lib/oserror";
import type { TerrainToolGroup } from "../../extensions/services";
import { parseW3e, type Terrain } from "../../lib/terrain/w3e";
import { isTerrainText, readTerrainBytes, w3eFromText } from "../../lib/terrain/w3etext";
import { sameIcons, type MinimapIcon } from "../../lib/terrain/minimapicons";
import { buildMinimap, buildMinimapIcons, graphicsMode, minimapSettings } from "./minimapgen";
import { buildPathingMap, readMapJson, specialsOf, type SpecialDoodad } from "./pathmap";
import { doodadTypes, predictShadows, readSpecialShadows, shadowVerdict, type ShadowStats } from "./shadowmap";
import { updateShadows } from "./shadows";
import { loadPlacedFile } from "./placement";
import { loadOpenState, mergeOpenPathing, partialMask, type PartialMask } from "../../lib/terrain/openset";
import type { Placed, loadSkins } from "./objectskins";
import { Facts, INPUTS_FILE, isSplit, notRecordedText, saveInputs, type Section } from "./derivedinputs";
import { factSkins } from "./projectfiles";
import { requireMap } from "../../lib/formats/mapdoc";

export type Skins = Awaited<ReturnType<typeof loadSkins>>;

/** Edits a JSON-backed map file in either project form; `change` returning false skips the write. A file the project
 *  doesn't list is skipped; one that is listed but can't be read, parsed or decoded throws, before anything is written. */
export async function editMapDoc(w3: W3Api, name: string, change: (d: Record<string, unknown>) => void | boolean) {
  const root = requireMap(w3).root, path = `map/${name}`;
  const files = new Set(w3.workspace.files().map((f) => f.path.toLowerCase()));
  const hasJson = files.has(`${path}.json`.toLowerCase());
  if (!hasJson && !files.has(path.toLowerCase())) return;
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(hasJson ? await w3.workspace.readText(`${path}.json`) : await w3.backend.invoke<string>("codec_decode", { root, path })) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`${name} can't be read (${errorText(e)}); nothing was changed`);
  }
  if (change(d) === false) return;
  if (hasJson) await w3.workspace.writeText(`${path}.json`, await w3.backend.invoke<string>("codec_canonicalize", { root, path: `${path}.json`, text: JSON.stringify(d) }));
  else await w3.backend.invoke("codec_write", { root, path, text: JSON.stringify(d) });
}

/** Why a map file `editMapDoc` would edit can't be read: it is in the project (as `map/<name>.json` or raw) but its
 *  text can't be read, parsed or decoded. Null when it reads, and when it is absent (editMapDoc skips that). A step
 *  that must change every such file (a resize) asks first: editMapDoc on its own skips an unreadable file as absent. */
export async function mapDocProblem(w3: W3Api, name: string): Promise<string | null> {
  const files = new Set(w3.workspace.files().map((f) => f.path.toLowerCase()));
  const path = `map/${name}`, root = w3.workspace.project()?.root;
  try {
    if (files.has(`${path}.json`.toLowerCase())) JSON.parse(await w3.workspace.readText(`${path}.json`));
    else if (files.has(path.toLowerCase()) && root) JSON.parse(await w3.backend.invoke<string>("codec_decode", { root, path }));
    return null;
  } catch (e) {
    return `${name} can't be read (${errorText(e)})`;
  }
}

/** What a project whose map info is there but can't be read (`problem`, from mapDocProblem) is told: its terrain is
 *  read-only, up front, rather than an edit refused when it's saved. */
export function infoLockText(problem: string): string {
  return `This map is read-only: ${problem}. Saving objects, start locations or the tileset writes that file, so the terrain isn't edited here.`;
}

/** Why the terrain at `path` opens read-only: it is the project's own (`own`) and the project's war3map.w3i is there
 *  but can't be read. Null when it can be edited (or isn't edited here at all: a chapter's terrain inside its campaign project, chapterterrain.ts), a map
 *  info that reads, or none (absent is not unreadable). */
export async function terrainInfoLock(w3: W3Api, path: string, own: string | null): Promise<string | null> {
  if (!own || path !== own) return null;
  const problem = await mapDocProblem(w3, "war3map.w3i");
  return problem ? infoLockText(problem) : null;
}

/** Throws when the doodads' or destructables' object data is there but can't be read: the shadows would be made from the
 *  wrong models (a custom type's none at all), and written over good ones. */
async function requireShadowTypes(w3: W3Api): Promise<void> {
  for (const name of ["war3map.w3d", "war3map.w3b", "war3mapSkin.w3d", "war3mapSkin.w3b"]) {
    const problem = await mapDocProblem(w3, name);
    if (problem) throw new Error(problem);
  }
}

/** Why the shadow map (war3map.shd) can't be read; null when it reads or is absent. */
export async function shadowFileProblem(w3: W3Api): Promise<string | null> {
  return w3.workspace.readBytes("map/war3map.shd").then(() => null, (e) => (isNotFoundError(e) ? null : `war3map.shd can't be read (${errorText(e)})`));
}

/** The minimap icons (war3map.mmp) of the placed units on a terrain, written only when they
 *  differ from the stored ones by more than order and rounding. */
export async function updateMinimapIcons(w3: W3Api, t: Terrain, units: Placed[], build = buildMinimapIcons) {
  try {
    const files = new Set(w3.workspace.files().map((f) => f.path.toLowerCase()));
    const present = files.has("map/war3map.mmp.json") || files.has("map/war3map.mmp");
    let stored: { icons?: MinimapIcon[] } | null = null;
    if (present) {
      try {
        const raw = await readMapJson<unknown>(w3, "war3map.mmp");
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("not a minimap icon file");
        const doc = raw as { icons?: unknown };
        if (doc.icons !== undefined && !Array.isArray(doc.icons)) throw new Error("not a minimap icon file");
        stored = doc as { icons?: MinimapIcon[] };
      } catch (e) {
        throw new Error(`the file is unreadable (${errorText(e)}); it was left as it is`);
      }
    }
    const icons = await build(w3, t, units);
    if (!stored) {
      const text = JSON.stringify({ format: "w3proj.minimap/1", version: 0, icons });
      const root = requireMap(w3).root;
      await w3.workspace.writeText("map/war3map.mmp.json", await w3.backend.invoke<string>("codec_canonicalize", { root, path: "map/war3map.mmp.json", text }));
    } else if (!sameIcons(icons, stored.icons ?? [])) {
      await editMapDoc(w3, "war3map.mmp", (d) => { d.icons = icons; });
    }
  } catch (e) {
    w3.window.showError(`The minimap icons (war3map.mmp) couldn't be updated: ${errorText(e)}`);
  }
}

/** How far beyond the open subterrains (world units, 16 tiles) a partial load's derived files take doodads from: past
 *  the halo, which picks by position (2 corners), a doodad still reaches in by its pathing texture (the game's largest,
 *  48 × 16 cells, about 810 from its middle) or its shadow (a model 1000 high at the default sun's 30 degrees, about
 *  1750 long). Every doodad within it counts, whatever its type: their pathing and shadows are made anyway, and only
 *  the open part's are kept. */
export const REACH = 2048;

/** The doodads and special doodads a partial load's derived files take besides the load's own (terrain_reach_doodads). */
export interface ReachDoodads { doodads: Placed[]; specials: SpecialDoodad[] }

/** The doodads outside a partial load within `REACH` of an open subterrain (crates/w3proj terrain_open.rs
 *  reach_doodads): none for a flat project or with every subterrain open. Throws when they can't be read. */
export async function reachDoodads(w3: W3Api, root: string): Promise<ReachDoodads> {
  const text = await w3.backend.invoke<string | null>("terrain_reach_doodads", { root, reach: REACH });
  if (text == null) return { doodads: [], specials: [] };
  const doc = JSON.parse(text) as Record<string, unknown>;
  if (!Array.isArray(doc.doodads)) throw new Error("the doodads near the open subterrains aren't a doodad file");
  return { doodads: doc.doodads as Placed[], specials: specialsOf(doc) };
}

export interface DeriveSources {
  /** The terrain and doodads to derive from. */
  now: Terrain;
  doodads: Placed[];
  /** The doodad file's special doodads (caves, collapsed cliffs), stamped into the pathing. */
  specials: SpecialDoodad[];
  /** What the stored shadow map was made from: only cells whose prediction changed since are updated. */
  baseTerrain: Terrain;
  baseDoodads: Placed[];
  /** The placed units, for the minimap icons; null when the map has no units file (no icons are written). */
  units: Placed[] | null;
  skins: Skins;
  baseOf: (id: string) => string | undefined;
  /** A game file or the map's import of it. */
  read: (path: string) => Promise<Uint8Array>;
  /** The tool groups' changes to the generated pathing map (manual overrides). */
  filterPathing: (wpm: Uint8Array) => void | Promise<void>;
  /** Something changed since the minimap was last drawn. */
  minimapStale: boolean;
  /** The minimap was written. */
  minimapWritten?: () => void;
  /** False once the project the files are for was closed: nothing more is written. */
  stillOpen?: () => boolean;
  /** Made from an editor's edits not saved yet: they don't follow the project's files, so that isn't recorded. */
  unsaved?: boolean;
  /** A partial load (Open Subterrains…): only the open subterrains' share is made (the pathing map's cells there; the
   *  shadows change only where the open ground and doodads did), the minimap and its icons, which need the whole map,
   *  are left as they are, and the record says the files follow part of the map (the backend's derived_sources). */
  partial?: PartialMask | null;
  /** The game's facts taken from the project's record instead of the game (derivedinputs.ts; `w3proj rebuild` without
   *  the game). Absent: a split project's are recorded as they are read, and written into the record afterwards. */
  facts?: Partial<Record<Section, Facts>>;
}

/** The settings a section's files are made with, which a replay of the record applies (derivedinputs.ts). */
export const SECTION_SETTINGS: Record<Section, string[]> = {
  pathing: ["terrain.pathing.deepWater"],
  shadows: ["terrain.shadows.sunAzimuth", "terrain.shadows.sunElevation", "game.graphicsMode"],
};

/** Notes the settings `section` is made with in `facts` (recording). */
function noteSettings(w3: W3Api, facts: Facts | undefined, section: Section) {
  if (!facts || facts.replaying) return;
  for (const key of SECTION_SETTINGS[section]) facts.settings[key] = key === "game.graphicsMode" ? graphicsMode(w3) : w3.settings.get(key);
}

/** Writes pathing, shadows and the minimap as the settings ask; each failure is shown and the others go on. When all
 *  went through, records what terrain and doodad files they follow (w3proj::derived: `w3proj pack` outside the app
 *  refuses them once those change again). */
export async function writeDerived(w3: W3Api, s: DeriveSources) {
  // Each run's time as a performance measure "w3.derive" (scripts/measure-subterrains.mjs reads them).
  const started = performance.now();
  try {
    await writeDerivedNow(w3, s);
  } finally {
    performance.measure("w3.derive", { start: started, end: performance.now() });
  }
}

async function writeDerivedNow(w3: W3Api, s: DeriveSources) {
  const cfg = <T,>(key: string) => w3.settings.get<T>(`terrain.${key}`);
  const gone = () => s.stillOpen?.() === false;
  // Taken before anything is made: a terrain or doodad file written meanwhile shows as changed since.
  const root = w3.workspace.project()?.root;
  const sources = root && !s.unsaved ? await w3.backend.invoke<Record<string, string>>("derived_sources", { root }).catch(() => null) : null;
  let failed = false;
  // A partial load: the doodads that reach into the open part from beyond the halo (a large pathing texture, a long
  // shadow) count too, in the shadows' before and after alike (they aren't edited here). Without them the open part's
  // cells at the seam would lose their pathing and shadows, so pathing and shadows wait when they can't be read.
  let reach: ReachDoodads = { doodads: [], specials: [] };
  if (s.partial && root && (cfg<boolean>("pathing.regenerate") || cfg<boolean>("shadows.update"))) {
    try {
      reach = await reachDoodads(w3, root);
    } catch (e) {
      w3.window.showError(`Pathing (war3map.wpm) and shadows (war3map.shd) weren't updated: the doodads near the open subterrains couldn't be read (${errorText(e)}).`);
      return;
    }
    if (gone()) return;
  }
  const doodads = reach.doodads.length ? [...s.doodads, ...reach.doodads] : s.doodads;
  const baseDoodads = reach.doodads.length ? [...s.baseDoodads, ...reach.doodads] : s.baseDoodads;
  const specials = reach.specials.length ? [...s.specials, ...reach.specials] : s.specials;
  // A split project's game facts, recorded for a clone without the game (derivedinputs.ts); a section only once its
  // file was made from them.
  const facts = s.facts ?? (root && isSplit(w3) ? { pathing: Facts.recording(), shadows: Facts.recording() } : {});
  const recorded: Partial<Record<Section, Facts>> = {};
  if (cfg<boolean>("pathing.regenerate")) try {
    noteSettings(w3, facts.pathing, "pathing");
    const { wpm: made, missing, fellBack } = await buildPathingMap(w3, s.now, doodads, s.read, cfg<number>("pathing.deepWater"), specials, facts.pathing);
    if (facts.pathing?.replaying && facts.pathing.missing.size) throw new Error(notRecordedText(facts.pathing));
    if (facts.pathing && !facts.pathing.replaying) recorded.pathing = facts.pathing;
    await s.filterPathing(made);
    // A partial load: outside the open subterrains the stored cells stay (absent is made whole; unreadable throws).
    const listed = s.partial && w3.workspace.files().some((f) => f.path.toLowerCase() === "map/war3map.wpm");
    const wpm = s.partial ? mergeOpenPathing(made, listed ? await w3.workspace.readBytes("map/war3map.wpm") : null, s.partial) : made;
    if (gone()) return;
    await w3.workspace.writeBytes("map/war3map.wpm", wpm);
    const said = [
      ...(fellBack.length ? [`${fellBack.map(([a, b]) => `${a} (used their type's own ${b} instead)`).join(", ")} not found`] : []),
      ...(missing.length ? [`no pathing texture for ${missing.join(", ")}; those doodads don't block`] : []),
    ];
    if (said.length) w3.window.showWarning(`Pathing map: ${said.join("; ")}. The Problems view lists the object data that names them.`);
  } catch (e) {
    failed = true;
    w3.window.showError(`The pathing map (war3map.wpm) couldn't be regenerated: ${(e as Error).message ?? e}`);
  }
  // Shadows: only cells whose prediction changed since the last save.
  if (cfg<boolean>("shadows.update")) try {
    await requireShadowTypes(w3);
    const sun = { azimuth: cfg<number>("shadows.sunAzimuth"), elevation: cfg<number>("shadows.sunElevation") };
    // One set of failed models for both: a model read for one and not the other would wipe (or stamp) its shadow.
    const failedModels = new Set<string>();
    const statsBefore: ShadowStats = { wanted: 0, unreadable: 0, failed: failedModels };
    const statsAfter: ShadowStats = { wanted: 0, unreadable: 0, failed: failedModels };
    const sf = facts.shadows;
    noteSettings(w3, sf, "shadows");
    const { skins, baseOf } = sf ? await factSkins(w3, sf, async () => ({ skins: s.skins, baseOf: s.baseOf })) : s;
    // The special doodads aren't edited: the same for both.
    const specialCasts = await readSpecialShadows(w3, specials, skins, s.read, sf);
    const before = await predictShadows(s.baseTerrain, baseDoodads, skins, baseOf, s.read, sun, undefined, () => graphicsMode(w3), statsBefore, specialCasts, sf);
    const after = await predictShadows(s.now, doodads, skins, baseOf, s.read, sun, undefined, () => graphicsMode(w3), statsAfter, specialCasts, sf);
    const verdicts = [shadowVerdict(statsBefore, baseDoodads.length, doodadTypes(skins)), shadowVerdict(statsAfter, doodads.length, doodadTypes(skins))];
    if (sf?.replaying && sf.missing.size) verdicts.push({ write: false, leftOut: 0, problem: notRecordedText(sf) });
    const refused = verdicts.find((v) => !v.write);
    if (refused) {
      // The stored file stays as it is: an update from unreadable models would take the baked doodad shadows out.
      failed = true;
      w3.window.showWarning(`The shadow map (war3map.shd) was left as it is: ${refused.problem}.`);
    } else {
      // Absent is made anew; there but unreadable is an error, not written over.
      const listed = w3.workspace.files().some((f) => f.path.toLowerCase() === "map/war3map.shd");
      const stored = listed ? await w3.workspace.readBytes("map/war3map.shd") : null;
      const shd = updateShadows(stored, before, after);
      if (gone()) return;
      if (!stored || shd.some((v, i) => v !== stored[i])) await w3.workspace.writeBytes("map/war3map.shd", shd);
      if (sf && !sf.replaying) recorded.shadows = sf;
      const leftOut = statsAfter.unreadable;
      if (leftOut) w3.window.showWarning(`Shadow map: ${leftOut} doodad${leftOut === 1 ? "" : "s"} left out, their models couldn't be read; their shadows weren't updated.`);
    }
  } catch (e) {
    failed = true;
    w3.window.showError(`The shadow map (war3map.shd) couldn't be updated: ${(e as Error).message ?? e}`);
  }
  // The minimap is redrawn when something changed since the last save (by default).
  // A partial load leaves the minimap and its icons as they are: they show the whole map.
  const minimapMode = s.partial ? "never" : cfg<string>("minimap.regenerate");
  if (minimapMode === "always" || (minimapMode !== "never" && s.minimapStale)) {
    try {
      const blp = await buildMinimap(w3, s.now, s.doodads, s.read, minimapSettings(w3), cfg<number>("minimap.jpegQuality"));
      if (gone()) return;
      await w3.workspace.writeBytes("map/war3mapMap.blp", blp);
      s.minimapWritten?.();
    } catch (e) {
      failed = true;
      w3.window.showError(`The minimap (war3mapMap.blp) couldn't be regenerated: ${(e as Error).message ?? e}`);
    }
  }
  // Its icons (gold mines, neutral buildings, start locations) follow the placed units;
  // written only when they differ from the stored ones by more than order and rounding.
  if (minimapMode !== "never" && s.units && !gone()) await updateMinimapIcons(w3, s.now, s.units);
  // Made from part of the map or from unsaved edits: added to the record, not in place of it.
  if (root && (recorded.pathing || recorded.shadows) && !gone()) {
    await saveInputs(w3, root, recorded, !!s.partial || !!s.unsaved).catch((e) => w3.window.showWarning(`Couldn't record the game's facts pathing and shadows were made from in ${INPUTS_FILE} (${errorText(e)}): a clone without the game can't make them.`));
  }
  if (root && sources && !failed && !gone() && w3.workspace.project()?.root === root) {
    await w3.backend.invoke("derived_record", { root, sources }).catch((e) => w3.window.showWarning(`Couldn't record what pathing, shadows and the minimap were made from (${(e as Error).message ?? e}): \`w3proj pack\` may take them for outdated.`));
  }
}

/** Calculate Shadows (the World Editor's Calculate Shadows and Save Map): war3map.shd made again in whole from the
 *  project's saved terrain and doodads, not only where edits changed it, with the sun of the settings. `stored` is the
 *  file as it is (null when absent; unreadable is an error: the caller decides about writing over it). `facts`: the
 *  game's facts recorded as they are read (the caller saves them with the file: saveInputs), or replayed from the
 *  project's record (derivedinputs.ts); a replay that lacks some isn't to be written (`problem` says which). */
export async function fullShadows(w3: W3Api, opts: {
  terrainPath: string;
  objects: () => Promise<{ skins: Skins; baseOf: (id: string) => string | undefined }>;
  read: (path: string) => Promise<Uint8Array>;
  facts?: Facts;
}): Promise<{ shd: Uint8Array; stored: Uint8Array | null; write: boolean; leftOut: number; problem?: string }> {
  const path = opts.terrainPath, facts = opts.facts;
  const now = parseW3e(await readTerrainBytes(path, { readText: () => w3.workspace.readText(path), readBytes: () => w3.workspace.readBytes(path) }));
  await requireShadowTypes(w3);
  // A doodads file that's there but can't be read stops it: shadows without its trees would be written over good ones.
  const [dooFile, objects] = await Promise.all([loadPlacedFile(w3, "war3map.doo", "doodads"), facts ? factSkins(w3, facts, opts.objects) : opts.objects()]);
  noteSettings(w3, facts, "shadows");
  const cfg = <T,>(key: string) => w3.settings.get<T>(`terrain.${key}`);
  const sun = { azimuth: cfg<number>("shadows.sunAzimuth"), elevation: cfg<number>("shadows.sunElevation") };
  const stats: ShadowStats = { wanted: 0, unreadable: 0 };
  const specials = await readSpecialShadows(w3, specialsOf(dooFile?.doc), objects.skins, opts.read, facts);
  const shd = await predictShadows(now, dooFile?.list ?? [], objects.skins, objects.baseOf, opts.read, sun, undefined, () => graphicsMode(w3), stats, specials, facts);
  const verdict = facts?.replaying && facts.missing.size ? { write: false, leftOut: 0, problem: notRecordedText(facts) } : shadowVerdict(stats, dooFile?.list.length ?? 0, doodadTypes(objects.skins));
  const listed = w3.workspace.files().some((f) => f.path.toLowerCase() === "map/war3map.shd");
  const stored = listed ? await w3.workspace.readBytes("map/war3map.shd") : null;
  return { shd, stored, ...verdict };
}

/** The terrain and doodads the project's last record of the derived files was made from, kept beside it by the backend
 *  (`derived_base`: a sync from a map and `w3proj rebuild` keep a copy); null when no copy is the record's (the app
 *  recorded later, a split terrain, a project from before). */
export async function lastRecordedState(w3: W3Api, root: string): Promise<{ terrain: Terrain; doodads: Placed[] } | null> {
  const base = await w3.backend.invoke<{ terrain: string; doodads: string | null } | null>("derived_base", { root });
  if (!base) return null;
  const bytes = new Uint8Array(await w3.backend.invoke<ArrayBuffer>("derived_base_terrain", { root }));
  const terrain = parseW3e(isTerrainText(base.terrain) ? w3eFromText(new TextDecoder().decode(bytes)) : bytes);
  const doodads = base.doodads === null ? [] : ((JSON.parse(base.doodads) as { doodads?: Placed[] }).doodads ?? []);
  return { terrain, doodads };
}

/** Shadows updated as the app does after an edit: only the cells whose prediction differs between the last record's
 *  terrain and doodads (`base`) and the saved ones, so the cells the World Editor baked elsewhere stay. `shd` is the
 *  stored file with those cells replaced; without a stored file there is nothing to keep and it is the whole prediction
 *  (as `fullShadows`). The same result shape. */
export async function updatedShadows(w3: W3Api, base: { terrain: Terrain; doodads: Placed[] }, opts: {
  terrainPath: string;
  objects: () => Promise<{ skins: Skins; baseOf: (id: string) => string | undefined }>;
  read: (path: string) => Promise<Uint8Array>;
}): Promise<{ shd: Uint8Array; stored: Uint8Array | null; write: boolean; leftOut: number; problem?: string }> {
  const path = opts.terrainPath;
  const now = parseW3e(await readTerrainBytes(path, { readText: () => w3.workspace.readText(path), readBytes: () => w3.workspace.readBytes(path) }));
  await requireShadowTypes(w3);
  const [dooFile, objects] = await Promise.all([loadPlacedFile(w3, "war3map.doo", "doodads"), opts.objects()]);
  const cfg = <T,>(key: string) => w3.settings.get<T>(`terrain.${key}`);
  const sun = { azimuth: cfg<number>("shadows.sunAzimuth"), elevation: cfg<number>("shadows.sunElevation") };
  // One set of failed models for both, as writeDerived: a model read for one and not the other would wipe its shadow.
  const failedModels = new Set<string>();
  const statsBefore: ShadowStats = { wanted: 0, unreadable: 0, failed: failedModels };
  const statsAfter: ShadowStats = { wanted: 0, unreadable: 0, failed: failedModels };
  const specials = await readSpecialShadows(w3, specialsOf(dooFile?.doc), objects.skins, opts.read);
  const doodads = dooFile?.list ?? [];
  const before = await predictShadows(base.terrain, base.doodads, objects.skins, objects.baseOf, opts.read, sun, undefined, () => graphicsMode(w3), statsBefore, specials);
  const after = await predictShadows(now, doodads, objects.skins, objects.baseOf, opts.read, sun, undefined, () => graphicsMode(w3), statsAfter, specials);
  const verdicts = [shadowVerdict(statsBefore, base.doodads.length, doodadTypes(objects.skins)), shadowVerdict(statsAfter, doodads.length, doodadTypes(objects.skins))];
  const refused = verdicts.find((v) => !v.write);
  const listed = w3.workspace.files().some((f) => f.path.toLowerCase() === "map/war3map.shd");
  const stored = listed ? await w3.workspace.readBytes("map/war3map.shd") : null;
  if (refused) return { shd: after, stored, write: false, leftOut: statsAfter.unreadable, problem: refused.problem };
  return { shd: updateShadows(stored, before, after), stored, write: true, leftOut: statsAfter.unreadable };
}

/** The derived files of a project with no terrain editor open, from its saved files: what a tool's edit
 *  changed is there already. `from` is the state before the edits (shadows are updated from there).
 *  Nothing is opened. Throws when the terrain can't be read; the parts' own failures are shown. */
export async function deriveFromProject(w3: W3Api, opts: {
  terrainPath: string;
  from: { terrain?: Terrain; doodads: Placed[] };
  objects: () => Promise<{ skins: Skins; baseOf: (id: string) => string | undefined }>;
  read: (path: string) => Promise<Uint8Array>;
  groups: TerrainToolGroup[];
  stillOpen: () => boolean;
  /** writeDerived's: replayed facts instead of the game's. */
  facts?: Partial<Record<Section, Facts>>;
}) {
  const path = opts.terrainPath;
  const now = parseW3e(await readTerrainBytes(path, { readText: () => w3.workspace.readText(path), readBytes: () => w3.workspace.readBytes(path) }));
  const [dooFile, unitsFile, objects] = await Promise.all([
    // Absent is null; a file that's there but can't be read fails the rebuild, rather than writing a pathing map
    // without its doodads (or icons without its units) over a good one.
    loadPlacedFile(w3, "war3map.doo", "doodads"),
    loadPlacedFile(w3, "war3mapUnits.doo", "units"),
    opts.objects(),
  ]);
  const doodads = dooFile?.list ?? [];
  // A split project with subterrains closed: what the backend gave is the open part (openset.ts).
  const root = w3.workspace.project()?.root;
  const split = w3.workspace.files().some((f) => f.path.toLowerCase() === "map/terrain/terrain.json");
  const state = root && split ? await loadOpenState((cmd, args) => w3.backend.invoke(cmd, args), root) : null;
  if (state?.error) throw new Error(state.error);
  await writeDerived(w3, {
    partial: partialMask(state, now.width, now.height),
    now, doodads, specials: specialsOf(dooFile?.doc),
    baseTerrain: opts.from.terrain ?? now,
    baseDoodads: opts.from.doodads,
    units: unitsFile?.list ?? null,
    ...objects,
    read: opts.read,
    filterPathing: async (wpm) => {
      const v = new DataView(wpm.buffer, wpm.byteOffset);
      const w = v.getUint32(8, true), h = v.getUint32(12, true);
      for (const g of opts.groups) await g.filterSavedPathing?.(wpm.subarray(16), w, h);
    },
    // A rebuild follows an edit.
    minimapStale: true,
    stillOpen: opts.stillOpen,
    facts: opts.facts,
  });
}
