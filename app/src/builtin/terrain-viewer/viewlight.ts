// The terrain view's light and what the map's preferences say of it: the day/night lighting (the map's lighting
// models, the hour, the running cycle, a light being edited in the Lighting side bar), the sky, the map's own
// preferences (war3mapExtra.txt: sky model, time of day) and the playable border with the fog (war3map.w3i). Taken out
// of the terrain editor (index.ts), which starts the loads, passes the settings on and says when the view closed.
// Each load keeps its own number, so a slow older one never applies over a newer one, and nothing applies once the
// view is closed.

import type { W3Api } from "../../extensions/api";
import { LIGHT_PREVIEW_SERVICE, type LightPreviewService } from "../../extensions/services";
import { h } from "../../workbench/dom";
import { fogOf } from "../../lib/model/fog";
import { namedTerrainFog } from "../../lib/formats/terrainfog";
import { readProjectMapExtra, type MapExtra } from "../../lib/formats/mapextra";
import { readMapDoc } from "../../lib/formats/mapdoc";
import { lightAt, type SceneLight } from "../../lib/model/dnclight";
import { GAME_LIGHT_FILL } from "../../lib/model/tone";
import { bounds } from "../../lib/model/renderer";
import type { SkyChoice } from "../../lib/terrain/skies";
import { playableArea, type Area } from "../../lib/terrain/area";
import { validComplements, type Terrain } from "../../lib/terrain/w3e";
import { mapFixedHour, mapSkyPath, shownSkyPath } from "./mapprefs";
import { skyList } from "./skies";
import { newestOnly } from "./layerjobs";
import { HD_WATER_DEFAULTS } from "./hdwater";
import { DAY_SECONDS, stepHour } from "./daycycle";
import { loadMapLighting, WATER_TINTING, type MapLighting } from "./lighting";
import { changesLighting } from "./reload";
import { cameraBoundsCorners } from "./viewmodes";
import type { ObjectLoader } from "./objects";
import type { ObjectInstance, TerrainRenderer } from "./renderer";

/** What the view's light needs of the editor that holds it. */
export interface ViewLightHost {
  w3: W3Api;
  /** The view's terrain: its tileset's lighting, its size for the playable part. */
  terrain: Terrain;
  loader: Pick<ObjectLoader, "loadModels">;
  renderer: Pick<TerrainRenderer, "gameView" | "terrainLight" | "unitLight" | "waterTint" | "hdWater" | "sky" | "fog" | "showBorder" | "setPlayable">;
  canvas: HTMLElement;
  disposed(): boolean;
  redraw(): void;
  /** Work after a save that settleView waits for. */
  track<T>(job: Promise<T>): Promise<T>;
  /** The keys go back to the map after a toolbar control was used. */
  keysToMap(): void;
  /** Game view (V): the map lit whatever the Lighting box says. */
  gameViewOn(): boolean;
  /** The map's lighting was read: its wave flags decide where shoreline foam goes. */
  lightingRead(): void;
  /** The w3i's camera bounds were read (the Camera Bounds line). */
  cameraBoundsRead(corners: [number, number][] | null): void;
  /** The playable part moved: the layers over the ground go by its edge. */
  playableMoved(): void;
}

/** One terrain view's light, sky, map preferences and border. */
export class ViewLight {
  /** The map's day/night lighting, once read. */
  lighting: MapLighting | null = null;
  /** The map's own preferences (war3mapExtra.txt: sky model, time of day), as last read; none until then. They go
   *  before the view's own sky and hour: a map that names them is shown so (Use Editor Preference leaves them). */
  private mapExtra: MapExtra = {};
  private extraSeq = 0;
  /** The playable part as last read from the map; null until then. */
  playableEdge: Area | null = null;
  /** The game's sky list (war3mapExtra.txt's SkyModel is a number of it); empty until read. */
  private skies: SkyChoice[] = [];
  private skySeq = 0;
  private lightPreview: LightPreviewService | null = null;
  private lightPreviewWatch: { dispose(): void } | null = null;
  /** The running cycle's hour (setting terrain.lighting.dayNightCycle); the stored hour stays as the user set it. */
  private cycleHour: number;
  private cycleAt = 0;
  private readonly cycleTimer: ReturnType<typeof setInterval>;
  readonly lightBox: HTMLInputElement;
  readonly lightSelect: HTMLSelectElement;
  /** The game's skies, for the view: a map doesn't keep one, the World Editor has it as a preference. */
  readonly skySelect: HTMLSelectElement;
  /** Only the newest load applies: an older one finishing late (a save during a slow read, a tileset switch) would
   *  put back the old light. */
  private readonly startLighting: () => Promise<void>;

