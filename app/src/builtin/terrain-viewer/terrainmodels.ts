// The models the terrain view plans from the ground itself, as they load: the cliffs (from the game's cliff types),
// the shoreline foam (from the tileset's water) and the ground foliage (HD). Taken out of the terrain editor
// (index.ts); each plan keeps its own generation, so a slow older one never draws over a newer one, and nothing is
// drawn once the view is closed (foliage) or after a newer plan started (all three).

import type { W3Api } from "../../extensions/api";
import { h } from "../../workbench/dom";
import { bounds } from "../../lib/model/renderer";
import { parseSlk } from "../../lib/formats/text";
import { drawnGroundTiles, heightAt, type Terrain } from "../../lib/terrain/w3e";
import type { PartialMask } from "../../lib/terrain/openset";
import { specialCliffTiles, type TileRect } from "./specials";
import { CliffPlanner, type CliffRequest, type CliffType } from "./cliffs";
import { CLIFF_SHORE_WAVES, ROLLING_SHORE_WAVES } from "./lighting";
import { planShoreline, type ShoreModels } from "./shoreline";
import { FOLIAGE_DELAY_MS, FOLIAGE_MIP_CAP, foliageInstances, foliageLevel, foliageWind, foliageTileAt, parseFoliage, planFoliage, type FoliageLevel, type FoliageTable } from "./foliage";
import type { ObjectLoader } from "./objects";
import type { ObjectBatch, TerrainRenderer } from "./renderer";

/** A cliff request's batch as drawn, or why its model didn't load. */
interface CliffBatch { batch?: ObjectBatch; error?: string }

/** The game's cliff types (TerrainArt\CliffTypes.slk) and which of its files the view's graphics mode draws. */
export interface CliffData { types: Map<string, CliffType>; exists: (p: string) => boolean }

/** CliffData from CliffTypes.slk's text and the game's file list. Stored paths look like
 *  "War3.w3mod:_HD.w3mod:Doodads/…". Only the art layers of the current graphics mode count: HD has cliff variations
 *  the classic art lacks. */
export function cliffDataOf(slk: string, list: readonly string[], mode: string): CliffData {
  const types = new Map(parseSlk(slk).filter((r) => r.cliffID).map((r) => [r.cliffID, r as unknown as CliffType]));
  const skip = mode === "sd" ? /_(hd|de)\.w3mod:/i : mode === "hd" ? /_de\.w3mod:/i : null;
  const files = new Set(list.filter((p) => !skip?.test(p)).map((p) => p.slice(p.lastIndexOf(":") + 1).toLowerCase()));
  return { types, exists: (p) => files.has(p.replace(/\\/g, "/").toLowerCase()) };
}

/** What the terrain models need of the editor that holds them. */
export interface TerrainModelsHost {
  w3: W3Api;
  /** The view's terrain: edited in place by the editor, read here at each plan. */
  terrain: Terrain;
  /** A partial load (Open Subterrains…): nothing is planned in the closed subterrains. */
  partial: PartialMask | null;
  partialHiddenAt(x: number, y: number): boolean;
  partialHiddenTiles(): number[];
  loader: Pick<ObjectLoader, "loadModels">;
  renderer: Pick<TerrainRenderer, "setGroup" | "setCliffTiles" | "batches" | "fixedDrawn" | "groupShown">;
  redraw(): void;
  disposed(): boolean;
  /** The graphics mode the art comes in ("sd": no foliage). */
  artMode(): string;
  /** Whether View > Foliage shows it (hidden, it isn't planned). */
  foliageShown(): boolean;
  /** The tileset's own ground tiles, once read (groundart.ts). */
  ownTiles(): string[] | undefined;
  /** The map's lighting flags (the shoreline's waves), once read. */
  lightingFlags(): number | undefined;
  /** The tiles the special doodads cover, as last drawn: no cliff models there. */
  specialRects(): readonly TileRect[];
  /** A cliff plan was made (before its models load): the specials are drawn again when their look changed. */
  specialsAfterPlan(): void;
  /** The ground tiles a cliff plan draws past the map's list (CliffPlan's extraGround, SD): their textures are loaded. */
  extraGroundTiles?(tiles: readonly string[]): void;
}

