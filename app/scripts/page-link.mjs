// A line into the app's page that outlives the page's process, for the checks that crash it: WebDriver deletes its session
// with the first crash ("session deleted because of page crash"), and tauri-driver can't attach to a running app. An
// extension in the run's own settings folder asks a server here (127.0.0.1, which the app's CSP lets in) for expressions
// to run, and sends back what they give. A page loads it at its start, so it is there from the next load on.

import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { timedCall } from "./cdp.mjs";

/** The extension's code: runs in the page, one expression after the other. Needs the test build's CSP (eval). */
const extensionSource = (url) => `export function activate() {
  (async () => {
    for (;;) {
      const r = await fetch(${JSON.stringify(url)}).catch(() => null);
      if (!r || !r.ok) { await new Promise((ok) => setTimeout(ok, 200)); continue; }
      const { id, expression } = await r.json();
      const answer = await Promise.resolve().then(() => (0, eval)(expression)).then((v) => ({ id, v }), (e) => ({ id, thrown: String(e?.message ?? e) }));
      await fetch(${JSON.stringify(url)}, { method: "POST", body: JSON.stringify(answer) }).catch(() => {});
    }
  })();
}
`;

/** Puts the extension into the settings folder `configDir` and starts the server. Returns { evaluate, close }: `evaluate`
 *  as the page's of webdriver.mjs, answered by the next page that loads (or the one that has). */
export async function linkPage(configDir) {
  const path = `/${randomUUID()}`;
  const queue = [], calls = new Map();
  let asking = null, next = 0;
  const hand = () => {
    if (!asking || !queue.length) return;
    asking.end(JSON.stringify(queue.shift()));
    asking = null;
  };
  const server = createServer((req, res) => {
    res.setHeader("access-control-allow-origin", "*");
    if (req.url !== path) { res.statusCode = 404; res.end(); return; }
    if (req.method === "GET") {
      asking = res;
      // A page that died while it waited takes no expression with it.
      res.on("close", () => { if (asking === res) asking = null; });
      hand();
      return;
    }
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (d) => { body += d; });
    req.on("end", () => {
      res.end();
      const { id, v, thrown } = JSON.parse(body);
      const call = calls.get(id);
      calls.delete(id);
      if (thrown !== undefined) call?.no(new Error(`in the page: ${thrown}`));
      else call?.ok(v);
    });
  });
  await new Promise((ok, no) => { server.once("error", no); server.listen(0, "127.0.0.1", ok); });
  const folder = join(configDir, "extensions", "page-link");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "extension.json"), JSON.stringify({ id: "smoke.pageLink", name: "Page Link", version: "1.0.0", main: "main.js", activationEvents: ["*"] }));
  writeFileSync(join(folder, "main.js"), extensionSource(`http://127.0.0.1:${server.address().port}${path}`));
  return {
    evaluate(expression, { timeout = 60000 } = {}) {
      const id = ++next;
      const call = new Promise((ok, no) => calls.set(id, { ok, no }));
      queue.push({ id, expression });
      hand();
      return timedCall(call, timeout, expression);
    },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
