// The app's page over W3C WebDriver, for Linux: WebKitGTK has no DevTools Protocol, so the smoke tests
// reach it through tauri-driver → WebKitWebDriver, inside xvfb-run (a display of its own, no window on
// yours). The page it gives looks like cdp.mjs's `Page` to the tests: `evaluate`, `events` and `send` for
// the few DevTools commands they use (`Input.*`, `Page.captureScreenshot`, `Runtime.evaluate`), which are
// translated here. So `Hands`, `problems` and the checks themselves run unchanged on both systems.
//
// What differs from the DevTools page:
//   - Errors are caught by a hook in the page (smoke-hook.js), not reported by the browser. A debug build has it as
//     the page's first script (vite.config.ts), so errors from the first moments on, and after every reload, are
//     kept (what a reload cut off goes over in sessionStorage). An app built without it (W3_APP_BIN from before)
//     gets it at the first `evaluate`, and sees nothing earlier. Browser-level messages (a failed network load)
//     aren't seen at all.
//   - Text typing (`Input.insertText`) uses the page's own `insertText` editing command: no key events,
//     like DevTools.
//   - The app process is WebKitWebDriver's child, not ours: its end is found by watching its pid (found below the
//     driver's process tree, by its executable), and `evaluate` then fails at once with "the app ended".

import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sleep, timedCall, until } from "./cdp.mjs";

/** WebDriver's script timeout when a call has no limit of its own: DevTools' evaluate has none, and some checks wait
 *  minutes for the game's files. */
const NO_LIMIT_SCRIPT_TIMEOUT = 15 * 60 * 1000;

/** Is what Linux runs need there? Returns the missing tools' names. */
export function missingTools() {
  return ["xvfb-run", "tauri-driver", "WebKitWebDriver"].filter((t) => spawnSync("sh", ["-c", `command -v ${t}`]).status !== 0);
}

function freePort() {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

/** The state letter and start time of a process from /proc/<pid>/stat ("pid (name) S ppid ... starttime ..."), or null
 *  when it's gone. The start time tells a pid reused later from the process first seen. */
function procStat(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return { state: f[0], ppid: Number(f[1]), start: f[19] };
  } catch { return null; }
}

/** The pids of the processes below `root` in the process tree. */
export function processesBelow(root) {
  const children = new Map();
  for (const name of readdirSync("/proc")) {
    if (!/^[0-9]+$/.test(name)) continue;
    const s = procStat(name);
    if (s) children.set(Number(name), s.ppid);
  }
  const todo = [root], below = [];
  while (todo.length) {
    const p = todo.pop();
    for (const [pid, ppid] of children) if (ppid === p) { below.push(pid); todo.push(pid); }
  }
  return below;
}

/** The app's pid: the process below `root` (the xvfb-run that started tauri-driver, which started WebKitWebDriver, which
 *  started the app) whose executable is `exe`. Found by the process tree and the executable, never by a name pattern.
 *  Returns { pid, start } or null. */
export function findApp(root, exe) {
  const want = realpathSync(exe);
  for (const pid of processesBelow(root)) {
    try { if (readlinkSync(`/proc/${pid}/exe`) === want) return { pid, start: procStat(pid)?.start }; } catch { /* gone, or not ours to read */ }
  }
  return null;
}

/** The pids of the processes that run the page of the app `appPid` (WebKitGTK's WebKitWebProcess; one, none after it
 *  crashed): only ones below that app, never another app's. */
export function webProcesses(appPid) {
  return processesBelow(appPid).filter((pid) => {
    try { return basename(readlinkSync(`/proc/${pid}/exe`)) === "WebKitWebProcess" && procStat(pid)?.state !== "Z"; } catch { return false; }
  });
}

/** Is the process `app` ({ pid, start } from findApp) still there? A zombie (ended, not yet collected) is gone. */
export function appAlive(app) {
  const s = procStat(app.pid);
  return s !== null && s.start === app.start && s.state !== "Z";
}

/** The X display the app is on (xvfb-run's) as { DISPLAY, XAUTHORITY } from its environment, for a tool that acts on
 *  that display as a person would (xdrag.py: a real drag from another window); null when it can't be read. */
