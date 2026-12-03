// Moving placed objects: the undo step for a move, and keeping a moved group on the map.

/** Where an object stands and how it faces; `flags` only for doodads, whose fixed-height flag a move may clear. */
export interface Pose { position: [number, number, number]; angle: number; flags?: number }
export interface Bounds { left: number; right: number; bottom: number; top: number }

export interface MoveDeps<E> {
  setPlacement(entry: E, position: [number, number, number], angle: number, flags?: number): void;
  /** Redraws the selection rings after the entries moved. */
  refreshRings(): void;
  pushEdit(edit: { undo: () => void; redo: () => void; terrain: false; objects: false }): void;
}

/** One undo step for moving or turning entries that are already where they now stand (`poseOf` gives the
 *  pose after). The rings follow them now, and after every undo and redo. */
export function pushMoveEdit<E>(entries: E[], before: Pose[], after: Pose[], deps: MoveDeps<E>) {
  deps.pushEdit({ undo: () => putBack(entries, before, deps), redo: () => putBack(entries, after, deps), terrain: false, objects: false });
  deps.refreshRings();
}

/** Puts entries back to poses, the flags too (a fixed height a move or turn cleared on the way), and redraws the
 *  rings: an undo or redo, and a turn toward the pointer given up (Esc). */
export function putBack<E>(entries: E[], poses: Pose[], deps: Pick<MoveDeps<E>, "setPlacement" | "refreshRings">) {
  entries.forEach((e, i) => deps.setPlacement(e, [...poses[i].position], poses[i].angle, poses[i].flags));
  deps.refreshRings();
}

/** The shift (dx, dy) cut back so that every point stays inside its bounds, all by the same amount: a
 *  group keeps its shape and stops at the edge together. A point already outside its bounds doesn't hold
 *  the others back. */
export function clampShift(points: readonly (readonly [number, number])[], bounds: readonly Bounds[], dx: number, dy: number): [number, number] {
  let loX = -Infinity, hiX = Infinity, loY = -Infinity, hiY = Infinity;
  points.forEach(([x, y], i) => {
    const b = bounds[i];
    if (x < b.left || x > b.right || y < b.bottom || y > b.top) return;
    loX = Math.max(loX, b.left - x); hiX = Math.min(hiX, b.right - x);
    loY = Math.max(loY, b.bottom - y); hiY = Math.min(hiY, b.top - y);
  });
  return [Math.min(Math.max(dx, loX), hiX), Math.min(Math.max(dy, loY), hiY)];
}

/**
 * The shift as the World Editor takes it at the limit: a step that would pass a bound isn't cut back, it's refused,
 * and the object stays where it was (we-compare edge-last-step: a footman nudged by 8 stops at 3296, not at the
 * limit 3297). Per axis: where the shift fits it is as asked, where it doesn't it is `held` (a drag: the shift of its
 * last motion that fitted; a nudge: 0).
 */
export function refuseShift(points: readonly (readonly [number, number])[], bounds: readonly Bounds[], dx: number, dy: number, held: readonly [number, number] = [0, 0],
  settle?: (i: number, x: number, y: number) => readonly [number, number]): [number, number] {
  const [cx, cy] = clampShift(points, bounds, dx, dy);
  let fitsX = cx === dx, fitsY = cy === dy;
  // A doodad on a grid is judged where it will stand, not where the pointer is: 4090 passes the bound, and is 4096 once
  // snapped (we-compare edge-group-drag: the editor leaves a tree dragged past the edge on the grid point inside it).
  if (settle) {
    points.forEach(([x, y], i) => {
      const b = bounds[i];
      if (x < b.left || x > b.right || y < b.bottom || y > b.top) return;
      const [sx, sy] = settle(i, x + dx, y + dy);
      if (sx < b.left || sx > b.right) fitsX = false;
      if (sy < b.bottom || sy > b.top) fitsY = false;
    });
  }
  return [fitsX ? dx : held[0], fitsY ? dy : held[1]];
}
