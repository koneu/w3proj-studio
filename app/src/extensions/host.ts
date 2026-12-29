import type { ExtensionContext, ExtensionManifest, ExtensionModule, W3Api } from "./api";
import { ApiScope, ContributionRegistry, scopeApi, type Undo } from "./contributions";

export interface ExtensionRecord {
  manifest: ExtensionManifest;
  source: "builtin" | "user" | "project";
  /** Folder on disk for user/project extensions. */
  dir: string | null;
  load: () => Promise<ExtensionModule>;
  active: boolean;
  /** Listed in "extensions.disabled": contributes nothing and never activates. */
  disabled: boolean;
  activating?: Promise<void>;
  error?: string;
  /** Why its extension.json can't be used: it is listed with that, contributes nothing and never activates. */
  broken?: string;
  ctx?: ExtensionContext;
  /** Its module, once loaded (for deactivate()). */
  module?: ExtensionModule;
  /** What its activate() registered through the API, undone when it unloads. */
  scope?: ApiScope;
}

interface ExternalExtension {
  dir: string;
  source: "user" | "project";
  manifest: ExtensionManifest;
  main_source: string | null;
  /** Why its extension.json can't be used: `manifest` then only names it (by its folder). */
  error?: string | null;
}

/** Loads extension manifests, applies their contributions and activates
 *  extensions lazily when one of their activation events fires. */
export class ExtensionHost {
  readonly extensions: ExtensionRecord[] = [];
  /** Per extension, what its manifest contributed (commands, views, editors, settings, MCP tools, keys). */
  readonly contributions = new ContributionRegistry();
  /** Which extensions got a service from which at run time (user -> providers): they rest on them as dependents do. */
  readonly serviceUsers = new Map<string, Set<string>>();

  constructor(
    private api: W3Api,
    /** Applies an extension's manifest contributions; what it hands back undoes them (the extension disabled). */
    private contribute: (rec: ExtensionRecord) => Undo[] | void,
    private log: (line: string) => void,
    private isDisabled: (id: string) => boolean = () => false,
  ) {}

  addBuiltins() {
    const manifests = import.meta.glob<ExtensionManifest>("../builtin/*/extension.json", { eager: true, import: "default" });
    const modules = import.meta.glob<ExtensionModule>("../builtin/*/index.ts");
    for (const [path, manifest] of Object.entries(manifests)) {
      const load = modules[path.replace("extension.json", "index.ts")];
      this.add({ manifest, source: "builtin", dir: null, load: load ?? (async () => ({ activate() {} })), active: false, disabled: false });
    }
  }

  addExternal(list: ExternalExtension[]) {
    for (const ext of list) {
      if (!ext.manifest?.id) continue;
      if (this.extensions.some((e) => e.manifest.id === ext.manifest.id)) {
        this.log(`skipping ${ext.manifest.id} from ${ext.dir}: an extension with that id is already loaded`);
        continue;
      }
      if (ext.error) {
        this.log(`${ext.dir} can't be loaded: ${ext.error}`);
        this.extensions.push({ manifest: ext.manifest, source: ext.source, dir: ext.dir, load: async () => ({ activate() {} }), active: false, disabled: this.isDisabled(ext.manifest.id), error: ext.error, broken: ext.error });
        continue;
      }
      const load = async (): Promise<ExtensionModule> => {
        if (!ext.main_source) return { activate() {} };
        // Extensions are plain ES modules; they receive the API in activate().
        const url = URL.createObjectURL(new Blob([ext.main_source], { type: "text/javascript" }));
        try {
          return await import(/* @vite-ignore */ url);
        } finally {
          URL.revokeObjectURL(url);
        }
      };
      this.add({ manifest: ext.manifest, source: ext.source, dir: ext.dir, load, active: false, disabled: false });
    }
  }

  private add(rec: ExtensionRecord) {
    rec.disabled = this.isDisabled(rec.manifest.id);
    this.extensions.push(rec);
    if (rec.disabled) this.log(`${rec.manifest.id} is disabled (setting "extensions.disabled")`);
    else this.contributions.add(rec.manifest.id, ...(this.contribute(rec) ?? []));
  }

  /** Unloads an active extension: its deactivate(), then its subscriptions and everything it registered through the
   *  API, the last first. It can activate again later. Resolves with the errors met (empty: it all went). */
  async deactivate(e: ExtensionRecord): Promise<string[]> {
    // One still starting is let finish: what it registers on the way is then known and undone.
    await e.activating;
    const errors: string[] = [];
    if (e.active) {
      try { await e.module?.deactivate?.(); } catch (err) { errors.push(`deactivate: ${err instanceof Error ? err.message : String(err)}`); }
    }
    errors.push(...(e.scope?.close(e.ctx?.subscriptions ?? []) ?? []));
    e.active = false;
    e.activating = undefined;
    e.error = undefined;
    e.ctx = undefined;
    e.scope = undefined;
    this.serviceUsers.delete(e.manifest.id);
    if (errors.length) this.log(`unloading ${e.manifest.id}: ${errors.join("; ")}`);
    return errors;
  }

  /** Disables an extension now: it unloads, and every contribution of its manifest goes. Its dependents must go first
   *  (contributions.ts disableOrder). Resolves with the errors met: with any, a reload finishes the job. */
  async disable(e: ExtensionRecord): Promise<string[]> {
    if (e.disabled) return [];
    // Off first: no event starts it again while it unloads.
    e.disabled = true;
    const errors = await this.deactivate(e);
    errors.push(...this.contributions.remove(e.manifest.id));
    this.log(`disabled ${e.manifest.id}${errors.length ? ` (a reload finishes it: ${errors.join("; ")})` : ""}`);
    return errors;
  }

