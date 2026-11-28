// Archive names (war3mapImported\x.mdx) ↔ project paths (war3mapImported/x.mdx),
// as the unpacker maps them (crates/w3proj/src/paths.rs): `\` separates
// folders; characters Windows rejects, `%`, `/`, trailing dots/spaces and
// device names are escaped as %XX per component.

const RESERVED = new Set(["CON", "PRN", "AUX", "NUL", ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`), ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`)]);

// A name that isn't UTF-8 (an old map's (listfile) in CP949, GBK, CP1251…) keeps each byte that isn't part of valid
// UTF-8 as one character U+F780 + (byte - 0x80), as the Rust side does (crates/mpq/src/name.rs); a project path has it
// as %XX of that byte.
const RAW_FIRST = 0xf780, RAW_LAST = 0xf7ff;
const rawByte = (c: string): number | undefined => {
  const v = c.codePointAt(0)!;
  return v >= RAW_FIRST && v <= RAW_LAST ? v - RAW_FIRST + 0x80 : undefined;
};
const hex = (b: number) => `%${b.toString(16).toUpperCase().padStart(2, "0")}`;

const mustEscape = (c: string) => /[<>:"|?*%/\\]/.test(c) || c.charCodeAt(0) < 0x20 || rawByte(c) !== undefined;
const escaped = (c: string) => {
  const raw = rawByte(c);
  return raw !== undefined ? hex(raw) : [...new TextEncoder().encode(c)].map(hex).join("");
};

/** The length of the valid UTF-8 sequence at `i` (as Rust's from_utf8 takes it: no overlong forms, surrogates or
 *  code points past U+10FFFF), or 0. */
function utf8Length(b: number[], i: number): number {
  const c = b[i]!;
  if (c < 0x80) return 1;
  const cont = (k: number, lo = 0x80, hi = 0xbf) => i + k < b.length && b[i + k]! >= lo && b[i + k]! <= hi;
  if (c >= 0xc2 && c <= 0xdf) return cont(1) ? 2 : 0;
  if (c >= 0xe0 && c <= 0xef) {
    const [lo, hi] = c === 0xe0 ? [0xa0, 0xbf] : c === 0xed ? [0x80, 0x9f] : [0x80, 0xbf];
    return cont(1, lo, hi) && cont(2) ? 3 : 0;
  }
  if (c >= 0xf0 && c <= 0xf4) {
    const [lo, hi] = c === 0xf0 ? [0x90, 0xbf] : c === 0xf4 ? [0x80, 0x8f] : [0x80, 0xbf];
    return cont(1, lo, hi) && cont(2) && cont(3) ? 4 : 0;
  }
  return 0;
}

const UTF8 = new TextDecoder("utf-8", { ignoreBOM: true });
const rawChar = (b: number) => String.fromCharCode(RAW_FIRST + b - 0x80);

/** A name's bytes as text (crates/mpq/src/name.rs `decode_name`): a name that is UTF-8 as it is (a U+FEFF at the
 *  start too: a plain TextDecoder would drop it as a byte-order mark, but it's part of the name, and the packer keeps
 *  it), any other with each byte >= 0x80 as its stand-in character. A real character of the stand-in range keeps its
 *  three bytes as stand-ins, so the bytes always come back. */
function decodeName(b: number[]): string {
  const ascii = (x: number) => String.fromCharCode(x);
  for (let i = 0; i < b.length;) {
    const n = utf8Length(b, i);
    if (n === 0) return b.map((x) => (x < 0x80 ? ascii(x) : rawChar(x))).join("");
    i += n;
  }
  let out = "";
  for (let i = 0; i < b.length;) {
    const n = utf8Length(b, i);
    const c = UTF8.decode(new Uint8Array(b.slice(i, i + n)));
    out += rawByte(c) !== undefined ? b.slice(i, i + n).map(rawChar).join("") : c;
    i += n;
  }
  return out;
}

function escapeComponent(comp: string): string {
  const reserved = RESERVED.has((comp.split(".")[0] ?? "").toUpperCase());
  const chars = [...comp];
  return chars.map((c, i) => (mustEscape(c) || (i + 1 === chars.length && (c === "." || c === " ")) || (reserved && i === 0) ? escaped(c) : c)).join("");
}

/** Archive name → project path below the map folder ("/"-separated). */
export function toProjectPath(archiveName: string): string {
  const chars = [...archiveName];
  const comps: string[] = [""];
  chars.forEach((c, i) => {
    // Separators that would give empty components stay part of the name (escaped).
    const emptySide = i === 0 || i + 1 === chars.length || chars[i - 1] === "\\";
    if (c === "\\" && !emptySide) comps.push("");
    else comps[comps.length - 1] += c;
  });
  return comps.map(escapeComponent).join("/");
}

/** A UTF-16 surrogate (a lone one the UTF-8 round trip below replaces by U+FFFD) or a stand-in character: the path
 *  takes the full decoding. Built from the codes, so no invisible character sits in the source. */
const SLOW = new RegExp(`[${String.fromCharCode(0xd800)}-${String.fromCharCode(0xdfff)}${String.fromCharCode(RAW_FIRST)}-${String.fromCharCode(RAW_LAST)}]`);

/** Project path below the map folder → archive name. */
export function toArchiveName(projectPath: string): string {
  // Nothing escaped and nothing of SLOW: the name is the path with "\" (most paths, and the Problems checks turn
  // thousands per run).
  if (!projectPath.includes("%") && !SLOW.test(projectPath)) return projectPath.split("/").join("\\");
  return projectPath.split("/").map((part) => {
    const bytes: number[] = [];
    for (let i = 0; i < part.length;) {
      const hex = part[i] === "%" ? part.slice(i + 1, i + 3) : "";
      if (/^[0-9a-fA-F]{2}$/.test(hex)) { bytes.push(parseInt(hex, 16)); i += 3; continue; }
      // A whole character: one outside the Basic Multilingual Plane is two UTF-16 units, its four UTF-8
      // bytes (as the packer writes it) only when encoded together.
      const c = String.fromCodePoint(part.codePointAt(i)!);
      bytes.push(...new TextEncoder().encode(c));
      i += c.length;
    }
    return decodeName(bytes);
  }).join("\\");
}
