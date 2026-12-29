<!--
summary: Making terrain look good: height, ground tiles, objects and landmarks, with numbers from real maps. For any map.

Numbers were measured on those six ladder maps, Twisted Meadows and Turtle Rock.

Sources of the terrain guide. Numbers: measured on the eight maps above, so not from these pages.
Read in full:
  TheHelper, Melee Maps like the Professionals: https://world-editor-tutorials.thehelper.net/cat_usersubmit.php?view=19935
    (doodads with a reason, gameplay first, cliffs or water to block paths)
Search excerpts only:
  Hive, The Ultimate Beginners Terrain Tutorial: https://www.hiveworkshop.com/threads/the-ultimate-beginners-terrain-tutorial.35233/
  Hive, Advanced Terraining Tutorial: https://www.hiveworkshop.com/threads/advanced-terraining-tutorial.203428/
  Hive, 101 Do's and Don'ts of Terraining: https://www.hiveworkshop.com/threads/101-dos-and-donts-of-terraining.33437/
  Hive, iPeez's Complete Terraining Tutorial: https://www.hiveworkshop.com/threads/ipeezs-complete-terraing-tutorial-v1-0.114203/
  Hive, Terraining Tut. - Forests: https://www.hiveworkshop.com/threads/terraining-tut-forests.7391/
  TheHelper, Terraining - Advanced: https://www.thehelper.net/threads/terraining-advanced.25773/
  TheHelper, Terrain Transitions: https://world-editor-tutorials.thehelper.net/cat_usersubmit.php?view=77002
  Elil's Terrain FAQ: https://www.elilz.com/terrain.html
Our own judgement, not sourced: the Landmarks section, and how the tips map onto the tools.
-->

# Terrain that looks good

Good terrain looks untidy on purpose. An AI's first attempt tends to be clean: flat ground, smooth patches
of one tile, evenly spread objects of one size. That reads as artificial at once.

Numbers are measured on eight ladder maps. They show how far from tidy a good map is; they aren't targets, and
reaching one doesn't make a map good. A thousand well-placed objects beat five thousand scattered ones.

Terrain also has a job: it tells players where they can go. A road should stand out from the ground beside it, a
camp should be visible as a place, a cliff should say where movement stops, and an expansion should look open.

## Work in this order

1. Shape: cliffs and water, then the height of the ground.
2. Tiles, by what the ground is and how it's used.
3. Structure: tree walls, large rocks, water's edge, big ruins.
4. Regions: what makes each area its own, like its growth, landmarks and buildings.
5. Detail last: shrubs, flowers, stones, to fill gaps and hide seams.

Finish the ground before you place objects; each terrain edit gets slower with every object standing on it. Going in
another order also means redoing work: objects follow the ground, but a tile plan doesn't survive new cliffs. For many patches give
paint_terrain, set_cliff_level or set_water their areas in one call, and for a plan drawn as characters use set_ground_grid. Look at each stage with terrain_screenshot before the next, using view angled or low, not only top.

For a symmetric map every sculpting, painting, cliff, water and placing tool takes mirror. It turns around the
whole map's middle; on a map whose border is wider on one side (map_info warns) add mirrorCentre "playable" to
turn around the playable area's middle, so everything inside has its twin inside.

## Height

- Flat ground looks dead. Only about 8% of the corners are at plain height on these maps, 30% at most.
- Heights on a map span about 300 to 600, on top of the cliff levels. Hills have to be gentle: both a flat
  map and a jagged one look bad.
- Start with sculpt_terrain mode roughen on the whole map, then add hills with raise and lower in different
  sizes, and smooth where units walk. One big hill over an area looks like a blister. Raise under trees and
  beside cliffs.
- sculpt_terrain also has mode noise (smooth seeded hills of a scale in corners, the same seed gives the same ground)
  and mode erode (thermal erosion: peaks wear down, hollows fill, the total height stays). Use erode after raise and
  noise to soften them.
- export_height_map writes the ground heights of the map or an area as a 16-bit greyscale PNG in the project (the
  lowest and highest height are stored in the file); import_height_map reads such a picture, or any 8 or 16 bit grey
  or colour PNG, as ground heights (min and max name black and white, mode replace or add), as one edit. Use them to
  start from a drawn height map or to hand the heights to an image editor and back.
