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

test("extensions that depend on each other (a loop) end with an error, not a hang", async () => {
  const { host, ext } = hostWith([{ id: "a", extensionDependencies: ["b"] }, { id: "b", extensionDependencies: ["a"] }, { id: "self", extensionDependencies: ["self"] }], {});
  const done = Promise.all([host.activate(ext("a")), host.activate(ext("self"))]).then(() => "ended");
  const hung = new Promise((r) => setTimeout(() => r("hung"), 2000).unref());
  assert.equal(await Promise.race([done, hung]), "ended");
  assert.equal(ext("a").active, false);
  assert.equal(ext("self").active, false);
  assert.match(ext("a").error ?? "", /requires b/, "a says why it didn't start");
  assert.match(ext("self").error ?? "", /requires self/, "self says why it didn't start");
  // Control: a dependency without a loop starts first, then its dependent.
  const plain = hostWith([{ id: "c", extensionDependencies: ["d"] }, { id: "d" }], {});
  await plain.host.activate(plain.ext("c"));
  assert.ok(plain.ext("c").active && plain.ext("d").active);
});

test("an extension dependency loop behind an async dependency ends with an error, not a deadlock", async () => {
  const { host, ext } = hostWith(
    [{ id: "a", extensionDependencies: ["ok", "b"] }, { id: "ok" }, { id: "b", extensionDependencies: ["a"] }],
    { ok: { async activate() { await new Promise((r) => setTimeout(r, 10)); } } },
  );
  const done = host.activate(ext("a")).then(() => host.activate(ext("b"))).then(() => "ended");
  const hung = new Promise((r) => setTimeout(() => r("hung"), 2000).unref());
  assert.equal(await Promise.race([done, hung]), "ended");
  assert.equal(ext("a").active, false);
  assert.equal(ext("ok").active, true);
  assert.match(ext("a").error ?? "", /requires b/);
  assert.match(ext("b").error ?? "", /dependency cycle/);
});

test("control: an extension that activates keeps what it registered", async () => {
  const { host, registered, ext } = hostWith([{ id: "fine" }], { fine: { activate(w3) { w3.commands.register("fine.cmd", () => {}); } } });
  await host.activate(ext("fine"));
  assert.equal(ext("fine").active, true);
  assert.deepEqual([...registered], ["fine.cmd"]);
});

test("extensions that depend on each other, both started by one event, end with an error, not a hang", async () => {
  // b waits for a while a still waits for slow; a then comes to b.
  const { host, ext } = hostWith(
    [{ id: "a", extensionDependencies: ["slow", "b"], activationEvents: ["go"] }, { id: "slow" }, { id: "b", extensionDependencies: ["a"], activationEvents: ["go"] }, { id: "user", extensionDependencies: ["a"], activationEvents: ["go"] }],
    { slow: { async activate() { await new Promise((r) => setTimeout(r, 10)); } } },
  );
  const hung = new Promise((r) => setTimeout(() => r("hung"), 2000).unref());
  assert.equal(await Promise.race([host.fire("go").then(() => "ended"), hung]), "ended");
  assert.match(ext("a").error ?? "", /requires b.*dependency cycle/);
  assert.match(ext("b").error ?? "", /requires a/);
  assert.match(ext("user").error ?? "", /requires a, which failed/);
  assert.equal(ext("slow").active, true);
});

test("an extension whose extension.json can't be used is listed as failed, with why, and never starts", async () => {
  const lines: string[] = [];
  let contributed = 0;
  const host = new ExtensionHost({} as W3Api, () => { contributed++; return []; }, (l) => lines.push(l));
  host.addExternal([{ dir: "/ext/bad", source: "user", manifest: { id: "bad", name: "bad", version: "" }, main_source: null, error: "extension.json isn't valid JSON: line 3" }]);
  const [e] = host.extensions;
  assert.match(e.error ?? "", /line 3/);
  assert.ok(lines.some((l) => l.includes("/ext/bad") && l.includes("line 3")), lines.join("\n"));
  assert.equal(contributed, 0);
  await host.activate(e);
  assert.equal(e.active, false);
  await host.disable(e);
  await host.enable(e);
  assert.match(e.error ?? "", /line 3/, "still broken after disabling and enabling");
});
