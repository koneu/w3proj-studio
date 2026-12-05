// The parts of app-drive.mjs that don't need the app: what --eval sends to the page, --view-size, and the World
// Editor's camera for --camera we. The page is stood in for by node's vm, which evaluates as the page does: the
// text as a script (its completion value), a promise awaited.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { cameraOf, evalSource, isWeCamera, parseArgs, parseViewSize, settingProblems } from "./app-drive.mjs";
import { parseChord } from "./cdp.mjs";
import { repoPath } from "../src/lib/testhelpers/testutil";

/** As the page answers: the script's value, awaited. */
const page = async (source) => await runInNewContext(source, { Promise, setTimeout });

test("--eval: expressions, statements, `return` with and without `await`", async () => {
  assert.equal(await page(evalSource("1 + 2")), 3);
  assert.equal(await page(evalSource("const a = 2; a * 4")), 8, "statements give their last value");
  assert.equal(await page(evalSource("const a = 2; return a * 3")), 6, "statements that return, without await");
  assert.equal(await page(evalSource("if (true) { return 'yes' } return 'no'")), "yes");
  assert.equal(await page(evalSource("await Promise.resolve(4)")), 4, "an expression with await");
  assert.equal(await page(evalSource("await (async () => 5)()")), 5, "await before a parenthesis isn't a call of a function named await");
  assert.equal(await page(evalSource("const x = await Promise.resolve(7); return x")), 7, "statements with await that return");
  assert.equal(await page(evalSource("Promise.resolve(9)")), 9, "a promise is awaited");
  assert.equal(await page(evalSource("1 + 1 // a comment at the end")), 2);
  assert.equal(await page(evalSource("await Promise.resolve(1) // a comment at the end")), 1);
  assert.equal(evalSource("return )"), "return )", "a syntax error goes to the page as it is, which reports it");
});

test("--view-size takes WxH in pixels or off", () => {
  assert.deepEqual(parseViewSize("1184x844"), { width: 1184, height: 844 });
  assert.equal(parseViewSize("off"), null);
  for (const bad of ["1184", "1184x", "x844", "8x8", "1184X844", "-5x10"]) assert.throws(() => parseViewSize(bad), /WxH/, bad);
});

