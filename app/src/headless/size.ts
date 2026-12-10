// `w3proj size`: the size report of a project (lib/sizereport.ts), by the app's own code without the app. The CLI
// (crates/cli, size.rs) starts this in Node with the job as its argument and answers its backend commands over the
// pipe (ipc.ts: pack_sizes among them); the report goes back as it is. Nothing is written.

import { headless, type Message } from "./host";
import { sizeReport, type SizeReport } from "../lib/sizereport";

export interface SizeJob {
  /** The project folder. */
  root: string;
  /** As `w3proj pack --attributes` and `--list-locale-tables`. */
  attributes?: boolean;
  listLocaleTables?: boolean;
  /** Settings that win over the project's and the defaults (the game folder). */
  settings: Record<string, unknown>;
}

export interface SizeJobReport extends SizeReport { messages: Message[] }

export async function size(job: SizeJob): Promise<SizeJobReport> {
  const { w3, workspace, messages } = headless([], job.settings);
  await workspace.open(job.root);
  const report = await sizeReport(w3, { attributes: job.attributes, listLocaleTables: job.listLocaleTables });
  return { ...report, messages };
}
