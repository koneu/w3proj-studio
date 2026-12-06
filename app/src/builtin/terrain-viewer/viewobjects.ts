// The terrain view's placed objects, as they load: the first load of the placed files and the object data, the
// rebuilds that draw them (models, markers, the special doodads, the start buildings, the ground marks) and the reload
// after object data or imports were saved. Taken out of the terrain editor (index.ts), which holds the placed files
// (edited there), the selection and the panels: what a rebuild hands back to them goes through the host. Each rebuild
// takes a number, so a slower older one never draws over a newer one, and nothing is drawn once the view is closed.

import type { EditorDocument, W3Api } from "../../extensions/api";
import { decodeImage } from "../../lib/image/index.ts";
import { readMapDoc } from "../../lib/formats/mapdoc";
import { TEAM_COLORS, type Vec3 } from "../../lib/model/renderer";
import { skinTextures } from "../../lib/model/replaceable";
import type { Terrain } from "../../lib/terrain/w3e";
import { isUprooted } from "../../lib/terrain/owner";
import { cliffList } from "./cliffs";
import { changedTypes, DebouncedReload } from "./filewatch";
import { worldSphere } from "../../lib/model/frustum";
import { instancePhase } from "./animvariety";
import { loadSkins, placement, withObjectArt, type LoadProblem, type ObjectLoader, type Placed, type Skin, type Stray } from "./objects";
import { doodadLooks, unitLooks } from "./objheights";
import { specialsOf, type PathImage } from "./pathmap";
import { loadPlacedFile, type PlacedFile } from "./placement";
import { mapObjectData, readFile } from "./projectfiles";
import type { Marker, ObjectBatch, ObjectInstance, TerrainRenderer } from "./renderer";
import { specialBase, specialCliffTiles, specialCliffType, specialFootprints, specialPlacements, specialTextures, specialTileCliffType, specialTiles, type TileRect } from "./specials";
import { loadSplatTable, planSplats, splatTextureFiles, type SplatDef } from "./splats";
import { playerRaces, startPreviews, startPreviewKey, START_PREVIEW_ALPHA } from "./startpreview";
import type { CliffData } from "./terrainmodels";

/** The placed objects' types: their skins (models, scales, …) and each custom type's base. */
export interface ObjectContext { skins: Awaited<ReturnType<typeof loadSkins>>; bases: Map<string, string> }

/** What the placed objects need of the editor that holds them. */
export interface ViewObjectsHost {
  w3: W3Api;
  doc: EditorDocument;
  terrain: Terrain;
  loader: Pick<ObjectLoader, "load">;
  renderer: Pick<TerrainRenderer, "setGroup" | "setMarkers" | "setSplats" | "setSplatTexture" | "batches" | "showEditorOnly" | "terrainRevision">;
  /** A project's terrain has placed objects from the project's object data; a game map's view has none. */
  projectObjects: boolean;
  disposed(): boolean;
  redraw(): void;
  loadRedraw(): void;
  artLoad<T>(load: Promise<T>): Promise<T>;
  /** Work after a save that settleView waits for. */
  track<T>(job: Promise<T>): Promise<T>;
  // ---- the document: the placed files, held and edited by the editor
  doodads(): PlacedFile | null;
  units(): PlacedFile | null;
  /** The first load read the files and the object data (the types are taken already): the editor takes the files
   *  and applies its rules on opening (hot exit, snap and fix, the files' versions). False: the view closed. */
  opened(df: PlacedFile | null, uf: PlacedFile | null, unread: readonly string[]): Promise<boolean>;
  /** Auto Cycle Random Groups' line on opening, before the first rebuild. False: the view closed. */
  firstCycle(): Promise<boolean>;
  /** After the first rebuild (the doodads' lights the save would give). */
  firstBuilt(df: PlacedFile | null): Promise<void>;
  // ---- how an object is drawn
  team(p: Placed): number;
  drawnZ(p: Placed, moveType?: string, skin?: Skin): number;
  swims(p: Placed, moveType?: string): boolean;
  /** What a unit or item is drawn as (a random group's line, its skin), and a doodad (its skin). */
  shownAs(p: Placed): string | undefined;
  skinShown(p: Placed): string | undefined;
  /** Drawn from a random group's line: the question mark goes above it. */
  questionAbove(p: Placed): boolean;
  /** Cycle Random Groups shows a line: the random pools are read before a rebuild. */
  cycling(): boolean;
  ensureRandomPools(): Promise<void>;
  // ---- the cliffs the special doodads take their look from (terrainmodels.ts)
  cliffData(): CliffData | null;
  cliffsHidden(): string;
  replanCliffs(): void;
  // ---- what a rebuild hands back
  /** The side panel's counts. */
  listed(doodads: number, units: number): void;
  /** The problem list (models that don't load, unknown ids). */
  problemsFound(found: LoadProblem[]): void;
  /** The types placed now, whose footprints moving them needs. */
  typesPlaced(doodads: readonly Placed[], units: readonly Placed[]): void;
  /** The objects' shadows on the ground. */
  shadowObjects(): void;
  /** Drawn: the selection kept on the same entries, the pending one taken, the rings and the minimap again. */
  rebuilt(): void;
  // ---- the reload after a save
  /** The map's imports changed: the loaded art goes, the ground's imported textures are read again. */
  importsChanged(): Promise<void>;
  /** The footprints may have changed: what was read of them goes. */
  pathingChanged(): void;
  /** These placed types look different now. */
  typesChanged(changed: ReadonlySet<string>): void;
  /** The object data couldn't be loaded again. */
  reloadFailed(e: unknown): void;
  // ---- the start buildings
  startHidden(x: number, y: number): boolean;
  /** Asked at each refresh: the start locations as they are now, for the judge of the previews. */
  startsEdited(units: readonly Placed[]): void;
  /** What the judge's answer and the immediate checks depend on besides the lists and the ground: changes with each edit
   *  and each result of the judge. */
  startStamp(): string;
}

