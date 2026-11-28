// A sound's other formats: the game plays a sound under .wav, .flac, .ogg or .mp3, whichever of those files the map has
// (the sound check in Problems looks for the same variants). Moving one of them offers to move the others with it.

const SOUND = /\.(wav|flac|ogg|mp3)$/i;

const noExt = (p: string) => p.replace(/\.[^.\\/]*$/, "");

/** The moves of the siblings of a sound moved `from` -> `to`: the other entries (`entries`: shown path and a handle) of
 *  the same folder and name under another sound extension, each to the new name with its own extension. Nothing for a
 *  file that isn't a sound, or a `to` that is not a sound path (the sound got another kind of file). */
export function soundSiblings<T>(entries: readonly { path: string; entry: T }[], from: string, to: string): { entry: T; from: string; to: string }[] {
  if (!SOUND.test(from) || !SOUND.test(to)) return [];
  const stem = noExt(from).replace(/\//g, "\\").toLowerCase();
  const target = noExt(to);
  const seen = new Set<string>();
  const out: { entry: T; from: string; to: string }[] = [];
  for (const { path, entry } of entries) {
    const p = path.replace(/\//g, "\\");
    if (!SOUND.test(p) || p.toLowerCase() === from.replace(/\//g, "\\").toLowerCase()) continue;
    if (noExt(p).toLowerCase() !== stem || seen.has(p.toLowerCase())) continue;
    seen.add(p.toLowerCase());
    out.push({ entry, from: p, to: target + /\.[^.\\/]*$/.exec(p)![0] });
  }
  return out;
}
