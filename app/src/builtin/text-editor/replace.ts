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

/** The change from `cur` to `next` as `replaceBetween`, placed for an editor document whose line break is `eol`: in its
 * positions a line break counts once (the strings hold `eol` whole), so with CRLF every line above the change moves it
 * back by one. Neither end falls inside a two-character line break, of either text. */
export function docChangeBetween(cur: string, next: string, eol: string): TextChange | null {
  if (cur === next) return null;
  const inBreak = (s: string, at: number) => eol.length === 2 && at > 0 && at < s.length && s[at - 1] === eol[0] && s[at] === eol[1];
  let a = 0;
  while (a < cur.length && a < next.length && cur[a] === next[a]) a++;
  while (a > 0 && (inBreak(cur, a) || inBreak(next, a))) a--;
  let b = 0;
  while (b < cur.length - a && b < next.length - a && cur[cur.length - 1 - b] === next[next.length - 1 - b]) b++;
  while (b > 0 && (inBreak(cur, cur.length - b) || inBreak(next, next.length - b))) b--;
  const at = (off: number) => off - (eol.length - 1) * (cur.slice(0, off).split(eol).length - 1);
  return { from: at(a), to: at(cur.length - b), insert: next.slice(a, next.length - b) };
}
