import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";
import type { BackendCommand, Disposable } from "../extensions/api";

/** Commands whose answer is text, sent by the backend as its UTF-8 bytes (an ArrayBuffer here) rather than as a JSON
 *  string, which it would escape and the IPC parse once more before the caller parses the JSON inside. `invoke` gives
 *  their callers the string as before. A host that answers with a string (the web demo's) is passed through. */
const TEXT_ANSWERS = new Set(["fs_read_text", "codec_decode"]);
const utf8 = new TextDecoder();

export function invoke<T = unknown>(command: BackendCommand, args?: Record<string, unknown>): Promise<T> {
  if (!TEXT_ANSWERS.has(command)) return tauriInvoke<T>(command, args);
  return tauriInvoke<unknown>(command, args).then((v) => (v instanceof ArrayBuffer || ArrayBuffer.isView(v) ? utf8.decode(v as Uint8Array) : v) as T);
}

export async function listen<T>(event: string, handler: (payload: T) => void): Promise<Disposable> {
  const un = await tauriListen<T>(event, (e) => handler(e.payload));
  return { dispose: un };
}

export async function readBytes(path: string): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>("fs_read_bytes", { path }));
}

export class NotUtf8Error extends Error {
  constructor(path: string) {
    super(`${path} is not valid UTF-8`);
    this.name = "NotUtf8Error";
  }
}

export async function readText(path: string): Promise<string> {
  try {
    return await invoke<string>("fs_read_text", { path });
  } catch (e) {
    if (e === "NOT_UTF8") throw new NotUtf8Error(path);
    throw e;
  }
}

/** The user's settings.json (SettingsService.load): the backend writes it only through settings_write, which asks the
 *  user before a program to start or a game folder they didn't pick takes effect; fs_write_text refuses it. */
let settingsFile: string | null = null;

export function setSettingsFile(path: string | null) {
  settingsFile = path;
}

/** Text goes as its UTF-8 bytes in the raw request body (`writeBytes`), not as an escaped JSON argument. */
export function writeText(path: string, text: string): Promise<{ size: number; modified: number }> {
  if (settingsFile !== null && path === settingsFile) return invoke("settings_write", { text });
  return writeBytes(path, new TextEncoder().encode(text));
}

/** Binary files go as the raw request body (no JSON number arrays). */
export function writeBytes(path: string, bytes: Uint8Array): Promise<{ size: number; modified: number }> {
  return tauriInvoke("fs_write_bytes", bytes, { headers: { path: encodeURIComponent(path) } });
}

export { isAbsolutePath, joinPath } from "../lib/paths";
