// Problems: checks of the open project, like a compiler's errors and warnings
// (service "w3.problems"). Extensions register checks; the built-in ones look at
// the map script, file paths in object data, imported models' textures, placed
// objects and the import list. The side bar lists the result by check (click
// jumps to the place), the status bar shows the counts, and packing runs the
// checks first (map-project).

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { PROBLEMS_SERVICE, type CheckedGroup, type GraphicsMode, type Problem, type ProblemCheck, type ProblemsService } from "../../extensions/services";
import { graphicsModeOf, modeLine } from "./mode";
import { copyButton, h } from "../../workbench/dom";
import { builtinChecks } from "./checks";
import { MANIFEST_FILE, MELEE_SETTING_HELP, MELEE_SETTINGS, MINIMAL_MANIFEST, addDisabled, setMelee, type MeleeSetting, applySeverity, disabledIds, isDisabled, meleeToolRefusal, noChecksConfig, readChecksConfig, type ChecksConfig } from "./checkconfig";
import { BONUS_QUEST_LIBRARY, aboutOf, emptyIgnore, IGNORE_FILE, isIgnored, parseIgnore, questLibraryOffered, serializeIgnore, withIgnored, withoutIgnored, type IgnoreFile } from "./ignore";
import { deleteInvalid } from "./invalid";
import { mapChecks } from "./mapchecks";
import { resultsStale } from "./projectkey";
import { RunScope } from "./runscope";
import { isFilesProject, noMapSentence } from "../../lib/projectkind";
import { AutoRun } from "./autorun";
import { countProblems, describeCounts } from "../../lib/problemcount";

/** Quiet time after the last save before the checks run again by themselves. */
const AUTO_RUN_DELAY_MS = 1500;

interface Group { check: ProblemCheck; problems: Problem[]; error?: string }

