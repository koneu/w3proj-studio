// The decode worker (decodepool.ts): runs one job at a time and hands the buffers back.

import { runJob, transferables, type DecodeJob } from "./decodejob";

self.onmessage = (ev: MessageEvent<{ id: number; job: DecodeJob }>) => {
  const result = runJob(ev.data.job);
  (self as unknown as Worker).postMessage({ id: ev.data.id, result }, transferables(result));
};