  constructor(private readonly host: ViewLightHost) {
    const { w3 } = host;
    this.cycleHour = this.lightHour();
    this.lightBox = h("input", { type: "checkbox", checked: this.lightOn(), onchange: () => { void w3.settings.set("terrain.lighting.enabled", this.lightBox.checked); host.keysToMap(); } });
    this.lightSelect = h("select", { onchange: () => { void w3.settings.set("terrain.lighting.hour", Number(this.lightSelect.value)); host.keysToMap(); } },
      ...Array.from({ length: 24 }, (_, hr) => h("option", { value: String(hr), selected: this.lightHour() === hr }, `${hr}:00`)));
    this.skySelect = h("select", { title: "The sky in this view. It isn't part of the map", onchange: () => { void w3.settings.set("terrain.sky", this.skySelect.value); host.keysToMap(); } }, h("option", { value: "" }, "No sky"));
    void w3.services.get<LightPreviewService>(LIGHT_PREVIEW_SERVICE).then((service) => {
      if (host.disposed()) return;
      this.lightPreview = service;
      this.lightPreviewWatch = service.onDidChange(() => this.applyLight());
      if (service.current()) this.applyLight();
    }, () => {});
    // The running cycle: a step twice a second, none while the page or the view is hidden.
    this.cycleTimer = setInterval(() => {
      if (host.disposed() || !this.cycleOn() || document.hidden || host.canvas.clientWidth <= 0) { this.cycleAt = 0; return; }
      const now = performance.now();
      if (this.cycleAt) this.cycleHour = stepHour(this.cycleHour, (now - this.cycleAt) / 1000, DAY_SECONDS);
      this.cycleAt = now;
      this.applyLight();
    }, 500);
    this.startLighting = newestOnly(() => loadMapLighting(w3, host.terrain.tileset), (l) => {
      this.lighting = l;
      this.lightBox.title = `The map's day/night lighting (${l.source}); off: an even light`;
      this.lightSelect.title = "Time of day";
      this.applyLight();
      host.lightingRead();
    }, () => !host.disposed());
  }

  // Settings: on/off (off: an even light) and the hour; both remembered across maps.
  readonly lightOn = () => this.host.w3.settings.get<boolean>("terrain.lighting.enabled", true) !== false;
  private lightHour() { return Math.max(0, Math.min(23, Math.round(Number(this.host.w3.settings.get<number>("terrain.lighting.hour", 12)) || 0))); }
  private cycleOn() { return this.host.w3.settings.get<boolean>("terrain.lighting.dayNightCycle", false) === true; }
  /** The hour the map fixes (Prefs > Time of Day), else the cycle's or the chosen one. */
  private lightHourNow() { return mapFixedHour(this.mapExtra) ?? (this.cycleOn() ? this.cycleHour : this.lightHour()); }
  readonly showBoundary = () => this.host.w3.settings.get<boolean>("terrain.boundary", true) !== false;

  readonly applyLight = () => {
    const { w3, renderer, gameViewOn } = this.host;
    const { lightBox, lightSelect, lighting } = this;
    // Game view lights the map whatever the Lighting box says (the box keeps its choice for afterwards).
    // A light being edited in the Lighting side bar: shown at its preview's time, whatever the box says.
    const edited = this.lightPreview?.current();
    const preview = edited && edited.root === w3.workspace.project()?.root ? edited : null;
    const on = this.lightOn() || gameViewOn() || !!preview, hour = preview?.hour ?? this.lightHourNow();
    // Greyed in game view, the box shows the lighting drawn then.
    lightBox.checked = on;
    lightBox.disabled = gameViewOn() || !!preview;
    lightSelect.value = String(Math.floor(hour));
    const fixed = mapFixedHour(this.mapExtra) !== null;
    lightSelect.disabled = !on || this.cycleOn() || !!preview || fixed;
    lightSelect.title = fixed ? "Time of day: fixed by the map (Map Properties > Prefs)" : "Time of day";
    renderer.gameView = on;
    // The game's own lighting models light HD's real shadows more than a map's own do (tone.ts GAME_LIGHT_FILL).
    const filled = (l: SceneLight | null, own: boolean | undefined): SceneLight | null => (l && !own ? { ...l, fill: GAME_LIGHT_FILL } : l);
    const model = (kind: "terrain" | "unit") => preview?.[kind] ?? lighting?.[kind] ?? null;
    const own = (kind: "terrain" | "unit") => !!preview?.[kind] || lighting?.own[kind];
    renderer.terrainLight = on && model("terrain") ? filled(lightAt(model("terrain")!, hour), own("terrain")) : null;
    renderer.waterTint = lighting && lighting.flags & WATER_TINTING ? lighting.waterTint : null;
    renderer.hdWater = lighting?.water ?? HD_WATER_DEFAULTS;
    renderer.unitLight = on && model("unit") ? filled(lightAt(model("unit")!, hour), own("unit")) : null;
    this.host.redraw();
  };

