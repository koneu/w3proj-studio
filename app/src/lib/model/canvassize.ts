/**
 * The drawing buffer's size for a canvas shown `clientWidth` × `clientHeight` CSS pixels at `dpr` device pixels per
 * CSS pixel: whole pixels, at least 1. A canvas's `width`/`height` hold whole numbers only, so comparing them with an
 * unrounded `clientWidth * dpr` (125 %, 150 %, 175 % display scaling) differs on every frame and reallocates the
 * WebGL backbuffer each time; rounding here matches `ViewDepth.begin`'s picture size too.
 */
export function backbufferSize(clientWidth: number, clientHeight: number, dpr: number): [number, number] {
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return [Math.max(1, Math.round(clientWidth * scale)), Math.max(1, Math.round(clientHeight * scale))];
}

/** Sizes the canvas's drawing buffer for the current display scale; true when it changed (a reallocation). */
export function fitCanvas(canvas: { clientWidth: number; clientHeight: number; width: number; height: number }, dpr: number): [number, number, boolean] {
  const [w, h] = backbufferSize(canvas.clientWidth, canvas.clientHeight, dpr);
  if (canvas.width === w && canvas.height === h) return [w, h, false];
  canvas.width = w;
  canvas.height = h;
  return [w, h, true];
}
