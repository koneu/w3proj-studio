# Lighting and shadows

Time of day, light ranges, Calculate Shadows, HD shadows and the light in the game view. Part of the [testing guide](../../TESTING.md); index in [README](README.md).

- **Light Ranges** (branch light-radius, 2026-11-13, HD, `--look X,Y,3000,270,70,90` straight down, copies of the
  empty map with imported copies of the Ruins Brazier's HD model, one light value changed each; numbers in
  `target/evidence/light-radius/` of the main checkout): one ring per light on the ground under it, in the light's
  colour, its radius set by the brightness alone (intensity times the colour's length; not the attenuation, not the
  object's scale), animated with the intensity track. Studio's fit: viewmodes.ts `lightRangeRadius`. In SD no rings
  were drawn. Closing the editor with Light Ranges on ended in its crash dialog each time (`--close` times out).

- **Time and lighting**: with the day fixed (we-drive's default) the status bar says "Time: 06:00". Measured
  2026-11-08 at the opening view (pic-compare, whole picture), the editor's three states hardly differ: on cliff.w3m
  game view off with View > Lighting on, with it off, and game view on are within a mean absolute difference of
  0.7 and 1.3; on map 03 (Water Ford Lake Boats) 2.5 and 3.0. In SD that holds for any light (the classic picture
  clamps the light to 1); in HD it holds for map 03, but cliff.w3m's own strong lighting makes its game view much
  brighter than the editor's light (green about 233 against 123). The rest of the colour difference to Studio was
  the HD picture's tone (`lib/model/tone.ts`).

- **Calculate Shadows and what the editor leaves out** (branch we-terrain-2, 2026-11-17; File menu (19,41) > Calculate Shadows and Save Map (105,155), the save asks "Warning", `--save-accept Warning`; plain Save keeps the stored war3map.shd byte for byte: HillsbradCreek and LastRefuge saved without a change, so the sample maps' shadows are the old calculation's: Studio's against the stored LastRefuge 5446 cells, against a fresh calculation 3853 of 147456 (editor 10556 shaded, Studio 11611); (2)LastRefuge unpacked, doodads emptied or split by Doodads.slk's DoodadSkins `shadow`). **shadow=0 doodads cast nothing**: the 335 doodads of LastRefuge's 24 shadow=0 types (ZPsh, ZWsw, LPwh, LPfp, LPrs, ...) alone give the terrain-only shadow (8177 cells) exactly, 0 cells added or taken away; the other 2118 add 2379 cells (Studio `bakesShadow`: right). The 91 cells that still disagree are the same cell-edge disagreement as everywhere else: **terrain only** (cliffs; Studio's 225/30 heightfield cast) 7117 cells shared, 1736 Studio-only on the south-west rims, 1060 editor-only on the north-east ones; a fit of azimuth, elevation, sample offset and start height (nearest, bilinear, tile-maximum and minimum ground) found nothing better than 2244 cells off; **doodads on flat ground** (HD): the editor 2346 cells beyond the terrain, Studio 2704, 1954 shared, rocks LRrk (177 of the 2118) most of the difference; twenty rocks one by one on a flat map (10 variations at angle 0, one variation at 10 angles): the editor 259 cells, Studio 285, 172 shared; the editor's blob reaches one cell further west and south, Studio's north-east. The calculation follows the editor's graphics mode: the same rocks 259 cells in HD and 870 in SD (Studio's 285 and 590; 518 shared in SD); letting every geoset filter mode cast changed nothing. Not found: the rule that decides the edge cells (found for the terrain: next item).

- **Calculate Shadows: the terrain's rule** (branch we-shadow-3, 2026-11-17; `we-drive --save-shadows FILE`, we-compare `"we": { "save": "shadows" }`; maps from `tests/fixtures/we-specs/make-shadow-probes.mjs`: `shadow-terrain` (a 128 bank, cliffs one and two levels up, single corners raised 128, 256 and 512, two ridges, a 64 bank) and `shadow-rocks` (LRrk, ten variations, eight turns); spec `tests/we-compare/shadow-terrain.json` with plateau.w3x: both MATCH). The terrain's shadows are the same in SD and HD. **Heights per cell**: one per shd cell at its centre; ground tiles over their two triangles split from the top-left to the bottom-right corner (a raised corner's shadow is fatter along that diagonal than bilinear's); **cliff tiles** from a cliff model, but not the drawn one: the editor names it after the corners read from the top-left (top-left, top-right, bottom-right, bottom-left) and reads it a quarter turn round (the tile's (u, v) at the model's (1 - v, u)), the highest surface there, over the tile's lowest layer plus the ground's own height (of the eight name orders against the eight turns only this pair fits: the one-level cliff's shadow reaches a cell further in one row of four along an east face; the drawn model left 129 cells off, corner heights alone more). **The walk**: from each cell 16 cells toward the sun, one cell diagonal a step (225°), dark when a cell on the way is higher than the cell itself plus 32√2 · tan 30° per step (strictly; a 1-unit start offset adds an error, 2 and more many); the cells 17 steps off a 512 high corner stay lit. Fitted alternatives that lost: the old ray (bilinear ground, 16-unit steps from the centre, +1 start; 786 of 2618 cells off on the probe map), steps of 16 or 32 units (47 off), exact ray-triangle cliffs (64 off on the east face), cliff models cast like doodads (hundreds). Studio: shadows.ts `shadowCellHeights`, `shadowCliffName`, `cliffCellHeights`, `SHADOW_WALK_STEPS`; the probe map and plateau.w3x 0 cells off (were 786 and 286). **Real maps** (HD, the editor's fresh calculation; LastRefuge, TurtleRock and HillsbradCreek with their doodads emptied, LastRefuge whole): a variation the shadow's name lacks is counted round its variations (`shadowCliffVariation`; the drawn model's fall-back to the highest left 674, 840, 1646 cells off, this 367, 576, 1009), the ground under a cliff model is bilinear (330, 534, 859); before the branch 2950, 4222, 7405 of 8704, 11045, 18219 shaded cells, LastRefuge whole 3995 → 1438 of 11050. Left: mostly cells under water that Studio shades and the editor doesn't, at the north-east edges of shadows over a bumpy sea bed (TurtleRock 381 of its 534; a start offset of 0.5 halves them and adds others, the water level as the height takes thousands away: not found), and ramps. **Doodads**: SD casts alpha-tested geosets whole (the rocks: 983 of 984 cells and 5 more; with the alpha test 659 and 3 more; shadowmap.ts); HD rocks (opaque) 337 of the editor's 341 and 49 more, the extra cells at the rocks' middles, under the highest part (the model is a single cap covering each point once; neither faces toward or away from the sun, nor a height walk over the doodads (269 off), nor the surface's facing explain the editor's holes): not found.

