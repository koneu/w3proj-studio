// The script diff tab ("Show Difference"): the script as it is beside what the map's data makes, in a merge view. The DOM part of the
// script extension (core.ts is what the CLI's host activates).

import type { EditorProvider } from "../../extensions/api";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { MergeView } from "@codemirror/merge";
import { EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, lineNumbers } from "@codemirror/view";
import { rerunning } from "../../lib/together";
import { h } from "../../workbench/dom";
import { changesToA, eachChangeLastFirst } from "./linediff";
import { DIFF, type ScriptDiffDeps } from "./core";

export function scriptDiffProvider({ w3, readScript, generate, replaceScript }: ScriptDiffDeps): EditorProvider {
  return {
    async resolve(el, doc) {
      const path = doc.path.slice(DIFF.length);
      const file = path.slice(4);
      el.classList.add("diff-pane");
      let view: MergeView | null = null, disposed = false;
      // One at a time (rerunning): an older read never lands over a newer one; one that ends after the tab closed
      // makes no view.
      const render = rerunning(async () => {
        const root = w3.workspace.project()?.root;
        if (!root) throw new Error("No project is open.");
        // Loaded when this view opens (a chunk of its own), not at the start.
        const merge = import("@codemirror/merge");
        const [current, made] = await Promise.all([readScript(path), generate(true)]);
        const { MergeView, getChunks, goToNextChunk, goToPreviousChunk } = await merge;
        if (disposed) return;
        view?.destroy();
        view = null;
        const head = h("div.diff-head", {}, h("span", {}, file), h("small.muted", {}, "  the script now ↔ what the map's data makes"));
        if (made.vjass) { el.replaceChildren(head, h("div.view-empty", {}, `Not regenerated: ${made.vjass}.`)); return; }
        if (made.path !== path) { el.replaceChildren(head, h("div.view-empty", {}, `This map's script is ${made.path.slice(4)}.`)); return; }
        if (current === undefined) { el.replaceChildren(head, h("div.view-empty", {}, `${file} can't be read as text.`)); return; }
        const box = h("div.diff-view");
        // Long lines wrap, as in a diff view: cut at the pane's edge, a change past it couldn't be seen.
        const ro = [EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.lineWrapping, lineNumbers(), syntaxHighlighting(defaultHighlightStyle, { fallback: true }), oneDark];
        // The merge view's own diff works on characters and gives up on a big script (one change for the whole file).
        // So it starts with the same text on both sides and the script is typed into the left one as line hunks,
        // each of which it diffs inside; the unchanged lines are folded once the chunks are known.
        view = new MergeView({ a: { doc: made.text, extensions: ro }, b: { doc: made.text, extensions: ro }, parent: box, gutter: true });
        const edits = changesToA(current ?? "", made.text);
        // One transaction per hunk: many in one are merged by the merge view into a single chunk.
        const typed = view;
        eachChangeLastFirst(edits, (c) => typed.a.dispatch({ changes: c }));
        view.reconfigure({ collapseUnchanged: { margin: 3, minSize: 6 } });
        const chunks = getChunks(view.b.state)?.chunks ?? [];
        const step = (cmd: typeof goToNextChunk) => () => { if (view) { cmd(view.b); view.b.focus(); } };
        const onlyEndings = current !== made.text && !chunks.length;
        head.append(
          h("small.muted", {}, current === made.text ? "  the same" : onlyEndings ? "  only line endings differ" : `  ${chunks.length} change${chunks.length === 1 ? "" : "s"}`),
          h("span.diff-actions", {},
            h("button", { title: "Previous change", onclick: step(goToPreviousChunk) }, "↑"),
            h("button", { title: "Next change", onclick: step(goToNextChunk) }, "↓"),
            h("button", { title: "Read both again", onclick: () => void render().catch((e) => w3.window.showError(String(e))) }, "Refresh"),
            current === made.text ? null : h("button.script-diff-replace", {
              title: "Write what the map's data makes over the script (a checkpoint keeps the script first)",
              onclick: () => void replaceScript(root, file).then(() => render()).catch((e) => w3.window.showError(String(e))),
            }, onlyEndings ? "Replace the script (line endings)" : "Replace the script")));
        el.replaceChildren(head, box);
      });
      await render();
      return { focus: () => view?.b.focus(), dispose: () => { disposed = true; view?.destroy(); view = null; } };
    },
  };
}