export function activate(w3: W3Api, ctx: ExtensionContext) {
  const checks: ProblemCheck[] = [];
  let groups: Group[] = [];
  /** The project root the results are for. */
  let ranFor: string | null = null;
  let ran = false;
  /** The graphics mode of the last run, as shown in the view's header. */
  let ranMode: GraphicsMode = "hd";
  /** The run going on: `root` is the project it checks, `adopted` whether its results became the
   *  shown ones (not when the project was closed or changed meanwhile). */
  let running: Promise<{ root: string | null; adopted: boolean; problems: Problem[]; ignored: number; ignoreError: string | null; checks: CheckedGroup[]; disabled?: string[]; configError?: string | null }> | null = null;
  /** What the checks of the running run share; outside a run, nothing is shared. */
  let scope = new RunScope(w3, false);
  const folded = new Set<string>();
  /** Fixes going on (check, problem, fix label), until the run after them is over: their button reads "Renumber…" and
   *  takes no second click. A fix can wait a while for work before it (Check Trigger Tree's wait for the map script,
   *  which JassHelper compiles for a vJASS map: seconds through Proton), and the row stays until the run after it. */
  const fixing = new Set<string>();
  /** The project's ignore (.w3proj/problems-ignore.json) as the last run read it; `ignoreBad` says why a file that
   *  is there can't be used (then nothing is hidden, and nothing is written over it). */
  let ignore: IgnoreFile = emptyIgnore();
  let ignoreBad: string | null = null;
  let showIgnored = false;
  /** The project's [checks] (w3proj.toml) as the last run read it: checks it switched off, and why it can't be used. */
  let config: ChecksConfig = noChecksConfig();
  let configBad: string | null = null;
  /** Writes of the ignore file, one after the other. */
  let ignoreWrites: Promise<unknown> = Promise.resolve();
  const status = w3.statusBar.add({ id: "w3.problems.status", text: "", command: "w3.problems.show", align: "right", priority: 60 });
  ctx.subscriptions.push(status);

  const hidden = (g: Group, p: Problem) => !ignoreBad && isIgnored(ignore, g.check.id, aboutOf(p));
  const visible = (g: Group) => g.problems.filter((p) => !hidden(g, p));
  const all = () => groups.flatMap(visible);
  const ignoredCount = () => groups.reduce((n, g) => n + g.problems.length - visible(g).length, 0);
  /** Whether the file is there is asked of the disk (the file list can lag): absent is empty, unreadable is not. */
  const readIgnore = async (): Promise<{ file: IgnoreFile; bad: string | null }> => {
    try {
      const there = await w3.backend.invoke<boolean>("fs_exists", { path: w3.workspace.resolve(IGNORE_FILE) });
      if (!there) return { file: emptyIgnore(), bad: null };
      return { file: parseIgnore(await w3.workspace.readText(IGNORE_FILE)), bad: null };
    } catch (e) { return { file: emptyIgnore(), bad: `${IGNORE_FILE} is there but can't be used: ${String(e instanceof Error ? e.message : e)}` }; }
  };
  const updateStatus = () => {
    if (!ran || !w3.workspace.project()) { status.text = ""; return; }
    const { errors, warnings, infos } = countProblems(all());
    status.text = `✕ ${errors}  ⚠ ${warnings}${infos ? `  ⓘ ${infos}` : ""}`;
    status.tooltip = "Problems of the project (click to show)";
  };

  const service: ProblemsService = {
    registerCheck(check) {
      checks.push(check);
      return { dispose: () => { const i = checks.indexOf(check); if (i >= 0) checks.splice(i, 1); } };
    },
    run() {
      return runCurrent().then((r) => r.problems);
    },
    runChecked() {
      return runCurrent().then((r) => ({ problems: r.problems, ignored: r.ignored, ignoreError: r.ignoreError, checks: r.checks, disabled: r.disabled ?? [], configError: r.configError ?? null }));
    },
    async meleeRefusal() {
      return meleeToolRefusal(await readChecksConfig(() => w3.workspace.readText(MANIFEST_FILE), () => w3.backend.invoke<boolean>("fs_exists", { path: w3.workspace.resolve(MANIFEST_FILE) })));
    },
    problems: all,
  };
  /** Starts a run, or joins the one going on (which may be for the project open when it started). */
  /** The run going on was started by itself (a save), not asked for: the view doesn't show "Checking…" for it. */
  let quietRun = false;
  /** What the view shows, as text: a run that finds the same leaves the view as it is (scroll, selection). */
  const shownKey = () => JSON.stringify([ran, ranFor, ranMode, ignoreBad, configBad, groups.map((g) => [g.check.id, g.error ?? null, g.problems.map((p) => [p.severity, p.message, p.location ?? null, p.about ?? null, (p.fixes ?? []).map((f) => f.label)])]), ignoredCount()]);
  const start = (quiet = false) => {
    // A files project has no map to check: no run starts (the view and the tools say why).
    const p = w3.workspace.project();
    if (p && isFilesProject(p)) return Promise.reject(new Error(noMapSentence(p.root, "check")));
    if (running && quietRun && !quiet) { quietRun = false; w3.views.refresh("w3.problems.list"); }
    if (!running) quietRun = quiet;
    const before = running ? null : shownKey();
    running ??= (async () => {
      const root = w3.workspace.project()?.root ?? null;
      if (!root) { groups = []; return { root, adopted: false, problems: [], ignored: 0, ignoreError: null, checks: [] }; }
      // The checks judge by the file list (an import whose file isn't there, files nothing lists): only once it has
      // every file. Right after an open each listed import would pass for missing, and a fix would drop it.
      await w3.workspace.filesReady();
      if (resultsStale(root, w3.workspace.project()?.root ?? null)) return { root, adopted: false, problems: [], ignored: 0, ignoreError: null, checks: [] };
      const result: Group[] = [];
      const mode = graphicsModeOf(w3.settings.get<string>("game.graphicsMode"));
      // What the built-in checks of this run share (each document read once); dropped when it ends.
      scope = new RunScope(w3);
      const loaded = await readIgnore();
      const cfg = await readChecksConfig(() => w3.workspace.readText(MANIFEST_FILE), () => w3.backend.invoke<boolean>("fs_exists", { path: w3.workspace.resolve(MANIFEST_FILE) }));
      // One failing check doesn't stop the others.
      for (const check of [...checks]) {
        if (isDisabled(cfg.config, check.id)) continue;
        // Each check's time, as a User Timing measure ("problems:<id>"): DevTools and the bench read it.
        const started = performance.now();
        try { result.push({ check, problems: (await check.run()).map((p) => ({ ...p, severity: applySeverity(cfg.config, check.id, p.severity) })) }); } catch (e) {
          result.push({ check, problems: [], error: String(e instanceof Error ? e.message : e) });
        }
        performance.measure(`problems:${check.id}`, { start: started, end: performance.now() });
      }
      // The project was closed or changed while the checks ran: these results are not its own.
      if (resultsStale(root, w3.workspace.project()?.root ?? null)) return { root, adopted: false, problems: [], ignored: 0, ignoreError: null, checks: [] };
      groups = result;
      ignore = loaded.file;
      ignoreBad = loaded.bad;
      config = cfg.config;
      configBad = cfg.error;
      ranFor = root;
      ranMode = mode;
      ran = true;
      updateStatus();
      const byCheck = groups.map((g): CheckedGroup => {
        const shown = visible(g);
        return { id: g.check.id, title: g.check.title, problems: shown, ignored: g.problems.length - shown.length, ...(g.error ? { error: g.error } : {}) };
      });
      return { root, adopted: true, problems: all(), ignored: ignoredCount(), ignoreError: ignoreBad, checks: byCheck, disabled: disabledIds(config), configError: configBad, graphicsMode: mode };
    })().finally(() => {
      // The run's documents aren't kept: the next run reads the files as they are then.
      scope = new RunScope(w3, false);
      // Redrawn once the run is over (its button shows "Checking…" while running).
      running = null;
      if (!quietRun || shownKey() !== before) w3.views.refresh("w3.problems.list");
      quietRun = false;
    });
    if (!quietRun) w3.views.refresh("w3.problems.list");
    return running;
  };
  /** A run for the project open now: the one going on may have been started for the project open
   *  before (its "nothing found" says nothing about this one, and Build would pack unchecked), so
   *  then a run of its own follows once that one is over. Its results are adopted only if the project
   *  stays open meanwhile. */
  /** A run that begins after this call: files changed just before it (a fix, a save) must be read by it. A run
   *  going on may have read them before, so the caller waits for it and a run of its own follows; callers meanwhile
   *  share that one. */
  let next: Promise<Awaited<ReturnType<typeof start>>> | null = null;
  const startAfter = (quiet = false) => {
    if (!running) return start(quiet);
    next ??= running.then(() => undefined, () => undefined).then(() => { next = null; return start(quiet); });
    return next;
  };
  const runCurrent = async () => {
    for (let tries = 0; ; tries++) {
      const root = w3.workspace.project()?.root ?? null;
      const r = await startAfter();
      if (r.root === root || tries >= 2) return r;
    }
  };
  // The list follows the project: a save, or files changed on disk, run the checks again after a quiet moment.
  // `problems.autoRun` turns it off. Only once a run was asked for (the view was used), and only for the project
  // those results are for.
  const auto = new AutoRun({
    delay: AUTO_RUN_DELAY_MS,
    enabled: () => w3.settings.get<boolean>("problems.autoRun") !== false && ran && !!w3.workspace.project() && !isFilesProject(w3.workspace.project()),
    run: () => startAfter(true).then(() => undefined),
  });
  const autoPath = (p: string) => !/^(build|\.w3proj|\.git)\//i.test(p.replace(/\\/g, "/"));
  ctx.subscriptions.push({ dispose: () => auto.dispose() });
  ctx.subscriptions.push(w3.workspace.onDidSave((p) => { if (autoPath(p)) auto.request(); }));
  ctx.subscriptions.push(w3.services.provide(PROBLEMS_SERVICE, service));
  ctx.subscriptions.push(w3.mcp.registerTool("list_problems", async () => {
    const root = w3.workspace.project()?.root ?? null;
    if (!root) throw new Error("No project is open in W3Proj Studio.");
    const r = await runCurrent();
    // Not this project's results (it was closed or changed during the run): no answer, rather than "none".
    if (!r.adopted || r.root !== root || resultsStale(root, w3.workspace.project()?.root ?? null)) {
      throw new Error("The project changed while it was being checked; ask again once it stays open.");
    }
    const nIgnored = ignoredCount();
    const found = r.problems.map(({ severity, message, location }) => ({ severity, message, location }));
    // A check that failed found nothing, which isn't "no problems": say so (groups are this run's).
    const failed = groups.filter((g) => g.error);
    // Ignored reports are counted, not listed: the project's owner put them aside on purpose.
    const aside = nIgnored ? [{ severity: "warning" as const, message: `${nIgnored} report${nIgnored === 1 ? " is" : "s are"} ignored by the project (${IGNORE_FILE}) and not listed; there is nothing to fix in them.`, location: "Ignored reports", ignored: nIgnored }] : [];
    return [...failed.map((g) => ({ severity: "error" as const, message: `The check failed: ${g.error}`, location: g.check.title })), ...found, ...aside];
  }));
  for (const c of [...builtinChecks(w3, () => scope), ...mapChecks(w3, () => scope)]) ctx.subscriptions.push(service.registerCheck(c));

  /** Changes the ignore file: `change` gets the file as it is when its turn comes (writes go one after the other),
   *  and the project must still be the one asked about. */
  const changeIgnore = (change: (f: IgnoreFile) => IgnoreFile) => {
    const root = w3.workspace.project()?.root ?? null;
    const job = ignoreWrites.catch(() => undefined).then(async () => {
      if (!root || resultsStale(root, w3.workspace.project()?.root ?? null) || resultsStale(ranFor, root)) return;
      if (ignoreBad) throw new Error(ignoreBad);
      const next = change(ignore);
      await w3.workspace.writeText(IGNORE_FILE, serializeIgnore(next));
      if (resultsStale(root, w3.workspace.project()?.root ?? null)) return;
      ignore = next;
      updateStatus();
      w3.views.refresh("w3.problems.list");
    });
    ignoreWrites = job;
    return job;
  };
  /** Switches a whole check off for the project: adds it to [checks] disable in w3proj.toml (comments kept), then
   *  checks again. A project without a w3proj.toml gets a minimal one (MINIMAL_MANIFEST); a [checks] it can't
   *  read is refused and nothing is written. */
  const disableCheck = async (id: string) => {
    const root = w3.workspace.project()?.root ?? null;
    if (!root) throw new Error("Open a project first.");
    const exists = await w3.backend.invoke<boolean>("fs_exists", { path: w3.workspace.resolve(MANIFEST_FILE) });
    let next: string;
    try { next = addDisabled(exists ? await w3.workspace.readText(MANIFEST_FILE) : MINIMAL_MANIFEST, id); } catch (e) { throw new Error(`${MANIFEST_FILE} can't be used for its [checks], so nothing was written: ${e instanceof Error ? e.message : String(e)}`); }
    if (resultsStale(root, w3.workspace.project()?.root ?? null)) return;
    await w3.workspace.writeText(MANIFEST_FILE, next);
    await service.run();
  };
  /** Sets [checks] melee in w3proj.toml (auto removes the line): whether the melee checks run: `w3proj check` follows the Melee flag in auto mode,
   *  an explicit check_melee runs unless "off" (MELEE_SETTING_HELP). Same guards as disableCheck. */
  const setMeleeSetting = async (value: MeleeSetting) => {
    if (!MELEE_SETTINGS.includes(value)) throw new Error(`melee: ${JSON.stringify(value)} isn't on, off or auto`);
    const root = w3.workspace.project()?.root ?? null;
    if (!root) throw new Error("Open a project first.");
    const exists = await w3.backend.invoke<boolean>("fs_exists", { path: w3.workspace.resolve(MANIFEST_FILE) });
    let next: string;
    try { next = setMelee(exists ? await w3.workspace.readText(MANIFEST_FILE) : MINIMAL_MANIFEST, value); } catch (e) { throw new Error(`${MANIFEST_FILE} can't be used for its [checks], so nothing was written: ${e instanceof Error ? e.message : String(e)}`); }
    if (resultsStale(root, w3.workspace.project()?.root ?? null)) return;
    if (exists && next === await w3.workspace.readText(MANIFEST_FILE)) return;
    if (!exists && value === "auto") return;
    await w3.workspace.writeText(MANIFEST_FILE, next);
    await service.run();
  };
  const run = (f: () => Promise<unknown>) => () => { f().catch((e) => w3.window.showError(String(e instanceof Error ? e.message : e))); };
  ctx.subscriptions.push(
    w3.commands.register("w3.problems.run", async () => { await w3.views.show("problems"); await service.run(); }),
    w3.commands.register("w3.problems.show", async () => { await w3.views.show("problems"); if (!ran) await service.run(); }),
    // Check Trigger Tree and Check Objects: the Problems run, shown with that check's group open; resolves with it.
    ...([["w3.problems.checkTriggerTree", "triggerFolders"], ["w3.problems.checkObjects", "objectFolders"]] as const).map(([command, check]) =>
      w3.commands.register(command, async () => {
        await w3.views.show("problems");
        const r = await service.runChecked();
        folded.delete(check);
        w3.views.refresh("w3.problems.list");
        return r.checks.find((c) => c.id === check) ?? null;
      })),
    w3.commands.register("w3.problems.deleteInvalid", async () => {
      if (await deleteInvalid(w3)) await service.run();
    }),
    w3.commands.register("w3.problems.disableCheck", (id: string) => disableCheck(id)),
    w3.commands.register("w3.problems.setMelee", (value: MeleeSetting) => setMeleeSetting(value)),
    w3.commands.register("w3.problems.toggleIgnored", () => { showIgnored = !showIgnored; w3.views.refresh("w3.problems.list"); }),
    w3.commands.register("w3.problems.open", async (path: string) => { await w3.editors.open(path); }),
    w3.workspace.onDidChange(() => {
      auto.request();
      // Another map or project: the found problems of the previous one must not show.
      if (ran && resultsStale(ranFor, w3.workspace.project()?.root ?? null)) {
        ran = false; groups = []; ranFor = null;
        w3.views.refresh("w3.problems.list");
      }
      updateStatus();
    }),
    w3.views.register("w3.problems.list", {
      render(el) {
        if (!w3.workspace.project()) { el.append(h("div.view-empty", {}, "Open a project to check it.")); return; }
        const total = all(), counted = countProblems(total);
        el.append(h("div.camp-side-actions", {},
          h("button", { disabled: !!running, onclick: run(() => service.run()) }, running ? "Checking…" : ran ? "Check again" : "Check now"),
          groups.some((g) => g.check.id === "placements" && g.problems.some((p) => / unknown object type /.test(p.message)))
            ? h("button", { title: "Removes placed objects whose type neither the game nor the map has. Start locations stay.", onclick: run(() => w3.commands.execute("w3.problems.deleteInvalid")) }, "Delete Invalid Objects…") : null,
          ran && !ignoreBad && questLibraryOffered(ignore, groups.flatMap((g) => visible(g).map((p) => ({ check: g.check.id, about: aboutOf(p) }))))
            ? h("button.problems-ignore-library", { title: "The Orc bonus chapters carry a quest library whose triggers nothing runs. Ignores these reports (here and in later runs); other triggers are still reported. Undo it from Show ignored.", onclick: run(() => changeIgnore((f) => ({ ...f, rules: [...f.rules, BONUS_QUEST_LIBRARY] }))) }, "Ignore the bonus campaign quest library") : null,
          ran && ignoredCount() ? h("button.problems-show-ignored", { title: "Lists the ignored reports too, each with an Un-ignore button", onclick: run(async () => { await w3.commands.execute("w3.problems.toggleIgnored"); }) }, `${showIgnored ? "Hide" : "Show"} ignored (${ignoredCount()})`) : null,
          h("span.muted.problems-summary", {}, ran ? (total.length ? ` ${describeCounts(counted)}` : " No problems found.") : "")));
        if (ran) el.append(h("div.muted.problems-mode", { title: "game.graphicsMode when the checks ran: some answers (models, textures) depend on it" }, modeLine(ranMode)));
        if (ran && configBad) el.append(h("div.view-empty.problems-failed", {}, `${configBad}. No check is switched off until it is fixed.`));
        else if (ran && disabledIds(config).length) el.append(h("div.view-empty.problems-disabled", { title: "Set in the [checks] section of w3proj.toml (disable = [...])" }, `Switched off by the project (w3proj.toml): ${disabledIds(config).join(", ")}`));
        if (ran && !configBad) el.append(h("div.problems-melee", { title: MELEE_SETTING_HELP },
          h("span.muted", {}, "Melee checks: "),
          ...MELEE_SETTINGS.map((m) => h(`button.problem-fix${config.melee === m ? ".active" : ""}`, { disabled: config.melee === m, onclick: run(() => setMeleeSetting(m)) }, m === "auto" ? "Auto (Melee flag)" : m === "on" ? "Always" : "Never"))));
        if (ran && ignoreBad) el.append(h("div.view-empty.problems-failed", {}, `${ignoreBad}. Nothing is hidden, and ignoring is off until it is fixed.`));
        if (!ran) {
          el.append(h("div.view-empty", {}, "Checks the map script, files used by object data, imported models' textures, placed objects and imports. Build runs them too."));
          return;
        }
        for (const g of groups) {
          const shown = showIgnored ? g.problems : visible(g);
          const n = visible(g).length;
          const fold = folded.has(g.check.id);
          el.append(h("div.camp-side-head.problems-head", { onclick: () => { if (fold) folded.delete(g.check.id); else folded.add(g.check.id); w3.views.refresh("w3.problems.list"); } },
            `${fold ? "▸" : "▾"} ${g.check.title}`, h("small", {}, g.error ? " (failed)" : ` ${n}`),
            !configBad ? h("button.problem-fix.problem-disable-check", {
              title: `Adds "${g.check.id}" to [checks] disable in w3proj.toml (created when the project has none): the check is no longer run for this project`,
              onclick: (e: MouseEvent) => { e.stopPropagation(); run(() => disableCheck(g.check.id))(); },
            }, "Disable this check for the project") : null));
          if (fold) continue;
          if (g.error) { el.append(h("div.view-empty.problems-failed", {}, `The check failed: ${g.error} `, copyButton(`${g.check.title}: the check failed: ${g.error}`))); continue; }
          if (!shown.length) { el.append(h("div.view-empty", {}, "OK")); continue; }
          const ignorable = (p: Problem) => !ignoreBad && !!(p.about || p.location);
          el.append(h("div.tree", {}, ...shown.map((p) => h(`div.problem-row.${p.severity}${p.reveal ? ".clickable" : ""}${hidden(g, p) ? ".ignored" : ""}`, {
            title: [p.message, p.location].filter(Boolean).join("\n"),
            onclick: p.reveal ? run(() => w3.commands.execute(p.reveal!.command, ...(p.reveal!.args ?? []))) : undefined,
          }, h("span.problem-icon", {}, p.severity === "error" ? "✕" : p.severity === "info" ? "ⓘ" : "⚠"),
            h("span.problem-text", {}, p.message, p.location ? h("small.muted", {}, ` ${p.location}`) : null,
              ...(p.fixes?.length ? [h("span.problem-fixes", {}, ...p.fixes.map((f) => {
                const key = `${g.check.id}\n${aboutOf(p)}\n${f.label}`, busy = fixing.has(key);
                return h(`button.problem-fix${busy ? ".busy" : ""}`, {
                  title: f.title ?? "", disabled: busy,
                  onclick: (e: MouseEvent) => {
                    e.stopPropagation();
                    if (fixing.has(key)) return;
                    fixing.add(key);
                    w3.views.refresh("w3.problems.list");
                    run(async () => {
                      try { await f.run(); await service.run(); } finally { fixing.delete(key); w3.views.refresh("w3.problems.list"); }
                    })();
                  },
                }, busy ? `${f.label}…` : f.label);
              }))] : []),
              hidden(g, p)
                ? h("span.problem-fixes", {}, h("button.problem-fix.problem-unignore", {
                  title: "Reports it again",
                  onclick: (e: MouseEvent) => { e.stopPropagation(); run(() => changeIgnore((f) => withoutIgnored(f, g.check.id, aboutOf(p), g.problems.map(aboutOf))))(); },
                }, "Un-ignore"))
                : ignorable(p) ? h("span.problem-fixes", {},
                  h("button.problem-fix.problem-ignore", {
                    title: "Stops reporting this (it is kept in the project's .w3proj/problems-ignore.json)",
                    onclick: (e: MouseEvent) => { e.stopPropagation(); run(() => changeIgnore((f) => withIgnored(f, g.check.id, [aboutOf(p)])))(); },
                  }, "Ignore"),
                  n > 1 ? h("button.problem-fix.problem-ignore-all", {
                    title: `Ignores all ${n} reports of "${g.check.title}" now listed`,
                    onclick: (e: MouseEvent) => { e.stopPropagation(); run(() => changeIgnore((f) => withIgnored(f, g.check.id, visible(g).filter(ignorable).map(aboutOf))))(); },
                  }, "Ignore all like this") : null) : null)))));
        }
      },
    }),
  );
}