- **Calculate Shadows: the walk's rise and length, water, ramps, cliff variations, doodads** (branch we-shadow-4, 2026-11-17, HD; `we-drive --save-shadows`; maps from `make-shadow-probes.mjs`: `shadow-slopes` (planes facing away from the sun falling 26.56, 26.63, 26.69 and 26.75 a step of the walk, two of them under water, a corner raised 1000), `shadow-cliffvar` (cliff variation 3 on faces whose shadow models BAAB and BBAA have two), `shadow-ramps` (a ramp down each face of a plateau) and `shadow-boxes` (box models imported as custom doodads: closed, without bottom, triangles turned inward, sunk 32, floating 32, a lone top facing up and down, a tall post); specs `shadow-slopes` and `shadow-cliffvar` in `tests/we-compare/shadow-terrain.json`). **The rise**: a step of the walk rises 80/3 (the sun about 30.5° high, not tan 30° = 26.13): on the real maps the cells whose steepest rise toward the sun lies between 26.13 and 26.6 are lit, those over 26.7 dark; the probe's planes at 26.63 lit, at 26.69 dark, the 128 bank's cells exactly 80/3 up dark (a 1536 corner's four exactly 80/3 up, 36 steps off, were lit: not explained, the committed probe avoids them). **The length**: none; the 16 steps of we-shadow-3 were the old rise's fit (a 1000 corner casts 33 cells, HillsbradCreek's slopes 28: 307 cells off after 16 steps, 75 without a limit). **Water** plays no part: TurtleRock's cells under water were the rise (534 off, 24 now, none of them about water; the wet planes as the dry ones). **Ramps**: a ramp side (lib/terrain/cliffs.ts `rampSides`) reads the ramp model named from the top-left corner on, a quarter turn round, as cliff tiles do (`shadowRampName`, `rampCellHeights`; shadow-ramps 42 cells off with the side tiles' cliff models, 28 as ground, 20 with the drawn ramp model, 7 so; LastRefuge 114, 113, 103, 87). **A variation the name lacks** goes round: 3 on a name of two reads 1 (shadow-cliffvar: 0 cells off, 383 with 0). **Doodads** (HD and SD alike): a cell's line toward the sun from its own ground (the walk's heights) meets the model; the cell is dark only when all of the model's surfaces on that line lie above the ground there: a closed box on the ground leaves its footprint lit (its bottom is on the line, at the ground), the box without its bottom shades it, sunk lit, floating dark, the triangles' turn changes nothing (`castShadow`); of the boxes' 235 cells the 8 whose centres lie exactly on a projected triangle's edge are off (the editor leaves some of those out, not found), LRrk's probe 7 of 341 (53 before), in SD 3 of 984 (6 at tan 30°). Before and after the branch, the editor's fresh calculation against Studio: TurtleRock, LastRefuge, HillsbradCreek without doodads 534, 330, 857 → 24, 87, 75 cells off (of 11045, 8704, 18219); LastRefuge whole 1438 → 487 of 11050. Left: the ramps' 7 cells, LastRefuge's 2-level notch at tile (61, 86) (the editor leaves it lit under its walls), the edge cells, whether a texture hole of an alpha-tested face counts as a surface.

**HD shadows by hour and tileset, specials in Calculate Shadows** (branch we-shadows-1, 2026-11-18, HD). (1) **The light in
HD's real shadows**: `make-water-shadows.mjs --time 1|2|3 --tileset B` (Map Preferences' Time of Day in war3mapExtra.txt:
the status bar says 06:00, 12:00, 18:00; the editor's fixed day doesn't override it), one we-drive run with
`--looks-every-map` (every map gets the `--look` cameras), `--look 0,0,2400`, game view off, Shadows on and off; Studio
`--compare-ready lit` with `terrain.lighting.hour` 6, 12, 18. Taken back to linear light per pixel (the medians of the
darker half of each shadow), the ground keeps **0.36 to 0.39 of its light in the editor at every hour and on Lordaeron
Summer and Barrens alike** (dirt under the trees, footmen and a gryphon; 06:00 and 12:00 give the same picture there),
Studio 0.53 to 0.56. Misc checks 5's "0.08-0.10 lighter, blue up to 0.26" was this one factor seen through sRGB: the
dirt's blue is dark, so its ratio moves most. Map 03's footmen: the editor 0.375 (green; render-fixes-5's 0.50 was the
same shadow read through ACES's toe, which hdTone dropped on 2026-11-12, so Studio's shadows got lighter then). Studio
now leaves the ground GAME_SHADOW_FILL 0.31 of the lit light (tone.ts; the models keep GAME_LIGHT_FILL): 0.36 to 0.38 on
all of them, map 03 0.37; water under a footman 0.40/0.50 against the editor's 0.45/0.52 (red/green; before 0.56/0.60);
TwistedMeadows' opening view mixed (a house 0.49 against 0.52, rocks 0.38 and 0.51 against 0.44 and 0.45). cliff.w3m's own
lighting has no fill and is unchanged. (2) **Special doodads in Calculate Shadows** (`--save-shadows`; (2)LastRefuge with its
doodads emptied, with and without its one special, the cave YCr2 at tile 60, 85, footprint 12 x 12 cells): the cave
lights 26 cells of the notch it fills and darkens 2. Studio read the cliff models under it (26 + 2 off); the cave's own
model as it is drawn (origin in the footprint's middle, 270°, over the footprint's lowest layer), its highest surface on
all nine tiles, flat ones included, gives the editor's cells exactly (shadows.ts `specialCellHeights`); the tiles as
ground 44 off, the model on the cliff tiles only 6, turned 0/90/180 33 to 75, moved 16 units 6 to 14. The rest of the map
(59 cells) is the same with and without the special. (3) **Cells on a projected triangle's edge**
(make-shadow-probes.mjs shadow-boxes, saved again: the same 8 of 235 off): all eight lie on the boxes' diagonal x = y, the
sun's direction through the box: where the bottom's split edge and the west/south corner edge meet a cell's line. The
editor shades them for the box turned inward and leaves them lit for the closed, cap and floating boxes, so it is not a
plain inclusive or exclusive test (treating the edge as outside: 32 off, a tolerance of 1e-4: 41) nor a top-left rule;
probably the editor's floating-point rounding on lines exactly through an edge: not reproduced.