- A slope made by sculpting or raising stays walkable at any steepness: only cliffs, deep water and objects
  stop ground units. Make the ground steep to look like a wall, and units still walk up it.
- Rock tiles want raised ground, because rock isn't flat. Dirt suits low ground, grass normal ground, rock
  high ground.
- Keep ground level where a base has to stand; buildings need room.

## Water

- Most water on real maps has no cliff round it: on Echo Isles 1,588 of 1,604 water edges are on one cliff
  level, with the ground sloping under the surface. Corners at the bank are about 20 deep.
- Units walk through water up to about 52 deep. Use set_water with mode ford for what people cross, and lake
  for water with a deep middle. Rivers can run at any angle with points.
- shallow and deep put a cliff all round the water, so units can't get in without a ramp. That suits a sunken
  pool or a moat, not a river to wade through.
- Run check_path after any water: it can split a map in two. Give it movement "float" to test a ship's way, which also sails shallow water that walking units wade through.

## Shorelines

Water shows wherever the ground lies below its surface, and ends where the ground rises through it. Where the dry ground beside it
is lower than the surface, nothing meets the water, and it ends in the square steps of the tiles. So the bank comes first:

1. Raise the bank above the surface you want: sculpt_terrain flatten along the river (shape path, hardEdge), wider than the water will be,
   for example at height 48.
2. Lower the bed inside it: sculpt_terrain lower on the same points, narrower, for example by 160.
3. Let the water in below the bank: set_water spread with surface, for example 24. It fills only what lies lower.

- set_water answers the surface's height, and lowBank with coordinates where the ground beside the water is lower than it.
  Raise the ground there, or spread further.
- Raising the ground and then using lake doesn't help: lake takes its surface from the ground there, so the water rises with it.
- Then hide the line: a frayed band of sand or dirt, reeds and stones at the edge (scatter_objects with ground shore).

## Cliffs

- A tileset has two kinds of cliff, usually dirt and grass, and only those two ground tiles have one. Other
  ground beside a cliff doesn't change it, so a map that never chooses gets one look everywhere.
- Mix them with set_cliff_type: grass cliffs where a meadow ends, dirt ones in worn or rocky places. It
  takes any tileset's cliffs, which can make a corner of the map feel different. Keep that to a few.

## Faux cliffs from height and rock tile

A faux cliff is a step in the ground (a raised area with a steep slope band along its edge) painted with a rock
tile, instead of a real cliff level. Prefer it where the edge should look like rock but doesn't have to stop
anyone: a low terrace, a hill's shoulder, a ridge behind a base. Use real cliffs (set_cliff_level) for what must
block, and for plateaus that are more than one level high. Use the terrace tool, make_terrace, to make one in a single call.

Starting values; one cell is 128 and a cliff level is 128 high:
- Step height 64 to 128, half a level to one. More than about 192 looks like a broken cliff.
- Slope band 256 to 384 wide (2 to 3 cells). A band of one cell looks like a crease.
- Paint the rock tile on the slope band (paint by slope, paint_slopes, does this by steepness), a contrasting tile on top, such as grass or dirt over rock, and keep the foot in the ground's own tile.
- Keep the levels consistent: the same step height along one edge and on twin edges, or the edge looks like a mistake.
- Leave ramps open where units must pass, and make them at least 256 wide (2 cells) so the largest ground units pass two abreast; leave the band unpainted there so it reads as a way.
- The slope doesn't block ground units, ever: they walk straight up it. Where a rim must block, add pathing
  blockers along it (the rim blocker helper, line_rim_blockers), then run check_path across it, both ways, to see that it holds
  and that the ramps are open.


## Tiles

- Natural ground uses at least 3 tiles. These maps use 6 to 12, with one covering 40 to 70%.
- Edges must be ragged. A fifth to a third of neighbouring corners have different tiles, and the typical
  patch is a single corner, thousands of times over. A smooth outline around a patch is the clearest sign
  of a machine. Avoid straight lines between tiles.
- With paint_terrain, use a high edge, and paint in layers: a wide patch, then smaller and smaller ones over
  its rim, with a different seed each time.