/** One terrain view's placed objects as drawn. */
export class ViewObjects {
  /** The types as drawn; null until the first load read them. */
  ctx: ObjectContext | null = null;
  /** Object data being taken in by a reload, until it's drawn. */
  private nextCtx: ObjectContext | null = null;
  /** Each rebuild takes a number: one that is overtaken by a later one drops its result, or an older load finishing
   *  last would draw old skins over new. */
  private rebuildGen = 0;
  /** The number of the last rebuild that drew: equal to rebuildGen when none is on its way (patch needs that). */
  private builtGen = -1;
  /** Stand-ins for the objects that only show as markers (unknown ids, models that didn't load), so they can be
   *  selected like the others. */
  strays: Stray[] = [];
  private unresolvedDoodads: Placed[] = [];
  private unresolvedUnits: Placed[] = [];
  /** The special doodads as last drawn, the tiles they cover (same order), and their cliff textures and heights then
   *  (specialLooks): a cliff re-plan that changes those (the cliff types once known, a cliff type painted, a layer
   *  raised) draws the objects again. The cliff models leave the covered tiles to them. */
  specialsPlaced: Placed[] = [];
  specialRects: TileRect[] = [];
  private specialsLook = "";
  /** The doodad file's specials list the last rebuild drew (as JSON): a file read again with others is the rebuild. */
  private specialsDrawn = "";
  /** Each drawn special's own tile, for the cliff type it takes (specialTileCliffType). */
  private readonly specialTileOf = new WeakMap<Placed, TileRect>();
  /** The specials' footprints by type id (null: unreadable), and what is drawn of them now (for tests). */
  readonly specialSizes = new Map<string, PathImage | null>();
  drawnSpecials: { id: string; x: number; y: number; z: number; model: string }[] = [];
  /** Splats\UberSplatData.slk, once read; splat textures asked for. */
  private splatTable: Promise<Map<string, SplatDef>> | null = null;
  private readonly splatImages = new Set<string>();
  /** Player id → race (war3map.w3i), for the start buildings the start locations show. A file that can't be read
   *  keeps the races last read: they only change what is drawn. */
  private startRaces = new Map<number, number>();
  /** What the previews drawn now were made from (startPreviewKey), and their batches in the units group. */
  private previewKey = "";
  /** What the last refresh looked at (refreshStartPreviews): the same again changes nothing. */
  private previewStamp = "";
  private stampList: readonly Placed[] | null = null;
  private stampRaces: ReadonlyMap<number, number> | null = null;
  previewBatches: ObjectBatch[] = [];
  private previewGen = 0;
  // Object data (models, scales, …), the import list or imported files saved elsewhere (the Object Editor, a Problems
  // fix, the Import Manager): the placed objects are loaded again, imports read anew, and the problem list follows.
  // Waited for by ready(): a tool that follows the save (create_object, then place_objects) sees the new types.
  // Selection, camera, undo steps and the dirty flag aren't touched.
  private importsDue = false;
  private pathingDue = false;
  /** The first load of the placed objects and their types. */
  firstLoad: Promise<void> = Promise.resolve();
  /** The placed objects loaded, and the outside changes taken in since (index.ts reloadFile adds to it). */
  objectsPlaced: Promise<void> = Promise.resolve();
  readonly objectReload: DebouncedReload;

  constructor(private readonly host: ViewObjectsHost) {
    this.objectReload = new DebouncedReload(() => this.reloadNow(), (e) => host.reloadFailed(e));
  }

  /** An outside change being taken in (index.ts reloadFile): objectsPlaced waits for it too. One that fails goes to
   *  `failed` and leaves objectsPlaced settling: a rejected objectsPlaced was a promise nothing caught (an uncaught
   *  error in the page), and every later change chained onto it failed with it. */
  takeChange(change: Promise<unknown>, failed: (e: unknown) => void) {
    this.objectsPlaced = Promise.all([this.objectsPlaced, change.then(() => {}, failed)]).then(() => {});
  }

