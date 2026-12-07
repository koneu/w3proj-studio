// The memory lines of the terrain view's "Show FPS" overlay: what the whole app takes of the computer's memory (asked of the
// backend, which adds the app's and its web view's processes) and what this view has allocated on the graphics card.

/** How often the backend is asked for the app's memory, in ms. Listing the processes isn't free. */
export const RAM_EVERY_MS = 2000;

/** A size for people: "820 MB", "1.8 GB". */
export function bytesText(n: number): string {
  const mb = n / (1024 * 1024);
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

/** The overlay's memory lines. `null` leaves a line out (no backend, or nothing counted yet). The graphics memory is the
 *  view's own count of what it allocated: WebGL can't ask the card, so it says so. */
export function memoryText(ram: number | null, vram: number | null): string {
  const lines: string[] = [];
  if (ram !== null) lines.push(`RAM ${bytesText(ram)} (app and web view)`);
  if (vram !== null) lines.push(`VRAM about ${bytesText(vram)} (this view)`);
  return lines.join("\n");
}

/** Asks for the app's memory at most every RAM_EVERY_MS, never two at once, and only while `wanted`; keeps the last answer. */
export class RamPoll {
  private value: number | null = null;
  private pending = false;
  private last = -Infinity;
  private stopped = false;

  /** `ask`: the backend's answer in bytes, rejecting where it has none. */
  constructor(private readonly ask: () => Promise<number>) {}

  get bytes(): number | null { return this.value; }

  /** Called as often as the overlay refreshes; asks if it is time. `now` is a clock in ms. */
  poll(now: number, wanted: boolean): void {
    if (this.stopped || !wanted || this.pending || now - this.last < RAM_EVERY_MS) return;
    this.pending = true;
    this.last = now;
    this.ask().then(
      (n) => { if (!this.stopped && Number.isFinite(n) && n > 0) this.value = n; },
      () => { if (!this.stopped) this.value = null; },
    ).finally(() => { this.pending = false; });
  }

  /** The view is gone: no more asking, and an answer on its way is dropped. */
  stop(): void { this.stopped = true; }
}
