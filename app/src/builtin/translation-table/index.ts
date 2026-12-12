// Translation Table: the map's string tables side by side in one tab (w3:translations), a row per string number, a
// column for war3map.wts and one per language's table (`map/_Locales/<locale>.w3mod/war3map.wts`), where each string
// is used (lib/usages.ts stringUsages, through the Object Manager's search; a click opens the place), and the marks a
// translator works by: missing, same as main, colour codes or field references differing, unused. Texts are edited in
// place (a small editor below the row) as unsaved edits of the tab, with undo; Save writes them through the write path
// of the other editors of war3map.wts (model.ts saveEdits: only the edited strings change, onto the file as it is now),
// and the Object Editor, Trigger Editor and Map Properties follow as they do after one another's saves. Add Language
// makes a table where pack takes it (and puts it on the import list, so the World Editor keeps it); a language goes out
// as CSV and comes back with a preview of what changes. The model is lib/formats/translations.ts.

import type { EditorDocument, EditorInstance, ExtensionContext, W3Api } from "../../extensions/api";
import { archivePath } from "../../lib/imports";
import { isLocaleWts, localeTablesOf } from "../../lib/formats/localewts";
import { projectWithFiles, requireMap, stringRefsInMap } from "../../lib/formats/mapdoc";
import {
  exportCsv, filterRows, GAME_LOCALES, importCsv, isLocaleId, localeName, localeOfTable, localeTablePath, markCounts, sortRows,
  translationRows, codeTokens, type CsvImport, type RowFilter, type SortColumn, type TranslationRow,
} from "../../lib/formats/translations";
import { readWts, StringTable, wtsCutLines, wtsCutMessage } from "../../lib/formats/wts";
import { keyOf } from "../../lib/keys";
import { errorText } from "../../lib/oserror";
import { parseTooltip, renderTooltip } from "../../lib/text/tooltip";
import { bindUndoKeys, History } from "../../lib/undo";
import type { Usage } from "../../lib/usages";
import { h } from "../../workbench/dom";
import { EditSet, saveEdits, type TableState } from "./model";

const DOC = "w3:translations";
const MAIN = "map/war3map.wts";
/** Rows drawn at first and per "Show more": a big map has thousands of strings. */
const PAGE = 300;

/** The open tab, for the commands. */
interface Controller {
  root: string;
  locales(): string[];
  csv(locale: string): string;
  previewImport(locale: string, file: string, csv: string): CsvImport;
  applyImport(): number;
  reload(): Promise<void>;
}
let open: Controller | null = null;

/** The column a filter or sort names by its locale, kept with the tab as text ("missing:deDE"). */
type FilterKey = string;

const lines = (t: string) => t.split(/\r\n|\n/).length;
const hasCodes = (t: string) => /\|[cnr]|<[A-Za-z0-9]{4},/i.test(t);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** A locale's column title: the folder's name and the game's name for it. */
const localeTitle = (locale: string) => { const n = localeName(locale); return n ? `${locale} · ${n}` : locale; };

/** The map's string tables: war3map.wts (absent: none, no strings; unreadable: said, never written) and the languages'
 *  tables, by locale. */
async function readTables(w3: W3Api, root: string): Promise<TableState[]> {
  await projectWithFiles(w3, root);
  const paths = w3.workspace.files().map((f) => f.path);
  const mainPath = paths.find((p) => p.toLowerCase() === MAIN);
  const read = async (path: string, locale: string | null): Promise<TableState> => {
    try { return { path, locale, base: await readWts(w3.workspace, path) }; } catch (e) { return { path, locale, base: "", error: errorText(e) }; }
  };
  const main: TableState = mainPath ? await read(mainPath, null) : { path: MAIN, locale: null, base: "", absent: true };
  const locales = await Promise.all(localeTablesOf(MAIN, paths).map((p) => read(p, localeOfTable(p) ?? p)));
  locales.sort((a, b) => (a.locale ?? "").localeCompare(b.locale ?? ""));
  return [main, ...locales];
}