  /** Starts the first load (a project's terrain only). */
  startFirstLoad() {
    const { host } = this, { w3 } = host;
    if (!host.projectObjects) return;
    this.objectsPlaced = this.firstLoad = Promise.all([
      loadPlacedFile(w3, "war3map.doo", "doodads").catch(() => null),
      loadPlacedFile(w3, "war3mapUnits.doo", "units").catch(() => null),
      loadSkins(w3),
      mapObjectData(w3),
      this.readRaces(),
    ]).then(async ([df, uf, skins, { bases, art, unread }, races]) => {
      if (races) this.startRaces = races.races;
      this.ctx = { skins: withObjectArt(skins, art), bases };
      if (!await host.opened(df, uf, unread)) return;
      if (!await host.firstCycle()) return;
      await this.rebuild();
      await host.firstBuilt(df);
    });
  }

  private readonly marker = (p: Placed, rgb: Vec3): Marker => ({ x: p.position[0], y: p.position[1], z: this.host.drawnZ(p), rgb });
  readonly drawMarkers = () => {
    const { renderer, team } = this.host;
    renderer.setMarkers("doodads", this.unresolvedDoodads.map((p) => this.marker(p, [90, 200, 90])));
    renderer.setMarkers("units", this.unresolvedUnits.filter((p) => p.id !== "sloc").map((p) => this.marker(p, TEAM_COLORS[team(p)][1])));
    // Start locations without their model: hidden with the units, and in game view.
    renderer.setMarkers("starts", this.unresolvedUnits.filter((p) => p.id === "sloc").map((p) => this.marker(p, [255, 255, 255])));
  };
  /** Every selectable placed object: those with a model and the strays. */
  readonly allInstances = (): Stray[] => [...this.host.renderer.batches.flatMap((b) => b.instances.map((inst) => ({ group: b.group, inst }))), ...this.strays];
  /** Those a box or Select All can take: not the start locations while game view leaves them out. */
  readonly shownInstances = (): Stray[] => {
    const { renderer } = this.host;
    return renderer.showEditorOnly ? this.allInstances()
      : [...renderer.batches.filter((b) => !b.editorOnly).flatMap((b) => b.instances.map((inst) => ({ group: b.group, inst }))), ...this.strays.filter((s) => s.inst.pick?.id !== "sloc")];
  };
  readonly findInstance = (entry: Placed): ObjectInstance | null => {
    for (const b of this.host.renderer.batches) for (const inst of b.instances) if (inst.pick?.placed === entry) return inst;
    return this.strays.find((s) => s.inst.pick?.placed === entry)?.inst ?? null;
  };
  /** findInstance for each of many entries (Select All on 20,000 objects): the instances are looked through once, not
   *  once per entry. The same answers: an entry's first instance in the same order. */
  readonly findInstances = (entries: readonly Placed[]): (ObjectInstance | null)[] => {
    if (entries.length < 8) return entries.map(this.findInstance);
    const of = new Map<Placed, ObjectInstance>();
    const add = (inst: ObjectInstance) => { const p = inst.pick?.placed; if (p && !of.has(p)) of.set(p, inst); };
    for (const b of this.host.renderer.batches) for (const inst of b.instances) add(inst);
    for (const s of this.strays) add(s.inst);
    return entries.map((e) => of.get(e) ?? null);
  };

  /** A special's textures: its cliff type's (specialTextures), unless its type names a texture of its own. */
  private readonly specialLook = (p: Placed, skin: Skin | undefined) => {
    const { terrain } = this.host, cliffData = this.host.cliffData();
    if (!cliffData || (skin && Object.keys(skinTextures(skin)).length)) return undefined;
    const tile = this.specialTileOf.get(p);
    const list = cliffList(terrain, cliffData.types);
    const type = tile ? specialTileCliffType(terrain, list, tile) : specialCliffType(terrain, list, p.position[0], p.position[1]);
    return type ? specialTextures(type) : undefined;
  };
  private specialLooks(placed: readonly Placed[], rects: readonly TileRect[]) {
    return placed.map((p, i) => `${this.specialLook(p, undefined)?.key ?? ""}@${specialBase(this.host.terrain, rects[i])}`).join("|");
  }
  /** A cliff plan was made: the specials are drawn again when their look changed. */
  specialsAfterPlan() {
    if (this.specialsPlaced.length && this.specialLooks(this.specialsPlaced, this.specialRects) !== this.specialsLook) void this.rebuild();
  }

