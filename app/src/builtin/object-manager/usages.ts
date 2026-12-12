// Find usages and safe delete: the Usages view (a result list under the Object Manager, as a search's results), the
// commands that fill it (palette: w3.usages.find; menus: Find Usages of the Object Manager and the Object Editor) and the
// question before deleting something that is still used (w3.usages.confirmDelete, asked by the Object Editor, the
// variables table and the Import Manager through lib/usageguard.ts). The search itself is lib/usages.ts.

import type { Disposable, W3Api } from "../../extensions/api";
import { projectPath } from "../../lib/imports";
import { isTriggerLayoutPath } from "../../lib/triggers/project";
import {
  CATEGORIES, fileUsages, findUsages, placedUsages, stringUsages, triggerUsages, unusedImportsReport, usageSummary,
  type Place, type Subject, type Usage, type UsageSources,
} from "../../lib/usages";
import { h, formatBytes } from "../../workbench/dom";
import type { MapContents } from "./data";
import type { DeleteVerdict } from "../../lib/usageguard";
import { chapterUsages, type RenamePreview } from "./rename";

const VIEW = "w3.objectManager.usages";
const SCRIPT = /\.(j|lua)$/i;

/** What the view shows: the usages of a subject, or the report of unused imports. */
type Shown =
  | { kind: "usages"; subject: Subject | null; title: string; usages: Usage[]; unreadable: string[];
      /** A rename's preview (rename.ts): what stays as it is (the subject only mentioned as text). */
      left?: Usage[];
      /** A refused rename's preview: the files that keep it from being done, and why. */
      blockers?: { path: string; why: string }[] }
  | { kind: "unused"; rows: { path: string; size: number }[]; total: number; unknown: boolean };

const subjectName = (s: Subject, c: MapContents) => (s.kind === "object" ? `${c.nameOf(s.id)} (${s.id})` : s.kind === "variable" ? `Variable ${s.name}` : s.path);

/** The place's editor, brought to it. */
export function openPlace(w3: W3Api, p: Place): Promise<unknown> {
  switch (p.kind) {
    case "trigger": return p.name ? w3.commands.execute("w3.triggers.reveal", p.name) : w3.commands.execute("w3.triggers.open");
    case "script": return w3.commands.execute("w3.text.revealLine", p.path, p.line);
    case "object": return w3.commands.execute("w3.objectEditor.open", p.ext, p.id);
    case "point": return w3.commands.execute("w3.terrain.showPoint", p.x, p.y, p.id !== undefined ? { id: p.id, editorId: p.editorId } : undefined);
    case "file": return w3.editors.open(p.path);
    case "sound": return w3.commands.execute("w3.sounds.reveal", p.name);
    // The terrain (a tile's place in the world needs the terrain's offset, which the terrain editor has).
    case "tile": return w3.commands.execute("w3.terrain.showPoint");
    case "info": return w3.commands.execute("w3.mapInfo.open");
  }
}

