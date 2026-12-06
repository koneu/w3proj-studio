// vJASS: JassHelper compiles the map's script. The extension itself is core.ts (what the CLI's host activates);
// this gives it the trigger editor's panel (ui.ts).

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { activate as activateCore } from "./core";
import { renderVjass } from "./ui";

export { libraryName } from "./core";

export function activate(w3: W3Api, ctx: ExtensionContext) {
  activateCore(w3, ctx, renderVjass);
}
