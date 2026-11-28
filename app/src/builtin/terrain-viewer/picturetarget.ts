// Which terrain editor terrain_screenshot takes its picture of. A project can hold two terrain files
// (war3map.w3e and war3map.w3e.txt), each with its own editor tab: the picture is never of a tab the
// user doesn't see when one they see would do.

/**
 * The terrain file to take the picture of: the one asked for; else the one in front, when it is one
 * of the project's terrain files; else one whose editor is open; else null (the project's own,
 * opened if need be). `terrains` are the project's terrain files. Paths compare without case.
 */
export function pictureTarget(asked: unknown, active: string | null, terrains: readonly string[], isOpen: (path: string) => boolean): string | null {
  const known = (p: string) => terrains.find((t) => t.toLowerCase() === p.toLowerCase());
  if (asked !== undefined && asked !== null && asked !== "") {
    const found = typeof asked === "string" ? known(asked.replace(/\\/g, "/")) : undefined;
    if (!found) throw new Error(`file must be one of the project's terrain files: ${terrains.join(", ") || "it has none"}.`);
    return found;
  }
  if (active && known(active)) return active;
  return terrains.find(isOpen) ?? null;
}

/** The part of a page an element is laid out in (only what layOutOffscreen needs). */
export interface Box { hidden: boolean | string; parentElement: Box | null; clientWidth: number; clientHeight: number; style: { cssText: string } }

/**
 * A tab behind another one (an ancestor `hidden`) laid out off screen, at the size of the area it sits in, so its
 * canvas can draw a picture while the user's tab stays in front. Returns what puts it back; nothing to do for an
 * element on screen.
 */
export function layOutOffscreen(el: Box): () => void {
  let tab: Box | null = el;
  while (tab && !tab.hidden) tab = tab.parentElement;
  if (!tab) return () => {};
  const area = tab.parentElement;
  const width = area?.clientWidth || 1280, height = area?.clientHeight || 800;
  const style = tab.style.cssText, was = tab.hidden;
  tab.hidden = false;
  tab.style.cssText = `${style};position:fixed;left:-${width + 1000}px;top:0;width:${width}px;height:${height}px;pointer-events:none`;
  const own = tab;
  return () => { own.style.cssText = style; own.hidden = was; };
}
