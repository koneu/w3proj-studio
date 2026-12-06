// The Problems list's view: the DOM part of the Problems extension (core.ts is what the CLI's host activates).

import type { HostElement } from "../../extensions/domtypes";
import type { Problem } from "../../extensions/services";
import { copyButton, h } from "../../workbench/dom";
import { countProblems, describeCounts } from "../../lib/problemcount";
import { modeLine } from "./mode";
import { MELEE_SETTING_HELP, MELEE_SETTINGS, disabledIds } from "./checkconfig";
import { BONUS_QUEST_LIBRARY, aboutOf, questLibraryOffered, withIgnored, withoutIgnored } from "./ignore";
import type { ProblemsViewState } from "./core";

export function renderProblems(el: HostElement, s: ProblemsViewState): void {
  const { w3, running, ran, groups, ignore, ignoreBad, ignoredCount, showIgnored, ranMode, configBad, config, folded, fixing, service, run, all, visible, hidden, setMeleeSetting, disableCheck, changeIgnore } = s;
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
}
