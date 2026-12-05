// Which animation a placed object stands in. One model can hold several looks: the four Human
// towers share a file, and the unit's Animprops (animProps, "upgrade,second") names the look.

/** Words in animation names that mark a look of the model, not a moment of the animation. */
const LOOKS = new Set(["upgrade", "first", "second", "third", "fourth", "fifth", "alternate", "swim"]);

const wordsOf = (name: string) => name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** An Animprops value as its words. No model has an "alternateex" animation: units with that
 *  word (a Demon Hunter's Metamorphosis) stand in their Alternate ones. */
export const parseAnimProps = (value: string): string[] =>
  [...new Set(value.split(",").map((p) => p.trim().toLowerCase().replace(/^alternateex$/, "alternate")).filter(Boolean))];

/** The Stand animations of a look that are variants of the first: the same words but for a number (Stand, Stand - 2,
 *  Stand 3), which the game takes in turns so that units standing together don't move alike. "Stand Ready" or
 *  "Stand Hit" next to a "Stand" are other poses, not variants. */
export function standSequences<S extends { name: string }>(sequences: readonly S[], props: readonly string[] = []): S[] {
  const anywhere = sequences.filter((s) => wordsOf(s.name).includes("stand"));
  const leading = anywhere.filter((s) => wordsOf(s.name)[0] === "stand");
  const fits = (list: S[]) => list.filter((s) => props.every((p) => wordsOf(s.name).includes(p)));
  const looks = (s: S) => wordsOf(s.name).filter((w) => LOOKS.has(w) && !props.includes(w)).length;
  const pool = [fits(leading), fits(anywhere), leading, anywhere].find((l) => l.length) ?? [];
  if (!pool.length) return sequences.length ? [sequences[0]] : [];
  const first = pool.reduce((best, s) => (looks(s) < looks(best) ? s : best));
  const shape = (s: S) => wordsOf(s.name).filter((w) => !/^\d+$/.test(w)).join(" ");
  return [first, ...pool.filter((s) => s !== first && shape(s) === shape(first))];
}

/** The look of a destructable placed dead (life 0). */
export const DEAD_LOOK = "death";

/** How a destructable placed dead stands: still at the last frame of its Death animation (the first whose name has the
 *  word, e.g. "death" or "Death 1"), as the World Editor draws it: a tree as its stump, a barricade (whose death hides
 *  it) not at all (we-drive SD, branch we-picture-checks). Undefined for a model without one. */
export function deadSequence<S extends { name: string }>(sequences: readonly S[]): S | undefined {
  return sequences.find((s) => wordsOf(s.name).includes("death"));
}

/** The first of the Stand animations of a look: how a placed object stands without a variant of its own. */
export function standSequence<S extends { name: string }>(sequences: readonly S[], props: readonly string[] = []): S | undefined {
  return standSequences(sequences, props)[0];
}
