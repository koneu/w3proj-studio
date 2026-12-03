// The World Editor's camera model for the camera markers (cameras.ts cameraMarkers): the game's own
// Objects\CameraHelper\CameraHelper.mdx, a white-textured camera with two reels, a lens and an arrow to the target,
// tinted blue and drawn at half alpha. It is read from the installed game when a view first draws cameras, never
// copied into the app.

import { parseMdx, type Model } from "../model/mdx";
import type { MarkerMesh } from "./cameras";
import { forgetWithGameFiles } from "../modecache";

/** Where the game keeps the editor's camera model. */
export const CAMERA_MODEL_PATH = "Objects\\CameraHelper\\CameraHelper.mdx";

/** A model's first geoset as a MarkerMesh (its first material's first layer's alpha, its geoset animation's colour),
 *  or null when it has none. */
export function markerMeshOf(model: Model): MarkerMesh | null {
  const g = model.geosets[0];
  if (!g || !g.faces.length) return null;
  const layer = model.materials[g.materialId]?.layers?.[0];
  const alpha = typeof layer?.alpha === "number" && Number.isFinite(layer.alpha) ? layer.alpha : 1;
  const c = model.geosetAnims?.find((a) => a.geosetId === 0)?.color;
  const color = c && c.length === 3 && c.every((v) => Number.isFinite(v)) ? ([c[0], c[1], c[2]] as const) : undefined;
  return { positions: g.positions, normals: g.normals, faces: g.faces, alpha, ...(color ? { color } : {}) };
}

let cached: Promise<MarkerMesh | null> | null = null;
forgetWithGameFiles(() => { cached = null; });

/**
 * The camera model, read once with `read` (a game file's bytes). Null when the game can't give it or it can't be read
 * (the markers then fall back to cameras.ts' own shape); a failed read is tried again next time, as the game folder may
 * be set later.
 */
export function cameraMarkerMesh(read: (path: string) => Promise<Uint8Array>): Promise<MarkerMesh | null> {
  if (cached) return cached;
  const job = (async () => {
    try { return markerMeshOf(parseMdx(await read(CAMERA_MODEL_PATH))); } catch { return null; }
  })();
  cached = job;
  void job.then((mesh) => { if (!mesh && cached === job) cached = null; });
  return job;
}

/** Forgets the model read (tests). */
export function forgetCameraMarkerMesh(): void {
  cached = null;
}