/** One terrain view's cliffs, shoreline and foliage. */
export class TerrainModels {
  readonly cliffInfo = h("div.muted", {}, "Loading cliffs…");
  readonly foliageInfo = h("div.muted", {}, "");
  /** Cliff types and the game's file list, once loaded. */
  cliffData: CliffData | null = null;
  /** The tiles the cliffs were last planned without (specialCliffTiles), as a key. */
  cliffsHidden = "";
  /** Bumped per re-plan so a slow older one can't overwrite a newer one. */
  private cliffGen = 0;
  /** The tileset's shoreline models (from Water.slk), once known. */
  private shoreModels: ShoreModels | null = null;
  private shoreGen = 0;
  /** The game's foliage table (Environment\Foliage\Foliage.txt), read on first use; null when it can't be read. */
  private foliageTable: Promise<FoliageTable | null> | null = null;
  /** The cliffs' ground tiles by corner (planCliffs' groundOverrides), as last planned: no foliage there. */
  private foliageOverrides: ReadonlyMap<number, number> = new Map();
  private foliageGen = 0;
  private foliageTimer: ReturnType<typeof setTimeout> | undefined;
  /** Counts the changes of what the foliage stands on (the ground, the cliffs' ground tiles, the loaded models);
   *  `foliagePlanned` is the count and level the drawn foliage was planned for. */
  private foliageVersion = 0;
  private foliagePlanned: { version: number; level: FoliageLevel } | null = null;
  /** Plans running (replanFoliage), for settleView. */
  private foliageRunning = 0;
  private cliffsBusy = false;
  private cliffsAgain = false;
  /** The cliffs as last planned (live plans plan again from it), and the batch (or the error) of each request of the
   *  last plan drawn. */
  private cliffPlanner: CliffPlanner | null = null;
  private cliffBatches = new Map<CliffRequest, CliffBatch>();

  constructor(private readonly host: TerrainModelsHost) {}

  /** The tileset's shoreline models were read: the foam is placed with them. */
  shoreFound(models: ShoreModels) {
    this.shoreModels = models;
    void this.replanShore();
  }

  /** Places shoreline foam where water meets the ground (initially and after edits). */
  readonly replanShore = async () => {
    if (!this.shoreModels) return;
    const { terrain, partial, partialHiddenAt, loader, renderer } = this.host;
    const gen = ++this.shoreGen;
    const flags = this.host.lightingFlags() ?? CLIFF_SHORE_WAVES | ROLLING_SHORE_WAVES;
    const waves = { cliffShores: (flags & CLIFF_SHORE_WAVES) !== 0, rollingShores: (flags & ROLLING_SHORE_WAVES) !== 0 };
    // A partial load draws no shore in the closed subterrains.
    const plan = planShoreline(terrain, this.shoreModels, waves).map((r) => (partial ? { ...r, instances: r.instances.filter((i) => !partialHiddenAt(i.world[12], i.world[13])) } : r));
    const { batches } = await loader.loadModels("shoreline", plan.filter((r) => r.instances.length));
    if (gen !== this.shoreGen) return;
    renderer.setGroup("shoreline", batches);
    this.host.redraw();
  };

  /** What the foliage stands on changed (an import may replace one of its models): planned again when next asked. */
  foliageStale() {
    this.foliageVersion++;
  }

  /** Plans and loads the ground foliage (View > Foliage, HD and the 3.0 art). Hidden, it isn't planned (applyView
   *  hides the group); what was planned stays for when it's shown again, unless the ground changed meanwhile. */
  readonly replanFoliage = async () => {
    clearTimeout(this.foliageTimer);
    this.foliageTimer = undefined;
    this.foliageRunning++;
    try { await this.replanFoliageNow(); } finally { this.foliageRunning--; }
  };

  /** Until no foliage plan waits or runs (at most 30 s: a plan per frame would never end by itself). */
  readonly settleFoliage = async () => {
    for (let i = 0; i < 600 && (this.foliageTimer !== undefined || this.foliageRunning > 0) && !this.host.disposed(); i++) await new Promise((done) => setTimeout(done, 50));
  };

