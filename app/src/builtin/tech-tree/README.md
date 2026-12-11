# Tech Tree

Extension `w3.techTree`. The tech tree as a graph in an editor tab: a race (Human, Orc, Undead, Night Elf), the map's custom and changed objects with what they touch, or one unit, building, hero or upgrade with what it needs and what it enables (depth control). Edges: builds, trains, researches, upgrades to, requires (with the level where the data has one), sells, and (toggles) the abilities and items sold. Graph, findings and layout: `src/lib/objects/techtree.ts`.

## Data
Reads the Object Editor's data (open editors' unsaved changes included, else the saved files) and the game's tables; asks the Object Manager (`w3.usages.placed`) which custom units are placed or named in a trigger; writes nothing. Requirement levels come from Requiresamount (units) and Requiresamount of level 1 (upgrades); the numbered Requires1…8 lists and DependencyOr are not read.

## Contributes
- Commands (2): w3.techTree.show, w3.techTree.scope
- Editors (1): w3.techTree
- Needs: w3.objectEditor, w3.objectManager

Full list: `extension.json` in this folder.
