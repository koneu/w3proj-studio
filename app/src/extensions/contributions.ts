// What each extension added to the workbench, so that disabling it takes all of it away again without a reload (as
// VS Code does): its manifest's contributions (commands, views and containers, editors, settings, MCP tools, keys)
// and what its activate() registered through the API (handlers, providers, listeners, status bar items, services).

import type { Disposable, ExtensionManifest } from "./api";
import { requires } from "./graph";

/** Something to undo: a Disposable or a plain function (what some APIs hand back). */
export type Undo = Disposable | (() => void);

const run = (u: Undo) => (typeof u === "function" ? u() : u.dispose());

/** Disposes each once, the last added first; the errors thrown, as text (the rest still run). */
export function disposeAll(list: Iterable<Undo>): string[] {
  const errors: string[] = [];
  for (const u of [...new Set(list)].reverse()) {
    try { run(u); } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); }
  }
  return errors;
}

/** Per extension, the things to undo when it goes. */
export class ContributionRegistry {
  private by = new Map<string, Undo[]>();

  add(extensionId: string, ...undo: Undo[]) {
    const list = this.by.get(extensionId) ?? [];
    list.push(...undo);
    this.by.set(extensionId, list);
  }

  count(extensionId: string): number {
    return this.by.get(extensionId)?.length ?? 0;
  }

  /** Undoes everything `extensionId` added, the last first; the errors thrown (empty: it all went). */
  remove(extensionId: string): string[] {
    const list = this.by.get(extensionId) ?? [];
    this.by.delete(extensionId);
    return disposeAll(list);
  }
}

const isDisposable = (v: unknown): v is Disposable =>
  !!v && typeof v === "object" && typeof (v as Disposable).dispose === "function";

/** What one extension's activate() registered through its API. Closed when the extension unloads: whatever it still
 *  registers afterwards (an async continuation) is undone at once. What the extension undoes itself meanwhile (an
 *  editor's listeners when it closes) is let go of then: held on to, each closed editor would stay in memory through
 *  its listeners (a terrain editor some 70 MB) until the extension unloads. */
export class ApiScope {
  private held = new Set<Undo>();
  private closed = false;

  constructor(readonly extensionId: string, private onServiceGet: (service: string) => void = () => {}) {}

  /** How many things are held now (for tests). */
  get count(): number {
    return this.held.size;
  }

  /** Holds `u` until the scope closes or `u` is undone by its owner. Returned is what the owner gets: a Disposable
   *  itself, with its dispose letting go of it here; a function wrapped the same way. */
  hold<U extends Undo>(u: U): U {
    if (this.closed) { disposeAll([u]); return u; }
    if (typeof u === "function") {
      const own = (() => { this.held.delete(own); (u as () => void)(); }) as U;
      this.held.add(own);
      return own;
    }
    const dispose = u.dispose;
    try {
      u.dispose = () => { this.held.delete(u); dispose.call(u); };
    } catch {
      // One that can't be changed (frozen) is held until the scope closes.
    }
    this.held.add(u);
    return u;
  }

  /** Undoes what was held (with `more`, e.g. the context's subscriptions, each once); the errors thrown. */
  close(more: Iterable<Undo> = []): string[] {
    this.closed = true;
    const list = [...this.held, ...more];
    this.held.clear();
    return disposeAll(list);
  }

  /** A call's result: a Disposable handed back is held; `backend.listen`'s promised one too. */
  result(path: string, args: unknown[], value: unknown): unknown {
    if (path === "services.get" && typeof args[0] === "string") this.onServiceGet(args[0]);
    if (isDisposable(value)) return this.hold(value);
    if (path === "backend.listen" && value instanceof Promise) {
      return value.then((d) => (isDisposable(d) || typeof d === "function" ? this.hold(d as Undo) : d));
    }
    return value;
  }
}

/** `api` as one extension sees it: the same functions, with what they hand back to undo held in `scope`. Functions
 *  are looked up at each call, so a function replaced on `api` later (a test's stub) is the one called. */
export function scopeApi<T extends object>(api: T, scope: ApiScope): T {
  const wrap = <O extends object>(target: O, path: string): O => {
    const objects = new Map<string, { of: object; proxy: object }>();
    return new Proxy(target, {
      get(t, prop) {
        const v = Reflect.get(t, prop, t) as unknown;
        if (typeof prop !== "string") return v;
        const at = path ? `${path}.${prop}` : prop;
        if (typeof v === "function") return (...args: unknown[]) => scope.result(at, args, (v as (...a: unknown[]) => unknown).apply(t, args));
        if (v && typeof v === "object" && !ArrayBuffer.isView(v) && !Array.isArray(v)) {
          const known = objects.get(prop);
          if (known?.of === v) return known.proxy;
          const proxy = wrap(v, at);
          objects.set(prop, { of: v, proxy });
          return proxy;
        }
        return v;
      },
    });
  };
  return wrap(api, "");
}

type Manifest = Pick<ExtensionManifest, "id" | "extensionDependencies">;

/**
 * What disabling `id` disables: the enabled extensions that need it (declared, or found using one of its services at
 * run time, `users`: service user -> the extensions it got services from), and those that need them; then `id`.
 * Dependents come first, so nothing is unloaded while something still holds on to it.
 */
export function disableOrder(id: string, all: Manifest[], disabled: ReadonlySet<string>, users: ReadonlyMap<string, ReadonlySet<string>> = new Map()): string[] {
  const out: string[] = [];
  const seen = new Set<string>([id]);
  const visit = (of: string) => {
    const direct = new Set(all.filter((m) => m.extensionDependencies?.includes(of)).map((m) => m.id));
    for (const [user, from] of users) if (from.has(of)) direct.add(user);
    for (const d of [...direct].sort()) {
      if (seen.has(d) || disabled.has(d) || !all.some((m) => m.id === d)) continue;
      seen.add(d);
      visit(d);
      out.push(d);
    }
  };
  visit(id);
  // A dependent's own dependents went first (visit pushes after recursing).
  return [...out, id];
}

/** What enabling `id` enables: the disabled extensions it needs, directly or not (those first), then `id`. Missing
 *  ones are left out (it stays blocked by them). */
export function enableOrder(id: string, all: Manifest[], disabled: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const seen = new Set<string>([id]);
  const visit = (of: string) => {
    for (const dep of requires(of, all)) {
      if (seen.has(dep) || !all.some((m) => m.id === dep)) continue;
      seen.add(dep);
      visit(dep);
      if (disabled.has(dep)) out.push(dep);
    }
  };
  visit(id);
  return [...out, id];
}
