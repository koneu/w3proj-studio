// Tech Tree: the map's objects as a graph (a race, the map's custom objects, or what one object needs and enables) in an
// editor tab. The graph itself (edges, layers, findings, layout) is lib/objects/techtree.ts; the reading is load.ts.

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { OBJECTS_SERVICE, type ObjectsService } from "../../extensions/services";
import { EDGE_KINDS, EDGE_LABELS, NODE_H, NODE_W, buildTechGraph, type EdgeKind, type TechGraph, type TechNode, type TechScope } from "../../lib/objects/techtree";
import { keyOf } from "../../lib/keys";
import { Emitter, h } from "../../workbench/dom";
import { loadTechObjects } from "./load";

const EDITOR_PATH = "w3:tech-tree";
const NS = "http://www.w3.org/2000/svg";

const RACES: [string, string][] = [["human", "Human"], ["orc", "Orc"], ["undead", "Undead"], ["nightelf", "Night Elf"]];

/** The line of each edge kind: colour and dash pattern (the legend draws the same). */
const STYLE: Record<EdgeKind, { color: string; dash: string; width: number }> = {
  builds: { color: "#e0a030", dash: "7 4", width: 1.6 },
  trains: { color: "#4a9eff", dash: "", width: 1.8 },
  researches: { color: "#b77cff", dash: "2 3", width: 2 },
  upgrades: { color: "#4cc38a", dash: "", width: 3 },
  requires: { color: "#e06c75", dash: "10 4 2 4", width: 1.6 },
  sells: { color: "#d19a66", dash: "1 4", width: 2.4 },
  has: { color: "#8a8f98", dash: "5 3", width: 1.2 },
  summons: { color: "#56b6c2", dash: "6 3", width: 1.8 },
  morphs: { color: "#c678dd", dash: "3 3", width: 1.8 },
  trigger: { color: "#98c379", dash: "8 3 2 3", width: 1.8 },
  either: { color: "#e06c75", dash: "2 3", width: 1.2 },
};

/** The words an edge carries where the data says a tier or a level: "tier 2", "for level 2" (an upgrade's), "level 3" (needed of the other). */
export function edgeNote(e: { kind: EdgeKind; level?: number; tier?: number }, toKind: string | undefined, fromKind: string | undefined): string {
  const parts: string[] = [];
  if (e.kind === "requires" && e.tier !== undefined) parts.push(toKind === "upgrade" ? `for level ${e.tier}` : `tier ${e.tier}`);
  if (e.kind === "requires" && e.level !== undefined && (e.level > 1 || fromKind === "upgrade")) parts.push(`level ${e.level}`);
  return parts.join(", ");
}

/** The Object Editor's kind of file for a node. */
const EXT: Record<string, string> = { unit: "w3u", building: "w3u", hero: "w3u", upgrade: "w3q", item: "w3t", ability: "w3a" };

const el = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, ...kids: (Node | string)[]): SVGElementTagNameMap[K] => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  for (const c of kids) e.append(c);
  return e;
};

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The scope a command's argument names; a thrown error says what is wrong. */
export function scopeOf(arg: unknown): TechScope {
  const a = arg as { kind?: unknown; race?: unknown; id?: unknown } | null;
  if (a?.kind === "custom") return { kind: "custom" };
  if (a?.kind === "race" && typeof a.race === "string" && RACES.some(([r]) => r === (a.race as string).toLowerCase())) return { kind: "race", race: (a.race as string).toLowerCase() };
  if (a?.kind === "object" && typeof a.id === "string" && a.id.trim()) return { kind: "object", id: a.id.trim() };
  throw new Error("A tech tree scope is { kind: \"race\", race: \"human\" | \"orc\" | \"undead\" | \"nightelf\" }, { kind: \"custom\" } or { kind: \"object\", id }.");
}