  private async replanFoliageNow() {
    const { w3, terrain, partial, partialHiddenAt, loader, renderer } = this.host;
    const gen = ++this.foliageGen, version = this.foliageVersion;
    const level = foliageLevel(w3.settings.get("terrain.foliage.density"));
    if (this.host.artMode() === "sd" || !this.host.foliageShown() || (this.foliagePlanned?.version === version && this.foliagePlanned.level === level)) return;
    this.foliageTable ??= w3.game.readText("Environment\\Foliage\\Foliage.txt").then(parseFoliage, () => null);
    const table = await this.foliageTable;
    if (gen !== this.foliageGen || this.host.disposed()) return;
    if (!table) { this.foliageInfo.textContent = "Foliage: the game's Environment\\Foliage\\Foliage.txt can't be read"; return; }
    const drawn = drawnGroundTiles(terrain, this.host.ownTiles());
    const plan = planFoliage(terrain, table, { level, tileAt: foliageTileAt(terrain, drawn, this.foliageOverrides), keep: partial ? (x, y) => !partialHiddenAt(x, y) : undefined });
    const { batches, failed } = await loader.loadModels("foliage", plan.models.map((m) => ({ path: m.path, replaceable: {}, instances: [] })));
    if (gen !== this.foliageGen || this.host.disposed()) return;
    // The batches come in the plan's order, without the models that failed.
    const broken = new Set(failed.map((f) => f.index));
    const loaded = plan.models.filter((_, i) => !broken.has(i));
    renderer.setGroup("foliage", batches.map((b, i) => ({ ...b, fixed: foliageInstances(loaded[i], bounds(b.gpu.model)), mipCap: FOLIAGE_MIP_CAP, wind: foliageWind(level, loaded[i].wind) })));
    this.foliagePlanned = { version, level };
    this.foliageInfo.textContent = plan.count ? `Foliage: ${plan.count.toLocaleString()} clumps of ${loaded.length} models${plan.kept < 1 ? ` (${Math.round(plan.kept * 100)} % of the level's: the most a map gets)` : ""}${failed.length ? ` · ${failed.length} failed` : ""}` : "";
    this.foliageInfo.title = failed.map((f) => f.error).join("\n");
    this.host.redraw();
  }

  /** The foliage as planned and as the last frame drew it (the view's state(), for the smoke test). */
  readonly foliageState = () => {
    const { renderer } = this.host;
    const batches = renderer.batches.filter((b) => b.group === "foliage");
    return {
      level: this.foliagePlanned?.level ?? null, models: batches.length,
      clumps: batches.reduce((n, b) => n + (b.fixed ? b.fixed.data.length / 16 : 0), 0),
      /** Models whose clumps sway (a WindStrength above 0 at this level: High only). */
      swaying: batches.filter((b) => (b.wind ?? 0) > 0).length,
      drawn: { ...renderer.fixedDrawn }, shown: renderer.groupShown("foliage"),
      /** The highest clump, and how far the one farthest from its ground stands above or below it. */
      heights: () => {
        let top = -Infinity, off = 0;
        for (const { fixed } of batches) for (let i = 12; fixed && i < fixed.data.length; i += 16) {
          const z = fixed.data[i + 2];
          top = Math.max(top, z);
          off = Math.max(off, Math.abs(z - heightAt(this.host.terrain, fixed.data[i], fixed.data[i + 1])));
        }
        return { top, off };
      },
    };
  };

  /** replanFoliage after a pause (terrain strokes plan it once at their end). */
  private foliageSoon() {
    clearTimeout(this.foliageTimer);
    this.foliageTimer = setTimeout(() => void this.replanFoliage(), FOLIAGE_DELAY_MS);
  }

  /** The ground changed but no cliff did (heights, ground tiles, water): the shore and the foliage follow. With cliffs
   *  replanCliffs does both. */
  readonly groundEdited = () => {
    void this.replanShore();
    this.foliageVersion++;
    this.foliageSoon();
  };

  /** Places cliff models for the current layers (initially and after edits). */
  readonly replanCliffs = async (shore = true, live = false): Promise<void> => {
    if (shore) void this.replanShore();
    if (!this.cliffData) return;
    const { terrain, partial, loader, renderer } = this.host, cliffInfo = this.cliffInfo, data = this.cliffData;
    const gen = ++this.cliffGen;
    const hidden = specialCliffTiles(terrain, this.host.specialRects());
    this.cliffsHidden = [...hidden].join();
    // A partial load places no cliffs in the closed subterrains (their tiles aren't drawn either).
    const noCliffs = partial ? new Set([...hidden, ...this.host.partialHiddenTiles()]) : hidden;
    // A live plan (a stroke's stamp) plans again only round the corners changed since the last plan, and keeps the
    // batches of the requests it keeps; any other plans the whole map and loads every model anew.
    const classic = this.host.artMode() === "sd";
    if (!live || !this.cliffPlanner?.fits(terrain, data.types, data.exists, classic)) this.cliffPlanner = new CliffPlanner(terrain, data.types, data.exists, classic);
    const { requests, groundOverrides, hiddenTiles, extraGround } = live ? this.cliffPlanner.plan(noCliffs) : this.cliffPlanner.full(noCliffs);
    this.host.extraGroundTiles?.(extraGround);
    // The specials take the cliff texture and the layer of their ground.
    this.host.specialsAfterPlan();
    const kept = live ? this.cliffBatches : new Map<CliffRequest, CliffBatch>();
    const shown = new Set(renderer.batches);
    const todo = requests.filter((r) => { const k = kept.get(r); return !k || (k.batch !== undefined && !shown.has(k.batch)); });
    const { batches, failed } = await loader.loadModels("cliffs", todo);
    if (gen !== this.cliffGen || this.host.disposed()) return;
    // A kept batch the view no longer draws (its models may be gone with it): the whole plan again.
    const drawnNow = new Set(renderer.batches), loaded = new Set(todo);
    if (requests.some((r) => { const k = kept.get(r); return !loaded.has(r) && k?.batch !== undefined && !drawnNow.has(k.batch); })) return this.replanCliffs(false);
    const errors = new Map(failed.map((f) => [f.index, f.error]));
    const next = new Map<CliffRequest, CliffBatch>();
    let b = 0;
    todo.forEach((r, i) => next.set(r, errors.has(i) ? { error: errors.get(i) } : { batch: { ...batches[b++], followGround: true } }));
    for (const r of requests) if (!next.has(r)) next.set(r, kept.get(r)!);
    this.cliffBatches = next;
    const entries = requests.map((r) => next.get(r)!);
    renderer.setGroup("cliffs", entries.flatMap((e) => (e.batch ? [e.batch] : [])));
    renderer.setCliffTiles(new Set([...requests.flatMap((r, i) => (entries[i].error !== undefined ? [] : r.tiles)), ...hiddenTiles]), groundOverrides, live);
    this.foliageOverrides = groundOverrides;
    this.foliageVersion++;
    this.foliageSoon();
    const tiles = requests.reduce((n, r) => n + r.tiles.length, 0), failedNow = entries.flatMap((e) => (e.error !== undefined ? [e.error] : []));
    cliffInfo.textContent = `${tiles.toLocaleString()} cliff tiles · ${requests.length} cliff models${failedNow.length ? ` · ${failedNow.length} failed` : ""}`;
    cliffInfo.title = failedNow.join("\n");
    this.host.redraw();
  };

  /** Cliffs during a stroke: one replan at a time and the newest state after it, or a drag faster than
   *  the models load would never see any. The shore, which takes longer, waits for the end of the stroke. */
  readonly liveCliffs = async () => {
    if (this.cliffsBusy) { this.cliffsAgain = true; return; }
    this.cliffsBusy = true;
    try {
      do { this.cliffsAgain = false; await this.replanCliffs(false, true); } while (this.cliffsAgain);
    } finally { this.cliffsBusy = false; }
  };

  /** Reads the game's cliff types and file list, then places the cliffs; a failure says so in the side panel. */
  loadCliffTypes() {
    const { w3 } = this.host;
    Promise.all([w3.game.readText("TerrainArt\\CliffTypes.slk"), w3.game.list()]).then(async ([slk, list]) => {
      this.cliffData = cliffDataOf(slk, list, w3.settings.get<string>("game.graphicsMode") ?? "hd");
      await this.replanCliffs();
    }).catch((e) => { this.cliffInfo.textContent = `Cliffs: ${(e as Error).message ?? e}`; });
  }

  /** The view closed: a foliage plan due or running draws nothing. */
  dispose() {
    clearTimeout(this.foliageTimer);
    this.foliageGen++;
  }
}