  /** A lighting setting changed (terrain.lighting.*). */
  lightSettingChanged(key: string) {
    if (key === "terrain.lighting.dayNightCycle") { this.cycleHour = this.lightHour(); this.cycleAt = 0; }
    if (key === "terrain.lighting.hour" && !this.cycleOn()) this.cycleHour = this.lightHour();
    this.applyLight();
  }

  /** Reads the map's lighting again (a save, a tileset switch). */
  readonly reloadLighting = () => void this.host.track(this.startLighting());
  /** Saved lighting, map properties (light environment) or lighting models change the light. */
  readonly onLightFile = (p: string) => { if (changesLighting(p)) this.reloadLighting(); };

  readonly loadBorder = async () => {
    const { w3, terrain, renderer } = this.host;
    const info = await readMapDoc<{ cameraComplements?: number[]; cameraBounds?: number[] } & Parameters<typeof fogOf>[0]>(w3, "map/war3map.w3i.json").catch(() => null);
    // Closed while it was read: the renderer is gone. A w3i missing or unreadable leaves the border as it is.
    if (!info || this.host.disposed()) return;
    this.host.cameraBoundsRead(cameraBoundsCorners(info));
    renderer.fog = fogOf({ ...info, terrainFog: info.terrainFog ? namedTerrainFog(info.terrainFog) : undefined });
    this.playableEdge = playableArea(info, terrain);
    // The border's shade and black water go by the w3i's complements, as the editor's (not the terrain's marks).
    // The layers over the ground go by the edge too (renderer.edgeTiles): made again when it moved.
    const moved = renderer.setPlayable(validComplements(info.cameraComplements));
    this.host.redraw();
    if (moved) this.host.playableMoved();
  };
  /** View > Boundary changed. */
  boundaryChanged() {
    this.host.renderer.showBorder = this.showBoundary();
    void this.loadBorder();
  }

  readonly showSkyChoice = async () => {
    const { w3, loader, renderer, disposed } = this.host;
    const { skySelect } = this;
    // The map's sky (Prefs > Sky Display) wins over the view's own choice, which the box then can't change.
    const fromMap = mapSkyPath(this.mapExtra, this.skies);
    const own = w3.settings.get<string>("terrain.sky", "") ?? "";
    // Game view without a sky of the map's or the view's own draws the World Editor's (shownSkyPath); the box keeps
    // showing the view's own choice.
    const path = shownSkyPath(this.mapExtra, this.skies, own, this.host.gameViewOn());
    skySelect.value = fromMap ?? own;
    skySelect.disabled = fromMap !== null;
    skySelect.title = fromMap !== null ? "The sky in this view: the map's (Map Properties > Prefs > Sky Display)" : "The sky in this view. It isn't part of the map";
    const mine = ++this.skySeq;
    if (!path) { renderer.sky = null; this.host.redraw(); return; }
    const { batches, failed } = await loader.loadModels("sky", [{ path: path.replace(/\.mdl$/i, ".mdx"), replaceable: {}, instances: [{ world: new Float32Array(16), team: 0 } as unknown as ObjectInstance] }]);
    // Another sky was asked for while this one loaded, or the view closed.
    if (mine !== this.skySeq || disposed()) return;
    if (failed.length) { void w3.window.showWarning(`The sky didn't load: ${failed[0].error}`); return; }
    const b = bounds(batches[0].gpu.model);
    renderer.sky = { gpu: batches[0].gpu, radius: Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2 };
    this.host.redraw();
  };
  /** Reads the game's sky list into the box, then shows the sky. */
  loadSkies() {
    const { w3 } = this.host;
    Promise.all([w3.game.readText("UI\\WorldEditData.txt"), w3.game.readText("UI\\WorldEditStrings.txt")]).then(([data, strings]) => {
      this.skies = skyList(data, strings);
      this.skySelect.append(...this.skies.map((s) => h("option", { value: s.path }, s.name)));
      return this.showSkyChoice();
    }).catch(() => { /* no list, no sky */ });
  }

  /** The map's preferences: read now and again when war3mapExtra.txt is saved (Map Properties, the AI tools). A file
   *  that's there but can't be read leaves the view's own choices (it says nothing); the newest read wins. */
  readonly loadMapExtra = async () => {
    const mine = ++this.extraSeq;
    const now = await readProjectMapExtra((p) => this.host.w3.workspace.readText(p)).catch(() => ({} as MapExtra));
    if (mine !== this.extraSeq || this.host.disposed()) return;
    const before = JSON.stringify([this.mapExtra.skyModel, this.mapExtra.timeOfDay]);
    this.mapExtra = now;
    if (JSON.stringify([this.mapExtra.skyModel, this.mapExtra.timeOfDay]) === before) return;
    void this.showSkyChoice();
    this.applyLight();
  };

  /** The view closed: the cycle stops and the Lighting side bar isn't followed any more. */
  dispose() {
    this.lightPreviewWatch?.dispose();
    clearInterval(this.cycleTimer);
  }
}
