// A drop that nothing in the page took must not open the dropped file in the window (a dropped .html replaced the
// whole app on Linux). Listens at the document, after the page's own handlers: what one of them took
// (`preventDefault`) is left alone; the rest is refused, so the browser's own handling (navigate to the file) doesn't run.

interface Target {
  addEventListener(type: string, fn: (e: DragLike) => void): void;
  removeEventListener(type: string, fn: (e: DragLike) => void): void;
}
interface DragLike {
  defaultPrevented: boolean;
  preventDefault(): void;
  dataTransfer?: { dropEffect: string } | null;
}

/** Returns what takes the listeners off again. */
export function refuseStrayDrops(target: Target = document as unknown as Target): () => void {
  const over = (e: DragLike) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
  };
  const drop = (e: DragLike) => { if (!e.defaultPrevented) e.preventDefault(); };
  target.addEventListener("dragover", over);
  target.addEventListener("drop", drop);
  return () => { target.removeEventListener("dragover", over); target.removeEventListener("drop", drop); };
}
