import assert from "node:assert/strict";
import { test } from "node:test";
import { AiWordedError, CallProgress, McpTools, projectPath, type McpHostHooks } from "./mcp";

function tools(over: Partial<McpHostHooks> = {}) {
  const logged: string[] = [];
  const t = new McpTools({ activate: async () => {}, allowed: () => true, whyUnavailable: () => undefined, log: (l) => logged.push(l), ...over });
  return { t, logged };
}
const read = { name: "look", description: "Looks", readOnly: true };

test("a note from the user joins a tool's description, and the client hears of it", () => {
  let note: string | undefined;
  const t = new McpTools({ activate: async () => {}, allowed: () => true, whyUnavailable: () => undefined, log: () => {}, note: (name) => (name === "one" ? note : undefined) });
  t.declare("x", "builtin", [{ name: "one", description: "Does a thing." }, { name: "two", description: "Another." }]);
  const before = t.revision();
  assert.equal(t.list()[0].description, "Does a thing.");
  note = "Don't plan around undo.";
  assert.equal(t.list()[0].description, "Does a thing. Don't plan around undo.");
  assert.equal(t.list()[1].description, "Another.");
  assert.notEqual(t.revision(), before);
});

test("an extension disabled takes its tools away, handlers too; another's stay, and it can declare them again", async () => {
  const { t } = tools();
  const gone = t.declare("ext.a", "builtin", [read]);
  t.declare("ext.b", "builtin", [{ name: "other", description: "Other" }]);
  t.registerTool("look", () => "seen");
  t.registerTool("other", () => "other");
  const before = t.revision();
  gone.dispose();
  assert.deepEqual(t.list().map((x) => x.name), ["other"]);
  assert.notEqual(t.revision(), before);
  assert.match(JSON.stringify((await t.call("look", {})).content), /no tool/);
  assert.deepEqual(await t.call("other", {}), { content: [{ type: "text", text: "other" }] });
  // Enabled again: declared anew; its old handler went with it, so only a new registration answers.
  t.declare("ext.a", "builtin", [read]);
  assert.deepEqual(t.list().map((x) => x.name).sort(), ["look", "other"]);
  assert.equal((await t.call("look", {})).isError, true, "its old handler went with it");
  t.registerTool("look", () => "seen again");
  assert.deepEqual(await t.call("look", {}), { content: [{ type: "text", text: "seen again" }] });
});

test("a declared tool is listed before its extension runs, which activates on the first call", async () => {
  let activated = "";
  const { t } = tools({ activate: async (e) => { activated = e; t.registerTool("look", () => "seen"); } });
  t.declare("ext.a", "builtin", [read]);
  assert.deepEqual(t.list().map((x) => [x.name, x.annotations.readOnlyHint]), [["look", true]]);
  assert.equal(activated, "");
  assert.deepEqual(await t.call("look", {}), { content: [{ type: "text", text: "seen" }] });
  assert.equal(activated, "onMcpTool:look");
});

test("a call waits for `ready` (the project's whole file list) before its tool runs; a list that can't be read is the call's error", async () => {
  let release!: () => void, fail = false;
  let gate = new Promise<void>((r) => { release = r; });
  const { t } = tools({ ready: () => (fail ? Promise.reject(new Error("The project's file list couldn't be read")) : gate) });
  let ran = 0;
  t.declare("ext.a", "builtin", [read]);
  t.registerTool("look", () => { ran++; return "seen"; });
  const call = t.call("look", {});
  // [Refactored] Flush microtasks with setImmediate instead of a fixed 5ms setTimeout delay.
  await new Promise((r) => setImmediate(r));
  assert.equal(ran, 0, "not before the list is read");
  release();
  assert.deepEqual(await call, { content: [{ type: "text", text: "seen" }] });
  gate = Promise.resolve();
  fail = true;
  assert.deepEqual(await t.call("look", {}), { content: [{ type: "text", text: "The project's file list couldn't be read" }], isError: true });
  assert.equal(ran, 1);
});