**Making the editor show a light**: `--look` maps are copies, so a variant of a map with a lighting model written
for the test (war3map.w3l naming two `<guid>.mdl` files, unpacked and packed with the release CLI) shows what the
editor does with one value at a time. That is how tone.ts was fitted: flat ground of cliff.w3m, the sun straight
down at intensity 0.5, 1 and 2, at 52° from the south, north, east and south-west, ambient alone, shadow intensity
0, 2 and 5.85; with no light at all the view is black and `--compare-ready` never sees it drawn.

Measured again on 2026-11-08 (branch render-fixes-3), with both of cliff.w3m's lighting files changed per variant:

- **The ground in game view follows the map's unit lighting model**, not the terrain one: changing only the terrain
  file (its shadow intensity, its sun's intensity) left the flat grass the same to the last digit; changing only the
  unit file changed it. (cliff.w3m's two files are the same and both name their model `DNCLordaeronTerrain`, so a
  cache by that name would look the same; a map with two different models would tell.)

- **The shadow intensity's lift is much stronger than shadeWrap's** at the cliff's sun (52° from straight up), and
  grows with the sun's intensity. k (the light on flat grass over the editor's own light, from the mean green by
  simulating the tone curve per pixel of the unlit picture, so values near white aren't underestimated): sun 1.95,
  ambient 0.2, shadow 0 / 1 / 2 / 3 / 5.85: 0.93 / 1.45 / 2.12 / 3.14 / 16.4 (Studio's hdLight and shadeWrap: 1.31
  / 1.81 / 2.32 / 2.83 / 4.28); shadow 5.85 with sun 0.5 / 1: 2.43 / 4.01; sun 1.95, shadow 5.85, ambient 0 / 1:
  13.4 / 32.7; shadow 0, ambient 0: sun 1.95 0.79.

Measured once more (branch render-fixes-4) with the cliff's south walls close up (`--look 0,600,1000`, the same twelve
variants and an unlit picture; walls told apart by their brown in the unlit picture, k per channel the same way):

- The sun is in the south-west (the unit shadows fall to the north-east), so those walls face it (cosine about 0.4),
  not away. Their green k for shadow 0 / 1 / 2 / 3 / 5.85: 0.71 / 1.22 / 1.67 / 2.14 / 3.81, about 0.5 more per unit,
  the same as the grass's while its green is below 200 (0.92 / 1.45 / 2.13): **the lift is the same on every
  surface**, 1.32 × (1 − 0.62) per unit for this sun, none with the sun straight down (`facing` in tone.ts). A lift by
  the surface's own (1 − cos), which shadeWrap was, whitened the walls (0.75 per unit).

- Beside a sun the ambient adds as it reads (walls 3.63 / 3.81 / 4.65 for ambient 0 / 0.2 / 1; 0.14–0.18 for 0.2 at
  shadow 0), not as the ambient-alone fit's 1.24 × colour^0.52 (hdLight).

- The large k above came from the tone curve, not the light: the walls' red (226) and the bright grass (238) need far
  more k under ACES than their green and the dim grass. With the light as above, ACES is 10.5 levels rms off over all
  36 means, ACES with a shoulder that reaches white from linear 0.69 on (`HD_SHOULDER`) 3.9.

- The ground doesn't follow the unit model after all, at least not the game's own: map 03 (no lighting of its own,
  so Lordaeron's terrain and unit models) with the ground under the unit light came out 18 levels darker than the
  editor's grass (106 against 125); under the terrain light it's within 0.1. The render-fixes-3 finding came from
  cliff.w3m, whose two files both name their model `DNCLordaeronTerrain`.

**Shadows** (branch view-shadows, 2026-11-09; we-drive `--game-view off` then `--view Shadows=off`, the luminance
ratio of the two pictures shows what View > Shadows draws): the classic (SD) view draws war3map.shd on the ground
(0.65 of the colour in a full cell, filtered between cells), the shadow images of buildings and destructables
(`ReplaceableTextures\Shadows`, a texel per 32-unit cell, the red texel on the object) and the units' Shadow.blp
textures; the HD view instead casts the models' own shadows (a footman's shape) and draws no war3map.shd at all.
How Studio follows that, and the numbers, are in `viewshadows.ts` (SHADOW_LOOK, shadowLookFor). A test map with
buildings, units, trees and a barrel on cliff.w3m's flat ground (made with the release CLI, unpack, JSON, pack) was
what told the parts apart.

