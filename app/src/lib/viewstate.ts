// What an editor keeps of its view with its tab (EditorDocument.viewState), read back defensively.

/** A scroll position as read back: a finite number from 0 up, else undefined. */
export function scrollOf(raw: unknown): number | undefined {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 && raw < 1e9 ? Math.round(raw) : undefined;
}

/** A camera as a viewer keeps it with its tab. */
export interface CameraView { target: [number, number, number]; distance: number; yaw: number; pitch: number }

/** A remembered camera as read back: all numbers finite, distance above 0, else null (the viewer's own start view). */
export function cameraOf(raw: unknown): CameraView | null {
  const c = (raw as { camera?: unknown } | null | undefined)?.camera as Partial<CameraView> | undefined;
  if (!c || typeof c !== "object" || !Array.isArray(c.target) || c.target.length !== 3) return null;
  const nums = [...c.target, c.distance, c.yaw, c.pitch];
  if (!nums.every((n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) < 1e9)) return null;
  if (!(c.distance! > 0)) return null;
  return { target: [c.target[0], c.target[1], c.target[2]], distance: c.distance!, yaw: c.yaw!, pitch: c.pitch! };
}