test("a failing tool, or one that can't start, is an error of that call only", async () => {
  const { t } = tools({ whyUnavailable: (id) => `${id} failed to activate` });
  t.declare("ext.a", "builtin", [read, { name: "boom", description: "Fails" }]);
  t.registerTool("boom", () => { throw new Error("no terrain"); });
  assert.deepEqual(await t.call("boom", {}), { content: [{ type: "text", text: "no terrain" }], isError: true });
  assert.deepEqual(await t.call("look", {}), { content: [{ type: "text", text: "ext.a failed to activate" }], isError: true });
  assert.equal((await t.call("nothing", {})).isError, true);
});

test("an error worded for people and for an AI: the MCP call answers with the AI's words", async () => {
  const { t } = tools();
  t.declare("ext.a", "builtin", [{ name: "refuse", description: "Refuses" }]);
  t.registerTool("refuse", () => { throw new AiWordedError("Save it first.", "Ask the user to save it first."); });
  assert.deepEqual(await t.call("refuse", {}), { content: [{ type: "text", text: "Ask the user to save it first." }], isError: true });
  assert.equal(new AiWordedError("Save it first.", "Ask the user.").message, "Save it first.", "the app shows the message");
});

test("an activation that throws is an error too", async () => {
  const { t } = tools({ activate: async () => { throw new Error("broken"); } });
  t.declare("ext.a", "builtin", [read]);
  assert.deepEqual(await t.call("look", {}), { content: [{ type: "text", text: "broken" }], isError: true });
});

test("handlers return text, images or data", async () => {
  const { t } = tools();
  t.declare("ext.a", "builtin", [read]);
  const result = async (value: unknown) => { const d = t.registerTool("look", () => value); const r = await t.call("look", {}); d.dispose(); return r.content; };
  const image = { type: "image", data: "QQ==", mimeType: "image/png" };
  assert.deepEqual(await result(image), [image]);
  assert.deepEqual(await result([image, image]), [image, image]);
  assert.deepEqual(await result({ n: 1 }), [{ type: "text", text: '{\n  "n": 1\n}' }]);
  assert.deepEqual(await result(undefined), [{ type: "text", text: "Done." }]);
});

