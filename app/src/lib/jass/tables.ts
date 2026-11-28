// The name tables the editors' JASS checks and completion use, kept as live as the editors are: the map's script as
// it would be generated from what the editors hold now (unsaved triggers, placed objects, regions, cameras), and the
// map's Scripts\common.j as an open editor holds it, or as a chapter map's campaign has it. A table is rebuilt only
// when something changed and when someone asks, after the changes have paused (never per keystroke).

import { envFrom, type JassEnv } from "./check";
import { mapScriptJassEnv, triggerOfFunctions } from "./env";

/** The map script as the editors would generate it now, before any language compiles it. `vjass`: its texts are vJASS
 *  source (the declarations of its libraries are in the saved, compiled script only). */
export interface LiveScript { text: string; vjass: boolean }

export interface TableSources {
  /** A file of the game (Scripts\common.j, Scripts\Blizzard.j). */
  game(path: string): Promise<string>;
  /** The map's file as the editors have it now (an open editor's unsaved text, else the saved file, else a chapter map's
   *  campaign's): null when the map has none; a file that is there but can't be read rejects. */
  own(path: string): Promise<string | null>;
  /** The script generated from the editors' live state; null when there is none to make (no project, a Lua map). */
  script(): Promise<LiveScript | null>;
  /** The saved war3map.j; null when there is none. */
  saved(): Promise<string | null>;
}

export interface MapTable { env: JassEnv; triggers: Map<string, string>; /** The live script it was made from (null: the saved one or none). */ live?: LiveScript | null }

export class JassTables {
  private version = 0;
  private lastChange = 0;
  private cache: { version: number; table: Promise<MapTable> } | null = null;
  private listeners = new Set<() => void>();
  /** `settleMs`: how long the changes must have paused before a table is rebuilt for a question. */
  constructor(private sources: TableSources, private settleMs = 250) {}

  /** Something the tables are made from changed (triggers, placed objects, regions, cameras, an open common.j). */
  changed(): void {
    this.version++;
    this.lastChange = Date.now();
    this.listeners.forEach((l) => l());
  }
  onDidChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => { this.listeners.delete(listener); } };
  }

  /** The game's environment with the map's own common.j and Blizzard.j (see mapScriptJassEnv), as they are now. */
  base(warn?: (message: string) => void): Promise<JassEnv> {
    return mapScriptJassEnv((p) => this.sources.game(p), (p) => this.sources.own(p), warn);
  }

  /** The base with what the map script declares as the editors hold it now, and the trigger of each function. */
  map(): Promise<MapTable> {
    if (this.cache && this.cache.version === this.version) return this.cache.table;
    const version = this.version;
    const table = this.settle().then(() => this.build());
    this.cache = { version, table };
    // A failed build is asked again next time.
    table.catch(() => { if (this.cache?.table === table) this.cache = null; });
    // Changes during the wait: this answer is the table as of the call, the next call builds a new one.
    return table;
  }

  private async settle(): Promise<void> {
    // Only while changes are fresh: an unchanged table is built at once.
    for (;;) {
      const wait = this.lastChange + this.settleMs - Date.now();
      if (this.lastChange === 0 || wait <= 0) return;
      await new Promise((r) => setTimeout(r, wait));
    }
  }

  private async build(): Promise<MapTable> {
    // The base as of the build: a change to the common.j during it starts a new table.
    const base = await this.base();
    let live: LiveScript | null = null;
    try { live = await this.sources.script(); } catch { live = null; }
    if (live && live.text) {
      if (!live.vjass) return { env: envFrom([live.text], base, ["map"]), triggers: triggerOfFunctions(live.text), live };
      // vJASS texts: the libraries' own functions are in the saved script JassHelper made; the rest is live.
      const saved = await this.sources.saved().catch(() => null);
      const parent = saved ? envFrom([saved], base, ["map"]) : base;
      return { env: envFrom([live.text], parent, ["map"]), triggers: new Map([...(saved ? triggerOfFunctions(saved) : []), ...triggerOfFunctions(live.text)]), live };
    }
    const saved = await this.sources.saved().catch(() => null);
    return saved ? { env: envFrom([saved], base, ["map"]), triggers: triggerOfFunctions(saved) } : { env: base, triggers: new Map() };
  }
}
