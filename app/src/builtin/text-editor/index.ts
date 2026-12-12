import { Listeners } from "../../lib/listeners";
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory, redo, undo, undoDepth } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import { bracketMatching, foldGutter, indentOnInput, StreamLanguage, syntaxHighlighting, defaultHighlightStyle } from "@codemirror/language";
import { lua } from "@codemirror/legacy-modes/mode/lua";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { EditorState, type Extension } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import type { ExtensionContext, LiveModel, W3Api } from "../../extensions/api";
import { CODE_EDITOR_SERVICE, JASS_ENV_SERVICE, type JassEnvService, type CodeEditorOptions, type CodeEditorService, type CompletionItem, type CompletionProvider, type CompletionRequest, type FileLanguage } from "../../extensions/services";
import { checkJass, envWithout } from "../../lib/jass/check";
import { checkLua } from "../../lib/lua/check";
import { mapLuaNames } from "../../lib/lua/env";
import { encodingLabel, textCodec } from "../../lib/formats/codepage";
import { hasRawBytes } from "../../lib/formats/lossless";
import { isLosslessPath, readTextFile, writeTextFile, wtsStrayLines } from "../../lib/formats/wts";
import { luaSymbols } from "../../lib/lua/symbols";
import { gameJassEnv, jassSymbols } from "../../lib/jass/env";
import { docChangeBetween } from "./replace";
import { symbolTools } from "./jasstools";
import { linter, lineDiagnostics } from "./lint";
import { errorView, h } from "../../workbench/dom";
import { jass } from "./jass";
import { textViewIn, type TextViewState } from "./viewstate";

function language(path: string): Extension {
  const ext = path.split(".").pop()?.toLowerCase();
  switch (ext) {
    case "j":
    case "ai":
      return StreamLanguage.define(jass);
    case "lua":
      return StreamLanguage.define(lua);
    case "json":
      return json();
    case "toml":
      return StreamLanguage.define(toml);
    default:
      return [];
  }
}

/** Majority line ending. CodeMirror splits lines only on this separator and
 *  joins with it on save, so other break characters stay byte-exact. */
function lineEnding(text: string): string {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length - crlf;
  const cr = (text.match(/\r/g) ?? []).length - crlf;
  if (cr > crlf && cr > lf) return "\r";
  return crlf > lf ? "\r\n" : "\n";
}

/** The editing basics every code view shares (highlighting by `lang`, theme, keys). */
function basics(lang: Extension, readOnly: boolean): Extension[] {
  return [
    EditorState.readOnly.of(readOnly),
    lineNumbers(), highlightActiveLineGutter(), foldGutter(), history(), drawSelection(), indentOnInput(),
    bracketMatching(), highlightActiveLine(), highlightSelectionMatches(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
    oneDark, lang,
  ];
}

/** Code editors embedded in other extensions' views (custom script triggers, the map header). */
/** Open text editors by path, to show a declaration in a file that is already open. */
const openViews = new Map<string, EditorView>();
/** Declarations (names) or text offsets to show once their file opens (go to definition, problems). */
const pendingReveal = new Map<string, Reveal>();
/** A declaration's name, a text offset, or a line (from 1). */
type Reveal = string | number | { line: number };
/** Opens a game script at a declaration (set up in activate). */
let openGameScript = (_path: string, _name: string) => {};

/** Selects where `name` is declared (native, function, global), or the line at a text offset,
 *  and scrolls there. */
function reveal(view: EditorView, name: Reveal) {
  if (typeof name === "object") {
    const line = view.state.doc.line(Math.max(1, Math.min(Math.floor(name.line) || 1, view.state.doc.lines)));
    view.dispatch({ selection: { anchor: line.from, head: line.to }, scrollIntoView: true });
    view.focus();
    return;
  }
  if (typeof name === "number") {
    const line = view.state.doc.lineAt(Math.max(0, Math.min(name, view.state.doc.length)));
    view.dispatch({ selection: { anchor: line.from, head: line.to }, scrollIntoView: true });
    view.focus();
    return;
  }
  const text = view.state.doc.toString();
  const re = [
    new RegExp(String.raw`^[ \t]*(?:constant[ \t]+)?(?:native|function)[ \t]+${name}\b`, "m"),
    new RegExp(String.raw`^[ \t]*(?:constant[ \t]+)?\w+[ \t]+(?:array[ \t]+)?${name}\b`, "m"),
  ];
  for (const r of re) {
    const m = r.exec(text);
    if (!m) continue;
    const at = m.index + m[0].length - name.length;
    view.dispatch({ selection: { anchor: at, head: at + name.length }, scrollIntoView: true });
    view.focus();
    return;
  }
}

/** The number of the first line in sight. */
const topLineOf = (view: EditorView) => view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop).from).number;

