# Size Report

Extension `w3.sizeReport`. What the packed map weighs, file by file (the size each takes in the archive, largest first, with its share), the archive's own overhead as a line of its own and the total, which is the size of the map a pack writes. Imports that no object field, trigger, script, map info or other file names are marked "unused". The same report as `w3proj size` (`lib/sizereport.ts`).

## Data
Reads the project's saved files (packed in memory by the backend's `pack_sizes`; unsaved editor changes are not in it) and writes nothing.

## Contributes
- Commands (1): w3.sizeReport.open
- Editors (1): w3.sizeReportEditor

Full list: `extension.json` in this folder.