export function activate(w3: W3Api, ctx: ExtensionContext) {
  /** The tab, opened and loaded. */
  const controller = async (): Promise<Controller> => {
    const root = requireMap(w3).root;
    await w3.editors.open(DOC);
    if (!open || open.root !== root) throw new Error("The Translation Table couldn't be opened.");
    return open;
  };
  /** The language a command is about: given, or picked among the map's. */
  const pickLocale = async (c: Controller, given: unknown, what: string): Promise<string | null> => {
    const have = c.locales();
    if (typeof given === "string" && given) {
      const found = have.find((l) => l.toLowerCase() === given.toLowerCase());
      if (!found) throw new Error(`The map has no ${given} table${have.length ? ` (it has ${have.join(", ")})` : ""}.`);
      return found;
    }
    if (!have.length) throw new Error("The map has no language's table yet: Strings: Add Language… makes one.");
    if (have.length === 1) return have[0];
    const chosen = await w3.window.quickPick(have.map((l) => ({ label: localeTitle(l), value: l })), { placeholder: what });
    return chosen?.value ?? null;
  };

  ctx.subscriptions.push(
    w3.commands.register("w3.translations.open", () => w3.editors.open(DOC)),
    w3.commands.register("w3.translations.addLanguage", (locale?: unknown, mode?: unknown) => addLanguage(w3, locale, mode)),
    w3.commands.register("w3.translations.exportCsv", async (locale?: unknown, path?: unknown) => {
      const c = await controller();
      const l = await pickLocale(c, locale, "Export which language?");
      if (!l) return null;
      const target = typeof path === "string" && path ? path
        : await w3.window.pickSaveFile({ title: `Export ${l} as CSV`, defaultPath: `${l}.csv`, filters: [{ name: "CSV (.csv)", extensions: ["csv"] }] });
      if (!target) return null;
      const csv = c.csv(l);
      await w3.backend.writeBytes(target, new TextEncoder().encode(csv));
      void w3.window.showInfo(`Exported ${l} to ${target}.`);
      return target;
    }),
    w3.commands.register("w3.translations.importCsv", async (locale?: unknown, path?: unknown) => {
      const c = await controller();
      const l = await pickLocale(c, locale, "Import into which language?");
      if (!l) return null;
      const source = typeof path === "string" && path ? path
        : await w3.window.pickFile({ title: `Import a CSV into ${l}`, filters: [{ name: "CSV (.csv)", extensions: ["csv"] }] });
      if (!source) return null;
      const text = new TextDecoder("utf-8").decode(await w3.backend.readBytes(source));
      const r = c.previewImport(l, source, text);
      return { changes: r.changes.length, unchanged: r.unchanged, empty: r.empty, refused: r.refused };
    }),
    w3.commands.register("w3.translations.applyImport", async () => (await controller()).applyImport()),
    w3.editors.registerProvider("w3.translationTable", { resolve: (el, doc) => tableEditor(w3, el, doc) }),
  );
}

/** Strings: Add Language…: a language's table for a locale (given, or picked among the game's), empty or a copy of
 *  war3map.wts (`mode` "empty" or "copy", or picked), at `_Locales\<locale>.w3mod\war3map.wts`, put on the import list.
 *  The table's project path; null when cancelled. */
