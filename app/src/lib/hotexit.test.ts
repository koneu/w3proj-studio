import assert from "node:assert/strict";
import { test } from "node:test";
import { backupBytes, backupName, backupText, backupWait, fromBase64, parseBackup, parseTerrainBackup, readBackups, toBase64, type Backup, type BackupStore } from "./hotexit";

const backup: Backup = { path: "map/war3map.w3u.json", editor: "w3.objectEditor", saved: "abc", time: 5, data: "{\"x\":1}" };

test("a tab's snapshot file is named by its editor and file", () => {
  assert.match(backupName("w3.textEditor", "map/a.txt"), /^[0-9a-f]{16}\.json$/);
  assert.notEqual(backupName("w3.textEditor", "map/a.txt"), backupName("w3.hexViewer", "map/a.txt"));
  assert.notEqual(backupName("w3.textEditor", "map/a.txt"), backupName("w3.textEditor", "map/b.txt"));
});

test("snapshots read back as written; what isn't one is none", async () => {
  assert.deepEqual(parseBackup(backupText(backup)), backup);
  for (const text of ["", "{", "null", "{}", backupText(backup).slice(0, -3), backupText(backup).replace("w3proj.unsaved/2", "w3proj.unsaved/3")]) assert.equal(parseBackup(text), null, text);
  const files = new Map([["/p/build/unsaved/a.json", backupText(backup)], ["/p/build/unsaved/b.json", "cut sho"], ["/p/build/unsaved/c.tmp", backupText(backup)]]);
  const store: BackupStore = {
    folder: () => "/p/build/unsaved",
    list: async () => [...files.keys()].map((f) => f.split("/").pop()!),
    read: async (f) => files.get(f)!,
    write: async () => {},
    remove: async () => {},
  };
  assert.deepEqual(await readBackups(store), [{ file: "/p/build/unsaved/a.json", backup }]);
  assert.deepEqual(await readBackups({ ...store, folder: () => null }), []);
});

test("binary parts come back byte for byte; the terrain editor's snapshot is checked", () => {
  const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 31) % 256);
  assert.deepEqual(fromBase64(toBase64(bytes)), bytes);
  assert.deepEqual(parseTerrainBackup(JSON.stringify({ w3e: "AA==", groups: {} })), { w3e: "AA==", doodads: null, units: null, groups: {}, open: null });
  assert.throws(() => parseTerrainBackup("{}"), /aren't this editor's/);
});

test("format 2 keeps an object as JSON, once; format 1's text still reads", () => {
  const state = { w3e: "AA==", doodads: null, units: null, groups: { a: "x" }, open: null };
  const text = backupText({ ...backup, data: state });
  assert.equal(JSON.parse(text).data.w3e, "AA==", "the object is part of the file's JSON, not a string of JSON");
  assert.ok(!text.includes("\\\""), "no escaped quotes: nothing is stringified twice");
  assert.deepEqual(parseBackup(text), { ...backup, data: state });
  assert.deepEqual(parseTerrainBackup(parseBackup(text)!.data), parseTerrainBackup(JSON.stringify(state)));
  assert.equal(new TextDecoder().decode(backupBytes({ ...backup, data: state })), text);
  // A file an older Studio wrote (format 1: the data is text, the terrain's a string of JSON) restores as before.
  const old = JSON.stringify({ format: "w3proj.unsaved/1", path: "map/war3map.w3e.txt", editor: "w3.terrain", saved: null, time: 7, data: JSON.stringify(state) });
  const read = parseBackup(old)!;
  assert.equal(typeof read.data, "string");
  assert.deepEqual(parseTerrainBackup(read.data), parseTerrainBackup(JSON.stringify(state)));
  // Format 1 never held an object, and format 2 holds no number or null as data.
  assert.equal(parseBackup(old.replace(/"data":".*"\}$/, '"data":{"a":1}}')), null);
  for (const data of ["null", "5", "true"]) assert.equal(parseBackup(backupText({ ...backup, data: 0 as never }).replace('"data":0', `"data":${data}`)), null, data);
});

test("a big or slow snapshot makes the next one wait; a small quick one doesn't", () => {
  assert.equal(backupWait(2_000, 3), 0);
  assert.ok(backupWait(5_000_000, 3) >= 15_000, "big");
  assert.ok(backupWait(2_000, 400) >= 15_000, "slow");
});
