// pack_map: the MCP tool that packs the project into its map file. What Release does, without its windows: the project
// prepared as every pack does it, the Problems checks, then the pack; its answer has the path.

import { releaseRefusal, type CheckedLike } from "../../lib/release";

/** The most errors one refusal names. */
const NAMED_ERRORS = 10;

export interface PackToolDeps {
  /** The open project's folder; throws without a map to pack. */
  root(): string;
  unsaved(): string[];
  /** What a pack does to the project first (index.ts prepare). */
  prepare(): Promise<unknown>;
  runChecked(): Promise<{ checks: CheckedLike[]; disabled: readonly unknown[]; ignored: number }>;
  /** Packs the prepared project into its output. */
  pack(): Promise<{ output: string; files: number; bytes: number; warnings?: string[] } | null>;
}

/** Packs the open project and says where the map is. Refused with unsaved changes (they are the user's: a pack would save
 *  them) and, without `ignoreProblems`, with errors in the checks. */
export async function packMap(deps: PackToolDeps, { ignoreProblems }: { ignoreProblems?: unknown }) {
  if (ignoreProblems !== undefined && typeof ignoreProblems !== "boolean") throw new Error("ignoreProblems must be true or false.");
  const dir = deps.root(), unsaved = deps.unsaved();
  if (unsaved.length) throw new Error(`Not packed: ${unsaved.join(", ")} ${unsaved.length === 1 ? "has" : "have"} unsaved changes, and packing would save them. Use save_project if it's offered, or ask the user to save.`);
  const same = () => { if (deps.root() !== dir) throw new Error("Another project was opened meanwhile; nothing was packed."); };
  await deps.prepare();
  same();
  const checked = await deps.runChecked();
  same();
  // Results that weren't the open project's are no check of what is packed.
  if (!checked.checks.length && !checked.disabled.length) throw new Error("The check's results weren't the open project's; nothing was packed.");
  const found = releaseRefusal(checked);
  if (found.errors && ignoreProblems !== true) {
    const errors = found.lines.filter((l) => l.startsWith("error")).map((l) => l.replace(/^error\s+/, ""));
    throw new Error(`Not packed: ${found.summary}. ${errors.slice(0, NAMED_ERRORS).join("; ")}${errors.length > NAMED_ERRORS ? `; and ${errors.length - NAMED_ERRORS} more` : ""}. Fix them (list_problems has them all), or give ignoreProblems: true to pack anyway.`);
  }
  const r = await deps.pack();
  if (!r) throw new Error("Not packed.");
  return { path: r.output, bytes: r.bytes, files: r.files, problems: found.summary, ...(r.warnings?.length ? { warnings: r.warnings } : {}) };
}