- Blend in steps instead of putting thick grass next to bare dirt: dirt, then grassy dirt, then grass.
- Tiles tell what happens there. Worn dirt on roads, around buildings and at crossroads, with grassy dirt
  along it. Dirt and grassy dirt near water, grass away from it, rock on cliff tops.
- Roads aren't lines. paint_path with several points, a frayed edge and a width that suits the traffic.
- Tiles from another tileset can work in small amounts, as many ladder maps do. Don't mix two totally
  different looks.

## Objects

- Variety matters more than number. These maps use 14 to 104 kinds of doodad, usually about 45.
- Nearly 90% of objects vary in size, between 0.8 and 1.2 of normal. Keep the random size and variation:
  scatter_objects does that, and takes scaleRange. Vary the facing too.
- Trees stand in solid walls, 128 apart. Use fill_rows with a spacing of 128 for that. Most of a map's trees
  are one kind, with a second one as an accent; a forest of equal mixes looks wrong.
- Bare singles look lost. Set a rock beside a tree, and scrub and vines around rocks and trees.
- Fill the border too. Past the playable map is the backdrop players see at the edge: 7 of 8 ladder maps
  have trees and doodads out there, up to a fifth of all they have. Units and items can't stand there.
  Doodads and destructables can go anywhere on the map, outside the camera bounds too.
- Don't overfill. Packing an area looks terrible and slows the game. Leave open ground where units fight.
- Everything should have a reason to be there: treasure beside a Goblin Merchant, cages by dangerous creeps,
  no torches in the snow, no cage in the middle of nowhere. Keep to the tileset's theme.
- Doodads hide seams, so use them where tiles or cliffs meet awkwardly.
- Use list_objects with tileset map to see what suits the tileset, and terrain_screenshot to see the result.
- Atmosphere is not terrain but sets the mood: set_sky changes light, fog, water tint and the map's sky
  model (war3mapExtra.txt; reply lists what changed; a wrong name gets the choices), set_weather puts rain, snow or wind over the
  whole map, or over one region (add_region first). Use weather sparingly and in a region where it belongs.

## Landmarks

Each part of the map should have something to remember it by, so players can say where things happened:

- Build a landmark from several objects: a ruin with rubble, a camp with tents and a fire, a wrecked cart.
- Give areas different ground and growth, so that one corner is rocky and another marshy.
- Vary the forms: a straight wall of trees is dull, a curving edge with gaps and clumps isn't.

## Theme

A theme is a few things used everywhere, not one of each kind: two or three trees, three or four tiles that go together, a handful of
props that tell one story.

- Trees and tiles needn't come from the map's tileset. list_objects without tileset finds every one, list_ground_tiles has all tiles,
  and a new tile joins the map by itself. Take the trees and one or two tiles from the same foreign tileset, so they
  belong together.
- Choose by eye, not by name: place one row of candidates (trees, tiles as small patches, props) on an empty corner of the map with place_objects,
  take one terrain_screenshot of it with view angled, keep the best and undo the row. It takes three calls and saves many.
- terrain_screenshot says when a texture couldn't be read, and which objects use it. An object that looks wrong in it anyway: leave it out.
- A landmark is several props, not one: something large as its body, two or three middle-sized ones leaning on it, rubble and growth round its
  foot, and its own ground tile under it. Turn and scale them so no two look alike.
- Check a prop's footprint before it goes near a way. ZWca (Coral Arch) looks like something you walk through, but blocks 18 x 12 pathing cells
  (576 x 384), and closed a base's exit once.

## Gameplay comes first

Never make a map worse to play for the sake of its looks. What looks walkable and what is walkable are separate:
the map stores terrain, objects and pathing apart, so a gap that looks open can be blocked, and a slope that looks
fine can stop units. Trust check_path, not the picture, and check again after decorating. Block paths permanently with cliffs or water, not
with trees, since trees can be cut down. Doodads that block pathing change routes: use check_path after
decorating, and overlay pathing on terrain_screenshot to see what's blocked.

## Checks

- terrain_screenshot with view low at a few places: does the horizon look alive?
- terrain_screenshot with overlay heights: is the ground uneven everywhere it should be?
- Is any patch edge straight or smooth? Is any area just one tile?
- Does each area look different from the others?
- Does anything suggest a way that isn't one, or hide a way that is?
- Can you pick out roads, camps, shops and expansions from the picture alone?
