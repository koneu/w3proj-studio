import assert from "node:assert/strict";
import { test } from "node:test";
import { detectWebviewCrash, isCrashError, isTimeoutError, runWithCrashRecovery } from "./smoke-crash.mjs";

test("isCrashError recognizes dead webview / driver errors and ignores normal failures", () => {
  assert.equal(isCrashError(new Error("the app ended: its process 123 is gone")), true);
  assert.equal(isCrashError(new Error("WebDriver /execute/async: invalid session id")), true);
  assert.equal(isCrashError(new Error("WebDriver /execute/async: target window already closed")), true);
  assert.equal(isCrashError(new Error("the connection to the page closed")), true);
  assert.equal(isCrashError(new Error("fetch failed")), true);
  assert.equal(isCrashError(new Error("in the page: expected 3, got 2")), false);
  assert.equal(isCrashError(new Error("timed out waiting for terrain")), false);
});

test("detectWebviewCrash uses exited(), crash errors, and probe after failure, ignoring live timeouts", async () => {
  assert.equal(await detectWebviewCrash({ exited: () => 0, probe: async () => 1 }), "app exited (0)");
  assert.equal(
    await detectWebviewCrash({ error: new Error("WebDriver /screenshot: no such window"), exited: () => null, probe: async () => 1 }),
    "WebDriver /screenshot: no such window",
  );
  // Timeout error while app is still running must NOT be misclassified as a crash (sequential WebDriver session may still be busy).
  let probedOnTimeout = false;
  assert.equal(isTimeoutError(new Error("page call timed out after 60 s")), true);
  assert.equal(
    await detectWebviewCrash({
      error: new Error("page call timed out after 60 s"),
      exited: () => null,
      probe: async () => { probedOnTimeout = true; throw new Error("page call timed out after 5 s"); },
    }),
    null,
  );
  assert.equal(probedOnTimeout, false, "must not probe on timeout while exited() === null");
  assert.equal(
    await detectWebviewCrash({
      error: new Error("the app wasn't settled after 60 s"),
      exited: () => null,
      probe: async () => { throw new Error("page call timed out after 5 s"); },
    }),
    null,
  );
  // Caught timeout into `found` where probe also times out while app is still alive -> NOT a crash.
  assert.equal(
    await detectWebviewCrash({
      foundAdded: true,
      exited: () => null,
      probe: async () => { throw new Error("page call timed out after 5 s"); },
    }),
    null,
  );
  // Check caught crash into `found` -> probe fails with connection/session error -> dead webview.
  assert.match(
    (await detectWebviewCrash({
      foundAdded: true,
      exited: () => null,
      probe: async () => { throw new Error("ECONNREFUSED"); },
    })) ?? "",
    /webview probe failed: ECONNREFUSED/,
  );
  // Normal assertion error with a healthy probe -> NOT a crash.
  assert.equal(
    await detectWebviewCrash({
      error: new Error("height tools: wrong value"),
      exited: () => null,
      probe: async () => 1,
    }),
    null,
  );
});

test("runWithCrashRecovery restarts once, discards aborted found errors, and reruns only the crashed check", async () => {
  const ran = [];
  const after = [];
  const logs = [];
  let pageId = 1;
  let dead = false;
  let crashOnFirstB = true;
  const page = () => ({
    id: pageId,
    evaluate: async (expr) => {
      if (dead) throw new Error("WebDriver /execute/async: invalid session id");
      return expr === "1" ? 1 : null;
    },
  });
  let curPage = page();
  const found = [];
  const checks = [
    { name: "checkA", label: "check A" },
    { name: "checkB", label: "check B" },
    { name: "checkC", label: "check C" },
  ];
  const out = await runWithCrashRecovery({
    checks,
    getState: () => ({ page: curPage, exited: () => null }),
    runOne: async (item, p) => {
      ran.push(`${item.name}@${p.id}`);
      if (item.name === "checkB" && crashOnFirstB) {
        crashOnFirstB = false;
        dead = true;
        // Simulate a check that catches a WebDriver error into `found` before exiting.
        found.push("check B: WebDriver /execute/async: invalid session id");
        return null;
      }
      return item.name;
    },
    afterOne: async (item, p) => { after.push(`${item.name}@${p.id}`); },
    restart: async (item) => {
      logs.push(`restarted:${item.name}`);
      pageId++;
      dead = false;
      curPage = page();
    },
    found,
    log: (m) => logs.push(m),
  });
  assert.equal(out.crashed, false);
  assert.equal(out.restarts, 1);
  assert.deepEqual(ran, ["checkA@1", "checkB@1", "checkB@2", "checkC@2"]);
  assert.deepEqual(after, ["checkA@1", "checkB@2", "checkC@2"]);
  assert.deepEqual(found, [], "aborted crash error from checkB@1 must be discarded");
  assert.equal(out.results.get("checkB"), "checkB");
  assert.ok(logs.some((l) => l.includes('webview crash during "check B"') && l.includes("restarting (1/2)")));
});