**HD's real shadows** (branch hd-shadows, 2026-11-09; we-drive HD, Shadows on over off, `--game-view` on and off give
the same shadows): the models' own shapes from the sun, on the ground, on water and on the models; none from cliffs
or the ground (cliff.w3m: the same picture), and none at all with View > Lighting off. They fall from the units' sun
(map 03's footmen's to the north-east, as its unit light; the terrain light's is east). How light they are depends on
the lighting model, not a fixed darkness: the test map above (`lab.w3m`) with cliff.w3m's lighting files changed one
value at a time gave black shadows without ambient and shadow intensity, shadows as light as the lit ground at shadow
intensity 1, and lighter above (5.85: yellow on orange sand); the game's own HD lighting keeps about half the light
(map 03's footmen 0.68 of the colour). The fit is in tone.ts (SUN_SHADE, GAME_LIGHT_FILL, sunLight), the shadow map in
lib/model/sunshadow.ts. Against Studio's HD pictures (`--compare-ready lit`, the same looks, Shadows on over off), the
shadow's light over the lit ground (green) was 1.56 / 1.32 / 1.30 in the editor on the test map's three looks, 0.71 /
0.71 / 0.69 with the stand-ins before and 1.35 / 1.29 / 1.32 now; map 03's footmen 0.68, 0.62, 0.64; TwistedMeadows'
trees 0.73, none, 0.60. The overlap of the shadows (pixels that change with Shadows, both pictures; the editor's
include its animated models) went from 0.05–0.27 to 0.12–0.63 on the test map, 0.16–0.21 to 0.25 on map 03, 0.01 to
0.13 on TwistedMeadows; the whole picture's mean difference hardly moves (shadows are a small part of it: 10.9 → 10.5,
14.5 → 13.8, 13.7 → 11.8 on the test map, map 03 and TwistedMeadows within 0.2). The editor's gryphon flies, and its
shadow with it; Studio draws it so since branch terrain-extras (below). `app-drive --frame-cost` reports the last
frame's real shadows (`sunShadows`).

**Shadows, water and shore against the editor once more** (branch render-fixes-5, 2026-11-09; light ratios Shadows
on over off with the tone curve inverted per pixel, green, medians): the models never got the game lighting's fill
(the model shader's uniform list lacked it), so trees and units were near black in shadow and on their sides away
from the sun (TwistedMeadows' tree trunks 24, 11, 3 with Shadows off against the editor's 79, 52, 22; now 58, 29, 10).
Models now take it on every surface (tone.ts objectLight), the ground in shadow only. Ground in shadow: map 03's
footmen 0.50 (editor) / 0.54 → 0.56 (Studio before → after), TwistedMeadows' trees 0.54 / 0.51 → 0.56 and 0.60 /
0.52 → 0.59. HD water was the bigger part of TwistedMeadows' difference: its centre is water 38 deep over rock, which
the editor shows nearly as the rock; five pools of set depths (8–96) on flat grass gave the editor's opacity and a
lighter shallow colour (renderer.ts HD_WATER). TwistedMeadows' opening view against the editor's game view 16.8 →
10.4, unlit 19.1 → 11.2; the pools 11.4 → 10.0; a test lake on map 03 with a gryphon and two nagas 13.0 → 12.5 (lit),
15.6 → 14.0 (unlit); map 03 unchanged (6.9). The same pools put the editor's shore waves where the water is at least
24.5 deep and only on the shore's −X and −Y sides (shoreline.ts). Still different: the editor shows a swimming
naga's body through the water (its opacity seems to go by the water in front of what's behind, not by the bed's
depth), the lake's outline (an oval in the editor), and the trees' lit sides are darker than the editor's.

**Shadows on HD water, by depth** (branch fix-water-shadow-de, 2026-11-22; `app/scripts/water-shadows.mjs`, which makes
the maps, runs both programs and measures: `make-water-shadows.mjs --depth S --deep D --lake-trees --lake-tree-scale 2
--no-units` for 8:70, 12:80, 20:100, 30:130, 45:200, 60:300, we-drive HD gpu with game view off, a `--look` at each lake's
tree and four frames 0.7 s apart with View > Shadows on and four off at the same camera; Studio the same through `we:`
cameras; `shadow-keep.mjs`: per channel in linear light the sum over the core, the 9 x 9 blurred ratio under 0.8, of the
mean of the frames). Why the earlier rounds disagreed (45 deep green 0.68 on 2026-11-18, 0.60 in the verify round): one
frame on against one off, units animating beside the trees and unscaled trees whose shadow in deep water is a few hundred
pixels; one frame against one scatters the editor's blue by up to 0.25 in shallow water (the waves' reflection), the four
frames' means by 0.02. Editor, green / blue kept: 8 deep 0.447 / 0.442 (all three channels 0.44, the ground's shadow:
the editor's water shows nothing of its own there), 12 0.466 / 0.739, 20 0.501 / 0.829, 30 0.557 / 0.798, 45 0.621 /
0.865, 60 0.625 / 0.880, 70 0.593 / 0.826, 80 0.603 / 0.791, 100 0.635 / 0.787, 130 0.563 / 0.761, 200 0.576 / 0.777 (300:
no core, the tree's top too small above the water). The fit: Studio rendered with none of the water's own colour and sky
taken and with all of it taken (WATER_SHADE), over the second's core in both, gives per depth and channel kept = A + B ×
share; the share the editor's number needs falls from about 1 at 12 deep to green 0.55 to 0.64, blue 0.76 to 0.79 from
70 deep on. renderer.ts `waterShadowKeep`: nothing taken up to 12 deep, linearly to 0.585 / 0.78 at 70 and deeper (red
0.9, unreadable). Studio before / after, mean over 12 to 200 deep of |Studio − editor| in green and blue: 0.053 / 0.021
(before: 0.06 to 0.12 too light from 30 to 70 deep, 0.06 to 0.12 too dark from 100 on); after, 100 deep green is the
largest (0.573 against 0.635; that core is the smallest, 2778 pixels). Left: 8 deep blue (Studio 0.633: its water shows
its blue reflection there, the editor's doesn't), and the shadow's shape on deep water: the editor's is longer than
Studio's (80 deep, scale 1: from the tree's top 148 pixels along against Studio's 120, land shadows alike at 233), as if
the editor looked the shadow up below the surface. Through the editor's own eye (branch recheck-we-eye, 2026-12-03,
`make-water-shadows.mjs --depth 30 --deep 80 --lake-trees --no-units`, `--look 1408,256,2000`, game view off, the editor
`--renderer software`, 2 / 4 frames with Shadows on and off): the tree's top on the same pixel (592, 332 in both, foot row
462 in both), and the shadow ends about 148 px from it in both (the on / off ratio along the shadow, 8 px steps, back over
0.9 at the same step); the old 120 was the `we:` fit. The editor's core is darker there (0.74 against 0.81 of the light).

