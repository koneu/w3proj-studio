// The Release command's reading of the map check (`w3proj release`, crates/cli/src/release.rs, does the same): what the
// Problems checks found, as output lines, counts, and whether it stops the release (an error-level problem, or a check
// that failed to run: that is not "no problems"). Warnings and infos are shown and counted, they don't stop it.

/** The part of the Problems service's CheckedGroup this reads. */
export interface CheckedLike { id: string; title: string; problems: { severity: "error" | "warning" | "info"; message: string; location?: string }[]; error?: string }

/** What the command resolves with. */
export interface ReleaseResult {
  /** True: stopped before packing, nothing was written. */
  refused: boolean;
  errors: number;
  warnings: number;
  /** The first error, named (a refusal only). */
  first?: string;
  unusedImports?: number;
  /** The packed map and its size (a release only). */
  output?: string;
  bytes?: number;
}

export interface Refusal {
  errors: number;
  warnings: number;
  infos: number;
  /** One line per finding, `w3proj check`'s format: severity, check id, location: message. */
  lines: string[];
  /** "2 errors, 1 warning" as `w3proj check` ends its lines. */
  summary: string;
  /** The first error as a sentence ("jass Map script: ..."), empty when there is none. */
  first: string;
}

export function releaseRefusal(checked: { checks: CheckedLike[]; ignored: number }): Refusal {
  const lines: string[] = [];
  let errors = 0, warnings = 0, infos = 0, first = "";
  const add = (severity: "error" | "warning" | "info", id: string, location: string | undefined, message: string) => {
    if (severity === "error") { errors++; first ||= `${id}${location ? ` ${location}` : ""}: ${message}`; }
    else if (severity === "warning") warnings++;
    else infos++;
    lines.push(`${severity.padEnd(7)}  ${id}${location ? `  ${location}` : ""}: ${message}`);
  };
  for (const g of checked.checks) {
    if (g.error) add("error", g.id, g.title, `the check failed: ${g.error}`);
    for (const p of g.problems) add(p.severity, g.id, p.location, p.message);
  }
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  const summary = `${plural(errors, "error")}, ${plural(warnings, "warning")}${infos ? `, ${infos} info` : ""}${checked.ignored ? `; ${plural(checked.ignored, "report")} ignored by the project (.w3proj/problems-ignore.json)` : ""}`;
  return { errors, warnings, infos, lines, summary, first };
}
