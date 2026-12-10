// Size Report: a tab ("w3:sizereport") with the packed map's files, largest first: packed size, share of the total
// and an "unused" badge for an import nothing refers to; the archive's overhead and the total as their own rows.
// The report is made by lib/sizereport.ts, the same code `w3proj size` runs.

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { sizeReport, type SizeReport } from "../../lib/sizereport";
import { formatBytes, h } from "../../workbench/dom";

const PATH = "w3:sizereport";
const percent = (part: number, whole: number) => `${(whole ? (part * 100) / whole : 0).toFixed(1)}%`;

export function activate(w3: W3Api, ctx: ExtensionContext) {
  ctx.subscriptions.push(
    w3.commands.register("w3.sizeReport.open", () => w3.editors.open(PATH)),
    w3.editors.registerProvider("w3.sizeReportEditor", {
      resolve(el) {
        const root = h("div.settings.size-report");
        const status = h("div.muted.size-status");
        const list = h("div.size-list");
        el.append(root);
        let disposed = false;
        let run = 0;
        const refresh = async () => {
          const mine = ++run;
          status.textContent = "Packing the saved files in memory...";
          list.replaceChildren();
          try {
            const attributes = w3.settings.get<boolean>("pack.attributes") === true;
            const listLocaleTables = w3.settings.get<boolean>("pack.listLocaleTables") === true;
            const report = await sizeReport(w3, { attributes, listLocaleTables });
            // A newer refresh, or a closed tab: this answer is not wanted any more.
            if (disposed || mine !== run) return;
            show(report);
          } catch (e) {
            if (disposed || mine !== run) return;
            status.textContent = `The size report failed: ${(e as Error)?.message ?? e}`;
          }
        };
        const row = (cls: string, cells: (string | Node)[], title?: string) =>
          h(`div.size-row.${cls}`, title ? { title } : {}, ...cells.map((c, i) => h(`span.size-c${i}`, {}, c)));
        const show = (r: SizeReport) => {
          const unused = r.unused.count ? ` ${r.unused.count} unused import${r.unused.count === 1 ? "" : "s"} take ${formatBytes(r.unused.packed)}.` : " No unused imports.";
          status.textContent = `${r.rows.length} files, ${formatBytes(r.total)} packed.${unused} Sizes are of the saved files; unsaved changes are not in them.${r.gameChecked ? "" : " The game's files weren't looked up: an unused import outside war3mapImported may replace one of them."}`;
          list.replaceChildren(
            row("size-head", ["File", "Packed", "Share", "File size", ""]),
            ...r.rows.map((f) => row(f.unused ? "size-file.size-unused" : "size-file", [
              f.name, formatBytes(f.packed), percent(f.packed, r.total), formatBytes(f.size),
              f.unused ? h("span.size-badge", { title: "No object, trigger, script, map info or other file names this import" }, "unused") : (f.note ?? ""),
            ])),
            row("size-overhead", ["(archive overhead: headers and tables)", formatBytes(r.overhead), percent(r.overhead, r.total), "", ""]),
            row("size-total", ["Total", formatBytes(r.total), "100.0%", "", ""], `${r.total} bytes: the size of the packed map`),
          );
        };
        root.append(
          h("div.kb-search-line", {}, h("button", { onclick: () => void refresh() }, "Refresh"), status),
          list,
        );
        void refresh();
        return { dispose: () => { disposed = true; } };
      },
    }),
  );
}
