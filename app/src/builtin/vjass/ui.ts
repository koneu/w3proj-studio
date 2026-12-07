// The trigger editor's vJASS kind: its panel (the check button, the errors outside the text, the code editor). The DOM part of
// the vJASS extension (core.ts is what the CLI's host activates).

import type { HostElement } from "../../extensions/domtypes";
import { JASS_ENV_SERVICE, PROBLEMS_SERVICE, type CodeEditorService, type JassEnvService, type ProblemsService, type TriggerEditorHandle } from "../../extensions/services";
import type { Disposable } from "../../extensions/api";
import type { TriggerItem } from "../../lib/triggers/wtg";
import { mapJassOf } from "../../lib/jass/env";
import { ident } from "../../lib/script/jass";
import { h } from "../../workbench/dom";
import { type OutsideError } from "./check";
import { UntrustedDirectiveError } from "./directives";
import { LiveSlow } from "./live";
import { vjassSymbols } from "./symbols";
import { checkVjassSyntax } from "./syntax";
import { otherTexts, type VjassUiState } from "./core";

export function renderVjass(el: HostElement, t: TriggerItem, ed: TriggerEditorHandle, code: CodeEditorService | null, s: VjassUiState): void | (Disposable & { flush(): void }) {
  const { w3, exe, checkText } = s;
  const status = h("span.muted.vjass-check-status");
  // The errors outside this text: a row each, a click opens the file at the line.
  const outsideList = h("div.vjass-check-outside");
  const showOutside = (errors: OutsideError[]) => {
    outsideList.replaceChildren(...errors.map((e) => h("button.vjass-check-row", {
      title: e.path ? `Open ${e.path}${e.line ? ` at line ${e.line}` : ""}` : `In ${e.where}: nothing to open`, disabled: !e.path,
      onclick: () => { if (e.path) void w3.commands.execute("w3.text.revealLine", e.path, e.line ?? 1); },
    }, `${e.path ? `${e.path}${e.line ? `:${e.line}` : ""}` : e.where}: ${e.message}${e.code ? ` (at: ${e.code})` : ""}`)));
  };
  /** The Problems view's entries of this run replace those of the last. */
  const publish = (errors: OutsideError[]) => {
    const had = s.outside().errors.length > 0;
    s.setOutside({ root: w3.workspace.project()?.root ?? null, errors });
    if (had || errors.length) void w3.services.get<ProblemsService>(PROBLEMS_SERVICE).then((p) => p.run()).catch(() => {});
  };
  /** The run going (the button's or the idle one), and whether it is the button's. */
  let checking: Promise<void> | null = null, buttonRun = false;
  /** Drops the answer of the idle run going (set with the code editor). */
  let cancelLive = () => {};
  /** Commits what the code editor still holds back while typing pauses: the check is of the text as shown. */
  let flush = () => {};
  /** Marks the lines in the code editor (nothing with the plain textarea). */
  let setProblems = (_: { line: number; message: string }[]) => {};
  /** The last fast check's findings, kept when JassHelper's marks replace them. */
  let fastMarks: { line: number; message: string }[] = [];
  /** Runs the check and shows it: the button's, and the idle run's (`live`: quiet when it can't run, dropped when typed on). */
  const runCheck = async (live?: { text: string; stale: () => boolean }) => {
    // One at a time: a second run's answer could come before the first's. The idle run gives way to any run going;
    // the button's waits for an idle run going (its answer dropped), not for another press of the button.
    if (live ? checking || buttonRun : buttonRun) return;
    if (!live) {
      buttonRun = true;
      if (checking) status.textContent = "Compiling…";
      while (checking) { cancelLive(); await checking; }
    }
    let ended = () => {};
    checking = new Promise<void>((done) => { ended = done; });
    try {
      if (live) {
        // Off where JassHelper isn't there (no game, no jasshelper.exe): nothing to say about it.
        if (!(await w3.backend.invoke<boolean>("fs_exists", { path: exe() }))) return;
      } else { flush(); showOutside([]); }
      // The text as checked: after the flush (a click on the button commits what is typed only now).
      const text = ed.customText(t);
      status.textContent = live ? "Live check: compiling…" : "Compiling…";
      const r = await checkText(ed, t);
      // Dropped: the status line is left to the button's run waiting for this one.
      if (live && (live.stale() || ed.customText(t) !== live.text)) { if (!buttonRun) status.textContent = ""; return; }
      status.textContent = live ? `Live check: ${r.status}` : r.status;
      showOutside(r.outside);
      publish(r.outside);
      // Lines of an older text would mark the wrong ones.
      if (ed.customText(t) !== text) status.textContent += " (The text has changed since.)";
      else setProblems([...r.problems, ...fastMarks.filter((f) => !r.problems.some((p) => p.line === f.line))]);
    } catch (e) {
      // A script refused in a folder that isn't trusted is said in the status line by the live check too: it would
      // otherwise never run without a word. Any other failure is the button's to tell.
      if (live) { if (!buttonRun) status.textContent = e instanceof UntrustedDirectiveError && !live.stale() ? `Live check: ${e.message}` : ""; return; }
      status.textContent = e instanceof Error ? e.message : String(e); setProblems([]); publish([]);
    } finally {
      checking = null;
      if (!live) buttonRun = false;
      ended();
    }
  };
  const checkBtn = h("button.vjass-check", {
    title: "Compiles the map's script with this text in it, with JassHelper: the Trigger Editor's other texts and triggers as they are now (unsaved changes too), "
      + "and the globals the saved map makes (gg_ variables of placed objects, regions, cameras and sounds; udg_ variables). "
      + "Errors are told by this text's own lines; errors elsewhere in the map's script are named with where they are. "
      + "A text that is switched off is checked as if it were on. Nothing is written. "
      + "The same check runs by itself when typing has paused (setting vjass.liveCheck); the structure of the text is checked at every pause.",
    onclick: () => { void runCheck(); },
  }, "Check with JassHelper");
  el.append(h("div.trig-section", {}, "vJASS"));
  const hint = h("p.muted.trig-hint", {}, t.type === 32
    ? `Copied into the "Custom Script Code" section of war3map.j; JassHelper compiles the map's script when it is generated.`
    : "Copied into war3map.j; JassHelper compiles the map's script when it is generated.");
  if (!code) {
    const area = h("textarea.trig-code-edit", {
      spellcheck: false, readOnly: !ed.editable, rows: 24, value: ed.customText(t) ?? "",
      // Also called by the host before a save (TriggerKind.render's flush): nothing when the text is unchanged.
      onchange: () => { if (area.value !== (ed.customText(t) ?? "")) ed.edit("Edit script", () => ed.setCustomText(t, area.value)); },
    });
    el.append(area, h("div.trig-gui-toolbar", {}, checkBtn, status), outsideList, hint);
    return;
  }
  const box = h("div.trig-code");
  el.append(box, h("div.trig-gui-toolbar", {}, checkBtn, status), outsideList, hint);
  // Completion from the map script as it would be generated now (the libraries' functions from the last JassHelper output).
  const map = mapJassOf(async () => (await w3.services.get<JassEnvService>(JASS_ENV_SERVICE)).map());
  // The idle run (live.ts): off by the setting, in a read-only editor and where JassHelper isn't there (runCheck).
  const live = new LiveSlow({
    idleMs: () => Math.max(1, w3.settings.get<number>("vjass.liveCheckDelay") || 3) * 1000,
    ready: () => !checking && !buttonRun,
    retryMs: 500,
    run: async (text, stale) => { if (w3.settings.get<boolean>("vjass.liveCheck") !== false && ed.editable) await runCheck({ text, stale }); },
  });
  const editor = code.create(box, {
    value: ed.customText(t) ?? "", language: "jass", readOnly: !ed.editable,
    // The structure of the text, at every pause in typing (syntax.ts); a text that is switched off isn't in the map's script.
    check: (text) => {
      const found = t.enabled === false ? [] : checkVjassSyntax(text);
      fastMarks = found.map((d) => ({ line: d.line, message: d.message }));
      return found.map((d) => ({ from: d.from, to: d.to, message: d.message, severity: d.severity }));
    },
    // The text's own declarations from the vJASS scanner; other texts' as they are now (saved or not,
    // libraries' public ones as Library_Name); the rest from the game and the map.
    symbols: async (text) => [...vjassSymbols(text), ...otherTexts(ed, t), ...(await map.symbols("").catch(() => []))],
    openLocation: (loc) => { if (loc.startsWith("trigger:")) ed.openTrigger(`gg_trg_${ident(loc.slice(8))}`); },
    onChange: (v) => { ed.edit("Edit script", () => ed.setCustomText(t, v), { keepView: true }); live.typed(v); },
  });
  flush = () => editor.flush();
  setProblems = (p) => editor.setProblems(p);
  cancelLive = () => live.cancel();
  return { dispose: () => { live.dispose(); editor.dispose(); }, flush: () => editor.flush() };
}