**Calculate Shadows in DE** (branch fix-water-shadow-de, 2026-11-22; `de-ruins.w3x`, `make-shadow-probes.mjs de-ruins`,
we-drive `--mode de --save-shadows` against Studio with `game.graphicsMode` de): the editor's DE and HD shadow maps are the
same bytes; EW00, ET00, LRrk and the plateau match Studio's; EMt0 (ExteriorMainTower, at -3072, -1024, 270°) has 5 cells
more in Studio: row 95 (16 units south of the tower's centre), cells 24..26 and 38..39, the west and east rims of its
footprint, which the editor leaves lit. A footprint-edge case of the doodad rule like the boxes' 8 edge cells above:
not found.

**Cliffs are lit and shadowed as the ground** (branch fix/cliff-shadows, 2026-11-27, SD and HD). Map
`shadow-terrain` (make-shadow-probes.mjs) saved after the editor's Calculate Shadows; the cliff blocks one and two
levels high seen from four sides (`--look X,Y,2200,304,70,R`, R 90, 0, 180, 270; game view off, View > Shadows on and
off; Studio `--compare-ready lit` with the same cameras through `we:`). (1) **SD, baked shadows**: the editor darkens
cliff faces and the cliff models' foot as the ground (a shaded face keeps 0.55 of its light, the ground 0.54 to 0.56);
Studio darkened the flat ground alone. (2) **SD, the foot**: the classic cliff models' foot rises to 17 and 31 units
with the face's tilted normals (CliffsCCAA0: (0.89, 0.28, 0.37) on a tile's one side, (0.78, −0.08, 0.61) on the
other), which drew a dark block per tile, shadows off too; the editor shows it lit as flat ground. Studio takes the
ground's normal up to 40 units over a cliff level where the model's own faces mostly up (n.z > 0.3); in HD up to 17
(the rock starts above that: 40 lit a bright stripe along it). (3) **HD light**: the editor's HD view shows the same
cliffs with Shadows on and off, and faces turned from the sun dark. Studio lit cliffs as units and trees are
(`objectLight`, its fill); as the ground (`sunLight`) the two-level faces are (83, 66, 24), (92, 72, 27) and
(20, 15, 3) at R 90, 0 and 180 against the editor's (76, 58, 21), (91, 71, 24) and (34, 25, 8); before, (98, 77, 30),
(103, 81, 31) and (80, 64, 24). Through the editor's own eye (branch recheck-we-eye, 2026-12-03, gpu, `--look
1536,-2688,2200,304,70,R`, the mean of 300 to 400 columns a row): the faces on the same rows within 6 px (R 90 the editor's
foot grass 6 to 10 px higher), Studio (80, 62, 22), (93, 74, 28), (15, 10, 2) against the editor's (75, 58, 21), (91,
71, 25), (35, 27, 8): the same verdict, the face turned from the sun still darker in Studio. **Matched** (branch
fix-hd-cliff-tree-light, 2026-12-03, the same pictures, the R 180 face's rows 592 to 624, columns 300 to 400): the
models lit as the ground (cliffs, specials) keep a floor of 0.26 times the shadow intensity where they turn from the sun
(tone.ts `HD_GROUND_MODEL_FLOOR`; the ground's 0.45 gave 45, 33, 10): Studio 35, 26, 7 against the editor's 35, 26, 9
(before 17, 11, 2); the R 0 and 90 pictures are the same bytes as before in the faces' region. Ramps (`shadow-ramps`) show
no new edge. Not matched: the editor's SD ground shadow is
darker than Studio's (0.54, 0.56, 0.72 by channel against 0.65), for all ground (matched since: "SD baked shadows
against the editor's picture" below).

**HD models' light response** (branch fix/lighting-cluster, 2026-11-29, HD, slot 1, `--renderer gpu`; maps from
`tests/fixtures/we-specs/make-light-hd.mjs` (flat Barrens ground, footmen, a farm, a barracks, rocks, trees, a hay cart,
a granary, a crate; one white sun and ambient light for both slots; `--sun S --amb A --tilt D`, `--empty`, `--hill H,S`),
close-ups `--look X,Y,450,304,70,90` on each model, game view for the lit pictures and `--compare-ready-unlit` for the
unlit one, Studio `--camera we:X,Y,450,304,70,90` `--compare-ready game|unlit` (the picture sat 6 to 45 px off the
editor's: found per model by correlation; the models' pixels are those Studio's unlit picture changes over the same map
without models, minus the red placement marks). **The editor's models over their own unlit picture, per pixel against
Studio's geometric normal** (binned by n.l, linear light): with a sun straight down of intensity 0.5 / 1 / 2 the ratio
is 0.39 / 0.52 / 0.75 at n.l 0 (a wall) and 0.85 / 1.11 / 1.49 at 0.9: a floor the sun gives every surface (0.52 x
I^0.5) and a part that goes with n.l (0.65 x I^0.42); ambient alone 0.5 / 1 gives 0.60 / 1.04 at every n.l (about
1.04 x A^0.79). The ground's response (hdLight) lacks the floor, which is why the editor's models were 1.7 to 2.5 times
Studio's under a sun alone and 0.3 to 0.97 under ambient alone (the editor's mean over Studio's, six models, `objstats`):
now sun 0.5 / 1 / 2 gives 0.82 to 1.26 per model (mean 1.0), from 52° 0.76 to 1.1, ambient alone 0.5 / 1 0.78 to 1.4
(rocks 1.4, footmen 0.8), sun 1 and ambient 0.3 0.7 to 1.1, the game's own Barrens light (light-slots-none) 0.84 to 1.07
(was 1.16 to 1.35 per bugs.md). tone.ts `HD_MODEL`, `hdModelLight`; terrain-viewer renderer.ts hands models that light and
the ground (and cliffs) hdLight's. **Metals**: with the ambient alone the footman (ORM blue, metallic, 1 on the plates)
came out 0.3 to 0.4 of the editor's under Studio's ambient light, the buildings 0.7 to 1.15; the metallic channel
taking 0.6 off the ambient (`HD_METAL_AMBIENT`) brings the footman to 0.8 to 0.9 and leaves the others. Ambient occlusion
(the ORM's red) on the ambient made rocks and the cart worse (1.6 and 1.2 to 1.8). **Not found**: the trees (BTtw's
foliage) are 1.6 to 2.1 times brighter in the editor under every light, unlit too (1.63); the rocks 1.15 to 1.4 under
all; the shadow intensity's lift (shadeWrap) doesn't reach the models (with it the game's light came out 18 % bright,
without 7 %). The ORM's normal map isn't used by Studio's model shader: the per-bin fit already holds its spread.
**Measured again through the editor's own eye** (branch recheck-we-eye, 2026-12-03, gpu, `make-light-hd.mjs --sun 1
--amb 0.3` and `--empty`, close-ups at 450 on the footmen, the farm, the rocks and the trees; the models' pixels Studio's
unlit picture with less without models): the models now sit on the editor's pixels (tops, bottoms and sides within 2 px,
no shift needed; the 6 to 45 px were the old `we:` fit). Editor over Studio, linear grey: farm 0.92, rocks 1.02, trees
0.78 (blue 0.27) lit and 1.01 unlit; the ground 0.96. The 1.6 to 2.1 for the trees doesn't come out. The footman can't be
compared in this run: the editor drew its metal black (0.28 lit, 0.84 unlit; software and gpu alike), as if without its
environment map (an SD run the same day printed "Failed to load Environment Map for tileset L" in the view).
**The trees' trunks** (branch fix-hd-cliff-tree-light, 2026-12-03, the same close-ups, gpu, and `make-light-hd.mjs
--sun 1 --amb 0` / `--sun 0 --amb 1`): what was off was the trunks under the crowns, in the sun's real shadow. Under a
sun alone they are black in the editor; Studio kept the sun's floor and 1.87 times the ambient there (the ground's
SUN_SHADE), so the trunks were lighter in shadow than lit (150, 108, 66 against the editor's 79, 57, 30). Now in full
shadow a model keeps its ambient alone (tone.ts `HD_MODEL_SHADE`), the ambient beside a sun adds as it reads
(`HD_MODEL.besideSun`, as the ground's) and alone with the gain 1.03 (was 0.86); a light without a sun casts no shadow
(renderer.ts `hasSun`: the editor's ground under ambient alone is even, Studio drew the trees' shadows lighter than the
lit ground). Editor over Studio, linear grey, before / after: sun 1 and ambient 0.3 farm 0.92 / 1.02, rocks 1.02 /
1.05, trees 0.78 / 0.97 (blue 0.27 / 0.85); sun 1 alone 0.99 / 1.06, 1.07 / 1.07, 0.83 / 0.98; ambient 1 alone 1.05 /
1.04, 1.37 / 1.14, 1.04 / 1.08; the trunk 79, 57, 32 against the editor's 79, 57, 30. Left: the rocks' and trees' blue
(0.63 to 0.85 of Studio's).

**SD baked shadows per channel** (branch fix/lighting-cluster, 2026-11-29): the editor's classic ground keeps 0.54, 0.56,
0.72 (red, green, blue) of its colour in a full war3map.shd cell (the 2026-11-27 measurement on `shadow-terrain.w3x`), where
Studio took 0.35 off all three: ground and what follows it (cliffs, ground-bound models) now take 0.46, 0.44, 0.28
(the objects' shadow images and units' shadows keep their scalar). Not re-measured against the editor's picture here.

**SD baked shadows against the editor's picture** (branch fix-shadow-region, 2026-12-03; `shadow-terrain.w3x` with
Studio's war3map.shd packed in (the editor's own cells: the `shadow-terrain` spec), we-drive `--mode sd`, game view off,
`--view Shadows=on|off`, looks `2300,-2700,1200,270,70,90` and `2300,-2400,2200,304,70,90`; app-drive `--compare-ready lit`
with `w3.terrain.toggleShadows` between two shots (toggling at run time works; a `--set` per run isn't needed)). The
editor's shadow is no factor per channel: per pixel, on = off x keep + add (keep 0.505, 0.525, 0.52; add 5.2, 3.2, 10.6
of 255 on flat ground), so the dark cliff grass keeps 0.71, 0.56, 1.20 (its blue lighter in the shadow) where the dirt
keeps 0.54, 0.56, 0.72; on a cliff face turned from the sun the add is about a third (blue 0.48 x off + 3.2): it goes on
the texture before the light (tone.ts `BAKED_SHADOW`, `bakedShadow`, `stampOver`). Kept (sRGB means on over off, editor /
Studio before / after): dirt 0.540 0.557 0.720 / 0.545 0.567 0.720 / 0.546 0.564 0.716, grass 0.710 0.557 1.201 / 0.553
0.564 0.719 / 0.692 0.559 1.114 (the blue's base is 17.7 in Studio against 16.0: absolute 19.7 against 19.3).
**Ground lighting, looked at and not changed** (hill maps `make-light-hd.mjs --empty --hill 700,500`, a gaussian hill of
a slope up to 40°, straight-down and 304 looks, sun 1 from 52° / ambient 1, shadow intensity 0, 1, 3): ambient alone, the
editor's ground and Studio's agree within 3 % along the hill; sun from 52° the editor keeps a floor on the far slope (green
0.0095 against Studio's 0.0057, 0.15 of the flat top's light) and is 10 to 20 % brighter on the flat top; with shadow
intensity 1 and 3 the editor's profile is steeper than Studio's (peak 0.055 against 0.045, and the sun-facing foot 0.033
against 0.043), but its camera on a hill differs from Studio's (the editor's height smoothing), so the shift of a
picture's rows can't be told from the profile's shape: no fit made. A ground floor of 0.15 x I^0.5 with the diffuse part
at 0.85 would keep flat ground under a sun straight down as it is (1.0) and lift the far slope; not applied (the game's
own lights add the shadow intensity's lift on top, TwistedMeadows' slopes away from the sun are the opposite case).

**Shadows on HD water in the game view** (branch fix/water-cluster, 2026-11-29; `app/scripts/water-shadows.mjs --game-view on --slot 0`: the same eleven depths, 8 to 300, four frames each, but the pictures "with Shadows off" come from the same map without the lake trees: with game view on View > Shadows is locked, so there is no toggle; Studio `--compare-ready game`). The open point's "darker on deep water (green 0.31 against 0.42) and lighter on 30 deep (0.44 against 0.35)" was not seen in this measurement (those were absolute pixels in a shadow, which carry the lit water's own difference too). Kept light over the shadow (linear, editor / Studio before the change), green and blue: 12 deep 0.466 0.695 / 0.472 0.708, 20 0.509 0.772 / 0.526 0.805, 30 0.545 0.825 / 0.570 0.845, 45 0.615 0.862 / 0.599 0.848, 60 0.642 0.856 / 0.621 0.843, 70 0.644 0.840 / 0.580 0.798, 80 0.618 0.779 / 0.566 0.772, 100 0.595 0.763 / 0.576 0.774, 130 0.581 0.771 / 0.581 0.776, 200 0.583 0.767 / 0.584 0.778: the old rule (nothing taken to 12 deep, 0.585 / 0.78 from 70, linear between) was 0.06 too dark at 70 and 80 deep and 0.025 too light at 30. renderer.ts `WATER_SHADE_KEEP` is now a table per depth (12, 20, 30, 45, 60, 70, 80, 100, 130); with it the editor / Studio pair is within 0.016 everywhere from 12 to 200 deep (mean 0.008 green, 0.007 blue; four frames scatter Studio's own waves by about 0.02). The editor keeps all of its red from 100 deep (1.0; Studio's 0.8 to 0.9 scatters most, there is little red in the water), kept so. **Not matched**: 8 deep, where the editor's blue under a shadow is 0.568 and Studio's 0.634 (the bed's brightness in the water, as before); the length of a shadow on deep water (148 against 120 pixels at 80 deep, as above: the shadow map's lookup on the surface, not measured again); the editor's softer, fatter blob. The editor's picture also shows a mirror image of the tree under its waterline (a screen-space reflection of models) that Studio's water has none of.

**Ground slopes** (branch fix-slope-light, 2026-12-02; `make-ramp-normals.mjs` planes falling 0.125 to 1.5 a tile east
(x 24..30) and west (x 34..40), its `--sun S --amb A --tilt D --toward west` variants with the map's own light; we-drive
straight-down looks `X,Y,3000,270,70,90` at x 0 and y -2176/-640/896/2432 (and the bug's ±1536 looks for Lordaeron HD),
Studio `--camera we:…`; lit (game view) over unlit, 9 × 9 pixels at each corner, 5 corners × 5 rows a plane). **Lighting
off is even in the editor**: its unlit planes are within 0.03 (SD) and 0.05 (HD) of flat ground; Studio's lit them from
the south-west (GROUND_DEFAULT), 0.66 of flat on the 1.5 plane falling east, which inflated Studio's old ratios on that
side (the bug's 0.89/0.82/0.58): now an even light (renderer.ts GROUND_DEFAULT). **SD is the plain cosine to
cornerNormal**: sun straight down 0.968/0.893/0.801/0.705 for 0.25/0.5/0.75/1.0 (1/√(1+s²): 0.970/0.894/0.800/0.707), sun
45° from the west flat 0.705, east 0.515/0.319/0.146/0.005, west 0.854/0.944/0.986/0.993, all within 0.01 of the cosine;
Studio's SD rule was already this (the remaining SD gap is a uniform 0.03-0.04 lower Studio ratio, also on saturated
planes and flat ground, e.g. flat 0.955 against 0.982: not slope light). **HD lights the slopes about twice as steep**
(tone.ts HD_GROUND, groundNormal / groundLight): the 45° sun's brightest plane facing it is 0.5 (doubled 45°), the far
planes are black from 0.5 on; and **the shadow intensity keeps a floor** turned from the sun (Lordaeron 0.265: 0.135/0.112
linear on the 1.0/1.5 planes, none with shadow intensity 0). Lordaeron HD at 06:00, sRGB ratio, editor / Studio before /
after: east 0.125 0.894/0.910/0.872, 0.25 0.854/0.897/0.803, 0.5 0.660/0.837/0.626, 0.75 0.433/0.762/0.456, 1.0
0.370/0.707/0.349, 1.5 0.335/0.541/0.349; west 0.125 0.954/0.940/0.964, 0.25 0.981/0.955/0.980, 0.5 0.984/0.952/0.942,
0.75 0.884/0.937/0.887, 1.0 0.828/0.946/0.864, 1.5 0.784/0.924/0.809; flat 0.93-0.94 / 0.93-0.95 / 0.94-0.96 (the 0.375
band's ±1536 look frames differently in Studio, not compared). SD (x 0 looks) editor / before / after: east 0.125
0.861/0.842/0.828, 0.25 0.753/0.750/0.712, 0.375 0.635/0.629/0.577, 0.5 0.515/0.550/0.480, 0.75 0.313/0.338/0.272, 1.0
0.205/0.226/0.166, 1.5 0.209/0.260/0.165; west 0.99-1.0 / 0.94-0.97 / 0.94-0.97. Not matched: the editor's HD response
isn't one function of the cosine: with the sun straight down its gentle planes are lighter (0.25: 0.961 against 0.915)
and its steep ones darker (1.0: 0.469 against 0.655) than any steepness gives; under the 45° and 70° suns its flat
ground is darker (0.78 / 0.47 against 0.82 / 0.57). Mount Hyjal's ramps (`--look -6144,∓2100,1500,304`, corners x 31..33),
HD middle column editor 0.36-0.46 / Studio before 0.76-0.79 / after 0.48-0.56, sides 0.48-0.80 / 0.92-0.93 / 0.69-0.80;
SD middle 0.20-0.36 / 0.23-0.41 / 0.20-0.36, north ramp 0.24-0.26 / 0.34 / 0.29-0.30.

**Maps' own lights** (branch fix-map-lights, 2026-12-03, HD, through the editor's own eye, we-drive gpu, game view;
Studio's planes in its lit view, whose ground has no fog, the rest in game view). The corpus has one own light,
cliff.w3m's (light_map.w3m has the same file; sun 1.94 52° from straight up, ambient 0.17, shadow intensity 5.85); the
game's HD lights have no ambient (-0.05 to 0), so fix-hd-cliff-tree-light's ambient beside a sun changes nothing there.
(1) **Models**: `make-light-hd.mjs --sun 1.942 --amb 0.17 --tilt 52 --shadow 5.85` (cliff.w3m's light) and `--shadow 0`,
and the same map with its light switched off (Barrens' game light, shadow intensity 0.35); close-ups at 450, editor over
Studio, linear grey, farm / rocks / trees: before fix-hd-cliff-tree-light 1.33 / 2.34 / 1.79, after it 1.36 / 2.46 /
1.86 (the ambient alone in shadow), with the lift 1.02 / 1.04 / 0.93; shadow 0: 0.96 / 0.97 / 1.02, 1.00 / 1.01 / 1.06,
unchanged; Barrens 1.09 / 1.04 / 1.05, now 1.06 / 0.96 / 1.01. The editor's rocks and trunks under cliff.w3m's light are
light orange and white: the shadow intensity's lift reaches the models as it does the camera model (tone.ts
`HD_MODEL_LIFT`, with the ambient, so in the sun's shadow too). (2) **Ground**: the flat ground under cliff.w3m's light got
the floor (HD_GROUND.floor × 5.85) on top of the lift: its sand 248, 237, 95 against the editor's 250, 195, 67, now 249,
200, 81 (the floor holds the lift); the models' ground 207, 137, 90 against 171, 111, 70, now 178, 116, 75. cliff.w3m's
cliff faces (looks `0,600,1000`, `0,1500,1000,304,70,270`, `1000,800,1000,304,70,180`) are the same before and after
fix-hd-cliff-tree-light and within 11 levels (the lifted model light reaches them: 2 to 4 levels lighter). (3) **Planes**
(`make-ramp-normals.mjs --sun 1 --tilt 0/45/70` and without `--sun`, Lordaeron at 06:00; the four straight-down looks;
lit over unlit, sRGB, 21 x 21 pixels at 25 corners a plane): the worst plane before / after, straight down 0.21 / 0.059
(the planes falling 1.0 and 1.5: 0.474 / 0.685 / 0.529, 0.414 / 0.589 / 0.473), 45° 0.112 / 0.045, 70° 0.141 / 0.035,
Lordaeron 0.078 / 0.063 (tone.ts `HD_GROUND`: a tilt table, the cosine to the power 1.35, the floor over the lift). Left:
straight down wants the steepest planes darker, Lordaeron's (sun 25° from straight up) lighter; no tilt table does both.

**The shadow intensity on HD slopes** (branch fix-hd-slopes-hyjal, 2026-12-03, HD, we-drive gpu, game view, the same
planes and looks; `make-ramp-normals.mjs --sun 1 --tilt 25 --shadow 0 / 0.265 / 1`, `--tilt 0 --shadow 1`, `--tilt 45
--shadow 1`). What split Lordaeron from the straight-down sun was its shadow intensity, not its sun's height: the 25° sun
with 0.265 gives Lordaeron's planes (falling 1.0 east 0.338 against 0.342, west 0.864 against 0.838), with 0 its far
planes are black (0.005); straight down with 1 the plane falling 1.0 is 0.93 where 0 leaves 0.48. Per unit of the
intensity the HD ground gets about 1 - c (c: the cosine of the tilted normal to the sun) while c is above 0.4, at most
about 0.6 near c = 0, falling as the plane turns away (the 45° sun's far planes 0.23 to 0.32); steep planes a little
more, and the planes facing the 45° and 70° suns keep 0.9 to 0.95 of the sun (tone.ts `HD_GROUND.lift`, `keep`, refitted
`tilt`, `pow` 1.44, `floor` 0.23; groundLight's `hd`). The model of the picture (the dirt's mean colour) against the
editor, worst plane, before / after: straight down 0.048 / 0.019, 45° 0.043 / 0.019, 70° 0.058 / 0.027, Lordaeron 0.062 /
0.031, the 25° sun with 0 / 0.265 / 1 0.047 / 0.021, – / 0.018, – / 0.025, straight down with 1 – / 0.023, 45° with 1
0.26 / 0.034. Studio's game view against the editor's, the same pixels and camera heights (Studio's lit view draws
the editor marks over the planes: 0.03 to 0.09 on black ones), worst plane: straight down 0.040, 45° 0.032, 70° 0.043,
Lordaeron 0.042, the 25° sun with 0.265 0.035, straight down with 1 0.039 (the 0.375 band's west plane the worst in
most; 0.048 with the inner three columns only). In the sun's real shadows the lift stays (1 - z) × the intensity; models
lit as the ground keep theirs.
`make-ramp-normals.mjs --across U` adds ground rising north by U a tile round the walls (the ramps across a slope).

**Ramp corners** (the same branch; Mount Hyjal 4v4's ramps through the north-south wall, corners x 31..33, rows 64..73
and 87..96, straight-down looks `-6144,Y,1500,270,70,90` for Y -1519, -879, 1425, 2065, lit (game view) over Lighting
off, 9 x 9 pixels a corner, HD and SD; and `make-ramp-normals.mjs --across 48`'s wall A ramps of bands 0 and 3, looks
`-1920,-2287|401,1500,270,70,90`; Studio's `we:` camera agrees with the editor's there, not over band 5 and 6's higher
ground). The editor's ramp corners take the wide difference on both axes, along the climb and across it (w3e.ts
cornerNormal: two corners out on a side whose opposite neighbour is a ramp corner, one across a cliff, over 256).
Mean |editor - Studio| over the ramps' corners before / after: Hyjal HD 0.095 / 0.065 (with the new HD lift; 0.084 with
the old one and the old rule), SD 0.072 / 0.057; the across map HD 0.092 / 0.055, SD 0.048 / 0.032 (its sides 0.83 /
0.74 against the editor's 0.75, the SD middle 0.65 / 0.75 against 0.73-0.76). Hyjal's middle columns are within 0.1 in
HD and SD on the ramps' inner rows (SD row 72 0.54 against 0.71). Not matched before `fix-hyjal-ramp-lighting`: the ramps' first and last rows (Hyjal
(32,64) 0.73 against 0.39 in HD, (32,73) 0.84 against 0.65, (32,87) 0.61 against 0.86; the across map's (17,14) 0.59
against 0.34), the side corner (31,65) in HD (0.59 against 0.44), and dark spots only Studio has at (33,72) and (33,88)
in both modes (0.44 against 0.68, 0.44 against 0.64). The ramp-end tile (31,63): 0.87 / 0.83 HD, 0.71 / 0.66 SD.
  **Matched on Mount Hyjal** (branch `fix-hyjal-ramp-lighting`, 2026-12-04; gridless `terrain.grid.default="none"`,
  Foliage off to match `we-drive` in HD): (1) `w3e.ts` `cornerNormal` excludes cross-axis `rampLift` jumps at ramp
  ends, refuses to cross non-ramp cliff layer steps, and takes the 2-tile `(drawn(1) - drawn(-1)) / 128` across a ramp
  when both immediate neighbours are ramp corners on the same layer; (2) `terrain-viewer/renderer.ts` packs
  `cornerNormal` into the RGBA32F `heightMap` so cliff/transition models follow the terrain's normal (and in HD their
  flat/foot/`CliffTrans` z=64 seam parts take `hdGroundNormal`, `HD_GROUND` pow/floor via `groundLightWith` in
  `tone.ts`/`model/renderer.ts`). Gridless SD dark spots at (33,72)/(33,88) turned out to be yellow grid lines. Across
  all 61 corners (`x 31..33`, rows `64..73`, `87..96`, and `(31,63)`): HD mean `|Studio − WE| = 0.036`, max `0.097`
  (`0/61 > 0.10`); SD mean `0.034`, max `0.095` (`0/61 > 0.10`).
