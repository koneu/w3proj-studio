// Drives the real app (the smoke build, hidden; Xvfb on Linux) through a list of steps given on the command
// line, for looking at something or asking the app something without writing a new script each time:
// pictures of the terrain view from a set camera, an MCP tool's answer, a command, an expression in the page.
// The steps run in the order given. Results go to stdout as one JSON line per step; problems the page
// reported (uncaught errors, console.error) are listed at the end.
//
//   node scripts/app-drive.mjs [options] <steps>
//
// Options:
//   --no-build          use the app as last built (otherwise it's built first; incremental, cheap if unchanged)
//   --app PATH          a built app to run (W3_APP_BIN does the same; verify-build.mjs makes one): nothing is built. Its
//                       settings and webview storage are under --work (<work>/config, made and removed by the run), so two
//                       runs with different --work folders can use one binary at once
//   --game DIR          the game's folder (default: W3PROJ_GAME, .game-path, or the folder above the checkout)
//   --work DIR          scratch folder (default: target/app-drive); projects are copied or unpacked into it
//   --set KEY=JSON      a setting for this run (repeatable), written before the app starts, e.g. --set terrain.fog=true or
//                       --set terrain.grid.default='"none"' (the grid a terrain view opens with; a view already open keeps
//                       its grid: --command w3.terrain.cycleGrid changes it). A key the app doesn't declare, or a value
//                       that doesn't fit, stops the run
//   --strict            exit 1 if the page reported a problem
//   --keep-git          --project's copy keeps the project's .git (a merge in progress, history), else it is left out
//   --mcp-images DIR    the pictures an --mcp answer holds (terrain_screenshot) are written to DIR/<n>-<tool>.png
//
// Steps:
//   --fixture-triggers  the made-up TriggerData (tests/fixtures/TriggerData.txt) instead of the game's: for projects
//                       made with it, such as the mini map. By default the game's is read (when there is a game folder),
//                       so --map splits a real map's triggers as a release build does
//   --map FILE.w3x      unpack a map into the scratch folder and open it as the project
//   --project DIR       copy a project folder into the scratch folder and open the copy (the original isn't touched)
//   --open PATH         open a project file in its editor (e.g. map/war3map.w3i.json)
//   --terrain           open the terrain view (map/war3map.w3e.txt) and wait until its game files are read
//   --camera SPEC       terrain camera: "game" (the game's default: 1650 away, 56° down, 70° wide at 4:3),
//                       "top", or key=value pairs: x, y (target), distance, pitch, yaw (degrees), fov (degrees, vertical),
//                       and a lens after the projection: sx, sy (scale), cx, cy (move; the picture's height is 2, up
//                       positive; lib/terrain/cameras.ts ViewLens; none without them);
//                       "we" is the World Editor's opening view (the terrain's centre), "we:X,Y[,distance[,aoa[,fov[,
//                       rotation]]]]" (or "we:center,…") what the editor shows for we-drive's --look with the same
//                       values: the editor's own eye (angle of attack 270 to 360, field of view 70; we-camera.mjs
//                       WE_EYE), for its 1184x844 view (use --view-size 1184x844): the ground and upright things on
//                       its pixels
//   --view-size WxH     give the terrain view's canvas this size in pixels (over the rest of the window), so its
//                       pictures line up with another's, e.g. 1184x844 for the World Editor's view; "off" undoes it
//   --window-size WxH   resize the app's window (WebDriver's Set Window Rect: Linux only; the window's minimum, 800 px
//                       wide, still holds); prints the page's inner size
//   --compare-ready MODE  the terrain view for comparing with the World Editor: "game" (game view at 06:00: lit,
//                       fogged, no start locations, regions or other editor marks; the pair of we-drive's
//                       --compare-ready), "lit" (the map's lighting at 06:00, editor marks still drawn) or "unlit"
//                       (even light, the pair of --compare-ready-unlit); sets terrain.gameView and terrain.lighting.*
//                       and waits for the view (docs/testing/pictures.md)
//   --look X,Y          point the terrain camera at a map position (keeps its angle and distance)
//   --settle            wait until the game's files are read and the terrain view's layers are done
//   --sleep MS          wait
//   --frame-cost MS     CPU time of the terrain view's frames drawn during MS (by performance.now): the frames, and
//                       per frame the whole frame, posing the placed models (of that: bone uploads' time, the layers'
//                       draw lists, uploads made), drawing them, the particles (of that: stepping them), HD water's depth
//                       picture of the models in it, finding what's in view and what casts (gatherMs), the sun's shadow
//                       map (sunMs), the soft particles' depth picture (softMs), and counts per frame (TerrainDebugTelemetry
//                       frameCost: posed, thinned, stepped, popcorn, timeOnly, kept). Animated objects
//                       redraw about 30 times a second by themselves; and the last frame's real shadows (HD: cast or
//                       not, the shadow map's texel on the ground, how many objects cast), and the last frame's depth
//                       picture of the models under HD water (drawn or not, how many models)
//   --shot FILE.png     picture of the active editor's canvas (the terrain or model view), else of the window
//   --shot-window FILE  picture of the whole window
//   --mcp NAME[=JSON]   call an MCP tool with JSON arguments; prints its text answer
//   --command ID        run a command (as the palette does); prints its error if it fails
//   --eval EXPR         evaluate in the page (statements or an expression; a promise is awaited); prints the value:
//                       an expression's, else the last statement's, or what statements `return` (with or without
//                       a top-level `await`)
//   --click SEL[@TEXT]  a mouse click (moved, pressed, released) on the centre of the first element matching a CSS
//                       selector, with that text if given ("button@Color…"); fails if something else covers it;
//                       "Ctrl+" (or Shift+, Alt+) in front holds that key: "Ctrl+span@helper"
//   --key CHORD        press a chord into the page, to whatever has the focus: "Ctrl+Shift+Z", "Shift+F2", "Delete",
//                       "Numpad7", "Ctrl+Plus" (cdp.mjs parseChord); over WebDriver on Linux, so WebKitGTK's own key
//                       events come out (where it says key "Unidentified", see lib/keys.ts)
//
// Examples:
//   node scripts/app-drive.mjs --map ../openpoints/example-maps/02c_Fog_Linear_Near.w3x --terrain --camera game --shot /tmp/02c.png
//   node scripts/app-drive.mjs --no-build --fixture-triggers --project tests/fixtures/mini-map --mcp list_problems --mcp project_info
//   node scripts/app-drive.mjs --project P --terrain --camera "pitch=30,distance=3000" --look 0,-1500 --shot a.png
//   node scripts/app-drive.mjs --map m.w3x --terrain --view-size 1184x844 --camera we --shot studio.png
//
// Never starts the game or the World Editor (their programs are set to files that don't exist), and uses its own
// identifier and settings folder (W3_SMOKE_ID, else one per checkout), so your own app's settings aren't touched.

