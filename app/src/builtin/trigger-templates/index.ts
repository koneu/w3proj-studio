// Trigger Templates: "Triggers: Insert Template…" shows the registered templates in a quick pick and inserts the chosen
// one through the Trigger Editor (service w3.triggers: insertTemplate), as one undo step. The built-in templates are
// registered with the same registerTemplate call other extensions use.

import type { ExtensionContext, QuickPickItem, W3Api } from "../../extensions/api";
import { TRIGGERS_SERVICE, type TemplateForm, type TriggersService } from "../../extensions/services";
import { BUILTIN_TEMPLATES } from "./templates";

const FORM_WORDS: Record<TemplateForm, string> = { gui: "GUI trigger", script: "Script" };

export async function activate(w3: W3Api, ctx: ExtensionContext) {
  const triggers = await w3.services.get<TriggersService>(TRIGGERS_SERVICE);
  for (const t of BUILTIN_TEMPLATES) ctx.subscriptions.push(triggers.registerTemplate(t));
  ctx.subscriptions.push(w3.commands.register("w3.triggers.insertTemplate", async (arg?: unknown) => {
    if (!w3.workspace.project()) throw new Error("Open or import a project first.");
    await w3.commands.execute("w3.triggers.open");
    // Called with { id, form } (a script, a test): no question.
    const given = arg as { id?: unknown; form?: unknown } | undefined;
    let pick: { id: string; form: TemplateForm } | undefined;
    if (given && typeof given.id === "string" && (given.form === "gui" || given.form === "script")) pick = { id: given.id, form: given.form };
    else {
      const items: QuickPickItem<{ id: string; form: TemplateForm }>[] = triggers.templates().flatMap((t) => triggers.templateForms(t).map((form) => ({
        label: t.title, description: FORM_WORDS[form], detail: t.description, value: { id: t.id, form },
      })));
      if (!items.length) throw new Error("There are no trigger templates for this map.");
      pick = (await w3.window.quickPick(items, { placeholder: "Insert a trigger template" }))?.value;
    }
    if (!pick) return;
    const names = await triggers.insertTemplate(pick.id, pick.form);
    void w3.window.showInfo(`Inserted ${names.join(", ")}.`);
    return names;
  }));
}
