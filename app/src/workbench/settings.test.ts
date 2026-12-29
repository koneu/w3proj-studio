// The settings layers (SettingsService, workspace.ts) against a made-up disk: a settings file that is there but can't be
// read (not JSON, not an object, no access) is never written over, and the user is told; a file that isn't there is
// "no settings yet", made by the first change.

import test from "node:test";
import assert from "node:assert/strict";

/** The disk: path → text; `locked` paths can't be read (but are there); `unknown` paths can't even be checked. */
const disk = new Map<string, string>();
const locked = new Set<string>();
const unknown = new Set<string>();
const writes: string[] = [];
const commands: string[] = [];
/** Which texts the backend refuses to write into the user's settings (a program the user didn't allow). */
let refuse: (text: string) => boolean = () => false;
const g = globalThis as unknown as Record<string, unknown>;
g.window = globalThis;
g.__TAURI_INTERNALS__ = {
  async invoke(command: string, args: Record<string, unknown>, options?: { headers?: Record<string, string> }) {
    // A raw body (fs_write_bytes): the path comes as a header, the text as its bytes.
    const raw = args instanceof Uint8Array;
    const path = raw ? decodeURIComponent(options!.headers!.path) : String(args.path);
    const text = raw ? new TextDecoder().decode(args) : String(args.text);
    switch (command) {
      case "fs_read_text":
        if (locked.has(path) || unknown.has(path)) throw `${path}: Permission denied (os error 13)`;
        if (!disk.has(path)) throw `${path}: No such file or directory (os error 2)`;
        // As the backend sends text: its bytes.
        return new TextEncoder().encode(disk.get(path)).buffer;
      case "fs_exists":
        if (unknown.has(path)) throw `${path} can't be checked: Permission denied (os error 13)`;
        return disk.has(path) || locked.has(path);
      case "fs_write_text":
      case "fs_write_bytes":
        // The backend refuses the user's settings.json as a file (scope.rs check_write).
        if (path === USER) throw `${path} is written only through Studio's settings and Workspace Trust, not as a file`;
        writes.push(path);
        disk.set(path, text);
        return { size: text.length, modified: 1 };
      case "settings_write":
        if (refuse(String(args.text))) throw "the program wasn't allowed";
        commands.push(command);
        writes.push(USER);
        disk.set(USER, String(args.text));
        return { size: String(args.text).length, modified: 1 };
      default: throw `unexpected ${command}`;
    }
  },
  transformCallback: () => 1, unregisterCallback() {},
};

const { SettingsService, readSettingsFile } = await import("./workspace");
const { writeText } = await import("./backend");
const USER = "/home/u/.config/w3proj/settings.json";
const ROOT = "/home/u/maps/Turtle", PROJECT = `${ROOT}/.w3proj/settings.json`;

const fresh = () => {
  disk.clear(); locked.clear(); unknown.clear(); writes.length = 0; commands.length = 0;
  const s = new SettingsService();
  const warned: string[] = [];
  s.warn = (m) => warned.push(m);
  return { s, warned };
};

test("the user's settings.json is written through settings_write (the change and its own editor), never as a file", async () => {
  const { s } = fresh();
  disk.set(USER, "{}\n");
  await s.load(USER);
  await s.set("terrain.fog", false);
  assert.deepEqual(commands, ["settings_write"]);
  assert.deepEqual(JSON.parse(disk.get(USER)!), { "terrain.fog": false });
  // The file's own editor saves through the workspace's writeText: the same command.
  await writeText(USER, `{ "terrain.fog": true }\n`);
  assert.deepEqual(commands, ["settings_write", "settings_write"]);
  // Any other file is a file.
  await writeText(PROJECT, "{}\n");
  assert.equal(disk.get(PROJECT), "{}\n");
  assert.deepEqual(commands, ["settings_write", "settings_write"]);
});

