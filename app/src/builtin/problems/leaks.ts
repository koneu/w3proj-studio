// Handles that triggers make and never remove (a point from "Position of unit", a unit group, a player group, a special
// effect): the Problems check "leaks". GUI triggers (lib/triggers/leaks.ts, with a quick fix that stores the handle in a
// variable and removes it after the line) and script text (lib/script/leaks.ts: custom script triggers, the header).
// Information, not a warning: a leak is a cost over time, not a mistake. [checks] disable = ["leaks"] in w3proj.toml
// (the Problems view's "Switch this check off") turns it off.

import type { W3Api } from "../../extensions/api";
import { MCP_EDITS_SERVICE, type McpEditsService, type Problem, type ProblemCheck } from "../../extensions/services";
import { gameJassEnv } from "../../lib/jass/env";
import { orNullIfMissing } from "../../lib/oserror";
import { scriptLeaks, type ScriptLeak } from "../../lib/script/leaks";
import { fixGuiLeak, guiLeaks } from "../../lib/triggers/leaks";
import { lineLabel } from "../../lib/triggers/validate";
import { textTriggers } from "../../lib/triggers/wtg";
import { TRIGGERS_ROOT } from "../../lib/triggers/project";
import { capped, triggerTexts } from "./checks";
import type { RunScope } from "./runscope";

const TYPE_WORDS: Record<string, string> = { location: "point", group: "unit group", force: "player group", effect: "special effect", lightning: "lightning", timer: "timer" };

const scriptSentence = (l: ScriptLeak) => {
  const what = TYPE_WORDS[l.type] ?? l.type;
  const how = l.how === "local" ? `kept in ${l.variable} and never removed` : l.how === "dropped" ? "dropped without being removed" : "used without being removed";
  return `${l.fn}: ${what} made by ${l.made} is ${how}; ${l.remove} would remove it`;
};

/** The quick fix of a GUI line: the project's edit log takes it as one step (Undo Last AI Edit, Ctrl+Z in the editors). */
async function fixLine(w3: W3Api, scope: () => RunScope, root: string | undefined, id: number, path: number[], title: string): Promise<void> {
  const data = await scope().triggerData();
  const edits = await w3.services.get<McpEditsService>(MCP_EDITS_SERVICE);
  await edits.edit(title, async () => {
    // The project this was found in: never another's files.
    if (w3.workspace.project()?.root !== root) throw new Error(`${title}: the project changed meanwhile; nothing was changed.`);
    const layout = await w3.workspace.readTriggers();
    if (!layout) throw new Error("This project keeps its triggers raw, or has none, so they can't be edited here.");
    const file = structuredClone(layout.file);
    fixGuiLeak(file, data, { id, path }, layout.language === "lua");
    const plan = await w3.workspace.planTriggers({ file, custom: structuredClone(layout.custom), stored: layout.stored });
    return [...plan.write, ...plan.delete.map((p) => ({ path: p, text: null }))];
  });
}

export function leakChecks(w3: W3Api, scope: () => RunScope): ProblemCheck[] {
  return [{
    id: "leaks",
    title: "Leaked handles",
    async run() {
      const s = scope();
      const read = await s.triggersAndTexts().catch(() => null);
      if (!read) return [];
      const root = w3.workspace.project()?.root;
      const data = await s.triggerData();
      let info: { scriptType?: number } | null;
      try { info = await orNullIfMissing(s.doc<{ scriptType?: number }>("map/war3map.w3i.json")); } catch { info = null; }
      const lua = (read.layout?.language ?? (info?.scriptType === 1 ? "lua" : "jass")) === "lua";
      const out: Problem[] = [];
      // GUI lines.
      for (const l of guiLeaks(read.file, data)) {
        const t = l.trigger;
        const typeName = (ty: string) => TYPE_WORDS[ty] ?? ty;
        const message = l.effect
          ? `${lineLabel(t, l.path)}: ${l.effect.displayName} makes a special effect that this trigger never destroys; "Destroy Special Effect" with the last created one would`
          : `${lineLabel(t, l.path)}: ${l.line}: ${l.calls.map((c) => `${c.displayName} makes a ${typeName(c.type)}`).join(", ")} and nothing removes it; ${[...new Set(l.calls.map((c) => c.remove))].join(" / ")} would`;
        const fix = l.fixable && read.layout ? [{
          label: "Store and remove",
          title: `Stores the ${l.calls.map((c) => TYPE_WORDS[c.type] ?? c.type).join(" and ")} in a variable (made if it isn't there) before the line, uses the variable in it, and removes it with a Custom Script line after it. One undo step`,
          run: () => fixLine(w3, scope, root, t.id, l.path, `Remove leaked ${l.calls.map((c) => TYPE_WORDS[c.type] ?? c.type).join(" and ")} in ${t.name}`),
        }] : undefined;
        out.push({
          severity: "info", message, location: t.name, about: `${t.name}:${l.path.join(".")}`,
          reveal: { command: "w3.triggers.reveal", args: [t.name, { id: t.id, path: l.path }] },
          ...(fix ? { fixes: fix } : {}),
        });
      }
      // Script text: the file's own line where the text is a file, else the trigger.
      const env = await gameJassEnv((p) => w3.game.readText(p)).catch(() => null);
      if (env) {
        const isGame = (n: string) => env.functions.has(n);
        const inFolders = w3.workspace.files().some((f) => f.path.toLowerCase() === TRIGGERS_ROOT) && read.layout;
        if (inFolders && read.layout) {
          for (const t of await triggerTexts(w3, read.layout)) {
            for (const l of scriptLeaks(t.text, lua || /\.lua$/i.test(t.path), isGame)) {
              out.push({ severity: "info", message: `line ${l.line}: ${scriptSentence(l)}`, location: `${t.path}:${l.line}`, about: `${t.path}:${l.fn}:${l.made}:${l.variable ?? ""}`, reveal: { command: "w3.text.revealAt", args: [t.path, l.offset] } });
            }
          }
        } else if (read.custom) {
          const header = read.custom.header;
          if (header) for (const l of scriptLeaks(header, lua, isGame)) out.push({ severity: "info", message: `line ${l.line}: ${scriptSentence(l)}`, location: `custom script header:${l.line}`, about: `header:${l.fn}:${l.made}:${l.variable ?? ""}` });
          textTriggers(read.file).forEach((t, i) => {
            const text = read.custom!.texts[i];
            if (!text || !t.enabled || t.isComment || !t.isCustom) return;
            for (const l of scriptLeaks(text, lua, isGame)) {
              out.push({ severity: "info", message: `line ${l.line}: ${scriptSentence(l)}`, location: `${t.name}:${l.line}`, about: `${t.name}:${l.fn}:${l.made}:${l.variable ?? ""}`, reveal: { command: "w3.triggers.reveal", args: [t.name, { id: t.id }] } });
            }
          });
        }
      }
      return capped(out, "leaked handles");
    },
  }];
}
