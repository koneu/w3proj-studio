// Pictures (icons, textures) for <img> elements, cached per project as object URLs. A data URL meant a PNG encoded on
// the UI thread (canvas.toDataURL) and a base64 string the size of the file held for the whole session; canvas.toBlob
// encodes without holding up the page, and the URL is a short name for the blob. A blob URL lives until it is revoked,
// and the loaders live as long as the app: the cache owns every URL it made and revokes them when it drops them (the
// open project changed), so a session's map switches don't pile them up.

import type { W3Api } from "../../extensions/api";
import { decodeImage } from "../../lib/image/index.ts";
import { levelFor } from "../../lib/model/gltexture";
import { readImportedFor } from "../../lib/imports";

/** Object URLs by key, each revoked when its entry is dropped. */
export class BlobUrls {
  private readonly urls = new Map<string, string>();
  constructor(private readonly api: Pick<PictureDeps, "createUrl" | "revokeUrl">) {}
  /** A URL for the blob under `key` (one there before is revoked). */
  add(key: string, blob: Blob): string {
    this.drop(key);
    const url = this.api.createUrl(blob);
    this.urls.set(key, url);
    return url;
  }
  drop(key: string): void {
    const url = this.urls.get(key);
    if (url === undefined) return;
    this.urls.delete(key);
    this.api.revokeUrl(url);
  }
  clear(): void {
    for (const key of [...this.urls.keys()]) this.drop(key);
  }
  get size(): number { return this.urls.size; }
}

export interface PictureDeps {
  /** The image file's bytes as a picture no larger than about `maxSize` a side (none: its full size). */
  encode(bytes: Uint8Array, path: string, maxSize?: number): Promise<Blob>;
  createUrl(blob: Blob): string;
  revokeUrl(url: string): void;
}

/** Decodes an image file (BLP, TGA, DDS, …) and encodes it as a PNG: its first mip level at least `maxSize` tall,
 *  scaled down here if the file has none that small. */
export async function encodePicture(bytes: Uint8Array, path: string, maxSize?: number): Promise<Blob> {
  const image = decodeImage(bytes, path), mip = image.mip(maxSize ? levelFor(image, maxSize) : 0);
  let canvas = document.createElement("canvas");
  canvas.width = mip.width;
  canvas.height = mip.height;
  canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(mip.rgba), mip.width, mip.height), 0, 0);
  if (maxSize && mip.height > maxSize * 2) {
    // No small level in the file: scaled here.
    const small = document.createElement("canvas");
    small.height = maxSize;
    small.width = Math.max(1, Math.round((mip.width * maxSize) / mip.height));
    small.getContext("2d")!.drawImage(canvas, 0, 0, small.width, small.height);
    canvas = small;
  }
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error(`${path} could not be encoded`))), "image/png"));
}

const BROWSER: PictureDeps = { encode: encodePicture, createUrl: (b) => URL.createObjectURL(b), revokeUrl: (u) => URL.revokeObjectURL(u) };

export interface ImageLoader {
  /** The picture of an image path (the map's imports first, then the game's files) as a URL for an <img>, or null. */
  (path: string): Promise<string | null>;
  /** Drops what is cached and revokes its URLs. */
  clear(): void;
  /** How many URLs the cache holds now (for tests). */
  readonly held: number;
}

/** Images (icons, textures) as object URLs: the map's imports first, then the game's files, cached for the open
 *  project. `maxSize`: the picture is made no larger than about this a side. */
export function imageLoader(w3: W3Api, maxSize?: number, deps: PictureDeps = BROWSER): ImageLoader {
  // The project the cache is of; a picture asked while another one is open is the other project's (its imports).
  let root: string | undefined | null = null;
  let cache = new Map<string, Promise<string | null>>();
  let owned = new BlobUrls(deps);
  const clear = () => {
    cache = new Map();
    owned.clear();
    owned = new BlobUrls(deps);
  };
  const follow = () => {
    const now = w3.workspace.project()?.root;
    if (now !== root) { clear(); root = now; }
  };
  // Dropped as soon as the project changes, not only at the next picture asked.
  w3.workspace.onDidChange(follow);
  // Icons of a list fill in as they come: the reads someone waits on (a map opening) go first.
  const background = { background: true, shared: true };
  const load = (path: string) => {
    follow();
    const key = path.toLowerCase();
    let p = cache.get(key);
    if (!p) {
      const mine = owned;
      p = (async () => {
        const project = w3.workspace.project();
        // The map's import under its name on disk, whatever the case the field names (as the game finds it); in
        // Reforged its Reforged version (_HD.w3mod\) first.
        const own = project ? await readImportedFor(w3, path, w3.settings.get<string>("game.graphicsMode") ?? "hd").catch(() => null) : null;
        const bytes = own ?? await w3.game.read(path, background);
        const blob = await deps.encode(bytes, path, maxSize);
        // Dropped meanwhile (another project): no URL is made, so none is left behind.
        return mine === owned ? mine.add(key, blob) : null;
      })().catch(() => null);
      cache.set(key, p);
    }
    return p;
  };
  return Object.defineProperties(load, { clear: { value: clear }, held: { get: () => owned.size } }) as ImageLoader;
}