test("runWithCrashRecovery does not restart on a normal non-crash failure or timeout", async () => {
  const ran = [];
  let restarts = 0;
  const found = ["earlier error"];
  const noted = [];
  const out = await runWithCrashRecovery({
    checks: [
      { name: "bad", label: "bad check" },
      { name: "slow", label: "slow check" },
      { name: "next", label: "next check" },
    ],
    getState: () => ({ page: { evaluate: async () => 1 }, exited: () => null }),
    runOne: async (item) => {
      ran.push(item.name);
      if (item.name === "bad") throw new Error("wrong output");
      if (item.name === "slow") throw new Error("page call timed out after 60 s");
      return "ok";
    },
    afterOne: async (item, _p, before) => { noted.push([item.name, found.length - before]); },
    restart: async () => { restarts++; },
    found,
    log: () => {},
  });
  assert.equal(out.crashed, false);
  assert.equal(restarts, 0);
  assert.deepEqual(ran, ["bad", "slow", "next"]);
  assert.deepEqual(found, ["earlier error", "bad check: wrong output", "slow check: page call timed out after 60 s"]);
  assert.deepEqual(noted, [["bad", 1], ["slow", 1], ["next", 0]]);
});

test("runWithCrashRecovery caps per-check retries and total restarts", async () => {
  // 1. Deterministic crash in one check: retries at most once (maxCheckRetries = 1), then fails.
  const ranDet = [];
  const foundDet = [];
  const notedDet = [];
  let restartsDet = 0;
  const resDet = await runWithCrashRecovery({
    checks: [
      { name: "segv", label: "segv check" },
      { name: "after", label: "after check" },
    ],
    getState: () => ({ page: { evaluate: async () => { throw new Error("the app ended"); } }, exited: () => "the app ended" }),
    runOne: async (item) => {
      ranDet.push(item.name);
      throw new Error("the app ended");
    },
    noteFailure: (item, count) => notedDet.push([item.name, count]),
    restart: async () => { restartsDet++; },
    found: foundDet,
    maxRestarts: 2,
    maxCheckRetries: 1,
    log: () => {},
  });
  assert.equal(resDet.crashed, true);
  assert.equal(restartsDet, 1);
  assert.deepEqual(ranDet, ["segv", "segv"]);
  assert.deepEqual(foundDet, ["segv check: the app ended"]);
  assert.deepEqual(notedDet, [["segv", 1]]);

  // 2. Multiple crashing checks hit maxRestarts = 2 and stop on the third crash.
  const ranCap = [];
  const foundCap = [];
  let restartsCap = 0;
  const crashedOnce = new Set();
  const resCap = await runWithCrashRecovery({
    checks: [
      { name: "c1", label: "c1" },
      { name: "c2", label: "c2" },
      { name: "c3", label: "c3" },
      { name: "c4", label: "c4" },
    ],
    getState: () => ({ page: { evaluate: async () => 1 }, exited: () => null }),
    runOne: async (item) => {
      ranCap.push(item.name);
      if (!crashedOnce.has(item.name)) {
        crashedOnce.add(item.name);
        throw new Error("WebKitWebProcess SIGSEGV");
      }
      return "ok";
    },
    restart: async () => { restartsCap++; },
    found: foundCap,
    maxRestarts: 2,
    maxCheckRetries: 1,
    log: () => {},
  });
  assert.equal(resCap.crashed, true);
  assert.equal(restartsCap, 2);
  assert.deepEqual(ranCap, ["c1", "c1", "c2", "c2", "c3"]);
  assert.deepEqual(foundCap, ["c3: WebKitWebProcess SIGSEGV"]);
});