import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { Script } from "node:vm";
import { Hands, problems, sleep, until } from "./cdp.mjs";
import { buildApp, mcpCall, repo, smokeId, startApp } from "./appctl.mjs";
import { chosenGamePath, gamePath } from "../../tests/gamepath.mjs";
import { parseLook, resolveLook, studioCamera, studioLighting } from "./we-camera.mjs";
import { lit } from "./jslit.mjs";

const VALUE_STEPS = new Set(["--map", "--project", "--open", "--camera", "--view-size", "--window-size","--compare-ready", "--look", "--sleep", "--frame-cost", "--shot", "--shot-window", "--mcp", "--command", "--eval", "--key", "--click"]);
const FLAG_STEPS = new Set(["--terrain", "--settle"]);

export function parseArgs(argv) {
  const opts = { build: true, game: null, work: join(repo, "target", "app-drive"), settings: {}, strict: false, fixtureTriggers: false };
  const steps = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === "--no-build") opts.build = false;
    else if (a === "--strict") opts.strict = true;
    else if (a === "--keep-git") opts.keepGit = true;
    else if (a === "--mcp-images") opts.mcpImages = resolve(value());
    else if (a === "--fixture-triggers") opts.fixtureTriggers = true;
    else if (a === "--allow-stale") continue; // read by tests/binfresh.mjs
    else if (a === "--app") process.env.W3_APP_BIN = resolve(value());
    else if (a === "--game") opts.game = resolve(value());
    else if (a === "--work") opts.work = resolve(value());
    else if (a === "--set") {
      const v = value(), eq = v.indexOf("=");
      if (eq < 1) throw new Error(`--set wants KEY=JSON, got ${v}`);
      const raw = v.slice(eq + 1);
      try { opts.settings[v.slice(0, eq)] = JSON.parse(raw); } catch { opts.settings[v.slice(0, eq)] = raw; }
    } else if (VALUE_STEPS.has(a)) steps.push([a, value()]);
    else if (FLAG_STEPS.has(a)) steps.push([a, null]);
    else if (a === "-h" || a === "--help") opts.help = true;
    else throw new Error(`unknown argument ${a} (see the top of app-drive.mjs)`);
  }
  return { opts, steps };
}