export function appDisplay(pid) {
  try {
    const env = Object.fromEntries(readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
    return env.DISPLAY ? { DISPLAY: env.DISPLAY, XAUTHORITY: env.XAUTHORITY ?? "" } : null;
  } catch { return null; }
}

// WebDriver's key codes (W3C WebDriver, "Keyboard actions").
const KEYS = {
  Enter: "", Escape: "", Tab: "", Backspace: "", Delete: "",
  ArrowLeft: "", ArrowUp: "", ArrowRight: "", ArrowDown: "",
  PageUp: "", PageDown: "", Home: "", End: "", Insert: "", " ": " ",
  F1: "", F2: "", F3: "", F4: "", F5: "", F6: "",
  F7: "", F8: "", F9: "", F10: "", F11: "", F12: "",
};
// DevTools' modifier bits, in the order they're pressed.
const MODIFIERS = [[2, ""], [8, ""], [1, ""], [4, ""]]; // Control, Shift, Alt, Meta

// The number pad, by its code: DevTools' key is what it types ("7", "+"), which WebDriver would take for the main
// keys. WebDriver's Numpad0…Numpad9 are U+E01A…U+E023, then Multiply, Add, Separator, Subtract, Decimal, Divide.
const NUMPAD = Object.fromEntries([
  ...Array.from({ length: 10 }, (_, i) => [`Numpad${i}`, 0xe01a + i]),
  ["NumpadMultiply", 0xe024], ["NumpadAdd", 0xe025], ["NumpadSubtract", 0xe027], ["NumpadDecimal", 0xe028], ["NumpadDivide", 0xe029],
].map(([code, c]) => [code, String.fromCharCode(c)]));

// A modifier pressed alone (WebDriver's Shift U+E008, Control U+E009, Alt U+E00A, Meta U+E03D).
const MODIFIER_KEYS = { Shift: String.fromCharCode(0xe008), Control: String.fromCharCode(0xe009), Alt: String.fromCharCode(0xe00a), Meta: String.fromCharCode(0xe03d) };

function keyValue(key, code) {
  if (code && NUMPAD[code]) return NUMPAD[code];
  if (KEYS[key]) return KEYS[key];
  if (MODIFIER_KEYS[key]) return MODIFIER_KEYS[key];
  if ([...key].length === 1) return key;
  throw new Error(`webdriver.mjs doesn't know the key "${key}": add it to KEYS`);
}

// Collects what the page reports as wrong, in the shape of DevTools' events, so cdp.mjs's `problems` reads it. The
// same text is the first script of a Linux debug build's page (vite.config.ts), where it sees the page from its start.
// Read when first needed: the unit tests bundle this file into a folder that has no smoke-hook.js beside it.
let hookText = null;
const hook = () => hookText ??= readFileSync(join(dirname(fileURLToPath(import.meta.url)), "smoke-hook.js"), "utf8");

/** What a value the page's code threw reads as (run in the page: evaluateScript embeds its source). WebKit's stack
 *  holds only the frames, not the message (an error thrown at an eval's top is "@"), so the message comes first. */
export function thrownText(e) {
  if (!(e instanceof Error)) return String(e);
  const head = String(e), stack = typeof e.stack === "string" ? e.stack : "";
  return !stack ? head : stack.includes(e.message) ? stack : `${head}\n${stack}`;
}

// Runs an expression (or statements, as DevTools' Runtime.evaluate takes them), awaits a promise it gives,
// and answers with JSON text, plus what the hook collected since the last call. A throw comes back as `thrown`: an
// `error` field is WebDriver's own failure (request() reads it so), and once took the page's text for one.
const evaluateScript = () => `const [expression, done] = arguments;
${hook()}
const drain = () => window.__w3smoke.splice(0);
const thrownText = ${thrownText.toString()};
Promise.resolve().then(() => (0, eval)(expression)).then(
  (v) => { let json; try { json = JSON.stringify({ v }); } catch { json = "{}"; } done({ json, log: drain() }); },
  (e) => done({ thrown: thrownText(e), log: drain() }));`;

export class WebDriverPage {
  events = [];
  /** As cdp.mjs's `Page.callTimeout`: the limit of an `evaluate` that gives none, in ms; 0: none. */
  callTimeout = 0;
  /** The session's script timeout as last set (launch sets it). */
  scriptTimeout = null;
  /** The wheel sources used so far (mouse). */
  wheels = 0;
  /** The app's X display, { DISPLAY, XAUTHORITY } (launch sets it; appDisplay). */
  display = null;
  constructor(base, session) {
    this.base = base;
    this.session = session;
    // app-smoke closes the DevTools socket when it's done; here that ends the session.
    this.ws = { close: () => { this.close().catch(() => {}); } };
    this.gone = new Promise((resolve) => { this.markGone = (message) => { this.goneMessage ??= message; resolve(this.goneMessage); }; });
  }

  /** Set once the app is known to have ended: what to say about it. */
  goneMessage = null;
  /** launch's check of the app process (true once it has ended); until then a call that fails is a WebDriver failure. */
  appCheck = null;

  /** The error to give for a failed call: "the app ended" when it did, else the call's own. */
  failure(e) {
    if (!this.goneMessage) this.appCheck?.();
    return this.goneMessage ? new Error(this.goneMessage) : e;
  }

  async request(method, path, body) {
    try {
      const r = await fetch(`${this.base}/session/${this.session}${path}`, {
        method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
      });
      const { value } = await r.json();
      if (!r.ok || value?.error) throw new Error(`WebDriver ${path}: ${value?.message ?? value?.error ?? r.status}`);
      return value;
    } catch (e) { throw this.failure(e); }
  }

  /** WebDriver runs a session's commands one after another: a call given up on here would hold up every later one
   *  until the driver's own script timeout, so that is set to just past the call's limit. */
  async setScriptTimeout(ms) {
    if (ms === this.scriptTimeout) return;
    await this.request("POST", "/timeouts", { script: ms });
    this.scriptTimeout = ms;
  }

  /** `timeout` (ms, 0: none) overrides `callTimeout` for this call. One timed out goes on in the page; its answer is dropped. */
  async evaluate(expression, { timeout = this.callTimeout } = {}) {
    await this.setScriptTimeout(timeout ? timeout + 5000 : NO_LIMIT_SCRIPT_TIMEOUT);
    const call = this.request("POST", "/execute/async", { script: evaluateScript(), args: [expression] });
    // The app ending while a call waits ends the wait too (WebDriver may answer late, or never).
    const ended = this.gone.then((m) => { throw new Error(m); });
    const r = await Promise.race([timedCall(call, timeout, expression), ended]).catch((e) => {
      if (e.message.startsWith("page call timed out")) { call.catch(() => {}); throw e; }
      if (e.message === this.goneMessage) { call.catch(() => {}); throw e; }
      // A WebDriver-level failure doesn't say which call it was; the start of the expression does.
      throw new Error(`${e.message}, evaluating: ${expression.replace(/\s+/g, " ").slice(0, 160)}`);
    });
    this.events.push(...(r.log ?? []));
    if (r.thrown !== undefined) throw new Error(`in the page: ${r.thrown}`);
    return JSON.parse(r.json).v;
  }

  actions(actions) { return this.request("POST", "/actions", { actions }); }

  key(type, params) {
    const value = keyValue(params.key, params.code);
    const mods = MODIFIERS.filter(([bit]) => (params.modifiers ?? 0) & bit).map(([, v]) => v);
    const steps = type === "keyDown"
      ? [...mods.map((v) => ({ type: "keyDown", value: v })), { type: "keyDown", value }]
      : [{ type: "keyUp", value }, ...mods.reverse().map((v) => ({ type: "keyUp", value: v }))];
    return this.actions([{ type: "key", id: "keyboard", actions: steps }]);
  }

  mouse(params) {
    if (params.type === "mouseWheel") {
      const scroll = { type: "scroll", origin: "viewport", x: Math.round(params.x), y: Math.round(params.y), deltaX: Math.round(params.deltaX ?? 0), deltaY: Math.round(params.deltaY ?? 0), duration: 0 };
      // A wheel of its own each time: WebKitWebDriver keeps a wheel source's last delta and sends the next one less that
      // (one id: Wheel Up after Wheel Up reached the page as nothing, Wheel Down after Wheel Up as twice its delta).
      return this.actions([{ type: "wheel", id: `wheel${++this.wheels}`, actions: [scroll] }]);
    }
    const move ={ type: "pointerMove", origin: "viewport", x: Math.round(params.x), y: Math.round(params.y), duration: 0 };
    const steps = params.type === "mousePressed" ? [move, { type: "pointerDown", button: 0 }]
      : params.type === "mouseReleased" ? [move, { type: "pointerUp", button: 0 }]
      : [move];
    const pointer = { type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions: steps };
    // DevTools' modifier bits (2 Control, 8 Shift, 1 Alt, 4 Meta): held (WebDriver's keys) around the pointer's steps,
    // tick by tick.
    const mods = MODIFIERS.filter(([bit]) => (params.modifiers ?? 0) & bit).map(([, v]) => v);
    if (!mods.length) return this.actions([pointer]);
    const pause = (n) => Array.from({ length: n }, () => ({ type: "pause", duration: 0 }));
    pointer.actions = [...pause(mods.length), ...steps, ...pause(mods.length)];
    const keys = { type: "key", id: "keyboard", actions: [...mods.map((value) => ({ type: "keyDown", value })), ...pause(steps.length), ...[...mods].reverse().map((value) => ({ type: "keyUp", value }))] };
    return this.actions([keys, pointer]);
  }

  async screenshot(params) {
    const data = await this.request("GET", "/screenshot");
    if (!params.clip) return { data };
    // The clip is in page pixels; the picture may be scaled by the display's pixel ratio.
    const { x, y, width, height } = params.clip;
    const cropped = await this.evaluate(`(async () => {
      const i = new Image();
      await new Promise((ok, no) => { i.onload = ok; i.onerror = no; i.src = "data:image/png;base64,${data}"; });
      const s = i.width / window.innerWidth, c = document.createElement("canvas");
      c.width = Math.round(${width} * s); c.height = Math.round(${height} * s);
      c.getContext("2d").drawImage(i, Math.round(${x} * s), Math.round(${y} * s), c.width, c.height, 0, 0, c.width, c.height);
      return c.toDataURL("image/png").slice("data:image/png;base64,".length);
    })()`);
    return { data: cropped };
  }

  /** The DevTools commands the tests send, done over WebDriver. */
  async send(method, params = {}) {
    switch (method) {
      case "Runtime.evaluate": return { result: { value: await this.evaluate(params.expression) } };
      case "Input.dispatchKeyEvent": return this.key(params.type, params);
      case "Input.dispatchMouseEvent": return this.mouse(params);
      case "Input.insertText": return this.evaluate(`document.execCommand("insertText", false, ${JSON.stringify(params.text)})`);
      case "Page.captureScreenshot": return this.screenshot(params);
      case "Page.enable": case "Runtime.enable": case "Log.enable": return {};
      default: throw new Error(`webdriver.mjs can't send ${method}: translate it in WebDriverPage.send`);
    }
  }

  async close() {
    if (!this.session) return;
    const session = this.session;
    this.session = null;
    await fetch(`${this.base}/session/${session}`, { method: "DELETE" }).catch(() => {});
  }
}

/**
 * Starts the app through tauri-driver inside xvfb-run and connects to its page.
 * `env` goes to tauri-driver, which passes it on to the app. Returns the page and a `stop` that ends
 * the session, then tauri-driver, WebKitWebDriver and Xvfb (one process group).
 */
export async function launch(exe, env = {}, attempt = 1) {
  const missing = missingTools();
  if (missing.length) throw new Error(`missing for the Linux smoke test: ${missing.join(", ")} (run scripts/setup-linux.sh)`);
  const port = await freePort(), nativePort = await freePort();
  // xvfb-run sets DISPLAY; a Wayland session's WAYLAND_DISPLAY would still lead the app (and what it starts, like
  // JassHelper through Proton) to the user's screen, so it isn't passed on.
  // DISPLAY and XAUTHORITY of the desktop go too: xvfb-run sets its own, and if it can't, the app must fail, not
  // open on the user's screen. Nobody can hand a DISPLAY in through `env` either.
  const { WAYLAND_DISPLAY: _wayland, DISPLAY: _display, XAUTHORITY: _xauth, ...inherited } = process.env;
  if (env.DISPLAY || env.WAYLAND_DISPLAY) throw new Error("webdriver: refusing an explicit DISPLAY/WAYLAND_DISPLAY: the app runs on its own Xvfb only");
  const driver = spawn("xvfb-run", ["-a", "-s", "-screen 0 1600x1000x24", "tauri-driver", "--port", String(port), "--native-port", String(nativePort)], {
    stdio: ["ignore", "ignore", "pipe"], detached: true, env: { W3PROJ_MUTE: "1", ...inherited, ...env },
  });
  let stderr = "";
  driver.stderr.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
  let exited = null;
  driver.on("exit", (code) => { exited = code; });
  // The driver runs in a process group of its own (so it can be stopped with everything it started), which also
  // keeps a Ctrl+C in the terminal from reaching it: an interrupted run stops the group itself before it ends.
  const killGroup = (signal) => { try { process.kill(-driver.pid, signal); } catch { /* gone already */ } };
  const interrupted = (signal) => { killGroup("SIGKILL"); process.exit(signal === "SIGINT" ? 130 : 143); };
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  let watcher = null;
  const stop = async (page) => {
    clearInterval(watcher);
    process.off("SIGINT", interrupted);
    process.off("SIGTERM", interrupted);
    await page?.close();
    killGroup("SIGTERM");
    await sleep(300);
    killGroup("SIGKILL");
  };

  const base = `http://127.0.0.1:${port}`;
  try {
    await until("tauri-driver", async () => {
      if (exited !== null) throw new Error(`tauri-driver exited with ${exited}: ${stderr.trim()}`);
      return (await fetch(`${base}/status`)).ok;
    }, 30000);
    const r = await fetch(`${base}/session`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ capabilities: { alwaysMatch: { browserName: "wry", "tauri:options": { application: exe } } } }),
    });
    const { value } = await r.json();
    if (!r.ok || value?.error) throw new Error(`no WebDriver session: ${value?.message ?? r.status} ${stderr.trim()}`);
    const page = new WebDriverPage(base, value.sessionId);
    await page.setScriptTimeout(NO_LIMIT_SCRIPT_TIMEOUT);
    // The app's own end: it is WebKitWebDriver's child, so xvfb-run outlives it and its exit code says nothing about it,
    // and its exit status goes to its parent. Its pid is watched; a call in flight then fails with this at once.
    const app = findApp(driver.pid, exe);
    if (!app) throw new Error(`no app process of ${exe} below the driver (pid ${driver.pid}) after the session started`);
    page.display = appDisplay(app.pid);
    page.appPid = app.pid;
    const t0 = Date.now();
    page.appCheck = () => {
      if (page.goneMessage || appAlive(app)) return Boolean(page.goneMessage);
      page.markGone(`the app ended: its process ${app.pid} is gone (${((Date.now() - t0) / 1000).toFixed(0)} s after its start; killed by a signal or crashed: the exit status isn't ours to read, it is WebKitWebDriver's child)`);
      return true;
    };
    watcher = setInterval(page.appCheck, 200);
    watcher.unref();
    return { page, stop: () => stop(page), exited: () => { page.appCheck(); return page.goneMessage ?? exited; }, appPid: app.pid };
  } catch (e) {
    const gone = exited !== null;
    await stop();
    // Two runs started at once (app-smoke's two parts) can pick the same Xvfb display (xvfb-run -a takes the first
    // free number it sees) or the same free port: the loser's driver exits at once. It starts again, on another.
    if (gone && attempt < 3) {
      process.stderr.write(`tauri-driver exited at its start (${e.message.slice(0, 200)}); starting again\n`);
      await sleep(500 + Math.random() * 1500);
      return launch(exe, env, attempt + 1);
    }
    throw e;
  }
}
