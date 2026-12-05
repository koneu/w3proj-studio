// The frame counter behind the terrain view's "Show FPS" overlay. The view draws only when something changed, so
// a still view draws no frames: then the overlay says "idle" instead of a low fps nobody has.

/** How far back the average looks, in ms. */
export const FPS_WINDOW_MS = 1000;

export type FpsSample =
  | { idle: true }
  | { idle: false; fps: number; avgMs: number; worstMs: number; frames: number };

export class FrameMeter {
  /** Times (ms) at which a frame was drawn, oldest first, within the window. */
  private times: number[] = [];

  /** A frame was drawn at `now` (a clock in ms). */
  record(now: number): void {
    this.times.push(now);
    this.trim(now);
  }

  private trim(now: number): void {
    // One frame before the window stays: it gives the first frame inside it its time.
    let drop = 0;
    while (drop + 1 < this.times.length && this.times[drop + 1] < now - FPS_WINDOW_MS) drop++;
    if (drop) this.times.splice(0, drop);
  }

  /** Frames per second and frame times over the last second. Fewer than two frames in it: idle. */
  sample(now: number): FpsSample {
    this.trim(now);
    const t = this.times.filter((x) => x >= now - FPS_WINDOW_MS);
    if (t.length < 2) return { idle: true };
    const first = this.times.indexOf(t[0]);
    let worst = 0;
    // Gaps ending at each frame in the window (the first counts against its predecessor, if any).
    const from = first > 0 ? first : 1;
    for (let i = from; i < this.times.length; i++) worst = Math.max(worst, this.times[i] - this.times[i - 1]);
    const span = this.times[this.times.length - 1] - this.times[from - 1];
    const frames = this.times.length - from;
    if (span <= 0) return { idle: true };
    return { idle: false, fps: (frames * 1000) / span, avgMs: span / frames, worstMs: worst, frames };
  }

  reset(): void { this.times = []; }
}

/** The overlay's text. */
export function fpsText(s: FpsSample): string {
  return s.idle ? "idle (no frames drawn)" : `${s.fps.toFixed(1)} fps\n${s.avgMs.toFixed(1)} ms avg, ${s.worstMs.toFixed(1)} ms worst`;
}