  /** The ground marks, from where the buildings are now. */
  readonly showSplats = async () => {
    if (!this.ctx) return;
    const { w3, doc, terrain, renderer } = this.host;
    const { skins, bases } = this.ctx;
    const table = await (this.splatTable ??= loadSplatTable(w3).catch(() => new Map<string, SplatDef>()));
    const splats = planSplats(this.host.units()?.list ?? [], skins, table, (id) => bases.get(id));
    renderer.setSplats(splats.map((s) => ({ x: s.x, y: s.y, scale: s.def.scale, texture: s.def.texture, blend: s.def.blend, color: s.def.color })));
    for (const tex of new Set(splats.map((s) => s.def.texture))) {
      if (this.splatImages.has(tex.toLowerCase())) continue;
      this.splatImages.add(tex.toLowerCase());
      const files = splatTextureFiles(tex, w3.settings.get<string>("game.graphicsMode") ?? "hd");
      const first = async (): Promise<{ buf: Uint8Array; name: string }> => {
        let last: unknown;
        for (const name of files) {
          try { return { buf: await readFile(w3, doc, name, terrain.tileset), name }; } catch (e) { last = e; }
        }
        throw last;
      };
      void this.host.artLoad(first().then(({ buf, name }) => { renderer.setSplatTexture(tex, decodeImage(buf, name)); this.host.loadRedraw(); }, () => {}));
    }
    this.host.redraw();
  };

  private doodadOptions(ctx: ObjectContext) {
    const { host } = this;
    return { baseOf: (id: string) => ctx.bases.get(id), shownAs: host.skinShown, looksOf: (p: Placed, skin: Skin) => doodadLooks(skin.kind, (p as { life?: number }).life) };
  }
  private unitOptions(ctx: ObjectContext) {
    const { host } = this;
    return { baseOf: (id: string) => ctx.bases.get(id), heightOf: (p: Placed, skin: Skin) => host.drawnZ(p, skin.moveType, skin), shownAs: host.shownAs, questionAbove: host.questionAbove,
      looksOf: (p: Placed, skin: Skin) => unitLooks(isUprooted(p), host.swims(p, skin.moveType)) };
  }

  /**
   * Draws entries put on the placed lists or taken off them (the lists are changed already) without loading the whole
   * lists again: only the new entries are loaded, their instances join the batches of the same model, and the taken
   * ones' instances leave theirs. What isn't that simple (a rebuild on its way, Cycle Random Groups, an object without
   * a model or taken off that was drawn as a stand-in, new types without a model) is the full rebuild.
   */
  readonly patch = async (change: { doodads?: { add?: Placed[]; remove?: Placed[] }; units?: { add?: Placed[]; remove?: Placed[] } }): Promise<void> => {
    if (!(await this.tryPatch(change))) await this.rebuild();
  };

  private async tryPatch(change: Parameters<ViewObjects["patch"]>[0]): Promise<boolean> {
    const { host } = this;
    const ctx = this.ctx;
    if (!ctx || this.nextCtx || this.builtGen !== this.rebuildGen || host.cycling()) return false;
    const gen = this.rebuildGen;
    const groups = (["doodads", "units"] as const).map((group) => ({ group, add: change[group]?.add ?? [], remove: change[group]?.remove ?? [] })).filter((g) => g.add.length || g.remove.length);
    if (!groups.length) return true;
    const loaded: { group: "doodads" | "units"; batches: ObjectBatch[] }[] = [];
    for (const g of groups) {
      if (!g.add.length) continue;
      const result = await host.loader.load(g.group, g.add, ctx.skins, g.group === "doodads" ? () => 0 : host.team, g.group === "doodads" ? this.doodadOptions(ctx) : this.unitOptions(ctx));
      // Something without a model (a stand-in, a problem to list) is for the full rebuild.
      if (result.unresolved.length || result.strays.length || result.problems.length) return false;
      // A rebuild began meanwhile: it reads the lists as they are now, so it draws these too.
      if (host.disposed() || gen !== this.rebuildGen || this.nextCtx) return host.disposed() || gen !== this.rebuildGen;
      loaded.push({ group: g.group, batches: result.batches });
    }
    if (host.disposed() || gen !== this.rebuildGen) return true;
    if (this.nextCtx) return false;
    const { renderer } = host;
    // What goes: its instances (and the click helpers following them), found before anything is changed.
    const removed = new Set(groups.flatMap((g) => g.remove));
    const drawn = (b: ObjectBatch) => (b.group === "doodads" || b.group === "units") && !this.previewBatches.includes(b);
    const owners = new Set<ObjectInstance>();
    for (const b of renderer.batches) {
      if (!drawn(b)) continue;
      for (const inst of b.instances) {
        const p = inst.pick?.placed;
        if (!p || !removed.has(p)) continue;
        // A stand-in cube: its problem and marker are the rebuild's to drop.
        if (!inst.pick!.model) return false;
        owners.add(inst);
      }
    }
    const found = new Set([...owners].map((i) => i.pick!.placed));
    if (found.size !== removed.size) return false;
    const touched = new Set<ObjectBatch>();
    if (owners.size) {
      for (const b of renderer.batches) {
        if (!drawn(b)) continue;
        const keep = b.instances.filter((i) => !owners.has(i) && !(i.follows && owners.has(i.follows.owner)));
        if (keep.length !== b.instances.length) { b.instances = keep; touched.add(b); }
      }
    }
    // An entry taken off its list while it loaded (the file read again meanwhile: relist) isn't drawn.
    const listed = loaded.length ? new Set([...(host.doodads()?.list ?? []), ...(host.units()?.list ?? [])]) : null;
    const fresh = new Map<string, ObjectBatch[]>();
    for (const { group, batches } of loaded) {
      for (const all of batches) {
        const instances = all.instances.filter((i) => { const p = (i.follows?.owner ?? i).pick?.placed; return !p || listed!.has(p); });
        if (!instances.length) continue;
        const loadedBatch = instances.length === all.instances.length ? all : { ...all, instances };
        // A start location's model is the editor's, as the rebuild draws it (game view leaves it out).
        const nb = group === "units" ? startsLook(loadedBatch) : loadedBatch;
        const into = renderer.batches.find((b) => b.group === group && drawn(b) && sameBatchKind(b, nb));
        if (into) { into.instances.push(...nb.instances); continue; }
        fresh.set(group, [...(fresh.get(group) ?? []), nb]);
      }
    }
    for (const group of ["doodads", "units"] as const) {
      const now = renderer.batches.filter((b) => b.group === group);
      const gone = now.filter((b) => touched.has(b) && !b.instances.length);
      const add = fresh.get(group) ?? [];
      if (!gone.length && !add.length) continue;
      // The new ones before the start buildings' previews: see-through layers blend in drawing order.
      const own = now.filter((b) => !gone.includes(b) && !this.previewBatches.includes(b));
      renderer.setGroup(group, [...own, ...add, ...now.filter((b) => this.previewBatches.includes(b))]);
    }
    this.redrawn();
    return true;
  }

