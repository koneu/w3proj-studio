// When the minimap panel's picture is made: a while after each edit, the latest refresh winning. Until the panel has its
// first whole picture it shows the ground alone, which needs neither the placed objects nor their models (on a big map
// the whole one comes half a minute later). Without the DOM, for the tests; the pictures are pictures.ts's.

export interface PanelPictures<P> {
  /** The panel is on. */
  shown(): boolean;
  /** The panel has a whole picture (an older one stays until the next is made). */
  hasWhole(): boolean;
  /** The ground alone. `live`: false when nobody waits for it any more; it may then stop by throwing. */
  ground(live: () => boolean): Promise<P>;
  /** The whole picture, once the placed objects are there; `live` as for `ground`. */
  whole(live: () => boolean): Promise<P>;
  show(picture: P, whole: boolean): void;
  failed(e: unknown): void;
}

export class PanelRefresh<P> {
  private seq = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** A refresh is due (a timer waiting), and the one running. */
  private due = false;
  private running: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(private readonly panel: PanelPictures<P>) {}

  /** The picture is made again in `ms`, counted from the last call. */
  soon(ms = 1200) {
    if (this.disposed || !this.panel.shown()) return;
    clearTimeout(this.timer);
    this.due = true;
    this.timer = setTimeout(() => void this.run(), ms);
  }

  /** The whole picture is in: what is due is made now. */
  async settled(): Promise<void> {
    if (this.due && this.panel.shown()) void this.run();
    // One overtaken while it ran ended early: the later one is the one to wait for.
    for (let waited: Promise<void> | null = null; waited !== this.running;) await (waited = this.running);
  }

  /** The editor closed: what is due or being made isn't drawn any more, and what is being made stops. */
  dispose() {
    this.disposed = true;
    this.due = false;
    clearTimeout(this.timer);
  }

  private run(): Promise<void> {
    this.due = false;
    clearTimeout(this.timer);
    return this.running = this.refresh();
  }

  private async refresh(): Promise<void> {
    const { panel } = this;
    if (this.disposed || !panel.shown()) return;
    const seq = ++this.seq;
    // A later refresh, the panel turned off or the editor closed: this one is for nobody.
    const live = () => seq === this.seq && !this.disposed && panel.shown();
    if (!panel.hasWhole()) {
      // Beside the whole one, which never waits for it: on a small map the whole one may come first. One that fails isn't
      // said: the whole picture reads the same files and says so.
      const wanted = () => live() && !panel.hasWhole();
      void panel.ground(wanted).then((picture) => { if (wanted()) panel.show(picture, false); }, () => {});
    }
    try {
      const picture = await panel.whole(live);
      if (live()) panel.show(picture, true);
    } catch (e) {
      if (live()) panel.failed(e);
    }
  }
}
