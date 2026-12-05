import type { Disposable, ViewContainerContribution, ViewContribution, ViewProvider } from "../extensions/api";
import { copyButton, disposable, h } from "./dom";
import { restoreScroll, watchScroll } from "../lib/scrollrestore";
import { scrollOf } from "../lib/viewstate";
import type { SideLayout } from "./viewmemory";

interface ViewState {
  contribution: ViewContribution;
  provider?: ViewProvider;
  body: HTMLElement;
  actions: HTMLElement;
  rendered?: void | Disposable;
  collapsed: boolean;
}

/** Activity bar + side bar. Containers and views come from manifests;
 *  providers are attached when their extension activates. */
export class ViewService {
  readonly activityBar = h("div.activitybar");
  readonly sidebar = h("div.sidebar");
  private containers: ViewContainerContribution[] = [];
  private views = new Map<string, ViewState>();
  private active: string | null = null;
  /** The side bar's scroll per container as last seen or remembered. */
  private scrolls = new Map<string, number>();
  /** Set while a remembered layout is applied: what that moves isn't a change by the user. */
  private applying = false;
  /** Called after the user changed the side bar's container, width, collapsed views or scroll. */
  onLayoutChange: () => void = () => {};
  activate: (event: string) => Promise<void> = async () => {};
  run: (command: string) => void = () => {};
  /** Set by the workbench: containers that don't show now (those that need a map, in a files project). */
  hidden: (c: ViewContainerContribution) => boolean = () => false;

  /** The activity bar and side bar again after what `hidden` says changed (a project opened or closed): a container
   *  that went is left for the explorer, one that came back is in the bar again. */
  refreshContainers() {
    const shown = this.containers.find((c) => c.id === this.active);
    if (shown && this.hidden(shown)) {
      const next = this.containers.find((x) => x.id === "explorer" && !this.hidden(x)) ?? this.containers.find((x) => !this.hidden(x));
      this.active = null;
      if (next && !this.sidebar.hidden) void this.showContainer(next.id);
      else this.sidebar.replaceChildren();
    }
    this.renderActivityBar();
  }
  /** The gear's tooltip: the command's title with the key it has now. */
  settingsTitle: () => string = () => "Open Settings";

  constructor() {
    watchScroll(this.sidebar, (top) => { if (this.active && !this.applying) { this.scrolls.set(this.active, top); this.onLayoutChange(); } });
    if (typeof ResizeObserver !== "undefined") {
      let last = -1;
      new ResizeObserver(() => {
        const w = this.sidebar.hidden ? last : this.sidebar.offsetWidth;
        if (w !== last && last >= 0 && !this.applying) this.onLayoutChange();
        last = w;
      }).observe(this.sidebar);
    }
  }

  /** The side bar as it is now, for remembering it per project. */
  layout(): SideLayout {
    const width = this.sidebar.style.width.endsWith("px") ? Math.round(parseFloat(this.sidebar.style.width)) : this.sidebar.hidden ? 0 : this.sidebar.offsetWidth;
    if (this.active && !this.sidebar.hidden) this.scrolls.set(this.active, this.sidebar.scrollTop);
    return {
      container: this.active ?? undefined,
      hidden: !!this.sidebar.hidden,
      width: width >= 100 ? width : undefined,
      collapsed: [...this.views.values()].filter((v) => v.collapsed).map((v) => v.contribution.id),
      scroll: Object.fromEntries(this.scrolls),
    };
  }

  /** Puts a remembered layout back (see layout()): the container, its width, collapsed views and scroll. */
  async applyLayout(l: SideLayout) {
    this.applying = true;
    try {
      if (l.width) this.sidebar.style.width = `${l.width}px`;
      if (l.collapsed) for (const v of this.views.values()) v.collapsed = l.collapsed.includes(v.contribution.id);
      for (const [k, top] of Object.entries(l.scroll ?? {})) { const n = scrollOf(top); if (n !== undefined) this.scrolls.set(k, n); }
      const id = l.container && this.containers.some((c) => c.id === l.container) ? l.container : this.active;
      if (id) await this.showContainer(id, true);
      if (l.hidden) this.toggleSidebar(false);
      this.renderActivityBar();
    } finally {
      this.applying = false;
    }
  }

  /** Adds a container to the activity bar; disposing takes it away (its extension disabled). */
  contributeContainer(c: ViewContainerContribution): Disposable {
    this.containers.push(c);
    this.containers.sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
    this.renderActivityBar();
    return disposable(() => this.removeContainer(c));
  }

  /** Declares a view; disposing takes it away, from the side bar too when it shows there. */
  contributeView(v: ViewContribution): Disposable {
    const state: ViewState = { contribution: v, body: h("div.view-body"), actions: h("div.view-actions"), collapsed: false };
    this.views.set(v.id, state);
    // Shown at once in the side bar showing its container (an extension enabled now, or a project's own).
    if (this.active === v.container) void this.showContainer(v.container, true);
    return disposable(() => this.removeView(v.id, state));
  }

