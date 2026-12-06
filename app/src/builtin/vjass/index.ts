// vJASS (JassHelper): a script language extension. Maps whose trigger texts are
// vJASS get their generated war3map.j compiled by JassHelper, the open-source
// compiler (zlib licence) that ships with the game. It is called, not copied:
// script-only mode in a temp folder, with the game's common.j and Blizzard.j,
// as the World Editor does on save. In the trigger editor it adds "vJASS Library"
// (New ▸, and how trigger texts with vJASS are shown).

import type { BackendCommand, ExtensionContext, W3Api } from "../../extensions/api";
import { CODE_EDITOR_SERVICE, PROBLEMS_SERVICE, SCRIPT_LANGUAGES_SERVICE, TRIGGERS_SERVICE, type CodeEditorService, type CodeSymbol, type Problem, type ProblemsService,
  JASS_ENV_SERVICE, type JassEnvService, type ScriptLanguagesService, type TriggerEditorHandle, type TriggersService } from "../../extensions/services";
import { hasFrontmatter } from "../../lib/triggers/textcheck";
import type { TriggerItem } from "../../lib/triggers/wtg";
import { mapJassOf } from "../../lib/jass/env";
import { commonJFor } from "../../lib/jass/owncommon";
import { readImported } from "../../lib/imports";
import { joinPath } from "../../lib/paths";
import { ident } from "../../lib/script/jass";
import { h } from "../../workbench/dom";
import { checkMessages, lineProblems, markTexts, outsideErrors, placeErrors, type MarkedTexts, type OutsideError } from "./check";
import { LiveSlow } from "./live";
import { jassHelperFlags, runJassHelper } from "./run";
import { jassHelperSwitches, readProjectMapExtra, type JassHelperSwitches } from "../../lib/formats/mapextra";
import { vjassExports, vjassSymbols } from "./symbols";
import { checkVjassSyntax } from "./syntax";

/** vJASS source: libraries, scopes, structs, modules, interfaces, textmacros, block comments
 *  (not in a // comment: "//****" banners are plain JASS), //! directives. */
const SOURCE = /^\s*(?:(?:private|public)\s+)?(?:library|scope|struct|module|interface|textmacro|endlibrary|endscope|endstruct)\b|^(?:(?!\/\/).)*\/\*|^\s*\/\/!/m;
/** vJASS keywords (completion). */
const KEYWORDS = ["library", "endlibrary", "scope", "endscope", "struct", "endstruct", "method", "endmethod", "module", "endmodule",
  "interface", "endinterface", "implement", "private", "public", "static", "stub", "operator", "thistype", "requires", "needs", "uses",
  "optional", "initializer", "delegate", "readonly", "extends", "array", "key", "hook", "textmacro", "endtextmacro", "runtextmacro",
  "allocate", "deallocate", "onInit", "onDestroy", "create", "destroy", "super", "defaults", "debug", "inject", "endinject", "zinc", "endzinc"];
/** A library name from an item name: JassHelper rejects underscores in library and scope names
 *  ("Untitled Script 001" → "UntitledScript001"). */
export function libraryName(name: string): string {
  const words = name.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1));
  const id = words.join("");
  return /^[A-Za-z]/.test(id) ? id : `Lib${id}`;
}
/** JassHelper's output ("//globals from <library>:", LIBRARY_<name> constants). */
const OUTPUT = /^\/\/globals from \w+:|^constant boolean LIBRARY_\w+\s*=\s*true/m;

/** Each trigger's exports, scanned again only when its text changed. */
const exportsCache = new WeakMap<TriggerItem, { text: string; name: string; symbols: CodeSymbol[] }>();
/** What the editor's other custom texts declare for the map (vjassExports). */
function otherTexts(ed: TriggerEditorHandle, self: TriggerItem): CodeSymbol[] {
  const out: CodeSymbol[] = [];
  for (const item of ed.file.items) {
    if (item === self || (item.type !== 8 && item.type !== 16 && item.type !== 32)) continue;
    const text = ed.customText(item);
    if (!text) continue;
    let hit = exportsCache.get(item);
    if (hit?.text !== text || hit.name !== item.name) exportsCache.set(item, hit = { text, name: item.name, symbols: vjassExports(text, `trigger:${item.name}`) });
    out.push(...hit.symbols);
  }
  return out;
}

