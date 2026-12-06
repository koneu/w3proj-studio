// A drop that nothing in the page took must not open the dropped file in the window (a dropped .html replaced the
// whole app on Linux). Listens at the document, after the page's own handlers: what one of them took
// (`preventDefault`) is left alone; the rest is refused, so the browser's own handling (navigate to the file) doesn't run.
// Only drags that carry files from outside: a drag of a row inside the page that no target took must stay not offered
// (a trigger line dragged onto itself read as a drop target, app-smoke triggerMultiSelect).

interface Target {
  addEventListener(type: string, fn: (e: DragLike) => void): void;
  removeEventListener(type: string, fn: (e: DragLike) => void): void;
}
interface DragLike {
  defaultPrevented: boolean;
  preventDefault(): void;
  dataTransfer?: { dropEffect: string; types?: ArrayLike<string> } | null;
}

/** Returns what takes the listeners off again. */
export function refuseStrayDrops(target: Target = document as unknown as Target): () => void {
  // A drag that started in this page (dragstart seen, no dragend yet) is never one from outside, whatever it carries
  // (a dragged link has text/uri-list too).
  let inside = false;
  // Files from the file manager: "Files" (WebView2); WebKitGTK shows them only as text/uri-list.
  const carriesFiles = (e: DragLike) => {
    if (inside) return false;
    const types = Array.from(e.dataTransfer?.types ?? []);
    return types.includes("Files") || types.includes("text/uri-list");
  };
  const start = () => { inside = true; };
  const end = () => { inside = false; };
  const over = (e: DragLike) => {
    if (e.defaultPrevented || !carriesFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
  };
  const drop = (e: DragLike) => { if (!e.defaultPrevented && carriesFiles(e)) e.preventDefault(); inside = false; };
  // A dragend of a source taken out of the page never reaches the document: every drag in the page starts with a press.
  const listeners: [string, (e: DragLike) => void][] = [["dragover", over], ["drop", drop], ["dragstart", start], ["dragend", end], ["mousedown", end]];
  for (const [type, fn] of listeners) target.addEventListener(type, fn);
  return () => { for (const [type, fn] of listeners) target.removeEventListener(type, fn); };
}
