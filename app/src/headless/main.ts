// The entry of the bundle the w3proj CLI runs in Node (app/scripts/headless.mjs builds it):
// `node w3proj-headless.mjs <job as JSON>`. The job's kind is its `task`; the report goes back over the pipe.

import { packPrepare, type PackPrepareJob } from "./packprepare";
import { finish, install } from "./ipc";
import { rebuild, type Job } from "./rebuild";
import { check, type CheckJob } from "./check";
import { seams, type SeamsJob } from "./seams";
import { gamedata, type GameDataJob } from "./gamedata";
import { size, type SizeJob } from "./size";
import { fairness, type FairnessJob } from "./fairness";
import { replayFolder, type ReplayFolderJob } from "./replayfolder";
import { diffImages, type DiffImagesJob } from "./diffimages";

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

install();
const job = JSON.parse(process.argv[2] ?? "{}") as { task?: string };
if (job.task === "rebuild") rebuild(job as Job).then(finish, (e) => finish({ error: text(e) }));
else if (job.task === "check") check(job as CheckJob).then(finish, (e) => finish({ error: text(e) }));
else if (job.task === "packPrepare") packPrepare(job as PackPrepareJob).then(finish, (e) => finish({ error: text(e) }));
else if (job.task === "seams") seams(job as SeamsJob).then(finish, (e) => finish({ error: text(e) }));
else if (job.task === "gamedata") gamedata(job as unknown as GameDataJob).then(finish, (e) => finish({ error: text(e) }));
else if (job.task === "size") size(job as unknown as SizeJob).then(finish, (e) => finish({ error: text(e) }));
else if (job.task === "fairness") fairness(job as unknown as FairnessJob).then(finish, (e) => finish({ error: text(e) }));
else if (job.task === "replayFolder") replayFolder(job as unknown as ReplayFolderJob).then(finish, (e) => finish({ error: text(e) }));
else if (job.task === "diffImages") diffImages(job as unknown as DiffImagesJob).then(finish, (e) => finish({ error: text(e) }));
else void finish({ error: `the headless host has no task ${JSON.stringify(job.task)}` });