/**
 * What is wrong with the --set settings `given` ({ key: value }) against the app's declared settings (`declared`:
 * w3.settings.declared(), and the values' issues: w3.settings.issues()): one line per key no setting has (with the
 * declared keys it starts or ends like), and one per value that doesn't fit its declaration. The app takes any key and
 * value without a word, so a wrong one did nothing in a run (`--set terrain.grid=false`: the setting is
 * terrain.grid.default).
 */
export function settingProblems(given, declared, issues = []) {
  const keys = new Set(declared.map((d) => d.key));
  const out = [];
  for (const key of Object.keys(given)) {
    if (keys.has(key)) continue;
    const like = [...keys].filter((k) => k.startsWith(key) || key.startsWith(k)).sort().slice(0, 5);
    out.push(`--set ${key}: the app has no such setting${like.length ? ` (did you mean ${like.join(", ")}?)` : ""}`);
  }
  for (const i of issues) if (i.key in given) out.push(`--set ${i.key}: ${i.message}`);
  return out;
}

const deg = (d) => (d * Math.PI) / 180;
/** The game's default camera: 1650 from its target, angle of attack 304° (56° down), a 70° field of view
 *  across a 4:3 screen (the renderer's fov is vertical). */
const GAME_FOV = 2 * Math.atan(Math.tan(deg(35)) / (4 / 3));

/** Whether a camera spec is the World Editor's view ("we", "we:…"), which needs the terrain's size (head). */
export const isWeCamera = (spec) => spec === "we" || spec.startsWith("we:");

/**
 * A camera spec as setView takes it (radians), with an optional target x/y. `head` is the terrain's size and corner
 * ({ width, height, offsetX, offsetY }), for the World Editor's view.
 */
export function cameraOf(spec, head = null) {
  if (spec === "game") return { yaw: -Math.PI / 2, pitch: deg(56), distance: 1650, fov: GAME_FOV };
  if (spec === "top") return { yaw: -Math.PI / 2, pitch: deg(89), distance: 4000 };
  if (isWeCamera(spec)) {
    if (!head) throw new Error("--camera we needs the terrain");
    const c = studioCamera(resolveLook(parseLook(spec === "we" ? "center" : spec.slice(3)), head));
    return { x: c.x, y: c.y, distance: c.distance, pitch: deg(c.pitch), yaw: deg(c.yaw), fov: deg(c.fov), lens: { sx: c.sx, sy: c.sy, cx: c.cx, cy: c.cy } };
  }
  const v = {}, lens = { sx: 1, sy: 1, cx: 0, cy: 0 };
  let lensGiven = false;
  for (const part of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [k, raw] = part.split("=");
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new Error(`--camera: ${part} isn't key=number`);
    if (k === "x" || k === "y" || k === "distance") v[k] = n;
    else if (k === "pitch" || k === "yaw" || k === "fov") v[k] = deg(n);
    else if (k in lens) { lens[k] = n; lensGiven = true; }
    else throw new Error(`--camera: unknown key ${k} (x, y, distance, pitch, yaw, fov, sx, sy, cx, cy)`);
  }
  if (lensGiven) {
    if (lens.sx === 0 || lens.sy === 0) throw new Error("--camera: the lens's sx and sy can't be 0");
    v.lens = lens;
  }
  return v;
}