test("names: one owner, valid, and declared before registering", () => {
  const { t, logged } = tools();
  t.declare("ext.a", "builtin", [read]);
  t.declare("ext.b", "builtin", [read, { name: "has space", description: "" }]);
  assert.equal(t.list().length, 1);
  assert.equal(logged.length, 2);
  assert.throws(() => t.registerTool("secret", () => "x"), /isn't declared/);
});

test("settings can hide a tool from the list and from calls", async () => {
  const { t } = tools({ allowed: ({ source, readOnly }) => source === "builtin" && readOnly });
  t.declare("ext.a", "project", [read]);
  t.declare("ext.b", "builtin", [{ name: "edit", description: "Writes" }, { name: "peek", description: "Reads", readOnly: true }]);
  t.registerTool("look", () => "seen");
  assert.deepEqual(t.list().map((x) => x.name), ["peek"]);
  assert.equal((await t.call("look", {})).isError, true);
});

// [Merged] Consolidated "the revision follows the list" into "a tool can need a setting of its own".
test("a tool can need a setting of its own, and the revision follows the list", () => {
  let on = false;
  const { t } = tools({ allowed: ({ needs }) => !needs || on });
  const empty = t.revision();
  t.declare("ext.a", "builtin", [read, { name: "save", description: "Saves", needs: "mcp.saveTool" }]);
  assert.notEqual(t.revision(), empty);
  assert.deepEqual(t.list().map((x) => x.name), ["look"]);
  const closed = t.revision();
  on = true;
  assert.deepEqual(t.list().map((x) => x.name), ["look", "save"]);
  assert.notEqual(t.revision(), closed);
});

test("requests from the bridge always get an answer", async () => {
  const { t } = tools();
  t.declare("ext.a", "builtin", [read]);
  t.registerTool("look", (a) => `arg ${a.x}`);
  const ask = async (m: unknown) => JSON.parse(await t.handle(typeof m === "string" ? m : JSON.stringify(m)));
  assert.equal((await ask({ id: 1, method: "tools/list" })).result.tools[0].name, "look");
  assert.equal((await ask({ id: 2, method: "tools/call", params: { name: "look", arguments: { x: 5 } } })).result.content[0].text, "arg 5");
  assert.equal((await ask({ id: 3, method: "w3/revision" })).result.revision, t.revision());
  assert.equal((await ask({ id: 4, method: "nope" })).error.code, -32601);
  assert.equal((await ask("{broken")).error.code, -32700);
  // JSON that isn't a request object is an invalid request, answered, not a throw.
  for (const odd of ["null", "123", "\"text\"", "[]"]) assert.equal((await ask(odd)).error.code, -32600, odd);
});

test("paths stay in the project", () => {
  assert.equal(projectPath("map\\war3map.j"), "map/war3map.j");
  assert.equal(projectPath("./w3proj.toml"), "w3proj.toml");
  for (const bad of ["", "../secret", "map/../../secret", "C:\\Windows\\win.ini", "/etc/passwd", "map\\..\\..\\x"]) assert.throws(() => projectPath(bad), /isn't a path inside the project/, bad);
  // Doubled and dot segments stay inside: they are kept as written, never turned into a way out.
  for (const odd of ["map//x", "map/./x"]) assert.ok(projectPath(odd).startsWith("map/") && !projectPath(odd).split("/").includes(".."), odd);
});

test("an argument the tool's schema doesn't list is refused, naming what it takes; nothing runs", async () => {
  const { t } = tools();
  let ran = 0;
  t.declare("x", "builtin", [
    { name: "move", description: "Moves", inputSchema: { type: "object", properties: { id: { type: "string" }, x: { type: "number" } } } },
    { name: "free", description: "Anything", inputSchema: { type: "object", properties: { id: {} }, additionalProperties: true } },
    { name: "none", description: "No schema" },
    { name: "empty", description: "No arguments", inputSchema: { type: "object", properties: {} } },
  ]);
  for (const n of ["move", "free", "none", "empty"]) t.registerTool(n, () => { ran++; return "ok"; });
  const refused = await t.call("move", { id: "a", variation: 2 });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].type === "text" ? refused.content[0].text : "", /doesn't take the argument "variation", so nothing was done\. It takes: id, x\./);
  assert.equal(ran, 0);
  assert.equal((await t.call("move", { id: "a", x: 1 })).isError, undefined);
  assert.equal((await t.call("free", { anything: 1 })).isError, undefined);
  assert.equal((await t.call("none", { anything: 1 })).isError, undefined);
  const e = await t.call("empty", { a: 1, b: 2 });
  assert.match(e.content[0].type === "text" ? e.content[0].text : "", /the arguments "a", "b".*no arguments/);
});

test("a long call tells a listening client that it is still at work, by the clock, with what the app is doing", async () => {
  let now = 0;
  const lines: string[] = [];
  let activity: string | undefined;
  const p = new CallProgress("tok", (l) => lines.push(l), () => activity, () => now, 5);
  const params = () => lines.map((l) => JSON.parse(l).params);
  const tick = () => new Promise((r) => setTimeout(r, 12));
  now = 3000;
  await tick();
  assert.deepEqual(JSON.parse(lines[0]), { jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: "tok", progress: 3, message: "Working (3 s)" } });
  const sent = lines.length;
  await tick();
  assert.equal(lines.length, sent, "the value must grow: the same second isn't sent twice");
  now = 6000;
  activity = "Creating the map";
  await tick();
  assert.deepEqual(params().at(-1), { progressToken: "tok", progress: 6, message: "Creating the map (6 s)" });
  // What the tool says itself comes before the app's activity.
  p.progress("Reading the game's files");
  now = 9000;
  await tick();
  assert.equal(params().at(-1).message, "Reading the game's files (9 s)");
  p.end();
  const after = lines.length;
  now = 12000;
  await tick();
  p.progress("late", 1, 2);
  assert.equal(lines.length, after, "nothing after the answer");
});

