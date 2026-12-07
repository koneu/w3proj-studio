// The names over the map (TerrainViewportHandle.setLabels) as HTML elements. A map can have hundreds (one per region),
// and a tab gives all of them again with every mouse move of a drag: elements made anew each time were most of a drag's
// time, so a name keeps its element while its text and colour stay.

export interface LabelSpec { x: number; y: number; text: string; rgb?: [number, number, number] }
/** `look`: the text and colour `el` was made for. */
export interface MapLabel<E = HTMLElement> { x: number; y: number; el: E; look: string }

/** The labels for `list`, with the elements of `old` where they show the same; `same`: these are the very elements of
 *  `old`, in its order, so the page needn't change. */
export function keepLabels<E>(old: readonly MapLabel<E>[], list: readonly LabelSpec[], make: (l: LabelSpec) => E): { labels: MapLabel<E>[]; same: boolean } {
  const free = new Map<string, E[]>();
  for (let i = old.length - 1; i >= 0; i--) { const l = old[i], els = free.get(l.look); if (els) els.push(l.el); else free.set(l.look, [l.el]); }
  const labels = list.map((l) => {
    const look = `${l.rgb?.join(",") ?? ""}|${l.text}`;
    return { x: l.x, y: l.y, look, el: free.get(look)?.pop() ?? make(l) };
  });
  return { labels, same: labels.length === old.length && labels.every((l, i) => l.el === old[i].el) };
}

type Placeable = { hidden: HTMLElement["hidden"]; style: { transform: string } };
/** Where each element was put last. */
const placed = new WeakMap<Placeable, string>();
/** Puts a label's middle at a point of the view (null: not in view); an element already there isn't touched. */
export function placeLabel(el: Placeable, at: readonly [number, number] | null) {
  const to = at ? `translate(-50%, -50%) translate(${Math.round(at[0])}px, ${Math.round(at[1])}px)` : "";
  if (placed.get(el) === to) return;
  placed.set(el, to);
  el.hidden = !at;
  if (at) el.style.transform = to;
}
