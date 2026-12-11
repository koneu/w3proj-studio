// `w3proj diff-images`: a map before and after (two git commits, or a commit and the saved files) as top-down pictures,
// and a third with the differences marked (builtin/terrain-viewer/mapdiff.ts: the computation Compare with Commit shows
// in the terrain view). The CLI (crates/cli, diff_images.rs) reads both states of the map from git and the disk
// (backend gitflat.rs) and passes them in the job; this draws (diffpicture.ts) and returns the PNGs. Nothing is written
// to the project: the CLI's backend refuses writes for this job.

import { headless, type Message } from "./host";
import type { ExtensionManifest } from "../extensions/api";
import { encodePng } from "../lib/image/png";
import { errorText } from "../lib/oserror";
import { terrainPath } from "../lib/terrain/w3etext";
import { diffPlaced, diffTerrain } from "../builtin/terrain-viewer/mapdiff";
import { drawPicture, marksOf, placeholderLook, summarize, DEFAULT_PICTURE_SIDE, type DiffSummary, type GroundLook, type PictureMap } from "../builtin/terrain-viewer/diffpicture";
import { parseFlat, type FlatAt } from "../builtin/terrain-viewer/mapdiffparse";
import { minimapGround } from "../builtin/terrain-viewer/minimapgen";
import { readFile } from "../builtin/terrain-viewer/projectfiles";
import terrainManifest from "../builtin/terrain-viewer/extension.json";

export interface DiffImagesJob {
  /** The project folder. */
  root: string;
  /** The longest side of the pictures in pixels. */
  size?: number;
  /** The two states: what they are called (a commit, "the working tree") and their flat map files. */
  from: { label: string; flat: FlatAt };
  to: { label: string; flat: FlatAt };
  /** Settings that win over the project's and the defaults (the game folder). */
  settings: Record<string, unknown>;
}

export interface DiffImagesReport {
  from: string;
  to: string;
  size: number;
  summary: DiffSummary;
  /** How the ground was coloured: with the game's textures, or with a fixed palette (no game folder). */
  colours: "game" | "palette";
  /** The PNGs, base64. */
  pictures: { before: string; after: string; diff: string };
  messages: Message[];
}

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

export async function diffImages(job: DiffImagesJob): Promise<DiffImagesReport> {
  const h = headless([terrainManifest] as ExtensionManifest[], job.settings);
  await h.workspace.open(job.root);
  const { w3, messages } = h;
  const parse = (side: { label: string; flat: FlatAt }): PictureMap => {
    try { return parseFlat(side.flat); } catch (e) { throw new Error(`the map of ${side.label} can't be read: ${errorText(e)}`); }
  };
  const was = parse(job.from), now = parse(job.to);
  const size = Math.round(job.size ?? DEFAULT_PICTURE_SIDE);

  // The ground's colours come from the game's terrain textures, as the minimap's do; without the game a fixed palette.
  const file = terrainPath(w3.workspace.files().map((f) => f.path)) ?? "map/war3map.w3e";
  const state = { palette: false };
  const looks = async (map: PictureMap): Promise<GroundLook> => {
    if (state.palette) return placeholderLook();
    try {
      return await minimapGround(w3, map.terrain, (p) => readFile(w3, { path: file }, p));
    } catch (e) {
      state.palette = true;
      messages.push({ severity: "warning", text: `The game's ground textures can't be read (${errorText(e)}): the ground is drawn in a fixed palette.` });
      return placeholderLook();
    }
  };
  let lookWas = await looks(was), lookNow = await looks(now);
  // The first map read before the game failed, the second after: both are drawn in the palette then.
  if (state.palette) { lookWas = placeholderLook(); lookNow = placeholderLook(); }
  const colours: DiffImagesReport["colours"] = state.palette ? "palette" : "game";

  const terrain = diffTerrain(was.terrain, now.terrain);
  const { units, doodads } = diffPlaced(was, now);
  const summary = summarize(terrain, units, doodads);
  const marks = marksOf(units, doodads);
  const png = async (p: { width: number; height: number; rgba: Uint8ClampedArray }) => base64(await encodePng(p.width, p.height, p.rgba));
  const pictures = {
    before: await png(drawPicture(was, lookWas, size)),
    after: await png(drawPicture(now, lookNow, size)),
    diff: await png(drawPicture(now, lookNow, size, { tiles: "error" in terrain ? undefined : terrain, marks })),
  };
  return { from: job.from.label, to: job.to.label, size, summary, colours, pictures, messages };
}
