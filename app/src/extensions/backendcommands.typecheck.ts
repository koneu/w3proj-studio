// Type-level proof for `npm run check` (tsc): `w3.backend.invoke` takes only the backend's command names. If the
// parameter fell back to `string`, the @ts-expect-error lines below would expect an error that isn't there, and tsc fails.
// Never imported; nothing here runs.

import type { W3Api } from "./api";

export function backendCommandNamesAreChecked(w3: W3Api): void {
  void w3.backend.invoke("project_open", { path: "" });
  void w3.backend.invoke("derived_base", { root: "" });
  // @ts-expect-error: no backend has this command (a renamed or misspelt name fails the check).
  void w3.backend.invoke("project_opne", { path: "" });
  const dynamic: string = "project_open";
  // @ts-expect-error: a name built at run time isn't known to be a command.
  void w3.backend.invoke(dynamic);
}
