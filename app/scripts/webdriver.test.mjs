import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appAlive, findApp, thrownText, webProcesses } from "./webdriver.mjs";

const linux = { skip: process.platform !== "linux" && "reads /proc" };

test("thrownText keeps the message of an error whose stack has only frames (WebKit's)", () => {
  // An error thrown at an eval's top in WebKitGTK: its stack is "@"; we-compare reported just that on 2026-12-02.
  const webkit = new Error("expected skinIds false, got undefined");
  webkit.stack = "@";
  assert.equal(thrownText(webkit), "Error: expected skinIds false, got undefined\n@");
  const v8 = new Error("expected 9 starts, got 8");
  assert.equal(thrownText(v8), v8.stack, "a stack that holds the message is kept as it is");
  const bare = new TypeError("x is null");
  bare.stack = undefined;
  assert.equal(thrownText(bare), "TypeError: x is null");
  assert.equal(thrownText("plain"), "plain");
  // evaluateScript embeds the function's source: it must stand on its own.
  assert.equal(new Function(`return (${thrownText.toString()})`)()(webkit), thrownText(webkit));
});

test("findApp finds a process below a root by its executable and appAlive sees it end", linux, async () => {
  // sh (the root) starts sleep (the "app") as its child: the tree and the executable name it, no pattern.
  const root = spawn("sh", ["-c", "sleep 30; true"], { stdio: "ignore" });
  try {
    let found = null;
    const exe = realpathSync(await which("sleep"));
    for (let i = 0; i < 50 && !found; i++) { found = findApp(root.pid, exe); if (!found) await new Promise((r) => setTimeout(r, 100)); }
    assert.ok(found, "the child sleep was found below sh");
    assert.notEqual(found.pid, root.pid);
    assert.equal(findApp(root.pid, process.execPath), null, "another executable isn't there (control)");
    assert.equal(appAlive(found), true);
    process.kill(found.pid, "SIGKILL");
    await once(root, "exit");
    assert.equal(appAlive(found), false, "a killed process is gone");
  } finally {
    root.kill("SIGKILL");
  }
});

test("webProcesses names only the page processes below the given app, never another app's", linux, async () => {
  const dir = mkdtempSync(join(tmpdir(), "w3proj-webprocesses-"));
  const web = join(dir, "WebKitWebProcess");
  copyFileSync(realpathSync(await which("sleep")), web);
  // Two "apps", each with a page process and another child.
  const apps = [0, 1].map(() => spawn("sh", ["-c", `sleep 30 & "$0" 30 & echo $!; wait`, web], { stdio: ["ignore", "pipe", "ignore"], detached: true }));
  try {
    const pids = await Promise.all(apps.map(async (a) => Number(String((await once(a.stdout, "data"))[0]))));
    // The pid is there from the fork on, its executable only after the exec.
    for (let i = 0; i < 50 && !apps.every((a) => webProcesses(a.pid).length); i++) await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(apps.map((a) => webProcesses(a.pid)), pids.map((p) => [p]));
    process.kill(pids[0], "SIGKILL");
    for (let i = 0; i < 50 && webProcesses(apps[0].pid).length; i++) await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(apps.map((a) => webProcesses(a.pid)), [[], [pids[1]]], "a killed one is gone, the other app's isn't taken for it");
  } finally {
    for (const a of apps) try { process.kill(-a.pid, "SIGKILL"); } catch { /* gone */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

async function which(name) {
  const p = spawn("sh", ["-c", `command -v ${name}`], { stdio: ["ignore", "pipe", "ignore"] });
  let out = "";
  p.stdout.on("data", (d) => { out += d; });
  await once(p, "close");
  return out.trim();
}
