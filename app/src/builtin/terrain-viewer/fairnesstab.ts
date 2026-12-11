// The Fairness Report tab (w3:fairness): the start locations of the map side by side, one column per start and one row
// per measure (fairness.ts), the differences beyond the tolerance marked. A click on a cell shows its spot (the mine,
// the camp, the start) in the terrain editor (w3.terrain.showPoint). The numbers are fairnesstool.ts's, the same as
// the MCP tool fairness_report and `w3proj fairness` give.

import type { EditorInstance, W3Api } from "../../extensions/api";
import { h } from "../../workbench/dom";
import { DEFAULTS, type FairnessReport } from "./fairness";
import { fairnessReport, fairnessSettings } from "./fairnesstool";
import type { McpTerrainDoc } from "./headlessdoc";
import { docWalkSource } from "./mcptools";

/** The tab's virtual document. */
export const FAIRNESS_DOC = "w3:fairness";

/** The sentence that says what is marked, from the report's own choices. */
export function toleranceNote(r: Pick<FairnessReport, "tolerance" | "walkRange" | "radius">): string {
  return `Marked: a measure that differs between starts by more than ${r.tolerance} % (setting terrain.fairness.tolerance; a distance within 64 units or a count within 1 never is). Lumber counts trees within a walk of ${r.walkRange} units (terrain.fairness.walkRange); room counts buildable, free pathing cells within ${r.radius} units straight (terrain.fairness.radius). Click a cell to see its spot on the terrain.`;
}

export function fairnessEditor(w3: W3Api, el: HTMLElement, terrainDoc: (use?: "edit" | "read") => Promise<McpTerrainDoc>): EditorInstance {
  const status = h("div.muted.fair-status");
  const table = h("div.fair-table");
  const root = h("div.settings.fair-report", {}, h("div.kb-search-line", {}, h("button", { onclick: () => void refresh() }, "Refresh"), status), table);
  el.append(root);
  let disposed = false, run = 0;
  const show = (r: FairnessReport) => {
    const where = (x: number, y: number) => void w3.commands.execute("w3.terrain.showPoint", x, y);
    const columns = `minmax(220px, 2fr) repeat(${Math.max(1, r.starts.length)}, minmax(110px, 1fr))`;
    const cell = (text: string, cls: string, at?: [number, number]) =>
      at ? h(`button.fair-cell.${cls}`, { title: `Show ${at[0]}, ${at[1]} on the terrain`, onclick: () => where(at[0], at[1]) }, text) : h(`div.fair-cell.${cls}`, {}, text);
    const bare = r.starts.length < 2 || !r.rows.length;
    status.textContent = bare ? r.notes[0] ?? "Nothing to compare." : `${r.starts.length} starts, ${r.rows.length} measures, ${r.differing} marked.`;
    table.replaceChildren(
      ...(r.rows.length ? [
        h("div.fair-row.fair-head", { style: { gridTemplateColumns: columns } },
          h("div.fair-cell", {}, "Measure"),
          ...r.starts.map((s) => cell(`Start ${s.index} (player ${s.player + 1})`, "fair-start", [s.x, s.y]))),
        ...r.rows.map((row) => h(`div.fair-row${row.differs ? ".fair-differs" : ""}`, { style: { gridTemplateColumns: columns }, title: row.spread === null ? "" : `Spread ${row.spread} %` },
          h("div.fair-cell.fair-label", {}, row.differs ? `${row.label} (differs)` : row.label),
          ...row.cells.map((c) => cell(c.text, c.marked ? "fair-marked" : "fair-plain", c.value === null && c.text === "none" ? undefined : c.at)))),
      ] : []),
      ...r.notes.slice(bare ? 1 : 0).map((n) => h("div.muted.fair-note", {}, n)),
      h("div.muted.fair-note.fair-tolerance", {}, toleranceNote(r)),
    );
  };
  const refresh = async () => {
    const mine = ++run, projectRoot = w3.workspace.project()?.root;
    const stale = () => disposed || mine !== run || w3.workspace.project()?.root !== projectRoot;
    status.textContent = "Walking from the starts...";
    table.replaceChildren();
    try {
      const doc = await terrainDoc("read");
      const set = fairnessSettings(w3);
      const report = await fairnessReport(w3, docWalkSource(doc), { ...set, tolerance: set.tolerance ?? DEFAULTS.tolerance, cancelled: stale });
      // A newer refresh, a closed tab or another project: this answer is not wanted any more.
      if (!report || stale()) return;
      show(report);
    } catch (e) {
      if (stale()) return;
      status.textContent = `The fairness report failed: ${(e as Error)?.message ?? e}`;
    }
  };
  void refresh();
  return { dispose: () => { disposed = true; } };
}
