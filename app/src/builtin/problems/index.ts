// Problems: checks of the open project (service "w3.problems"), with the side bar's list. The extension itself is
// core.ts (what the CLI's host activates); this gives it the view and the model picker of the fixes.

import type { ExtensionContext, W3Api } from "../../extensions/api";
import { activate as activateCore } from "./core";
import { setModelPicker } from "./checks";
import { pickClassicModel } from "./modelpick";
import { renderProblems } from "./view";

export function activate(w3: W3Api, ctx: ExtensionContext) {
  setModelPicker(pickClassicModel);
  activateCore(w3, ctx, renderProblems);
}