/** Puts the selection and the scroll position back as they were when the tab was last open (see textViewIn). */
function restoreTextView(view: EditorView, state: unknown) {
  const v = textViewIn(state, view.state.doc.length, view.state.doc.lines);
  if (!v) return;
  view.dispatch({ selection: { anchor: v.anchor, head: v.head }, effects: EditorView.scrollIntoView(view.state.doc.line(v.top).from, { y: "start" }) });
}

/** Go to definition outside the text: game scripts here, the rest by the editor's owner. */
const elsewhere = (owner?: (location: string, name: string) => void) => (location: string, name: string) => {
  if (location.startsWith("game:")) openGameScript(location, name);
  else owner?.(location, name);
};

/** Completion items from other extensions (registerCompletion), by language. */
const completionProviders: CompletionProvider[] = [];
const extraCompletion = async (request: CompletionRequest): Promise<CompletionItem[]> => {
  const lists = await Promise.all(completionProviders.filter((p) => p.languages.includes(request.language))
    .map((p) => Promise.resolve(p.provide(request)).catch(() => [] as CompletionItem[])));
  return lists.flat();
};

/** Languages claiming files (registerFileLanguage). */
const fileLanguages: FileLanguage[] = [];
const claimOf = (path: string, text: string) => fileLanguages.find((l) => l.extensions?.some((e) => path.toLowerCase().endsWith(e.toLowerCase())))
  ?? fileLanguages.find((l) => l.detect?.(path, text));

/** Told when an open text editor's text changed, and when one closes (CodeEditorService.onDidChangeText). */
const textChanges = new Listeners<string>();

const codeEditors: CodeEditorService = {
  openText: (path) => openViews.get(path)?.state.sliceDoc() ?? null,
  onDidChangeText: (listener) => textChanges.add(listener),
  registerFileLanguage(lang) {
    fileLanguages.push(lang);
    return { dispose: () => { const i = fileLanguages.indexOf(lang); if (i >= 0) fileLanguages.splice(i, 1); } };
  },
  registerCompletion(provider) {
    completionProviders.push(provider);
    return { dispose: () => { const i = completionProviders.indexOf(provider); if (i >= 0) completionProviders.splice(i, 1); } };
  },
  create(parent, opts: CodeEditorOptions) {
    const eol = lineEnding(opts.value);
    let committed = opts.value, timer: ReturnType<typeof setTimeout> | undefined;
    const problems = h("div.cm-diag-list", { hidden: true });
    // Always there: setProblems (others' findings) shows through it, and an edit clears them.
    const lint = linter(opts.check ?? (() => []), problems);
    const commit = () => {
      clearTimeout(timer);
      const v = view.state.sliceDoc();
      if (v !== committed) { committed = v; opts.onChange?.(v); }
    };
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: opts.value,
        extensions: [
          EditorState.lineSeparator.of(eol),
          ...basics(language(`x.${opts.language === "jass" ? "j" : opts.language}`), !!opts.readOnly),
          EditorView.theme({ ".cm-scroller": { fontFamily: "var(--mono)", minHeight: "8em" } }),
          lint.extension,
          ...(opts.symbols ? [symbolTools(opts.symbols, elsewhere(opts.openLocation?.bind(opts)), opts.language === "jass" || opts.language === "lua" ? extraCompletion : undefined, opts.language === "lua" ? "lua" : "jass")] : []),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) { clearTimeout(timer); timer = setTimeout(commit, opts.debounce ?? 600); }
            if (u.focusChanged && !u.view.hasFocus) commit();
          }),
        ],
      }),
    });
    parent.append(problems);
    if (opts.check) lint.start(view);
    return {
      value: () => view.state.sliceDoc(),
      focus: () => view.focus(),
      flush: commit,
      setProblems: (list) => lint.show(view, lineDiagnostics(view.state.doc, list)),
      dispose: () => { commit(); lint.stop(); view.destroy(); problems.remove(); },
    };
  },
};

