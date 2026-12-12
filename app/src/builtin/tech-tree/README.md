# Tech Tree

Extension `w3.techTree`. The tech tree as a graph in an editor tab: a race (Human, Orc, Undead, Night Elf), the map's custom and changed objects with what they touch, or one unit, building, hero or upgrade with what it needs and what it enables (depth control). Edges: builds, trains, researches, upgrades to, requires (with the level of the required object where the data has one, and the tier or level it is for: a hero's Requires1…8, an upgrade's every level), sells, and (toggles) the abilities and items sold. The abilities toggle also shows what abilities summon and turn units into ("summons", "morphs into": the unit-type data fields of the abilities, by their metadata type) and the units a trigger or script names ("made by trigger", from a Triggers and scripts node). A requirement the game lets others satisfy (DependencyOr, e.g. a Keep for a Town Hall) is one "any of" node: the equivalents point to it, it points to whoever requires it, and the selection panel lists them. Graph, findings and layout: `src/lib/objects/techtree.ts`.

## Data
Reads the Object Editor's data (open editors' unsaved changes included, else the saved files) and the game's tables; asks the Object Manager (`w3.usages.madeBy`) which custom units are placed, or named by a trigger or script (placed or named: not an orphan); writes nothing. Requirements: Requires and Requiresamount (the first tier), Requires1…8 (tiers 2 to 9), an upgrade's per level (the profile's Requires, Requires1, … and the Requires of the level's changes); DependencyOr from the unit data, also for stand-ins such as the game's TWN1 and HERO that no unit table has. An ability's unit-type fields are told apart (summons, morphs, not a unit made, e.g. "Allowed Unit Type") by their English label: on another language install every such field counts as summons.

## Contributes
- Commands (2): w3.techTree.show, w3.techTree.scope
- Editors (1): w3.techTree
- Needs: w3.objectEditor, w3.objectManager

Full list: `extension.json` in this folder.