async function addLanguage(w3: W3Api, given: unknown, givenMode: unknown): Promise<string | null> {
  const root = requireMap(w3, "add a language to").root;
  await projectWithFiles(w3, root);
  const paths = w3.workspace.files().map((f) => f.path);
  const have = new Set(localeTablesOf(MAIN, paths).map((p) => (localeOfTable(p) ?? "").toLowerCase()));
  let locale: string;
  if (typeof given === "string" && given) {
    if (!isLocaleId(given)) throw new Error(`${given} isn't a locale's name (four letters, such as deDE).`);
    locale = given;
  } else {
    const items = [
      ...GAME_LOCALES.map((l) => ({ label: `${l.id} · ${l.name}`, value: l.id, ...(have.has(l.id.toLowerCase()) ? { disabled: "the map has this language" } : {}) })),
    ];
    const chosen = await w3.window.quickPick(items, { placeholder: "Add which language?" });
    if (!chosen?.value) return null;
    locale = chosen.value;
  }
  if (have.has(locale.toLowerCase())) throw new Error(`The map has a ${locale} table already.`);
  const mainPath = paths.find((p) => p.toLowerCase() === MAIN);
  let mode = givenMode;
  if (mode !== "empty" && mode !== "copy") {
    if (mode !== undefined && mode !== null) throw new Error(`"${String(mode)}" isn't a way to start a table: "empty" or "copy".`);
    const chosen = await w3.window.quickPick([
      { label: "Copy of war3map.wts", detail: "Every string with its main text, to be translated in place (the game shows the main text until then)", value: "copy", ...(mainPath ? {} : { disabled: "the map has no war3map.wts" }) },
      { label: "Empty", detail: "No strings yet: until a string is translated, the game shows its reference (TRIGSTR_…) in this language", value: "empty" },
    ], { placeholder: `Start the ${locale} table as…` });
    if (!chosen?.value) return null;
    mode = chosen.value;
  }
  if (mode === "copy" && !mainPath) throw new Error("The map has no war3map.wts to copy.");
  const path = localeTablePath(locale);
  // Not listed isn't absent on disk (a folder another case of it, a file added outside meanwhile).
  if (await w3.backend.invoke<boolean>("fs_exists", { path: w3.workspace.resolve(path) }).catch(() => true)) {
    throw new Error(`${path} is there already (or whether it is can't be told); nothing was made.`);
  }
  // A copy is war3map.wts's bytes as they are.
  const bytes = mode === "copy" ? await w3.workspace.readBytes(mainPath!) : new Uint8Array();
  if (w3.workspace.project()?.root !== root) throw new Error("The project changed meanwhile; nothing was made.");
  await w3.workspace.writeBytes(path, bytes);
  await w3.workspace.refresh();
  // The World Editor's save drops a language's table its import list doesn't name.
  const archive = archivePath(path).replace(/\//g, "\\");
  try {
    await w3.commands.execute("w3.imports.add", [archive]);
  } catch (e) {
    void w3.window.showWarning(`${archive} was made, but couldn't be put on the import list (${errorText(e)}): the World Editor drops it when it saves the map. The Problems view offers to list it.`);
  }
  if (open?.root === root) await open.reload();
  return path;
}

function tableEditor(w3: W3Api, el: HTMLElement, doc: EditorDocument): Promise<EditorInstance> {
  const root = requireMap(w3).root;
  const edits = new EditSet();
  let tables: TableState[] = [];
  let parsed = new Map<string, StringTable>();
  let refs: Set<number> | null = null, refsError = "";
  let usages: Map<number, Usage[]> | null = null, usagesNote = "Looking for where the strings are used…";
  let closed = false, readToken = 0, usageToken = 0, limit = PAGE;
  // View state (kept with the tab).
  const kept = (doc.viewState ?? {}) as { filter?: FilterKey; search?: string; sort?: string; desc?: boolean };
  let filterKey: FilterKey = typeof kept.filter === "string" ? kept.filter : "all";
  let search = typeof kept.search === "string" ? kept.search : "";
  let sortKey = typeof kept.sort === "string" ? kept.sort : "num";
  let descending = kept.desc === true;
  /** The cell being edited: table path and number. */
  let editing: { path: string; num: number; input: HTMLTextAreaElement } | null = null;
  let pendingImport: { locale: string; file: string; result: CsvImport } | null = null;

  const newHistory = (): History => new History(() => edits.snapshot(), (s) => { edits.restore(s); doc.setDirty(history.dirty); render(); });
  let history = newHistory();
  const committed = () => { if (history.commit()) doc.setDirty(history.dirty); };
  /** The cell editor just opened: it takes the keys at the next drawing. */
  let focusEditor = false;

  const rootEl = h("div.settings.bal.tt", { style: { maxWidth: "none" } });
  el.append(rootEl);
  const unbindKeys = bindUndoKeys(el, () => { commitEditing(); history.undo(); }, () => { commitEditing(); history.redo(); }, (e) => w3.keybindings.commandsFor(e));

  const locales = () => tables.slice(1);
  const tableOf = (path: string) => tables.find((t) => t.path === path);
  const tableText = (t: TableState) => parsed.get(t.path) ?? new StringTable(t.base);
  /** A table's strings as shown: the file's, with what was typed here. */
  const shownMap = (t: TableState) => {
    const st = tableText(t), m = new Map(st.entries());
    for (const n of edits.numbers(t.path)) {
      const v = edits.value(t, n, st);
      if (v !== undefined) m.set(n, v);
    }
    return m;
  };
  const rowsNow = (): TranslationRow[] => {
    const main = tables[0];
    return translationRows(main.error || main.absent ? null : shownMap(main), locales().map((t) => (t.error ? new Map() : shownMap(t))), refs);
  };
  const localeIndex = (locale: string) => locales().findIndex((t) => t.locale === locale);
  const filterOf = (): RowFilter => {
    const [kind, locale] = filterKey.split(":");
    if ((kind === "missing" || kind === "same" || kind === "codes") && locale) {
      const i = localeIndex(locale);
      if (i >= 0) return { kind, locale: i };
    }
    return kind === "unused" ? { kind: "unused" } : { kind: "all" };
  };
  const sortOf = (): SortColumn => {
    if (sortKey === "main") return { by: "main" };
    if (sortKey === "usage") return { by: "usage" };
    if (sortKey.startsWith("locale:")) { const i = localeIndex(sortKey.slice(7)); if (i >= 0) return { by: "locale", index: i }; }
    return { by: "num" };
  };
  const usageText = (r: TranslationRow) => usages?.get(r.num)?.[0]?.label ?? "";

  /** Reads the tables (and what refers to them) again. `keep`: the typed texts stay on top (an outside change while
   *  the tab has unsaved edits); else they and the undo steps go. */
  const reread = async (keep: boolean) => {
    const mine = ++readToken;
    const next = await readTables(w3, root);
    let nextRefs: Set<number> | null = null, nextRefsError = "";
    try { nextRefs = await stringRefsInMap(w3, w3.workspace.files().map((f) => f.path)); } catch (e) { nextRefsError = errorText(e); }
    if (closed || mine !== readToken || w3.workspace.project()?.root !== root) return;
    tables = next;
    parsed = new Map(tables.map((t) => [t.path, new StringTable(t.base)]));
    refs = nextRefs; refsError = nextRefsError;
    if (!keep) { edits.clear(); editing = null; history = newHistory(); doc.setDirty(false); }
    render();
    void loadUsages();
  };
  const loadUsages = async () => {
    const mine = ++usageToken;
    usagesNote = "Looking for where the strings are used…";
    try {
      const r = await w3.commands.execute<{ strings: [number, Usage[]][]; unreadable: string[] }>("w3.usages.strings");
      if (closed || mine !== usageToken) return;
      usages = new Map(r.strings);
      usagesNote = r.unreadable.length ? `Couldn't read ${r.unreadable.join(", ")}: uses there are missing.` : "";
    } catch (e) {
      if (closed || mine !== usageToken) return;
      usages = null;
      usagesNote = `Where the strings are used couldn't be found (${errorText(e)}).`;
    }
    render();
  };

  /** Takes the text of the cell being edited. False, the editor stays open, when the text would be cut by the game. */
  function commitEditing(): boolean {
    const e = editing;
    if (!e) return true;
    const t = tableOf(e.path);
    if (!t) { editing = null; return true; }
    const text = e.input.value;
    const cut = wtsCutLines(text);
    if (cut.length) {
      void w3.window.showWarning(`Not taken: ${wtsCutMessage([{ num: e.num, lines: cut }])}`);
      return false;
    }
    editing = null;
    if (edits.set(t, e.num, text, tableText(t))) committed();
    return true;
  }

  const openEditor = (t: TableState, num: number) => {
    if (editing && !commitEditing()) return;
    const now = edits.value(t, num, tableText(t)) ?? "";
    const input = h("textarea.tt-input", { rows: Math.min(12, Math.max(3, lines(now) + 1)), style: { width: "100%", boxSizing: "border-box", fontFamily: "var(--mono, monospace)" } });
    input.value = now.replace(/\r\n/g, "\n");
    editing = { path: t.path, num, input };
    focusEditor = true;
    render();
  };

  const preview = (text: string) => {
    const box = h("div.tt-preview", { style: { fontSize: "11px", opacity: "0.9", marginTop: "2px", background: "rgba(0,0,0,0.35)", padding: "1px 4px", borderRadius: "3px" }, title: "As the game shows it" });
    renderTooltip(parseTooltip(text, () => null), box, "FFFFFF");
    return box;
  };

  const cellOf = (r: TranslationRow, t: TableState, li: number) => {
    const text = li < 0 ? r.main : r.texts[li];
    const editable = !t.error && !t.absent && (li >= 0 || text !== undefined);
    const typed = edits.has(t.path, r.num);
    const marks: Node[] = [];
    const badge = (label: string, title: string, cls: string) => h(`span.tt-badge.${cls}`, { title, style: { fontSize: "10px", padding: "0 4px", marginRight: "4px", borderRadius: "3px", border: "1px solid currentColor", opacity: "0.85" } }, label);
    if (li >= 0) {
      if (r.missing[li]) marks.push(badge("missing", `${t.locale} has no string ${r.num}: the game shows its reference in this language`, "tt-missing"));
      if (r.same[li]) marks.push(badge("same as main", "The translation is the main text", "tt-same"));
      if (r.codes[li]) marks.push(badge("codes differ", `Colour codes or references: main ${codeTokens(r.main ?? "").join(" ") || "none"}; here ${codeTokens(text ?? "").join(" ") || "none"}`, "tt-codes"));
    }
    return h(`td.tt-cell${typed ? ".tt-typed" : ""}`, {
      "data-table": t.locale ?? "main", "data-num": String(r.num),
      title: editable ? "Click to edit" : t.error ? `${t.path} can't be read` : li < 0 ? "war3map.wts hasn't this string" : "",
      style: { whiteSpace: "normal", verticalAlign: "top", maxWidth: "28em", cursor: editable ? "text" : "default", ...(typed ? { boxShadow: "inset 2px 0 0 var(--accent, #3794ff)" } : {}) },
      onclick: () => { if (editable) openEditor(t, r.num); },
    },
    marks.length ? h("div", {}, ...marks) : null,
    text !== undefined ? h("div.tt-text", { style: { whiteSpace: "pre-wrap", maxHeight: "8em", overflow: "hidden" } }, text) : null,
    text !== undefined && hasCodes(text) ? preview(text) : null);
  };

  const editorRow = (cols: number) => {
    const e = editing!;
    const t = tableOf(e.path)!;
    const st = tableText(t);
    // The text typed so far stays through a redraw (usages found, another editor's save).
    const live = h("div", {}, preview(e.input.value));
    e.input.oninput = () => live.replaceChildren(preview(e.input.value));
    e.input.onkeydown = (ev: KeyboardEvent) => {
      const k = keyOf(ev);
      if (k === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); if (commitEditing()) render(); }
      else if (k === "Escape") { ev.preventDefault(); editing = null; render(); }
    };
    const panel = h("div.tt-editor-panel", {
      onfocusout: (ev: FocusEvent) => {
        // Leaving the editor takes its text (as a field does when it loses the focus).
        if (panel.contains(ev.relatedTarget as Node | null) || editing?.input !== e.input) return;
        setTimeout(() => { if (editing?.input === e.input && document.activeElement !== e.input && commitEditing()) render(); });
      },
    },
    h("div.muted", { style: { fontSize: "11px", marginBottom: "2px" } }, `${t.locale ? localeTitle(t.locale) : "war3map.wts"}, string ${e.num}${st.has(e.num) ? "" : " (added to the table when saved)"}. Ctrl+Enter takes it, Escape leaves it; colour codes (|cffrrggbb … |r) and |n as text.`),
    e.input, live,
    // Out of the Tab order: Tab leaves the editor and takes the text, as it leaves a field (Ctrl+Enter and Escape are the keys).
    h("div", { style: { marginTop: "4px", display: "flex", gap: "8px" } },
      h("button.tt-apply", { tabindex: "-1", onclick: () => { if (commitEditing()) render(); } }, "Apply"),
      h("button.tt-cancel", { tabindex: "-1", onclick: () => { editing = null; render(); } }, "Cancel")));
    return h("tr.tt-editor", {}, h("td", { colspan: String(cols), style: { whiteSpace: "normal" } }, panel));
  };

  const header = (label: string, key: string, sub?: string, title?: string) =>
    h("th", { style: { verticalAlign: "bottom" } },
      h("button.link-inline.tt-sort", {
        "data-sort": key, title: title ?? `Sort by ${label}`,
        onclick: () => { if (sortKey === key) descending = !descending; else { sortKey = key; descending = false; } render(); },
      }, label + (sortKey === key ? (descending ? " ▼" : " ▲") : "")),
      sub ? h("div.muted.tt-counts", { style: { fontWeight: "normal", fontSize: "11px" } }, sub) : null);

  const usageCell = (r: TranslationRow) => {
    const list = usages?.get(r.num) ?? [];
    const total = list.reduce((n, u) => n + u.count, 0);
    if (list.length) {
      const u = list[0];
      return h("td.tt-usage", { style: { whiteSpace: "normal", verticalAlign: "top", maxWidth: "18em" } },
        h("button.link-inline.tt-usage-open", {
          title: `${list.map((x) => (x.detail ? `${x.label} (${x.detail})` : x.label)).slice(0, 12).join("\n")}${list.length > 12 ? `\n… and ${list.length - 12} more` : ""}\nClick to open the first.`,
          onclick: () => { void w3.commands.execute("w3.usages.openPlace", u.place).catch((e) => w3.window.showError(errorText(e))); },
        }, u.detail ? `${u.label}, ${u.detail}` : u.label),
        total > 1 ? h("span.muted", { style: { marginLeft: "4px" } }, `(${plural(total, "use")})`) : null);
    }
    if (r.unused === true) return h("td.tt-usage", { style: { verticalAlign: "top" } }, h("span.tt-badge.tt-unused", { title: "Nothing in the map refers to it: the World Editor drops it when it saves the map. It isn't deleted here." }, "unused"));
    if (r.unused === false) return h("td.tt-usage.muted", { style: { verticalAlign: "top" }, title: "Something in the map refers to it (a file the usage search doesn't list place by place)" }, usages ? "used" : "");
    return h("td.tt-usage", {}, "");
  };

  const importPanel = () => {
    const p = pendingImport!;
    const r = p.result;
    const t = locales().find((x) => x.locale === p.locale);
    return h("div.tt-import", { style: { border: "1px solid var(--border, #555)", padding: "6px 10px", margin: "0 0 10px", maxHeight: "40vh", overflow: "auto" } },
      h("b", {}, `Import ${p.file} into ${localeTitle(p.locale)}: `),
      `${plural(r.changes.length, "change")}, ${r.unchanged} the same, ${plural(r.empty, "row")} without a translation, ${r.refused.length} refused.`,
      r.changes.length ? h("table.bal-table.tt-import-changes", { style: { margin: "6px 0" } },
        h("thead", {}, h("tr", {}, h("th", {}, "#"), h("th", {}, "Now"), h("th", {}, "From the file"), h("th", {}, ""))),
        h("tbody", {}, ...r.changes.slice(0, 200).map((c) => h("tr", {},
          h("td", {}, String(c.num)),
          h("td", { style: { whiteSpace: "pre-wrap" } }, c.before ?? "(missing: added)"),
          h("td", { style: { whiteSpace: "pre-wrap" } }, c.after),
          h("td.muted", {}, c.mainChanged ? "main text changed since the export" : ""))))) : null,
      r.changes.length > 200 ? h("div.muted", {}, `… and ${r.changes.length - 200} more`) : null,
      r.refused.length ? h("div.tt-refused", { style: { margin: "6px 0" } }, h("b", {}, "Refused: "),
        ...r.refused.slice(0, 50).map((x) => h("div", {}, `line ${x.line}${x.num !== null ? `, string ${x.num}` : ""}: ${x.why}`)),
        r.refused.length > 50 ? h("div.muted", {}, `… and ${r.refused.length - 50} more`) : null) : null,
      h("div", { style: { display: "flex", gap: "8px", marginTop: "6px" } },
        h("button.tt-import-apply", { disabled: !r.changes.length || !t || !!t.error, onclick: () => { applyImport(); } }, `Apply ${plural(r.changes.length, "change")}`),
        h("button.tt-import-cancel", { onclick: () => { pendingImport = null; render(); } }, "Cancel")));
  };

  const applyImport = (): number => {
    const p = pendingImport;
    if (!p) throw new Error("No import is waiting: Strings: Import Language from CSV… first.");
    const t = locales().find((x) => x.locale === p.locale);
    if (!t || t.error) throw new Error(`The ${p.locale} table isn't there or can't be read; nothing was imported.`);
    if (editing && !commitEditing()) throw new Error("The text being edited would be cut by the game; nothing was imported.");
    const st = tableText(t);
    let n = 0;
    for (const c of p.result.changes) if (edits.set(t, c.num, c.after, st)) n++;
    pendingImport = null;
    // One undo step for the whole import.
    committed();
    render();
    return n;
  };

  function render() {
    if (closed) return;
    if (!tables.length) { rootEl.replaceChildren(h("h1", {}, "Translation Table"), h("div.muted.bal-note", {}, "Reading the string tables…")); return; }
    const ls = locales();
    const all = rowsNow();
    const counts = markCounts(all, ls.length);
    const filter = filterOf();
    const rows = sortRows(filterRows(all, filter, search), sortOf(), descending, usageText);
    const unusedCount = all.filter((r) => r.unused === true).length;
    const option = (value: string, label: string) => h("option", { value, selected: value === filterKey }, label);
    const select = h("select.tt-filter", {
      title: "Which strings to show",
      onchange: (e: Event) => { filterKey = (e.target as HTMLSelectElement).value; limit = PAGE; render(); },
    },
    option("all", `All strings (${all.length})`),
    option("unused", `Unused (${refs ? unusedCount : "unknown"})`),
    ...ls.flatMap((t, i) => t.error ? [] : [
      option(`missing:${t.locale}`, `Missing in ${t.locale} (${counts[i].missing})`),
      option(`same:${t.locale}`, `Same as main in ${t.locale} (${counts[i].same})`),
      option(`codes:${t.locale}`, `Codes differ in ${t.locale} (${counts[i].codes})`),
    ]));
    const searchBox = h("input.tt-search", {
      type: "search", placeholder: "Search number or text", value: search, style: { width: "16em" },
      oninput: (e: Event) => { search = (e.target as HTMLInputElement).value; limit = PAGE; clearTimeout(searchTimer); searchTimer = setTimeout(render, 150); },
    });
    const toolbar = h("div.bal-toolbar", { style: { flexWrap: "wrap" } },
      h("h1", {}, "Translation Table"), searchBox, select,
      h("button.tt-add-language", { title: "A table for another language, empty or as a copy of war3map.wts", onclick: () => { void w3.commands.execute("w3.translations.addLanguage").catch((e) => w3.window.showError(errorText(e))); } }, "Add Language…"),
      h("button.tt-export", { disabled: !ls.length, onclick: () => { void w3.commands.execute("w3.translations.exportCsv").catch((e) => w3.window.showError(errorText(e))); } }, "Export CSV…"),
      h("button.tt-import", { disabled: !ls.length, onclick: () => { void w3.commands.execute("w3.translations.importCsv").catch((e) => w3.window.showError(errorText(e))); } }, "Import CSV…"),
      h("button.tt-refresh", { title: "Look again where the strings are used", onclick: () => { void loadUsages(); } }, "Refresh usages"));
    const notes = [
      ...tables.filter((t) => t.error).map((t) => `${t.path} can't be read (${t.error}): its column is empty and nothing is written to it.`),
      tables[0].absent ? "The map has no war3map.wts." : "",
      !ls.length ? "The map has no language's table yet: Add Language… makes one." : "",
      refsError ? `Which strings are used couldn't be told (${refsError}): none is called unused.` : "",
      usagesNote,
    ].filter(Boolean);
    const cols = 3 + ls.length;
    const head = h("tr", {},
      header("#", "num"),
      header("war3map.wts", "main", "main table"),
      ...ls.map((t, i) => header(localeTitle(t.locale!), `locale:${t.locale}`, t.error ? "can't be read" : `${counts[i].missing} missing · ${counts[i].same} same · ${counts[i].codes} codes`)),
      header("Used in", "usage", undefined, "Sort by where the string is first used"));
    const shown = rows.slice(0, limit);
    const body: Node[] = [];
    for (const r of shown) {
      body.push(h("tr.tt-row", { "data-num": String(r.num) },
        h("td.num", { style: { verticalAlign: "top" } }, String(r.num)),
        cellOf(r, tables[0], -1),
        ...ls.map((t, i) => cellOf(r, t, i)),
        usageCell(r)));
      if (editing && editing.num === r.num && tables.some((t) => t.path === editing!.path)) body.push(editorRow(cols));
    }
    const more = rows.length > limit
      ? h("button.tt-more", { onclick: () => { limit += PAGE; render(); } }, `Show ${Math.min(PAGE, rows.length - limit)} more (${rows.length - limit} not shown)`)
      : null;
    const hadFocus = editing && document.activeElement === editing.input;
    const searchFocus = document.activeElement?.classList.contains("tt-search") ? (document.activeElement as HTMLInputElement).selectionStart : null;
    rootEl.replaceChildren(
      toolbar,
      ...notes.map((n) => h("div.muted.bal-note.tt-note", {}, n)),
      pendingImport ? importPanel() : "",
      h("div.muted.tt-shown", { style: { margin: "4px 0" } }, `${rows.length} of ${plural(all.length, "string")}${ls.length ? `, ${plural(ls.length, "language")}` : ""}`),
      h("table.bal-table.tt-table", {}, h("thead", {}, head), h("tbody", {}, ...body)),
      more ?? "");
    if (editing && (hadFocus || focusEditor)) {
      // Just opened, or it had the keys before the redraw: the text area takes them.
      editing.input.focus({ preventScroll: !!hadFocus });
      focusEditor = false;
    } else if (searchFocus !== null) {
      const s = rootEl.querySelector<HTMLInputElement>("input.tt-search");
      s?.focus(); s?.setSelectionRange(searchFocus, searchFocus);
    }
  }
  let searchTimer: ReturnType<typeof setTimeout> | undefined;

  const c: Controller = {
    root,
    locales: () => locales().filter((t) => !t.error).map((t) => t.locale!),
    csv: (locale) => {
      const i = localeIndex(locale);
      if (i < 0) throw new Error(`The map has no ${locale} table.`);
      return exportCsv(rowsNow(), i);
    },
    previewImport: (locale, file, csv) => {
      const t = locales().find((x) => x.locale === locale);
      if (!t || t.error) throw new Error(`The ${locale} table isn't there or can't be read.`);
      // Against what is shown (typed texts included): the preview's "now" is the cell's.
      const main = tables[0];
      const result = importCsv(csv, main.error || main.absent ? null : shownMap(main), shownMap(t));
      pendingImport = { locale, file, result };
      render();
      return result;
    },
    applyImport,
    reload: () => reread(history.dirty),
  };

  // A language's table made or deleted outside the editors (a Git pull, the file explorer): its column comes or goes.
  const tableSet = (paths: string[]) => paths.map((p) => p.toLowerCase()).sort().join("\n");
  const filesSub = w3.workspace.onDidChange(() => {
    if (closed || !tables.length || w3.workspace.project()?.root !== root) return;
    const now = tableSet(localeTablesOf(MAIN, w3.workspace.files().map((f) => f.path)));
    if (now !== tableSet(locales().map((t) => t.path))) void reread(history.dirty).catch(() => {});
  });

  return (async (): Promise<EditorInstance> => {
    try {
      await reread(false);
    } catch (e) {
      closed = true;
      filesSub.dispose();
      unbindKeys();
      throw e;
    }
    open = c;
    return {
      undo: () => { commitEditing(); history.undo(); },
      redo: () => { commitEditing(); history.redo(); },
      flush: () => { if (editing && commitEditing()) render(); },
      async save() {
        if (editing && !commitEditing()) throw new Error("Not saved: the text being edited would be cut by the game.");
        const taken = history.mark();
        const written = await saveEdits(w3.workspace, tables, edits);
        parsed = new Map(tables.map((t) => [t.path, new StringTable(t.base)]));
        history.markSaved(taken);
        doc.setDirty(history.dirty);
        render();
        if (written) void loadUsages();
      },
      // Another editor (or tool) saved a string table: read again in place; with typed texts, they stay on top.
      // A text being typed in a cell stays (and with it the undo steps).
      reloadFile: async (path: string) => { if (path !== MAIN && !isLocaleWts(path)) return false; await reread(editing !== null); return true; },
      mergeOutside: async () => { await reread(true); return true; },
      watchesPath: (key: string) => key === MAIN || isLocaleWts(key),
      viewState: () => ({ filter: filterKey, search, sort: sortKey, desc: descending }),
      focus: () => rootEl.querySelector<HTMLInputElement>("input.tt-search")?.focus({ preventScroll: true }),
      dispose: () => {
        closed = true;
        clearTimeout(searchTimer);
        filesSub.dispose();
        unbindKeys();
        if (open === c) open = null;
      },
    };
  })();
}