export function registerUsages(w3: W3Api, gather: () => Promise<MapContents>): Disposable & { preview(p: RenamePreview | null): Promise<void> } {
  const fail = (e: unknown) => { void w3.window.showError(String((e as Error)?.message ?? e)); };
  let shown: Shown | null = null;
  const open = new Set<string>();
  const rootNow = () => w3.workspace.project()?.root ?? null;

  /** The sources of a search: the map's contents (open editors' unsaved changes included) and the project's script
   *  files. A script that can't be read is listed in `unreadable`, never taken as empty. */
  const sources = async (): Promise<{ c: MapContents; s: UsageSources; unreadable: string[] }> => {
    const root = rootNow();
    const c = await gather();
    const unreadable: string[] = [];
    const scripts: UsageSources["scripts"] = [];
    // The map script of a map with GUI triggers is written from them: its lines are the triggers' own, found there.
    const generated = (p: string) => !!c.triggers && /^map\/war3map\.(j|lua)$/i.test(p);
    for (const f of w3.workspace.files()) {
      // The trigger folders' script files are the triggers' custom texts, searched as those (not twice).
      if (!SCRIPT.test(f.path) || /^build\//i.test(f.path) || generated(f.path) || isTriggerLayoutPath(f.path)) continue;
      try { scripts.push({ path: f.path, text: await w3.workspace.readText(f.path), generated: false }); } catch { unreadable.push(f.path); }
    }
    if (rootNow() !== root) throw new Error("The project changed while the usages were searched.");
    const s: UsageSources = {
      triggers: c.triggers, custom: c.customText ?? null, scripts, kinds: c.objects as UsageSources["kinds"],
      units: c.units as unknown as UsageSources["units"], doodads: c.doodads as unknown as UsageSources["doodads"],
      specials: c.specials, itemTables: c.itemTables, mapInfo: c.mapInfo, nameOf: c.nameOf, sounds: c.sounds,
    };
    return { c, s, unreadable };
  };

  /** The usages of each subject, same order. Imports are looked for in one pass over the project's files. */
  const search = async (subjects: Subject[]): Promise<{ results: { subject: Subject; name: string; usages: Usage[] }[]; unreadable: string[] }> => {
    const root = rootNow();
    const { c, s, unreadable } = await sources();
    const imports = subjects.filter((x): x is Extract<Subject, { kind: "import" }> => x.kind === "import");
    const refs = imports.length ? await w3.commands.execute<Parameters<typeof fileUsages>[0][]>("w3.imports.findRefs", imports.map((i) => ({ from: i.path, skip: projectPath(i.path) }))) : [];
    if (rootNow() !== root) throw new Error("The project changed while the usages were searched.");
    // A campaign's objects are used in its chapter maps (rename.ts chapterUsages; nothing in a map project).
    const objectIds = subjects.flatMap((x) => (x.kind === "object" ? [x.id] : []));
    const chapters = await chapterUsages(w3, objectIds, c.nameOf);
    if (rootNow() !== root) throw new Error("The project changed while the usages were searched.");
    const results = subjects.map((subject) => ({
      subject, name: subjectName(subject, c),
      usages: [
        ...findUsages(subject, subject.kind === "import" ? { ...s, files: refs[imports.indexOf(subject)] } : s),
        ...(subject.kind === "object" ? chapters.usages[objectIds.indexOf(subject.id)] : []),
      ],
    }));
    return { results, unreadable: [...unreadable, ...chapters.unreadable] };
  };

  const show = (what: Shown) => {
    shown = what;
    open.clear();
    w3.views.refresh(VIEW);
    return w3.views.show("objectManager");
  };

  const asSubject = (v: unknown): Subject => {
    const s = v as Partial<Subject> | null;
    if (s?.kind === "object" && typeof s.id === "string" && s.id) return { kind: "object", id: s.id };
    if (s?.kind === "variable" && typeof s.name === "string" && s.name) return { kind: "variable", name: s.name };
    if (s?.kind === "import" && typeof s.path === "string" && s.path) return { kind: "import", path: s.path };
    throw new Error("A subject is { kind: \"object\", id }, { kind: \"variable\", name } or { kind: \"import\", path }.");
  };

  const find = async (subject: Subject): Promise<Usage[]> => {
    const { results, unreadable } = await w3.window.withProgress("Finding usages…", () => search([subject]));
    const r = results[0];
    await show({ kind: "usages", subject, title: r.name, usages: r.usages, unreadable });
    return r.usages;
  };

  const pick = async (): Promise<Subject | undefined> => {
    const c = await gather();
    const items: { label: string; description?: string; value: Subject }[] = [
      ...c.custom.flatMap((k) => k.ids.map((o) => ({ label: c.nameOf(o.id), description: `${k.label} ${o.id}`, value: { kind: "object", id: o.id } as Subject }))),
      ...(c.triggers?.variables ?? []).map((v) => ({ label: v.name, description: "Variable", value: { kind: "variable", name: v.name } as Subject })),
      ...c.imports.map((p) => ({ label: p, description: "Import", value: { kind: "import", path: p } as Subject })),
    ];
    const typed = { label: "Another object id…", description: "Enter an id such as hfoo or A000", value: { kind: "object", id: "" } as Subject };
    const chosen = await w3.window.quickPick([typed, ...items], { placeholder: "Find usages of an object, variable or import" });
    if (!chosen) return undefined;
    if (chosen.value && chosen.value.kind === "object" && !chosen.value.id) {
      const id = (await w3.window.inputBox({ prompt: "Object id (four characters)", placeholder: "hfoo" }))?.trim();
      return id ? { kind: "object", id } : undefined;
    }
    return chosen.value;
  };

  /** The question before a delete: "unused" when nothing refers to the subjects (other than themselves). */
  const confirmDelete = async (raw: unknown): Promise<DeleteVerdict> => {
    if (!Array.isArray(raw)) throw new Error("w3.usages.confirmDelete takes a list of subjects.");
    const subjects = raw.map(asSubject);
    if (!subjects.length) return "unused";
    let found: Awaited<ReturnType<typeof search>>;
    try {
      found = await search(subjects);
    } catch (e) {
      const ok = await w3.window.askDelete(`Couldn't check where ${subjects.length === 1 ? "it is" : "they are"} used (${String((e as Error)?.message ?? e)}). Delete anyway?`, "Delete");
      return ok ? "yes" : "no";
    }
    // Objects deleted together may refer to each other.
    const going = new Set(subjects.flatMap((s) => (s.kind === "object" ? [s.id] : [])));
    const used = found.results
      .map((r) => ({ ...r, usages: r.usages.filter((u) => !(u.place.kind === "object" && going.has(u.place.id))) }))
      .filter((r) => r.usages.length);
    if (!used.length) return "unused";
    const text = used.slice(0, 3).map((r) => usageSummary(r.name, r.usages, 4)).join(" ")
      + (used.length > 3 ? ` ${used.length - 3} more of them are used too.` : "")
      + (found.unreadable.length ? ` ${found.unreadable.length} script file${found.unreadable.length === 1 ? "" : "s"} couldn't be read, so there may be more.` : "")
      + " Delete anyway?";
    // The list stays for after the question (find usages shows it where the uses are).
    if (used.length === 1) void show({ kind: "usages", subject: used[0].subject, title: used[0].name, usages: used[0].usages, unreadable: found.unreadable });
    return (await w3.window.askDelete(text, "Delete")) ? "yes" : "no";
  };

  const unusedImports = async () => {
    const c = await gather();
    const sizes = new Map(w3.workspace.files().map((f) => [f.path.toLowerCase(), f.size]));
    const used = c.uses?.imports ?? null;
    const report = used ? unusedImportsReport(c.imports, used, (p) => sizes.get(projectPath(p).toLowerCase()) ?? 0) : { rows: [], total: 0 };
    await show({ kind: "unused", ...report, unknown: !used });
    return { ...report, unknown: !used };
  };

  const row = (label: string, detail: string | undefined, place: Place | null, extra?: { toggle?: () => void; open?: boolean; indent?: boolean; go?: () => void }) =>
    h(`div.tree-row.usage-row${place || extra?.go ? ".clickable" : ""}${extra?.indent ? ".usage-child" : ""}`, {
      title: detail ? `${label}\n${detail}` : label,
      style: extra?.indent ? { paddingLeft: "28px" } : {},
      onclick: () => { if (extra?.go) extra.go(); else if (place) void openPlace(w3, place).catch((e) => w3.window.showError(String((e as Error)?.message ?? e))); },
    }, extra?.toggle ? h("span.tree-icon", { onclick: (e: MouseEvent) => { e.stopPropagation(); extra.toggle!(); } }, extra.open ? "▾" : "▸") : null,
    h("span.tree-label", {}, label), detail ? h("small.muted", {}, ` ${detail}`) : null);

  const render = (el: HTMLElement) => {
    if (!w3.workspace.project()) { el.append(h("div.view-empty", {}, "Open a project to find usages.")); return; }
    if (!shown) { el.append(h("div.view-empty", {}, "Find Usages (the command palette, or a custom object's, variable's or import's menu) lists every place that refers to it.")); return; }
    if (shown.kind === "unused") {
      el.append(h("div.camp-side-head", {}, `Unused imports: ${shown.rows.length}, ${formatBytes(shown.total)} in all`));
      if (shown.unknown) el.append(h("div.view-empty", {}, "Which imports are used couldn't be told (a file or script couldn't be read): none is called unused."));
      else if (!shown.rows.length) el.append(h("div.view-empty", {}, "Every import is referred to."));
      // Rows open the Import Manager (the list the import is removed in).
      for (const r of shown.rows) el.append(row(r.path, formatBytes(r.size), null, { go: () => void w3.commands.execute("w3.imports.open").catch(fail) }));
      return;
    }
    const { usages, title, unreadable, left, blockers } = shown;
    if (blockers?.length) {
      el.append(h("div.camp-side-head.usage-blocked", {}, `Not changed: ${blockers.length} file${blockers.length === 1 ? "" : "s"} can't take the change`));
      for (const b of blockers) el.append(row(b.path, b.why, { kind: "file", path: b.path }));
    }
    const total = usages.reduce((n, u) => n + u.count, 0);
    el.append(h("div.camp-side-head", {}, `${title}: ${total ? `${total} use${total === 1 ? "" : "s"} in ${usages.length} place${usages.length === 1 ? "" : "s"}` : "not used anywhere"}`));
    if (unreadable.length) el.append(h("div.view-empty", {}, `Couldn't read ${unreadable.join(", ")}: uses there are missing.`));
    const listed = (list: readonly Usage[], prefix: string, heading: (cat: string, n: number) => string) => {
      for (const cat of CATEGORIES) {
        const these = list.filter((u) => u.category === cat);
        if (!these.length) continue;
        el.append(h("div.camp-side-head.usage-category", {}, heading(cat, these.length)));
        these.forEach((u, i) => {
          const key = `${prefix}${cat}:${i}`;
          el.append(row(u.label, u.detail, u.place, u.children ? { open: open.has(key), toggle: () => { if (open.has(key)) open.delete(key); else open.add(key); w3.views.refresh(VIEW); } } : {}));
          if (u.children && open.has(key)) for (const ch of u.children) el.append(row(ch.label, ch.detail, ch.place, { indent: true }));
        });
      }
    };
    listed(usages, "", (cat, n) => `${cat} (${n})`);
    if (left?.length) {
      const n = left.reduce((s, u) => s + u.count, 0);
      el.append(h("div.camp-side-head.usage-left", {}, `Not changed: ${n} mention${n === 1 ? "" : "s"} as text`));
      listed(left, "left:", (cat, k) => `${cat}, not changed (${k})`);
    }
  };

    const subs: Disposable[] = [
    w3.views.register(VIEW, { render: (el) => { render(el as unknown as HTMLElement); } }),
    // Palette: pick what to look for. Others (menus, tools, smoke) give the subject.
    w3.commands.register("w3.usages.find", async (subject?: unknown) => {
      const s = subject ? asSubject(subject) : await pick();
      if (s) return find(s);
    }),
    w3.commands.register("w3.usages.findFor", (subject: unknown) => find(asSubject(subject)).catch((e) => { fail(e); throw e; })),
    // The usages of each subject, nothing shown (MCP delete_object's answer): { results: [{ subject, name, usages }],
    // unreadable }, the results in the subjects' order.
    w3.commands.register("w3.usages.list", async (raw: unknown) => {
      if (!Array.isArray(raw)) throw new Error("w3.usages.list takes a list of subjects.");
      return search(raw.map(asSubject));
    }),
    // Which of the objects stand on the map or are named by a GUI trigger (the Tech Tree's orphan check); the ids in the list that do.
    w3.commands.register("w3.usages.placed", async (ids: unknown) => {
      if (!Array.isArray(ids) || ids.some((i) => typeof i !== "string")) throw new Error("w3.usages.placed takes a list of object ids.");
      const c = await gather();
      const units = c.units as unknown as UsageSources["units"], doodads = c.doodads as unknown as UsageSources["doodads"];
      return (ids as string[]).filter((id) => placedUsages(units, doodads, id, c.nameOf).some((u) => u.label.startsWith("Placed:")) || triggerUsages(c.triggers, { kind: "object", id }).length > 0);
    }),
    // Of the objects: which are placed on the map, and which a GUI trigger, custom script or script file names (the Tech Tree's orphan check and its "made by trigger" edges).
    w3.commands.register("w3.usages.madeBy", async (ids: unknown) => {
      if (!Array.isArray(ids) || ids.some((i) => typeof i !== "string")) throw new Error("w3.usages.madeBy takes a list of object ids.");
      const { s } = await sources();
      const placed: string[] = [], scripted: string[] = [];
      for (const id of ids as string[]) {
        const usages = findUsages({ kind: "object", id }, s);
        if (usages.some((u) => u.category === "Placed objects" && u.label.startsWith("Placed:"))) placed.push(id);
        if (usages.some((u) => u.category === "Triggers" || u.category === "Scripts")) scripted.push(id);
      }
      return { placed, scripted };
    }),
    w3.commands.register("w3.usages.confirmDelete", confirmDelete),
    w3.commands.register("w3.usages.unusedImports", unusedImports),
    w3.commands.register("w3.usages.shown", () => (shown ? JSON.parse(JSON.stringify(shown)) : null)),
    // Where the map refers to each string of war3map.wts (lib/usages.ts stringUsages): [number, usages][], ascending; and
    // the scripts that couldn't be read (uses there are missing). The Translation Table's usage column.
    w3.commands.register("w3.usages.strings", async () => {
      const { s, unreadable } = await sources();
      return { strings: [...stringUsages(s)].sort((a, b) => a[0] - b[0]), unreadable };
    }),
    // Opens the place of a usage (a `Place` as the usages give it) in its editor.
    w3.commands.register("w3.usages.openPlace", (place: unknown) => {
      const p = place as Place | null;
      if (!p || typeof p !== "object" || typeof p.kind !== "string") throw new Error("w3.usages.openPlace takes a place of a usage.");
      return openPlace(w3, p);
    }),
  ];
  return {
    dispose: () => { for (const s of subs) s.dispose(); },
    // A rename's preview and result (rename.ts): the references, and what stays.
    preview: async (p) => { await show(p ? { kind: "usages", subject: null, title: p.title, usages: p.usages, unreadable: (p.unsearched ?? []).map((f) => `${f} (a chapter map kept packed)`), left: p.left, blockers: p.blockers } : { kind: "usages", subject: null, title: "", usages: [], unreadable: [] }); },
  };
}