  private removeContainer(c: ViewContainerContribution) {
    const i = this.containers.indexOf(c);
    if (i < 0) return;
    this.containers.splice(i, 1);
    if (this.active === c.id) {
      // The side bar showed it: it shows the explorer now (or the first container left), as at the start.
      const next = this.containers.find((x) => x.id === "explorer") ?? this.containers[0];
      this.active = null;
      if (next && !this.sidebar.hidden) void this.showContainer(next.id);
      else this.sidebar.replaceChildren();
    }
    this.renderActivityBar();
  }

  private removeView(id: string, state: ViewState) {
    if (this.views.get(id) !== state) return;
    (state.rendered as Disposable | undefined)?.dispose?.();
    state.rendered = undefined;
    state.provider = undefined;
    this.views.delete(id);
    // Taken off the side bar where it shows; the other views there stay as they are.
    state.body.closest(".view-section")?.remove();
  }

  register(id: string, provider: ViewProvider): Disposable {
    const v = this.views.get(id);
    if (!v) throw new Error(`view ${id} is not declared in any extension manifest`);
    v.provider = provider;
    this.renderView(v);
    return disposable(() => {
      // Only its own provider: one registered again meanwhile (the extension enabled anew) stays.
      if (v.provider !== provider) return;
      (v.rendered as Disposable | undefined)?.dispose?.();
      v.rendered = undefined;
      v.provider = undefined;
      v.body.replaceChildren();
      v.actions.replaceChildren();
    });
  }

  refresh(id: string) {
    const v = this.views.get(id);
    if (v) this.renderView(v);
  }

  toggleSidebar(show = this.sidebar.hidden) {
    this.sidebar.hidden = !show;
    if (!this.applying) this.onLayoutChange();
  }

  async showContainer(id: string, force = false): Promise<void> {
    if (!force && this.active === id && !this.sidebar.hidden && this.sidebar.childElementCount) {
      this.renderActivityBar();
      return;
    }
    if (this.active && !this.sidebar.hidden && this.sidebar.childElementCount) this.scrolls.set(this.active, this.sidebar.scrollTop);
    const changed = this.active !== id || this.sidebar.hidden;
    this.active = id;
    this.sidebar.hidden = false;
    const container = this.containers.find((c) => c.id === id);
    // A container that needs a map isn't shown in a files project (a remembered layout may name one): the explorer is.
    if (container && this.hidden(container) && id !== "explorer") return this.showContainer("explorer", force);
    const views = [...this.views.values()].filter((v) => v.contribution.container === id);
    this.sidebar.replaceChildren(
      h("div.sidebar-title", {}, container?.title.toUpperCase() ?? id),
      ...views.map((v) => {
        const header = h(
          "div.view-header",
          { onclick: () => { v.collapsed = !v.collapsed; section.classList.toggle("collapsed", v.collapsed); this.onLayoutChange(); } },
          h("span.twistie", {}, "▾"),
          h("span.view-title", {}, v.contribution.title.toUpperCase()),
          v.actions,
        );
        const section = h(`div.view-section${v.collapsed ? ".collapsed" : ""}`, {}, header, v.body);
        return section;
      }),
    );
    this.renderActivityBar();
    if (changed && !this.applying) this.onLayoutChange();
    if (changed) this.sidebar.scrollTop = 0;
    restoreScroll(this.sidebar, this.scrolls.get(id));
    for (const v of views) {
      if (!v.provider) await this.activate(`onView:${v.contribution.id}`);
      // Rendered when it was registered: an extension's mistake here mustn't stop the other views.
      else try { v.provider.shown?.(); } catch (e) { console.error(`view ${v.contribution.id}: ${e}`); }
    }
  }

  private renderView(v: ViewState) {
    (v.rendered as Disposable | undefined)?.dispose?.();
    v.body.replaceChildren();
    v.actions.replaceChildren(
      ...(v.provider?.actions ?? []).map((a) =>
        h("button.icon-button", { title: a.title, onclick: (e: MouseEvent) => { e.stopPropagation(); this.run(a.command); } }, a.icon),
      ),
    );
    if (v.provider) {
      try {
        v.rendered = v.provider.render(v.body);
      } catch (e) {
        v.body.append(h("div.view-error", {}, `View failed: ${e} `, copyButton(`View failed: ${e}`)));
      }
    }
  }

  private renderActivityBar() {
    // At the bottom, as VS Code's gear: the Settings editor. Not a view: it never shows as the active one.
    const gear = h("button.activity.activity-settings", { title: this.settingsTitle(), "aria-label": "Open Settings",
      onmouseenter: () => { gear.title = this.settingsTitle(); }, onclick: () => this.run("w3.settings.open") }, "⚙");
    this.activityBar.replaceChildren(
      ...this.containers.filter((c) => !this.hidden(c)).map((c) =>
        h(
          `button.activity${c.id === this.active && !this.sidebar.hidden ? ".active" : ""}`,
          {
            title: c.title,
            onclick: () => {
              if (c.id === this.active && !this.sidebar.hidden) {
                this.toggleSidebar(false);
                this.renderActivityBar();
              } else this.showContainer(c.id);
            },
          },
          c.icon,
        ),
      ),
      gear,
    );
  }
}