export function activate(w3: W3Api, ctx: ExtensionContext) {
  let want: TechScope = { kind: "race", race: "human" };
  const requested = new Emitter<void>();
  const fail = (e: unknown) => { void w3.window.showError(String((e as Error)?.message ?? e)); };
  const show = async (scope: TechScope) => { want = scope; requested.fire(undefined); await w3.editors.open(EDITOR_PATH); };

  ctx.subscriptions.push(
    w3.commands.register("w3.techTree.show", async (arg?: unknown) => {
      if (arg !== undefined) return show(scopeOf(arg));
      const picked = await w3.window.quickPick<TechScope | "object">([
        ...RACES.map(([race, label]) => ({ label, description: "Every unit, building, hero and upgrade", value: { kind: "race", race } as TechScope })),
        { label: "Custom objects of this map", description: "The map's own and changed objects with what they touch", value: { kind: "custom" } as TechScope },
        { label: "One unit, building or upgrade…", description: "What it needs and what it enables", value: "object" as const },
      ], { placeholder: "Show the tech tree of…" });
      if (!picked?.value) return;
      if (picked.value === "object") {
        const id = (await w3.window.inputBox({ prompt: "Object id of a unit, building, hero or upgrade", placeholder: "hfoo" }))?.trim();
        if (id) await show({ kind: "object", id });
        return;
      }
      await show(picked.value);
    }),
    w3.commands.register("w3.techTree.scope", () => JSON.parse(JSON.stringify(want))),
    w3.editors.registerProvider("w3.techTree", {
      resolve(host) {
        const root = h("div.tt");
        host.append(root);
        let scope = want, depth = 3, abilities = false, items = false;
        let graph: TechGraph | null = null, error = "", loading = true, token = 0, closed = false;
        let selected = "", query = "";
        let objects: ObjectsService | null = null;
        const subs: { dispose(): void }[] = [];
        // The view: a scale and the place of the graph's origin on screen. `fitNext`: fit once the graph is there.
        let scale = 1, tx = 20, ty = 20, fitNext = true;

        // Parts that stay between drawings (so typing in the boxes isn't interrupted).
        const svg = el("svg", { class: "tt-svg", tabindex: 0 });
        const view = el("g", { class: "tt-view" });
        const defs = el("defs");
        for (const k of EDGE_KINDS) defs.append(el("marker", { id: `tt-arrow-${k}`, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto" }, el("path", { d: "M0,0 L10,5 L0,10 z", fill: STYLE[k].color })));
        svg.append(defs, view);
        const side = h("div.tt-side");
        const select = h("select.tt-scope", { title: "What the graph shows", onchange: (e: Event) => {
          const v = (e.target as HTMLSelectElement).value;
          scope = v === "custom" ? { kind: "custom" } : v === "object" ? { kind: "object", id: scope.kind === "object" ? scope.id : selected || "" } : { kind: "race", race: v };
          reload(true);
        } }, ...RACES.map(([r, label]) => h("option", { value: r }, label)), h("option", { value: "custom" }, "Custom objects"), h("option", { value: "object" }, "One object"));
        const objectBox = h("input.tt-object", { type: "text", placeholder: "object id", title: "A unit, building, hero or upgrade id; Enter shows it", style: { width: "6em" }, onkeydown: (e: KeyboardEvent) => {
          if (keyOf(e) === "Enter") { const id = (e.target as HTMLInputElement).value.trim(); if (id) { scope = { kind: "object", id }; reload(true); } }
        } });
        const depthBox = h("input.tt-depth", { type: "number", min: 1, max: 12, step: 1, value: "3", style: { width: "3.5em" }, title: "How many steps to follow what the object needs and enables", onchange: (e: Event) => {
          const n = Math.floor(Number((e.target as HTMLInputElement).value));
          depth = Number.isFinite(n) ? Math.min(12, Math.max(1, n)) : 3;
          (e.target as HTMLInputElement).value = String(depth);
          reload(true);
        } });
        const check = (cls: string, label: string, title: string, on: (v: boolean) => void) =>
          h("label.tt-switch", { title }, h(`input.${cls}`, { type: "checkbox", onchange: (e: Event) => { on((e.target as HTMLInputElement).checked); reload(true); } }), ` ${label}`);
        const searchBox = h("input.tt-search", { type: "search", placeholder: "Find a node", title: "Highlights the nodes whose name or id contains it; Enter goes to the first", oninput: (e: Event) => { query = (e.target as HTMLInputElement).value.trim().toLowerCase(); mark(); },
          onkeydown: (e: KeyboardEvent) => { if (keyOf(e) === "Enter") { const hit = hits()[0]; if (hit) { choose(hit.id); centre(hit); } } } });
        const toolbar = h("div.tt-toolbar", {}, h("h1", {}, "Tech Tree"), select, objectBox, h("label.tt-switch", {}, "Depth ", depthBox),
          check("tt-abilities", "Abilities", "Show the abilities of units and heroes, what they summon or turn units into, and what triggers make", (v) => { abilities = v; }),
          check("tt-items", "Items sold", "Show the items units sell", (v) => { items = v; }),
          h("button.tt-fit", { title: "Fit the whole graph in the view", onclick: () => fit() }, "Fit"), searchBox);
        const area = h("div.tt-area", {}, svg);
        root.append(toolbar, h("div.tt-body", {}, area, side));

        const applyView = () => view.setAttribute("transform", `translate(${tx} ${ty}) scale(${scale})`);
        const fit = () => {
          if (!graph || !graph.nodes.length) return;
          const w = area.clientWidth || 800, hgt = area.clientHeight || 500;
          const maxX = Math.max(...graph.nodes.map((n) => n.x)) + NODE_W, maxY = Math.max(...graph.nodes.map((n) => n.y)) + NODE_H;
          scale = Math.min(1.2, (w - 40) / maxX, (hgt - 40) / maxY);
          tx = (w - maxX * scale) / 2; ty = Math.max(20, (hgt - maxY * scale) / 2);
          applyView();
        };
        const centre = (n: TechNode) => {
          tx = (area.clientWidth || 800) / 2 - (n.x + NODE_W / 2) * scale; ty = (area.clientHeight || 500) / 2 - (n.y + NODE_H / 2) * scale;
          applyView();
        };
        const hits = () => (graph && query ? graph.nodes.filter((n) => n.name.toLowerCase().includes(query) || n.id.toLowerCase().includes(query)) : []);
        /** Selection, highlight and dimming, on the drawn nodes. */
        const mark = () => {
          const hit = new Set(hits().map((n) => n.id));
          for (const g of view.querySelectorAll<SVGGElement>(".tt-node")) {
            const id = g.dataset.id!;
            g.classList.toggle("sel", id === selected);
            g.classList.toggle("hit", hit.has(id));
            g.classList.toggle("dim", !!query && !hit.has(id));
          }
        };
        const open = (n: TechNode) => {
          const ext = EXT[n.kind];
          if (n.kind === "any" || n.kind === "trigger") return;
          if (!ext) { void w3.window.showError(`${n.id} doesn't exist, so there is nothing to open.`); return; }
          void w3.commands.execute("w3.objectEditor.open", ext, n.id).catch(fail);
        };
        const choose = (id: string) => { selected = id; mark(); details(); };
        const fact = (label: string, v: number | undefined) => (v === undefined ? null : h("div.tt-fact", {}, h("span.muted", {}, `${label} `), String(Math.round(v * 100) / 100)));

        const details = () => {
          const n = graph?.nodes.find((x) => x.id === selected);
          const parts: (HTMLElement | null)[] = [];
          if (n) {
            const food = n.foodUsed !== undefined || n.foodMade !== undefined ? `${n.foodUsed ? `uses ${n.foodUsed}` : ""}${n.foodUsed && n.foodMade ? ", " : ""}${n.foodMade ? `makes ${n.foodMade}` : ""}` : "";
            parts.push(
              h("div.tt-title", {}, n.name), h("div.muted.tt-id", {}, `${n.id} · ${n.kind}${n.custom ? " · custom" : n.changed ? " · changed" : ""}`),
              n.members ? h("div.tt-fact.tt-members", {}, h("span.muted", {}, "Any of "), n.members.map((m) => graph?.nodes.find((x) => x.id === m)?.name ?? m).join(", ")) : null,
              fact("Gold", n.gold || undefined), fact("Lumber", n.lumber || undefined), fact("Build time", n.time || undefined),
              food ? h("div.tt-fact", {}, h("span.muted", {}, "Food "), food) : null,
              h("div.tt-actions", {}, n.kind === "missing" || n.kind === "any" || n.kind === "trigger" ? null : h("button.tt-open", { onclick: () => open(n) }, "Open in Object Editor"),
                n.kind !== "missing" && n.kind !== "any" && n.kind !== "trigger" && n.kind !== "item" && n.kind !== "ability" ? h("button.tt-focus", { title: "What it needs and what it enables", onclick: () => { scope = { kind: "object", id: n.id }; reload(true); } }, "Show its needs and enables") : null));
          } else parts.push(h("div.muted", {}, "Click a node for its facts; double-click or Enter opens it in the Object Editor."));
          const findings = graph?.findings ?? [];
          parts.push(h("div.tt-head", {}, findings.length ? `Problems (${findings.length})` : "No problems found"));
          for (const f of findings) {
            parts.push(h("div.tt-finding", { "data-kind": f.kind, title: "Select it", onclick: () => { const n2 = graph!.nodes.find((x) => f.nodes.includes(x.id)); if (n2) { choose(n2.id); centre(n2); } } }, f.message));
          }
          parts.push(h("div.tt-head", {}, "Legend"));
          for (const k of EDGE_KINDS) {
            const st = STYLE[k];
            const line = el("svg", { width: 44, height: 10, class: "tt-legend-line" }, el("line", { x1: 1, y1: 5, x2: 43, y2: 5, stroke: st.color, "stroke-width": st.width, "stroke-dasharray": st.dash, "stroke-linecap": "round" }));
            parts.push(h("div.tt-legend", { "data-kind": k }, line as unknown as Node, ` ${EDGE_LABELS[k]}`));
          }
          parts.push(h("div.tt-legend-note.muted", {}, "Bold outline: custom object. Dashed outline: changed game object. Red: a problem."));
          side.replaceChildren(...parts.filter((p): p is HTMLElement => p !== null));
        };

        const render = () => {
          view.replaceChildren();
          select.value = scope.kind === "race" ? scope.race : scope.kind;
          objectBox.style.display = scope.kind === "object" ? "" : "none";
          objectBox.value = scope.kind === "object" ? scope.id : objectBox.value;
          depthBox.disabled = scope.kind !== "object";
          root.querySelector<HTMLInputElement>("input.tt-abilities")!.checked = abilities;
          root.querySelector<HTMLInputElement>("input.tt-items")!.checked = items;
          if (!graph) {
            view.append(el("text", { x: 20, y: 30, class: "tt-note" }, error || (loading ? "Reading the objects…" : "")));
            details();
            return;
          }
          const byId = new Map(graph.nodes.map((n) => [n.id, n]));
          if (selected && !byId.has(selected)) selected = "";
          const edgeLayer = el("g", { class: "tt-edges" }), nodeLayer = el("g", { class: "tt-nodes" });
          /** Edges of one pair (a requirement for each tier): their notes are stacked, not drawn over each other. */
          const nth = new Map<string, number>();
          for (const e of graph.edges) {
            const a = byId.get(e.from), b = byId.get(e.to);
            if (!a || !b) continue;
            const st = STYLE[e.kind];
            const x1 = a.x + NODE_W, y1 = a.y + NODE_H / 2, x2 = b.x, y2 = b.y + NODE_H / 2;
            const back = x2 <= x1;
            const d = back
              ? `M${x1},${y1} C${x1 + 50},${y1} ${x2 - 50},${y2} ${x2},${y2}`
              : `M${x1},${y1} C${x1 + (x2 - x1) / 2},${y1} ${x1 + (x2 - x1) / 2},${y2} ${x2},${y2}`;
            const path = el("path", { d, class: `tt-edge tt-edge-${e.kind}`, "data-kind": e.kind, "data-from": e.from, "data-to": e.to, fill: "none", stroke: st.color, "stroke-width": st.width, "marker-end": `url(#tt-arrow-${e.kind})`, "stroke-linecap": "round" });
            if (st.dash) path.setAttribute("stroke-dasharray", st.dash);
            const note = edgeNote(e, b.kind, a.kind);
            path.append(el("title", {}, e.kind === "trigger" ? `${b.name} is made by a trigger or script` : `${a.name} ${EDGE_LABELS[e.kind]} ${b.name}${note ? ` (${note})` : ""}`));
            edgeLayer.append(path);
            // The tier and level a requirement asks for, where the data says one.
            if (note) {
              edgeLayer.append(el("text", { x: (x1 + x2) / 2, y: (y1 + y2) / 2 - 4 - 11 * (nth.get(`${e.from}>${e.to}`) ?? 0), class: "tt-edge-level", "data-for": `${e.from}>${e.to}`, "text-anchor": "middle" }, note));
              nth.set(`${e.from}>${e.to}`, (nth.get(`${e.from}>${e.to}`) ?? 0) + 1);
            }
          }
          for (const n of graph.nodes) {
            const cls = `tt-node tt-${n.kind}${n.custom ? " custom" : ""}${n.changed ? " changed" : ""}${n.problem ? " problem" : ""}`;
            const cost = [n.gold ? `${n.gold}g` : "", n.lumber ? `${n.lumber}l` : "", n.time ? `${n.time}s` : ""].filter(Boolean).join(" ");
            const g = el("g", { class: cls, "data-id": n.id, "data-kind": n.kind, "data-custom": n.custom ? "1" : "0", "data-changed": n.changed ? "1" : "0", "data-layer": n.layer, transform: `translate(${n.x} ${n.y})`, tabindex: 0 },
              el("title", {}, `${n.name} (${n.id})`),
              el("rect", { width: NODE_W, height: NODE_H, rx: 5 }),
              el("text", { x: 8, y: 19, class: "tt-name" }, clip(n.name, 24)),
              el("text", { x: 8, y: 37, class: "tt-sub" }, `${n.id} · ${n.kind === "missing" ? "missing" : n.kind}${cost ? ` · ${cost}` : ""}`.slice(0, 30)));
            if (n.custom || n.changed) g.append(el("text", { x: NODE_W - 6, y: 12, class: "tt-badge", "text-anchor": "end" }, n.custom ? "custom" : "changed"));
            g.addEventListener("click", (ev) => { ev.stopPropagation(); if (!moved) choose(n.id); });
            g.addEventListener("dblclick", (ev) => { ev.stopPropagation(); open(n); });
            g.addEventListener("keydown", (ev) => { if (keyOf(ev) === "Enter") { ev.stopPropagation(); choose(n.id); open(n); } else if (keyOf(ev) === " ") { ev.preventDefault(); choose(n.id); } });
            nodeLayer.append(g);
          }
          view.append(edgeLayer, nodeLayer);
          if (fitNext) { fitNext = false; fit(); }
          applyView();
          mark();
          details();
        };

        // Pan with the mouse, zoom with the wheel round the pointer.
        let drag: { x: number; y: number; tx: number; ty: number } | null = null, moved = false;
        svg.addEventListener("pointerdown", (ev) => {
          if (ev.button !== 0) return;
          drag = { x: ev.clientX, y: ev.clientY, tx, ty }; moved = false;
          svg.setPointerCapture(ev.pointerId);
        });
        svg.addEventListener("pointermove", (ev) => {
          if (!drag) return;
          const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
          if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
          if (moved) { tx = drag.tx + dx; ty = drag.ty + dy; applyView(); }
        });
        svg.addEventListener("pointerup", (ev) => { drag = null; if (svg.hasPointerCapture(ev.pointerId)) svg.releasePointerCapture(ev.pointerId); setTimeout(() => { moved = false; }); });
        svg.addEventListener("click", () => { if (!moved) choose(""); });
        svg.addEventListener("wheel", (ev) => {
          ev.preventDefault();
          const r = svg.getBoundingClientRect(), px = ev.clientX - r.left, py = ev.clientY - r.top;
          const next = Math.min(3, Math.max(0.1, scale * (ev.deltaY < 0 ? 1.15 : 1 / 1.15)));
          tx = px - (px - tx) * (next / scale); ty = py - (py - ty) * (next / scale); scale = next;
          applyView();
        }, { passive: false });
        svg.addEventListener("keydown", (ev) => {
          if (keyOf(ev) === "Enter" && selected) { const n = graph?.nodes.find((x) => x.id === selected); if (n) open(n); }
        });

        const reload = (refit: boolean) => {
          if (refit) fitNext = true;
          loading = true;
          void load();
        };
        const load = async () => {
          const mine = ++token, project = w3.workspace.project()?.root ?? null;
          const current = () => !closed && mine === token && (w3.workspace.project()?.root ?? null) === project;
          try {
            if (!project) { graph = null; error = "Open a map to see its tech tree."; loading = false; render(); return; }
            const svc = objects ?? (objects = await w3.services.get<ObjectsService>(OBJECTS_SERVICE));
            if (!current()) return;
            if (!subs.length) subs.push(svc.onDidEdit((kind) => { if (/^w3[uqta]$/.test(kind)) void load(); }));
            const { objects: list, equivalents } = await loadTechObjects(w3, svc, { items, abilities });
            if (!current()) return;
            const custom = list.filter((o) => o.custom && (o.kind === "unit" || o.kind === "building" || o.kind === "hero")).map((o) => o.id);
            let placed: Set<string> | undefined, scripted: Set<string> | undefined;
            if (custom.length) {
              try {
                const made = await w3.commands.execute<{ placed: string[]; scripted: string[] }>("w3.usages.madeBy", custom);
                placed = new Set([...made.placed, ...made.scripted]); scripted = new Set(made.scripted);
              } catch { placed = undefined; }
              if (!current()) return;
            } else placed = new Set();
            graph = buildTechGraph(list, { scope, depth, abilities, items, placed, scripted, equivalents });
            error = "";
          } catch (e) {
            if (!current()) return;
            graph = null; error = e instanceof Error ? e.message : String(e);
          }
          loading = false;
          render();
        };

        subs.push(requested.on(() => { scope = want; reload(true); }));
        subs.push(w3.workspace.onDidChange(() => reload(false)));
        // A change written with no Object Editor open (an AI tool, a save elsewhere).
        subs.push(w3.workspace.onDidSave((path) => { if (/\.w3[uqta]\.json$/i.test(path)) void load(); }));
        render();
        void load();
        return { focus: () => svg.focus(), dispose: () => { closed = true; token++; subs.forEach((s) => s.dispose()); } };
      },
    }),
  );
}
