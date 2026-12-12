// `w3proj replay <folder> --map <project>`: the replays (.w3g, .nwg) of a folder that were played on the project's map, counted as
// the terrain view's "Replay: Open Folder…" counts them (builtin/terrain-viewer/replayfolder.ts: the same code). The CLI
// (crates/cli, replay.rs) starts this in Node with the job as its argument, answers its backend commands (the replay
// files are read by Rust, w3proj::replay) and prints the table of the report this ends with. Nothing is written.

import { headless, type Message } from "./host";
import { folderReport, type FolderReport } from "../builtin/terrain-viewer/replayfolder";

export interface ReplayFolderJob {
  /** The project folder whose map the replays are of. */
  root: string;
  /** The folder of replays. */
  folder: string;
  settings: Record<string, unknown>;
  /** `--map-name`: map names (as the report prints them) whose replays count as of the project's map; `--any-map`. */
  countMaps?: string[];
  anyMap?: boolean;
}

export type ReplayFolderJobReport = FolderReport & { messages: Message[] };

export async function replayFolder(job: ReplayFolderJob): Promise<ReplayFolderJobReport> {
  const { w3, workspace, messages } = headless([], job.settings);
  await workspace.open(job.root);
  const { report } = await folderReport(w3, job.folder, { countMaps: job.countMaps, anyMap: job.anyMap });
  return { ...report, messages };
}
