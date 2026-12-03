// Activating extensions: one whose activate() fails leaves nothing it registered on the way (its commands, views,
// providers), as one disabled does.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionManifest, ExtensionModule, W3Api } from "./api";
import { ExtensionHost } from "./host";

/** A host over an API whose only part is command registration, and the commands registered now. */
function hostWith(manifests: Partial<ExtensionManifest>[], modules: Record<string, ExtensionModule>) {
  const registered = new Set<string>();
  const api = { commands: { register: (id: string) => { registered.add(id); return { dispose: () => { registered.delete(id); } }; } } } as unknown as W3Api;
  const host = new ExtensionHost(api, () => [], () => {});
  host.addExternal(manifests.map((m) => ({ dir: `/ext/${m.id}`, source: "user" as const, manifest: { name: m.id, version: "1.0.0", ...m } as ExtensionManifest, main_source: null })));
  for (const e of host.extensions) e.load = async () => modules[e.manifest.id] ?? { activate() {} };
  const ext = (id: string) => host.extensions.find((e) => e.manifest.id === id)!;
  return { host, registered, ext };
}

test("an extension whose activate() fails halfway leaves none of what it registered", async () => {
  const { host, registered, ext } = hostWith([{ id: "half" }], {
    half: { activate(w3) { w3.commands.register("half.cmd", () => {}); throw new Error("broken"); } },
  });
  await host.activate(ext("half"));
  assert.match(ext("half").error ?? "", /broken/);
  assert.equal(ext("half").active, false);
  assert.deepEqual([...registered], [], "half.cmd was unregistered");
});

test("control: an extension that activates keeps what it registered", async () => {
  const { host, registered, ext } = hostWith([{ id: "fine" }], { fine: { activate(w3) { w3.commands.register("fine.cmd", () => {}); } } });
  await host.activate(ext("fine"));
  assert.equal(ext("fine").active, true);
  assert.deepEqual([...registered], ["fine.cmd"]);
});
