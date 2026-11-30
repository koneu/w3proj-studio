// Crash detection and bounded restart-and-retry for app-smoke.mjs (WebKitWebProcess SIGSEGV / WebView2 exit).

const CRASH_PATTERNS = [
  /\bthe app ended\b/i,
  /\bthe connection to the page (?:is )?(?:closed|failed)\b/i,
  /\b(?:invalid session id|no such window|target window already closed|tab crashed|webview crashed|process crashed|WebKitWebProcess|SIGSEGV|ECONNREFUSED|ECONNRESET|EPIPE|socket hang up|fetch failed)\b/i,
];

const TIMEOUT_PATTERNS = [
  /\bpage call timed out\b/i,
  /\bwasn't settled after\b/i,
  /\btimed out waiting for\b/i,
];

export function errorMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

/** True when `err` indicates the webview / WebDriver / DevTools session died rather than an ordinary test failure. */
export function isCrashError(err) {
  if (!err) return false;
  const msg = errorMessage(err);
  return CRASH_PATTERNS.some((re) => re.test(msg));
}

/** True when `err` is a page-call / settle timeout (on sequential Linux WebDriver an aborted call still holds the session). */
export function isTimeoutError(err) {
  if (!err) return false;
  return TIMEOUT_PATTERNS.some((re) => re.test(errorMessage(err)));
}

/**
 * Returns a short crash reason string when the app or webview died, or null when the page is still alive.
 * `probe` is run when `error` was thrown (except timeouts while `exited()` is null) or `foundAdded` is true.
 */
export async function detectWebviewCrash({ error = null, foundAdded = false, exited = () => null, probe }) {
  const exit = exited?.() ?? null;
  if (exit !== null) return `app exited (${exit})`;
  if (error && isCrashError(error)) return errorMessage(error);
  if (error && isTimeoutError(error)) return null;
  if (error || foundAdded) {
    try {
      await probe();
    } catch (probeErr) {
      const after = exited?.() ?? null;
      if (after !== null) return `app exited (${after})`;
      if (isTimeoutError(probeErr)) return null;
      return `webview probe failed: ${errorMessage(probeErr)}`;
    }
    const after = exited?.() ?? null;
    if (after !== null) return `app exited (${after})`;
  }
  return null;
}

/**
 * Runs `checks` sequentially on the active page, restarting the app once per crashing check (up to `maxRestarts`
 * total restarts for the run) when `detectWebviewCrash` reports a dead webview. Discards `found` entries added
 * during the aborted attempt before retrying only that check.
 */
export async function runWithCrashRecovery({
  checks,
  runOne,
  afterOne,
  noteFailure,
  getState,
  restart,
  found,
  maxRestarts = 2,
  maxCheckRetries = 1,
  probeTimeoutMs = 5000,
  log = console.error,
}) {
  let restarts = 0;
  const results = new Map();
  for (const item of checks) {
    let retries = 0;
    for (;;) {
      const before = found.length;
      const { page, exited } = getState();
      let threw = null;
      let got = null;
      try {
        got = await runOne(item, page);
      } catch (e) {
        threw = e;
      }
      const crash = await detectWebviewCrash({
        error: threw,
        foundAdded: found.length > before,
        exited,
        probe: () => page.evaluate("1", { timeout: probeTimeoutMs }),
      });
      if (crash) {
        if (retries < maxCheckRetries && restarts < maxRestarts) {
          retries++;
          restarts++;
          found.length = before;
          log(`webview crash during "${item.label}" (${crash}); stopping crashed app and restarting (${restarts}/${maxRestarts}) to retry "${item.label}"`);
          await restart(item, crash);
          continue;
        }
        log(`webview crash during "${item.label}" (${crash}); restart cap reached (check retries ${retries}/${maxCheckRetries}, run restarts ${restarts}/${maxRestarts})`);
        if (found.length === before) found.push(`${item.label}: ${threw ? errorMessage(threw) : crash}`);
        noteFailure?.(item, found.length - before);
        return { results, crashed: true, restarts };
      }
      if (threw) found.push(`${item.label}: ${errorMessage(threw)}`);
      await afterOne?.(item, page, before);
      results.set(item.name, got);
      break;
    }
  }
  return { results, crashed: false, restarts };
}