  /** What a rebuild does after drawing, for a patch, a move or a relist that changed the batches in place: the counts,
   *  the ground marks and shadows, the types placed, the selection and rings (host.rebuilt). */
  private redrawn() {
    const { host } = this;
    const dooFile = host.doodads(), unitsFile = host.units();
    host.listed(dooFile?.list.length ?? 0, unitsFile?.list.length ?? 0);
    void host.artLoad(this.showSplats());
    host.shadowObjects();
    host.typesPlaced(dooFile?.list ?? [], unitsFile?.list ?? []);
    host.rebuilt();
  }

  /** Whether the batches drawn now are a finished rebuild's (and the patches since), which the in-place updates need. */
  private settled(): boolean {
    return !!this.ctx && !this.nextCtx && this.builtGen === this.rebuildGen && !this.host.cycling();
  }
  /** A doodad's or unit's batch the rebuild made (not a start building's preview). */
  private drawnBatch(b: ObjectBatch): boolean {
    return (b.group === "doodads" || b.group === "units") && !this.previewBatches.includes(b);
  }

  /**
   * Draws entries whose pose changed (position, facing, scale, a doodad's fixed-height flag; the lists and the types are
   * as they were) without loading anything: their instances are placed again as the rebuild would place them. What
   * that can't do (a rebuild on its way, Cycle Random Groups, an entry not drawn, a unit that starts or stops swimming
   * and needs its other look) is the full rebuild.
   */
  readonly moved = async (entries: readonly Placed[]): Promise<void> => {
    if (!this.tryMoved(entries)) await this.rebuild();
  };

