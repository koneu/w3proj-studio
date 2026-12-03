// The open AI Editor tabs, for the commands that act on "the open AI" (Export Script, Test AI, Add To Map, custom
// object data): the AI of the active tab, else the AI tab used last.

export class OpenViews<V> {
  /** Each open tab's file and view, the one used last at the end. */
  private list: { path: string; view: V }[] = [];

  /** A tab opened: it is the one used last. */
  opened(path: string, view: V) {
    this.list = this.list.filter((e) => e.view !== view);
    this.list.push({ path, view });
  }

  /** A tab became active: its view, if it is one of these, is the one used last. */
  shown(path: string | null | undefined) {
    const i = this.list.findIndex((e) => e.path === path);
    if (i >= 0) this.list.push(...this.list.splice(i, 1));
  }

  /** A tab closed. */
  closed(view: V) {
    this.list = this.list.filter((e) => e.view !== view);
  }

  /** The view the commands act on: the active tab's (`activePath`), else the one used last; null with none open. */
  current(activePath: string | null): V | null {
    return (this.list.find((e) => e.path === activePath) ?? this.list.at(-1))?.view ?? null;
  }
}