/** "WxH" in pixels, or null for "off". */
export function parseViewSize(spec) {
  if (spec === "off") return null;
  const m = /^(\d+)x(\d+)$/.exec(spec);
  if (!m || Number(m[1]) < 16 || Number(m[2]) < 16) throw new Error(`--view-size wants WxH in pixels (at least 16x16) or off, not ${spec}`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

/**
 * What --eval sends to the page for `source`: the source itself if it is a script (an expression or statements:
 * the page answers with its completion value and awaits a promise), else an async function around it, as an
 * expression when it is one with a top-level `await`, else as statements, which `return` their value (`return` is
 * no script's statement, with or without `await`). Which form it is is found by parsing here (the first that is a
 * script as sent): nothing runs twice. Source with the word `await` is never sent as is: `await (f)()` parses as a
 * script too, calling a function named await.
 */
export function evalSource(source) {
  const forms = [`(async () => (${source}\n))()`, `(async () => {\n${source}\n})()`];
  if (!/\bawait\b/.test(source)) forms.unshift(source);
  // None parses: a syntax error, which the page reports.
  return forms.find((f) => { try { new Script(f); return true; } catch { return false; } }) ?? source;
}

async function main() {
  const { opts, steps } = parseArgs(process.argv.slice(2));
  if (opts.help || !steps.length) {
    console.log("usage: node scripts/app-drive.mjs [options] <steps>; the steps and options are listed at the top of the file");
    return 0;
  }
  const id = smokeId();
  const game = opts.game ?? chosenGamePath() ?? gamePath(repo);
  rmSync(opts.work, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  mkdirSync(opts.work, { recursive: true });
  if (opts.build) buildApp(id, opts.work);

  const { page, stop } = await startApp({ id, work: opts.work, game, fixtureTriggers: opts.fixtureTriggers, settings: opts.settings });
  const out = (o) => console.log(JSON.stringify(o));
  let pictures = 1;
  let failed = false;
  try {
    // The extensions activate on demand; commands and tools need them.
    await page.evaluate(`(async () => { const h = w3Workbench.host; await Promise.all(h.extensions.filter((e) => !e.disabled).map((e) => h.activate(e))); })()`);
    // Every extension's settings are declared now: a --set the app doesn't know stops the run, before any step.
    const wrong = settingProblems(opts.settings, await page.evaluate(`w3.settings.declared().map((d) => ({ key: d.key }))`), await page.evaluate(`w3.settings.issues("user")`));
    if (wrong.length) throw new Error(wrong.join("\n"));
    // The terrain editor's handle (camera, view), as a tool group of another extension would get it.
    await page.evaluate(`(async () => {
      const s = await w3.services.get("w3.terrain");
      s.registerToolGroup({ id: "app-drive", title: "app-drive", order: 999, create: (ed) => { window.__driveEd = ed; return { toolbar: document.createElement("div") }; } });
    })()`);
    const editor = async () => {
      if (!(await page.evaluate(`!!window.__driveEd`))) throw new Error("no terrain view is open: add --terrain first");
    };
    const settle = async () => {
      // The game's files read (none running or queued) for a second, and the view's layers done.
      let quietSince = 0;
      await until("the game's files and the view's layers", async () => {
        const busy = await page.evaluate(`w3Workbench.game.readsPending > 0 || [...document.querySelectorAll(".terrain-view span.muted, span.muted")].some((e) => !e.hidden && e.textContent === "Working…")`);
        if (busy) { quietSince = 0; return false; }
        quietSince ||= Date.now();
        return Date.now() - quietSince > 1000;
      }, 180000);
      await sleep(500);
    };
    const open = async (dir) => {
      await page.evaluate(`(async () => { window.__driveEd = null; await w3.editors.closeAll(); await w3.workspace.open(${lit(dir)}); })()`);
      await until("the project", () => page.evaluate(`w3.workspace.project()?.root === ${lit(dir)}`));
    };
    const canvasClip = () => page.evaluate(`(() => {
      const area = document.querySelector(".editor-area, .editors, main") ?? document;
      const c = [...area.querySelectorAll("canvas")].find((x) => x.offsetParent !== null && x.clientWidth > 50);
      if (!c) return null;
      const b = c.getBoundingClientRect();
      return { x: b.left, y: b.top, width: b.width, height: b.height, scale: 1 };
    })()`);
    const shot = async (file, clip) => {
      const r = await page.send("Page.captureScreenshot", clip ? { format: "png", clip } : { format: "png" });
      mkdirSync(dirname(resolve(file)), { recursive: true });
      writeFileSync(resolve(file), Buffer.from(r.data, "base64"));
      return resolve(file);
    };

    for (const [step, arg] of steps) {
      try {
        if (step === "--map") {
          // A copy in the run's folder (W3PROJ_SCOPE_EXTRA): the app reads no file outside its scope (scope.rs).
          const src = resolve(arg), dir = join(opts.work, basename(src).replace(/\.(w3x|w3m)$/i, ""));
          const map = join(opts.work, "maps", basename(src));
          mkdirSync(dirname(map), { recursive: true });
          cpSync(src, map);
          await page.evaluate(`w3.backend.invoke("project_unpack", { map: ${lit(map)}, dir: ${lit(dir)}, allowIncomplete: false, install: ${lit(game)} })`);
          await open(dir);
          out({ step, project: dir });
        } else if (step === "--project") {
          const src = resolve(arg), dir = join(opts.work, basename(src));
          cpSync(src, dir, { recursive: true, filter: (p) => !(opts.keepGit ? /[\\/]build$/ : /[\\/](build|\.git)$/).test(p) });
          await open(dir);
          out({ step, project: dir });
        } else if (step === "--open") {
          await page.evaluate(`w3.editors.open(${lit(arg)})`);
          await sleep(300);
          out({ step, active: await page.evaluate(`w3.editors.activePath()`) });
        } else if (step === "--terrain") {
          await page.evaluate(`w3.editors.open("map/war3map.w3e.txt")`);
          await until("the terrain view", () => page.evaluate(`!!window.__driveEd && !!document.querySelector(".model-stage canvas")`), 120000);
          await settle();
          out({ step, view: await page.evaluate(`window.__driveEd.view()`) });
        } else if (step === "--camera") {
          await editor();
          const head = isWeCamera(arg) ? await page.evaluate(`(({ width, height, offsetX, offsetY }) => ({ width, height, offsetX, offsetY }))(window.__driveEd.terrain)`) : null;
          const { x, y, ...v } = cameraOf(arg, head);
          if (x !== undefined || y !== undefined) {
            const t = await page.evaluate(`window.__driveEd.view().target`);
            await page.evaluate(`window.__driveEd.lookAt(${x ?? t[0]}, ${y ?? t[1]})`);
          }
          await page.evaluate(`(() => { const t = window.__driveEd.view().target; window.__driveEd.setView({ target: t, ...${lit(v)} }); })()`);
          await sleep(500);
          out({ step, view: await page.evaluate(`window.__driveEd.view()`), ...(v.lens ? { lens: v.lens } : {}) });
        } else if (step === "--compare-ready") {
          await editor();
          const settings = studioLighting(arg);
          for (const [k, v] of Object.entries(settings)) await page.evaluate(`w3.settings.set(${lit(k)}, ${lit(v)})`);
          await settle();
          out({ step, mode: arg, settings });
        } else if (step === "--view-size") {
          await editor();
          const size = parseViewSize(arg);
          // The canvas fills .model-stage (absolute, inset 0) and takes its drawing size from its own size each
          // frame: the stage is put over the window's top-left corner at that size in pixels (CSS pixels times the
          // display's ratio), then the view redrawn.
          const got = await page.evaluate(`(async () => {
            const stage = window.__driveEd.host.querySelector(".model-stage");
            if (!stage) throw new Error("no .model-stage in the terrain view");
            const size = ${lit(size)};
            if (size) {
              const r = devicePixelRatio;
              Object.assign(stage.style, { position: "fixed", left: "0", top: "0", flex: "none", zIndex: "10000",
                width: size.width / r + "px", height: size.height / r + "px" });
              if (size.width / r > innerWidth || size.height / r > innerHeight) throw new Error("the window is smaller than " + size.width + "x" + size.height);
            } else for (const k of ["position", "left", "top", "flex", "zIndex", "width", "height"]) stage.style[k] = "";
            window.__driveEd.redraw();
            await new Promise((r) => setTimeout(r, 300));
            const c = stage.querySelector("canvas");
            return { width: c.width, height: c.height };
          })()`);
          if (size && (got.width !== size.width || got.height !== size.height)) throw new Error(`the canvas draws ${got.width}x${got.height}, not ${arg}`);
          await sleep(300);
          out({ step, canvas: got });
        } else if (step === "--window-size") {
          const size = parseViewSize(arg);
          if (!size) throw new Error("--window-size wants WxH");
          // WebDriver's Set Window Rect (Linux: WebKitWebDriver); the window's own minimum size still holds.
          if (typeof page.request !== "function") throw new Error("--window-size needs the WebDriver session (Linux)");
          await page.request("POST", "/window/rect", size);
          await sleep(500);
          out({ step, window: await page.evaluate(`({ width: innerWidth, height: innerHeight })`) });
        } else if (step === "--look") {
          await editor();
          const [x, y] = arg.split(",").map(Number);
          if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("--look wants X,Y");
          await page.evaluate(`window.__driveEd.lookAt(${x}, ${y})`);
          await sleep(500);
          out({ step, view: await page.evaluate(`window.__driveEd.view()`) });
        } else if (step === "--settle") {
          await settle();
          out({ step });
        } else if (step === "--sleep") {
          await sleep(Number(arg));
          out({ step });
        } else if (step === "--frame-cost") {
          await editor();
          const ms = Number(arg);
          if (!(ms > 0)) throw new Error("--frame-cost wants a time in ms");
          await page.evaluate(`window.__driveEd.frameCost()`);
          await sleep(ms);
          const c = await page.evaluate(`window.__driveEd.frameCost()`);
          const per = (v) => (c.frames ? Math.round((v / c.frames) * 100) / 100 : null);
          const sun = await page.evaluate(`window.__driveEd.sunShadows?.() ?? null`);
          const water = await page.evaluate(`window.__driveEd.waterDepth?.() ?? null`);
          out({ step, ms, frames: c.frames, perFrame: { frameMs: per(c.frameMs), poseMs: per(c.poseMs), uploadMs: per(c.uploadMs ?? 0), listMs: per(c.listMs ?? 0), uploads: per(c.uploads ?? 0), drawMs: per(c.drawMs ?? 0), particleMs: per(c.particleMs), stepMs: per(c.stepMs ?? 0), waterMs: per(c.waterMs ?? 0), gatherMs: per(c.gatherMs ?? 0), sunMs: per(c.sunMs ?? 0), softMs: per(c.softMs ?? 0), popcorn: per(c.popcorn ?? 0), posed: per(c.posed ?? 0), thinned: per(c.thinned ?? 0), stepped: per(c.stepped ?? 0), timeOnly: per(c.timeOnly ?? 0), kept: per(c.kept ?? 0) }, sunShadows: sun, waterDepth: water });
        } else if (step === "--shot") {
          out({ step, file: await shot(arg, await canvasClip()) });
        } else if (step === "--shot-window") {
          out({ step, file: await shot(arg, null) });
        } else if (step === "--mcp") {
          const eq = arg.indexOf("=");
          const name = eq < 0 ? arg : arg.slice(0, eq);
          const args = eq < 0 ? {} : JSON.parse(arg.slice(eq + 1));
          // --mcp-images DIR: the pictures of the answer (terrain_screenshot) as DIR/<n>-<tool>.png
          const saved = [];
          const text = await mcpCall(page, name, args, opts.mcpImages ? (data, type) => {
            mkdirSync(opts.mcpImages, { recursive: true });
            const file = join(opts.mcpImages, `${pictures++}-${name}.${/jpe?g/.test(type ?? "") ? "jpg" : "png"}`);
            writeFileSync(file, Buffer.from(data, "base64"));
            saved.push(file);
          } : undefined);
          out({ step, tool: name, text, ...(saved.length ? { images: saved } : {}) });
        } else if (step === "--command") {
          // Not awaited to the end: a command can wait for its toast's buttons.
          const r = await page.evaluate(`Promise.race([w3.commands.execute(${lit(arg)}).then(() => null, (e) => String(e)), new Promise((r) => setTimeout(() => r("still running after 10 s (waiting for an answer?)"), 10000))])`);
          out({ step, command: arg, error: r });
        } else if (step === "--eval") {
          out({ step, value: await page.evaluate(evalSource(arg)) });
        } else if (step === "--click") {
          // A leading "Ctrl+", "Shift+" or "Alt+" holds that key during the click (DevTools' modifier bits).
          const held = /^((?:ctrl|shift|alt)\+)+/i.exec(arg)?.[0] ?? "";
          const modifiers = [...held.toLowerCase().matchAll(/(ctrl|shift|alt)\+/g)].reduce((m, [, k]) => m | { ctrl: 2, shift: 8, alt: 1 }[k], 0);
          const target = arg.slice(held.length);
          const at = target.indexOf("@");
          await new Hands(page).click(at < 0 ? target : target.slice(0, at), at < 0 ? null : target.slice(at + 1), modifiers);
          await sleep(200);
          out({ step, click: arg });
        } else if (step === "--key") {
          await new Hands(page).chord(arg);
          await sleep(200);
          out({ step, chord: arg });
        }
      } catch (e) {
        failed = true;
        out({ step, arg, error: e.message });
        break;
      }
    }
    const found = problems(page.events);
    for (const p of found) console.error(`page: ${p}`);
    return failed || (opts.strict && found.length) ? 1 : 0;
  } finally {
    await stop();
  }
}

// Run as a program, not imported (a test bundles this file, so import.meta.url can't tell).
if (process.argv[1] && basename(process.argv[1]) === "app-drive.mjs") {
  try {
    process.exit(await main());
  } catch (e) {
    console.error(`app-drive: ${e.message}`);
    process.exit(1);
  }
}