export function activate(w3: W3Api, ctx: ExtensionContext) {
  const exe = () => w3.settings.get<string>("vjass.jassHelper")
    || joinPath(w3.settings.get<string>("game.installDir") ?? "C:\\Program Files (x86)\\Warcraft III", "_retail_/x86_64/JassHelper/jasshelper.exe");

  /** Runs JassHelper on a whole map script: its output, or what it wrote about its errors (logs/compileerrors.txt,
   *  and the script its failing step was reading). */
  const run = async (script: string, commonJ: string, blizzardJ: string, switches?: JassHelperSwitches): Promise<{ output: string } | { log: string; current: string | null; dir: string }> => {
    const path = exe();
    if (!(await w3.backend.invoke<boolean>("fs_exists", { path }))) {
      throw new Error(`JassHelper not found (${path}). Set "vjass.jassHelper" to jasshelper.exe.`);
    }
    const flags = jassHelperFlags(switches, { debug: w3.settings.get<boolean>("vjass.debug"), optimize: w3.settings.get<boolean>("vjass.optimize") });
    const seconds = w3.settings.get<number>("vjass.timeout");
    const idleMs = Math.max(5, typeof seconds === "number" && Number.isFinite(seconds) ? seconds : 60) * 1000;
    const io = { invoke: <T>(cmd: BackendCommand, args?: Record<string, unknown>) => w3.backend.invoke<T>(cmd, args), writeText: (p: string, t: string) => w3.workspace.writeText(p, t), readText: (p: string) => w3.workspace.readText(p) };
    return runJassHelper(io, path, script, commonJ, blizzardJ, flags, idleMs);
  };
  const compile = async (script: string, commonJ: string, blizzardJ: string, switches?: JassHelperSwitches): Promise<string> => {
    const r = await run(script, commonJ, blizzardJ, switches);
    if ("output" in r) return r.output;
    // The log starts with the script's file name and ends with a count; the errors are between.
    const lines = r.log.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^logs[\\/]/i.test(l) && !/^\d+$/.test(l));
    throw new Error(`JassHelper: ${lines.slice(0, 8).join(" · ")} (files in ${r.dir})`);
  };

  /** The errors of the last check that are outside the checked text: the Problems view lists them until the next check. */
  let lastOutside: { root: string | null; errors: OutsideError[] } = { root: null, errors: [] };
  const outsideProblem = (e: OutsideError): Problem => ({
    severity: "error", message: `${e.message}${e.code ? ` (at: ${e.code})` : ""}`, location: e.path ? `${e.path}${e.line ? `:${e.line}` : ""}` : e.where,
    about: `jasshelper:${e.path ?? e.where}`,
    ...(e.path ? { reveal: { command: "w3.text.revealLine", args: [e.path, e.line ?? 1] } } : {}),
  });
  void w3.services.get<ProblemsService>(PROBLEMS_SERVICE).then((p) => {
    ctx.subscriptions.push(p.registerCheck({
      id: "jasshelper", title: "JassHelper check",
      run: async () => (lastOutside.root === (w3.workspace.project()?.root ?? null) ? lastOutside.errors.map(outsideProblem) : []),
    }));
  }).catch(() => {});
  /** Each text's file in the project (map/triggers/…), as saved; null where there is none. */
  const textFiles = async (texts: MarkedTexts): Promise<(string | null)[]> => {
    const layout = await w3.workspace.readTriggers().catch(() => null);
    if (!layout) return texts.items.map(() => null);
    return texts.items.map((item) => {
      if (!item) return layout.headerFile;
      const i = layout.file.items.findIndex((x) => x.id === item.id && x.type === item.type && x.name === item.name);
      return i >= 0 ? layout.files[i] : null;
    });
  };
  /** The map's script generated from `texts` (markTexts: each text between marks) and run through JassHelper. */
  const runMarked = async (texts: MarkedTexts) => {
    const languages = await w3.services.get<ScriptLanguagesService>(SCRIPT_LANGUAGES_SERVICE);
    const [script, gameCommon, blizzardJ, mapCommon, extra] = await Promise.all([
      languages.source({ triggers: texts.triggers, custom: texts.custom }), w3.game.readText("Scripts\\common.j"), w3.game.readText("Scripts\\Blizzard.j"),
      readImported(w3, "Scripts\\common.j"), readProjectMapExtra((p) => w3.workspace.readText(p))]);
    // The map's own common.j instead of the game's where it is compatible, as when the script is generated (map-script).
    const common = commonJFor(gameCommon, mapCommon === null ? null : new TextDecoder().decode(mapCommon));
    // With the map's JassHelper switches, as its compile gets them.
    return { script, common, r: await run(script, common.text, blizzardJ, jassHelperSwitches(extra)) };
  };
  /** After a background compile of the generated script (map-script's regen): its errors, told as the check tells the
   *  ones outside the checked text (map/triggers/<file>:<line>), are the Problems view's until the next compile.
   *  A failed compile runs the saved texts once more with marks, to know whose lines the errors are. */
  const compiled = async (error: unknown): Promise<void> => {
    let errors: OutsideError[] = [];
    if (error !== null) {
      const said = error instanceof Error ? error.message : String(error);
      try {
        const layout = await w3.workspace.readTriggers();
        if (layout?.custom) {
          const nonce = Math.random().toString(36).slice(2);
          const texts = markTexts(layout.file, layout.custom, null, nonce);
          const { script, r } = await runMarked(texts);
          if (!("output" in r)) {
            const placed = placeErrors(r.log, script, r.current, nonce);
            const files = await textFiles(texts);
            const heads = new Map<string, number>();
            for (const f of new Set(files)) {
              if (f && placed.some((e) => e.text !== null && files[e.text] === f)) heads.set(f, await w3.workspace.readText(f).then((x) => (hasFrontmatter(x, /\.lua$/i.test(f)) ? 1 : 0)).catch(() => 0));
            }
            errors = outsideErrors(placed, texts, files, (f) => heads.get(f) ?? 0);
          }
        }
      } catch { /* the thrown message stands in */ }
      if (!errors.length) errors = [{ message: said, path: null, where: "the generated script" }];
    }
    const had = lastOutside.errors.length > 0;
    lastOutside = { root: w3.workspace.project()?.root ?? null, errors };
    if (had || errors.length) await w3.services.get<ProblemsService>(PROBLEMS_SERVICE).then((p) => p.run()).catch(() => {});
  };

  /** "Check with JassHelper": the map's script as it would be generated with the editor's triggers and texts as they
   *  are now, compiled, and what JassHelper says about it by the checked text's lines (check.ts). */
  const checkText = async (ed: TriggerEditorHandle, t: TriggerItem): Promise<{ status: string; problems: { line: number; message: string }[]; outside: OutsideError[] }> => {
    if (!ed.file.items.includes(t)) throw new Error("This trigger is no longer in the map.");
    const nonce = Math.random().toString(36).slice(2);
    const texts = markTexts(ed.file, ed.customFile(), t, nonce);
    const { script, r, common } = await runMarked(texts);
    const warn = common.warning ? ` · ${common.warning}` : "";
    if ("output" in r) return { status: `JassHelper: no errors (compiled in the map's script).${warn}`, problems: [], outside: [] };
    const errors = placeErrors(r.log, script, r.current, nonce);
    const { own, others } = checkMessages(errors, texts);
    const list = (lines: string[]) => `${lines.slice(0, 8).join(" · ")}${lines.length > 8 ? ` · and ${lines.length - 8} more` : ""}`;
    // Only this text's errors that have a line of their own are marked; the rest (other texts, the generated script) stay in the status line.
    const problems = lineProblems(errors, texts.own);
    const files = await textFiles(texts);
    const heads = new Map<string, number>();
    for (const f of new Set(files)) {
      if (f && errors.some((e) => e.text !== null && files[e.text] === f)) heads.set(f, await w3.workspace.readText(f).then((x) => (hasFrontmatter(x, /\.lua$/i.test(f)) ? 1 : 0)).catch(() => 0));
    }
    const outside = outsideErrors(errors, texts, files, (f) => heads.get(f) ?? 0);
    if (own.length) return { status: `JassHelper: ${list(own)}${others.length ? ` · Also outside this text: ${list(others)}` : ""}${warn}`, problems, outside };
    return { status: `JassHelper stopped at errors outside this text, before it was through with this one: ${list(others)} (files in ${r.dir})${warn}`, problems, outside };
  };

  void w3.services.get<ScriptLanguagesService>(SCRIPT_LANGUAGES_SERVICE).then((s) => {
    ctx.subscriptions.push(s.register({
      id: "vjass",
      title: "vJASS (JassHelper)",
      detect: ({ texts, script }) => texts.some((t) => SOURCE.test(t)) || OUTPUT.test(script),
      jassHelper: true,
      compile: ({ script, commonJ, blizzardJ, switches }) => compile(script, commonJ, blizzardJ, switches),
      compiled,
    }));
  });

  // vJASS keywords in code editors, for texts that use vJASS already (plain JASS isn't cluttered).
  // Files: .vj and .zn are vJASS; .j files are when their content is (not checked as plain JASS).
  void w3.services.get<CodeEditorService>(CODE_EDITOR_SERVICE).then((editors) => {
    ctx.subscriptions.push(editors.registerFileLanguage({
      id: "vjass", title: "vJASS", base: "jass", extensions: [".vj", ".zn"],
      detect: (path, text) => /\.j$/i.test(path) && SOURCE.test(text),
      symbols: vjassSymbols,
    }));
    ctx.subscriptions.push(editors.registerCompletion({
      languages: ["jass"],
      provide: ({ text, inString, inRawcode, prefix }) => (inString || inRawcode || prefix.length < 2 || !SOURCE.test(text) ? []
        : KEYWORDS.filter((k) => k.startsWith(prefix)).map((k) => ({ label: k, kind: "keyword" as const, detail: "vJASS" }))),
    }));
  }).catch(() => {});

  // The trigger editor's kind for vJASS texts: new ones are libraries (a script item in Reforged
  // files, else a custom text trigger without InitTrig), edited without the plain JASS checker.
  void Promise.all([w3.services.get<TriggersService>(TRIGGERS_SERVICE), w3.services.get<CodeEditorService>(CODE_EDITOR_SERVICE).catch(() => null)]).then(([triggers, code]) => {
    ctx.subscriptions.push(triggers.registerKind({
      id: "vjass",
      priority: 7,
      title: "vJASS Library",
      itemType: 32,
      available: (ed) => ed.language === "jass",
      matches: (t, ed) => ed.language === "jass" && (t.isCustom || t.type === 32) && SOURCE.test(ed.customText(t) ?? ""),
      init(t, ed) {
        t.isCustom = true;
        ed.setCustomText(t, `library ${libraryName(t.name)} initializer Init\r\n\r\n    private function Init takes nothing returns nothing\r\n    endfunction\r\n\r\nendlibrary\r\n`);
      },
      render(el, t, ed) {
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
          const had = lastOutside.errors.length > 0;
          lastOutside = { root: w3.workspace.project()?.root ?? null, errors };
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
            if (live) { if (!buttonRun) status.textContent = ""; return; }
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
      },
    }));
  }).catch(() => {});

  ctx.subscriptions.push(w3.commands.register("w3.vjass.check", async () => {
    const path = exe();
    const found = await w3.backend.invoke<boolean>("fs_exists", { path });
    if (found) void w3.window.showInfo(`JassHelper found: ${path}. Maps with vJASS are compiled with it when their script is generated.`);
    else void w3.window.showError(`JassHelper not found at ${path}. Set "vjass.jassHelper" in the settings.`);
  }));
}
