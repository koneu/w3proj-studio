import assert from "node:assert/strict";
import { test } from "node:test";
import { loadRecordedTest, recordingsFolder } from "./recordedtest";

const chunk = (n: number, records: string[]) => [`w3ps 1 m r ${n} 2000 ${n * 10_000}`, ...records].map((s) => `call Preload( "${s}" )`).join("\r\n");

/** A backend with one folder of files (name → [mtime, text]); reads of other paths fail as a missing file does. */
function backend(folder: string, files: Record<string, [number, string]> | null, unreadable: string[] = []) {
  const read: string[] = [];
  const invoke = async <T>(cmd: string, args: Record<string, unknown>): Promise<T> => {
    if (cmd === "recordings_list") return (args.folder === folder && files ? Object.entries(files).map(([name, [mtimeMs, text]]) => ({ name, mtimeMs, size: text.length })) : null) as T;
    const path = String(args.path);
    read.push(path);
    const name = path.slice(folder.length + 1);
    if (unreadable.includes(name)) throw new Error(`${path}: Permission denied (os error 13)`);
    if (!files?.[name]) throw new Error(`${path}: No such file or directory`);
    return files[name][1] as T;
  };
  return { invoke, read };
}

test("the newest run of the map is read, chunk by chunk, into tracks", async () => {
  const b = backend("/g/CustomMapData/w3proj-studio", {
    "m-r-0.txt": [100, chunk(0, ["p 2000 5 0 7 0 0"])], "m-r-1.txt": [200, chunk(1, ["p 12000 5 0 7 64 0"])],
    "m-old-0.txt": [50, "call Preload( \"w3ps 1 m old 0 2000 0\" )"], "x-r-0.txt": [300, ""],
  });
  const got = await loadRecordedTest(b.invoke, "/g/CustomMapData/w3proj-studio", "m");
  assert.ok("rec" in got);
  assert.equal(got.rec.chunks, 2);
  assert.deepEqual(got.rec.tracks[0].points.map((p) => p.x), [0, 64]);
  assert.deepEqual(b.read, ["/g/CustomMapData/w3proj-studio/m-r-0.txt", "/g/CustomMapData/w3proj-studio/m-r-1.txt"], "only this run's files are read");
});

test("no folder and no run of this map are none, with the reason; a file there that can't be read is an error", async () => {
  const none = await loadRecordedTest(backend("/g", null).invoke, "/g", "m");
  assert.ok("none" in none && /isn't there/.test(none.none));
  const other = await loadRecordedTest(backend("/g", { "x-r-0.txt": [1, chunk(0, [])] }).invoke, "/g", "m");
  assert.ok("none" in other && /No recording of m/.test(other.none));
  await assert.rejects(loadRecordedTest(backend("/g", { "m-r-0.txt": [1, chunk(0, [])] }, ["m-r-0.txt"]).invoke, "/g", "m"), /Permission denied/);
  // There, named as a recording, but not one: an error, not an empty recording.
  await assert.rejects(loadRecordedTest(backend("/g", { "m-r-0.txt": [1, "call Preload( \"hello\" )"] }).invoke, "/g", "m"), /isn't a recording this version reads/);
});

test("the recordings folder is in the game's user folder beside its Maps", () => {
  assert.equal(recordingsFolder("/home/u/Documents/Warcraft III/Maps"), "/home/u/Documents/Warcraft III/CustomMapData/w3proj-studio");
  assert.equal(recordingsFolder("C:\\Users\\u\\Documents\\Warcraft III\\Maps\\"), "C:\\Users\\u\\Documents\\Warcraft III\\CustomMapData\\w3proj-studio");
});