export function activate(w3: W3Api, ctx: ExtensionContext) {
  /** The names JASS is checked against: the map's own common.j as an open editor holds it, a chapter map's campaign's (Map Script). */
  const jassEnvs = () => w3.services.get<JassEnvService>(JASS_ENV_SERVICE);
  openGameScript = (path, name) => {
    pendingReveal.set(path, name);
    void w3.editors.open(path, "w3.textEditor").then(() => {
      // Already open: the view exists and just moves.
      const view = openViews.get(path);
      if (view && pendingReveal.get(path) === name) { pendingReveal.delete(path); reveal(view, name); }
    }).catch((e) => w3.window.showError(String(e)));
  };
  ctx.subscriptions.push(w3.services.provide(CODE_EDITOR_SERVICE, codeEditors));
  // Opens a file at a text offset (e.g. a JASS problem's position); selects that line.
  ctx.subscriptions.push(w3.commands.register("w3.text.revealAt", async (path: string, at: number) => {
    pendingReveal.set(path, at);
    await w3.editors.open(path, "w3.textEditor");
    const view = openViews.get(path);
    if (view && pendingReveal.get(path) === at) { pendingReveal.delete(path); reveal(view, at); }
  }));
  // Opens a file at a line (from 1; e.g. Check Trigger Tree's finding in map/triggers/); selects it.
  ctx.subscriptions.push(w3.commands.register("w3.text.revealLine", async (path: string, line: number) => {
    const want = { line };
    pendingReveal.set(path, want);
    await w3.editors.open(path, "w3.textEditor");
    const view = openViews.get(path);
    if (view && pendingReveal.get(path) === want) { pendingReveal.delete(path); reveal(view, want); }
  }));
  const status = w3.statusBar.add({ id: "w3.textEditor.cursor", text: "", align: "right", priority: 10 });
  ctx.subscriptions.push(status);
  // The cursor status belongs to the active text editor (each editor fills it when it becomes active).
  ctx.subscriptions.push(w3.editors.onDidChangeActive((a) => { if (a?.editor !== "w3.textEditor") status.text = ""; }));

  ctx.subscriptions.push(
    w3.editors.registerProvider("w3.textEditor", {
      async resolve(el, doc) {
        // A string table or map script in an old code page as lossless text (lib/formats/wts readTextFile): its bytes
        // that aren't UTF-8 come back as they were on save. Anything else that isn't UTF-8 is binary.
        const io = { readText: () => doc.readText(), readBytes: () => doc.readBytes(), writeText: (_: string, t: string) => doc.writeText(t), writeBytes: (_: string, b: Uint8Array) => doc.writeBytes(b) };
        let stored: string;
        try {
          stored = await readTextFile(io, doc.path);
        } catch (e) {
          if ((e as Error).name === "NotUtf8Error") {
            el.append(errorView("This file is not UTF-8 text.", h("button.link-inline", { onclick: () => w3.editors.open(doc.path, "w3.hexViewer") }, "Open in Binary Viewer")));
            return {};
          }
          throw e;
        }
        // The map's text encoding (lib/formats/codepage.ts), for the files read as lossless text: their lines in an old
        // code page show readable, and a save writes the lines typed in it while the others keep their bytes.
        const codec = isLosslessPath(doc.path) ? textCodec((k) => w3.settings.get(k)) : textCodec(() => undefined);
        const text = codec.show(stored);
        const eol = lineEnding(text);
        const encoding = codec.cp ? encodingLabel(codec.cp) : hasRawBytes(stored) ? "UTF-8 + code page bytes" : "UTF-8";
        let saved = text;
        const updateStatus = (view: EditorView) => {
          const pos = view.state.selection.main.head;
          const line = view.state.doc.lineAt(pos);
          status.text = `Ln ${line.number}, Col ${pos - line.from + 1}  ${eol === "\r\n" ? "CRLF" : eol === "\r" ? "CR" : "LF"}  ${encoding}${claim ? `  ${claim.title}` : ""}${doc.readOnly ? "  read-only" : ""}`;
        };
        // A language extension may claim the file (vJASS in a .j file, .vj files): its base language
        // and its checker. Else JASS files are checked against the game's common.j and Blizzard.j
        // (and themselves, in order); AI scripts (.ai) also use common.ai, which isn't loaded.
        const claim = claimOf(doc.path, text);
        const base = claim ? await claim.baseOf?.(doc.path).catch(() => claim.base) ?? claim.base : null;
        const jass = base ? base === "jass" : /\.j$/i.test(doc.path);
        const problems = h("div.cm-diag-list", { hidden: true });
        const lua = base ? base === "lua" : /\.lua$/i.test(doc.path);
        const check = claim ? claim.check : jass ? async (t: string) => checkJass(t, envWithout(await (await jassEnvs()).base(), t))
          // Lua names only in a whole map script (war3map.lua): a piece of one may call what the rest defines.
          : lua ? async (t: string) => checkLua(t, /(?:^|\/)war3map\.lua$/i.test(doc.path) ? await mapLuaNames((p) => w3.game.readText(p), []) : null) : undefined;
        const lint = check ? linter(check, problems) : null;
        if (lint) el.classList.add("text-with-problems");
        const view = new EditorView({
          parent: el,
          state: EditorState.create({
            doc: text,
            extensions: [
              EditorState.lineSeparator.of(eol),
              ...basics(language(base ? `x.${base === "jass" ? "j" : base}` : doc.path), doc.readOnly),
              ...(lint ? [lint.extension] : []),
              ...(jass ? [symbolTools(async (t) => {
                const env = await (await jassEnvs()).base();
                // A claiming language's own declarations, then the game's (no JASS parse of its text).
                return claim?.symbols ? [...claim.symbols(t), ...jassSymbols(env, "")] : jassSymbols(env, t);
              }, elsewhere(), extraCompletion)] : []),
              ...(lua ? [symbolTools(async (t) => luaSymbols(await gameJassEnv((p) => w3.game.readText(p)), t), elsewhere(), extraCompletion, "lua")] : []),
              EditorView.theme({ "&": { height: "100%" }, ".cm-scroller": { fontFamily: "var(--mono)" } }),
              EditorView.updateListener.of((u) => {
                if (u.docChanged) { doc.setDirty(u.state.sliceDoc() !== saved); textChanges.fire(doc.path); }
                if (u.docChanged || u.selectionSet || u.focusChanged) updateStatus(u.view);
              }),
            ],
          }),
        });
        updateStatus(view);
        const activeSub = w3.editors.onDidChangeActive((a) => { if (a?.editor === "w3.textEditor" && a.path === doc.path) updateStatus(view); });
        openViews.set(doc.path, view);
        const want = pendingReveal.get(doc.path);
        if (want !== undefined) { pendingReveal.delete(doc.path); requestAnimationFrame(() => reveal(view, want)); }
        else restoreTextView(view, doc.viewState);
        // The first line in sight, as last seen while shown: a hidden tab's scroller reads 0.
        let topLine = topLineOf(view);
        const onScroll = () => { if (view.scrollDOM.clientHeight > 0) topLine = topLineOf(view); };
        view.scrollDOM.addEventListener("scroll", onScroll);
        if (lint) { el.append(problems); lint.start(view); }
        let disposed = false;
        // The unsaved text as a save would write it, for a rename across the map (one object for the editor's life: who
        // holds it can tell this editor from one opened later): its change is one undo step of its own (never merged
        // with what was typed just before), and the tab stays unsaved.
        const liveModel: LiveModel = {
          kind: "text",
          paths: [doc.path],
          read: () => codec.store(view.state.sliceDoc(), stored),
          apply: (state) => {
            if (typeof state !== "string" || disposed) throw new Error(`${doc.path}: the text editor can't take this.`);
            const change = docChangeBetween(view.state.sliceDoc(), codec.show(state), eol);
            if (change) view.dispatch({ changes: change, annotations: isolateHistory.of("full") });
            const after = view.state.sliceDoc();
            const undoable = () => !disposed && !!change && view.state.sliceDoc() === after && undoDepth(view.state) > 0;
            return { undoable, undo: () => (undoable() ? (undo(view), true) : false) };
          },
        };
        return {
          viewState: (): TextViewState => ({ anchor: view.state.selection.main.anchor, head: view.state.selection.main.head, top: topLine }),
          undo: () => { undo(view); },
          redo: () => { redo(view); },
          // Its own file saved by something else (the triggers following a renamed region, say) while nothing here is
          // unsaved: taken as one edit, so the undo history and the cursor stay. Anything odd: opened again.
          async reloadFile(path) {
            if (path !== doc.path.toLowerCase() || view.state.sliceDoc() !== saved) return false;
            let nextStored: string;
            try { nextStored = await readTextFile(io, doc.path); } catch { return false; }
            const shown = codec.show(nextStored);
            const now = view.state.sliceDoc();
            // Typed while it was being read: left to the usual way.
            if (lineEnding(shown) !== eol || now !== saved) return false;
            // Placed in the document's positions: with CRLF a line break is one place there, two in the strings.
            const change = docChangeBetween(now, shown, eol);
            if (change) view.dispatch({ changes: change });
            stored = nextStored;
            saved = shown;
            doc.setDirty(false);
            return true;
          },
          backup: () => (doc.readOnly ? null : view.state.sliceDoc()),
          restoreBackup: (text: string) => { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }); },
          live: () => (doc.readOnly || disposed ? null : liveModel),
          async save() {
            if (doc.readOnly) return;
            const t = view.state.sliceDoc();
            // A string table edited by hand: a `}` typed inside a text ends that string, and the rest
            // lands outside every string, where neither the game nor Studio reads it.
            if (/\.wts$/i.test(doc.path)) {
              const stray = wtsStrayLines(t);
              if (stray.length > wtsStrayLines(saved).length) {
                const where = stray.slice(0, 5).map((s) => `line ${s.line} (${s.text.length > 30 ? `${s.text.slice(0, 30)}…` : s.text})`).join(", ");
                const msg = `Text outside every string: ${where}${stray.length > 5 ? ` and ${stray.length - 5} more` : ""}. The first "}" in a text ends `
                  + "its string, wherever it is in its line, and the game drops what follows it: a text can't hold a \"}\".";
                if (!(await w3.window.confirm(`${msg} Save anyway?`, "Save Anyway", 120_000))) throw new Error(`Not saved: ${msg}`);
              }
            }
            let next: string;
            try {
              next = codec.store(t, stored);
            } catch (e) {
              throw new Error(`Not saved: ${(e as Error).message.replace(/^Not taken: /, "")}`);
            }
            await writeTextFile(io, doc.path, next);
            stored = next;
            saved = t;
            // Typed while the question was open or the file was being written: still unsaved.
            doc.setDirty(view.state.sliceDoc() !== saved);
          },
          focus: () => view.focus(),
          dispose: () => {
            disposed = true;
            if (openViews.get(doc.path) === view) { openViews.delete(doc.path); textChanges.fire(doc.path); }
            view.scrollDOM.removeEventListener("scroll", onScroll);
            lint?.stop();
            activeSub.dispose();
            view.destroy();
          },
        };
      },
    }),
  );
}
