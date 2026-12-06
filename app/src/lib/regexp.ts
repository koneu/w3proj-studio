/** `text` as a pattern that matches only itself: a variable name from a map file ("(", ".", "$") isn't regex syntax. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
