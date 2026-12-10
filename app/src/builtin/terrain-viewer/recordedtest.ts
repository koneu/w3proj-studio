// Replay: Open Recorded Test…'s reading: the newest recording of the open map in the game's CustomMapData (or a folder
// given), through the backend's size-capped, scope-checked recordings_list and recording_read (src-tauri
// commands/recording.rs), parsed by lib/recording.ts. No folder or no run of this map is "none" with the reason; a file
// that is there but can't be read is an error, never taken for an empty recording.

import { joinPath } from "../../lib/paths";
import { newestRun, readRecording, RECORDING_FOLDER, type ListedFile, type Recording } from "../../lib/recording";
import { CHUNK_TICKS } from "../../lib/script/recorder";

type Invoke = <T>(cmd: "recordings_list" | "recording_read", args: Record<string, unknown>) => Promise<T>;

/** The recordings folder in the game's user folder, from its Maps folder (the backend's game_maps_folder). */
export const recordingsFolder = (mapsFolder: string) => joinPath(mapsFolder.replace(/[\\/]+$/, "").replace(/[\\/][^\\/]*$/, ""), "CustomMapData", RECORDING_FOLDER);

export async function loadRecordedTest(invoke: Invoke, folder: string, key: string): Promise<{ rec: Recording } | { none: string }> {
  const turnOn = `Turn on Test Map: Record Unit Paths, then Test Map; the recorder writes a file every ${CHUNK_TICKS} ticks (10 s at its 2 s default) of game time.`;
  const listed = await invoke<ListedFile[] | null>("recordings_list", { folder });
  if (!listed) return { none: `No test game was recorded yet: ${folder} isn't there. ${turnOn}` };
  const run = newestRun(listed, key);
  if (!run) return { none: `No recording of ${key} in ${folder}. ${turnOn}` };
  const texts: string[] = [];
  for (const f of run.files) texts.push(await invoke<string>("recording_read", { path: joinPath(folder, f.name) }));
  const rec = readRecording(texts, key, run.run);
  if (!rec.chunks) throw new Error(`${joinPath(folder, run.files[0].name)} isn't a recording this version reads (its first line should be "w3ps 1 ${key} ${run.run} 0 …").`);
  if (run.stopped && !rec.stopped) rec.stopped = run.stopped;
  return { rec };
}
