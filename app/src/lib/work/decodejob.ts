// What a decode worker does with one job, as plain functions: the worker (decode.worker.ts) and the synchronous
// fallback (decodepool.ts) both run these, so they can't differ. Plain data in, plain data (typed arrays) out.

import { decodeImage, type BlockImage, type DecodedImage, type Mip } from "../image/index.ts";
import { shrinkImage, type Shrunk } from "../image/shrink.ts";
import { modelLook, type ModelLook } from "../model/look";
import { parseModel } from "../model/mdl";
import { smallestMipColor } from "../image/mipcolor";
import { fullDetailOnly, parseMdx, type Model } from "../model/mdx";

export type DecodeJob =
  /** `need`: the texels along a side it is needed at (shrink.ts); left out, the whole image. */
  | { kind: "image"; bytes: Uint8Array; name: string; need?: number }
  | { kind: "color"; bytes: Uint8Array; name: string }
  /** `full`: only the full detail's meshes (fullDetailOnly), the others never leave the worker. */
  | { kind: "model" | "mdx"; bytes: Uint8Array; full?: boolean }
  /** modelLook of the parsed model: its meshes never leave the worker. */
  | { kind: "look"; bytes: Uint8Array };

/** A decoded image as plain data. Level 0 is decoded when the file has no blocks a GPU reads as they are (otherwise
 *  only when a graphics card refuses them: then it is decoded on the calling side, from the file's bytes). */
export interface ImageSnapshot {
  format: string;
  width: number;
  height: number;
  hasAlpha: boolean;
  mipCount: number;
  mip0?: Mip;
  blocks?: BlockImage;
  /** A job with `need`: what the image was before its largest levels were left off. */
  from?: Shrunk;
}

export type DecodeResult =
  | { ok: true; image: ImageSnapshot }
  | { ok: true; model: Model }
  | { ok: true; look: ModelLook }
  | { ok: true; color: [number, number, number] | null }
  | { ok: false; message: string };

export function snapshotImage(image: DecodedImage & { from?: Shrunk }): ImageSnapshot {
  const { format, width, height, hasAlpha, mipCount, blocks, from } = image;
  return { format, width, height, hasAlpha, mipCount, blocks, ...(blocks ? {} : { mip0: image.mip(0) }), ...(from ? { from } : {}) };
}

/** The image the calling side uses: the snapshot, with the levels it didn't get decoded from the bytes on demand. */
export function imageOf(s: ImageSnapshot, bytes: Uint8Array, name: string): DecodedImage & { from?: Shrunk } {
  let full: DecodedImage | undefined;
  const dropped = s.from?.level ?? 0;
  return {
    ...(s.from ? { from: s.from } : {}),
    format: s.format, width: s.width, height: s.height, hasAlpha: s.hasAlpha, mipCount: s.mipCount, blocks: s.blocks,
    mip: (level) => (level === 0 && s.mip0) || (full ??= decodeImage(bytes, name)).mip(level + dropped),
  };
}

export function runJob(job: DecodeJob): DecodeResult {
  try {
    if (job.kind === "color") return { ok: true, color: smallestMipColor(decodeImage(job.bytes, job.name)) };
    if (job.kind === "image") {
      const image = decodeImage(job.bytes, job.name);
      return { ok: true, image: snapshotImage(job.need === undefined ? image : shrinkImage(image, job.need)) };
    }
    if (job.kind === "look") return { ok: true, look: modelLook(parseModel(job.bytes)) };
    const model = job.kind === "mdx" ? parseMdx(job.bytes) : parseModel(job.bytes);
    return { ok: true, model: job.full ? fullDetailOnly(model) : model };
  } catch (e) {
    return { ok: false, message: (e as Error)?.message ?? String(e) };
  }
}

/** The buffers of a result a message can hand over instead of copying (each once). Models are copied: a graph of
 *  small arrays, mostly views of one buffer, which the copy keeps as it is. */
export function transferables(r: DecodeResult): ArrayBuffer[] {
  if (!r.ok || !("image" in r)) return [];
  const out = new Set<ArrayBuffer>();
  const add = (a: ArrayBufferView | undefined) => { if (a && a.buffer instanceof ArrayBuffer) out.add(a.buffer); };
  add(r.image.mip0?.rgba);
  r.image.blocks?.levels.forEach((l) => add(l.data));
  return [...out];
}
