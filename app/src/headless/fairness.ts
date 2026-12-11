// `w3proj fairness`: the fairness report of a project's start locations (builtin/terrain-viewer/fairnesstool.ts, the
// code the terrain editor's tab and the MCP tool fairness_report run) on the saved files, without the app. The CLI
// (crates/cli, fairness.rs) starts this in Node with the job as its argument and prints the report this ends with.
// Nothing is written: the CLI's backend refuses writes for this job.

import { headless, type Message } from "./host";
import type { ExtensionManifest } from "../extensions/api";
import { fairnessReport } from "../builtin/terrain-viewer/fairnesstool";
import type { FairnessReport } from "../builtin/terrain-viewer/fairness";
import { savedGround } from "./check";
import terrainManifest from "../builtin/terrain-viewer/extension.json";
import pathingManifest from "../builtin/terrain-pathing/extension.json";

export interface FairnessJob {
  /** The project folder. */
  root: string;
  /** Percent a measure may differ between starts; absent: the project's setting, else 15. */
  tolerance?: number;
  /** Lumber: trees within this walking distance of a start; absent: the setting, else 1500. */
  walkRange?: number;
  /** Room: buildable cells within this straight distance of a start; absent: the setting, else 900. */
  radius?: number;
  /** Settings that win over the project's and the defaults (the game folder). */
  settings: Record<string, unknown>;
}

export type FairnessJobReport = FairnessReport & { messages: Message[] };

export async function fairness(job: FairnessJob): Promise<FairnessJobReport> {
  const h = headless([terrainManifest, pathingManifest] as ExtensionManifest[], job.settings);
  await h.workspace.open(job.root);
  const set = (key: string) => { const v = h.w3.settings.get<number>(key); return typeof v === "number" && Number.isFinite(v) ? v : undefined; };
  const report = await fairnessReport(h.w3, await savedGround(h), {
    tolerance: job.tolerance ?? set("terrain.fairness.tolerance"),
    walkRange: job.walkRange ?? set("terrain.fairness.walkRange"),
    radius: job.radius ?? set("terrain.fairness.radius"),
  });
  if (!report) throw new Error("the fairness report was cancelled");
  return { ...report, messages: h.messages };
}