test("a tool that counts is reported by its counts: never backwards, not every step of a long loop, always the last", () => {
  let now = 10_000;
  const lines: string[] = [];
  const p = new CallProgress(7, (l) => lines.push(l), () => undefined, () => now, 60_000);
  const params = () => lines.map((l) => JSON.parse(l).params);
  p.progress("Placing objects", 0, 3000);
  assert.deepEqual(params(), [{ progressToken: 7, progress: 0, total: 3000, message: "Placing objects" }]);
  for (let i = 1; i < 100; i++) p.progress("Placing objects", i, 3000);
  assert.equal(lines.length, 1, "steps within a quarter second are left out");
  now += 300;
  p.progress("Placing objects", 100, 3000);
  p.progress("Placing objects", 50, 3000);
  assert.deepEqual(params().map((x) => x.progress), [0, 100]);
  p.progress("Placing objects", 3000, 3000);
  assert.equal(params().at(-1).progress, 3000, "the last step goes out at once");
  p.end();
});

test("only a call with a progress token reports, and a handler gets the call to report on", async () => {
  const { t } = tools();
  t.declare("ext.a", "builtin", [{ name: "slow", description: "Takes long" }]);
  t.registerTool("slow", (_args, call) => { call.progress("Half way", 1, 2); call.progress("Done", 2, 2); return "ok"; });
  const notes: string[] = [];
  const call = (meta?: object) => t.handle(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "slow", arguments: {}, ...(meta ? { _meta: meta } : {}) } }), (l) => notes.push(l));
  assert.equal(JSON.parse(await call()).result.content[0].text, "ok");
  assert.deepEqual(notes, [], "no token, no notifications");
  assert.equal(JSON.parse(await call({ progressToken: "p1" })).result.content[0].text, "ok");
  assert.deepEqual(notes.map((l) => JSON.parse(l).params), [
    { progressToken: "p1", progress: 1, total: 2, message: "Half way" }, { progressToken: "p1", progress: 2, total: 2, message: "Done" },
  ]);
  // Without a listener (the headless host, an older app side) a token changes nothing.
  assert.equal(JSON.parse(await t.handle(JSON.stringify({ id: 2, method: "tools/call", params: { name: "slow", _meta: { progressToken: 1 } } }))).result.content[0].text, "ok");
});

test("a tool of the map isn't listed in a files project, and a call is answered with why; the others work", async () => {
  let why: string | undefined = "/f is a files project (w3proj.toml [project] kind = \"files\"): it has no map to work on";
  const { t } = tools({ noMap: () => why });
  t.declare("x", "builtin", [{ name: "terrain_info", description: "T", readOnly: true, when: "map" }, { name: "read_file", description: "R", readOnly: true }]);
  t.registerTool("terrain_info", () => "terrain");
  t.registerTool("read_file", () => "file");
  assert.deepEqual(t.list().map((x) => x.name), ["read_file"]);
  const refused = await t.call("terrain_info", {});
  assert.equal(refused.isError, true);
  assert.equal(JSON.stringify(refused.content), JSON.stringify([{ type: "text", text: why }]));
  assert.deepEqual(await t.call("read_file", {}), { content: [{ type: "text", text: "file" }] });
  // Control: with a map the same tool is listed and answers.
  why = undefined;
  assert.deepEqual(t.list().map((x) => x.name), ["terrain_info", "read_file"]);
  assert.deepEqual(await t.call("terrain_info", {}), { content: [{ type: "text", text: "terrain" }] });
});