  /**
   * Entries whose fields were changed in place (`before`: each one's fields as they were). Only the pose changed: drawn
   * in place (moved). Other fields with the same type: that entry is taken off and put on again as a patch. Another
   * type, no snapshot, or an entry on neither list: the full rebuild.
   */
  readonly changed = async (entries: readonly Placed[], before?: readonly object[]): Promise<void> => {
    if (!before || before.length !== entries.length) { await this.rebuild(); return; }
    if (entries.every((e, i) => onlyPoseChanged(before[i], e))) { await this.moved(entries); return; }
    const { host } = this;
    const dooList = host.doodads()?.list ?? [], unitList = host.units()?.list ?? [];
    const change: { doodads: { add: Placed[]; remove: Placed[] }; units: { add: Placed[]; remove: Placed[] } } = { doodads: { add: [], remove: [] }, units: { add: [], remove: [] } };
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const group = dooList.includes(e) ? "doodads" : unitList.includes(e) ? "units" : null;
      if (!group || (before[i] as Placed).id !== e.id) { await this.rebuild(); return; }
      change[group].add.push(e);
      change[group].remove.push(e);
    }
    await this.patch(change);
  };

  private tryMoved(entries: readonly Placed[]): boolean {
    const { host } = this;
    if (!this.settled()) return false;
    const want = new Set(entries);
    if (!want.size) return true;
    const ctx = this.ctx!;
    const found: { inst: ObjectInstance; b: ObjectBatch; p: Placed; skin: Skin | undefined }[] = [];
    const seen = new Set<Placed>();
    for (const b of host.renderer.batches) {
      if (!this.drawnBatch(b)) continue;
      for (const inst of b.instances) {
        const p = inst.pick?.placed;
        if (!p || !want.has(p)) continue;
        const skin = ctx.skins.get(p.id) ?? ctx.skins.get(ctx.bases.get(p.id) ?? "");
        // Another look in the water: another model.
        if (b.group === "units" && inst.pick!.model && skin && host.swims(p, skin.moveType) !== b.gpu.props.includes("swim")) return false;
        found.push({ inst, b, p, skin });
        seen.add(p);
      }
    }
    if (seen.size !== want.size) return false;
    let strays = false;
    for (const { inst, b, p, skin } of found) {
      const pick = inst.pick!;
      // The height as the loader takes it (unitOptions' heightOf; a doodad at its stored height), a stand-in's too.
      const z = b.group === "units" && skin ? host.drawnZ(p, skin.moveType, skin) : p.position[2];
      inst.world = placement(p, pick.extraScale, z, pick.scaleRange);
      if (inst.bounds) inst.sphere = worldSphere(inst.world, inst.bounds);
      else if (inst.sphere) inst.sphere = [p.position[0], p.position[1], z, inst.sphere[3]];
      if (inst.phase !== undefined) inst.phase = instancePhase(p.id, p.position[0], p.position[1]);
      if (!pick.model) strays = true;
    }
    if (strays) this.drawMarkers();
    this.redrawn();
    return true;
  }

  /**
   * The placed file of `group` was read again (an AI tool wrote it, or undid its edit): entries that are the same as
   * drawn ones take over their instances, the others are loaded or taken out as a patch. With stand-ins in the group
   * (their markers and problems name the old entries) it is the full rebuild.
   */
  readonly relist = async (group: "doodads" | "units"): Promise<void> => {
    const change = this.relinked(group);
    if (!change) { await this.rebuild(); return; }
    if (!change[group]!.add!.length && !change[group]!.remove!.length) { this.redrawn(); return; }
    await this.patch(change);
  };

  /** Points the drawn instances of entries the new list has the same at its entries; what is left to load and to take
   *  out. Null when it can't. */
  private relinked(group: "doodads" | "units"): Parameters<ViewObjects["patch"]>[0] | null {
    const { host } = this;
    if (!this.settled()) return null;
    const file = group === "doodads" ? host.doodads() : host.units(), list = file?.list;
    if (!list) return null;
    // The special doodads (cliff and cave models by tile) are only drawn by the rebuild.
    if (group === "doodads" && JSON.stringify(specialsOf(file.doc)) !== this.specialsDrawn) return null;
    if ((group === "doodads" ? this.unresolvedDoodads : this.unresolvedUnits).length) return null;
    const drawnOf = new Map<Placed, ObjectInstance[]>();
    for (const b of host.renderer.batches) {
      if (b.group !== group || !this.drawnBatch(b)) continue;
      for (const inst of b.instances) {
        const p = inst.pick?.placed;
        if (!p) continue;
        if (!inst.pick!.model) return null;
        const were = drawnOf.get(p);
        if (were) were.push(inst); else drawnOf.set(p, [inst]);
      }
    }
    const pool = new Map<string, Placed[]>();
    for (const p of drawnOf.keys()) {
      const k = JSON.stringify(p);
      const same = pool.get(k);
      if (same) same.push(p); else pool.set(k, [p]);
    }
    const add: Placed[] = [];
    const pairs: [Placed, Placed][] = [];
    for (const p of list) {
      const was = pool.get(JSON.stringify(p))?.pop();
      if (was) pairs.push([was, p]); else add.push(p);
    }
    for (const [was, now] of pairs) for (const inst of drawnOf.get(was)!) inst.pick!.placed = now;
    return { [group]: { add, remove: [...pool.values()].flat() } };
  }

  /** Models for the current entries (initially and after object edits). */
  readonly rebuild = async () => {
    const { host } = this;
    const { w3, doc, terrain, loader, renderer, team } = host;
    const ctx = this.nextCtx ?? this.ctx;
    if (!ctx) return;
    const gen = ++this.rebuildGen;
    if (host.cycling()) { await host.ensureRandomPools(); if (gen !== this.rebuildGen) return; }
    const { skins, bases } = ctx;
    const dooFile = host.doodads(), unitsFile = host.units();
    const doodads = dooFile?.list ?? [], units = unitsFile?.list ?? [];
    host.listed(doodads.length, units.length);
    const baseOf = (id: string) => bases.get(id);
    // The special doodads (cliff and cave models, placed by tile) are drawn with the doodads, but only drawn:
    // no pick, so nothing selects, moves or saves them.
    const specialList = specialsOf(dooFile?.doc);
    const unsized = specialList.filter((sp) => !this.specialSizes.has(sp.id));
    if (unsized.length) {
      const found = await specialFootprints(w3, unsized, (p) => readFile(w3, doc, p, terrain.tileset)).catch(() => new Map<string, PathImage>());
      for (const sp of unsized) this.specialSizes.set(sp.id, found.get(sp.id) ?? null);
    }
    if (gen !== this.rebuildGen) return;
    const specialPlaced = specialPlacements(specialList, skins, (id) => this.specialSizes.get(id) ?? undefined,
      { x: terrain.offsetX, y: terrain.offsetY }, (_x, _y, tiles) => specialBase(terrain, tiles));
    const rects = specialList.filter((sp) => skins.has(sp.id)).map((sp) => specialTiles(sp, this.specialSizes.get(sp.id) ?? undefined));
    specialPlaced.forEach((p, i) => this.specialTileOf.set(p, rects[i]));
    const look = this.specialLooks(specialPlaced, rects);
    const [d, u, s, sp] = await Promise.all([loader.load("doodads", doodads, skins, () => 0, this.doodadOptions(ctx)),
      loader.load("units", units, skins, team, this.unitOptions(ctx)),
      loader.load("units", startPreviews(units, this.startRaces, host.startHidden), skins, team, { placeholders: false }),
      loader.load("specials", specialPlaced, skins, () => 0, { baseOf, placeholders: false, texturesOf: this.specialLook })]);
    // The later rebuild does the selection and the rest.
    if (gen !== this.rebuildGen) return;
    this.specialsPlaced = specialPlaced;
    this.specialRects = rects;
    this.specialsLook = look;
    this.specialsDrawn = JSON.stringify(specialList);
    // The cliff models leave the specials' tiles to them.
    if ([...specialCliffTiles(terrain, rects)].join() !== host.cliffsHidden()) host.replanCliffs();
    this.drawnSpecials = sp.batches.flatMap((b) => b.instances.flatMap((i) => (i.pick ? [{ id: i.pick.id, x: i.world[12], y: i.world[13], z: i.world[14], model: i.pick.model }] : [])));
    for (const b of sp.batches) for (const inst of b.instances) delete inst.pick;
    // Like the cliff models, they stand on a layer and follow the ground's height per vertex (specialBase), and
    // a group of their own: the World Editor's View > Doodads off keeps them, so no hole opens (we-drive,
    // AutumnLeaves_S2, branch we-compare-8); they go with the cliffs.
    renderer.setGroup("doodads", d.batches);
    renderer.setGroup("specials", sp.batches.map((b) => ({ ...b, followGround: true })));
    // The start buildings inside the start locations' rings: drawn see-through without their particles
    // (the editor shows no fire on an orc hall's preview), never picked (no pick), shown and hidden with
    // the units; a town hall that doesn't load is just left out.
    for (const b of s.batches) for (const inst of b.instances) delete inst.pick;
    // The start locations' model and the start buildings are the editor's: game view leaves them out.
    this.previewBatches = s.batches.map(lookOfPreview);
    this.previewKey = startPreviewKey(units, this.startRaces, host.startHidden);
    renderer.setGroup("units", [...u.batches.map(startsLook), ...this.previewBatches]);
    this.builtGen = gen;
    void host.artLoad(this.showSplats());
    host.shadowObjects();
    host.typesPlaced(doodads, units);
    // Objects without a model (start locations, unknown ids) stay markers.
    this.unresolvedDoodads = d.unresolved;
    this.unresolvedUnits = u.unresolved;
    this.strays = [...d.strays, ...u.strays];
    this.drawMarkers();
    // Each problem shows its objects when clicked; those without a model can be removed at once.
    host.problemsFound([...d.problems, ...u.problems]);
    host.rebuilt();
  };

  /** Object data or imports were saved: the placed objects are loaded again (debounced). `imports`: the import list
   *  or an imported file changed; `pathing`: the footprints may have. Also before the first load is done: it may
   *  have read the file before this save. */
  objectsSaved(imports: boolean, pathing: boolean) {
    this.importsDue ||= imports;
    this.pathingDue ||= pathing;
    this.objectReload.schedule();
  }

  private async reloadNow() {
    const { host } = this;
    const { w3 } = host;
    // A save while the first load still reads: that load may have read the old files, so this reload follows it.
    await this.firstLoad.catch(() => {});
    const imports = this.importsDue, pathing = this.pathingDue;
    this.importsDue = this.pathingDue = false;
    try {
      if (imports) await host.importsChanged();
      // Footprints come from the object data, which the skins don't show: read them again.
      if (pathing) host.pathingChanged();
      const before = this.ctx;
      const [skins, { bases, art: data }] = await Promise.all([loadSkins(w3), mapObjectData(w3)]);
      const next = { skins: withObjectArt(skins, data), bases };
      // Only what is placed with a type that looks different is drawn again; models stay loaded.
      const placedTypes = new Set([...(host.doodads()?.list ?? []), ...(host.units()?.list ?? [])].map((p) => p.id));
      const changed = before ? changedTypes(before, next, placedTypes) : placedTypes;
      host.typesChanged(changed);
      // A rebuild that starts meanwhile (a file taken in place) draws with the new data too.
      this.nextCtx = next;
      try {
        if (imports || changed.size) await this.rebuild();
        this.ctx = next;
      } finally { this.nextCtx = null; }
    } catch (e) {
      // What changed is still to be taken in: the next reload compares against what is drawn.
      this.importsDue ||= imports;
      this.pathingDue ||= pathing;
      throw e;
    }
  }

  /** Makes only the start buildings again when the start locations or the races changed (checked on each drawn
   *  frame: every edit, undo, paste and MCP call asks for one). Whatever the Melee flag, as in the World Editor
   *  (startPreviews). */
  readonly refreshStartPreviews = () => {
    const { host } = this;
    const ctx = this.nextCtx ?? this.ctx, unitsFile = host.units();
    if (!ctx || !unitsFile) return;
    const units = unitsFile.list;
    // Asked on every drawn frame: work only when an edit, a rebuild, the ground, the races or the judge's answer moved on.
    const stamp = `${host.startStamp()}|${this.rebuildGen}|${host.renderer.terrainRevision}|${units.length}`;
    if (stamp === this.previewStamp && units === this.stampList && this.startRaces === this.stampRaces) return;
    this.previewStamp = stamp; this.stampList = units; this.stampRaces = this.startRaces;
    host.startsEdited(units);
    const key = startPreviewKey(units, this.startRaces, host.startHidden);
    if (key === this.previewKey) return;
    this.previewKey = key;
    const gen = ++this.previewGen, rebuilt = this.rebuildGen;
    void host.track(host.loader.load("units", startPreviews(units, this.startRaces, host.startHidden), ctx.skins, host.team, { placeholders: false }).then((s) => {
      // A full rebuild in between made them itself; a newer change makes them again.
      if (host.disposed() || gen !== this.previewGen || rebuilt !== this.rebuildGen) return;
      const fresh = s.batches.map(lookOfPreview);
      host.renderer.setGroup("units", [...host.renderer.batches.filter((b) => b.group === "units" && !this.previewBatches.includes(b)), ...fresh]);
      this.previewBatches = fresh;
      host.redraw();
    }));
  };

  private async readRaces(): Promise<{ races: Map<number, number> } | null> {
    const info = await readMapDoc<Parameters<typeof playerRaces>[0]>(this.host.w3, "map/war3map.w3i.json").catch(() => null);
    return info ? { races: playerRaces(info) } : null;
  }
  /** After the map's players were saved (Map Properties): the start buildings follow their races. */
  readonly reloadRaces = async () => {
    await this.firstLoad.catch(() => {});
    const info = await this.readRaces();
    if (!info || this.host.disposed()) return;
    this.startRaces = info.races;
    this.refreshStartPreviews();
  };
}

