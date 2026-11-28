// A terrain editor that can be made again inside its tab. A map resize (Map Size, its undo and redo) gives the map
// another size, and the editor's renderer buffers, objects, pathing, shadows and tool groups are all built for the size
// it opened with: they are built anew, from the files, in the same tab. The tab, its place among the others, which tab
// is in front, and the EditorInstance the workbench holds all stay; that instance passes everything on to the editor
// inside, whichever it is now.

import type { EditorDocument, EditorInstance, EditorProvider } from "../../extensions/api";

export interface InPlaceHost {
  /** What the workbench holds: passes everything on to the editor inside. */
  readonly instance: EditorInstance;
  /** The editor inside now (a stand-in while it is made again). */
  current(): EditorInstance;
  /** Disposes the editor inside and makes it again from the files, in the same element. Resolves once it is there:
   *  false when the tab closed meanwhile. One at a time; a failure shows in the tab and passes on. */
  rebuild(): Promise<boolean>;
  readonly disposed: boolean;
}

/** Whether an editor shows the file `key` (lower case): its own, or one it watches (as the workbench asks). */
function shows(inst: EditorInstance, own: string, key: string): boolean {
  return key === own || !!inst.watches?.some((w) => w.replace(/\\/g, "/").toLowerCase() === key) || !!inst.watchesPath?.(key);
}

/** How often a rebuild is done again for files saved while it was made, which the new editor couldn't take in place. */
const MAX_AGAIN = 3;

/** Wraps `inner` so that each editor it makes can be made again in its tab (`hosts`, by document path, holds the open
 *  ones). `failed`: what the tab shows when making it again fails. */
export function inPlaceProvider(hosts: Map<string, InPlaceHost>, inner: EditorProvider, failed: (el: HTMLElement, e: unknown) => void): EditorProvider {
  return {
    async resolve(el: HTMLElement, doc: EditorDocument): Promise<EditorInstance> {
      const own = doc.path.replace(/\\/g, "/").toLowerCase();
      let disposed = false;
      /** Files saved while the editor inside is made: the stand-in takes them, the new editor is given them after. */
      let missed = new Set<string>();
      const standIn = (): EditorInstance => ({
        watchesPath: () => true,
        reloadFile: (key: string) => { missed.add(key); return Promise.resolve(true); },
      });
      let inside: EditorInstance = standIn();
      let queue: Promise<unknown> = Promise.resolve();
      const make = async () => {
        for (let n = 0; ; n++) {
          missed = new Set();
          inside = standIn();
          const made = await inner.resolve(el, doc);
          if (disposed) { made.dispose?.(); return false; }
          inside = made;
          const due = [...missed].filter((k) => shows(made, own, k));
          missed = new Set();
          let taken = true;
          for (const k of due) {
            if (!made.reloadFile || !(await made.reloadFile(k).catch(() => false))) { taken = false; break; }
          }
          if (disposed) return false;
          if (taken || n >= MAX_AGAIN) return true;
          // Its own file or one it watches changed while it was made, and it can't take that in place: made again.
          made.dispose?.();
          inside = standIn();
          el.replaceChildren();
        }
      };
      const host: InPlaceHost = {
        instance: new Proxy({} as EditorInstance, {
          get(_, p) {
            if (p === "dispose") return dispose;
            const v = Reflect.get(inside, p) as unknown;
            return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(inside) : v;
          },
          has(_, p) { return p === "dispose" || p in inside; },
        }),
        current: () => inside,
        get disposed() { return disposed; },
        rebuild: () => {
          const run = queue.then(async () => {
            if (disposed) return false;
            const hadFocus = typeof document !== "undefined" && !!document.activeElement && el.contains(document.activeElement);
            const old = inside;
            inside = standIn();
            old.dispose?.();
            el.replaceChildren();
            // What it opens on is the files as they are: nothing of the old editor is unsaved (a resize saves it first).
            doc.setDirty(false);
            try {
              if (!(await make())) return false;
            } catch (e) {
              inside = standIn();
              el.replaceChildren();
              failed(el, e);
              throw e;
            }
            if (hadFocus) inside.focus?.();
            return true;
          });
          queue = run.catch(() => {});
          return run;
        },
      };
      function dispose() {
        if (disposed) return;
        disposed = true;
        if (hosts.get(doc.path) === host) hosts.delete(doc.path);
        inside.dispose?.();
        inside = {};
      }
      hosts.set(doc.path, host);
      const first = make();
      queue = first.catch(() => {});
      try {
        await first;
      } catch (e) {
        dispose();
        throw e;
      }
      return host.instance;
    },
  };
}
