// How much of a check_melee answer is sent: all of it, only its findings, or what changed since the last run.

import type { MeleeFinding } from "./meleecheck";

export type MeleeSummary = "full" | "findings" | "changes";

interface Report { errors: number; warnings: number; findings: MeleeFinding[]; accuracy: string[]; measures: object | null }

/** A finding's identity between runs: the rule, the place and the text (a changed number is a new finding). */
export const findingKey = (f: MeleeFinding) => `${f.rule}|${f.at?.join(",") ?? ""}|${f.message}`;

/** `summary` of the answer `report`; `previous` the findings of the run before (null: none in this session). */
export function meleeView<R extends Report>(report: R, summary: unknown, previous: readonly MeleeFinding[] | null): object {
  if (summary === undefined || summary === "full") return report;
  if (summary !== "findings" && summary !== "changes") throw new Error(`summary must be "full", "findings" or "changes".`);
  const { accuracy: _accuracy, measures, ...rest } = report;
  // The per-camp rings are most of the measures.
  const slim = measures && typeof measures === "object" ? Object.fromEntries(Object.entries(measures).filter(([k]) => k !== "campRings")) : measures;
  if (summary === "findings") return { ...rest, measures: slim, note: "Findings only: the accuracy notes and per-camp rings are left out. summary full gives them." };
  if (!previous) return { ...rest, measures: slim, note: "No earlier run in this session to compare with, so these are all the findings." };
  const before = new Set(previous.map(findingKey)), now = new Set(report.findings.map(findingKey));
  const { findings, features: _features, comparison: _comparison, ...counts } = rest as typeof rest & { features?: unknown; comparison?: unknown };
  return {
    errors: counts.errors, warnings: counts.warnings,
    new: findings.filter((f) => !before.has(findingKey(f))),
    gone: previous.filter((f) => !now.has(findingKey(f))),
    unchanged: findings.filter((f) => before.has(findingKey(f))).length,
    note: "Findings new and gone since the last check_melee run in this session; summary full gives everything.",
  };
}
