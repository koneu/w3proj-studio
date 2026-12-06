// The script extension (generates war3map.j / .lua from the map's data). The extension itself is core.ts (what the CLI's host
// activates); this gives it the script diff tab (ui.ts).

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { activate as activateCore } from "./core";
import { scriptDiffProvider } from "./ui";

export { exportableScript } from "./core";

export function activate(w3: W3Api, ctx: ExtensionContext) {
  activateCore(w3, ctx, scriptDiffProvider);
}
