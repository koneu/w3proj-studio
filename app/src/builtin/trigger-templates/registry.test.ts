// The extension API's registration point for templates (service w3.triggers: registerTemplate, templates, insertTemplate):
// the built-in extension and a test extension register through the same call; both show up, a taken id is refused, and
// disposing takes a template out again.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionContext, W3Api } from "../../extensions/api";
import { TRIGGERS_SERVICE, type TriggersService } from "../../extensions/services";
import { TemplateRegistry, templateForms, type TemplateForm, type TriggerTemplate } from "../../lib/triggers/templates";
import { activate } from "./index";
import { BUILTIN_TEMPLATES } from "./templates";

/** The trigger service as far as templates go: the editor's own registry class, and a map in `language` open in an editor that can change. */
class Registry {
  readonly inner = new TemplateRegistry();
  open = true;
  registerTemplate(t: TriggerTemplate) { return this.inner.register(t); }
  templates() { return this.inner.all(); }
  templateForms = (t: TriggerTemplate): TemplateForm[] => (this.open ? templateForms(t, "jass") : []);
  async insertTemplate(id: string, form: TemplateForm) {
    if (!this.inner.get(id)) throw new Error(`There's no trigger template ${id}.`);
    if (!this.open) throw new Error("Open the Trigger Editor on a map whose triggers can be changed first.");
    return [`${id}/${form}`];
  }
}

/** The part of the API the extension uses. */
function fakeApi(registry: Registry, picked: { items: string[] }) {
  const commands = new Map<string, (...a: unknown[]) => unknown>();
  const w3 = {
    services: { get: async (id: string) => { assert.equal(id, TRIGGERS_SERVICE); return registry as unknown as TriggersService; } },
    commands: { register: (id: string, fn: (...a: unknown[]) => unknown) => { commands.set(id, fn); return { dispose() { commands.delete(id); } }; }, execute: async () => undefined },
    workspace: { project: () => ({ root: "x" }) },
    window: {
      quickPick: async (items: { label: string; description?: string }[]) => { picked.items = items.map((i) => `${i.label} | ${i.description}`); return undefined; },
      showInfo: async () => undefined,
    },
  } as unknown as W3Api;
  return { w3, commands };
}

test("the built-ins and a test extension's template register through the same call and are listed together", async () => {
  const registry = new Registry();
  registry.open = false;
  const subscriptions: { dispose(): void }[] = [];
  const picked = { items: [] as string[] };
  const { w3, commands } = fakeApi(registry, picked);
  await activate(w3, { subscriptions } as unknown as ExtensionContext);
  assert.deepEqual(registry.templates().map((t) => t.id), BUILTIN_TEMPLATES.map((t) => t.id));
  // A test extension: only the service, as any extension gets it.
  const mine = registry.registerTemplate({ id: "test.ext.hello", title: "Hello From An Extension", script: { name: "Hello", jass: ({ ident }) => `function InitTrig_${ident} takes nothing returns nothing\nendfunction\n` } });
  assert.ok(registry.templates().some((t) => t.id === "test.ext.hello"));
  assert.throws(() => registry.registerTemplate({ id: "test.ext.hello", title: "Again", script: { name: "x", jass: "" } }), /already a trigger template/);
  assert.throws(() => registry.registerTemplate({ id: "test.ext.none", title: "Nothing" }), /neither a GUI nor a script form/);
  // Without an open editor there are no forms and nothing is inserted.
  assert.deepEqual(registry.templateForms(registry.templates()[0]), []);
  await assert.rejects(() => registry.insertTemplate("test.ext.hello", "script"), /Open the Trigger Editor/);
  await assert.rejects(() => registry.insertTemplate("test.ext.nothing", "script"), /no trigger template/);
  // The command's quick pick: the extension's template is in the list beside the built-ins.
  registry.open = true;
  await commands.get("w3.triggers.insertTemplate")!();
  assert.ok(picked.items.some((l) => l.startsWith("Hello From An Extension | Script")), picked.items.join("\n"));
  assert.ok(picked.items.some((l) => l.startsWith("Unit Takes Damage | GUI trigger")), picked.items.join("\n"));
  assert.equal(picked.items.length, registry.templates().flatMap((t) => registry.templateForms(t)).length);
  // Disposed, it's gone and its id is free.
  mine.dispose();
  assert.ok(!registry.templates().some((t) => t.id === "test.ext.hello"));
  registry.registerTemplate({ id: "test.ext.hello", title: "Back", script: { name: "x", jass: "" } });
  subscriptions.forEach((s) => s.dispose());
  assert.equal(registry.templates().filter((t) => BUILTIN_TEMPLATES.some((b) => b.id === t.id)).length, 0);
});
