// The merge editor (w3:merge:<path>): a conflicted file's two sides (Incoming left, Current right) over an editable
// Result. Each conflict has Accept Current / Accept Incoming / Accept Both / Ignore (the base's lines), which fill the
// Result; the Result can also be edited by hand. Complete Merge writes it and stages the file. The three versions are
// git's stages 1 (base), 2 (current, ours) and 3 (incoming, theirs); the merge model is in merge.ts.

import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { json } from "@codemirror/lang-json";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import type { W3Api } from "../../extensions/api";
import { isLosslessPath, writeTextFile } from "../../lib/formats/wts";
import { h } from "../../workbench/dom";
import { diffExtensions } from "./diffext";
import { mergeModel, type Choice, type Conflict, type MergeModel } from "./merge";

export const MERGE = "w3:merge:";

interface Deps {
  w3: W3Api;
  root(): string | null;
  git(...args: string[]): Promise<string>;
  /** Re-reads the status after the file was staged. */
  refresh(): Promise<void>;
  failed(e: unknown): void;
}

const CHOICES: { choice: Choice; label: string; title: string; cls: string }[] = [
  { choice: "ours", label: "Accept Current", title: "Take the current branch's version of this conflict", cls: "merge-ours" },
  { choice: "theirs", label: "Accept Incoming", title: "Take the merged branch's version of this conflict", cls: "merge-theirs" },
  { choice: "both", label: "Accept Both", title: "Take both: current first, then incoming", cls: "merge-both" },
  { choice: "base", label: "Ignore", title: "Take neither: the lines the common ancestor had", cls: "merge-base" },
];

/** Whether the file has an unmerged entry for each side the merge editor needs. */
export async function conflictStages(git: Deps["git"], path: string): Promise<Set<string>> {
  const out = await git("ls-files", "-u", "--", path);
  return new Set(out.split("\n").map((l) => /^\d+ [0-9a-f]+ (\d)\t/.exec(l)?.[1]).filter((x): x is string => !!x));
}