test("--camera we is the World Editor's opening view at the terrain's centre; we:… a look", () => {
  const head = { width: 5, height: 3, offsetX: -128, offsetY: -64 };
  const deg = (r) => Math.round((r * 180) / Math.PI * 1000) / 1000;
  const c = cameraOf("we", head);
  // The editor's own eye (we-camera.mjs WE_EYE): its target and distance, pitch 56, and the lens of its 1184x844 view.
  assert.deepEqual([c.x, c.y, c.distance, deg(c.pitch), deg(c.yaw), deg(c.fov)], [128, 64, 3000, 56, -90, 41.433]);
  assert.deepEqual(c.lens, { sx: 1.04461, sy: 1, cx: 0, cy: 0.22962 });
  const look = cameraOf("we:1000,500,1500,330", head);
  assert.deepEqual([look.x, look.y, look.distance, deg(look.pitch), look.lens.cy], [1000, 500, 1500, 30, 0.09277]);
  assert.equal(cameraOf("we:center,1500", head).y, 64);
  assert.ok(isWeCamera("we") && isWeCamera("we:1,2") && !isWeCamera("west") && !isWeCamera("game"));
  assert.throws(() => cameraOf("we"), /needs the terrain/);
  assert.throws(() => cameraOf("we:1,2,3000,360", head), /only angles of attack 270 to 360/);
  // key=value: a lens only when one of its keys is given (none clears the one set before), and never a scale of 0.
  assert.equal(cameraOf("x=1,y=2,pitch=56").lens, undefined);
  assert.deepEqual(cameraOf("pitch=56,sx=1.04461,cy=0.22962").lens, { sx: 1.04461, sy: 1, cx: 0, cy: 0.22962 });
  assert.throws(() => cameraOf("sy=0"), /can't be 0/);
  assert.throws(() => cameraOf("zoom=2"), /unknown key zoom/);
  assert.equal(deg(cameraOf("game").pitch), 56, "the other presets stay");
});

test("--key: a chord as a person names it, as DevTools' key event takes it (cdp.mjs parseChord)", () => {
  assert.deepEqual(parseChord("Ctrl+Shift+Z"), { key: "Z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 10 });
  assert.deepEqual(parseChord("z"), { key: "z", code: "KeyZ", windowsVirtualKeyCode: 90, modifiers: 0 });
  assert.deepEqual(parseChord("Shift+Tab"), { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, modifiers: 8 });
  assert.deepEqual(parseChord("Ctrl+Alt+F5"), { key: "F5", code: "F5", windowsVirtualKeyCode: 116, modifiers: 3 });
  assert.deepEqual(parseChord("Ctrl+Alt+NumpadAdd"), { key: "+", code: "NumpadAdd", windowsVirtualKeyCode: 107, modifiers: 3 });
  assert.deepEqual(parseChord("Ctrl++"), parseChord("Ctrl+Plus"));
  assert.deepEqual(parseChord("Space"), { key: " ", code: "Space", windowsVirtualKeyCode: 32, modifiers: 0 });
  assert.deepEqual(parseChord("Alt"), { key: "Alt", code: "AltLeft", windowsVirtualKeyCode: 18, modifiers: 0 });
  assert.deepEqual(parseChord("["), { key: "[", code: "BracketLeft", windowsVirtualKeyCode: 219, modifiers: 0 });
  assert.deepEqual(parseChord("`"), { key: "`", code: "Backquote", windowsVirtualKeyCode: 192, modifiers: 0 });
  assert.deepEqual(parseChord("Shift+`"), { key: "~", code: "Backquote", windowsVirtualKeyCode: 192, modifiers: 8 });
  assert.equal(parseChord("Numpad7").key, "7");
  assert.throws(() => parseChord("Hyper+A"), /isn't a modifier/);
  assert.throws(() => parseChord("Ctrl+Banana"), /no key named/);
});

test("arguments: options, repeatable --set (JSON or text), steps in order, and the refusals", () => {
  const saved = process.env.W3_APP_BIN;
  try {
    const { opts, steps } = parseArgs(["--no-build", "--strict", "--game", "g", "--work", "w", "--set", "terrain.grid=true", "--set", "a.b=hello", "--set", "n={\"x\":1}",
      "--project", "P", "--terrain", "--camera", "top", "--settle", "--mcp", "list_problems", "--eval", "1+1"]);
    assert.equal(opts.build, false);
    assert.equal(opts.strict, true);
    assert.ok(opts.game.endsWith("g") && opts.work.endsWith("w"));
    assert.deepEqual(opts.settings, { "terrain.grid": true, "a.b": "hello", n: { x: 1 } });
    assert.deepEqual(steps, [["--project", "P"], ["--terrain", null], ["--camera", "top"], ["--settle", null], ["--mcp", "list_problems"], ["--eval", "1+1"]]);
    assert.equal(parseArgs(["-h"]).opts.help, true);
    assert.equal(parseArgs(["--allow-stale", "--terrain"]).steps.length, 1, "--allow-stale is read elsewhere");
    parseArgs(["--app", "bin/app"]);
    assert.ok(process.env.W3_APP_BIN.endsWith("app"), "--app sets W3_APP_BIN");
    assert.equal(parseArgs([]).opts.build, true);
    assert.equal(parseArgs([]).opts.mcpImages, undefined);
    assert.ok(parseArgs(["--mcp-images", "pics"]).opts.mcpImages.endsWith("pics"), "--mcp-images names the folder for an answer's pictures");
  } finally {
    if (saved === undefined) delete process.env.W3_APP_BIN; else process.env.W3_APP_BIN = saved;
  }
  assert.throws(() => parseArgs(["--shot"]), /--shot needs a value/);
  assert.throws(() => parseArgs(["--set", "novalue"]), /KEY=JSON/);
  assert.throws(() => parseArgs(["--set", "=1"]), /KEY=JSON/);
  assert.throws(() => parseArgs(["--bogus"]), /unknown argument --bogus/);
});

test("--set: a key the app doesn't declare, or a value that doesn't fit, is named with the keys it looks like", () => {
  // The terrain view's settings as the app declares them (its extension.json), as w3.settings.declared() lists them.
  const terrain = JSON.parse(readFileSync(repoPath("app", "src", "builtin", "terrain-viewer", "extension.json"), "utf8"));
  const declared = Object.keys(terrain.contributes.configuration.properties).map((key) => ({ key }));
  const { opts } = parseArgs(["--set", "terrain.grid=false", "--set", "terrain.fog=true", "--set", "terrain.grid.default=\"none\""]);
  assert.deepEqual(settingProblems(opts.settings, declared), ["--set terrain.grid: the app has no such setting (did you mean terrain.grid.default?)"]);
  // Control: the declared keys pass.
  assert.deepEqual(settingProblems({ "terrain.fog": true, "terrain.grid.default": "none" }, declared), []);
  // A value the app's own check (w3.settings.issues) finds wrong, for a key given here only.
  assert.deepEqual(settingProblems({ "terrain.fog": "yes" }, declared, [{ key: "terrain.fog", message: "expected a boolean" }, { key: "other", message: "x" }]), ["--set terrain.fog: expected a boolean"]);
});
