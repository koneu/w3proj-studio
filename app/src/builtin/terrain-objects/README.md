# Object Placer

Extension `w3.terrainObjects`. Object Placer of the terrain editor: units, items, doodads and destructables, single, scattered or packed into forests (the World Editor's multiple placement: spaced by the type's pathing footprint on its grid, a pathless doodad by its model's width at the pointer; `lib/terrain/forest.ts`), optionally respecting pathing.

The toolbar's Recent list takes up one of the last five objects placed again (kept per user). The owner, Scatter and its size, like the random options, are settings and stay as left; Place… opens on the tab, search and filters it was left with. In it doodads and destructables name their tilesets (an Archway per tileset). With `terrain.placement.preview3d` on (off by default) it shows a turning 3D preview of the highlighted object.

What a click would place is drawn see-through under the pointer: the one object, or with Scatter every object of the brush (at most 300 are drawn), with the variation, facing and scale it will get. The part of a preview that is in the ground or behind something is drawn faintly, and previews lie over the water. The packed brush's Size is a slider over the World Editor's sizes 2, 3, 5 and 8. Pick takes the type to place (and a unit's owner) from an object clicked on the map, as Select In Tool Palette does for the selection.

## Data
Reads and writes placed objects in map/war3mapUnits.doo.json and map/war3map.doo.json; reads map/war3map.w3i.json. Settings control placement defaults.

## Contributes
- Commands (1): w3.terrainObjects.toggleAutoCycleRandomGroups
- MCP tools (1): list_placed
- Settings (8): terrain.placement.respectPathing, terrain.placement.randomVariation, terrain.placement.randomRotation, terrain.placement.randomScale, terrain.placement.autoCycleRandomGroups, terrain.placement.scatterDensity, terrain.placement.scatterPattern, terrain.placement.forestSize
- Needs: w3.terrainViewer, w3.objectEditor

Full list: `extension.json` in this folder.
