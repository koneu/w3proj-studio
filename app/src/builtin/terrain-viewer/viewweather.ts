// The terrain view's weather, as it loads: the map's weather (map properties) and the regions' (war3map.w3r), their
// particles' textures and their ambient sounds, read again after a change of either file. Taken out of the terrain
// editor (index.ts), which starts the loads and says when the view closed.

import type { EditorDocument, W3Api } from "../../extensions/api";
import { decodeImage } from "../../lib/image/index.ts";
import { textureCandidates } from "../../lib/model/texpath";
import { parseSlk } from "../../lib/formats/text";
import { readMapDoc } from "../../lib/formats/mapdoc";
import { newAudio } from "../../lib/audio/mute";
import { weatherEffect, type WeatherBox } from "../../lib/model/weather";
import { parseMdx } from "../../lib/model/mdx";
import { drawable, effectTextures, parseEffect, type PopcornEffect } from "../../lib/model/popcorn/effect";
import { effectFile, guideAllows } from "../../lib/model/popcorn/instance";
import { ambientSound, WeatherSound, type AmbientSound } from "./weathersound";
import { readFile } from "./projectfiles";
import type { TerrainRenderer } from "./renderer";

/** The weather a map shows: the whole map's (map properties, no box) first, then each region's with its box. No
 *  weather ("0x00000000" or none) leaves a place out. */
export function weatherWanted(info: { weather?: string } | null, regions: { regions: ({ weather: string } & WeatherBox)[] } | null): { id: string; box: WeatherBox | null }[] {
  const real = (id?: string) => !!id && id !== "0x00000000";
  return [...(real(info?.weather) ? [{ id: info!.weather!, box: null as WeatherBox | null }] : []),
    ...(regions?.regions ?? []).filter((r) => real(r.weather)).map((r) => ({ id: r.weather, box: { left: r.left, right: r.right, bottom: r.bottom, top: r.top } as WeatherBox | null }))];
}

/** The game file of a Weather.slk row's model (`modelFile`, stored as `….mdl`, read as `….mdx`); "" without one. */
export function weatherModelFile(row: Record<string, string>): string {
  const m = (row.modelFile ?? "").trim();
  return !m || m === "-" || m === "_" ? "" : m.replace(/\.mdl$/i, ".mdx");
}

/** The PopcornFX effects of a weather's HD model: those of its emitters that run in its Stand, read and drawable.
 *  Empty when the model has none (or can't be read): the row's particles show instead. `read` reads a game file. */
export async function weatherPopcorn(row: Record<string, string>, read: (path: string) => Promise<Uint8Array>): Promise<PopcornEffect[]> {
  const file = weatherModelFile(row);
  if (!file) return [];
  try {
    const model = parseMdx(await read(file));
    const files = (model.popcorn ?? []).filter((e) => guideAllows(e.guide, "Stand")).map((e) => effectFile(e.path)).filter(Boolean);
    const effects = await Promise.all(files.map((f) => read(f).then((b) => { try { return parseEffect(b); } catch { return null; } }, () => null)));
    return effects.filter((e): e is PopcornEffect => !!e && drawable(e));
  } catch {
    return [];
  }
}

/** What the weather needs of the editor that holds it. */
export interface ViewWeatherHost {
  w3: W3Api;
  doc: EditorDocument;
  /** `tone` 2: HD, whose weather runs its model's PopcornFX effects (the view opens again in another mode). */
  renderer: Pick<TerrainRenderer, "setWeather" | "setWeatherTexture" | "setWeatherPicture" | "showWeather" | "tone">;
  canvas: HTMLElement;
  disposed(): boolean;
  redraw(): void;
}

/** One terrain view's weather and its sounds. */
export class ViewWeather {
  /** The map's weather as last shown, so that only a change starts it over. */
  private shown = "";
  /** Counts the loads that went past the check of `shown`: the last one started is the one that shows. */
  private loads = 0;
  /** The ambient sounds of the weather types shown, and what plays them: while the weather is shown, the setting is
   *  on and this view is in front (the page and the view visible). The app has no overall sound setting. */
  private sounds: AmbientSound[] = [];
  private readonly audio: WeatherSound;
  private readonly soundTimer: ReturnType<typeof setInterval>;

