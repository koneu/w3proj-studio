// A JSON document whose string values can be changed in place: everything else of the text (formatting, key order,
// fields nobody here knows, numbers as written) stays byte for byte, and only the changed strings are written anew.
// Rename across the map (lib/rename.ts) rewrites ids in the project's map files this way.

type Container = Record<string, unknown> | unknown[];

/** One string value of the text: where it is, and what it said. */
interface Spot { start: number; end: number; was: string }

/** A JSON text read so that its string values can be changed (`doc`, a plain value to change in place) and the text
 *  written back with only those strings replaced (`text()`). */
export interface SpliceDoc<T = unknown> {
  readonly doc: T;
  /** The text with the changed strings; null when none changed. Throws when anything but a string value changed (a
   *  member added, removed, or of another type): those can't be written in place. */
  text(): string | null;
}

class Reader {
  at = 0;
  readonly spots = new Map<Container, Map<string | number, Spot>>();
  constructor(private s: string) {}

  fail(what: string): never { throw new Error(`Not JSON at ${this.at}: ${what}`); }

  space() {
    while (this.at < this.s.length) {
      const c = this.s.charCodeAt(this.at);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) this.at++;
      else break;
    }
  }

  value(owner: Container | null, key: string | number, depth: number): unknown {
    if (depth > 512) this.fail("nested too deep");
    this.space();
    const c = this.s[this.at];
    if (c === "{") {
      this.at++;
      const o: Record<string, unknown> = {};
      this.space();
      if (this.s[this.at] === "}") { this.at++; return o; }
      for (;;) {
        this.space();
        if (this.s[this.at] !== "\"") this.fail("a key");
        const k = this.string();
        this.space();
        if (this.s[this.at] !== ":") this.fail("':'");
        this.at++;
        // JSON.parse keeps the last of a key given twice; so does this (its spot is the last one's).
        Object.defineProperty(o, k, { value: this.value(o, k, depth + 1), enumerable: true, writable: true, configurable: true });
        this.space();
        if (this.s[this.at] === ",") { this.at++; continue; }
        if (this.s[this.at] === "}") { this.at++; return o; }
        this.fail("',' or '}'");
      }
    }
    if (c === "[") {
      this.at++;
      const a: unknown[] = [];
      this.space();
      if (this.s[this.at] === "]") { this.at++; return a; }
      for (;;) {
        a.push(this.value(a, a.length, depth + 1));
        this.space();
        if (this.s[this.at] === ",") { this.at++; continue; }
        if (this.s[this.at] === "]") { this.at++; return a; }
        this.fail("',' or ']'");
      }
    }
    if (c === "\"") {
      const start = this.at;
      const v = this.string();
      if (owner) {
        let m = this.spots.get(owner);
        if (!m) this.spots.set(owner, (m = new Map()));
        m.set(key, { start, end: this.at, was: v });
      }
      return v;
    }
    const m = /^(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(this.s.slice(this.at, this.at + 400));
    if (!m) this.fail("a value");
    this.at += m[0].length;
    return JSON.parse(m[0]);
  }

  string(): string {
    const start = this.at;
    this.at++;
    for (;;) {
      if (this.at >= this.s.length) this.fail("an unterminated string");
      const c = this.s.charCodeAt(this.at);
      if (c === 0x22) break;
      if (c < 0x20) this.fail("a control character in a string");
      this.at += c === 0x5c ? 2 : 1;
    }
    this.at++;
    return JSON.parse(this.s.slice(start, this.at)) as string;
  }
}

/** Reads `text` (JSON; a byte order mark before it is kept). Throws on what isn't JSON. */
export function spliceJson<T = unknown>(text: string): SpliceDoc<T> {
  const bom = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const r = new Reader(text);
  r.at = bom;
  const doc = r.value(null, "", 0) as T;
  r.space();
  if (r.at !== text.length) r.fail("text after the value");
  const spots = r.spots;
  // What the document is, apart from its strings, to tell a change of anything else.
  const shape = (v: unknown): string => JSON.stringify(v, (_k, x) => (typeof x === "string" ? "" : x));
  const before = shape(doc);
  return {
    doc,
    text() {
      if (shape(doc) !== before) throw new Error("Only string values can be changed in place.");
      const edits: { start: number; end: number; to: string }[] = [];
      for (const [owner, m] of spots) {
        for (const [key, spot] of m) {
          const now = (owner as Record<string | number, unknown>)[key];
          if (typeof now !== "string") throw new Error("Only string values can be changed in place.");
          if (now !== spot.was) edits.push({ start: spot.start, end: spot.end, to: JSON.stringify(now) });
        }
      }
      if (!edits.length) return null;
      edits.sort((a, b) => a.start - b.start);
      let out = "", from = 0;
      for (const e of edits) { out += text.slice(from, e.start) + e.to; from = e.end; }
      return out + text.slice(from);
    },
  };
}