export function registerMergeEditor(d: Deps) {
  const { w3 } = d;
  return w3.editors.registerProvider("w3.merge", {
    async resolve(el, doc) {
      const path = doc.path.slice(MERGE.length);
      const r = d.root();
      if (!r) throw new Error("No project is open.");
      el.classList.add("diff-pane", "merge-pane");
      const lossless = isLosslessPath(path);
      const stage = (n: number) => w3.backend.invoke<string | null>("git_show", { root: r, path, rev: `:${n}`, lossless });
      const [base, ours, theirs] = await Promise.all([stage(1), stage(2), stage(3)]);
      const head = h("div.diff-head", {}, h("span", {}, path));
      if (ours === null || theirs === null) {
        el.replaceChildren(head, h("div.view-empty", {}, "This file was deleted on one side: take a side whole with Accept Current or Accept Incoming in Source Control."));
        return {};
      }
      const model: MergeModel = mergeModel(path, base ?? "", ours, theirs);
      const choices = new Map<number, Choice>();
      let edited = false, programmatic = false, completing = false;

      const ext = diffExtensions(path);
      const sides = h("div.merge-sides");
      const { MergeView } = await import("@codemirror/merge");
      const view = new MergeView({ a: { doc: theirs, extensions: ext }, b: { doc: ours, extensions: ext }, parent: sides, gutter: true });
      const resultBox = h("div.merge-result");
      const result = new EditorView({
        parent: resultBox,
        state: EditorState.create({
          doc: model.render(choices),
          extensions: [lineNumbers(), history(), keymap.of([...defaultKeymap, ...historyKeymap]), EditorView.lineWrapping, syntaxHighlighting(defaultHighlightStyle, { fallback: true }), oneDark,
            ...(/\.json$/i.test(path) ? [json()] : []),
            EditorView.updateListener.of((u) => { if (u.docChanged && !programmatic) edited = true; })],
        }),
      });
      const setResult = (text: string) => {
        programmatic = true;
        try { result.dispatch({ changes: { from: 0, to: result.state.doc.length, insert: text } }); } finally { programmatic = false; }
        edited = false;
      };

      const list = h("div.merge-conflicts");
      const status = h("small.muted");
      const complete = h("button.merge-complete", { title: "Writes the result and stages the file" }, "Complete Merge") as HTMLButtonElement;
      const unresolved = () => model.conflicts.filter((c) => !choices.has(c.id)).length;
      const updateStatus = () => {
        const n = unresolved();
        status.textContent = model.conflicts.length
          ? `  ${model.conflicts.length} conflict${model.conflicts.length === 1 ? "" : "s"}, ${n} left · ${model.kind === "json" ? "merged by entry" : "merged by lines"}`
          : `  no conflicts · ${model.kind === "json" ? "merged by entry" : "merged by lines"}`;
      };
      const choose = async (c: Conflict, choice: Choice) => {
        if (edited) {
          const a = await w3.window.showWarning("The Result was edited by hand. Taking this choice rebuilds it from the choices and drops those edits.", "Rebuild", "Cancel");
          if (a !== "Rebuild") return;
        }
        choices.set(c.id, choice);
        setResult(model.render(choices));
        draw();
      };
      const text = (s: string) => h("pre.merge-text", {}, s === "" ? "(nothing)" : s.length > 1500 ? `${s.slice(0, 1500)}…` : s);
      const draw = () => {
        updateStatus();
        list.replaceChildren(...model.conflicts.map((c) => {
          const taken = choices.get(c.id);
          return h(`div.merge-conflict${taken ? ".merge-resolved" : ""}`, { "data-conflict": String(c.id) },
            h("div.merge-conflict-head", {}, h("code", {}, c.label), h("small.muted", {}, taken ? `  ${CHOICES.find((x) => x.choice === taken)!.label}` : "  unresolved"),
              h("span.diff-actions", {}, ...CHOICES.filter((x) => x.choice !== "both" || model.canBoth).map((x) =>
                h(`button.${x.cls}${taken === x.choice ? ".active" : ""}`, { title: x.title, onclick: () => void choose(c, x.choice).catch(d.failed) }, x.label)))),
            h("div.merge-conflict-body", {}, h("div", {}, h("small.muted", {}, "Incoming"), text(c.theirs)), h("div", {}, h("small.muted", {}, "Current"), text(c.ours))));
        }));
      };

      const doComplete = async () => {
        if (completing) return;
        completing = true;
        complete.disabled = true;
        try {
          if (!edited && unresolved()) {
            const a = await w3.window.showWarning(`${unresolved()} conflict${unresolved() === 1 ? " is" : "s are"} not resolved: the Result holds what the common ancestor had there. Complete the merge anyway?`, "Complete", "Cancel");
            if (a !== "Complete") return;
          }
          const out = result.state.doc.toString();
          if (path.endsWith(".json")) {
            try { JSON.parse(out); } catch (e) {
              const a = await w3.window.showWarning(`The Result is not valid JSON (${String((e as Error).message)}). Complete the merge anyway?`, "Complete", "Cancel");
              if (a !== "Complete") return;
            }
          }
          // The file's own editors would show the markers git wrote: they go first.
          await w3.editors.close(path);
          await writeTextFile(w3.workspace, path, out);
          await d.git("add", "--", path);
          await w3.workspace.refresh();
          await d.refresh();
          void w3.window.showInfo(`${path} is merged and staged.`);
          await w3.editors.close(doc.path);
        } finally {
          completing = false;
          complete.disabled = false;
        }
      };
      complete.onclick = () => void doComplete().catch(d.failed);
      head.append(status, h("span.diff-actions", {}, h("button", { title: "Opens the file as it is in the working copy (with git's markers)", onclick: () => w3.editors.open(path).catch(d.failed) }, "Open File"), complete));
      draw();
      el.replaceChildren(head, h("div.merge-labels", {}, h("span", {}, "Incoming (merged branch)"), h("span", {}, "Current (this branch)")), sides, list, h("div.merge-labels", {}, h("span", {}, "Result")), resultBox);
      return {
        focus: () => result.focus(),
        dispose: () => { view.destroy(); result.destroy(); },
      };
    },
  });
}