  constructor(private readonly host: ViewWeatherHost) {
    const { w3 } = host;
    this.audio = new WeatherSound(async (file) => {
      const bytes = await w3.game.read(file.replace(/\//g, "\\"), { shared: true });
      const ext = (/\.(\w+)$/.exec(file)?.[1] ?? "").toLowerCase();
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: ext === "mp3" ? "audio/mpeg" : ext === "ogg" ? "audio/ogg" : ext === "wav" ? "audio/wav" : "audio/flac" }));
      return { audio: newAudio(url), dispose: () => URL.revokeObjectURL(url) };
    });
    // The view going to the back or coming forward (a tab switch changes no setting).
    this.soundTimer = setInterval(this.syncSound, 1000);
  }

  /** The sounds playing or not, as the view, the page and the settings are now. */
  readonly syncSound = () => {
    const { w3, canvas, renderer } = this.host;
    const front = !this.host.disposed() && !document.hidden && canvas.clientWidth > 0;
    this.audio.update(this.sounds, front && renderer.showWeather && w3.settings.get<boolean>("terrain.weatherSound", true) !== false);
  };

  /** Reads the map's weather and shows it, when it changed since last shown. */
  readonly load = async () => {
    const { w3, doc, renderer } = this.host;
    const [info, regions] = await Promise.all([
      readMapDoc<{ weather?: string }>(w3, "map/war3map.w3i.json").catch(() => null),
      readMapDoc<{ regions: ({ weather: string } & WeatherBox)[] }>(w3, "map/war3map.w3r.json").catch(() => null),
    ]);
    const wanted = weatherWanted(info, regions);
    const key = JSON.stringify(wanted);
    if (key === this.shown) return;
    this.shown = key;
    // A later load (the files changed again while this one read) wins: this one stops after each wait.
    const load = ++this.loads;
    const rows = wanted.length ? new Map(parseSlk(await w3.game.readText("TerrainArt\\Weather.slk").catch(() => "")).map((r) => [r.effectID, r])) : new Map<string, Record<string, string>>();
    const shown = wanted.filter((w) => rows.has(w.id));
    // HD: each weather type's model's effects, read once however many regions show it.
    const effects = new Map<string, Promise<PopcornEffect[]>>();
    const read = (p: string) => readFile(w3, doc, p);
    const popcorn = renderer.tone === 2
      ? await Promise.all(shown.map((w) => effects.get(w.id) ?? effects.set(w.id, weatherPopcorn(rows.get(w.id)!, read)).get(w.id)!))
      : shown.map(() => []);
    if (this.host.disposed() || load !== this.loads) return;
    const list = renderer.setWeather(shown.map((w, i) => ({ effect: weatherEffect(rows.get(w.id)!), box: w.box, popcorn: popcorn[i] })));
    // The weather types' ambient sounds (AmbienceSounds.slk), played while the weather shows.
    const labels = [...new Set(list.map((w) => w.effect.sound).filter(Boolean))];
    const table = labels.length ? parseSlk(await w3.game.readText("UI\\SoundInfo\\AmbienceSounds.slk").catch(() => "")) : [];
    if (this.host.disposed() || load !== this.loads) return;
    this.sounds = labels.flatMap((l) => ambientSound(table, l) ?? []);
    this.syncSound();
    for (const w of list) {
      if (w.popcorn) {
        // The effects' pictures, by their full game paths; one that can't be read or decoded leaves its quads a soft
        // spot (the particle renderer's own).
        for (const name of new Set(w.popcorn.effects.flatMap(effectTextures))) {
          void readFile(w3, doc, name).then((buf) => renderer.setWeatherPicture(w, name, decodeImage(buf, name))).catch(() => { /* soft spot */ });
        }
        continue;
      }
      const read = (p: string) => readFile(w3, doc, p).then((buf) => renderer.setWeatherTexture(w, decodeImage(buf, p)));
      void textureCandidates(w.effect.texture + ".blp").reduce<Promise<void>>((p, c) => p.catch(() => read(c)), Promise.reject(new Error("no candidates"))).catch(() => { /* white streaks show it's there */ });
    }
    this.host.redraw();
  };

  /** The view closed: no sound plays any more. */
  dispose() {
    clearInterval(this.soundTimer);
    this.audio.dispose();
  }
}
