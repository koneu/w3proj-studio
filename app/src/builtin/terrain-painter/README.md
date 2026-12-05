# Terrain Painter

Extension `w3.terrainPainter`. Terrain tools (raise, lower, plateau, smooth, textures, cliffs, water brushes and the Water tools, blight, ramps) and the Tileset / Terrain Settings tab.

A cliff or water tool can paint the chosen tile too ("Paint texture too", the World Editor's Apply Texture beside Apply Cliff): each stamp paints, then moves the ground, in one undo step; where the cliff brush can do nothing the tile is painted all the same.

## Water tools

The World Editor's Shallow and Deep water brushes stay in the Cliffs section (they lower the cliff level). The Water section makes water without a cliff: a corner holds water wherever its water flag is set and its surface lies above its ground, so a lake dug with the height tools (Lower) needs no cliff. None of these tools moves the ground or a cliff level (`lib/terrain/watertools.ts`):

- **Spread**: the brush's corners take the water of the water nearest where the stroke starts (none on the map: the Surface field, else the ground there plus Depth). Corners whose ground is above the surface stay dry ("Also above ground" flags them anyway).
- **Fill**: click a low spot; every corner joined to it (side by side) whose ground lies below the surface gets water, up to ground above the surface and the map's edge. The surface is the Surface field, else the water already there, else the ground there plus Depth. The area is shown on the ground before the click, with its size in the toolbar; more than Limit corners is refused with a warning.
- **Water +** / **Water −**: the body of water clicked moves up or down by Step (world units); corners the new surface covers turn wet, corners left above it dry. "Brush area" changes only the corners under the brush.
- **Dry**: the brush's corners lose their water flag.

The dry corners beside new water get its level word without the flag, as the editor's brush leaves them, so the surface at the shore stays level. Pathing (shallow or deep by depth), the minimap and shadows follow as after any terrain edit; a surface the map's 14-bit level can't hold is refused. The AI tools `fill_basin`, `water_level` and `set_water` mode `spread` do the same.

The ground tile list takes as many tiles as the map's file has room for, as the World Editor's Modify Tileset: 64 (version 12), 16 (version 11).

The height tools have a Strength slider (setting `terrain.brush.strength`, 10 to 200 %); at 100 % a stamp is the World Editor's.

## Data
Reads and writes the terrain (map/war3map.w3e through the terrain viewer's document); tool brushes are described in brush.ts, file.ts.

## Contributes
- Commands (1): w3.terrain.settings
- Editors (1): w3.terrainSettings
- Needs: w3.terrainViewer

Full list: `extension.json` in this folder.
