# Object Manager

Extension `w3.objectManager`. Everything the map contains and uses (placed objects, custom objects, regions, cameras, sounds, triggers, variables, imports) with the triggers using each.

## Data
Reads the map's files (war3map.w3s/w3r/w3c/w3i, war3mapUnits.doo, war3map.doo, war3map.imp, the script and strings). Writes only through Change Object Id… and Rename Variable… (`rename.ts`): every reference `lib/usages.ts` REF_KINDS finds, in the saved files, as one edit of the MCP edit log (one undo); in a campaign project also in its chapter maps kept unpacked under `maps/` (chapter maps kept packed in `map/` aren't searched, and the rename says so). An unsaved text editor, Object Editor or Trigger Editor takes the change in its state (`EditorInstance.live`: one undo step of its own, still unsaved; the edit log leaves its file alone, and Undo takes back both); other unsaved editors are saved first, after the user agreed for exactly those files.

## Contributes
- Commands (3): w3.objectManager.refresh, w3.objectManager.summary, w3.objectManager.reveal
- Views (1): w3.objectManager.tree
- Needs: w3.objectEditor

Full list: `extension.json` in this folder.
