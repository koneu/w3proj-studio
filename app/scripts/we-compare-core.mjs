// The pure parts of we-compare.mjs: reading a spec, and comparing two versions of a file (the World Editor's save and
// Studio's) field by field, cell by cell or byte by byte. No process is started here; we-compare.test.mjs tests it.

import { readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { doodadPlaces, minimapView, unitHeights, unitIds, w3eView, wpmCells } from "./we-compare-w3e.mjs";

const KINDS = ["auto", "parsed", "text", "text-exact", "text-set", "bytes", "wpm", "wpm-cells", "w3e", "w3e-spread", "w3e-noise", "w3e-variation", "unit-heights", "unit-ids", "doodad-places", "minimap"];
/** The kinds compared as JSON (diffJson): only these take "tolerance", "ignore" and "expectPaths". */
export const JSON_KINDS = ["parsed", "minimap", "w3e", "w3e-spread", "w3e-noise", "w3e-variation", "wpm-cells", "unit-heights", "unit-ids", "doodad-places"];
const STUDIO_STEPS = ["mcp", "eval", "sleep", "open", "terrain", "setting", "command", "ui"];
/** Folder names inside the work folder that are we-compare's own: a spec can't be named so (any case: Windows). */
export const RESERVED_NAMES = ["studio-app", "we-drive", "report.json", "we-compare.lock"];

// ---------------------------------------------------------------- the "ui" step's actions (we-compare-ui.mjs)

/** The World Editor's terrain view on its 1600x1000 display: positions of a "click" / "drag" must fall inside it. */
export const WE_VIEW = { left: 156, top: 79, width: 1184, height: 844 };
export const inWeView = (x, y) => Number.isFinite(x) && Number.isFinite(y) && x >= WE_VIEW.left && y >= WE_VIEW.top && x < WE_VIEW.left + WE_VIEW.width && y < WE_VIEW.top + WE_VIEW.height;

/** A "key" action's KeyboardEvent { key, code }: "d" is KeyD, "6" Digit6, "Numpad6" the key 6 on the number pad, " "
 *  Space; a named key (Escape, ArrowUp, Delete, F2) is its own code. `code` given in the action wins. */
export function uiKey(key, code) {
  const k = String(key);
  if (code !== undefined) return { key: k, code: String(code) };
  if (/^[a-z]$/i.test(k)) return { key: k, code: `Key${k.toUpperCase()}` };
  if (/^[0-9]$/.test(k)) return { key: k, code: `Digit${k}` };
  const pad = /^Numpad([0-9])$/.exec(k);
  if (pad) return { key: pad[1], code: k };
  if (k === " ") return { key: k, code: "Space" };
  return { key: k, code: k };
}

/** Checks a "ui" step's actions before anything runs: the kinds, the numbers, and that clicks and drags are inside the
 *  editor's terrain view (a point outside it would land on a panel in one editor and on nothing in the other). */
export function checkUiActions(actions, where = "ui") {
  const num = (v) => typeof v === "number" && Number.isFinite(v);
  for (const [i, act] of actions.entries()) {
    const [kind, ...a] = act;
    const bad = (m) => { throw new Error(`${where}[${i}] ${JSON.stringify(act)}: ${m}`); };
    if (["view", "tab", "tool", "texture", "cliff", "shape"].includes(kind)) { if (typeof a[0] !== "string") bad("wants a name"); }
    else if (kind === "size") { if (!num(a[0])) bad("wants a number"); }
    else if (kind === "paintToo") { if (a.length) bad("wants nothing"); }
    else if (kind === "sleep") { if (!(num(a[0]) && a[0] >= 0)) bad("wants milliseconds"); }
    // The modifier held during the next drag, as we-drive's --drag-mod (Ctrl and the left button: face the pointer).
    else if (kind === "dragMod") { if (!(a.length === 1 && ["alt", "shift", "ctrl"].includes(a[0]))) bad("wants alt, shift or ctrl"); }
    else if (kind === "key") { if (typeof a[0] !== "string" || !a[0] || (a[1] !== undefined && typeof a[1] !== "string")) bad("wants a key (and a code)"); }
    else if (kind === "clickGround") { if (!(a.length >= 2 && a.length <= 3 && a.every(num))) bad("wants X, Y[, Z] world units"); }
    else if (kind === "click") { if (!(a.length === 2 && a.every(num))) bad("wants X, Y"); if (!inWeView(a[0], a[1])) bad("is outside the editor's terrain view (156,79 to 1340,923)"); }
    // A drag starts in the view; it may end past its edge (a box selection held on past it, edge-group-nudge), on the display.
    else if (kind === "drag") {
      // An optional fifth number: the drag's time in ms (20 moves, as we-drive's --drag X,Y:X,Y@MS), else 20 moves 30 ms apart.
      if (!((a.length === 4 || a.length === 5) && a.every(num))) bad("wants X, Y, X2, Y2[, MS]");
      if (a.length === 5 && !(Number.isInteger(a[4]) && a[4] >= 20 && a[4] <= 60000)) bad("wants its MS (the drag's time) 20 to 60000");
      if (!inWeView(a[0], a[1])) bad("starts outside the editor's terrain view (156,79 to 1340,923)");
      if (!(a[2] >= 0 && a[3] >= 0 && a[2] < 1600 && a[3] < 1000)) bad("ends outside the editor's 1600x1000 display");
    }
    else bad(`unknown ui action ${kind}`);
  }
}

const isObject = (v) => v && typeof v === "object" && !Array.isArray(v);

/** `${MAIN}` (the main checkout) and `${REPO}` (this checkout) in a path of a spec; relative paths are the spec's folder's. */
export function expandPath(p, specDir, vars) {
  const s = String(p).replace(/\$\{(\w+)\}/g, (all, name) => {
    if (!(name in vars)) throw new Error(`unknown \${${name}} in ${p} (known: ${Object.keys(vars).join(", ")})`);
    return vars[name];
  });
  return isAbsolute(s) ? s : resolve(specDir, s);
}

/** `${NAME}` in a step's text replaced by `vars[NAME]` for the names `vars` has; any other `${…}` (a script's own
 *  template literal) stays as it is. `quote` makes a value fit into a JavaScript string literal (backslashes). */
export function expandText(text, vars, quote = false) {
  return String(text).replace(/\$\{(\w+)\}/g, (all, name) => (Object.hasOwn(vars, name) ? (quote ? JSON.stringify(String(vars[name])).slice(1, -1) : String(vars[name])) : all));
}

/** A path of this machine as the World Editor sees it: on Linux through Wine's Z: drive (we-drive's winePath). */
export const editorPath = (p, platform = process.platform) => (platform === "win32" ? p : `Z:${String(p).split("/").join("\\")}`);

/** The `${…}` names of `--type` text: `${REPO_WE}` and `${MAIN_WE}`, the checkouts as the editor's file dialogs take them. */
export const editorVars = (vars, platform = process.platform) =>
  Object.fromEntries(Object.entries(vars).filter(([k]) => k === "REPO" || k === "MAIN").map(([k, v]) => [`${k}_WE`, editorPath(v, platform)]));

/** One World Editor step of a spec as the arguments we-drive takes: "--key d" or ["--key", "d"] or ["--wait-ready"].
 *  A `--type` text gets `${REPO_WE}` / `${MAIN_WE}` (editorVars) filled in; an `--open` map (a second map opened in
 *  the same editor, e.g. to paste what was copied in the input) is a path as input.map's (expandPath: `${REPO}`,
 *  `${MAIN}`, else the spec's folder); parseSpec waits for it with a --wait-ready after it. */
function weStep(step, where, vars = {}, specDir = ".", pathVars = {}) {
  const tokens = typeof step === "string" ? [step.slice(0, /\s/.test(step) ? step.search(/\s/) : step.length), ...(/\s/.test(step) ? [step.slice(step.search(/\s/)).trim()] : [])] : step;
  if (!Array.isArray(tokens) || !tokens.length || tokens.some((t) => typeof t !== "string") || tokens.length > 2 || !tokens[0].startsWith("--")) {
    throw new Error(`${where}: a World Editor step is "--step value" or ["--step", "value"], got ${JSON.stringify(step)}`);
  }
  if (["--map", "--start", "--save", "--save-shadows", "--close", "--wait-ready", "--compare-ready", "--compare-ready-unlit", "--look"].includes(tokens[0])) {
    throw new Error(`${where}: ${tokens[0]} is done by we-compare itself (the map, the wait for it, the save and the close)`);
  }
  if (tokens[0] === "--open" && tokens.length === 2) return [tokens[0], expandPath(tokens[1], specDir, pathVars)];
  return tokens[0] === "--type" && tokens.length === 2 ? [tokens[0], expandText(tokens[1], vars)] : tokens;
}

/**
 * Palette settings of the World Editor that stay for the editor's session (a File > Open keeps them): specs of one mode
 * share one editor, so a spec that sets one away from the editor's start sets it back, else every later spec of the
 * run inherits it. Each: the click that sets it away and the click that sets it back (display positions, 1600x1000).
 * The terrain palette's Shape: water-brush-square left it square, and water-dungeon, water-black-citadel and
 * water-cliff-append, later in the same editor, drew square strokes (branch we-shared-state, 2026-11-19).
 */
export const SESSION_TOGGLES = Object.freeze([
  { name: "the terrain palette's brush shape", away: "1424,624", awayIs: "square", back: "1392,624", backIs: "circle" },
]);

/** The SESSION_TOGGLES a spec's World Editor steps (weStep's form) leave set away: the last of its clicks is the
 *  "away" one. */
export function togglesLeft(steps) {
  return SESSION_TOGGLES.filter((t) => {
    const last = steps.findLast(([s, v]) => s === "--click" && (v === t.away || v === t.back));
    return last?.[1] === t.away;
  });
}

/** One Studio step; an `eval`'s `${REPO}` / `${MAIN}` become the checkouts' paths (quoted for a string literal). */
function studioStep(step, where, vars = {}) {
  if (!isObject(step)) throw new Error(`${where}: a Studio step is an object, got ${JSON.stringify(step)}`);
  const keys = Object.keys(step).filter((k) => STUDIO_STEPS.includes(k));
  if (keys.length !== 1) throw new Error(`${where}: a Studio step has exactly one of ${STUDIO_STEPS.join(", ")}, got ${JSON.stringify(step)}`);
  const k = keys[0];
  const bad = Object.keys(step).filter((x) => x !== k && !(k === "mcp" && x === "args") && !(k === "command" && x === "args"));
  if (bad.length) throw new Error(`${where}: unknown ${bad.join(", ")} in a "${k}" step`);
  if (k === "mcp" && typeof step.mcp !== "string") throw new Error(`${where}: "mcp" is a tool name`);
  if (k === "eval" && typeof step.eval !== "string") throw new Error(`${where}: "eval" is JavaScript source`);
  if (k === "sleep" && !(Number.isFinite(step.sleep) && step.sleep >= 0)) throw new Error(`${where}: "sleep" is milliseconds`);
  if (k === "open" && typeof step.open !== "string") throw new Error(`${where}: "open" is a project file`);
  if (k === "setting" && !(Array.isArray(step.setting) && step.setting.length === 2 && typeof step.setting[0] === "string")) throw new Error(`${where}: "setting" is [key, value]`);
  if (k === "ui" && !(Array.isArray(step.ui) && step.ui.every((x) => Array.isArray(x) && x.length))) throw new Error(`${where}: "ui" is a list of actions, each a list (["tool", "Paint:"], ...: we-compare-ui.mjs)`);
  if (k === "ui") checkUiActions(step.ui, `${where}: ui`);
  if (k === "command" && typeof step.command !== "string") throw new Error(`${where}: "command" is a command id`);
  if (k === "eval") {
    const paths = Object.fromEntries(Object.entries(vars).filter(([n]) => n === "REPO" || n === "MAIN"));
    return { eval: expandText(step.eval, paths, true) };
  }
  return step;
}

/**
 * Checks one spec (the parsed JSON) and fills in the defaults. `specDir` is its folder (relative paths), `vars` the
 * `${…}` values. Throws an Error naming what is wrong.
 *
 *   { "name": "…", "input": { "map": "x.w3x" } | { "new": { "name", "width", "height" }, "steps": [studio steps] },
 *     "we": { "mode": "sd|hd|de", "saveAccept": ["Warning"], "steps": ["--key d", …] },
 *     "studio": { "settings": { "key": value }, "steps": [{ "mcp": "tool", "args": {…} }, { "eval": "…" }, …] },
 *     "compare": ["war3map.w3i", { "file": "war3map.wpm", "as": "wpm", "expect": "differs" }], "limit": 20 }
 */
export function parseSpec(raw, specDir, vars = {}, label = "spec", { differsWithoutPaths = new Set() } = {}) {
  if (!isObject(raw)) throw new Error(`${label}: a spec is an object`);
  const name = raw.name;
  if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error(`${label}: "name" is needed (letters, digits, . _ -; it names the folder)`);
  if (RESERVED_NAMES.includes(name.toLowerCase())) throw new Error(`${label}: the name ${name} is one of we-compare's own folders (${RESERVED_NAMES.join(", ")})`);
  const where = `${label} (${name})`;
  const unknown = Object.keys(raw).filter((k) => !["name", "description", "input", "we", "studio", "compare", "limit", "serial", "exports"].includes(k));  if (unknown.length) throw new Error(`${where}: unknown key ${unknown.join(", ")}`);
  if (raw.serial !== undefined && typeof raw.serial !== "boolean") throw new Error(`${where}: serial is true or false`);
  const input = raw.input;
  if (!isObject(input)) throw new Error(`${where}: "input" is needed: { "map": … } or { "new": { name, width, height } }`);
  let parsedInput;
  if (typeof input.map === "string") {
    if (input.new || input.steps) throw new Error(`${where}: "input" is a map or a new map, not both`);
    parsedInput = { map: expandPath(input.map, specDir, vars) };
    // The generator of a missing input map: a make-*.mjs of tests/fixtures/we-specs taking <w3proj cli> <game folder>.
    if (input.make !== undefined) {
      if (typeof input.make !== "string" || !/^make-[\w.-]+\.mjs$/.test(input.make)) throw new Error(`${where}: input.make is the file name of a make-*.mjs in tests/fixtures/we-specs`);
      parsedInput.make = input.make;
    }
  } else if (isObject(input.new)) {
    const n = input.new;
    if (typeof n.name !== "string" || !Number.isInteger(n.width) || !Number.isInteger(n.height)) throw new Error(`${where}: input.new wants name, width and height`);
    parsedInput = { new: n, steps: (input.steps ?? []).map((s, i) => studioStep(s, `${where}: input.steps[${i}]`, vars)) };
  } else throw new Error(`${where}: "input" needs "map" (a path) or "new"`);
  const we = raw.we ?? {};
  if (!isObject(we)) throw new Error(`${where}: "we" is an object`);
  if (we.mode !== undefined && !["sd", "hd", "de"].includes(we.mode)) throw new Error(`${where}: we.mode is sd, hd or de`);
  if (we.from !== undefined && !["input", "studio"].includes(we.from)) throw new Error(`${where}: we.from is input (the spec's map) or studio (the map Studio saved: does the editor open and re-save it unchanged?)`);
  if (we.saveAccept !== undefined && !(Array.isArray(we.saveAccept) && we.saveAccept.every((t) => typeof t === "string" && t && !t.includes(",")))) throw new Error(`${where}: we.saveAccept is a list of dialog titles`);
  const unknownWe = Object.keys(we).filter((k) => !["mode", "from", "saveAccept", "save", "steps", "freshEditor", "expectCrash", "prefs", "renderer", "frameCap", "nullAudio", "why"].includes(k));
  if (unknownWe.length) throw new Error(`${where}: unknown we.${unknownWe.join(", we.")}`);
  for (const k of ["freshEditor", "expectCrash", "nullAudio"]) if (we[k] !== undefined && typeof we[k] !== "boolean") throw new Error(`${where}: we.${k} is true or false`);
  if (we.renderer !== undefined && !["software", "gpu"].includes(we.renderer)) throw new Error(`${where}: we.renderer is software or gpu (the editor's renderer for this spec, whatever we-compare's --renderer auto would pick)`);
  if (we.frameCap !== undefined && !(Number.isInteger(we.frameCap) && we.frameCap >= 0 && we.frameCap <= 9999)) throw new Error(`${where}: we.frameCap is a whole number of frames a second, 0 for none (we-drive --frame-cap for this spec's editor)`);
  if (we.why !== undefined && typeof we.why !== "string") throw new Error(`${where}: we.why is text (a comment: why the renderer or the frame cap is forced)`);
  if (we.save !== undefined && !["plain", "shadows"].includes(we.save)) throw new Error(`${where}: we.save is plain (Ctrl+S) or shadows (File > Calculate Shadows and Save Map)`);
  const prefs = parsePrefs(we.prefs, `${where}: we.prefs`);
  const studio = raw.studio ?? {};
  if (!isObject(studio)) throw new Error(`${where}: "studio" is an object`);
  if (studio.settings !== undefined && !isObject(studio.settings)) throw new Error(`${where}: studio.settings is an object`);
  const compare = (raw.compare ?? []).map((c, i) => {
    const e = typeof c === "string" ? { file: c } : c;
    // A file in a folder of the map (`_Locales\deDE.w3mod\war3map.wts`) is read from the saved archive by its name: its
    // bytes only (the unpack's forms are the root's files).
    const inFolder = isObject(e) && typeof e.file === "string" && e.as === "bytes" && /^[^\\/]+(\\[^\\/]+)+$/.test(e.file);
    if (!isObject(e) || typeof e.file !== "string" || !e.file || (/[\\/]/.test(e.file) && !inFolder)) {
      throw new Error(`${where}: compare[${i}] is a file name of the map (no folders; an archive path with \\ only "as": "bytes")`);
    }
    if (e.as !== undefined && !KINDS.includes(e.as)) throw new Error(`${where}: compare[${i}].as is one of ${KINDS.join(", ")}`);
    if (e.expect !== undefined && !["match", "differs"].includes(e.expect)) throw new Error(`${where}: compare[${i}].expect is match or differs`);
    if (e.tolerance !== undefined) checkTolerance(e.tolerance, `${where}: compare[${i}].tolerance`);
    if (e.ignore !== undefined && !(Array.isArray(e.ignore) && e.ignore.every((x) => typeof x === "string" && x))) throw new Error(`${where}: compare[${i}].ignore is a list of paths ("doodads[3].scale", "units[].itemTable")`);
    if (e.expectPaths !== undefined) {
      if (!(Array.isArray(e.expectPaths) && e.expectPaths.length && e.expectPaths.every((x) => typeof x === "string" && x))) throw new Error(`${where}: compare[${i}].expectPaths is a list of paths that must all differ ("players[].start")`);
      if (e.expect !== "differs") throw new Error(`${where}: compare[${i}].expectPaths goes with "expect": "differs"`);
    }
    // expectLines: the text kinds' expectPaths (text-set only: a line's position means nothing there), the lines only
    // the World Editor's save or only Studio's may have, as regular expressions per side.
    if (e.expectLines !== undefined) {
      const x = e.expectLines;
      const list = (v) => v === undefined || (Array.isArray(v) && v.every((p) => typeof p === "string" && p));
      if (!isObject(x) || Object.keys(x).some((k) => k !== "we" && k !== "studio") || !list(x.we) || !list(x.studio) || !((x.we?.length ?? 0) + (x.studio?.length ?? 0))) throw new Error(`${where}: compare[${i}].expectLines is { "we": [regex, …], "studio": [regex, …] }: the lines only that side's save has`);
      for (const p of [...(x.we ?? []), ...(x.studio ?? [])]) { try { new RegExp(p); } catch (err) { throw new Error(`${where}: compare[${i}].expectLines: ${JSON.stringify(p)} is not a regular expression: ${err.message}`); } }
      if (e.expect !== "differs") throw new Error(`${where}: compare[${i}].expectLines goes with "expect": "differs"`);
      if (e.as !== "text-set") throw new Error(`${where}: compare[${i}].expectLines goes with "as": "text-set"`);
    }
    // expectCorners (w3e only): the expectPaths of a difference whose exact corners change from run to run or cover
    // the whole map: rules naming where (a box of corners), which fields and which values, and how many corners.
    if (e.expectCorners !== undefined) {
      checkExpectCorners(e.expectCorners, `${where}: compare[${i}].expectCorners`);
      if (e.expect !== "differs") throw new Error(`${where}: compare[${i}].expectCorners goes with "expect": "differs"`);
      if (e.as !== "w3e") throw new Error(`${where}: compare[${i}].expectCorners goes with "as": "w3e"`);
    }
    // minCount (unit-ids only): each save must hold at least this many objects (unit-ids compares no counts).
    if (e.minCount !== undefined) {
      if (!Number.isInteger(e.minCount) || e.minCount < 1) throw new Error(`${where}: compare[${i}].minCount is a whole number of 1 or more`);
      if (e.as !== "unit-ids") throw new Error(`${where}: compare[${i}].minCount goes with "as": "unit-ids"`);
    }
    const unknownKey = Object.keys(e).filter((k) => !["file", "as", "expect", "tolerance", "ignore", "expectPaths", "expectLines", "expectCorners", "lines", "minCount"].includes(k));
    if (e.lines !== undefined) {
      if (typeof e.lines !== "string" || !e.lines) throw new Error(`${where}: compare[${i}].lines is a regular expression (only the lines matching it are compared)`);
      try { new RegExp(e.lines); } catch (x) { throw new Error(`${where}: compare[${i}].lines is not a regular expression: ${x.message}`); }
      if (e.as !== "text" && e.as !== "text-set") throw new Error(`${where}: compare[${i}].lines goes with "as": "text" or "text-set"`);
    }
    if (unknownKey.length) throw new Error(`${where}: compare[${i}]: unknown key ${unknownKey.join(", ")}`);
    // A kind compared as text, bytes or cells has no use for these: refused, so a spec never believes it is applied.
    const kind = e.as ?? "auto";
    for (const opt of ["tolerance", "ignore", "expectPaths"]) {
      if (opt === "expectPaths" && e[opt] !== undefined && POSITION_KINDS.includes(kind)) {
        for (const p of e[opt]) if (!parsePosition(kind, p)) throw new Error(`${where}: compare[${i}].expectPaths: ${JSON.stringify(p)} is not ${kind === "wpm" ? 'a cell "x,y" or a box "x0,y0-x1,y1"' : 'a line "12" or a range "10-20"'} (as "${kind}")`);
        continue;
      }
      if (e[opt] !== undefined && kind !== "auto" && !JSON_KINDS.includes(kind)) throw new Error(`${where}: compare[${i}].${opt} has no effect on "as": "${kind}" (only on ${JSON_KINDS.join(", ")})`);
    }
    // "differs" without expectPaths passes on ANY difference, also when the World Editor's steps never applied:
    // refused, except for the entries of tests/we-compare/differs-without-paths.json (written before the rule; that
    // list only shrinks). On a JSON kind the way out is expectPaths; on text, text-set, text-exact, bytes and wpm,
    // which can't name paths, it is a JSON kind of the file, or "lines" narrowed to what must match.
    if (e.expect === "differs" && !e.expectPaths && !e.expectLines && !e.expectCorners && differsWithoutPaths !== "any" && !differsWithoutPaths.has(`${name} ${e.file}`)) {
      if (takesPaths(kind, e.file)) throw new Error(`${where}: compare[${i}] (${e.file}) expects "differs" without "expectPaths": name the paths that must differ (any difference would pass, also a World Editor step that missed)`);
      throw new Error(`${where}: compare[${i}] (${e.file}, as ${kind === "auto" ? `auto: ${autoKind(e.file, null)}` : kind}) expects "differs" on a kind that can't name what differs: any difference would pass, also a World Editor step that missed. Compare it as a JSON kind with "expectPaths", as text-set with "expectLines", or narrow it with "lines" to what must match`);
    }
    return { file: e.file, as: kind, expect: e.expect ?? "match", tolerance: e.tolerance ?? 0, ignore: e.ignore ?? [], ...(e.expectPaths ? { expectPaths: e.expectPaths } : {}), ...(e.expectLines ? { expectLines: e.expectLines } : {}), ...(e.expectCorners ? { expectCorners: e.expectCorners } : {}), ...(e.lines ? { lines: e.lines } : {}), ...(e.minCount ? { minCount: e.minCount } : {}) };
  });
  const exports = parseExports(raw.exports, where);
  if (!compare.length && !exports.length) throw new Error(`${where}: "compare" names at least one file`);
  const dup = compare.map((c) => c.file.toLowerCase()).filter((f, i, a) => a.indexOf(f) !== i);
  if (dup.length) throw new Error(`${where}: compare names ${dup[0]} twice`);
  if (raw.limit !== undefined && !(Number.isInteger(raw.limit) && raw.limit > 0)) throw new Error(`${where}: limit is a positive whole number`);
  const weSteps = (we.steps ?? []).flatMap((s, i) => {
    // An opened map is waited for as the input is (--wait-ready, which a spec can't give itself).
    const step = weStep(s, `${where}: we.steps[${i}]`, editorVars(vars), specDir, vars);
    return step[0] === "--open" ? [step, ["--wait-ready"]] : [step];
  });
  const left = togglesLeft(weSteps);
  if (left.length) {
    const t = left[0];
    throw new Error(`${where}: we.steps leave ${t.name} ${t.awayIs} (--click ${t.away}): it stays for the editor's session, which the next specs share; click ${t.back} (${t.backIs}) after the stroke`);
  }
  return {
    name,
    description: raw.description ?? "",
    input: parsedInput,
    we: {
      mode: we.mode ?? "sd", from: we.from ?? "input", saveAccept: we.saveAccept ?? [], steps: weSteps,
      save: we.save ?? "plain", freshEditor: we.freshEditor ?? false, expectCrash: we.expectCrash ?? false, prefs, renderer: we.renderer ?? null,
      frameCap: we.frameCap ?? null, nullAudio: we.nullAudio ?? false,
    },
    studio: { settings: studio.settings ?? {}, steps: (studio.steps ?? []).map((s, i) => studioStep(s, `${where}: studio.steps[${i}]`, vars)) },
    compare,
    exports,
    limit: raw.limit ?? 10,
    files: checkoutFiles(raw, vars, specDir),
    // A World Editor part a second editor at the same time could disturb: run on slot 0 with every slot's lock held.
    serial: raw.serial ?? false,
  };
}

/** The boxes of the editor's Export Minimap dialog (we-drive EXPORT_BOXES) and Studio's option each stands for. */
export const EXPORT_BOX_OPTIONS = Object.freeze({
  terrain: "terrain", water: "water", blight: "blight", pathing: "pathing", doodads: "doodads", units: "units", regions: "regions", icons: "icons", camps: "camps", playable: "playableOnly",
});

/**
 * `exports`: pictures made by Export Minimap on both sides and compared as the minimap kind (blocks of `block` pixels,
 * default 4, within `tolerance` per channel, default 8): [{ "name": "camps", "boxes": "terrain,water,doodads,camps,playable",
 * "tolerance": 8, "block": 4 }]. `boxes` are the ticked boxes (we-drive --export-options; the rest unticked), the same
 * for Studio's options. Returned with `studio`: Studio's options (all of them given).
 */
export function parseExports(list, where = "spec") {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new Error(`${where}: "exports" is a list`);
  const names = new Set();
  return list.map((e, i) => {
    const w = `${where}: exports[${i}]`;
    if (!isObject(e)) throw new Error(`${w} is an object`);
    const bad = Object.keys(e).filter((k) => !["name", "boxes", "tolerance", "block"].includes(k));
    if (bad.length) throw new Error(`${w}: unknown key ${bad.join(", ")}`);
    if (typeof e.name !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(e.name)) throw new Error(`${w}: "name" is lower case letters, digits and - (it names the pictures' files)`);
    if (names.has(e.name)) throw new Error(`${w}: the name ${e.name} is used twice`);
    names.add(e.name);
    if (typeof e.boxes !== "string") throw new Error(`${w}: "boxes" is the ticked boxes of the dialog, e.g. "terrain,water,doodads,playable"`);
    const boxes = e.boxes.split(",").map((b) => b.trim()).filter(Boolean);
    const unknown = boxes.filter((b) => !Object.hasOwn(EXPORT_BOX_OPTIONS, b));
    if (unknown.length) throw new Error(`${w}: unknown box ${unknown.join(", ")} (${Object.keys(EXPORT_BOX_OPTIONS).join(", ")})`);
    if (e.tolerance !== undefined && !(Number.isFinite(e.tolerance) && e.tolerance >= 0)) throw new Error(`${w}: "tolerance" is a number, 0 or more`);
    if (e.block !== undefined && !(Number.isInteger(e.block) && e.block >= 1 && e.block <= 64)) throw new Error(`${w}: "block" is a whole number of pixels, 1 to 64`);
    return {
      name: e.name, boxes: boxes.join(","), tolerance: e.tolerance ?? 8, block: e.block ?? 4,
      studio: { ...Object.fromEntries(Object.entries(EXPORT_BOX_OPTIONS).map(([box, option]) => [option, boxes.includes(box)])), size: 256, smooth: true },
    };
  });
}

/** A picture's file as the spec's folder holds it: the editor's TGA, Studio's PNG. */
export const exportFile = (specName, exp, side) => `${side === "we" ? "we" : "studio"}-${exp.name}.${side === "we" ? "tga" : "png"}`;

/**
 * An export picture of both sides compared: `we` and `studio` are the files' bytes (null: the file wasn't written), `decode`
 * reads a TGA/BLP/DDS (the app's decodeImage), `decodePng` a PNG. Returned as a compare result (`file` "export:<name>").
 */
export function compareExport(exp, we, studio, { limit = 10, decode, decodePng }) {
  const file = `export:${exp.name}`;
  const view = (bytes, who) => {
    const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
    try { return { json: minimapView(png ? decodePng(bytes) : decode(new Uint8Array(bytes), "x.tga").mip(0), exp.block) }; } catch (e) { throw new Error(`${who}'s picture: ${e.message}`); }
  };
  let sides;
  try { sides = [we && view(we, "the World Editor"), studio && view(studio, "Studio")]; } catch (e) { return { file, kind: "minimap", expect: "match", status: "ERROR", count: 1, diffs: [{ text: e.message }] }; }
  return { expect: "match", ...compareFile(file, "minimap", sides[0], sides[1], limit, exp.tolerance, [], []) };
}

/**
 * `we.prefs`: { "Section": { "Key": "value" } } of the editor's WorldEditPreferences.txt, written before each start of
 * the editor the spec runs in (we-drive --pref). Returned as a sorted list of "Section/Key=value" (we-drive's form, and
 * the key of the spec's editor group: specs with other prefs never share an editor). Values are strings or numbers.
 */
export function parsePrefs(prefs, where = "we.prefs") {
  if (prefs === undefined) return [];
  if (!isObject(prefs)) throw new Error(`${where} is { "Section": { "Key": "value" } } (WorldEditPreferences.txt)`);
  const out = [];
  for (const [section, keys] of Object.entries(prefs)) {
    if (!section || /[/\]\[\r\n]/.test(section) || !isObject(keys)) throw new Error(`${where}: "${section}" is a section name (no / [ ]) holding { "Key": "value" }`);
    for (const [key, value] of Object.entries(keys)) {
      if (!key || /[=\r\n]/.test(key) || key !== key.trim()) throw new Error(`${where}.${section}: "${key}" is a key name (no =, no line break, no space at its ends)`);
      if (!(typeof value === "string" || Number.isFinite(value)) || /[\r\n]/.test(String(value))) throw new Error(`${where}.${section}.${key}: a value is a string or a number on one line`);
      out.push(`${section}/${key}=${value}`);
    }
  }
  return out.sort();
}

/** A "tolerance": a number of 0 or more, or { "path pattern": number, "default": number } (pathPattern; "default"
 *  for every other path, 0 when left out). Throws naming what is wrong. */
export function checkTolerance(t, where = "tolerance") {
  const ok = (v) => Number.isFinite(v) && v >= 0;
  if (typeof t === "number") { if (!ok(t)) throw new Error(`${where} is a number of 0 or more (numbers within it count as equal)`); return; }
  if (!isObject(t) || !Object.keys(t).length) throw new Error(`${where} is a number of 0 or more, or { "path pattern": number, "default": number }`);
  for (const [k, v] of Object.entries(t)) if (!k || !ok(v)) throw new Error(`${where}: "${k}" wants a number of 0 or more`);
}

/** The fields of a corner in the "w3e" kind's form (readW3e without the variations). */
export const W3E_CORNER_FIELDS = ["ground", "water", "edge", "texture", "ramp", "blight", "wet", "boundary", "cliffType", "layer"];

/**
 * "expectCorners" (w3e): a list of rules, each { "box": [x0, y0, x1, y1] (corners, both ends included; left out: the
 * whole map), "fields": ["texture", …] (W3E_CORNER_FIELDS), "we": n, "studio": n, "delta": n (optional: every claimed
 * field's value in the World Editor's save, in Studio's, or the World Editor's minus Studio's), "corners": [min, max]
 * (how many corners the rule claims) }. At least one rule wants a corner (min of 1 or more): a "differs" names
 * something that must differ. Throws naming what is wrong.
 */
export function checkExpectCorners(rules, where = "expectCorners") {
  const int = (v) => Number.isInteger(v);
  if (!Array.isArray(rules) || !rules.length) throw new Error(`${where} is a list of rules: { "box": [x0, y0, x1, y1], "fields": [...], "corners": [min, max] }`);
  rules.forEach((r, i) => {
    const at = `${where}[${i}]`;
    if (!isObject(r)) throw new Error(`${at} is an object`);
    const unknown = Object.keys(r).filter((k) => !["box", "fields", "we", "studio", "delta", "corners"].includes(k));
    if (unknown.length) throw new Error(`${at}: unknown key ${unknown.join(", ")}`);
    if (r.box !== undefined && !(Array.isArray(r.box) && r.box.length === 4 && r.box.every((v) => int(v) && v >= 0) && r.box[0] <= r.box[2] && r.box[1] <= r.box[3])) throw new Error(`${at}.box is [x0, y0, x1, y1]: corners, x0 <= x1, y0 <= y1`);
    if (!(Array.isArray(r.fields) && r.fields.length && r.fields.every((f) => W3E_CORNER_FIELDS.includes(f)))) throw new Error(`${at}.fields is a list of corner fields (${W3E_CORNER_FIELDS.join(", ")})`);
    for (const k of ["we", "studio", "delta"]) if (r[k] !== undefined && !Number.isFinite(r[k])) throw new Error(`${at}.${k} is a number`);
    if (!(Array.isArray(r.corners) && r.corners.length === 2 && r.corners.every((v) => int(v) && v >= 0) && r.corners[0] <= r.corners[1])) throw new Error(`${at}.corners is [min, max]: how many corners the rule claims`);
  });
  if (!rules.some((r) => r.corners[0] >= 1)) throw new Error(`${where}: no rule wants a corner (corners [0, …] on every one): a "differs" would pass on nothing named`);
}

/**
 * The matcher of "expectCorners" rules (checked) for diffJson: `claim(path, we, studio)` takes a difference of the w3e
 * form ("corners.12,30.texture") and says whether a rule claims it (the first rule whose box, field and values fit);
 * `missing()` lists the rules whose count of claimed corners is outside their range, `counts()` each rule's count.
 */
export function cornerClaims(rules) {
  const seen = rules.map(() => new Set());
  const claim = (path, we, studio) => {
    const m = /^corners\.(\d+),(\d+)\.(\w+)$/.exec(path);
    if (!m) return false;
    const x = Number(m[1]), y = Number(m[2]), field = m[3];
    const i = rules.findIndex((r) => r.fields.includes(field)
      && (!r.box || (x >= r.box[0] && y >= r.box[1] && x <= r.box[2] && y <= r.box[3]))
      && (r.we === undefined || we === r.we) && (r.studio === undefined || studio === r.studio)
      && (r.delta === undefined || (typeof we === "number" && typeof studio === "number" && we - studio === r.delta)));
    if (i < 0) return false;
    seen[i].add(`${x},${y}`);
    return true;
  };
  const counts = () => seen.map((s) => s.size);
  const missing = () => rules.flatMap((r, i) => (seen[i].size < r.corners[0] || seen[i].size > r.corners[1] ? [`expectCorners[${i}] (${r.fields.join(", ")}${r.box ? ` in ${r.box[0]},${r.box[1]} to ${r.box[2]},${r.box[3]}` : ""}): ${seen[i].size} corners, wants ${r.corners[0]} to ${r.corners[1]}`] : []));
  return { claim, counts, missing };
}

/**
 * A tolerance as a function of the path: the number for every path, or for the object form the value of the longest
 * pattern that matches the path (the most specific; "doodads[].z" over "doodads"), else "default" (0 when absent).
 */
export function toleranceAt(t) {
  if (typeof t === "function") return t;
  if (!isObject(t)) { const n = t ?? 0; return () => n; }
  const rules = Object.entries(t).filter(([k]) => k !== "default").map(([k, v]) => ({ re: pathPattern(k), len: k.length, v })).sort((a, b) => b.len - a.len);
  const fallback = t.default ?? 0;
  return (path) => { for (const r of rules) if (r.re.test(path)) return r.v; return fallback; };
}

/** Whether a tolerance would change anything: a number above 0, or an object with any value above 0. */
const toleranceUsed = (t) => (isObject(t) ? Object.values(t).some((v) => v > 0) : t > 0);

/**
 * The files of the checkouts a spec's "--type" texts and evals name (`${REPO}/…`, `${MAIN}/…`, `${REPO_WE}\…`,
 * `${MAIN_WE}\…`), as paths of this machine: a file picked in a dialog or handed to pickFiles that isn't there (one a
 * make-*.mjs writes into target/) would make both sides import nothing and match. we-compare stops the spec before
 * the run instead, as for a missing input map.
 */
export function checkoutFiles(raw, vars, specDir = ".") {
  const texts = [];
  const found = new Set();
  for (const s of raw.we?.steps ?? []) {
    // A map the editor opens in the spec (weStep's --open), wherever it is.
    const open = typeof s === "string" && /^--open\s/.test(s) ? s.replace(/^--open\s+/, "") : Array.isArray(s) && s[0] === "--open" && typeof s[1] === "string" ? s[1] : null;
    if (open !== null) found.add(expandPath(open, specDir, vars));
    if (typeof s === "string" && /^--type\s/.test(s)) texts.push(s.replace(/^--type\s+/, ""));
    else if (Array.isArray(s) && s[0] === "--type" && typeof s[1] === "string") texts.push(s[1]);
  }
  for (const s of [...(raw.input?.steps ?? []), ...(raw.studio?.steps ?? [])]) if (isObject(s) && typeof s.eval === "string") texts.push(s.eval);
  for (const t of texts) {
    for (const m of t.matchAll(/\$\{(REPO|MAIN)(?:_WE)?\}((?:[\\/][^\\/'"`\s,;()[\]{}<>|*?]+)+)/g)) {
      if (!Object.hasOwn(vars, m[1])) continue;
      found.add(join(vars[m[1]], ...m[2].split(/[\\/]/).filter(Boolean)));
    }
  }
  return [...found];
}

/** A spec file's text: one spec or an array of them. Names must differ. */
export function parseSpecFile(text, file, vars = {}, options = {}) {
  let raw;
  try { raw = JSON.parse(text); } catch (e) { throw new Error(`${file}: not JSON: ${e.message}`); }
  const list = Array.isArray(raw) ? raw : [raw];
  const specs = list.map((r, i) => parseSpec(r, dirname(file), vars, `${file}${Array.isArray(raw) ? `[${i}]` : ""}`, options));
  const dup = duplicateName(specs);
  if (dup) throw new Error(`${file}: two specs are named ${dup}`);
  return specs;
}

/** --shard's "i/n" (1 <= i <= n <= 64) as { index, count }. */
export function parseShard(v) {
  const m = /^([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(String(v ?? ""));
  if (!m || Number(m[1]) > Number(m[2]) || Number(m[2]) > 64) throw new Error(`--shard wants i/n with 1 <= i <= n <= 64, got ${JSON.stringify(v)}`);
  return { index: Number(m[1]), count: Number(m[2]) };
}

/**
 * Which spec files shard `index` of `count` runs: `files` is [{ file, specs }] (specs: how many the file holds). A file
 * stays whole (its specs run in their order in one editor: a spec may build on the one before), and the files are
 * dealt out by their spec counts, most first (ties by file name, then path), each to the shard with the fewest specs
 * so far (ties: the lowest). The same list of files gives every run the same split whatever the order they were named
 * in, and the n shards together hold every file exactly once. Returns the files of the shard, in the order given.
 */
export function shardFiles(files, index, count) {
  const name = (f) => f.file.split(/[\\/]/).pop();
  const order = [...files].sort((a, b) => b.specs - a.specs || (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const load = new Array(count).fill(0), mine = new Set();
  for (const f of order) {
    let at = 0;
    for (let i = 1; i < count; i++) if (load[i] < load[at]) at = i;
    load[at] += f.specs;
    if (at === index - 1) mine.add(f.file);
  }
  return files.filter((f) => mine.has(f.file)).map((f) => f.file);
}

/** Whether a compare entry of this kind can name expectPaths: the JSON kinds, and "auto" on a file auto doesn't take as
 *  text or a pathing map (it is then the codecs' JSON or bytes; we-compare can't know which before the run). */
export const takesPaths = (kind, file) => JSON_KINDS.includes(kind) || (kind === "auto" && autoKind(file, null) === "bytes");

/** The file of the "differs" entries without expectPaths that are let through, under the checkout `repoDir`. */
export const differsAllowlistPath = (repoDir) => join(repoDir, "tests", "we-compare", "differs-without-paths.json");
/** The allowlist's two sections, each a list of "spec-name file": `entries` (JSON kinds, which could name expectPaths)
 *  and `textEntries` (text, text-set, text-exact, bytes, wpm: no paths to name). */
export function readDiffersAllowlistSections(repoDir) {
  const raw = JSON.parse(readFileSync(differsAllowlistPath(repoDir), "utf8"));
  const list = (k) => {
    if (!Array.isArray(raw[k]) || !raw[k].every((e) => typeof e === "string" && / /.test(e))) throw new Error(`${differsAllowlistPath(repoDir)}: "${k}" is a list of "spec-name file"`);
    return new Set(raw[k]);
  };
  return { entries: list("entries"), textEntries: list("textEntries") };
}

/** The allowlist (both sections) as one Set, for parseSpec's `differsWithoutPaths`. */
export function readDiffersAllowlist(repoDir) {
  const { entries, textEntries } = readDiffersAllowlistSections(repoDir);
  return new Set([...entries, ...textEntries]);
}

/**
 * The make-*.mjs generator (`gens`: [{ name, text }]) that writes the input map `map`, or null: only for a map under
 * <repo>/target/. The generator names its output folder and the file, either literally or as a template
 * (`melee-valid-${name}.w3x`): then the template's fixed prefix and suffix fit the file and the case name between them
 * appears in the generator.
 */
export function generatorOf(map, repoDir, gens) {
  const rel = relative(join(repoDir, "target"), map);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  const folder = basename(dirname(map));
  const file = basename(map);
  const templated = (g) => [...g.matchAll(/([\w.-]*)\$\{[^}]+\}([\w.-]*)/g)].some(([, pre, post]) => {
    if (!pre && !post) return false;
    if (!file.startsWith(pre) || !file.endsWith(post) || file.length <= pre.length + post.length) return false;
    return g.includes(file.slice(pre.length, file.length - post.length));
  });
  return gens.find((g) => g.text.includes(folder) && (g.text.includes(file) || templated(g.text)))?.name ?? null;
}

/** Every settings key a spec changes in Studio: its studio.settings and its "setting" steps (input and studio). */
export function settingKeys(spec) {
  const steps = [...(spec.input.steps ?? []), ...spec.studio.steps];
  return [...new Set([...Object.keys(spec.studio.settings), ...steps.filter((s) => s.setting).map((s) => s.setting[0])])];
}

/**
 * The files `w3proj verify` (unpack, pack in memory, compare) says don't come back the same, from its output:
 * { mismatched: [names] } for "FAIL <map> — mismatched: a, b", { error } for another FAIL, {} for none.
 */
export function verifyOutcome(stdout) {
  const fail = String(stdout).split("\n").find((l) => l.startsWith("FAIL "));
  if (!fail) return {};
  const m = /— mismatched: (.*)$/.exec(fail);
  return m ? { mismatched: m[1].split(",").map((s) => s.trim()).filter(Boolean) } : { error: fail.replace(/^FAIL .*? — /, "").trim() };
}

/**
 * The "parsed" results of a spec checked against the World Editor's save surviving the codecs: a file whose unpack and
 * pack don't give its bytes back is compared through a codec that loses or changes something, so its MATCH can't be
 * trusted: ERROR, naming it. `verify` is verifyOutcome's result; other results are returned as they are.
 */
export function applyRoundtrip(files, verify) {
  if (!verify.mismatched && !verify.error) return files;
  return files.map((f) => {
    if (f.kind !== "parsed" || f.status === "ERROR" || f.status === "MISSING") return f;
    const why = verify.error ? `the World Editor's save didn't go through unpack and pack: ${verify.error}` : verify.mismatched.some((n) => n.toLowerCase() === f.file.toLowerCase()) ? "the World Editor's save of this file doesn't come back the same from the codecs (w3proj verify): the parsed compare can't see what they lose" : null;
    return why ? { ...f, status: "ERROR", count: 1, diffs: [{ text: why }, ...(f.diffs ?? [])] } : f;
  });
}

/** The first name two specs share, any case (each names a folder, and Windows' folders don't tell case apart), or null. */
export function duplicateName(specs) {
  const names = specs.map((s) => s.name.toLowerCase());
  const i = names.findIndex((n, j) => names.indexOf(n) !== j);
  return i < 0 ? null : specs[i].name;
}

/** --only a,b: the specs of `specs` with those names (any case, as the names are folders), in their order. A name no
 *  spec has is an error that lists the names there are. */
export function selectSpecs(specs, names) {
  const want = names.map((n) => n.toLowerCase());
  const have = new Set(specs.map((s) => s.name.toLowerCase()));
  const unknown = names.filter((n) => !have.has(n.toLowerCase()));
  if (unknown.length) throw new Error(`--only: no spec named ${unknown.join(", ")}; the specs are: ${specs.map((s) => s.name).join(", ")}`);
  return specs.filter((s) => want.includes(s.name.toLowerCase()));
}

// ---------------------------------------------------------------- comparing

const show = (v) => {
  const s = typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v);
  return s === undefined ? "(absent)" : s.length > 60 ? `${s.slice(0, 57)}...` : s;
};

/**
 * Field by field difference of two parsed JSON documents: { equal, count, entries, diffs }. Every differing leaf is one
 * difference with its path (`doodads[3].angle`); a list of another length also counts its extra entries, one each
 * ("doodads[210]: WE absent, Studio {…}"). `entries` counts the differing elements of the top-level lists ({ list: { total, differing } }).
 * `a` is the World Editor's, `b` Studio's. `limit` is how many differences are kept in `diffs` (the count is all).
 *
 * `tolerance` is a number, { "path pattern": number, "default": number } (toleranceAt: the longest matching pattern
 * wins), or a function of the path giving one (the minimap: its blocks only). `ignore` and
 * `expectPaths` are path patterns (pathPattern). Also returned: `ignoreUnmatched`, the ignore patterns that name no path
 * of either document (a typo, or a field that is gone: it ignores nothing); with `expectPaths`, `expectMissing` (the
 * expected paths that don't differ) and `unexpected` ({ count, paths }: differences outside them).
 */
export function diffJson(a, b, limit = 10, tolerance = 0, ignore = [], expectPaths = [], expectCorners = null) {
  const diffs = [];
  let count = 0;
  const entries = {};
  const tol = toleranceAt(tolerance);
  // Two numbers within `tolerance` of each other are the same (a known, bounded difference of the two editors).
  const same = (x, y, path) => x === y || (Number.isNaN(x) && Number.isNaN(y)) || (typeof x === "number" && typeof y === "number" && Math.abs(x - y) <= tol(path));
  // `ignore`: paths whose differences don't count (a known, named difference): "doodads[3].scale" (with everything below
  // it), "units[].itemTable" ([] is any index).
  const ignored = ignore.map(pathPattern);
  const unseen = new Set(ignored.keys());
  const see = (path) => { if (path) for (const i of unseen) if (ignored[i].test(path)) unseen.delete(i); };
  // Every path of a value that only one side has (for `ignoreUnmatched`).
  const seeAll = (v, path) => {
    if (!unseen.size) return;
    see(path);
    if (Array.isArray(v)) v.forEach((e, i) => seeAll(e, `${path}[${i}]`));
    else if (isObject(v)) for (const k of Object.keys(v)) seeAll(v[k], path ? `${path}.${k}` : k);
  };
  const expected = expectPaths.map(pathPattern);
  const expectHit = new Set();
  // expectCorners (w3e): a difference a corner rule claims is expected too (cornerClaims).
  const corners = expectCorners?.length ? cornerClaims(expectCorners) : null;
  const unexpected = { count: 0, paths: [] };
  const paths = [];
  const add = (path, x, y) => {
    seeAll(x, path);
    seeAll(y, path);
    if (ignored.some((re) => re.test(path))) return;
    count++;
    paths.push(path);
    if (diffs.length < limit) diffs.push({ path, we: x, studio: y });
    if (expected.length || corners) {
      const hits = expected.flatMap((re, i) => (re.test(path) ? [i] : []));
      for (const i of hits) expectHit.add(i);
      if (!hits.length && !corners?.claim(path, x, y)) { unexpected.count++; if (unexpected.paths.length < limit) unexpected.paths.push(path); }
    }
  };
  const walk = (x, y, path) => {
    if (unseen.size) see(path);
    if (Array.isArray(x) && Array.isArray(y)) {
      const n = Math.max(x.length, y.length);
      for (let i = 0; i < n; i++) {
        if (i >= x.length) add(`${path}[${i}]`, undefined, y[i]);
        else if (i >= y.length) add(`${path}[${i}]`, x[i], undefined);
        else walk(x[i], y[i], `${path}[${i}]`);
      }
    } else if (isObject(x) && isObject(y)) {
      for (const k of [...new Set([...Object.keys(x), ...Object.keys(y)])]) {
        if (!(k in x)) add(path ? `${path}.${k}` : k, undefined, y[k]);
        else if (!(k in y)) add(path ? `${path}.${k}` : k, x[k], undefined);
        else walk(x[k], y[k], path ? `${path}.${k}` : k);
      }
    } else if (!same(x, y, path)) add(path, x, y);
  };
  walk(a, b, "");
  // Entries of the top-level lists: how many of them differ (a list element is one entry, whatever fields differ).
  if (isObject(a) && isObject(b)) {
    for (const k of Object.keys(a)) {
      if (!Array.isArray(a[k]) || !Array.isArray(b[k])) continue;
      const hit = new Set();
      for (const p of paths) if (p.startsWith(`${k}[`)) hit.add(Number(p.slice(k.length + 1, p.indexOf("]", k.length))));
      const indices = [...hit].sort((m, n) => m - n);
      entries[k] = { total: Math.max(a[k].length, b[k].length), differing: indices.length, indices: indices.slice(0, 50) };
    }
  }
  return {
    equal: count === 0, count, entries, diffs: diffs.map((d) => ({ ...d, text: `${d.path}: WE ${show(d.we)}, Studio ${show(d.studio)}` })),
    ignoreUnmatched: [...unseen].map((i) => ignore[i]),
    ...(expected.length || corners ? { expectMissing: [...expectPaths.filter((p, i) => !expectHit.has(i)), ...(corners?.missing() ?? [])], unexpected } : {}),
    ...(corners ? { cornerCounts: corners.counts() } : {}),
  };
}

/** A path pattern of "ignore" / "expectPaths" as a RegExp: "doodads[3].scale" is that path and everything below it,
 *  "units[].itemTable" has [] for any index; every other character is itself. */
export function pathPattern(p) {
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${p.split("[]").map(escape).join("\\[\\d+\\]")}(?:$|[.[])`);
}

/** Bytes: { equal, count (differing positions, the extra length included), lengths, diffs (offsets) }. */
export function diffBytes(a, b, limit = 10) {
  const n = Math.min(a.length, b.length);
  const diffs = [];
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) { count++; if (diffs.length < limit) diffs.push({ offset: i, we: a[i], studio: b[i], text: `byte ${i} (0x${i.toString(16)}): WE 0x${a[i].toString(16).padStart(2, "0")}, Studio 0x${b[i].toString(16).padStart(2, "0")}` }); }
  }
  const extra = Math.abs(a.length - b.length);
  count += extra;
  if (extra && diffs.length < limit) diffs.push({ offset: n, text: `length: WE ${a.length} bytes, Studio ${b.length}` });
  return { equal: count === 0, count, lengths: [a.length, b.length], diffs };
}

/** The kinds whose "expectPaths" are positions, not JSON paths: text and text-exact name lines ("12", "10-20": 1-based,
 *  both ends included), wpm names cells ("3,4", "0,0-9,9": a box of cells, both corners included). */
export const POSITION_KINDS = ["text", "text-exact", "wpm"];

/** A position pattern of POSITION_KINDS as { lo, hi } (line range) or { lo: [x0, y0], hi: [x1, y1] } (cell box); null if malformed. */
export function parsePosition(kind, p) {
  if (kind === "wpm") {
    const m = /^(\d+),(\d+)(?:-(\d+),(\d+))?$/.exec(p);
    if (!m) return null;
    const [x0, y0] = [+m[1], +m[2]], [x1, y1] = m[3] === undefined ? [x0, y0] : [+m[3], +m[4]];
    return x0 <= x1 && y0 <= y1 ? { lo: [x0, y0], hi: [x1, y1] } : null;
  }
  const m = /^(\d+)(?:-(\d+))?$/.exec(p);
  if (!m) return null;
  const lo = +m[1], hi = m[2] === undefined ? lo : +m[2];
  return lo >= 1 && lo <= hi ? { lo, hi } : null;
}

/** expectPaths of the position kinds: `hits` are all the differences ({ at: line number or [x, y] or null, text }).
 *  Returns { expectMissing: the patterns no difference fell in, unexpected: { count, paths }: the differences in no
 *  pattern }, as diffJson does. */
function claimPositions(kind, patterns, hits, limit) {
  const boxes = patterns.map((p) => parsePosition(kind, p));
  const inside = (b, at) => (kind === "wpm" ? !!at && at[0] >= b.lo[0] && at[0] <= b.hi[0] && at[1] >= b.lo[1] && at[1] <= b.hi[1] : typeof at === "number" && at >= b.lo && at <= b.hi);
  const used = new Set();
  const unexpected = { count: 0, paths: [] };
  for (const h of hits) {
    const own = boxes.flatMap((b, i) => (b && inside(b, h.at) ? [i] : []));
    for (const i of own) used.add(i);
    if (!own.length) { unexpected.count++; if (unexpected.paths.length < limit) unexpected.paths.push(h.text); }
  }
  return { expectMissing: patterns.filter((p, i) => !used.has(i)), unexpected };
}

/** The pathing map (war3map.wpm: "MP3W", version, width, height, one flag byte per cell): differing cells with x, y and the flags.
 *  `expectPaths`: cells ("3,4") or boxes of cells ("0,0-9,9") that must differ, and nothing else may. */
export function diffWpm(a, b, limit = 10, expectPaths = []) {
  const head = (buf) => (buf.length >= 16 && buf.toString("latin1", 0, 4) === "MP3W" ? { version: buf.readUInt32LE(4), w: buf.readUInt32LE(8), h: buf.readUInt32LE(12) } : null);
  const ha = head(a), hb = head(b);
  if (!ha || !hb || ha.w !== hb.w || ha.h !== hb.h || a.length !== 16 + ha.w * ha.h || b.length !== 16 + hb.w * hb.h) {
    const r = diffBytes(a, b, limit);
    // No cells to name: with expectPaths every byte difference counts as outside them.
    const out = expectPaths.length ? claimPositions("wpm", expectPaths, Array.from({ length: r.count }, (_, k) => ({ at: null, text: r.diffs[k]?.text ?? "byte differs" })), limit) : {};
    return { ...r, ...out, note: "not two pathing maps of one size: compared as bytes" };
  }
  const cells = ha.w * ha.h;
  const diffs = [];
  const hits = [];
  let count = 0;
  for (let i = 0; i < cells; i++) {
    const x = a[16 + i], y = b[16 + i];
    if (x !== y) {
      count++;
      if (expectPaths.length) hits.push({ at: [i % ha.w, Math.floor(i / ha.w)], text: `cell (${i % ha.w}, ${Math.floor(i / ha.w)}): WE 0x${x.toString(16).padStart(2, "0")}, Studio 0x${y.toString(16).padStart(2, "0")}` });
      if (diffs.length < limit) {
        const cx = i % ha.w, cy = Math.floor(i / ha.w);
        diffs.push({ cell: [cx, cy], we: x, studio: y, text: `cell (${cx}, ${cy}): WE 0x${x.toString(16).padStart(2, "0")}, Studio 0x${y.toString(16).padStart(2, "0")}` });
      }
    }
  }
  const versionDiffers = ha.version !== hb.version;
  if (versionDiffers) { count++; diffs.unshift({ text: `version: WE ${ha.version}, Studio ${hb.version}` }); hits.push({ at: null, text: `version: WE ${ha.version}, Studio ${hb.version}` }); }
  return { equal: count === 0, count, cells, size: [ha.w, ha.h], diffs: diffs.slice(0, limit), ...(expectPaths.length ? claimPositions("wpm", expectPaths, hits, limit) : {}) };
}

/** Text by line: { equal, count (differing lines, the extra ones included), lines, diffs }. `exact`: lines are split at
 *  LF only, so a CR stays part of its line and CRLF against LF differs (text-exact: specs that pin line endings). */
export function diffText(a, b, limit = 10, exact = false, expectPaths = []) {
  const split = (t) => (exact ? t.split("\n") : t.split(/\r?\n/));
  const x = split(a), y = split(b);
  const n = Math.max(x.length, y.length);
  const diffs = [];
  const hits = [];
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (x[i] !== y[i]) {
      count++;
      const text = `line ${i + 1}: WE ${show(x[i])}, Studio ${show(y[i])}`;
      if (diffs.length < limit) diffs.push({ line: i + 1, text });
      if (expectPaths.length) hits.push({ at: i + 1, text });
    }
  }
  return { equal: count === 0, count, lines: [x.length, y.length], diffs, ...(expectPaths.length ? claimPositions("text", expectPaths, hits, limit) : {}) };
}

/**
 * Text as a set of lines, order ignored (the editor writes some lists, such as the items of CreateAllItems, in an order
 * the saved files don't keep): the lines only one side has, each counted with its multiplicity.
 * `expectLines` ({ we: [regex…], studio: [regex…] }, the text kinds' expectPaths): the lines only that side may have.
 * Every pattern has to match a line only its side has, and every line only one side has has to match a pattern of its
 * side; returned as `expectMissing` (the patterns no such line matched, "WE /re/") and `unexpected` ({ count, paths }:
 * the other lines, "Studio only: …").
 */
export function diffTextSet(a, b, limit = 10, expectLines = null) {
  const x = a.split(/\r?\n/), y = b.split(/\r?\n/);
  const left = new Map();
  for (const l of x) left.set(l, (left.get(l) ?? 0) + 1);
  const diffs = [];
  let count = 0;
  const sides = expectLines ? { WE: (expectLines.we ?? []).map((p) => [p, new RegExp(p)]), Studio: (expectLines.studio ?? []).map((p) => [p, new RegExp(p)]) } : null;
  const hit = new Set();
  const unexpected = { count: 0, paths: [] };
  const add = (side, l, n) => {
    count += n;
    const text = `${side} only${n > 1 ? ` (x${n})` : ""}: ${show(l)}`;
    if (diffs.length < limit) diffs.push({ text });
    if (!sides) return;
    const hits = sides[side].filter(([, re]) => re.test(l));
    for (const [p] of hits) hit.add(`${side} ${p}`);
    if (!hits.length) { unexpected.count += n; if (unexpected.paths.length < limit) unexpected.paths.push(text); }
  };
  for (const l of y) { const n = left.get(l) ?? 0; if (n > 0) left.set(l, n - 1); else add("Studio", l, 1); }
  for (const [l, n] of left) if (n > 0) add("WE", l, n);
  const expected = sides ? Object.entries(sides).flatMap(([side, list]) => list.map(([p]) => `${side} ${p}`)) : [];
  return {
    equal: count === 0, count, lines: [x.length, y.length], diffs,
    ...(sides ? { expectMissing: expected.filter((k) => !hit.has(k)).map((k) => k.replace(" ", " /") + "/"), unexpected } : {}),
  };
}

/**
 * The comparison of one file: `kind` as the spec names it (resolved, not "auto"), `we` and `studio` what was found:
 * each { bytes }, { text } or a parsed JSON value ({ json }), or null when the map has no such file. Returns
 * { file, kind, status, ... } where status is
 *   "MATCH"    no difference that counts;
 *   "DIFFERS"  a real difference of values (diffJson, diffText, diffWpm, diffBytes);
 *   "MISSING"  the file is absent in one or both saves (never what "expect": "differs" means);
 *   "ERROR"    the comparison can't be made (an option the kind doesn't use; see also compareEntry's load errors).
 * `limit`, `tolerance`, `ignore`, `expectPaths` as the spec's compare entry has them.
 */
export function compareFile(file, kind, we, studio, limit = 10, tolerance = 0, ignore = [], expectPaths = [], expectLines = null, expectCorners = null) {
  if (!we || !studio) {
    const where = !we && !studio ? "neither map" : !we ? "Studio's save only" : "the World Editor's save only";
    return { file, kind, status: "MISSING", count: 1, diffs: [{ text: `the file is in ${where}` }] };
  }
  if (expectLines && kind !== "text-set") return { file, kind, status: "ERROR", count: 1, diffs: [{ text: `expectLines has no effect on a file compared as ${kind} (only on text-set)` }] };
  if (expectCorners && kind !== "w3e") return { file, kind, status: "ERROR", count: 1, diffs: [{ text: `expectCorners has no effect on a file compared as ${kind} (only on w3e)` }] };
  if (!JSON_KINDS.includes(kind)) {
    const used = [toleranceUsed(tolerance) && "tolerance", ignore.length && "ignore", expectPaths.length && !POSITION_KINDS.includes(kind) && "expectPaths"].filter(Boolean);
    if (used.length) return { file, kind, status: "ERROR", count: 1, diffs: [{ text: `${used.join(", ")} has no effect on a file compared as ${kind} (only on ${JSON_KINDS.join(", ")})` }] };
  }
  let r;
  // The JSON kinds: the codecs' JSON (parsed) and the reduced tables of we-compare-w3e.mjs (w3e…, unit-…, doodad-places,
  // minimap), field by field; "ignore" names known differences ("header.ground"), "tolerance" bounds numbers. The
  // minimap's tolerance is for its block colours only: its size is compared exactly.
  if (JSON_KINDS.includes(kind)) {
    const tol = toleranceAt(tolerance);
    r = diffJson(we.json, studio.json, limit, kind === "minimap" ? (path) => (path.startsWith("blocks.") ? tol(path) : 0) : tol, ignore, expectPaths, expectCorners);
  }
  else if (kind === "text") r = diffText(we.text, studio.text, limit, false, expectPaths);
  else if (kind === "text-exact") r = diffText(we.text, studio.text, limit, true, expectPaths);
  else if (kind === "text-set") r = diffTextSet(we.text, studio.text, limit, expectLines);
  else if (kind === "wpm") r = diffWpm(we.bytes, studio.bytes, limit, expectPaths);
  else r = diffBytes(we.bytes, studio.bytes, limit);
  return { file, kind, status: r.equal ? "MATCH" : "DIFFERS", ...r };
}

/**
 * One file of a map for a compare kind, from a reader of an unpacked map (we-compare.mjs `reader`: has, listed,
 * unpackedAs, json, text, bytes). null when the map has no such file; throws when it has one that can't be read as
 * the kind wants (a w3e that is cut short, a file that didn't unpack as JSON): that is never "absent".
 */
export function loadSide(r, file, kind, decodeImage, lines, minCount = null) {
  if (!r.has(file) && !r.listed(file)) return null;
  const json = () => {
    if (r.unpackedAs(file) !== "json") throw new Error(`${file} is in the map but the unpack made no JSON of it (${r.unpackedAs(file) ?? "not unpacked"})`);
    return r.json(file);
  };
  if (kind === "w3e" || kind === "w3e-spread" || kind === "w3e-noise" || kind === "w3e-variation") return { json: w3eView(kind, r.bytes(file)) };
  if (kind === "wpm-cells") return { json: wpmCells(Buffer.from(r.bytes(file))) };
  if (kind === "unit-heights") return { json: unitHeights(json()) };
  if (kind === "doodad-places") return { json: doodadPlaces(json()) };
  if (kind === "unit-ids") return { json: unitIds(json(), minCount) };
  if (kind === "parsed") return { json: json() };
  if (kind === "minimap") {
    if (!decodeImage) throw new Error("no image decoder for the minimap kind");
    return { json: minimapView(decodeImage(new Uint8Array(r.bytes(file)), file).mip(0)) };
  }
  if (kind === "text" || kind === "text-set") {
    const text = textOnly(r.text(file), file);
    // `lines`: only the lines matching this regular expression (a spec that wants one kind of line of a long script).
    // None matching is an error, not an empty text: two empty texts would match whatever the saves hold.
    if (!lines) return { text };
    const re = new RegExp(lines);
    const kept = text.split(/\r?\n/).filter((l) => re.test(l));
    if (!kept.length) throw new Error(`"lines" /${lines}/ matches no line of ${file}: an empty compare would match anything (a typo, or the lines are gone)`);
    return { text: kept.join("\n") };
  }
  // The file's own bytes from the map (its line endings as saved) when the map holds it; a file only the unpack makes
  // is read as the unpack wrote it.
  if (kind === "text-exact") return { text: textOnly(r.listed(file) ? Buffer.from(r.bytes(file)).toString("utf8") : r.text(file), file) };
  return { bytes: r.bytes(file) };
}

/** A file's text for the text kinds; a binary one (a NUL in it: w3e, wpm, doo read raw) is refused, since splitting
 *  its bytes at LF compares nothing meaningful. */
function textOnly(text, file) {
  if (text.includes("\0")) throw new Error(`${file} is binary (it holds NUL bytes): compare it as bytes, wpm or a JSON kind (parsed, w3e, ...), not as text`);
  return text;
}

/**
 * One "compare" entry of a spec (parsed: { file, as, expect, tolerance, ignore, expectPaths }) on the two saves' readers:
 * the kind worked out, both sides loaded, compared. A side that can't be loaded gives status "ERROR" naming it.
 */
export function compareEntry(c, weReader, studioReader, { limit = 10, decodeImage } = {}) {
  let kind = c.as;
  const base = { file: c.file, expect: c.expect, ...(c.expectPaths ? { expectPaths: c.expectPaths } : {}), ...(c.expectLines ? { expectLines: c.expectLines } : {}), ...(c.expectCorners ? { expectCorners: c.expectCorners } : {}) };
  const sides = [["the World Editor's save", weReader], ["Studio's save", studioReader]];
  let loaded;
  try {
    if (kind === "auto") {
      const [a, b] = sides.map(([, r]) => r.unpackedAs(c.file));
      kind = autoKind(c.file, a === "json" && b === "json" ? "json" : a ?? b);
    }
  } catch (e) {
    return { ...base, kind, status: "ERROR", count: 1, diffs: [{ text: `reading the saves: ${e.message}` }] };
  }
  try {
    loaded = sides.map(([who, r]) => {
      try { return loadSide(r, c.file, kind, decodeImage, c.lines, c.minCount ?? null); } catch (e) { throw new Error(`${who}: ${e.message}`); }
    });
  } catch (e) {
    return { ...base, kind, status: "ERROR", count: 1, diffs: [{ text: e.message }] };
  }
  return { ...base, ...compareFile(c.file, kind, loaded[0], loaded[1], limit, c.tolerance, c.ignore, c.expectPaths ?? [], c.expectLines ?? null, c.expectCorners ?? null) };
}

/** What the kind "auto" means for a file: the codecs' form when the unpack made one (json), else by name. */
export function autoKind(file, unpackedAs) {
  if (unpackedAs === "json") return "parsed";
  if (/\.wpm$/i.test(file)) return "wpm";
  if (unpackedAs === "text" || /\.(j|lua|txt|wts|wct|ini)$/i.test(file)) return "text";
  return "bytes";
}

/**
 * Whether a file's result is what its spec expected: a match, or a difference where the spec says it differs (with
 * `expectPaths`: every one of them differs and nothing else does). MISSING and ERROR are never as expected.
 * `strictIgnore`: an ignore pattern that names no path makes it unexpected too (else it is only a warning).
 */
export function asExpected(f, { strictIgnore = false } = {}) {
  if (strictIgnore && f.ignoreUnmatched?.length) return false;
  if (f.expect !== "differs") return f.status === "MATCH";
  if (f.status !== "DIFFERS") return false;
  return !f.expectMissing?.length && !f.unexpected?.count;
}

/**
 * The run's verdict from its spec results ({ error, files, notCompared }): { ok, code, unexpected (a test per result) }.
 * Exit codes: 0 every file as expected, 1 a file not as expected (or MISSING), 2 something couldn't run (a spec's
 * error, a file's ERROR), 3 nothing was compared (--no-we: Studio's side only), never "ok".
 */
export function runOutcome(results, { strictIgnore = false } = {}) {
  const unexpected = (r) => Boolean(r.error || r.notCompared || r.files.some((f) => !asExpected(f, { strictIgnore })));
  const ok = results.length > 0 && !results.some(unexpected);
  const code = results.some((r) => r.error || r.files.some((f) => f.status === "ERROR")) ? 2
    : results.some((r) => !r.notCompared && unexpected(r)) ? 1
      : results.some((r) => r.notCompared) ? 3 : ok ? 0 : 1;
  return { ok, code, unexpected };
}

/** The we-drive steps that wait for the map to be shown (each reports ready: false with a layout or a timeout). */
const READY_STEPS = new Set(["--wait-ready", "--compare-ready", "--compare-ready-unlit"]);

/** A we-drive step's line that says the editor itself went away (exited, crashed, killed by the memory cap) rather
 *  than a step of the spec failing in a live editor. */
const editorLost = (o) => Boolean(o.crashed || (typeof o.error === "string" && /\bthe editor exited\b/.test(o.error)));

/**
 * What one we-drive process did for its `n` specs, from its JSON output lines (`outs`, parsed): per spec `error` (null
 * when its save was made) and `rerun`, the indices of the specs that never ran because the process stopped at an earlier
 * one's failure (they go to the next process; a spec that was saved, or failed itself, is not run again). `lost`: the
 * indices of the specs whose failure was the editor going away under them (it exited or crashed before their save, or
 * the we-drive process ended without a word), not a step of theirs: the runner gives each of them one more try in a
 * fresh editor (a long session's editor has died of its own, 2026-11-22).
 */
export function weOutcome(n, outs) {
  // Which spec each line belongs to: the --map lines start one.
  let at = -1;
  const state = Array.from({ length: n }, () => ({ saved: false, failure: null, warning: null, stopped: false, close: null }));
  // The editor's window isn't the size every spec's clicks were measured in (we-drive --expect-layout): no spec of
  // this process or a next one can run right, so all get that one message and none is run again.
  let layout = null;
  for (const o of outs) {
    if (o.step === "--map" && !o.error) { at = Math.min(at + 1, n - 1); continue; }
    const i = Math.max(at, 0);
    // A crash while closing the editor after the spec's save (the known one on close after Light Ranges): the saved
    // file is whole (the save had finished), so it is a warning, not a failure; the process stopped there.
    if (o.step === "--close" && o.crashed && o.closed && !o.error && state[i].saved && !state[i].failure) {
      state[i].warning ??= `the World Editor crashed while closing, after the save (${o.message ?? "crashed"})`;
      state[i].stopped = true;
      state[i].close = "crashed";
    } else if (o.error || o.crashed) {
      const s = state[o.step === "--map" ? Math.min(at + 1, n - 1) : i];
      if (!s.failure && editorLost(o) && !s.saved) s.lost = true;
      s.failure ??= o.error ?? "the World Editor crashed";
    }
    else if (o.step === "--save" || o.step === "--save-shadows") { if (o.saved) state[i].saved = true; else state[i].failure ??= `the save didn't finish: ${JSON.stringify(o.dialogs ?? o.timeout ?? "")}`; }
    else if (READY_STEPS.has(o.step) && o.ready === false && o.layout) { layout ??= o.layout; state[i].failure ??= o.layout; }
    else if (READY_STEPS.has(o.step) && o.ready === false) state[i].failure ??= `the map wasn't shown: ${JSON.stringify(o.dialogs ?? o.reason ?? "")}`;
    else if (o.step === "--close" && o.closed && !o.crashed && state[i].saved) state[i].close ??= "clean";
  }
  // Where the process stopped: a failure, a spec without its save, or a crash on close after a save.
  const stopAt = state.findIndex((s) => s.failure || !s.saved || s.stopped);
  const rerun = [];
  const lost = [];
  const errors = state.map((s, i) => {
    if (s.failure) { if (s.lost && !layout) lost.push(i); return `World Editor: ${s.failure}`; }
    if (s.saved) return null;
    if (layout) return `World Editor: ${layout}`;
    if (i > stopAt) { rerun.push(i); return null; }
    // No failure line and no save: the process ended under this spec without saying why (killed).
    lost.push(i);
    return "World Editor: no save (the run stopped before it)";
  });
  return { errors, rerun, lost, warnings: state.map((s) => (s.warning ? `World Editor: ${s.warning}` : null)), closes: state.map((s) => s.close) };
}

/**
 * A spec's World Editor result against its `we.expectCrash` (the editor must crash while closing after the save:
 * close-crash-light-ranges). `close` is weOutcome's for the spec: "crashed", "clean" or null (no close seen).
 * Returns { error, warning }: the crash expected and seen is a note, not a warning; expected and not seen (or no close
 * at all) is an error, so the spec can fail on what it tests; a crash not expected stays the warning it was.
 */
export function crashExpectation(expectCrash, close, error, warning) {
  if (!expectCrash || error) return { error, warning };
  if (close === "crashed") return { error: null, warning: `World Editor: crashed while closing after the save, as we.expectCrash says` };
  return { error: `World Editor: we.expectCrash: the editor ${close === "clean" ? "closed without a crash" : "wasn't seen closing after the save"}`, warning };
}

/**
 * The World Editor steps of one process for `specs` (one mode, accept list and prefs; in order): per spec --map, its
 * steps, --save; a --close after the last, after one with `we.expectCrash` (the crash is on close), before one with
 * `we.freshEditor` (its --map then starts a new editor: nothing of an earlier spec's toggles, palette or tree state is
 * left), after every spec with `restart` (--restart-per-map), and after every `sessionMaps` maps of one editor (the
 * next --map starts a fresh one: SESSION_MAPS). `mapOf(spec)` and `saveOf(spec)` are its files.
 */
export function weDriveSteps(specs, { restart = false, sessionMaps = Infinity, mapOf, saveOf, exportOf = () => "" }) {
  const args = [];
  let inEditor = 0;
  specs.forEach((s, i) => {
    // Export Minimap's pictures (spec.exports) after the spec's steps, before the save.
    const exported = (s.exports ?? []).flatMap((x) => ["--export-options", x.boxes, "--export-minimap", exportOf(s, x)]);
    args.push("--map", mapOf(s), "--wait-ready", ...s.we.steps.flat(), ...exported, s.we.save === "shadows" ? "--save-shadows" : "--save", saveOf(s));
    inEditor++;
    const next = specs[i + 1];
    if (restart || !next || s.we.expectCrash || next.we.freshEditor || inEditor >= sessionMaps) { args.push("--close"); inEditor = 0; }
  });
  return args;
}

/**
 * Maps one editor opens before we-compare closes it and starts a fresh one (--session-maps). Long sessions went stale
 * or died: an editor's 54th map ended in `free(): corrupted unsorted chunks`, its 68th kept a melee flag a fresh editor
 * clears (start-under-shallow-water-we), its 93rd caught 4 of 5 carts in a box selection (uniform-heights); every one
 * matched run alone (2026-11-22). 20 is well below the first of them; a restart costs about 15 s.
 */
export const SESSION_MAPS = 20;

/** Studio restarts (after its page or session died) one run may spend before the rest of its specs are ERROR. */
export const MAX_STUDIO_RESTARTS = 3;

/**
 * Whether an error of a page call says the page or WebDriver/DevTools session itself is gone (crashed, deleted, closed,
 * the app ended), so that no later call on it can work. Read from the error's text, never from how long a call took:
 * webdriver.mjs's "the app ended", cdp.mjs's closed connection, WebDriver's "session deleted because of page crash or
 * hang", "invalid session id", "no such window", "chrome not reachable".
 */
export function pageGone(error) {
  const m = String(error?.message ?? error ?? "");
  return /session deleted|invalid session id|no such window|page crash|not reachable|the app ended|the connection to the page (is )?closed|no DevTools connection|target (window )?already closed|web view not found/i.test(m);
}

/** The key of a spec's World Editor process: specs share one (one editor) only with the same mode, dialogs the save
 *  answers and pinned prefs (each is an option of the whole we-drive process). */
export const weGroupKey = (s) => JSON.stringify([s.we.mode, s.we.saveAccept, s.we.prefs ?? [], s.we.renderer ?? null, s.we.frameCap ?? null, s.we.nullAudio ?? false]);

/**
 * The frame cap a we-drive process gets (`--frame-cap` of we-drive), or null for we-drive's own default: `asked` is
 * we-compare's --frame-cap (null when not given) and wins, else the spec's `we.frameCap`.
 */
export function chooseFrameCap({ asked = null, specCap = null } = {}) {
  return asked ?? specCap ?? null;
}

/**
 * Which renderer a we-drive process gets (`--renderer` of we-drive): `asked` is we-compare's --renderer (or
 * W3PROJ_WE_RENDERER): "software" or "gpu" always wins, "auto" (the default) goes by the spec: its `we.renderer` (a
 * picture measured on lavapipe forces "software"), else gpu for HD graphics (mode hd, de) and for a full run (many
 * specs: the whole spec folder or a shard), else software, the renderer the measurements were made with.
 */
export function chooseRenderer({ asked = "auto", specRenderer = null, mode = "sd", fullRun = false } = {}) {
  if (asked === "software" || asked === "gpu") return asked;
  if (asked !== "auto") throw new Error(`--renderer wants software, gpu or auto, not "${asked}"`);
  if (specRenderer) return specRenderer;
  return mode === "hd" || mode === "de" || fullRun ? "gpu" : "software";
}

/** A full run: the files named are every spec file of `dir`'s listing, or the run is a shard of such. */
export function isFullRun(files, listing, shard = null) {
  if (shard) return true;
  const all = new Set(listing);
  return all.size > 0 && files.length >= all.size && [...all].every((f) => files.includes(f));
}

/** The line to print when auto asked for gpu and we-drive said it has no hardware driver (a run goes on with software), else null. */
export const gpuMissing = (skipped) => (typeof skipped === "string" && /no hardware Vulkan driver/.test(skipped) ? skipped : null);

/** One spec's result as text: a line per file, then its first differences. */
export function formatReport(result, limit = 10, { strictIgnore = false } = {}) {
  const lines = [];
  const ok = !result.error && !result.notCompared && result.files.every((f) => asExpected(f, { strictIgnore }));
  const head = result.error ? `ERROR ${result.error}` : result.notCompared ? "NOT COMPARED (--no-we: Studio's side only, nothing was compared)" : ok ? "OK" : "UNEXPECTED";
  lines.push(`${result.name}: ${head}${result.description ? `  (${result.description})` : ""}`);
  for (const w of result.warnings ?? []) lines.push(`  warning: ${w}`);
  for (const f of result.files) {
    let expected = "";
    if (f.expect === "differs") {
      if (f.status === "MATCH") expected = " (expected to differ, but matches)";
      else if (f.status !== "DIFFERS") expected = " (expected to differ: a missing or unreadable file is not a difference)";
      else if (f.expectMissing?.length || f.unexpected?.count) expected = " (not the expected difference)";
      else expected = " (expected)";
    }
    let extent = "";
    const after = [];
    if (f.kind === "parsed" && f.status !== "MATCH" && f.entries) {
      const parts = Object.entries(f.entries).filter(([, v]) => v.differing).map(([k, v]) => `${v.differing} of ${v.total} ${k}`);
      extent = parts.length ? `, ${parts.join(", ")}` : "";
      for (const [k, v] of Object.entries(f.entries)) if (v.differing) after.push(`  differing ${k}: ${v.indices.join(", ")}${v.differing > v.indices.length ? ", ..." : ""}`);
    }
    if (f.kind === "wpm" && f.cells) extent = `, ${f.count} of ${f.cells} cells`;
    lines.push(`  ${f.file} [${f.kind}] ${f.status}${f.status === "DIFFERS" ? ` ${f.count} difference${f.count === 1 ? "" : "s"}${extent}` : ""}${expected}`);
    lines.push(...after);
    for (const d of (f.diffs ?? []).slice(0, limit)) lines.push(`    ${d.text}`);
    if (f.count > (f.diffs ?? []).length && f.diffs?.length) lines.push(`    ... and ${f.count - f.diffs.length} more`);
    if (f.note) lines.push(`    (${f.note})`);
    if (f.cornerCounts) lines.push(`    expectCorners: ${f.cornerCounts.map((n, i) => `[${i}] ${n} corner${n === 1 ? "" : "s"}${f.expectCorners?.[i] ? ` (wants ${f.expectCorners[i].corners[0]} to ${f.expectCorners[i].corners[1]})` : ""}`).join(", ")}`);
    if (f.expectMissing?.length) lines.push(`    expected to differ but don't: ${f.expectMissing.join(", ")}`);
    if (f.unexpected?.count) lines.push(`    ${f.unexpected.count} difference${f.unexpected.count === 1 ? "" : "s"} outside ${f.expectLines ? "expectLines" : f.expectCorners ? (f.expectPaths ? "expectPaths and expectCorners" : "expectCorners") : "expectPaths"}: ${f.unexpected.paths.join(", ")}${f.unexpected.count > f.unexpected.paths.length ? ", ..." : ""}`);
    if (f.ignoreUnmatched?.length) lines.push(`    ${strictIgnore ? "error" : "warning"}: ignore names no path of either file: ${f.ignoreUnmatched.join(", ")}`);
  }
  return lines.join("\n");
}

