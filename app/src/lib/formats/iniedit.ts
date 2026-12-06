// Edits of INI-style [section] key=value files that keep everything else as it
// is (order, comments, line endings, other sections): war3mapMisc.txt and
// war3mapSkin.txt hold only the values a map changes.

const header = (line: string) => /^\s*\[([^\]]*)\]/.exec(line)?.[1];

/** [section] → key (case-insensitive lookups use lower case) → raw value. */
export function readIni(text: string): Map<string, Map<string, string>> {
  const out = new Map<string, Map<string, string>>();
  let sec: Map<string, string> | undefined;
  for (const line of text.split(/\r?\n/)) {
    const h = header(line);
    if (h !== undefined) {
      const key = h.toLowerCase();
      sec = out.get(key) ?? new Map();
      out.set(key, sec);
      continue;
    }
    if (!sec || /^\s*(\/\/|;)/.test(line)) continue;
    const eq = line.indexOf("=");
    if (eq > 0) sec.set(line.slice(0, eq).trim().toLowerCase(), line.slice(eq + 1));
  }
  return out;
}

const comment = (l: string) => /^\s*(\/\/|;)/.test(l);
const keyOf = (l: string) => (!comment(l) && l.indexOf("=") > 0 ? l.slice(0, l.indexOf("=")).trim().toLowerCase() : undefined);

/** `text` with `key` in `[section]` set to `value`, or removed (`null`). A missing section is
 *  appended; a section left without lines is removed (one with comments stays). readIni lets a later
 *  section of the same name win, so a value is set where readIni reads it (the last occurrence) and
 *  removed from every section of that name. Each line keeps its own line ending. */
export function setIniValue(text: string, section: string, key: string, value: string | null): string {
  // The file's dominant line endings for new lines; new files get the World Editor's (CRLF).
  const eol = text.includes("\r\n") || !text.includes("\n") ? "\r\n" : "\n";
  // lines[i] is followed by eols[i] ("" after the last).
  const lines: string[] = [], eols: string[] = [];
  if (text.length) {
    const parts = text.split(/(\r?\n)/);
    for (let i = 0; i < parts.length; i += 2) { lines.push(parts[i]); eols.push(parts[i + 1] ?? ""); }
  }
  const join = () => lines.map((l, i) => l + eols[i]).join("");
  const want = key.toLowerCase();
  // The [start, end) of every section of that name (start = its header line).
  const secs: Array<[number, number]> = [];
  let cur: [number, number] | undefined;
  for (let i = 0; i < lines.length; i++) {
    const h = header(lines[i]);
    if (h === undefined) continue;
    if (cur) cur[1] = i;
    cur = h.toLowerCase() === section.toLowerCase() ? [i, lines.length] : undefined;
    if (cur) secs.push(cur);
  }
  if (!secs.length) {
    if (value === null) return text;
    if (!lines.length) return [`[${section}]`, `${key}=${value}`, ""].join(eol);
    // A new section after the others: an empty line before it, the file's own ending after it.
    let at = lines.length;
    while (at > 0 && lines[at - 1] === "") at--;
    if (at === lines.length && eols[at - 1] === "") eols[at - 1] = eol;
    lines.splice(at, 0, "", `[${section}]`, `${key}=${value}`);
    eols.splice(at, 0, eol, eol, eol);
    if (at === lines.length - 3) { lines.push(""); eols.push(""); }
    return join();
  }
  if (value === null) {
    let changed = false;
    // Last section first, so the indexes of the earlier ones stay.
    for (let s = secs.length - 1; s >= 0; s--) {
      const [start] = secs[s];
      let end = secs[s][1];
      let removed = false;
      for (let i = end - 1; i > start; i--) if (keyOf(lines[i]) === want) { lines.splice(i, 1); eols.splice(i, 1); end--; removed = true; }
      if (!removed) continue;
      changed = true;
      // Drop a section that has no lines left but empty ones (with the empty line before it).
      if (lines.slice(start + 1, end).every((l) => l.trim() === "")) {
        let last = end;
        while (last > start + 1 && lines[last - 1].trim() === "") last--;
        const from = start > 0 && lines[start - 1].trim() === "" ? start - 1 : start;
        lines.splice(from, last - from);
        eols.splice(from, last - from);
      }
    }
    return changed ? join() : text;
  }
  // Where readIni reads the key: its last occurrence.
  let at = -1;
  for (const [start, end] of secs) for (let i = start + 1; i < end; i++) if (keyOf(lines[i]) === want) at = i;
  if (at >= 0) lines[at] = `${lines[at].slice(0, lines[at].indexOf("=")).trimEnd()}=${value}`;
  else {
    // After the last section's last entry (before trailing empty lines).
    const [start, end] = secs[secs.length - 1];
    let ins = end;
    while (ins > start + 1 && lines[ins - 1].trim() === "") ins--;
    // A last line without an ending gets one; the new line takes the ending that line had, or the file's.
    if (ins === lines.length && eols[ins - 1] === "") { eols[ins - 1] = eol; lines.splice(ins, 0, `${key}=${value}`); eols.splice(ins, 0, ""); }
    else { lines.splice(ins, 0, `${key}=${value}`); eols.splice(ins, 0, eols[ins - 1] || eol); }
  }
  return join();
}