/** A start building's preview: see-through, no particles, never picked, the editor's (game view leaves it out). */
function lookOfPreview<B extends { instances: ObjectInstance[] }>(b: B) {
  for (const inst of b.instances) delete inst.pick;
  return { ...b, effects: undefined, tint: [1, 1, 1, START_PREVIEW_ALPHA] as [number, number, number, number], editorOnly: true };
}

/** The fields of a placed entry that only place it: a change of them alone keeps its model (ViewObjects.moved). */
const POSE_FIELDS = new Set(["position", "angle", "scale", "flags"]);

/** Whether two snapshots of an entry's fields differ only in its pose (position, facing, scale, a doodad's flags), which
 *  ViewObjects.moved draws in place; anything else (owner, variation) needs the entry loaded again. */
export function onlyPoseChanged(before: object, after: object): boolean {
  const b = before as Record<string, unknown>, a = after as Record<string, unknown>;
  return [...new Set([...Object.keys(b), ...Object.keys(a)])].every((k) => POSE_FIELDS.has(k) || JSON.stringify(b[k]) === JSON.stringify(a[k]));
}

/** A units batch of start locations only: the editor's (game view leaves it out). Others as they are. */
function startsLook(b: ObjectBatch): ObjectBatch {
  const startsOnly = b.instances.length > 0 && b.instances.every((i) => i.pick?.id === "sloc");
  return startsOnly ? { ...b, editorOnly: true } : b;
}

/** Whether instances of `b` and `a` can share a batch: the same model and the same way of being drawn. A batch with
 *  particle effects keeps to its own. */
function sameBatchKind(a: ObjectBatch, b: ObjectBatch): boolean {
  if (a.gpu !== b.gpu || a.effects || b.effects || a.fixed || b.fixed) return false;
  const rest = ({ instances: _i, gpu: _g, effects: _e, group: _n, ...r }: ObjectBatch) => JSON.stringify(r);
  return rest(a) === rest(b);
}
