// A text changed outside the editor, taken in as one edit: only the part between the common start and end changes,
// so the cursor and the editor's undo history keep their places (a reload would lose both).

export interface TextChange { from: number; to: number; insert: string }

/** The one change that turns `cur` into `next` (null when they are equal). */
export function replaceBetween(cur: string, next: string): TextChange | null {
  if (cur === next) return null;
  let a = 0;
  while (a < cur.length && a < next.length && cur[a] === next[a]) a++;
  let b = 0;
  while (b < cur.length - a && b < next.length - a && cur[cur.length - 1 - b] === next[next.length - 1 - b]) b++;
  return { from: a, to: cur.length - b, insert: next.slice(a, next.length - b) };
}