  /** Enables an extension now: its manifest's contributions come back, and it activates at once if it would have at
   *  the start ("onStartup", "*"); else on its first command, view, editor, service or MCP tool, as always. What it
   *  needs must be enabled first (contributions.ts enableOrder). */
  async enable(e: ExtensionRecord): Promise<void> {
    if (!e.disabled) return;
    e.disabled = false;
    e.error = e.broken;
    if (e.broken) return;
    e.activating = undefined;
    this.contributions.add(e.manifest.id, ...(this.contribute(e) ?? []));
    this.log(`enabled ${e.manifest.id}`);
    if (this.handles(e, "onStartup") || this.handles(e, "*")) await this.activate(e);
  }

  async fire(event: string) {
    const matching = this.extensions.filter((e) => !e.active && !e.disabled && !e.error && this.handles(e, event));
    await Promise.all(matching.map((e) => this.activate(e)));
  }

  private handles(e: ExtensionRecord, event: string): boolean {
    const events = e.manifest.activationEvents ?? [];
    if (events.includes("*") || events.includes(event)) return true;
    // Contributing a command/view/editor implies the matching activation event.
    const c = e.manifest.contributes ?? {};
    const [kind, id] = event.split(/:(.*)/s);
    if (kind === "onCommand") return !!c.commands?.some((x) => x.id === id);
    if (kind === "onView") return !!c.views?.some((x) => x.id === id);
    if (kind === "onEditor") return !!c.editors?.some((x) => x.id === id);
    if (kind === "onService") return !!c.services?.some((x) => x.id === id);
    if (kind === "onMcpTool") return !!c.mcpTools?.some((x) => x.name === id);
    return false;
  }

  private services = new Map<string, unknown>();

  provideService(id: string, impl: unknown): { dispose(): void } {
    if (this.services.has(id)) throw new Error(`The service "${id}" is already provided.`);
    this.services.set(id, impl);
    return { dispose: () => { if (this.services.get(id) === impl) this.services.delete(id); } };
  }

  async getService<T>(id: string): Promise<T> {
    if (!this.services.has(id)) {
      const provider = this.extensions.find((e) => e.manifest.contributes?.services?.some((s) => s.id === id));
      if (!provider) throw new Error(`No extension provides the service "${id}".`);
      if (provider.disabled) throw new Error(`The service "${id}" comes from ${provider.manifest.name} (${provider.manifest.id}), which is disabled.`);
      await this.activate(provider);
      if (provider.error) throw new Error(`The service "${id}" is unavailable: ${provider.manifest.id} failed to activate (${provider.error}).`);
    }
    if (!this.services.has(id)) throw new Error(`${id} is declared but its extension didn't register it.`);
    return this.services.get(id) as T;
  }

  /** Whether `id` is `target` or depends on it, by the manifests. */
  private dependsOn(id: string, target: string, seen = new Set<string>()): boolean {
    if (id === target) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    const deps = this.extensions.find((x) => x.manifest.id === id)?.manifest.extensionDependencies ?? [];
    return deps.some((d) => this.dependsOn(d, target, seen));
  }

  /** Activates the extensions `e` depends on. A loop is told by the manifests before anything waits: two of its members
   *  started side by side would each wait for the other. Throws naming a missing or
   *  disabled one. */
  private async activateDependencies(e: ExtensionRecord) {
    for (const id of e.manifest.extensionDependencies ?? []) {
      if (this.dependsOn(id, e.manifest.id)) throw new Error(`requires ${id}, which depends on it (dependency cycle)`);
      const dep = this.extensions.find((x) => x.manifest.id === id);
      if (!dep) throw new Error(`requires ${id}, which isn't installed`);
      if (dep.disabled) throw new Error(`requires ${dep.manifest.name} (${id}), which is disabled`);
      await this.activate(dep);
      if (dep.error) throw new Error(`requires ${id}, which failed to activate`);
    }
  }

  activate(e: ExtensionRecord): Promise<void> {
    if (e.broken) return Promise.resolve();
    e.activating ??= (async () => {
      const started = performance.now();
      try {
        await this.activateDependencies(e);
        const mod = await e.load();
        e.module = mod;
        e.ctx = { extensionId: e.manifest.id, extensionPath: e.dir, subscriptions: [] };
        // Its own view of the API: what it registers is known, so disabling it can undo all of it.
        const id = e.manifest.id;
        e.scope = new ApiScope(id, (service) => {
          const provider = this.extensions.find((x) => x.manifest.contributes?.services?.some((s) => s.id === service));
          if (!provider || provider === e) return;
          const from = this.serviceUsers.get(id) ?? new Set<string>();
          from.add(provider.manifest.id);
          this.serviceUsers.set(id, from);
        });
        await mod.activate(scopeApi(this.api, e.scope), e.ctx);
        e.active = true;
        this.log(`activated ${e.manifest.id} (${e.source}) in ${Math.round(performance.now() - started)} ms`);
      } catch (err) {
        e.error = err instanceof Error ? err.message : String(err);
        this.log(`failed to activate ${e.manifest.id}: ${err}`);
        console.error(err);
        // What it registered before it failed goes, as when it is disabled: no half-started extension's commands.
        const left = e.scope?.close(e.ctx?.subscriptions ?? []) ?? [];
        if (left.length) this.log(`undoing ${e.manifest.id}'s registrations: ${left.join("; ")}`);
      }
    })();
    return e.activating;
  }
}