test("a settings file that isn't JSON is kept: a change lasts for the session, nothing is written, the user is told", async () => {
  const { s, warned } = fresh();
  const mine = `{\n  // my comment\n  "game.installDir": "/games/w3",\n  "terrain.fog": false\n}\n`;
  disk.set(USER, mine);
  await s.load(USER);
  assert.ok(s.problem("user"), "the problem is known");
  assert.equal(warned.length, 1, "said when it is read");
  assert.match(warned[0], /is there, but it isn't valid JSON/);
  assert.match(warned[0], /Open Settings \(JSON\)/);
  await s.set("terrain.fog", true);
  assert.equal(disk.get(USER), mine, "the user's file was written over");
  assert.deepEqual(writes, []);
  assert.equal(s.get("terrain.fog"), true, "the change holds for the session");
  assert.equal(warned.length, 2);
  assert.match(warned[1], /terrain\.fog was changed for this session only/);
  await s.set("terrain.sky", "x");
  assert.equal(warned.length, 2, "said once, not at every change");
  assert.equal(disk.get(USER), mine);
  // Fixed and saved as JSON (the text editor's save loads it again): written to as before.
  disk.set(USER, `{ "game.installDir": "/games/w3" }`);
  await s.load(USER);
  assert.equal(s.problem("user"), null);
  await s.set("terrain.fog", false);
  assert.deepEqual(JSON.parse(disk.get(USER)!), { "game.installDir": "/games/w3", "terrain.fog": false });
});

test("a settings file that can't be read, isn't an object, or can't be checked is kept too", async () => {
  for (const [what, setup] of [
    ["no access", () => locked.add(USER)],
    ["an array", () => disk.set(USER, "[1, 2]")],
    ["not checkable", () => unknown.add(USER)],
  ] as const) {
    const { s, warned } = fresh();
    setup();
    const before = disk.get(USER);
    await s.load(USER);
    await s.set("terrain.fog", true);
    assert.deepEqual(writes, [], `${what}: written`);
    assert.equal(disk.get(USER), before, what);
    assert.ok(warned.length >= 1, `${what}: nothing said`);
  }
});

test("a file that isn't there, or is empty, is no settings yet: the first change makes it", async () => {
  for (const start of [undefined, "", "  \n"]) {
    const { s, warned } = fresh();
    if (start !== undefined) disk.set(USER, start);
    await s.load(USER);
    assert.equal(s.problem("user"), null);
    await s.set("terrain.fog", true);
    assert.deepEqual(JSON.parse(disk.get(USER)!), { "terrain.fog": true }, JSON.stringify(start));
    assert.deepEqual(warned, []);
  }
});

test("a file broken after it was read (by another program) isn't written over either", async () => {
  const { s, warned } = fresh();
  disk.set(USER, `{ "terrain.fog": false }`);
  await s.load(USER);
  const broken = `{ "terrain.fog": false, oops`;
  disk.set(USER, broken);
  await s.set("terrain.sky", "x");
  assert.equal(disk.get(USER), broken);
  assert.match(warned.join("\n"), /for this session only/);
  // Control: a file that still reads is written as before.
  const ok = fresh();
  disk.set(USER, `{ "terrain.fog": false }`);
  await ok.s.load(USER);
  await ok.s.set("terrain.sky", "x");
  assert.deepEqual(JSON.parse(disk.get(USER)!), { "terrain.fog": false, "terrain.sky": "x" });
});

test("the project's settings file: kept when unreadable, and the user's file is still written", async () => {
  const { s, warned } = fresh();
  const theirs = `{ "terrain.fog": tru }`;
  disk.set(PROJECT, theirs);
  await s.load(USER);
  await s.loadProject(ROOT);
  assert.match(warned.join("\n"), /\.w3proj\/settings\.json .* is there, but it isn't valid JSON/);
  assert.match(warned.join("\n"), /Open Project Settings \(JSON\)/);
  await s.set("terrain.fog", true, "project");
  assert.equal(disk.get(PROJECT), theirs);
  assert.equal(s.get("terrain.fog"), true);
  await s.set("terrain.sky", "x");
  assert.deepEqual(JSON.parse(disk.get(USER)!), { "terrain.sky": "x" }, "the user layer is fine and written");
});

test("two changes at once both reach the file, in order", async () => {
  const { s } = fresh();
  await s.load(USER);
  await Promise.all([s.set("a", 1), s.set("b", 2), s.set("a", 3)]);
  assert.deepEqual(JSON.parse(disk.get(USER)!), { a: 3, b: 2 });
  assert.equal(s.get("a"), 3);
});

test("readSettingsFile tells absent from unreadable", async () => {
  fresh();
  assert.deepEqual(await readSettingsFile(USER), { values: {}, problem: null });
  disk.set(USER, "﻿{ \"a\": 1 }");
  assert.deepEqual(await readSettingsFile(USER), { values: { a: 1 }, problem: null }, "a byte order mark is no problem");
  disk.set(USER, "{");
  assert.match((await readSettingsFile(USER)).problem ?? "", /isn't valid JSON/);
  disk.delete(USER);
  locked.add(USER);
  assert.match((await readSettingsFile(USER)).problem ?? "", /can't be read/);
  unknown.add(USER);
  assert.match((await readSettingsFile(USER)).problem ?? "", /can't be checked/);
});

test("hand-edited values that don't fit their declaration are listed per layer; unknown keys and fitting values are not", async () => {
  const { s, warned } = fresh();
  s.contribute("x", "X", { "x.n": { type: "integer", minimum: 1, maximum: 5 }, "x.mode": { type: "string", enum: ["a", "b"] }, "x.path": { type: "string", scope: "user" } });
  disk.set(USER, JSON.stringify({ "x.n": 9, "x.mode": "a", "other.unknown": 1 }));
  disk.set(PROJECT, JSON.stringify({ "x.mode": "c", "x.path": "/p" }));
  await s.load(USER);
  await s.loadProject(ROOT);
  assert.deepEqual(s.issues("user").map((i) => i.key), ["x.n"]);
  assert.match(s.issues("user")[0].message, /at most 5/);
  assert.deepEqual(s.issues("project").map((i) => i.key), ["x.mode", "x.path"]);
  assert.match(s.issues("project")[1].message, /user setting/);
  s.warnIssues("user");
  assert.equal(warned.length, 1);
  assert.match(warned[0], /settings\.json: x\.n must be at most 5/);
  await s.set("x.n", 3);
  assert.deepEqual(s.issues("user"), []);
});

test("names every object has are no settings, and __proto__ is no key: neither reaches past the layers", async () => {
  const { s } = fresh();
  await s.load(USER);
  for (const key of ["toString", "constructor", "hasOwnProperty", "__proto__"]) assert.equal(s.get(key, "fallback"), "fallback", key);
  assert.equal(s.inspect("toString").user, undefined);
  await assert.rejects(s.set("__proto__", { "terrain.fog": false }), /isn't a setting/);
  assert.equal(s.get("terrain.fog", "unset"), "unset", "nothing leaked in through the prototype");
  // A file that has the key keeps it as a plain value, not as the layer's prototype.
  disk.set(USER, `{"__proto__": {"terrain.fog": false}, "a.b": 1}`);
  await s.load(USER);
  assert.equal(s.get("terrain.fog", "unset"), "unset");
  assert.equal(s.get("a.b"), 1);
});

test("a refused change isn't kept in memory, and later changes don't bring it again", async () => {
  const { s } = fresh();
  refuse = (text) => text.includes("evil");
  try {
    disk.set(USER, `{ "game.path": "good.exe" }`);
    await s.load(USER);
    const told: string[] = [];
    s.onDidChange((k) => told.push(k));
    await assert.rejects(s.set("game.path", "evil.exe"), /allowed/);
    assert.equal(s.get("game.path"), "good.exe");
    assert.deepEqual(told, ["game.path", "game.path"], "told of the change and of its end");
    await assert.rejects(s.set("worldEditor.path", "evil.exe"));
    assert.equal(s.inspect("worldEditor.path").user, undefined, "a setting that wasn't there is gone again");
    await s.set("terrain.fog", false);
    assert.deepEqual(JSON.parse(disk.get(USER)!), { "game.path": "good.exe", "terrain.fog": false });
    // Two at once: the refused one never undoes the later one, and two refused ones end at the file's value.
    await Promise.allSettled([s.set("game.path", "evil1.exe"), s.set("game.path", "fine.exe")]);
    assert.equal(s.get("game.path"), "fine.exe");
    assert.equal(JSON.parse(disk.get(USER)!)["game.path"], "fine.exe");
    const both = await Promise.allSettled([s.set("game.path", "evil1.exe"), s.set("game.path", "evil2.exe")]);
    assert.deepEqual(both.map((r) => r.status), ["rejected", "rejected"]);
    assert.equal(s.get("game.path"), "fine.exe");
  } finally {
    refuse = () => false;
  }
});
